// 远距离用道路图，近处绕行停着的车、灯杆、树和建筑转角。行驶中的车仍需玩家避让。
import { Surf, type City } from './city';
import type { Solids } from './solids';
import { pushBox, pushBody } from './collision';
import type { VehicleBody } from './vehiclePhysics';
import type { Car } from './traffic';
import { CAR_SIZE } from './vehicleSize';

type Point = [number, number];
const HALF = 40, WIDTH = 2*HALF+1, START = HALF*WIDTH+HALF;
const offsets = [1,-1,WIDTH,-WIDTH,WIDTH+1,WIDTH-1,1-WIDTH,-1-WIDTH];

/** 短距离八邻域 A*。复用查找缓冲，限定搜索半径及节点数。 */
export class FootPath {
  private cost = new Float32Array(WIDTH*WIDTH);
  private state = new Uint8Array(WIDTH*WIDTH);
  private prev = new Int16Array(WIDTH*WIDTH);
  private heap: number[] = [];
  private priority = new Float32Array(WIDTH*WIDTH);
  private q = { x: 0, z: 0 };
  private stopped: Car[] = [];
  blockingCar?: VehicleBody;
  constructor(private city: City, private solids: Solids, private cars: readonly Car[] = []) {}

  /** 绕行的终点与途中采样使用完全相同的路面和车身净空。 */
  open(x: number, z: number, radius: number, avoidRoad = false) {
    this.q.x = x; this.q.z = z;
    const C = this.city, y = C.ground(x,z);
    if (avoidRoad && C.surface(x,z) === Surf.Road) return false;
    if (C.wet(x,z) || C.resolve(this.q,y,radius) || this.solids.push(this.q,y,radius)) return false;
    const a = this.blockingCar;
    if (a && Math.abs(a.y-y)<1.5 && pushBody(this.q,radius,a)) return false;
    for (const c of this.stopped) {
      if (!c.on || c.v > .6 || Math.abs(c.y-y) > 2) continue;
      const [hl,hw] = CAR_SIZE[c.type];
      if (pushBox(this.q,radius,c.x,c.z,Math.sin(c.yaw),Math.cos(c.yaw),hl,hw,c.damage)) return false;
    }
    return true;
  }
  /** 每个检查点包含身体半径和留给拐弯的余地。允许贴墙起步、贴近门口。 */
  clear(x: number, z: number, target: Point, radius: number, door = false, avoidRoad = false) {
    const dx = target[0]-x, dz = target[1]-z, d = Math.hypot(dx,dz);
    const n = Math.ceil(d / .42);
    for (let i = 1; i <= n; i++) {
      const f = i/n, ramp = Math.min(f*d,door ? (1-f)*d : Infinity);
      if (!this.open(x+dx*f,z+dz*f,Math.min(radius,.29+ramp*.44),avoidRoad)) return false;
    }
    return true;
  }

  /** 转角可能比判定到达的距离还短。跳点前要能直接迈出接下来几步。 */
  canSkip(x: number, y: number, z: number, next: Point, bike: boolean) {
    const C = this.city;
    if (Math.abs(y-C.ground(x,z)) > 1 || C.deckAt(x,z,y) || C.wet(next[0],next[1])) return true;
    const dx = next[0]-x, dz = next[1]-z, d = Math.hypot(dx,dz);
    const to: Point = d <= 8 ? next : [x+dx*8/d,z+dz*8/d];
    return this.clear(x,z,to,bike ? .55 : .42,d <= 8);
  }

  /** 只修复已加载街区里挡住的部分，不改高架、跨水步道和远处路线。 */
  repair(x: number, y: number, z: number, route: Point[], bike: boolean, reach = 0) {
    const C = this.city;
    this.stopped.length = 0;
    if (!route.length || Math.abs(y-C.ground(x,z)) > 1 || C.deckAt(x,z,y)) return;
    // 只在局部重算时收集一次近处的排队车辆，避免每个格点遍历整条街。
    for (const c of this.cars) {
      if (c.on && c.v < .45 && Math.abs(c.y-y) < 2 && (c.x-x)**2+(c.z-z)**2 < 15**2) this.stopped.push(c);
    }
    const radius = bike ? .84 : .66;
    // 相邻的两个店门可能都被吸附到街对面的同一条道路上。能直接走到就不用折返路中。
    const end = route[route.length-1], distance = Math.hypot(end[0]-x,end[1]-z);
    // 租车导航的终点在车身中央，走到车旁即可上车。障碍检测仍覆盖到最后一步。
    const t = reach > 0 && distance > reach ? reach/distance : 0;
    const entry: Point = t ? [end[0]+(x-end[0])*t,end[1]+(z-end[1])*t] : end;
    if (distance <= reach || (route.length > 1 && distance < 18 &&
        Math.abs(C.ground(...end)-y) < .75+distance*.24 && this.clear(x,z,entry,radius,true))) {
      route.splice(0,route.length-1);
      return;
    }
    let ax = x, az = z, blocked = false, goal = -1;
    let intermediate: Point | undefined;
    for (let i = 0; i < route.length && i < 10; i++) {
      const pt = i === route.length-1 ? entry : route[i], d = Math.hypot(pt[0]-x,pt[1]-z);
      if (d > 24) {
        // 广场及从路网接入门口的长直线，中间没有现成的路点。
        if (goal < 0 && Math.hypot(ax-x,az-z) < 13) {
          const dx = pt[0]-ax, dz = pt[1]-az, len = Math.hypot(dx,dz);
          for (const span of [16,20,12]) {
            const t = Math.min(span/len,1);
            const q: Point = [ax+dx*t,az+dz*t];
            if (C.wet(...q)) return;
            if (!this.open(...q,radius)) continue;
            if (!blocked && this.clear(ax,az,q,radius)) return;
            intermediate = q; goal = i;
            break;
          }
        }
        break;
      }
      if (C.wet(pt[0],pt[1])) return;
      if (!blocked && !this.clear(ax,az,pt,radius,i === route.length-1)) blocked = true;
      if (blocked && this.open(pt[0],pt[1],i === route.length-1 ? .3 : radius)) {
        goal = i;
        if (d >= 14) break;
      }
      ax = pt[0]; az = pt[1];
      if (!blocked && d >= 13) return;
    }
    if (goal < 0 && blocked) {
      // 整排泊车可能覆盖前方所有路点。在同侧平移出一条通道，保留最后的店门坐标。
      for (let i = Math.min(9,route.length-2); i >= 0; i--) {
        const [u,v] = route[i], [nx,nz] = route[i+1], d = Math.hypot(u-x,v-z);
        if (d > 23 || d < 3.5) continue;
        const dx = nx-u, dz = nz-v, length = Math.hypot(dx,dz);
        if (length < .1) continue;
        const sign = ((x-u)*dz-(z-v)*dx) >= 0 ? 1 : -1;
        for (const side of [1.85,2.7,-1.85,-2.7,3.6,-3.6]) {
          const offset = sign*side/length;
          const q: Point = [u+dz*offset,v-dx*offset];
          if (!this.open(...q,radius)) continue;
          intermediate = q;
          goal = i+1;
          break;
        }
        if (intermediate) break;
      }
    }
    if (goal < 0) return;
    const path = this.detour(x,z,intermediate ?? (goal === route.length-1 ? entry : route[goal]),radius);
    if (!path) return;
    if (intermediate) path.push(intermediate);
    route.splice(0,goal,...path);
  }

  /** 路人只绕过眼前的障碍，不为抄近道离开人行道。每次最多展开 160 格。 */
  bypass(x: number, z: number, goal: Point, avoidRoad: boolean) {
    const path = this.detour(x,z,goal,.43,{ avoidRoad });
    if (path) path.push(goal);
    return path;
  }

  private detour(x: number, z: number, goal: Point, radius: number, crowd?: { avoidRoad:boolean }) {
    // 路人只看附近，缩小格距以穿过树干与楼墙间的窄道。
    const cell = crowd ? .55 : .82, avoidRoad = crowd?.avoidRoad ?? false;
    let limit = crowd ? 160 : 1450;
    const X = (id: number) => x + (id%WIDTH - HALF)*cell;
    const Z = (id: number) => z + (Math.floor(id/WIDTH)-HALF)*cell;
    const h = (id: number) => Math.hypot(goal[0]-X(id),goal[1]-Z(id));
    const { heap, cost, priority, prev, state } = this;
    heap.length = 0;
    state.fill(0); cost.fill(Infinity);
    cost[START] = priority[START] = 0;
    heap.push(START);
    while (heap.length && limit-- > 0) {
      let best = 0;
      for (let i = 1; i < heap.length; i++) if (priority[heap[i]] < priority[heap[best]]) best = i;
      const k = heap[best];
      heap[best] = heap[heap.length-1];
      heap.pop();
      state[k] = 2;
      if (h(k) < 1.7 && this.clear(X(k),Z(k),goal,radius,true,avoidRoad)) {
        const path: Point[] = [goal];
        for (let i = k; i !== START; i = prev[i]) path.push([X(i),Z(i)]);
        // 跳过同一直线上不必要的细碎点，最后一个目标仍留在原路线中。
        const out: Point[] = [];
        let ax = x, az = z;
        for (let i = path.length-1; i > 0;) {
          let j = 0;
          while (j < i && !this.clear(ax,az,path[j],radius,j === 0,avoidRoad)) j++;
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
        const next = cost[k] + (j < 4 ? cell : cell*Math.SQRT2);
        if (next >= cost[id]) continue;
        const bx = X(id), bz = Z(id);
        if (!state[id] && !this.open(bx,bz,radius,avoidRoad)) { state[id] = 2; continue; }
        if (j >= 4 && !this.open((bx+X(k))*.5,(bz+Z(k))*.5,.41,avoidRoad)) continue;
        if (!state[id]) { heap.push(id); state[id] = 1; }
        cost[id] = next;
        priority[id] = next + h(id) * 1.08;
        prev[id] = k;
      }
    }
    return null;
  }
}
