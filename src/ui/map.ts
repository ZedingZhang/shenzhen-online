// 地图绘制：底图来自地表类别栅格，道路和建筑按矢量实时画，小地图用分块缓存。
import { CAR_KINDS, K, type City } from '../world/city';
import type { World } from '../world/world';

const BG = '#eeebe2', COL = ['#eeebe2', '#e4e0d6', '#e8e4da', '#e8e2d4', '#cfe0b8', '#a5d0e0', '#b9d99c', '#c8d6cf', '#dcb9a6', '#e9e2d3', '#e2e0da', '#f0e2b8', '#9fd6e6', '#cfe3b6', '#b4d09c', '#e0d5c2', '#e4e2de', '#ebe7dd', '#bcd6bd', '#d6dfb0', '#a9d4e4'];
export class CityMap {
  private base: HTMLCanvasElement; private tile: HTMLCanvasElement | null = null; private tx = 1e9; private tz = 1e9; readonly city: City;
  constructor(w: World) {
    this.city = w.city; const W = w.coverW >> 1, H = w.coverH >> 1, c = (this.base = document.createElement('canvas')); c.width = W; c.height = H; const g = c.getContext('2d')!, im = g.createImageData(W, H), rgb = COL.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
    for (let j = 0, o = 0; j < H; j++) for (let i = 0; i < W; i++, o += 4) { const q = rgb[w.cover[j * 2 * w.coverW + i * 2]] ?? rgb[0]; im.data[o] = q[0]; im.data[o + 1] = q[1]; im.data[o + 2] = q[2]; im.data[o + 3] = 255; } g.putImageData(im, 0, 0);
  }
  /** 以 (cx,cz) 为中心、每米 s 像素、北朝上绘制 */
  draw(g: CanvasRenderingContext2D, cx: number, cz: number, s: number, w: number, h: number, metro = false) {
    const C = this.city, [bx, bz] = C.bounds, x0 = cx - w / 2 / s, z0 = cz - h / 2 / s, x1 = cx + w / 2 / s, z1 = cz + h / 2 / s; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = COL[20]; g.fillRect(0, 0, w, h); g.setTransform(s, 0, 0, s, w / 2 - cx * s, h / 2 - cz * s); g.imageSmoothingEnabled = true; g.drawImage(this.base, bx, bz, this.base.width * 8, this.base.height * 8);
    if (s > 0.22) { const p = new Path2D(); for (const b of C.buildingsIn(x0, z0, x1, z1)) { if (b.min > 3) continue; for (const r of b.rings) { p.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]); p.closePath(); } } g.fillStyle = '#d5cfc3'; g.fill(p, 'evenodd'); }
    const max = s < 0.045 ? 2 : s < 0.1 ? 4 : s < 0.24 ? 7 : s < 0.6 ? 8 : 99, L: Record<string, Path2D> = {}, add = (k: string, p: Float32Array) => { const q = (L[k] ??= new Path2D()); q.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) q.lineTo(p[i], p[i + 1]); };
    for (const id of C.roadsIn(x0, z0, x1, z1)) { const r = C.roads[id], k = r.kind; if (k >= CAR_KINDS) { if (max > 20 && k < 21) add('foot', r.p); continue; } const lv = k >= 9 && k <= 13 ? k - 9 : k; if (lv > max) continue; add(lv <= 1 ? 'a' : lv <= 3 ? 'b' : lv <= 7 ? 'c' : 'd', r.p); } g.lineCap = g.lineJoin = 'round';
    const st = (k: string, col: string, m: number, px: number) => { const p = L[k]; if (!p) return; g.strokeStyle = col; g.lineWidth = Math.max(m, px / s); g.stroke(p); }; st('foot', '#cbbfa8', 1.6, 0.8); st('d', '#cfc8b9', 5, 0); st('c', '#cfc8b9', 9.5, 1.4); st('b', '#cdbd97', 15, 3); st('a', '#d9a45a', 17, 3.6); st('d', '#fff', 3.6, 0.7); st('c', '#fff', 7.6, 1); st('b', '#fff6dc', 12.6, 2); st('a', '#ffd48a', 14.4, 2.6);
    if (metro) for (const l of C.lines) { g.strokeStyle = l.color; g.lineWidth = 3 / s; g.globalAlpha = 0.75; g.beginPath(); let on = false; for (const n of l.stops) { const q = C.station(n); if (!q) continue; if (on) g.lineTo(q.x, q.z); else g.moveTo(q.x, q.z); on = true; } g.stroke(); g.globalAlpha = 1; }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  /** 小地图用的局部底图：1024 米见方，走远了才重画 */
  local(x: number, z: number): { c: HTMLCanvasElement; x: number; z: number; s: number } { const S = 1024, s = 1.1; if (!this.tile) { this.tile = document.createElement('canvas'); this.tile.width = this.tile.height = S; } if (Math.hypot(x - this.tx, z - this.tz) > 170) { this.tx = Math.round(x); this.tz = Math.round(z); this.draw(this.tile.getContext('2d')!, this.tx, this.tz, s, S, S); } return { c: this.tile, x: this.tx, z: this.tz, s }; }
}
export { BG, K };

export function drawArrow(g: CanvasRenderingContext2D, x: number, y: number, a: number, k: number) { g.save(); g.translate(x, y); g.rotate(a); g.scale(k, k); g.fillStyle = '#00756f'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath(); g.stroke(); g.fill(); g.restore(); }
