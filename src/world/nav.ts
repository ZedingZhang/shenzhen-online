// 路网图：把道路按节点切成边，供寻路、车流和行人共用。
import type { City, Road } from './city';
import { CAR_KINDS, K } from './city';
import { deckHeight } from './roadShape';
import { junctionCuts } from './tilegen';

export interface Edge { id: number; r: Road; /** 沿路里程 */ s0: number; s1: number; n0: number; n1: number; len: number }
export interface At { x: number; z: number; y: number; ux: number; uz: number }
export type Mode = 'foot' | 'bike' | 'car';
type Gate = { e: Edge; s: number };
type Route = { pts: [number,number][]; len: number; direct?: boolean };
const CAR_V = [21, 18, 15, 12.5, 11, 7, 8, 4.5, 4, 14, 12, 11, 10, 9, 9];
export const carSpeed = (r: Road) => CAR_V[r.kind] ?? 6;
export const walkable = (r: Road) => r.kind !== K.motorway && r.kind !== K.motorwayLink && r.kind !== K.trunkLink && r.kind < 21;

/** 寻路用的草稿。数组按路口数一次分配、反复使用，轮次号代替清空，偏航重算时不产生垃圾。 */
class Search {
  readonly from: Int32Array;
  size = 0;
  private cost: Float64Array;
  private seen: Uint32Array;
  private done: Uint32Array;
  private round = 0;
  private keys = new Float64Array(1024);
  private nodes = new Int32Array(1024);
  constructor(count: number) {
    this.from = new Int32Array(count);
    this.cost = new Float64Array(count);
    this.seen = new Uint32Array(count);
    this.done = new Uint32Array(count);
  }
  begin() { this.round++; this.size = 0; }
  costOf(n: number) { return this.seen[n] === this.round ? this.cost[n] : Infinity; }
  /** 每个路口只展开一次，重复取出时返回 false。 */
  close(n: number) {
    if (this.done[n] === this.round) return false;
    this.done[n] = this.round;
    return true;
  }
  reach(n: number, cost: number, edge: number, key: number) {
    this.seen[n] = this.round;
    this.cost[n] = cost;
    this.from[n] = edge;
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size*2), nodes = new Int32Array(this.size*2);
      keys.set(this.keys);
      nodes.set(this.nodes);
      this.keys = keys;
      this.nodes = nodes;
    }
    const {keys,nodes} = this;
    let i = this.size++;
    while (i) {
      const p = (i-1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p];
      nodes[i] = nodes[p];
      i = p;
    }
    keys[i] = key;
    nodes[i] = n;
  }
  get top() { return this.keys[0]; }
  pop() {
    const {keys,nodes} = this, first = nodes[0], n = --this.size, key = keys[n], node = nodes[n];
    let i = 0;
    for (;;) {
      let c = i*2 + 1;
      if (c >= n) break;
      if (c+1 < n && keys[c+1] < keys[c]) c++;
      if (key <= keys[c]) break;
      keys[i] = keys[c];
      nodes[i] = nodes[c];
      i = c;
    }
    keys[i] = key;
    nodes[i] = node;
    return first;
  }
}

export class Nav {
  private search?: Search;
  edges: Edge[] = []; private adj: number[][] = []; private nx: Float32Array; private nz: Float32Array; private cum: (Float32Array | undefined)[] = []; private first: Int32Array; private stopsC = new Map<number, [number, number][]>();
  constructor(readonly city: City) {
    const N = city.nodeCount; this.nx = new Float32Array(N); this.nz = new Float32Array(N); for (let i = 0; i < N; i++) this.adj.push([]); this.first = new Int32Array(city.roads.length + 1);
    for (const r of city.roads) {
      this.first[r.id] = this.edges.length; const c = this.cumOf(r); for (let k = 0; k + 3 < r.n.length; k += 2) { const i = r.n[k], j = r.n[k + 2], a = r.n[k + 1], b = r.n[k + 3], len = c[j] - c[i]; if (len < 0.05) continue; const e: Edge = { id: this.edges.length, r, s0: c[i], s1: c[j], n0: a, n1: b, len }; this.edges.push(e); this.adj[a].push(e.id); this.adj[b].push(e.id); }
      for (let k = 0; k < r.n.length; k += 2) { this.nx[r.n[k + 1]] = r.p[r.n[k] * 2]; this.nz[r.n[k + 1]] = r.p[r.n[k] * 2 + 1]; }
    } this.first[city.roads.length] = this.edges.length;
  }
  /** 道路顶点的沿线里程，供车流识别节点之间的回头弯。 */
  cumOf(r: Road) { let c = this.cum[r.id]; if (!c) { c = new Float32Array(r.p.length / 2); for (let i = 1; i < c.length; i++) c[i] = c[i - 1] + Math.hypot(r.p[i * 2] - r.p[i * 2 - 2], r.p[i * 2 + 1] - r.p[i * 2 - 1]); this.cum[r.id] = c; } return c; }
  /** 从最近道路上的投影恢复到对应边和沿路里程。 */
  edgeAt(q: { r: Road; i: number; t: number }) {
    const c = this.cumOf(q.r), s = c[q.i]+(c[q.i+1]-c[q.i])*q.t;
    const end = this.first[q.r.id+1];
    let i = this.first[q.r.id];
    if (i>=end) return;
    while (i+1 < end && s>this.edges[i].s1+.01) i++;
    return { e:this.edges[i],s };
  }
  edgesOf(road: number) { return this.edges.slice(this.first[road], this.first[road + 1]); }
  at(node: number) { return this.adj[node]; }
  /** 沿路里程 s、向右偏 off 处的位置；dir=-1 时按逆向取左右 */
  pose(r: Road, s: number, dir: number, off: number, out: At, wideTurn = false): At {
    const c = this.cumOf(r), n = c.length; let i = 0; if (n > 8) { let lo = 0, hi = n - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c[m] <= s) lo = m; else hi = m - 1; } i = lo; } else while (i < n - 2 && c[i + 1] < s) i++;
    const L = c[i + 1] - c[i] || 1, t = Math.min(1, Math.max(0, (s - c[i]) / L)), ax = r.p[i * 2], az = r.p[i * 2 + 1], ux = ((r.p[i * 2 + 2] - ax) / L) * dir, uz = ((r.p[i * 2 + 3] - az) / L) * dir;
    const side = r.side, k = i*2;
    const nx = side ? (side[k]+(side[k+2]-side[k])*t)*dir : -uz;
    const nz = side ? (side[k+1]+(side[k+3]-side[k+1])*t)*dir : ux;
    out.x = ax+(r.p[k+2]-ax)*t+nx*off;
    out.z = az+(r.p[k+3]-az)*t+nz*off;
    out.ux = ux; out.uz = uz;
    // 量化后很短的一截折线也可能给车头带来十几度的突变。沿共享断面的法向行驶。
    if (side && L<1.5 && r.deck?.[i]) {
      const length = Math.hypot(nx,nz);
      if (length>.1) { out.ux = nz/length; out.uz = -nx/length; }
    }
    // 窄回弯两段之间可能放不下一整辆公交。沿加宽后的单车道中部连贯转弯。
    if (wideTurn && r.oneway && r.lanes===1 && r.shoulder) {
      const w = r.shoulder;
      const shift = ((w[k+1]-w[k])*(1-t)+(w[k+3]-w[k+2])*t)/2;
      out.x -= out.uz*shift;
      out.z += out.ux*shift;
    }
    const span = r.spans?.[i];
    out.y = span ? deckHeight(span,out.x,out.z) ?? span.a[1]+(span.b[1]-span.a[1])*t : NaN;
    return out;
  }
  /** 有红绿灯的停车位置：[里程, 适用方向]，和路边灯杆的位置一致 */
  stops(r: Road): [number, number][] {
    let o = this.stopsC.get(r.id); if (o) return o; o = []; if (r.kind >= 1 && r.kind <= 4) { const m: [number, number][] = []; for (const [a, b, main] of junctionCuts(this.city, r).sort((p, q) => p[0] - q[0])) { if (!main) continue; const l = m[m.length - 1]; if (l && a - l[1] < 18) l[1] = Math.max(l[1], b); else m.push([a, b]); } for (const [a, b] of m) { if (a > 4) o.push([a - 1.2, 1]); if (!r.oneway && b < r.len - 4) o.push([b + 1.2, -1]); } } this.stopsC.set(r.id, o); return o;
  }

  // ---------------------------------------------------------------- 寻路
  /** 每种出行方式走完各条边的代价，走不了的为 -1。汽车的单行限制在搜索时判断。 */
  private weights: Partial<Record<Mode, Float64Array>> = {};
  private weightsOf(m: Mode) { return this.weights[m] ??= Float64Array.from(this.edges,e => this.cost(e,m)); }
  private cost(e: Edge, m: Mode): number {
    const r = e.r, k = r.kind; if (m === 'car') { if (k >= CAR_KINDS) return -1; return (e.len / carSpeed(r)) * (k === K.service ? 1.8 : k === K.living ? 1.4 : 1) + 1.2; }
    if (!walkable(r)) return -1; if (m === 'bike') return k === K.steps ? -1 : (e.len / 6) * (k === K.trunk ? 1.5 : k === K.cycleway ? 0.8 : k >= CAR_KINDS ? 1.15 : 1); return (e.len / 3.5) * (k === K.trunk ? 1.6 : k >= CAR_KINDS ? 0.9 : 1);
  }
  private ok(m: Mode) { return m === 'car' ? (r: Road) => r.kind < CAR_KINDS : m === 'bike' ? (r: Road) => walkable(r) && r.kind !== K.steps : walkable; }
  /** 站口的台阶或园内小径有时和外面的路网断开。每个出行方式只做一次连通性检查，
   * 汽车在这里按无向图粗筛，实际搜索时仍遵守单行道。 */
  private networks: Partial<Record<Mode, {component: Int32Array; largest: number}>> = {};
  private network(mode: Mode) {
    const saved = this.networks[mode];
    if (saved) return saved;
    const ok = this.ok(mode), component = new Int32Array(this.adj.length);
    const queue = new Int32Array(this.adj.length);
    let largest = 0, size = 0;
    for (let node = 0; node < this.adj.length; node++) {
      if (component[node]) continue;
      const id = node+1;
      queue[0] = node;
      component[node] = id;
      let end = 1;
      for (let i = 0; i < end; i++) {
        const at = queue[i];
        for (const index of this.adj[at]) {
          const e = this.edges[index], other = at === e.n0 ? e.n1 : e.n0;
          if (component[other] || !ok(e.r)) continue;
          component[other] = id;
          queue[end++] = other;
        }
      }
      if (end > size) { size = end; largest = id; }
    }
    return this.networks[mode] = {component,largest};
  }
  private wall = new Map<number, boolean>();
  clear(ax: number, az: number, bx: number, bz: number) { const C = this.city; return C.ray(ax, C.ground(ax, az) + 1.2, az, bx, C.ground(bx, bz) + 1.2, bz) > 0.99; }
  /** 地图上从楼里穿过去的路，走不通，尽量绕开 */
  private shut(e: Edge) { let v = this.wall.get(e.id); if (v === undefined) { v = false; { const C = this.city, n = Math.max(1, Math.ceil(e.len / 14)), q: At = { x: 0, z: 0, y: 0, ux: 0, uz: 0 }; let px = 0, py = 0, pz = 0; for (let i = 0; i <= n && !v; i++) { this.pose(e.r, e.s0 + (e.len * i) / n, 1, 0, q); const y = (Number.isNaN(q.y) ? C.ground(q.x, q.z) : q.y) + 1.2; if (i && C.ray(px, py, pz, q.x, y, q.z) < 0.99) v = true; px = q.x; py = y; pz = q.z; } } this.wall.set(e.id, v); } return v; }
  private scouted = 0;
  /** 每帧查一小批路有没有被楼挡住，并备好各出行方式的边权，免得第一次规划长途路线时集中去算。 */
  scout(count: number) {
    const mode = (['foot','bike','car'] as const).find(m => !this.weights[m]);
    if (mode) {
      this.network(mode);
      this.weightsOf(mode);
      return;
    }
    const end = Math.min(this.edges.length,this.scouted+count);
    while (this.scouted < end) this.shut(this.edges[this.scouted++]);
  }
  /** 上路的地方：优先选中间没有楼挡着的最近一条 */
  private gate(x: number,z: number,f: (r: Road)=>boolean,groundOnly=false) {
    const first = this.city.nearestRoad(x,z,260,f,groundOnly), skip = new Set<number>();
    let q = first;
    for (let i=0; i<7 && q; i++) {
      if (this.clear(x,z,q.x,q.z)) return q;
      skip.add(q.r.id);
      q = this.city.nearestRoad(x,z,160,r=>f(r) && !skip.has(r.id),groundOnly);
    }
    return first;
  }
  /** 多个车站出口可以共享搜索上限。路网不通或超出上限时标明直线回退，避免误报为步行里程。 */
  route(x0: number, z0: number, x1: number, z1: number, mode: Mode, budget?: {remaining: number}):
      Route {
    const direct = { direct:true, pts:[[x0,z0],[x1,z1]] as [number,number][], len:Math.hypot(x1-x0,z1-z0) };
    const allowed = this.ok(mode), {component,largest} = this.network(mode);
    const locate = (x: number,z: number, main = false) => {
      const accept = (r: Road) => allowed(r) && this.first[r.id] < this.first[r.id+1] &&
        (!main || component[this.edges[this.first[r.id]].n0] === largest);
      // 步行优先选择整条都在地面的街道，其次才是同一条路中未上桥的部分。
      const q = mode==='car' ? this.gate(x,z,accept) :
        this.gate(x,z,r=>!r.raised && accept(r)) ?? this.gate(x,z,accept,true) ?? this.gate(x,z,accept);
      if (!q) return;
      return this.edgeAt(q);
    };
    let a = locate(x0,z0), b = locate(x1,z1);
    if (!a || !b) return direct;
    // 同一个小路网内仍按原路行走。两端不连通时只重选孤立的一端。
    if (component[a.e.n0] !== component[b.e.n0]) {
      if (component[a.e.n0] !== largest) a = locate(x0,z0,true);
      if (component[b.e.n0] !== largest) b = locate(x1,z1,true);
      if (!a || !b || component[a.e.n0] !== component[b.e.n0]) return direct;
    }
    const result = this.trace(a,b,x0,z0,x1,z1,mode,direct,budget);
    if (mode!=='foot' || b.e.r.kind!==K.service || budget?.remaining===0) return result;
    // 棚下车道可能只在远端设有入口。比较实际步行距离，避免为接上最近的一条车道绕远。
    const path = this.city.nearestRoad(x1,z1,100,r=>r.kind>=CAR_KINDS && walkable(r),true);
    if (!path || !this.clear(x1,z1,path.x,path.z)) return result;
    const other = this.edgeAt(path);
    if (!other || component[other.e.n0]!==component[a.e.n0]) return result;
    const alternative = this.trace(a,other,x0,z0,x1,z1,mode,direct,budget);
    return !alternative.direct && (result.direct || alternative.len<result.len) ? alternative : result;
  }
  private trace(A: Gate,B: Gate,x0: number,z0: number,x1: number,z1: number,mode: Mode,
      direct: Route,budget?: {remaining: number}): Route {
    // 车走右侧车道，骑车贴边，步行上人行道；单行道的人行道只取外侧，不走进中央绿化带
    const side = (r: Road, fwd: boolean, p: [number, number][]) => {
      const drive = r.kind < 15, lane = r.oneway ? r.w / 4 : Math.max(1.4, r.w / 4), off = !drive ? 0 : mode === 'car' ? lane : mode === 'bike' ? (r.kind >= 5 ? lane : Math.max(1, r.w / 2 - 1.3)) : r.raised ? r.w / 2 - 0.6 : r.kind === 7 ? r.w / 2 - 0.5 : r.w / 2 + (r.kind <= 3 ? 3 : r.kind === 4 ? 2.3 : 1.7), k = r.oneway && !fwd ? -off : off; if (!off || p.length < 2) return p;
      if (mode !== 'car') { const d: [number, number][] = [p[0]]; for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 9); for (let j = 1; j <= n; j++) d.push([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]); } if (d.length < 2) return p; p = d; }
      // 窄巷里人行道会贴进楼里，碰到就往路中间收
      const o = p.map((q, i): [number, number] => { const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, at = (m: number) => ({ x: q[0] - (dz / L) * k * m, z: q[1] + (dx / L) * k * m }); if (mode !== 'car' && !r.raised) for (const m of [1, 0.6, 0.25]) { const t = at(m); if (!this.city.resolve({ ...t }, this.city.ground(t.x, t.z), 0.7)) return [t.x, t.z]; } const t = at(mode === 'car' || r.raised ? 1 : 0); return [t.x, t.z]; });
      for (const [i, j] of [[0, 1], [o.length - 1, o.length - 2]]) { const L = Math.hypot(o[j][0] - o[i][0], o[j][1] - o[i][1]), t = Math.min(0.35, Math.abs(k) / (L || 1)); o[i] = [o[i][0] + (o[j][0] - o[i][0]) * t, o[i][1] + (o[j][1] - o[i][1]) * t]; } return o;
    };
    const one = mode === 'car', slice = (r: Road, s: number, t: number) => side(r, t >= s, line(r, s, t)), line = (r: Road, s: number, t: number) => { const c = this.cumOf(r), o: [number, number][] = [], P = (u: number) => { const q = this.pose(r, u, 1, 0, { x: 0, z: 0, y: 0, ux: 0, uz: 0 }); o.push([q.x, q.z]); }; P(s); if (t > s) { for (let i = 0; i < c.length; i++) if (c[i] > s && c[i] < t) o.push([r.p[i * 2], r.p[i * 2 + 1]]); } else for (let i = c.length - 1; i >= 0; i--) if (c[i] < s && c[i] > t) o.push([r.p[i * 2], r.p[i * 2 + 1]]); P(t); return o; };
    const done = (pts: [number, number][]) => { const o: [number, number][] = [[x0, z0], ...pts, [x1, z1]], q: [number, number][] = []; let len = 0; for (const p of o) { const l = q[q.length - 1]; if (l) { const d = Math.hypot(l[0] - p[0], l[1] - p[1]); if (d < 0.4) continue; len += d; } q.push(p); } return { pts: q, len }; };
    if (A.e === B.e && (!one || !A.e.r.oneway || B.s >= A.s)) return done(slice(A.e.r, A.s, B.s));
    const vmax = one ? 21 : mode === 'bike' ? 7.6 : 4;
    const target = this.pose(B.e.r, B.s, 1, 0, { x: 0, z: 0, y: 0, ux: 0, uz: 0 });
    const h = (n: number) => {
      const dx = this.nx[n]-target.x, dz = this.nz[n]-target.z;
      return Math.sqrt(dx*dx + dz*dz) / vmax;
    };
    const weights = this.weightsOf(mode);
    const search = this.search ??= new Search(this.adj.length);
    search.begin();
    const seed = (n: number, d: number) => {
      const g = d / vmax;
      if (g < search.costOf(n)) search.reach(n,g,-1,g+h(n));
    };
    seed(A.e.n1,A.e.s1-A.s);
    if (!one || !A.e.r.oneway) seed(A.e.n0,A.s-A.e.s0);
    const goal = new Map<number,number>([[B.e.n0,B.s-B.e.s0]]);
    if (!one || !B.e.r.oneway) goal.set(B.e.n1,B.e.s1-B.s);
    let end = -1, best = Infinity, guard = 0;
    while (search.size && guard++ < 90000) {
      if (budget) {
        if (budget.remaining <= 0) return direct;
        budget.remaining--;
      }
      const key = search.top, n = search.pop();
      if (key >= best) break;
      if (!search.close(n)) continue;
      const g = search.costOf(n), rest = goal.get(n);
      if (rest !== undefined && g + rest/vmax < best) {
        best = g + rest/vmax;
        end = n;
      }
      for (const id of this.adj[n]) {
        const base = weights[id];
        if (base < 0) continue;
        const e = this.edges[id];
        if (one && e.r.oneway && n !== e.n0) continue;
        const m = e.n0 === n ? e.n1 : e.n0, known = search.costOf(m);
        // 绕开穿楼的路只会更贵。原价都不划算时，不必再查这条路有没有被楼挡住。
        if (g + base >= known) continue;
        const v = g + (this.shut(e) ? base*12 + 40 : base);
        if (v < known) search.reach(m,v,id,v+h(m));
      }
    }
    if (end < 0) return direct; const segs: [number, number][][] = [slice(B.e.r, end === B.e.n0 ? B.e.s0 : B.e.s1, B.s)]; let n = end; for (;;) { const id = search.from[n]; if (id < 0) break; const e = this.edges[id]; if (e.n1 === n) { segs.push(slice(e.r, e.s0, e.s1)); n = e.n0; } else { segs.push(slice(e.r, e.s1, e.s0)); n = e.n1; } } segs.push(slice(A.e.r, A.s, n === A.e.n1 ? A.e.s1 : A.e.s0)); return done(segs.reverse().flat());
  }
}
