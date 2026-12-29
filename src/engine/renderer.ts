// 渲染管线：多重采样 HDR 场景 → 环境光遮蔽（GTAO）→ 空气透视 / 薄雾 / 光束 → 泛光 → 色调映射与调色。
import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { setAnisotropy } from './textures';
import { WET_ROAD } from './wetRoad';

export type Quality = 'low' | 'medium' | 'high';
interface Preset { dpr: number; shadow: number; shadowRange: number; farShadow: number; msaa: number; bloom: boolean; ao: number; shafts: boolean; reflect: boolean; grass: number; treeRange: number; crowd: number; rigs: number; /** 细节瓦片半径 */ near: number; cars: number; label: string }
/** ao：遮蔽图相对画面的比例，0 为关闭；farShadow：远处阴影级的贴图边长，0 为只有近处一级 */
export const QUALITY: Record<Quality, Preset> = {
  low: { dpr: 0.85, shadow: 1536, shadowRange: 70, farShadow: 0, msaa: 0, bloom: false, ao: 0, shafts: false, reflect: false, grass: 0, treeRange: 40, crowd: 40, rigs: 6, near: 480, cars: 40, label: '流畅' },
  medium: { dpr: 1, shadow: 3072, shadowRange: 60, farShadow: 2048, msaa: 4, bloom: true, ao: 0.5, shafts: true, reflect: true, grass: 0.45, treeRange: 70, crowd: 80, rigs: 10, near: 700, cars: 80, label: '均衡' },
  high: { dpr: 1.5, shadow: 4096, shadowRange: 62, farShadow: 4096, msaa: 4, bloom: true, ao: .75, shafts: true, reflect: true, grass: 1, treeRange: 110, crowd: 120, rigs: 12, near: 900, cars: 120, label: '精细' },
};
/** 室外大气参数，由 Sky 每帧更新；室内不传 */
export interface Atmo { sun: THREE.Vector3; sunCol: THREE.Color; scatter: number; shaft: number; mist: number; mistCol: THREE.Color; wet: number }

// ---------------------------------------------------------------- 两级阴影
// 场景里有两盏投影平行光时，第二盏只提供远处阴影：近处用第一张图，边缘过渡到第二张。
{
  const chunk = THREE.ShaderChunk as Record<string, string>, src = chunk.lights_fragment_begin, head = '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )', i = src.indexOf(head);
  if (i < 0) throw new Error('three.js 光照着色器结构有变化，两级阴影无法接入');
  const S = (k: number) => `getShadow( directionalShadowMap[ ${k} ], directionalLightShadows[ ${k} ].shadowMapSize, directionalLightShadows[ ${k} ].shadowIntensity, directionalLightShadows[ ${k} ].shadowBias, directionalLightShadows[ ${k} ].shadowRadius, vDirectionalShadowCoord[ ${k} ] )`;
  chunk.lights_fragment_begin = src.slice(0, i) + `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct ) && defined( USE_SHADOWMAP ) && ( NUM_DIR_LIGHT_SHADOWS == 2 )
  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  if ( receiveShadow ) {
    vec2 e0 = abs( vDirectionalShadowCoord[ 0 ].xy - .5 ) * 2., e1 = abs( vDirectionalShadowCoord[ 1 ].xy - .5 ) * 2.;
    float k0 = smoothstep( .84, .97, max( e0.x, e0.y ) ), s0 = 1., s1 = 1.;
    if ( k0 < 1. ) s0 = ${S(0)};
    if ( k0 > 0. ) s1 = mix( ${S(1)}, 1., smoothstep( .85, .98, max( e1.x, e1.y ) ) );
    directLight.color *= mix( s0, s1, k0 );
  }
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#elif ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )` + src.slice(i + head.length);
}

// [1, 2, 1] 卷积按当前纹素内的偏移拆成两对，x、y 各两次双线性 PCF，合计 4 次阴影查询。
{
  const chunk = THREE.ShaderChunk as Record<string, string>;
  const re = /shadow = \(\s*texture\( shadowMap, vec3\( shadowCoord\.xy \+ vogelDiskSample[^;]*?\) \* 0\.2;/;
  chunk.shadowmap_pars_fragment = chunk.shadowmap_pars_fragment.replace(re, `
    vec2 sub = fract(shadowCoord.xy * shadowMapSize - .5);
    vec2 a = 3. - 2. * sub, b = 1. + 2. * sub;
    vec2 lo = (-1. + (2. - sub) / a - sub) * radius;
    vec2 hi = (1. + sub / b - sub) * radius;
    shadow = (
      a.x*a.y * texture(shadowMap, vec3(shadowCoord.xy + lo, shadowCoord.z)) +
      a.x*b.y * texture(shadowMap, vec3(shadowCoord.xy + vec2(lo.x,hi.y), shadowCoord.z)) +
      b.x*a.y * texture(shadowMap, vec3(shadowCoord.xy + vec2(hi.x,lo.y), shadowCoord.z)) +
      b.x*b.y * texture(shadowMap, vec3(shadowCoord.xy + hi, shadowCoord.z))
    ) * .0625;`);
}

// ---------------------------------------------------------------- 全屏着色器
const VS = 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const DEPTH = /* glsl */ `
uniform sampler2D tDepth; uniform vec2 uNF, uTan;
float viewZ(float d){ return 2. * uNF.x * uNF.y / (uNF.y + uNF.x - (d * 2. - 1.) * (uNF.y - uNF.x)); } // 正值，离镜头的深度
// 深度缓冲只有第 0 层，分支内不依赖屏幕空间导数。
float depthAt(vec2 uv){ return viewZ(textureLod(tDepth, uv, 0.).r); }
vec3 posAt(vec2 uv, float z){ return vec3((uv * 2. - 1.) * uTan * z, -z); }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }`;
const AO_FS = /* glsl */ `varying vec2 v; uniform vec2 uPx; ${DEPTH}
const float PI = 3.14159265;
void main(){
  float d = texture2D(tDepth, v).r, z = viewZ(d); if (d >= 1. || z > 170.) { gl_FragColor = vec4(1., z, 0., 1.); return; }
  vec3 P = posAt(v, z), V = normalize(-P);
  // 由深度重建法线：两侧取变化小的一边，轮廓处不会糊
  vec2 ex = vec2(uPx.x, 0.), ey = vec2(0., uPx.y); vec3 l = P - posAt(v - ex, depthAt(v - ex)), r = posAt(v + ex, depthAt(v + ex)) - P, b = P - posAt(v - ey, depthAt(v - ey)), t = posAt(v + ey, depthAt(v + ey)) - P;
  vec3 N = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));
  float R = mix(1.5, 3.2, smoothstep(6., 45., z)), n0 = ign(gl_FragCoord.xy), n1 = fract(n0 * 7.31 + ign(gl_FragCoord.yx + 17.)), vis = 0.;
  vec2 rad = min(R / (z * uTan * 2.), vec2(.22)); P *= .9985;
  for (int s = 0; s < 3; s++) {
    float ph = (float(s) + n0) * PI / 3.; vec2 w = vec2(cos(ph), sin(ph)); vec3 D = vec3(w, 0.), O = D - dot(D, V) * V, A = normalize(cross(D, V)), pn = N - A * dot(N, A);
    float ln = max(length(pn), 1e-4), cn = clamp(dot(pn, V) / ln, 0., 1.), n = (dot(O, pn) < 0. ? -1. : 1.) * acos(cn);
    vec2 lo = vec2(cos(n + PI * .5), cos(n - PI * .5)), hc = lo;
    for (int k = 0; k < 5; k++) {
      float q = (float(k) + n1) / 5.; vec2 o = w * rad * (q * q + .004), u0 = v + o, u1 = v - o;
      vec3 a = posAt(u0, depthAt(u0)) - P, c = posAt(u1, depthAt(u1)) - P; float la = length(a), lc = length(c);
      hc.x = max(hc.x, mix(lo.x, dot(a / la, V), clamp(1.6 - 1.6 * la / R, 0., 1.))); hc.y = max(hc.y, mix(lo.y, dot(c / lc, V), clamp(1.6 - 1.6 * lc / R, 0., 1.)));
    }
    float h1 = n + clamp(acos(clamp(hc.x, -1., 1.)) - n, 0., PI * .5), h0 = n + clamp(-acos(clamp(hc.y, -1., 1.)) - n, -PI * .5, 0.);
    vis += ln * ((cn + 2. * h0 * sin(n) - cos(2. * h0 - n)) + (cn + 2. * h1 * sin(n) - cos(2. * h1 - n))) * .25;
  }
  gl_FragColor = vec4(mix(clamp(vis / 3., 0., 1.), 1., smoothstep(90., 165., z)), z, 0., 1.);
}`;
const BLUR_FS = /* glsl */ `varying vec2 v; uniform sampler2D tAO; uniform vec2 uDir;
void main(){ vec2 c = texture2D(tAO, v).rg; float s = c.r, w = 1.; for (int i = -3; i <= 3; i++) { if (i == 0) continue; vec2 q = texture2D(tAO, v + uDir * float(i)).rg; float k = exp(-abs(q.g - c.g) * 14. / (c.g * .12 + 1.)) * (1. - abs(float(i)) * .18); s += q.r * k; w += k; } gl_FragColor = vec4(s / w, c.g, 0., 1.); }`;
/** 太阳附近的亮天空沿径向拖出光束 */
const SHAFT_FS = /* glsl */ `varying vec2 v; uniform sampler2D tScene, tDepth; uniform vec2 uSunUV; uniform float uAspect;
void main(){ vec2 d = (uSunUV - v) * .86 / 36.; float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); vec2 u = v + d * j; vec3 s = vec3(0.); float w = 1., t = 0.;
  for (int i = 0; i < 36; i++) { if (u.x > 0. && u.x < 1. && u.y > 0. && u.y < 1.) { vec2 q = (u - uSunUV) * vec2(uAspect, 1.); float m = step(1., textureLod(tDepth, u, 0.).r) * exp(-dot(q, q) * 14.); s += min(textureLod(tScene, u, 0.).rgb, vec3(4.)) * m * w; } t += w; w *= .968; u += d; }
  gl_FragColor = vec4(s / t, 1.); }`;
const COMP_FS = /* glsl */ `varying vec2 v; uniform sampler2D tScene, tAO, tShaft; uniform float uAO, uShaft, uScatter, uMist; uniform vec3 uSun, uSunCol, uMistCol, uCam; uniform mat3 uRot; ${DEPTH}
${WET_ROAD}
void main(){
  vec4 scene = texture2D(tScene, v);
  vec3 c = scene.rgb; float d = texture2D(tDepth, v).r; bool sky = d >= 1.; float z = viewZ(d);
  if (uRoad > .02 && scene.a < .99 && z < 64.) c = roadReflection(c, 1. - scene.a, z);
  if (uAO > 0. && !sky && z < 170.) {
    vec2 ao = textureLod(tAO, v, 0.).rg;
    float a = ao.x;
    // 平面直接用双线性采样，深度不连续时只取同一表面的遮蔽，避免车沿和树枝描黑边。
    if (abs(ao.y - z) > .045 + z * .025) {
      ivec2 size = textureSize(tAO, 0);
      ivec2 cell = ivec2(floor(v * vec2(size) - .5));
      float w = .001, sum = w;
      for (int j = 0; j < 4; ++j) {
        ivec2 coord = clamp(cell + ivec2(j%2, j/2), ivec2(0), size - 1);
        vec2 tap = texelFetch(tAO, coord, 0).rg;
        float k = 1. - smoothstep(0., .13 + z * .04, abs(tap.g - z));
        sum += tap.r * k; w += k;
      }
      a = sum / w;
    }
    a = mix(1., a, uAO); float l = dot(c, vec3(.3, .59, .11)); vec3 k = clamp(c * 1.6, 0., .8); // 亮部主要是直射光，少压；深色面反弹少，多压
    vec3 m = max(vec3(a), ((a * (2.0404 * k - .3324) + (-4.7951 * k + .6417)) * a + (2.7552 * k + .6903)) * a); c *= mix(m, vec3(1.), smoothstep(.5, 2.4, l) * .55); }
  if (uScatter + uMist > 0.) {
    vec3 p = posAt(v, sky ? 1. : z); float L = length(p); vec3 D = uRot * (p / L); if (sky) L = 9000.;
    float h = 34., dy = D.y / h, od = uMist * exp(-max(uCam.y, 0.) / h) * (abs(dy) > 1e-4 ? (1. - exp(-L * dy)) / dy : L); c = mix(c, uMistCol, clamp(1. - exp(-max(od, 0.)), 0., .85));
    if (!sky) c += uSunCol * pow(max(dot(D, uSun), 0.), 5.) * (1. - exp(-L * .0005)) * uScatter;
  }
  if (uShaft > 0.) c += textureLod(tShaft, v, 0.).rgb * uShaft;
  gl_FragColor = vec4(c, 1.);
}`;
const FINAL_FS = /* glsl */ `varying vec2 v; uniform sampler2D tDiffuse; uniform float uFade, uSat, uVig, uSharp; uniform vec2 uPx;
#include <common>
void main(){
  vec3 c = texture2D(tDiffuse, v).rgb;
  if (uSharp > 0.) { vec3 a = texture2D(tDiffuse, v + vec2(uPx.x, 0.)).rgb, b = texture2D(tDiffuse, v - vec2(uPx.x, 0.)).rgb, e = texture2D(tDiffuse, v + vec2(0., uPx.y)).rgb, f = texture2D(tDiffuse, v - vec2(0., uPx.y)).rgb; vec3 lo = min(c, min(min(a, b), min(e, f))), hi = max(c, max(max(a, b), max(e, f))); c = clamp(c + (c - (a + b + e + f) * .25) * uSharp, lo, hi); }
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  c = gl_FragColor.rgb; float l = dot(c, vec3(.299, .587, .114)); c = mix(vec3(l), c, uSat); c = mix(c, c * c * (3. - 2. * c), .14);
  c = mix(c * vec3(.985, .995, 1.02), c * vec3(1.015, 1.002, .975), smoothstep(.15, .8, l)); // 暗部略冷、亮部略暖
  vec2 q = v - .5; c *= 1. - uVig * smoothstep(.3, .95, length(q) * 1.25); c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.; // 抖动，消除天空色带
  gl_FragColor = vec4(c * (1. - uFade), 1.);
}`;
const quad = (fs: string, u: Record<string, unknown>, toneMapped = false) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms: Object.fromEntries(Object.entries(u).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false, toneMapped });

export class Engine {
  renderer: THREE.WebGLRenderer; camera = new THREE.PerspectiveCamera(58, 1, 0.2, 26000); quality: Quality = 'high';
  private rt!: THREE.WebGLRenderTarget; private hdr!: THREE.WebGLRenderTarget; private ao: THREE.WebGLRenderTarget[] = []; private shaft!: THREE.WebGLRenderTarget; private bloom!: UnrealBloomPass; private fsq = new FullScreenQuad();
  private nf = new THREE.Vector2(); private tan = new THREE.Vector2(); private px = new THREE.Vector2(); private aoPx = new THREE.Vector2(); private sunUV = new THREE.Vector2(); private rot = new THREE.Matrix3(); private tmp = new THREE.Vector3();
  private mAO = quad(AO_FS, { tDepth: null, uNF: this.nf, uTan: this.tan, uPx: this.px }); private mBlur = quad(BLUR_FS, { tAO: null, uDir: new THREE.Vector2() }); private mShaft = quad(SHAFT_FS, { tScene: null, tDepth: null, uSunUV: this.sunUV, uAspect: 1 });
  private mComp = quad(COMP_FS, { tScene: null, tAO: null, tShaft: null, tDepth: null, uNF: this.nf, uTan: this.tan, uAO: 0, uRoad: 0, uShaft: 0, uScatter: 0, uMist: 0, uSun: new THREE.Vector3(), uSunCol: new THREE.Color(), uMistCol: new THREE.Color(), uCam: new THREE.Vector3(), uRot: this.rot });
  readonly grade = quad(FINAL_FS, { tDiffuse: null, uFade: 0, uSat: 1.05, uVig: 0.22, uSharp: 0.3, uPx: this.px }, true); onResize: (w: number, h: number) => void = () => {};
  constructor(canvas: HTMLCanvasElement, quality: Quality = 'high') {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    const r = this.renderer; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.toneMapping = THREE.ACESFilmicToneMapping; r.info.autoReset = false; r.debug.checkShaderErrors = import.meta.env.DEV; setAnisotropy(Math.min(16, r.capabilities.getMaxAnisotropy()));
    this.build(); addEventListener('resize', () => this.resize());
  }
  private releaseTargets() {
    for (const t of [this.rt,this.hdr,this.shaft,...this.ao]) {
      t?.depthTexture?.dispose();
      t?.dispose();
    }
    this.bloom?.dispose();
  }
  releaseGraphics() {
    this.releaseTargets();
    this.fsq.dispose();
    for (const mat of [this.mAO,this.mBlur,this.mShaft,this.mComp,this.grade]) mat.dispose();
  }
  private build() {
    const q = QUALITY[this.quality];
    this.releaseTargets();
    const flat = (type: THREE.TextureDataType = THREE.HalfFloatType, format: THREE.PixelFormat = THREE.RGBAFormat) => new THREE.WebGLRenderTarget(4, 4, { type, format, depthBuffer: false });
    this.mComp.uniforms.tAO.value = null;
    this.mBlur.uniforms.tAO.value = null;
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: q.msaa, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
    this.hdr = flat(); this.shaft = flat(); this.ao = q.ao ? [0, 1].map(() => { const t = flat(THREE.HalfFloatType, THREE.RGFormat); return t; }) : [];
    this.bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.2, 0.7, 1.05); this.resize();
  }
  setQuality(q: Quality) { if (q === this.quality) return; this.quality = q; this.build(); }
  resize() {
    const w = innerWidth || 1280, h = innerHeight || 720, q = QUALITY[this.quality], d = Math.min(devicePixelRatio || 1, q.dpr); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.renderer.setPixelRatio(d); this.renderer.setSize(w, h, false);
    const W = Math.max(8, Math.floor(w * d)), H = Math.max(8, Math.floor(h * d)); this.rt.setSize(W, H); this.hdr.setSize(W, H); this.shaft.setSize(W >> 2, H >> 2); this.bloom.setSize(W, H); this.px.set(1 / W, 1 / H);
    const aw = Math.ceil(W * q.ao), ah = Math.ceil(H * q.ao); for (const t of this.ao) t.setSize(aw, ah); this.aoPx.set(1 / Math.max(1, aw), 1 / Math.max(1, ah)); this.onResize(w * d, h * d);
  }
  /** 提交与主画面相同的 HDR 着色器变体，等驱动在后台编完，期间可以照常渲染。scene 提供灯光和雾。
   * 一次提交太多会堵住 GPU 进程，正在播放的画面跟着停住，所以同时最多编 limit 个。
   * setup 在每次提交前后切换灯光配置。 */
  async prepare(scene: THREE.Scene, roots: THREE.Object3D[], limit = Infinity, setup = (run: () => void) => run()) {
    const r = this.renderer, samples = new Map<string, THREE.Mesh>();
    for (const root of roots) root.traverse(o => {
      const m = o as THREE.Mesh, inst = o as THREE.InstancedMesh;
      if (!m.material) return;
      const a = m.geometry.attributes, list = Array.isArray(m.material) ? m.material : [m.material];
      // 同一材质只在这些条件不同时才需要另一套着色器。
      const key = [...list.map(q => q.id),inst.isInstancedMesh,!!inst.instanceColor,(o as THREE.SkinnedMesh).isSkinnedMesh,a.color?.itemSize].join();
      if (!samples.has(key)) samples.set(key,m);
    });
    const queue = [...samples.values()], deadline = performance.now() + 20000;
    // compileAsync 只看材质当前的程序，渲染途中换回旧灯光配置就会提前返回。这里逐个等程序本身。
    const busy = () => (r.info.programs as unknown as { usedTimes: number; isReady(): boolean }[])
      .filter(p => p.usedTimes > 0 && !p.isReady()).length;
    while (performance.now() < deadline) {
      let room = queue.length ? limit - busy() : 0;
      if (room > 0) setup(() => {
        const prev = r.getRenderTarget();
        r.setRenderTarget(this.rt);
        try {
          for (; room > 0 && queue.length; room--) {
            // 只编译这一个物体，先摘下子物体。用它作原型另建对象会让引擎放弃对网格的优化，之后每帧都变慢。
            const o = queue.shift()!, children = o.children;
            o.children = [];
            try { r.compile(o,this.camera,scene); }
            finally { o.children = children; }
          }
        } finally { r.setRenderTarget(prev); }
      });
      if (!queue.length && !busy()) return;
      await new Promise(done => setTimeout(done,16));
    }
  }
  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) { this.renderer.setRenderTarget(to); this.fsq.material = m; this.fsq.render(this.renderer); }
  render(scene: THREE.Scene, exposure: number, night: number, atmo?: Atmo) {
    const r = this.renderer, q = QUALITY[this.quality], cam = this.camera, u = this.mComp.uniforms, depth = this.rt.depthTexture; r.info.reset(); r.toneMappingExposure = exposure;
    r.setRenderTarget(this.rt); r.render(scene, cam);
    this.nf.set(cam.near, cam.far); this.tan.y = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2); this.tan.x = this.tan.y * cam.aspect; this.rot.setFromMatrix4(cam.matrixWorld);
    if (this.ao.length) {
      const [a, b] = this.ao, dir = this.mBlur.uniforms.uDir.value as THREE.Vector2; this.mAO.uniforms.tDepth.value = depth; this.pass(this.mAO, a);
      this.mBlur.uniforms.tAO.value = a.texture; dir.set(this.aoPx.x, 0); this.pass(this.mBlur, b); this.mBlur.uniforms.tAO.value = b.texture; dir.set(0, this.aoPx.y); this.pass(this.mBlur, a); u.tAO.value = a.texture;
    }
    u.uRoad.value = this.quality === 'high' ? atmo?.wet ?? 0 : 0;
    u.uAO.value = this.ao.length ? 0.92 : 0; let shaft = 0;
    if (atmo && q.shafts && atmo.shaft > 0.01) { // 太阳在镜头前方时才算光束
      const p = this.tmp.copy(atmo.sun).multiplyScalar(1000).add(cam.position).project(cam), facing = atmo.sun.dot(cam.getWorldDirection(new THREE.Vector3())), edge = THREE.MathUtils.smoothstep(1.7 - Math.max(Math.abs(p.x), Math.abs(p.y)), 0, 0.7);
      shaft = facing > 0.1 ? atmo.shaft * edge : 0; if (shaft > 0.01) { this.sunUV.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5); const s = this.mShaft.uniforms; s.tScene.value = this.rt.texture; s.tDepth.value = depth; s.uAspect.value = cam.aspect; this.pass(this.mShaft, this.shaft); }
    }
    u.tShaft.value = shaft > .01 ? this.shaft.texture : null; u.uShaft.value = shaft > .01 ? shaft : 0; u.tScene.value = this.rt.texture; u.tDepth.value = depth; u.uScatter.value = atmo?.scatter ?? 0; u.uMist.value = atmo?.mist ?? 0; u.uCam.value.copy(cam.position);
    if (atmo) { u.uSun.value.copy(atmo.sun); u.uSunCol.value.copy(atmo.sunCol); u.uMistCol.value.copy(atmo.mistCol); }
    this.pass(this.mComp, this.hdr);
    if (q.bloom) { this.bloom.strength = 0.17 + night * 0.17; this.bloom.render(r, this.hdr, this.hdr, 0, false); }
    this.grade.uniforms.tDiffuse.value = this.hdr.texture; this.pass(this.grade, null);
  }
}
