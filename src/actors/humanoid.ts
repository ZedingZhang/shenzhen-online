// 人物的骨骼、材质与程序动画；外形在 figure.ts。模型朝 +z，脚底在 y=0。
import * as THREE from 'three';
import { clamp, damp, lerp, pick, type Rng } from '../util/math';
import { grip, plantFoot } from './grip';
import { MAX_GRADE, runWeight, strideOf, walkFeet, type FootGround } from './walk';
import { B, REST, type Look } from './figure';
import { splitDepth } from '../engine/sceneGraph';
export { buildHumanGeometry, type Look } from './figure';

export type Action = 'move' | 'sit' | 'ride' | 'talk' | 'wave' | 'phone' | 'cheer' | 'shoot' | 'read' | 'pet' | /* 课堂 */ 'raise' | 'nap' | 'write' | 'point' | 'list';
let sharedMat: THREE.MeshStandardMaterial | null = null;
/** 迷彩四色（线性空间） */
const CAMO = [0x3b4629, 0x66743f, 0x8d8c60, 0x4a3c28].map((c) => { const q = new THREE.Color(c); return `vec3(${q.r.toFixed(4)}, ${q.g.toFixed(4)}, ${q.b.toFixed(4)})`; });
/** 一份材质画全身，按 kind 区分皮肤、布料、头发、硬质件和迷彩：布料有褶皱和织纹，皮肤在明暗交界处透红，头发有发丝 */
export function humanMaterial(plain = false) { // plain：给远处人群用，省掉隔远了看不见的织纹、衣褶和发丝
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float kind; varying float vK; varying vec3 vB;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvK = kind; vB = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vK; varying vec3 vB;
        float hh(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        float hn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(mix(hh(i), hh(i+vec3(1,0,0)), f.x), mix(hh(i+vec3(0,1,0)), hh(i+vec3(1,1,0)), f.x), f.y), mix(mix(hh(i+vec3(0,0,1)), hh(i+vec3(1,0,1)), f.x), mix(hh(i+vec3(0,1,1)), hh(i+vec3(1,1,1)), f.x), f.y), f.z); }
        vec3 bumped(vec3 n, float h){ vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition), r1 = cross(py, n), r2 = cross(n, px); float dt = dot(px, r1); return normalize(abs(dt) * n - sign(dt) * (dFdx(h) * r1 + dFdy(h) * r2)); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float camoK = step(3.5, vK), cloth = max(step(.5, vK) * step(vK, 1.5), camoK), hairK = step(1.5, vK) * step(vK, 2.5), hardK = step(2.5, vK) * step(vK, 3.5), hw = fwidth(vB.y); vec3 q0 = vB + 7.;
        if (camoK > .5) { vec3 c = floor(q0 * 110.) / 110.; float n = hn(c * vec3(13., 17., 13.)) * .7 + hn(c * 37. + 5.) * .3; diffuseColor.rgb = n < .36 ? ${CAMO[0]} : n < .53 ? ${CAMO[1]} : n < .67 ? ${CAMO[2]} : ${CAMO[3]}; }
        ${plain ? '' : `diffuseColor.rgb *= mix(1., .9 + .2 * hn(q0 * vec3(420., 300., 420.)), cloth * (1. - smoothstep(.0008, .004, hw)));
        float strand = 0.; if (hairK > .5) { float ang = atan(vB.x, vB.z + .03); strand = hn(vec3(cos(ang) * 46. + 60., sin(ang) * 46. + 60., vB.y * 9.)) * .6 + hn(vec3(cos(ang) * 120. + 150., sin(ang) * 120. + 150., vB.y * 14.)) * .4; strand = mix(strand, .5, smoothstep(.0012, .006, hw)); diffuseColor.rgb *= .62 + .76 * strand; }`}`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = mix(.56, .88, cloth); roughnessFactor = mix(roughnessFactor, ${plain ? '.55' : '.74 - .36 * strand'}, hairK); roughnessFactor = mix(roughnessFactor, .58, hardK);`)
      .replace('#include <normal_fragment_maps>', plain ? '#include <normal_fragment_maps>' : `#include <normal_fragment_maps>
        if (cloth > .5) { // 衣褶：斜向拉伸的噪声当高度，按屏幕导数扰动法线
          vec3 w = q0 + (hn(q0 * 5.) - .5) * .12; normal = bumped(normal, (hn(w * vec3(11., 26., 11.) + w.yxz * 6.) * .62 + hn(w * vec3(30., 46., 30.)) * .2) * .0085 * (1. - smoothstep(.003, .014, hw))); }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
        if (vK < .5) { float nl = dot(normal, directionalLights[0].direction); reflectedLight.directDiffuse += diffuseColor.rgb * vec3(.55, .16, .09) * directLight.color * smoothstep(-.35, .05, nl) * smoothstep(.55, .05, nl) * .16; }
        #endif`);
  };
  return m;
}
export { strideOf };
export class Human {
  group = new THREE.Group(); mesh: THREE.SkinnedMesh; bones: THREE.Bone[] = []; action: Action = 'move'; phase = 0; private t = Math.random() * 20; private cur = new Float32Array(17 * 3); private tgt = new Float32Array(17 * 3); private py = 0.93; private pz = 0; pedal = 0; lookYaw = 0; lookPitch = 0; /** 由剧情驱动的人物的行走速度 */ pace = 0; air = 0; seatY = 0.46; /** 1 撑伞 2 双手抱箱子 */ hold: 0 | 1 | 2 = 0; /** 眨眼倒计时、眼皮开合、马尾摆动 */ private blinkT = 1 + Math.random() * 4; private lid = 1; private tx = 0; private tz = 0;
  bracing = false;
  private stepWeight?: number;
  private grade = 0;
  // 左脚在 1/4 周期着地，右脚在 3/4 周期着地。
  get stepIndex() { return Math.floor(this.phase/Math.PI+.5); }
  resetSteps() {
    this.phase = this.grade = 0;
    this.stepWeight = undefined;
  }
  constructor(geo: THREE.BufferGeometry, height = 1) {
    sharedMat ??= humanMaterial();
    REST.forEach(([p, x, y, z]) => { const b = new THREE.Bone(); b.position.set(x, y, z); b.rotation.order = 'YXZ'; this.bones.push(b); if (p >= 0) this.bones[p].add(b); });
    this.mesh = new THREE.SkinnedMesh(geo, sharedMat); this.mesh.add(this.bones[0]); this.mesh.bind(new THREE.Skeleton(this.bones)); /* 绑定之后再放大头部、压短脖子 */ this.bones[B.head].scale.setScalar(1.13); this.bones[B.neck].position.y -= 0.018; this.mesh.castShadow = this.mesh.receiveShadow = true; splitDepth(this.mesh); this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.6); this.group.add(this.mesh); this.group.scale.setScalar(height); const g = this.group, up = g.updateMatrixWorld; g.updateMatrixWorld = (f) => { if (g.visible) up.call(g, f); }; // 隐藏的路人不必更新骨骼
  }
  /** 仅用于拥有独立外观的临时角色，路人复用的几何由人群管理。 */
  dispose() {
    this.group.removeFromParent();
    this.mesh.skeleton.dispose();
    this.mesh.geometry.dispose();
  }
  private set(b: number, x: number, y = 0, z = 0) { this.tgt[b * 3] = x; this.tgt[b * 3 + 1] = y; this.tgt[b * 3 + 2] = z; }
  /** speed 为实际水平速度（米/秒）。在地面行走或跑步时传入局部地面采样器。 */
  update(dt: number, speed: number, floor?: FootGround) {
    if (this.air > 0 && this.stepWeight !== undefined) {
      // 起跳从实际的支撑姿势过渡，避免突然回到未求解的直腿姿势。
      this.py = this.bones[B.root].position.y;
      for (let i=B.legL; i<=B.footR; i++) {
        const { x,y,z } = this.bones[i].rotation;
        this.cur[i*3] = x; this.cur[i*3+1] = y; this.cur[i*3+2] = z;
      }
      this.stepWeight = undefined;
    }
    this.t += dt; const t = this.t, S = (b: number, x: number, y = 0, z = 0) => this.set(b, x, y, z), breathe = Math.sin(t * 1.7) * 0.018; let k = 16, baseY = .93, pz = 0;
    if (this.action === 'move' || this.action === 'phone') {
      const w = clamp(speed / 1.2), run = runWeight(speed);
      const stride = strideOf(speed)*(floor ? this.group.scale.y : 1);
      this.phase += (speed / stride) * Math.PI * 2 * dt;
      const p = this.phase, s = Math.sin(p);
      if (!floor && !this.air) {
        const A = w * lerp(0.46, 0.88, run);
        const leg = (q: number, th: number, sh: number, ft: number) => { const sn = Math.sin(q), sw = Math.max(0, Math.cos(q + 0.25)); const hip = -A * sn - 0.12 * run - 0.02 * w, kn = 0.05 + w * (lerp(0.1, 0.32, run) + Math.pow(sw, 1.3) * lerp(0.78, 1.5, run)); S(th, hip); S(sh, kn); S(ft, clamp(-(hip + kn) * 0.75 + w * Math.max(0, -sn) * 0.45, -0.5, 0.7)); return 0.415 * Math.cos(hip) + 0.415 * Math.cos(hip + kn); };
        const a = leg(p, B.legL, B.shinL, B.footL), b = leg(p + Math.PI, B.legR, B.shinR, B.footR); baseY = Math.max(a, b) + 0.1 + run * w * 0.05 * Math.abs(Math.cos(p));
      }
      S(B.root, 0.02 * w + 0.12 * run, -s * 0.1 * w, Math.cos(p) * 0.025 * w); S(B.spine, 0.02 + breathe * 0.5 + 0.05 * run, s * 0.09 * w); S(B.chest, breathe + 0.03 * run, s * 0.12 * w); S(B.neck, -0.04 * run); S(B.head, -0.02 - 0.1 * run + this.lookPitch, this.lookYaw - s * 0.08 * w);
      const as = w * lerp(0.42, 0.85, run), el = lerp(0.16, 1.45, run) * w + 0.12; S(B.armL, as * s + 0.04 - 0.1 * run, 0, 0.09 + 0.06 * run); S(B.foreL, -el - Math.max(0, -s) * 0.25 * w); S(B.armR, -as * s + 0.04 - 0.1 * run, 0, -0.09 - 0.06 * run); S(B.foreR, -el - Math.max(0, s) * 0.25 * w); S(B.handL, 0); S(B.handR, 0);
      if (w < 0.05) { const id = Math.sin(t * 0.5) * 0.03; S(B.root, 0, 0, id * 0.5); S(B.legL, 0.0, 0, 0.035 - id * 0.5); S(B.legR, 0.0, 0, -0.035 - id * 0.5); baseY = 0.93; S(B.head, this.lookPitch + Math.sin(t * 0.7) * 0.03, this.lookYaw + Math.sin(t * 0.37) * 0.12); }
      if (this.air > 0) {
        const q = clamp(.25 + this.air*1.5);
        S(B.legL,-.75*q); S(B.shinL,q); S(B.footL,-.35*q-.12*run);
        S(B.legR,.15*q); S(B.shinR,.75*q); S(B.footR,-.28*q);
        S(B.armL,-.5*q,0,.7*q); S(B.armR,-.5*q,0,-.7*q);
      }
      // 行人侧身避车时稍微收臂护住身体，步态和坡面贴脚仍由原来的动画驱动。
      if (this.bracing) {
        S(B.armL,-.58+.12*s,0,.24); S(B.foreL,-1.35,0,.16);
        S(B.armR,-.58-.12*s,0,-.24); S(B.foreR,-1.35,0,-.16);
      }
      if (this.action === 'phone') { S(B.armR, -0.75, 0, 0.12); S(B.foreR, -1.45); S(B.handR, -0.2, 0.4); S(B.head, 0.42, -0.08); }
      if (this.hold === 1) { S(B.armR, -0.02, 0, 0.1); S(B.foreR, -2.25); S(B.handR, 0.3); } else if (this.hold === 2) for (const b of [0, 1]) { S(b ? B.armR : B.armL, -0.55, 0, b ? -0.12 : 0.12); S(b ? B.foreR : B.foreL, -1.0, b ? 0.25 : -0.25); }
      k = w > 0.05 ? 26 : 11;
    } else if (this.action === 'sit' || this.action === 'read' || this.action === 'raise' || this.action === 'nap') {
      baseY = this.seatY + 0.1; pz = 0; S(B.root, -0.06); S(B.spine, 0.06 + breathe); S(B.chest, 0.04); S(B.legL, -1.5, 0.1, 0.05); S(B.shinL, 1.42); S(B.legR, -1.5, -0.1, -0.05); S(B.shinR, 1.42); S(B.footL, 0.06); S(B.footR, 0.06);
      if (this.action === 'read') { S(B.armL, -0.72, 0.25, 0.1); S(B.foreL, -1.0); S(B.armR, -0.72 + Math.sin(t * 5) * 0.012, -0.25, -0.1); S(B.foreR, -1.0 + Math.sin(t * 6.3) * 0.03); S(B.head, 0.38, Math.sin(t * 0.6) * 0.09); } else if (this.action === 'nap') { S(B.spine, 0.5 + breathe * 2); S(B.chest, 0.42); S(B.head, 0.25, 0.75); S(B.armL, -1.5, 0.5, 0.1); S(B.foreL, -1.1, 0.5); S(B.armR, -1.5, -0.5, -0.1); S(B.foreR, -1.1, -0.5); } else if (this.action === 'raise') { S(B.armL, -0.72, 0.25, 0.1); S(B.foreL, -1.0); S(B.armR, -0.25, 0, -2.75); S(B.foreR, -0.2, 0, 0.12); S(B.head, -0.06, this.lookYaw); } else { S(B.armL, -0.45, 0, 0.08); S(B.foreL, -0.8); S(B.armR, -0.45, 0, -0.08); S(B.foreR, -0.8); S(B.head, 0.02 + this.lookPitch, this.lookYaw + Math.sin(t * 0.4) * 0.25); }
    } else if (this.action === 'ride') {
      baseY = 1.02; pz = -0.17; const ped = (q: number, th: number, sh: number, ft: number, s: number) => { // 两段骨骼反解到踏板
        const fy = 0.34 + Math.cos(q) * 0.17 + 0.1, fz = -0.05 + Math.sin(q) * 0.17 - pz - 0.04, dy = 0.99 - fy, d = clamp(Math.hypot(dy, fz), 0.3, 0.825), kn = Math.PI - Math.acos(clamp((0.415 * 0.415 * 2 - d * d) / (2 * 0.415 * 0.415), -1, 1)), hip = -(Math.atan2(fz, dy) + kn / 2); S(th, hip - 0.2, 0, s * 0.03); S(sh, kn); S(ft, -(hip + kn) + 0.1); };
      ped(this.pedal, B.legL, B.shinL, B.footL, 1); ped(this.pedal + Math.PI, B.legR, B.shinR, B.footR, -1); S(B.root, 0.2); S(B.spine, 0.16); S(B.chest, 0.1); S(B.head, -0.32 + this.lookPitch, this.lookYaw); S(B.armL, -1.12, 0, 0.1); S(B.foreL, -0.42); S(B.armR, -1.12, 0, -0.1); S(B.foreR, -0.42); k = 24;
    } else {
      baseY = 0.93; S(B.root, 0); S(B.spine, breathe); S(B.chest, breathe); for (const b of [B.legL, B.legR]) S(b, 0, 0, b === B.legL ? 0.04 : -0.04); for (const b of [B.shinL, B.shinR, B.footL, B.footR]) S(b, 0); S(B.head, Math.sin(t * 1.3) * 0.05 + this.lookPitch, this.lookYaw + Math.sin(t * 0.8) * 0.06);
      if (this.action === 'talk') { const g = Math.sin(t * 2.3), h = Math.sin(t * 1.7 + 1); S(B.armR, -0.42 - 0.16 * g, 0, -0.16); S(B.foreR, -1.12 - 0.3 * h); S(B.handR, 0, 0.3 * g); S(B.armL, -0.12, 0, 0.1); S(B.foreL, -0.3 - Math.max(0, h) * 0.6); S(B.chest, breathe, 0.06 * h); }
      else if (this.action === 'wave') { S(B.armR, -0.2, 0, -2.55); S(B.foreR, -0.25, 0, Math.sin(t * 9) * 0.42 - 0.1); S(B.armL, 0.03, 0, 0.1); S(B.foreL, -0.15); }
      else if (this.action === 'cheer') { const j = Math.abs(Math.sin(t * 6)); baseY = 0.93 + j * 0.16; S(B.armL, -0.1, 0, 2.6 - j * 0.2); S(B.armR, -0.1, 0, -2.6 + j * 0.2); S(B.foreL, -0.4); S(B.foreR, -0.4); }
      else if (this.action === 'shoot') { S(B.armR, -2.15, 0, -0.08); S(B.foreR, -1.1); S(B.armL, -1.95, 0, 0.12); S(B.foreL, -1.1); S(B.head, -0.2); S(B.legL, -0.25); S(B.shinL, 0.42); S(B.legR, -0.2); S(B.shinR, 0.4); S(B.footL, -0.17); S(B.footR, -0.2); baseY = 0.89; }
      else if (this.action === 'pet') { baseY = 0.52; pz = -0.05; S(B.root, 0.3); S(B.spine, 0.3); S(B.chest, 0.2); S(B.legL, -1.75, 0, 0.1); S(B.shinL, 2.1); S(B.legR, -1.05, 0, -0.05); S(B.shinR, 2.2); S(B.footL, -0.5); S(B.footR, -0.9); S(B.armR, -1.2 + Math.sin(t * 5) * 0.12, 0.2); S(B.foreR, -0.3); S(B.armL, -0.8); S(B.foreL, -1.1); S(B.head, 0.15); }
      else if (this.action === 'write') { S(B.armR, -1.95 + Math.sin(t * 7) * 0.05, 0, -0.12 + Math.sin(t * 4.1) * 0.08); S(B.foreR, -0.5 + Math.sin(t * 9) * 0.09); S(B.handR, -0.3); S(B.armL, 0.02, 0, 0.1); S(B.foreL, -0.35); S(B.head, -0.12, -0.12); }
      else if (this.action === 'point') { S(B.armR, -1.42 + Math.sin(t * 6) * 0.05, 0.08, -0.05); S(B.foreR, -0.08); S(B.armL, 0.35, 0, 0.75); S(B.foreL, -1.5, -0.6); S(B.chest, 0.06); }
      else if (this.action === 'list') { S(B.armL, -0.6, 0.2, 0.05); S(B.foreL, -1.25); S(B.armR, -0.5, -0.2, -0.05); S(B.foreR, -1.2 + Math.sin(t * 3) * 0.04); S(B.head, 0.28 - Math.max(0, Math.sin(t * 1.4)) * 0.3, Math.sin(t * 0.7) * 0.2); }
      k = 10;
    }
    for (let i = 0; i < 51; i++) this.cur[i] = damp(this.cur[i], this.tgt[i], k, dt); for (let i = 0; i < 17; i++) this.bones[i].rotation.set(this.cur[i * 3], this.cur[i * 3 + 1], this.cur[i * 3 + 2]);
    this.py = damp(this.py, baseY, Math.max(k, 14), dt); this.pz = damp(this.pz, pz, 14, dt); this.bones[0].position.set(0, this.py, this.pz);
    if (floor) {
      const weight = clamp(speed/.9);
      this.stepWeight = damp(this.stepWeight ?? weight,weight,16,dt);
      this.grade = damp(this.grade,clamp(floor(0,.5)-floor(0,-.5),-MAX_GRADE,MAX_GRADE),14,dt);
      walkFeet(this.bones,this.phase,this.stepWeight,this.grade,floor,speed);
    }
    if (this.hold === 1 && this.action === 'move') grip(this.bones, -1, -.2, 1.25, .16);
    // 眨眼：眼白压扁，睫毛翻成向下的弧；打瞌睡时一直闭着
    this.blinkT -= dt; if (this.blinkT < -0.16) this.blinkT = 1.6 + Math.random() * 4.2; const open = this.action === 'nap' ? 0 : this.blinkT < 0 ? Math.abs(this.blinkT + 0.08) / 0.08 : 1; this.lid = this.action === 'nap' ? damp(this.lid, 0, 8, dt) : clamp(open); this.bones[B.eye].scale.y = Math.max(0.02, this.lid); this.bones[B.lash].scale.y = lerp(-0.42, 1, this.lid);
    // 马尾跟着步子左右甩，低头抬头时仍大致垂直
    const wag = clamp(speed / 3.7), pitch = this.cur[0] + this.cur[3] + this.cur[6] + this.cur[9] + this.cur[12]; this.tx = damp(this.tx, clamp(-pitch * 0.7, -0.45, 0.1) + wag * (0.22 + 0.1 * Math.cos(this.phase * 2)), 9, dt); this.tz = damp(this.tz, wag * 0.34 * Math.sin(this.phase - 0.6), 11, dt); this.bones[B.tail].rotation.set(this.tx, 0, this.tz);
  }
  holdBars(steer: number, bike: boolean, heightOffset: number) {
    // 顺着内侧手臂转肩，小个子骑手转到极限时也够得到外侧把手。
    const h = this.group.scale.y, s = Math.sin(steer), c = Math.cos(steer);
    this.bones[B.chest].rotation.y = steer * (bike ? .47 : .68);
    this.bones[B.head].rotation.y = this.lookYaw - steer * .25;
    for (const side of [-1,1]) {
      const x = side * .272;
      const bar = bike ? .2 : .16;
      grip(this.bones,side,(x*c-bar*s)/h,((bike ? 1.055 : 1.067)-heightOffset)/h,
        ((bike ? .4 : .485)-bar*c-x*s)/h);
      const y = bike ? .35 + side*Math.cos(this.pedal)*.17 : .292;
      const z = bike ? -.05 + side*Math.sin(this.pedal)*.17 : .166;
      plantFoot(this.bones,side,side*(bike ? .134 : .109)/h,(y-heightOffset)/h+.10,z/h-.062);
    }
  }
  boneWorld(name: keyof typeof B, v = new THREE.Vector3()) { this.bones[B[name]].updateWorldMatrix(true, false); return v.setFromMatrixPosition(this.bones[B[name]].matrixWorld); }
}

const SKINS = [0xf3cfb3, 0xeabf9e, 0xe2b08c, 0xf6d8c0, 0xd49f7a], HAIRS = [0x17130f, 0x241a14, 0x1d1916, 0x3a261a, 0x4b3020], TOPS = [0xf4f4f0, 0x26282c, 0x9c1c2c, 0x35608f, 0x6fa58c, 0xe6b84d, 0xb8c7d8, 0xd98a8a, 0x5a5f86, 0x8a9a6a, 0xe9ddc9, 0x404a3c], BOTS = [0x2b3140, 0x1e1f23, 0x4d5c75, 0x6a6257, 0x8b8577, 0x3a3f36], SHOES = [0xf2f2f0, 0x222326, 0xb0303a, 0x3c5a8a, 0xc9c1b0], BAGS = [0x2a3346, 0x8b1e2d, 0x3f5b4a, 0x222326, 0x9aa7b5, 0xd8a24a];
export function randomLook(r: Rng, camo = 0): Look {
  const long = r() < 0.48, hs = (long ? pick([2, 3, 3, 4, 2], r) : pick([0, 0, 1, 0], r)) as Look['hairStyle'], c = r() < camo;
  return { skin: pick(SKINS, r), hair: pick(HAIRS, r), hairStyle: hs, top: c ? 'camo' : pick(['tee', 'tee', 'tee', 'hoodie', 'shirt'] as const, r), topCol: pick(TOPS, r), topCol2: pick(TOPS, r), bottom: c ? 'camo' : long && r() < 0.4 ? 'skirt' : pick(['pants', 'pants', 'shorts'] as const, r), botCol: pick(BOTS, r), shoe: pick(SHOES, r), bag: !c && r() < 0.6 ? pick(BAGS, r) : null, glasses: r() < 0.36, height: long ? 0.92 + r() * 0.06 : 0.98 + r() * 0.08, slim: long ? 0.92 : 1 };
}
