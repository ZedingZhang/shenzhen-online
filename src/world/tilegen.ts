// 瓦片几何生成：在工作线程里把矢量地图变成顶点数组。坐标都相对瓦片（或区块）左上角。
import { CAR_AXLES, VAN_AXLES, CAR_SIZE, PARKED_STRIDE, parkedType, parkedPose } from './vehicleSize';
import { ShapeUtils, Vector2 } from 'three';
import { BRES, Canopy, CAR_KINDS, CURB, City, K, Style, Surf, WATER_DROP, inRing, type Building, type Road } from './city';
import { clamp, hash2, makeRng } from '../util/math';

/** 地面材质里额外的面：路缘石、石砌护岸、混凝土桥体 */
export const WALL = { curb: 30, bank: 31, deck: 32 } as const;
export const ROOF = 20; // 立面材质里表示屋顶的样式号
export interface Mesh { pos: Float32Array; nor: Int8Array; idx: Uint16Array | Uint32Array; [k: string]: Float32Array | Int8Array | Uint16Array | Uint32Array | Uint8Array }
export interface TileOut { /** 雨棚立柱，局部 x、底高、局部 z、高度 */ posts?: Float32Array; t: number; ground: Mesh | null; under: Mesh | null; water: Mesh | null; marks: Mesh | null; relief: Mesh | null; bits: Mesh | null; rail: Mesh | null; raster: Uint8Array; /** x,y,z,缩放,朝向,树种 */ trees: Float32Array; /** x,y,z,朝向,变体；parked 另附俯仰和横滚 */ props: Record<PropKind, Float32Array>; /** x,y,z,nx,nz,宽,高,招牌号 */ signs: Float32Array }
export type PropKind = 'lamp' | 'bench' | 'bin' | 'parked' | 'bikes' | 'light' | 'ac' | 'planter' | 'stop';
export const SIGN_N = 96;

/** 可增长的类型数组，避免几十万次 push 产生大量装箱数字 */
class Buf<T extends Float32Array | Int8Array | Uint32Array | Uint8Array> {
  n = 0; constructor(private C: new (n: number) => T, private a: T = new C(4096)) {}
  push(...v: number[]) { if (this.n + v.length > this.a.length) { const b = new this.C(Math.max(this.a.length * 2, this.n + v.length)); b.set(this.a as never); this.a = b; } for (let i = 0; i < v.length; i++) this.a[this.n + i] = v[i]; this.n += v.length; }
  view() { return this.a.subarray(0, this.n); }
  done(): T { return this.a.slice(0, this.n) as T; }
}
class Out {
  pos = new Buf(Float32Array); nor = new Buf(Int8Array); idx = new Buf(Uint32Array); ex: Record<string, Buf<Float32Array> | Buf<Uint8Array>> = {};
  constructor(f32: string[] = [], u8: string[] = []) { for (const k of f32) this.ex[k] = new Buf(Float32Array); for (const k of u8) this.ex[k] = new Buf(Uint8Array); }
  get count() { return this.pos.n / 3; }
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number) { this.pos.push(x, y, z); this.nor.push(nx * 127, ny * 127, nz * 127, 0); return this.count - 1; }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  build(): Mesh | null {
    if (!this.idx.n) return null;
    // WebGL2 把 0xffff 留给图元重启。65535 个顶点最大索引正好是 0xfffe。
    const idx = this.count <= 65535 ? new Uint16Array(this.idx.view()) : this.idx.done();
    const o: Mesh = { pos: this.pos.done(), nor: this.nor.done(), idx };
    for (const k in this.ex) o[k] = this.ex[k].done();
    return o;
  }
}

// ================================================================ 贴合地形
/** 把水平三角形切到地形网格的三角面上，保证与地形严丝合缝。emit 收到凸多边形（局部坐标 x,z 交替） */
function drape(city: City, ox: number, oz: number, flat: boolean, t: number[], emit: (p: number[]) => void) {
  if (flat) { emit(t); return; } const C = city.cell; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let i = 0; i < t.length; i += 2) { x0 = Math.min(x0, t[i]); x1 = Math.max(x1, t[i]); z0 = Math.min(z0, t[i + 1]); z1 = Math.max(z1, t[i + 1]); }
  const i0 = Math.floor(x0 / C), i1 = Math.max(i0, Math.ceil(x1 / C) - 1), j0 = Math.floor(z0 / C), j1 = Math.max(j0, Math.ceil(z1 / C) - 1);
  // 覆盖到的格点全在一个平面上就不用切
  const g0 = (ox - city.bounds[0]) / C, g1 = (oz - city.bounds[1]) / C, H = (i: number, j: number) => city.terrain[clamp(j + g1, 0, city.gh - 1) * city.gw + clamp(i + g0, 0, city.gw - 1)]; const h0 = H(i0, j0); let same = true; for (let j = j0; j <= j1 + 1 && same; j++) for (let i = i0; i <= i1 + 1; i++) if (Math.abs(H(i, j) - h0) > 1) { same = false; break; } if (same) { emit(t); return; }
  for (let j = j0; j <= j1; j++) {
    const row = cut(cut(t, 0, 1, -j * C), 0, -1, (j + 1) * C); if (row.length < 6) continue;
    for (let i = i0; i <= i1; i++) { const q = cut(cut(row, 1, 0, -i * C), -1, 0, (i + 1) * C); if (q.length < 6) continue; const k = i * C - j * C; for (const s of [1, -1]) { const d = cut(q, s, -s, -s * k); if (d.length >= 6) emit(d); } }
  }
}
/** 半平面裁剪：保留 a*x+b*z+c>=0 */
function cut(p: number[], a: number, b: number, c: number): number[] {
  const o: number[] = [], n = p.length; for (let i = 0, j = n - 2; i < n; j = i, i += 2) { const d0 = a * p[j] + b * p[j + 1] + c, d1 = a * p[i] + b * p[i + 1] + c; if (d0 >= -1e-7 !== d1 >= -1e-7) { const t = d0 / (d0 - d1); o.push(p[j] + (p[i] - p[j]) * t, p[j + 1] + (p[i + 1] - p[j + 1]) * t); } if (d1 >= -1e-7) o.push(p[i], p[i + 1]); } return o;
}
function facesOf(rings: ArrayLike<number>[], ox = 0, oz = 0) {
  const contours = rings.map(r => {
    const points: Vector2[] = [];
    for (let i = 0; i < r.length; i += 2) points.push(new Vector2(r[i] - ox, r[i+1] - oz));
    return points;
  });
  // 三角化可能先去掉重复的闭合点，展开顶点时必须用处理后的环。
  const faces = ShapeUtils.triangulateShape(contours[0], contours.slice(1));
  const points = contours.flat();
  for (const f of faces) {
    const a = points[f[0]], b = points[f[1]], c = points[f[2]];
    if ((b.x-a.x)*(c.y-a.y) >= (b.y-a.y)*(c.x-a.x)) [f[1],f[2]] = [f[2],f[1]];
  }
  return { points, faces };
}
function triangulate(rings: number[][]) {
  const { points, faces } = facesOf(rings);
  return faces.map(([i,j,k]) => {
    const a = points[i], b = points[j], c = points[k];
    return [a.x, a.y, b.x, b.y, c.x, c.y];
  });
}
function fill(rings: number[][], put: (i: number) => void) {
  let lo = 1e9, hi = -1e9; for (const r of rings) for (let i = 1; i < r.length; i += 2) { lo = Math.min(lo, r[i]); hi = Math.max(hi, r[i]); } const j0 = Math.max(0, Math.ceil(lo - 0.5)), j1 = Math.min(BRES - 1, Math.floor(hi - 0.5)); if (j1 < j0) return; const rows: number[][] = Array.from({ length: j1 - j0 + 1 }, () => []);
  for (const r of rings) for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) { let ax = r[k], az = r[k + 1], bx = r[i], bz = r[i + 1]; if (az === bz) continue; if (az > bz) { [ax, bx] = [bx, ax]; [az, bz] = [bz, az]; } for (let j = Math.max(j0, Math.ceil(az - 0.5)); j <= j1; j++) { const z = j + 0.5; if (z >= bz) break; if (z >= az) rows[j - j0].push(ax + ((bx - ax) * (z - az)) / (bz - az)); } }
  rows.forEach((xs, q) => { xs.sort((a, b) => a - b); for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x <= Math.min(BRES - 1, Math.ceil(xs[i + 1] - 0.5) - 1); x++) put((q + j0) * BRES + x); });
}

// ================================================================ 立面
/** 立面顶点：uv = 沿墙米数、离地米数；fa = 样式、随机种子、楼高、墙长 */
const facadeOut = () => new Out(['uv', 'fa']);
function wallQuad(o: Out, ax: number, az: number, bx: number, bz: number, y0: number, y1: number, nx: number, nz: number, L: number, v0: number, fa: [number, number, number, number], u0 = 0, u1 = L, rise = 0) {
  const k = o.v(ax, y0, az, nx, 0, nz); o.v(bx, y0+rise, bz, nx, 0, nz); o.v(bx, y1+rise, bz, nx, 0, nz); o.v(ax, y1, az, nx, 0, nz); o.ex.uv.push(u0, v0, u1, v0, u1, v0 + y1 - y0, u0, v0 + y1 - y0); for (let i = 0; i < 4; i++) o.ex.fa.push(...fa); o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
}
/** 墙边朝外遍历：从外面看 a 在左 b 在右 */
function edges(r: ArrayLike<number>, hole: boolean, f: (ax: number, az: number, bx: number, bz: number, nx: number, nz: number, L: number) => void) {
  let s = 0; const n = r.length; for (let i = 0, j = n - 2; i < n; j = i, i += 2) s += (r[i] - r[j]) * (r[i + 1] + r[j + 1]); const flip = s < 0 !== hole;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) { let ax = r[j], az = r[j + 1], bx = r[i], bz = r[i + 1]; const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue; if (flip) { [ax, bx] = [bx, ax]; [az, bz] = [bz, az]; } f(ax, az, bx, bz, -(bz - az) / L, (bx - ax) / L, L); }
}
/** 屋顶和架空层只按轮廓写顶点。两面共用三角化结果，背面法线和绕序取反。 */
function roofAt(o: Out, b: Building, y: number, ox: number, oz: number, bottom?: number) {
  const { points, faces } = facesOf(b.rings, ox, oz);
  if (!faces.length) return;
  const plane = b.canopy;
  const emit = (height: number, up: boolean) => {
    const k = o.count, sign = up ? 1 : -1;
    const ny = plane ? sign / Math.hypot(1,plane.dx,plane.dz) : sign;
    for (const p of points) {
      if (plane) o.v(p.x,plane.top(ox+p.x,oz+p.y)+height,p.y,-ny*plane.dx,ny,-ny*plane.dz);
      else o.v(p.x,height,p.y,0,ny,0);
      o.ex.uv.push(p.x, p.y);
      o.ex.fa.push(up ? ROOF + b.style : ROOF, b.seed, b.h, 0);
    }
    for (const [a,u,v] of faces) o.tri(k+a, k+(up ? u : v), k+(up ? v : u));
  };
  emit(y, true);
  if (bottom !== undefined) emit(bottom, false);
}
/** 一片区域里所有建筑的主体，常驻显示 */
export function massMesh(city: City, list: Building[], ox: number, oz: number): Mesh | null {
  const o = facadeOut();
  for (const b of list) {
    const y0 = b.base + b.min - (b.min ? 0 : 1.2), y1 = b.base + b.h;
    if (b.canopy) {
      const plane = b.canopy, h = Canopy.thickness;
      roofAt(o,b,0,ox,oz,-h);
      b.rings.forEach((r,i) => edges(r,i > 0,(ax,az,bx,bz,nx,nz,L) => {
        const y = plane.top(ax,az);
        wallQuad(o,ax-ox,az-oz,bx-ox,bz-oz,y-h,y,nx,nz,L,0,[Style.Canopy,b.seed,h,L],0,L,plane.top(bx,bz)-y);
      }));
      continue;
    }
    b.rings.forEach((r, i) => edges(r, i > 0, (ax, az, bx, bz, nx, nz, L) => wallQuad(o, ax - ox, az - oz, bx - ox, bz - oz, y0, y1, nx, nz, L, y0 - b.base, [b.style, b.seed, b.h, L])));
    roofAt(o, b, y1, ox, oz, b.min > 3 ? y0 : undefined);
  }
  return o.build();
}

/** 带颜色的长方体，给女儿墙、机房、空调等小件用 */
function box(o: Out, x: number, z: number, y0: number, y1: number, sx: number, sz: number, rot: number, col: [number, number, number], top = true) {
  const c = Math.cos(rot), s = Math.sin(rot), hx = sx / 2, hz = sz / 2, P = (a: number, b: number): [number, number] => [x + a * c + b * s, z - a * s + b * c], face = (a: [number, number], b: [number, number], nx: number, nz: number) => { const k = o.v(a[0], y0, a[1], nx, 0, nz); o.v(b[0], y0, b[1], nx, 0, nz); o.v(b[0], y1, b[1], nx, 0, nz); o.v(a[0], y1, a[1], nx, 0, nz); for (let i = 0; i < 4; i++) o.ex.col.push(...col); o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); };
  const A = P(-hx, hz), B = P(hx, hz), D = P(hx, -hz), E = P(-hx, -hz); face(A, B, s, c); face(B, D, c, -s); face(D, E, -s, -c); face(E, A, -c, s);
  if (top) { const k = o.v(A[0], y1, A[1], 0, 1, 0); o.v(B[0], y1, B[1], 0, 1, 0); o.v(D[0], y1, D[1], 0, 1, 0); o.v(E[0], y1, E[1], 0, 1, 0); for (let i = 0; i < 4; i++) o.ex.col.push(...col); o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); }
}
const GREY: [number, number, number] = [150, 148, 142], WHITE: [number, number, number] = [214, 214, 210];

/** 桥下净空足够时保留原路灯，否则改用 3.82 米庭院灯。模型与碰撞读取同一份数据。 */
function fitLights(city: City, lights: number[], ox: number, oz: number, signal: boolean) {
  let n = 0;
  for (let i=0; i<lights.length; i+=5) {
    const x=ox+lights[i], y=lights[i+1], z=oz+lights[i+2], yaw=lights[i+3];
    if (signal) {
      // 优先降低信号灯横臂，桥下路口仍可看到相位。灯箱底部给公交车留出净空。
      const blocked = (base: number) => city.intersectsDeck(x,base,z,.14,6.2) ||
        city.intersectsDeck(x+2.25*Math.cos(yaw),base+5.3,z-2.25*Math.sin(yaw),2.35,1.15);
      if (blocked(y)) {
        if (blocked(y-1.6)) continue;
        lights[i+1] = y-1.6;
      }
    } else {
      if (city.intersectsDeck(x,y,z,.26,3.82)) continue;
      if (!lights[i+4] && (city.intersectsDeck(x,y,z,.14,9.2) ||
          city.intersectsDeck(x+1.35*Math.sin(yaw),y+9,z+1.35*Math.cos(yaw),1.42,.46))) lights[i+4] = 1;
    }
    if (n!==i) lights.copyWithin(n,i,i+5);
    n += 5;
  }
  lights.length = n;
}

/** 用树冠半径留出檐口。树干在棚外也可能穿过屋面，按高矮区分乔木和花灌木。 */
function trimTrees(city: City, trees: number[], roofs: Building[], ox: number, oz: number) {
  const widths = [3.6,5.2,4.1,3.1], heights = [9.5,10,9.8,7.3];
  let n = 0;
  nextTree: for (let i=0; i<trees.length; i+=6) {
    const x=ox+trees[i], y=trees[i+1], z=oz+trees[i+2], scale=trees[i+3], kind=trees[i+5];
    if (kind<4 && city.intersectsDeck(x,y,z,scale*widths[kind],scale*heights[kind])) continue;
    if (kind < 4) for (const b of roofs) {
      const r = scale*widths[kind], [x0,z0,x1,z1] = b.box;
      if (x<x0-r || x>x1+r || z<z0-r || z>z1+r || y+scale*heights[kind] < b.canopy!.top(x,z)-.6) continue;
      const ring = b.rings[0];
      if (inRing(ring,x,z)) continue nextTree;
      for (let k=0,j=ring.length-2; k<ring.length; j=k,k+=2) {
        const dx=ring[k]-ring[j], dz=ring[k+1]-ring[j+1], u=x-ring[j], v=z-ring[j+1];
        const t=clamp((u*dx+v*dz)/(dx*dx+dz*dz || 1));
        if ((u-t*dx)**2+(v-t*dz)**2 < r*r) continue nextTree;
      }
    }
    if (i !== n) trees.copyWithin(n,i,i+6);
    n += 6;
  }
  trees.length = n;
}

/** 侧边每隔约八米落一根柱。端头收进檐口，避开车道，湖上凉亭的桩脚沉入水下。 */
function canopyPosts(city: City, b: Building, ox: number, oz: number,
    inside: (x:number,z:number) => boolean, surface: (x:number,z:number) => Surf,
    bits: Out, posts: number[]) {
  const ring = b.rings[0], used: [number,number][] = [];
  edges(ring,false,(ax,az,bx,bz,nx,nz,len) => {
    if (len < .8) return;
    const margin = Math.min(.52,len*.35), span = len-2*margin;
    const n = Math.max(1,Math.ceil(span/8.5)), yaw = Math.atan2(nx,nz);
    for (let k = 0; k <= n; k++) {
      const t = (margin + span*k/n)/len;
      const x = ax+(bx-ax)*t-nx*.5, z = az+(bz-az)*t-nz*.5;
      if (!inRing(ring,x,z) || used.some(([a,c]) => (a-x)**2+(c-z)**2 < 1.35**2)) continue;
      used.push([x,z]);
      if (!inside(x,z)) continue;
      const s = surface(x,z);
      if (s === Surf.Road || s === Surf.Sea) continue;
      const ground = city.ground(x,z), top = b.canopy!.top(x,z)-Canopy.thickness;
      const base = s === Surf.Water ? ground-WATER_DROP-1.2 : ground;
      const u = x-ox,v = z-oz;
      box(bits,u,v,base-.3,ground+.49,.44,.44,yaw,GREY);
      box(bits,u,v,ground+.48,top-.13,.29,.29,yaw,[145,177,177],false);
      box(bits,u,v,top-.14,top+.09,.62,.48,yaw,[64,97,105],false);
      posts.push(u,base,v,top-base);
    }
  });
}

/** 近处建筑的补充：阳台凸窗、女儿墙、机房、水箱、空调、店招 */
function dressBuildings(city: City, list: Building[], ox: number, oz: number, raster: Uint8Array, relief: Out, bits: Out, signs: number[], ac: number[]) {
  const S = (x: number, z: number): Surf => { const i = Math.floor(x), j = Math.floor(z); return i < 0 || j < 0 || i >= BRES || j >= BRES ? Surf.Base : raster[j * BRES + i]; };
  // 建筑基准面取最低的墙角，坡道上按外挑部件两端和中心的实际路面留出行人净空。
  const headroom = (x:number,z:number,ux:number,uz:number,half:number) => CURB + 2.3 + Math.max(
    city.ground(x-ux*half,z-uz*half),city.ground(x,z),city.ground(x+ux*half,z+uz*half));
  for (const b of list) {
    if (b.style === Style.Canopy || b.style === Style.Tank) continue;
    const rnd = makeRng(b.id * 7 + 3), y1 = b.base + b.h, res = b.style === Style.Tower || b.style === Style.Slab || b.style === Style.Village;
    // 女儿墙：沿屋顶边内外两面
    if (b.style !== Style.Temple) b.rings.forEach((r, h) => edges(r, h > 0, (ax, az, bx, bz, nx, nz, L) => {
      if (L < 0.6) return; const ph = b.h > 60 ? 1.6 : 1.1; const q = (x: number, z: number, k: number): [number, number] => [x - ox - nx * k, z - oz - nz * k], a = q(ax, az, 0), c = q(bx, bz, 0), a2 = q(ax, az, 0.25), c2 = q(bx, bz, 0.25);
      wallQuad(relief, a[0], a[1], c[0], c[1], y1, y1 + ph, nx, nz, L, b.h, [b.style, b.seed, b.h, L]); const k = bits.count; for (const [p, y, n] of [[a, y1 + ph, 1], [c, y1 + ph, 1], [c2, y1 + ph, 1], [a2, y1 + ph, 1], [c2, y1, 0], [a2, y1, 0], [a2, y1 + ph, 0], [c2, y1 + ph, 0]] as [number[], number, number][]) { bits.v(p[0], y, p[1], n ? 0 : -nx, n, n ? 0 : -nz); bits.ex.col.push(...WHITE); } bits.idx.push(k, k + 1, k + 2, k, k + 2, k + 3, k + 4, k + 5, k + 6, k + 4, k + 6, k + 7);
    }));
    // 屋顶机房与水箱
    if (b.area > 60 && b.min < 3) { const n = Math.min(6, 1 + Math.floor(b.area / 500)); for (let i = 0; i < n * 3 && i < 12; i++) { const x = b.box[0] + rnd() * (b.box[2] - b.box[0]), z = b.box[1] + rnd() * (b.box[3] - b.box[1]), w = 2 + rnd() * 4, d = 2 + rnd() * 3.4; if (![[-w, -d], [w, -d], [w, d], [-w, d]].every(([p, q]) => inRing(b.rings[0], x + p * 0.7, z + q * 0.7))) continue; box(bits, x - ox, z - oz, y1, y1 + 1.4 + rnd() * (b.h > 50 ? 4 : 2.2), w, d, 0, rnd() < 0.3 && b.style === Style.Village ? [70, 110, 150] : GREY); } }
    if (b.min > 3) continue;
    b.rings.forEach((r, h) => { if (h) return; edges(r, false, (ax, az, bx, bz, nx, nz, L) => {
      const ux = (bx - ax) / L, uz = (bz - az) / L;
      // 住宅：等间距外挑阳台，整条拉通，立面着色器画出逐层栏板
      if ((b.style === Style.Tower || b.style === Style.Slab) && L > 7 && b.h > 12) { const n = Math.max(1, Math.floor(L / 8.4)), st = L / n, w = Math.min(4.2, st * 0.5), d = 1.25, bottom = b.style === Style.Tower ? 4.6 : 3.1; for (let i = 0; i < n; i++) { const s = (i + 0.5) * st - w / 2, px = ax + ux * s - ox, pz = az + uz * s - oz, qx = px + ux * w, qz = pz + uz * w, fx = nx * d, fz = nz * d, fa: [number, number, number, number] = [12, b.seed, b.h, w], fs: [number, number, number, number] = [12, b.seed, b.h, d]; const top = b.h - 0.6, ye = b.base + top;
        const x = ax + ux * (s+w/2), z = az + uz * (s+w/2);
        const y0 = Math.max(b.base+bottom,headroom(x,z,ux,uz,w/2),headroom(x+fx,z+fz,ux,uz,w/2)), v0 = y0-b.base;
        if (y0 >= ye) continue;
        wallQuad(relief, px + fx, pz + fz, qx + fx, qz + fz, y0, ye, nx, nz, w, v0, fa); wallQuad(relief, px, pz, px + fx, pz + fz, y0, ye, -ux, -uz, d, v0, fs); wallQuad(relief, qx + fx, qz + fz, qx, qz, y0, ye, ux, uz, d, v0, fs); const k = bits.count; for (const [x, z] of [[px, pz], [px + fx, pz + fz], [qx + fx, qz + fz], [qx, qz]]) { bits.v(x, ye, z, 0, 1, 0); bits.ex.col.push(...WHITE); } bits.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); for (const [x, z] of [[px, pz], [px + fx, pz + fz], [qx + fx, qz + fz], [qx, qz]]) { bits.v(x, y0, z, 0, -1, 0); bits.ex.col.push(...GREY); } bits.idx.push(k + 4, k + 6, k + 5, k + 4, k + 7, k + 6); } }
      // 城中村与老楼的外墙挂机不能伸进行人头部空间。
      const firstAC = ac.length;
      if ((b.style === Style.Village || b.style === Style.Slab) && L > 3) {
        const fl = Math.min(9,Math.floor((b.h-3)/3.05)), n = Math.floor(L/3.2);
        for (let f=0; f<fl; f++) for (let i=0; i<n; i++) {
          if (rnd() > .34) continue;
          const s = (i+.5)*L/n+1.05;
          if (s > L-.5) continue;
          const x = ax+ux*s+nx*.2, z = az+uz*s+nz*.2, y = b.base+3.45+f*3.05;
          if (y-.28 >= headroom(x,z,ux,uz,.41)) ac.push(x-ox,y,z-oz,Math.atan2(nx,nz),0);
        }
      }
      // 临街店招
      if (L < 4 || b.h < 3.4) return; const o4 = S(ax + ux * L * 0.5 + nx * 4 - ox, az + uz * L * 0.5 + nz * 4 - oz), o9 = S(ax + ux * L * 0.5 + nx * 9 - ox, az + uz * L * 0.5 + nz * 9 - oz), st = [Surf.Walk, Surf.Road, Surf.Plaza, Surf.Path]; const front = st.includes(o4) || st.includes(o9); if (!front) return;
      const p = b.style === Style.Village ? 0.85 : b.style === Style.Slab ? 0.66 : b.style === Style.Mall ? 0.7 : b.style === Style.Tower ? 0.42 : b.style === Style.Office ? 0.36 : 0; if (!p) return; const n = Math.floor(L / 5.2), w = L / Math.max(1, n);
      const firstSign = signs.length;
      const sign = (s:number,d:number,width:number,height:number,level:number,code:number,vertical=false) => {
        const x = ax+ux*s+nx*d, z = az+uz*s+nz*d;
        const y = Math.max(b.base+level,headroom(x,z,vertical?nx:ux,vertical?nz:uz,width/2)+height/2);
        if (y+height/2 <= y1) signs.push(x-ox,y,z-oz,vertical?ux:nx,vertical?uz:nz,width,height,code);
      };
      for (let i=0; i<n; i++) if (rnd() < p)
        sign((i+.5)*w,.16,w*(.8+rnd()*.12),.95,3.25,Math.floor(rnd()*SIGN_N));
      if (b.style === Style.Village && L > 6 && rnd() < .55)
        sign(.9,.75,.95,3.2,6.4,SIGN_N+Math.floor(rnd()*24),true);
      // 同一面墙上的店招优先，避免外机挡字。
      if (signs.length > firstSign) {
        let end = firstAC;
        units: for (let i=firstAC; i<ac.length; i+=5) {
          for (let j=firstSign; j<signs.length; j+=8) {
            if (Math.abs(ac[i+1]-signs[j+1]) < .32+signs[j+6]/2 &&
                (ac[i]-signs[j])**2+(ac[i+2]-signs[j+2])**2 < (.5+signs[j+5]/2)**2) continue units;
          }
          if (end !== i) ac.copyWithin(end,i,i+5);
          end += 5;
        }
        ac.length = end;
      }
    }); });
    void res;
  }
}

// ================================================================ 标线
class Marks {
  o = new Out([], ['col']); constructor(private city: City, readonly ox: number, readonly oz: number, private flat: boolean) {}
  /** 沿 (ux,uz) 长 len、宽 w 的矩形，(x,z) 为中心的世界坐标 */
  bar(x: number, z: number, ux: number, uz: number, len: number, w: number, col: [number, number, number], y?: number) { const lx = x - this.ox, lz = z - this.oz, a = (ux * len) / 2, b = (uz * len) / 2, c = (-uz * w) / 2, d = (ux * w) / 2; this.poly([lx - a - c, lz - b - d, lx - a + c, lz - b + d, lx + a + c, lz + b + d, lx + a - c, lz + b - d], col, y); }
  poly(p: number[], col: [number, number, number], y?: number) {
    let s = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1]; if (s > 0) { const q: number[] = []; for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]); p = q; }
    drape(this.city, this.ox, this.oz, this.flat || y !== undefined, p, (q) => { const k = this.o.count; for (let i = 0; i < q.length; i += 2) { this.o.v(q[i], (y ?? this.city.ground(q[i] + this.ox, q[i + 1] + this.oz)) + 0.012, q[i + 1], 0, 1, 0); this.o.ex.col.push(...col); } for (let i = 2; i < q.length / 2; i++) this.o.tri(k, k + i - 1, k + i); });
  }
}
const WHT: [number, number, number] = [232, 232, 226], YEL: [number, number, number] = [236, 178, 44];
/** 车道线：返回一条路各条线的横向位置（右为正）、是否虚线、颜色 */
export function laneLines(r: Road): [number, boolean, [number, number, number]][] {
  if (r.kind === K.service || r.kind === K.living || r.lanes < 1) return []; const o: [number, boolean, [number, number, number]][] = [], n = r.lanes, lw = (r.w - 0.8) / n;
  for (let i = 1; i < n; i++) { const s = -r.w / 2 + 0.4 + i * lw; if (!r.oneway && Math.abs(i - n / 2) < 0.1) { if (n >= 4) o.push([s - 0.14, false, YEL], [s + 0.14, false, YEL]); else o.push([s, r.kind > 4, YEL]); } else o.push([s, true, WHT]); }
  if (r.kind <= 4 || r.kind >= 9) o.push([-r.w / 2 + 0.32, false, r.oneway && r.kind <= 4 ? YEL : WHT], [r.w / 2 - 0.32, false, WHT]); return o;
}
let nodeCar: Map<number, { r: Road; i: number }[]> | null = null;
const carNodes = (city: City) => { if (!nodeCar) { nodeCar = new Map(); for (const r of city.roads) if (r.kind < CAR_KINDS && r.kind !== K.service) for (let k = 0; k < r.n.length; k += 2) { const a = nodeCar.get(r.n[k + 1]); if (a) a.push({ r, i: r.n[k] }); else nodeCar.set(r.n[k + 1], [{ r, i: r.n[k] }]); } } return nodeCar; };
/** 路口处要断开标线的里程区间 */
export function junctionCuts(city: City, r: Road): [number, number, boolean][] {
  const s = [0]; for (let i = 2; i < r.p.length; i += 2) s.push(s[s.length - 1] + Math.hypot(r.p[i] - r.p[i - 2], r.p[i + 1] - r.p[i - 1])); const o: [number, number, boolean][] = [];
  for (let k = 0; k < r.n.length; k += 2) { const i = r.n[k], at = carNodes(city).get(r.n[k + 1]); if (!at) continue; let deg = 0, w = 0, main = false; for (const q of at) { const last = q.r.p.length / 2 - 1; deg += q.i === 0 || q.i === last ? 1 : 2; if (q.r !== r && (q.r.name !== r.name || !r.name)) { w = Math.max(w, q.r.w); if (q.r.kind <= K.unclassified) main = true; } } if (deg >= 3 && w) { const e = w / 2 + 2.5; o.push([s[i] - e, s[i] + e, main]); } } return o;
}
function roadMarks(city: City, m: Marks, r: Road, x0: number, z0: number, x1: number, z1: number, raised: boolean) {
  const lines = laneLines(r); if (!lines.length) return; const cuts = junctionCuts(city, r); let s = 0;
  for (let i = 2; i < r.p.length; i += 2) {
    const ax = r.p[i - 2], az = r.p[i - 1], dx = r.p[i] - ax, dz = r.p[i + 1] - az, L = Math.hypot(dx, dz); if (L < 0.05) continue; const ux = dx / L, uz = dz / L, k = i / 2 - 1;
    if (raised !== !!(r.deck?.[k] && r.y && (r.y[k] - city.ground(ax, az) > 0.3 || r.y[k + 1] - city.ground(r.p[i], r.p[i + 1]) > 0.3))) { s += L; continue; }
    const step = 6; for (let q = Math.floor(s / step); q * step < s + L; q++) {
      const a = Math.max(s, q * step), b = Math.min(s + L, q * step + step), c = (a + b) / 2; if (b - a < 0.05 || cuts.some(([p, e]) => c > p && c < e)) continue;
      for (const [off, dash, col] of lines) { const b2 = dash ? Math.min(b, q * step + 2.4) : b, len = b2 - a; if (len < 0.1) continue; const mid = (a + b2) / 2 - s, x = ax + ux * mid - uz * off, z = az + uz * mid + ux * off; if (x < x0 || x >= x1 || z < z0 || z >= z1) continue; const y = raised && r.y ? r.y[k] + ((r.y[k + 1] - r.y[k]) * mid) / L + 0.03 : undefined; if (y !== undefined) sloped(m, x, z, ux, uz, len, 0.13, col, y, ((r.y![k + 1] - r.y![k]) / L) * len * 0.5); else m.bar(x, z, ux, uz, len + 0.02, 0.13, col); }
    }
    s += L;
  }
  // 停止线
  if (!raised && r.kind <= 6) for (const [a, b] of cuts) for (const [at, dir] of [[a - 0.4, 1], [b + 0.4, -1]] as const) { if (at < 3 || at > r.len - 3 || (r.oneway && dir < 0)) continue; let q = 0; for (let i = 2; i < r.p.length; i += 2) { const dx = r.p[i] - r.p[i - 2], dz = r.p[i + 1] - r.p[i - 1], L = Math.hypot(dx, dz); if (at < q + L) { const t = (at - q) / L, ux = dx / L, uz = dz / L, half = r.oneway ? r.w - 0.8 : r.w / 2 - 0.5, off = r.oneway ? 0 : (dir * r.w) / 4, x = r.p[i - 2] + dx * t - uz * off, z = r.p[i - 1] + dz * t + ux * off; if (x >= x0 && x < x1 && z >= z0 && z < z1) m.bar(x, z, -uz, ux, half, 0.4, WHT); break; } q += L; } }
}
function sloped(m: Marks, x: number, z: number, ux: number, uz: number, len: number, w: number, col: [number, number, number], y: number, dy: number) { const o = m.o, lx = x - m.ox, lz = z - m.oz, a = (ux * len) / 2, b = (uz * len) / 2, c = (-uz * w) / 2, d = (ux * w) / 2, k = o.count; o.v(lx - a - c, y - dy, lz - b - d, 0, 1, 0); o.v(lx - a + c, y - dy, lz - b + d, 0, 1, 0); o.v(lx + a + c, y + dy, lz + b + d, 0, 1, 0); o.v(lx + a - c, y + dy, lz + b - d, 0, 1, 0); for (let i = 0; i < 4; i++) o.ex.col.push(...col); o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); }

// ================================================================ 桥面
export interface DeckOut {
  deck: Mesh | null; rail: Mesh | null; marks: Mesh | null;
  /** 每段混凝土防撞墙的中心线两端（世界坐标 xyz）、半厚和高度。 */
  barriers: Float32Array;
}
/** 一片区域里的所有桥、匝道和天桥，常驻显示 */
export function deckMesh(city: City, ids: number[], ox: number, oz: number): DeckOut {
  const barriers: number[] = [];
  const o = new Out(['uv'], ['surf']), rail = new Out(['uv']), m = new Marks(city, ox, oz, true), done = new Set<number>();
  const quad = (p: number[][], n: [number, number, number], uv: number[], surf: number) => { const k = o.count; p.forEach((q, i) => { o.v(q[0] - ox, q[1], q[2] - oz, ...n); o.ex.uv.push(uv[i * 2], uv[i * 2 + 1]); o.ex.surf.push(surf); }); const e = p[1].map((v, i) => v - p[0][i]), f = p[2].map((v, i) => v - p[0][i]), cr = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2]; if (cr >= 0) o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); else o.idx.push(k, k + 2, k + 1, k, k + 3, k + 2); }; // 按法线校正正反面
  for (const id of ids) {
    const d = city.decks[id], r = city.roads[d.road], car = r.kind < CAR_KINDS, hw = r.w / 2 + (car ? 0.45 : 0.08), th = car ? 0.9 : r.kind === K.steps ? 0.3 : 0.45, P = r.p, Y = r.y!, cnt = d.b - d.a + 1, nx: number[] = [], nz: number[] = []; let run = 0;
    for (let i = 0; i < cnt; i++) { // 斜接法线
      const k = d.a + i, a = Math.max(d.a, k - 1), b = Math.min(d.b, k + 1); let ux = P[b * 2] - P[a * 2], uz = P[b * 2 + 1] - P[a * 2 + 1]; const l = Math.hypot(ux, uz) || 1; ux /= l; uz /= l; nx.push(-uz); nz.push(ux);
    }
    for (let i = 0; i + 1 < cnt; i++) {
      const k = d.a + i, ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3], ya = Y[k] + 0.02, yb = Y[k + 1] + 0.02, L = Math.hypot(bx - ax, bz - az); if (L < 0.02) continue;
      const A0 = [ax - nx[i] * hw, ya, az - nz[i] * hw], A1 = [ax + nx[i] * hw, ya, az + nz[i] * hw], B0 = [bx - nx[i + 1] * hw, yb, bz - nz[i + 1] * hw], B1 = [bx + nx[i + 1] * hw, yb, bz + nz[i + 1] * hw], dn = (p: number[], q: number) => [p[0], p[1] - q, p[2]], surf = car ? Surf.Road : Surf.Path, ll = (p: number[]) => [p[0] - ox, p[2] - oz];
      if (r.kind === K.steps && Math.abs(yb - ya) > 0.3) { // 台阶
        const n = Math.max(1, Math.round(Math.abs(yb - ya) / 0.16)), mix = (p: number[], q: number[], t: number) => [p[0] + (q[0] - p[0]) * t, 0, p[2] + (q[2] - p[2]) * t]; const up = yb > ya; for (let s = 0; s < n; s++) { const t0 = s / n, t1 = (s + 1) / n, y = ya + (yb - ya) * (up ? t1 : t0), yy = ya + (yb - ya) * (up ? t0 : t1), a0 = mix(A0, B0, t0), a1 = mix(A1, B1, t0), b0 = mix(A0, B0, t1), b1 = mix(A1, B1, t1); a0[1] = a1[1] = b0[1] = b1[1] = y; quad([a0, a1, b1, b0], [0, 1, 0], [...ll(a0), ...ll(a1), ...ll(b1), ...ll(b0)], Surf.Path); const e0 = up ? a0 : b1, e1 = up ? a1 : b0, ux = ((bx - ax) / L) * (up ? -1 : 1), uz = ((bz - az) / L) * (up ? -1 : 1); quad([[e0[0], yy, e0[2]], [e1[0], yy, e1[2]], [e1[0], y, e1[2]], [e0[0], y, e0[2]]].reverse(), [ux, 0, uz], [0, 0.16, r.w, 0.16, r.w, 0, 0, 0], WALL.curb); }
      } else quad([A0, A1, B1, B0], [0, 1, 0], [...ll(A0), ...ll(A1), ...ll(B1), ...ll(B0)], surf);
      const gA = city.ground(ax, az), gB = city.ground(bx, bz), low = Math.max(ya - gA, yb - gB) < 3.2; const ta = low ? ya - gA + 1 : th, tb = low ? yb - gB + 1 : th; // 低坡道两侧落地成挡土墙
      quad([dn(A0, ta), dn(B0, tb), B0, A0].reverse(), [-nx[i], 0, -nz[i]], [run, ya, run + L, yb, run + L, yb - tb, run, ya - ta], WALL.deck); quad([dn(B1, tb), dn(A1, ta), A1, B1].reverse(), [nx[i], 0, nz[i]], [run, ya, run + L, yb, run + L, yb - tb, run, ya - ta], WALL.deck);
      if (!low) quad([dn(A0, th), dn(A1, th), dn(B1, th), dn(B0, th)].reverse(), [0, -1, 0], [0, 0, 0, r.w, L, r.w, L, 0], WALL.deck);
      // 护栏：车行桥是混凝土防撞墙，天桥是栏杆
      for (const [p, q, s] of [[A0, B0, -1], [A1, B1, 1]] as const) {
        if (car) { const h = 0.85, width = .32, ix = -nx[i] * s * width, iz = -nz[i] * s * width, p1 = [p[0], p[1] + h, p[2]], q1 = [q[0], q[1] + h, q[2]], pi = [p[0] + ix, p[1], p[2] + iz], qi = [q[0] + ix, q[1], q[2] + iz], pj = [pi[0], p1[1], pi[2]], qj = [qi[0], q1[1], qi[2]]; if (Math.max(ya - gA, yb - gB) < 0.9) continue; const f = (a: number[][], n: [number, number, number], uv: number[]) => quad(s > 0 ? a : a.slice().reverse(), n, uv, WALL.deck), mix = (a: number[], b: number[], t: number) => a.map((v, e) => v + (b[e] - v) * t), N = Math.max(1, Math.round(L / 2.5));
          // 匝道汇入处不能砌墙：逐小段看外侧是不是别的路面，连续的段合成一块
          const open = (t: number) => {
            const c = mix(p,q,t);
            return city.merges(c[0]+nx[i]*s*.7,c[2]+nz[i]*s*.7,c[1],r.id);
          };
          let a = -1;
          for (let e=0; e<=N; e++) {
            const wall = e<N && !open((e+.5)/N);
            if (wall && a<0) a = e;
            if (wall || a<0) continue;
            const t0=a/N, t1=e/N, u0=run+L*t0, u1=run+L*t1;
            const P0=mix(p,q,t0), Q0=mix(p,q,t1), P1=mix(p1,q1,t0), Q1=mix(p1,q1,t1);
            const I0=mix(pi,qi,t0), J0=mix(pi,qi,t1), I1=mix(pj,qj,t0), J1=mix(pj,qj,t1);
            a = -1;
            // 模型和碰撞共用同一段墙，匝道开口处两者都留空。
            barriers.push(P0[0]+ix/2,P0[1],P0[2]+iz/2,Q0[0]+ix/2,Q0[1],Q0[2]+iz/2,width/2,h);
            f([I0,I1,J1,J0], [-nx[i]*s,0,-nz[i]*s], [u0,0,u0,h,u1,h,u1,0]);
            f([P0,Q0,Q1,P1], [nx[i]*s,0,nz[i]*s], [u0,0,u1,0,u1,h,u0,h]);
            f([I1,P1,Q1,J1], [0,1,0], [u0,0,u0,width,u1,width,u1,0]);
          }
        }
        else if (Math.max(ya - gA, yb - gB) > 0.5) { const v = rail.count, h = 1.1; for (const [t, y, u, w] of [[p, 0, run, 0], [q, 0, run + L, 0], [q, h, run + L, 1], [p, h, run, 1]] as [number[], number, number, number][]) { rail.v(t[0] - ox, t[1] + y, t[2] - oz, nx[i] * s, 0, nz[i] * s); rail.ex.uv.push(u, w); } rail.idx.push(v, v + 1, v + 2, v, v + 2, v + 3); }
      }
      // 桥墩
      const span = car ? 24 : 16; for (let q = Math.ceil(run / span); q * span < run + L; q++) { const t = (q * span - run) / L, x = ax + (bx - ax) * t, z = az + (bz - az) * t, top = ya + (yb - ya) * t - th, g = city.ground(x, z); if (top - g < 2.6 || r.kind === K.steps) continue; const nr = city.nearestRoad(x, z, 9, (e) => e.kind < CAR_KINDS && !e.raised); if (nr && nr.d < nr.r.w / 2 + 0.6) continue; pillar(quad, x, z, g - 1.5, top, car ? Math.min(2.2, r.w * 0.22) : 0.7, car ? 1.5 : 0.7, Math.atan2(nx[i], nz[i])); }
      run += L;
    }
    if (car && !done.has(d.road)) { done.add(d.road); roadMarks(city, m, r, -1e9, -1e9, 1e9, 1e9, true); }
  }
  return { deck: o.build(), rail: rail.build(), marks: m.o.build(), barriers: Float32Array.from(barriers) };
}
function pillar(quad: (p: number[][], n: [number, number, number], uv: number[], s: number) => void, x: number, z: number, y0: number, y1: number, a: number, b: number, rot: number) { const c = Math.cos(rot), s = Math.sin(rot), N = 8; for (let i = 0; i < N; i++) { const q0 = (i / N) * Math.PI * 2, q1 = ((i + 1) / N) * Math.PI * 2, P = (q: number): [number, number] => { const u = (Math.cos(q) * b) / 1.6, v = (Math.sin(q) * a) / 1.6; return [x + u * c + v * s, z - u * s + v * c]; }, A = P(q0), B = P(q1), m = (q0 + q1) / 2, nx = Math.cos(m) * c + Math.sin(m) * s, nz = -Math.cos(m) * s + Math.sin(m) * c; quad([[A[0], y0, A[1]], [A[0], y1, A[1]], [B[0], y1, B[1]], [B[0], y0, B[1]]], [nx, 0, nz], [i * 0.5, y0, i * 0.5, y1, i * 0.5 + 0.5, y1, i * 0.5 + 0.5, y0], WALL.deck); } }

// ================================================================ 瓦片
export function buildTile(city: City, t: number, d = city.tiles.subarray(city.tileIdx[t],city.tileIdx[t+1])): TileOut {
  const T = city.tile, ti = t % city.nx, tj = Math.floor(t / city.nx), ox = city.bounds[0] + ti * T, oz = city.bounds[1] + tj * T, rnd = makeRng(t * 31 + 7);
  const n0 = (tj * T) / city.cell, m0 = (ti * T) / city.cell, cn = T / city.cell; let flat = true; const h00 = city.terrain[n0 * city.gw + m0]; for (let j = 0; j <= cn && flat; j++) for (let i = 0; i <= cn; i++) if (Math.abs(city.terrain[(n0 + j) * city.gw + m0 + i] - h00) > 1) { flat = false; break; }
  const raster = new Uint8Array(BRES * BRES).fill(Surf.Base), g = new Out(['uv'], ['surf']), w = new Out([]), under = new Out(['uv'], ['surf']); const polyN = d[0], hl = d[1]; let p = 2, q = p + hl; const nrm: [number, number, number] = [0, 1, 0];
  const wall = (ax: number, az: number, bx: number, bz: number, lo: number, hi: number, surf: number, sea: boolean) => { // 从水面或路面一侧看过去的立面，沿地形网格加密
    const L = Math.hypot(bx - ax, bz - az); if (L < 0.02) return; const n = flat ? 1 : Math.max(1, Math.ceil(L / 6)), nx = -(bz - az) / L, nz = (bx - ax) / L; for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n, x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1, y0 = city.ground(x0 + ox, z0 + oz), y1 = city.ground(x1 + ox, z1 + oz), k = g.count; g.v(x0, sea ? -1.5 : y0 + lo, z0, nx, 0, nz); g.v(x1, sea ? -1.5 : y1 + lo, z1, nx, 0, nz); g.v(x1, y1 + hi, z1, nx, 0, nz); g.v(x0, y0 + hi, z0, nx, 0, nz); const a = (surf === WALL.bank ? L * t0 : L * t0), b = L * t1; g.ex.uv.push(a, sea ? -1.5 : y0 + lo, b, sea ? -1.5 : y1 + lo, b, y1 + hi, a, y0 + hi); g.ex.surf.push(surf, surf, surf, surf); g.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); }
  };
  for (let i = 0; i < polyN; i++) {
    const c = d[p++] as Surf, rn = d[p++], rings: number[][] = []; for (let r = 0; r < rn; r++) { const m = d[p++], a: number[] = new Array(m * 2); for (let k = 0; k < m * 2; k++) a[k] = d[q++] / 80; rings.push(a); }
    fill(rings, (k) => { raster[k] = c; }); const water = c === Surf.Water, sea = c === Surf.Sea;
    if (!sea) { let tris: number[][] = []; try { tris = triangulate(rings); } catch { /* 退化多边形直接跳过，底层地面会补上 */ }
      const lift = c === Surf.Road ? 0 : c === Surf.Pool ? 0.02 : CURB; for (const tr of tris) drape(city, ox, oz, flat, tr, (v) => { if (water) { const k = w.count; for (let e = 0; e < v.length; e += 2) w.v(v[e], city.ground(v[e] + ox, v[e + 1] + oz) - WATER_DROP, v[e + 1], 0, 1, 0); for (let e = 2; e < v.length / 2; e++) w.tri(k, k + e - 1, k + e); return; } const k = g.count; for (let e = 0; e < v.length; e += 2) { if (!flat) city.normal(v[e] + ox, v[e + 1] + oz, nrm); g.v(v[e], city.ground(v[e] + ox, v[e + 1] + oz) + lift, v[e + 1], ...nrm); g.ex.uv.push(v[e], v[e + 1]); g.ex.surf.push(c); } for (let e = 2; e < v.length / 2; e++) g.tri(k, k + e - 1, k + e); }); }
    if (c === Surf.Road || water || sea || c === Surf.Pool) rings.forEach((r, h) => edges(r, h > 0, (ax, az, bx, bz) => { const e = 0.02; if ((ax < e && bx < e) || (az < e && bz < e) || (ax > T - e && bx > T - e) || (az > T - e && bz > T - e)) return; if (c === Surf.Road) wall(bx, bz, ax, az, 0, CURB, WALL.curb, false); else if (c === Surf.Pool) wall(bx, bz, ax, az, 0.02, CURB, WALL.curb, false); else wall(bx, bz, ax, az, -WATER_DROP - 1.5, CURB, WALL.bank, sea); }));
  }
  // 垫底的一层：盖住相邻多边形之间肉眼可见的发丝缝
  for (let j = 0; j < cn; j++) for (let i = 0; i < cn; i++) { const C = city.cell; let ok = true, sum = 0; for (let b = 0; b < C && ok; b += 5) for (let a = 0; a < C; a += 5) { const s = raster[(j * C + b) * BRES + i * C + a]; if (s === Surf.Sea || s === Surf.Water) { ok = false; break; } sum = s; } if (!ok) continue; const k = under.count; for (const [a, b] of [[0, 0], [0, 1], [1, 1], [1, 0]]) { const x = (i + a) * C, z = (j + b) * C; under.v(x, city.ground(x + ox, z + oz) - 0.12, z, 0, 1, 0); under.ex.uv.push(x, z); under.ex.surf.push(sum === Surf.Road ? Surf.Base : sum); } under.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); }

  // 标线与斑马线
  const m = new Marks(city, ox, oz, flat), x1 = ox + T, z1 = oz + T, S = (x: number, z: number): Surf => { const i = Math.floor(x - ox), j = Math.floor(z - oz); return i < 0 || j < 0 || i >= BRES || j >= BRES ? Surf.Base : raster[j * BRES + i]; }, roads = [...city.roadsIn(ox, oz, x1, z1)].map((i) => city.roads[i]), In = (x: number, z: number) => x >= ox && z >= oz && x < x1 && z < z1;
  const trees: number[] = [], P: Record<PropKind, number[]> = { lamp: [], bench: [], bin: [], parked: [], bikes: [], light: [], ac: [], planter: [], stop: [] };
  const free = (x: number, z: number, r = 1) => !city.insideBuilding(x, z, r), y = (x: number, z: number) => city.ground(x, z) + CURB, tree = (x: number, z: number, s: number, k: number) => trees.push(x - ox, y(x, z), z - oz, s, rnd() * 6.28, k);
  // 路面栅格有时与楼角相交。检测车头和车尾，车身放不下的车位不生成模型和碰撞盒。
  const park = (x:number,z:number,lift:number,yaw:number,type:number) => {
    const kind = parkedType(type), [hl,hw,tall] = CAR_SIZE[kind], ux = Math.sin(yaw), uz = Math.cos(yaw);
    // 车位所在的整片路面共用一个抬高量，防止靠路沿的车轮误采到人行道或上层桥面。
    const pose = parkedPose(ux,uz,kind === 'van' ? VAN_AXLES : CAR_AXLES,
      (dx,dz) => city.ground(x+dx,z+dz) + lift);
    if (!pose) return;
    const { y:height, pitch, bank } = pose;
    for (let i = -1; i <= 1; i++) {
      const q = {x:x+ux*i*(hl-hw), z:z+uz*i*(hl-hw)};
      if (city.resolve(q,height,hw+.08,tall)) return;
    }
    P.parked.push(x-ox,height,z-oz,yaw,type,pitch,bank);
  };
  for (const r of roads) {
    if (r.crossing) { let s = 0; for (let i = 2; i < r.p.length; i += 2) { const ax = r.p[i - 2], az = r.p[i - 1], dx = r.p[i] - ax, dz = r.p[i + 1] - az, L = Math.hypot(dx, dz); for (let a = Math.ceil(s / 0.95) * 0.95 - s; a < L; a += 0.95) { const x = ax + (dx * a) / L, z = az + (dz * a) / L; if (In(x, z) && S(x, z) === Surf.Road) m.bar(x, z, dx / L, dz / L, 0.48, 3.8, WHT); } s += L; } continue; }
    if (r.kind >= CAR_KINDS) { // 步道边的长椅与庭院灯
      if (r.kind === K.steps || r.len < 40) continue; walk(r, 27, 9, (x, z, ux, uz, i) => { const s = i % 2 ? 1 : -1, px = x - uz * s * (r.w / 2 + 0.7), pz = z + ux * s * (r.w / 2 + 0.7), q = S(px, pz); if (!In(px, pz) || (q !== Surf.Grass && q !== Surf.Wood)) return; if (i % 3 === 0) P.bench.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 0); else P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 1); }); continue;
    }
    if (r.kind !== K.service) roadMarks(city, m, r, ox, oz, x1, z1, false);
    const big = r.kind <= 4, cuts = junctionCuts(city, r), side = r.w / 2, lone = (at: number, e: number) => cuts.some(([a, b]) => at > a - e && at < b + e), hill = (x: number, z: number) => !r.y || Math.abs((city.nearestRoad(x, z, 6, (e) => e === r)?.y ?? 0) - city.ground(x, z)) < 0.3; void hill;
    if (r.kind < 2 || (r.kind >= 9 && r.kind <= 13)) walk(r, 38, 16, (x, z, ux, uz, i, at) => { const e = side + 0.9, px = x - uz * e, pz = z + ux * e, q = S(px, pz); if (!In(px, pz) || lone(at, 1) || q === Surf.Road || q === Surf.Sea || q === Surf.Water || !free(px, pz, 0.4) || (r.y && Math.abs(r.y[0] - city.ground(r.p[0], r.p[1])) + Math.abs(r.y[r.y.length - 1] - city.ground(r.p[r.p.length - 2], r.p[r.p.length - 1])) > 1)) return; void i; P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz, -ux), 0); });
    const lights = () => { for (const [a, b, main] of cuts) for (const [at, dir] of [[a - 0.6, 1], [b + 0.6, -1]] as const) { if (!main || at < 2 || at > r.len - 2 || (r.oneway && dir < 0)) continue; let s = 0; for (let i = 2; i < r.p.length; i += 2) { const dx = r.p[i] - r.p[i - 2], dz = r.p[i + 1] - r.p[i - 1], L = Math.hypot(dx, dz); if (at < s + L) { const t = (at - s) / L, ux = (dx / L) * dir, uz = (dz / L) * dir, e = side + 0.5, px = r.p[i - 2] + dx * t - uz * e, pz = r.p[i - 1] + dz * t + ux * e; if (In(px, pz) && S(px, pz) !== Surf.Road && free(px, pz, 0.3)) P.light.push(px - ox, y(px, pz), pz - oz, Math.atan2(-ux, -uz), Math.abs(ux) > Math.abs(uz) ? 0 : 1); break; } s += L; } } };
    if (r.kind === 1) lights();
    if (r.kind >= 2 && r.kind <= 7) {
      const kind = [1, 0, 2, 3, 1, 0][Math.floor(hash2(r.name ? r.name.length * 7 + r.name.charCodeAt(0) : r.id, 5) * 6)], gap = kind === 2 ? 8 : 9.5;
      walk(r, gap, 4, (x, z, ux, uz, i, at) => { for (const s of [-1, 1]) { const e = side + 1.35 + (r.kind > 4 ? -0.2 : 0), px = x - uz * s * e, pz = z + ux * s * e, q = S(px, pz); if (!In(px, pz) || lone(at, 3) || !(q === Surf.Walk || q === Surf.Median) || !free(px, pz, 1.6)) continue; if (hash2(r.id, i * 2 + s) < 0.12) continue; tree(px, pz, (big ? 0.95 : 0.74) + rnd() * 0.25, q === Surf.Median ? (kind === 1 ? 0 : kind) : kind); } });
      walk(r, big ? 34 : 28, 13, (x, z, ux, uz, i, at) => { for (const s of r.oneway || !big ? [i % 2 && !r.oneway ? -1 : 1] : [-1, 1]) { const e = side + 0.6, px = x - uz * s * e, pz = z + ux * s * e, q = S(px, pz); if (!In(px, pz) || lone(at, 1) || q === Surf.Road || q === Surf.Sea || q === Surf.Water || !free(px, pz, 0.4)) continue; P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 0); if (i % 3 === 1) P.bin.push(px + ux * 1.4 - ox, y(px, pz), pz + uz * 1.4 - oz, Math.atan2(uz * s, -ux * s), 0); } });
      if (r.kind >= 5) walk(r, 6.4, 5, (x, z, ux, uz, i, at) => { if (r.w < 6 || lone(at, 6) || hash2(r.id, i + 900) > 0.33 || r.raised) return; const s = hash2(r.id, i + 77) < 0.5 || r.oneway ? 1 : -1, e = side - 1.05, px = x - uz * s * e, pz = z + ux * s * e; if (In(px, pz) && S(px, pz) === Surf.Road) park(px,pz,0,Math.atan2(ux*s,uz*s),Math.floor(hash2(i,r.id)*1000)); });
      if (r.kind >= 2 && r.kind <= 4 && r.len > 160) { const at = r.len * 0.5; let s = 0; for (let i = 2; i < r.p.length; i += 2) { const dx = r.p[i] - r.p[i - 2], dz = r.p[i + 1] - r.p[i - 1], L = Math.hypot(dx, dz); if (at < s + L) { const t = (at - s) / L, ux = dx / L, uz = dz / L, e = side + 2.1, px = r.p[i - 2] + dx * t - uz * e, pz = r.p[i - 1] + dz * t + ux * e; if (In(px, pz) && S(px, pz) === Surf.Walk && free(px, pz, 2.5) && !r.raised) P.stop.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz, -ux), 0); break; } s += L; } }
      if (r.kind <= 4) lights();
    }
  }
  for (const row of city.treeRows) { for (let i = 2; i < row.length; i += 2) { const dx = row[i] - row[i - 2], dz = row[i + 1] - row[i - 1], L = Math.hypot(dx, dz); for (let a = 3; a < L; a += 7) { const x = row[i - 2] + (dx * a) / L, z = row[i - 1] + (dz * a) / L; if (In(x, z) && S(x, z) !== Surf.Road && !city.wet(x, z)) tree(x, z, 0.8 + rnd() * 0.3, 0); } } }
  // 绿地、山林和小区里的树
  // 不同画质共用同一份树木位置和碰撞数据。远近细节由主镜头决定。
  const st = 7.2; for (let j = 0; j < T / st; j++) for (let i = 0; i < T / st; i++) {
    const x = ox + (i + 0.15 + rnd() * 0.7) * st, z = oz + (j + 0.15 + rnd() * 0.7) * st, a = rnd(), e = rnd(); if (!In(x, z)) continue; const s = S(x, z), pr = s === Surf.Wood ? 0.92 : s === Surf.Grass ? 0.2 : s === Surf.Residential ? 0.2 : s === Surf.Farm ? 0.5 : s === Surf.Median ? 0.16 : s === Surf.Industrial ? 0.05 : s === Surf.Base ? 0.055 : 0; if (a > pr) continue;
    if (S(x + 1.6, z) === Surf.Road || S(x - 1.6, z) === Surf.Road || S(x, z + 1.6) === Surf.Road || S(x, z - 1.6) === Surf.Road || !free(x, z, 2)) continue; const wood = s === Surf.Wood; tree(x, z, wood ? 0.95 + e * 0.6 : s === Surf.Farm ? 0.5 + e * 0.2 : 0.7 + e * 0.5, wood ? (e < 0.72 ? 0 : 1) : s === Surf.Farm ? 0 : [0, 1, 2, 3, 0][Math.floor(e * 4.99)]);
  }
  // 隔离带与草地边的簕杜鹃花丛
  for (let k = 0; k < 420; k++) { const x = ox + rnd() * T, z = oz + rnd() * T, s = S(x, z); if (s === Surf.Median ? rnd() < 0.95 : s === Surf.Grass && rnd() < 0.22) if (S(x + 0.9, z) !== Surf.Road && S(x - 0.9, z) !== Surf.Road && S(x, z + 0.9) !== Surf.Road && S(x, z - 0.9) !== Surf.Road && free(x, z, 1)) tree(x, z, 0.75 + rnd() * 0.5, rnd() < 0.6 ? 4 : 5); }
  // 停车场与地铁口的单车
  for (let j = 4; j < BRES - 4; j += 3) for (let i = 4; i < BRES - 4; i += 6) if (raster[j * BRES + i] === Surf.Parking && raster[(j + 2) * BRES + i] === Surf.Parking && raster[j * BRES + i + 3] === Surf.Parking && raster[j * BRES + i - 3] === Surf.Parking && hash2(i + t, j) < 0.42 && j % 9 !== 1) { const x = ox + i, z = oz + j; park(x,z,CURB,Math.PI/2,Math.floor(hash2(j,i+t)*1000)); }
  for (const s of city.stations) for (const [ex, ez] of s.ent) { if (!In(ex, ez)) continue; for (let k = 0; k < 14; k++) { const a = (k / 14) * 6.28, x = ex + Math.cos(a) * 8, z = ez + Math.sin(a) * 8; if (S(x, z) !== Surf.Road && !city.wet(x, z) && free(x, z, 1) && rnd() < 0.6) P.bikes.push(x - ox, y(x, z), z - oz, a + 1.57, Math.floor(rnd() * 3)); } }

  // 先决定所有随机落点再清理，移走候车区的灯杆或垃圾桶不会改变后续街景的随机序列。
  const platforms: { x:number; z:number; r:number }[] = [];
  for (const s of city.stations) for (const [x,z] of s.ent) {
    if (x >= ox-8 && x < x1+8 && z >= oz-8 && z < z1+8) platforms.push({ x:x-ox, z:z-oz, r:4.75 });
  }
  const keepClear = (values: number[], step: number, pad: number, station = false) => {
    let n = 0;
    for (let i=0; i<values.length; i+=step) {
      const x = values[i], z = values[i+2];
      if (platforms.some(p => (x-p.x)**2 + (z-p.z)**2 < (p.r+pad)**2)) continue;
      if (station) platforms.push({ x,z,r:3.2 });
      if (n !== i) values.copyWithin(n,i,i+step);
      n += step;
    }
    values.length = n;
  };
  keepClear(P.stop,5,3,true);
  if (platforms.length) {
    keepClear(trees,6,.5);
    for (const key of ['lamp','bench','bin','bikes','planter'] as const) keepClear(P[key],5,.6);
    keepClear(P.parked,PARKED_STRIDE,2.3);
  }

  const relief = facadeOut(), bits = new Out([], ['col']), signs: number[] = [], posts: number[] = [];
  const nearby = city.buildingsIn(ox-9,oz-9,x1+9,z1+9), roofs = nearby.filter(b => b.canopy);
  dressBuildings(city,nearby.filter(b => In(b.cx,b.cz)),ox,oz,raster,relief,bits,signs,P.ac);
  // 长廊可能跨越多个地块，立柱的模型和碰撞随脚下地块一起出现。
  trimTrees(city,trees,roofs,ox,oz);
  fitLights(city,P.lamp,ox,oz,false);
  fitLights(city,P.light,ox,oz,true);
  if (roofs.length) {
    const available = (x:number,z:number) => In(x,z) &&
      !platforms.some(p => (x-ox-p.x)**2 + (z-oz-p.z)**2 < p.r**2);
    for (const b of roofs) canopyPosts(city,b,ox,oz,available,S,bits,posts);
    platforms.length = 0;
    for (let i=0; i<posts.length; i+=4) platforms.push({ x:posts[i],z:posts[i+2],r:.3 });
    if (platforms.length) {
      for (const key of ['lamp','bench','bin','bikes','planter'] as const) keepClear(P[key],5,.8);
      keepClear(P.parked,PARKED_STRIDE,2.45);
    }
  }
  const F = (a: number[]) => Float32Array.from(a); return { t, posts:posts.length ? F(posts) : undefined, ground: g.build(), under: under.build(), water: w.build(), marks: m.o.build(), relief: relief.build(), bits: bits.build(), rail: null, raster, trees: F(trees), props: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, F(v)])) as TileOut['props'], signs: F(signs) };
}
/** 沿路每隔 step 米回调一次 */
function walk(r: Road, step: number, from: number, f: (x: number, z: number, ux: number, uz: number, i: number, at: number) => void) { let s = 0, i = 0, at = from; for (let k = 2; k < r.p.length; k += 2) { const ax = r.p[k - 2], az = r.p[k - 1], dx = r.p[k] - ax, dz = r.p[k + 1] - az, L = Math.hypot(dx, dz); while (at < s + L && at < r.len - from * 0.5) { const t = (at - s) / L; f(ax + dx * t, az + dz * t, dx / L, dz / L, i++, at); at += step; } s += L; } }
