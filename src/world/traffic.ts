// 车流：在玩家周围的道路上生成车辆，按车道行驶、跟车、等红灯、在路口随机转向。
import * as THREE from 'three';
import { K, type City, type Road } from './city';
import { laneCount, laneEdges } from './roadShape';
import { longVehicle, TurnSweep } from './trafficTurns';
import { carSpeed, type At, type Edge, type Nav } from './nav';
import { CAR_SIZE, CarPool, PAINTS, type CarType } from './vehicles';
import type { Solids } from './solids';
import { Contact, pushBox } from './collision';
import { VehicleBody, VehicleContacts } from './vehiclePhysics';
import { walkerAt, type Walker } from './pedestrianPhysics';
import type { Damage } from './damage';
import { mountRider } from './riderPhysics';
import { FallenBike } from '../actors/fallenBike';
import { playerAxles } from '../actors/dynamics';
import { Drivers } from './drivers';
import type { PedModel } from './peds';
import { carReach, trafficSlot, type StreetCar } from './parking';
import { driverSeat } from '../actors/driving';
import { FootPath } from './footPath';
import { signal } from './props';
import { clamp, damp, dampAngle, wrapPi } from '../util/math';

/** 长车为急弯换道所需的距离 */
const LANE_CHANGE = 40;
export interface Car { on: boolean; type: CarType; color: number; e: Edge; dir: number; lane: number; off: number; s: number; x: number; z: number; y: number; yaw: number; pitch: number; v: number; cap: number; stuck: number; seed: number; hs: number; pedal: number; honk: number; braking: boolean; scan: number; shift: number; aim: number; body?: VehicleBody;
  damage?: Damage; rider?: Walker; fallen?: FallenBike; pickup?: number; path?: [number,number][];
  next?: Turn;
  plateKey: number;
  steer: number;
}
interface Turn { e: Edge; dir: number; dot: number; /** 大于 0 为右转 */ cross?: number; weight: number }
/** 其他会挡路的对象：玩家、行人 */
export interface Block extends Walker { car?: Car; me?: boolean; walker?: boolean }
const HL = (t: CarType) => CAR_SIZE[t][0], HW = (t: CarType) => CAR_SIZE[t][1];
const CELL = 14, key = (x: number, z: number) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);

export class Traffic {
  readonly contacts = new VehicleContacts();
  readonly group = new THREE.Group();
  readonly drivers: Drivers;
  stopped?: Car;
  private stopT = 0;
  private taking = false;
  private glance = 0;
  private local: Car[] = [];
  private recoveryPaths?: FootPath;
  cars: Car[] = []; pool: CarPool; private n = 0; private grid = new Map<number, Block[]>(); private nearby: Block[] = []; private cand: Edge[] = []; private candT = 0; private q: At = { x: 0, z: 0, y: 0, ux: 0, uz: 0 }; private spawnT = 0; density = 1; onHonk: (c: Car) => void = () => {}; private fr = new THREE.Frustum(); private pm = new THREE.Matrix4(); private sp = new THREE.Sphere(new THREE.Vector3(), 4);
  constructor(private city: City, private nav: Nav, readonly max = 160, private solids?: Solids, people:PedModel[] = []) {
    const E0 = nav.edges[0]; for (let i = 0; i < max; i++) { const r = Math.sin(i * 91.7) * 1e4, k = r - Math.floor(r), type: CarType = k < 0.4 ? 'sedan' : k < 0.62 ? 'suv' : k < 0.72 ? 'taxi' : k < 0.76 ? 'bus' : k < 0.82 ? 'van' : 'scooter'; this.cars.push({ on: false, type, color: type === 'taxi' ? 0x2f86d8 : type === 'bus' ? [0x2a9d6a, 0x3a7fc4, 0xe8edf0][i % 3] : type === 'scooter' ? [0xf2c230, 0x2a8fe0, 0xf4f4f4, 0x2b2f36][i % 4] : PAINTS[(i * 7) % PAINTS.length], e: E0, dir: 1, lane: 0, off: 0, s: 0, x: 0, z: 0, y: 0, yaw: 0, pitch: 0, v: 0, cap: 0.86 + ((i * 37) % 30) / 100, stuck: 0, seed: i, plateKey: i+1, steer:0, hs: 0, pedal: 0, honk: 0, braking: false, scan:0, shift:0, aim:0 }); }
    this.pool = new CarPool(['sedan', 'suv', 'taxi', 'bus', 'van', 'scooter'], 90);
    this.drivers = new Drivers(people,city);
    this.group.add(this.pool.group,this.drivers.group);
  }
  setMax(n: number) { this.n = Math.min(n, this.max); for (let i = this.n; i < this.max; i++) this.cars[i].on = false; }
  clear() {
    this.contacts.clear(this.solids);
    this.release();
    this.drivers.clear();
    this.local.length = 0;
    for (const c of this.cars) { c.on = false; c.next = c.body = c.rider = c.fallen = c.path = undefined; }
    this.candT = 0; this.grid.clear(); this.pool.group.children.forEach(o => { o.visible = false; });
  }

  /** 近处慢车可直接接管。对迎面开来的车先招手拦停，车还没到身边不能上车。 */
  carNear(p:THREE.Vector3,range:number) {
    let nearest:{car:Car; distance:number; take:boolean} | undefined;
    for (const c of this.cars) {
      if (!c.on || c.type==='scooter' || Math.abs(p.y-c.y)>1.05) continue;
      const dx=p.x-c.x, dz=p.z-c.z;
      if (dx*dx+dz*dz>23**2) continue;
      const ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
      const along=dx*ux+dz*uz, side=Math.abs(dx*uz-dz*ux);
      const d=carReach(p,c,c.yaw,c.type);
      // 车流拥挤时司机可能提前几米停车。允许走过去，但仍要到达把手才能开门。
      const waiting=this.stopped===c && this.stationary(c);
      const take=(d<range || (waiting && d<3.25)) && (c.type!=='bus' || along>2.4) && this.slow(c);
      if (!take) {
        if (this.stopped || c.v<.7 || along<0 || side>HW(c.type)+1.85 ||
            along+HL(c.type)<c.v*c.v/18 ||
            along>HL(c.type)+clamp(c.v*1.7,3,16)) continue;
      }
      // 已拦下的车优先于路边其他车辆，避免第二次按 F 时误开另一辆。
      const distance=take ? (waiting ? -.1 : d) : d+range;
      if ((nearest && distance>=nearest.distance) || !this.visible(c,p)) continue;
      nearest={car:c,distance,take};
    }
    return nearest;
  }

  private slow(c:Car) {
    return Math.hypot(c.v,c.body?.lateral ?? 0)<4.3 && Math.abs(c.body?.omega ?? 0)<.55;
  }
  private visible(c:Car,p:THREE.Vector3) {
    const dx=c.x-p.x,dz=c.z-p.z,dy=c.y-p.y;
    if (this.city.ray(p.x,p.y+1,p.z,c.x,c.y+1,c.z)<1) return false;
    if (!this.solids) return true;
    // 低处的护栏、站台柱和停放车辆也不能隔空穿过。
    return this.solids.ray(p.x,p.y+.65,p.z,dx,dy,dz,.07,
      this.contacts.cars.filter(a=>a!==c.body))===1;
  }
  stop(c:Car,take:boolean) {
    if (!c.on || c.type==='scooter') return;
    this.stopped=c;
    // 从副驾一侧走近时还要绕过车头或车尾，再给开门和拉扯留足时间。
    this.stopT=take ? 7 : 8;
    this.taking=take;
    c.stuck=0;
  }
  release() {
    if (this.stopped) this.drivers.close(this.stopped);
    this.stopped=undefined;
    this.taking=false;
    this.glance=0;
  }
  canTake(c:Car,p:THREE.Vector3) {
    return this.stopped===c && c.on && c.type!=='scooter' && this.slow(c) &&
      carReach(p,c,c.yaw,c.type)<(this.stationary(c) ? 3.5 : 1.85) && this.visible(c,p);
  }
  stationary(c:Car) {
    return Math.hypot(c.v,c.body?.lateral ?? 0)<=.25 && Math.abs(c.body?.omega ?? 0)<=.18;
  }
  /** 在物理步之后一次性交接。原车从绘制、避让与近场碰撞中一起撤出。 */
  take(c:Car): StreetCar | undefined {
    if (c!==this.stopped || !c.on || c.type==='scooter' || !this.stationary(c)) return;
    const {x,y,z,yaw,pitch,damage,type,color}=c;
    const i=c.body ? this.contacts.cars.indexOf(c.body) : -1;
    if (i>=0) this.contacts.cars.splice(i,1);
    const index=this.local.indexOf(c);
    if (index>=0) this.local.splice(index,1);
    this.drivers.leave(c);
    this.release();
    c.on=false;
    c.body=undefined;
    return {slot:trafficSlot(c.plateKey),traffic:{type,color},x,y,z,yaw,pitch,bank:0,damage};
  }
  /** 某方向的车道中心离路中线的距离（右为正） */
  private laneOff(r: Road, lane: number, sc: boolean, dir = 1) {
    if (sc) return r.w/2-(r.oneway ? 1 : .9);
    const [left,right] = laneEdges(r,dir,Math.min(lane,this.lanes(r,dir)-1));
    return (left+right)/2;
  }
  private lanes(r: Road, dir = 1) { return Math.max(1,laneCount(r,dir)); }
  private usable(r: Road, t: CarType) { return r.kind <= 7 || (r.kind >= 9 && r.kind <= 13) ? !(t === 'scooter' && (r.kind === 0 || r.kind === 9)) && !(t === 'bus' && r.kind > 4) : false; }
  private yAt(q: At, x: number, z: number) {
    const y = Number.isNaN(q.y) ? this.city.ground(x,z) : q.y;
    return this.city.roadHeight(x,z,y) ?? y;
  }

  private spawn(px: number, pz: number, cam: THREE.Camera, near: boolean) {
    const c = this.cars.find((k,i)=>i<this.n && !k.on);
    if (!c || !this.cand.length) return;
    const e = this.cand[Math.floor(Math.random()*this.cand.length)], r = e.r;
    if (!this.usable(r,c.type) || r.len<25) return;
    const dir = r.oneway || Math.random()<.5 ? 1 : -1, s = e.s0+Math.random()*e.len;
    const lane = Math.floor(Math.random()*this.lanes(r,dir)), off = this.laneOff(r,lane,c.type==='scooter',dir);
    const q = this.nav.pose(r,s,dir,off,this.q,longVehicle(c.type)), d = Math.hypot(q.x-px,q.z-pz);
    if (d > 250 || d < (near ? 22 : 70)) return; const y = this.yAt(q, q.x, q.z); this.sp.center.set(q.x, y + 1, q.z); if (!near && d < 170 && this.fr.intersectsSphere(this.sp) && Math.random() < 0.9) return; void cam; for (const b of this.around(q.x, q.z, 1)) if (Math.hypot(b.x - q.x, b.z - q.z) < 11) return;
    if (this.solids && !this.clearance(q.x,y,q.z,q.ux,q.uz,c.type,0)) return;
    if (this.solids && longVehicle(c.type)) {
      const body = this.farBody.set(c.type,{x:q.x,y,z:q.z},Math.atan2(q.ux,q.uz),0);
      if (this.solids.vehicleContact(body,this.farHit)) return;
    }
    c.next = undefined;
    c.steer = c.pedal = 0;
    // 槽位循环复用，已由玩家接管的车不能带着同一块号牌再次生成。
    while (this.solids?.parking.vacant(trafficSlot(c.plateKey))) c.plateKey+=this.max;
    Object.assign(c, { on: true, body:undefined, damage:undefined, rider:undefined, fallen:undefined, path:undefined, pickup:0, scan:0, shift:0, aim:0, braking:false, e, dir, lane, off, s, x: q.x, z: q.z, y, yaw: Math.atan2(q.ux, q.uz), pitch: 0, v: carSpeed(r) * 0.5, stuck: 0, hs: s }); this.put({ x: c.x, z: c.z, y, r: 1, vx: 0, vz: 0, car: c });
  }
  private put(b: Block) { const k = key(b.x, b.z), a = this.grid.get(k); if (a) a.push(b); else this.grid.set(k, [b]); }
  private around(x: number, z: number, n: number): Block[] { const o = this.nearby; o.length = 0; for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const a = this.grid.get(key(x + i * CELL, z + j * CELL)); if (a) o.push(...a); } return o; }
  /** 提前选定路口出口，避免减速时和真正转弯时各随机选择一次。 */
  private nextTurn(c: Car): Turn | undefined {
    const {e:from,dir} = c, node = dir>0 ? from.n1 : from.n0;
    const long = longVehicle(c.type);
    // 取进路口前的切线。节点本身可能已属于折线的下一段。
    const h = this.nav.pose(from.r,dir>0 ? from.s1-.01 : from.s0+.01,dir,0,this.preview);
    const hx = h.ux, hz = h.uz;
    let total = 0, connector: Turn | undefined, across: Turn | undefined;
    const turns: Turn[] = [];
    for (const id of this.nav.at(node)) {
      const e = this.nav.edges[id], d = e.n0===node ? 1 : -1;
      if (e===from || (d<0 && e.r.oneway)) continue;
      const allowed = this.usable(e.r,c.type);
      if (!allowed) {
        // 主路走到尽头时才借连接道驶离，避免在窄桥头强行掉头。公交不进小区支路。
        const link = c.type==='bus' && this.usable(e.r,'van') && e.r.w>=5;
        const access = c.type==='van' && e.r.kind===K.service && e.r.w>=4.5;
        if (!link && !access) continue;
      }
      const ds = Math.min(4,e.len/2);
      const q = this.nav.pose(e.r,d>0 ? e.s0+ds : e.s1-ds,d,0,this.preview);
      const dot = q.ux*hx+q.uz*hz, cross = hx*q.uz-hz*q.ux;
      // 急转超过约 110° 的出口，长车没有足够的转弯半径。
      if (dot<(long ? -.33 : -.75)) continue;
      if (!allowed) {
        if (!connector || dot>connector.dot) connector = {e,dir:d,dot,cross,weight:0};
        continue;
      }
      // 多车道优先从靠近出口的车道转弯，避免从最左侧横穿所有车道右转。
      if (long && dot<.7 && (cross>0 ? c.lane<this.lanes(from.r,dir)-1 : c.lane>0)) {
        if (!across || dot>across.dot) across = {e,dir:d,dot,cross,weight:0};
        continue;
      }
      const weight = (dot>.85 ? 5 : dot>.3 ? 1.6 : 1)*(e.r.kind<=4 ? 2 : e.r.kind<=6 ? .8 : e.r.kind===7 ? .15 : 1)*(e.r===from.r ? 1.6 : 1);
      turns.push({e,dir:d,dot,cross,weight});
      total += weight;
    }
    if (!turns.length) {
      if (across) return across;
      if (connector) return connector;
      return from.r.oneway ? undefined : {e:from,dir:-dir,dot:-1,weight:0};
    }
    let k = Math.random()*total;
    return turns.find(o=>(k-=o.weight)<=0) ?? turns.at(-1);
  }

  private closestLane(r: Road, offset: number, dir: number) {
    let lane = 0;
    for (let i=1;i<this.lanes(r,dir);i++) {
      if (Math.abs(this.laneOff(r,i,false,dir)-offset)<Math.abs(this.laneOff(r,lane,false,dir)-offset)) lane=i;
    }
    return lane;
  }

  private turn(c: Car): boolean {
    const next = c.next ?? this.nextTurn(c);
    c.next = undefined;
    if (!next) return false;
    const {e,dir} = next, n = this.lanes(e.r,dir), long = longVehicle(c.type);
    const changed = c.type!=='scooter' && n!==this.lanes(c.e.r,c.dir);
    c.e = e; c.dir = dir; c.s = dir>0 ? e.s0 : e.s1;
    c.lane = Math.min(c.lane,n-1);
    // 车道增减处按横向位置接到最近的车道，不沿用编号，否则会横跨到路的另一侧。
    if ((long || changed) && next.dot>.7) c.lane = this.closestLane(e.r,c.off,dir);
    else if (!long && Math.random()<.15) c.lane = Math.floor(Math.random()*n);
    return true;
  }

  private preview: At = {x:0,z:0,y:0,ux:0,uz:0};
  private sweep = new TurnSweep();
  private merge(c: Car, q: At) {
    const {e,dir} = c, remain = dir>0 ? e.s1-c.s : c.s-e.s0;
    const distance = Math.max(12,c.v*1.8);
    if (remain>=Math.max(distance,LANE_CHANGE)) return;
    const next = c.next ??= this.nextTurn(c);
    if (!next || next.e.r===e.r) return;
    // 左转的连接道比车身还短时，长车提前换到外侧车道，否则内侧护栏会挡住车尾。
    if (next.dot<.7 && (next.cross ?? 0)<0 && next.e.len<2*HL(c.type)) c.lane = this.lanes(e.r,dir)-1;
    if (remain>=distance || next.dot<.9) return;
    // 宽路并入窄路时提前靠向保留的车道。外扩的新车道在通过接缝后再进入。
    const r = next.e.r, off = this.laneOff(r,this.closestLane(r,c.off,next.dir),false,next.dir);
    const space = e.r.w/2-HW(c.type)-.25;
    const t = 1-remain/distance, delta = (clamp(off,-space,space)-c.off)*t*t*(3-2*t);
    q.x -= q.uz*delta;
    q.z += q.ux*delta;
  }

  private cornerSpeed(c: Car, q: At, curvature: number, speed: number) {
    // 按横向加速度和剩余制动距离限速，在车头进入转角前完成大部分减速。
    const {e,dir} = c, remain = dir>0 ? e.s1-c.s : c.s-e.s0;
    const brake = 3.8, horizon = c.v*c.v/(2*brake)+4;
    let limit = Math.min(speed,Math.sqrt(2.8/Math.max(.001,Math.abs(curvature))));
    if (remain<horizon) {
      const next = c.next ??= this.nextTurn(c);
      if (next && next.dot<.95) {
        const radius = Math.max(6,5/Math.sqrt(2-2*next.dot));
        limit = Math.min(limit,Math.sqrt(2.8*radius+2*brake*Math.max(0,remain-1)));
      }
    }
    if (remain>1) {
      const ds = Math.min(remain-.01,horizon);
      const ahead = this.nav.pose(e.r,c.s+dir*ds,dir,0,this.preview);
      const angle = Math.hypot(ahead.ux-q.ux,ahead.uz-q.uz);
      if (angle>.15) limit = Math.min(limit,Math.sqrt(2.8*ds/angle+brake*ds));
    }
    return limit;
  }

  /** 先计算车流的油门、制动与转向。玩家与近车随后使用相同的物理时间步。 */
  plan(dt: number, clock: number, px: number, pz: number, cam: THREE.Camera, blocks: Block[], stoppedCar?: VehicleBody) {
    if (this.stopped && (!this.stopped.on || (this.stopT-=dt)<=0 ||
        Math.hypot(px-this.stopped.x,pz-this.stopped.z)>24)) this.release();
    const { people,cars } = this.contacts;
    people.length = cars.length = this.local.length = 0;
    for (const b of blocks) if (b.walker) people.push(b);
    this.candT -= dt; if (this.candT <= 0) { this.candT = 1.2; this.cand = []; for (const id of this.city.roadsIn(px - 230, pz - 230, px + 230, pz + 230)) { const r = this.city.roads[id]; if (r.kind > 13 || r.kind === 8) continue; const w = r.kind <= 1 ? 4 : r.kind <= 3 ? 4 : r.kind === 4 ? 3 : 1; for (const e of this.nav.edgesOf(id)) for (let k = Math.ceil((e.len / 40) * w); k > 0; k--) this.cand.push(e); } }
    this.grid.clear(); for (const b of blocks) this.put(b); let live = 0; for (const c of this.cars) if (c.on) { live++; const hl = HL(c.type); for (const d of c.type === 'bus' ? [-3.6, 0, 3.6] : [0]) this.put({ x: c.x + Math.sin(c.yaw) * d, z: c.z + Math.cos(c.yaw) * d, y: c.y, r: Math.min(hl, 2.4), vx: Math.sin(c.yaw) * c.v, vz: Math.cos(c.yaw) * c.v, car: c }); }
    this.fr.setFromProjectionMatrix(this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); const want = Math.round(Math.min(this.n * this.density, this.cand.length * 0.32)); this.spawnT -= dt; const near = live < want * 0.25; for (let i = near ? 14 : 3; i > 0 && live < want; i--) { this.spawn(px, pz, cam, near); }
    for (const c of this.cars) if (c.on) {
      if (!c.fallen) { this.drive(c,dt,clock,px,pz); continue; }
      // 倒地后脱离车道控制器，直到人和车都停稳、骑手走回车旁。
      const p = c.rider!, b = c.fallen;
      if (Math.hypot(c.x-px,c.z-pz)>150 && Math.hypot(p.x-px,p.z-pz)>150) { c.on=false; continue; }
      if (b.stopped && !p.reaction) {
        this.pickup(c,p,dt,stoppedCar);
        if (!c.fallen) continue;
      } else {
        c.pickup = c.scan = 0;
        c.path = undefined;
        if (!p.reaction) p.vx = p.vz = 0;
      }
      this.contacts.cars.push(b);
      this.contacts.people.push(p);
      this.local.push(c);
    }
  }

  private pickup(c: Car, p: Walker, dt: number, stoppedCar?: VehicleBody) {
    const d = Math.hypot(c.x-p.x,c.z-p.z), C = this.city;
    if (d<1.42 && Math.abs(c.y-p.y)<.6 && C.ray(p.x,p.y+.8,p.z,c.x,c.y+.8,c.z)===1) {
      p.vx = p.vz = 0;
      const q = this.nav.pose(c.e.r,c.s,c.dir,c.off,this.q), heading = Math.atan2(q.ux,q.uz);
      c.pickup = (c.pickup ?? 0)+dt;
      // 扶正时把车头转回行驶方向，避免骑手上车那一帧车身突然掉头。
      c.fallen!.face(dampAngle(c.fallen!.yaw,heading,7,dt));
      p.yaw = dampAngle(p.yaw ?? 0,c.pickup<.24 ? Math.atan2(c.x-p.x,c.z-p.z) : heading,10,dt);
      if (c.pickup>.65) {
        c.fallen = c.body = c.path = undefined;
        c.pickup = c.scan = c.stuck = c.v = c.pitch = 0;
        c.yaw = heading;
      }
      return;
    }
    c.pickup = 0;
    c.scan -= dt;
    if (this.solids && c.scan<=0 && Math.abs(p.y-C.ground(p.x,p.z))<.6) {
      c.scan = .65;
      const paths = this.recoveryPaths ??= new FootPath(C,this.solids);
      // 事故车停在骑手与车架之间时，从车头或车尾绕过去。
      paths.blockingCar = stoppedCar;
      const goal:[number,number] = [c.x,c.z];
      c.path = paths.clear(p.x,p.z,goal,.36) ? undefined : paths.bypass(p.x,p.z,goal,false) ?? undefined;
    }
    while (c.path?.length && Math.hypot(c.path[0][0]-p.x,c.path[0][1]-p.z)<.18) c.path.shift();
    const [x,z] = c.path?.[0] ?? [c.x,c.z];
    const t = Math.min(1,1.55*dt/(Math.hypot(x-p.x,z-p.z)||1)), q = this.probe;
    q.x=p.x+(x-p.x)*t; q.z=p.z+(z-p.z)*t;
    C.resolve(q,p.y,p.r); this.solids?.push(q,p.y,p.r);
    const h = C.heightAt(q.x,q.z,p.y);
    if (Math.abs(h-p.y)>.48 || (C.wet(q.x,q.z) && !C.deckAt(q.x,q.z,h))) {
      p.vx=p.vz=0;
      return;
    }
    p.vx=(q.x-p.x)/(dt||1); p.vz=(q.z-p.z)/(dt||1);
    p.x=q.x; p.z=q.z; p.y=h;
    p.yaw=dampAngle(p.yaw ?? 0,Math.atan2(p.vx,p.vz),10,dt);
  }

  /** 独立运行车流（没有玩家控制器时）。 */
  update(dt: number, clock: number, px: number, pz: number, cam: THREE.Camera, blocks: Block[]) {
    this.plan(dt,clock,px,pz,cam,blocks);
    const steps = Math.ceil(dt*120);
    for (let i=0;i<steps;i++) this.contacts.step(dt/steps,this.city,this.solids);
    this.finish(cam,dt);
  }

  finish(cam: THREE.Camera, dt=0) {
    this.contacts.finish(this.city,this.solids);
    for (const c of this.local) {
      const a = c.body!;
      c.damage = a.damage;
      const r = a.rider?.reaction;
      if (r && r.kind!=='stumble') {
        c.body = c.fallen = new FallenBike(a);
        c.pickup = 0;
      }
      if (c.fallen) { c.y=c.fallen.y; c.pitch=c.fallen.pitch; }
      c.x = a.x; c.z = a.z; c.yaw = a.yaw;
      c.v = a.speed;
      if (a.impact > .8) c.braking = true;
    }
    this.fr.setFromProjectionMatrix(this.pm.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse));
    this.pool.begin(cam.position);
    this.drivers.begin(cam.position);
    for (const c of this.cars) {
      if (!c.on) continue;
      this.sp.center.set(c.x, c.y + 1, c.z);
      this.sp.radius = HL(c.type) + 1;
      // 近处即使在背后也会投下影子，远车只保留视野内的。
      if (this.sp.center.distanceToSquared(cam.position) < 85 ** 2 || this.fr.intersectsSphere(this.sp)) {
        const focus=c===this.stopped;
        const d2=focus && this.taking ? 0 : this.sp.center.distanceToSquared(cam.position);
        if (this.drivers.draw(c,d2,dt,focus ? this.glance : 0)) continue;
        const b = c.fallen, r = c.rider?.reaction;
        const tip = b ? b.tip*clamp(1-(c.pickup ?? 0)/.65) : 0;
        const bank = b ? b.bank+tip : r ? -.68*r.side*r.tilt : 0;
        const x = .52*Math.sin(tip), y = b ? b.lift+Math.max(0,.32*Math.abs(Math.sin(tip))-1.02*Math.cos(tip)) : 0;
        this.pool.add(c.type,c.x+x*Math.cos(c.yaw),c.y+y,c.z-x*Math.sin(c.yaw),c.yaw,c.pitch,bank,c.color,!b,c.braking,c.plateKey,c.damage,c.pedal);
      }
    }
    this.sp.radius = 4;
    this.pool.end();
  }
  private probe = { x:0,z:0 };
  private obstructed(x:number,y:number,z:number,r:number,h:number) {
    this.probe.x = x;
    this.probe.z = z;
    return this.city.resolve(this.probe,y,r,h) || this.solids?.push(this.probe,y,r);
  }

  private clearance(x:number,y:number,z:number,ux:number,uz:number,type:CarType,margin:number) {
    const [hl,hw,h] = CAR_SIZE[type], axle = hl-hw;
    return !this.obstructed(x,y,z,hw+margin,h) &&
      !this.obstructed(x+ux*axle,y,z+uz*axle,hw+margin,h) &&
      !this.obstructed(x-ux*axle,y,z-uz*axle,hw+margin,h);
  }

  /** 遇到路边车列和突出的楼角，提前向畅通的一侧借位。窄巷减速通过。 */
  private chooseOffset(c:Car,q:At) {
    const y = this.yAt(q,q.x,q.z), limit = c.e.r.w*.5-HW(c.type);
    const clear = (k:number) => this.clearance(q.x+q.uz*k,y,q.z-q.ux*k,q.ux,q.uz,c.type,.26);
    if (clear(0)) return 0;
    if (c.aim && Math.abs(c.off-c.aim) <= limit && clear(c.aim)) return c.aim;
    for (const k of [.85,-.85,1.65,-1.65,2.45,-2.45,3.1,-3.1]) {
      if (Math.abs(c.off-k) <= limit && clear(k)) return k;
    }
    return 0;
  }

  // 车流移出近场求解范围后复用同一轮廓，避免受损车辆在切换距离时突然弹离障碍。
  private farBody = new VehicleBody();
  private farHit = new Contact();
  private avoidContact(c: Car) {
    const a = this.farBody.set(c.type,c,c.yaw,c.v), q = this.farHit;
    a.damage = c.damage;
    for (let i=0;i<3;i++) {
      if (!this.contacts.wallContact(a,this.city,q,false) && !this.solids?.vehicleContact(a,q)) break;
      const approach = -(a.ux*q.nx+a.uz*q.nz);
      if (approach > .25) {
        c.v *= 1-approach*approach;
        c.braking = true;
      }
      a.x += q.nx*(q.depth+1e-5);
      a.z += q.nz*(q.depth+1e-5);
    }
    c.x = a.x; c.z = a.z;
  }

  private drive(c: Car, dt: number, clock: number, px: number, pz: number) {
    const d0 = Math.hypot(c.x - px, c.z - pz); if (d0 > 300) { c.on = false; return; } const r = c.e.r, sc = c.type === 'scooter', hl = HL(c.type), hw = HW(c.type), ux = Math.sin(c.yaw), uz = Math.cos(c.yaw); let top = Math.min(carSpeed(r) * c.cap, sc ? 7.5 : 24); if (c.type === 'bus') top = Math.min(top, 12);
    // 转弯减速
    const long = longVehicle(c.type);
    const look = long ? Math.max(5.4,hl+1.35) : 4.5+Math.max(0,c.v)*.55;
    // 红灯：停止线在前方且还没越线
    let gap = Infinity; if (!sc || c.seed % 3) for (const [at, dir] of this.nav.stops(r)) if (dir === c.dir) { const g = (at - c.hs) * c.dir - hl; if (g > -1.2 && g < 45) { const q = this.nav.pose(r, at, dir, 0, this.q), sg = signal(Math.abs(q.ux) > Math.abs(q.uz) ? 0 : 1, clock); if (sg === 'r' || (sg === 'y' && g > c.v * 1.1)) gap = Math.min(gap, Math.max(0, g)); } }
    // 跟车与避让
    let lead = Infinity, lv = 0, me = false; const squeeze = c.stuck > 9 ? 0.55 : 1, rng = Math.min(3, 1 + Math.floor((Math.abs(c.v) * 1.7) / CELL)); for (const b of this.around(c.x + ux * c.v * 0.6, c.z + uz * c.v * 0.6, rng)) { if (b.car === c || Math.abs(b.y - c.y) > 2.6) continue; const dx = b.x - c.x, dz = b.z - c.z, f = dx * ux + dz * uz, l = Math.abs(dx * uz - dz * ux); if (f <= 0.3) continue; const br = b.car ? HW(b.car.type) : b.r, along = b.vx * ux + b.vz * uz; let w = (hw + br + 0.22) * squeeze; if (b.car) { const cd = Math.cos(b.car.yaw - c.yaw); if (cd < -0.6) { if (l > hw + br * 0.7) continue; } else if (Math.abs(cd) < 0.7) w += 0.9; if (c.stuck > 6 && c.seed < b.car.seed && Math.abs(cd) < 0.8) continue; } if (l > w + f * 0.02) continue; const g = f - hl - (b.car ? HL(b.car.type) * Math.max(0.42, Math.abs(Math.cos(b.car.yaw - c.yaw))) : b.r); if (g < lead) { lead = g; lv = Math.max(0, along); me = !!b.me; } }
    let v = top; const A = 3.4; if (gap < 60) v = Math.min(v, Math.sqrt(2 * A * Math.max(0, gap - 0.6))); if (lead < 60) v = Math.min(v, lv + Math.sqrt(2 * A * Math.max(0, lead - 1.9)) * (lv > 0.5 ? 0.75 : 1)); if (lead < 1.2) v = 0;
    // 沿车道追一个前方目标点
    let q = this.nav.pose(r,c.s,c.dir,c.off,this.q,long), guard = 0;
    const tgt = this.laneOff(r,c.lane,sc,c.dir);
    c.off = damp(c.off,tgt,1.6,dt);
    while (Math.hypot(q.x-c.x,q.z-c.z)<look && guard++<24) {
      c.s += c.dir*.8;
      if (c.dir>0 ? c.s>=c.e.s1 : c.s<=c.e.s0) {
        const old = c.e.r;
        if (!this.turn(c)) { c.on = false; return; }
        if (c.e.r!==old) c.off = this.laneOff(c.e.r,c.lane,sc,c.dir);
      }
      q = this.nav.pose(c.e.r,c.s,c.dir,c.off,this.q,long);
    }
    if (long) this.merge(c,q);
    if (this.solids && d0 < 135) {
      c.scan -= dt;
      if (c.scan <= 0) {
        c.aim = this.chooseOffset(c,q);
        c.scan = .14 + (c.seed % 5)*.012;
      }
      c.shift = damp(c.shift,c.aim,5,dt);
      if (Math.abs(c.shift) > .15) v = Math.min(v,top*.74);
    } else c.aim = c.shift = 0;
    const want = Math.atan2(q.x+q.uz*c.shift-c.x,q.z-q.ux*c.shift-c.z), dy = wrapPi(want - c.yaw), D = Math.hypot(q.x - c.x, q.z - c.z); v = Math.min(v, top * clamp(1.25 - Math.abs(dy) * 1.5, 0.24, 1) + 0.8);
    let curve = 2*Math.sin(dy)/Math.max(3,D);
    if (long) {
      curve = this.sweep.steer(this.solids,c,ux,uz,curve,q.y,dt);
      v = this.cornerSpeed(c,q,curve,v);
    }
    if (!sc && d0<46) {
      const axles=playerAxles(c.type);
      c.steer=damp(c.steer,clamp(Math.atan((axles.front-axles.rear)*curve),-.6,.6),9,dt);
    }
    const stopping=this.stopped===c;
    let brake=c.v>.2 && lead<3 ? 11 : 5.5;
    if (stopping) {
      // 玩家在车道中时留出车头余量，站在路旁则让前门尽量停在玩家身边。
      const f=(px-c.x)*ux+(pz-c.z)*uz, side=(px-c.x)*uz-(pz-c.z)*ux;
      const target=Math.abs(side)<hw+.56 ? hl+1 : driverSeat(c.type).z;
      this.glance=clamp(Math.atan2(side,Math.max(.5,f-driverSeat(c.type).z)),-1,1);
      brake=this.taking || (!me && lead<3) ? 10 : clamp(.5*c.v*c.v/Math.max(.05,f-target),1.25,9);
      v=0;
    }
    c.braking = stopping || v < c.v - 0.25 || (c.v < 0.3 && (gap < 3 || lead < 4));
    // 被撞后短暂后滑，刹稳后再恢复沿车道行驶。
    if (c.v < 0) c.v = Math.min(0,c.v+8*dt);
    else if (v > c.v) c.v = Math.min(v,c.v+(sc ? 2.6 : c.type === 'bus' ? 1.2 : 2.3)*dt);
    else c.v = Math.max(v,c.v-brake*dt);
    c.yaw += clamp(curve*c.v,-1.6,1.6)*dt;
    c.pedal += c.v*dt;
    if (stopping) c.stuck=0;
    else if (c.v < .35) {
      if (gap > 6) c.stuck += dt;
      if (me && lead < 2.5 && c.honk <= 0 && c.stuck > 1.4) {
        c.honk = 6+Math.random()*5;
        this.onHonk(c);
      }
    } else c.stuck = Math.max(0,c.stuck-dt*3);
    c.honk -= dt;
    if ((c.stuck > 22 && d0 > 45) || c.stuck > 50) { c.on = false; return; }
    if (d0 < 36) {
      // 路线只给出目标速度，不直接覆盖碰撞留下的横移和旋转。
      const a = c.body ??= new VehicleBody();
      a.set(c.type,c,c.yaw,c.v,a.lateral*Math.exp(-5*dt),a.omega*Math.exp(-6*dt));
      a.damage = c.damage;
      if (sc) mountRider(a,c.rider ??= walkerAt(c,c.yaw,1));
      this.local.push(c);
      this.contacts.cars.push(a);
    } else {
      c.body = c.rider = undefined;
      c.x += Math.sin(c.yaw)*c.v*dt;
      c.z += Math.cos(c.yaw)*c.v*dt;
      if (this.solids && d0 < 95 && c.v > .02) this.avoidContact(c);
    }
    // 近车稍后才真正移动，用预计位置采样高度，避免坡上的车身落后一帧。
    c.hs = c.s - c.dir*D;
    const x = c.x+(c.body?.vx ?? 0)*dt, z = c.z+(c.body?.vz ?? 0)*dt;
    // 前视点已驶出引道时，后轮可能还在坡上。按车身当前所在的桥层取高。
    const p = this.deckY(x,z,c.y,q.y);
    const nx = x+Math.sin(c.yaw)*hl*.6, nz = z+Math.cos(c.yaw)*hl*.6;
    const py = Number.isNaN(q.y) ? this.deckY(nx,nz,p,q.y) : p+(q.y-p)*hl*.6/Math.max(D,3);
    c.y = Math.abs(p-c.y)>3 ? p : damp(c.y,p,14,dt);
    if (c.body) c.body.y = c.y;
    c.pitch = damp(c.pitch,-Math.atan2(py-p,hl*.6),8,dt);
  }
  private deckY(x: number, z: number, y: number, fallback: number) {
    const h = this.city.roadHeight(x,z,y);
    if (h!==null) return h;
    if (Number.isNaN(fallback)) return this.city.ground(x,z);
    return Math.abs(fallback-y)>2.5 ? y : fallback;
  }
  /** 将行人或骑行者推出车辆，使用当前物理小步中的位置。 */
  push(p: { x: number; z: number }, y: number, r: number): Car | null {
    let hit: Car | null = null;
    for (const b of this.around(p.x, p.z, 1)) {
      const c = b.car;
      if (!c || !c.on || Math.abs(c.y - y) > 2 || c === hit) continue;
      const a = c.body ?? c;
      if (pushBox(p,r,a.x,a.z,Math.sin(a.yaw),Math.cos(a.yaw),HL(c.type),HW(c.type),a.damage)) hit = c;
    }
    return hit;
  }
}
