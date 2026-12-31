// 把 OSM 与高程原始数据编译成游戏用的地图：
//   public/map/city.json   建筑、道路、立交、地铁站、地点等语义数据
//   public/map/tiles.bin   按瓦片切好的地表分区（互不重叠，运行时直接三角化）
//   public/map/terrain.bin 地形高程，16 米格，单位厘米
//   public/map/cover.png   每像素 4 米的地表类别图，远景地面和地图底图共用
import fs from 'node:fs';
import { surfacePolygons } from './surface-polygons.mjs';
import { gradeRoads, gradeTerrain } from './road-profile.mjs';
import { fitJunctions, fitShoulders } from './road-junctions.mjs';
import { spaceWalks } from './walkways.mjs';
import { assignLanes, taggedLanes } from './road-lanes.mjs';
import { groundShoulders, lineOffset, prepareRoads } from '../src/world/roadShape.ts';
import { clearStreetFronts, openStreetPassages, sidewalkWidth } from './street-fronts.mjs';
import { moveEntrances } from './metro-clearance.mjs';
import { proj, TILE, CELL, X0, Z0, X1, Z1, NX, NZ, GW, GH, readPng, writePng, fillRings, toC, fromC, inter, diff, union, evenOdd, offsetLines, offsetPolys, toPolys, area, centroid, inRing, bbox, simplify, simplifyRing, Grid, hash } from './lib.mjs';

const t00 = Date.now(), log = (...a) => console.log(((Date.now() - t00) / 1000).toFixed(1).padStart(6) + 's', ...a);
const raw = (f) => JSON.parse(fs.readFileSync(new URL('../data/raw/' + f, import.meta.url))).elements;
const OUT = new URL('../public/map/', import.meta.url); fs.mkdirSync(OUT, { recursive: true });
/** 地表类别。顺序写进 tiles.bin，与 src/world/city.ts 的 Surf 对应 */
export const C = { base: 0, road: 1, walk: 2, path: 3, median: 4, water: 5, pitch: 6, court: 7, track: 8, plaza: 9, parking: 10, sand: 11, pool: 12, grass: 13, wood: 14, dirt: 15, industrial: 16, residential: 17, wetland: 18, farm: 19, sea: 20 };
const strings = [], sIdx = new Map(), str = (s) => { if (!s) return -1; let i = sIdx.get(s); if (i === undefined) { i = strings.length; strings.push(s); sIdx.set(s, i); } return i; };
const zh = (t) => (t['name:zh-Hans'] || t['name:zh'] || t.name || '').trim();
const inWorld = (b, m = 0) => b[2] > X0 - m && b[0] < X1 + m && b[3] > Z0 - m && b[1] < Z1 + m;

/** 要素的几何 → 环列表（奇偶规则） */
function ringsOf(e) {
  const G = (g) => { const o = []; for (const p of g) { if (!p) continue; const [x, z] = proj(p.lon, p.lat); o.push(x, z); } return o; };
  if (e.type === 'way') { const r = G(e.geometry); if (r.length >= 8 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) return [r.slice(0, -2)]; return []; }
  const segs = (e.members ?? []).filter((m) => m.type === 'way' && m.geometry && (m.role === 'outer' || m.role === 'inner' || m.role === '')).map((m) => G(m.geometry)), out = [];
  while (segs.length) { // 首尾相接拼环
    let c = segs.pop(), go = true;
    while (go && Math.hypot(c[0] - c[c.length - 2], c[1] - c[c.length - 1]) > 0.05) { go = false; const ex = c[c.length - 2], ez = c[c.length - 1]; for (let i = 0; i < segs.length; i++) { const s = segs[i], n = s.length; if (Math.hypot(s[0] - ex, s[1] - ez) < 0.05) { c = c.concat(s.slice(2)); segs.splice(i, 1); go = true; break; } if (Math.hypot(s[n - 2] - ex, s[n - 1] - ez) < 0.05) { const r = []; for (let k = n - 4; k >= 0; k -= 2) r.push(s[k], s[k + 1]); c = c.concat(r); segs.splice(i, 1); go = true; break; } } }
    if (Math.hypot(c[0] - c[c.length - 2], c[1] - c[c.length - 1]) < 0.05) c = c.slice(0, -2); if (c.length >= 6) out.push(c);
  }
  return out;
}

// ================================================================ 海岸线 → 海面多边形
const landuse = raw('landuse.json');
function seaPolygons() {
  const ways = landuse.filter((e) => e.type === 'way' && e.tags.natural === 'coastline').map((w) => ({ a: w.nodes[0], b: w.nodes[w.nodes.length - 1], p: w.geometry.flatMap((g) => proj(g.lon, g.lat)) })), chains = [];
  while (ways.length) { let c = ways.pop(), go = true; while (go && c.a !== c.b) { go = false; for (let i = 0; i < ways.length; i++) { const w = ways[i]; if (w.a === c.b) { c = { a: c.a, b: w.b, p: c.p.concat(w.p.slice(2)) }; ways.splice(i, 1); go = true; break; } if (w.b === c.a) { c = { a: w.a, b: c.b, p: w.p.concat(c.p.slice(2)) }; ways.splice(i, 1); go = true; break; } } } chains.push(c); }
  // 边框参数：从左上角起顺时针 0..周长
  const W = X1 - X0, H = Z1 - Z0, P = 2 * (W + H), par = (x, z) => (Math.abs(z - Z0) < 1e-6 ? x - X0 : Math.abs(x - X1) < 1e-6 ? W + z - Z0 : Math.abs(z - Z1) < 1e-6 ? W + H + (X1 - x) : 2 * W + H + (Z1 - z)), at = (t) => { t = ((t % P) + P) % P; return t < W ? [X0 + t, Z0] : t < W + H ? [X1, Z0 + t - W] : t < 2 * W + H ? [X1 - (t - W - H), Z1] : [X0, Z1 - (t - 2 * W - H)]; }, corners = [0, W, W + H, 2 * W + H];
  const pieces = [], islands = [];
  for (const c of chains) {
    if (c.a === c.b) { const r = c.p.slice(0, -2); if (inWorld(bbox([r]))) islands.push(r); continue; }
    let cur = null; const p = c.p, In = (x, z) => x >= X0 && x <= X1 && z >= Z0 && z <= Z1;
    for (let i = 0; i + 3 < p.length; i += 2) { // Liang–Barsky 逐段裁剪
      const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az; let t0 = 0, t1 = 1, ok = true;
      for (const [q, r] of [[-dx, ax - X0], [dx, X1 - ax], [-dz, az - Z0], [dz, Z1 - az]]) { if (Math.abs(q) < 1e-12) { if (r < 0) ok = false; } else { const t = r / q; if (q < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t); } }
      if (!ok || t0 >= t1) { cur = null; continue; } const snap = (t) => { let x = ax + dx * t, z = az + dz * t; if (t > 0 && t < 1) { const d = [Math.abs(x - X0), Math.abs(x - X1), Math.abs(z - Z0), Math.abs(z - Z1)], k = d.indexOf(Math.min(...d)); if (k === 0) x = X0; else if (k === 1) x = X1; else if (k === 2) z = Z0; else z = Z1; } return [x, z]; };
      const A = snap(t0), B = snap(t1); if (!cur) { cur = { p: [...A], open: In(ax, az) && t0 === 0 }; pieces.push(cur); } cur.p.push(...B); if (t1 < 1) cur = null; else cur.end = In(p[i + 2], p[i + 3]);
    }
  }
  const ends = pieces.map((q) => ({ s: par(q.p[0], q.p[1]), e: par(q.p[q.p.length - 2], q.p[q.p.length - 1]) })), used = new Set(), sea = []; log('海岸线', chains.length, '条链，裁剪后', pieces.length, '段，岛', islands.length);
  for (let i = 0; i < pieces.length; i++) {
    if (used.has(i)) continue; let k = i, ring = []; for (let guard = 0; guard < 200; guard++) { used.add(k); ring = ring.concat(pieces[k].p); const e = ends[k].e; let best = -1, bd = Infinity; ends.forEach((q, j) => { const d = (((q.s - e) % P) + P) % P; if (d < bd) { bd = d; best = j; } }); for (const c of corners.map((c) => (((c - e) % P) + P) % P).filter((d) => d < bd).sort((a, b) => a - b)) ring.push(...at(e + c)); if (best === i) break; k = best; }
    sea.push(ring);
  }
  return diff(evenOdd(sea.map(toC)), evenOdd(islands.map(toC)));
}
const seaC = seaPolygons(); log('海面', seaC.length, '个环，面积', (seaC.reduce((s, p) => s + area(fromC(p)), 0) / 1e6).toFixed(1), 'km²');

// ================================================================ 面状地物分类
const feats = []; // {c, paths(clipper), box, rings}
const areaClass = (t) => {
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'basin' || t.landuse === 'reservoir') return C.water;
  if (t.leisure === 'swimming_pool') return C.pool; if (t.leisure === 'track') return C.track;
  if (t.leisure === 'pitch') return /soccer|football|cricket|rugby/.test(t.sport ?? '') || t.surface === 'grass' || t.surface === 'artificial_turf' ? C.pitch : C.court;
  if (t.natural === 'sand' || t.natural === 'beach' || t.natural === 'shingle') return C.sand; if (t.natural === 'wetland') return C.wetland;
  if (t.natural === 'wood' || t.landuse === 'forest' || t.natural === 'scrub' || t.natural === 'shrubbery') return C.wood;
  if (t.landuse === 'orchard' || t.landuse === 'farmland' || t.landuse === 'farmyard') return C.farm;
  if (t.landuse === 'construction' || t.landuse === 'brownfield' || t.landuse === 'greenfield') return C.dirt;
  if (t.amenity === 'parking') return C.parking; if (t.place === 'square') return C.plaza;
  if (t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'grass' || t.landuse === 'flowerbed' || t.landuse === 'village_green' || t.natural === 'grassland' || t.landuse === 'recreation_ground' || t.landuse === 'cemetery' || t.leisure === 'nature_reserve' || t.leisure === 'golf_course') return C.grass;
  if (t.landuse === 'industrial' || t.landuse === 'depot' || t.landuse === 'railway' || t.landuse === 'military') return C.industrial;
  if (t.landuse === 'residential' || t.amenity === 'school' || t.amenity === 'university' || t.amenity === 'hospital') return C.residential; return -1;
};
for (const e of landuse) {
  if (e.type === 'node' || !e.tags) continue; const c = areaClass(e.tags); if (c < 0) continue; if (e.tags.tunnel || Number(e.tags.layer) < 0 || e.tags.location === 'underground') continue;
  const rings = ringsOf(e); if (!rings.length) continue; const b = bbox(rings); if (!inWorld(b)) continue; feats.push({ c, b, paths: evenOdd(rings.map((r) => toC(simplifyRing(r, 0.25)))), t: e.tags, a: Math.abs(rings.reduce((s, r) => Math.max(s, Math.abs(area(r))), 0)) });
}
log('面状地物', feats.length);

// ================================================================ 地形
const RW = GW, RH = GH, gx = (i) => X0 + i * CELL, gz = (j) => Z0 + j * CELL;
const cellMask = (test, grow = 0) => { const m = new Uint8Array(RW * RH); for (const f of feats) if (test(f)) fillRings(f.paths.map(fromC), X0 - CELL / 2, Z0 - CELL / 2, CELL, RW, RH, (x, y) => { m[y * RW + x] = 1; }); for (let g = 0; g < grow; g++) { const s = m.slice(); for (let y = 1; y < RH - 1; y++) for (let x = 1; x < RW - 1; x++) { const i = y * RW + x; if (!s[i] && (s[i - 1] || s[i + 1] || s[i - RW] || s[i + RW])) m[i] = 1; } } return m; };
function rawDem() {
  const Z = 13, tiles = new Map(), n = 2 ** Z, get = (px, py) => { const tx = px >> 8, ty = py >> 8, k = tx + ',' + ty; let t = tiles.get(k); if (!t) { t = readPng(new URL(`../data/raw/dem/${Z}-${tx}-${ty}.png`, import.meta.url)); tiles.set(k, t); } const o = ((py & 255) * 256 + (px & 255)) * t.ch; return t.data[o] * 256 + t.data[o + 1] + t.data[o + 2] / 256 - 32768; };
  const out = new Float32Array(RW * RH);
  for (let j = 0; j < RH; j++) for (let i = 0; i < RW; i++) { const lon = gx(i) / 102880 + 113.935, lat = -gz(j) / 110742 + 22.53, fx = ((lon + 180) / 360) * n * 256 - 0.5, fy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n * 256 - 0.5, x = Math.floor(fx), y = Math.floor(fy), u = fx - x, v = fy - y; out[j * RW + i] = (get(x, y) * (1 - u) + get(x + 1, y) * u) * (1 - v) + (get(x, y + 1) * (1 - u) + get(x + 1, y + 1) * u) * v; }
  return out;
}
const sep = (src, r, op) => { // 可分离的方窗最小/最大
  const a = new Float32Array(src.length), b = new Float32Array(src.length); for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) { let v = src[y * RW + x]; for (let k = Math.max(0, x - r); k <= Math.min(RW - 1, x + r); k++) v = op(v, src[y * RW + k]); a[y * RW + x] = v; }
  for (let x = 0; x < RW; x++) for (let y = 0; y < RH; y++) { let v = a[y * RW + x]; for (let k = Math.max(0, y - r); k <= Math.min(RH - 1, y + r); k++) v = op(v, a[k * RW + x]); b[y * RW + x] = v; } return b;
};
const blur = (src, r) => { const a = new Float32Array(src.length), b = new Float32Array(src.length); for (const [s, d, st, len, n] of [[src, a, 1, RW, RH], [a, b, RW, RH, RW]]) for (let q = 0; q < n; q++) { const o = st === 1 ? q * RW : q; let sum = 0, c = 0; for (let k = 0; k < Math.min(r, len); k++) { sum += s[o + k * st]; c++; } for (let k = 0; k < len; k++) { if (k + r < len) { sum += s[o + (k + r) * st]; c++; } if (k - r - 1 >= 0) { sum -= s[o + (k - r - 1) * st]; c--; } d[o + k * st] = sum / c; } } return b; };
const buildingsRaw = (() => {
  const seen = new Set(), out = [];
  for (let i=0; i<5; i++) for (const b of raw(`buildings-${i}.json`)) {
    const k = b.type+b.id;
    if (seen.has(k) || b.tags.building==='no') continue;
    seen.add(k);
    const rings = ringsOf(b).map(q=>simplifyRing(q,.15));
    if (!rings.length) continue;
    // 关系中的内院未必排在外环之后。一栋楼有多个独立外轮廓时，也必须分别建模。
    const polys = rings.length===1 ? [rings] : toPolys(evenOdd(rings.map(toC))).map(poly=>poly.map(fromC));
    for (const r of polys) {
      const box = bbox(r);
      if (!inWorld(box,-4) || box[0]<=X0 || box[1]<=Z0 || box[2]>=X1 || box[3]>=Z1) continue;
      // 春茧的网壳由 landmarks 单独生成，不能再把屋盖当一栋从地面长起的场馆。
      if (b.tags.building==='roof' && box[0]>742 && box[2]<1268 && box[1]>900 && box[3]<1160 && +b.tags.layer>0) continue;
      out.push({id:b.id,t:b.tags,r,b:box});
    }
  }
  return out;
})();
log('建筑要素', buildingsRaw.length);
const H = (() => {
  const dem = rawDem(); for (let i = 0; i < dem.length; i++) dem[i] = Math.max(0, dem[i]);
  // 高程瓦片在城区混入了楼顶高度：城区用开运算取地面，山林保留原始起伏
  let ground = sep(sep(dem, 7, Math.min), 6, Math.max); ground = blur(blur(ground, 4), 4);
  const wood = cellMask((f) => f.c === C.wood || (f.c === C.grass && f.a > 60000) || f.c === C.farm), built = new Uint8Array(RW * RH); for (const b of buildingsRaw) { const x0 = Math.floor((b.b[0] - X0) / CELL), x1 = Math.ceil((b.b[2] - X0) / CELL), y0 = Math.floor((b.b[1] - Z0) / CELL), y1 = Math.ceil((b.b[3] - Z0) / CELL); for (let y = Math.max(0, y0 - 1); y <= Math.min(RH - 1, y1 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(RW - 1, x1 + 1); x++) built[y * RW + x] = 1; }
  const w0 = new Float32Array(RW * RH); for (let i = 0; i < w0.length; i++) w0[i] = wood[i] && !built[i] && dem[i] > 22 && ground[i] > 9 ? 1 : 0; const w = blur(blur(w0, 6), 5), soft = blur(dem, 1), h = new Float32Array(RW * RH);
  for (let i = 0; i < h.length; i++) { const k = Math.min(1, w[i] * 1.5), g = ground[i], low = 3.2 + Math.max(0, g - 5) * Math.min(1, g / 14); h[i] = low * (1 - k) + Math.max(low, soft[i]) * k; }
  // 内陆水体：湖面整平；河道取平滑后的水位
  const waters = feats.filter((f) => f.c === C.water && f.a > 300), lv = blur(blur(sep(h, 2, Math.min), 5), 5);
  for (const f of waters) {
    const rs = f.paths.map(fromC), cells = []; fillRings(rs, X0 - CELL / 2, Z0 - CELL / 2, CELL, RW, RH, (x, y) => cells.push(y * RW + x)); if (!cells.length) continue; let per = 0; for (const r of rs) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) per += Math.hypot(r[i] - r[j], r[i + 1] - r[j + 1]);
    const long = (per * per) / f.a > 60 && per > 1500; let lvl = 0; if (!long) { const v = cells.map((i) => h[i]).sort((a, b) => a - b); lvl = Math.max(3.2, v[Math.floor(v.length * 0.25)]); }
    f.level = long ? null : lvl; const ring = new Set(cells); for (const i of cells) for (const d of [-1, 1, -RW, RW, -RW - 1, -RW + 1, RW - 1, RW + 1]) if (i + d >= 0 && i + d < h.length) ring.add(i + d);
    for (const i of ring) h[i] = long ? Math.max(3.2, lv[i]) : lvl;
  }
  return h;
})();
/** 三角化地形上的高度，与运行时一致：每格沿 (0,0)-(1,1) 对角线切开 */
const hAt = (x, z, data=H) => { const u = Math.max(0, Math.min(RW - 1.001, (x - X0) / CELL)), v = Math.max(0, Math.min(RH - 1.001, (z - Z0) / CELL)), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, o = j * RW + i, h00 = data[o], h10 = data[o + 1], h01 = data[o + RW], h11 = data[o + RW + 1]; return a >= b ? h00 + (h10 - h00) * a + (h11 - h10) * b : h00 + (h01 - h00) * b + (h11 - h01) * a; };
{ let m = 0, mi = 0; H.forEach((v, i) => { if (v > m) { m = v; mi = i; } }); log('地形最高', m.toFixed(1), '米，在', gx(mi % RW), gz(Math.floor(mi / RW)), '大南山附近', Math.max(...Array.from({ length: 60 }, (_, k) => hAt(-3200 + (k % 10) * 200, 1800 + Math.floor(k / 10) * 300))).toFixed(1)); }

// ================================================================ 道路
const KINDS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'busway', 'pedestrian', 'footway', 'path', 'cycleway', 'steps', 'track'];
const CAR = 15; // 前 15 种走汽车
const roads = [], nodeUse = new Map();
// 棚下通道单独追加，保持既有道路编号。仅恢复两端接入路网且车道净空足够的地面通道。
const obstacles = new Grid(64);
for (const b of buildingsRaw) {
  if (b.t.building==='roof' || b.t.barrier==='toll_booth' || parseFloat(b.t.min_height)>=3 ||
      +b.t['building:min_level']>=1 || +b.t.layer<0 || b.t.location==='underground') continue;
  obstacles.add(b.b,b.r);
}
function throughShelter(r) {
  if (!r.car || !nodeUse.has(r.n[0]) || !nodeUse.has(r.n.at(-1))) return false;
  for (let i=1; i<r.p.length; i++) {
    const [x,z] = r.p[i-1], dx = r.p[i][0]-x, dz = r.p[i][1]-z, L = Math.hypot(dx,dz);
    if (!L) continue;
    const count = Math.ceil(L/1.5);
    for (let j=0; j<=count; j++) for (const side of [-1.2,0,1.2]) {
      const u = x+dx*j/count-dz*side/L, v = z+dz*j/count+dx*side/L;
      for (const rings of obstacles.get([u,v,u,v]))
        if (inRing(rings[0],u,v) && !rings.some((ring,k)=>k && inRing(ring,u,v))) return false;
    }
  }
  return true;
}
const ways = raw('roads.json').sort((a,b)=>Number(a.tags.covered==='yes')-Number(b.tags.covered==='yes'));
for (const w of ways) {
  const t = w.tags, kind = KINDS.indexOf(t.highway); if (kind < 0 || t.tunnel || Number(t.layer) < 0 || t.indoor === 'yes' || t.level?.startsWith('-')) continue; if (t.area === 'yes') { const r = ringsOf(w); if (r.length) feats.push({ c: C.plaza, b: bbox(r), paths: evenOdd(r.map(toC)), t, a: 0 }); continue; }
  const p = w.geometry.map((g) => proj(g.lon, g.lat)); let i0 = 0, i1 = p.length - 1; const In = ([x, z]) => x > X0 + 6 && x < X1 - 6 && z > Z0 + 6 && z < Z1 - 6; while (i0 <= i1 && !In(p[i0])) i0++; while (i1 >= i0 && !In(p[i1])) i1--; if (i1 - i0 < 1) continue;
  const car = kind < CAR, single = t.oneway === 'yes' || t.oneway === '1' || t.junction === 'roundabout' || (t.highway === 'motorway' && t.oneway !== 'no') || (/_link$/.test(t.highway) && t.oneway !== 'no'), rev = t.oneway === '-1';
  // 机动车道路的车道数和宽度要参照相邻路段，等全部道路读完再定。
  let lanes = 0, ahead = 0, oneway = single || rev, width = 0;
  if (car) ({ lanes, ahead, oneway = oneway } = taggedLanes(t, t.highway, oneway));
  else { const q = parseFloat(t.width); width = q > 0.8 && q < 14 ? q : { pedestrian: 6, footway: 2.6, path: 1.6, cycleway: 2.6, steps: 2.8, track: 3 }[t.highway]; }
  const r = { id: w.id, kind, highway: t.highway, car, name: zh(t), lanes, ahead, width, oneway, bridge: !!t.bridge, layer: Math.max(t.bridge ? 1 : 0, Number(t.layer) || 0), steps: t.highway === 'steps', crossing: t.footway === 'crossing' || t.path === 'crossing' || t.cycleway === 'crossing', sidewalk: t.footway === 'sidewalk', n: w.nodes.slice(i0, i1 + 1), p: p.slice(i0, i1 + 1) };
  if (t.covered==='yes' && !throughShelter(r)) continue;
  if (rev) { r.n.reverse(); r.p.reverse(); } roads.push(r); for (const n of new Set(r.n)) nodeUse.set(n, (nodeUse.get(n) ?? 0) + 1); nodeUse.set(r.n[0], nodeUse.get(r.n[0]) + 1); nodeUse.set(r.n[r.n.length - 1], nodeUse.get(r.n[r.n.length - 1]) + 1);
}
log('道路', roads.length, '车道', assignLanes(roads.filter(r => r.car)));
// 海岸线独立于内陆水系，整坡时也要锁定海面上的地形格。
const waterCells = cellMask(f => f.c===C.water);
fillRings(seaC.map(fromC),X0-CELL/2,Z0-CELL/2,CELL,RW,RH,(i,j)=>{waterCells[j*RW+i]=2;});
gradeTerrain(roads,H,waterCells);
const walkEnds = new Map();
// 桥与天桥：先找它跨过了什么，给跨越点定净空，再沿路网按最大坡度向两侧放坡
{
  const segs = new Grid(60), rail = raw('rail.json').filter((e) => e.type === 'way' && !e.tags.tunnel && ['rail', 'subway', 'light_rail'].includes(e.tags.railway)).map((e) => ({ rail: true, layer: Math.max(e.tags.bridge ? 1 : 0, Number(e.tags.layer) || 0), p: e.geometry.map((g) => proj(g.lon, g.lat)) })).filter((e) => e.layer === 0);
  for (const r of [...roads.filter((q) => q.car || q.kind === 15), ...rail]) for (let i = 1; i < r.p.length; i++) { const [a, b] = [r.p[i - 1], r.p[i]]; segs.add([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], { r, a, b }); }
  let fake = -1; const req = new Map(), crossings = []; let nx = 0;
  // 步行路网的断头路不能接到禁止步行的快速路匝道中央。只断开没有其他出口的端点，
  // 避免继承匝道标高，让地面步道留在高架下。
  const blocked = new Set(), usable = new Map();
  for (const r of roads) for (const n of r.n) {
    if ([0,9,10].includes(r.kind)) blocked.add(n);
    else usable.set(n,(usable.get(n) ?? 0)+1);
  }
  for (const r of roads) if (r.sidewalk) for (const k of [0,r.n.length-1]) {
    if (blocked.has(r.n[k]) && usable.get(r.n[k])===1) {
      walkEnds.set(fake,r.n[k]);
      r.n[k] = fake--;
    }
  }
  for (const r of roads.filter((q) => q.bridge || q.layer > 0)) {
    const np = [r.p[0]], nn = [r.n[0]];
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i-1], b = r.p[i], hits = [], dx = b[0]-a[0], dz = b[1]-a[1];
      for (const s of segs.get([Math.min(a[0],b[0])-1,Math.min(a[1],b[1])-1,Math.max(a[0],b[0])+1,Math.max(a[1],b[1])+1])) {
        // 抬高的普通道路和行人天桥偶尔标为同一层，仍需要给桥下车道留出净空。
        const footbridge = !r.car && r.bridge && !r.crossing && s.r.car && !s.r.bridge && s.r.layer===r.layer;
        if (s.r===r || (s.r.layer>=r.layer && !footbridge)) continue;
        const ux = s.b[0]-s.a[0], uz = s.b[1]-s.a[1], det = dx*uz-dz*ux;
        if (Math.abs(det)<1e-6) continue;
        const px = s.a[0]-a[0], pz = s.a[1]-a[1];
        const u = (px*uz-pz*ux)/det, v = (px*dz-pz*dx)/det;
        if (u>.001 && u<.999 && v>=0 && v<=1) hits.push({u,lower:s.r});
      }
      hits.sort((p,q)=>p.u-q.u);
      let last = -Infinity, id;
      for (const {u,lower} of hits) {
        const p = [a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u];
        if ((u-last)*Math.hypot(b[0]-a[0],b[1]-a[1])>.5) {
          last = u;
          id = fake--;
          np.push(p);
          nn.push(id);
          req.set(id,r.layer*(r.car ? 6.3 : 5.8));
          nx++;
        }
        if (lower.car) crossings.push({id,p,lower,upper:r});
      }
      np.push(b);
      nn.push(r.n[i]);
    }
    r.p = np; r.n = nn; r.cross = nn.some((k) => req.has(k));
  }
  // 桥的内部节点：两侧都还是桥就保持架空
  const nonBridge = new Set(); for (const r of roads) if (!(r.bridge || r.layer > 0)) for (const n of r.n) nonBridge.add(n); const chain = new Map(); for (const r of roads) if (r.cross) for (const n of [r.n[0], r.n[r.n.length - 1]]) chain.set(n, 1);
  for (let it = 0; it < 6; it++) for (const r of roads) if ((r.bridge || r.layer > 0) && !r.cross && (chain.has(r.n[0]) || chain.has(r.n[r.n.length - 1]))) { chain.set(r.n[0], 1); chain.set(r.n[r.n.length - 1], 1); r.lift = true; }
  for (const r of roads) if ((r.bridge || r.layer > 0) && (r.cross || r.lift)) for (const n of r.n) if (!nonBridge.has(n) && !req.has(n)) req.set(n, r.layer * (r.car ? 6.3 : 5.8) * 0.97); else;
  gradeRoads(roads,req,hAt,buildingsRaw,fake,crossings);
  log('跨越点', nx, '架空或坡道路段', roads.filter(r => r.hi>0).length);
}
// 与游戏共用节点、分米精度的折线和横断面。桥脚加宽的部分也要从人行道中扣掉。
const nid = new Map(), ni = (n) => { let i = nid.get(n); if (i === undefined) { i = nid.size; nid.set(n, i); } return i; };
const roadNodes = new Map();
for (const r of roads) {
  const nn = [];
  r.n.forEach((n,i)=>{ if (!i || i===r.n.length-1 || nodeUse.get(n)>1) nn.push(i,ni(walkEnds.get(n) ?? n)); });
  roadNodes.set(r,nn);
}
// 新增的步道端点排在路网末尾，保留所有原节点编号。
for (const [r,nn] of roadNodes) if (r.sidewalk) for (const k of [0,nn.length-2]) {
  const id = r.n[nn[k]];
  if (walkEnds.has(id)) nn[k+1] = ni(id);
}
const elevated = (r,i) => r.bridge || r.up[i]>0 || r.up[i+1]>0;
function bridgeSections() {
  const sections = new Map();
  for (const r of roads) if (r.car) {
    const p = Float32Array.from(r.p.flat(),v=>Math.round(v*10)/10);
    let len = 0;
    for (let k=2;k<p.length;k+=2) len += Math.hypot(p[k]-p[k-2],p[k+1]-p[k-1]);
    sections.set(r,{kind:r.kind,oneway:r.oneway,lanes:r.lanes,ahead:r.ahead,w:Math.round(r.width*10)/10,n:roadNodes.get(r),p,len});
  }
  for (const [r,s] of sections) if (r.bridge || r.hi) {
    s.deck = Uint8Array.from(r.up.slice(1),(_,i)=>Number(elevated(r,i)));
  }
  prepareRoads([...sections.values()],CAR);
  return sections;
}
fitJunctions(roads,bridgeSections(),hAt);
// 有些平面道路在两个界内节点之间绕出了地图。保留每一段界内道路，
// 在边缘留出车身和掉头空间。等已有桥梯、道路和节点编号确定后，再追加分段与断点。
function splitAtBounds(cars) {
  const inset=cars ? 6 : 1.5;
  const inside=([x,z])=>x>X0+inset && x<X1-inset && z>Z0+inset && z<Z1-inset;
  const limit=(v,d,min,max)=>d>0 ? (max-inset-v)/d : d<0 ? (min+inset-v)/d : Infinity;
  for (let id=0,n=roads.length;id<n;id++) {
    const r=roads[id];
    if (Boolean(r.car)!==cars || r.bridge || r.hi || r.flat || r.p.every(inside)) continue;
    // 步道让开桥墩后可能增加了折点，路口索引和人行道的独立端点以调整后的表为准。
    const ids=new Map(), original=roadNodes.get(r);
    for (let k=0;k<original.length;k+=2) ids.set(r.n[original[k]],original[k+1]);
    let first=true;
    for (let i=0;i<r.p.length;) {
      if (!inside(r.p[i])) { i++; continue; }
      const start=i;
      while (i<r.p.length && inside(r.p[i])) i++;
      const p=r.p.slice(start,i), nodes=r.n.slice(start,i);
      for (const head of [true,false]) {
        const j=head ? start : i-1, outside=r.p[head ? start-1 : i];
        if (!outside) continue;
        const [x,z]=r.p[j], dx=outside[0]-x, dz=outside[1]-z;
        const t=Math.min(limit(x,dx,X0,X1),limit(z,dz,Z0,Z1));
        if (t*Math.hypot(dx,dz)<.3) continue;
        const point=[x+dx*t,z+dz*t];
        if (head) { p.unshift(point); nodes.unshift(Symbol()); }
        else { p.push(point); nodes.push(Symbol()); }
      }
      if (p.length<2) continue;
      const part={...r,p,n:nodes,up:p.map(()=>0),y:p.map(q=>hAt(...q))}, nn=[];
      nodes.forEach((key,j)=>{
        if (ids.has(key)) nn.push(j,ids.get(key));
        else if (j===0 || j===nodes.length-1) nn.push(j,ni(key));
      });
      roadNodes.set(part,nn);
      if (first) roads[id]=part;
      else roads.push(part);
      first=false;
    }
  }
}
spaceWalks(roads,bridgeSections(),roadNodes,hAt);
splitAtBounds(true);
splitAtBounds(false);
const sections = bridgeSections(), landings = new Grid(TILE), rampEnds = new Set();
const terrain = Int16Array.from(H,v=>Math.round(v*50));
fitShoulders(sections,(x,z)=>hAt(x,z,terrain)/50);
/** 切成贴地段和架空段 */
const groundLines = [], decks = [];
for (const r of roads) {
  let start = 0;
  for (let i=1; i<r.p.length; i++) {
    if (i<r.p.length-1 && elevated(r,i)===elevated(r,start)) continue;
    if (elevated(r,start)) decks.push({r,a:start,b:i});
    else groundLines.push({r,p:r.p.slice(start,i+1)});
    start = i;
  }
}
// 引道的坡脚也铺沥青。按离地高度截到桥下，避免低矮的一端被 15 厘米高的人行道横穿。
// 在瓦片分区时扣除水域，水上和岸上共用桥面，但不把桥底的河道填平。
for (const {r,a,b} of decks) if (r.car) {
  const s = sections.get(r);
  // 匝道没有随车道生成的人行道。坡脚外第一段若接斑马线，步道铺到路沿为止。
  if (r.kind>=9 && r.kind<=13) {
    if (a>0) rampEnds.add(r.n[a-1]);
    if (b+1<r.n.length) rampEnds.add(r.n[b+1]);
  }
  const edge = (i,side) => {
    const d = lineOffset(s,i,side*(s.w/2+.45));
    return [s.p[i*2]+s.side[i*2]*d,s.p[i*2+1]+s.side[i*2+1]*d];
  };
  for (let i=a; i<b; i++) {
    const u = r.up[i], v = r.up[i+1], end = 1;
    if (Math.min(u,v)>=end) continue;
    const p = r.p[i], q = r.p[i+1], at = t => [p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t];
    const t0 = u>end ? (u-end)/(u-v) : 0, t1 = v>end ? (end-u)/(v-u) : 1;
    groundLines.push({r,landing:true,p:[t0 ? at(t0) : p,t1<1 ? at(t1) : q]});
    // 并道渐变和折角会把外侧轮迹带到原始等宽路面以外。
    if (!s.shoulder?.subarray(2*i,2*i+4).some(w=>w>0) &&
        Math.hypot(s.side[2*i],s.side[2*i+1])<=1.08 &&
        Math.hypot(s.side[2*i+2],s.side[2*i+3])<=1.08) continue;
    const point = (side,t) => {
      const start = edge(i,side), finish = edge(i+1,side);
      return start.map((x,k)=>x+(finish[k]-x)*t);
    };
    const surface = [...point(-1,t0),...point(-1,t1),...point(1,t1),...point(1,t0)];
    if (area(surface)>.01) landings.add(bbox([surface]),toC(surface));
  }
}
// 地面折角的轮迹沿两侧车道的交点转向，原有圆弧路沿有时会切掉外轮下方的沥青。
// 补铺部分属于地面路，和桥下须保留的水面分开处理。
const roadTurns = new Grid(TILE);
for (const s of sections.values()) {
  const turn = groundShoulders(s), last = s.p.length/2-1;
  const skew = i => Math.hypot(s.side[2*i],s.side[2*i+1])>1.1;
  const edge = (i,side) => {
    const w = lineOffset(turn ?? s,i,side*s.w/2);
    const x=s.p[2*i], z=s.p[2*i+1];
    let u=x+s.side[2*i]*w, v=z+s.side[2*i+1]*w;
    // 斜接处跨过拼接线少许，防止两侧分开量化时留下细缝。
    if ((i===0 || i===last || s.deck?.[i-1] || s.deck?.[i]) && skew(i)) {
      const j=i===0 || s.deck?.[i-1] ? i+1 : i-1, dx=x-s.p[2*j], dz=z-s.p[2*j+1], t=.15/(Math.hypot(dx,dz) || 1);
      u+=dx*t; v+=dz*t;
    }
    return [u,v];
  };
  for (let i=0; i<last; i++) {
    if (s.deck?.[i] || !(skew(i) || skew(i+1) || turn?.shoulder.subarray(2*i,2*i+4).some(w=>w>0))) continue;
    const x=s.p[2*i], z=s.p[2*i+1], dx=s.p[2*i+2]-x, dz=s.p[2*i+3]-z, L=Math.hypot(dx,dz);
    const add = surface => { if (area(surface)>.01) roadTurns.add(bbox([surface]),toC(surface)); };
    // 很长的直段只在转角附近补铺，避免把几百米路旁的人行道一同占用。
    const run = s.kind<=4 ? 32 : 18;
    if (L>2*run) {
      const end = (t,w)=>[x+(dx*t-dz*w)/L,z+(dz*t+dx*w)/L], w = s.w/2;
      add([...edge(i,-1),...end(run,-w),...end(run,w),...edge(i,1)]);
      add([...end(L-run,-w),...edge(i+1,-1),...edge(i+1,1),...end(L-run,w)]);
    } else add([...edge(i,-1),...edge(i+1,-1),...edge(i+1,1),...edge(i,1)]);
  }
}
const roadSides = roads.map(r=>sections.get(r)?.side);
sections.clear();

// ================================================================ 地表互斥分区
// 路线按瓦片取出后再缓冲，避免全区路面并成一个巨型多边形
const lineGrid = new Grid(TILE);
for (const { r, p, landing } of groundLines) {
  if (!r.car && r.crossing && (r.hi || !r.n.some(id=>rampEnds.has(id)))) continue;
  const q = toC(simplify(p.flat(), 0.12)), e = r.width / 2 + 5; let run = [q[0]];
  for (let i = 1; i < q.length; i++) { run.push(q[i]); if (i < q.length - 1 && run.length < 8) continue; const b = bbox([fromC(run)]); lineGrid.add([b[0] - e, b[1] - e, b[2] + e, b[3] + e], { r, run, landing }); run = [q[i]]; }
}
// 有些步道在原图上标作桥，实际与辅路同高。和地面路网一起裁切，沥青上不再多铺一层砖。
// 用整幅步道与水域相交测试，跨水的平桥必须保留桥板和护栏。
const featGrid = new Grid(TILE); for (const f of feats) featGrid.add(f.b, f);
for (let i=decks.length-1; i>=0; i--) {
  const {r} = decks[i];
  if (r.car || !r.flat) continue;
  const run = toC(r.p.flat()), pavement = offsetLines([run],r.width/2+.08);
  if (!pavement.length) continue;
  const box = bbox(pavement.map(fromC));
  const crosses = [...lineGrid.get(box)].some(s=>s.r.car && !s.landing &&
    inter(pavement,offsetLines([s.run],s.r.width/2)).length);
  if (!crosses || inter(pavement,seaC).length ||
      [...featGrid.get(box)].some(f=>f.c===C.water && inter(pavement,f.paths).length)) continue;
  r.bridge = r.flat = false;
  decks.splice(i,1);
  groundLines.push({r,p:r.p});
  lineGrid.add(box,{r,run});
}
log('贴地线段', groundLines.length, '架空段', decks.length);
const SIDE = (r) => sidewalkWidth[KINDS[r.kind]] ?? 0;
function sheetsOf(x0, z0, x1, z1) {
  const M = 24, near = lineGrid.get([x0 - M, z0 - M, x1 + M, z1 + M]), by = {}, put = (k, w, l) => (((by[k] ??= new Map()).get(w) ?? by[k].set(w, []).get(w)).push(l));
  for (const { r, run, landing } of near) {
    if (landing) { put('landing', r.width+.9, run); continue; }
    if (r.car) { put('road', r.width, run); const side = SIDE(r); if (side) put('walk', r.width + side * 2, run); if (r.kind <= 3) put('major', r.width, run); if (r.kind <= 1) put('verge', r.width + 22, run); else if (r.kind === 2) put('verge', r.width + 14, run); }
    else if (r.kind === 15) put('plaza', r.width, run); else put('path', r.width, run);
  }
  const o = {}; for (const k of ['road', 'walk', 'plaza', 'path', 'major', 'verge', 'landing']) o[k] = by[k] ? union([...by[k]].flatMap(([w, ls]) => offsetLines(ls, w / 2))) : [];
  const turns = roadTurns.get([x0,z0,x1,z1]);
  if (turns.size) o.road = union([...o.road,...turns]);
  const extra = landings.get([x0,z0,x1,z1]);
  if (extra.size) o.landing = union([...o.landing,...extra]);
  const big = [toC([x0 - M, z0 - M, x1 + M, z0 - M, x1 + M, z1 + M, x0 - M, z1 + M])]; o.median = o.major.length ? diff(offsetPolys(offsetPolys(inter(big, o.major), 7), -7), o.road) : []; return o;
}
const coverW = (NX * TILE) / 4, coverH = (NZ * TILE) / 4, cover = new Uint8Array(coverW * coverH).fill(C.sea);
const parts = [], index = new Uint32Array(NX * NZ + 1); let off = 0, npts = 0;
let seaRow = [];
for (let tj = 0; tj < NZ; tj++) for (let ti = 0; ti < NX; ti++) {
  const x0 = X0 + ti * TILE, z0 = Z0 + tj * TILE, x1 = x0 + TILE, z1 = z0 + TILE, bx = [x0 + 0.01, z0 + 0.01, x1 - 0.01, z1 - 0.01], rect = toC([x0, z0, x1, z0, x1, z1, x0, z1]); let rest = [rect]; const out = [];
  const sh = sheetsOf(x0, z0, x1, z1), take = (paths, c) => { if (!paths.length || !rest.length) return; const got = inter(rest, paths); if (!got.length) return; rest = diff(rest, got); out.push([c, got]); };
  const near = [...featGrid.get(bx)].filter((f) => f.b[2] > x0 && f.b[0] < x1 && f.b[3] > z0 && f.b[1] < z1), pick = (k) => sh[k], cls = (c) => near.filter((f) => f.c === c).flatMap((f) => (f.paths.length > 1 || f.paths[0]?.length > 400 ? inter([rect], f.paths) : f.paths)); // 每个要素先按自身洞裁好，避免互相抵消
  if (ti === 0) seaRow = inter([toC([X0, z0, X1, z0, X1, z1, X0, z1])], seaC); const sea = inter([rect], seaRow);
  if (sh.landing.length) {
    // 水面和路面各自简化轮廓时，岸线可能出现一两厘米宽的路缘碎片。让桥头铺装压住这条缝。
    const water = [...sea,...cls(C.water)];
    const land = diff(sh.landing,water.length ? offsetPolys(water,-.04) : water);
    if (land.length) sh.road = union([...sh.road,...land]);
  }
  take(pick('road'), C.road); if (sea.length) { const w = pick('walk'), p = pick('path'); take(diff(w, sea), C.walk); take(p, C.path); take(sea, C.sea); }
  take(cls(C.pool), C.pool); take(cls(C.track), C.track); const tr = near.filter((f) => f.c === C.pitch); take(tr.flatMap((f) => f.paths), C.pitch); take(cls(C.court), C.court);
  take(pick('median'), C.median); take(pick('path'), C.path); take(cls(C.water), C.water); take(pick('walk'), C.walk);
  for (const [k, c] of [['plaza', C.plaza]]) take(pick(k), c); for (const c of [C.plaza, C.parking, C.sand, C.wetland, C.dirt]) take(cls(c), c);
  take(pick('verge'), C.median); // 快速路两侧的绿化带
  // 树林和草地先扣掉更细的硬地；大公园里的树林优先
  for (const c of [C.wood, C.farm, C.grass, C.industrial, C.residential]) take(cls(c), c); if (rest.length) out.push([C.base, rest]);
  const buf = []; let polyN = 0; const head = [];
  for (const [c, paths] of out) for (const poly of toPolys(paths)) {
    const rings = poly.map(fromC).map(r=>clean(r,x0,z0)).filter(r=>r.length>=6);
    // 道路从瓦片顶角斜穿时，一小片三角形也是连续的轮迹。
    if (!rings.length || Math.abs(area(rings[0]))<(c===C.road ? .005 : .6)) continue;
    for (const rs of surfacePolygons(rings,x0,z0)) {
      fillRings(rs,X0,Z0,4,coverW,coverH,(x,y)=>{cover[y*coverW+x]=c;});
      polyN++;
      head.push(c,rs.length);
      for (const r of rs) {
        head.push(r.length/2);
        npts += r.length/2;
        for (let i=0; i<r.length; i+=2) buf.push(Math.round((r[i]-x0)*80),Math.round((r[i+1]-z0)*80));
      }
    }
  }
  const data = new Int16Array(2 + head.length + buf.length); data[0] = polyN; data[1] = head.length; data.set(head, 2); data.set(buf, 2 + head.length); parts.push(Buffer.from(data.buffer)); index[tj * NX + ti] = off / 2; off += data.byteLength; if (ti === 0 && tj % 9 === 0) log('分区', tj, '/', NZ, (off / 1e6).toFixed(1) + 'MB');
}
function clean(r,x0,z0) {
  const reduced = simplifyRing(r,.025);
  if (reduced.length===r.length) return reduced;
  // 两侧街区分别简化。去掉裁切点会把沿界的一条直边拉斜，留下细缝或伸进沥青的路缘。
  const onEdge = ring => {
    let n=0;
    for (let i=0; i<ring.length; i+=2)
      if (ring[i]===x0 || ring[i]===x0+TILE || ring[i+1]===z0 || ring[i+1]===z0+TILE) n++;
    return n;
  };
  return onEdge(r)===onEdge(reduced) ? reduced : r;
}
index[NX * NZ] = off / 2; fs.writeFileSync(new URL('tiles.bin', OUT), Buffer.concat([Buffer.from(index.buffer), ...parts])); log('地表', npts, '点', (off / 1e6).toFixed(1) + 'MB'); writePng(new URL('cover.png', OUT), coverW, coverH, 1, cover);
fs.writeFileSync(new URL('terrain.bin', OUT), Buffer.from(terrain.buffer));
const coverAt = (x, z) => { const i = Math.floor((x - X0) / 4), j = Math.floor((z - Z0) / 4); return i < 0 || j < 0 || i >= coverW || j >= coverH ? C.sea : cover[j * coverW + i]; };

// ================================================================ 建筑
/** 立面样式，与 src/world/facade.ts 对应 */
const ST = { glass: 0, office: 1, tower: 2, slab: 3, village: 4, mall: 5, factory: 6, public: 7, canopy: 8, tank: 9, temple: 10, site: 11 };
const REMOVE = new Set([/* 春笋及其分块由运行时单独建模 */ 529272473, 264187661, 105683429, 707365790]);
// 收费站是通车的雨棚。跨高架时用下方车道的实际标高留出净空。
function tollHeight(b) {
  let rise = 0;
  for (const {r,a,b:end} of decks) if (r.car) for (let i=a; i<end; i++) {
    const [x,z] = r.p[i], [u,v] = r.p[i+1];
    if (Math.min(x,u)>b.b[2] || Math.max(x,u)<b.b[0] || Math.min(z,v)>b.b[3] || Math.max(z,v)<b.b[1]) continue;
    const n = Math.ceil(Math.hypot(u-x,v-z)/4);
    for (let j=0; j<=n; j++) {
      const t = j/n;
      if (inRing(b.r[0],x+(u-x)*t,z+(v-z)*t)) rise = Math.max(rise,r.up[i]+(r.up[i+1]-r.up[i])*t);
    }
  }
  return rise+6.4;
}
const outB = [];
{
  const lu = feats.filter((f) => [C.residential, C.industrial].includes(f.c)), isPart = (b) => !!b.t['building:part'] && !b.t.building; const outl = buildingsRaw.filter((b) => !isPart(b)), partsB = buildingsRaw.filter(isPart), g = new Grid(80); for (const b of outl) { b.a = Math.abs(area(b.r[0])); b.c = centroid(b.r[0]); g.add(b.b, b); }
  const F = (v) => { const q = parseFloat(v); return Number.isFinite(q) ? q : 0; };
  const minLevel = b => F(b.t.min_height) || F(b.t['building:min_level'])*3.9;
  for (const p of partsB) { p.a = Math.abs(area(p.r[0])); p.c = centroid(p.r[0]); let host = null; for (const b of g.get(p.b)) if (inRing(b.r[0], p.c[0], p.c[1]) && (!host || b.a < host.a)) host = b; p.host = host; if (host) (host.parts ??= []).push(p); }
  for (const b of outl) b.cover = (b.parts ?? []).filter((p) => F(p.t.min_height) < 6 && !F(p.t['building:min_level'])).reduce((s, p) => s + p.a, 0) / Math.max(1, b.a);
  const known = (b) => { const h = F(b.t.height), l = F(b.t['building:levels']); if (h > 2) return h; if (l > 0) return l * (/apart|resid|dorm|house|terrace/.test(b.t.building ?? '') ? 3.05 : 3.9) + 1.5; return 0; };
  const dens = (b, R) => { let n = 0; for (const o of g.get([b.c[0] - R, b.c[1] - R, b.c[0] + R, b.c[1] + R])) if (o !== b && o.a < 260 && Math.hypot(o.c[0] - b.c[0], o.c[1] - b.c[1]) < R) n++; return n; };
  const kindOf = (b) => { const k = b.t.building ?? 'yes'; if (k === 'yes' || k === 'construction') { const c = b.t.shop === 'mall' ? 'retail' : b.t.office ? 'office' : b.t.amenity === 'school' ? 'school' : b.t.tourism === 'hotel' ? 'hotel' : null; if (k === 'construction') return k; if (c) return c; const cv = coverAt(b.c[0], b.c[1]); return cv === C.industrial ? 'industrial' : cv === C.residential ? 'apartments' : 'commercial'; } return k; };
  for (const b of outl) { b.k = kindOf(b); b.h = b.platform ?? known(b); b.res = /apart|resid|dorm|house|terrace|detached/.test(b.k); b.vil = b.res && !b.h && b.a < 240 && dens(b, 38) >= 7; }
  for (const b of outl) {
    const r = hash(b.id, 7), r2 = hash(b.id, 13); if (b.vil) b.h = (5 + Math.floor(r * 4)) * 3.05 + 1; if (b.h || b.k === 'skip') continue;
    const near = []; for (const o of g.get([b.c[0] - 130, b.c[1] - 130, b.c[0] + 130, b.c[1] + 130])) if (o !== b && o.res === b.res && known(o) && !o.vil && Math.abs(Math.log(o.a / b.a)) < 0.7) near.push(known(o)); near.sort((p, q) => p - q); const med = near.length ? near[near.length >> 1] : 0, lv = (n, f = 3.9) => n * f + 1.2;
    b.h = /service|shed|hut|guardhouse|toilets|kiosk/.test(b.k) || b.a < 40 ? 3.6 : /roof/.test(b.k) ? 6 : /industrial|warehouse/.test(b.k) ? lv(b.a > 6000 ? 2 : 3 + Math.floor(r * 4), 4.4) : /kinder/.test(b.k) ? lv(3, 3.6) : /school|univers|college/.test(b.k) ? lv(4 + Math.floor(r * 3), 3.8) : /hospital/.test(b.k) ? lv(6 + Math.floor(r * 7)) : /hotel/.test(b.k) ? lv(12 + Math.floor(r * 10), 3.5) : /gasometer|tank/.test(b.k) ? 15 : /grandstand/.test(b.k) ? 11 : /temple/.test(b.k) ? 7 : /train|station/.test(b.k) ? 9 : /retail/.test(b.k) ? lv(b.a > 3000 ? 5 : 3) : /construction/.test(b.k) ? lv(8 + Math.floor(r * 22), 3.4)
      : med ? med : b.res ? (b.a > 1400 ? lv(5, 3.3) : b.a < 420 && r < 0.72 ? lv(6 + Math.floor(r2 * 3), 3) : lv(r < 0.5 ? 7 : 16 + Math.floor(r2 * 16), 3)) : lv(b.a > 5000 ? 4 : b.a > 1200 ? 5 + Math.floor(r * 8) : 3 + Math.floor(r * 6));
  }
  const style = (b, h) => { const k = b.k; if (/roof/.test(k)) return ST.canopy; if (/gasometer|storage_tank|silo/.test(k)) return ST.tank; if (/temple|shrine|church/.test(k)) return ST.temple; if (/construction/.test(k)) return ST.site; if (b.vil) return ST.village; if (b.res) return h > 36 ? ST.tower : b.a < 200 && h < 26 ? ST.village : ST.slab; if (/industrial|warehouse/.test(k)) return h > 45 ? ST.office : ST.factory; if (/school|univers|college|kinder|hospital|public|civic|government|train|grandstand/.test(k)) return ST.public; if (/retail/.test(k)) return h > 45 ? ST.glass : ST.mall; if (h > 70) return hash(b.id, 5) < 0.8 ? ST.glass : ST.office; if (h < 26 && b.a > 3000) return ST.mall; return hash(b.id, 5) < (h > 40 ? 0.6 : 0.3) ? ST.glass : ST.office; };
  const emit = (b, host, h, mh, st) => { let lo = Infinity; for (const r of host.r) for (let i = 0; i < r.length; i += 2) lo = Math.min(lo, hAt(r[i], r[i + 1])); const c = centroid(b.r[0]); if (h > 300 && Math.hypot(c[0] + 356, c[1] + 1497) < 70) return; /* 汉京中心的分块，单独建模 */ if (c[0] > 748 && c[0] < 1262 && c[1] > 900 && c[1] < 1160) { h = Math.min(h, 12); mh = 0; st = ST.public; } /* 春茧网壳内的场馆 */ if (coverAt(c[0], c[1]) === C.sea && b.a < 60) return; outB.push([st, Math.round(h * 10), Math.round(mh * 10), Math.round(lo * 10), Math.floor(hash(host.id, 3) * 1000), mh ? -1 : str(zh(b.t) || zh(host.t)), b.r.map((r) => { const o = []; let px = 0, pz = 0; const f = area(r) < 0 ? 1 : 0; void f; for (let i = 0; i < r.length; i += 2) { const x = Math.round(r[i] * 10), z = Math.round(r[i + 1] * 10); o.push(x - px, z - pz); px = x; pz = z; } return o; }), ...(host.platform ? [2] : host.t.amenity==='car_wash' ? [3] : [])]); };
  let skipped = 0;
  for (const b of outl) {
    if (REMOVE.has(b.id) || b.k === 'bridge' || b.t['building:levels'] === '0' || Number(b.t.layer) < 0 || b.t.location === 'underground' || b.a < 6) { skipped++; b.gone = true; continue; } const st = style(b, b.h);
    if (b.t.amenity==='car_wash' && b.t.automated==='yes') { emit(b,b,4.8,0,ST.canopy); continue; }
    if (b.t.barrier==='toll_booth') { emit(b,b,tollHeight(b),0,ST.canopy); continue; }
    if (b.cover > 0.55) { for (const p of b.parts) { const h = F(p.t.height) || (F(p.t['building:levels']) ? F(p.t['building:levels']) * 3.9 : b.h), mh = minLevel(p); if (h - mh < 0.5 || p.a < 4) continue; p.vil = false; emit(p, b, h, mh, h > 60 && st === ST.mall ? ST.glass : st); } continue; }
    emit(b, b, Math.max(b.h,minLevel(b)+.5), minLevel(b), st); for (const p of b.parts ?? []) { const h = F(p.t.height) || (F(p.t['building:levels']) ? F(p.t['building:levels']) * 3.9 : 0), mh = minLevel(p); if (h > b.h + 1 && p.a > 4) emit(p, b, h, Math.max(mh, b.h - 0.5), st); }
  }
  for (const p of partsB) if (!p.host) { const h = F(p.t.height) || F(p.t['building:levels']) * 3.9; if (h > 3) { p.k = 'commercial'; emit(p, p, Math.max(h,minLevel(p)+.5), minLevel(p), h > 60 ? ST.glass : ST.office); } }
  log('建筑输出', outB.length, '跳过', skipped, '样式分布', Object.entries(ST).map(([k, v]) => k + ':' + outB.filter((b) => b[0] === v).length).join(' '));
}

// ================================================================ 地铁、地点、名称
const R1 = (v) => Math.round(v * 10) / 10, rail = raw('rail.json'), poi = raw('poi.json'), pos = (e) => proj(e.lon ?? e.center?.lon, e.lat ?? e.center?.lat), inside = ([x, z], m = 20) => x > X0 + m && x < X1 - m && z > Z0 + m && z < Z1 - m;
const LINES = [['1号线', '#00ab39', '前海湾 鲤鱼门 大新 桃园 深大 高新园 白石洲 世界之窗 华侨城 侨城东'], ['2号线', '#b94700', '赤湾 蛇口港 海上世界 水湾 东角头 湾厦 海月 登良 后海 科苑 红树湾 世界之窗 侨城北 深康'], ['5号线', '#a05eb5', '赤湾 荔湾 铁路公园 妈湾 前湾公园 前湾 桂湾 前海湾'], ['5号线', '#a05eb5', '兴东 留仙洞 西丽 大学城 塘朗 长岭陂'], ['9号线', '#7b6469', '前湾 梦海 怡海 荔林 南油西 南油 南山书城 深大南 粤海门 高新南 红树湾南 深湾 深圳湾公园'], ['11号线', '#6a1d44', '前海湾 南山 后海 红树湾南'], ['12号线', '#a192b2', '左炮台东 太子湾 海上世界 花果山 四海 南油 南光 桃园 南头古城 中山公园 同乐南'], ['13号线', '#de7c00', '深圳湾口岸 人才公园 后海 科苑 粤海门 深大 高新中 高新北 西丽 石鼓']];
const stations = []; {
  const want = new Set(LINES.flatMap((l) => l[2].split(' '))), nodes = rail.filter((e) => e.type === 'node' && (e.tags.railway === 'station' || e.tags.public_transport === 'station' || e.tags.railway === 'stop')), ent = rail.filter((e) => e.type === 'node' && e.tags.railway === 'subway_entrance').map((e) => ({ p: pos(e), ref: e.tags.ref ?? '' }));
  for (const name of want) { const c = nodes.filter((e) => zh(e.tags).replace(/站$/, '') === name && (e.tags.railway === 'station' || e.tags.station === 'subway' || e.tags.railway === 'stop')).map(pos).filter((p) => inside(p)); if (!c.length) { log('  没找到地铁站', name); continue; } const x = c.reduce((s, p) => s + p[0], 0) / c.length, z = c.reduce((s, p) => s + p[1], 0) / c.length; const es = ent.filter((e) => Math.hypot(e.p[0] - x, e.p[1] - z) < 420 && !nodes.some((o) => zh(o.tags).replace(/站$/, '') !== name && want.has(zh(o.tags).replace(/站$/, '')) && o.tags.railway === 'station' && Math.hypot(e.p[0] - pos(o)[0], e.p[1] - pos(o)[1]) < Math.hypot(e.p[0] - x, e.p[1] - z))).map((e) => [R1(e.p[0]), R1(e.p[1]), e.ref]); stations.push({ name, x: R1(x), z: R1(z), ent: es }); }
  log('地铁站', stations.length, '出入口', stations.reduce((s, q) => s + q.ent.length, 0), '没有出入口的', stations.filter((s) => !s.ent.length).map((s) => s.name).join(' '));
}
const pois = [], KIND = (t) => (t.amenity === 'restaurant' ? 'food' : t.amenity === 'fast_food' ? 'fast' : t.amenity === 'cafe' ? 'cafe' : t.shop === 'convenience' || t.shop === 'supermarket' ? 'store' : t.amenity === 'pharmacy' ? 'drug' : t.shop === 'mall' ? 'mall' : t.tourism === 'hotel' ? 'hotel' : t.amenity === 'bar' ? 'bar' : t.amenity === 'cinema' ? 'cinema' : t.amenity === 'library' ? 'library' : t.tourism === 'museum' ? 'museum' : t.tourism === 'attraction' || t.tourism === 'viewpoint' || t.tourism === 'theme_park' ? 'sight' : t.shop ? 'shop' : t.amenity === 'bank' ? 'bank' : t.amenity === 'hospital' || t.amenity === 'clinic' ? 'clinic' : '');
const places = [];
for (const e of poi) { if (!e.tags) continue; const p = pos(e), n = zh(e.tags); if (!n || !Number.isFinite(p[0]) || !inside(p)) continue; if (['quarter', 'neighbourhood', 'suburb', 'village'].includes(e.tags.place)) { places.push([str(n), R1(p[0]), R1(p[1]), 0]); continue; } if (e.tags.natural === 'peak') { places.push([str(n), R1(p[0]), R1(p[1]), 1]); continue; } const k = KIND(e.tags); if (k) pois.push([k, str(n), R1(p[0]), R1(p[1])]); }
for (const f of feats) if ((f.t.leisure === 'park' || f.t.amenity === 'university' || f.t.leisure === 'garden') && zh(f.t) && f.a > 8000) { const c = centroid(fromC(f.paths.reduce((a, b) => (Math.abs(area(fromC(a))) > Math.abs(area(fromC(b))) ? a : b)))); if (inside(c)) places.push([str(zh(f.t)), R1(c[0]), R1(c[1]), f.t.amenity === 'university' ? 3 : 2, Math.round(Math.sqrt(f.a / Math.PI))]); }
log('地点', pois.length, '区域名', places.length);
const border = (() => { const r = ringsOf(raw('boundary.json')[0]); let b = r[0]; for (const q of r) if (Math.abs(area(q)) > Math.abs(area(b))) b = q; return simplifyRing(b, 6).map((v) => Math.round(v)); })();

// 路网输出
// 仍以分米为单位。高程多保留一位，避免短弯的内侧车轮在半米内升降整整一分米。
const outR = roads.map((r) => { const pts = []; let px = 0, pz = 0; for (const [x, z] of r.p) { const a = Math.round(x * 10), b = Math.round(z * 10); pts.push(a - px, b - pz); px = a; pz = b; } return [r.kind, str(r.name), r.lanes, Math.round(r.width * 10), (r.oneway ? 1 : 0) | (r.crossing ? 2 : 0) | (r.hi || r.flat ? 4 : 0) | (r.sidewalk ? 8 : 0) | (!r.oneway && r.lanes > 1 && r.ahead * 2 !== r.lanes ? r.ahead << 4 : 0), roadNodes.get(r), pts, r.hi || r.flat ? r.y.map((v) => Math.round(v * 100)/10) : 0, ...(r.offsets ? [r.offsets] : [])]; });
const roadIdx = new Map(roads.map((r, i) => [r, i]));
// 跨河的平桥几乎贴着高程网格，不能用离地高差判断是否需要护栏。
// 桥面先于地表瓦片生成，把桥下确有水面的区段写入地图。
const outD = decks.map(({r,a,b}) => {
  const d = [roadIdx.get(r),a,b], water = [];
  if (r.bridge) for (let i=a; i<b; i++) {
    const [x,z] = r.p[i], [u,v] = r.p[i+1], n = Math.ceil(Math.hypot(u-x,v-z)/4);
    for (let j=0; j<n; j++) {
      const t = (j+.5)/n, c = coverAt(x+(u-x)*t,z+(v-z)*t);
      if (c===C.water || c===C.sea) { water.push(i); break; }
    }
  }
  if (water.length) d.push(water);
  return d;
});
const trees = []; for (const e of landuse) if (e.type === 'way' && e.tags.natural === 'tree_row') { const p = e.geometry.flatMap((g) => proj(g.lon, g.lat)).map((v) => Math.round(v * 10) / 10); if (inWorld(bbox([p]), -10)) trees.push(p); }
const named = (re) => buildingsRaw.filter((b) => re.test(zh(b.t))).map((b) => [zh(b.t), ...centroid(b.r[0]).map(R1), ...b.b.map(R1), b.id]);
const landmarks = Object.fromEntries([[529272473, 'spring'], [264187661, 'eiffel'], [105683429, 'minghua'], [707365790, 'hanking']].map(([id, k]) => { const b = buildingsRaw.find((q) => q.id === id); return [k, b ? { c: centroid(b.r[0]).map(R1), box: b.b.map(R1), r: b.r[0].map(R1), y: R1(hAt(...centroid(b.r[0]))) } : null]; }));
const json = { v: 1, bounds: [X0, Z0, X1, Z1], tile: TILE, cell: CELL, nx: NX, nz: NZ, kinds: KINDS, strings, buildings: outB, roads: outR, nodes: nid.size, decks: outD, stations, lines: LINES.map(([n, c, s]) => [n, c, s.split(' ').filter((q) => stations.some((t) => t.name === q))]), pois, places, border, trees, landmarks };
log('退让车行道及人行道的建筑',clearStreetFronts(json));
log('补足车道净空的建筑',openStreetPassages(json,hAt,roadSides));
log('退让车流的地铁口',await moveEntrances(json,terrain));
fs.writeFileSync(new URL('city.json', OUT), JSON.stringify(json)); log('city.json', (fs.statSync(new URL('city.json', OUT)).size / 1e6).toFixed(1) + 'MB，完成');
