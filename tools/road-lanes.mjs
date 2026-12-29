// 车道数：OSM 只给不到一半的机动车道路标了 lanes，其余从同一条路已标注的路段推断。
import { Grid } from './lib.mjs';

/** 没有任何参照时单个方向的车道数，取自地图范围内已标注道路按里程计的多数。 */
const LANES = { motorway:3, trunk:4, primary:3, secondary:2, tertiary:2 };
const LINK = /_link$|^busway$|^service$/;
const REACH = 1500, SAMPLE = 10, NARROW = 3;

function defaultLanes(r) {
  if (r.oneway || LINK.test(r.highway)) return LANES[r.highway] ?? 1;
  // 双向不分隔的次干路和支路以一来一回为主。
  return r.highway==='trunk' || r.highway==='primary' ? 2*LANES[r.highway] : 2;
}

/** 读 lanes 及两个方向的分配，ahead 为 0 表示没有分配。 */
export function taggedLanes(tags, highway, oneway) {
  const count = key => Math.round(parseFloat(tags[key])) || 0;
  const total = count('lanes'), ahead = count('lanes:forward'), back = count('lanes:backward');
  // 口岸的 lanes 有时统计整片查验区的通道数。模型只画这条支线，避免拓宽后把邻道吞掉。
  if (highway==='trunk' && total>10) return {lanes:3,ahead:3};
  // 两个方向都写明且与总数相符，说明这条路双向通行，oneway 是误标。
  if (ahead && back && (total ? ahead+back===total : !oneway)) return {lanes:total || ahead+back,ahead,oneway:false};
  return {lanes:Math.min(7,total),ahead:0};
}

export function roadWidth(r, lanes=r.lanes) {
  if (r.highway==='service') return lanes>1 ? 6.2 : 4.6;
  const main = /^(motorway|trunk|primary|secondary)$/.test(r.highway);
  return Math.max(r.oneway ? 5 : 7,lanes*(main ? 3.5 : 3.3)+(main ? 1 : .6));
}

const length = p => p.reduce((s,q,i)=>i ? s+Math.hypot(q[0]-p[i-1][0],q[1]-p[i-1][1]) : 0,0);

/** 端点处朝路内的方向，跳过量化出来的极短线段。 */
function heading({p}, end) {
  const at = i => p[end ? p.length-1-i : i], a = at(0);
  let b = a;
  for (let i=1; i<p.length; i++) {
    b = at(i);
    if (Math.hypot(b[0]-a[0],b[1]-a[1])>8) break;
  }
  const L = Math.hypot(b[0]-a[0],b[1]-a[1]) || 1;
  return [(b[0]-a[0])/L,(b[1]-a[1])/L];
}

/** 每条路两端各自接着的同一条路。network 含支路，用来判断节点上有没有别的岔口。 */
function continuations(roads, network) {
  const ends = new Map(), uses = new Map();
  for (const r of network) r.n.forEach((n,i)=>uses.set(n,(uses.get(n) ?? 0)+(i && i<r.n.length-1 ? 2 : 1)));
  for (const r of roads) for (const end of [0,1]) {
    const n = end ? r.n.at(-1) : r.n[0], list = ends.get(n);
    if (list) list.push([r,end]); else ends.set(n,[[r,end]]);
  }
  const next = (r,end) => {
    const [x,z] = heading(r,end), node = end ? r.n.at(-1) : r.n[0];
    let best, score = -1;
    for (const [q,at] of ends.get(node)) {
      if (q===r || q.oneway!==r.oneway || (r.oneway && at===end)) continue;
      // 单行线一进一出，车流全部接过去，不论等级和转角都是同一条车行道。
      if (r.oneway && uses.get(node)===2) return [q,at];
      if (q.highway!==r.highway) continue;
      if (r.name && q.name && r.name!==q.name) continue;
      const [u,v] = heading(q,at), dot = -(x*u+z*v), s = dot+Number(q.name===r.name);
      if (dot>=.85 && s>score) { score = s; best = [q,at]; }
    }
    return best;
  };
  const links = new Map(roads.map(r=>[r,[next(r,0),next(r,1)]]));
  const through = (r,end) => r.oneway && uses.get(end ? r.n.at(-1) : r.n[0])===2 ? links.get(r)[end]?.[0] : undefined;
  return {links,through};
}

/** 一进一出首尾相接的整串路段共用一个默认值，取其中最长一段的等级。 */
function defaultChains(roads, through, lengths) {
  const pending = new Set(roads);
  for (const first of roads) {
    if (!pending.delete(first)) continue;
    const chain = [first];
    for (const r of chain) for (const end of [0,1]) {
      const q = through(r,end);
      if (q && pending.delete(q)) chain.push(q);
    }
    const lanes = defaultLanes(chain.reduce((a,b)=>lengths.get(b)>lengths.get(a) ? b : a));
    for (const r of chain) r.lanes = lanes;
  }
}

function alongRoad(r, links, known, lengths) {
  const found = [];
  for (const end of [0,1]) {
    const seen = new Set([r]);
    let road = r, side = end, distance = 0;
    while (distance<REACH) {
      const step = links.get(road)[side];
      if (!step || seen.has(step[0])) break;
      const [q,at] = step, lanes = known.get(q);
      if (lanes) { found.push({lanes,distance}); break; }
      seen.add(q);
      distance += lengths.get(q);
      road = q; side = 1-at;
    }
  }
  // 两端不同说明中间有一次展宽。位置未知时取窄的一侧，不凭空多画车道。
  return found.length ? Math.min(...found.map(q=>q.lanes)) : 0;
}

/** 间距居中的那处对向车行道 */
function opposite(r, grid) {
  const gaps = [];
  for (let i=1; i<r.p.length; i++) {
    const [ax,az] = r.p[i-1], dx = r.p[i][0]-ax, dz = r.p[i][1]-az, L = Math.hypot(dx,dz);
    for (let s=SAMPLE/2; s<L; s+=SAMPLE) {
      const x = ax+dx*s/L, z = az+dz*s/L;
      let best;
      for (const o of grid.get([x-30,z-30,x+30,z+30])) {
        if (o.r===r || o.r.name!==r.name) continue;
        const ux = o.b[0]-o.a[0], uz = o.b[1]-o.a[1], M = Math.hypot(ux,uz);
        if (!M || (ux*dx+uz*dz)/(M*L)>-.94) continue;
        const t = ((x-o.a[0])*ux+(z-o.a[1])*uz)/(M*M);
        if (t<0 || t>1) continue;
        const gap = Math.hypot(x-o.a[0]-ux*t,z-o.a[1]-uz*t);
        if (!best || gap<best.gap) best = {gap,r:o.r};
      }
      if (best) gaps.push(best);
    }
  }
  gaps.sort((a,b)=>a.gap-b.gap);
  return gaps[gaps.length>>1];
}

/** 补齐每条机动车道路的 lanes（总数）、ahead（沿折线方向）和 width。已有标注的不改。 */
export function assignLanes(roads) {
  const lengths = new Map(roads.map(r=>[r,length(r.p)]));
  const main = roads.filter(r=>r.highway!=='service'), known = new Map();
  // 收费广场临时展开的通道不代表前后路段。
  for (const r of main) if (r.lanes && r.lanes<7) known.set(r,r.lanes);
  const {links,through} = continuations(main,roads), names = new Map();
  const key = r => [r.name,r.highway,r.oneway].join('|');
  for (const [r,lanes] of known) if (r.name) {
    const count = names.get(key(r)) ?? new Map();
    count.set(lanes,(count.get(lanes) ?? 0)+lengths.get(r));
    names.set(key(r),count);
  }
  const common = r => {
    const count = r.name && names.get(key(r));
    return count ? [...count].sort((a,b)=>b[1]-a[1])[0][0] : 0;
  };
  const inferred = main.filter(r=>!r.lanes);
  for (const r of inferred) r.lanes = alongRoad(r,links,known,lengths) || common(r);
  defaultChains(inferred.filter(r=>!r.lanes),through,lengths);
  // 两条对向单行线画得很近时压缩推断路段的单车道宽度。间距来自手绘线，不足以否定车道数。
  const grid = new Grid(64);
  for (const r of main) if (r.oneway && r.name) for (let i=1; i<r.p.length; i++) {
    const a = r.p[i-1], b = r.p[i];
    grid.add([Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])],{r,a,b});
  }
  for (const r of roads) {
    r.lanes ||= defaultLanes(r);
    r.ahead ||= r.oneway ? r.lanes : Math.ceil(r.lanes/2);
    r.width = roadWidth(r);
  }
  const widths = [];
  for (const r of inferred) if (r.oneway && r.name) {
    const other = opposite(r,grid);
    if (!other) continue;
    const space = known.has(other.r) ? 2*other.gap-other.r.width : other.gap;
    const width = Math.max(5,r.lanes*NARROW+.6,Math.min(r.width,space));
    if (width<r.width) widths.push([r,width]);
  }
  for (const [r,width] of widths) r.width = width;
  return {tagged:known.size,inferred:inferred.length,narrowed:widths.length};
}
