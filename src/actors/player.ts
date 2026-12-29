// 玩家控制（步行、单车、电动车、汽车）与跟随镜头。
import * as THREE from 'three';
import { Human, buildHumanGeometry, type Look } from './humanoid';
import { RideBike } from './bike';
import { FALLEN_SIZE, FallenBike } from './fallenBike';
import { helmet } from './helmet';
import { B } from './figure';
import { footGround } from './walk';
import { Chassis, playerAxles, bikeBrake } from './dynamics';
import { VehicleBody, VehicleContacts } from '../world/vehiclePhysics';
import { drivePower, panelInset, type Damage } from '../world/damage';
import { mountRider } from '../world/riderPhysics';
import { walkerAt, type Reaction, type Walker } from '../world/pedestrianPhysics';
import { impactPose } from './impactPose';
import { drivePose, driverSeat } from './driving';
import type { Solids } from '../world/solids';
import type { World } from '../world/world';
import type { Traffic } from '../world/traffic';
import { CAR_SIZE, CarMesh, type CarType } from '../world/vehicles';
import { wheelPlane } from '../world/vehicleSize';
import { outsideMap, Surf, type City } from '../world/city';
import { SHELTER_WET } from '../world/rainCover';
import type { Input } from '../engine/input';
import { clamp, damp, dampAngle, wrapPi } from '../util/math';

export type RideKind = 'bike' | 'scooter' | 'car';

function carPose(city: City, type: CarType, { x, y, z }: THREE.Vector3, ux: number, uz: number, parking = false) {
  // 读档时远处街区可能还没加载。保留存档的道路层，避免把默认的路缘高度加到车上。
  const terrainOnly = parking && !city.raster.has(city.tileOf(x,z)) && !city.deckAt(x,z,y);
  const pose = wheelPlane(ux,uz,playerAxles(type),(dx,dz) => {
    if (terrainOnly) return city.ground(x+dx,z+dz);
    const h = city.heightAt(x+dx,z+dz,y+.35);
    return Math.abs(h-y) > 1.1 ? y : h; // 桥边单个轮胎采到下层时不把车拉下去。
  });
  pose.y = terrainOnly ? y : Math.max(pose.y,city.heightAt(x,z,y+.35)-.06);
  pose.pitch = clamp(pose.pitch,-.35,.35);
  pose.bank = clamp(pose.bank,-.16,.16);
  return pose;
}

/** 一辆能骑能开的车；没人骑时停在原地 */
export class Ride {
  pos = new THREE.Vector3(); yaw = 0; pitch = 0; bank = 0; group: THREE.Group; bike: RideBike | null = null; mesh: CarMesh | null = null;
  constructor(readonly kind: RideKind, readonly type: CarType, color: number, private release?: () => void, plateKey?: number) { if (kind === 'bike') { this.bike = new RideBike(color); this.group = this.bike.group; } else { this.mesh = new CarMesh(type,color,plateKey); this.group = this.mesh.group; } this.group.rotation.order = 'YXZ'; }
  tip = 0; lift = 0;
  private dents?: Damage;
  get damage() { return this.dents; }
  set damage(d: Damage | undefined) {
    if (this.dents===d) return;
    this.dents = d;
    this.mesh?.setDamage(d);
  }
  private unpark?: () => void;
  park(world: World) {
    if (this.kind === 'car') {
      const pose = carPose(world.city,this.type,this.pos,Math.sin(this.yaw),Math.cos(this.yaw),true);
      this.pos.y = pose.y;
      this.pitch = pose.pitch;
      this.bank = pose.bank;
    }
    this.sync();
    this.mesh?.park(world.city);
    this.setParked(world.solids);
  }
  setParked(solids?: Solids) {
    this.unpark?.();
    this.unpark = undefined;
    if (!solids) return;
    const [hl,hw,h] = this.tip ? FALLEN_SIZE : this.kind === 'bike' ? [.85,.2,1.06] : CAR_SIZE[this.type];
    this.unpark = solids.park(this.pos,this.yaw,hl,hw,h,this.kind==='car' ? this : undefined);
  }
  dispose() {
    this.setParked();
    this.group.removeFromParent();
    this.release?.();
    this.release = undefined;
    this.bike?.dispose();
    this.mesh?.dispose();
  }
  sync(lean = 0) {
    const g = this.group;
    g.position.copy(this.pos);
    if (this.lift) g.position.y += this.lift;
    g.rotation.set(this.pitch, this.yaw, this.bank + lean);
    if (this.tip) {
      // 绕车架中线翻倒，接地支点从轮胎过渡到脚踏和车把。
      const sin = Math.sin(this.tip), cos = Math.cos(this.tip);
      g.translateX(.52*sin);
      const bar = (this.bike ? .295 : .345)*Math.abs(sin)-1.025*cos;
      const pedal = .19*Math.abs(sin)-(this.bike && sin<0 ? .51 : .17)*cos;
      g.translateY(Math.max(0,bar,pedal));
      g.rotateZ(this.tip);
    }
  }
}

export class Player {
  pos = new THREE.Vector3(); yaw = 0; vy = 0; grounded = true; /** 带符号的水平速度 */ speed = 0; human: Human; ride: Ride | null = null; frozen = false; stamina = 1; exhausted = false; energyFactor = 1; private airT = 0; private lean = 0; private pedal = 0; readonly chassis = new Chassis(); private jumpBuffer = 0; private wetHint = 0; odo = 0;
  onStep: (run: boolean) => void = () => {}; onLand: () => void = () => {}; onCrash: (v: number, car: boolean) => void = () => {}; onWater: () => void = () => {};
  readonly body = new VehicleBody();
  readonly contacts: VehicleContacts;
  /** 自动走到车门时仍走正常的步行、地形和碰撞逻辑。 */
  approach?: {x:number; z:number; yaw?:number; boarding?:boolean; closeup?:number};
  readonly walker: Walker = walkerAt(this.pos,this.yaw,1);
  private landed = false;
  private fallenBike?: FallenBike;
  slidingRide?: Ride;
  private drift = 0;
  private spin = 0;
  onUnseated: (ride:Ride) => void = () => {};
  get reaction() { return this.walker.reaction; }
  onPedestrianHit: (speed:number) => void = () => {};
  private normal: THREE.BufferGeometry;
  private seated?: THREE.BufferGeometry;
  constructor(public w: World, private traffic: Traffic, private look: Look) {
    this.contacts = traffic.contacts ?? new VehicleContacts();
    this.normal = buildHumanGeometry(look);
    this.human = new Human(this.normal,look.height);
    this.human.group.rotation.order = 'YXZ';
  }
  setLook(l: Look) {
    this.normal.dispose();
    this.seated?.dispose();
    this.seated = undefined;
    this.look = l;
    this.human.mesh.geometry = this.normal = buildHumanGeometry(l);
    this.human.group.scale.setScalar(l.height);
  }
  get driving() { return this.ride?.kind === 'car'; }
  get supportsSprint() { return !this.ride || this.ride.kind === 'bike'; }
  get groundSpeed() {
    if (this.reaction) return Math.hypot(this.walker.vx,this.walker.vz);
    return this.driving ? Math.hypot(this.speed,this.chassis.lateral) : Math.abs(this.speed);
  }
  get canDismount() {
    return !this.reaction && !!this.ride && (this.driving ? this.groundSpeed < .8 && Math.abs(this.chassis.yawRate)<.35 : this.groundSpeed < 2.5);
  }
  repairCar() {
    if (!this.ride?.damage || !this.canDismount || !this.contacts.canRepair(this.body,this.w.city,this.w.solids)) return false;
    this.ride.damage = this.body.damage = undefined;
    return true;
  }
  get sheltered() {
    const {x,y,z} = this.pos;
    return this.w.city.ceilingAt(x,z,y) < Infinity;
  }
  groundWet(sheltered = this.sheltered) {
    return this.w.sky.wet.uWet.value * (sheltered ? SHELTER_WET : 1);
  }
  private tireWet: number | null = null;
  private bikeSteer = 0;
  private helmet?: THREE.Mesh;
  parkFallenBike() {
    if (this.slidingRide) {
      this.slidingRide.lift = 0;
      this.slidingRide.park(this.w);
    }
    this.fallenBike = this.slidingRide = undefined;
  }
  private resetMotion() {
    this.approach=undefined;
    this.parkFallenBike();
    this.walker.reaction = undefined;
    this.walker.vx = this.walker.vz = 0;
    this.drift = this.spin = this.bikeSteer = 0;
    this.tireWet = null;
    this.chassis.reset();
    this.human.resetSteps();
    this.vy = this.speed = this.lean = this.airT = this.jumpBuffer = this.human.air = 0;
    this.grounded = true;
  }
  place(x: number, z: number, yaw = this.yaw, y?: number) {
    this.pos.set(x, y ?? this.w.city.heightAt(x, z, this.w.city.ground(x, z) + 0.4), z);
    this.yaw = yaw;
    this.resetMotion();
    this.sync();
  }
  mount(r: Ride) {
    this.resetMotion();
    r.setParked();
    if (r.tip || r.lift) r.tip = r.bank = r.lift = 0;
    this.ride = r;
    this.body.damage = r.damage;
    this.pos.copy(r.pos);
    this.yaw = r.yaw;
    this.human.action = r.kind === 'car' ? 'sit' : 'ride';
    this.human.hold = 0;
    this.human.group.visible = true;
    this.sync();
  }
  /** 司机与玩家共用下车位置检测。公交优先从右前门下，普通汽车优先左侧。 */
  exitPoint(pos:{x:number;y:number;z:number},yaw:number,type:CarType,pitch=0,doorSide?:number) {
    const C=this.w.city, ux=Math.sin(yaw), uz=Math.cos(yaw);
    const [hl,hw]=CAR_SIZE[type], bus=type==='bus', car=type!=='scooter';
    const d=bus ? hw+.7 : car ? 1.66 : .8, door=car ? driverSeat(type).z : 0;
    const first=bus ? -1 : 1;
    // 司机下车必须从正在打开的前门离开，不能在被堵住时瞬移到车尾。
    const places=doorSide ? [[doorSide*d,door+(bus ? .18 : -.12)]] : [[first*d,door],[-first*d,door],[d,0],[-d,0],[d,-.8*d],[-d,-.8*d],
      [d,.8*d],[-d,.8*d],[0,hl+.69],[0,-hl-.69],[d,hl],[-d,hl],[d,-hl],[-d,-hl]];
    for (const [side,along] of places) {
      const x=pos.x+uz*side+ux*along, z=pos.z-ux*side+uz*along;
      const base=pos.y-along*Math.tan(pitch), y=C.heightAt(x,z,base), q={x,z};
      if (this.contacts.people.some(p=>Math.abs(p.y-y)<1.5 && (p.x-x)**2+(p.z-z)**2<(p.r+.34)**2)) continue;
      if (this.blocked(x,z) || Math.abs(y-base)>.68 || C.resolve(q,y,.34) ||
          this.w.solids.push(q,y,.34) || this.traffic.push(q,y,.34)) continue;
      if (C.ray(pos.x,pos.y+1,pos.z,x,y+1,z)<1 ||
          this.w.solids.ray(pos.x,pos.y+.65,pos.z,x-pos.x,y-pos.y,z-pos.z,.06)<1) continue;
      return new THREE.Vector3(x,y,z);
    }
    return null;
  }
  dismount(force = false): Ride | null {
    const r=this.ride;
    if (!r) return null;
    const exit=this.exitPoint(this.pos,this.yaw,r.type,r.pitch);
    if (exit) this.pos.copy(exit);
    else if (!force) return null;
    r.park(this.w);
    this.ride = null;
    this.human.action = 'move';
    this.resetMotion();
    if (r.kind === 'car') {
      this.human.group.visible = true;
      this.human.update(0,0,footGround(this.w.city,this.pos,this.yaw,this.human.group.scale.y));
    }
    this.sync();
    return r;
  }
  sync(distance?: number, brake = false) {
    const g = this.human.group;
    const motor = this.ride?.kind === 'scooter';
    if (motor && !this.helmet) {
      this.helmet = helmet();
      this.human.bones[B.head].add(this.helmet);
    }
    if (this.helmet) this.helmet.visible = motor;
    // 入座时放下背包，手指合拢握盘。只给主角按需生成一次，换车时复用。
    this.human.mesh.geometry = this.driving || this.approach?.boarding
      ? this.seated ??= buildHumanGeometry({ ...this.look,bag:null },0,true) : this.normal;
    g.position.copy(this.pos);
    g.rotation.set(0, this.yaw, this.lean);
    const r = this.ride;
    if (r) {
      r.pos.copy(this.pos);
      r.yaw = this.yaw;
      r.sync(this.lean);
      if (distance !== undefined) r.mesh?.animate(distance,this.speed,this.chassis,brake,this.bikeSteer,this.w.city);
      if (this.driving) {
        if (distance === undefined) this.body.set(r.type,this.pos,this.yaw,this.speed,this.chassis.lateral,this.chassis.yawRate);
        r.mesh?.seatDriver(g);
        drivePose(this.human.bones,g.scale.y,this.chassis.steer,this.chassis.braking);
      } else {
        g.rotation.copy(r.group.rotation);
        const h = g.scale.y, offset = 1.02 * (1-h) - (r.kind === 'scooter' ? .12 : 0);
        g.translateY(offset);
        this.human.holdBars(this.bikeSteer, !!r.bike, offset);
      }
    }
  }
  /** 水面与地图边界不能走 */
  private blocked(x: number, z: number) {
    const C = this.w.city;
    if (outsideMap(C,x,z)) return true;
    const s = C.surface(x,z);
    return (s===Surf.Water || s===Surf.Sea) && !C.deckAt(x,z,this.pos.y);
  }

  update(dt: number, input: Input, camYaw: number) {
    if (dt <= 0) return;
    if (this.driving) this.body.damage = this.ride!.damage;
    const [ax, ay] = this.frozen ? [0, 0] : input.axis(), k = input.keys;
    const sprint = this.supportsSprint && !this.frozen && (k.has('ShiftLeft') || k.has('ShiftRight'));
    const brake = !this.frozen && k.has('Space');
    const x = this.pos.x, z = this.pos.z, wasGrounded = this.grounded;
    const roadWet = this.w.sky?.wet.uWet.value>.001 ? this.groundWet() : 0;
    if (!this.ride && !this.frozen && input.enabled && input.hit('Space') && !this.reaction) this.jumpBuffer = 0.12;
    this.wetHint -= dt;
    // 常速保持 120 Hz，高速按车速加密到每步约 28 cm，避免漏过行人和窄障碍。
    const rate = this.driving ? Math.max(120,this.groundSpeed/.28) : 120;
    const steps = Math.ceil(dt*rate), h = dt/steps;
    let impact = 0, pedestrianHit = 0;
    for (let i = 0; i < steps; i++) {
      // 轮胎驶入积水很快沾湿，离开时带出的水膜逐渐消退，进出桥洞不会瞬间切换抓地力。
      if (this.ride) {
        const old = this.tireWet ?? roadWet;
        this.tireWet = damp(old,roadWet,roadWet > old ? 14 : 3,h);
      }
      const wet = this.tireWet ?? roadWet;
      if (this.driving) {
        impact = Math.max(impact,this.drive(h,ax,ay,brake,wet));
        pedestrianHit = Math.max(pedestrianHit,this.body.pedestrianHit);
      } else if (this.ride) this.cycle(h,ax,ay,camYaw,sprint,brake,wet);
      else this.moveOutsideCar(h,ax,ay,input,camYaw,sprint,brake,wet);
    }
    if (this.driving) this.ride!.damage = this.body.damage;
    if (impact > 3.5) this.onCrash(impact,true);
    if (pedestrianHit) this.onPedestrianHit(pedestrianHit);
    if (this.reaction && !this.ride) {
      this.human.group.visible = true;
      impactPose(this.human,this.walker,this.w.city,dt,this.helmet?.visible);
      return;
    }
    const distance = Math.hypot(this.pos.x - x, this.pos.z - z);
    this.odo += distance;
    // 轮子按沿车身的位移滚动，侧撞产生的横移不算轮胎滚过的距离。
    const signed = this.driving ? (this.pos.x-x)*this.body.ux+(this.pos.z-z)*this.body.uz : distance*Math.sign(this.speed);
    if (this.ride?.bike) {
      this.ride.bike.spin(signed, this.pedal, this.bikeSteer);
      this.human.pedal = this.pedal;
    }
    const speed = this.ride ? 0 : Math.min(Math.abs(this.speed),distance/dt);
    const human = this.human;
    const floor = !this.ride && this.grounded && (human.action === 'move' || human.action === 'phone')
      ? footGround(this.w.city,this.pos,this.yaw,human.group.scale.y) : undefined;
    // 跳跃姿势左腿在前，从左脚触地开始恢复步态。
    if (floor && !wasGrounded) human.phase = Math.PI/2;
    const step = human.stepIndex;
    human.update(dt,speed,floor);
    this.sync(signed,brake);
    if (floor && wasGrounded && speed > .5 && human.stepIndex !== step) this.onStep(speed > 4.4);
  }
  /** 步行时用实际位移计算接触速度，倒地和脱座后由同一套行人物理接管。 */
  private moveOutsideCar(dt: number, ax: number, ay: number, input: Input, camYaw: number, sprint: boolean, brake: boolean, wet: number) {
    const w = this.walker, previous = w.reaction, C = this.w.city;
    const x = this.pos.x, z = this.pos.z;
    if (!previous) {
      this.walk(dt,ax,ay,input,camYaw,sprint,brake);
      w.r = .36;
      w.x = this.pos.x; w.z = this.pos.z;
      w.y = this.grounded ? this.pos.y : C.heightAt(w.x,w.z,this.pos.y);
      w.jumpHeight = Math.max(0,this.pos.y-w.y);
      w.jumpSpeed = this.vy;
      w.vx = (w.x-x)/dt; w.vz = (w.z-z)/dt;
      w.yaw = this.yaw; w.scale = this.human.group.scale.y;
    }
    w.moved = false;
    this.contacts.step(dt,C,this.w.solids,w,wet,this.fallenBike);
    const bike = this.fallenBike;
    if (bike) {
      const ride = this.slidingRide!;
      ride.pos.set(bike.x,bike.y,bike.z);
      ride.yaw = bike.yaw; ride.pitch = bike.pitch; ride.bank = bike.bank;
      ride.tip = bike.tip; ride.lift = bike.lift;
      ride.sync();
      if (bike.stopped && (!w.reaction || Math.hypot(w.x-bike.x,w.z-bike.z)>1.8)) this.parkFallenBike();
    }
    if (!w.moved) return;
    const r = w.reaction;
    this.pos.x = w.x; this.pos.z = w.z;
    if (this.grounded || previous || r) this.pos.y = w.y;
    if (!previous && !r) {
      // 走向停稳的车只阻挡步伐。沿车门擦过不会算作车辆撞击。
      if (Math.hypot(w.x-x,w.z-z)<Math.abs(this.speed)*dt*.6) this.slowAtObstacle();
      return;
    }
    this.yaw = w.yaw ?? this.yaw;
    this.speed = this.airT = this.jumpBuffer = this.human.air = 0;
    this.grounded = !r || r.kind==='stumble' || r.grounded || r.rise>0;
    this.vy = r?.vy ?? 0;
    if (r && r!==previous) {
      // 倒地后再次被轻推仍是同一次落地，只有重新腾空或起身再摔才重放触地反馈。
      if (!previous || previous.rise>0 || r.kind==='launch') this.landed = false;
      this.onCrash(r.strength,false);
    }
    if (r?.grounded && !this.landed) {
      this.landed = true;
      this.onLand();
    }
    if (!r) this.human.resetSteps();
  }
  private cycle(dt: number, ax: number, ay: number, camYaw: number, sprintKey: boolean, brake: boolean, wet: number) {
    const ride = this.ride!, a = this.body, p = this.walker, old = p.reaction, C = this.w.city;
    const moving = ax!==0 || ay!==0, e = ride.kind==='scooter';
    const dir = camYaw + Math.atan2(-ax,ay);
    const top = e ? 9.5 : (sprintKey && !this.exhausted ? 9.4 : 6.4) * (.7+.3*this.energyFactor);
    const d = moving ? wrapPi(dir-this.yaw) : 0;
    const back = ay<0 && ax===0 && Math.abs(d)>2.5 && this.speed<1;
    if (brake) this.speed = bikeBrake(this.speed,dt,wet,e);
    else {
      this.speed = moving ? damp(this.speed, back ? -1.4 : top*clamp(1.15-Math.abs(d)*.55,.25,1),e ? 1.1 : .9,dt) : damp(this.speed,0,e ? 1.6 : 1.1,dt);
      if (moving && Math.abs(d)>2.2 && this.speed>1.5) this.speed = damp(this.speed,0,3,dt);
      if (Math.abs(this.speed)>.12) this.speed += 6.4*Math.sin(ride.pitch)*dt;
    }
    // 低速可以撑地转向。撞击留下的横移和偏航由轮胎抓地力逐渐消掉。
    const limit = Math.min(2.1,(9-wet*2.6)/Math.max(3,Math.abs(this.speed)));
    const control = clamp(Math.abs(this.speed)/2.5,brake ? .25 : .72,1);
    const turn = back ? 0 : clamp(d*2.6,-limit,limit)*control;
    this.spin *= Math.exp(-(8-2*wet)*dt);
    this.drift *= Math.exp(-(6-2*wet)*dt);
    const yaw = this.yaw+(turn+this.spin)*dt;
    a.set('scooter',this.pos,yaw,this.speed,this.drift,this.spin);
    p.scale = this.human.group.scale.y;
    mountRider(a,p,!!ride.bike);
    a.x += a.vx*dt; a.z += a.vz*dt;
    this.contacts.step(dt,C,this.w.solids,a,wet);
    const h = C.heightAt(a.x,a.z,a.y);
    if (this.blocked(a.x,a.z) || h<a.y-.75 || h>a.y+1.1) {
      if (this.wetHint<=0 && this.blocked(a.x,a.z)) { this.wetHint=6; this.onWater(); }
      a.x = this.pos.x; a.z = this.pos.z; a.vx = a.vz = 0;
    } else a.y = h;
    this.pos.set(a.x,a.y,a.z); this.yaw = yaw;
    this.speed = a.speed; this.drift = a.lateral; this.spin = a.omega;
    this.lean = damp(this.lean,clamp(-turn*this.speed*.036,-.34,.34),6,dt);
    const steer = Math.atan2(turn*(e ? 1.175 : 1.07),Math.max(1,Math.abs(this.speed)));
    this.bikeSteer = damp(this.bikeSteer,clamp(steer,-.55,.55),12,dt);
    if (ride.bike && moving && !back && !brake) this.pedal += this.speed*dt*1.35;
    this.endurance(dt,sprintKey && !brake && moving);
    const f = C.heightAt(a.x+a.ux*.6,a.z+a.uz*.6,a.y+.2), b = C.heightAt(a.x-a.ux*.6,a.z-a.uz*.6,a.y+.2);
    ride.pitch = damp(ride.pitch,clamp(-Math.atan2(f-b,1.2),-.35,.35),9,dt);
    const r = p.reaction;
    if (!r) return;
    p.x=a.x; p.y=a.y; p.z=a.z;
    if (r.kind==='stumble') {
      const sway = r.tilt*(.48*r.side-.82*Math.sin(r.heading-yaw));
      this.lean = sway;
      this.bikeSteer = -.85*sway;
    } else {
      ride.yaw = yaw;
      ride.pos.copy(this.pos);
      ride.mesh?.park(); ride.bike?.spin(0,0,0);
      this.fallenBike = new FallenBike(a,!!ride.bike);
      this.slidingRide = ride;
      this.ride = null;
      this.tireWet = null;
      this.lean = this.bikeSteer = this.drift = this.spin = this.speed = 0;
      this.vy = r.vy;
      this.grounded = this.landed = false;
      this.onUnseated(ride);
    }
    if (r!==old) this.onCrash(r.strength,false);
  }
  private endurance(dt: number, sprint: boolean) {
    const active = sprint && !this.exhausted && Math.abs(this.speed)>4;
    this.stamina = clamp(this.stamina+(active ? -dt/(this.ride ? 30 : 18) : dt/8));
    if (this.stamina<=0) this.exhausted = true;
    else if (this.stamina>.3) this.exhausted = false;
  }
  private walk(dt: number, ax: number, ay: number, input: Input, camYaw: number, sprintKey: boolean, brake: boolean) {
    const moving = ax!==0 || ay!==0, slow = input.keys.has('KeyC') || input.keys.has('ControlLeft');
    const C = this.w.city, target=this.approach;
    this.lean = damp(this.lean, 0, 10, dt);
    let dir=this.yaw;
    if (target) {
      const x=target.x-this.pos.x, z=target.z-this.pos.z, d=Math.hypot(x,z);
      dir=Math.atan2(x,z);
      this.speed=Math.min(3.7,d*13,d/dt);
      this.yaw=dampAngle(this.yaw,target.yaw ?? dir,16,dt);
    } else {
      const run = sprintKey && !this.exhausted && moving;
      const tgt = moving ? (slow ? 1.45 : run ? 6.6 : 3.7) * (.72 + .28 * this.energyFactor) : 0;
      this.speed = damp(this.speed, tgt, tgt > this.speed ? 7 : 11, dt);
      if (moving) this.yaw = dampAngle(this.yaw,camYaw+Math.atan2(-ax,ay),12,dt);
      dir=this.yaw;
    }
    if (!this.frozen && this.jumpBuffer > 0 && this.grounded) { this.vy = 4.7; this.grounded = false; this.jumpBuffer = 0; }
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    const vx = Math.sin(dir)*this.speed, vz = Math.cos(dir)*this.speed;
    this.endurance(dt,sprintKey && !brake && moving);
    this.move(vx * dt, vz * dt); const g = C.heightAt(this.pos.x, this.pos.z, this.pos.y);
    if (this.grounded) { if (g < this.pos.y - 0.7) this.grounded = false; else this.pos.y = damp(this.pos.y, g, 18, dt); } if (!this.grounded) { this.pos.y += this.vy * dt - 6.75 * dt * dt; this.vy -= 13.5 * dt; this.airT += dt; if (this.pos.y <= g && this.vy <= 0) { this.pos.y = g; this.grounded = true; if (this.airT > 0.25) this.onLand(); this.airT = 0; this.vy = 0; } } this.human.air = this.grounded ? 0 : this.airT;
  }
  private move(dx: number, dz: number) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.14)), r = 0.3, C = this.w.city, x0 = this.pos.x, z0 = this.pos.z;
    for (let i = 0; i < n; i++) {
      const p = { x: this.pos.x + dx / n, z: this.pos.z + dz / n };
      C.resolve(p, this.pos.y, r);
      this.w.solids.push(p, this.pos.y, r);
      if (this.blocked(p.x, p.z)) { if (this.wetHint <= 0) { this.wetHint = 6; this.onWater(); } if (!this.blocked(p.x, this.pos.z)) p.z = this.pos.z; else if (!this.blocked(this.pos.x, p.z)) p.x = this.pos.x; else { p.x = this.pos.x; p.z = this.pos.z; } }
      // 在高处时不允许走空：依次尝试沿单轴滑动
      if (this.grounded) { const y = this.pos.y, ok = (x: number, z: number) => C.heightAt(x, z, y) > y - 0.75; if (!ok(p.x, p.z)) { if (ok(p.x, this.pos.z)) p.z = this.pos.z; else if (ok(this.pos.x, p.z)) p.x = this.pos.x; else { p.x = this.pos.x; p.z = this.pos.z; } } }
      this.pos.x = p.x; this.pos.z = p.z; if (this.grounded) { const h = C.heightAt(p.x, p.z, this.pos.y); if (h > this.pos.y - 0.75) this.pos.y = h > this.pos.y ? Math.min(h, this.pos.y + 0.1) : Math.max(h, this.pos.y - 0.1); }
    }
    const want = Math.hypot(dx, dz), got = Math.hypot(this.pos.x-x0,this.pos.z-z0);
    if (want>1e-4 && got<want*.6) this.slowAtObstacle();
  }
  private slowAtObstacle() {
    this.speed *= .9;
  }
  private drive(dt: number, ax: number, ay: number, hand: boolean, wet: number) {
    const C = this.w.city, rd = this.ride!, [hl] = CAR_SIZE[rd.type];
    const { x, z, y } = this.pos, s = C.surface(x, z);
    const soft = (s === Surf.Grass || s === Surf.Wood || s === Surf.Median || s === Surf.Sand || s === Surf.Wetland || s === Surf.Dirt || s === Surf.Farm) && !C.deckAt(x, z, y);
    const ch = this.chassis;
    const a = this.body;
    let v = ch.step(dt,this.speed,ax,ay,hand,wet,soft,-rd.pitch,rd.type,drivePower(rd.damage));
    const mid = this.yaw + ch.yawRate * dt * .5, fx = Math.sin(mid), fz = Math.cos(mid);
    const forward = (v + this.speed) * .5;
    const lateral = ch.lateral;
    const yaw = this.yaw + ch.yawRate*dt;
    a.set(rd.type,this.pos,yaw,v,lateral,ch.yawRate);
    a.x += (fx*forward+fz*lateral)*dt;
    a.z += (fz*forward-fx*lateral)*dt;
    this.contacts.step(dt,C,this.w.solids,a,wet);
    const { x:X,z:Z,ux,uz } = a;
    const inset = a.damage ? panelInset(a.damage,v<0 ? 1 : 0,0,a.hw) : 0;
    const f = v<0 ? inset-hl : hl-inset;
    let hit = a.impact;
    const water = this.blocked(X, Z) || this.blocked(X + ux * f, Z + uz * f);
    const ground = C.heightAt(X, Z, y + .3);
    if (water || ground < y - 1.2 || ground > y + 1.1) {
      if (water && this.wetHint <= 0) { this.wetHint = 6; this.onWater(); }
      hit = Math.max(hit, Math.abs(v));
      ch.lateral = ch.yawRate = 0;
      a.set(rd.type,this.pos,this.yaw,0);
      v = 0;
    } else {
      this.yaw = yaw;
      this.pos.x = X; this.pos.z = Z;
      ch.lateral = a.lateral;
      ch.yawRate = a.omega;
      v = a.speed;
    }
    if (hit > 1 || a.pedestrianHit) ch.impact(this.speed-v,lateral-ch.lateral);
    this.speed = v;
    this.grounded = true;
    const pose = carPose(C,rd.type,this.pos,ux,uz);
    // 先沿当前坡面前进，再平滑路面的起伏，避免车速越快车身越陷进上坡路。
    const along = (this.pos.x-x)*ux+(this.pos.z-z)*uz, side = (this.pos.x-x)*uz-(this.pos.z-z)*ux;
    const predicted = y - along*Math.tan(rd.pitch) + side*Math.tan(rd.bank)/Math.cos(rd.pitch);
    this.pos.y = damp(predicted,pose.y,18,dt);
    rd.pitch = damp(rd.pitch,pose.pitch,12,dt);
    rd.bank = damp(rd.bank,pose.bank,12,dt);
    a.y = this.pos.y;
    return hit;
  }
}

export class FollowCam {
  yaw = 0; pitch = 0.2; dist = 4.6; private cd = 4.6; private f = new THREE.Vector3(); private target = new THREE.Vector3(); private init = false; fov = 58; idle = 0; private k = 0;
  private shoulder = .35;
  private framing = 0;
  private splitView = 0;
  private orbit = 0;
  private framed?: Reaction;
  private driverView = false;
  private glance = 0;
  private tilt = 0;
  constructor(readonly cam: THREE.PerspectiveCamera) {}
  /** 从座位朝前看，随悬架和路面起伏。鼠标可看两侧，松开后缓慢回正。 */
  private cockpit(dt: number, input: Input, p: Player, sensitivity: number) {
    const c = this.cam, driver = p.human.group;
    if (input.enabled && (input.dx || input.dy)) {
      this.glance = clamp(this.glance-input.dx*sensitivity,-1.35,1.35);
      this.tilt = clamp(this.tilt+input.dy*sensitivity,-.34,.42);
      this.idle = 0;
    } else if ((this.idle += dt) > .85 && Math.abs(p.speed) > 1) {
      this.glance = damp(this.glance,0,4,dt);
      this.tilt = damp(this.tilt,0,4,dt);
    }
    this.yaw = p.yaw + this.glance;
    driver.visible = true;
    c.position.set(0,.726*driver.scale.y,.051).applyQuaternion(driver.quaternion).add(driver.position);
    c.quaternion.copy(driver.quaternion);
    c.rotateY(Math.PI+this.glance);
    c.rotateX(-.075-this.tilt);
    const fov = clamp(this.fov+20,70,89);
    if (c.fov !== fov) { c.fov = fov; c.updateProjectionMatrix(); }
  }
  snap() { this.init = false; this.shoulder = .35; this.framing = this.splitView = this.orbit = 0; this.framed = undefined; }

  /** 撞击时车身可能正好挡在镜头前。只在受阻时选一次可见的侧面，随后仍由鼠标控制。 */
  private impactView(p: Player, r: Reaction, hy: number, pitch: number, dist: number) {
    const {x,z} = p.pos, y = p.pos.y+hy, cp = Math.cos(pitch)*dist, dy = Math.sin(pitch)*dist;
    const clear = (yaw:number) => {
      const dx = -Math.sin(yaw)*cp, dz = -Math.cos(yaw)*cp;
      return dist*Math.min(p.w.city.ray(x,y,z,x+dx,y+dy,z+dz),
        p.w.solids.ray(x,y,z,dx,dy,dz,.12,p.contacts.cars));
    };
    let best = clear(this.yaw);
    if (best>=Math.min(3,dist)) return;
    let yaw = this.yaw;
    for (const shift of [.75,-.75,1.25,-1.25,1.65,-1.65,2.2,-2.2,Math.PI]) {
      const angle = this.yaw-r.side*shift, d = clear(angle);
      if (d>best+.15) { best=d; yaw=angle; }
      if (best>=Math.min(3.6,dist)) break;
    }
    this.yaw = yaw;
    this.framed = r;
  }
  /** 转到某个朝向；背后太挤时改从斜侧看 */
  face(yaw: number, p: Player, need = 3) { let best = yaw, bd = -1; const y = p.pos.y + 1.5; for (const o of [0, 0.6, -0.6, 1.1, -1.1, 1.5, -1.5]) { const a = yaw + o, t = p.w.city.ray(p.pos.x, y, p.pos.z, p.pos.x - Math.sin(a) * 5, y, p.pos.z - Math.cos(a) * 5) * 5; if (t > bd + 0.4) { bd = t; best = a; } if (bd >= need) break; } this.yaw = best; this.snap(); }
  update(dt: number, input: Input, p: Player) {
    const C = p.w.city, car = p.driving, s = 0.0024 * input.sensitivity;
    if (car && !p.frozen && input.enabled && input.hit('KeyV')) {
      this.driverView = !this.driverView;
      this.glance = this.tilt = 0;
      this.yaw = p.yaw;
      this.idle = 0;
      this.snap();
    }
    if (!car && this.driverView) {
      this.driverView = false;
      this.yaw = p.yaw;
      this.snap();
    }
    if (this.driverView) return this.cockpit(dt,input,p,s);
    if (input.enabled) { this.yaw -= input.dx * s; this.pitch = clamp(this.pitch + input.dy * s, -0.72, 1.25); this.dist = clamp(this.dist * Math.pow(1.13, input.wheel), 1.5, 14); if (input.dx || input.dy) this.idle = 0; else this.idle += dt; }
    // 长车从右前门切换到跟车镜头，关门时先转向车后，避免镜头横穿路边树丛。
    const boardingBus=p.ride?.type==='bus' && p.ride.mesh?.closingDoor;
    if (p.ride && this.idle > (car ? .7 : 1.2) && (Math.abs(p.speed)>2 || boardingBus))
      this.yaw = dampAngle(this.yaw, p.speed<0 && car ? this.yaw : p.yaw, car ? 2.6 : 1.3, dt);
    if (car && this.idle > 1.5) this.pitch = damp(this.pitch,.2,.8,dt);
    this.k = damp(this.k, car ? 1 : 0, 5, dt); const height = car ? CAR_SIZE[p.ride!.type][2]+.04 : 1.5;
    // 只追踪身体重心，不随翻滚转动。倒地时抬高视角，给车身和滑行动作留出空间。
    const r = p.reaction, scale = p.human.group.scale.y;
    const fall = r && r.kind!=='stumble' ? 1-r.rise : 0;
    this.framing = damp(this.framing,fall,fall ? 9 : 5,dt);
    const closeup=p.approach?.closeup ?? 0;
    const hy = r ? Math.max(.55,r.hip-p.pos.y+.56*scale*Math.max(0,Math.cos(r.tilt)))
      : (1.5-.27*closeup)*scale*(1-this.k)+height*this.k;
    // 人和车架沿镜头轴线分离时，略微转到侧面并拉远。玩家转镜头立即接管。
    const bike = p.slidingRide;
    const split = bike && r?.kind==='launch' ? clamp((1.55-r.age)*1.4) : 0;
    this.splitView = damp(this.splitView,split,7,dt);
    if (bike && r && split && r.age<.65 && this.idle>.35) {
      const dx = bike.pos.x-p.pos.x, dz = bike.pos.z-p.pos.z, d = Math.hypot(dx,dz);
      const across = dx*Math.cos(this.yaw)-dz*Math.sin(this.yaw);
      const along = dx*Math.sin(this.yaw)+dz*Math.cos(this.yaw);
      if (d>.22 && Math.abs(across)<d*.56 && !this.orbit) this.orbit = across*along>0 ? -1 : 1;
      if (this.orbit && Math.abs(across)<d*.56) this.yaw += this.orbit*dt*1.35;
    } else this.orbit = 0;
    const pitch = this.pitch+Math.max(0,.52-this.pitch)*this.framing;
    const dist = this.dist-Math.max(0,this.dist-2.9)*closeup + (p.ride ? (car ? p.ride.type==='bus' ? 10.4 : 3 : 1.2) : 0)+Math.max(0,5.5+1.6*this.splitView-this.dist)*this.framing;
    if (!r) this.framed = undefined;
    else if (this.framed!==r && !input.dx) this.impactView(p,r,hy,pitch,dist);
    this.shoulder = damp(this.shoulder,r ? 0 : .35,14,dt);
    const shoulder = this.shoulder*(1-this.k);
    const g = this.init ? 1-Math.exp(-(p.ride ? (car ? 22 : 14) : 20)*dt) : 1;
    const sx = -Math.cos(this.yaw)*shoulder, sz = Math.sin(this.yaw)*shoulder;
    this.f.lerp(this.target.set(p.pos.x,p.pos.y+hy,p.pos.z),g);
    if (r) { this.f.x=p.pos.x; this.f.z=p.pos.z; }
    const cp = Math.cos(pitch), dx = -Math.sin(this.yaw)*cp, dy = Math.sin(pitch), dz = -Math.cos(this.yaw) * cp, f = this.f, X = f.x + sx, Z = f.z + sz, st = C.ray(f.x, f.y, f.z, X, f.y, Z), ox = f.x + sx * st * 0.8, oz = f.z + sz * st * 0.8; let want = dist; const t = Math.min(C.ray(ox, f.y, oz, ox + dx * dist, f.y + dy * dist, oz + dz * dist),
      p.w.solids.ray(ox, f.y, oz, dx * dist, dy * dist, dz * dist)); if (t < 1) want = Math.max(0.35, t * dist - 0.28);
    const ceil = Math.min(C.ceilingAt(ox, oz, p.pos.y), C.ceilingAt(ox + dx * want, oz + dz * want, p.pos.y)); if (f.y + dy * want > ceil - 0.22 && dy > 0.01) want = Math.max(0.35, Math.min(want, (ceil - 0.22 - f.y) / dy));
    this.cd = !this.init || want < this.cd ? want : damp(this.cd, want, 4, dt); this.init = true; const c = this.cam.position; c.set(ox + dx * this.cd, f.y + dy * this.cd, oz + dz * this.cd); const gy = Math.max(0.3, C.heightAt(c.x, c.z, p.pos.y + 0.4) + 0.25); if (c.y < gy) c.y = gy; this.cam.lookAt(ox, f.y + 0.05, oz);
    const fv = this.fov + clamp((Math.abs(p.speed) - 4) * (car ? 0.5 : 1.3), 0, car ? 12 : 9); if (Math.abs(this.cam.fov - fv) > 0.05) { this.cam.fov = damp(this.cam.fov, fv, 4, dt); this.cam.updateProjectionMatrix(); } p.human.group.visible = this.cd > 0.7;
  }
}
