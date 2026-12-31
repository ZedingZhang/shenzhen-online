// 在量化并完成桥头、弯道加宽后再给步行和骑行路线留出宽度。
import { Grid } from './lib.mjs';
import { K, lineOffset } from '../src/world/roadShape.ts';

const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);

// 天桥楼梯经常沿地面辅路布置，两条中线没有交点，楼梯外沿和扶手却可能落在车道里。
// 连续梯段整体退到路缘外，所有相接的步道通过节点共用位移，过街点保持不动。
function stairLandings(roads,sections,fixed,shifts,heights,terrain) {
  const grid = new Grid(32);
  for (const [r,s] of sections) for (let i=1; i<r.p.length; i++) {
    const [x,z] = r.p[i-1], [u,v] = r.p[i], L = Math.hypot(u-x,v-z);
    if (L<.01) continue;
    const w = s.w/2+(s.deck?.[i-1] ? .45 : 0), p = w+3;
    grid.add([Math.min(x,u)-p,Math.min(z,v)-p,Math.max(x,u)+p,Math.max(z,v)+p],
      {r,i,x,z,L,w,ux:(u-x)/L,uz:(v-z)/L,deck:s.deck?.[i-1]});
  }
  for (const r of roads) {
    if (r.car || !r.hi || r.crossing) continue;
    for (let i=1; i<r.p.length; i++) {
      if (!r.up[i-1] && !r.up[i]) continue;
      const [x,z] = r.p[i-1], [u,v] = r.p[i], L = Math.hypot(u-x,v-z);
      if (L<.01) continue;
      for (const s of grid.get([Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v)])) {
        if (s.r.n.includes(r.n[i-1]) || s.r.n.includes(r.n[i])) continue;
        const parallel = Math.abs((u-x)*s.ux+(v-z)*s.uz)>.65*L;
        const count = Math.ceil(L/1.5);
        for (let j=0; j<=count; j++) {
          const t = j/count, px = x+(u-x)*t, pz = z+(v-z)*t;
          const along = (px-s.x)*s.ux+(pz-s.z)*s.uz, d = (pz-s.z)*s.ux-(px-s.x)*s.uz;
          const pad = r.steps ? s.w+1 : .25;
          if (along< -pad || along>s.L+pad) continue;
          const e = s.w+r.width/2+.32-Math.abs(d);
          if (e<=.05) continue;
          const k = s.i, top = s.deck ? s.r.y[k-1]+(s.r.y[k]-s.r.y[k-1])*along/s.L : terrain(px,pz);
          const h = r.y[i-1]+(r.y[i]-r.y[i-1])*t-top;
          if (h<.16 || h>4.2) continue;
          if (!parallel && !r.steps && h>3.2 && s.deck) {
            // 斜跨车道的高段按桥底净高修正，不能把横跨道路的天桥横移到一侧。
            for (const k of [i-1,i]) if (!fixed.has(r.n[k]))
              heights.set(r.n[k],Math.max(heights.get(r.n[k]) ?? 0,r.y[k]+4.35-h));
            continue;
          }
          if ((!parallel && !r.steps && L>9) || Math.abs(d)<.4 || e>6) continue;
          const sign = Math.sign(d), delta = {x:-s.uz*sign,z:s.ux*sign,e};
          const ids = r.steps || (r.bridge && r.p.length<=4) ? r.n : [r.n[i-1],r.n[i]];
          for (const id of ids) if (!fixed.has(id) && e>(shifts.get(id)?.e ?? 0)) shifts.set(id,delta);
        }
      }
    }
  }
}

// 走出车道后才起坡。坡脚要让过整幅路宽以及斜接入口处的半幅步道。
function groundEntries(roads,sections,nodes,terrain) {
  const streets = new Map();
  for (const [r,s] of sections) for (let j=0; j<s.n.length; j+=2) {
    const k = s.n[j], id = r.n[k];
    if (r.up[k]) continue;
    const list = streets.get(id) ?? [];
    for (const i of [k-1,k+1]) if (r.p[i] && !r.up[i]) {
      const a = r.p[k], b = r.p[i], L = distance(a,b);
      if (L>.05) list.push({x:(b[0]-a[0])/L,z:(b[1]-a[1])/L,w:s.w/2});
    }
    if (list.length) streets.set(id,list);
  }
  for (const r of roads) if (!r.car && r.hi) {
    const nn = nodes.get(r);
    for (let i=r.n.length-1; i>0; i--) {
      const from = r.up[i] && !r.up[i-1] ? i-1 : r.up[i-1] && !r.up[i] ? i : -1;
      const lanes = streets.get(r.n[from]);
      if (!lanes) continue;
      const a = r.p[from], b = r.p[from===i ? i-1 : i], L = distance(a,b);
      if (L<1) continue;
      const ux = (b[0]-a[0])/L, uz = (b[1]-a[1])/L;
      let run = 0;
      for (const {x,z,w} of lanes) {
        const across = Math.abs(ux*z-uz*x), dot = ux*x+uz*z;
        if (across<.35 || dot<-.8) continue;
        run = Math.max(run,(w+Math.abs(dot)*(r.width/2+.1)+.12)/across);
      }
      if (!run) continue;
      run = Math.min(run,L-.8);
      const p = [a[0]+ux*run,a[1]+uz*run];
      r.p.splice(i,0,p); r.n.splice(i,0,Symbol());
      r.y.splice(i,0,terrain(...p)); r.up.splice(i,0,0);
      for (let j=0; j<nn.length; j+=2) if (nn[j]>=i) nn[j]++;
    }
  }
}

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
  const grid = shoulders(sections), fixed = new Map(), shifts = new Map(), heights = new Map();
  for (const [r,s] of sections) for (const id of r.n) fixed.set(id,Math.max(fixed.get(id) ?? 0,s.w/2+.45));
  stairLandings(roads,sections,fixed,shifts,heights,terrain);
  // 天桥入口在车道里转弯时，退到路缘外的第一块平台要与路口齐平。
  // 否则步道与沥青裁开后，整个高差会挤在转角内侧的几厘米里。
  for (const r of roads) if (r.kind===K.footway && !r.bridge && !r.crossing && r.p.length===2) {
    for (const k of [0,1]) {
      const id = r.n[1-k], width = fixed.get(r.n[k]);
      if (!width || !r.up[k] || fixed.has(id) || !shifts.has(id)) continue;
      if (distance(...r.p)<width && r.y[1-k]>r.y[k]+.5) heights.set(id,r.y[k]);
    }
  }
  const paths = [];
  for (const r of roads) if (!r.car) {
    const samples = [];
    for (let i=0; i<r.p.length; i++) {
      const a = r.p[i-1] ?? r.p[i], b = r.p[i], L = distance(a,b);
      // 长直步道的两端可能都在桥外。只将需要绕过防撞墙的内部点写回地图。
      const rigid = (r.steps || r.bridge) && shifts.has(r.n[i]) && shifts.has(r.n[i-1]);
      const count = r.crossing || rigid ? 1 : Math.max(1,Math.ceil(L/5));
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
          // 转角处楼梯最外侧的扶手也要离开路肩。留出斜接断面的外伸量。
          const raisedTurn = end && y-top>=1.3 && y-top<3.4 && (r.steps || r.bridge);
          if ((!raisedTurn && top-y< -1.3) || top-y>4) continue;
          const d = dx*s.nx+dz*s.nz, reach = Math.min(2,r.width/2)+(raisedTurn ? .52 : .22);
          if (raisedTurn && d<.05) continue;
          if (d>=reach || d< -7) continue;
          const shared = s.r.n.includes(r.n[i-1]) || s.r.n.includes(r.n[i]) || (end && s.r.n.includes(r.n[i+1]));
          // 在同一节点入桥的楼梯和步道只在桥外降坡。斑马线保持原走向。
          const entry = shared && !r.crossing && d<0 && d>=-s.r.width/2-.5 && top>y && top-y<1.6;
          // 桥边最后一小截楼梯有时只剩数厘米，把起坡点移到护栏以外。
          if (shared && end && !r.crossing && d>=-s.r.width/2-.5 && d<1.8 &&
              top-y>=1.4 && top-y<3.1 && (r.steps || r.kind===16))
            heights.set(id,Math.max(heights.get(id) ?? y,top-.48*Math.max(0,d-.12)));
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
      if (!end && !s && !heights.has(id)) continue;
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
  // 跨过架空车道的天桥先完成平移，再核对斜交一侧的桥底净空。
  const overhead = new Map();
  for (const r of roads) if (r.bridge && !r.car && !r.steps && !r.crossing) {
    for (let i=0; i<r.p.length; i++) {
      const [x,z] = r.p[i], id = r.n[i];
      if (fixed.has(id) || !r.up[i]) continue;
      for (const s of grid.get([x,z,x,z])) {
        const dx=x-s.x, dz=z-s.z, t=dx*s.ux+dz*s.uz, across=dx*s.nx+dz*s.nz;
        if (t<-.8 || t>s.L+.8 || across< -s.r.width || across>r.width/2+.55) continue;
        const top = s.r.y[s.i]+(s.r.y[s.i+1]-s.r.y[s.i])*Math.max(0,Math.min(1,t/s.L));
        if (r.y[i]-top>3 && r.y[i]-top<4.4)
          overhead.set(id,Math.max(overhead.get(id) ?? 0,top+4.4));
      }
    }
  }
  for (const r of roads) if (!r.car) for (let i=0; i<r.n.length; i++) {
    const top = overhead.get(r.n[i]);
    if (!top || top<=r.y[i]) continue;
    r.up[i] += top-r.y[i];
    r.y[i] = top;
    r.hi = Math.max(r.hi,r.up[i]);
  }
  groundEntries(roads,sections,nodes,terrain);
  splitLanding(roads,nodes,terrain);
}

// 这两个原图节点分别在下层和上层车道上。中线只相隔 9.4 米，扣掉两侧路肩，
// 可供直梯爬升 5 米的距离只剩 1 米。将这一段单独折回两桥之间的空隙。
// 保留原路宽、两个入口的路网编号和桥面标高，不移动道路，也不改其它步道编号。
function splitLanding(roads,nodes,terrain) {
  const r = roads.find(r=>r.n.at(-2)===11266683326 && r.n.at(-1)===2535192660);
  if (!r || r.kind!==K.footway || r.y.at(-1)-r.y.at(-2)<3) return;
  const nn = nodes.get(r), h = r.y.pop(), y = r.y.at(-1), b = r.p.pop(), a = r.p.at(-1);
  const last = r.n.pop(), end = nn.pop();
  nn.pop();
  r.up.pop();
  r.hi = Math.max(...r.up);
  const path = [a,[2519.5,-3185.5],[2519.6,-3189.9],[2519.7,-3200.6],
    [2517.1,-3200.6],[2517.4,-3185.5],b];
  const levels = [y,y,y,h,h,h,h];
  const up = path.map((p,i)=>levels[i]-terrain(...p));
  const stairs = {...r,kind:K.steps,highway:'steps',steps:true,width:1.3,
    n:[r.n.at(-1),...path.slice(1,-1).map(()=>Symbol()),last],p:path,y:levels,up,hi:Math.max(...up)};
  roads.push(stairs);
  nodes.set(stairs,[0,nn.at(-1),path.length-1,end]);
}
