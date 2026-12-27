// 长车的车尾在转弯时也会向外扫。按车辆当前航向试走一小段圆弧，
// 只调整转向指令，实际车身仍由车流和玩家共用的物理解算器推进。
import { clamp } from '../util/math';
import { boxContact, type Box } from './collision';
import type { Solids } from './solids';
import type { Car } from './traffic';
import { CAR_SIZE, type CarType } from './vehicleSize';

export const longVehicle = (type: CarType) => type==='bus' || type==='van';

export class TurnSweep {
  private box: Box = { x:0,z:0,ux:0,uz:1,hl:0,hw:0 };
  private walls: Box[] = [];

  /** 返回每米行程的偏航量。先保留侧向余量，转角很窄时再按完整实际尺寸复查。 */
  steer(solids: Solids | undefined, car: Car, ux: number, uz: number, wish: number, roadY: number, dt: number) {
    const [hl,hw,height] = CAR_SIZE[car.type], limit = car.type==='bus' ? .2 : .26;
    // 正常行驶限制横向加速度。只有真实车身将碰墙时才允许用满转向角。
    const normal = Math.min(limit,4/Math.max(1,car.v*car.v));
    const target = clamp(wish,-normal,normal);
    if (!solids) return target;
    // 车头本身已经超前半个车长，试算过远会让车头越过下一个转角去躲另一条路的墙。
    const reach = 4.2, walls = this.walls;
    walls.length = 0;
    const y = Number.isFinite(roadY) ? roadY : car.y;
    for (const b of solids.barriersNear(car.x,car.z,reach+hl+hw)) {
      if (b.y+b.height>=Math.min(y,car.y) && b.y<=Math.max(y,car.y)+height) walls.push(b);
    }
    if (!walls.length) return target;

    const a = this.box, step = Math.max(0,car.v)*dt;
    const clear = (k: number) => {
      // 物理步会先转动车身再推进车心。先检查这一瞬的甩尾，防止漏过紧贴车尾的墙角。
      for (let i=0;i<=8;i++) {
        const s = reach*i/8, angle = k*(i ? s : step), cos = Math.cos(angle), sin = Math.sin(angle);
        const f = i && k ? sin/k : s, l = i && k ? (1-cos)/k : 0;
        a.ux = ux*cos+uz*sin;
        a.uz = uz*cos-ux*sin;
        a.x = car.x+ux*f+uz*l;
        a.z = car.z+uz*f-ux*l;
        for (const b of walls) if (boxContact(a,b)) return i-1;
      }
      return 8;
    };
    let best = target, longest = -2;
    for (let pass=0;pass<2;pass++) {
      const margin = pass ? 0 : .14, bound = pass ? limit : normal;
      a.hl = hl+margin; a.hw = hw+margin;
      // 从原转向往两边交替搜索，优先选最接近原路线且能通过的弧线。
      for (let i=0;i<=48;i++) {
        const k = target+(i%2 ? 1 : -1)*Math.ceil(i/2)*limit/12;
        if (Math.abs(k)>bound) continue;
        const n = clear(k);
        if (n===8) return k;
        if (n>longest) { best=k; longest=n; }
      }
    }
    return best;
  }
}
