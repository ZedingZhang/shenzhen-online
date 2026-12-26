import { clamp, smooth } from '../util/math';
import { outsideMap, type City } from '../world/city';
import type { Walker } from '../world/pedestrianPhysics';
import { SlidingBody } from '../world/vehiclePhysics';
import type { Ride } from './player';

// 两轮车侧倒后车把与车座占据横向空间。侧滑时和停稳后使用相同的接触范围。
export const FALLEN_SIZE = [.91,.56,.6] as const;

export class FallenBike extends SlidingBody {
  private age = 0;
  private side: number;
  constructor(readonly ride: Ride, rider: Walker) {
    super();
    const r = rider.reaction!, a = r.last;
    this.face(ride.yaw);
    this.x = rider.x; this.z = rider.z; this.y = rider.y;
    [this.hl,this.hw,this.height] = FALLEN_SIZE;
    this.invMass = 1/(ride.bike ? 18 : 89);
    this.invInertia = 3*this.invMass/(this.hl*this.hl+this.hw*this.hw);
    // 骑手沿接触冲量甩出，车架向另一侧翻倒，后续仍可被来车推开。
    const drift = r.side*Math.min(2.8,r.strength*.32);
    this.vx = rider.vx*.65-drift*a.uz;
    this.vz = rider.vz*.65+drift*a.ux;
    this.side = Math.sign(this.vz*this.ux-this.vx*this.uz) || r.side;
    this.omega = this.side*clamp(r.strength*.36,1.2,3.8);
    ride.mesh?.park();
    ride.bike?.spin(0,0,0);
  }
  update(dt: number, city: City) {
    const b = this.ride;
    this.age += dt;
    const h = city.heightAt(this.x,this.z,this.y);
    if (outsideMap(city,this.x,this.z) || Math.abs(h-this.y)>1.05 ||
        (city.wet(this.x,this.z) && !city.deckAt(this.x,this.z,this.y))) {
      this.x = b.pos.x; this.z = b.pos.z;
      this.vx = this.vz = this.omega = 0;
    } else this.y = h;
    b.pos.set(this.x,this.y,this.z);
    b.yaw = this.yaw;
    const floor = (dx:number,dz:number) => {
      const y = city.heightAt(this.x+dx*.5,this.z+dz*.5,this.y);
      return Math.abs(y-this.y)<.55 ? y : this.y;
    };
    b.pitch = -Math.atan(floor(this.ux,this.uz)-floor(-this.ux,-this.uz));
    b.bank = Math.atan(floor(this.uz,-this.ux)-floor(-this.uz,this.ux));
    b.tip = this.side*1.43*smooth(0,.4,this.age);
    b.sync();
    return this.age>.4 && Math.hypot(this.vx,this.vz)<.05 && Math.abs(this.omega)<.02;
  }
}
