// 地图上真实店铺的招牌：走近了才生成，走远了收掉。
import * as THREE from 'three';
import { Cells, type City, type Poi } from '../world/city';
import { textPlane } from '../world/props';
const COL: Record<string, string[]> = { food: ['#a02c22', '#7a3a1c', '#b5541c'], fast: ['#b3261e', '#c4761a'], cafe: ['#2d4a3a', '#4a3426', '#20201f'], store: ['#c0392b', '#1f7a4a', '#d06a1c'], bar: ['#2a2436', '#3a2030'], bank: ['#23508c', '#a3222a', '#1c6a52'], drug: ['#1d7a4c'], clinic: ['#1c6f8c'], hotel: ['#5a4326', '#2c3a52'], mall: ['#22303a'], cinema: ['#4a1f2a'] };
export class ShopSigns {
  group = new THREE.Group(); private on = new Map<Poi, THREE.Mesh>(); private t = 0;
  constructor(private city: City, private near: Cells<Poi>) {}
  update(dt: number, x: number, z: number) {
    this.t -= dt; if (this.t > 0) return; this.t = 0.12; for (const [p, m] of this.on) if (Math.hypot(p.dx - x, p.dz - z) > 125) { this.group.remove(m); m.geometry.dispose(); const q = m.material as THREE.MeshStandardMaterial; q.map?.dispose(); q.dispose(); this.on.delete(p); }
    let made = 0; for (const p of this.near.near(x - 95, z - 95, x + 95, z + 95)) { if (made >= 2) break; if (this.on.has(p) || !p.name || Math.hypot(p.dx - x, p.dz - z) > 95) continue; const o = [...this.on.keys()].find((q) => Math.hypot(q.dx - p.dx, q.dz - p.dz) < 3.4); if (o) continue; const c = COL[p.kind] ?? ['#33424c', '#6b3a2c', '#2f5a56'], name = p.name.slice(0, 12), w = Math.min(6.2, 0.56 * name.length + 0.9), m = textPlane(name, w, 0.86, c[Math.abs(Math.round(p.dx * 7 + p.dz)) % c.length], '#ffffff', 40), y = this.city.insideBuilding(p.dx - p.nx * 0.5, p.dz - p.nz * 0.5)?.base ?? this.city.ground(p.dx, p.dz); m.position.set(p.dx + p.nx * 0.2, y + 3.25, p.dz + p.nz * 0.2); m.rotation.y = Math.atan2(p.nx, p.nz); this.group.add(m); this.on.set(p, m); made++; }
  }
}
