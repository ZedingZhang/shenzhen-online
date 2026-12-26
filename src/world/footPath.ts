// 远距离用道路图，近处绕行停着的车、灯杆、树和建筑转角。动态车流仍需玩家观察和避让。
import type { City } from './city';
import type { Solids } from './solids';

type Point = [number, number];
const CELL = .82, HALF = 40, WIDTH = 2*HALF+1, START = HALF*WIDTH+HALF;
const offsets = [1,-1,WIDTH,-WIDTH,WIDTH+1,WIDTH-1,1-WIDTH,-1-WIDTH];

/** 短距离八邻域 A*。复用查找缓冲，限定搜索半径及节点数。 */
export class FootPath {
  private cost = new Float32Array(WIDTH*WIDTH);
  private state = new Uint8Array(WIDTH*WIDTH);
  private prev = new Int16Array(WIDTH*WIDTH);
  private heap: number[] = [];
  private priority = new Float32Array(WIDTH*WIDTH);
  private q = { x: 0, z: 0 };
  constructor(private city: City, private solids: Solids) {}

  private open(x: number, z: number, radius: number) {
    this.q.x = x; this.q.z = z;
    const C = this.city, y = C.ground(x,z);
    return !C.wet(x,z) && !C.resolve(this.q,y,radius) && !this.solids.push(this.q,y,radius);
  }
  /** 每个检查点包含身体半径和留给拐弯的余地。允许贴墙起步、贴近门口。 */
  clear(x: number, z: number, target: Point, radius: number, door = false) {
    const dx = target[0]-x, dz = target[1]-z, d = Math.hypot(dx,dz);
    const n = Math.ceil(d / .42);
    for (let i = 1; i <= n; i++) {
      const f = i/n, ramp = Math.min(f*d,door ? (1-f)*d : Infinity);
      if (!this.open(x+dx*f,z+dz*f,Math.min(radius,.29+ramp*.44))) return false;
    }
    return true;
  }

  /** 只修复已加载街区里挡住的部分，不改高架、跨水步道和远处路线。 */
  repair(x: number, y: number, z: number, route: Point[], bike: boolean) {
    const C = this.city;
    if (!route.length || Math.abs(y-C.ground(x,z)) > 1 || C.deckAt(x,z,y)) return;
    const radius = bike ? .84 : .66;
    let ax = x, az = z, blocked = false, goal = -1;
    for (let i = 0; i < route.length && i < 10; i++) {
      const pt = route[i], d = Math.hypot(pt[0]-x,pt[1]-z);
      if (d > 24) break;
      if (C.wet(pt[0],pt[1])) return;
      if (!blocked && !this.clear(ax,az,pt,radius,i === route.length-1)) blocked = true;
      if (blocked && this.open(pt[0],pt[1],i === route.length-1 ? .3 : radius)) {
        goal = i;
        if (d >= 14) break;
      }
      ax = pt[0]; az = pt[1];
      if (!blocked && d >= 13) return;
    }
    if (goal < 0) return;
    const path = this.detour(x,z,route[goal],radius);
    if (path) route.splice(0,goal,...path);
  }

  private detour(x: number, z: number, goal: Point, radius: number) {
    const X = (id: number) => x + (id%WIDTH - HALF)*CELL;
    const Z = (id: number) => z + (Math.floor(id/WIDTH)-HALF)*CELL;
    const h = (id: number) => Math.hypot(goal[0]-X(id),goal[1]-Z(id));
    const { heap, cost, priority, prev, state } = this;
    heap.length = 0;
    state.fill(0); cost.fill(Infinity);
    cost[START] = priority[START] = 0;
    heap.push(START);
    let limit = 1450;
    while (heap.length && limit-- > 0) {
      let best = 0;
      for (let i = 1; i < heap.length; i++) if (priority[heap[i]] < priority[heap[best]]) best = i;
      const k = heap[best];
      heap[best] = heap[heap.length-1];
      heap.pop();
      state[k] = 2;
      if (h(k) < 1.7 && this.clear(X(k),Z(k),goal,radius,true)) {
        const path: Point[] = [goal];
        for (let i = k; i !== START; i = prev[i]) path.push([X(i),Z(i)]);
        // 跳过同一直线上不必要的细碎点，最后一个目标仍留在原路线中。
        const out: Point[] = [];
        let ax = x, az = z;
        for (let i = path.length-1; i > 0;) {
          let j = 0;
          while (j < i && !this.clear(ax,az,path[j],radius,j === 0)) j++;
          if (!j) break;
          const p = path[j];
          out.push(p); ax = p[0]; az = p[1]; i = j-1;
        }
        return out;
      }
      if (k%WIDTH === 0 || k%WIDTH === WIDTH-1 || k < WIDTH || k >= WIDTH*(WIDTH-1)) continue;
      for (let j = 0; j < offsets.length; j++) {
        const id = k+offsets[j];
        if (state[id] === 2) continue;
        const next = cost[k] + (j < 4 ? CELL : CELL*Math.SQRT2);
        if (next >= cost[id]) continue;
        const bx = X(id), bz = Z(id);
        if (!state[id] && !this.open(bx,bz,radius)) { state[id] = 2; continue; }
        if (j >= 4 && !this.open((bx+X(k))*.5,(bz+Z(k))*.5,.41)) continue;
        if (!state[id]) { heap.push(id); state[id] = 1; }
        cost[id] = next;
        priority[id] = next + h(id) * 1.08;
        prev[id] = k;
      }
    }
    return null;
  }
}
