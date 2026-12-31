// 车流：在玩家周围的道路上生成车辆，按车道行驶、跟车、等红灯、在路口随机转向。
import * as THREE from 'three';
import { K, type City, type Road } from './city';
import { laneCount, laneEdges } from './roadShape';
import { TrafficGaps, type Maneuver } from './trafficGaps';
import { TrafficJunctions } from './trafficJunctions';
import { circular, TrafficRoutes, usableRoad, type Turn } from './trafficRoutes';
import { Turnarounds, type Reversal } from './turnaround';
import { longVehicle, TurnSweep } from './trafficTurns';
import { carSpeed, type At, type Edge, type Nav } from './nav';
import { TRAFFIC_SIZE } from './vehicleSize';
import { CarPool, PAINTS, type CarType } from './vehicles';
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
  reversal?: Reversal;
  arcStep?: number;
  entryInset?: number;
  bend?: Reversal | null;
  dodge?: Maneuver;
  makeRoom?: Car;
  hold?: number;
  retry?: number;
  red?: boolean;
  queued?: boolean;
  waiting?: Car;
  plateKey: number;
  steer: number;
}
/** 其他会挡路的对象：玩家、行人 */
export interface Block extends Walker { car?: Car; me?: boolean; walker?: boolean }
const HL = (t: CarType) => TRAFFIC_SIZE[t][0], HW = (t: CarType) => TRAFFIC_SIZE[t][1];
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
  private turns: Turnarounds;
  private routes: TrafficRoutes;
  private junctions:TrafficJunctions;
  private gaps = new TrafficGaps();
  constructor(private city: City, private nav: Nav, readonly max = 160, private solids?: Solids, people:PedModel[] = []) {
    this.junctions=new TrafficJunctions(nav);
    this.turns = new Turnarounds(city,nav,solids);
    this.routes = new TrafficRoutes(nav,this.turns);
    this.sweep = new TurnSweep(city);
    const E0 = nav.edges[0]; for (let i = 0; i < max; i++) { const r = Math.sin(i * 91.7) * 1e4, k = r - Math.floor(r), type: CarType = k < 0.4 ? 'sedan' : k < 0.62 ? 'suv' : k < 0.72 ? 'taxi' : k < 0.76 ? 'bus' : k < 0.82 ? 'van' : 'scooter'; this.cars.push({ on: false, type, color: type === 'taxi' ? 0x2f86d8 : type === 'bus' ? [0x2a9d6a, 0x3a7fc4, 0xe8edf0][i % 3] : type === 'scooter' ? [0xf2c230, 0x2a8fe0, 0xf4f4f4, 0x2b2f36][i % 4] : PAINTS[(i * 7) % PAINTS.length], e: E0, dir: 1, lane: 0, off: 0, s: 0, x: 0, z: 0, y: 0, yaw: 0, pitch: 0, v: 0, cap: 0.86 + ((i * 37) % 30) / 100, stuck: 0, seed: i, plateKey: i+1, steer:0, hs: 0, pedal: 0, honk: 0, braking: false, scan:0, shift:0, aim:0 }); }
    this.pool = new CarPool(['sedan', 'suv', 'taxi', 'bus', 'van', 'scooter'], 90);
    this.drivers = new Drivers(people,city);
    this.group.add(this.pool.group,this.drivers.group);
  }
  setMax(n: number) { this.n = Math.min(n, this.max); for (let i = this.n; i < this.max; i++) this.cars[i].on = false; }
  clear() {
    this.contacts.clear(this.solids);
    this.junctions.clear();
    this.release();
    this.drivers.clear();
    this.local.length = 0;
    for (const c of this.cars) {
      c.on=c.red=c.queued=false;
      c.entryInset=0;
      c.bend=c.reversal=c.next=c.body=c.rider=c.fallen=c.path=undefined;
      c.waiting=c.dodge=c.retry=c.makeRoom=c.hold=undefined;
    }
    this.gaps.begin();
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
  private usable = usableRoad;
  private yAt(q: At, x: number, z: number) {
    const y = Number.isNaN(q.y) ? this.city.ground(x,z) : q.y;
    return this.city.roadHeight(x,z,y) ?? y;
  }

  /** 地图边缘截断的单向高架没有上游桥板，车辆从整车都能落在桥上的位置起步。 */
  private startInset(e:Edge,dir:number,type:CarType) {
    if (dir<0 || e.s0!==0 || !e.r.oneway || !e.r.deck?.[0]) return 0;
    return this.nav.at(e.n0).some(id=>id!==e.id && this.nav.edges[id].r.kind<K.pedestrian) ? 0 : HL(type)+.15;
  }

  private spawnable = new Map<CarType,boolean>();
  private candidates(px:number,pz:number) {
    this.cand.length=0;
    this.spawnable.clear();
    for (const id of this.city.roadsIn(px-230,pz-230,px+230,pz+230)) {
      const r=this.city.roads[id];
      if (!this.usable(r,'sedan')) continue;
      const w=r.kind<=3 ? 4 : r.kind===4 ? 3 : 1;
      for (const e of this.nav.edgesOf(id)) {
        // 两头都不连接机动车道的孤立路段没有目的地，生成的车只能原路反复掉头。
        if (!r.oneway && [e.n0,e.n1].every(n=>this.nav.at(n).every(i=>
          i===e.id || this.nav.edges[i].r.kind>=K.pedestrian))) continue;
        for (let k=Math.ceil(e.len/40*w);k>0;k--) this.cand.push(e);
      }
    }
  }

  private canSpawn(type:CarType) {
    // 支路没有公交线路、高速没有电动车道时，空闲车位不能堵住其他车型的生成。
    let ok=this.spawnable.get(type);
    if (ok===undefined) {
      ok=this.cand.some(e=>e.r.len>=25 && this.usable(e.r,type) && !circular(e.r));
      this.spawnable.set(type,ok);
    }
    return ok;
  }

  private spawn(px: number, pz: number, cam: THREE.Camera, near: boolean) {
    if (!this.cand.length) return;
    const c = this.cars.find((k,i)=>i<this.n && !k.on && this.canSpawn(k.type));
    if (!c) return;
    const e = this.cand[Math.floor(Math.random()*this.cand.length)], r = e.r;
    if (!this.usable(r,c.type) || r.len<25 || circular(r)) return;
    const dir = r.oneway || Math.random()<.5 ? 1 : -1, s = e.s0+Math.random()*e.len;
    const remaining=dir>0 ? e.s1-s : s-e.s0;
    if (s-e.s0<this.startInset(e,dir,c.type)) return;
    if (this.junctions.narrowEnd(e,dir) && this.cars.some(p=>p.on && (p.e===e || p.next?.e===e))) return;
    const speed=Math.min(carSpeed(r)*.5,c.type==='scooter' ? 5 : 12);
    if (remaining<HL(c.type)+4+speed*speed/7 || !this.routes.viable(e,dir,c.type)) return;
    const lane = Math.floor(Math.random()*this.lanes(r,dir)), off = this.laneOff(r,lane,c.type==='scooter',dir);
    const q = this.nav.pose(r,s,dir,off,this.q,longVehicle(c.type)), d = Math.hypot(q.x-px,q.z-pz);
    if (d > 250 || d < (near ? 22 : 70)) return; const y = this.yAt(q, q.x, q.z); this.sp.center.set(q.x, y + 1, q.z); if (!near && d < 170 && this.fr.intersectsSphere(this.sp) && Math.random() < 0.9) return; void cam; for (const b of this.around(q.x, q.z, 1)) if (Math.hypot(b.x - q.x, b.z - q.z) < 11) return;
    // 不在已经排长队的同一车道继续生成新车，其他来向仍可正常生成。
    let queue=0;
    for (const p of this.cars) {
      if (!p.on || p.e.r!==r || p.dir!==dir || p.lane!==lane || Math.abs(p.v)>.9) continue;
      const ahead=(p.hs-s)*dir;
      if (ahead>0 && ahead<115 && ++queue>=3) return;
    }
    if (!r.oneway && remaining<28) {
      // 确保刚生成的车辆来得及在掉头起点前刹停，尤其是斜接路口的外侧车道。
      const back=this.routes.choices({e,dir,lane,type:c.type})[0]?.back;
      if (back && (back.s-s)*dir<speed*speed/7+.5) return;
    }
    if (this.solids && !this.clearance(q.x,y,q.z,q.ux,q.uz,c.type,0)) return;
    if (this.solids) {
      const body = this.farBody.setTraffic(c.type,{x:q.x,y,z:q.z},Math.atan2(q.ux,q.uz),0);
      if (this.solids.vehicleContact(body,this.farHit)) return;
      // 不能刚生成就贴着前方车列，此时已经来不及转向。
      for (const ds of [3,6,9]) {
        if (ds>=remaining) break;
        const p=this.nav.pose(r,s+ds*dir,dir,off,this.preview,longVehicle(c.type));
        if (p.ux*q.ux+p.uz*q.uz<.85) return;
        body.setTraffic(c.type,p,Math.atan2(p.ux,p.uz),0);
        body.y=this.yAt(p,p.x,p.z);
        if (this.solids.vehicleContact(body,this.farHit)) return;
      }
    }
    c.bend = c.reversal = c.next = c.waiting = undefined;
    c.red=c.queued=false;
    c.dodge=c.retry=c.makeRoom=c.hold=undefined;
    c.entryInset=0;
    c.steer = c.pedal = 0;
    // 槽位循环复用，已由玩家接管的车不能带着同一块号牌再次生成。
    while (this.solids?.parking.vacant(trafficSlot(c.plateKey))) c.plateKey+=this.max;
    Object.assign(c, { on: true, body:undefined, damage:undefined, rider:undefined, fallen:undefined, path:undefined, pickup:0, scan:0, shift:0, aim:0, braking:false, e, dir, lane, off, s, x: q.x, z: q.z, y, yaw: Math.atan2(q.ux, q.uz), pitch: 0, v: speed, stuck: 0, hs: s }); this.put({ x: c.x, z: c.z, y, r: 1, vx: 0, vz: 0, car: c });
  }
  private put(b: Block) { const k = key(b.x, b.z), a = this.grid.get(k); if (a) a.push(b); else this.grid.set(k, [b]); }
  private around(x: number, z: number, n: number): Block[] { const o = this.nearby; o.length = 0; for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const a = this.grid.get(key(x + i * CELL, z + j * CELL)); if (a) o.push(...a); } return o; }
  /** 提前选定路口出口，避免减速时和真正转弯时各随机选择一次。 */
  private nextTurn(c: Car) { return this.routes.pick(c); }

  private exitLane(next:Turn, offset:number) {
    if (next.dot>.7) return this.closestLane(next.e.r,offset,next.dir);
    if (next.outer) return next.cross>0 ? 0 : this.lanes(next.e.r,next.dir)-1;
    return next.cross>0 ? this.lanes(next.e.r,next.dir)-1 : 0;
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
    if (!next || next.e===c.e) return false;
    c.next = next.after;
    c.bend=undefined;
    const {e,dir} = next;
    c.e = e; c.dir = dir; c.s = dir>0 ? e.s0 : e.s1;
    c.lane = this.exitLane(next,c.off);
    c.entryInset=this.turnInset(c,next);
    return true;
  }

  // 急右转时后轮比车头更靠近内侧路缘。起转前往车道内侧收，出弯再平顺回到车道中央。
  private turnInset(c:Car,t:Turn) {
    if (t.back || t.cross<=0 || t.dot>.42) return 0;
    if (t.e.r.kind===K.service && !t.e.r.oneway && t.e.r.w<=5) return 1;
    return c.type==='bus' ? .45 : c.type==='van' ? .75 : .85;
  }

  private target(c:Car,wide:boolean) {
    const {e,s,dir}=c;
    let off=c.off;
    if (!c.next?.back && !c.bend) {
      // 单车道支路的两向车辆共用一幅路。刚从路口拐进来时，先给车头外摆留出余量。
      const bias=e.r.kind===K.service && !e.r.oneway && e.r.w<=5 ? .85 : c.entryInset;
      if (bias) {
        const d=dir>0 ? s-e.s0 : e.s1-s;
        off-=bias*clamp((16-d/(c.type==='bus' ? 1.55 : 1))/7,0,1);
      }
    }
    return this.nav.pose(e.r,s,dir,off,this.q,wide);
  }

  private preview: At = {x:0,z:0,y:0,ux:0,uz:0};
  private sweep: TurnSweep;
  private merge(c: Car, q: At) {
    const {e,dir} = c, remain = dir>0 ? e.s1-c.s : c.s-e.s0;
    const distance = Math.max(12,c.v*1.8);
    if (remain>=Math.max(distance,LANE_CHANGE)) return;
    const next = c.next ??= this.nextTurn(c);
    if (!next || next.e===e) return;
    // 斑马线可能把进入回头弯的直道切得比公交还短，在上一段直道就为车尾留出空间。
    if (longVehicle(c.type) && next.dot>.92 && next.e.len<2*HL(c.type) && e.r.oneway) {
      const lane=this.exitLane(next,c.off);
      const bend=next.after ??= this.routes.pick({e:next.e,dir:next.dir,type:c.type,lane});
      if (bend && bend.e.len<11 && Math.abs(bend.cross)>.65) {
        const out=bend.after ??= this.routes.pick({e:bend.e,dir:bend.dir,type:c.type,lane:this.exitLane(bend,c.off)});
        if (out && bend.cross*out.cross>.45) {
          c.lane=bend.cross>0 ? 0 : this.lanes(e.r,dir)-1;
          return;
        }
      }
    }
    if (next.e.r===e.r && next.dot>.7) return;
    if (next.dot<.7) {
      const last=this.lanes(e.r,dir)-1;
      c.lane=next.cross>0 ? last : 0;
      // 两次同向急转连成回头弯时，长车要从外侧进弯，给后轮留下转弯半径。
      if (longVehicle(c.type)) {
        if (next.outer===undefined) {
          const h=this.nav.pose(e.r,dir>0 ? e.s1-Math.min(e.len,10) : e.s0+Math.min(e.len,10),dir,0,this.preview);
          const x=h.ux, z=h.uz, v=next.e;
          this.nav.pose(v.r,next.dir>0 ? v.s0+Math.min(v.len,10) : v.s1-Math.min(v.len,10),next.dir,0,h);
          next.outer=x*h.ux+z*h.uz<-.72;
        }
        if (next.outer) c.lane=next.cross>0 ? 0 : last;
        else if (next.e.len<11) {
          const after=next.after ??= this.routes.pick({e:next.e,dir:next.dir,type:c.type,lane:this.exitLane(next,c.off)});
          if (after && next.cross*after.cross>.55) c.lane=next.cross>0 ? 0 : last;
          else if (next.cross<0 && next.e.len<2*HL(c.type)) c.lane=last;
        }
      }
    }
    const reserve=this.turnInset(c,next);
    if (reserve) {
      const shift=reserve*clamp((18-remain/(c.type==='bus' ? 1.55 : 1))/6,0,1);
      q.x+=q.uz*shift;
      q.z-=q.ux*shift;
    }
    if (remain>=distance || next.dot<.9) return;
    // 宽路并入窄路时提前靠向保留的车道。外扩的新车道在通过接缝后再进入。
    const r = next.e.r, off = this.laneOff(r,this.closestLane(r,c.off,next.dir),false,next.dir);
    const space = e.r.w/2-HW(c.type)-.25;
    const t = 1-remain/distance, delta = (clamp(off,-space,space)-c.off)*t*t*(3-2*t);
    q.x -= q.uz*delta;
    q.z += q.ux*delta;
  }

  /** 右转内侧的两条车道线在节点之前就已相交。由两条切线和转弯半径算出入弯距离。 */
  private turnLead(c: Car, next: Turn) {
    if (next.dot>-.25 || Math.abs(next.cross)<.01 || next.back) return 0;
    // 第一段急弯还没转过去，不能提前追逐下一段折返的出口。
    if (c.e.len<22 && c.e.r.oneway) {
      const h=this.nav.pose(c.e.r,c.s,c.dir,0,this.preview);
      if (Math.sin(c.yaw)*h.ux+Math.cos(c.yaw)*h.uz<.55) return 0;
    }
    const sc=c.type==='scooter', r=next.e.r;
    const off=this.laneOff(r,this.exitLane(next,c.off),sc,next.dir);
    const radius=sc ? 1.7 : c.type==='bus' ? 5.4 : c.type==='van' ? 4.1 : 3.4;
    // 右转时进出两段都会向内收，按实际追踪线缩短提前量，防止从路口内角切过去。
    const inset=next.cross>0 ? (sc ? 1.1 : Math.min(.5,this.turnInset(c,next))) : 0;
    return Math.min(14,(off-c.off*next.dot)/next.cross+(radius-inset)*Math.abs(next.cross)/(1+next.dot));
  }

  private cornerSpeed(c: Car, q: At, curvature: number, speed: number) {
    const {e,dir} = c, remain = dir>0 ? e.s1-c.s : c.s-e.s0;
    const brake = 3.8, horizon = c.v*c.v/(2*brake)+10;
    let limit = Math.min(speed,Math.sqrt(2.8/Math.max(.001,Math.abs(curvature))));
    // 斑马线、辅路会把同一条道路分成几米长的边。提前看穿这些边，在前一段就开始制动。
    if (remain<horizon) {
      let next=c.next ??= this.nextTurn(c), distance=remain, before=e;
      let lane=c.lane, off=c.off;
      for (let i=0;next && distance<horizon && i<8;i++) {
        if (next.back) {
          const inset=next.back.resume || next.dir<0 ? before.s1-next.back.s : next.back.s-before.s0;
          limit=Math.min(limit,Math.sqrt(2*brake*Math.max(0,distance-inset+(before===e ? 3 : 0))+4));
          break;
        }
        // 匝道的入口经常与主线平行，驶入数米才急转；在主线上就要按照出口弯道减速。
        const dot=next.bend;
        if (dot<.985) {
          const radius=Math.max(c.type==='scooter' ? 2.2 : longVehicle(c.type) ? 5.2 : 3.6,4/Math.sqrt(2-2*dot));
          const lead=this.turnLead(c,next);
          limit=Math.min(limit,Math.sqrt(2.8*radius+2*brake*Math.max(0,distance-Math.max(1,lead-2))));
        }
        limit=Math.min(limit,Math.sqrt(carSpeed(next.e.r)**2+2*brake*distance));
        distance+=next.e.len;
        if (distance>=horizon) break;
        lane=this.exitLane(next,off);
        before=next.e;
        off=this.laneOff(before.r,lane,c.type==='scooter',next.dir);
        next=next.after ??= this.routes.pick({e:before,dir:next.dir,type:c.type,lane});
      }
    }
    if (remain>1) {
      const ds = Math.min(remain-.01,horizon);
      const ahead = this.nav.pose(e.r,c.s+dir*ds,dir,0,this.preview);
      const angle = Math.hypot(ahead.ux-q.ux,ahead.uz-q.uz);
      if (angle>.15) limit = Math.min(limit,Math.sqrt(2.8*ds/angle+brake*ds));
      if (angle>.65) {
        // 没有路网节点的折角也要减速。沿剩余短弧找到车头将开始转向的地方。
        for (let s=2;s<=ds;s+=2) {
          const p=this.nav.pose(e.r,c.s+dir*s,dir,0,this.preview);
          if (p.ux*q.ux+p.uz*q.uz>.8) continue;
          limit=Math.min(limit,Math.sqrt((longVehicle(c.type) ? 14 : 9)+2*brake*Math.max(0,s-3)));
          break;
        }
      }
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
    this.candT-=dt;
    if (this.candT<=0) {
      this.candT=1.2;
      this.candidates(px,pz);
    }
    this.junctions.begin(clock);
    this.gaps.begin();
    this.grid.clear();
    for (const b of blocks) this.put(b);
    let live=0;
    for (const c of this.cars) if (c.on) {
      live++;
      this.put({ x:c.x,z:c.z,y:c.y,r:HW(c.type),vx:Math.sin(c.yaw)*c.v,vz:Math.cos(c.yaw)*c.v,car:c });
    }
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
      // 圆弧用弦向速度积分位置。下一帧恢复切向速度，别把弦与切线的夹角累积成侧滑。
      // 只修正控制器给出的分量，保留求解器产生的实际冲量。
      if (c.arcStep) {
        const half=c.arcStep/2, chord=c.v*Math.sin(half)/half;
        a.vx+=c.v*Math.sin(c.yaw)-chord*Math.sin(c.yaw-half);
        a.vz+=c.v*Math.cos(c.yaw)-chord*Math.cos(c.yaw-half);
        c.arcStep=0;
      }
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
    const [hl,hw,h] = TRAFFIC_SIZE[type], axle = hl-hw;
    return !this.obstructed(x,y,z,hw+margin,h) &&
      !this.obstructed(x+ux*axle,y,z+uz*axle,hw+margin,h) &&
      !this.obstructed(x-ux*axle,y,z-uz*axle,hw+margin,h);
  }

  /** 遇到路边车列和突出的楼角，提前向畅通的一侧借位。窄巷减速通过。 */
  private chooseOffset(c:Car,q:At) {
    const y = this.yAt(q,q.x,q.z), limit = c.e.r.w*.5-HW(c.type);
    const clear = (k:number) => this.clearance(q.x+q.uz*k,y,q.z-q.ux*k,q.ux,q.uz,c.type,.26);
    // 进掉头区前及早回正，避免仍在为身后或对面车位让行，车尾扫过路缘。
    const endTurn=c.next?.back;
    if (endTurn && !endTurn.resume && c.type!=='scooter' &&
        (endTurn.s-c.s)*c.dir<14 && clear(0)) return 0;
    // 扫描一段连续车列，车尾完全驶过后才回到原车道，避免在相邻两个车位间左右摆动。
    if (this.solids && c.e.r.kind>=K.residential && c.e.r.kind<=K.living) {
      const ux=q.ux, uz=q.uz, reach=Math.max(12,Math.abs(c.v)*1.8);
      // 多车道路段可在本向车道内绕行，不能为对面路缘的车位反向打轮，钻进相邻两辆临停车之间。
      const narrow=!c.e.r.oneway && this.lanes(c.e.r,c.dir)===1;
      let parked=false, alongside=false, opposite=false;
      let nearest=Infinity, pass=0, sideDist=Infinity;
      for (const p of this.solids.obstaclesNear(c.x,c.z,reach+3)) {
        if (!p.car || Math.abs(ux*p.ux+uz*p.uz)<.78) continue;
        const x=p.x-c.x, z=p.z-c.z, along=x*ux+z*uz;
        if (Math.abs(p.y-c.y)>1.35+.14*Math.abs(along)) continue;
        if (along<-(HL(c.type)+p.hl+1.5) || along>reach+p.hl) continue;
        const side=q.ux*(p.z-q.z)-q.uz*(p.x-q.x);
        const dist=Math.abs((p.x-q.x)*ux+(p.z-q.z)*uz);
        if (Math.abs(side+c.off)<c.e.r.w/2 && dist<nearest) {
          nearest=dist;
          pass=side<=-c.off ? -1 : 1;
          sideDist=(p.x-q.x)*ux+(p.z-q.z)*uz;
        }
        if (side<=-c.off) {
          if (narrow && side>=-c.off-c.e.r.w/2) opposite=true;
        } else if (side<=HW(c.type)+p.hw+.65) {
          parked=true;
          if (Math.abs(along)<HL(c.type)+p.hl+1.5) alongside=true;
        }
      }
      if (!alongside && parked && opposite && pass<0 && c.type!=='scooter') parked=false;
      if (!alongside && c.type!=='scooter' && narrow && nearest<10 && c.off>1.1) {
        // 车列换边时两边车辆按同一个纵向断面错开，行驶方向相反，向路缘让出的距离也相反。
        const right=Math.max(-.84,c.off-limit+.12);
        const goal=pass<0 ? right : Math.min(c.off-.16,2.45);
        const shift=goal*clamp((10-nearest)/5.5,0,1);
        if (sideDist<0 && clear(shift) || sideDist>=0 && clear(goal)) return shift;
      }
      if (parked) {
        const shift=clamp(c.off-(c.type==='scooter' ? .75 : .09),0,2.45);
        if (shift && clear(shift)) return shift;
      } else if (opposite && c.type!=='scooter') {
        // 对向车需要绕过临停车时，提前向己方路缘让出中线。
        const right=Math.max(-.83,c.off-limit+.15);
        if (right<0 && clear(right)) return right;
      }
    }
    if ((!c.e.r.oneway || c.off<0) && c.type!=='scooter' && this.grid.size && limit>c.off+.28) {
      for (const {car:p} of this.around(c.x,c.z,1)) {
        if (!p || p===c || Math.abs(p.y-c.y)>2 || Math.cos(p.yaw-c.yaw)>-.65) continue;
        const x=p.x-c.x, z=p.z-c.z, side=x*q.uz-z*q.ux;
        if (x*q.ux+z*q.uz<0 || Math.abs(side)>HW(p.type)+HW(c.type)+1.1) continue;
        const right=Math.max(-.68,c.off-limit+.16);
        if (clear(right)) return right;
      }
    }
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
    const a = this.farBody.setTraffic(c.type,c,c.yaw,c.v), q = this.farHit;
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

  /** 掉头前检查整个动作，进弯后按弧长控制各挡位，沿用正常的物理和碰撞求解。 */
  private reverseTurn(c: Car, plan: Reversal, dt: number, distance: number) {
    const leg = plan.lengths[plan.leg], sign = Math.sign(leg);
    const left = Math.max(0,Math.abs(leg)-plan.distance);
    let blocked = this.stopped===c;
    for (const b of this.around(c.x,c.z,1)) {
      if (b.car || Math.abs(b.y-c.y)>2.6) continue;
      const x=b.x-c.x, z=b.z-c.z, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
      const forward=(x*ux+z*uz)*sign, side=Math.abs(x*uz-z*ux);
      if (forward>0 && forward<HL(c.type)+b.r+1 && side<HW(c.type)+b.r+.35) blocked=true;
    }
    const speed=Math.abs(c.v), cap=sign>0 ? Math.min(3.5,plan.radius*.95) : 1.85;
    const v=blocked || plan.pause>0 ? 0 : Math.min(cap,Math.sqrt(5*left),left/dt);
    plan.pause=Math.max(0,plan.pause-dt);
    c.braking=blocked || v<speed || !v;
    c.v=sign*Math.min(v,speed+dt*2.6);
    let step=Math.abs(c.v)*dt, angle=plan.hand*step/plan.radius;
    const arc=sign*2*plan.radius*Math.sin(Math.abs(angle)/2);
    const other=step && this.grid.size ? this.gaps.blocked(c,this.around(c.x,c.z,1),c.yaw+angle,
      arc*Math.sin(c.yaw+angle/2),arc*Math.cos(c.yaw+angle/2),dt) : undefined;
    c.waiting=other;
    c.queued=c.red=false;
    if (other) {
      blocked=c.braking=true;
      c.v=step=angle=0;
    }
    c.steer=damp(c.steer,sign*plan.hand*.57,10,dt);
    c.yaw+=angle;
    c.pedal+=c.v*dt;
    c.stuck=blocked ? c.stuck+dt : 0;
    plan.distance+=step;
    this.advance(c,dt,distance,c.y,angle);
    if (left-step>1e-5) return;
    plan.distance=0;
    plan.pause=.32;
    if (++plan.leg<plan.lengths.length) return;
    c.reversal=undefined;
    if (plan.resume) {
      // 车身已经驶过连接道；只同步路线里程，不修改位置、航向和层高。
      for (let i=0;i<3 && c.e!==plan.resume.e;i++) this.turn(c);
      c.bend=null;
      c.s=c.hs=plan.resume.s;
      c.lane=plan.resume.lane;
      c.off=plan.resume.offset;
    } else {
      c.dir=-c.dir;
      c.lane=this.closestLane(c.e.r,plan.offset,c.dir);
      c.off=plan.offset;
      const q=this.nav.pose(c.e.r,plan.s,c.dir,c.off,this.q);
      const offset=(c.x-q.x)*q.ux+(c.z-q.z)*q.uz;
      c.s=c.hs=clamp(plan.s+c.dir*offset,c.e.s0,c.e.s1);
    }
    c.scan=c.shift=c.aim=0;
  }

  private drive(c: Car, dt: number, clock: number, px: number, pz: number) {
    const d0 = Math.hypot(c.x - px, c.z - pz); if (d0 > 300) { c.on = false; return; } const r = c.e.r, sc = c.type === 'scooter', hl = HL(c.type), hw = HW(c.type), ux = Math.sin(c.yaw), uz = Math.cos(c.yaw); let top = Math.min(carSpeed(r) * c.cap, sc ? 7.5 : 24); if (c.type === 'bus') top = Math.min(top, 12);
    if (c.reversal) { this.reverseTurn(c,c.reversal,dt,d0); return; }
    if (c.makeRoom && (c.dodge || !c.makeRoom.on || Math.abs(c.makeRoom.v)>.5 ||
        Math.hypot(c.x-c.makeRoom.x,c.z-c.makeRoom.z)>hl+HL(c.makeRoom.type)+2.5)) c.makeRoom=undefined;
    if (c.makeRoom && this.stopped!==c && !c.retry && Math.abs(c.v)<.3) {
      c.dodge=this.gaps.resolve(c,c.makeRoom,0,this.around(c.x,c.z,1),this.city,this.solids,true);
      c.makeRoom=undefined;
      c.retry=.45;
    }
    if (c.dodge && this.stopped!==c) {
      const m=c.dodge;
      const speed=Math.min(Math.abs(c.v)+dt*2.2,1.4,Math.sqrt(5*m.left),m.left/dt);
      const step=speed*dt*m.sign, a=step*m.curve, yaw=c.yaw+a;
      const dx=Math.sin(yaw)*step, dz=Math.cos(yaw)*step;
      const nearby=this.around(c.x,c.z,1);
      const box=this.farBody.setTraffic(c.type,{x:c.x+dx/2,y:c.y,z:c.z+dz/2},yaw,0);
      box.hl+=Math.abs(step)/2;
      const blocked=this.gaps.blocked(c,nearby,yaw,dx,dz,dt,.002) ||
        nearby.some(b=>!b.car && Math.abs(b.y-c.y)<2 && Math.hypot(box.x-b.x,box.z-b.z)<hl+b.r+.2) ||
        this.solids?.vehicleContact(box,this.farHit) || this.contacts.wallContact(box,this.city,this.farHit,false);
      c.v=blocked ? 0 : m.sign*speed;
      c.braking=true;
      if (!blocked) {
        c.yaw=yaw;
        c.pedal+=step;
        c.hs+=step*c.dir;
        m.left-=Math.abs(step);
      }
      if (blocked || m.left<.001) {
        c.dodge=undefined;
        c.stuck=blocked ? c.stuck : 0;
        c.scan=0;
        if (!blocked && m.sign<0) c.hold=1.45;
        c.retry=blocked ? .5 : .3;
      }
      this.advance(c,dt,d0,c.y);
      return;
    }
    c.dodge=undefined;
    // 转弯减速
    const long = longVehicle(c.type);
    const look = long ? Math.max(5.4,hl+1.35) : sc ? 2.5 : 3.8+Math.max(0,c.v)*.07;
    // 红灯：停止线在前方且还没越线
    let gap = Infinity; if (!sc || c.seed % 3) for (const [at, dir] of this.nav.stops(r)) if (dir === c.dir) { const g = (at - c.hs) * c.dir - hl; if (g > -1.2 && g < 45) { const q = this.nav.pose(r, at, dir, 0, this.q), sg = signal(Math.abs(q.ux) > Math.abs(q.uz) ? 0 : 1, clock); if (sg === 'r' || (sg === 'y' && g > c.v * 1.1)) gap = Math.min(gap, Math.max(0, g)); } }
    // 跟车与避让
    const rng=Math.min(3,1+Math.floor(Math.abs(c.v)*1.7/CELL));
    const {lead,speed:lv,me,leader}=this.gaps.follow(c,ux,uz,this.around(c.x+ux*c.v*.6,c.z+uz*c.v*.6,rng));
    if ((c.dir>0 ? c.e.s1-c.s : c.s-c.e.s0)<32) c.next ??= this.nextTurn(c);
    const junction=this.grid.size ? this.junctions.limit(c,clock,gap,lead,this.cars) : Infinity;
    gap=Math.min(gap,junction);
    let v=top;
    if (gap<60) v=Math.min(v,Math.sqrt(6.8*Math.max(0,gap-.6)));
    if (lead<60) {
      // 前车在弯中随时可能停住。按双方制动距离之差跟车，并保留临时倒挡所需的车距。
      let follow=leader ? Math.min(Math.sqrt(Math.max(0,lv*lv+6.8*(lead-2.45))),
        Math.sqrt(10*Math.max(0,lead-1.65))) : lv+Math.sqrt(6.8*Math.max(0,lead-1.9))*(lv>.5 ? .75 : 1);
      if (lead<1.2 || leader?.dodge) follow=0;
      v=Math.min(v,follow);
    }
    // 沿车道追一个前方目标点
    let q = this.target(c,long), guard = 0, extension = 0, exit = Infinity;
    const remaining=c.dir>0 ? c.e.s1-c.s : c.s-c.e.s0;
    if (c.bend===undefined) c.bend=this.turns.simpleBend(c.e,c.type,c.s) ?? null;
    // 极短的几条连接道有时只围出一个比车身更小的三角形。路线若绕回原路，
    // 在直道上完成掉头。真正通往支路的车仍然驶入支路。
    if (c.next && !c.next.checked && !c.next.back && !r.oneway && !sc &&
        c.e.len>=10 && c.next.e.len<4 && remaining>6) {
      const first=c.next;
      first.checked=true;
      let link:Turn|undefined=first;
      for (let n=0;n<4 && link && link.e.len<4 && !link.back;n++) {
        const from:Pick<Car,'e'|'dir'|'lane'|'type'>={e:link.e,dir:link.dir,lane:this.exitLane(link,c.off),type:c.type};
        // 回到入口节点时优先驶离，不要再随机绕一圈。
        if (!link.after && (from.dir>0 ? from.e.n1 : from.e.n0)===(c.dir>0 ? c.e.n1 : c.e.n0)) {
          link.after=this.routes.choices(from).find(t=>t.e===c.e && t.dir!==c.dir);
        }
        link=link.after ??= this.routes.pick(from);
        if (link && link.e===c.e && link.dir!==c.dir) {
          const plan=this.turns.plan(c.e,c.dir,c.type,c.lane);
          if (plan) first.back={...plan,loop:true};
          break;
        }
      }
    }
    if (c.type==='bus' && c.next && !c.next.checked && !c.next.back && c.next.e.len>18 &&
        !c.bend && r.oneway && r.lanes>=2 && c.next.e.r.oneway && c.next.e.r.lanes>=2 && c.next.dot<.4) {
      // 两条相反方向的直道以斜角相连时，短折线会把大掉头伪装成一次普通转弯。
      const t=c.next;
      t.checked=true;
      if (c.e.len>18 && c.e.s1-c.hs>16)
        t.back=this.turns.across(c.e,c.type,c.e.s1-7.5,t.e,t.e.s0+7.5,-t.cross,1.1);
    }
    if (!c.bend && c.next && !c.next.checked && !c.next.back && c.next.e.len<11 && Math.abs(c.next.cross)>.5 && r.oneway) {
      const next=c.next;
      next.checked=true;
      const after=next.after ??= this.routes.pick({e:next.e,dir:next.dir,type:c.type,lane:this.exitLane(next,c.off)});
      if (after && next.cross*after.cross>.45) {
        let out=after;
        if (next.e.len+after.e.len<9 && after.e.r.oneway) {
          const end=after.after ??= this.routes.pick({e:after.e,dir:after.dir,type:c.type,lane:this.exitLane(after,c.off)});
          if (end && next.cross*end.cross>.24) out=end;
        }
        next.back=this.turns.across(c.e,c.type,c.e.s1,out.e,out.e.s0,-next.cross);
      }
    }
    let back: Reversal | undefined;
    const tgt = c.next?.back?.approach ?? this.laneOff(r,c.lane,sc,c.dir);
    // 掉头前在直道上完成横移，留出足够的回正距离。
    c.off = damp(c.off,tgt,c.next?.back ? 2.8 : 1.6,dt);
    // 转入支路、从宽车道汇入匝道或绕过停靠车辆时，横向距离可能超过前视距离。
    // 目标在道路切线方向也必须位于车身前方，否则车会反复追赶已经驶过的点。
    const leadToTurn=c.next ? this.turnLead(c,c.next) : 0;
    let aim=remaining<leadToTurn ? Math.max(look,leadToTurn) : look;
    while ((Math.hypot(q.x-c.x,q.z-c.z)<aim ||
        (q.x-c.x)*q.ux+(q.z-c.z)*q.uz < .66*look) && guard++<24) {
      if ((c.dir>0 ? c.e.s1-c.s : c.s-c.e.s0)<24) c.next ??= this.nextTurn(c);
      if (c.bend || c.next?.back) {
        back=(c.bend ?? c.next?.back)!;
        if ((back.s-c.s)*c.dir<.81) {
          c.s=back.s;
          q=this.nav.pose(c.e.r,c.s,c.dir,back.approach,this.q);
          break;
        }
      }
      c.s += c.dir*.8;
      if (c.dir>0 ? c.s>=c.e.s1 : c.s<=c.e.s0) {
        const old = c.e.r;
        if (!this.turn(c)) {
          // 道路在地图边缘或隧道口截断时，车身越过终点再离场，避免提前一个前视距离消失。
          c.s=c.dir>0 ? c.e.s1 : c.e.s0;
          q=this.nav.pose(c.e.r,c.s,c.dir,c.off,this.q,long);
          const left=(q.x-c.x)*q.ux+(q.z-c.z)*q.uz;
          if (left<.04) { c.on=false; return; }
          exit=left;
          if (left<look) {
            extension=look-left;
            q.x+=q.ux*extension;
            q.z+=q.uz*extension;
          }
          break;
        }
        aim=look;
        if (c.e.r!==old) c.off = this.laneOff(c.e.r,c.lane,sc,c.dir);
      }
      q = this.target(c,long);
    }
    back=c.bend ?? c.next?.back;
    if (back) {
      const projected=(back.x-c.x)*Math.sin(back.yaw)+(back.z-c.z)*Math.cos(back.yaw);
      const left=c.s===back.s ? projected : Math.max(projected,(back.s-c.s)*c.dir+look*.6);
      v=Math.min(v,Math.sqrt(6.8*Math.max(0,left)),Math.max(0,left/dt));
      if (left<.09 && c.v<.9 && this.stopped!==c) {
        const plan=back;
        const busy=this.around(c.x,c.z,1).some(({car:p})=>{
          if (!p || p===c || Math.abs(c.y-p.y)>2) return false;
          if (p.reversal && Math.hypot(plan.x-p.reversal.x,plan.z-p.reversal.z)<hl+HL(p.type)+2) return true;
          // 邻道车辆正驶入路端支路时，若已来不及停在掉头点前，等它的车尾先通过。
          if (!plan.resume && p.e===c.e && p.dir===c.dir && p.next && !p.next.back && !p.bend && p.v>.35) {
            const approach=(c.x-p.x)*Math.sin(plan.yaw)+(c.z-p.z)*Math.cos(plan.yaw);
            if (approach<hl+HL(p.type)+p.v*p.v/6.8) return true;
          }
          // 回程车道还在排队时，给上一辆车留下驶离的空间。
          if (p.e!==c.e || p.dir===c.dir || plan.resume) return false;
          const ux=Math.sin(plan.yaw), uz=Math.cos(plan.yaw);
          return Math.hypot(p.x-plan.x-2*plan.offset*uz,p.z-plan.z+2*plan.offset*ux)<hl+HL(p.type)+.65;
        });
        const ready=!busy && this.turns.enter(back,c.type,c.x,c.y,c.z,c.yaw);
        if (ready) {
          c.reversal=ready;
          if (!ready.resume) c.next=undefined;
          this.reverseTurn(c,ready,dt,d0);
          return;
        }
        // 起点被占时向前低速挪动，下一帧从实际姿态重新试算。
        v=!busy && projected>-.95 ? .6 : 0;
      }
      if (c.s===back.s && left<look) {
        extension=look-left;
        q.x+=q.ux*extension;
        q.z+=q.uz*extension;
      }
    } else if (!sc) this.merge(c,q);
    if (this.solids) {
      c.scan -= dt;
      if (c.scan <= 0) {
        c.aim = this.chooseOffset(c,q);
        c.scan = .14 + (c.seed % 5)*.012;
      }
      c.shift = damp(c.shift,c.aim,5,dt);
      if (Math.abs(c.shift) > .15) v = Math.min(v,top*.74);
    } else c.aim = c.shift = 0;
    const want = Math.atan2(q.x+q.uz*c.shift-c.x,q.z-q.ux*c.shift-c.z), dy = wrapPi(want - c.yaw), D = Math.hypot(q.x - c.x, q.z - c.z); v = Math.min(v, top * clamp(1.25 - Math.abs(dy) * 1.5, 0.24, 1) + 0.8);
    // 在锐角出口，目标暂时位于车身后方。纯追踪的正弦项此时会趋近于零，导致车辆直冲出弯。
    let curve = 2*Math.sin(dy)/Math.max(3,D);
    if (Math.abs(dy)>1.45) {
      const turn=Math.atan2(q.ux*uz-q.uz*ux,q.ux*ux+q.uz*uz);
      curve=Math.sign(Math.abs(dy)>2.5 && Math.abs(turn)>1 && Math.abs(turn)<2.85 ? turn : dy)*(sc ? .59 : long ? .24 : .31);
    }
    v = this.cornerSpeed(c,q,curve,v);
    curve = this.sweep.steer(this.solids,c,ux,uz,curve,q.y,dt);
    if (!sc && d0<46) {
      const axles=playerAxles(c.type);
      c.steer=damp(c.steer,clamp(Math.atan((axles.front-axles.rear)*curve),-.6,.6),9,dt);
    }
    c.hold=Math.max(0,(c.hold ?? 0)-dt);
    if (c.hold) v=0;
    const stopping=this.stopped===c;
    let brake=c.v>.2 && lead<3 ? 11 : 5.5;
    if (back) {
      const left=(back.x-c.x)*Math.sin(back.yaw)+(back.z-c.z)*Math.cos(back.yaw);
      if (left>0 && c.s===back.s) brake=clamp(c.v*c.v/(2*left)+.7,brake,10);
    }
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
    // 高速公路若在水面上截断，最后一步只驶至桥板末端。
    if (exit<Infinity) c.v=Math.min(c.v,(exit-.02)/dt);
    if (junction<Infinity) c.v=Math.min(c.v,Math.max(0,junction-.08)/dt);
    const yaw=c.yaw+clamp(curve*c.v,-1.6,1.6)*dt;
    const dx=Math.sin(yaw)*c.v*dt, dz=Math.cos(yaw)*c.v*dt;
    const block=this.grid.size && c.v>0 ? this.gaps.blocked(c,this.around(c.x,c.z,1),yaw,dx,dz,dt) : undefined;
    // 周围车流迫使车头偏出原路线时，前视弧可能全部受阻。在最后可用的一步停下，再低速退让。
    let obstacle=false;
    if (c.v>0 && !block && this.sweep.clearance<1.65) {
      const body=this.farBody.setTraffic(c.type,c,yaw,0);
      for (let i=0;i<2;i++) {
        if (this.solids?.vehicleContact(body,this.farHit) || this.contacts.wallContact(body,this.city,this.farHit,false)) {
          obstacle=true;
          break;
        }
        body.x+=dx; body.z+=dz;
      }
    }
    if (block || obstacle) {
      c.v=0;
      c.braking=true;
    } else c.yaw=yaw;
    c.waiting=block ?? (lead<3 ? leader : undefined);
    c.red=gap<6 || stopping;
    c.queued=c.red || this.gaps.queued(c);
    c.pedal += c.v*dt;
    if (c.queued) c.stuck=0;
    else if (c.v < .35) {
      if (gap > 6) c.stuck += dt;
      if (me && lead < 2.5 && c.honk <= 0 && c.stuck > 1.4) {
        c.honk = 6+Math.random()*5;
        this.onHonk(c);
      }
    } else c.stuck = Math.max(0,c.stuck-dt*3);
    c.honk -= dt;
    c.retry=Math.max(0,(c.retry ?? 0)-dt);
    const yielding=c.waiting?.reversal && c.waiting.waiting===c && c.waiting.e===c.e && c.waiting.dir===c.dir;
    if (!c.makeRoom && c.stuck>.75 && (obstacle || c.waiting) && !c.retry && !c.hold && !c.queued &&
        (yielding || !back || Math.hypot(c.x-back.x,c.z-back.z)>4.5)) {
      c.dodge=this.gaps.resolve(c,obstacle ? c : c.waiting!,curve,this.around(c.x,c.z,1),this.city,this.solids,obstacle,q);
      c.retry=.45;
    }
    c.hs = c.s - c.dir*((q.x-c.x)*q.ux+(q.z-c.z)*q.uz-extension);
    this.advance(c,dt,d0,q.y);
  }
  private advance(c:Car,dt:number,d0:number,roadY:number,angle=0) {
    if (this.grid.size) this.gaps.moved(c);
    const hl=HL(c.type), yaw=c.yaw-angle/2;
    const speed=angle ? c.v*2*Math.sin(angle/2)/angle : c.v;
    if (d0 < 36) {
      // 路线只给出目标速度，不直接覆盖碰撞留下的横移和旋转。
      const a = c.body ??= new VehicleBody();
      a.set(c.type,c,yaw,speed,a.lateral*Math.exp(-5*dt),a.omega*Math.exp(-6*dt));
      if (angle) { a.face(c.yaw); c.arcStep=angle; }
      a.damage = c.damage;
      if (c.type==='scooter') mountRider(a,c.rider ??= walkerAt(c,c.yaw,1));
      this.local.push(c);
      this.contacts.cars.push(a);
    } else {
      c.body = c.rider = undefined;
      c.x += Math.sin(yaw)*speed*dt;
      c.z += Math.cos(yaw)*speed*dt;
      if (this.solids && d0 < 95 && Math.abs(c.v) > .02) this.avoidContact(c);
    }
    // 近车稍后才真正移动，用预计位置采样高度，避免坡上的车身落后一帧。
    const x = c.x+(c.body?.vx ?? 0)*dt, z = c.z+(c.body?.vz ?? 0)*dt;
    // 前视点已驶出引道时，后轮可能还在坡上。按车身当前所在的桥层取高。
    const p = this.deckY(x,z,c.y,roadY);
    const nx = x+Math.sin(c.yaw)*hl*.6, nz = z+Math.cos(c.yaw)*hl*.6;
    const py = this.deckY(nx,nz,p,roadY);
    c.y = Math.abs(p-c.y)>3 ? p : damp(c.y,p,14,dt);
    if (c.body) c.body.y = c.y;
    c.pitch = damp(c.pitch,-Math.atan2(py-p,hl*.6),8,dt);
  }
  private deckY(x: number, z: number, y: number, fallback: number) {
    const h = this.city.roadHeight(x,z,y);
    if (h!==null) return h;
    // 前视点可能已经上桥，但车身仍在地面。只在桥板边缘临时缺少采样时沿用当前层。
    const ground = this.city.ground(x,z);
    if (!Number.isFinite(fallback) || Math.abs(y-ground)<1.2) return ground;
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
