// 车头和车尾在转弯时都会扫过相邻车道。按车辆当前航向试走一小段圆弧，
// 只调整转向指令，实际车身仍由车流和玩家共用的物理解算器推进。
import { clamp } from '../util/math';
import { boxContact, circleContact, Contact, type Box } from './collision';
import type { Solids } from './solids';
import { type City, type Building, Style } from './city';
import type { Car } from './traffic';
import { TRAFFIC_SIZE, type CarType } from './vehicleSize';

export const longVehicle = (type: CarType) => type==='bus' || type==='van';

export class TurnSweep {
  private box: Box = { x:0,z:0,ux:0,uz:1,hl:0,hw:0 };
  private walls: Box[] = [];
  private buildings: Building[] = [];
  private edges: Box[] = [];
  constructor(private city: City) {}

  /** 楼角和路边护栏都可能碰到车尾。只保留预测范围内的墙边，按高度排除架空层和雨棚。 */
  private facades(car: Car, r: number, h: number) {
    const x0=car.x-r, x1=car.x+r, z0=car.z-r, z1=car.z+r;
    let count=0;
    for (const b of this.city.buildingsIn(x0,z0,x1,z1,this.buildings)) {
      if (b.style===Style.Canopy || b.box[0]>x1 || b.box[2]<x0 || b.box[1]>z1 || b.box[3]<z0 ||
          car.y>b.base+b.h-.3 || car.y+h<b.base+b.min) continue;
      for (const p of b.rings) for (let i=0,j=p.length-2;i<p.length;j=i,i+=2) {
        const x=p[j],z=p[j+1],u=p[i],v=p[i+1];
        if (Math.max(x,u)<x0 || Math.min(x,u)>x1 || Math.max(z,v)<z0 || Math.min(z,v)>z1) continue;
        const length=Math.hypot(u-x,v-z);
        if (length<1e-6) continue;
        const edge=this.edges[count++] ??= {x:0,z:0,ux:0,uz:0,hl:0,hw:0};
        edge.x=(x+u)/2; edge.z=(z+v)/2;
        edge.ux=(u-x)/length; edge.uz=(v-z)/length; edge.hl=length/2;
        this.walls.push(edge);
      }
    }
  }
  private hit = new Contact();
  clearance = Infinity;

  /** 返回每米行程的偏航量。先保留侧向余量，转角很窄时再按完整实际尺寸复查。 */
  steer(solids: Solids | undefined, car: Car, ux: number, uz: number, wish: number, roadY: number, dt: number) {
    const [hl,hw,height] = TRAFFIC_SIZE[car.type], sc = car.type==='scooter';
    const limit = car.type==='bus' ? .2 : sc ? .61 : car.type==='van' ? .26 : .31;
    // 正常行驶限制横向加速度。只有真实车身将碰墙时才允许用满转向角。
    const normal = Math.min(limit,4/Math.max(1,car.v*car.v));
    const target = clamp(wish,-normal,normal);
    this.clearance=Infinity;
    if (!solids) return target;
    // 车头本身已经超前半个车长，试算过远会让车头越过下一个转角去躲另一条路的墙。
    const reach = sc ? 2.3 : hl>2.5 ? 4.2 : 3.9, walls = this.walls;
    walls.length = 0;
    const y = Number.isFinite(roadY) ? clamp(roadY,car.y-.7,car.y+.7) : car.y;
    for (const b of solids.obstaclesNear(car.x,car.z,reach+hl+hw)) {
      if (b.y+b.height<Math.min(y,car.y) || b.y>Math.max(y,car.y)+height) continue;
      if (b.car && solids.parking.sliding.has(b.car)) continue;
      const dx=b.x-car.x, dz=b.z-car.z, pad=b.hl+b.hw;
      if (dx*dx+dz*dz>(reach+hl+hw+pad)**2 || dx*ux+dz*uz < -hl-hw-pad) continue;
      walls.push(b);
    }
    this.facades(car,reach+hl+hw,height);
    if (!walls.length) return target;

    const a = this.box, step = Math.max(0,car.v)*dt;
    const clear = (k: number, length: number) => {
      // 物理步会先转动车身再推进车心。先检查这一瞬的甩尾，防止漏过紧贴车尾的墙角。
      for (let i=0;i<=8;i++) {
        const s = reach*i/8, angle = k*(i ? s : step), cos = Math.cos(angle), sin = Math.sin(angle);
        const f = i && k ? sin/k : s, l = i && k ? (1-cos)/k : 0;
        a.ux = ux*cos+uz*sin;
        a.uz = uz*cos-ux*sin;
        a.x = car.x+ux*f+uz*l;
        a.z = car.z+uz*f-ux*l;
        // 本帧沿新朝向平移，将车头到达的位置并入车长，避免漏掉细立柱。
        const extra=i ? 0 : step/2;
        a.hl=length+extra;
        a.x+=a.ux*extra; a.z+=a.uz*extra;
        for (const b of walls) if (b.hl ? boxContact(a,b) : circleContact(a,b.x,b.z,b.hw,this.hit)) return i-1;
      }
      return 8;
    };
    let best = target, longest = -2;
    for (let pass=0;pass<2;pass++) {
      const margin = pass ? .015 : .14, bound = pass ? limit : normal;
      a.hw = hw+margin;
      // 从原转向往两边交替搜索，优先选最接近原路线且能通过的弧线。
      for (let i=0;i<=48;i++) {
        const k = target+(i%2 ? 1 : -1)*Math.ceil(i/2)*limit/12;
        if (Math.abs(k)>bound) continue;
        const n = clear(k,hl+margin);
        if (n===8) return k;
        if (n>longest) { best=k; longest=n; }
      }
    }
    this.clearance=Math.max(0,longest*reach/8);
    return best;
  }
}
