// 城市数据：加载编译好的地图，提供高度、碰撞、道路、地点查询。主线程和瓦片线程共用。
import { clamp } from '../util/math';
import { readInitialMapFile, TileBlocks } from './tileBlocks';
import { decodeHeights } from './mapPacking';
import { K, deckHeight, deckSegment, fitLanding, prepareRoads, type DeckSeg } from './roadShape';
import { joinWalks } from './walkways';
export type { DeckSeg } from './roadShape';

/** 地表类别，与 tools/build-map.mjs 的 C 一致 */
export const enum Surf { Base, Road, Walk, Path, Median, Water, Pitch, Court, Track, Plaza, Parking, Sand, Pool, Grass, Wood, Dirt, Industrial, Residential, Wetland, Farm, Sea }
/** 地图里的特殊分块，依次为跨街底座、上盖道路平台和穿行式洗车棚。 */
export const enum BuildingPart { Support = 1, Platform, CarWash }
export const enum Style { Glass, Office, Tower, Slab, Village, Mall, Factory, Public, Canopy, Tank, Temple, Site }
/** 除车行道外的地面比车行道高出一级路缘 */
export const CURB = 0.15;
/** 内陆水面相对地形的下沉量；海面固定在 0 */
export const WATER_DROP = 1.0;
export const BRES = 384; // 每块瓦片的地表类别栅格边长，1 米一格

export interface Building { canopy?: Canopy; part?: BuildingPart; id: number; style: Style; h: number; min: number; base: number; seed: number; name: string; rings: Float32Array[]; box: [number, number, number, number]; cx: number; cz: number; area: number }
export interface Road { id: number; kind: number; name: string; lanes: number; /** 双向道路沿折线方向的车道数 */ ahead?: number; w: number; oneway: boolean; crossing: boolean; raised: boolean; sidewalk: boolean; /** 折线 x,z */ p: Float32Array; /** 含高架的道路在每个顶点都有标高，只有 deck 标记的线段才有桥面。 */ y: Float32Array | null; deck?: Uint8Array; /** 顶点横向单位偏移与各段桥面 */ side?: Float32Array; /** 拓宽断面保持边线和护栏定宽的系数 */ inset?: Float32Array; /** 弯道额外的桥面净宽（每侧米数） */ shoulder?: Float32Array; spans?: (DeckSeg | undefined)[]; /** [顶点序号, 节点号] 交替 */ n: number[]; len: number }
export interface Station { name: string; x: number; z: number; ent: [number, number, string][]; lines: number[] }
export interface Line { name: string; color: string; stops: string[] }
export interface Poi { id: number; kind: string; name: string; x: number; z: number; /** 门口位置与朝外的法线 */ dx: number; dz: number; nx: number; nz: number; b: number }
export interface Place { name: string; x: number; z: number; /** 0 街区 1 山 2 公园 3 大学 */ kind: number; r: number }
export interface Deck { road: number; a: number; b: number; water?: number[] }
type Box = [number, number, number, number];
interface Json { bounds: Box; tile: number; cell: number; nx: number; nz: number; kinds: string[]; strings: string[]; buildings: [number, number, number, number, number, number, number[][], number?][]; roads: [number, number, number, number, number, number[], number[], number[] | 0, number[]?][]; nodes: number; decks: [number, number, number, number[]?][]; stations: { name: string; x: number; z: number; ent: [number, number, string][] }[]; lines: [string, string, string[]][]; pois: [string, number, number, number][]; places: [number, number, number, number, number?][]; border: number[]; trees: number[][]; landmarks: Record<string, { c: [number, number]; box: Box; r: number[]; y: number } | null> }

export type CityFiles = [json: ArrayBuffer, terrain: ArrayBuffer, tiles: ArrayBuffer];

export const CAR_KINDS = 15; // 道路种类 0..14 走汽车
/** 斑马线的宽度 */
export const ZEBRA = 3.8;
export { K } from './roadShape';

const EMPTY: readonly never[] = [];
/** 均匀网格索引 */
export class Cells<T> {
  private m = new Map<number, T[]>();
  constructor(readonly s: number) {}
  private k(i: number, j: number) { return (i + 5000) * 10007 + (j + 5000); }
  add(b: Box, v: T) { const s = this.s; for (let i = Math.floor(b[0] / s); i <= Math.floor(b[2] / s); i++) for (let j = Math.floor(b[1] / s); j <= Math.floor(b[3] / s); j++) { const k = this.k(i, j), a = this.m.get(k); if (a) a.push(v); else this.m.set(k, [v]); } }
  at(x: number, z: number): readonly T[] { return this.m.get(this.k(Math.floor(x / this.s), Math.floor(z / this.s))) ?? EMPTY; }
  near(x0: number, z0: number, x1: number, z1: number, out = new Set<T>()): Set<T> { const s = this.s; for (let i = Math.floor(x0 / s); i <= Math.floor(x1 / s); i++) for (let j = Math.floor(z0 / s); j <= Math.floor(z1 / s); j++) { const a = this.m.get(this.k(i, j)); if (a) for (const v of a) out.add(v); } return out; }
}
export const inRing = (r: ArrayLike<number>, x: number, z: number) => { let c = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1] > z !== r[j + 1] > z && x < ((r[j] - r[i]) * (z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c; return c; };
const ringArea = (r: ArrayLike<number>) => { let a = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1]; return a / 2; };

function underRoof(b: Building, x: number, z: number) {
  if (!inRing(b.rings[0],x,z)) return false;
  for (let i=1; i<b.rings.length; i++) if (inRing(b.rings[i],x,z)) return false;
  return true;
}

/** 雨棚保留刚性的斜平面。长廊沿长轴取坡度，并按沿边和内部采样抬高，保证上坡一侧的净空。 */
export class Canopy {
  static readonly thickness = .38;
  dx = 0;
  dz = 0;
  private elevation = 0;
  top(x: number, z: number) { return this.elevation + this.dx*x + this.dz*z; }

  constructor(city: City, b: Building) {
    const r = b.rings[0];
    let span = 15;
    for (let i = 0, j = r.length-2; i < r.length; j = i, i += 2) {
      const x = r[i]-r[j], z = r[i+1]-r[j+1], len = Math.hypot(x,z);
      if (len <= span) continue;
      span = len;
      const rise = city.ground(r[i],r[i+1]) - city.ground(r[j],r[j+1]);
      const slope = Math.abs(rise) < .7 ? 0 : clamp(rise/len,-.16,.16);
      this.dx = x/len*slope;
      this.dz = z/len*slope;
    }
    let highest = -Infinity, sum = 0, n = 0;
    const sample = (x: number,z: number) => {
      const y = city.ground(x,z) - this.dx*x - this.dz*z;
      highest = Math.max(highest,y);
      sum += y; n++;
    };
    for (let i = 0, j = r.length-2; i < r.length; j = i, i += 2) {
      const x = r[i]-r[j], z = r[i+1]-r[j+1], steps = Math.max(1, Math.ceil(Math.hypot(x,z)/5));
      for (let k = 0; k < steps; k++) sample(r[j]+x*k/steps,r[j+1]+z*k/steps);
    }
    const [x0,z0,x1,z1] = b.box;
    for (let z = z0+3; z < z1; z += 6) for (let x = x0+3; x < x1; x += 6)
      if (inRing(r,x,z)) sample(x,z);
    this.elevation = Math.max(sum/n + b.h,highest + Math.max(3.3,b.h-1.4));
  }
}

/** 地图外缘预留 30 米，主动移动和受撞后的滑行使用同一条边界。 */
export function outsideMap(city: City, x: number, z: number) {
  const b = city.bounds;
  return x<b[0]+30 || z<b[1]+30 || x>b[2]-30 || z>b[3]-30;
}

export class City {
  bounds: Box; tile: number; cell: number; nx: number; nz: number; gw: number; gh: number; kinds: string[];
  buildings: Building[] = []; roads: Road[] = []; decks: Deck[]; stations: Station[]; lines: Line[]; pois: Poi[] = []; places: Place[]; border: number[]; treeRows: number[][]; landmarks: Json['landmarks']; nodeCount: number;
  private nearbyWalls = new Set<number>();
  private roofs = new Cells<Building>(48);
  private bGrid = new Cells<number>(48); private dGrid = new Cells<DeckSeg>(48); private rGrid = new Cells<number>(96);
  /** 近处瓦片的 1 米地表类别栅格，由世界模块装入 */ readonly raster = new Map<number, Uint8Array>();
  private tileBlocks?: TileBlocks;
  get blocks() { return this.tileBlocks ??= new TileBlocks(this); }
  constructor(j: Json, readonly terrain: Int16Array, readonly tiles: Int16Array, readonly tileIdx: Uint32Array, withPois = true) {
    this.bounds = j.bounds; this.tile = j.tile; this.cell = j.cell; this.nx = j.nx; this.nz = j.nz; this.gw = (j.nx * j.tile) / j.cell + 1; this.gh = (j.nz * j.tile) / j.cell + 1; this.kinds = j.kinds; this.border = j.border; this.treeRows = j.trees; this.landmarks = j.landmarks; this.nodeCount = j.nodes;
    const S = (i: number) => (i < 0 ? '' : j.strings[i]), un = (d: number[]) => { const o = new Float32Array(d.length); let x = 0, z = 0; for (let i = 0; i < d.length; i += 2) { x += d[i]; z += d[i + 1]; o[i] = x / 10; o[i + 1] = z / 10; } return o; };
    j.buildings.forEach((b, id) => {
      const rings = b[6].map(un), r = rings[0], box: Box = [1e9, 1e9, -1e9, -1e9]; for (let i = 0; i < r.length; i += 2) { box[0] = Math.min(box[0], r[i]); box[1] = Math.min(box[1], r[i + 1]); box[2] = Math.max(box[2], r[i]); box[3] = Math.max(box[3], r[i + 1]); }
      this.buildings.push({ id, part: b[7], style: b[0], h: b[1] / 10, min: b[2] / 10, base: b[3] / 10, seed: b[4] / 1000, name: S(b[5]), rings, box, cx: (box[0] + box[2]) / 2, cz: (box[1] + box[3]) / 2, area: Math.abs(ringArea(r)) }); this.bGrid.add(box, id);
      if (b[0] === Style.Canopy) {
        const roof = this.buildings[id];
        roof.canopy = new Canopy(this,roof);
      }
      if (b[0]===Style.Canopy || b[2]>30) this.roofs.add(box,this.buildings[id]);
    });
    j.roads.forEach((r, id) => {
      const p = un(r[6]); let len = 0; for (let i = 2; i < p.length; i += 2) { const ax = p[i - 2], az = p[i - 1], bx = p[i], bz = p[i + 1], e = r[3] / 20 + 1; len += Math.hypot(bx - ax, bz - az); this.rGrid.add([Math.min(ax, bx) - e, Math.min(az, bz) - e, Math.max(ax, bx) + e, Math.max(az, bz) + e], id); }
      this.roads.push({ id, kind: r[0], name: S(r[1]), lanes: r[2], ahead: r[4] >> 4 || undefined, w: r[3] / 10, oneway: !!(r[4] & 1), crossing: !!(r[4] & 2), raised: !!(r[4] & 4), sidewalk: !!(r[4] & 8), n: r[5], p, y: r[7] ? Float32Array.from(r[7], (v) => v / 10) : null, len });
    });
    this.decks = j.decks.map(([road, a, b, water]) => ({ road, a, b, water }));
    for (const d of this.decks) {
      const r = this.roads[d.road];
      r.deck ??= new Uint8Array(r.p.length/2-1);
      r.deck.fill(1,d.a,d.b);
    }
    prepareRoads(this.roads,CAR_KINDS);
    const floor = (x: number,z: number)=>this.ground(x,z)+.02;
    for (const d of this.decks) {
      const r = this.roads[d.road], hw = r.w/2+(r.kind<CAR_KINDS ? .45 : .08);
      const flat = r.kind<CAR_KINDS && !d.water &&
        r.y?.every((y,i)=>Math.abs(y-this.ground(r.p[i*2],r.p[i*2+1]))<.07);
      r.spans ??= [];
      for (let i=d.a; i<d.b; i++) {
        const seg = deckSegment(this,r,i,hw);
        if (!seg) continue;
        if (r.kind<CAR_KINDS) fitLanding(seg,floor,!!flat,i===d.a,i+1===d.b);
        r.spans[i] = seg;
        this.dGrid.add(seg.box,seg);
      }
    }
    // 路口横坡只存发生变化的点，编号为断面序号 × 2 + 左右侧，修正量为毫米。
    j.roads.forEach((data,id)=>{
      const shift = data[8], spans = this.roads[id].spans;
      if (!shift || !spans) return;
      for (let i=0; i<shift.length; i+=2) {
        const k = shift[i]>>1, right = shift[i]&1;
        const a = spans[k-1], b = spans[k], dy = shift[i+1]/1000;
        if (a) (right ? a.b1 : a.b0)[1] += dy;
        if (b) (right ? b.a1 : b.a0)[1] += dy;
      }
    });
    joinWalks(this,this.dGrid,ZEBRA);
    this.lines = j.lines.map(([name, color, stops]) => ({ name, color, stops })); this.stations = j.stations.map((s) => ({ ...s, lines: this.lines.map((l, i) => (l.stops.includes(s.name) ? i : -1)).filter((i) => i >= 0) }));
    this.places = j.places.map((p) => ({ name: S(p[0]), x: p[1], z: p[2], kind: p[3], r: p[4] ?? 0 }));
    if (withPois) j.pois.forEach(([kind, n, x, z]) => { const q = this.doorOf(x, z); if (q || kind === 'sight' || kind === 'museum') this.pois.push({ id: this.pois.length, kind, name: S(n), x, z, ...(q ?? { dx: x, dz: z, nx: 0, nz: 1, b: -1 }) }); });
  }
  static async read(base: string, onProgress: (p: number) => void = () => {}): Promise<CityFiles> {
    let done = 0;
    const folder: string | undefined = import.meta.env.MAP_FOLDER;
    const report = (b: ArrayBuffer) => { onProgress(++done / 3); return b; };
    const get = (file: string) => readInitialMapFile(base + file);
    const terrain = folder ? get(folder + 'height.bin').then(decodeHeights).catch(() => get('terrain.bin')) : get('terrain.bin');
    const blocks = folder ? get(folder + 'start.bin').catch(() => get('tiles.bin')) : get('tiles.bin');
    return Promise.all([get('city.json').then(report), terrain.then(report), blocks.then(report)]);
  }
  static from(j: ArrayBuffer, t: ArrayBuffer, g?: ArrayBuffer, withPois = true) {
    const json = JSON.parse(new TextDecoder().decode(j)) as Json, n = json.nx * json.nz + 1;
    const tiles = g ? new Int16Array(g,n*4) : new Int16Array();
    const index = g ? new Uint32Array(g,0,n) : new Uint32Array();
    return new City(json,new Int16Array(t),tiles,index,withPois);
  }

  // ---------------------------------------------------------------- 高度
  /** 地形高度（不含路缘），按运行时网格的对角线三角化插值 */
  ground(x: number, z: number): number {
    const u = clamp((x - this.bounds[0]) / this.cell, 0, this.gw - 1.001), v = clamp((z - this.bounds[1]) / this.cell, 0, this.gh - 1.001), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, o = j * this.gw + i, t = this.terrain, h00 = t[o], h10 = t[o + 1], h01 = t[o + this.gw], h11 = t[o + this.gw + 1];
    return (a >= b ? h00 + (h10 - h00) * a + (h11 - h10) * b : h00 + (h01 - h00) * b + (h11 - h01) * a) / 50;
  }
  normal(x: number, z: number, out: [number, number, number] = [0, 1, 0]) { const e = 12, a = this.ground(x - e, z) - this.ground(x + e, z), b = this.ground(x, z - e) - this.ground(x, z + e), l = Math.hypot(a, 2 * e, b); out[0] = a / l; out[1] = (2 * e) / l; out[2] = b / l; return out; }
  tileOf(x: number, z: number) { const i = Math.floor((x - this.bounds[0]) / this.tile), j = Math.floor((z - this.bounds[1]) / this.tile); return i < 0 || j < 0 || i >= this.nx || j >= this.nz ? -1 : j * this.nx + i; }
  /** 脚下的地表类别；瓦片还没加载时按硬地处理 */
  surface(x: number, z: number): Surf {
    const t = this.tileOf(x,z), r = this.raster.get(t);
    if (!r) return Surf.Base;
    const u=x-this.bounds[0]-t%this.nx*this.tile, v=z-this.bounds[1]-Math.floor(t/this.nx)*this.tile;
    const i=Math.min(BRES-1,Math.floor(u)), j=Math.min(BRES-1,Math.floor(v)), k=j*BRES+i, s=r[k];
    // 在不同材质交界的一米格内，按实际多边形判断车轮是否压上路缘或进入水面。
    if (i && i+1<BRES && s===r[k-1] && s===r[k+1] && s===r[k-BRES] && s===r[k+BRES] &&
        s===r[k-BRES-1] && s===r[k-BRES+1] && s===r[k+BRES-1] && s===r[k+BRES+1]) return s;
    // 命中唯一的地表时才覆盖栅格。量化误差产生的重叠或空隙仍用栅格值。
    const mask = this.tileIdx.length && this.blocks.materialMask(t,r,u,v);
    return mask && !(mask&(mask-1)) ? 31-Math.clz32(mask) : s;
  }
  /** 行人不该走的机动车道。传入脚底高度时，先检查同层的桥面和通行净空。 */
  lane(x: number, z: number, y?: number) {
    if (y!==undefined) {
      let car = false, path = false;
      for (const d of this.dGrid.at(x,z)) {
        const h = deckHeight(d,x,z);
        if (h===null || h<y-.65 || h>y+2.75) continue;
        const kind = this.roads[d.road].kind;
        if (kind>=CAR_KINDS) { if (h<=y+.75) path = true; continue; }
        if (h>y+.75) return true;
        if (kind===K.service || kind===K.living) { path = true; continue; }
        car = true;
        if (d.walks) for (const {a,b,L,half} of d.walks) {
          const dx = b[0]-a[0], dz = b[2]-a[2];
          const t = clamp(((x-a[0])*dx+(z-a[2])*dz)/(L*L));
          if ((x-a[0]-dx*t)**2+(z-a[2]-dz*t)**2<=(half+.2)**2) return false;
        }
      }
      if (car || path) return car;
    }
    if (!this.raster.has(this.tileOf(x,z))) return true;
    if (this.surface(x,z) !== Surf.Road) return false;
    let shared = false, main = false;
    for (const id of this.rGrid.near(x-3,z-3,x+3,z+3)) {
      const r = this.roads[id], p = r.p, car = r.kind < CAR_KINDS;
      if (!car && !r.crossing) continue;
      const reach = car ? r.w/2+.2 : ZEBRA/2+.3;
      for (let i=0; i+3<p.length; i+=2) {
        if (r.deck?.[i/2]) continue;
        const ex = p[i+2]-p[i], ez = p[i+3]-p[i+1], L2 = ex*ex+ez*ez;
        if (L2<1e-6) continue;
        const t = clamp(((x-p[i])*ex+(z-p[i+1])*ez)/L2);
        if ((p[i]+ex*t-x)**2+(p[i+1]+ez*t-z)**2 > reach*reach) continue;
        if (!car) return false;
        if (r.kind===K.living || r.kind===K.service) shared = true;
        else main = true;
        break;
      }
    }
    return main || !shared;
  }
  /** 站在 (x,z)、脚高 y 时的落脚高度：能踩上桥面就算桥面 */
  heightAt(x: number, z: number, y = 0): number {
    const s = this.surface(x, z); let h = this.ground(x, z) + (s === Surf.Road ? 0 : CURB); if (s === Surf.Water) h -= WATER_DROP + 1.2; else if (s === Surf.Sea) h = -1.3;
    for (const d of this.dGrid.at(x, z)) { const q = deckHeight(d, x, z); if (q !== null && q <= y + 0.75 && q > h) h = q; } return h;
  }
  /** 回到上次离开的道路层。高度只用作选层提示，落点仍贴合当前路面。 */
  spawnHeight(x: number, z: number, saved?: number) {
    const known = typeof saved === 'number' && Number.isFinite(saved);
    const y = this.heightAt(x, z, known ? saved : this.ground(x,z) + .3);
    // 尚未加载道路栅格时，默认路沿会使停在远处的车浮起 15 厘米。
    if (known && Math.abs(saved-y) <= CURB + .01 && !this.raster.has(this.tileOf(x,z))) return saved;
    return y;
  }
  /** 雨天遮挡和相机限高共用最近的桥底或雨棚底面。 */
  ceilingAt(x: number, z: number, y: number): number {
    let c = Infinity;
    for (const d of this.dGrid.at(x,z)) {
      const q = deckHeight(d,x,z);
      if (q !== null && q > y+1.6) c = Math.min(c,q-.9);
    }
    for (const b of this.roofs.at(x,z)) {
      const bottom = b.canopy ? b.canopy.top(x,z)-Canopy.thickness : b.base+b.min;
      if (bottom > y && bottom < c && underRoof(b,x,z)) c = bottom;
    }
    return c;
  }
  /** 降雨先碰到最上面一层。只遍历相机周围有顶面的位置，保留桥上和桥下的高度差。 */
  rainSurfaces(x0: number, z0: number, x1: number, z1: number,
      visit: (box: Box, height: (x: number,z: number) => number | null) => void) {
    for (const b of this.roofs.near(x0,z0,x1,z1))
      visit(b.box, (x,z) => underRoof(b,x,z) ? b.canopy?.top(x,z) ?? b.base+b.h : null);
    for (const d of this.dGrid.near(x0,z0,x1,z1)) {
      visit(d.box,(x,z) => deckHeight(d,x,z));
    }
  }
  private deckCandidates = new Set<DeckSeg>();
  /** 在生成瓦片时检查树冠、灯杆和横臂是否与桥面相交。 */
  intersectsDeck(x: number, y: number, z: number, radius: number, height: number) {
    this.deckCandidates.clear();
    for (const d of this.dGrid.near(x-radius,z-radius,x+radius,z+radius,this.deckCandidates)) {
      const {a,b} = d, dx = b[0]-a[0], dz = b[2]-a[2];
      const t = clamp(((x-a[0])*dx+(z-a[2])*dz)/(d.L*d.L));
      const deckY = a[1]+t*(b[1]-a[1]);
      if (y+height<deckY-.9 || y>deckY+1) continue;
      if ((x-a[0]-t*dx)**2+(z-a[2]-t*dz)**2 < (d.reach+radius)**2) return true;
    }
    return false;
  }
  /** 车流跟随同一层最上面的沥青。路口可能有两块桥板，也可能是地面和引道相接。 */
  roadHeight(x: number, z: number, y: number): number | null {
    let top: number | null = null;
    for (const d of this.dGrid.at(x,z)) {
      if (this.roads[d.road].kind>=CAR_KINDS) continue;
      const h = deckHeight(d,x,z);
      if (h!==null && Math.abs(h-y)<1.2 && (top===null || h>top)) top = h;
    }
    return top;
  }
  hasDeck(x: number, z: number) {
    for (const deck of this.dGrid.at(x,z)) if (deckHeight(deck,x,z) !== null) return true;
    return false;
  }
  deckAt(x: number, z: number, y: number): DeckSeg | null { let best: DeckSeg | null = null, bd = 1.2; for (const d of this.dGrid.at(x, z)) { const q = deckHeight(d, x, z); if (q !== null && Math.abs(q - y) < bd) { bd = Math.abs(q - y); best = d; } } return best; }
  /** 桥墩下穿范围内不能有其他桥面，也不能占用地面车道和步道。 */
  blocksPier(x: number, z: number, ground: number, top: number, radius: number) {
    if (this.intersectsDeck(x,ground,z,radius,top-ground-1.15)) return true;
    // 最近的中心线通常是当前高架，继续检查其下穿的地面路段。
    for (const id of this.rGrid.near(x-radius,z-radius,x+radius,z+radius)) {
      const r = this.roads[id];
      for (let i=0; i+3<r.p.length; i+=2) {
        if (r.deck?.[i/2]) continue;
        const dx = r.p[i+2]-r.p[i], dz = r.p[i+3]-r.p[i+1], px = x-r.p[i], pz = z-r.p[i+1];
        const t = clamp((px*dx+pz*dz)/(dx*dx+dz*dz || 1));
        if ((px-t*dx)**2+(pz-t*dz)**2 < (r.w/2+radius)**2) return true;
      }
    }
    return false;
  }
  wet(x: number, z: number) { const s = this.surface(x, z); return s === Surf.Water || s === Surf.Sea; }

  // ---------------------------------------------------------------- 碰撞
  /** 把半径 r 的圆推出建筑和水面。y 是脚底高度 */
  resolve(p: { x: number; z: number }, y: number, r: number, tall = 1.7): boolean {
    let hit = false;
    this.nearbyWalls.clear();
    for (const id of this.bGrid.near(p.x - r, p.z - r, p.x + r, p.z + r, this.nearbyWalls)) {
      const b = this.buildings[id]; if (b.style === Style.Canopy || p.x < b.box[0] - r || p.x > b.box[2] + r || p.z < b.box[1] - r || p.z > b.box[3] + r || y > b.base + b.h - 0.3 || y + tall < b.base + b.min) continue;
      const inside = inRing(b.rings[0], p.x, p.z) && !b.rings.some((h, i) => i > 0 && inRing(h, p.x, p.z));
      let bd = Infinity, qx = 0, qz = 0, normalX = 0, normalZ = 0;
      for (const g of b.rings) for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) { const ax = g[j], az = g[j + 1], ex = g[i] - ax, ez = g[i + 1] - az, t = clamp(((p.x - ax) * ex + (p.z - az) * ez) / (ex * ex + ez * ez || 1)), cx = ax + ex * t, cz = az + ez * t, d = Math.hypot(p.x - cx, p.z - cz); if (d < bd) {
        bd = d; qx = cx; qz = cz;
        if (d < 1e-6) {
          const length = Math.hypot(ex, ez) || 1;
          const side = (ringArea(g) > 0) === (g === b.rings[0]) ? 1 : -1;
          normalX = side * ez / length; normalZ = -side * ex / length;
        }
      } }
      if (bd < 1e-6) { p.x += normalX * r; p.z += normalZ * r; hit = true; }
      else if (inside) { const d = bd; p.x += ((qx - p.x) / d) * (bd + r); p.z += ((qz - p.z) / d) * (bd + r); hit = true; } else if (bd < r && bd > 1e-6) { p.x = qx + ((p.x - qx) / bd) * r; p.z = qz + ((p.z - qz) / bd) * r; hit = true; }
    }
    return hit;
  }
  insideBuilding(x: number, z: number, m = 0): Building | null { for (const id of this.bGrid.near(x - m, z - m, x + m, z + m)) { const b = this.buildings[id]; if (b.style !== Style.Canopy && b.min < 3 && inRing(b.rings[0], x, z) && !b.rings.some((h, i) => i > 0 && inRing(h, x, z))) return b; } return null; }
  /** 线段与建筑求交，返回 0..1，未命中为 1 */
  ray(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    let t = 1; for (const id of this.bGrid.near(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
      const b = this.buildings[id], cover = b.canopy;
      // 对斜棚使用相对棚面的高度，在这个坐标系里上下表面仍为两个水平面。
      const start = cover ? ay-cover.top(ax,az) : ay, end = cover ? by-cover.top(bx,bz) : by;
      const y0 = cover ? -Canopy.thickness : b.base+b.min, y1 = cover ? 0 : b.base+b.h;
      if (Math.max(start,end) < y0 || Math.min(start,end) > y1) continue;
      if (cover && start !== end) {
        const u = ((start < y0 ? y0 : y1) - start)/(end-start);
        if (u > 0 && u < t) {
          const x = ax+(bx-ax)*u, z = az+(bz-az)*u;
          if (underRoof(b,x,z)) t = u;
        }
      }
      for (const g of b.rings) for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) { const ex = g[i] - g[j], ez = g[i + 1] - g[j + 1], dx = bx - ax, dz = bz - az, d = dx * ez - dz * ex; if (Math.abs(d) < 1e-9) continue; const u = ((g[j] - ax) * ez - (g[j + 1] - az) * ex) / d, v = ((g[j] - ax) * dz - (g[j + 1] - az) * dx) / d; if (u > 0 && u < t && v >= -0.001 && v <= 1.001) { const y = start + (end - start) * u; if (y > y0 && y < y1) t = u; } }
    }
    return t;
  }
  buildingsIn(x0: number, z0: number, x1: number, z1: number, out: Building[] = []) {
    out.length = 0;
    this.nearbyWalls.clear();
    for (const i of this.bGrid.near(x0,z0,x1,z1,this.nearbyWalls)) out.push(this.buildings[i]);
    return out;
  }

  // ---------------------------------------------------------------- 道路与地点
  roadsIn(x0: number, z0: number, x1: number, z1: number) { return this.rGrid.near(x0, z0, x1, z1); }
  /** 最近的路上一点。filter 用来限定种类 */
  nearestRoad(x: number, z: number, max = 120, filter: (r: Road) => boolean = (r) => r.kind < CAR_KINDS, groundOnly = false) {
    let best: { r: Road; i: number; t: number; x: number; z: number; y: number; d: number; ux: number; uz: number } | null = null, bd = max;
    for (const id of this.rGrid.near(x-max,z-max,x+max,z+max)) {
      const r = this.roads[id], p = r.p;
      if (!filter(r)) continue;
      for (let i=0; i+3<p.length; i+=2) {
        const k = i/2;
        if (groundOnly && r.deck?.[k]) continue;
        const ax = p[i], az = p[i+1], ex = p[i+2]-ax, ez = p[i+3]-az, L2 = ex*ex+ez*ez;
        if (L2<1e-6) continue;
        const t = clamp(((x-ax)*ex+(z-az)*ez)/L2), cx = ax+ex*t, cz = az+ez*t, d = Math.hypot(x-cx,z-cz);
        if (d>=bd) continue;
        bd = d;
        const L = Math.sqrt(L2), span = r.spans?.[k], h = span && deckHeight(span,cx,cz);
        best = { r,i:k,t,x:cx,z:cz,y:h==null ? this.ground(cx,cz) : h-.02,d,ux:ex/L,uz:ez/L };
      }
    }
    return best;
  }
  /** 站口的正门朝向街道。摆放模型、离线退让和碰撞检查共用这个姿态。 */
  metroEntrance(x: number, z: number) {
    const r = this.nearestRoad(x,z,70);
    let yaw = r ? Math.atan2(r.uz,-r.ux) : 0;
    if (r && (r.x-x)*r.uz-(r.z-z)*r.ux<0) yaw+=Math.PI;
    return {x,y:this.ground(x,z)+CURB,z,yaw};
  }
  /** 离 (x,z) 最近的临街门口：取所在（或最近）建筑朝向道路的一面 */
  doorOf(x: number, z: number): { dx: number; dz: number; nx: number; nz: number; b: number } | null {
    let host: Building | null = this.insideBuilding(x, z); if (!host) { let bd = 30; for (const id of this.bGrid.near(x - 30, z - 30, x + 30, z + 30)) { const b = this.buildings[id]; if (b.min > 2 || b.style === Style.Canopy) continue; const d = Math.hypot(Math.max(b.box[0] - x, 0, x - b.box[2]), Math.max(b.box[1] - z, 0, z - b.box[3])); if (d < bd) { bd = d; host = b; } } } if (!host) return null;
    const r = host.rings[0], cw = ringArea(r) > 0; let best = Infinity, o: { dx: number; dz: number; nx: number; nz: number; b: number } | null = null;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const ex = r[i] - r[j], ez = r[i + 1] - r[j + 1], L = Math.hypot(ex, ez); if (L < 3) continue; const t = clamp(((x - r[j]) * ex + (z - r[j + 1]) * ez) / (L * L), 1.6 / L, 1 - 1.6 / L), qx = r[j] + ex * t, qz = r[j + 1] + ez * t, s = cw ? 1 : -1, nx = (ez / L) * s, nz = (-ex / L) * s; if (this.insideBuilding(qx + nx * 1.6, qz + nz * 1.6)) continue; const d = Math.hypot(qx - x, qz - z); const nr = this.nearestRoad(qx + nx * 8, qz + nz * 8, 40), k = d + (nr ? nr.d * 0.5 : 30); if (k < best) { best = k; o = { dx: qx, dz: qz, nx, nz, b: host.id }; } }
    return o;
  }
  /** 当前所在街区名 + 路名 */
  label(x: number, z: number): string { let a = '', bd = 1400; for (const p of this.places) { const d = Math.hypot(p.x - x, p.z - z) - (p.kind > 1 ? p.r : 0), k = p.kind === 0 ? d : d < 30 ? d - 900 : 1e9; if (k < bd) { bd = k; a = p.name; } } const r = this.nearestRoad(x, z, 60, (q) => q.kind < CAR_KINDS && !!q.name); return [a, r?.r.name].filter(Boolean).join(' · '); }
  inDistrict(x: number, z: number) { return inRing(this.border, x, z); }
  station(name: string) { return this.stations.find((s) => s.name === name)!; }
}
