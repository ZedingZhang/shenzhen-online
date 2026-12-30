// 城市的几种核心材质：地面（纹理数组，一次绘制画完所有地表）、楼宇立面（全程序化）、标线、小件。
import * as THREE from 'three';
import * as T from '../engine/textures';
import { fractal } from '../engine/textures';
import { LAMP_GLSL, type LampField } from './lampField';
import { RAIN_COVER, SHELTER_WET, type RainCover } from './rainCover';
import { roadLights, LIGHT_GLSL } from './roadLights';

/** 所有城市材质共用的随时间变化的参数 */
export const env = { ...roadLights, uRain: { value: 0 }, uWet: { value: 0 }, uTime: { value: 0 }, uNight: { value: 0 }, /** 写字楼、住宅、商铺的亮灯比例 */ uLit: { value: new THREE.Vector3(0.5, 0.5, 0.5) }, uShow: { value: 0 } };

export const NOISE = /* glsl */ `
float h12(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h12(i), h12(i+vec2(1,0)), f.x), mix(h12(i+vec2(0,1)), h12(i+vec2(1,1)), f.x), f.y); }`;

// ================================================================ 地面
const L = { asphalt: 0, paving: 1, plaza: 2, grass: 3, forest: 4, concrete: 5, dirt: 6, sand: 7, rubber: 8, turf: 9, court: 10, stone: 11, tile: 12 };
/** 每种地表：纹理层、重复尺寸（米，须能整除 384）、染色 */
const SURF: [number, number, number][] = [
  [L.plaza, 4, 0xd0cdc7], [L.asphalt, 6, 0xd9d7d3], [L.paving, 3, 0xdcd8d2], [L.paving, 3, 0xe2d6ca], [L.grass, 6, 0xdfeccf], [L.asphalt, 6, 0x4a7a90], [L.turf, 12, 0xffffff], [L.court, 4, 0x4f86a8], [L.rubber, 3, 0xffffff], [L.plaza, 4, 0xece9e3], [L.asphalt, 6, 0xe2e0dd], [L.sand, 6, 0xffffff], [L.tile, 4, 0x7fd8ee],
  [L.grass, 6, 0xe6f0d4], [L.forest, 8, 0xe2ecd2], [L.dirt, 8, 0xffffff], [L.concrete, 6, 0xb6b4ae], [L.plaza, 4, 0xd2ccc2], [L.grass, 6, 0xb6c8a4], [L.grass, 6, 0xe2e4b4], [L.asphalt, 6, 0x4a7a90],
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
        if (vS == 1 || vS == 10) { // 混入另一种尺度，远处看不出 6 米一格的重复
          tx.rgb = mix(tx.rgb, texture(tMap, vec3(vG.yx * rep * .28 + .37, tn.w)).rgb * (.84 + macro * .3), .5 * smoothstep(5., 32., dist));
          float st = vn(vW.xz * .7) * vn(vW.xz * .09); tx.rgb *= 1.06 - st * .26;
        } else if (vS == 30) { // 花岗岩路缘石，一米一块
          float gap = abs(fract(vG.x) - .5), j = smoothstep(.485 - fwidth(vG.x), .497, gap) * (1. - smoothstep(.1, .4, fwidth(vG.x)));
          tx.rgb *= (.9 + .2 * h12(vec2(floor(vG.x), 3.))) * (1. - .5 * j);
        } else if (vS == 2) tx.rgb *= .92 + .14 * vn(vW.xz * .45);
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
          float k = (1. - gPud * .91) * (1. - smoothstep(vS == 1 ? 5. : 12., vS == 1 ? 40. : 90., dist)) * .8;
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
  float fh = 3., bw = 3.4, ww = .5, wh = .5, sill = .3; vec3 wall = vec3(.7), glass = vec3(.36, .43, .48); bool curtain = false; float gk = .5, bay = 0., acs = 0., r1 = h12(vec2(sd * 97., 1.)), r2 = h12(vec2(sd * 97., 2.)), r3 = h12(vec2(sd * 97., 3.));
  if (st == 0.) { curtain = true; fh = 4.1; bw = r1 < .35 ? 1.5 : r1 < .7 ? 3. : 2.2; glass = pal(r2, vec3(.38, .5, .6), vec3(.5, .56, .6), vec3(.36, .5, .5), vec3(.56, .52, .46)); wall = pal(r3, vec3(.62, .64, .66), vec3(.3, .33, .36), vec3(.78, .79, .8), vec3(.45, .42, .38)); }
  else if (st == 1.) { // 石材竖柱夹玻璃带、横向带窗、方窗三种
    fh = 3.9; wall = pal(r2, vec3(.8, .74, .64), vec3(.66, .66, .65), vec3(.84, .82, .78), vec3(.6, .53, .46)); glass = pal(h12(vec2(sd * 97., 4.)), vec3(.26, .43, .66), vec3(.34, .5, .56), vec3(.3, .4, .5), vec3(.36, .52, .5)); gk = .85;
    if (r1 < .42) { bw = 2.7; ww = .66; wh = .97; sill = .015; } else if (r1 < .66) { bw = 2.6; ww = 1.02; wh = .5; sill = .3; } else { bw = r1 < .85 ? 3.2 : 1.9; ww = .7; wh = .58; sill = .24; } }
  else if (st == 2. || st == 12.) { bw = 3.5; ww = r1 < .6 ? .56 : .46; wh = r1 < .6 ? .58 : .5; sill = r1 < .6 ? .24 : .3; bay = step(r1, .6); acs = 1.; wall = pal(r2, vec3(.86, .79, .67), vec3(.81, .72, .61), vec3(.86, .84, .79), vec3(.74, .69, .62)); glass = pal(h12(vec2(sd * 97., 4.)), vec3(.32, .46, .5), vec3(.32, .45, .4), vec3(.36, .43, .49), vec3(.42, .44, .4)); gk = .7; float bandC = step(.5, r3) * band(fract(u / W), .4, .6, .01); wall = mix(wall, pal(r1, vec3(.62, .42, .34), vec3(.5, .5, .52), vec3(.7, .56, .42), vec3(.45, .4, .38)), max(bandC, step(v, 12.) * .8)); }
  else if (st == 3.) { acs = step(.4, r1); wall = pal(r2, vec3(.82, .78, .7), vec3(.78, .7, .6), vec3(.76, .77, .74), vec3(.85, .77, .64)); glass = r1 < .5 ? vec3(.29, .43, .37) : vec3(.36, .43, .46); gk = .65; }
  else if (st == 4.) { fh = 3.05; bw = 3.1; ww = .48; wh = .5; wall = pal(r2, vec3(.85, .83, .78), vec3(.86, .8, .7), vec3(.8, .7, .64), vec3(.74, .78, .74)); if (r3 > .86) wall = vec3(.7, .5, .43); glass = r1 < .62 ? vec3(.16, .46, .33) : r1 < .85 ? vec3(.3, .42, .46) : vec3(.2, .34, .5); gk = .8; }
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
  if (st == 2. || st == 3. || st == 4.) { // 瓷砖勾缝，走近才看得清
    vec2 tq = vU * (st == 4. ? vec2(4.4, 13.) : vec2(10.5, 10.5)), tw = fwidth(tq), tl = abs(fract(tq) - .5); float ta = 1. - smoothstep(.16, .45, max(tw.x, tw.y));
    if (ta > .01) wall *= mix(1., (.96 + .08 * h12(floor(tq))) * mix(1., .72, max(smoothstep(.46 - tw.x, .49, tl.x), smoothstep(.44 - tw.y, .48, tl.y))), ta); }
  float nb = max(1., floor(W / bw + .5)), nf = max(1., floor(H / fh + .5)); if (st == 12.) nf = max(1., floor(H / 3. + .5)); vec2 cs = vec2(W / nb, H / nf), c = vU / cs, id = floor(c), f = c - id, fw = clamp(fwidth(c), vec2(1e-4), vec2(1.)); float far = smoothstep(.3, .85, max(fw.x, fw.y)), rnd = h12(id + sd * 511.), rn2 = h12(id * 1.7 + sd * 91. + 4.);
  bool gf = v < min(4.3, H) && id.y < 1.5 && st != 12.; vec3 V = normalize(vWP - cameraPosition), Nw = normalize(vWN), Tw = vec3(Nw.z, 0., -Nw.x), dr = vec3(dot(V, Tw), V.y, max(-dot(V, Nw), .02));
  float cls = (st == 0. || st == 1. || st == 6. || st == 7.) ? uLit.x : st == 5. ? uLit.z : uLit.y; if (st == 11.) cls *= .06; if (abs(sd - .1835) < 1e-4) cls *= .55; bool lit = rnd < cls; if (st < 1.5 && lit == false && h12(vec2(id.y, sd * 77.)) < cls * .5) lit = rn2 < .85; vec3 lamp = (st < 1.5 || st > 4.5 && st < 8.) ? mix(vec3(1., .82, .58), vec3(.84, .93, 1.), rn2 * rn2) : mix(vec3(1., .72, .42), vec3(1., .92, .78), rn2);
  vec3 wcol = wall * (.8 + .26 * grime), gcol; float gm; if (st == 3. || st == 4. || st == 6.) wcol *= 1. - .3 * smoothstep(.55, .9, vn(vec2(u * 1.6, v * .09) + sd * 40.)); wcol *= 1. - .22 * exp(-v * .7);
  if (st == 12.) { // 阳台凸体。深圳的住宅大半把阳台封成窗，剩下的敞着晾衣服
    float col0 = floor((vF.x - 12.) * 50. + .5), unit = h12(vec2(id.y + col0 * 31., sd * 613.)), un2 = h12(vec2(id.y * 1.7 + 3., sd * 71. + col0)), slab = 1. - smoothstep(.06 - fw.y, .06 + fw.y, f.y), solid = step(.5, r3), side = step(W, 2.);
    bool on = unit < cls * 1.15, shut = un2 < .35 + .55 * r1; vec3 trim = r2 < .5 ? vec3(.8, .81, .8) : vec3(.3, .32, .33);
    float rail = band(f.y, .06, .36, fw.y), bars = mix(band(fract(u * 7.), .34, .62, .1), .42, smoothstep(10., 34., dist)); vec3 low = solid > .5 ? wcol * .97 : mix(glass * .6, vec3(.5, .52, .52), .45);
    if (shut) {
      float pn = side > .5 ? 1. : 4., px = fract(f.x * pn), pane = floor(f.x * pn), pw = fw.x * pn, fr0 = max(1. - band(px, .035, .965, pw), 1. - band(f.y, .39, .93, fw.y)), drape = step(.42, h12(vec2(pane * .5 + unit * 90., 2.))) * step(px, .3 + .6 * h12(vec2(pane, unit * 77.)));
      vec3 g = mix(glass * (.5 + .22 * un2), vec3(.62, .58, .5) * (.55 + .4 * un2), drape * .55); col = mix(g, trim, fr0 * (1. - far * .7)); col = mix(col, low, rail); gm = (1. - fr0) * (1. - rail);
      if (on) fE = lamp * (.17 + .2 * drape) * (.6 + .6 * un2) * gm * uNight; fM = .5 * gm * (1. - drape * .5); fR = mix(.75, .12, gm);
    } else {
      vec3 inn = wall * mix(.5, .27, f.y); float door = band(f.x, .2, .72, fw.x) * step(f.y, .8) * (1. - side); inn = mix(inn, glass * .3, door);
      float lx = floor(f.x * 9.), wash = step(.42, h12(vec2(lx + unit * 50., 5.))) * band(f.y, .82 - .3 * h12(vec2(lx, unit * 30.)), .86, fw.y) * band(fract(f.x * 9.), .1, .9, fw.x * 9.) * step(un2 * .7, .62) * (1. - side); vec3 cloth = pal(h12(vec2(lx, unit * 9.)), vec3(.78, .79, .8), vec3(.24, .3, .44), vec3(.62, .3, .28), vec3(.6, .62, .54));
      inn = mix(inn, cloth * .62, wash * (1. - far)); col = mix(inn, low, rail * (solid > .5 ? 1. : .72)); if (solid < .5 && r1 > .5) col = mix(inn, vec3(.55), rail * bars); if (on) fE = lamp * (.1 + .42 * band(f.y, .38, .95, .06)) * uNight * .8 * (1. - wash * .6); fR = .8;
    }
    fE *= 1. - slab; col = mix(col, wall * (.84 + .2 * grime), slab); fM *= 1. - slab; col = mix(col, mix(wcol * .72, glass * .5, shut ? .45 : .2), far * .55); return; }
  if (curtain) {
    float mu = r1 < .7 ? .035 : .06, span = r3 < .4 ? .24 : .1; vec2 e = min(f, 1. - f) * cs, aw = fw * cs * .7; float fx = 1. - smoothstep(mu - aw.x * .5, mu + aw.x, e.x), fy = 1. - smoothstep(.04, .04 + aw.y, e.y), sp = 1. - smoothstep(span - fw.y, span + fw.y, f.y); if (r3 > .4 && r3 < .6) { sp = max(sp, 1. - smoothstep(.34 - fw.y, .34 + fw.y, f.y)); }
    float frame = max(fx, fy * .8) * (1. - far); gm = 1. - frame; float jit = (rnd - .5); fN = Tw * jit * .02 + vec3(0., (rn2 - .5) * .016, 0.); vec3 g = glass * (.9 + .13 * rnd * (1. - far * .7)); float blind = step(.88, rn2) * step(1. - .8 * rnd, f.y) * (1. - far); g = mix(g, vec3(.6, .61, .58), blind * .26); g = mix(g, g * .72 + wall * .06, sp * .8); if (r1 > .7) { float fin = 1. - smoothstep(.1, .1 + aw.x, e.x); wcol = wall * 1.05; frame = max(frame, fin * .9 * (1. - far * .7)); gm = 1. - frame; }
    col = mix(wcol, g, gm); fM = gm * (.88 - .3 * blind); fR = mix(.5, .07 + .1 * far, gm); if (gf) { fE += room(vec2(fract(u / 8.) * 8., v), vec2(8., 4.6), dr, floor(u / 8.) + sd * 99., 1., vec3(1., .9, .72)) * (.12 + .75 * uNight) * gm; fM *= .55; }
    else if (lit) { vec2 rs = vec2(cs.x * 2., cs.y); vec2 rp = vec2(fract(c.x * .5) * rs.x, f.y * cs.y); vec3 rr = dist < 170. ? room(rp, rs, dr, floor(c.x * .5) + id.y * 57. + sd * 999., 1., lamp) : lamp * .3; fE += mix(rr, lamp * .27, smoothstep(110., 170., dist)) * gm * (1. - sp * .85) * uNight * 1.05; }
    if (v > H - 1.2) { col = wall; fM = .3; fR = .4; fE = vec3(0.); }
    if (uShow > .01 && H > 95.) { // 灯光秀：轮廓灯与流动的点阵
      float edge = (1. - smoothstep(.12, .3 + fwidth(u), min(u, W - u))), crown = smoothstep(H - 9., H - 1., v); vec3 hue = .5 + .5 * cos(6.283 * (vec3(0., .33, .67) + sd + uTime * .02)); hue = mix(hue, pal(r2, vec3(1., .85, .6), vec3(.5, .8, 1.), vec3(1.), vec3(1., .5, .35)), .6); fE += hue * (edge * .9 * step(.35, r3) + crown * .55 * step(.3, r1)) * uShow;
      if (r2 > .72 && H > 130.) { float wv = sin(v * .06 - uTime * 1.1 + sin(u * .12 + uTime * .3) * 1.6); fE += hue * smoothstep(.35, 1., wv) * .5 * uShow * (.35 + .65 * step(.5, fract(c.x))) * gm; } }
    return; }
  if (gf && (st == 1. || st == 5. || st == 7.)) { // 首层大堂
    float n = max(1., floor(W / 4. + .5)), bx = u / (W / n), fx = fract(bx), wx = fwidth(bx); gm = band(fx, .07, .93, wx) * band(v, .12, 3.7, fwidth(v)); vec3 rr = room(vec2(fx * 4., v), vec2(4., 4.2), dr, floor(bx) + sd * 77., 1., vec3(1., .9, .74)); col = mix(wcol, vec3(.2, .24, .26), gm); fE = rr * gm * mix(.2, .9, uNight) * step(h12(vec2(floor(bx), sd)), .25 + uLit.z); fM = gm * .62; float mull = max(band(fract(fx * 2.), .0, .035, wx * 2.), band(v, 2.62, 2.7, fwidth(v))) * gm; col = mix(col, vec3(.42, .43, .44), mull * .8); fE *= 1. - mull; fR = mix(.8, .08, gm); return; }
  if (gf && (st == 2. || st == 3. || st == 4.)) { // 首层商铺：玻璃门面或卷帘
    float n = max(1., floor(W / 5.2)), bx = u / (W / n), fx = fract(bx), sid = floor(bx), k = h12(vec2(sid, sd * 37.)), k2 = h12(vec2(sid + 5., sd * 83.)), wx = fwidth(bx), wv = fwidth(v); float op = band(fx, .05, .95, wx) * band(v, .02, 2.72, wv); bool open = k < uLit.z * .9 + .1; vec3 rr = room(vec2(fx * W / n, v), vec2(W / n, 3.1), dr, sid + sd * 55., 1., mix(vec3(1., .86, .66), vec3(.95, .98, 1.), k));
    vec3 board = k2 < .24 ? vec3(.66, .06, .06) : k2 < .4 ? vec3(.05, .38, .2) : k2 < .54 ? vec3(.07, .24, .5) : k2 < .66 ? vec3(.8, .34, .06) : k2 < .84 ? vec3(.82, .81, .77) : vec3(.11, .11, .12); float fascia = band(fx, .012, .988, wx) * band(v, 2.76, 3.86, wv), lip = band(v, 2.76, 2.84, wv) + band(v, 3.79, 3.86, wv); col = mix(wcol, board * (.92 + .1 * grime) * (1. - .35 * lip), fascia); fE = board * fascia * uNight * .35 * float(open); fR = mix(.85, .42, fascia);
    if (open) { // 门脸：两扇推拉门、金属框和贴在玻璃上的海报
      float pn = 4., px = fract(fx * pn), pane = floor(fx * pn), bar = max(1. - band(px, .03, .97, wx * pn), band(v, 2.18, 2.26, wv)); vec2 gp = vec2(fx * W / n * 7.5 + 3. * h12(vec2(floor(v * 3.1), sid)), v * 3.1), gi = floor(gp); float goods = step(v, 1.9) * step(.38, h12(vec2(pane + sid * 3., sd * 29.))) * band(fract(gp.x), .06, .94, fwidth(gp.x)) * band(fract(gp.y), .1, .78, fwidth(gp.y)); vec3 stock = pal(h12(gi + sid * 13.), vec3(.46, .24, .19), vec3(.52, .45, .28), vec3(.26, .34, .36), vec3(.5, .48, .45)) * (.7 + .5 * h12(gi * 1.7 + sid)); // 货架
      rr = mix(rr * .72, stock * .8, goods * .8); vec3 inside = mix(rr * .5, vec3(.4, .43, .44), bar * .85); float ph = h12(vec2(pane + sid * 7., sd * 19.)), poster = step(ph, .22) * band(px, .24, .76, wx * pn) * band(v, 1.05, 1.85, wv);
      inside = mix(inside, pal(ph / .22, vec3(.72, .12, .1), vec3(.85, .68, .2), vec3(.82, .82, .78), vec3(.14, .4, .3)), poster); inside = mix(inside, board * .5, step(v, .28) * step(.5, k)); col = mix(col, inside, op); fE = mix(fE, rr * (1. - bar * .85) * (1. - poster * .75) * mix(.16, .95, uNight), op); fR = mix(fR, .12, op); fM = op * .45 * (1. - bar) * (1. - poster);
    } else { vec3 sh = vec3(.52, .54, .55) * (.78 + .22 * smoothstep(.1, .5, abs(fract(v * 9.) - .5))) * (.9 + .16 * grime); col = mix(col, sh, op); }
    return; }
  float win = band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x) * band(f.y, sill, sill + wh, fw.y); vec2 q = (f - vec2(.5 - ww * .5, sill)) / vec2(ww, wh); float fr = max(band(fract(q.x * 2. + .5), .47, .53, fw.x * 2.), max(1. - band(q.x, .04, .96, fw.x), 1. - band(q.y, .05, .95, fw.y))) * (1. - far); if (v > H - .9 && st != 6.) win = 0.;
  if (st == 11.) { vec3 net = vec3(.2, .37, .28) * (.8 + .3 * vn(vU * vec2(.6, .2))); bool wrap = h12(vec2(floor(v / 26.), sd)) < .55; col = mix(wcol * .9, vec3(.1), win); if (wrap) { col = net; } if (lit && uNight > .3) fE = vec3(1., .8, .5) * win * .3; return; }
  float shade = win * smoothstep(sill + wh, sill + wh - .12, f.y); gcol = mix(vec3(.1, .12, .13), glass * .72, gk) * (.8 + .4 * rnd); float cur = step(.45, rn2) * step(q.x, .2 + .4 * rnd) * .8; gcol = mix(gcol, vec3(.55, .5, .44) * (.4 + .6 * rnd), cur * (1. - far)); gcol = mix(gcol, vec3(.72), fr); gm = win * (1. - max(fr, cur * .7)); if (st == 1. && r1 < .42) gcol = mix(gcol, glass * .42, step(f.y, .24) * .7);
  vec3 base = wcol; float below = band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x) * band(f.y, sill - .04, sill, fw.y); base *= 1. + below * .15; base *= 1. - .35 * band(f.y, sill + wh, sill + wh + .03, fw.y) * band(f.x, .5 - ww * .5, .5 + ww * .5, fw.x); if (st == 7. || st == 5.) base = mix(base, wall * 1.1, band(f.y, .9, 1., fw.y)); if (st == 1. && r3 > .5) base = mix(base, wall * .75, step(.93, max(f.x, 1. - f.x)));
  if (bay > .5) { // 飘窗：挑出的窗台和窗顶板，下方落一道影
    float bx = band(f.x, .5 - ww * .56, .5 + ww * .56, fw.x); base = mix(base, wall * 1.08, bx * max(band(f.y, sill - .05, sill, fw.y), band(f.y, sill + wh, sill + wh + .05, fw.y))); base *= 1. - .34 * bx * band(f.y, sill - .13, sill - .05, fw.y); }
  if (acs > .5 && v > 4.) { // 窗侧的空调位，外面罩着百叶
    float ax = .5 + ww * .5 + (.5 - ww * .5) * .5, aw = (.5 - ww * .5) * .4, nich = band(f.x, ax - aw, ax + aw, fw.x) * band(f.y, .08, .36, fw.y) * step(.5, fract(id.x * .5 + .25)); float lv = smoothstep(.2, .4, abs(fract(f.y * 26.) - .5)); base = mix(base, mix(wall * .42, wall * .86, mix(lv, .6, smoothstep(.12, .4, fw.y * 26.))), nich * (1. - far)); }
  if (st == 2. || st == 3.) base *= 1. - .13 * band(f.y, .0, .03, fw.y); if (st == 4. || st == 3.) base = mix(base, base * vec3(.76, .66, .56), .55 * band(f.x, .5 - ww * .5, .5 + ww * .5, .02) * smoothstep(sill - .26, sill, f.y) * step(f.y, sill) * smoothstep(.35, .8, vn(vec2(u * 9., id.y * 3. + sd * 50.))));
  col = mix(base, gcol, win); fR = mix(.88, .12, gm); fM = gm * (st == 1. ? .78 : .55);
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
