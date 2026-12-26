import { clamp, damp, smooth } from '../util/math';
import { outsideMap, type City } from '../world/city';
import { SlidingBody, type VehicleBody } from '../world/vehiclePhysics';

// 两轮车侧倒后车把与车座占据横向空间。侧滑时和停稳后使用相同的接触范围。
export const FALLEN_SIZE = [.91,.56,.6] as const;

/** 玩家和车流共用。y 保持道路层，lift 是车架最低点离路面的高度。 */
export class FallenBike extends SlidingBody {
  private age = 0;
  private side: number;
  private vy: number;
  private turn: number;
  private bounce = 0;
  pitch = 0; bank = 0; tip = 0;
  private roadPitch = 0;
  private lastX: number;
  private lastZ: number;

  constructor(a: VehicleBody, bicycle = false) {
    super();
    const p = this.detached = a.rider!, r = p.reaction!, other = r.last;
    const mass = bicycle ? 18 : 89, share = mass*a.invMass;
    this.face(a.yaw);
    this.x = this.lastX = a.x; this.z = this.lastZ = a.z; this.y = a.y;
    [this.hl,this.hw,this.height] = FALLEN_SIZE;
    this.invMass = 1/mass;
    this.invInertia = 3*this.invMass/(this.hl*this.hl+this.hw*this.hw);
    // 保留碰撞后的质心速度。骑手越过车把，车架绕受力点向另一侧翻转。
    const vehicle = other!==a, launch = r.kind==='launch';
    const across = p.vx*other.uz-p.vz*other.ux;
    const sign = vehicle ? Math.sign(across) || r.side : r.side;
    const split = sign*Math.min(8,r.strength*(vehicle ? .88 : .6));
    const forward = Math.min(3.8,r.strength*(vehicle ? .11 : .35));
    const dx = other.uz*split+this.ux*forward, dz = -other.ux*split+this.uz*forward;
    this.vx = a.vx-dx*(1-share); this.vz = a.vz-dz*(1-share);
    p.vx = a.vx+dx*share; p.vz = a.vz+dz*share;
    this.side = Math.sign(this.vz*this.ux-this.vx*this.uz) || r.side;
    this.omega = clamp(a.omega+this.side*clamp(r.strength*.35,1.35,5.2),-6,6);
    // 车架比骑手低。轻车架抛得更高，落地时先弹跳，再进入湿/干路面滑动。
    this.vy = launch ? clamp((r.strength-4)*(bicycle ? .36 : .30),1.3,5.4) : 0;
    this.turn = (Math.cos(r.heading-this.yaw)>=0 ? 1 : -1)*Math.min(.84,r.strength*.047);
  }

  override brake(dt: number, city: City, wet: number) {
    this.age += dt;
    if (!this.lift && this.vy<=0) {
      super.brake(dt,city,wet);
      return;
    }
    this.lift += this.vy*dt-4.905*dt*dt;
    this.vy -= 9.81*dt;
    const ceiling = city.ceilingAt(this.x,this.z,this.y)-this.y-1.15;
    if (this.lift>ceiling && this.vy>0) {
      this.lift = Math.max(0,ceiling);
      this.vy *= -.22;
    }
    const drag = Math.exp(-.25*dt);
    this.vx *= drag; this.vz *= drag;
    this.omega *= Math.exp(-.65*dt);
  }

  stopped = false;
  override afterStep(dt: number, city: City) {
    const h = city.heightAt(this.x,this.z,this.y);
    if (outsideMap(city,this.x,this.z) || Math.abs(h-this.y)>1.05 ||
        (city.wet(this.x,this.z) && !city.deckAt(this.x,this.z,this.y))) {
      this.x = this.lastX; this.z = this.lastZ;
      this.vx = this.vz = this.omega = 0;
    } else {
      if (this.lift || this.vy) this.lift += this.y-h;
      this.y = h;
    }
    this.lastX = this.x; this.lastZ = this.z;
    if (this.lift<=0 && this.vy<0) {
      const loss = clamp(1+.065*this.vy,.52,.98);
      this.vx *= loss; this.vz *= loss; this.omega *= -.45;
      this.vy = this.vy < -2 ? -.23*this.vy : 0;
      this.bounce = Math.max(this.bounce,.24);
    }
    this.lift = Math.max(0,this.lift);
    const floor = (dx:number,dz:number) => {
      const y = city.heightAt(this.x+dx*.5,this.z+dz*.5,this.y);
      return Math.abs(y-this.y)<.55 ? y : this.y;
    };
    this.roadPitch = -Math.atan(floor(this.ux,this.uz)-floor(-this.ux,-this.uz));
    this.bank = Math.atan(floor(this.uz,-this.ux)-floor(-this.uz,this.ux));
    this.bounce = damp(this.bounce,0,14,dt);
    const flight = smooth(0,.62,this.lift);
    this.pitch = this.roadPitch*(1-flight)+this.turn*flight*Math.sin(4.4*this.age);
    this.tip = this.side*(1.43*smooth(0,.38,this.age)+flight*.94*Math.sin(5*this.age)-this.bounce);
    this.stopped = this.age>.4 && !this.lift && !this.vy && Math.hypot(this.vx,this.vz)<.05 && Math.abs(this.omega)<.02;
  }
}
