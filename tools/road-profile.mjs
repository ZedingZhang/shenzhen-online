// 道路纵断面。加密点只参与净空及放坡计算，不生成路口，也不改变原有的寻路节点编号。
import { CELL, GW, GH, X0, Z0, Grid, inRing } from './lib.mjs';
import { CAR_SIZE } from '../src/world/vehicleSize.ts';

const distance = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1]);

// 一个湖的所有等高水格共用一个标高。山腰相邻水塘的原始高程有时相差十多米，
// 同时锁定它们会使两者之间仅一格宽的道路无解。海面和低地水位仍然固定。
function waterLevels(heights,water) {
  const level = new Int32Array(heights.length).fill(-1);
  const weight = new Float32Array(heights.length).fill(1);
  for (let i=0; i<heights.length; i++) {
    if (!water[i] || water[i]===2 || heights[i]<3.21) {
      if (water[i]) weight[i] = 0;
      level[i] = i;
      continue;
    }
    if (level[i]!==-1) continue;
    level[i] = i;
    const lake = [i];
    for (const k of lake) for (const j of [k-GW,k+GW,k-1,k+1]) {
      if (level[j]!==-1 || water[j]!==1 || heights[j]!==heights[i]) continue;
      if (Math.abs(j%GW-k%GW)>1) continue;
      level[j] = i;
      lake.push(j);
    }
    weight[i] = 1/(12*Math.max(20,lake.length));
  }
  return {level,weight};
}

/** 只整平车道经过的陡坡网格，限制沿街纵坡和横坡，避免山地高程在路中央形成尖峰。
 * 在原地形网格上处理，路旁建筑、轮胎、道路和人行道不会各自得到一份高程。 */
export function gradeTerrain(roads, heights, water) {
  const original = heights.slice(), cells = new Map();
  const land = new Set();
  for (const r of roads) if (r.car && !r.layer && !r.bridge) for (const id of r.n) land.add(id);
  for (const r of roads) {
    if (!r.car) continue;
    const bridge = (r.layer || r.bridge) && r.kind!==8;
    const express = r.kind<=1 || r.kind===9 || r.kind===10;
    const start = bridge && (express || land.has(r.n[0])), finish = bridge && (express || land.has(r.n.at(-1)));
    if (bridge && !start && !finish) continue;
    const limit = r.kind<=3 || r.kind>=9 ? .09 : r.kind===8 ? .18 : .14;
    for (let i=1; i<r.p.length; i++) {
      const [x,z] = r.p[i-1], dx = r.p[i][0]-x, dz = r.p[i][1]-z;
      const length = Math.hypot(dx,dz);
      if (!length) continue;
      const ux = dx/length, uz = dz/length, steps = Math.ceil(length/CELL);
      // 用整幅道路与网格的相交范围。只隔几米取点会遗漏斜穿网格角落的外侧车轮。
      const reach = r.width/2+.5, radius = CELL/2*(Math.abs(ux)+Math.abs(uz));
      for (let j=0; j<steps; j++) {
        const x0=x+dx*j/steps, x1=x+dx*(j+1)/steps, z0=z+dz*j/steps, z1=z+dz*(j+1)/steps;
        // 车道刚上桥时两侧仍贴着地形。只整平桥头，保留桥下山谷。
        if (bridge && !(start && distance(r.p[0],[x0,z0])<CELL*6) &&
            !(finish && distance(r.p.at(-1),[x1,z1])<CELL*6)) continue;
        const a0=Math.max(0,Math.floor((Math.min(x0,x1)-reach-X0)/CELL));
        const a1=Math.min(GW-2,Math.floor((Math.max(x0,x1)+reach-X0)/CELL));
        const b0=Math.max(0,Math.floor((Math.min(z0,z1)-reach-Z0)/CELL));
        const b1=Math.min(GH-2,Math.floor((Math.max(z0,z1)+reach-Z0)/CELL));
        for (let b=b0; b<=b1; b++) for (let a=a0; a<=a1; a++) {
          const px=X0+(a+.5)*CELL-x, pz=Z0+(b+.5)*CELL-z, along=px*ux+pz*uz;
          if (along< -radius-reach || along>length+radius+reach || Math.abs(px*uz-pz*ux)>radius+reach) continue;
          const k = b*GW+a, prior = cells.get(k);
          if (!prior || prior.limit>limit) cells.set(k,{ux,uz,limit});
        }
      }
    }
  }
  // 高程数据在山坡往往只有一个网格点突起或下陷。先平滑道路内部的孤立折点，
  // 不将道路边界外的陡坡传到路面，也不改变水体的标高。
  for (let pass=0; pass<3; pass++) {
    const before = heights.slice();
    for (const k of cells.keys()) {
      if (water[k] || !cells.has(k-1) || !cells.has(k-GW) || !cells.has(k-GW-1)) continue;
      const bend = (a,b) => Math.abs(a+b-2*before[k])>.06*CELL ? a+b-2*before[k] : 0;
      heights[k] += .16*(bend(before[k-1],before[k+1])+bend(before[k-GW],before[k+GW]));
    }
  }
  const {level,weight} = waterLevels(heights,water), slopes = [];
  for (const [i,{ux,uz,limit}] of cells) {
    for (const [u,v,max] of [[ux,uz,limit],[-uz,ux,limit*.65]]) {
      // 与 ground 的两片三角形使用相同的对角线，沿 (u,v) 的高差是三个角高度的线性组合。
      for (const [a,b,c,p,q] of [[level[i],level[i+1],level[i+GW+1],u,v],[level[i],level[i+GW],level[i+GW+1],v,u]]) {
        let l = -p, m = p-q, n = q;
        if (b===a) { l+=m; m=0; }
        if (c===a) { l+=n; n=0; }
        if (c===b) { m+=n; n=0; }
        const norm = weight[a]*l*l+weight[b]*m*m+weight[c]*n*n;
        if (norm>1e-8) slopes.push({a,b,c,l,m,n,norm,delta:max*CELL});
      }
    }
  }
  // 连续盘山路的一次调整会改变邻格。只对仍超限的网格和相邻三角形继续迭代。
  const active = new Uint8Array(heights.length);
  const affected = (list,pad) => {
    active.fill(0);
    for (const {a,b,c,l,m,n,delta} of list) {
      if (Math.abs(heights[a]*l+heights[b]*m+heights[c]*n)>delta+.012)
        active[a] = active[b] = active[c] = 1;
    }
    if (pad) {
      const centers = active.slice();
      for (let i=0; i<centers.length; i++) if (centers[i]) for (let j=-pad; j<=pad; j++) {
        const k = i+j*GW;
        if (k>=0 && k<active.length) active.fill(1,Math.max(0,k-pad),k+pad+1);
      }
    }
    return list.filter(({a,b,c})=>active[a] || active[b] || active[c]);
  };
  // 先处理原始高程的尖峰，再在局部用超松弛迭代加快长坡的收敛。每轮重新验证全图。
  for (let round=0; round<48; round++) {
    const region = affected(slopes,6);
    if (!region.length) break;
    let pending;
    for (let pass=0; pass<256; pass++) {
      if (pass%16===0) pending = affected(region,0);
      if (!pending.length) break;
      const factor = !round && pass<24 ? 1 : 1.55;
      for (const {a,b,c,l,m,n,norm,delta} of pending) {
        const diff = heights[a]*l+heights[b]*m+heights[c]*n;
        if (Math.abs(diff)<=delta) continue;
        const step = factor*(diff-Math.sign(diff)*delta)/norm;
        heights[a] -= l*step*weight[a];
        heights[b] -= m*step*weight[b];
        heights[c] -= n*step*weight[c];
      }
    }
  }
  for (let i=0; i<heights.length; i++) heights[i] = heights[level[i]];
  // 将挖填量平滑过渡到道路外侧，避免沿道路边缘留下陡坎。
  const fixed = new Set();
  for (const k of cells.keys()) for (const j of [k,k+1,k+GW,k+GW+1]) fixed.add(j);
  for (let pass=0; pass<3; pass++) {
    const before = heights.slice();
    for (let i=GW+1; i<before.length-GW-1; i++) {
      if (water[i] || fixed.has(i) || i%GW===0 || i%GW===GW-1) continue;
      let sum = 0;
      for (const k of [i-1,i+1,i-GW,i+GW]) sum += before[k]-original[k];
      heights[i] = original[i]+sum*.2;
    }
  }
}

/** 车辆段上盖有城市道路。楼高和道路最低标高使用同一份数据。 */
function platforms(buildings, terrain) {
  const grid = new Grid(128);
  for (const b of buildings) {
    if (b.t.depot!=='subway' || +b.t.layer<0) continue;
    let base = Infinity;
    for (const ring of b.r) for (let i=0; i<ring.length; i+=2)
      base = Math.min(base,terrain(ring[i],ring[i+1]));
    const levels = parseFloat(b.t['building:levels']);
    b.platform = parseFloat(b.t.height) || (levels > 0 ? levels*3.9+1.5 : 10);
    grid.add(b.b,{ rings:b.r,top:base+b.platform+.25,raised:+b.t.layer>0 });
  }
  return grid;
}

/** 同一节点分出的两条车道在实际分开前要共用纵坡。
 * 只沿共同节点向外找第一段连续重叠，不会把上下穿越或远处再次交叉的桥连在一起。 */
function mergeProfiles(roads,junctions) {
  const incident = new Map(), ties = [];
  for (const r of roads) if (r.car) {
    for (let i=0; i<r.n.length; i++) {
      const node = r.n[i];
      if (node<0) continue;
      const list = incident.get(node) ?? [];
      list.push({r,i});
      incident.set(node,list);
    }
  }
  for (const arms of incident.values()) {
    if (arms.length<2) continue;
    for (const {r,i} of arms) for (const {r:q,i:j} of arms) {
      if (r===q) continue;
      const reach = (r.width+q.width)/2+1.65;
      for (const sign of [-1,1]) for (const dir of [-1,1]) {
        if (!r.p[i+sign] || !q.p[j+dir]) continue;
        const [x,z] = r.p[i], [ax,az] = r.p[i+sign], [bx,bz] = q.p[j+dir];
        const dot = (ax-x)*(bx-x)+(az-z)*(bz-z);
        const lengths = distance(r.p[i],r.p[i+sign])*distance(q.p[j],q.p[j+dir]);
        if (Math.abs(dot)<.8*lengths) junctions.add(r.n[i]);
        if (dot<-.15*lengths) continue;
        let run = 0;
        for (let k=i+sign; r.p[k]; k+=sign) {
          run += distance(r.p[k],r.p[k-sign]);
          const [px,pz] = r.p[k];
          let best = reach, match, traveled = 0;
          for (let v=j; q.p[v+dir] && traveled<run+2*reach; v+=dir) {
            const [u,w] = q.p[v], dx = q.p[v+dir][0]-u, dz = q.p[v+dir][1]-w;
            const len = Math.hypot(dx,dz);
            if (!len) continue;
            traveled += len;
            const t = Math.max(0,Math.min(1,((px-u)*dx+(pz-w)*dz)/(len*len)));
            const d = Math.hypot(px-u-t*dx,pz-w-t*dz);
            if (d>=best) continue;
            best = d;
            match = [r.n[k],q.n[v],q.n[v+dir],t];
          }
          if (!match) break;
          ties.push(match);
        }
      }
    }
  }
  return ties;
}

// 两条平行车道的中心线可能比建模后的两半路宽还近。仅对桥面和邻道发生干涉的区间做横向调整。
function spaceDecks(roads,level,ground,terrain) {
  const moved = new Set(), ends = new Map();
  for (const r of roads) if (r.kind<=4) for (const i of [0,r.n.length-1]) {
    const id = r.n[i], a = r.p[i], b = r.p[i ? i-1 : 1], len = distance(a,b);
    if (len<.1) continue;
    const arms = ends.get(id) ?? [];
    arms.push([(b[0]-a[0])/len,(b[1]-a[1])/len]);
    ends.set(id,arms);
  }
  // 先将同一条高架的上下行各移开一半。再让出平行辅道，最后复查夹在两条路中间的匝道。
  const adjust = (pairs,limit) => adjustParallel(roads,level,ground,{terrain,moved,pairs,limit,ends});
  adjust(true,1.95);
  adjust(false,3.5);
  adjust(false,1.15);
  return moved;
}

function adjustParallel(roads,level,ground,{terrain,moved,pairs,limit,align,ends}) {
  const grid = new Grid(36), moves = new Map();
  for (const r of roads) if (r.car) for (let i=1; i<r.p.length; i++) {
    const [x,z] = r.p[i-1], [u,v] = r.p[i], length = Math.hypot(x-u,z-v);
    if (length<.05) continue;
    const m = r.width/2+1;
    grid.add([Math.min(x,u)-m,Math.min(z,v)-m,Math.max(x,u)+m,Math.max(z,v)+m],
      {r,i,x,z,ux:(u-x)/length,uz:(v-z)/length,length});
  }
  for (const r of roads) if (r.car) for (let i=0; i<r.p.length; i++) {
    const id = r.n[i], y = level(id);
    if (pairs && y-ground.get(id)<.45) continue;
    const arms = ends?.get(id);
    const [x,z] = r.p[i], m = Math.max(r.width/2,arms ? CAR_SIZE.bus[0] : 0)+1;
    const a = r.p[i-1] ?? r.p[i], b = r.p[i+1] ?? r.p[i], l = distance(a,b);
    if (l<.15) continue;
    for (const s of grid.get([x-m,z-m,x+m,z+m])) {
      if (r===s.r) continue;
      const dot = ((b[0]-a[0])*s.ux+(b[1]-a[1])*s.uz)/l;
      if (Math.abs(dot)<.95) continue;
      const u = x-s.x, v = z-s.z, t = (u*s.ux+v*s.uz)/s.length;
      if (t<0 || t>1) continue;
      const side = v*s.ux-u*s.uz, d = Math.abs(side);
      const prev = s.r.n[s.i-1], next = s.r.n[s.i], start = level(prev), end = level(next);
      const dy = y-start-(end-start)*t;
      if (align) {
        // 平行的主辅路可能不共用节点。只在两幅桥面已重叠、且属于同层时衔接纵坡。
        if (!r.oneway || !s.r.oneway || id===prev || id===next || dy>-.05) continue;
        if (Math.max(start-ground.get(prev),end-ground.get(next))<.2) continue;
        const reach = (r.width+s.r.width)/2+.9;
        const frontage = dot>0 && r.name && s.r.name && (r.name.includes(s.r.name) || s.r.name.includes(r.name));
        if (d>reach-(frontage ? 0 : 1.4)) continue;
        // 具名辅路的接入匝道还要在主线渐宽段开始前就接平，避免桥板横切外侧车道。
        const tolerance = frontage && r.kind>=9 && r.kind<=13 && r.name===s.r.name+'辅路' ? 3.3 : 2;
        if (-dy<(dot>0 && y-ground.get(id)>.05 ? tolerance : .78)) align(id,y-dy);
        continue;
      }
      const pair = pairs && dot<0 && r.oneway && s.r.oneway && r.name && r.name===s.r.name && r.kind===s.r.kind;
      // 辅路旁的丁字路口还要给转入支路的车尾留空间。保留较高主桥的连续外墙。
      const turning = !pairs && dy< -1 && arms?.some(([ux,uz])=>Math.abs(ux*s.ux+uz*s.uz)<.35);
      const width = Math.max(r.width/2,turning ? CAR_SIZE.bus[0]+.35 : 0)+s.r.width/2+(pair ? .98 : .55);
      if (d>=width || d<width*.44 || Math.abs(dy)>4.6) continue;
      if (pairs && !pair) continue;
      if (!pairs && (dy>-.7 || (start-ground.get(prev)<.1 && end-ground.get(next)<.1))) continue;
      const max = y-ground.get(id)>.2 ? Math.min(limit,2.45) : limit;
      const e = Math.min(max,(width-d)*(pair ? .5 : 1));
      if (e<.05 || e<=(moves.get(id)?.e ?? 0)) continue;
      const dir = Math.sign(side);
      moves.set(id,{e,x:-dir*s.uz,z:dir*s.ux});
    }
  }
  if (align) return;
  // 以共享节点为单位向相邻断面过渡，汇入道路和相接的路段保持闭合。
  for (let it=0; it<3; it++) for (const r of roads) if (r.car) for (const sign of [1,-1]) {
    for (let i=sign===1 ? 0 : r.n.length-1; r.p[i+sign]; i+=sign) {
      const a = moves.get(r.n[i]);
      if (!a) continue;
      const next = r.n[i+sign], e = a.e-.075*distance(r.p[i],r.p[i+sign]);
      if (e>(moves.get(next)?.e ?? 0)) moves.set(next,{x:a.x,z:a.z,e});
    }
  }
  for (const r of roads) for (let i=0; i<r.n.length; i++) {
    const id = r.n[i], move = moves.get(id);
    if (!move) continue;
    moved.add(id);
    const p = r.p[i];
    r.p[i] = [p[0]+move.x*move.e,p[1]+move.z*move.e];
    ground.set(id,terrain(...r.p[i]));
  }
}

/** 下层也可能是高架或坡道，按实际交点在加密后的路网上取标高。 */
function crossingLinks(crossings) {
  const links = [];
  for (const {id,p:[x,z],lower,upper} of crossings) {
    for (let i=1; i<lower.p.length; i++) {
      const [u,v] = lower.p[i-1], dx = lower.p[i][0]-u, dz = lower.p[i][1]-v;
      const t = Math.max(0,Math.min(1,((x-u)*dx+(z-v)*dz)/(dx*dx+dz*dz || 1)));
      if (Math.hypot(x-u-t*dx,z-v-t*dz)>.01) continue;
      links.push({id,a:lower.n[i-1],b:lower.n[i],t,clear:upper.car ? 5.8 : 5.3});
      break;
    }
  }
  return links;
}

/** 地面过街点两侧各留至少 3 米平地，覆盖斑马线半宽和路肩。
 * 按高度传播方向记录到坡脚的剩余长度，离开过街点的方向仍用常规纵坡。 */
function rampLandings({p,n},walks) {
  if (!n.some(id=>walks.has(id))) return;
  const forward = [], backward = [];
  for (let i=0; i<n.length; i++) {
    if (!walks.has(n[i])) continue;
    for (const dir of [-1,1]) {
      const approach = dir<0 ? forward : backward;
      let end = i;
      while (p[end+dir] && distance(p[i],p[end])<3) end += dir;
      let run = 0;
      for (let j=end+dir; p[j] && !walks.has(n[j]); j+=dir) {
        const step = distance(p[j],p[j-dir]);
        run += step;
        if (run>0) approach[j] = {run,step,end:n[end]};
      }
    }
  }
  return {forward,backward};
}

/** 两幅桥面之间放不下安全岛时，过街处须同高。只对已经升起的相邻车道做这一步。 */
function crossingPairs(roads,walks,ground,level) {
  const lanes = new Map(), pairs = [];
  for (const r of roads) if (r.car && r.name) for (const id of r.n) {
    if (walks.has(id) && level(id)>ground.get(id)+.2) lanes.set(id,r);
  }
  for (const r of roads) if (r.crossing && !r.bridge && !r.layer) {
    let prev;
    for (let i=0; i<r.n.length; i++) {
      const id = r.n[i], car = lanes.get(id);
      if (!car) continue;
      if (prev && distance(prev.p,r.p[i])<(prev.car.width+car.width)/2+4) {
        pairs.push([prev.id,id]);
      }
      prev = {car,id,p:r.p[i]};
    }
  }
  return pairs;
}

/** 沿河绿道经常从短桥下穿。既没有交叉口也没有下层车道，仍要留出人、自行车和桥板的净高。 */
function underpasses(roads,ground,level) {
  const paths = new Grid(48), links = [];
  for (const r of roads) if (!r.car && !r.crossing) {
    for (let i=1; i<r.p.length; i++) {
      if ((r.layer || r.bridge) && (level(r.n[i-1])-ground.get(r.n[i-1])>.2 ||
          level(r.n[i])-ground.get(r.n[i])>.2)) continue;
      const [x,z] = r.p[i-1], [u,v] = r.p[i];
      paths.add([Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v)],{r,i,x,z,ux:u-x,uz:v-z});
    }
  }
  for (const bridge of roads) if (bridge.bridge && !bridge.crossing) {
    for (let i=1; i<bridge.p.length; i++) {
      const [x,z] = bridge.p[i-1], [u,v] = bridge.p[i], dx = u-x, dz = v-z;
      const a = bridge.n[i-1], b = bridge.n[i];
      if (Math.min(level(a)-ground.get(a),level(b)-ground.get(b))>4) continue;
      for (const s of paths.get([Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v)])) {
        // 标成桥的贴水栈道也可能从车行桥下经过，同层的步行桥之间不相互抬高。
        if ((s.r.bridge || s.r.layer) && (!bridge.car || (bridge.layer<=s.r.layer &&
            Math.min(level(a)-ground.get(a),level(b)-ground.get(b))<.6))) continue;
        const det = dx*s.uz-dz*s.ux;
        if (Math.abs(det)<.25*Math.hypot(dx,dz)*Math.hypot(s.ux,s.uz) || !det) continue;
        const t = ((s.x-x)*s.uz-(s.z-z)*s.ux)/det, h = ((s.x-x)*dz-(s.z-z)*dx)/det;
        if (t<0 || t>1 || h<0 || h>1) continue;
        const m = s.r.n[s.i-1], n = s.r.n[s.i];
        if (a===m || a===n || b===m || b===n) continue;
        // 与桥头人行道相接的架空引道不是桥下通道。
        if (level(m)-ground.get(m)>.2 || level(n)-ground.get(n)>.2) continue;
        const top = ground.get(m)+(ground.get(n)-ground.get(m))*h+3.6;
        if (level(a)+(level(b)-level(a))*t<top) links.push({a,b,m,n,top});
      }
    }
  }
  return links;
}

/** 桥梁与普通道路共用接点。沿接坡传播高度时同时消耗离地高度，不能把山坡下的整片街道抬到空中。 */
export function gradeRoads(roads, clearance, terrain, buildings, firstSample, crossings = []) {
  const roofs = platforms(buildings,terrain), roofLevel = new Map(), ground = new Map(), adj = new Map();
  const walks = new Set(roads.filter(r=>r.crossing && !r.bridge && !r.layer).flatMap(r=>r.n));
  let sample = firstSample;
  for (const r of roads) {
    const p = [r.p[0]], n = [r.n[0]];
    for (let i=1; i<r.p.length; i++) {
      const a = r.p[i-1], b = r.p[i], steps = Math.ceil(distance(a,b)/12);
      for (let j=1; j<steps; j++) {
        p.push([a[0]+(b[0]-a[0])*j/steps, a[1]+(b[1]-a[1])*j/steps]);
        // 有跨越要求的连续桥跨不能因为加密而在两个桥墩中间落地。
        const up = Math.min(clearance.get(r.n[i-1]) ?? 0, clearance.get(r.n[i]) ?? 0);
        if (up>0 && (r.bridge || r.layer)) clearance.set(sample,up);
        n.push(sample--);
      }
      p.push(b);
      n.push(r.n[i]);
    }
    r.p = p;
    r.n = n;
    // 停车场短引道和连接两层的步道可比主干道更陡。限坡过缓会把下层车道一并抬上来。
    const foot = r.kind===16 && !r.bridge && !r.layer && !r.crossing ? .48 : .1;
    const ramp = r.kind>=11 && r.kind<=13;
    const slope = r.steps ? .52 : !r.car ? foot : r.kind===8 ? .13 : ramp ? .075
      : r.kind<=1 || r.kind===9 ? .04 : r.kind===2 ? .05 : .055;
    const span = (r.bridge || r.layer>0) && r.kind!==8;
    const landings = ramp && !span ? rampLandings(r,walks) : undefined;
    const deckTops = [];
    for (let i=0; i<n.length; i++) {
      const id = n[i], [x,z] = p[i];
      if (!ground.has(id)) {
        ground.set(id,terrain(x,z));
        adj.set(id,[]);
      }
      if (r.car || r.layer>0) for (const {rings,top,raised} of roofs.get([x,z,x,z])) {
        if (!raised && !r.layer) continue;
        if (inRing(rings[0],x,z) && !rings.some((ring,k)=>k>0 && inRing(ring,x,z))) {
          // 相邻采样点也要越过屋顶，不能刚离开节点就向下穿过外墙。
          for (let j=Math.max(0,i-1); j<=Math.min(i+1,n.length-1); j++)
            deckTops[j] = Math.max(deckTops[j] ?? 0,top);
        }
      }
      if (!i) continue;
      const prev = n[i-1], drop = distance(p[i-1],p[i])*slope;
      adj.get(prev).push([id,drop,span,landings?.forward[i-1]]);
      adj.get(id).push([prev,drop,span,landings?.backward[i]]);
    }
    deckTops.forEach((top,i)=>{
      const id = n[i];
      roofLevel.set(id,Math.max(roofLevel.get(id) ?? -Infinity,top));
      clearance.set(id,Math.max(clearance.get(id) ?? 0,top-ground.get(id)));
    });
  }

  // 从要求净空最高的点向外放坡。仅有真正的跨越段才允许在山谷上方继续悬跨。
  const height = new Map(), heap = [];
  const push = (id,y) => {
    if (y <= (height.get(id) ?? -Infinity)+.005) return;
    height.set(id,y);
    let k = heap.length;
    while (k) {
      const parent = (k-1)>>1;
      if (heap[parent][0] >= y) break;
      heap[k] = heap[parent];
      k = parent;
    }
    heap[k] = [y,id];
  };
  // 没有下穿道路的跨谷桥也要从高处放坡，不能贴着谷底走。
  for (const r of roads) if (r.bridge) for (const id of r.n) push(id,ground.get(id));
  for (const [id,up] of clearance) if (up>0) push(id,ground.get(id)+up);
  // 先按路网放坡，再将相接的左右幅约束到共同的纵断面，新增高度继续向引道传播。
  const junctions = new Set(), ties = mergeProfiles(roads,junctions), spans = crossingLinks(crossings);
  const level = id => height.get(id) ?? ground.get(id);
  let pairs = [], paths = [];
  for (let pass=0; pass<26; pass++) {
    if (pass) {
      // 转弯处的两条坡道要有近乎平坦的共用路口。仅处理已架空的短跨，不把地面街道抬上桥。
      if (pass===3) for (const id of junctions) {
        if (level(id)<ground.get(id)+.3) continue;
        for (const [next,drop] of adj.get(id)) {
          if (drop>.88 || level(next)<ground.get(next)+.2) continue;
          push(next,level(id)-drop*.12);
          push(id,level(next)-drop*.12);
        }
      }
      if (pass===5) adjustParallel(roads,level,ground,{align:push});
      if (pass===5) paths = underpasses(roads,ground,level);
      // 绿道两端的辅路也可能随后升起。复核桥边高度，避免只在桥中心能过人。
      for (const {a,b,m,n,top} of paths) {
        const rise = Math.min(3.6,Math.max(0,level(m)-ground.get(m),level(n)-ground.get(n)));
        push(a,top+rise); push(b,top+rise);
      }
      if (pass===6) pairs = crossingPairs(roads,walks,ground,level);
      for (const [a,b] of pairs) {
        const top = Math.max(level(a),level(b));
        push(a,top); push(b,top);
      }
      // 整个桥跨先取两端之间的直坡，不随中间的地面低谷下凹。随后再约束匝道。
      for (const r of roads) if (r.bridge || r.layer) {
        for (let a=0,b=1; b<r.n.length; b++) {
          if (r.n[b]<=firstSample) continue;
          const u = height.get(r.n[a]), v = height.get(r.n[b]);
          if (u>ground.get(r.n[a])+1 && v>ground.get(r.n[b])+1) {
            for (let j=a+1; j<b; j++) {
              const y = u+(v-u)*(j-a)/(b-a);
              if (y>ground.get(r.n[j])) push(r.n[j],y);
            }
          }
          a = b;
        }
      }
      for (const [id,a,b,t] of ties) {
        const y0 = height.get(a) ?? ground.get(a), y1 = height.get(b) ?? ground.get(b);
        if (Math.max(y0-ground.get(a),y1-ground.get(b))<.25) continue;
        const y = y0+(y1-y0)*t;
        if (y>(height.get(id) ?? ground.get(id))+.03) push(id,y);
      }
      // 先让汇入口收敛。若两层在远端重接，限制累计抬升量，避免重复叠加净空。
      if (pass>=5) for (const link of spans) {
        const {id,a,b,t,clear} = link;
        const lower = level(a)+(level(b)-level(a))*t;
        // 跨谷高架有时比初始匝道高出十多米，首次求解必须给足净空，不能颠倒上下层。
        link.limit ??= Math.max(level(id)+10,lower+clear);
        push(id,Math.min(link.limit,lower+clear));
      }
      if (!heap.length && pass>=6) break;
    }
    while (heap.length) {
      const [y,id] = heap[0], last = heap.pop();
      if (heap.length) {
        let k = 0;
        while (2*k+1 < heap.length) {
          let child = 2*k+1;
          if (child+1 < heap.length && heap[child+1][0]>heap[child][0]) child++;
          if (heap[child][0]<=last[0]) break;
          heap[k] = heap[child];
          k = child;
        }
        heap[k] = last;
      }
      if (y < height.get(id)) continue;
      for (const [next,normal,span,landing] of adj.get(id)) {
        // 常规 7.5% 纵坡来不及落地时，沿剩下的引道均摊高差。需要超过 10.5% 才能落地则保留原坡。
        let drop = normal;
        if (landing) {
          const slope = (y-ground.get(landing.end))/landing.run;
          if (slope<=.105) drop = Math.max(drop,slope*landing.step);
        }
        // 普通接坡先按设计坡度落地，只有落差超过一层桥的净空时才限制继续外传。
        const cap = ground.get(next)+Math.max(6.3,y-ground.get(id)-.4*drop);
        const nextY = span ? y-drop : Math.min(y-drop,cap);
        if (nextY>ground.get(next)) push(next,nextY);
      }
    }
  }

  const moves = spaceDecks(roads,level,ground,terrain);
  for (const r of roads) {
    const up = r.n.map(id=>Math.max(0,(height.get(id) ?? 0)-ground.get(id)));
    const p = [], n = [], y = [], lift = [];
    // 保留原始点、坡脚和真正的变坡点。长直桥跨只在两端留下渐变断面。
    const keep = new Uint8Array(up.length);
    const at = i => ground.get(r.n[i])+(up[i]>.2 ? up[i] : 0);
    const turn = i => {
      if (!i || i===r.n.length-1 || adj.get(r.n[i]).length>2) return true;
      const [x,z]=r.p[i], a=r.p[i-1], b=r.p[i+1];
      return Math.abs((a[0]-x)*(b[1]-z)-(a[1]-z)*(b[0]-x)) >
        .1*distance(a,r.p[i])*distance(b,r.p[i]);
    };
    const profile = (a,b) => {
      if (b-a<2 || (!r.bridge && up[a]<=.2 && up[b]<=.2)) return;
      let error = .045, mid = 0;
      const L = distance(r.p[a],r.p[b]) || 1, start = at(a), dy = at(b)-start;
      for (let k=a+1; k<b; k++) {
        const diff = Math.abs(at(k)-start-dy*distance(r.p[a],r.p[k])/L);
        if (diff>error) { error=diff; mid=k; }
      }
      if (mid) { keep[mid]=1; profile(a,mid); profile(mid,b); }
    };
    for (let i=0,last=0; i<r.n.length; i++) {
      if (r.n[i]<=firstSample && !moves.has(r.n[i]) && (up[i]>.2)===(up[i-1]>.2) && (up[i]>.2)===(up[i+1]>.2)) continue;
      keep[i] = 1;
      profile(last,i);
      // 弯道加宽需在约 20 米内收回。若只保留两端，路肩会沿几百米的直桥一直延伸。
      if (r.car && i-last>=4 && (r.bridge || up[last]>.2 || up[i]>.2)) {
        if (turn(last)) keep[last+2] = 1;
        if (turn(i)) keep[i-2] = 1;
      }
      last = i;
    }
    for (let i=0; i<r.n.length; i++) if (keep[i]) {
      p.push(r.p[i]); n.push(r.n[i]);
      y.push(at(i)); lift.push(up[i]>.2 ? up[i] : 0);
    }
    // 直桥可能只剩相隔几十米的两个顶点。给接入口增加局部断面，
    // 使路口调平后还能在短距离内恢复原有纵坡。
    if (r.car) for (let i=p.length-1; i>0; i--) {
      if ((!lift[i] && !lift[i-1]) || (Math.min(lift[i],lift[i-1])>1.5 && Math.abs(y[i]-y[i-1])<.08)) continue;
      const landing = !r.bridge && r.kind!==8 && Math.min(lift[i],lift[i-1])<1.5;
      const left = landing || junctions.has(n[i-1]) || adj.get(n[i-1]).length>2;
      const right = landing || junctions.has(n[i]) || adj.get(n[i]).length>2;
      if (!left && !right) continue;
      const len = distance(p[i-1],p[i]), count = Math.ceil(len/5);
      const a = p[i-1], b = p[i], dy = y[i]-y[i-1];
      for (let j=count-1; j>0; j--) {
        if (!(left && j<=3) && !(right && count-j<=3)) continue;
        const t = j/count, v = [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
        const h = terrain(...v), level = Math.max(h,y[i-1]+dy*t);
        p.splice(i,0,v); n.splice(i,0,sample--);
        y.splice(i,0,level); lift.splice(i,0,level-h);
      }
    }
    // 地势在两个落地点之间略微下凹时，纵坡包络可能多生成一段孤立的小桥。
    // 没有桥梁、交叉净空或共用路口的短段直接铺地，避免急转角路肩悬空。
    if (r.car && !r.bridge && !r.layer) for (let i=1; i+1<n.length; i++) {
      if (!lift[i] || lift[i-1]) continue;
      let j=i, high=0;
      while (lift[j]) {
        if ((adj.get(n[j])?.length ?? 2)!==2 || clearance.has(n[j])) high=Infinity;
        high = Math.max(high,lift[j++]);
      }
      if (j<n.length && high<.45) for (let k=i; k<j; k++) {
        y[k] = terrain(...p[k]);
        lift[k] = 0;
      }
      i = j;
    }
    // 车辆段上盖属于实体楼板。路口调平可以降低设计标高，但不能降到楼板内。
    if (r.car && n.some(id=>roofLevel.has(id))) r.roof = n.map(id=>roofLevel.get(id));
    r.p = p; r.n = n; r.y = y; r.up = lift;
    r.hi = Math.max(...lift);
    r.flat = r.bridge && !r.hi;
  }
}
