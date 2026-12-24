// 车辆外形：沿车长放样出车身和座舱，轮子、灯、牌照另加。朝向 +z，原点在地面中心。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { env } from './materials';

export type CarType = 'sedan' | 'suv' | 'taxi' | 'bus' | 'van' | 'scooter';
export const CAR_TYPES: CarType[] = ['sedan', 'suv', 'taxi', 'bus', 'van', 'scooter'];
/** 半长、半宽、高 */
export const CAR_SIZE: Record<CarType, [number, number, number]> = { sedan: [2.38, 0.93, 1.48], suv: [2.4, 0.97, 1.7], taxi: [2.32, 0.92, 1.66], bus: [5.3, 1.26, 3.15], van: [2.7, 0.98, 2.1], scooter: [0.9, 0.32, 1.2] };

/** glow：0 不发光 1 前灯 2 尾灯 3 顶灯 */
type G = THREE.BufferGeometry;
function tag(g: G, col: number, glow = 0): G { const n = g.attributes.position.count, c = new THREE.Color(col), a = new Float32Array(n * 3), w = new Float32Array(n).fill(glow); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.setAttribute('glow', new THREE.BufferAttribute(w, 1)); g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }
/** 截面环：z、半宽、底、顶；round 越小越方 */
function loft(st: [number, number, number, number][], round = 0.42, seg = 24): G {
  const pos: number[] = [], idx: number[] = []; for (const [z, w, y0, y1] of st) for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); pos.push(Math.sign(c) * Math.abs(c) ** round * w, (y0 + y1) / 2 + (Math.sign(s) * Math.abs(s) ** round * (y1 - y0)) / 2, z); }
  for (let j = 0; j + 1 < st.length; j++) for (let i = 0; i < seg; i++) { const a = j * seg + i, b = j * seg + ((i + 1) % seg), c = a + seg, d = b + seg; idx.push(a, b, c, b, d, c); }
  for (const [j, f] of [[0, 1], [st.length - 1, 0]]) { const k = pos.length / 3, [z, , y0, y1] = st[j]; pos.push(0, (y0 + y1) / 2, z); for (let i = 0; i < seg; i++) { const a = j * seg + i, b = j * seg + ((i + 1) % seg); if (f) idx.push(k, b, a); else idx.push(k, a, b); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  const z0 = st[0][0], z1 = st[st.length - 1][0]; if (z0 > z1) { const q = g.index!.array as Uint16Array; for (let i = 0; i < q.length; i += 3) { const t = q[i]; q[i] = q[i + 1]; q[i + 1] = t; } } g.computeVertexNormals(); return g;
}
const boxG = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const wheels = (r: number, w: number, x: number, zs: number[]): G[] => zs.flatMap((z) => [-1, 1].flatMap((s) => [tag(new THREE.CylinderGeometry(r, r, w, 18).rotateZ(Math.PI / 2).translate(x * s, r, z), 0x17181a), tag(new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.02, 10).rotateZ(Math.PI / 2).translate(x * s, r, z), 0xa8adb2), tag(new THREE.CylinderGeometry(r * 0.2, r * 0.2, w + 0.04, 8).rotateZ(Math.PI / 2).translate(x * s, r, z), 0x44484c)]));
const lamps = (w: number, y: number, zf: number, zb: number, h = 0.12): G[] => [-1, 1].flatMap((s) => [tag(boxG(0.34, h, 0.1, s * (w - 0.22), y, zf), 0xf4f6f8, 1), tag(boxG(0.36, h, 0.08, s * (w - 0.2), y + 0.14, zb), 0xa01418, 2)]);
const GLASS = 0x11161a, PLATE = 0xbfe8c4;

/** 返回 [喷漆部分, 其余部分] */
function model(t: CarType): [G, G] {
  if (t === 'bus') {
    const paint = [tag(loft([[-5.3, 1.18, 0.4, 3.0], [-5.2, 1.25, 0.34, 3.08], [5.1, 1.25, 0.34, 3.08], [5.3, 1.16, 0.42, 2.96]], 0.16), 0xffffff)], g: G[] = [tag(boxG(2.53, 1.05, 9.4, 0, 1.95, -0.2), GLASS), tag(boxG(2.2, 1.5, 0.06, 0, 1.95, 5.3), GLASS), tag(boxG(1.9, 0.9, 0.05, 0, 2.1, -5.31), GLASS), tag(boxG(1.5, 0.26, 0.08, 0, 2.84, 5.29), 0xffa21a, 3), tag(boxG(1.6, 0.24, 5, 0, 3.18, -0.6), 0xd8dadc), ...wheels(0.48, 0.3, 1.06, [-3.3, 3.2]), ...lamps(1.2, 0.72, 5.27, -5.28, 0.2)];
    for (const z of [-3.6, -1.6, 0.6, 2.4, 4.3]) g.push(tag(boxG(2.56, 1.06, 0.09, 0, 1.95, z), 0xe6ebee)); g.push(tag(boxG(0.03, 2.1, 1.2, -1.26, 1.45, 3.7), GLASS), tag(boxG(0.03, 2.1, 1.2, -1.26, 1.45, -0.6), GLASS)); return [mergeGeometries(paint)!, mergeGeometries(g)!];
  }
  if (t === 'scooter') {
    const paint = [loft([[-0.82, 0.1, 0.62, 0.74], [-0.6, 0.15, 0.42, 0.78], [-0.2, 0.15, 0.34, 0.74], [-0.02, 0.13, 0.28, 0.4], [0.36, 0.13, 0.28, 0.38], [0.5, 0.15, 0.36, 0.9], [0.62, 0.12, 0.5, 1.0]], 0.6, 12), new THREE.TorusGeometry(0.27, 0.05, 6, 14, Math.PI * 0.8).rotateY(Math.PI / 2).translate(0, 0.27, 0.72)].map((g) => tag(g, 0xffffff));
    const w = (z: number) => [tag(new THREE.TorusGeometry(0.21, 0.06, 8, 18).rotateY(Math.PI / 2).translate(0, 0.27, z), 0x17181a), tag(new THREE.CylinderGeometry(0.15, 0.15, 0.07, 12).rotateZ(Math.PI / 2).translate(0, 0.27, z), 0x9aa0a4)];
    const g = [...w(-0.62), ...w(0.72), tag(boxG(0.26, 0.09, 0.62, 0, 0.8, -0.4), 0x1c1e20), tag(boxG(0.62, 0.04, 0.04, 0, 1.04, 0.46), 0x25282b), tag(boxG(0.14, 0.12, 0.06, 0, 0.92, 0.65), 0xf6f6f0, 1), tag(boxG(0.14, 0.06, 0.05, 0, 0.7, -0.83), 0xa01418, 2), ...[-1, 1].flatMap((s) => [tag(new THREE.CylinderGeometry(0.008, 0.008, 0.2, 5).translate(s * 0.24, 1.14, 0.46), 0x25282b), tag(boxG(0.12, 0.07, 0.02, s * 0.27, 1.25, 0.46), 0x25282b)])]; return [mergeGeometries(paint)!, mergeGeometries(g)!];
  }
  const paint: G[] = [], g: G[] = [];
  if (t === 'van') {
    paint.push(loft([[-2.7, 0.86, 0.36, 1.98], [-2.6, 0.95, 0.26, 2.05], [0.9, 0.95, 0.24, 2.08], [1.5, 0.94, 0.24, 1.94], [2.15, 0.92, 0.26, 1.16], [2.55, 0.86, 0.3, 0.92], [2.7, 0.7, 0.4, 0.74]], 0.22)); g.push(tag(loft([[1.12, 0.84, 1.16, 1.92], [1.5, 0.85, 1.14, 1.87], [2.1, 0.82, 1.1, 1.24]], 0.3), GLASS), tag(boxG(1.93, 0.52, 0.8, 0, 1.5, 0.85), GLASS), ...wheels(0.34, 0.24, 0.82, [-1.65, 1.62]), ...lamps(0.9, 0.7, 2.58, -2.68));
  } else {
    const s = t === 'suv' ? 0.16 : t === 'taxi' ? 0.1 : 0, L = t === 'taxi' ? 0.97 : 1;
    paint.push(loft(([[-2.38, 0.66, 0.42, 0.82], [-2.28, 0.82, 0.3, 0.94], [-1.8, 0.91, 0.2, 1.0], [-0.8, 0.93, 0.17, 0.99], [0.7, 0.93, 0.17, 0.95], [1.5, 0.91, 0.19, 0.86], [2.05, 0.85, 0.22, 0.77], [2.3, 0.72, 0.28, 0.68], [2.38, 0.5, 0.36, 0.6]] as [number, number, number, number][]).map(([z, w, a, b]) => [z * L, w + s * 0.2, a + s * 0.4, b + s] as [number, number, number, number]), 0.44));
    const back = t === 'sedan' ? -1.95 : -2.2, rb = t === 'sedan' ? -1.05 : -1.75, top = 1.44 + s * 1.5; g.push(tag(loft([[back, 0.66, 0.86 + s, 0.98 + s], [rb, 0.7, 0.86 + s, top - 0.06], [-0.4, 0.72, 0.86 + s, top], [0.3, 0.71, 0.84 + s, top - 0.05], [1.25, 0.72, 0.8 + s, 0.9 + s]], 0.42), GLASS)); paint.push(loft([[rb - 0.12, 0.56, top - 0.12, top - 0.04], [rb + 0.1, 0.6, top - 0.1, top + 0.012], [-0.4, 0.62, top - 0.08, top + 0.03], [0.24, 0.6, top - 0.1, top - 0.015], [0.4, 0.55, top - 0.14, top - 0.07]], 0.5));
    for (const x of [-1, 1]) { paint.push(boxG(0.2, 0.12, 0.13, x * 0.98, 0.98 + s, 0.74)); for (const z of [0.02, -1.0]) g.push(tag(boxG(0.03, top - 0.98 - s, 0.07, x * 0.715, (top + 0.86 + s) / 2, z), 0x0c0e10)); }
    g.push(...wheels(0.33 + s * 0.2, 0.23, 0.82, [-1.42 * L, 1.42 * L]), ...lamps(0.86, 0.66 + s, 2.22 * L, -2.32 * L), tag(boxG(0.9, 0.12, 0.05, 0, 0.42 + s, 2.36 * L), 0x1a1c1e), tag(boxG(0.44, 0.13, 0.03, 0, 0.5 + s, 2.4 * L), PLATE), tag(boxG(0.44, 0.13, 0.03, 0, 0.62 + s, -2.39 * L), PLATE)); if (t === 'taxi') g.push(tag(boxG(0.62, 0.16, 0.2, 0, top + 0.1, -0.35), 0xf2f6ff, 3));
  }
  return [mergeGeometries(paint.map((q) => (q.attributes.glow ? q : tag(q, 0xffffff))))!, mergeGeometries(g)!];
}
const cache = new Map<CarType, [G, G]>();
export const carGeometry = (t: CarType) => { let g = cache.get(t); if (!g) cache.set(t, (g = model(t))); return g; };
let paintM: THREE.MeshPhysicalMaterial | null = null, trimM: THREE.MeshStandardMaterial | null = null;
export const paintMaterial = () => (paintM ??= new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.3 }));
/** 车灯随夜色点亮；userData.park 的版本不亮 */
export function trimMaterial() {
  if (trimM) return trimM; const m = (trimM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.2, envMapIntensity: 1.3 }));
  m.onBeforeCompile = (s) => { s.uniforms.uNight = env.uNight; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow; varying float vGl;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGl = glow;\n#ifdef USE_INSTANCING_COLOR\nif (instanceColor.r < .5) vGl = 0.;\n#endif'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGl; uniform float uNight;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif (vGl > .5) totalEmissiveRadiance += (vGl < 1.5 ? vec3(1., .96, .86) * 5. : vGl < 2.5 ? vec3(1., .06, .04) * 1.6 : vec3(.6, .8, 1.) * 1.8) * (.06 + .94 * uNight);'); };
  return m;
}
export const PAINTS = [0xf4f5f6, 0xf4f5f6, 0xe9ebec, 0x1b1d20, 0x1b1d20, 0x8f959b, 0x5c6268, 0x26415f, 0x8c1f24, 0x2f5147, 0xc9b38e, 0x7ea6c4];

/** 单独一辆（玩家用），颜色可换 */
export class CarMesh { group = new THREE.Group(); private p: THREE.MeshPhysicalMaterial; constructor(readonly type: CarType, color: number) { const [a, b] = carGeometry(type); this.p = paintMaterial().clone(); this.p.color.set(color); for (const m of [new THREE.Mesh(a, this.p), new THREE.Mesh(b, trimMaterial())]) { m.castShadow = m.receiveShadow = true; this.group.add(m); } } setColor(c: number) { this.p.color.set(c); } }

/** 一批同类车的实例池，每帧重填 */
export class CarPool {
  group = new THREE.Group(); private m: Record<string, [THREE.InstancedMesh, THREE.InstancedMesh]> = {}; private mat = new THREE.Matrix4(); private e = new THREE.Euler(0, 0, 0, 'YXZ'); private q = new THREE.Quaternion(); private c = new THREE.Color(); private one = new THREE.Vector3(1, 1, 1); private v = new THREE.Vector3();
  constructor(types: CarType[], max: number) { for (const t of types) { const [a, b] = carGeometry(t); this.m[t] = [new THREE.InstancedMesh(a, paintMaterial(), max), new THREE.InstancedMesh(b, trimMaterial(), max)]; for (const m of this.m[t]) { m.frustumCulled = false; m.castShadow = m.receiveShadow = true; m.count = 0; m.setColorAt(0, this.c.set(0xffffff)); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); } } }
  begin() { for (const k in this.m) for (const m of this.m[k]) m.count = 0; }
  add(t: CarType, x: number, y: number, z: number, yaw: number, pitch: number, color: number, lit = true, roll = 0) { const [a, b] = this.m[t], i = a.count; if (i >= a.instanceMatrix.count) return; this.mat.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e.set(pitch, yaw, roll)), this.one); a.setMatrixAt(i, this.mat); b.setMatrixAt(i, this.mat); a.setColorAt(i, this.c.set(color)); b.setColorAt(i, lit ? this.c.set(0xffffff) : this.c.setRGB(0.4, 0.4, 0.4)); a.count = b.count = i + 1; }
  end() { for (const k in this.m) for (const m of this.m[k]) { m.visible = m.count > 0; if (m.count) { m.instanceMatrix.needsUpdate = true; m.instanceColor!.needsUpdate = true; } } }
}
