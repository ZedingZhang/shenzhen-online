// 路网节点只连接两条中线。桥面有宽度，支路需要到主路的外缘才开始下坡。
import { Grid } from './lib.mjs';
import { CAR_AXLES, BUS_AXLES } from '../src/world/vehicleSize.ts';
import { K, deckHeight, deckPlane, deckSegment, fitLanding, laneCount, laneEdges } from '../src/world/roadShape.ts';

// 用桥面自己的三角形求里程权重。弯道的内、外边长不同，不能用中线投影代替。
function station(d) {
  const at = (p,t) => [p[0],t,p[2]];
  return {...d,a:at(d.a,0),a0:at(d.a0,0),a1:at(d.a1,0),
    b:at(d.b,1),b0:at(d.b0,1),b1:at(d.b1,1)};
}

// 每个三角形有自己的纵坡。取两条断面之间最短的垂直距离，防止内弯收成台阶。
function innerRun({a,b,a0,a1,b0,b1,L}) {
  const run = (c,p,q) => {
    const dx = p[0]-c[0], dz = p[2]-c[2];
    return Math.abs(dx*(q[2]-c[2])-dz*(q[0]-c[0]))/(Math.hypot(dx,dz) || 1);
  };
  return Math.max(.15*L,Math.min(L,run(a,a0,b0),run(a,a1,b1),run(b,b0,a)));
}

export function fitJunctions(roads,sections,ground) {
  const nodes = new Map(), grid = new Grid(32), city = {ground}, spans = [], limits = [];
  for (const [r,s] of sections) if (s.deck) {
    s.y = r.y.slice();
    for (let i=0; i<s.deck.length; i++) if (s.deck[i]) {
      const d = deckSegment(city,s,i,s.w/2+.45);
      if (!d) continue;
      const node = k => {
        const id = r.n[k];
        if (nodes.has(id)) return nodes.get(id);
        const y = r.y[k], base = ground(...r.p[k]);
        // 不随意抬起地面路口。单条引道内的坡脚可向后移一个断面。
        const fixed = !r.up[k] && ((!r.bridge && r.kind!==8) || s.n.some((v,j)=>!(j%2) && v===k));
        const p = {y,base,initial:y,min:fixed ? y : Math.max(base,r.roof?.[k] ?? -Infinity,y-(r.kind===8 ? 1.6 : 1.25)),max:fixed ? y : y+(r.kind===8 ? 2.2 : 1.35)};
        if (!r.up[k] && !fixed) for (const j of [k-1,k+1]) if (r.p[j] && !r.up[j]) {
          const length = Math.hypot(r.p[j][0]-r.p[k][0],r.p[j][1]-r.p[k][1]);
          // 未加密的长地面段不能整段变成坡道，抬高一端会让桥板在几十米外切进主路。
          const junction = s.n.some((v,i)=>!(i%2) && v===j);
          if (!r.bridge && length>(junction ? 12 : 24)) p.max = y;
          else p.max = Math.max(y,Math.min(p.max,r.y[j]+length*(r.kind===8 ? .14 : .075)));
        }
        nodes.set(id,p);
        return p;
      };
      const a = node(i), b = node(i+1);
      const seg = {r,s,d,i,a,b,station:station(d)};
      grid.add(d.box,seg);
      spans.push(seg);
      // 急弯按内侧轮迹长度限坡，避免中线平顺但内侧车轮爬上陡坎。
      const grade = r.kind===8 ? .17 : r.kind>=11 ? .095 : r.kind<=2 ? .06 : .08;
      const limit = Math.min((r.kind===8 ? .175 : r.kind<=3 || r.kind>=9 ? .105 : .14)*innerRun(d),Math.max(Math.abs(a.y-b.y),grade*d.L));
      limits.push({a,b,max:limit});
    }
  }
  const ties = [];
  // 桥头扫过另一条地面车道时，把坡脚留在路口以外。采到外侧车轮而非人行道。
  for (const [r,s] of sections) for (let i=0; i+3<s.p.length; i+=2) {
    if (s.deck?.[i/2]) continue;
    const x = s.p[i], z = s.p[i+1], u = s.p[i+2], v = s.p[i+3], pad = s.w;
    const x0 = Math.min(x,u)-pad, z0 = Math.min(z,v)-pad, x1 = Math.max(x,u)+pad, z1 = Math.max(z,v)+pad;
    for (const t of grid.get([x0,z0,x1,z1])) {
      const box = t.d.box;
      if (t.r===r || x0>box[2] || z0>box[3] || x1<box[0] || z1<box[1]) continue;
      for (const w of [0,s.w/2-.75,.75-s.w/2,s.w/2-1.5,1.5-s.w/2]) {
        const ax = x+s.side[i]*w, az = z+s.side[i+1]*w, dx = u+s.side[i+2]*w-ax, dz = v+s.side[i+3]*w-az;
        const count = Math.max(1,Math.ceil(Math.hypot(dx,dz)/.55));
        for (let j=0; j<=count; j++) {
          const px = ax+dx*j/count, pz = az+dz*j/count;
          const b = deckPlane(t.station,px,pz);
          if (b===null) continue;
          const floor = ground(px,pz)+.02;
          const diff = deckPlane(t.d,px,pz)-floor;
          if (diff>5.9 || diff<-.25 || (diff>1.75 && diff<3.1)) continue;
          const terms = [[t.a,1-b],[t.b,b]].filter(([p])=>p.min!==p.max);
          const norm = terms.reduce((sum,[,w])=>sum+w*w,0);
          if (norm>.004) ties.push({s:t,x:px,z:pz,floor,terms,diff,norm,separate:diff>3.1,landing:diff<=1.75});
        }
      }
    }
  }
  const match = (s,t,x,z) => {
    const u = deckPlane(s.station,x,z), v = deckPlane(t.station,x,z);
    if (u===null || v===null) return;
    const h = deckPlane(s.d,x,z), k = deckPlane(t.d,x,z);
    const gap = Math.abs(h-k);
    if (gap>6.8 || (gap>1.65 && gap<3.2)) return;
    const terms = new Map();
    for (const [p,w] of [[s.a,1-u],[s.b,u],[t.a,v-1],[t.b,-v]]) {
      if (p.min!==p.max) terms.set(p,(terms.get(p) ?? 0)+w);
    }
    let norm = 0;
    for (const w of terms.values()) norm += w*w;
    if (norm>.004) ties.push({s,t,x,z,terms:[...terms],diff:h-k,norm,separate:gap>3.2});
  };
  for (const s of spans) {
    const {d} = s;
    for (const t of grid.get(d.box)) {
      if ((s.r===t.r && Math.abs(s.i-t.i)<=1) || t.d.box[2]<d.box[0] || t.d.box[0]>d.box[2] ||
          t.d.box[3]<d.box[1] || t.d.box[1]>d.box[3]) continue;
      for (const [a,b] of [[d.a0,d.b0],[d.a1,d.b1],[d.a0,d.a1],[d.b0,d.b1]]) {
        const count = Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[2]-a[2])/.55));
        for (let j=0; j<=count; j++) {
          const u = j/count;
          match(s,t,a[0]+u*(b[0]-a[0]),a[2]+u*(b[2]-a[2]));
        }
      }
    }
  }
  const adjust = (p,delta) => { p.y = Math.max(p.min,Math.min(p.max,p.y+delta)); };
  const passes = 120;
  for (let pass=0; pass<passes; pass++) {
    // 低引道的横坡随离地高度变化。每几轮用实际的断面重新校准，避免只对齐中线。
    if (pass && !(pass%12)) {
      for (const {s,i,a,b} of spans) { s.y[i] = a.y; s.y[i+1] = b.y; }
      for (const seg of spans) seg.d = deckSegment(city,seg.s,seg.i,seg.d.hw);
      for (const tie of ties) {
        const {s,t,x,z,terms,floor} = tie;
        const g = floor ?? ground(x,z)+.02;
        tie.diff = Math.max(g,deckPlane(s.d,x,z))-(t ? Math.max(g,deckPlane(t.d,x,z)) : g);
        for (const [p,w] of terms) tie.diff -= w*(p.y-p.initial);
      }
    }
    for (const {terms,diff,norm,separate,landing} of ties) {
      let error = diff;
      for (const [p,w] of terms) error += w*(p.y-p.initial);
      if (landing && error<.03) continue;
      if (separate ? Math.abs(error)>=4.55 : Math.abs(error)<.015) continue;
      const reduce = 1-.85*pass/passes;
      const step = reduce*(landing ? .55 : separate ? .36 : Math.min(.45,Math.abs(error)*2.5))*(error-Math.sign(diff)*(separate ? 4.55 : 0))/Math.max(norm,.12);
      for (const [p,w] of terms) adjust(p,-w*step);
    }
    for (const {a,b,max} of limits) {
      const diff = b.y-a.y;
      if (Math.abs(diff)<=max) continue;
      const step = 1.32*(diff-Math.sign(diff)*max)/(a.min===a.max || b.min===b.max ? 1 : 2);
      adjust(a,step); adjust(b,-step);
    }
  }
  // 只有整条普通道路都低于十厘米时才贴地，匝道中间的浅凹不能单独挖断。
  // 连在同一节点上的短支路共用这个落地点。
  const flush = new Set();
  for (const r of roads) if (r.car && !r.bridge && !r.roof && r.hi && r.n.every((id,i)=>{
    const p = nodes.get(id);
    return (p ? p.y-p.base : r.up[i])<=.1;
  })) for (const id of r.n) flush.add(id);
  for (const r of roads) {
    for (let i=0; i<r.n.length; i++) {
      const p = nodes.get(r.n[i]);
      if (!p || (p.initial===p.y && !flush.has(r.n[i]))) continue;
      const up = !flush.has(r.n[i]) && p.y-p.base>.07 ? p.y-p.base : 0;
      r.y[i] = p.base+up;
      r.up[i] = up;
    }
    r.hi = Math.max(...r.up);
    r.flat = r.bridge && !r.hi;
  }
}

// 同一断面前后两跨共用一对边点。只改左右横坡，中线的标高、落地断面和上一层桥不动。
// 使用输出地图的量化精度，在编译期间求解，游戏加载时只需套用稀疏的标高修正。
export function fitShoulders(sections,ground) {
  const grid = new Grid(32), street = new Grid(32), floor = (x,z)=>ground(x,z)+.02;
  const original = new Map(), corners = [];
  for (const [r,s] of sections) {
    const {p,w} = s;
    s.spans = [];
    if (s.deck) s.y = Float32Array.from(r.y,v=>Math.round(v*100)/100);
    for (let i=0; 2*i+3<p.length; i++) {
      if (!s.deck?.[i]) {
        const x=p[i*2], z=p[i*2+1], u=p[i*2+2], v=p[i*2+3], hw=w/2;
        street.add([Math.min(x,u)-hw,Math.min(z,v)-hw,Math.max(x,u)+hw,Math.max(z,v)+hw],
          {s,x,z,dx:u-x,dz:v-z,hw});
        continue;
      }
      const d = deckSegment({ground},s,i,w/2+.45);
      if (!d) continue;
      fitLanding(d,floor,r.flat,!s.deck[i-1],!s.deck[i+1]);
      const prev = s.spans[i-1];
      if (prev) { d.a0 = prev.b0; d.a1 = prev.b1; }
      s.spans[i] = d;
      const edges = [[d.a0,d.b0],[d.a1,d.b1]];
      if (!i) edges.push([d.a0,d.a],[d.a1,d.a]);
      if (i+2===p.length/2) edges.push([d.b0,d.b],[d.b1,d.b]);
      grid.add(d.box,{s,d,edges});
    }
    for (let i=0; i<=s.spans.length; i++) {
      const a=s.spans[i-1], b=s.spans[i];
      if (!a && !b) continue;
      for (const side of [0,1]) {
        const p = a ? (side ? a.b1 : a.b0) : (side ? b.a1 : b.a0);
        if ((!a && i) || (!b && i+1!==s.p.length/2) || r.flat) continue;
        original.set(p,p[1]);
        corners.push({s,p,r,index:2*i+side,low:a?.floor || b?.floor});
      }
    }
  }

  // 支路两侧先按主路纵坡找平，分轮同步更新，结果不受道路枚举顺序影响。
  for (let pass=0; pass<2; pass++) {
    const changes = new Map();
    for (const {s,p,low} of corners) {
      const [x,y,z] = p, box = [x,z,x,z];
      let sum=0, n=0;
      for (const other of grid.get(box)) {
        if (other.s===s) continue;
        const h = deckHeight(other.d,x,z);
        if (h===null || Math.abs(h-y)>.45) continue;
        sum+=h; n++;
      }
      let h = n && Math.abs(sum/n-y)>=.02 ? y+.8*(sum/n-y) : y;
      if (pass && low) {
        const lift = h-floor(x,z);
        if (lift>=.06 && lift<=.32) for (const o of street.get(box)) {
          if (o.s===s) continue;
          const t = Math.min(1,Math.max(0,((x-o.x)*o.dx+(z-o.z)*o.dz)/(o.dx*o.dx+o.dz*o.dz || 1)));
          if (Math.hypot(x-o.x-o.dx*t,z-o.z-o.dz*t)>o.hw) continue;
          h-=Math.min(.085,lift*.78);
          break;
        }
      }
      if (h!==y) changes.set(p,h);
    }
    for (const [p,y] of changes) p[1] = y;
  }

  const ties = edgeCrossings(sections,grid,ground,original);
  const min = new Map(corners.map(({p})=>[p,p[1]-.14]));
  for (let pass=0; pass<5; pass++) for (const {d,road,X,Z,base,a,b,l,r,norm} of ties) {
    const gap = deckHeight(d,X,Z)-(road ? deckHeight(road,X,Z) : base);
    if (gap<=.03) continue;
    const step = (gap-.025)/norm;
    if (l) a[1] = Math.max(min.get(a),a[1]-l*step);
    if (r) b[1] = Math.max(min.get(b),b[1]-r*step);
  }
  for (const {p,r,index} of corners) {
    const mm = Math.round((p[1]-original.get(p))*1000);
    if (mm) (r.offsets ??= []).push(index,mm);
  }
}

const carTracks = [0,-CAR_AXLES.halfTrack,CAR_AXLES.halfTrack];
const busTracks = [...carTracks,-BUS_AXLES.halfTrack,BUS_AXLES.halfTrack];

// 斜交时两个顶点可能都在路外。逐车道求中线和各车型轮迹与桥板侧边、端部的交点。
function edgeCrossings(sections,grid,ground,movable) {
  const ties = [];
  for (const s of sections.values()) {
    const {p,side,w} = s, offsets = [];
    for (const dir of [1,-1]) for (let lane=0; lane<laneCount(s,dir); lane++) {
      const [left,right] = laneEdges(s,dir,lane);
      for (const wheel of s.kind<=K.tertiary ? busTracks : carTracks) offsets.push(dir*((left+right)/2+wheel));
    }
    for (let k=0; k+3<p.length; k+=2) {
      const x0=Math.min(p[k],p[k+2])-w, z0=Math.min(p[k+1],p[k+3])-w;
      const x1=Math.max(p[k],p[k+2])+w, z1=Math.max(p[k+1],p[k+3])+w;
      const road = s.spans[k/2];
      for (const {d,edges} of grid.get([x0,z0,x1,z1])) {
        if (d===road || d.grounded || d.box[0]>x1 || d.box[1]>z1 || d.box[2]<x0 || d.box[3]<z0) continue;
        for (const off of offsets) {
          const x=p[k]+side[k]*off, z=p[k+1]+side[k+1]*off;
          const dx=p[k+2]+side[k+2]*off-x, dz=p[k+3]+side[k+3]*off-z;
          for (const [a,b] of edges) {
            const ux=b[0]-a[0], uz=b[2]-a[2], det=dx*uz-dz*ux;
            if (Math.abs(det)<1e-6) continue;
            const px=a[0]-x, pz=a[2]-z, t=(px*uz-pz*ux)/det, u=(px*dz-pz*dx)/det;
            if (t<0 || t>1 || u<0 || u>1) continue;
            const X=x+dx*t, Z=z+dz*t, h=deckHeight(d,X,Z), base=ground(X,Z);
            const top=road ? deckHeight(road,X,Z) : base;
            if (h===null || top===null || Math.abs(h-top)>.25) continue;
            const l=movable.has(a) ? 1-u : 0, r=movable.has(b) ? u : 0;
            ties.push({d,road,X,Z,base,a,b,l,r,norm:Math.max(.025,l*l+r*r)});
          }
        }
      }
    }
  }
  return ties;
}
