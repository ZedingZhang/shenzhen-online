// 同层路面相交的区间。只在瓦片线程生成标线、桥墩和防撞墙时使用。
import { CAR_KINDS, Cells, K, type City, type Road } from './city';
import { deckHeight, lineOffset, type Point } from './roadShape';
import { CAR_SIZE } from './vehicleSize';

type Strip = { r: Road; i: number; before: number; after: number };
export type Interval = [number,number];
const grids = new WeakMap<City,Cells<Strip>>();

const extent = (r: Road,i: number) => r.spans?.[i]?.reach ?? (r.w/2+.45)*1.5;

/** 以线段为单位索引，避免在每条匝道处遍历整条高速公路。 */
function strips(city: City) {
  let grid = grids.get(city);
  if (grid) return grid;
  grid = new Cells<Strip>(40);
  // 路端、机动车道相交处和急弯都要给车头外摆留出空间。沿折线量距，避免误伤平行支路。
  const degree=new Uint16Array(city.nodeCount);
  for (const r of city.roads) if (r.kind<CAR_KINDS) {
    for (let j=0;j<r.n.length;j+=2) degree[r.n[j+1]]+=r.n[j]===0 || r.n[j]===r.p.length/2-1 ? 1 : 2;
  }
  for (const r of city.roads) if (r.kind<CAR_KINDS) {
    const p = r.p, dist=new Float32Array(p.length/2), bends=new Set<number>();
    for (let j=0;j<r.n.length;j+=2) if (degree[r.n[j+1]]>=3) bends.add(r.n[j]);
    for (let i=1;i<dist.length;i++) {
      const k=i*2, dx=p[k]-p[k-2], dz=p[k+1]-p[k-1], length=Math.hypot(dx,dz);
      dist[i]=dist[i-1]+length;
      if (i<2) continue;
      const x=p[k-2]-p[k-4], z=p[k-1]-p[k-3];
      if (dx*x+dz*z<.94*length*Math.hypot(x,z)) bends.add(i-1);
    }
    let a=0,b=0;
    for (let k=0; k+3<p.length; k+=2) {
      const i=k/2;
      if (i===b) {
        a=b++;
        while (b<dist.length-1 && !bends.has(b)) b++;
      }
      const before=dist[i]-dist[a], after=dist[b]-dist[i+1];
      // 道路端点以外也有半个车长和街具的占地。精确相交仍按原路宽计算。
      const pad = extent(r,k/2)+CAR_SIZE.bus[0]+3;
      grid.add([Math.min(p[k],p[k+2])-pad,Math.min(p[k+1],p[k+3])-pad,
        Math.max(p[k],p[k+2])+pad,Math.max(p[k+1],p[k+3])+pad],{r,i,before,after});
    }
  }
  grids.set(city,grid);
  return grid;
}

/** 车身沿车道平移时扫过的区域。路侧停车可占用本路的停车侧，
 * 但不能横在转弯、岔路或另一层引道上。hw、hl 和 yaw 与 Solids 的局部轴一致。 */
export function blocksTraffic(city: City, x: number, y: number, z: number, height: number,
    hw: number, hl = 0, yaw = 0, parking?: Road) {
  const ox = Math.sin(yaw), oz = Math.cos(yaw);
  for (const {r,i,before,after} of strips(city).at(x,z)) {
    const k = i*2, p = r.p, s = r.side!, dx = p[k+2]-p[k], dz = p[k+3]-p[k+1];
    const px = x-p[k], pz = z-p[k+1], len = Math.sqrt(dx*dx+dz*dz);
    if (len<.01) continue;
    const ux = dx/len, uz = dz/len, dot = Math.abs(ox*ux+oz*uz);
    const curb = parking===r && dot>.94;
    const [length,width,tall] = CAR_SIZE[r.kind<=K.tertiary ? 'bus' : 'van'];
    const across = Math.abs(ux*pz-uz*px), along = px*ux+pz*uz;
    const sin = Math.abs(ox*uz-oz*ux);
    const side = (hl ? hl*sin+hw*dot : hw)+width+.08;
    const end = (hl ? hl*dot+hw*sin : hw)+length+.08;
    // 在折角和渐宽段沿实际的车道偏移量取外包范围。车头和车尾会越过路段端点。
    const lanes = Math.max(r.oneway ? 1 : 2,r.lanes);
    // 合法的沿街车位仍须在道路中间留出一辆厢式车的通道。
    const off = curb ? 0 : (r.w-.8)*.5*(1-1/lanes);
    const start = Math.abs(ux*s[k]+uz*s[k+1]), finish = Math.abs(ux*s[k+2]+uz*s[k+3]);
    if (along < -end-start*off || along > len+end+finish*off) continue;
    const swing = Math.max(Math.abs(ux*s[k+1]-uz*s[k]),Math.abs(ux*s[k+3]-uz*s[k+2]));
    const extra = r.oneway && lanes===1 && r.shoulder ?
      Math.max(Math.abs(r.shoulder[k+1]-r.shoulder[k]),Math.abs(r.shoulder[k+3]-r.shoulder[k+2]))/2 : 0;
    const corner=Math.min(before+along,after+len-along);
    // 路侧小物体也可能勾到转弯公交的前角。两轮车沿窄车道右侧行驶，不能只算车道中线。
    const curbSpace=r.w/2+(hl ? hl*sin+hw*dot : hw);
    const shoulder=r.kind<=K.tertiary && corner<14 ? .9 : 0;
    const street=parking || hl>1.5 ? 0 : curbSpace+shoulder;
    if (across>Math.max(side+swing*off+extra,street) && !(curb && corner<14 && across<curbSpace)) continue;
    const span = r.spans?.[i], t = Math.max(0,Math.min(1,along/len));
    const floor = span ? span.a[1]+(span.b[1]-span.a[1])*t : city.ground(x,z);
    if (y+height>=floor-.45 && y<=floor+tall+.35) return true;
  }
  return false;
}

export function neighbors(city: City, r: Road, i: number) {
  const p = r.p, k = i*2, pad = extent(r,i);
  const x0 = Math.min(p[k],p[k+2])-pad, z0 = Math.min(p[k+1],p[k+3])-pad;
  const x1 = Math.max(p[k],p[k+2])+pad, z1 = Math.max(p[k+1],p[k+3])+pad;
  const list: Strip[] = [];
  for (const s of strips(city).near(x0,z0,x1,z1)) {
    // 环形匝道可能在同一条折线上接回自己，只有本段和相邻断面可直接跳过。
    if (s.r===r && Math.abs(s.i-i)<=1) continue;
    const q = s.r.p, j = s.i*2, e = extent(s.r,s.i);
    if (Math.min(q[j],q[j+2])>x1+e || Math.max(q[j],q[j+2])<x0-e ||
        Math.min(q[j+1],q[j+3])>z1+e || Math.max(q[j+1],q[j+3])<z0-e) continue;
    list.push(s);
  }
  return list;
}

/** 每个瓦片预选贴近地面的车行桥。只裁掉桥面下面那截凸起的路沿和驳岸。 */
export function lowBridgeCuts(city: City, ox: number, oz: number) {
  const low = [...strips(city).near(ox,oz,ox+city.tile,oz+city.tile)]
    .filter(s=>s.r.spans?.[s.i]?.floor).map(s=>({strip:s,box:s.r.spans![s.i]!.box}));
  const near: Strip[] = [], cuts: Interval[] = [];
  return (ax: number,az: number,bx: number,bz: number) => {
    near.length = cuts.length = 0;
    const x0 = Math.min(ax,bx), x1 = Math.max(ax,bx), z0 = Math.min(az,bz), z1 = Math.max(az,bz);
    for (const {strip,box} of low) {
      if (x0<=box[2] && x1>=box[0] && z0<=box[3] && z1>=box[1]) near.push(strip);
    }
    if (near.length) overlaps(city,near,undefined,[ax,NaN,az],[bx,NaN,bz],'ground',cuts);
    return cuts;
  };
}

/** 对其他车道的四条边做参数裁剪，然后再取两面等高的部分，保留立交的上下两层。 */
export function overlaps(city: City, near: Strip[], own: Road | undefined, a: Point, b: Point,
    mode: 'wall' | 'rail' | 'edge' | 'lane' | 'ground', cuts: Interval[]) {
  const dx = b[0]-a[0], dz = b[2]-a[2], length = Math.hypot(dx,dz);
  if (length<.01) return;
  let lo = 0, hi = 1;
  const inside = (start: number,end: number) => {
    if (start<0 && end<0) return false;
    if (start<0) lo = Math.max(lo,start/(start-end));
    if (end<0) hi = Math.min(hi,start/(start-end));
    return lo<hi;
  };
  const edge = (x: number,z: number,u: number,v: number,pad=0) => {
    const sx = u-x, sz = v-z;
    const d = (a[0]-x)*sz-(a[2]-z)*sx+(pad ? pad*Math.hypot(sx,sz) : 0);
    return inside(d,d+dx*sz-dz*sx);
  };
  // 同一侧外护栏的端点直接拼接。只有宽度变化或转弯时，才在入口给车头留出半个车长。
  const meets = (x: number,z: number) =>
    (Math.abs(a[0]-x)<.002 && Math.abs(a[2]-z)<.002) || (Math.abs(b[0]-x)<.002 && Math.abs(b[2]-z)<.002);
  for (const {r,i} of near) {
    // 分流时主线保持连续，匝道标线画到主路边界。边线和护栏始终让出汇入区。
    if ((mode==='edge' || mode==='lane') && r.kind===K.service) continue;
    if (mode==='lane' && own && (own.w>r.w || (own.w===r.w && own.kind<=r.kind))) continue;
    const p = r.p, k = i*2, s = r.side!, span = r.spans?.[i];
    const x = p[k], z = p[k+1], u = p[k+2], v = p[k+3], w = mode==='edge' ? r.w/2-.32 : span?.hw ?? r.w/2;
    const widened = (mode==='edge' || span) && (r.inset || r.shoulder);
    const al = widened ? lineOffset(r,i,-w) : -w, ar = widened ? lineOffset(r,i,w) : w;
    const bl = widened ? lineOffset(r,i+1,-w) : -w, br = widened ? lineOffset(r,i+1,w) : w;
    const ax = x+s[k]*al, az = z+s[k+1]*al, bx = u+s[k+2]*bl, bz = v+s[k+3]*bl;
    const cx = x+s[k]*ar, cz = z+s[k+1]*ar, ex = u+s[k+2]*br, ez = v+s[k+3]*br;
    if (x===u && z===v) continue;
    lo = 0; hi = 1;
    const turning = mode==='rail' || mode==='wall' && own && (r.w>own.w || Math.abs((u-x)*dz-(v-z)*dx)>.08*length*Math.hypot(u-x,v-z));
    const nose = (r.kind<=K.tertiary ? CAR_SIZE.bus[0] : CAR_SIZE.van[0])+.4;
    const head = turning && k===0 && !meets(ax,az) && !meets(cx,cz) ? nose : 0;
    const tail = turning && k+4===p.length && !meets(bx,bz) && !meets(ex,ez) ? nose : 0;
    if (!edge(ax,az,cx,cz,head) || !edge(cx,cz,ex,ez) ||
        !edge(ex,ez,bx,bz,tail) || !edge(bx,bz,ax,az)) continue;
    if (mode!=='ground' && (hi-lo)*length<.01) continue;
    if (span || Number.isFinite(a[1])) {
      const difference = (t: number) => {
        const px = a[0]+t*dx, pz = a[2]+t*dz;
        const y = Number.isFinite(a[1]) ? a[1]+(b[1]-a[1])*t : city.ground(px,pz);
        if (!span) return y-city.ground(px,pz);
        const at = deckHeight(span,px,pz);
        if (at!==null) return y-at;
        return y-(Math.hypot(px-x,pz-z)<Math.hypot(px-u,pz-v) ? span.a[1] : span.b[1]);
      };
      const start = lo, len = hi-lo, d0 = difference(lo), d1 = difference(hi);
      lo = 0; hi = 1;
      // 步道扶手要给车顶留净空，桥上车辆和下层扶手之间仍可上下分离。
      const gap = mode==='rail' ? (r.kind<=K.tertiary ? CAR_SIZE.bus[2] : CAR_SIZE.van[2])+.3
        : mode==='ground' ? 1 : mode==='wall' ? 2 : 1.3;
      if (!inside(gap-d0,gap-d1) || !inside(gap+d0,gap+d1)) continue;
      lo = start+lo*len;
      hi = start+hi*len;
    }
    // 外缘恰在交点收口。额外缩短会在小夹角的汇入口成倍放大成缺口。
    const clear = (mode==='lane' ? .08 : mode==='rail' ? .55 : 0)/length;
    cuts.push([lo-clear,hi+clear]);
  }
}

/**
 * 两条对向单行线画得过近、路面连成一片时，分界线取重叠部分的正中。
 * 返回本段 t 处分界线相对本路中线的偏移，没有重叠时无值。
 */
export function divider(city: City, near: Strip[], r: Road, i: number) {
  const p = r.p, k = i*2, side = r.side!, span = r.spans?.[i];
  const dx = p[k+2]-p[k], dz = p[k+3]-p[k+1], length = Math.hypot(dx,dz);
  const facing = r.oneway ? near.filter(({r:q,i:j}) => {
    if (q===r || !q.oneway || q.kind===K.service || !!q.spans?.[j]!==!!span) return false;
    const ux = q.p[j*2+2]-q.p[j*2], uz = q.p[j*2+3]-q.p[j*2+1];
    return dx*ux+dz*uz<-.94*length*Math.hypot(ux,uz);
  }) : [];
  if (!facing.length) return;
  const at = (t: number) => {
    const x = p[k]+dx*t, z = p[k+1]+dz*t;
    const sx = side[k]+(side[k+2]-side[k])*t, sz = side[k+1]+(side[k+3]-side[k+1])*t;
    let gap = Infinity, middle: number | undefined;
    for (const {r:q,i:j} of facing) {
      // 沿本路断面向左求与对向中线的交点。断面在折点处共享，分界线前后相接。
      const ax = q.p[j*2]-x, az = q.p[j*2+1]-z, ux = q.p[j*2+2]-q.p[j*2], uz = q.p[j*2+3]-q.p[j*2+1];
      const det = sx*uz-sz*ux;
      if (Math.abs(det)<1e-6) continue;
      const off = -(ax*uz-az*ux)/det, v = (ax*sz-az*sx)/det;
      if (v<-.001 || v>1.001 || off<=0 || off>=gap || off>=(r.w+q.w)/2-.64) continue;
      const mine = (off+(r.w-q.w)/2)/2;
      if (Math.min(mine,off-mine)<1.2) continue;
      if (span) {
        const y = span.a[1]+(span.b[1]-span.a[1])*t, other = deckHeight(q.spans![j]!,x-sx*off,z-sz*off);
        if (other===null || Math.abs(other-y)>1.3) continue;
      }
      gap = off;
      middle = -mine;
    }
    return middle;
  };
  return {at,rest:near.filter(s=>!facing.some(q=>q.r===s.r))};
}

/** 取裁剪区间的补集，按里程顺序输出连续段。 */
export function visible(cuts: Interval[], emit: (a: number,b: number)=>void) {
  let start = 0;
  for (const [a,b] of cuts.sort((u,v)=>u[0]-v[0])) {
    if (a>start) emit(start,Math.min(1,a));
    start = Math.max(start,b);
    if (start>=1) return;
  }
  if (start<1) emit(start,1);
}
