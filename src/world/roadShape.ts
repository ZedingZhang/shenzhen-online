// 路面的横断面。偏移量以右侧为正，弯道、路段接缝和碰撞查询都使用同一条断面线。
import type { City, Road } from './city';

export type Point = [number, number, number];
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
      if (a && b) join(a,b,r.w/2+.45);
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
  const endpoint = (a: Arm) => a.i===0 || a.i===a.r.p.length/2-1;
  for (const ends of nodes.values()) {
    if (ends.length<2) continue;
    let [a,b] = ends;
    if (ends.length>2) {
      // 分合流时优先匹配最顺直、宽度最接近的两段主路，保留侧向匝道自己的切线。
      let score = -Infinity;
      for (const u of ends) for (const v of ends) {
        if (u.sign===v.sign || !u.r.oneway || !v.r.oneway || u.r===v.r || !endpoint(u) || !endpoint(v)) continue;
        const straight = -(u.x*v.x+u.z*v.z);
        if (straight<.95) continue;
        const match = straight-.008*Math.abs(u.r.w-v.r.w);
        if (match>score) { a=u; b=v; score=match; }
      }
      if (score===-Infinity) continue;
    }
    if (a.r===b.r && a.i===b.i) continue;
    join(a,b,Math.max(a.r.w,b.r.w)/2+.45);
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
    let s = 0;
    for (let k=0; k<p.length; k+=2) {
      if (k) s += Math.hypot(p[k]-p[k-2],p[k+1]-p[k-1]);
      if (k && k+2<p.length && (!r.deck![k/2-1] || !r.deck![k/2])) continue;
      const extra = r.len<=8*(a+b) ? a+(b-a)*s/r.len : Math.max(0,a-s/8,b-(r.len-s)/8);
      if (extra<=0) continue;
      const ratio = 1+extra/(r.w/2+.45);
      inset[k/2] = 1/ratio;
      side[k] *= ratio;
      side[k+1] *= ratio;
    }
  }
}

/** 渐宽时只拓宽车行部分，边线距桥缘的距离不随宽度变化。 */
export function lineOffset(r: Road, i: number, off: number) {
  const scale = r.inset?.[i];
  if (!scale || scale===1 || Math.abs(off)<r.w/2-.45) return off;
  const edge = Math.sign(off)*(r.w/2+.45);
  return edge+(off-edge)*scale;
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
    const x = c[0]+side[2*k]*hw*sign, z = c[2]+side[2*k+1]*hw*sign;
    const g = city.ground(c[0],c[2]), t = Math.max(0,1-(c[1]-.02-g)/1.5);
    return [x,c[1]+(city.ground(x,z)-g)*t,z];
  };
  const a0 = edge(a,i,-1), a1 = edge(a,i,1), b0 = edge(b,i+1,-1), b1 = edge(b,i+1,1);
  const reach = Math.max(hw,Math.hypot(a0[0]-a[0],a0[2]-a[2]),Math.hypot(b0[0]-b[0],b0[2]-b[2]));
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
  return y!==null && d.floor ? Math.max(y,d.floor(x,z)) : y;
}
