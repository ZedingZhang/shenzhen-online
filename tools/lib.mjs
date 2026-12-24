// 地图编译用的小工具：投影、PNG 读写、栅格化、多边形运算。
import fs from 'node:fs';
import zlib from 'node:zlib';
import ClipperLib from 'clipper-lib';

/** 局部平面坐标：原点在科技园一带，x 向东、z 向南，单位米 */
export const LAT0 = 22.53, LON0 = 113.935, KX = 102880, KZ = 110742;
export const proj = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0) * KZ];
/** 瓦片：384 米见方；地形格 16 米 */
export const TILE = 384, CELL = 16, X0 = -7296, Z0 = -13312, NX = 42, NZ = 54, X1 = X0 + NX * TILE, Z1 = Z0 + NZ * TILE;
export const GW = (NX * TILE) / CELL + 1, GH = (NZ * TILE) / CELL + 1;

export function readPng(file) {
  const b = fs.readFileSync(file); let p = 8, w = 0, h = 0, ch = 3; const id = [];
  while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || (d[9] !== 2 && d[9] !== 6)) throw new Error('不支持的 PNG 格式'); ch = d[9] === 6 ? 4 : 3; } else if (t === 'IDAT') id.push(d); p += n + 12; }
  const raw = zlib.inflateSync(Buffer.concat(id)), S = w * ch, out = new Uint8Array(S * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (S + 1)], o = y * S;
    for (let x = 0; x < S; x++) {
      const v = raw[y * (S + 1) + 1 + x], a = x >= ch ? out[o + x - ch] : 0, u = y ? out[o + x - S] : 0, c = x >= ch && y ? out[o + x - S - ch] : 0; let q = 0;
      if (f === 1) q = a; else if (f === 2) q = u; else if (f === 3) q = (a + u) >> 1; else if (f === 4) { const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c); q = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      out[o + x] = v + q;
    }
  }
  return { w, h, ch, data: out };
}
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
/** 写 PNG；ch：1 灰度，3 RGB */
export function writePng(file, w, h, ch, data) {
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4, 'latin1'); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = ch === 1 ? 0 : 2;
  const raw = Buffer.alloc((w * ch + 1) * h); for (let y = 0; y < h; y++) Buffer.from(data.buffer, data.byteOffset + y * w * ch, w * ch).copy(raw, y * (w * ch + 1) + 1);
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}

/** 奇偶规则扫描线填充。rings 为 [x,z,...] 数组，落在像素中心的才算 */
export function fillRings(rings, x0, z0, step, w, h, put) {
  let lo = Infinity, hi = -Infinity; for (const r of rings) for (let i = 1; i < r.length; i += 2) { lo = Math.min(lo, r[i]); hi = Math.max(hi, r[i]); }
  const j0 = Math.max(0, Math.ceil((lo - z0) / step - 0.5)), j1 = Math.min(h - 1, Math.floor((hi - z0) / step - 0.5)); if (j1 < j0) return; const rows = Array.from({ length: j1 - j0 + 1 }, () => []);
  for (const r of rings) for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) {
    let ax = r[k], az = r[k + 1], bx = r[i], bz = r[i + 1]; if (az === bz) continue; if (az > bz) { [ax, bx] = [bx, ax]; [az, bz] = [bz, az]; }
    for (let j = Math.max(j0, Math.ceil((az - z0) / step - 0.5)); j <= j1; j++) { const z = z0 + (j + 0.5) * step; if (z >= bz) break; if (z >= az) rows[j - j0].push(ax + ((bx - ax) * (z - az)) / (bz - az)); }
  }
  rows.forEach((xs, q) => { xs.sort((a, b) => a - b); for (let i = 0; i + 1 < xs.length; i += 2) { const a = Math.max(0, Math.ceil((xs[i] - x0) / step - 0.5)), b = Math.min(w - 1, Math.ceil((xs[i + 1] - x0) / step - 0.5) - 1); for (let x = a; x <= b; x++) put(x, q + j0); } });
}

export const S = 100; // clipper 用整数厘米
export const { Clipper, ClipType, PolyType, PolyFillType, ClipperOffset, JoinType, EndType } = ClipperLib;
export const toC = (r) => { const o = []; for (let i = 0; i < r.length; i += 2) o.push({ X: Math.round(r[i] * S), Y: Math.round(r[i + 1] * S) }); return o; };
export const fromC = (p) => { const o = []; for (const q of p) o.push(q.X / S, q.Y / S); return o; };
export function clip(type, subj, cl, sf = PolyFillType.pftNonZero, cf = PolyFillType.pftNonZero) { const c = new Clipper(), out = []; if (subj.length) c.AddPaths(subj, PolyType.ptSubject, true); if (cl.length) c.AddPaths(cl, PolyType.ptClip, true); c.Execute(type, out, sf, cf); return out; }
export const inter = (a, b) => (a.length && b.length ? clip(ClipType.ctIntersection, a, b) : []);
export const diff = (a, b) => (!a.length || !b.length ? a : clip(ClipType.ctDifference, a, b));
export const union = (a) => (a.length ? clip(ClipType.ctUnion, a, []) : []);
export const evenOdd = (a) => (a.length ? clip(ClipType.ctUnion, a, [], PolyFillType.pftEvenOdd) : []);
export function offsetLines(lines, hw, end = EndType.etOpenRound) { const o = new ClipperOffset(2, 0.3 * S), out = []; for (const l of lines) o.AddPath(l, JoinType.jtRound, end); o.Execute(out, hw * S); return out; }
export function offsetPolys(ps, d, join = JoinType.jtMiter) { if (!ps.length) return []; const o = new ClipperOffset(2, 0.3 * S), out = []; o.AddPaths(ps, join, EndType.etClosedPolygon); o.Execute(out, d * S); return out; }
/** 把带方向的路径整理成 [外环, 洞, 洞...] 列表 */
export function toPolys(paths) {
  const c = new Clipper(), tree = new ClipperLib.PolyTree(); c.AddPaths(paths, PolyType.ptSubject, true); c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero); const out = [];
  const walk = (n) => { for (const k of n.Childs()) { if (!k.IsHole()) out.push([k.Contour(), ...k.Childs().map((h) => h.Contour())]); walk(k); } }; walk(tree); return out;
}

export const area = (r) => { let a = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1]; return a / 2; };
export const centroid = (r) => { let x = 0, z = 0, a = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const c = r[j] * r[i + 1] - r[i] * r[j + 1]; a += c; x += (r[j] + r[i]) * c; z += (r[j + 1] + r[i + 1]) * c; } return Math.abs(a) < 1e-6 ? [r[0], r[1]] : [x / (3 * a), z / (3 * a)]; };
export const inRing = (r, x, z) => { let c = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1] > z !== r[j + 1] > z && x < ((r[j] - r[i]) * (z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c; return c; };
export const bbox = (rs) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const r of rs) for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); c = Math.max(c, r[i]); b = Math.min(b, r[i + 1]); d = Math.max(d, r[i + 1]); } return [a, b, c, d]; };
/** 道格拉斯-普克简化（开口折线） */
export function simplify(r, tol) {
  const n = r.length / 2; if (n < 3) return r; const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const st = [[0, n - 1]];
  while (st.length) { const [a, b] = st.pop(); let m = tol, k = -1; const ax = r[a * 2], az = r[a * 2 + 1], dx = r[b * 2] - ax, dz = r[b * 2 + 1] - az, L = dx * dx + dz * dz; for (let i = a + 1; i < b; i++) { const px = r[i * 2] - ax, pz = r[i * 2 + 1] - az, t = L ? Math.max(0, Math.min(1, (px * dx + pz * dz) / L)) : 0, d = Math.hypot(px - dx * t, pz - dz * t); if (d > m) { m = d; k = i; } } if (k > 0) { keep[k] = 1; st.push([a, k], [k, b]); } }
  const o = []; for (let i = 0; i < n; i++) if (keep[i]) o.push(r[i * 2], r[i * 2 + 1]); return o;
}
/** 闭合环简化：从最远的两点切开各自简化 */
export function simplifyRing(r, tol) {
  if (r.length <= 8) return r; let k = 0, m = 0; for (let i = 2; i < r.length; i += 2) { const d = (r[i] - r[0]) ** 2 + (r[i + 1] - r[1]) ** 2; if (d > m) { m = d; k = i; } }
  const a = simplify(r.slice(0, k + 2), tol), b = simplify([...r.slice(k), r[0], r[1]], tol), o = [...a, ...b.slice(2, -2)]; return o.length >= 6 ? o : r;
}
export class Grid {
  constructor(size) { this.s = size; this.m = new Map(); }
  key(i, j) { return i * 100003 + j; }
  add(b, v) { const s = this.s; for (let i = Math.floor(b[0] / s); i <= Math.floor(b[2] / s); i++) for (let j = Math.floor(b[1] / s); j <= Math.floor(b[3] / s); j++) { const k = this.key(i, j), a = this.m.get(k); if (a) a.push(v); else this.m.set(k, [v]); } }
  get(b) { const s = this.s, o = new Set(); for (let i = Math.floor(b[0] / s); i <= Math.floor(b[2] / s); i++) for (let j = Math.floor(b[1] / s); j <= Math.floor(b[3] / s); j++) for (const v of this.m.get(this.key(i, j)) ?? []) o.add(v); return o; }
}
/** 带方向的确定性随机 */
export const hash = (x, y = 0) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
