import type { Damage } from './damage';
import { carOutline, outlineDistance } from './carOutline';
import { CAR_SIZE, type CarType } from './vehicleSize';

export interface StreetCar {
  slot: number; code: number;
  /** 只受撞击挪过位置，不占用「上次开的车」。 */
  displaced?: true;
  damage?: Damage;
  x: number; y: number; z: number; yaw: number; pitch: number; bank: number;
}

// 用原车位的厘米坐标作键。瓦片的装卸顺序、数组下标和车开到哪儿都不会改变它。
export const slotAt = (x: number, z: number) => Math.round(x*100) * 1e7 + Math.round(z*100);

/** 同一份车位变更供场景批次、碰撞和存档使用。最近一辆由 Ride 接管，其他车仍走批量绘制。 */
export class StreetParking {
  private moved = new Map<number, StreetCar>();
  readonly sliding = new Set<StreetCar>();
  current?: StreetCar;
  version = 0;
  get changed() { return !!this.current || this.moved.size > 0; }
  get parked() { return this.moved.values(); }
  vacant(slot: number) { return slot === this.current?.slot || this.moved.has(slot); }
  damage(car: StreetCar, damage: Damage) {
    this.moved.set(car.slot,{...car,damage,displaced:true});
    this.version++;
  }
  displace(car: StreetCar) {
    // 原碰撞格还持有 car。复制后只移动副本，原车位按 slot 保持空缺。
    const copy: StreetCar = { ...car, displaced:true };
    this.moved.set(car.slot,copy);
    this.sliding.add(copy);
    this.version++;
    return copy;
  }
  select(car: StreetCar) {
    if (this.current) this.moved.set(this.current.slot, this.current);
    this.moved.delete(car.slot);
    // 查询结果仍由原瓦片的碰撞格持有，存档更新车身坐标时不能改动它。
    this.current = { ...car };
    delete this.current.displaced;
    this.version++;
  }
  restore(cars: StreetCar[] = []) {
    this.moved.clear();
    this.sliding.clear();
    for (const car of cars) this.moved.set(car.slot,car);
    const last = cars.at(-1);
    this.current = last?.displaced ? undefined : last;
    if (this.current) this.moved.delete(this.current.slot);
    this.version++;
  }
  snapshot() {
    if (!this.changed) return;
    const cars = [...this.parked];
    if (this.current) cars.push(this.current);
    return cars;
  }
}

/** 到车身边缘的距离。两车并排时优先选最近一辆，桥上桥下分开判断。 */
export function carReach(p: { x:number; y:number; z:number }, q: { x:number; y:number; z:number; damage?:Damage },
    yaw: number, type: CarType, damage = q.damage) {
  const [hl,hw] = CAR_SIZE[type], dx = p.x-q.x, dz = p.z-q.z;
  if (Math.abs(p.y-q.y) > 1.05) return Infinity;
  const ux = Math.sin(yaw), uz = Math.cos(yaw);
  const f = dx*ux+dz*uz, l = dx*uz-dz*ux;
  if (damage) return Math.max(0,outlineDistance(carOutline(damage,hl,hw),l,f));
  return Math.hypot(Math.max(0,Math.abs(f)-hl),Math.max(0,Math.abs(l)-hw));
}
