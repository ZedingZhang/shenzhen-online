// 单车模型：停放点用合并后的静态几何，骑行时用带转动部件的版本。朝向 +z。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const paint = (g: THREE.BufferGeometry, col: number) => { const c = new THREE.Color(col), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g.index ? g.toNonIndexed() : g; };
const tube = (a: number[], b: number[], r: number, col: number, seg = 7) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), g = new THREE.CylinderGeometry(r, r, d.length(), seg); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())); g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); return paint(g, col); };
const R = 0.33, DARK = 0x1c1e20, W = 0xffffff, SIL = 0xb8bcc0;
function wheel(): THREE.BufferGeometry[] { const o = [paint(new THREE.TorusGeometry(R - 0.02, 0.024, 7, 26).rotateY(Math.PI / 2), DARK), paint(new THREE.TorusGeometry(R - 0.05, 0.01, 5, 24).rotateY(Math.PI / 2), SIL), paint(new THREE.CylinderGeometry(0.03, 0.03, 0.09, 8).rotateZ(Math.PI / 2), SIL)]; for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; o.push(tube([0, 0, 0], [0, Math.sin(a) * (R - 0.05), Math.cos(a) * (R - 0.05)], 0.004, SIL)); } return o; }
const frame = () => [
  tube([0, 0.34, -0.05], [0, 0.86, -0.2], 0.022, W), tube([0, 0.34, -0.05], [0, 0.8, 0.4], 0.024, W), tube([0, 0.74, -0.16], [0, 0.82, 0.38], 0.018, W), tube([0, R, -0.52], [0, 0.34, -0.05], 0.016, W), tube([0, R, -0.52], [0, 0.74, -0.16], 0.014, W),
  tube([0, 0.72, 0.38], [0, 1.02, 0.34], 0.018, SIL), tube([0, 0.8, 0.4], [0.05, R, 0.55], 0.014, W), tube([0, 0.8, 0.4], [-0.05, R, 0.55], 0.014, W), tube([-0.28, 1.02, 0.28], [0.28, 1.02, 0.28], 0.013, SIL), tube([-0.28, 1.02, 0.28], [-0.27, 1.02, 0.14], 0.017, DARK), tube([0.28, 1.02, 0.28], [0.27, 1.02, 0.14], 0.017, DARK),
  paint(new THREE.BoxGeometry(0.15, 0.055, 0.25).translate(0, 0.9, -0.21), DARK), paint(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 12).rotateZ(Math.PI / 2).translate(0.05, 0.34, -0.05), SIL), paint(new THREE.BoxGeometry(0.3, 0.17, 0.22).translate(0, 0.86, 0.56), 0x9aa0a4), paint(new THREE.BoxGeometry(0.06, 0.02, 0.42).translate(0, 0.69, -0.52), W),
];
/** 远处骑行者用的简化车身 */
export function bikeLodGeometry(): THREE.BufferGeometry {
  const o = [tube([0, 0.34, -0.05], [0, 0.86, -0.2], 0.022, W, 4), tube([0, 0.34, -0.05], [0, 0.8, 0.4], 0.024, W, 4), tube([0, 0.74, -0.16], [0, 0.82, 0.38], 0.018, W, 4), tube([0, R, -0.52], [0, 0.34, -0.05], 0.018, W, 4), tube([0, R, -0.52], [0, 0.74, -0.16], 0.016, W, 4), tube([0, 1.02, 0.34], [0, R, 0.55], 0.02, W, 4), tube([-0.28, 1.02, 0.26], [0.28, 1.02, 0.26], 0.015, DARK, 4), paint(new THREE.BoxGeometry(0.15, 0.055, 0.25).translate(0, 0.9, -0.21), DARK), paint(new THREE.BoxGeometry(0.3, 0.17, 0.22).translate(0, 0.86, 0.56), 0x9aa0a4)];
  for (const z of [-0.52, 0.55]) o.push(paint(new THREE.TorusGeometry(R - 0.02, 0.024, 4, 16).rotateY(Math.PI / 2).translate(0, R, z), DARK)); return mergeGeometries(o)!;
}
export function bikeGeometry(): THREE.BufferGeometry { const w1 = wheel().map((g) => g.translate(0, R, -0.52)), w2 = wheel().map((g) => g.translate(0, R, 0.55)); return mergeGeometries([...frame(), ...w1, ...w2])!; }

export class RideBike {
  group = new THREE.Group(); private wheels: THREE.Mesh[] = []; private crank: THREE.Mesh; private body: THREE.MeshStandardMaterial;
  constructor(color = 0x2f7fd6) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, color, roughness: 0.4, metalness: 0.35 }), neutral = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.4 });
    this.body = m; this.group.add(new THREE.Mesh(mergeGeometries(frame())!, m)); const wg = mergeGeometries(wheel())!; for (const z of [-0.52, 0.55]) { const w = new THREE.Mesh(wg, neutral); w.position.set(0, R, z); this.wheels.push(w); this.group.add(w); }
    this.crank = new THREE.Mesh(mergeGeometries([tube([0.1, 0, 0], [0.1, 0.17, 0], 0.012, SIL), tube([-0.1, 0, 0], [-0.1, -0.17, 0], 0.012, SIL), paint(new THREE.BoxGeometry(0.1, 0.02, 0.07).translate(0.15, 0.17, 0), DARK), paint(new THREE.BoxGeometry(0.1, 0.02, 0.07).translate(-0.15, -0.17, 0), DARK)])!, neutral); this.crank.position.set(0, 0.34, -0.05); this.group.add(this.crank); this.group.traverse((o) => { o.castShadow = true; });
  }
  setColor(c: number) { this.body.color.set(c); }
  spin(dist: number, phase: number) { for (const w of this.wheels) w.rotation.x += dist / R; this.crank.rotation.x = phase; }
}
