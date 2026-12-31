// 车身在路面上的平动、偏航和接触。高度及俯仰仍由轮胎下的道路决定。
import { dent, type Damage } from './damage';
import { clamp } from '../util/math';
import { boxContact, circleContact, Contact, type Box } from './collision';
import { followSaddle, unbalance } from './riderPhysics';
import { advanceWalker, hitWalker, separateRider, walkerContact, type Walker } from './pedestrianPhysics';
import { BUS_AXLES, CAR_AXLES, CAR_MASS, CAR_SIZE, TRAFFIC_SIZE, VAN_AXLES, wheelPlane, type CarType } from './vehicleSize';
import { streetType, type StreetCar } from './parking';
import { inRing, outsideMap, Style, type Building, type City } from './city';
import type { Solids } from './solids';

interface Position { x:number; y:number; z:number }

export class VehicleBody implements Box {
  x = 0; y = 0; z = 0; yaw = 0; ux = 0; uz = 1;
  hl = 0; hw = 0; height = 0;
  vx = 0; vz = 0; omega = 0;
  invMass = 0; invInertia = 0;
  impact = 0; pedestrianHit = 0;
  type?: CarType;
  damage?: Damage;
  damageAt(q: Contact, closing: number, delta: number, softness = 1) {
    if (this.type && this.type!=='scooter') this.damage = dent(this,q,this.damage,closing,delta,softness);
  }
  rider?: Walker;
  lift = 0;
  detached?: Walker;
  // 本次求解中不能继续压入的方向（墙、停车位、行人）。
  supportX = 0; supportZ = 0;
  get speed() { return this.vx*this.ux+this.vz*this.uz; }
  get lateral() { return this.vx*this.uz-this.vz*this.ux; }
  face(yaw: number) {
    this.yaw = yaw;
    this.ux = Math.sin(yaw); this.uz = Math.cos(yaw);
  }
  setTraffic(type: CarType, p: Position, yaw: number, speed: number) {
    this.set(type,p,yaw,speed);
    this.hw=TRAFFIC_SIZE[type][1];
    return this;
  }
  set(type: CarType, p: Position, yaw: number, speed: number, lateral = 0, omega = 0) {
    this.rider = undefined;
    this.type = type;
    this.x = p.x; this.y = p.y; this.z = p.z;
    this.face(yaw);
    [this.hl,this.hw,this.height] = CAR_SIZE[type];
    this.invMass = 1/CAR_MASS[type];
    this.invInertia = 3*this.invMass/(this.hl*this.hl+this.hw*this.hw);
    this.vx = this.ux*speed+this.uz*lateral;
    this.vz = this.uz*speed-this.ux*lateral;
    this.omega = omega;
    this.impact = this.pedestrianHit = 0;
    this.supportX = this.supportZ = 0;
    return this;
  }
}

// 停着的车不能平移，仍会吸收冲量并更新车壳。
interface FixedBody extends Box {
  absorb?(impulse: number): Damage | undefined;
}

const residual = new Contact();
function separate(a: VehicleBody, q: Contact, ma: number, mb: number, b?: VehicleBody) {
  const correction = (q.depth+1e-5)/(ma+mb);
  a.x += q.nx*correction*ma; a.z += q.nz*correction*ma;
  if (b) { b.x -= q.nx*correction*mb; b.z -= q.nz*correction*mb; }
}

// 按碰撞瞬间的接触点计算冲量，按压溃后的实际轮廓消除重叠。静物的逆质量和逆惯量为零。
export function collide(a: VehicleBody, q: Contact, other?: VehicleBody | FixedBody) {
  const b = other instanceof VehicleBody ? other : undefined;
  const { nx,nz,x,z } = q;
  const ax = x-a.x, az = z-a.z, bx = b ? x-b.x : 0, bz = b ? z-b.z : 0;
  // 若轻车已经抵住障碍，下一轮应把位移分给后车，否则质量差会令轻车反复嵌入障碍。
  const pinnedA = b && a.supportX*nx+a.supportZ*nz < -.9;
  const pinnedB = b && b.supportX*nx+b.supportZ*nz > .9;
  const ma = pinnedA ? 0 : a.invMass, mb = !b || pinnedB ? 0 : b.invMass;
  const ia = pinnedA ? 0 : a.invInertia, ib = !b || pinnedB ? 0 : b.invInertia;
  const mass = ma+mb;
  if (!mass) return 0;
  if (!b) { a.supportX = nx; a.supportZ = nz; }

  const dx = a.vx+az*a.omega-(b ? b.vx+bz*b.omega : 0);
  const dz = a.vz-ax*a.omega-(b ? b.vz-bx*b.omega : 0);
  const closing = -(dx*nx+dz*nz);
  if (closing <= 0) {
    separate(a,q,ma,mb,b);
    return 0;
  }
  const an = az*nx-ax*nz, bn = bz*nx-bx*nz;
  const bounce = (ma && mb ? .12 : .055)*clamp((closing-2)/5);
  const normal = (1+bounce)*closing/(mass+an*an*ia+bn*bn*ib);
  const beforeA = a.damage, beforeB = other?.damage;
  if (!a.rider) a.damageAt(q,closing,normal*ma);
  if (b && !b.rider) b.damageAt(q,closing,normal*mb);
  if (other && 'absorb' in other && other.absorb) other.damage = other.absorb(normal);
  if (other && (beforeA!==a.damage || beforeB!==other.damage)) {
    // 塌下去的部分已经让出了空间，不再用原车长把车弹回去，也不重复施加冲量。
    const remains = other.hl ? boxContact(a,other,residual) : circleContact(a,other.x,other.z,other.hw,residual);
    if (remains) separate(a,residual,ma,mb,b);
  } else separate(a,q,ma,mb,b);

  // 沿接触面的摩擦只消耗相对滑动。上限随法向冲量变化，掠过墙面不会像踩死刹车。
  const at = az*nz+ax*nx, bt = bz*nz+bx*nx;
  const slip = dx*nz-dz*nx+normal*(an*at*ia+bn*bt*ib);
  let target = 0;
  if (b && (a.detached || b.detached)) {
    // 弧形保险杠推着侧倒的两轮车时，沿接触面将车架拨向近侧，避免一直顶着车架加速。
    const car = a.detached ? b : a;
    if (Math.abs(nx*car.ux+nz*car.uz)>.7 && Math.abs(car.speed)>.35) {
      const offset = (a.x-b.x)*nz-(a.z-b.z)*nx;
      const dir = Math.sign(Math.abs(offset)>.08 ? offset : dx*nz-dz*nx) || 1;
      target = dir*(1.8+.14*Math.abs(car.speed));
    }
  }
  const limit = normal*(target ? .4 : b ? .22 : .16);
  const tangent = clamp((target-slip)/(mass+at*at*ia+bt*bt*ib),-limit,limit);
  const jx = nx*normal+nz*tangent, jz = nz*normal-nx*tangent;
  a.vx += jx*ma; a.vz += jz*ma;
  a.omega = clamp(a.omega+(an*normal+at*tangent)*ia,-2.8,2.8);
  a.impact = Math.max(a.impact,normal*ma);
  if (a.rider) unbalance(a,q,jx*ma,jz*ma,closing,b);
  if (b) {
    b.vx -= jx*mb; b.vz -= jz*mb;
    b.omega = clamp(b.omega-(bn*normal+bt*tangent)*ib,-2.8,2.8);
    b.impact = Math.max(b.impact,normal*mb);
    if (b.rider) unbalance(b,q,-jx*mb,-jz*mb,closing,a);
  }
  return normal;
}

/** 脱离控制的车辆受路面摩擦减速，湿路上的滑移距离更长。 */
export class SlidingBody extends VehicleBody {
  afterStep?(dt: number, city: City): void;
  brake(dt: number, city: City, wet: number) {
    const v = Math.hypot(this.vx,this.vz);
    const brake = (6.8-2.1*wet)*dt;
    const drag = v > brake ? 1-brake/v : 0;
    this.vx *= drag; this.vz *= drag;
    this.omega = Math.sign(this.omega)*Math.max(0,Math.abs(this.omega)-brake*.62);
    const x = this.x+this.vx*dt, z = this.z+this.vz*dt;
    if (outsideMap(city,x,z) || (city.wet(x,z) && !city.deckAt(x,z,this.y)) || Math.abs(city.heightAt(x,z,this.y)-this.y)>1.1) {
      this.vx = this.vz = this.omega = 0;
    }
  }
}

/** 路边车受到明显撞击才脱离静态车位。驻车制动仍在，轮胎滑动后停稳。 */
class DisplacedCar extends SlidingBody {
  constructor(readonly car: StreetCar) {
    super();
    this.set(streetType(car),car,car.yaw,0);
    this.damage = car.damage;
  }
  park(city: City) {
    const { x,y,z,yaw,car } = this;
    const axles = this.type==='bus' ? BUS_AXLES : this.type==='van' ? VAN_AXLES : CAR_AXLES;
    const pose = wheelPlane(this.ux,this.uz,axles,(dx,dz) => {
      const h = city.heightAt(x+dx,z+dz,y+.35);
      return Math.abs(h-y)>1.1 ? y : h;
    });
    this.y = pose.y;
    Object.assign(car,{ x,z,yaw,...pose,damage:this.damage });
  }
}

// 侧贴直墙时让车心优先，避免车尾、车头等深时平白产生转动。
const PROBES = [[0,0],[1,0],[-1,0],[1,1],[1,-1],[-1,1],[-1,-1]] as const;

/** 附近车辆一起推进，玩家和车流不会各自对同一次碰撞重复扣速。 */
export class VehicleContacts {
  readonly cars: VehicleBody[] = [];
  readonly people: Walker[] = [];
  private sliding: DisplacedCar[] = [];
  private hit = new Contact();
  private probe = {x:0,z:0};

  clear(solids?: Solids) {
    this.cars.length = this.people.length = this.sliding.length = 0;
    solids?.parking.sliding.clear();
  }

  /** 同一帧只更新一次路边车的地面姿态、碰撞网格和绘制批次。 */
  finish(city: City, solids?: Solids) {
    if (!solids || !this.sliding.length) return;
    const parking = solids.parking;
    for (let i=this.sliding.length-1;i>=0;i--) {
      const a = this.sliding[i];
      a.park(city);
      if (Math.hypot(a.vx,a.vz)<.05 && Math.abs(a.omega)<.02) {
        parking.sliding.delete(a.car);
        this.sliding.splice(i,1);
      }
    }
    parking.version++;
  }

  private buildings: Building[] = [];
  private edge = {x:0,z:0,ux:0,uz:1,hl:0,hw:0};
  private wall = {...this.edge};
  private candidate = new Contact();

  /** 车身与楼体的有限墙段直接相交。窄墙角可进入凹陷，整面墙由仍突出的部位支撑。 */
  wallContact(a: VehicleBody, city: City, q: Contact, corners = true) {
    this.wall.hl = 0;
    if (a.type && a.type!=='scooter') {
      const rx = Math.abs(a.ux)*a.hl+Math.abs(a.uz)*a.hw;
      const rz = Math.abs(a.uz)*a.hl+Math.abs(a.ux)*a.hw;
      const x0 = a.x-rx, x1 = a.x+rx, z0 = a.z-rz, z1 = a.z+rz;
      const edge = this.edge, hit = this.candidate;
      q.depth = 0;
      for (const b of city.buildingsIn(x0,z0,x1,z1,this.buildings)) {
        if (b.style===Style.Canopy || b.box[0]>x1 || b.box[2]<x0 || b.box[1]>z1 || b.box[3]<z0 ||
            a.y>b.base+b.h-.3 || a.y+a.height<b.base+b.min) continue;
        // 读档或重叠生成在楼内时，仍用建筑的内外判定找最近的出口。
        if (inRing(b.rings[0],a.x,a.z) && !b.rings.some((r,i)=>i>0 && inRing(r,a.x,a.z))) {
          return this.probeWalls(a,city,q,corners);
        }
        for (const r of b.rings) for (let i=0,j=r.length-2;i<r.length;j=i,i+=2) {
          const x = r[j], z = r[j+1], ex = r[i], ez = r[i+1];
          if (Math.max(x,ex)<x0 || Math.min(x,ex)>x1 || Math.max(z,ez)<z0 || Math.min(z,ez)>z1) continue;
          const len = Math.hypot(ex-x,ez-z);
          if (len<1e-6) continue;
          edge.x = (x+ex)*.5; edge.z = (z+ez)*.5;
          edge.ux = (ex-x)/len; edge.uz = (ez-z)/len; edge.hl = len*.5;
          if (boxContact(a,edge,hit) && hit.depth>q.depth) {
            Object.assign(q,hit);
            Object.assign(this.wall,edge);
          }
        }
      }
      return q.depth>0;
    }
    return this.probeWalls(a,city,q,corners);
  }

  private probeWalls(a: VehicleBody, city: City, q: Contact, corners: boolean) {
    this.wall.hl = 0;
    // 两轮车用圆弧近似车头车尾。车心已在楼内时，沿建筑外法线推出。
    const p = this.probe;
    q.depth = 0;
    for (let i=0;i<(corners ? PROBES.length : 3);i++) {
      const [forward,side] = PROBES[i], r = side ? .24 : a.hw;
      const f = forward*(a.hl-r), l = side*(a.hw-r);
      const x = a.x+f*a.ux+l*a.uz, z = a.z+f*a.uz-l*a.ux;
      p.x = x; p.z = z;
      if (!city.resolve(p,a.y+a.lift,r,a.height)) continue;
      const dx = p.x-x, dz = p.z-z, d = Math.hypot(dx,dz);
      if (d < q.depth+1e-7) continue;
      q.depth = d; q.nx = dx/d; q.nz = dz/d;
      q.x = x-r*q.nx; q.z = z-r*q.nz;
    }
    return q.depth>0;
  }

  /** 修车会恢复原长和原宽。只试放完整车身，不施加冲量、不挤走行人。 */
  canRepair(a: VehicleBody, city: City, solids?: Solids) {
    if (!a.type || a.type==='scooter') return false;
    const intact = new VehicleBody().set(a.type,a,a.yaw,0), q = this.hit;
    if (this.wallContact(intact,city,q) || solids?.vehicleContact(intact,q)) return false;
    const blocked = (b: VehicleBody) => a!==b && a.y<=b.y+b.lift+b.height &&
      a.y+a.height>=b.y+b.lift && boxContact(intact,b);
    if (this.cars.some(blocked) || this.sliding.some(blocked)) return false;
    return !this.people.some(p=>Math.abs(a.y-p.y)<=1.5 && walkerContact(intact,p,q));
  }

  step(dt: number, city: City, solids?: Solids, controlled?: VehicleBody | Walker, wet = 0, bike?: SlidingBody) {
    const cars = this.cars, count = cars.length, walkers = this.people.length;
    // 主角与车流同步推进。只在本次求解期间加入，避免下一帧或上车后留下自己的碰撞体。
    let player: VehicleBody | undefined;
    if (controlled instanceof VehicleBody) player = controlled;
    else if (controlled) this.people.push(controlled);
    if (bike) cars.push(bike);
    for (const a of this.sliding) cars.push(a);
    for (const a of cars) {
      if (a instanceof SlidingBody) a.brake(dt,city,wet);
      a.supportX = a.supportZ = 0;
      a.x += a.vx*dt; a.z += a.vz*dt;
      if (a.omega) a.face(a.yaw+a.omega*dt);
    }
    if (player) cars.push(player);
    for (const p of this.people) if (p.reaction) advanceWalker(p,dt,city,solids,wet);
    for (const p of this.people) {
      const other = p.reaction?.partner;
      if (other && this.people.includes(other)) separateRider(p,other,dt,city,solids);
    }
    // 同时碰到多辆车、墙和行人时迭代收敛。无接触时一轮就结束。
    for (let pass=0;pass<4;pass++) {
      let overlap = false;
      for (let i=0;i<cars.length;i++) {
        const a = cars[i];
        for (let j=0;j<i;j++) {
          const b = cars[j], range = a.hl+b.hl+.8;
          if (Math.abs(a.x-b.x)>range || Math.abs(a.z-b.z)>range || Math.abs(a.y-b.y)>2) continue;
          if (a.y+a.lift>b.y+b.lift+b.height || b.y+b.lift>a.y+a.lift+a.height) continue;
          if (boxContact(a,b,this.hit)) { collide(a,this.hit,b); overlap = true; }
        }
      }
      // 每轮最后执行静物与行人约束，后处理的重车也不会把前车推到行人身上。
      for (const a of cars) {
        if (this.wallContact(a,city,this.hit,a===player || a instanceof DisplacedCar)) {
          collide(a,this.hit,this.wall.hl ? this.wall : undefined);
          overlap = true;
        }
        const q = this.hit, obstacle = solids?.vehicleContact(a,q);
        if (solids && obstacle) {
          const into = -(a.vx*q.nx+a.vz*q.nz+a.omega*((q.z-a.z)*q.nx-(q.x-a.x)*q.nz));
          if (obstacle.car && into > 2.5 && (a===player || a instanceof DisplacedCar)) {
            const b = new DisplacedCar(solids.parking.displace(obstacle.car));
            this.sliding.push(b);
            cars.push(b);
            collide(a,q,b);
          } else {
            const owner = obstacle.owner ?? obstacle.car;
            if (owner && into>0) {
              // 两边的车损先一起生效，再由同一次求解决定还需退多少。车位索引只读。
              const type = 'slot' in owner ? streetType(owner) : owner.type;
              collide(a,q,{...obstacle,absorb(impulse) {
                const damage = dent(obstacle,q,owner.damage,into,impulse/CAR_MASS[type]);
                if (damage && damage!==owner.damage) {
                  if (obstacle.car) solids.parking.damage(obstacle.car,damage);
                  else owner.damage = damage;
                }
                return damage;
              }});
            } else collide(a,q,obstacle);
          }
          overlap = true;
        }
        for (const p of this.people) {
          // 人车分离之初仍会短暂重叠，不能让自己的两轮车再把骑手击飞一次。
          if (a.detached===p && p.reaction) continue;
          if (Math.abs(p.x-a.x) > a.hl+1.3 || Math.abs(p.z-a.z) > a.hl+1.3) continue;
          if (hitWalker(a,p,this.hit,dt,city,solids)) {
            collide(a,this.hit);
            overlap = true;
          }
        }
      }
      if (!overlap) break;
    }
    for (const a of cars) {
      if (a.rider) followSaddle(a,dt);
      if (a instanceof SlidingBody) a.afterStep?.(dt,city);
    }
    cars.length = count;
    this.people.length = walkers;
  }
}
