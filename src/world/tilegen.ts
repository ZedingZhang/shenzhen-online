// 瓦片几何生成：在工作线程里把矢量地图变成顶点数组。坐标都相对瓦片（或区块）左上角。
import { CAR_AXLES, VAN_AXLES, CAR_SIZE, PARKED_STRIDE, parkedType, parkedPose } from './vehicleSize';
import { ShapeUtils, Vector2 } from 'three';
import { BRES, BuildingPart, Canopy, CAR_KINDS, CURB, City, K, Style, Surf, WATER_DROP, ZEBRA, inRing, type Building, type Deck, type Road } from './city';
import { deckHeight, deckPlane, laneCount, laneEdges, lineOffset, type DeckSeg, type Point } from './roadShape';
import { blocksTraffic, divider, lowBridgeCuts, neighbors, overlaps, visible, type Interval } from './roadOverlap';
import { clipDeck, cut, railCuts, walkCuts } from './walkways';
import { clamp, hash2, makeRng } from '../util/math';

/** 地面材质里额外的面：路缘石、石砌护岸、混凝土桥体 */
export const WALL = { curb: 30, bank: 31, deck: 32 } as const;
/** 路面旧化层的类别，与 roadWear.ts 的着色器一致 */
export const WEAR = { street: 0, deck: 1, lane: 2, tactile: 3 } as const;
export const ROOF = 20; // 立面材质里表示屋顶的样式号
export interface Mesh { pos: Float32Array; nor: Int8Array; idx: Uint16Array | Uint32Array; [k: string]: Float32Array | Int8Array | Uint16Array | Uint32Array | Uint8Array }
export interface TileOut { /** 雨棚立柱，局部 x、底高、局部 z、高度 */ posts?: Float32Array; t: number; ground: Mesh | null; under: Mesh | null; water: Mesh | null; marks: Mesh | null; /** 路面旧化层 */ wear: Mesh | null; relief: Mesh | null; bits: Mesh | null; rail: Mesh | null; raster: Uint8Array; /** x,y,z,缩放,朝向,树种 */ trees: Float32Array; /** x,y,z,朝向,变体；parked 另附俯仰和横滚 */ props: Record<PropKind, Float32Array>; /** x,y,z,nx,nz,宽,高,招牌号 */ signs: Float32Array }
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
  const g0 = (ox - city.bounds[0]) / C, g1 = (oz - city.bounds[1]) / C, H = (i: number, j: number) => city.terrain[clamp(j + g1, 0, city.gh - 1) * city.gw + clamp(i + g0, 0, city.gw - 1)]; const h0 = H(i0, j0); let same = true; for (let j = j0; j <= j1 + 1 && same; j++) for (let i = i0; i <= i1 + 1; i++) if (H(i, j) !== h0) { same = false; break; } if (same) { emit(t); return; }
  for (let j = j0; j <= j1; j++) {
    const row = cut(cut(t, 0, 1, -j * C), 0, -1, (j + 1) * C); if (row.length < 6) continue;
    for (let i = i0; i <= i1; i++) { const q = cut(cut(row, 1, 0, -i * C), -1, 0, (i + 1) * C); if (q.length < 6) continue; const k = i * C - j * C; for (const s of [1, -1]) { const d = cut(q, s, -s, -s * k); if (d.length >= 6) emit(d); } }
  }
}
/** 坡脚可能从地形三角面中间穿出。沿两平面的交线分开，桥面与标线都只取上表面。 */
function followGrade(city: City,ox: number,oz: number,d: DeckSeg,p: number[],emit: (q: number[])=>void) {
  const floor = d.floor;
  if (!floor) { emit(p); return; }
  if (d.grounded) { drape(city,ox,oz,false,p,emit); return; }
  // 每个地形三角形先按地面裁开，再在坡脚按最大抬升量裁开。轮胎所在的高度与网格严格一致。
  const split = (q: number[], rise?: (x:number,z:number)=>number) => {
    const delta = (x: number,z: number) => {
      const y = floor(x+ox,z+oz);
      return (deckPlane(d,x+ox,z+oz) ?? y)-y-(rise ? rise(x+ox,z+oz) : 0);
    };
    const high: number[] = [], low: number[] = [];
    let j = q.length-2, start = delta(q[j],q[j+1]);
    for (let i=0; i<q.length; i+=2) {
      const end = delta(q[i],q[i+1]);
      if ((start>0)!==(end>0)) {
        const t = start/(start-end);
        const x = q[j]+t*(q[i]-q[j]), z = q[j+1]+t*(q[i+1]-q[j+1]);
        high.push(x,z);
        low.push(x,z);
      }
      (end>0 ? high : low).push(q[i],q[i+1]);
      start = end;
      j = i;
    }
    if (high.length>=6) {
      if (!rise && d.rise) split(high,d.rise);
      else emit(high);
    }
    if (low.length>=6) emit(low);
  };
  drape(city,ox,oz,false,p,q=>split(q));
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
    if (b.part!==BuildingPart.Support) roofAt(o, b, y1, ox, oz, b.min > 3 ? y0 : undefined);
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
/** 城中村窗上的雨篷：蓝色和绿色彩钢、褪色的铁皮、灰色阳光板 */
const AWNING: [number, number, number][] = [[62,96,132],[70,112,92],[128,92,72],[150,154,154]];

/** 高层住宅屋顶的装饰构架：立柱托起一圈横梁，从街上能透过它看见天空。 */
function roofFrame(b: Building, y: number, ox: number, oz: number, bits: Out) {
  const h = 3.4+b.seed*2.2;
  edges(b.rings[0],false,(ax,az,bx,bz,nx,nz,L) => {
    if (L<4.5) return;
    const ux = (bx-ax)/L, uz = (bz-az)/L, yaw = Math.atan2(nx,nz), n = Math.max(1,Math.round((L-.6)/4.6));
    for (let i=0; i<=n; i++) {
      const s = .3+(L-.6)*i/n;
      box(bits,ax+ux*s-nx*.3-ox,az+uz*s-nz*.3-oz,y,y+h,.34,.34,yaw,WHITE,false);
    }
    const x = (ax+bx)/2-ox, z = (az+bz)/2-oz;
    box(bits,x-nx*.3,z-nz*.3,y+h,y+h+.5,L,.55,yaw,WHITE);
    box(bits,x-nx*.3,z-nz*.3,y+h*.56,y+h*.56+.18,L-.6,.16,yaw,WHITE);
  });
}

/** 桥下净空足够时保留原路灯，否则改用 3.82 米庭院灯。模型与碰撞读取同一份数据。 */
function fitLights(city: City, lights: number[], ox: number, oz: number, signal: boolean) {
  let n = 0;
  for (let i=0; i<lights.length; i+=5) {
    const x=ox+lights[i], y=lights[i+1], z=oz+lights[i+2], yaw=lights[i+3];
    if (signal) {
      // 优先降低信号灯横臂，桥下路口仍可看到相位。灯箱底部给公交车留出净空。
      const blocked = (base: number) => city.ceilingAt(x,z,y)<base+6.2 || city.intersectsDeck(x,base,z,.14,6.2) ||
        city.intersectsDeck(x+2.25*Math.cos(yaw),base+5.3,z-2.25*Math.sin(yaw),2.35,1.15);
      if (blocked(y)) {
        if (blocked(y-1.6)) continue;
        lights[i+1] = y-1.6;
      }
    } else {
      const ceiling = city.ceilingAt(x,z,y);
      if (ceiling<y+3.82 || city.intersectsDeck(x,y,z,.26,3.82)) continue;
      if (!lights[i+4] && (ceiling<y+9.2 || city.intersectsDeck(x,y,z,.14,9.2) ||
          city.intersectsDeck(x+1.35*Math.sin(yaw),y+9,z+1.35*Math.cos(yaw),1.42,.46))) lights[i+4] = 1;
    }
    if (blocksTraffic(city,x,lights[i+1],z,signal ? 6.2 : lights[i+4] ? 3.6 : 9.2,.14)) continue;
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
    if (city.intersectsDeck(x,y,z,scale*(widths[kind] ?? 1.2),scale*(heights[kind] ?? 1.4))) continue;
    if (blocksTraffic(city,x,y,z,scale*(kind<4 ? 4.5 : 1.4),scale*([.22,.45,.245,.17][kind] ?? .5))) continue;
    if (kind < 4) for (const b of roofs) {
      const r = scale*widths[kind], [x0,z0,x1,z1] = b.box;
      if (x<x0-r || x>x1+r || z<z0-r || z>z1+r) continue;
      const bottom = b.canopy ? b.canopy.top(x,z)-.6 : b.base+b.min;
      if (y+scale*heights[kind]<bottom) continue;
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
      const wash = b.part===BuildingPart.CarWash, inset = wash ? .23 : .5;
      const x = ax+(bx-ax)*t-nx*inset, z = az+(bz-az)*t-nz*inset;
      if (!inRing(ring,x,z) || used.some(([a,c]) => (a-x)**2+(c-z)**2 < 1.35**2)) continue;
      used.push([x,z]);
      if (!inside(x,z)) continue;
      const s = surface(x,z);
      // 洗车棚本身就位于车道内，立柱贴外缘布置，留足车辆通行宽度。
      if (city.hasDeck(x,z) || (s===Surf.Road && (!wash || city.nearestRoad(x,z,1.5)))) continue;
      const ground = city.ground(x,z), top = b.canopy!.top(x,z)-Canopy.thickness;
      if (blocksTraffic(city,x,ground,z,top-ground,.22)) continue;
      const base = s===Surf.Sea ? -1.5 : s === Surf.Water ? ground-WATER_DROP-1.2 : ground;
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
    // 跨街底座上面还压着楼，只挂店招
    const under = b.part===BuildingPart.Support;
    if (b.part===BuildingPart.Platform || b.style === Style.Canopy || b.style === Style.Tank) continue;
    const rnd = makeRng(b.id * 7 + 3), y1 = b.base + b.h, res = b.style === Style.Tower || b.style === Style.Slab || b.style === Style.Village;
    // 女儿墙：沿屋顶边内外两面
    if (b.style !== Style.Temple && !under) b.rings.forEach((r, h) => edges(r, h > 0, (ax, az, bx, bz, nx, nz, L) => {
      if (L < 0.6) return; const ph = b.style === Style.Glass && b.h > 70 ? 3.6 : b.h > 60 ? 1.6 : 1.1; const q = (x: number, z: number, k: number): [number, number] => [x - ox - nx * k, z - oz - nz * k], a = q(ax, az, 0), c = q(bx, bz, 0), a2 = q(ax, az, 0.25), c2 = q(bx, bz, 0.25);
      wallQuad(relief, a[0], a[1], c[0], c[1], y1, y1 + ph, nx, nz, L, b.h, [b.style, b.seed, b.h, L]); const k = bits.count; for (const [p, y, n] of [[a, y1 + ph, 1], [c, y1 + ph, 1], [c2, y1 + ph, 1], [a2, y1 + ph, 1], [c2, y1, 0], [a2, y1, 0], [a2, y1 + ph, 0], [c2, y1 + ph, 0]] as [number[], number, number][]) { bits.v(p[0], y, p[1], n ? 0 : -nx, n, n ? 0 : -nz); bits.ex.col.push(...WHITE); } bits.idx.push(k, k + 1, k + 2, k, k + 2, k + 3, k + 4, k + 5, k + 6, k + 4, k + 6, k + 7);
    }));
    // 屋顶机房与水箱
    if (b.area > 60 && b.min < 3 && !under) { const n = Math.min(6, 1 + Math.floor(b.area / 500)); for (let i = 0; i < n * 3 && i < 12; i++) { const x = b.box[0] + rnd() * (b.box[2] - b.box[0]), z = b.box[1] + rnd() * (b.box[3] - b.box[1]), w = 2 + rnd() * 4, d = 2 + rnd() * 3.4; if (![[-w, -d], [w, -d], [w, d], [-w, d]].every(([p, q]) => inRing(b.rings[0], x + p * 0.7, z + q * 0.7))) continue; box(bits, x - ox, z - oz, y1, y1 + 1.4 + rnd() * (b.h > 50 ? 4 : 2.2), w, d, 0, rnd() < 0.3 && b.style === Style.Village ? [70, 110, 150] : GREY); } }
    if (b.style === Style.Tower && !under && b.h > 42 && b.area > 140 && b.seed*7%1 < .68) roofFrame(b,y1,ox,oz,bits);
    if (b.min > 3) continue;
    b.rings.forEach((r, h) => { if (h) return; edges(r, false, (ax, az, bx, bz, nx, nz, L) => {
      const ux = (bx - ax) / L, uz = (bz - az) / L;
      // 住宅：等间距外挑阳台，整条拉通，立面着色器画出逐层栏板
      if (!under && (b.style === Style.Tower || b.style === Style.Slab) && L > 7 && b.h > 12) { const n = Math.max(1, Math.floor(L / 8.4)), st = L / n, w = Math.min(4.2, st * 0.5), d = 1.25, bottom = b.style === Style.Tower ? 4.6 : 3.1; for (let i = 0; i < n; i++) { const s = (i + 0.5) * st - w / 2, px = ax + ux * s - ox, pz = az + uz * s - oz, qx = px + ux * w, qz = pz + uz * w, fx = nx * d, fz = nz * d, col = 12+(Math.floor(rnd()*23))*.02, fa: [number, number, number, number] = [col, b.seed, b.h, w], fs: [number, number, number, number] = [col, b.seed, b.h, d]; const top = b.h - 0.6, ye = b.base + top;
        const x = ax + ux * (s+w/2), z = az + uz * (s+w/2);
        const y0 = Math.max(b.base+bottom,headroom(x,z,ux,uz,w/2),headroom(x+fx,z+fz,ux,uz,w/2)), v0 = y0-b.base;
        if (y0 >= ye) continue;
        wallQuad(relief, px + fx, pz + fz, qx + fx, qz + fz, y0, ye, nx, nz, w, v0, fa); wallQuad(relief, px, pz, px + fx, pz + fz, y0, ye, -ux, -uz, d, v0, fs); wallQuad(relief, qx + fx, qz + fz, qx, qz, y0, ye, ux, uz, d, v0, fs); const k = bits.count; for (const [x, z] of [[px, pz], [px + fx, pz + fz], [qx + fx, qz + fz], [qx, qz]]) { bits.v(x, ye, z, 0, 1, 0); bits.ex.col.push(...WHITE); } bits.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); for (const [x, z] of [[px, pz], [px + fx, pz + fz], [qx + fx, qz + fz], [qx, qz]]) { bits.v(x, y0, z, 0, -1, 0); bits.ex.col.push(...GREY); } bits.idx.push(k + 4, k + 6, k + 5, k + 4, k + 7, k + 6); } }
      // 城中村与老楼的外墙挂机不能伸进行人头部空间。
      const firstAC = ac.length;
      if (!under && (b.style === Style.Village || b.style === Style.Slab) && L > 3) {
        const fl = Math.min(9,Math.floor((b.h-3)/3.05)), n = Math.floor(L/3.2);
        // 一层半高的位置是门头，外机从二楼挂起
        for (let f=1; f<fl; f++) for (let i=0; i<n; i++) {
          if (rnd() > .34) continue;
          const s = (i+.5)*L/n+1.05;
          if (s > L-.5) continue;
          const x = ax+ux*s+nx*.2, z = az+uz*s+nz*.2, y = b.base+3.45+f*3.05;
          if (y-.28 >= headroom(x,z,ux,uz,.41)) ac.push(x-ox,y,z-oz,Math.atan2(nx,nz),0);
        }
      }
      // 城中村窗上的雨篷，与着色器里的窗格对齐。底层留给店招，外机仍挂在窗侧。
      if (!under && b.style === Style.Village && L > 4 && b.h > 7) {
        const n = Math.max(1,Math.floor(L/3.1+.5)), nf = Math.max(1,Math.floor(b.h/3.05+.5)), cw = L/n, ch = b.h/nf, tint = AWNING[Math.floor(rnd()*AWNING.length)];
        for (let f=1; f<Math.min(nf-1,8); f++) for (let i=0; i<n; i++) {
          if (rnd() > .2) continue;
          const s = (i+.5)*cw, x = ax+ux*s+nx*.26, z = az+uz*s+nz*.26, y = b.base+(f+.84)*ch;
          if (y >= headroom(x,z,ux,uz,cw*.3)) box(bits,x-ox,z-oz,y,y+.05,cw*.6,.52,Math.atan2(nx,nz),tint);
        }
      }
      // 临街店招
      if (L < 4 || b.h < 3.4) return; const o4 = S(ax + ux * L * 0.5 + nx * 4 - ox, az + uz * L * 0.5 + nz * 4 - oz), o9 = S(ax + ux * L * 0.5 + nx * 9 - ox, az + uz * L * 0.5 + nz * 9 - oz), st = [Surf.Walk, Surf.Road, Surf.Plaza, Surf.Path, Surf.Base, Surf.Parking, Surf.Residential]; const front = st.includes(o4) || st.includes(o9); if (!front) return;
      const p = b.style === Style.Village ? 0.94 : b.style === Style.Slab ? 0.86 : b.style === Style.Mall ? 0.8 : b.style === Style.Tower ? 0.74 : b.style === Style.Office ? 0.36 : 0; if (!p) return; const n = Math.floor(L / 5.2), w = L / Math.max(1, n);
      // 店招上方的通长挑檐，把底商和楼上住宅分开
      if (!under && b.style !== Style.Office && b.style !== Style.Mall && b.h > 7) {
        const deep = b.style === Style.Village ? .55 : 1, x = ax+ux*L/2+nx*deep/2, z = az+uz*L/2+nz*deep/2;
        const y = Math.max(b.base+3.98,headroom(x,z,ux,uz,L/2)+1.5);
        box(bits,x-ox,z-oz,y,y+.2,L-.06,deep,Math.atan2(nx,nz),b.style === Style.Village ? GREY : WHITE);
        // 檐底朝下的一面
        const k = bits.count, a = Math.atan2(nx,nz), c = Math.cos(a), q = Math.sin(a);
        for (const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]) { bits.v(x-ox+u*(L/2-.03)*c+v*deep/2*q,y,z-oz-u*(L/2-.03)*q+v*deep/2*c,0,-1,0); bits.ex.col.push(...GREY); }
        bits.idx.push(k,k+1,k+2,k,k+2,k+3);
      }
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
type Color = [number,number,number];
class Marks {
  o = new Out([], ['col']);
  protected lift = .012;
  constructor(protected city: City, protected ox: number, protected oz: number, private flat: boolean) {}
  /** 写入每个顶点除位置以外的数据，x、z 是瓦片内坐标 */
  protected vertex(_x: number,_z: number,col: Color) { this.o.ex.col.push(...col); }
  bar(x: number,z: number,ux: number,uz: number,len: number,w: number,col: Color,span?: DeckSeg) {
    const a = ux*len/2, b = uz*len/2, c = -uz*w/2, d = ux*w/2;
    const p = [x-a-c,z-b-d,x-a+c,z-b+d,x+a+c,z+b+d,x+a-c,z+b-d];
    const q = span ? clipDeck(p,span) : p;
    if (q.length>=6) this.poly(q,col,span);
  }
  /** 四边形用世界坐标表示。跨瓦片的实线各自裁到瓦片边界，不按某一端归属。 */
  poly(p: number[],col: Color,span?: DeckSeg) {
    const {city,ox,oz,o} = this;
    for (let i=0; i<p.length; i+=2) { p[i]-=ox; p[i+1]-=oz; }
    const emit = (q: number[]) => {
      if (q.length<6) return;
      const k = o.count;
      for (let i=0; i<q.length; i+=2) {
        const x = q[i]+ox, z = q[i+1]+oz;
        const y = (span && deckHeight(span,x,z)) ?? city.ground(x,z);
        o.v(q[i],y+this.lift,q[i+1],0,1,0);
        this.vertex(q[i],q[i+1],col);
      }
      for (let i=2; i<q.length/2; i++) o.tri(k,k+i-1,k+i);
    };
    if (!span) {
      const T = city.tile;
      p = cut(cut(cut(cut(p,1,0,0),-1,0,T),0,1,0),0,-1,T);
      if (p.length>=6) drape(city,ox,oz,this.flat,p,emit);
      return;
    }
    const {a,b,a0,a1,b0,b1} = span;
    if (!span.floor && a[1]===b[1] && a[1]===a0[1] && a[1]===a1[1] && b[1]===b0[1] && b[1]===b1[1]) {
      emit(p);
      return;
    }
    // 先沿中线、再沿桥面两侧的三角形对角线裁开，弯坡上的长实线不会悬起或埋入桥面。
    const split = (poly: number[],v: Point,s: number) => {
      const dx = s*(v[0]-a[0]), dz = s*(v[2]-a[2]);
      return cut(poly,-dz,dx,dz*(a[0]-ox)-dx*(a[2]-oz));
    };
    for (const side of [-1,1]) {
      const half = split(p,b,side);
      if (half.length<6) continue;
      const edge = side>0 ? b1 : b0;
      for (const s of [-1,1]) {
        const q = split(half,edge,s);
        if (q.length>=6) followGrade(city,ox,oz,span,q,emit);
      }
    }
  }
}
/** 旧化层沿用标线的裁剪和贴地方式，顶点改存沿路里程和横向偏移。 */
class Wear extends Marks {
  o = new Out(['uv','fa']);
  private frame = [0,0,1,0,0];
  private info: [number,number,number,number] = [0,0,0,0];
  constructor(city: City, ox: number, oz: number, flat: boolean) { super(city,ox,oz,flat); }
  /** 之后写入的面都按这一段路换算坐标：起点、方向、起点里程 */
  along(x: number,z: number,ux: number,uz: number,station: number,info: [number,number,number,number],lift = .014) {
    this.frame = [x-this.ox,z-this.oz,ux,uz,station];
    this.info = info;
    this.lift = lift;
  }
  protected vertex(x: number,z: number) {
    const [ax,az,ux,uz,s] = this.frame, dx = x-ax, dz = z-az;
    this.o.ex.uv.push(s+dx*ux+dz*uz,dz*ux-dx*uz);
    this.o.ex.fa.push(...this.info);
  }
}
const WHT: [number, number, number] = [232, 232, 226], YEL: [number, number, number] = [236, 178, 44];
/** 车道线：返回一条路各条线的横向位置（右为正）、是否虚线、颜色 */
export function laneLines(r: Road): [number, boolean, [number, number, number]][] {
  if (r.kind === K.service || r.kind === K.living || r.lanes < 1) return []; const o: [number, boolean, [number, number, number]][] = [], n = r.lanes, back = n > 1 ? laneCount(r, -1) : 0, lw = (r.w - 0.8) / n;
  for (let i = 1; i < n; i++) { const s = -r.w / 2 + 0.4 + i * lw; if (i === back) { if (n >= 4) o.push([s - 0.14, false, YEL], [s + 0.14, false, YEL]); else o.push([s, n === 2 && r.kind > 4, YEL]); } else o.push([s, true, WHT]); }
  // 市区干道贴着路缘画黄色禁停线，高速、快速路和匝道仍是白色边线。
  const curb = r.kind >= 2 && r.kind <= 4 ? YEL : WHT;
  if (r.kind <= 4 || r.kind >= 9) o.push([-r.w / 2 + 0.32, false, r.oneway && r.kind <= 4 ? YEL : curb], [r.w / 2 - 0.32, false, curb]); return o;
}
type Approach = { r: Road; i: number };
const junctions = new WeakMap<City,Map<number,Approach[]>>();
function carNodes(city: City) {
  let nodes = junctions.get(city);
  if (nodes) return nodes;
  nodes = new Map();
  for (const r of city.roads) if (r.kind<CAR_KINDS && r.kind!==K.service) {
    for (let j=0; j<r.n.length; j+=2) {
      const node = r.n[j+1], list = nodes.get(node) ?? [];
      list.push({r,i:r.n[j]});
      nodes.set(node,list);
    }
  }
  junctions.set(city,nodes);
  return nodes;
}

type Junction = [number,number,boolean];
const junctionCache = new WeakMap<Road,Junction[]>();
/** 按实际分支而非路名识别交叉口。平行分合流由路面相交区间决定，不截断整条主线。 */
export function junctionCuts(city: City,r: Road): Junction[] {
  const saved = junctionCache.get(r);
  if (saved) return saved;
  const nodes = carNodes(city), out: Junction[] = [];
  let station = 0, k = 0;
  for (let j=0; j<r.n.length; j+=2) {
    const i = r.n[j], list = nodes.get(r.n[j+1]);
    if (!list) continue;
    while (k<i*2) {
      station += Math.hypot(r.p[k+2]-r.p[k],r.p[k+3]-r.p[k+1]);
      k+=2;
    }
    let degree = 0, width = 0, main = false;
    for (const {r:q,i:v} of list) {
      degree += v===0 || v===q.p.length/2-1 ? 1 : 2;
      if (q===r && v===i) continue;
      if (r.oneway && q.oneway && r.side && q.side) {
        const cross = r.side[k]*q.side[2*v+1]-r.side[k+1]*q.side[2*v];
        if (Math.abs(cross)*(r.inset?.[i] ?? 1)*(q.inset?.[v] ?? 1)<.55) continue;
      }
      width = Math.max(width,q.w);
      if (q.kind<=K.unclassified) main = true;
    }
    if (degree<3 || !width) continue;
    const gap = width/2+2.5, prev = out.at(-1);
    if (prev && station-gap<prev[1]+3) {
      prev[0] = Math.min(prev[0],station-gap);
      prev[1] = Math.max(prev[1],station+gap);
      prev[2] ||= main;
    } else out.push([station-gap,station+gap,main]);
  }
  junctionCache.set(r,out);
  return out;
}

/** 导向箭头的凸多边形，坐标为前进方向米数、向右米数。总长 6 米。 */
const SHAFT = [[0,-.09],[0,.09],[3.7,.09],[3.7,-.09]], HEAD = [[3.6,-.36],[3.6,.36],[6,0]];
const TURN = [[2.1,-.02],[1.75,.09],[3.05,.74],[3.35,.62]], TIP = [[2.35,.62],[3.95,.62],[3.1,1.2]];
const LONE = [[0,-.09],[0,.09],[2.9,.09],[2.9,-.09]];
const mirror = (p: number[][]) => p.map(([a,b]) => [a,-b]);
const ARROWS = {
  ahead: [SHAFT,HEAD],
  left: [LONE,mirror(TURN),mirror(TIP)],
  right: [LONE,TURN,TIP],
  aheadLeft: [SHAFT,HEAD,mirror(TURN),mirror(TIP)],
  aheadRight: [SHAFT,HEAD,TURN,TIP],
};
type Arrow = { i: number; /** 箭尾在本段内的里程 */ s: number; dir: number; off: number; shape: number[][][] };
const arrowCache = new WeakMap<Road,Arrow[]>();
/** 停止线前每条车道一枚导向箭头。整枚箭头落在同一段折线里，不在弯折处断开。 */
export function laneArrows(city: City,r: Road): Arrow[] {
  const saved = arrowCache.get(r);
  if (saved) return saved;
  const out: Arrow[] = [];
  arrowCache.set(r,out);
  if (r.kind<1 || r.kind>K.tertiary) return out;
  const starts = [0];
  for (let i=2; i<r.p.length; i+=2) starts.push(starts.at(-1)!+Math.hypot(r.p[i]-r.p[i-2],r.p[i+1]-r.p[i-1]));
  for (const [a,b,main] of junctionCuts(city,r)) for (const dir of [1,-1]) {
    const n = laneCount(r,dir), stop = dir>0 ? a-.6 : b+.6;
    if (!main || n<2) continue;
    // 停止线前 7 米起找放得下的直段，太远就不再代表这个路口。
    for (const gap of [7,10,14,19]) {
      const tip = stop-dir*gap, tail = tip-dir*6, lo = Math.min(tip,tail), hi = Math.max(tip,tail);
      if (lo<4 || hi>r.len-4) continue;
      const i = starts.findIndex((v,j) => j+1<starts.length && v+.2<=lo && starts[j+1]-.2>=hi);
      if (i<0 || r.spans?.[i]) continue;
      for (let lane=0; lane<n; lane++) {
        const [left,right] = laneEdges(r,dir,lane);
        const shape = lane===0 ? n>2 ? ARROWS.left : ARROWS.aheadLeft : lane===n-1 ? ARROWS.aheadRight : ARROWS.ahead;
        out.push({ i,s:tail-starts[i],dir,off:(left+right)/2,shape });
      }
      break;
    }
  }
  return out;
}

/** 沿路铺旧化层。路口内各条路互相重叠，只留给不断开的路段。 */
function roadWear(city: City,wear: Wear,r: Road,x0: number,z0: number,x1: number,z1: number,deck?: Deck) {
  const p = r.p, side = r.side!, pad = r.w, cuts = junctionCuts(city,r), hw = r.w/2-.02;
  const minor = r.kind===K.service || r.kind===K.living;
  const info: [number,number,number,number] = [r.w,Math.max(1,r.lanes || Math.round(r.w/3.4)),hash2(r.id,41),deck ? WEAR.deck : minor ? WEAR.lane : WEAR.street];
  let station = 0;
  for (let i=0; i<(deck?.b ?? p.length/2-1); i++) {
    const k = i*2, ax = p[k], az = p[k+1], bx = p[k+2], bz = p[k+3], L = Math.hypot(bx-ax,bz-az), start = station;
    station += L;
    const span = r.spans?.[i];
    if (L<.05 || !!span!==!!deck || (deck && i<deck.a)) continue;
    if (Math.min(ax,bx)>x1+pad || Math.max(ax,bx)<x0-pad || Math.min(az,bz)>z1+pad || Math.max(az,bz)<z0-pad) continue;
    wear.along(ax,az,(bx-ax)/L,(bz-az)/L,start,info);
    const at = (t: number,off: number) => {
      const a = lineOffset(r,i,off)*(1-t), b = lineOffset(r,i+1,off)*t;
      return [ax+(bx-ax)*t+side[k]*a+side[k+2]*b,az+(bz-az)*t+side[k+1]*a+side[k+3]*b];
    };
    visible(cuts.map(([a,b]): Interval => [(a-start)/L,(b-start)/L]).filter(([a,b]) => b>0 && a<1),(t,u) => {
      if ((u-t)*L<.05) return;
      wear.poly([...at(t,-hw),...at(t,hw),...at(u,hw),...at(u,-hw)],WHT,span);
    });
  }
}

function roadMarks(city: City,m: Marks,r: Road,x0: number,z0: number,x1: number,z1: number,deck?: Deck) {
  const lines = laneLines(r);
  if (!lines.length && !(r.oneway && r.kind!==K.service && r.kind!==K.living)) return;
  const cuts = junctionCuts(city,r), p = r.p, side = r.side!, pad = r.w;
  let station = 0;
  for (let i=0; i<(deck?.b ?? p.length/2-1); i++) {
    const k = i*2, ax = p[k], az = p[k+1], bx = p[k+2], bz = p[k+3];
    const L = Math.hypot(bx-ax,bz-az), start = station;
    station += L;
    const span = r.spans?.[i];
    if (L<.01 || !!span!==!!deck || (deck && i<deck.a)) continue;
    if (Math.min(ax,bx)>x1+pad || Math.max(ax,bx)<x0-pad || Math.min(az,bz)>z1+pad || Math.max(az,bz)<z0-pad) continue;
    const near = neighbors(city,r,i);
    const point = (t: number,off: number): Point => {
      const a = lineOffset(r,i,off)*(1-t), b = lineOffset(r,i+1,off)*t;
      const x = ax+(bx-ax)*t+side[k]*a+side[k+2]*b;
      const z = az+(bz-az)*t+side[k+1]*a+side[k+3]*b;
      return [x,span ? deckHeight(span,x,z) ?? span.a[1] : NaN,z];
    };
    // 斜接点沿行驶方向也有偏移。路口停止线按实际里程反投到各车道，保持垂直于来车方向。
    const fraction = (s: number,off: number) => {
      if (s<=0) return 0;
      if (s>=L) return 1;
      const a = ((bx-ax)*side[k]+(bz-az)*side[k+1])*off/L;
      const b = L+((bx-ax)*side[k+2]+(bz-az)*side[k+3])*off/L;
      return b>a ? clamp((s-a)/(b-a)) : s/L;
    };
    const paint = (t: number,u: number,left: number,right: number,col: Color,stop=false) => {
      if ((u-t)*L<.001) return;
      const corner = (s: number,off: number) => point(stop ? fraction(s*L,off) : s,off);
      const a = corner(t,left), b = corner(t,right), c = corner(u,right), d = corner(u,left);
      m.poly([a[0],a[2],b[0],b[2],c[0],c[2],d[0],d[2]],col,span);
    };
    const middle = divider(city,near,r,i), steps = Math.ceil(L/3);
    const centers = middle ? Array.from({length:steps+1},(_,j)=>middle.at(j/steps)) : [];
    const gaps: Interval[] = [];
    for (const [a,b,main] of cuts) {
      if (a<station && b>start) gaps.push([a-start,b-start]);
      if (!main || r.kind===K.motorway || r.kind>K.unclassified) continue;
      // 停止线和纵向标线使用同一断面、同一道路层。
      for (const dir of [1,-1]) {
        const at = dir>0 ? a-.4 : b+.4;
        if ((dir<0 && r.oneway) || at<3 || at>r.len-3 || at+.2<=start || at-.2>=station) continue;
        const center = middle?.at(clamp((at-start)/L));
        const left = center===undefined ? laneEdges(r,dir,0)[0]+(r.oneway ? 0 : .25) : center+.25, right = r.w/2-(r.oneway ? .4 : .25);
        const width = right-left, offset = dir*(left+right)/2;
        paint(Math.max(0,(at-.2-start)/L),Math.min(1,(at+.2-start)/L),offset-width/2,offset+width/2,WHT,true);
      }
    }
    if (!deck) for (const q of laneArrows(city,r)) if (q.i===i) for (const part of q.shape) {
      const ring = part.map(([a,b]) => [q.s+q.dir*a,q.dir*(q.off+b)]);
      let area = 0;
      ring.forEach(([s,o],j) => { const [u,v] = ring[(j+1)%ring.length]; area += s*v-u*o; });
      // 与 paint 的绕序一致，正面朝上
      if (area>0) ring.reverse();
      m.poly(ring.flatMap(([s,o]) => { const v = point(s/L,o); return [v[0],v[2]]; }),WHT);
    }
    for (const [off,dash,col] of lines) {
      const blocked: Interval[] = gaps.map(([a,b])=>[fraction(a,off),fraction(b,off)]);
      const edge = Math.abs(off)>r.w/2-.45;
      overlaps(city,near,r,point(0,off),point(1,off),edge?'edge':'lane',blocked);
      if (span?.walks) walkCuts(span,point(0,off),point(1,off),blocked);
      // 落到对向一侧、或离分界线放不下一辆车的车道线不画。
      if (!edge) centers.forEach((c,j)=>{
        if (c!==undefined && off<c+1.2) blocked.push([(j-.5)/steps,(j+.5)/steps]);
      });
      visible(blocked,(lo,hi)=>{
        const draw = (a: number,b: number) => paint(a,b,off-.065,off+.065,col);
        if (!dash) { draw(lo,hi); return; }
        // 虚线只按整条道路的累计里程分段，跨折点、桥头和瓦片都不重置。
        for (let s=Math.floor((start+lo*L)/6)*6; s<start+hi*L; s+=6) {
          draw(Math.max(lo,(s-start)/L),Math.min(hi,(s+2.4-start)/L));
        }
      });
    }
    // 对向两条路各画双黄线中靠自己的一根。
    if (middle) for (let j=0; j<steps; j++) {
      let t = j/steps, u = (j+1)/steps, from = centers[j], to = centers[j+1];
      if (from===undefined && to===undefined) continue;
      if (from===undefined || to===undefined) {
        // 重叠从这一小段中间开始，二分到起点，与单侧边线相接。
        let known = from===undefined ? u : t, empty = from===undefined ? t : u, value = (from ?? to)!;
        for (let n=0; n<6; n++) {
          const half = (known+empty)/2, c = middle.at(half);
          if (c===undefined) empty = half; else { known = half; value = c; }
        }
        if (from===undefined) { t = known; from = value; } else { u = known; to = value; }
      }
      if ((u-t)*L<.01) continue;
      const a = from!+.14, b = to!+.14, blocked: Interval[] = gaps.map(([x,y])=>[(fraction(x,a)-t)/(u-t),(fraction(y,a)-t)/(u-t)]);
      const p0 = point(t,a), p1 = point(u,b);
      overlaps(city,middle.rest,r,p0,p1,'edge',blocked);
      if (span?.walks) walkCuts(span,p0,p1,blocked);
      visible(blocked,(lo,hi)=>{
        const corner = (s: number,w: number) => point(t+(u-t)*s,a+(b-a)*s+w);
        const q = [corner(lo,-.065),corner(lo,.065),corner(hi,.065),corner(hi,-.065)];
        m.poly(q.flatMap(v=>[v[0],v[2]]),YEL,span);
      });
    }
  }
}

// ================================================================ 桥面
export interface DeckOut {
  deck: Mesh | null; rail: Mesh | null; marks: Mesh | null; wear: Mesh | null;
  /** 防撞墙、扶手和桥墩的中心线两端（世界坐标 xyz）、半厚和高度。 */
  barriers: Float32Array;
}
/** 一片区域里的所有桥、匝道和天桥，常驻显示 */
export function deckMesh(city: City, ids: number[], ox: number, oz: number): DeckOut {
  const barriers: number[] = [];
  const o = new Out(['uv'], ['surf']), rail = new Out(['uv']), m = new Marks(city, ox, oz, true), wear = new Wear(city, ox, oz, true);
  const quad = (p: number[][], n: [number, number, number], uv: number[], surf: number) => { const k = o.count; p.forEach((q, i) => { o.v(q[0] - ox, q[1], q[2] - oz, ...n); o.ex.uv.push(uv[i * 2], uv[i * 2 + 1]); o.ex.surf.push(surf); }); const e = p[1].map((v, i) => v - p[0][i]), f = p[2].map((v, i) => v - p[0][i]), cr = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2]; if (cr >= 0) o.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); else o.idx.push(k, k + 2, k + 1, k, k + 3, k + 2); }; // 按法线校正正反面
  for (const id of ids) {
    const d = city.decks[id], r = city.roads[d.road], car = r.kind<CAR_KINDS;
    const th = car ? .9 : r.kind===K.steps ? .3 : .45;
    let run = 0;
    for (let k=d.a; k<d.b; k++) {
      const seg = r.spans?.[k];
      if (!seg) continue;
      const {a:A,b:B,a0:A0,a1:A1,b0:B0,b1:B1,L,hw} = seg;
      const [ax,ya,az] = A, [bx,yb,bz] = B, nx = -(bz-az)/L, nz = (bx-ax)/L;
      const dn = (p: number[], q: number) => [p[0], p[1] - q, p[2]], surf = car ? Surf.Road : Surf.Path;
      const ll = (p: number[]) => [p[0] - ox, p[2] - oz];
      const steps = r.kind===K.steps || (r.kind===K.footway && Math.abs(yb-ya)>L*.23);
      if (seg.walks) for (const {a,b,L,station} of seg.walks) {
        if (station===undefined) continue;
        const ux = (b[0]-a[0])/L, uz = (b[2]-a[2])/L;
        for (let s=Math.ceil(station/.95)*.95-station; s<L; s+=.95)
          m.bar(a[0]+ux*s,a[2]+uz*s,ux,uz,.48,ZEBRA,WHT,seg);
      }
      if (seg.joined) {
        for (const face of seg.joined.faces) for (const sign of [1,-1]) {
          const start = o.count;
          for (const v of face) {
            o.v(v[0]-ox,sign===1 ? v[1] : v[1]-th,v[2]-oz,0,sign,0);
            o.ex.surf.push(sign===1 ? surf : WALL.deck);
            o.ex.uv.push(...ll(v));
          }
          for (let i=2; i<face.length; i++) {
            if (sign===1) o.tri(start,start+i-1,start+i);
            else o.tri(start,start+i,start+i-1);
          }
        }
      } else if (steps && Math.abs(yb-ya)>.3) { // 台阶
        const n = Math.max(1, Math.round(Math.abs(yb - ya) / 0.16)), mix = (p: number[], q: number[], t: number) => [p[0] + (q[0] - p[0]) * t, 0, p[2] + (q[2] - p[2]) * t]; const up = yb > ya; for (let s = 0; s < n; s++) { const t0 = s / n, t1 = (s + 1) / n, y = ya + (yb - ya) * (up ? t1 : t0), yy = ya + (yb - ya) * (up ? t0 : t1), a0 = mix(A0, B0, t0), a1 = mix(A1, B1, t0), b0 = mix(A0, B0, t1), b1 = mix(A1, B1, t1); a0[1] = a1[1] = b0[1] = b1[1] = y; quad([a0, a1, b1, b0], [0, 1, 0], [...ll(a0), ...ll(a1), ...ll(b1), ...ll(b0)], Surf.Path); const e0 = up ? a0 : b1, e1 = up ? a1 : b0, ux = ((bx - ax) / L) * (up ? -1 : 1), uz = ((bz - az) / L) * (up ? -1 : 1); quad([[e0[0], yy, e0[2]], [e1[0], yy, e1[2]], [e1[0], y, e1[2]], [e0[0], y, e0[2]]].reverse(), [ux, 0, uz], [0, 0.16, r.w, 0.16, r.w, 0, 0, 0], WALL.curb); }
      } else {
        // 两条对角线与 deckHeight 相同，保留中线上的设计标高。
        for (const [a,b] of [[A0,B0],[A1,B1]]) {
          if (!seg.floor) {
            quad([A,a,b,B],[0,1,0],[...ll(A),...ll(a),...ll(b),...ll(B)],surf);
            continue;
          }
          for (const tri of [[A,a,b],[A,b,B]]) {
            if (a===A0) tri.reverse();
            followGrade(city,ox,oz,seg,tri.flatMap(ll),q=>{
              const start = o.count;
              for (let j=0; j<q.length; j+=2) {
                const x = q[j]+ox, z = q[j+1]+oz;
                o.v(q[j],deckHeight(seg,x,z) ?? city.ground(x,z)+.02,q[j+1],0,1,0);
                o.ex.surf.push(surf);
                o.ex.uv.push(q[j],q[j+1]);
              }
              for (let j=2; j<q.length/2; j++) o.tri(start,start+j-1,start+j);
            });
          }
        }
      }
      const gA = city.ground(ax, az), gB = city.ground(bx, bz), low = Math.max(ya - gA, yb - gB) < 3.2; const ta = low ? ya - gA + 1 : th, tb = low ? yb - gB + 1 : th; // 低坡道两侧落地成挡土墙
      if (!seg.joined) {
        quad([dn(A0, ta), dn(B0, tb), B0, A0].reverse(), [-nx, 0, -nz], [run, ya, run + L, yb, run + L, yb - tb, run, ya - ta], WALL.deck);
        quad([dn(B1, tb), dn(A1, ta), A1, B1].reverse(), [nx, 0, nz], [run, ya, run + L, yb, run + L, yb - tb, run, ya - ta], WALL.deck);
        if (!low) quad([dn(A0, th), dn(A1, th), dn(B1, th), dn(B0, th)].reverse(), [0, -1, 0], [0, 0, 0, r.w, L, r.w, L, 0], WALL.deck);
      }
      // 护栏：车行桥是混凝土防撞墙，天桥是栏杆
      const overWater = d.water?.includes(k);
      const walls = overWater || Math.max(ya-gA,yb-gB)>(car ? .9 : .5) ? neighbors(city,r,k) : null;
      for (const [p, q, s] of [[A0, B0, -1], [A1, B1, 1]] as const) {
        if (car) {
          if (!walls) continue;
          const h = .85, width = .32;
          const mix = (a: Point,b: Point,t: number): Point =>
            [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];
          const innerA = mix(p,A,width/Math.abs(lineOffset(r,k,s*hw))*(r.inset?.[k] ?? 1));
          const innerB = mix(q,B,width/Math.abs(lineOffset(r,k+1,s*hw))*(r.inset?.[k+1] ?? 1));
          const cuts: Interval[] = [];
          overlaps(city,walls,r,p,q,'wall',cuts);
          walkCuts(seg,p,q,cuts);
          // 长引道只在真正升起以后设墙，避免端头砌在人行道或辅路上。
          const u = ya-gA, v = yb-gB;
          if (!overWater) {
            if (u<.65) cuts.push([0,(.65-u)/(v-u)]);
            if (v<.65) cuts.push([(.65-u)/(v-u),1]);
          }
          visible(cuts,(t0,t1)=>{
            // 两次裁剪之间的小残段会在汇入口中央留下孤立的混凝土柱。
            const isolated = (t0>0 || k===d.a) && (t1<1 || k+1===d.b);
            if ((t1-t0)*L<(isolated ? .75 : .01)) return;
            const u0 = run+L*t0, u1 = run+L*t1;
            const outer = mix(p,q,t0), end = mix(p,q,t1);
            const inner = mix(innerA,innerB,t0), back = mix(innerA,innerB,t1);
            const up = (v: Point) => [v[0],v[1]+h,v[2]];
            const mid = mix(outer,inner,.5), last = mix(end,back,.5);
            barriers.push(...mid,...last,width/2,h);
            quad([inner,up(inner),up(back),back],[-nx*s,0,-nz*s],[u0,0,u0,h,u1,h,u1,0],WALL.deck);
            quad([outer,end,up(end),up(outer)],[nx*s,0,nz*s],[u0,0,u1,0,u1,h,u0,h],WALL.deck);
            quad([up(inner),up(outer),up(end),up(back)],[0,1,0],[u0,0,u0,width,u1,width,u1,0],WALL.deck);
            if (t0>0 || k===d.a) quad([outer,up(outer),up(inner),inner],[-nz,0,nx],[0,0,0,h,width,h,width,0],WALL.deck);
            if (t1<1 || k+1===d.b) quad([end,up(end),up(back),back],[nz,0,-nx],[0,0,0,h,width,h,width,0],WALL.deck);
          });
        }
        else if (walls || seg.joined) {
          const cuts: Interval[] = [];
          if (seg.joined) overlaps(city,walls ?? neighbors(city,r,k),undefined,p,q,'wall',cuts);
          const at = (t: number): Point => {
            const x = p[0]+(q[0]-p[0])*t, z = p[2]+(q[2]-p[2])*t;
            return [x,(seg.joined && deckHeight(seg,x,z)) ?? p[1]+(q[1]-p[1])*t,z];
          };
          if (seg.joined) visible(cuts,(a,b)=>{
            const u = at(a), w = at(b);
            quad([u,w,dn(w,th),dn(u,th)],[nx*s,0,nz*s],[run,u[1],run+L,w[1],run+L,w[1]-th,run,u[1]-th],WALL.deck);
          });
          if (!walls) continue;
          // 侧面只收至沥青边缘，扶手另让出车辆在路口转弯和伸出车头的范围。
          overlaps(city,walls,r,p,q,'rail',cuts);
          railCuts(city,seg,p,q,cuts);
          visible(cuts,(a,b)=>{
            const u = at(a), w = at(b);
            barriers.push(...u,...w,.045,1.1);
            const v = rail.count;
            for (const [pt,t,h] of [[u,a,0],[w,b,0],[w,b,1],[u,a,1]] as const) {
              rail.v(pt[0]-ox,pt[1]+1.1*h,pt[2]-oz,nx*s,0,nz*s);
              rail.ex.uv.push(run+t*L,h);
            }
            rail.idx.push(v,v+1,v+2,v,v+2,v+3);
          });
        }
      }
      // 桥墩
      const span = car ? 24 : 16;
      for (let q = Math.ceil(run/span); q*span < run+L; q++) {
        const t = (q*span-run)/L, x = ax+(bx-ax)*t, z = az+(bz-az)*t, top = ya+(yb-ya)*t-th, g = city.ground(x,z);
        if (top-g<2.6 || steps) continue;
        const width = car ? Math.min(2.2,r.w*.22) : .7;
        const depth = car ? 1.5 : .7, radius = Math.hypot(width,depth)/1.6;
        if (city.blocksPier(x,z,g,top,radius) || blocksTraffic(city,x,g,z,top-g,radius)) continue;
        const dx = nx*width/1.6, dz = nz*width/1.6;
        barriers.push(x-dx,g-1.5,z-dz,x+dx,g-1.5,z+dz,depth/1.6,top-g+1.5);
        pillar(quad,x,z,g-1.5,top,width,depth,Math.atan2(nx,nz));
      }
      run += L;
    }
    if (car) {
      roadMarks(city,m,r,-Infinity,-Infinity,Infinity,Infinity,d);
      roadWear(city,wear,r,-Infinity,-Infinity,Infinity,Infinity,d);
    }
  }
  return { deck: o.build(), rail: rail.build(), marks: m.o.build(), wear: wear.o.build(), barriers: Float32Array.from(barriers) };
}
function pillar(quad: (p: number[][], n: [number, number, number], uv: number[], s: number) => void, x: number, z: number, y0: number, y1: number, a: number, b: number, rot: number) { const c = Math.cos(rot), s = Math.sin(rot), N = 8; for (let i = 0; i < N; i++) { const q0 = (i / N) * Math.PI * 2, q1 = ((i + 1) / N) * Math.PI * 2, P = (q: number): [number, number] => { const u = (Math.cos(q) * b) / 1.6, v = (Math.sin(q) * a) / 1.6; return [x + u * c + v * s, z - u * s + v * c]; }, A = P(q0), B = P(q1), m = (q0 + q1) / 2, nx = Math.cos(m) * c + Math.sin(m) * s, nz = -Math.cos(m) * s + Math.sin(m) * c; quad([[A[0], y0, A[1]], [A[0], y1, A[1]], [B[0], y1, B[1]], [B[0], y0, B[1]]], [nx, 0, nz], [i * 0.5, y0, i * 0.5, y1, i * 0.5 + 0.5, y1, i * 0.5 + 0.5, y0], WALL.deck); } }

// ================================================================ 瓦片
export function buildTile(city: City, t: number, d = city.tiles.subarray(city.tileIdx[t],city.tileIdx[t+1])): TileOut {
  const T = city.tile, ti = t % city.nx, tj = Math.floor(t / city.nx), ox = city.bounds[0] + ti * T, oz = city.bounds[1] + tj * T, rnd = makeRng(t * 31 + 7);
  const n0 = (tj * T) / city.cell, m0 = (ti * T) / city.cell, cn = T / city.cell; let flat = true; const h00 = city.terrain[n0 * city.gw + m0]; for (let j = 0; j <= cn && flat; j++) for (let i = 0; i <= cn; i++) if (city.terrain[(n0 + j) * city.gw + m0 + i] !== h00) { flat = false; break; }
  const raster = new Uint8Array(BRES * BRES).fill(Surf.Base), g = new Out(['uv'], ['surf']), w = new Out([]), under = new Out(['uv'], ['surf']); const polyN = d[0], hl = d[1]; let p = 2, q = p + hl; const nrm: [number, number, number] = [0, 1, 0];
  const covered = lowBridgeCuts(city,ox,oz);
  const wall = (ax: number, az: number, bx: number, bz: number, lo: number, hi: number, surf: number, sea: boolean) => { // 从水面或路面一侧看过去的立面，沿地形网格加密
    const dx = bx-ax, dz = bz-az, L = Math.hypot(dx,dz);
    if (L<.02) return;
    const nx = -dz/L, nz = dx/L, stops = [0,1];
    // 与 drape 共用网格边和 x-z 对角线，坡面转折处不会漏出亮缝。
    if (!flat) {
      const cross = (a: number,b: number) => {
        const cell = city.cell;
        for (let v=(Math.floor(Math.min(a,b)/cell)+1)*cell; v<Math.max(a,b); v+=cell)
          stops.push((v-a)/(b-a));
      };
      cross(ax,bx); cross(az,bz); cross(ax-az,bx-bz);
    }
    const underBridge = covered(ax+ox,az+oz,bx+ox,bz+oz);
    for (const [a,b] of underBridge) stops.push(a,b);
    if (stops.length>2) stops.sort((a,b)=>a-b);
    for (let i=1; i<stops.length; i++) {
      const t0 = stops[i-1], t1 = stops[i];
      if ((t1-t0)*L<(underBridge.length ? .01 : .001)) continue;
      // 低桥只比沥青高两厘米。岸墙保留到地面，不能把十五厘米高的墙顶横画到车道上。
      const mid = (t0+t1)/2;
      const top = underBridge.length && underBridge.some(([a,b])=>a<=mid && mid<=b) ? 0 : hi;
      if (top<=lo) continue;
      const x0 = ax+dx*t0, z0 = az+dz*t0, x1 = ax+dx*t1, z1 = az+dz*t1;
      const y0 = city.ground(x0+ox,z0+oz), y1 = city.ground(x1+ox,z1+oz);
      const a = sea ? -1.5 : y0+lo, b = sea ? -1.5 : y1+lo, k = g.count;
      g.v(x0,a,z0,nx,0,nz); g.v(x1,b,z1,nx,0,nz);
      g.v(x1,y1+top,z1,nx,0,nz); g.v(x0,y0+top,z0,nx,0,nz);
      g.ex.uv.push(L*t0,a,L*t1,b,L*t1,y1+top,L*t0,y0+top);
      g.ex.surf.push(surf,surf,surf,surf);
      g.idx.push(k,k+1,k+2,k,k+2,k+3);
    }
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
  const m = new Marks(city, ox, oz, flat), wear = new Wear(city, ox, oz, flat), x1 = ox + T, z1 = oz + T, S = (x: number, z: number): Surf => { const i = Math.floor(x - ox), j = Math.floor(z - oz); return i < 0 || j < 0 || i >= BRES || j >= BRES ? Surf.Base : raster[j * BRES + i]; }, roads = [...city.roadsIn(ox, oz, x1, z1)].map((i) => city.roads[i]), In = (x: number, z: number) => x >= ox && z >= oz && x < x1 && z < z1;
  const trees: number[] = [], P: Record<PropKind, number[]> = { lamp: [], bench: [], bin: [], parked: [], bikes: [], light: [], ac: [], planter: [], stop: [] };
  const free = (x: number, z: number, r = 1) => !city.insideBuilding(x, z, r), y = (x: number, z: number) => city.ground(x, z) + CURB, tree = (x: number, z: number, s: number, k: number) => trees.push(x - ox, y(x, z), z - oz, s, rnd() * 6.28, k);
  // 路面栅格有时与楼角相交。检测车头和车尾，车身放不下的车位不生成模型和碰撞盒。
  const park = (x:number,z:number,lift:number,yaw:number,type:number,street?:Road) => {
    const kind = parkedType(type), [hl,hw,tall] = CAR_SIZE[kind], ux = Math.sin(yaw), uz = Math.cos(yaw);
    // 车位所在的整片路面共用一个抬高量，防止靠路沿的车轮误采到人行道或上层桥面。
    const pose = parkedPose(ux,uz,kind === 'van' ? VAN_AXLES : CAR_AXLES,
      (dx,dz) => city.ground(x+dx,z+dz) + lift);
    if (!pose) return;
    const { y:height, pitch, bank } = pose;
    if (blocksTraffic(city,x,height,z,tall,hw,hl,yaw,street)) return;
    for (let i = -1; i <= 1; i++) {
      const q = {x:x+ux*i*(hl-hw), z:z+uz*i*(hl-hw)};
      if (city.resolve(q,height,hw+.08,tall)) return;
    }
    P.parked.push(x-ox,height,z-oz,yaw,type,pitch,bank);
  };
  for (const r of roads) {
    if (r.crossing) {
      let s = 0;
      for (let i=2; i<r.p.length; i+=2) {
        const ax = r.p[i-2], az = r.p[i-1], dx = r.p[i]-ax, dz = r.p[i+1]-az, L = Math.hypot(dx,dz);
        if (!r.deck?.[i/2-1]) for (let a=Math.ceil(s/.95)*.95-s; a<L; a+=.95) {
          const x = ax+dx*a/L, z = az+dz*a/L;
          if (In(x,z) && S(x,z)===Surf.Road) m.bar(x,z,dx/L,dz/L,.48,ZEBRA,WHT);
        }
        s += L;
      }
      continue;
    }
    if (r.kind >= CAR_KINDS) { // 步道边的长椅与庭院灯
      if (r.kind === K.steps || r.kind===K.track || r.len < 40) continue; walk(r, 27, 9, (x, z, ux, uz, i) => { const s = i % 2 ? 1 : -1, px = x - uz * s * (r.w / 2 + 0.7), pz = z + ux * s * (r.w / 2 + 0.7), q = S(px, pz); if (!In(px, pz) || (q !== Surf.Grass && q !== Surf.Wood)) return; if (i % 3 === 0) P.bench.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 0); else P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 1); }); continue;
    }
    if (r.kind !== K.service) roadMarks(city, m, r, ox, oz, x1, z1);
    roadWear(city, wear, r, ox, oz, x1, z1);
    if (r.kind >= 2 && r.kind <= K.tertiary) tactile(city, wear, r, S);
    const big = r.kind <= 4, cuts = junctionCuts(city, r), side = r.w / 2, lone = (at: number, e: number) => cuts.some(([a, b]) => at > a - e && at < b + e);
    if (r.kind < 2 || (r.kind >= 9 && r.kind <= 13)) walk(r, 38, 16, (x, z, ux, uz, i, at) => { const e = side + 0.9, px = x - uz * e, pz = z + ux * e, q = S(px, pz); if (!In(px, pz) || lone(at, 1) || q === Surf.Road || q === Surf.Sea || q === Surf.Water || !free(px, pz, 0.4)) return; void i; P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz, -ux), 0); });
    const lights = () => {
      for (const [a,b,main] of cuts) for (const [at,dir] of [[a-.6,1],[b+.6,-1]] as const) {
        if (!main || at<2 || at>r.len-2 || (r.oneway && dir<0)) continue;
        let s = 0;
        for (let i=2; i<r.p.length; i+=2) {
          const dx = r.p[i]-r.p[i-2], dz = r.p[i+1]-r.p[i-1], L = Math.hypot(dx,dz);
          if (at<s+L) {
            if (r.deck?.[i/2-1]) break;
            const t = (at-s)/L, ux = dx/L*dir, uz = dz/L*dir, e = side+1.15;
            const px = r.p[i-2]+dx*t-uz*e, pz = r.p[i-1]+dz*t+ux*e;
            if (In(px,pz) && S(px,pz)!==Surf.Road && free(px,pz,.3))
              P.light.push(px-ox,y(px,pz),pz-oz,Math.atan2(-ux,-uz),Math.abs(ux)>Math.abs(uz) ? 0 : 1);
            break;
          }
          s += L;
        }
      }
    };
    if (r.kind === 1) lights();
    if (r.kind >= 2 && r.kind <= 7) {
      const kind = [1, 0, 2, 3, 1, 0][Math.floor(hash2(r.name ? r.name.length * 7 + r.name.charCodeAt(0) : r.id, 5) * 6)], gap = kind === 2 ? 8 : 9.5;
      walk(r, gap, 4, (x, z, ux, uz, i, at) => { for (const s of [-1, 1]) { const e = side + 1.35 + (r.kind > 4 ? -0.2 : 0), px = x - uz * s * e, pz = z + ux * s * e, q = S(px, pz); if (!In(px, pz) || lone(at, 3) || !(q === Surf.Walk || q === Surf.Median) || !free(px, pz, 1.6)) continue; if (hash2(r.id, i * 2 + s) < 0.12) continue; tree(px, pz, (big ? 0.95 : 0.74) + rnd() * 0.25, q === Surf.Median ? (kind === 1 ? 0 : kind) : kind); } });
      walk(r, big ? 34 : 28, 13, (x, z, ux, uz, i, at) => { for (const s of r.oneway || !big ? [i % 2 && !r.oneway ? -1 : 1] : [-1, 1]) { const e = side + 0.6, px = x - uz * s * e, pz = z + ux * s * e, q = S(px, pz); if (!In(px, pz) || lone(at, 1) || q === Surf.Road || q === Surf.Sea || q === Surf.Water || !free(px, pz, 0.4)) continue; P.lamp.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz * s, -ux * s), 0); if (i % 3 === 1) P.bin.push(px + ux * 1.4 - ox, y(px, pz), pz + uz * 1.4 - oz, Math.atan2(uz * s, -ux * s), 0); } });
      if (r.kind>=5 && r.w>=6) walk(r,6.4,5,(x,z,ux,uz,i,at)=>{
        if (lone(at,8) || hash2(r.id,i+900)>.33) return;
        const s=hash2(r.id,i+77)<.5 || r.oneway ? 1 : -1;
        // 双向窄路不在很短的距离内交错放车。只去掉冲突车位，保留其他车位和存档坐标。
        if (!r.oneway && r.w<8.5 && s===(hash2(r.id,713)<.5 ? 1 : -1)) {
          for (const d of [-2,-1,1,2]) {
            const j=i+d, a=at+6.4*d;
            if (j>=0 && a<r.len-2.5 && !lone(a,8) && hash2(r.id,j+900)<=.33 &&
                (hash2(r.id,j+77)<.5 ? 1 : -1)!==s) return;
          }
        }
        const e=side-1.05, px=x-uz*s*e, pz=z+ux*s*e;
        if (In(px,pz) && S(px,pz)===Surf.Road) park(px,pz,0,Math.atan2(ux*s,uz*s),Math.floor(hash2(i,r.id)*1000),r);
      });
      if (r.kind >= 2 && r.kind <= 4 && r.len > 160) { const at = r.len * 0.5; let s = 0; for (let i = 2; i < r.p.length; i += 2) { const dx = r.p[i] - r.p[i - 2], dz = r.p[i + 1] - r.p[i - 1], L = Math.hypot(dx, dz); if (at < s + L) { const t = (at - s) / L, ux = dx / L, uz = dz / L, e = side + 2.1, px = r.p[i - 2] + dx * t - uz * e, pz = r.p[i - 1] + dz * t + ux * e; if (In(px, pz) && S(px, pz) === Surf.Walk && free(px, pz, 2.5) && !r.deck?.[i/2-1]) P.stop.push(px - ox, y(px, pz), pz - oz, Math.atan2(uz, -ux), 0); break; } s += L; } }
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
  // 所有摆放点已按固定种子生成。剔除侵入另一条车道的物件不改变后续随机序列。
  const keepClear = (values: number[], step: number, pad: number, station = false) => {
    let n = 0;
    for (let i=0; i<values.length; i+=step) {
      const x = values[i], z = values[i+2];
      if (platforms.some(p => (x-p.x)**2 + (z-p.z)**2 < (p.r+pad)**2)) continue;
      if (station && blocksTraffic(city,ox+x,values[i+1],oz+z,2.66,2.8,1,values[i+3])) continue;
      if (station) platforms.push({ x,z,r:3.2 });
      if (n !== i) values.copyWithin(n,i,i+step);
      n += step;
    }
    values.length = n;
  };
  for (const [key,hw,hl] of [['bench',.85,.23],['bin',.46,.23],['bikes',1,.35]] as const) {
    const values = P[key];
    let n = 0;
    for (let i=0; i<values.length; i+=5) {
      if (blocksTraffic(city,ox+values[i],values[i+1],oz+values[i+2],1,hw,hl,values[i+3])) continue;
      if (n!==i) values.copyWithin(n,i,i+5);
      n += 5;
    }
    values.length = n;
  }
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
  trimTrees(city,trees,nearby.filter(b=>b.canopy || b.min>3),ox,oz);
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
  const F = (a: number[]) => Float32Array.from(a); return { t, posts:posts.length ? F(posts) : undefined, ground: g.build(), under: under.build(), water: w.build(), marks: m.o.build(), wear: wear.o.build(), relief: relief.build(), bits: bits.build(), rail: null, raster, trees: F(trees), props: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, F(v)])) as TileOut['props'], signs: F(signs) };
}
/** 人行道靠路一侧的盲道。每米检查脚下，遇到路口、绿地和公交站台外的地面就断开。 */
function tactile(city: City, wear: Wear, r: Road, surface: (x: number,z: number) => Surf) {
  const p = r.p, off = r.w/2+2.45, half = .3, cuts = junctionCuts(city,r);
  let station = 0;
  for (let k=0; k+3<p.length; k+=2) {
    const ax = p[k], az = p[k+1], dx = p[k+2]-ax, dz = p[k+3]-az, L = Math.hypot(dx,dz), start = station;
    station += L;
    if (L<.4 || r.deck?.[k/2]) continue;
    const ux = dx/L, uz = dz/L, n = Math.ceil(L), step = L/n;
    for (const side of [-1,1]) {
      const c = side*off, at = (s: number,o: number) => [ax+ux*s-uz*o,az+uz*s+ux*o];
      let from = -1;
      for (let j=0; j<=n; j++) {
        const s = (j+.5)*step, ok = j<n && !cuts.some(([a,b]) => start+s>a-1 && start+s<b+1) &&
          [-half,half].every(e => { const [x,z] = at(s,c+e); return surface(x,z)===Surf.Walk; });
        if (ok) { if (from<0) from = j; continue; }
        // 折线拐点处接着铺，只丢掉两头都断开的零碎小段
        if (from>=0 && (j-from>2 || from===0 || j===n)) {
          wear.along(...at(0,c) as [number,number],ux,uz,start,[half*2,1,hash2(r.id,side),WEAR.tactile],CURB+.014);
          wear.poly([...at(from*step,c-half),...at(from*step,c+half),...at(j*step,c+half),...at(j*step,c-half)],WHT);
        }
        from = -1;
      }
    }
  }
}
/** 沿路每隔 step 米回调一次 */
function walk(r: Road, step: number, from: number,
    f: (x: number, z: number, ux: number, uz: number, i: number, at: number) => void) {
  let s = 0, i = 0, at = from;
  for (let k=2; k<r.p.length; k+=2) {
    const ax = r.p[k-2], az = r.p[k-1], dx = r.p[k]-ax, dz = r.p[k+1]-az, L = Math.hypot(dx,dz);
    while (at<s+L && at<r.len-from*.5) {
      // 只在贴地段放置路边设施，跨越高架时保留里程和随机序号。
      if (!r.deck?.[k/2-1]) {
        const t = (at-s)/L;
        f(ax+dx*t,az+dz*t,dx/L,dz/L,i,at);
      }
      i++;
      at += step;
    }
    s += L;
  }
}
