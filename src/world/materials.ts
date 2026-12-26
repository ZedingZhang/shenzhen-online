// 城市的几种核心材质：地面（纹理数组，一次绘制画完所有地表）、楼宇立面（全程序化）、标线、小件。
import * as THREE from 'three';
import * as T from '../engine/textures';
import { fractal } from '../engine/textures';
import { LAMP_GLSL, type LampField } from './lampField';
import { RAIN_COVER, SHELTER_WET, type RainCover } from './rainCover';
import { roadLights, LIGHT_GLSL } from './roadLights';

/** 所有城市材质共用的随时间变化的参数 */
export const env = { ...roadLights, uRain: { value: 0 }, uWet: { value: 0 }, uTime: { value: 0 }, uNight: { value: 0 }, /** 写字楼、住宅、商铺的亮灯比例 */ uLit: { value: new THREE.Vector3(0.5, 0.5, 0.5) }, uShow: { value: 0 } };

const NOISE = /* glsl */ `
float h12(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h12(i), h12(i+vec2(1,0)), f.x), mix(h12(i+vec2(0,1)), h12(i+vec2(1,1)), f.x), f.y); }`;

// ================================================================ 地面
const L = { asphalt: 0, paving: 1, plaza: 2, grass: 3, forest: 4, concrete: 5, dirt: 6, sand: 7, rubber: 8, turf: 9, court: 10, stone: 11, tile: 12 };
/** 每种地表：纹理层、重复尺寸（米，须能整除 384）、染色 */
const SURF: [number, number, number][] = [
  [L.plaza, 4, 0xc9c3b8], [L.asphalt, 6, 0xb4b4b8], [L.paving, 3, 0xd8d2ca], [L.paving, 3, 0xe2d3c4], [L.grass, 6, 0xdfeccf], [L.asphalt, 6, 0x4a7a90], [L.turf, 12, 0xffffff], [L.court, 4, 0x4f86a8], [L.rubber, 3, 0xffffff], [L.plaza, 4, 0xefe9df], [L.asphalt, 6, 0xc6c6ca], [L.sand, 6, 0xffffff], [L.tile, 4, 0x7fd8ee],
  [L.grass, 6, 0xe6f0d4], [L.forest, 8, 0xe2ecd2], [L.dirt, 8, 0xffffff], [L.concrete, 6, 0xb6b4ae], [L.plaza, 4, 0xcfc4b4], [L.grass, 6, 0xb6c8a4], [L.grass, 6, 0xe2e4b4], [L.asphalt, 6, 0x4a7a90],
];
function groundMaps() {
  const size = 512, pixels = size*size;
  const src = [T.asphaltTex(), T.pavingTex(), T.plazaTex(), T.grassTex(), T.forestTex(), T.concreteTex(),
    null, null, T.rubberTex(), T.turfTex(), T.courtTex(), T.stoneTex(), T.tileTex()];
  const color = new Uint8Array(pixels*4*src.length), normal = new Uint8Array(color.length);
  const n = fractal(size,4,5,131), m = fractal(size,48,3,132,.8);
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d',{ willReadFrequently:true })!;
  const copy = (image: HTMLCanvasElement, dst: Uint8Array, offset: number) => {
    if (image.width === size && image.height === size) {
      dst.set(image.getContext('2d')!.getImageData(0,0,size,size).data,offset);
    } else {
      ctx.drawImage(image,0,0,size,size);
      dst.set(ctx.getImageData(0,0,size,size).data,offset);
    }
  };
  src.forEach((textures,l) => {
    const offset = pixels*4*l;
    if (textures) {
      copy(textures.map.image as HTMLCanvasElement,color,offset);
      copy(textures.normalMap!.image as HTMLCanvasElement,normal,offset);
      return;
    }
    const [r,g,b] = l === L.dirt ? [168,138,104] : [214,196,154];
    for (let i=0; i<pixels; i++) {
      const k = .7 + n[i]*.4 + m[i]*.2, j = offset + i*4;
      color[j] = r*k;
      color[j+1] = g*k;
      color[j+2] = b*k;
      color[j+3] = normal[j+3] = normal[j+2] = 255;
      normal[j] = normal[j+1] = 128;
    }
  });
  T.releaseBaked(src);
  const make = (data: Uint8Array) => {
    const t = new THREE.DataArrayTexture(data,size,size,src.length);
    t.colorSpace = data === color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return { value:t };
  };
  return { tMap:make(color), tNor:make(normal) };
}
// 每个小格一个随机落点。只在镜头附近的积水里算一大一小两圈涟漪。
const RIPPLES = /* glsl */ `
vec2 ripples(vec2 point) {
  vec2 q = point * 2.65, tile = floor(q);
  float seed = h12(tile);
  vec2 center = .36 + vec2(fract(seed*17.),fract(seed*73.))*.28;
  vec2 r = fract(q) - center;
  float d = length(r), age = fract(.96*uTime + 7.31*seed);
  float t = (d - age*.38) * 46.;
  float wave = exp(-t*t*.54) - .63 * exp(-pow(abs(t + 1.8), 2.)*.54);
  return r * (wave * (1. - age) * .048 / max(.02,d));
}`;

export function groundMaterial(lamps: LampField, cover: RainCover): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }), { tMap, tNor } = groundMaps(), ex: [number, number, number][] = [[L.concrete, 2, 0xd9d6cf], [L.stone, 3, 0xc9c4ba], [L.concrete, 6, 0xe2dfd8]];
  const tint = [...SURF, ...Array.from({ length: 9 }, () => SURF[0]), ...ex].map(([l, s, c]) => { const q = new THREE.Color(c); return [new THREE.Vector4(q.r, q.g, q.b, l), 1 / s] as const; });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { ...env, ...cover.uniforms, ...lamps.uniforms, tMap, tNor, uTint: { value: tint.map((t) => t[0]) }, uRep: { value: tint.map((t) => t[1]) } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float surf; attribute vec2 guv; flat varying int vS; varying vec2 vG; varying vec3 vW; varying vec3 vWN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = int(surf + .5); vG = guv; vW = (modelMatrix * vec4(position, 1.)).xyz; vWN = normal;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nflat varying int vS; varying vec2 vG; varying vec3 vW; varying vec3 vWN; uniform highp sampler2DArray tMap, tNor; uniform vec4 uTint[33]; uniform float uRep[33]; uniform float uWet, uTime, uRain; ${NOISE} ${RIPPLES} ${RAIN_COVER} ${LIGHT_GLSL} ${LAMP_GLSL} float gPud, gHard, gWet; vec3 gNor;`)
      .replace('#include <color_fragment>', `
        vec4 tn = uTint[vS]; float rep = uRep[vS]; vec3 uvw = vec3(vG * rep, tn.w); vec4 tx = texture(tMap, uvw); float macro = vn(vW.xz * .021) * .6 + vn(vW.xz * .11 + 9.) * .4, dist = length(vViewPosition);
        gNor = texture(tNor, uvw).xyz * 2. - 1.; int ly = int(tn.w + .5);
        if (ly == 3 || ly == 4) { vec4 t2 = texture(tMap, vec3(vG * rep * .3125, tn.w)); tx.rgb = mix(tx.rgb, t2.rgb, .45); tx.rgb *= mix(vec3(.86, .92, .8), vec3(1.12, 1.06, .96), macro); }
        else tx.rgb *= .84 + macro * .3;
        if (vS == 1 || vS == 10) { float st = vn(vW.xz * vec2(.7, .7)) * vn(vW.xz * .09); tx.rgb *= 1.06 - st * .32; }
        diffuseColor.rgb *= tx.rgb * tn.rgb;
        gHard = (ly == 3 || ly == 4 || ly == 6 || ly == 7) ? .25 : 1.; gPud = 0.;
        gWet = uWet;
        if (uWet > .01) {
          if (dist < 23.) gWet *= 1. - (1. - ${SHELTER_WET}) * rainCover(vW) * (1. - smoothstep(17.,23.,dist));
          gPud = gWet * gHard * smoothstep(.42, .72, vn(vW.xz * .33) * .65 + vn(vW.xz * 1.3) * .35) * step(.9, vWN.y);
          diffuseColor.rgb *= 1. - gWet * (.32 * gHard + .12);
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif (vS == 12) roughnessFactor = .08; roughnessFactor = mix(roughnessFactor, mix(.38, .04, gPud), gWet * gHard);')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (vWN.y > .5) {
          float k = (1. - gPud * .91) * (1. - smoothstep(12., 90., dist)) * .8;
          vec3 wn = vWN + vec3(gNor.x, 0., -gNor.y) * k;
          if (uRain > .05 && gPud > .1 && dist < 15.) {
            wn.xz += ripples(vW.xz) * gPud * uRain * (1. - smoothstep(6.,15.,dist));
          }
          normal = normalize((viewMatrix * vec4(wn, 0.)).xyz);
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += roadLight(vW, diffuseColor.rgb);
        if (vWN.y > .5) totalEmissiveRadiance += lampLight(vW);`)
      // HDR 缓冲内不透明物体的 alpha 平时为 1。复用这个通道标记湿路，无需额外几何通道。
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        if (gHard > .5 && vWN.y > .95) gl_FragColor.a = 1. - (.22*gWet + .58*gPud);`);
  };
  return m;
}
export const marksMaterial = (lamps: LampField) => {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, env, lamps.uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position, 1.)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform float uWet; ${NOISE} ${LIGHT_GLSL} ${LAMP_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= .62 + .38 * smoothstep(.25, .6, vn(vW.xz * 5.) * .6 + vn(vW.xz * .8) * .4);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .25, uWet);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += roadLight(vW, diffuseColor.rgb) + lampLight(vW);')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = 1. - .18*uWet;');
  };
  return m;
};

// ================================================================ 立面
const FACADE = /* glsl */ `
flat varying vec4 vF; varying vec2 vU; varying vec3 vWP; varying vec3 vWN; uniform float uTime, uNight, uShow, uWet; uniform vec3 uLit; ${NOISE} ${LIGHT_GLSL}
vec3 fE; float fR, fM; vec3 fN;
float band(float x, float a, float b, float w){ return smoothstep(a - w, a + w, x) * (1. - smoothstep(b - w, b + w, x)); }
vec3 pal(float k, vec3 a, vec3 b, vec3 c, vec3 d){ return k < .25 ? a : k < .5 ? b : k < .75 ? c : d; }
/** 假室内：从窗格里往外看一个盒子房间，返回颜色 */
vec3 room(vec2 p, vec2 size, vec3 d, float id, float lit, vec3 lamp){
  p = clamp(p, vec2(.002), size - .002); if (abs(d.x) < 1e-4) d.x = 1e-4; if (abs(d.y) < 1e-4) d.y = 1e-4; float D = 4.5 + 2. * h12(vec2(id, 3.)); vec3 inv = 1. / d; float tx = ((d.x > 0. ? size.x : 0.) - p.x) * inv.x, ty = ((d.y > 0. ? size.y : 0.) - p.y) * inv.y, tz = D * inv.z, t = clamp(min(tx, min(ty, tz)), 0., 60.); vec3 q = vec3(p, 0.) + d * t; float hue = h12(vec2(id, 7.));
  vec3 wall = mix(vec3(.78, .74, .66), mix(vec3(.62, .68, .74), vec3(.8, .66, .5), hue), .6), c;
  if (t == ty) c = d.y > 0. ? vec3(.9) + lit * 1.6 * step(.3, fract(q.z * .7)) * step(abs(q.x / size.x - .5), .3) : vec3(.34, .29, .25); else if (t == tz) { c = wall; float f = step(h12(vec2(id, floor(q.x * 1.1))) * 1.9, q.y) ; c *= mix(.5, 1., f); } else c = wall * .82;
  return c * exp(-q.z * .13) * mix(vec3(.05), lamp, lit);
}
void facade(inout vec3 col){
  float st = floor(vF.x + .5), sd = vF.y, H = vF.z, W = max(vF.w, .1), u = vU.x, v = vU.y; fE = vec3(0.); fR = .85; fM = 0.; fN = vec3(0.); float dist = length(vWP - cameraPosition), grime = vn(vec2(u * .35 + sd * 90., v * .06)) * .5 + vn(vU * .9 + sd * 31.) * .5;
  if (st > 19.5) { // 屋顶
    float bs = st - 20.; vec2 g = abs(fract(vU / 5.) - .5); float w = fwidth(vU.x) * .2 + .004, ln = 1. - smoothstep(.485 - w, .492, max(g.x, g.y)) ; vec3 c = mix(vec3(.46, .45, .43), vec3(.6, .58, .55), h12(vec2(sd, 1.)));
    if (bs == 4. || bs == 3.) c = pal(h12(vec2(sd, 5.)), vec3(.5, .47, .43), vec3(.58, .4, .33), vec3(.42, .5, .46), vec3(.5, .5, .5)); if (bs == 6.) c = mix(vec3(.3, .42, .55), vec3(.62, .63, .64), step(.4, h12(vec2(sd, 9.)))); if (bs == 8.) c = vec3(.82); if (bs == 10.) c = vec3(.3, .26, .22);
    col = c * (.8 + .3 * grime) * mix(.86, 1., ln); return; }
  float fh = 3., bw = 3.4, ww = .5, wh = .5, sill = .3; vec3 wall = vec3(.7), glass = vec3(.36, .43, .48); bool curtain = false; float r1 = h12(vec2(sd * 97., 1.)), r2 = h12(vec2(sd * 97., 2.)), r3 = h12(vec2(sd * 97., 3.));
  if (st == 0.) { curtain = true; fh = 4.1; bw = r1 < .35 ? 1.5 : r1 < .7 ? 3. : 2.2; glass = pal(r2, vec3(.38, .5, .6), vec3(.5, .56, .6), vec3(.36, .5, .5), vec3(.56, .52, .46)); wall = pal(r3, vec3(.62, .64, .66), vec3(.3, .33, .36), vec3(.78, .79, .8), vec3(.45, .42, .38)); }
  else if (st == 1.) { fh = 3.9; bw = r1 < .5 ? 3.2 : 1.9; ww = .7; wh = .56; sill = .26; wall = pal(r2, vec3(.74, .7, .63), vec3(.62, .62, .62), vec3(.82, .81, .78), vec3(.55, .47, .41)); }
  else if (st == 2. || st == 12.) { bw = 3.5; ww = .5; wh = .52; wall = pal(r2, vec3(.86, .81, .73), vec3(.8, .72, .64), vec3(.84, .84, .82), vec3(.72, .66, .62)); float bandC = step(.5, r3) * band(fract(u / W), .4, .6, .01); wall = mix(wall, pal(r1, vec3(.62, .42, .34), vec3(.5, .5, .52), vec3(.7, .56, .42), vec3(.45, .4, .38)), max(bandC, step(v, 12.) * .8)); }
  else if (st == 3.) { wall = pal(r2, vec3(.8, .77, .71), vec3(.77, .7, .62), vec3(.74, .76, .74), vec3(.84, .78, .68)); }
  else if (st == 4.) { fh = 3.05; bw = 3.1; ww = .48; wh = .5; wall = pal(r2, vec3(.8, .74, .68), vec3(.84, .82, .76), vec3(.72, .56, .5), vec3(.68, .74, .72)); if (r3 > .8) wall = vec3(.86, .7, .62); vec2 tl = abs(fract(vU * vec2(9., 14.)) - .5); wall *= mix(1., .9, smoothstep(.42, .5, max(tl.x, tl.y)) * smoothstep(22., 6., dist)); }
  else if (st == 5.) { fh = 5.2; bw = 6.; ww = .84; wh = .62; sill = .16; wall = pal(r2, vec3(.86, .85, .82), vec3(.4, .4, .42), vec3(.78, .7, .6), vec3(.68, .7, .72)); }
  else if (st == 6.) { fh = 4.4; bw = 4.; ww = .82; wh = .42; sill = .36; wall = pal(r2, vec3(.84, .83, .79), vec3(.72, .74, .74), vec3(.8, .76, .68), vec3(.64, .68, .72)); }
  else if (st == 7.) { fh = 3.7; bw = 3.6; ww = .72; wh = .5; sill = .28; wall = pal(r2, vec3(.86, .84, .8), vec3(.72, .42, .34), vec3(.84, .78, .66), vec3(.76, .78, .78)); }
  else if (st == 8.) { // 雨棚的压边和滴水槽
    float lip = smoothstep(.065,.085,v) * (1. - smoothstep(H-.075,H-.05,v));
    vec3 frame = mix(vec3(.085,.21,.22),vec3(.15,.24,.34),r1);
    col = mix(frame,vec3(.79,.85,.83),lip) * (.87 + .18*grime);
    fR = .48;
    return;
  }
  else if (st == 9.) { wall = vec3(.84, .85, .86); fR = .45; col = wall * (.88 + .14 * grime); col *= mix(1., .9, step(.97, fract(v / 2.4))); if (band(v, H * .6, H * .68, .05) > .5) col = vec3(.2, .4, .6); return; }
  else if (st == 10.) { wall = v < H * .75 ? vec3(.62, .3, .22) : vec3(.28, .3, .24); bw = 3.2; ww = .3; }
  else if (st == 11.) { fh = 3.3; bw = 4.5; ww = .86; wh = .78; sill = .1; wall = vec3(.6, .59, .56); }
  float nb = max(1., floor(W / bw + .5)), nf = max(1., floor(H / fh + .5)); if (st == 12.) nf = max(1., floor(H / 3. + .5)); vec2 cs = vec2(W / nb, H / nf), c = vU / cs, id = floor(c), f = c - id, fw = clamp(fwidth(c), vec2(1e-4), vec2(1.)); float far = smoothstep(.3, .85, max(fw.x, fw.y)), rnd = h12(id + sd * 511.), rn2 = h12(id * 1.7 + sd * 91. + 4.);
  bool gf = v < min(4.3, H) && id.y < 1.5 && st != 12.; vec3 V = normalize(vWP - cameraPosition), Nw = normalize(vWN), Tw = vec3(Nw.z, 0., -Nw.x), dr = vec3(dot(V, Tw), V.y, max(-dot(V, Nw), .02));
  float cls = (st == 0. || st == 1. || st == 6. || st == 7.) ? uLit.x : st == 5. ? uLit.z : uLit.y; if (st == 11.) cls *= .06; if (abs(sd - .1835) < 1e-4) cls *= .55; bool lit = rnd < cls; if (st < 1.5 && lit == false && h12(vec2(id.y, sd * 77.)) < cls * .5) lit = rn2 < .85; vec3 lamp = (st < 1.5 || st > 4.5 && st < 8.) ? mix(vec3(1., .82, .58), vec3(.84, .93, 1.), rn2 * rn2) : mix(vec3(1., .72, .42), vec3(1., .92, .78), rn2);
  vec3 wcol = wall * (.8 + .26 * grime), gcol; float gm; if (st == 3. || st == 4. || st == 6.) wcol *= 1. - .3 * smoothstep(.55, .9, vn(vec2(u * 1.6, v * .09) + sd * 40.)); wcol *= 1. - .22 * exp(-v * .7);
  if (st == 12.) { // 阳台凸体：楼板、栏板、内凹
    float slab = 1. - smoothstep(.07 - fw.y, .07 + fw.y, f.y), rail = band(f.y, .07, .38, fw.y), gl = step(.45, r3); float bars = gl > .5 ? .25 : mix(band(fract(u * 7.), .3, .62, .1), .45, smoothstep(12., 40., dist)); vec3 inn = vec3(.16, .15, .14) * mix(1., .6, f.y); bool on = rnd < cls * 1.1; if (on) fE = lamp * (.2 + .75 * band(f.y, .4, .95, .06)) * uNight * .8;
    vec3 rc = gl > .5 ? vec3(.3, .4, .42) : wcol * .9; col = mix(inn, rc, rail * (gl > .5 ? .75 : bars)); col = mix(col, wcol, slab); if (gl > .5) fR = mix(.85, .15, rail); fE *= 1. - slab; col = mix(col, wcol * .62, far * .6); return; }
  if (curtain) {
    float mu = r1 < .7 ? .035 : .06, span = r3 < .4 ? .24 : .1; vec2 e = min(f, 1. - f) * cs, aw = fw * cs * .7; float fx = 1. - smoothstep(mu - aw.x * .5, mu + aw.x, e.x), fy = 1. - smoothstep(.04, .04 + aw.y, e.y), sp = 1. - smoothstep(span - fw.y, span + fw.y, f.y); if (r3 > .4 && r3 < .6) { sp = max(sp, 1. - smoothstep(.34 - fw.y, .34 + fw.y, f.y)); }
    float frame = max(fx, fy * .8) * (1. - far); gm = 1. - frame; float jit = (rnd - .5); fN = Tw * jit * .02 + vec3(0., (rn2 - .5) * .016, 0.); vec3 g = glass * (.8 + .3 * rnd * (1. - far * .7)); g = mix(g, g * .72 + wall * .06, sp * .8); if (r1 > .7) { float fin = 1. - smoothstep(.1, .1 + aw.x, e.x); wcol = wall * 1.05; frame = max(frame, fin * .9 * (1. - far * .7)); gm = 1. - frame; }
    col = mix(wcol, g, gm); fM = gm * .88; fR = mix(.5, .07 + .1 * far, gm); if (gf) { fE += room(vec2(fract(u / 8.) * 8., v), vec2(8., 4.6), dr, floor(u / 8.) + sd * 99., 1., vec3(1., .9, .72)) * (.12 + .75 * uNight) * gm; fM *= .55; }
    else if (lit) { vec2 rs = vec2(cs.x * 2., cs.y); vec2 rp = vec2(fract(c.x * .5) * rs.x, f.y * cs.y); vec3 rr = dist < 170. ? room(rp, rs, dr, floor(c.x * .5) + id.y * 57. + sd * 999., 1., lamp) : lamp * .3; fE += mix(rr, lamp * .27, smoothstep(110., 170., dist)) * gm * (1. - sp * .85) * uNight * 1.05; }
    if (v > H - 1.2) { col = wall; fM = .3; fR = .4; fE = vec3(0.); }
    if (uShow > .01 && H > 95.) { // 灯光秀：轮廓灯与流动的点阵
      float edge = (1. - smoothstep(.12, .3 + fwidth(u), min(u, W - u))), crown = smoothstep(H - 9., H - 1., v); vec3 hue = .5 + .5 * cos(6.283 * (vec3(0., .33, .67) + sd + uTime * .02)); hue = mix(hue, pal(r2, vec3(1., .85, .6), vec3(.5, .8, 1.), vec3(1.), vec3(1., .5, .35)), .6); fE += hue * (edge * .9 * step(.35, r3) + crown * .55 * step(.3, r1)) * uShow;
      if (r2 > .72 && H > 130.) { float wv = sin(v * .06 - uTime * 1.1 + sin(u * .12 + uTime * .3) * 1.6); fE += hue * smoothstep(.35, 1., wv) * .5 * uShow * (.35 + .65 * step(.5, fract(c.x))) * gm; } }
    return; }
  if (gf && (st == 1. || st == 5. || st == 7.)) { // 首层大堂
    float n = max(1., floor(W / 4. + .5)), bx = u / (W / n), fx = fract(bx), wx = fwidth(bx); gm = band(fx, .07, .93, wx) * band(v, .12, 3.7, fwidth(v)); vec3 rr = room(vec2(fx * 4., v), vec2(4., 4.2), dr, floor(bx) + sd * 77., 1., vec3(1., .9, .74)); col = mix(wcol, vec3(.2, .24, .26), gm); fE = rr * gm * mix(.14, .9, uNight) * step(h12(vec2(floor(bx), sd)), .25 + uLit.z); fM = gm * .5; fR = mix(.8, .08, gm); return; }
  if (gf && (st == 2. || st == 3. || st == 4.)) { // 首层商铺：玻璃门面或卷帘
    float n = max(1., floor(W / 5.2)), bx = u / (W / n), fx = fract(bx), k = h12(vec2(floor(bx), sd * 37.)), wx = fwidth(bx), wv = fwidth(v); float op = band(fx, .06, .94, wx) * band(v, .02, 2.75, wv); bool open = k < uLit.z * .9 + .1; vec3 rr = room(vec2(fx * W / n, v), vec2(W / n, 3.1), dr, floor(bx) + sd * 55., 1., mix(vec3(1., .86, .66), vec3(.95, .98, 1.), k)); float mul = 1. - band(fract(fx * 3.), .0, .04, wx) * .6; vec3 sh = vec3(.52, .54, .55) * (.8 + .2 * step(.5, fract(v * 7.)));
    if (open) { col = mix(wcol, rr * .5, op); fE = rr * op * mul * mix(.3, 1.05, uNight); fR = mix(.85, .15, op); } else col = mix(wcol, sh, op); return; }
  float win = band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x) * band(f.y, sill, sill + wh, fw.y); vec2 q = (f - vec2(.5 - ww * .5, sill)) / vec2(ww, wh); float fr = max(band(fract(q.x * 2. + .5), .47, .53, fw.x * 2.), max(1. - band(q.x, .04, .96, fw.x), 1. - band(q.y, .05, .95, fw.y))) * (1. - far); if (v > H - .9 && st != 6.) win = 0.;
  if (st == 11.) { vec3 net = vec3(.18, .42, .28) * (.8 + .3 * vn(vU * vec2(.6, .2))); bool wrap = h12(vec2(floor(v / 26.), sd)) < .55; col = mix(wcol * .9, vec3(.1), win); if (wrap) { col = net; } if (lit && uNight > .3) fE = vec3(1., .8, .5) * win * .3; return; }
  float shade = win * smoothstep(sill + wh, sill + wh - .12, f.y); gcol = mix(vec3(.1, .12, .13), glass * .6, .5) * (.8 + .5 * rnd); float cur = step(.45, rn2) * step(q.x, .2 + .4 * rnd) * .8; gcol = mix(gcol, vec3(.55, .5, .44) * (.4 + .6 * rnd), cur * (1. - far)); gcol = mix(gcol, vec3(.72), fr); gm = win * (1. - max(fr, cur * .7));
  vec3 base = wcol; float below = band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x) * band(f.y, sill - .04, sill, fw.y); base *= 1. + below * .15; base *= 1. - .35 * band(f.y, sill + wh, sill + wh + .03, fw.y) * band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x); if (st == 7. || st == 5.) base = mix(base, wall * 1.1, band(f.y, .9, 1., fw.y)); if (st == 1. && r3 > .5) base = mix(base, wall * .75, step(.93, max(f.x, 1. - f.x)));
  col = mix(base, gcol, win); fR = mix(.88, .12, gm); fM = gm * .55;
  if (st == 4. || (st == 3. && r3 > .5)) { float cage = max(band(fract(q.x * 7.), .38, .62, .12), band(fract(q.y * 4.), .42, .58, .08)) * win * smoothstep(34., 12., dist); col = mix(col, vec3(.62, .64, .65), cage * .8); gm *= 1. - cage; fM *= 1. - cage; }
  if (lit && win > 0.) { vec3 rr = dist < 130. ? room(vec2(f.x * cs.x, f.y * cs.y), cs, dr, id.x + id.y * 57. + sd * 999., 1., lamp) : lamp * .4; fE = mix(rr, lamp * (.34 + .2 * rn2), max(cur, smoothstep(80., 130., dist))) * win * (1. - fr * .8) * uNight * 1.1; }
}`;
export function facadeMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 }); m.envMapIntensity = 1.5;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, env);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 fa; attribute vec2 guv; flat varying vec4 vF; varying vec2 vU; varying vec3 vWP; varying vec3 vWN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvF = fa; vU = guv; vWP = (modelMatrix * vec4(position, 1.)).xyz; vWN = normal;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + FACADE).replace('#include <color_fragment>', '{ vec3 c = vec3(.7); facade(c); diffuseColor.rgb = c; }').replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(fR, fR * .7, uWet);').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = fM;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nif (fM > .3) { normal = normalize(normal + (viewMatrix * vec4(fN, 0.)).xyz); vec3 Rw = reflect(normalize(vWP - cameraPosition), normalize(vWN)); float city = smoothstep(.0, .22, Rw.y + .1 * (vn(vec2(atan(Rw.x, Rw.z) * 14., 1.)) - .5) - .04); diffuseColor.rgb *= mix(.42, 1., city); }')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += fE + roadLight(vWP, diffuseColor.rgb);');
  };
  return m;
}

// ================================================================ 小件
/** 顶点色材质，颜色存成 0..255 */
export const bitsMaterial = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
export const railMaterial = () => new THREE.MeshStandardMaterial({ map: T.railTex(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.3 });

/** 工作线程产出的数组 → BufferGeometry */
export function toGeometry(m: { pos: Float32Array; nor: Int8Array; idx: Uint16Array | Uint32Array; [k: string]: ArrayBufferView }, uvName = 'guv'): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3)); g.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(m.nor, 4), 3, 0, true)); g.setIndex(new THREE.BufferAttribute(m.idx, 1));
  if (m.uv) g.setAttribute(uvName, new THREE.BufferAttribute(m.uv as Float32Array, 2)); if (m.fa) g.setAttribute('fa', new THREE.BufferAttribute(m.fa as Float32Array, 4)); if (m.surf) g.setAttribute('surf', new THREE.BufferAttribute(m.surf as Uint8Array, 1)); if (m.col) g.setAttribute('color', new THREE.BufferAttribute(m.col as Uint8Array, 3, true)); return g;
}
