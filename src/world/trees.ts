// 树木：叶簇卡片 + 实例化，按瓦片装卸、分块做视锥剔除和三级细节；草丛跟随玩家动态铺设。
import * as THREE from 'three';
import { CURB, Surf, type City } from './city';
import { hash2, makeRng } from '../util/math';
import * as T from '../engine/textures';
import { InstanceBatch } from './instanceBatch';

type V3 = [number, number, number];
const GN = 'float gh(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); } float gn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(gh(i), gh(i+vec2(1,0)), f.x), mix(gh(i+vec2(0,1)), gh(i+vec2(1,1)), f.x), f.y); }';
class TreeGeo {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; sway: number[] = []; ao: number[] = []; idx: number[] = [];
  private bark(cell: number): [number, number] { return [992 / 1024, 1 - (cell * 256 + 128) / 1024]; }
  limb(a: V3, b: V3, r0: number, r1: number, cell: number, seg = 6) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize(), u = new THREE.Vector3(1, 0, 0); if (Math.abs(d.x) > 0.8) u.set(0, 0, 1);
    const s = u.clone().cross(d).normalize(), t = d.clone().cross(s), k = this.pos.length / 3, [bu, bv] = this.bark(cell);
    for (let i = 0; i <= seg; i++) { const q = (i / seg) * Math.PI * 2, n = s.clone().multiplyScalar(Math.cos(q)).addScaledVector(t, Math.sin(q)); for (const [p, r] of [[a, r0], [b, r1]] as const) { this.pos.push(p[0] + n.x * r, p[1] + n.y * r, p[2] + n.z * r); this.nor.push(n.x, n.y, n.z); this.uv.push(bu + (Math.abs((i / seg) * 2 - 1) - 0.5) * 0.05, bv + (p === a ? -0.11 : 0.11)); this.sway.push(0); this.ao.push(r0 < 0.1 && p !== a ? 0.4 : p === a ? 0.9 : 0.55); } }
    for (let i = 0; i < seg; i++) { const q = k + i * 2; this.idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
  }
  /** 一张叶簇卡片，法线取自树冠球心方向，整体明暗更柔和 */
  card(c: V3, size: number, center: V3, cell: number, rot: THREE.Euler, h = size, occ = 1) {
    const m = new THREE.Matrix4().makeRotationFromEuler(rot), k = this.pos.length / 3, A = T.ATLAS_CELL, u0 = (cell % 2) * A, v1 = 1 - (cell >> 1) * A;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = new THREE.Vector3((a * size) / 2, (b * h) / 2, 0).applyMatrix4(m), x = c[0] + p.x, y = c[1] + p.y, z = c[2] + p.z, n = new THREE.Vector3(x - center[0], (y - center[1]) * 1.1 + 0.5, z - center[2]).normalize();
      this.pos.push(x, y, z); this.nor.push(n.x, n.y, n.z); this.uv.push(u0 + (a * 0.488 + 0.5) * A, v1 - A + (b * 0.488 + 0.5) * A); this.sway.push(1); this.ao.push(occ);
    }
    this.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  build() { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2)); g.setAttribute('sway', new THREE.Float32BufferAttribute(this.sway, 1)); g.setAttribute('ao', new THREE.Float32BufferAttribute(this.ao, 1)); g.setIndex(this.idx); return g; }
}
/** kind: 0 阔叶 1 榕树 2 棕榈 3 紫荆 4 簕杜鹃花丛 5 灌木 */
function treeGeo(kind: number, lod: number): THREE.BufferGeometry {
  const g = new TreeGeo(), r = makeRng(100 + kind);
  if (kind >= 4) { const n = lod === 0 ? 20 : lod === 1 ? 7 : 3, C: V3 = [0, 0.2, 0]; for (let i = 0; i < n; i++) { const a = i * 2.39996, d = Math.sqrt(i / n) * 0.62, y = 0.34 + (1 - d) * 0.34 + r() * 0.1; g.card([Math.cos(a) * d, y, Math.sin(a) * d], lod === 0 ? 0.62 : lod === 1 ? 0.95 : 1.35, C, kind === 4 ? 3 : 0, new THREE.Euler((r() - 0.5) * 1.6, r() * 6.28, (r() - 0.5) * 1.6), undefined, 0.6 + 0.4 * y); } return g.build(); }
  if (kind === 2) {
    const n = lod ? 1 : 5; let p: V3 = [0, 0, 0];
    for (let i = 1; i <= n; i++) { const t = i / n, q: V3 = [Math.sin(t * 1.4) * 0.25, t * 8.2, 0]; g.limb(p, q, 0.24 - 0.05 * (i - 1) / n + (i === 1 ? 0.05 : 0), 0.22 - (0.05 * i) / n, 2, lod ? 4 : 8); p = q; }
    const N = lod > 1 ? 5 : lod ? 7 : 15;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 + r() * 0.3, el = 0.5 - (i % 3) * 0.42, L = 3.7, k = g.pos.length / 3, S = lod ? 2 : 4;
      for (let s = 0; s <= S; s++) { const t = s / S, d = t * L, y = 8.2 + Math.sin(el) * d - t * t * 1.9, h = Math.cos(el * 0.7) * d; for (const w of [-1, 1]) { const W = 0.85 * w; g.pos.push(p[0] + Math.cos(a) * h - Math.sin(a) * W, y - Math.abs(w) * 0.18, Math.sin(a) * h + Math.cos(a) * W); g.nor.push(Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3); g.uv.push(0.006 + t * 0.455, 1 - T.ATLAS_CELL * 1.5 + w * 0.225); g.sway.push(t * 1.6); g.ao.push(0.55 + 0.45 * t); } }
      for (let s = 0; s < S; s++) { const q = k + s * 2; g.idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
    }
    return g.build();
  }
  const cfg = [{ th: 3.1, cy: 5.9, R: 2.7, ry: 2.5, n: 64, s: 2.05, tr: 0.2 }, { th: 2.5, cy: 5.7, R: 4.1, ry: 2.6, n: 92, s: 2.35, tr: 0.46 }, null, { th: 2.1, cy: 4.3, R: 2.35, ry: 1.9, n: 50, s: 1.8, tr: 0.15 }][kind]!;
  const C: V3 = [0, cfg.cy, 0];
  g.limb([0, -0.2, 0], [0.08, cfg.th, 0.05], cfg.tr * 1.25, cfg.tr * 0.85, kind, lod ? 4 : 8);
  if (!lod) {
    const nb = kind === 1 ? 6 : 4;
    for (let i = 0; i < nb; i++) { const a = (i / nb) * 6.28 + r(), R = cfg.R * 0.62; g.limb([0.08, cfg.th - 0.1, 0.05], [Math.cos(a) * R, cfg.cy + (r() - 0.3) * 1.2, Math.sin(a) * R], cfg.tr * 0.55, cfg.tr * 0.16, kind, 5); }
    if (kind === 1) for (let i = 0; i < 7; i++) { const a = r() * 6.28, R = 0.4 + r() * 1.9; g.limb([Math.cos(a) * R, 0, Math.sin(a) * R], [Math.cos(a) * R * 0.9, cfg.cy - 1, Math.sin(a) * R * 0.9], 0.035, 0.03, 1, 3); } // 气根
  }
  const n = lod > 1 ? 6 : lod ? 13 : cfg.n, s = lod > 1 ? cfg.s * 2.5 : lod ? cfg.s * 1.85 : cfg.s;
  for (let i = 0; i < n; i++) { // 斐波那契球面布点，内外两层
    const y = 1 - (2 * (i + 0.5)) / n, q = Math.sqrt(1 - y * y), a = i * 2.39996 + r() * 0.5, d = lod ? 0.62 : i % 4 ? 0.82 + r() * 0.2 : 0.45, yy = y < -0.3 ? y * 0.6 : y;
    const lobe = lod ? 1 : 0.86 + 0.2 * Math.sin(a * 3 + kind * 2 + y * 2.5) + 0.1 * Math.sin(a * 5 - y * 4); // 树冠分几团，轮廓不再是圆球
    g.card([Math.cos(a) * q * cfg.R * d * lobe, cfg.cy + yy * cfg.ry * d * (0.92 + lobe * 0.1), Math.sin(a) * q * cfg.R * d * lobe], s * (0.85 + r() * 0.35), C, kind, new THREE.Euler((r() - 0.5) * 1.7, r() * 6.28, (r() - 0.5) * 1.7), undefined, Math.min(1, (0.42 + 0.58 * d) * (0.74 + 0.3 * y))); // 冠内和冠底更暗
  }
  return g.build();
}

interface Chunk {
  cx: number; cz: number; mesh: THREE.InstancedMesh;
  level: number; kind: number; distant: boolean;
}
export class Trees {
  readonly uTime = { value: 0 }; readonly uWind = { value: 1 }; range = 90; far = 620; private mat: THREE.MeshStandardMaterial; private depth: THREE.MeshDepthMaterial; private geos: THREE.BufferGeometry[][]; private chunks = new Map<number, Chunk[]>();
  readonly group = new THREE.Group();
  private distant: InstanceBatch[];
  private dirty = new Set<number>();
  private view = new THREE.Frustum();
  private clip = new THREE.Matrix4();
  constructor() {
    this.mat = this.material(); this.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.mat.map, alphaTest: 0.42, side: THREE.DoubleSide }); this.geos = [0, 1, 2, 3, 4, 5].map((k) => [treeGeo(k, 0), treeGeo(k, 1), treeGeo(k, 2)]);
    this.distant = this.geos.map(lods => new InstanceBatch(this.group, lods[2], this.mat, false, 256, true));
  }
  /** 装入一块瓦片的树：data 每 6 个数一棵（x,y,z,缩放,朝向,树种），坐标相对 parent */
  add(tile: number, data: Float32Array, parent: THREE.Object3D, ox: number, oz: number) {
    const S = 128, map = new Map<string, number[]>(); for (let i = 0; i < data.length; i += 6) { const k = `${Math.floor(data[i] / S)},${Math.floor(data[i + 2] / S)},${data[i + 5]}`, a = map.get(k); if (a) a.push(i); else map.set(k, [i]); }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color(), out: Chunk[] = [];
    for (const [k, ids] of map) {
      const [a, b, kind] = k.split(',').map(Number), mat = new Float32Array(ids.length * 16), cols = new Float32Array(ids.length * 3); const pos = new THREE.Vector3(), scale = new THREE.Vector3();
      ids.forEach((o, i) => { const s = data[o + 3], h = hash2(o, tile), h2 = hash2(o + 9, tile); m.compose(pos.set(data[o], data[o + 1], data[o + 2]), q.setFromAxisAngle(up, data[o + 4]), scale.set(s * (0.92 + h2 * 0.16), s * (0.9 + h * 0.25), s * (0.92 + h2 * 0.16))); m.toArray(mat, i * 16); const v = 1.12 + h2 * 0.5; col.setRGB(v * (0.9 + h * 0.24), v, v * (0.84 + h * 0.2)).toArray(cols, i * 3); });
      // 每个分块只挂一个实例网格。切换细节仅换共享几何，不复制矩阵和包围体。
      const mesh = new THREE.InstancedMesh(this.geos[kind][0], this.mat, 0);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(mat, 16);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(cols, 3);
      mesh.count = ids.length;
      mesh.computeBoundingSphere();
      mesh.boundingSphere!.radius += 2; // 低模叶片较宽，给风摆也留一点余量
      mesh.customDepthMaterial = this.depth;
      mesh.visible = false;
      parent.add(mesh);
      out.push({ cx: ox + (a + 0.5) * S, cz: oz + (b + 0.5) * S, mesh, level: -1, kind, distant: false });
    }
    this.chunks.set(tile, out);
  }
  remove(tile: number) {
    for (const c of this.chunks.get(tile) ?? []) if (c.distant) this.dirty.add(c.kind);
    this.chunks.delete(tile); // 由 World.drop 统一释放分块实例缓冲区
  }
  private material() {
    const m = new THREE.MeshStandardMaterial({ map: T.foliageAtlas(), alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.82, metalness: 0 }); m.alphaToCoverage = true; m.envMapIntensity = 0.5;
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.uTime; s.uniforms.uWind = this.uWind;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float sway, ao; uniform float uTime, uWind; varying float vSw, vAo; varying float vCamD;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vSw = sway; vAo = ao; vec3 ip = (modelMatrix * instanceMatrix * vec4(0.,0.,0.,1.)).xyz; float ph = ip.x * .13 + ip.z * .17;
          float wv = sin(uTime * 1.3 + ph + position.y * .35) * .6 + sin(uTime * 3.1 + ph * 2. + position.x * 1.7 + position.z) * .25;
          transformed.xz += wv * uWind * .055 * (sway + position.y * .06);`)
        .replace('#include <project_vertex>', '#include <project_vertex>\nvCamD = -mvPosition.z;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vSw, vAo; varying float vCamD;')
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal; float faceDirection = 1.;')
        .replace('#include <alphatest_fragment>', `if (vSw > .5 && vCamD < 2.6) { float dz = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.98, 78.23))) * 43758.5); if (dz > smoothstep(.7, 2.6, vCamD)) discard; }
          #include <alphatest_fragment>`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS > 0
          { float back = pow(max(dot(normalize(vViewPosition), -directionalLights[0].direction), 0.), 2.); reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.15,1.2,.55) * directLight.color * back * .30 * step(.5, vSw) * vAo; }
          #endif
          reflectedLight.indirectDiffuse *= vAo * 1.25; reflectedLight.indirectSpecular *= vAo * vAo; reflectedLight.directDiffuse *= mix(.6, 1.12, vAo); reflectedLight.directSpecular *= vAo;`);
    };
    return m;
  }
  update(camera: THREE.PerspectiveCamera, time: number) {
    this.uTime.value = time;
    const cam = camera.position;
    this.view.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const list of this.chunks.values()) for (const c of list) {
      const dx = Math.max(0, Math.abs(cam.x - c.cx) - 64), dz = Math.max(0, Math.abs(cam.z - c.cz) - 64);
      const small = c.kind >= 4 ? 0.45 : 1;
      const d2 = (dx * dx + dz * dz) / (small * small);
      const level = d2 < this.range ** 2 ? 0 : d2 < (this.range * 3.2) ** 2 ? 1 : d2 < this.far ** 2 ? 2 : 3;
      // 近景还要投射阴影和参与倒影，保留独立包围球。最远一级仅在主镜头绘制。
      const distant = level === 2 && this.view.intersectsObject(c.mesh);
      if (c.distant !== distant) {
        c.distant = distant;
        this.dirty.add(c.kind);
      }
      if (c.level === level) continue;
      const mesh = c.mesh;
      c.level = level;
      mesh.visible = level < 2;
      if (!mesh.visible) continue;
      mesh.geometry = this.geos[c.kind][level];
      mesh.receiveShadow = level === 0;
      mesh.castShadow = level < 2 && c.kind < 4;
      if (mesh.castShadow) mesh.layers.enable(1);
      else mesh.layers.disable(1);
    }
    if (!this.dirty.size) return;
    for (const kind of this.dirty) this.distant[kind].begin();
    for (const list of this.chunks.values()) for (const c of list) {
      if (!c.distant || !this.dirty.has(c.kind)) continue;
      const offset = c.mesh.parent!.position;
      this.distant[c.kind].append(c.mesh, offset.x, offset.z);
    }
    for (const kind of this.dirty) this.distant[kind].end();
    this.dirty.clear();
  }
}

/** 玩家周围的草地：固定大小的环形格网，走动时只重算新露出的行列；叶片形态和摇摆都在顶点着色器里算 */
export class Grass {
  mesh: THREE.Mesh; readonly uTime = { value: 0 }; private readonly uP = { value: new THREE.Vector3() }; private readonly uR = { value: 30 };
  private n = 0; private cs = 0.3; private cx = 1e9; private cz = 1e9; private inst!: THREE.InstancedBufferAttribute; private readonly tuft: THREE.BufferGeometry;
  // 环形格索引 → 紧凑的 GPU 实例索引以及其逆表，空地不占绘制名额。
  private slots = new Int32Array(0);
  private cells = new Int32Array(0);
  private live = 0;
  private density = 0;
  constructor(private c: City) {
    const p: number[] = [], nr: number[] = [], h: number[] = [], idx: number[] = [], r = makeRng(3);
    for (let i = 0; i < 7; i++) { // 一簇七片细叶，分段弯曲
      const a = r() * 6.28, d = Math.sqrt(r()) * 0.17, w = 0.0065 + r() * 0.0055, H = 0.055 + r() * 0.075, x = Math.cos(a) * d, z = Math.sin(a) * d, b = r() * 6.28, bx = Math.cos(b), bz = Math.sin(b), k = p.length / 3, ln = H * (0.25 + r() * 0.7);
      for (const [t, wk] of [[0, 1], [0.55, 0.8]]) for (const s of [-1, 1]) { p.push(x + bx * w * wk * s - bz * ln * t * t, H * t, z + bz * w * wk * s + bx * ln * t * t); nr.push(-bz * 0.3 + bx * s * 0.18, 0.94, bx * 0.3 + bz * s * 0.18); h.push(t); }
      p.push(x - bz * ln, H * 0.94, z + bx * ln); nr.push(-bz * 0.3, 0.95, bx * 0.3); h.push(1); idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, k + 2, k + 3, k + 4);
    }
    const g = (this.tuft = new THREE.BufferGeometry()); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nr, 3)); g.setAttribute('ht', new THREE.Float32BufferAttribute(h, 1)); g.setIndex(idx);
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.7 }); m.envMapIntensity = 0.5;
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.uTime; s.uniforms.uP = this.uP; s.uniforms.uR = this.uR;
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute float ht; attribute vec4 inst; uniform float uTime, uR; uniform vec3 uP; varying float vH; varying vec4 vG; ${GN}`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nfloat rq = fract(inst.w) * 6.2832, rc = cos(rq), rs = sin(rq); objectNormal.xz = mat2(rc, rs, -rs, rc) * objectNormal.xz;')
        .replace('#include <begin_vertex>', `float S = floor(inst.w) * .01; vec2 dp = inst.xz - uP.xz; float pd = length(dp), far = smoothstep(uR, uR * .72, pd);
          vec3 transformed = vec3(mat2(rc, rs, -rs, rc) * position.xz * S * mix(1.5, 1., far), 0.).xzy; float tall = .55 + 1.15 * gn(inst.xz * .16) * gn(inst.xz * .9 + 5.); transformed.y = position.y * S * tall * far;
          vec2 wind = vec2(sin(uTime * 1.7 + inst.x * .35 + inst.z * .2), cos(uTime * 1.3 + inst.z * .4)) * .5 + sin(uTime * 4.1 + inst.x * 2.3 + inst.z * 1.7) * .25; transformed.xz += wind * ht * ht * .022;
          float tr = smoothstep(.55, .12, pd); transformed.xz += dp / max(pd, .01) * ht * .07 * tr; transformed.y *= 1. - .6 * tr; transformed += inst.xyz; vH = ht; vG = vec4(inst.xz, fract(inst.w * 7.13), far);`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vH; varying vec4 vG; ${GN}`).replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal; float faceDirection = 1.;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          float mac = gn(vG.xy * .045) * .6 + gn(vG.xy * .21) * .4, dry = smoothstep(.5, .85, gn(vG.xy * .09 + 31.) * .6 + vG.z * .4); vec3 tip = mix(vec3(.215,.325,.078), vec3(.36,.36,.15), dry * .8), root = vec3(.115,.175,.046);
          diffuseColor.rgb = mix(root, tip, vH * vH * .75 + vH * .25) * (.8 + .4 * vG.z) * (1. + (mac - .5) * .7);`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS > 0
          reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.1,1.15,.5) * directLight.color * min(pow(max(dot(normalize(vViewPosition), -directionalLights[0].direction), 0.), 3.), .5) * .2 * vH * vG.w; reflectedLight.directSpecular *= .25; reflectedLight.indirectSpecular *= .4;
          #endif`);
    };
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; this.mesh.receiveShadow = true;
  }
  /** 密度 1 约为每平方米 11 簇 */
  setDensity(d: number) {
    if (this.density === d) return;
    this.density = d;
    const R = d >= 1 ? 27 : 22; this.cs = 0.3 / Math.sqrt(d); this.n = Math.ceil((2 * R) / this.cs); this.uR.value = R; const g = new THREE.InstancedBufferGeometry(); for (const k of ['position', 'normal', 'ht']) g.setAttribute(k, this.tuft.getAttribute(k)); g.setIndex(this.tuft.index);
    this.inst = new THREE.InstancedBufferAttribute(new Float32Array(this.n * this.n * 4), 4).setUsage(THREE.DynamicDrawUsage); g.setAttribute('inst', this.inst); this.slots = new Int32Array(this.n * this.n).fill(-1);
    this.cells = new Int32Array(this.slots.length);
    g.instanceCount = this.live = 0; if (this.mesh.geometry !== this.tuft) this.mesh.geometry.dispose(); this.mesh.geometry = g; this.cx = 1e9;
  }
  /** 生成时缺少脚下的瓦片。它到达后即使角色没移动也要补上草丛。 */
  invalidate(ox: number, oz: number) {
    const x = this.cx * this.cs, z = this.cz * this.cs, r = this.uR.value + 2;
    if (x + r >= ox && x - r <= ox + this.c.tile && z + r >= oz && z - r <= oz + this.c.tile) this.cx = 1e9;
  }
  private cell(gx: number, gz: number) {
    const n = this.n, a = this.inst.array as Float32Array;
    const cell = ((gz % n + n) % n) * n + (gx % n + n) % n;
    let slot = this.slots[cell];
    const x = (gx + hash2(gz, gx)) * this.cs, z = (gz + hash2(gx + 7, gz)) * this.cs;
    const s = this.c.surface(x, z), k = hash2(gx, gz);
    if (!(s === Surf.Grass || s === Surf.Median || (s === Surf.Wood && k < 0.5)) || !this.edge(x, z)) {
      if (slot >= 0) {
        // 用最后一簇补洞，无需搬动其余格子。
        const last = --this.live;
        if (slot !== last) {
          a.copyWithin(slot * 4, last * 4, last * 4 + 4);
          this.cells[slot] = this.cells[last];
          this.slots[this.cells[slot]] = slot;
        }
        this.slots[cell] = -1;
      }
      return;
    }
    if (slot < 0) {
      slot = this.live++;
      this.slots[cell] = slot;
      this.cells[slot] = cell;
    }
    this.inst.setXYZW(slot, x, this.c.ground(x, z) + CURB, z, Math.floor(75 + k * 70) + hash2(gz + 3, gx) * 0.999);
  }
  /** 贴着路缘的半格不种，免得草叶穿到路面上 */
  private edge(x: number, z: number) { const G = (s: Surf) => s === Surf.Grass || s === Surf.Wood || s === Surf.Median; return G(this.c.surface(x + 0.5, z)) && G(this.c.surface(x - 0.5, z)) && G(this.c.surface(x, z + 0.5)) && G(this.c.surface(x, z - 0.5)); }
  update(p: THREE.Vector3, time: number) {
    this.uTime.value = time; this.uP.value.copy(p); const x = Math.floor(p.x / this.cs), z = Math.floor(p.z / this.cs), dx = x - this.cx, dz = z - this.cz, n = this.n, h = n >> 1; if (Math.abs(dx) < 3 && Math.abs(dz) < 3) return;
    const all = Math.abs(dx) >= n || Math.abs(dz) >= n, x0 = x - h, z0 = z - h; this.cx = x; this.cz = z;
    if (all) {
      this.slots.fill(-1);
      this.live = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) this.cell(x0 + i, z0 + j);
    }
    else { for (let k = 0; k < Math.abs(dx); k++) { const gx = dx > 0 ? x0 + n - 1 - k : x0 + k; for (let j = 0; j < n; j++) this.cell(gx, z0 + j); } for (let k = 0; k < Math.abs(dz); k++) { const gz = dz > 0 ? z0 + n - 1 - k : z0 + k; for (let i = 0; i < n; i++) this.cell(x0 + i, gz); } }
    (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = this.live;
    this.inst.clearUpdateRanges();
    if (this.live) {
      this.inst.addUpdateRange(0, this.live * 4);
      this.inst.needsUpdate = true;
    }
  }
}
