// 架空步道与车行桥的接缝。渲染、护栏碰撞和行人寻路使用同一组过街口。
import type { Cells, City } from './city';
import { deckHeight, deckPlane, K, type DeckSeg, type Point, type WalkLink } from './roadShape';

/** 半平面裁剪，保留 a*x+b*z+c>=0。 */
export function cut(p: number[], a: number, b: number, c: number) {
  const out: number[] = [];
  for (let i=0,j=p.length-2; i<p.length; j=i,i+=2) {
    const d0 = a*p[j]+b*p[j+1]+c, d1 = a*p[i]+b*p[i+1]+c;
    if ((d0>=-1e-7)!==(d1>=-1e-7)) {
      const t = d0/(d0-d1);
      out.push(p[j]+(p[i]-p[j])*t,p[j+1]+(p[i+1]-p[j+1])*t);
    }
    if (d1>=-1e-7) out.push(p[i],p[i+1]);
  }
  return out;
}

/** 取桥面以内的部分，同时可将互不重叠的外部碎片留作步道。 */
export function clipDeck(p: number[], road: DeckSeg, outside?: number[][]) {
  const corners = [road.a0,road.a1,road.b1,road.b0];
  for (let i=0; i<4 && p.length>=6; i++) {
    const a = corners[i], b = corners[(i+1)%4];
    const x = b[2]-a[2], z = a[0]-b[0], c = -x*a[0]-z*a[2];
    if (outside) {
      const q = cut(p,-x,-z,-c);
      if (q.length>=6) outside.push(q);
    }
    p = cut(p,x,z,c);
  }
  return p;
}

// 步道在桥边结束。保留原三角形的对角线，切口顶点取车行桥的真实横坡。
function fitApproach(path: DeckSeg, roads: DeckSeg[]) {
  const {a,b,a0,a1,b0,b1} = path;
  let parts = [[a,b,b0],[a,b0,a0],[a,a1,b1],[a,b1,b]].map(t=>t.flatMap(v=>[v[0],v[2]]));
  for (const road of roads) {
    const next: number[][] = [];
    for (const p of parts) {
      const outside: number[][] = [], inside = clipDeck(p,road,outside);
      if (inside.length<6) next.push(p);
      else next.push(...outside);
    }
    parts = next;
  }
  const faces = parts.map(p=>{
    const face: Point[] = [];
    for (let i=0; i<p.length; i+=2) {
      const x = p[i], z = p[i+1];
      const base = deckPlane(path,x,z) ?? a[1];
      // 共用断面保持编译时的高度，避免相邻段只在一边抹坡。
      const end = (v: Point,w: Point)=>Math.abs((x-v[0])*(w[2]-v[2])-(z-v[2])*(w[0]-v[0]))<.001;
      let top = -Infinity, nearest = 2;
      for (const road of roads) {
        const h = deckHeight(road,x,z);
        if (h!==null) { top = nearest ? h : Math.max(top,h); nearest = 0; continue; }
        if (end(a0,a1) || end(b0,b1)) continue;
        // 相邻桥跨的裁线有时只相隔几厘米，不能将全部落差挤在这条窄缝中。
        for (const [u,v] of [[road.a0,road.b0],[road.a1,road.b1]]) {
          const dx = v[0]-u[0], dz = v[2]-u[2];
          const t = Math.min(1,Math.max(0,((x-u[0])*dx+(z-u[2])*dz)/(dx*dx+dz*dz || 1)));
          const dist = Math.hypot(x-u[0]-dx*t,z-u[2]-dz*t);
          if (dist>=nearest) continue;
          nearest = dist;
          top = base+(u[1]+(v[1]-u[1])*t-base)*(1-dist/2);
        }
      }
      face.push([x,top>-Infinity ? top : base,z]);
    }
    return face;
  });
  path.joined = { roads, faces };
}

/** 只为明确的斑马线和与车道共用节点的入口开口。天桥投影落在车道上时还要核对高差。 */
export function joinWalks(city: City, grid: Cells<DeckSeg>, zebra: number) {
  const { roads } = city;
  const entries = new Map<number,Set<number>>();
  const connect = (node: number,id: number) => {
    let ids = entries.get(node);
    if (!ids) entries.set(node,ids=new Set());
    ids.add(id);
  };
  for (const r of roads) if (r.kind<K.pedestrian && r.deck) {
    for (let j=0; j<r.n.length; j+=2) {
      const i = r.n[j];
      if (r.deck[i] || r.deck[i-1]) connect(r.n[j+1],r.id);
    }
  }
  // 斑马线的端点有时还在加宽的路肩上，开口须接通紧邻的下一段步道。
  for (const r of roads) if (r.crossing && r.n.length>=6) {
    for (const i of [1,r.n.length-1]) {
      const next = i===1 ? i+2 : i-2;
      for (const car of entries.get(r.n[next]) ?? []) connect(r.n[i],car);
    }
  }
  const near = new Set<DeckSeg>();
  for (const r of roads) {
    if (r.kind<K.pedestrian || (!r.spans && !r.crossing && !r.n.some((id,i)=>i%2 && entries.has(id)))) continue;
    const ground = (i: number): Point => {
      const x = r.p[i*2], z = r.p[i*2+1];
      return [x,city.ground(x,z)+.02,z];
    };
    let station = 0;
    for (let i=0; i<r.p.length/2-1; i++) {
      const start = station, path = r.spans?.[i];
      const a = path?.a ?? ground(i), b = path?.b ?? ground(i+1);
      const L = Math.hypot(b[0]-a[0],b[2]-a[2]), half = r.crossing ? zebra/2 : r.w/2+.08;
      station += L;
      if (L<.01) continue;
      const box = path?.box ?? [Math.min(a[0],b[0])-half,Math.min(a[2],b[2])-half,
        Math.max(a[0],b[0])+half,Math.max(a[2],b[2])+half];
      const link: WalkLink = {a,b,L,half,station:r.crossing ? start : undefined};
      const ux = (b[0]-a[0])/L, uz = (b[2]-a[2])/L;
      const joins: DeckSeg[] = [];
      near.clear();
      for (const d of grid.near(box[0]-1,box[1]-1,box[2]+1,box[3]+1,near)) {
        const car = roads[d.road];
        if (car.kind>=K.pedestrian || car.kind<=K.trunk || car.kind===K.motorwayLink || car.kind===K.trunkLink) continue;
        if (d.box[0]>box[2]+1 || d.box[1]>box[3]+1 || d.box[2]<box[0]-1 || d.box[3]<box[1]-1) continue;
        if (!r.crossing) {
          let shared = false;
          for (let j=0; j<r.n.length; j+=2) {
            const k = r.n[j]*2;
            if (Math.hypot(r.p[k]-a[0],r.p[k+1]-a[2])>d.reach*2+L) continue;
            if (entries.get(r.n[j+1])?.has(car.id)) { shared = true; break; }
          }
          if (!shared) continue;
        }
        const dx = uz*half, dz = -ux*half;
        const p = clipDeck([a[0]+dx,a[2]+dz,a[0]-dx,a[2]-dz,b[0]-dx,b[2]-dz,b[0]+dx,b[2]+dz],d);
        if (p.length<6) continue;
        let x = 0, z = 0;
        for (let j=0; j<p.length; j+=2) { x+=p[j]; z+=p[j+1]; }
        x *= 2/p.length; z *= 2/p.length;
        const y = deckHeight(d,x,z), t = ((x-a[0])*ux+(z-a[2])*uz)/L;
        if (y===null || Math.abs(y-a[1]-(b[1]-a[1])*t)>(path ? 1.6 : .55)) continue;
        if (!d.walks?.includes(link)) (d.walks ??= []).push(link);
        // 人行入口正好落在两个桥跨的分界上时，斜接的下一段墙也要给行人留出半径。
        if (!r.crossing && car.spans) {
          const k = car.spans.indexOf(d);
          for (const seg of [car.spans[k-1],car.spans[k+1]]) if (seg && !seg.walks?.includes(link))
            (seg.walks ??= []).push(link);
        }
        // 大转角的外缘可能擦到另一幅较低的路面，不能把这幅路的高度带到步道内弯。
        if (path && a[1]+(b[1]-a[1])*t-y>.75 &&
            deckHeight(d,a[0],a[2])===null && deckHeight(d,b[0],b[2])===null) continue;
        joins.push(d);
      }
      if (!path) continue;
      // 矩形通道只用来认定通行入口。斜接和急弯的实际三角形常多伸进相邻桥跨一角。
      // 这些碎片也应让出沥青，但不能因此另开一处过街口。
      for (const d of near) {
        if (roads[d.road].kind>=K.pedestrian || joins.includes(d) || d.box[0]>box[2] || d.box[1]>box[3] ||
            d.box[2]<box[0] || d.box[3]<box[1]) continue;
        const p = clipDeck([path.a0,path.a1,path.b1,path.b0].flatMap(v=>[v[0],v[2]]),d);
        if (p.length<6) continue;
        let x=0,z=0;
        for (let j=0; j<p.length; j+=2) { x+=p[j]; z+=p[j+1]; }
        x*=2/p.length; z*=2/p.length;
        const h = deckPlane(path,x,z), y = deckHeight(d,x,z);
        if (h===null || y===null) continue;
        const shared = joins.some(o=>o.road===d.road) || r.crossing;
        if (Math.abs(h-y)>(shared ? 1.55 : .8)) continue;
        // 已接通的楼梯入口可能同时压在支路的加宽路肩上。仅在入口的同层重叠区连通两个开口。
        if (!r.crossing && r.kind===K.steps && roads[d.road].kind===K.service &&
            joins.some(q=>q.walks?.includes(link)) && !d.walks?.includes(link))
          (d.walks ??= []).push(link);
        joins.push(d);
      }
      if (joins.length) fitApproach(path,joins);
    }
  }
  // 斑马线尽头的丁字接缝也要贴合横向步道。优先贯通长路，避免相互引用。
  const ends = roads.filter(r=>r.crossing && r.spans).sort((a,b)=>b.len-a.len);
  for (const r of ends) for (const i of [0,r.p.length/2-2]) {
    const path = r.spans?.[i];
    if (!path?.joined) continue;
    const end = i===0 ? path.a : path.b;
    const contacts = [];
    for (const d of grid.at(end[0],end[2])) {
      const other = roads[d.road];
      if (other.kind<K.pedestrian || (other.crossing && other.len<=r.len)) continue;
      const y = deckHeight(d,end[0],end[2]);
      if (y!==null && Math.abs(end[1]-y)<1) contacts.push(d);
    }
    // 只有横向步道高出入口时才需要消除台阶。较低的支路已被入口自然盖住。
    if (!contacts.length) continue;
    const ux = (path.b[0]-path.a[0])/path.L, uz = (path.b[2]-path.a[2])/path.L;
    const raised = contacts.filter(d=>{
      for (const s of [0,.5,1,1.5,2]) for (const side of [0,-.85,.85]) {
        const x = end[0]+ux*(i===0 ? s : -s)-uz*side, z = end[2]+uz*(i===0 ? s : -s)+ux*side;
        const h = deckHeight(d,x,z), y = deckHeight(path,x,z);
        if (h!==null && y!==null && h-y>.35) return true;
      }
      return false;
    });
    if (raised.length) fitApproach(path,[...path.joined.roads,...raised]);
  }
}

/** 将墙体沿步道纵、横方向分别裁剪。端部留出行人半径和防撞墙厚度。 */
function cutLine(p: Point,q: Point,x: number,z: number,dx: number,dz: number,half: number,cap: number) {
  const L = Math.hypot(dx,dz);
  if (L<.01) return;
  let lo = 0, hi = 1;
  const clip = (u: number,v: number,min: number,max: number) => {
    const start = (p[0]-x)*u+(p[2]-z)*v, delta = (q[0]-p[0])*u+(q[2]-p[2])*v;
    if (Math.abs(delta)<1e-8) return start>=min && start<=max;
    const a = (min-start)/delta, b = (max-start)/delta;
    lo = Math.max(lo,Math.min(a,b)); hi = Math.min(hi,Math.max(a,b));
    return lo<hi;
  };
  if (clip(dx/L,dz/L,-cap,L+cap) && clip(-dz/L,dx/L,-half,half)) return [lo,hi] as [number,number];
}

export function walkCuts(road: DeckSeg, p: Point, q: Point, cuts: [number,number][]) {
  if (!road.walks) return;
  for (const {a,b,half} of road.walks) {
    const cut = cutLine(p,q,a[0],a[2],b[0]-a[0],b[2]-a[2],half+.2,1);
    if (cut) cuts.push(cut);
  }
}

/** 步行桥的栏杆在岔路、台阶和斑马线处也须断开。平行的外缘和桥下通道仍保留栏杆。 */
export function railCuts(city: City, path: DeckSeg, p: Point, q: Point, cuts: [number,number][]) {
  const x0 = Math.min(p[0],q[0]), z0 = Math.min(p[2],q[2]), x1 = Math.max(p[0],q[0]), z1 = Math.max(p[2],q[2]);
  const ux = q[0]-p[0], uz = q[2]-p[2], L = Math.hypot(ux,uz);
  for (const id of city.roadsIn(x0,z0,x1,z1)) {
    const r = city.roads[id], half = r.w/2;
    if (r.kind<K.pedestrian || id===path.road) continue;
    for (let i=0; i+3<r.p.length; i+=2) {
      const x = r.p[i], z = r.p[i+1], a = r.p[i+2], b = r.p[i+3], dx = a-x, dz = b-z;
      if (Math.min(x,a)>x1+half || Math.max(x,a)<x0-half || Math.min(z,b)>z1+half || Math.max(z,b)<z0-half) continue;
      const parallel = Math.abs(dx*uz-dz*ux)<.15*L*Math.hypot(dx,dz);
      const cut = cutLine(p,q,x,z,dx,dz,parallel ? half*.55 : half,.08);
      if (!cut) continue;
      const det = ux*dz-uz*dx;
      const t = Math.abs(det)<1e-6 ? (cut[0]+cut[1])/2 :
        Math.max(cut[0],Math.min(cut[1],((x-p[0])*dz-(z-p[2])*dx)/det));
      const px = p[0]+ux*t, pz = p[2]+uz*t;
      const other = r.spans?.[i/2];
      const y = other ? deckHeight(other,px,pz) ?? other.a[1]+(other.b[1]-other.a[1])*
        Math.max(0,Math.min(1,((px-x)*dx+(pz-z)*dz)/(dx*dx+dz*dz))) : city.ground(px,pz)+.15;
      const h = deckHeight(path,px,pz) ?? p[1]+(q[1]-p[1])*t;
      if (Math.abs(y-h)<1.7) cuts.push(cut);
    }
  }
}
