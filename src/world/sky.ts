// 天空、太阳/月亮、昼夜光照、云、雨。
import * as THREE from 'three';
import { clamp, damp, lerp, makeRng, smooth } from '../util/math';
import { RAIN_COVER, type RainCover } from './rainCover';
import type { Atmo } from '../engine/renderer';

export type Weather = 'sunny' | 'cloudy' | 'rain';
interface Key { t: number; top: number; mid: number; hor: number; sun: number; si: number; hemiS: number; hemiG: number; hi: number; exp: number }
// 时刻关键帧：颜色 + 强度（深圳，六点出头日出，十八点半日落）
const KEYS: Key[] = [
  { t: 0, top: 0x060d1a, mid: 0x0c1a2c, hor: 0x1c2f42, sun: 0xa4bede, si: 0.95, hemiS: 0x52708f, hemiG: 0x23262f, hi: 1.75, exp: 1.3 },
  { t: 5.3, top: 0x0f1a3a, mid: 0x2a3763, hor: 0x6d5a78, sun: 0x8fa8e0, si: 0.7, hemiS: 0x55699f, hemiG: 0x262830, hi: 1.1, exp: 1.2 },
  { t: 6.3, top: 0x35588f, mid: 0x86a0c4, hor: 0xf2b58c, sun: 0xffb27a, si: 1.5, hemiS: 0x93a8cc, hemiG: 0x5b5348, hi: 1.0, exp: 1.02 },
  { t: 8, top: 0x3a74bd, mid: 0x7fb0dd, hor: 0xd3e1ea, sun: 0xffe3bd, si: 3.4, hemiS: 0xb4d0ec, hemiG: 0x7c7660, hi: 1.15, exp: 0.95 },
  { t: 12, top: 0x2f6fc2, mid: 0x6fabe0, hor: 0xc4dcec, sun: 0xfff4de, si: 4.1, hemiS: 0xbcd8f2, hemiG: 0x8a836a, hi: 1.2, exp: 0.9 },
  { t: 16, top: 0x3a72b8, mid: 0x80aed6, hor: 0xe3dcc8, sun: 0xffe2b0, si: 3.6, hemiS: 0xb8cfe6, hemiG: 0x857a60, hi: 1.12, exp: 0.94 },
  { t: 17.8, top: 0x3c5f9a, mid: 0x9a9fbb, hor: 0xffb070, sun: 0xffa45c, si: 2.4, hemiS: 0xa5aecb, hemiG: 0x6e5c4a, hi: 1.0, exp: 1.02 },
  { t: 18.7, top: 0x253a6e, mid: 0x6a5f8c, hor: 0xe87f5c, sun: 0xff7a48, si: 0.6, hemiS: 0x8488b8, hemiG: 0x4a4246, hi: 1.15, exp: 1.2 },
  { t: 19.5, top: 0x0b1830, mid: 0x1b3049, hor: 0x4a4a58, sun: 0x9ab4d8, si: 0.7, hemiS: 0x587492, hemiG: 0x25272f, hi: 1.7, exp: 1.28 },
  { t: 24, top: 0x060d1a, mid: 0x0c1a2c, hor: 0x1c2f42, sun: 0xa4bede, si: 0.95, hemiS: 0x52708f, hemiG: 0x23262f, hi: 1.75, exp: 1.3 },
];
const SKY_FRAG = /* glsl */ `
uniform vec3 uTop, uMid, uHor, uSunCol, uSun, uMoon; uniform float uTime, uCloud, uNight, uSunVis, uEnv; varying vec3 vD;
float h(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
const mat2 M = mat2(1.6,1.2,-1.2,1.6);
float fbm(vec2 p, int o){ float a=.5,s=0.; for(int i=0;i<7;i++){ if(i>=o) break; s+=a*n(p); p=M*p; a*=.5; } return s; }
float cumulus(vec2 p, int o){ vec2 w = vec2(n(p*.9+3.1), n(p*.9+8.7)) - .5; return fbm(p + w*.55, o); }
void main(){
  vec3 d = normalize(vD); float y = max(d.y, 0.);
  vec3 c = mix(uHor, uMid, 1. - exp(-y * 7.5)); c = mix(c, uTop, smoothstep(.08, .8, y));
  float sd = max(dot(d, uSun), 0.), low = 1. - smoothstep(.05, .5, uSun.y);
  c += uSunCol * (pow(sd, 5.) * mix(.07, .16, low) * exp(-y * 1.6) + pow(sd, 48.) * .22 + pow(sd, 700.) * .9) * uSunVis;
  c += uSunCol * smoothstep(.99945, .9998, sd) * 14. * uSunVis;
  float clearNight = uNight * (1. - smoothstep(.15,.92,uCloud));
  float md = max(dot(d, uMoon), 0.); c += vec3(.75,.82,1.) * (smoothstep(.99965,.9998,md) * 1.6 + pow(md, 220.) * .12) * clearNight;
  if (clearNight > .01) { vec2 sp = d.xz / (abs(d.y) + .35) * 90.; vec2 si = floor(sp); float r = h(si), st = step(.985, r); vec2 so = fract(sp) - .5; c += st * (1. - smoothstep(0., .22, length(so))) * clearNight * (0.55 + .45 * sin(uTime * 2. + h(si + 3.) * 40.)) * smoothstep(.03, .3, d.y) * (.3 + 60. * (r - .985)); }
  if (d.y > .008) {
    // 高空卷云：细长、几乎不挡光
    vec2 q = d.xz / (d.y + .3) * vec2(1.1, 3.2) + uTime * .0016; float ci = smoothstep(.5, .95, fbm(q + n(q * .5) * 1.4, 6)) * (1. - uCloud) * smoothstep(.05, .3, d.y);
    c = mix(c, mix(uHor, vec3(1.), .4) * (uSunCol * .4 + .6) * mix(1., .12, uNight), ci * .38);
    // 积云：域扭曲的分形噪声，朝太阳方向多采两次估算自遮挡
    vec2 cp = d.xz / (d.y + .16) * 1.05 + vec2(uTime * .0032, uTime * .0012), sv = normalize(uSun.xz + 1e-4) * mix(.06, .2, low);
    float f = cumulus(cp, 7), cov = mix(.535, .29, uCloud), den = smoothstep(cov, cov + mix(.13, .3, uCloud), f);
    if (den > .001) {
      float g = cumulus(cp + sv * .5, 5), g2 = cumulus(cp + sv * 1.3, 4), sh = clamp((g - cov) * 2.6 + (g2 - cov) * 1.8, 0., 1.), lit = exp(-sh * 2.1) + .12, thick = smoothstep(cov, cov + .32, f);
      vec3 amb = mix(uMid, uHor, .55) * mix(1.02, .8, thick) + .05, sunl = uSunCol * mix(.95, .6, low) * lit;
      vec3 cc = mix(amb * .72 + sunl * .62 * (1. - uCloud * .72), amb * mix(1.05, .72, thick), uCloud * .7);
      cc += uSunCol * pow(sd, 10.) * (1. - thick) * .55 * uSunVis; cc *= mix(1., .3, uNight);
      c = mix(c, mix(cc, uHor, exp(-d.y * 9.) * .75), den * smoothstep(.008, .1, d.y) * mix(.95, .97, uCloud));
    }
  }
  if (uEnv > 0.) c = mix(c, vec3(dot(c, vec3(.3, .59, .11))) * vec3(1.03, 1., .95), uEnv); // 环境光里混入地面与建筑的反弹，背阴处不至于发蓝
  gl_FragColor = vec4(c, 1.);
}`;

const FAR_RANGE = 620;
export class Sky {
  scene: THREE.Scene; sun = new THREE.DirectionalLight(0xffffff, 3); hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
  /** 远处阴影级：只画阴影、不发光；静态为主，走远或太阳移动后才重画 */
  private sunFar = new THREE.DirectionalLight(0xffffff, 1); private farPos = new THREE.Vector3(1e9, 0, 0); private farDir = new THREE.Vector3();
  readonly atmo: Atmo = { sun: new THREE.Vector3(0, 1, 0), sunCol: new THREE.Color(), scatter: 0, shaft: 0, mist: 0, mistCol: new THREE.Color(), wet: 0 };
  dome: THREE.Mesh; mat: THREE.ShaderMaterial; fog = new THREE.FogExp2(0xffffff, 0.0011);
  exposure = 1; night = 0; sunDir = new THREE.Vector3(0, 1, 0); /** 当前主光（太阳或月亮）方向 */ lightDir = new THREE.Vector3(0, 1, 0); wet = { uWet: { value: 0 } };
  weather: Weather = 'sunny'; private cloud = 0.1; rain = 0;
  private rainMesh: THREE.LineSegments; private rainMat: THREE.ShaderMaterial;
  private pm: THREE.PMREMGenerator; private envScene = new THREE.Scene(); private envRT: THREE.WebGLRenderTarget | null = null; private envKey = '';

  constructor(scene: THREE.Scene, r: THREE.WebGLRenderer, cover: RainCover) {
    this.scene = scene;
    this.mat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false, vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.); gl_Position = p.xyww; }', fragmentShader: SKY_FRAG,
      uniforms: { uTop: { value: new THREE.Color() }, uMid: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uSunCol: { value: new THREE.Color() }, uSun: { value: this.sunDir }, uMoon: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() }, uTime: { value: 0 }, uCloud: { value: 0 }, uNight: { value: 0 }, uSunVis: { value: 1 }, uEnv: { value: 0 } } });
    this.dome = new THREE.Mesh(new THREE.IcosahedronGeometry(50, 4), this.mat); this.dome.frustumCulled = false; this.dome.renderOrder = 1000; this.dome.layers.enable(1); scene.add(this.dome);
    this.envScene.add(new THREE.Mesh(this.dome.geometry, this.mat));
    const g = new THREE.Mesh(new THREE.CircleGeometry(49, 24).rotateX(-Math.PI / 2).translate(0, -2, 0), new THREE.MeshBasicMaterial({ color: 0x5a5f4c })); this.envScene.add(g);
    // 天空放到不透明物体之后，深度测试会跳过被楼房、树木和地面挡住的像素。
    this.hemi.layers.enable(1);
    this.sun.layers.enable(1);
    this.sunFar.layers.enable(1);
    scene.fog = this.fog; scene.add(this.sun, this.sun.target, this.sunFar, this.sunFar.target, this.hemi);
    const s = this.sun.shadow; this.sun.castShadow = true; s.mapSize.set(4096, 4096); s.bias = -0.00025; s.normalBias = 0.035; s.radius = 1.2; s.camera.near = 1; s.camera.far = 1800;
    const f = this.sunFar.shadow, fc = f.camera; this.sunFar.castShadow = true; f.autoUpdate = false; f.bias = -0.0005; f.normalBias = 0.3; f.radius = 1.2; fc.near = 1; fc.far = 3200; fc.left = fc.bottom = -FAR_RANGE; fc.right = fc.top = FAR_RANGE; fc.updateProjectionMatrix(); fc.layers.set(1); fc.layers.enable(2); // 第 1 层与水面镜像共用，第 2 层保留镜像范围外的建筑和桥梁
    this.pm = new THREE.PMREMGenerator(r);
    // 雨滴在世界空间绕相机循环，风速和雨丝长度随种子变化。靠近镜头时淡出。
    this.rainMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { ...cover.uniforms, uTime: { value: 0 }, uA: { value: 0 }, uCol: { value: new THREE.Color() } },
      vertexShader: /* glsl */ `
        uniform float uTime;
        ${RAIN_COVER}
        attribute float e;
        varying float vA;
        void main() {
          float seed = fract(position.x * 7.12 + position.y * 3.45);
          vec3 speed = vec3(1.6 + seed * 1.35, -12. - 7. * seed, -.95);
          vec3 size = vec3(36., 24., 36.);
          vec3 rel = mod(position + uTime * speed - cameraPosition, size) - size * .5;
          float dist = length(rel);
          vA = mix(.36, 1., e) * mix(.48, 1., seed)
             * smoothstep(1.7, 5.8, dist) * (1. - smoothstep(12., 18., dist));
          // 同一滴雨的两个端点查同一处，避免一端在棚内时产生长拖影。
          vA *= 1. - rainCover(cameraPosition + rel);
          rel += e * speed * (.021 + .008 * seed);
          gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * rel, 1.);
        }`,
      fragmentShader: `uniform float uA; uniform vec3 uCol; varying float vA;
        void main(){ gl_FragColor = vec4(uCol, uA * vA); }`,
    });
    const n = 6400, pos = new Float32Array(n * 6), e = new Float32Array(n * 2), rng = makeRng(833);
    for (let i = 0; i < n; i++) {
      const x = rng() * 36, y = rng() * 24, z = rng() * 36;
      pos.set([x, y, z, x, y, z], i * 6);
      e[i * 2 + 1] = 1;
    }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); rg.setAttribute('e', new THREE.BufferAttribute(e, 1));
    this.rainMesh = new THREE.LineSegments(rg, this.rainMat); this.rainMesh.frustumCulled = false; this.rainMesh.renderOrder = 50; this.rainMesh.visible = false; scene.add(this.rainMesh);
  }
  releaseGraphics() {
    this.scene.environment = null;
    this.envRT?.dispose();
    this.envRT = null;
    this.envKey = '';
    this.pm.dispose();
    for (const l of [this.sun,this.sunFar]) {
      l.shadow.dispose();
      l.shadow.map = null;
      l.shadow.needsUpdate = true;
    }
    this.farPos.x = Infinity;
  }
  restoreGraphics(r: THREE.WebGLRenderer) {
    this.pm = new THREE.PMREMGenerator(r);
  }
  setShadows(size: number, d: number, far: number) {
    const s = this.sun.shadow, c = s.camera, f = this.sunFar; c.left = c.bottom = -d; c.right = c.top = d; c.updateProjectionMatrix(); s.mapSize.set(size, size); s.map?.dispose(); s.map = null;
    f.visible = f.castShadow = far > 0;
    f.shadow.map?.dispose(); f.shadow.map = null;
    if (far) { f.shadow.mapSize.set(far, far); this.farPos.x = 1e9; }
  }
  /** 按指定的远处阴影开关执行一次操作，随后还原。灯光数量写在着色器里，换画质前据此提前编译。 */
  withFarShadow<T>(on: boolean, run: () => T): T {
    const l = this.sunFar, old = l.visible;
    l.visible = l.castShadow = on;
    try { return run(); }
    finally { l.visible = l.castShadow = old; }
  }
  /** 阴影相机按纹素对齐，避免移动时边缘闪动 */
  private aim(L: THREE.DirectionalLight, dir: THREE.Vector3, focus: THREE.Vector3, back: number) {
    const sh = L.shadow.camera, texel = (sh.right - sh.left) / L.shadow.mapSize.x, m = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)), q = focus.clone().applyMatrix4(m.clone().invert());
    q.x = Math.round(q.x / texel) * texel; q.y = Math.round(q.y / texel) * texel; q.applyMatrix4(m); L.target.position.copy(q); L.position.copy(q).addScaledVector(dir, back); L.target.updateMatrixWorld(); L.updateMatrixWorld();
  }

  /** hour: 0..24 */
  update(hour: number, dt: number, time: number, focus: THREE.Vector3) {
    let i = 0; while (i < KEYS.length - 2 && KEYS[i + 1].t <= hour) i++;
    const a = KEYS[i], b = KEYS[i + 1], t = clamp((hour - a.t) / (b.t - a.t)), C = (x: number, y: number) => new THREE.Color(x).lerp(new THREE.Color(y), t), u = this.mat.uniforms;
    const tc = this.weather === 'rain' ? 1 : this.weather === 'cloudy' ? 0.72 : 0.12; this.cloud = damp(this.cloud, tc, 0.5, dt); this.rain = damp(this.rain, this.weather === 'rain' ? 1 : 0, 0.6, dt);
    const g = smooth(0.3, 1, this.cloud), grey = (c: THREE.Color, k: number) => { const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11; return c.lerp(new THREE.Color(l * 0.86, l * 0.92, l), k * g); };
    this.night = 1 - smooth(5.4, 6.6, hour) + smooth(18.3, 19.6, hour);
    // 太阳：6:10 升、18:40 落，偏南
    const p = ((hour - 6.15) / 12.5) * Math.PI, isDay = hour > 6 && hour < 18.8;
    this.sunDir.set(Math.cos(p) * 0.92, Math.max(Math.sin(p), -0.4) * 0.95, 0.38 + 0.12 * Math.cos(p)).normalize();
    u.uTop.value.copy(grey(C(a.top, b.top), 0.75)); u.uMid.value.copy(grey(C(a.mid, b.mid), 0.8)); u.uHor.value.copy(grey(C(a.hor, b.hor), 0.7));
    const sc = C(a.sun, b.sun); u.uSunCol.value.copy(sc); u.uTime.value = time; u.uCloud.value = this.cloud; u.uNight.value = this.night; u.uSunVis.value = (isDay ? 1 : 0) * (1 - g * 0.95);
    const L = this.sun; L.color.copy(sc); L.intensity = lerp(a.si, b.si, t) * (1 - g * 0.78);
    const dir = isDay ? this.sunDir.clone() : (u.uMoon.value as THREE.Vector3).clone(); if (dir.y < 0.13) { dir.y = 0.13; dir.normalize(); }
    this.lightDir.copy(dir); this.aim(L, dir, focus, 1100);
    if (this.sunFar.visible && (this.farPos.distanceToSquared(focus) > 900 || this.farDir.dot(dir) < 0.999992)) { this.farPos.copy(focus); this.farDir.copy(dir); this.aim(this.sunFar, dir, focus, 1900); this.sunFar.shadow.needsUpdate = true; }
    const calm = (c: THREE.Color, k: number) => { const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11; return c.lerp(new THREE.Color(l, l, l), k); }; this.hemi.color.copy(calm(grey(C(a.hemiS, b.hemiS), 0.6), 0.6)); this.hemi.groundColor.copy(calm(C(a.hemiG, b.hemiG), 0.7)).multiplyScalar(1 + (1 - this.night) * (1 - g * 0.6) * 0.8); /* 日照下地面反光照亮檐底 */ this.hemi.intensity = lerp(a.hi, b.hi, t) * (1 + g * 0.35);
    this.exposure = lerp(a.exp, b.exp, t);
    this.fog.color.copy(u.uHor.value).lerp(u.uMid.value, 0.35); this.fog.density = 0.00011 + g * 0.00009 + this.rain * 0.00032;
    this.wet.uWet.value = damp(this.wet.uWet.value, this.rain > 0.3 ? 1 : 0, this.rain > 0.3 ? 0.25 : 0.06, dt);
    this.rainMesh.visible = this.rain > .03;
    if (this.rainMesh.visible) {
      const w = this.rainMat.uniforms;
      w.uTime.value = time;
      w.uA.value = this.rain * lerp(.28, .16, this.night);
      w.uCol.value.copy(u.uHor.value).multiplyScalar(.92).addScalar(.16).multiply(new THREE.Color(.84, .94, 1.1));
    }
    // 环境反射贴图：光照明显变化时才重算
    const key = `${Math.round(hour * 5)}|${Math.round(this.cloud * 5)}`;
    if (key !== this.envKey) { this.envKey = key; u.uEnv.value = 0.42; const rt = this.pm.fromScene(this.envScene, 0.02, 0.1, 100); this.scene.environment = rt.texture; this.envRT?.dispose(); this.envRT = rt; u.uEnv.value = 0; }
    this.scene.environmentIntensity = 0.5;
    // 空气透视、晨雾与光束：清晨和傍晚更明显
    const low = 1 - smooth(0.12, 0.6, this.sunDir.y), A = this.atmo, dawn = Math.max(0, 1 - Math.abs(hour - 6.9) / 1.7); A.sun.copy(this.sunDir); A.sunCol.copy(sc); A.scatter = (isDay ? 1 : 0) * (1 - g * 0.9) * (0.1 + 0.34 * low); A.shaft = u.uSunVis.value * (0.1 + 0.3 * low);
    A.wet = this.wet.uWet.value;
    A.mist = 0.00012 + dawn * 0.0011 * (1 - g * 0.4) + this.rain * 0.0012 + this.night * 0.0001; A.mistCol.copy(this.fog.color).multiplyScalar(1 - this.night * 0.35);
  }
}
