// 骑行时人和车架共用一个接触轮廓。脱座后才分配相对速度，避免同一碰撞计算两遍。
import { TRAFFIC_SIZE } from './vehicleSize';
import { clamp } from '../util/math';
import type { Contact } from './collision';
import type { Walker } from './pedestrianPhysics';
import type { VehicleBody } from './vehiclePhysics';

export function mountRider(a: VehicleBody, p: Walker, bicycle = false) {
  a.rider = p;
  a.hl = bicycle ? .85 : .9;
  a.hw = TRAFFIC_SIZE.scooter[1]; // 含车把和骑手，转弯时把手也能碰到障碍。
  a.invMass = 1/((bicycle ? 18 : 89)+68*(p.scale ?? 1)**2);
  a.invInertia = 3*a.invMass/(a.hl*a.hl+a.hw*a.hw);
}

/** dx/dz 为接触冲量引起的速度变化，closing 是法向相对速度。 */
export function unbalance(a: VehicleBody, q: Contact, dx: number, dz: number,
    closing: number, other?: VehicleBody, pedestrian = false) {
  const p = a.rider;
  // 与行人接触时，沿用 hitWalker 的有效撞击门槛。轻擦也会扶把。
  if (!p || (!pedestrian && closing<.62)) return;
  const change = Math.hypot(dx,dz);
  if (!pedestrian && change<.28) return;
  // 前轮急停时骑手因惯性向前扑。偏心撞击的一部分冲量只会使车把偏转。
  const side = dx*a.uz-dz*a.ux, along = dx*a.ux+dz*a.uz;
  const reach = ((q.x-a.x)*a.ux+(q.z-a.z)*a.uz)/a.hl;
  const offset = ((q.x-a.x)*a.uz-(q.z-a.z)*a.ux)/a.hw;
  const front = reach>.48 && along<0;
  const strength = pedestrian ? .64*change+.52*closing : .78*change+.22*closing;
  const kind = strength>=(pedestrian ? 6.1 : 8) ? 'launch' : strength>=2.95 ? 'fall' : 'stumble';
  const old = p.reaction;
  if (old && (old.kind!=='stumble' || kind==='stumble')) return;
  const sign = Math.sign(Math.abs(side)>.06 ? side : -offset) || 1;
  // 迎面相撞时即使最后质心倒退，上身仍先绕车把翻向前。侧撞沿实际冲量倾倒。
  const heading = a.yaw+Math.atan2(side,front ? -along : along);
  const twist = reach*side-offset*along*.45;
  // 重车速度变化很小，也要把首次接触的声音反馈给驾驶员。
  if (other && !other.rider && !other.detached) other.pedestrianHit = Math.max(other.pedestrianHit,strength);
  const launch = kind==='launch';
  p.reaction = {
    kind, strength, last:other ?? a, side:sign, heading, age:0,
    hip:a.y+.93*(p.scale ?? 1), vy:launch ? clamp(1.05+strength*(pedestrian ? .17 : .235),2.1,6.8) : 0,
    tilt:0, tiltRate:clamp(1.55+.29*strength,launch ? 3.45 : 1.5,5.9),
    spin:clamp(twist*.4,-4,4), grounded:false, down:0, rest:0, rise:0, separated:0,
  };
}

/** 小冲量保持握把，重心恢复后交还控制。受力时身体不再单独作为一个行人求解。 */
export function followSaddle(a: VehicleBody, dt: number) {
  const p = a.rider!;
  p.x=a.x; p.y=a.y; p.z=a.z; p.yaw=a.yaw;
  p.vx=a.vx; p.vz=a.vz;
  const r = p.reaction;
  if (!r || r.kind!=='stumble') return;
  r.age += dt;
  r.hip = a.y+.93*(p.scale ?? 1);
  r.tilt = (.08+.07*r.strength)*Math.sin(Math.PI*clamp(r.age/.56));
  if (r.age>=.56) p.reaction = undefined;
}
