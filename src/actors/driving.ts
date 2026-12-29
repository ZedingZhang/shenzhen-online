import { Euler, Quaternion, type Bone } from 'three';
import type { CarType } from '../world/vehicleSize';
import { B } from './figure';
import { grip, plantFoot } from './grip';

// 以司机髋部为原点。方向盘网格、握点和驾驶姿势共用尺寸，+X 是车内左侧。
export const DRIVER_X = .395;
export const WHEEL = { radius:.173, y:.432, z:.408, rake:.34 };
const seats = {
  sedan: { x:DRIVER_X,y:.455,z:.082 }, suv: { x:DRIVER_X,y:.625,z:.095 },
  taxi: { x:DRIVER_X,y:.565,z:.082 }, van: { x:DRIVER_X,y:.872,z:.96 },
  bus: { x:.658,y:1.141,z:4.12 },
};
export const driverSeat = (type: CarType) => seats[type==='scooter' ? 'sedan' : type];
export const seatLift = (height: number) => (1-height)*.54;
export const wheelTurn = (steer: number) => -steer*1.32;

const rotation = new Euler(), wrist = new Quaternion();
const hand = new Quaternion().setFromEuler(new Euler(-Math.PI/2,0,0));

/** 入座当帧就固定骨盆，避免从站姿缓动时头顶穿过车顶。转向时两手随轮缘移动。 */
export function drivePose(bones: Bone[], h: number, steer: number, brake: boolean) {
  const angle = wheelTurn(steer), lift = seatLift(h);
  // 掌心在轮圈外侧，手指贴着圆管弯曲。手腕离握点约 7 厘米。
  const radius = WHEEL.radius+.032*h, depth = .073*h;
  const x = radius*Math.cos(angle), y = radius*Math.sin(angle);
  const c = Math.cos(WHEEL.rake), s = Math.sin(WHEEL.rake);
  wrist.setFromEuler(rotation.set(WHEEL.rake,0,angle)).multiply(hand);
  bones[B.root].position.set(0,0,0);
  bones[B.root].rotation.set(-.115,0,0);
  bones[B.spine].rotation.set(.026,0,0);
  bones[B.chest].rotation.set(.055,steer*.11,0);
  bones[B.neck].rotation.set(.04,0,0);
  bones[B.head].rotation.set(.025,steer*.33,-steer*.045);
  for (const side of [-1,1]) {
    grip(bones,side,side*x/h,(WHEEL.y-lift+side*y*c+depth*s)/h,
      (WHEEL.z+side*y*s-depth*c)/h,wrist);
    const braking = side < 0 && brake;
    plantFoot(bones,side,(braking ? -.046 : side*.127)/h,(-.116-lift)/h,(braking ? .708 : .686)/h);
  }
}
