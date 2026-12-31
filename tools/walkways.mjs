// 在量化并完成桥头、弯道加宽后再给步行和骑行路线留出宽度。
import { Grid } from './lib.mjs';
import { lineOffset } from '../src/world/roadShape.ts';

const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
function shoulders(sections) {
  const grid = new Grid(36);
  for (const [r,s] of sections) if (s.deck) {
    const edge = (i,sign) => {
      const off = lineOffset(s,i,sign*(s.w/2+.45));
      return [s.p[i*2]+off*s.side[2*i],s.p[i*2+1]+off*s.side[2*i+1]];
    };
    for (let i=0; i<s.deck.length; i++) if (s.deck[i]) for (const sign of [-1,1]) {
      const [x,z] = edge(i,sign), [u,v] = edge(i+1,sign), L = Math.hypot(u-x,v-z);
      if (L<.05) continue;
      const ux = (u-x)/L, uz = (v-z)/L;
      grid.add([Math.min(x,u)-8,Math.min(z,v)-8,Math.max(x,u)+8,Math.max(z,v)+8],
        {r,i,x,z,ux,uz,L,nx:-uz*sign,nz:ux*sign});
    }
  }
  return grid;
}

export function spaceWalks(roads,sections,nodes,terrain) {
  const grid = shoulders(sections), fixed = new Set(), shifts = new Map(), heights = new Map();
  for (const r of sections.keys()) for (const id of r.n) fixed.add(id);
  const paths = [];
  for (const r of roads) if (!r.car) {
    const samples = [];
    for (let i=0; i<r.p.length; i++) {
      const a = r.p[i-1] ?? r.p[i], b = r.p[i], L = distance(a,b);
      // 长直步道的两端可能都在桥外。只将需要绕过防撞墙的内部点写回地图。
      const count = r.crossing ? 1 : Math.max(1,Math.ceil(L/5));
      for (let j=1; j<=count; j++) {
        const t = j/count, end = j===count, id = end ? r.n[i] : Symbol();
        const p = end ? b : [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
        const up = end ? r.up[i] : r.up[i-1]+(r.up[i]-r.up[i-1])*t;
        const y = end ? r.y[i] : up ? r.y[i-1]+(r.y[i]-r.y[i-1])*t : terrain(...p);
        samples.push({id,i,p,end,y,up});
        if (fixed.has(id)) continue;
        const [x,z] = p;
        for (const s of grid.get([x,z,x,z])) {
          const dx = x-s.x, dz = z-s.z, along = dx*s.ux+dz*s.uz;
          if (along<-.6 || along>s.L+.6) continue;
          const v = Math.max(0,Math.min(1,along/s.L)), k = s.i;
          const top = s.r.y[k]+(s.r.y[k+1]-s.r.y[k])*v;
          if (top-y< -1.3 || top-y>4) continue;
          const d = dx*s.nx+dz*s.nz, reach = Math.min(2,r.width/2)+.22;
          if (d>=reach || d< -7) continue;
          const shared = s.r.n.includes(r.n[i-1]) || s.r.n.includes(r.n[i]) || (end && s.r.n.includes(r.n[i+1]));
          // 在同一节点入桥的楼梯和步道只在桥外降坡。斑马线保持原走向。
          const entry = shared && !r.crossing && d<0 && d>=-2 && top>y;
          if (entry || (Math.abs(d)<1.8 && Math.abs(top-y)<1.4 &&
              (shared || (r.crossing && r.n.some(n=>s.r.n.includes(n)))))) {
            const h = y+(top-y)*(1-Math.max(0,d)/1.8);
            heights.set(id,Math.max(heights.get(id) ?? -Infinity,h));
          }
          if (r.crossing || top-y>3.15) continue;
          const center = s.r.p[k], side = (x-center[0])*s.nx+(z-center[1])*s.nz;
          if (side<.5) continue;
          const before = end ? r.p[i-1] ?? p : a, after = end ? r.p[i+1] ?? p : b;
          const dot = Math.abs((after[0]-before[0])*s.ux+(after[1]-before[1])*s.uz);
          if (dot<distance(before,after)*.65 && (shared || (!r.bridge && d<-.55))) continue;
          const e = reach-d;
          if (e<.08 || e<=(shifts.get(id)?.e ?? 0)) continue;
          shifts.set(id,{x:s.nx,z:s.nz,e});
        }
      }
    }
    paths.push({r,samples});
  }
  // 在相连的步道内渐变偏移，不移动与车道共用的路口。
  for (const {samples} of paths) for (const dir of [-1,1]) {
    for (let i=dir<0 ? samples.length-1 : 0; samples[i+dir]; i+=dir) {
      const a = samples[i], b = samples[i+dir], shift = shifts.get(a.id);
      if (!shift || fixed.has(b.id)) continue;
      const e = shift.e-.35*distance(a.p,b.p);
      if (e>(shifts.get(b.id)?.e ?? .08)) shifts.set(b.id,{...shift,e});
    }
  }
  for (const {r,samples} of paths) {
    if (!samples.some(v=>shifts.has(v.id) || heights.has(v.id))) continue;
    const indices = [];
    r.p = []; r.n = []; r.y = []; r.up = [];
    for (const {id,i,p,end,y,up} of samples) {
      const s = shifts.get(id);
      if (!end && !s) continue;
      if (end) indices[i] = r.p.length;
      const q = s ? [p[0]+s.x*s.e,p[1]+s.z*s.e] : p;
      const ground = terrain(...q), h = heights.get(id) ?? (up ? y : ground);
      r.n.push(id); r.p.push(q);
      r.up.push(h-ground>.2 ? h-ground : 0);
      r.y.push(h-ground>.2 ? h : ground);
    }
    r.hi = Math.max(...r.up);
    r.flat = r.bridge && !r.hi;
    const nn = nodes.get(r);
    for (let i=0; i<nn.length; i+=2) nn[i] = indices[nn[i]];
  }
}
