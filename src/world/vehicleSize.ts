/** 地图生成、碰撞和模型共用，以米为单位。此文件也供地图工作线程使用。 */
export type CarType = 'sedan' | 'suv' | 'taxi' | 'bus' | 'van' | 'scooter';
export type AutoType = Exclude<CarType,'scooter'>;
// 动力和碰撞使用同一份整车质量，单位为千克。
export const CAR_MASS: Record<CarType,number> = { sedan:1490, suv:1900, van:2120, taxi:1550, bus:11600, scooter:185 };
export const CAR_SIZE: Record<CarType,[halfLength:number,halfWidth:number,height:number]> = {
  sedan: [2.38,.93,1.48],
  suv: [2.4,.97,1.7],
  taxi: [2.32,.92,1.66],
  bus: [5.3,1.26,3.15],
  van: [2.7,.98,2.1],
  scooter: [.9,.32,1.2],
};
/** 骑行中的避让和近场碰撞都要算入车把与骑手。静置车体和渲染仍使用裸车尺寸。 */
export const TRAFFIC_SIZE: typeof CAR_SIZE = {
  ...CAR_SIZE, scooter: [CAR_SIZE.scooter[0],.42,CAR_SIZE.scooter[2]],
};
export const parkedType = (code: number) => code < 560 ? 'sedan' : code < 920 ? 'suv' : 'van';

/** 车辆局部坐标，+Z 向前，+X 向左。面包车前后轴到模型原点的距离不同。 */
export const CAR_AXLES = { front: 1.42, rear: -1.42, halfTrack: .82 };
export const VAN_AXLES = { front: 1.62, rear: -1.65, halfTrack: .82 };
export const BUS_AXLES = { front: 3.2, rear: -3.3, halfTrack: 1.06 };
export const PARKED_STRIDE = 7; // x, y, z, yaw, 变体, pitch, bank
type Sample = (dx: number, dz: number) => number;

/** 用四个轮胎下的路面拟合支撑平面。sample 接收相对车心的世界坐标偏移。 */
export function wheelPlane(ux: number, uz: number, axles: typeof CAR_AXLES, sample: Sample) {
  const { front, rear, halfTrack } = axles;
  const sx = uz * halfTrack, sz = -ux * halfTrack;
  const fl = sample(ux * front + sx, uz * front + sz), fr = sample(ux * front - sx, uz * front - sz);
  const bl = sample(ux * rear + sx, uz * rear + sz), br = sample(ux * rear - sx, uz * rear - sz);
  const rise = (fl + fr - bl - br) / (2 * (front - rear));
  const cross = (fl + bl - fr - br) / (4 * halfTrack);
  const y = (fl + fr + bl + br) / 4 - rise * (front + rear) / 2;
  // 模型和接触阴影都按 YXZ 旋转，横坡要在已俯仰的局部坐标中计算。
  const pitch = -Math.atan(rise), bank = Math.atan(cross * Math.cos(pitch));
  return { y, pitch, bank };
}

/** 静态车位只在生成街区时计算。折坡上轮胎旋转后的实际落点可能已跨到另一个地形三角形。 */
export function parkedPose(ux: number, uz: number, axles: typeof CAR_AXLES, sample: Sample) {
  const { front, rear, halfTrack } = axles;
  const { pitch, bank } = wheelPlane(ux,uz,axles,sample);
  if (Math.abs(pitch) > .35 || Math.abs(bank) > .35) return null;
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cb = Math.cos(bank), sb = Math.sin(bank);
  // 将每个轮胎底点按 YXZ 旋转，反推该轮刚好触地时车心的高度。
  const support = (x: number, z: number) => {
    const side = x * cb, along = z * cp + x * sb * sp, rise = x * sb * cp - z * sp;
    return sample(ux * along + uz * side, uz * along - ux * side) - rise;
  };
  const fl = support(halfTrack,front), fr = support(-halfTrack,front);
  const bl = support(halfTrack,rear), br = support(-halfTrack,rear);
  const y = Math.min(fl,fr,bl,br);
  // 最低的一轮落地时，其他轮胎最多压入路面 3 cm，超出则不设车位和碰撞盒。
  if (Math.max(fl,fr,bl,br) - y > .03) return null;
  return { y, pitch, bank };
}
