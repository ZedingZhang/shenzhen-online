// 街道上会挡路的小东西：树干、灯杆、停着的车。按瓦片装卸。
import { Cells, type City } from './city';
import type { TileOut } from './tilegen';
type S = { x: number; z: number; r: number };
export class Solids {
  private m = new Map<number, Cells<S>>(); constructor(private city: City) {}
  add(o: TileOut, ox: number, oz: number) {
    const c = new Cells<S>(6), put = (x: number, z: number, r: number) => c.add([x - r, z - r, x + r, z + r], { x, z, r }); for (let i = 0; i < o.trees.length; i += 6) if (o.trees[i + 5] < 4) put(o.trees[i] + ox, o.trees[i + 2] + oz, 0.2 * o.trees[i + 3] + 0.06);
    for (const k of ['lamp', 'light', 'bin'] as const) { const a = o.props[k]; for (let i = 0; i < a.length; i += 5) put(a[i] + ox, a[i + 2] + oz, k === 'bin' ? 0.4 : 0.14); } const p = o.props.parked; for (let i = 0; i < p.length; i += 5) for (const d of [-1.45, 0, 1.45]) put(p[i] + ox + Math.sin(p[i + 3]) * d, p[i + 2] + oz + Math.cos(p[i + 3]) * d, 0.93); this.m.set(o.t, c);
  }
  remove(t: number) { this.m.delete(t); }
  /** 把圆推开；返回是否碰到 */
  push(p: { x: number; z: number }, y: number, r: number): boolean { if (y - this.city.ground(p.x, p.z) > 1.4) return false; let hit = false; for (const [a, b] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) { const t = this.city.tileOf(p.x + a, p.z + b), c = this.m.get(t); if (!c || ((a || b) && t === this.city.tileOf(p.x, p.z))) continue; for (const s of c.near(p.x - r, p.z - r, p.x + r, p.z + r)) { const dx = p.x - s.x, dz = p.z - s.z, d = Math.hypot(dx, dz), R = r + s.r; if (d < R && d > 1e-5) { p.x = s.x + (dx / d) * R; p.z = s.z + (dz / d) * R; hit = true; } } } return hit; }
}
