// 路面的横断面。偏移量以右侧为正，弯道、路段接缝和碰撞查询都使用同一条断面线。
import type { City, Road } from './city';
import { CAR_SIZE } from './vehicleSize.ts';

// 同时供离线地图生成和运行时路网使用，顺序与地图中的道路种类一致。
export const K = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, residential: 5, unclassified: 6, living: 7, service: 8, motorwayLink: 9, trunkLink: 10, primaryLink: 11, secondaryLink: 12, tertiaryLink: 13, busway: 14, pedestrian: 15, footway: 16, path: 17, cycleway: 18, steps: 19, track: 20 } as const;

export type Point = [number, number, number];
/** 与车行桥同层的步行通道。station 是斑马线起点在整条步道上的里程。 */
export type WalkLink = { a: Point; b: Point; L: number; half: number; station?: number };

type Lanes = Pick<Road,'lanes' | 'ahead' | 'oneway' | 'w'>;
/** 某方向的车道数。只标一条车道的双向路由两个方向各占半幅。 */
export function laneCount(r: Lanes, dir: number) {
  if (r.oneway) return dir>0 ? Math.max(1,r.lanes) : 0;
  const n = Math.max(2,r.lanes), ahead = r.ahead && r.ahead<n ? r.ahead : Math.ceil(n/2);
  return dir>0 ? ahead : n-ahead;
}
/** 某方向第 lane 条车道（从左数）的左边线和右边线，偏移以行驶方向的右侧为正。 */
export function laneEdges(r: Lanes, dir: number, lane: number): [number, number] {
  const other = laneCount(r,-dir), width = (r.w-.8)/(laneCount(r,dir)+other);
  const left = -r.w/2+.4+(other+lane)*width;
  return [left,left+width];
}
export interface DeckSeg {
  road: number;
  a: Point; b: Point;
  a0: Point; a1: Point; b0: Point; b1: Point;
  box: [number,number,number,number];
  hw: number; L: number;
  /** 含弯道与桥头加宽的最大半径，供周围设施避让。 */
  reach: number;
  /** 低引道与地面沥青重叠时，轮胎和标线都跟随上表面。 */
  floor?: (x: number,z: number)=>number;
  /** 全线贴地、下方没有水面的桥跨随地形铺设。 */
  grounded?: boolean;
  /** 落地断面在两个网格点之间也必须与地形重合。 */
  rise?: (x: number,z: number)=>number;
  /** 车行桥上的过街口，供标线、护栏和行人共用。 */
  walks?: WalkLink[];
  /** 步道接入车行桥后，桥面以内共用沥青，外侧按裁剪后的坡面落脚。 */
  joined?: { roads: DeckSeg[]; faces: Point[][] };
}

type Arm = { r: Road; i: number; sign: number; x: number; z: number; length: number };
function arm(r: Road, i: number, sign: number): Arm | undefined {
  // 交叉点取整后偶尔只隔十几厘米，用稍远的控制点估计切线，避免突然收窄。
  const p = r.p, min = Math.min(r.w*.32,3);
  let last: Arm | undefined;
  for (let k=i+sign; k>=0 && k*2<p.length; k+=sign) {
    const x = p[k*2]-p[i*2], z = p[k*2+1]-p[i*2+1], length = Math.hypot(x,z);
    if (length>.01) last = {r,i,sign,x:x/length,z:z/length,length};
    if (length>=min) break;
  }
  return last;
}

/** 等长单位切线的角平分线，按投影补足转弯处的路宽。短折线的内缘不能越过下一断面。 */
function join(a: Arm, b: Arm, width: number) {
  let dx = b.x-a.x, dz = b.z-a.z;
  // 端点附近多出的短折线不足以描述整个横断面，沿较长的一侧接入，保持车道宽度。
  const reach = Math.min(width*.28,1.5);
  if (a.r===b.r && Math.min(a.length,b.length)<reach) {
    if (a.length<b.length) { dx = 2*b.x; dz = 2*b.z; }
    else { dx = -2*a.x; dz = -2*a.z; }
  }
  const len = Math.hypot(dx,dz);
  if (len<.1 || (a.r!==b.r && len<1)) return;
  const sin = Math.abs(dx*b.z-dz*b.x)/len;
  const scale = Math.max(.95,Math.min(2/len,1.5,.48*Math.min(a.length,b.length)/(width*sin || 1e-9)));
  const x = -dz/len*scale, z = dx/len*scale;
  a.r.side![a.i*2] = -a.sign*x;
  a.r.side![a.i*2+1] = -a.sign*z;
  b.r.side![b.i*2] = b.sign*x;
  b.r.side![b.i*2+1] = b.sign*z;
}

/** 左右各自收口，内弯不能和外弯同步外移，否则短回弯的两条内护栏会交叉。 */
function shoulder(a: Arm, side: number, extra: number, keep: number) {
  const {r,i,sign} = a;
  if (extra<=0 || !r.deck?.[sign>0 ? i : i-1]) return;
  const w = r.shoulder ??= new Float32Array(r.p.length);
  let s = 0;
  for (let k=i; k>=0 && k*2<w.length; k+=sign) {
    // 折线中间的桥脚接回地面原宽。道路端点仍要和下一座桥共用断面。
    const deck = r.deck[sign>0 ? k : k-1], end = !k || k*2+2===w.length;
    if (!deck && !end) break;
    const width = extra-Math.max(0,s-keep)/8;
    if (width<=0) break;
    const j = 2*k+Number(side>0);
    if (end || (r.deck[k-1] && r.deck[k])) w[j] = Math.max(w[j],width);
    if (!deck) break;
    s += Math.hypot(r.p[(k+sign)*2]-r.p[k*2],r.p[(k+sign)*2+1]-r.p[k*2+1]);
  }
}

/** 弯道两端按整车的横向投影留转弯空间。只移动桥边，普通车道中心仍沿原有路线。 */
function bend(a: Arm, b: Arm, through=true) {
  if ((!a.r.deck && !b.r.deck) || (a.r.oneway && b.r.oneway && a.sign===b.sign)) return;
  const cos = -(a.x*b.x+a.z*b.z), sin = Math.abs(a.x*b.z-a.z*b.x);
  if (cos<-.45 || sin<(through && a.r.w!==b.r.w ? .08 : .13)) return;
  const kind = through ? Math.min(a.r.kind,b.r.kind) : Math.max(a.r.kind,b.r.kind);
  const [hl,hw] = CAR_SIZE[kind<=K.tertiary ? 'bus' : 'van'];
  const widen = (arm: Arm, other: Arm) => {
    const {r,i,sign,x,z} = arm;
    if ((other.r.kind===K.service && r.kind!==K.service) || !r.deck?.[sign>0 ? i : i-1]) return;
    const outside = -Math.sign(x*other.z-z*other.x)*sign;
    const lanes = laneCount(r,1)+laneCount(r,-1);
    const offset = (r.w-.8)*.5*(1-1/lanes);
    const swing = hl*sin+hw*Math.abs(cos)+offset*(through ? 1 : Math.abs(cos));
    const margin = other.length<hl*1.6 || (through && r.w!==other.r.w) || (!through && r.kind===K.service) ? .95 : .35;
    // 多车道的外侧车道离转角更近，车头要多一点余量。
    const extra = Math.min(hl*(r.kind===K.service && through ? .85 : lanes>1 ? .62 : .58),swing+margin-(r.w/2+.13));
    // 弯后车尾仍在转，直角弯保持一个车长再按 1:8 收窄。岔口已有横向路面可利用。
    shoulder(arm,outside,extra,through ? hl*(1+sin) : 0);
    if (!through) shoulder(arm,-outside,Math.min(1.65,extra),hl+1);
  };
  widen(a,b); widen(b,a);
}

/** 落地后的急弯仍需容纳车头。单独算出应补铺的路肩，不给地面路段生成桥梁和护栏。 */
export function groundShoulders(r: Road) {
  let surface: Road | undefined;
  for (let i=1; i*2+2<r.p.length; i++) {
    if (r.deck?.[i-1] || r.deck?.[i]) continue;
    const a = arm(r,i,-1), b = arm(r,i,1);
    if (!a || !b || a.x*b.x+a.z*b.z<-.5) continue;
    surface ??= {...r,shoulder:undefined,inset:undefined,deck:Uint8Array.from(
      {length:r.p.length/2-1},(_,k)=>Number(!r.deck?.[k]))};
    bend({...a,r:surface},{...b,r:surface});
  }
  return surface?.shoulder ? surface : undefined;
}

export function prepareRoads(roads: Road[], cars: number) {
  const nodes = new Map<number,Arm[]>();
  for (const r of roads) {
    if (r.kind>=cars && !r.deck) continue;
    const side = r.side = new Float32Array(r.p.length), last = r.p.length/2-1;
    for (let i=0; i<=last; i++) {
      const a = arm(r,i,-1), b = arm(r,i,1), q = b ?? a;
      if (!q) continue;
      side[i*2] = -q.sign*q.z;
      side[i*2+1] = q.sign*q.x;
      if (a && b) {
        join(a,b,r.w/2+.45);
        if (r.kind<cars) bend(a,b);
      }
    }
    for (let j=0; j<r.n.length; j+=2) {
      const i = r.n[j], node = r.n[j+1]*2+Number(r.kind>=cars);
      const ends = nodes.get(node) ?? [];
      for (const dir of [-1,1]) {
        const q = arm(r,i,dir);
        if (q) ends.push(q);
      }
      nodes.set(node,ends);
    }
  }
  // 地图经常把同一弯道拆成两条不同方向的线。只给连续的道路拼接横断面。
  const widening = new Map<Road, [number,number]>();
  const seams: [Arm,Arm][] = [], corners: [Arm,Arm][] = [];
  const branches: [Arm,Arm][] = [];
  const endpoint = (a: Arm) => a.i===0 || a.i===a.r.p.length/2-1;
  for (const ends of nodes.values()) {
    if (ends.length<2) continue;
    if (ends[0].r.kind<cars) for (let i=0;i<ends.length;i++) for (let j=0;j<i;j++) {
      if (ends[i].r!==ends[j].r) bend(ends[i],ends[j],ends.length===2);
    }
    let [a,b] = ends;
    if (ends.length>2) {
      // 分合流时优先接通较宽的主桥，让匝道从侧边合入。
      let score = -Infinity;
      for (const u of ends) for (const v of ends) {
        if (u.sign===v.sign || !u.r.oneway || !v.r.oneway || u.r===v.r || !endpoint(u) || !endpoint(v)) continue;
        const straight = -(u.x*v.x+u.z*v.z);
        if (straight<.95) continue;
        const match = straight+.009*(u.r.w+v.r.w);
        if (match>score) { a=u; b=v; score=match; }
      }
      if (score===-Infinity) {
        // 双向丁字桥的三段桥板可能各自终止于节点。贯通两侧先共享断面，
        // 否则转弯车辆的后轮会压到两块斜切面之间的三角缺口。
        if (ends.length===3 && ends.every(u=>u.r.kind<cars && !u.r.oneway && endpoint(u) &&
            u.r.deck?.[u.sign>0 ? u.i : u.i-1])) {
          for (let i=0;i<3;i++) {
            const u=ends[i], v=ends[(i+1)%3];
            if (u.x*v.x+u.z*v.z<-.95) {
              join(u,v,Math.max(u.r.w,v.r.w)/2+.45);
              break;
            }
          }
        }
        // 一条连续的窄桥中途接出更宽的主路。窄桥保留原有切线，主路在节点向它对齐。
        for (const u of ends) for (const v of ends) {
          if (!endpoint(u) || endpoint(v) || u.sign===v.sign || !u.r.oneway || !v.r.oneway) continue;
          if (u.r.w<=v.r.w || !u.r.deck?.[u.sign>0 ? u.i : u.i-1] || !v.r.deck?.[v.i] || !v.r.deck[v.i-1]) continue;
          if (u.x*v.x+u.z*v.z<-.94) branches.push([u,v]);
        }
        continue;
      }
    }
    if (a.r===b.r && a.i===b.i) continue;
    join(a,b,Math.max(a.r.w,b.r.w)/2+.45);
    if (a.r.deck && b.r.deck && endpoint(a) && endpoint(b) && a.x*b.x+a.z*b.z<-.95) {
      if (a.r.w!==b.r.w && ends.length>2) bend(a,b);
      seams.push([a,b]);
    } else if (ends.length===2 && a.r.w!==b.r.w && a.r.deck && b.r.deck && endpoint(a) && endpoint(b)) corners.push([a,b]);
    const [narrow,wide] = a.r.w<b.r.w ? [a,b] : [b,a];
    const {r,i,sign} = narrow, extra = (wide.r.w-r.w)/2;
    if (!extra || r.kind>=cars || !r.deck?.[sign===1 ? i : i-1] || !endpoint(narrow) ||
        a.x*b.x+a.z*b.z>-.95 || extra>5.5 || extra>r.w*.7) continue;
    const endsWidth = widening.get(r) ?? [0,0];
    endsWidth[i===0 ? 0 : 1] = extra;
    widening.set(r,endsWidth);
  }
  // 高架宽度变化时，沿较窄的桥逐渐拓宽边缘。短桥若两端都要拓宽，直接在两端宽度之间插值。
  for (const [r,[a,b]] of widening) {
    const p = r.p, side = r.side!, inset = r.inset = new Float32Array(p.length/2).fill(1);
    const overhang = Math.min(CAR_SIZE.bus[0],Math.max(0,r.len-6*(a+b)));
    const taper = Math.min(8,(r.len-overhang)/(a+b));
    let s = 0;
    for (let k=0; k<p.length; k+=2) {
      if (k) s += Math.hypot(p[k]-p[k-2],p[k+1]-p[k-1]);
      if (k && k+2<p.length && (!r.deck![k/2-1] || !r.deck![k/2])) continue;
      const extra = r.len<=8*(a+b) ? a+(b-a)*s/r.len :
        Math.max(0,a-Math.max(0,s-overhang)/taper,b-Math.max(0,r.len-s-overhang)/taper);
      if (extra<=0) continue;
      const ratio = 1+extra/(r.w/2+.45);
      inset[k/2] = 1/ratio;
      side[k] *= ratio;
      side[k+1] *= ratio;
    }
  }
  for (const [wide,narrow] of branches) {
    const {r,i} = narrow;
    bend(wide,narrow);
    const scale = (r.inset?.[i] ?? 1)/(wide.r.inset?.[wide.i] ?? 1);
    wide.r.side![wide.i*2] = r.side![i*2]*scale;
    wide.r.side![wide.i*2+1] = r.side![i*2+1]*scale;
    const extra = (wide.r.w-r.w)/2;
    for (const side of [-1,1]) {
      const width = extra+(wide.r.shoulder?.[wide.i*2+Number(side>0)] ?? 0);
      shoulder(narrow,side,width,CAR_SIZE.bus[0]);
      shoulder({...narrow,sign:-narrow.sign},side,width,0);
    }
  }
  // 宽窄两座桥在转角相接时，把窄桥的外侧补到与宽桥同一个角点，护栏才能连续绕过桥头。
  for (const [a,b] of corners) {
    const [narrow,wide] = a.r.w<b.r.w ? [a,b] : [b,a];
    const side = Math.sign(narrow.x*wide.z-narrow.z*wide.x)*-narrow.sign;
    if (!side) continue;
    const other = -wide.sign*narrow.sign*side, extra = (wide.r.w-narrow.r.w)/2;
    const at = (q: Arm,s: number) => q.r.shoulder?.[q.i*2+Number(s>0)] ?? 0;
    const need = extra+at(wide,other), have = at(narrow,side);
    if (need>have) shoulder(narrow,side,need,0);
    else if (have>need) shoulder(wide,other,have-extra,0);
  }
  // 弯后第一小段若比渐变区短，在下一段接着收窄，保持护栏两端同宽。
  for (const [a,b] of seams) for (const sign of [-1,1]) {
    const u = a.sign*sign, v = -b.sign*sign;
    // 很短的渐变段没有中间断面，端部车道仍然容得下车辆，车尾却会扫到收窄的一侧。
    // 两边同时加宽，保证接缝处的护栏仍共用一个角点。
    const narrow = a.r.w<b.r.w ? a : b;
    const change = Math.abs(a.r.w-b.r.w)/2;
    if (change && narrow.r.inset?.[narrow.i] && narrow.r.inset[narrow.i]<1) {
      const hl = CAR_SIZE[Math.min(a.r.kind,b.r.kind)<=K.tertiary ? 'bus' : 'van'][0];
      const wide = narrow===a ? b : a;
      const compact = wide.r.len<3*hl && wide.r.inset && wide.r.lanes>1;
      const extra = Math.min(.8,Math.max(compact ? .2 : 0,change*hl/narrow.r.len-.45));
      if (extra>0) shoulder(narrow,narrow===a ? u : v,extra,hl);
    }
    const left = a.r.shoulder?.[a.i*2+Number(u>0)] ?? 0;
    const right = b.r.shoulder?.[b.i*2+Number(v>0)] ?? 0;
    if (left>right) shoulder(b,v,left,0);
    if (right>left) shoulder(a,u,right,0);
  }
}

/** 渐宽时只拓宽车行部分，边线距桥缘的距离不随宽度变化。 */
export function lineOffset(r: Road, i: number, off: number) {
  if (Math.abs(off)<r.w/2-.45) return off;
  const scale = r.inset?.[i] ?? 1;
  const edge = Math.sign(off)*(r.w/2+.45);
  return edge+(off-edge+Math.sign(off)*(r.shoulder?.[2*i+Number(off>0)] ?? 0))*scale;
}

/** 坡脚随地面横坡收口，抬离地面后过渡到水平的桥梁横断面。 */
export function deckSegment(city: City, r: Road, i: number, hw: number): DeckSeg | undefined {
  const p = r.p, side = r.side!;
  const center = (k: number): Point => {
    const x = p[k*2], z = p[k*2+1], y = r.y![k], ground = city.ground(x,z);
    return [x, Math.abs(y-ground)<.07 ? ground+.02 : y+.02, z];
  };
  const a = center(i), b = center(i+1), L = Math.hypot(b[0]-a[0],b[2]-a[2]);
  if (L<.01) return;
  const edge = (c: Point,k: number,sign: number): Point => {
    const off = lineOffset(r,k,hw*sign);
    const x = c[0]+side[2*k]*off, z = c[2]+side[2*k+1]*off;
    const g = city.ground(c[0],c[2]), t = Math.max(0,1-(c[1]-.02-g)/1.5);
    return [x,c[1]+(city.ground(x,z)-g)*t,z];
  };
  const a0 = edge(a,i,-1), a1 = edge(a,i,1), b0 = edge(b,i+1,-1), b1 = edge(b,i+1,1);
  const reach = Math.max(hw,
    Math.hypot(a0[0]-a[0],a0[2]-a[2]),Math.hypot(a1[0]-a[0],a1[2]-a[2]),
    Math.hypot(b0[0]-b[0],b0[2]-b[2]),Math.hypot(b1[0]-b[0],b1[2]-b[2]));
  return { road:r.id,a,b,a0,a1,b0,b1,L,hw,reach,
    box:[Math.min(a0[0],a1[0],b0[0],b1[0]),Math.min(a0[2],a1[2],b0[2],b1[2]),
      Math.max(a0[0],a1[0],b0[0],b1[0]),Math.max(a0[2],a1[2],b0[2],b1[2])] };
}

function triangle(a: Point, b: Point, c: Point, x: number, z: number): number | null {
  const dx = x-a[0], dz = z-a[2], ux = b[0]-a[0], uz = b[2]-a[2], vx = c[0]-a[0], vz = c[2]-a[2];
  const det = ux*vz-uz*vx;
  if (Math.abs(det)<1e-8) return null;
  const u = (dx*vz-dz*vx)/det, v = (ux*dz-uz*dx)/det;
  if (u<-.00001 || v<-.00001 || u+v>1.00001) return null;
  return a[1]+(b[1]-a[1])*u+(c[1]-a[1])*v;
}

/** 与桥面网格相同的四个三角形。不能把直线投影钳到路段端头，否则坡上会多出一截水平踏步。 */
export function deckPlane(d: DeckSeg, x: number, z: number): number | null {
  const box = d.box;
  if (x<box[0]-.001 || z<box[1]-.001 || x>box[2]+.001 || z>box[3]+.001) return null;
  const {a,b} = d;
  const right = (b[0]-a[0])*(z-a[2]) >= (b[2]-a[2])*(x-a[0]);
  const edge = right ? d.b1 : d.b0;
  return triangle(a,b,edge,x,z) ?? triangle(a,edge,right ? d.a1 : d.a0,x,z);
}

export function deckHeight(d: DeckSeg,x: number,z: number): number | null {
  const y = deckPlane(d,x,z);
  if (y!==null && d.joined) {
    let top = -Infinity;
    for (const road of d.joined.roads) top = Math.max(top,deckHeight(road,x,z) ?? -Infinity);
    if (top>-Infinity) return top;
    for (const face of d.joined.faces) for (let i=2; i<face.length; i++) {
      const h = triangle(face[0],face[i-1],face[i],x,z);
      if (h!==null) return h;
    }
  }
  if (y===null || !d.floor) return y;
  const floor = d.floor(x,z);
  if (d.grounded || y<=floor) return floor;
  return d.rise ? Math.min(y,floor+d.rise(x,z)) : y;
}

/** 低坡段的断面与真实地形相交，离线接坡和运行时网格采用相同上限。 */
export function fitLanding(d: DeckSeg, floor: (x:number,z:number)=>number, flat: boolean, start: boolean, end: boolean) {
  const {a,b} = d, h0 = a[1]-floor(a[0],a[2]), h1 = b[1]-floor(b[0],b[2]);
  if (Math.min(h0,h1)<1.5) d.floor = floor;
  if (flat) { d.grounded = true; return; }
  if (!(start && h0<.01) && !(end && h1<.01)) return;
  const fromA = start && h0<.01, c = fromA ? a : b, edge = fromA ? d.a0 : d.b0;
  const dx = edge[2]-c[2], dz = c[0]-edge[0];
  const rate = Math.max(.22,Math.max(h0,h1)/d.L+.05)/(Math.hypot(dx,dz) || 1);
  d.rise = (x,z)=>Math.abs((x-c[0])*dx+(z-c[2])*dz)*rate;
}
