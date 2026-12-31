// 行人：沿人行道和步道走动，近处换成带表情的骨骼人物，远处用合批人群。也负责画电动车上的骑手。
import * as THREE from 'three';
import { CAR_KINDS, CURB, K, Surf, type City, type Road } from './city';
import type { At, Edge, Nav } from './nav';
import type { Block, Car, Traffic } from './traffic';
import { Human, buildHumanGeometry, randomLook, strideOf } from '../actors/humanoid';
import { footGround } from '../actors/walk';
import { impactPose } from '../actors/impactPose';
import { walkerAt } from './pedestrianPhysics';
import type { DriverResponse, DriverListener } from './driverResponse';
import { driverGesture, hidePhone } from '../actors/driverGesture';
import { CLIP, CrowdMesh } from '../actors/crowdmesh';
import { clamp, damp, dampAngle, hash2, makeRng } from '../util/math';
import { FootPath } from './footPath';
import { Solids } from './solids';
import { pushBody } from './collision';
import type { VehicleBody } from './vehiclePhysics';
import { skipHidden } from '../engine/sceneGraph';

interface Ped { on: boolean; k: number; s: number; e: Edge; dir: number; side: number; lat: number; t: number; x: number; z: number; y: number; yaw: number; v: number; pace: number; phase: number; phone: boolean; umb: number; rig: number; d: number; wait: number; scan: number; seek: number; dodge: number; body?: Block; driver?: DriverResponse; path: [number,number][] }
interface Opening { e: Edge; dir: number; side: number; t: number }
/** 路口处从路中央的节点到街角人行道的最远距离 */
const CORNER = 26;
const LOOKS = 14, CAPS = 260, UMB = [0x2f5a88, 0xb0303a, 0x2b2f36, 0x4f8a6a, 0xe0b84a];
export interface PedModel {
  near: THREE.BufferGeometry; mid: THREE.BufferGeometry; far: THREE.BufferGeometry; height: number;
  seated?: THREE.BufferGeometry;
}

/** 利用地图线程装配街区时的空档生成行人，分批让出主线程以便刷新加载界面。 */
export async function preparePeople(): Promise<PedModel[]> {
  const people: PedModel[] = [];
  for (let i=0; i<LOOKS; i++) {
    await new Promise<void>(resolve => setTimeout(resolve,0));
    const look = randomLook(makeRng(i*977 + 31));
    people.push({
      near: buildHumanGeometry(look), mid: buildHumanGeometry(look,1),
      // 司机下车后复用同一身衣服和发型，坐姿只改变握方向盘的手指。
      seated: look.bag===null ? buildHumanGeometry(look,0,true) : undefined,
      far: buildHumanGeometry(look,2), height:look.height,
    });
  }
  return people;
}

export class Peds {
  group = new THREE.Group(); list: Ped[] = []; private n = 0; private mesh: CrowdMesh; private geos: THREE.BufferGeometry[] = []; private hs: number[] = []; private rigs: { h: Human; p: Ped | null }[] = []; private cand: Edge[] = []; private candT = 0; private bindT = 0; private q: At = { x: 0, z: 0, y: 0, ux: 0, uz: 0 }; density = 1; rain = false; private fr = new THREE.Frustum(); private pm = new THREE.Matrix4(); private sp = new THREE.Sphere(new THREE.Vector3(), 1.5);
  private paths: FootPath;
  private riderRigs: Human[] = [];
  private searches = 0;
  private probe = { x:0, z:0 };
  constructor(private city: City, private nav: Nav, people: PedModel[], readonly max = 190, rigs = 12, private solids = new Solids(city)) {
    this.paths = new FootPath(city,solids);
    const mid = people.map(p => p.mid), far = people.map(p => p.far);
    this.geos = people.map(p => p.near);
    this.hs = people.map(p => p.height);
    this.mesh = new CrowdMesh(mid, far, mid.map(() => Math.ceil(CAPS / LOOKS) + 6), CAPS, this.geos[0]); this.group.add(this.mesh.group);
    skipHidden(this.group);
    for (let i=0;i<rigs;i++) this.addRig();
    for (let i = 0; i < max; i++) { const k = i % LOOKS; this.list.push({ on: false, k, s: this.hs[k] * (0.97 + hash2(i, 5) * 0.06), e: nav.edges[0], dir: 1, side: 1, lat: 0, t: 0, x: 0, z: 0, y: 0, yaw: 0, v: 0, pace: 1.1 + hash2(i, 9) * 0.6, phase: hash2(i, 3) * 6.28, phone: hash2(i, 11) < 0.2, umb: UMB[i % 5], rig: -1, d: 0, wait: 0, scan: 0, seek: 0, dodge: 0, path: [] }); }
  }
  private addRig() {
    const h = new Human(this.geos[this.rigs.length % LOOKS],1);
    h.group.visible = false;
    this.group.add(h.group);
    this.rigs.push({ h, p:null });
  }
  private rigCount = 0;
  setMax(n: number, rigs = this.rigs.length) {
    this.n = Math.min(n, this.max);
    this.rigCount = Math.min(rigs, this.rigs.length);
    this.list.forEach((p,i) => { if (i >= this.n && i < this.max) this.off(p); });
    this.bindT = 0;
  }
  onDriverEvent:DriverListener=()=>{};
  private pendingCalls=new Map<number,number>();
  driverStatus(slot:number) {
    if (this.pendingCalls.has(slot)) return '正在报警';
    const d=this.list.find(p=>p.driver?.slot===slot)?.driver;
    return !d ? '待报案' : d.phase==='call' ? '正在报警' : d.phase==='demand' ? '司机拦车' : '司机追车';
  }
  clear() {
    for (const p of this.list) this.off(p);
    // 切换街区或读档后，尚未接通的电话仍归原车，不依赖行人的渲染距离。
    this.pendingCalls.clear();
    for (const car of this.solids.parking?.snapshot() ?? []) {
      const theft=car.traffic?.theft;
      if (theft && !theft.reported) this.pendingCalls.set(car.slot,3);
    }
    this.candT = this.bindT = 0;
    for (const h of this.riderRigs) h.group.visible = false;
    this.mesh.begin(); this.mesh.end();
  }
  private off(p: Ped) {
    if (p.driver && p.driver.phase!=='reported') this.pendingCalls.set(p.driver.slot,3);
    p.on=false;
    p.body=undefined;
    p.driver=undefined;
    if (p.rig<0) return;
    const r=this.rigs[p.rig];
    hidePhone(r.h);
    r.p=null;
    r.h.group.visible=false;
    p.rig=-1;
  }

  /** 保留座舱里那个人的身高和衣着。人群已满也不能挤掉镜头里的其他行人。 */
  driverOut(c:Car, driver:DriverResponse, k:number) {
    const {body}=driver, {x,y,z}=body, s=this.hs[k];
    const t=clamp(c.hs,c.e.s0,c.e.s1), q=this.nav.pose(c.e.r,t,c.dir,0,this.q);
    const side=(z-q.z)*q.ux-(x-q.x)*q.uz>=0 ? 1 : -1;
    const yaw=body.yaw ?? c.yaw;
    this.pendingCalls.delete(driver.slot);
    const p:Ped={
      on:true,k,s,e:c.e,dir:c.dir,side,lat:0,t,x,y,z,yaw,v:0,pace:1.58,phase:driver.gait,
      phone:false,umb:UMB[k%UMB.length],rig:-1,d:0,wait:0,scan:0,seek:0,dodge:0,
      body,path:[],driver,
    };
    const i=this.list.findIndex((v,i)=>i>=this.max && !v.on);
    if (i<0) this.list.push(p);
    else this.list[i]=p;
    this.bindT=0;
  }
  private ok(r: Road) { return r.kind >= CAR_KINDS ? r.kind < 21 && r.kind !== K.steps : r.kind >= 2 && r.kind <= 7; }
  private offset(p: Ped, r: Road) { return r.kind >= CAR_KINDS ? p.lat * Math.max(0.2, r.w / 2 - 0.45) : r.kind === K.living ? p.side * (r.w / 2 - 0.5) : p.side * (r.w / 2 + (r.kind <= 3 ? 3 : r.kind === 4 ? 2.3 : 1.7) + p.lat * (r.kind <= 4 ? 0.55 : 0.25)); }
  private spawn(px: number, pz: number, near: boolean) {
    const p = this.list.slice(0, this.n).find((k) => !k.on); if (!p || !this.cand.length) return; const e = this.cand[Math.floor(Math.random() * this.cand.length)]; p.side = Math.random() < 0.5 ? 1 : -1; p.lat = Math.random() * 2 - 1; const dir = Math.random() < 0.5 ? 1 : -1, t = e.s0 + Math.random() * e.len, off = this.offset(p, e.r) * (e.r.kind < CAR_KINDS ? dir : 1), q = this.nav.pose(e.r, t, dir, off, this.q), d = Math.hypot(q.x - px, q.z - pz); if (d > 130 || d < (near ? 7 : 28)) return;
    const y = Number.isNaN(q.y) ? this.city.heightAt(q.x, q.z, this.city.ground(q.x, q.z) + 0.3) : q.y; this.sp.center.set(q.x, y + 1, q.z); if (!near && d < 75 && this.fr.intersectsSphere(this.sp)) return; const s = this.city.surface(q.x, q.z); if (s === Surf.Water || s === Surf.Sea || this.barred(e.r,q) || this.blocked(q.x,q.z,y,.34)) return;
    p.path.length = 0;
    p.dodge = 0;
    p.scan = p.seek = 0;
    if (e.r.kind < CAR_KINDS) p.side *= dir; Object.assign(p, { on: true, e, dir, t, x: q.x, z: q.z, y, yaw: Math.atan2(q.ux, q.uz), v: 1, wait: 0 });
  }
  private blocked(x: number, z: number, y: number, radius: number) {
    const q = this.probe;
    q.x = x; q.z = z;
    return this.city.resolve(q,y,radius) || this.solids.push(q,y,radius);
  }

  /** 不能落脚的路点：机动车道、大路中间的隔离带，以及桥面以外的半空。桥上的步道不看桥下的地面。 */
  private barred(r: Road, q: At) {
    const C = this.city, sidewalk = r.kind < CAR_KINDS && r.kind !== K.living;
    if (!Number.isNaN(q.y)) {
      const deck = C.deckAt(q.x,q.z,q.y);
      if (deck) return (sidewalk && C.roads[deck.road].kind < CAR_KINDS) || C.lane(q.x,q.z,q.y);
      if (sidewalk && q.y-C.ground(q.x,q.z) > 1.6) return true;
    }
    return C.lane(q.x,q.z,C.ground(q.x,q.z)+CURB) || (sidewalk && C.surface(q.x,q.z) === Surf.Median);
  }
  /** 直接走过去不会踏上机动车道。已经在车道里的人可以先走出来。 */
  private reachable(p: Ped, q: At) {
    const C = this.city;
    const dx = q.x-p.x, dz = q.z-p.z, n = Math.ceil(Math.hypot(dx,dz)/.5);
    let y = p.y, out = !C.lane(p.x,p.z,y);
    for (let i=1; i<=n; i++) {
      const x = p.x+dx*i/n, z = p.z+dz*i/n, next = C.heightAt(x,z,y);
      if (Math.abs(next-y)>.65) return false;
      y = next;
      const lane = C.lane(x,z,y);
      if (lane && out) return false;
      if (!lane) out = true;
    }
    return out;
  }

  private exits(e: Edge, node: number) {
    return this.nav.at(node).map(i => this.nav.edges[i]).filter(next => next !== e && this.ok(next.r));
  }

  private reverse(p: Ped) {
    p.dir *= -1;
    if (p.e.r.kind < CAR_KINDS) p.side *= -1;
    else p.lat *= -1;
  }

  private backtrack(p: Ped) {
    this.reverse(p);
    p.t = clamp(p.t+p.dir*3.6,p.e.s0,p.e.s1);
    p.wait = 0;
    p.path.length = 0;
  }

  /** 从路口能走到的人行道和步道。道路图的节点在路中央，要找到各条路上不踩车道就能到达的第一个落脚点。 */
  private openings(p: Ped, node: number) {
    const found: Opening[] = [], seen = new Set<Edge>([p.e]), queue: [number,number][] = [[node,0]];
    // 斑马线的尽头不一定接着步道，也可以走上所跨道路的人行道。
    if (p.e.r.crossing) queue.push([node === p.e.n0 ? p.e.n1 : p.e.n0,0]);
    const side = p.side;
    for (let i=0; i<queue.length; i++) {
      const [from,depth] = queue[i];
      for (const e of this.exits(p.e,from)) {
        if (seen.has(e)) continue;
        seen.add(e);
        const n = found.length, dir = e.n0 === from ? 1 : -1, start = dir > 0 ? e.s0 : e.s1;
        const span = Math.min(e.len,CORNER), car = e.r.kind < CAR_KINDS;
        for (const s of car ? [1,-1] : [side]) {
          p.side = s;
          let first = 0;
          if (!car) {
            // 从路边走上步道时，在离人最近的一点接入，不先走到路中央的节点。
            let near = Infinity;
            for (let a=0; a<=span; a++) {
              const q = this.nav.pose(e.r,start+dir*a,dir,this.offset(p,e.r),this.q);
              const d = Math.hypot(q.x-p.x,q.z-p.z);
              if (!a && d < 3) break;
              if (d < near) { near = d; first = a; }
            }
            if (e.r.crossing && !first && near < Infinity) continue;
          }
          for (let a=first; a<=span; a++) {
            const q = this.nav.pose(e.r,start+dir*a,dir,this.offset(p,e.r),this.q);
            if (Math.hypot(q.x-p.x,q.z-p.z) > CORNER || this.barred(e.r,q) || !this.reachable(p,q)) continue;
            found.push({ e,dir,side:s,t:start+dir*a });
            if (e.r.crossing && first) found.push({ e,dir:-dir,side:s,t:start+dir*a });
            break;
          }
        }
        // 大路口由几段很短的路拼成，中间没有人行道，继续找到对面的街角。
        if (found.length === n && e.len < CORNER && depth < 2) queue.push([dir > 0 ? e.n1 : e.n0,depth+1]);
      }
    }
    p.side = side;
    // 过街时一直走到对面，不在路中间折回。
    const ahead = p.e.r.crossing ? found.filter(o => o.e.r.crossing) : [];
    return ahead.length ? ahead : found;
  }

  /** 走到节点或车道边后换路；掉头时保持在原来一侧。 */
  private turn(p: Ped) {
    const end = p.dir > 0 ? p.e.s1 : p.e.s0;
    // 困在一小块路面里时先原路折返，过几秒再找出口，不在每帧重复查找。
    const look = Math.abs(end-p.t) < CORNER && p.seek <= 0 && (p.e.r.crossing || Math.random() >= .04);
    const options = look ? this.openings(p,p.dir > 0 ? p.e.n1 : p.e.n0) : [];
    if (!options.length) {
      if (look) p.seek = 3;
      p.t = clamp(p.t,p.e.s0,p.e.s1);
      this.reverse(p);
      return;
    }
    Object.assign(p,options[Math.floor(Math.random() * options.length)]);
  }

  private target(p: Ped) {
    // 绕行时走完拐点再回到道路图，不能沿用普通路点 1.6 米的提前量切过墙角。
    while (p.path.length) {
      const [x,z] = p.path[0];
      if (Math.hypot(x-p.x,z-p.z) > .12) {
        this.q.x = x; this.q.z = z;
        return this.q;
      }
      p.path.shift();
    }
    for (let i=0; ; i++) {
      const q = this.nav.pose(p.e.r,p.t,p.dir,this.offset(p,p.e.r),this.q);
      const barred = this.barred(p.e.r,q);
      if (i === 10 || (!barred && Math.hypot(q.x-p.x,q.z-p.z) >= 1.6)) return q;
      if (!barred) p.t += p.dir * .4;
      if (barred || (p.dir > 0 ? p.t >= p.e.s1 : p.t <= p.e.s0)) {
        const { e,dir } = p;
        this.turn(p);
        // 掉头后从车道边退回来，否则下一个路点仍在车道里。
        if (barred && p.e === e && p.dir !== dir) p.t = clamp(p.t+p.dir*2,e.s0,e.s1);
      }
    }
  }

  private reroute(p: Ped) {
    const { e, dir } = p, off = this.offset(p,e.r), C = this.city;
    const sidewalk = !C.lane(p.x,p.z);
    p.wait = 0;
    p.path.length = 0;
    // 原目标可能就在楼里，先沿同一侧找一个能重新接回的路点，只做一次短距离搜索。
    for (const step of [2,4,7,10,14,18]) {
      const t = clamp(p.t+dir*step,e.s0,e.s1);
      const q = this.nav.pose(e.r,t,dir,off,this.q);
      if (Math.hypot(q.x-p.x,q.z-p.z) < 1 || !this.paths.open(q.x,q.z,.43,sidewalk)) {
        if (t === e.s0 || t === e.s1) {
          this.turn(p);
          return;
        }
        continue;
      }
      const path = this.paths.bypass(p.x,p.z,[q.x,q.z],sidewalk);
      if (!path) break;
      p.path = path;
      p.t = t;
      return;
    }
    // 死胡同就沿来路返回，不能把目标留在障碍另一侧。
    this.backtrack(p);
  }

  /** 前后保险杠接近时横向让出通道。选择能落脚的一侧，车停下来后仍完成这次避让。 */
  private dodge(p: Ped, a: VehicleBody, dt: number, ax: number, az: number) {
    if (p.d > 16 || Math.abs(p.y-a.y)>1.5) { p.dodge = 0; return 0; }
    const x = p.x-a.x, z = p.z-a.z;
    const f = x*a.ux+z*a.uz, l = x*a.uz-z*a.ux;
    const gap = Math.abs(f)-a.hl;
    if (Math.abs(l) > a.hw+.75 || gap < -.25) { p.dodge = 0; return 0; }
    if (!p.dodge && Math.abs(l)<a.hw+.48 && f*a.speed>0 && gap<.55+Math.min(4,Math.abs(a.speed)*.48)) {
      const side = (Math.abs(l)>.65 ? l : ax*a.uz-az*a.ux || l) >= 0 ? 1 : -1;
      for (const sign of [side,-side]) {
        const d = sign*.63, u = p.x+d*a.uz, v = p.z-d*a.ux;
        const y = this.city.heightAt(u,v,p.y);
        if (Math.abs(y-p.y)>.46 || (this.city.wet(u,v) && !this.city.deckAt(u,v,y)) || this.blocked(u,v,y,.34)) continue;
        p.dodge = sign*1.05;
        break;
      }
    }
    const side = Math.sign(p.dodge);
    p.dodge = side*Math.max(0,Math.abs(p.dodge)-dt);
    return side;
  }

  private resume(p: Ped) {
    p.v = p.wait = p.scan = p.dodge = 0;
    p.path.length = 0;
    const q = this.nav.pose(p.e.r,p.t,p.dir,this.offset(p,p.e.r),this.q);
    if (Math.hypot(q.x-p.x,q.z-p.z)<8) return;
    // 离原目标较远时从落点重新接入附近的步道，避免瞬移或在镜头中消失。
    const near = this.city.nearestRoad?.(p.x,p.z,32,r => this.ok(r) && !!r.raised===!!p.e.r.raised);
    const point = near && this.nav.edgeAt(near);
    if (near && point) {
      p.e = point.e; p.t = point.s;
      if (near.r.kind<CAR_KINDS) {
        const across = (p.z-near.z)*near.ux-(p.x-near.x)*near.uz;
        p.side = across*p.dir>=0 ? 1 : -1;
      }
    } else p.path.push([q.x,q.z]);
  }

  private move(p: Ped, dt: number, px: number, py: number, pz: number, radius: number, traffic: Traffic, car?: VehicleBody, slot?:number) {
    const C = this.city;
    const pursuit=p.driver?.update(dt,p,slot,car,this.onDriverEvent);
    if (p.driver && !pursuit) {
      if (!p.driver.done) {
        p.yaw=dampAngle(p.yaw,p.driver.facing,10,dt);
        p.v=p.wait=p.dodge=0;
        return;
      }
      hidePhone(this.rigs[p.rig].h);
      p.driver=undefined;
      this.resume(p);
    }
    p.scan -= dt;
    p.seek -= dt;
    let q = pursuit ?? this.target(p);
    if (!pursuit && this.searches > 0 && (p.wait > .3 || (p.scan <= 0 && !p.path.length))) {
      p.scan = .4 + p.k*.012;
      if (Math.abs(p.y-C.ground(p.x,p.z)) < .6 &&
          (p.wait > .3 || !this.paths.clear(p.x,p.z,[q.x,q.z],.38))) {
        this.searches--;
        this.reroute(p);
        q = this.target(p);
      } else if (p.wait > .3) {
        // 在高架上不能借地面的路线绕行。
        this.backtrack(p);
        q = this.target(p);
      }
    }
    const dx = q.x-p.x, dz = q.z-p.z, D = Math.hypot(dx,dz);
    // 被撞离路点后允许从眼前的实际落点走回去，远处脱离道路图再回收。
    if (!p.path.length && D>14 && p.d>47) { this.off(p); return; }
    let pace = pursuit?.pace ?? p.pace * (this.rain ? 1.35 : 1);
    let ax = dx/(D||1), az = dz/(D||1);
    const mx = px-p.x, mz = pz-p.z, md = p.d;
    const dodge = car ? this.dodge(p,car,dt,ax,az) : (p.dodge = 0);
    if (car && dodge) {
      ax = car.uz*dodge; az = -car.ux*dodge;
      pace = 2.9;
    } else if (!car && md < radius+1.3 && Math.abs(p.y-py) < 2 && mx*ax + mz*az > 0) {
      const side = mx*az - mz*ax > 0 ? -1 : 1;
      ax += az * side * .9;
      az -= dx/(D||1) * side * .9;
      if (md < radius+.5) pace *= .3;
    }
    p.yaw = dampAngle(p.yaw,Math.atan2(ax,az),10,dt);
    // 急转弯先转身，移动量不越过下一个拐点。
    const ux = Math.sin(p.yaw), uz = Math.cos(p.yaw);
    const step = Math.min(D,damp(p.v,pace,5,dt)*dt) * clamp(ux*ax+uz*az);
    const o = this.probe;
    o.x = p.x + ux*step;
    o.z = p.z + uz*step;
    if (!car && md < radius+.35 && Math.abs(p.y-py) < 1.5) {
      const push = Math.min(radius+.35-md,1.2*dt)/(md||1);
      o.x -= mx*push; o.z -= mz*push;
    }
    // 先求解碰撞，再按实际位移驱动脚步和车流避让，近景骨骼与远景实例使用同一速度。
    C.resolve(o,p.y,.3);
    if (this.solids.push(o,p.y,.3)) C.resolve(o,p.y,.3);
    // 车在本帧已走完，行人这一步也不得踏进车身。贴墙时退回上个合法落脚点。
    const carHit = car && md < car.hl+2.7 && Math.abs(p.y-car.y)<1.5 &&
      pushBody(o,.36,car);
    const other = md < 40 && traffic.cars.length && traffic.push(o,p.y,.36);
    if ((carHit || other) && (C.resolve(o,p.y,.3) || this.solids.push(o,p.y,.3) ||
        (other && car && Math.abs(p.y-car.y)<1.5 && pushBody(o,.35,car)))) {
      o.x = p.x; o.z = p.z;
    }
    if (pursuit && !carHit && !other) {
      const y=C.heightAt(o.x,o.z,p.y);
      if (Math.abs(y-p.y)>.5 || C.wet(o.x,o.z) && !C.deckAt(o.x,o.z,y)) {
        o.x=p.x; o.z=p.z;
      }
    }
    // 普通行人绕行不下路沿。追车时允许在路上跨过车道边界，仍服从上面的实体阻挡。
    if (!pursuit && !dodge && !carHit && !other &&
        (Math.abs(C.heightAt(o.x,o.z,p.y)-p.y)>.65 || (C.lane(o.x,o.z,p.y) && !C.lane(p.x,p.z,p.y)))) {
      o.x = p.x; o.z = p.z;
    }
    const moved = Math.hypot(o.x-p.x,o.z-p.z);
    const progress = D-Math.hypot(q.x-o.x,q.z-o.z);
    p.wait = !dodge && progress < dt*.14 ? p.wait+dt : 0;
    p.v = dt > 0 ? Math.min(moved/dt,pace) : 0;
    p.x = o.x; p.z = o.z;
  }

  update(dt: number, px: number, py: number, pz: number, cam: THREE.Camera, traffic: Traffic, me: { r: number; v: number; body?: VehicleBody; slot?:number }): Block[] {
    for (const [slot,left] of this.pendingCalls) {
      if (left>dt) this.pendingCalls.set(slot,left-dt);
      else {
        this.pendingCalls.delete(slot);
        this.onDriverEvent(slot,'reported');
      }
    }
    this.paths.blockingCar = Math.abs(me.v)<.6 ? me.body : undefined;
    this.searches = 2;
    this.candT -= dt;
    if (this.candT <= 0) {
      this.candT = 1.5;
      this.cand.length = 0;
      for (const id of this.city.roadsIn(px-110,pz-110,px+110,pz+110)) {
        const r = this.city.roads[id];
        if (!this.ok(r)) continue;
        const w = r.kind === K.pedestrian ? 3 : r.kind >= CAR_KINDS ? 1.3 : r.kind <= 4 ? 1.8 : 1.2;
        for (const e of this.nav.edgesOf(id)) {
          // 若短步道两头都无路可接，生成的人只会在几步内反复转身。
          if (e.len < 2 || (e.len < 7 && !this.exits(e,e.n0).length && !this.exits(e,e.n1).length)) continue;
          for (let k = Math.ceil(e.len/22*w); k>0; k--) this.cand.push(e);
        }
      }
    }
    this.fr.setFromProjectionMatrix(this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); let live = 0; for (const p of this.list) if (p.on) live++; const want = Math.min(this.n * this.density, this.cand.length * 0.75), near = live < want * 0.3; for (let i = near ? 16 : 3; i > 0 && live < want; i--) this.spawn(px, pz, near);
    // 同一帧先分配骨骼，再填充远处人群。切换时不会同时显示两个模型或缺失一帧。
    this.bindT -= dt;
    if (this.bindT <= 0 || this.list.some(p => p.rig < 0 && p.body?.reaction)) {
      this.bindT = .3;
      for (const p of this.list) if (p.on) p.d = Math.hypot(p.x - px,p.z - pz);
      this.bind();
    }
    const blocks: Block[] = []; const M = this.mesh; M.begin();
    for (const p of this.list) {
      if (!p.on) continue;
      const body = p.body;
      if (body?.moved) {
        body.moved = false;
        p.x = body.x; p.y = body.y; p.z = body.z; p.yaw = body.yaw ?? p.yaw;
        if (!body.reaction) this.resume(p);
      }
      p.d = Math.hypot(p.x-px,p.z-pz);
      if (p.d > 150) { this.off(p); continue; }
      if (body?.reaction) {
        const h = this.rigs[p.rig].h;
        if (p.driver) hidePhone(h);
        impactPose(h,body,this.city,dt);
        p.v = 0;
        p.phase = h.phase;
        blocks.push(body);
        continue;
      }
      const x = p.x, z = p.z;
      this.move(p,dt,px,py,pz,me.r,traffic,me.body,me.slot);
      if (!p.on) continue;
      const ground = this.city.heightAt(p.x,p.z,p.y);
      p.y = Math.abs(ground-p.y) > 1.6 ? ground : damp(p.y,ground,14,dt);
      const phaseStep = (p.v / (strideOf(p.v)*p.s)) * Math.PI * 2 * dt;
      p.phase += phaseStep;
      if (p.d < 70) {
        const b = p.body ??= walkerAt(p,p.yaw,p.s);
        b.x=p.x; b.y=p.y; b.z=p.z; b.yaw=p.yaw;
        b.vx=dt ? (p.x-x)/dt : 0; b.vz=dt ? (p.z-z)/dt : 0;
        blocks.push(b);
      }
      if (p.d > 47) {
        this.sp.center.set(p.x, p.y+1, p.z);
        if (!this.fr.intersectsSphere(this.sp)) continue;
      }
      const umbrella = !p.driver && this.rain && this.city.ceilingAt(p.x,p.z,p.y) === Infinity;
      const base = p.rig < 0 ? ground : p.y;
      const floor = footGround(this.city,p,p.yaw,p.s,ground);
      if (p.rig < 0) {
        const clip = umbrella ? CLIP.umbrella : p.phone && !p.dodge ? CLIP.phone : CLIP.walk;
        // 合批人物只传入纵横坡度，鞋底和阴影共用同一个变换。
        const across = floor(.5,0)-floor(-.5,0), along = floor(0,.5)-floor(0,-.5);
        M.person(p.k,p.d > 45,p.x,base,p.z,p.yaw,p.s,clip,p.phase,across,along);
      } else {
        const h = this.rigs[p.rig].h;
        h.bracing = !!p.dodge;
        h.action = p.phone && !umbrella && !h.bracing ? 'phone' : 'move';
        h.hold = umbrella ? 1 : 0;
        h.group.position.set(p.x,base,p.z);
        h.group.rotation.y = p.yaw;
        h.phase = p.phase-phaseStep;
        const f = Math.atan2(px-p.x,pz-p.z)-p.yaw, a = Math.atan2(Math.sin(f),Math.cos(f));
        const glance = h.bracing ? clamp(a*.55,-.85,.85) : p.d < 3.5 && Math.abs(a) < 1.2 ? a*.7 : 0;
        h.lookYaw = damp(h.lookYaw,glance,h.bracing ? 10 : 5,dt);
        h.update(dt,p.v,floor);
        if (p.driver) driverGesture(h,p.driver);
      }
      if (umbrella) M.addUmbrella(p.x,base,p.z,p.yaw,p.s,p.umb);
    }
    let riders = 0;
    for (const c of traffic.cars) if (c.on && c.type==='scooter') {
      const k = c.seed%LOOKS, p = c.rider;
      if (p && (c.fallen || p.reaction)) {
        // 只让本帧受撞的骑手占用额外骨骼，离开时归还。合批模型与真人不同时显示。
        let h = this.riderRigs[riders++];
        if (!h) {
          h = new Human(this.geos[k],1);
          this.group.add(h.group);
          this.riderRigs.push(h);
        }
        h.mesh.geometry = this.geos[k];
        h.group.visible = true;
        if (p.reaction && c.fallen) impactPose(h,p,this.city,dt);
        else if (c.fallen) {
          const t = Math.min(1,(c.pickup ?? 0)/.65);
          h.group.position.set(p.x+(c.x-p.x)*t,p.y-.12*t,p.z+(c.z-p.z)*t);
          h.group.rotation.set(0,p.yaw ?? 0,0);
          h.action = t>.72 ? 'ride' : 'move';
          h.update(dt,Math.min(1.55,Math.hypot(p.vx,p.vz)),footGround(this.city,p,p.yaw ?? 0,1));
        } else {
          h.group.position.set(c.x,c.y-.12,c.z);
          h.group.rotation.set(c.pitch,c.yaw,-.68*p.reaction!.side*p.reaction!.tilt,'YXZ');
          h.action = 'ride';
          h.update(dt,0);
        }
        continue;
      }
      const d = Math.hypot(c.x-px,c.z-pz);
      this.sp.center.set(c.x,c.y+1,c.z);
      if (d<190 && (d<=47 || this.fr.intersectsSphere(this.sp))) {
        M.person(k,d>45,c.x-Math.sin(c.yaw)*.05,c.y-.12,c.z-Math.cos(c.yaw)*.05,c.yaw,1,CLIP.ride,.9+(c.seed%5)*.02);
      }
    }
    for (let i=riders;i<this.riderRigs.length;i++) this.riderRigs[i].group.visible = false;
    M.end();
    return blocks;
  }
  private bind() {
    // 动态姿态需要骨架。优先复用已有的近景名额，低画质下也能显示倒地和起身。
    const active = this.list.filter(p => p.on && (p.body?.reaction || p.driver));
    const near = this.list.filter(p => p.on && p.d<26 && !p.body?.reaction && !p.driver)
      .sort((a,b) => a.d-b.d).slice(0,Math.max(0,this.rigCount-active.length));
    const keep = new Set([...active,...near]);
    while (this.rigs.length<keep.size) this.addRig();
    for (const r of this.rigs) if (r.p && !keep.has(r.p)) {
      r.p.rig = -1; r.p = null; r.h.group.visible = false;
    }
    for (const p of keep) {
      if (p.rig>=0) continue;
      p.rig = this.rigs.findIndex(r => !r.p);
      const r = this.rigs[p.rig];
      r.p=p;
      r.h.mesh.geometry=this.geos[p.k];
      r.h.group.scale.setScalar(p.s);
      r.h.resetSteps();
      r.h.phase=p.phase;
      r.h.group.visible=true;
    }
  }
}
