// 路边障碍物与镜头避障。局部 +Z 为长轴，+X 为横轴，坐标单位是米。
import type { Damage } from './damage';
import { carOutline, outlineRay } from './carOutline';
import { CAR_SIZE, PARKED_STRIDE, parkedType, type CarType } from './vehicleSize';
import { carReach, slotAt, StreetParking, type StreetCar } from './parking';
import { Cells, type City } from './city';
import type { TileOut } from './tilegen';
import { boxContact, circleContact, Contact, pushBody, type Box } from './collision';
export { pushBox } from './collision';

interface Point { x: number; z: number }
interface Entrance extends Point { y: number; yaw: number }
/** hl 为 0 时是半径 hw 的立柱，其余为有方向的车身或矩形障碍。 */
interface Solid extends Box {
  y: number; height: number;
  car?: StreetCar;
  owner?: { type: CarType; damage?: Damage };
}

// 新车位要给整个车身留出空间，包括转角处两辆斜停车辆的四个角。
function overlapsCar(a: Solid, b: Solid) {
  if (a.y > b.y+b.height || a.y+a.height < b.y) return false;
  if (!b.hl) return pushBody({x:b.x,z:b.z},b.hw,a);
  return boxContact(a,b);
}

function indexCar(cells: Cells<Solid>, car: StreetCar, check?: Set<Solid>) {
  const { x,y,z,yaw,code } = car, [hl,hw,height] = CAR_SIZE[parkedType(code)];
  const ux = Math.sin(yaw), uz = Math.cos(yaw);
  const rx = Math.abs(ux)*hl + Math.abs(uz)*hw, rz = Math.abs(uz)*hl + Math.abs(ux)*hw;
  const box = { x,y,z,ux,uz,hl,hw,height,car,damage:car.damage };
  if (check) {
    check.clear();
    for (const other of cells.near(x-rx,z-rz,x+rx,z+rz,check)) if (overlapsCar(box,other)) return false;
  }
  cells.add([x-rx,z-rz,x+rx,z+rz],box);
  return true;
}

export class Solids {
  private m = new Map<number, Cells<Solid>>();
  private hits = new Set<Solid>();
  private parked = new Set<Solid>();
  private relocated = new Cells<Solid>(6);
  private parkingVersion = -1;
  private entrances = new Map<number, Entrance[]>();
  private shops: (Entrance & { halfWidth:number; halfDepth:number })[] = [];
  addShop(shop: Entrance & { halfWidth:number; halfDepth:number }) { this.shops.push(shop); }
  private supports: (Point & { y: number })[] = [];
  constructor(private city: City, readonly parking = new StreetParking()) {}
  addSupports(points: (Point & { y: number })[]) { this.supports.push(...points); }

  // 高架模型按区域常驻，墙体也只建立一次。拆短长墙，限制索引范围和坡道上的高度误差。
  private barriers = new Cells<Solid>(12);
  /** 车流在同一组近邻护栏上试算不同转弯半径。返回的集合仅供本次转向计算复用。 */
  barriersNear(x: number, z: number, radius: number) {
    this.hits.clear();
    return this.barriers.near(x-radius,z-radius,x+radius,z+radius,this.hits);
  }

  addBarriers(lines: Float32Array) {
    for (let i=0; i<lines.length; i+=8) {
      const ax=lines[i], ay=lines[i+1], az=lines[i+2];
      const dx=lines[i+3]-ax, dy=lines[i+4]-ay, dz=lines[i+5]-az;
      const hw=lines[i+6], height=lines[i+7], length=Math.hypot(dx,dz);
      if (length<.01) continue;
      const n=Math.ceil(Math.max(length/24,Math.abs(dy)/.4));
      const ux=dx/length, uz=dz/length, hl=length/(2*n);
      const rx=Math.abs(ux)*hl+Math.abs(uz)*hw, rz=Math.abs(uz)*hl+Math.abs(ux)*hw;
      for (let j=0;j<n;j++) {
        const t=(j+.5)/n, x=ax+dx*t, y=ay+dy*t, z=az+dz*t;
        this.barriers.add([x-rx,z-rz,x+rx,z+rz],{x,y,z,height,hw,hl,ux,uz});
      }
    }
  }

  addEntrance(m: Entrance) {
    const t = this.city.tileOf(m.x,m.z);
    if (t < 0) return;
    const entries = this.entrances.get(t);
    if (entries) entries.push(m);
    else this.entrances.set(t,[m]);
  }

  add(o: TileOut, ox: number, oz: number) {
    const cells = new Cells<Solid>(6);
    const put = (x: number, y: number, z: number, height: number, hw: number, hl = 0, yaw = 0) => {
      const ux = Math.sin(yaw), uz = Math.cos(yaw);
      const rx = hl ? Math.abs(ux) * hl + Math.abs(uz) * hw : hw;
      const rz = hl ? Math.abs(uz) * hl + Math.abs(ux) * hw : hw;
      cells.add([x - rx, z - rz, x + rx, z + rz], { x, y, z, height, hw, hl, ux, uz });
    };
    // 固定地标的支座随所在瓦片装卸，不增加远处碰撞查询的负担。
    for (const p of this.supports) {
      if (p.x >= ox && p.x < ox + this.city.tile && p.z >= oz && p.z < oz + this.city.tile) {
        put(p.x,p.y,p.z,3.6,2.5);
      }
    }
    for (const s of this.shops) if (this.city.tileOf(s.x,s.z) === o.t) {
      put(s.x,s.y,s.z,3.5,s.halfWidth,s.halfDepth,s.yaw);
      // 低檐只挡镜头，柜台前保留通行空间。
      put(s.x + 1.73*Math.sin(s.yaw),s.y+2.39,s.z + 1.73*Math.cos(s.yaw),.38,s.halfWidth,.58,s.yaw);
    }
    // 和地铁入口共用位置与朝向，中央通道保持开放，扶手不挡住越过它的镜头。
    for (const { x,y,z,yaw } of this.entrances.get(o.t) ?? []) {
      const ux = Math.sin(yaw), uz = Math.cos(yaw);
      const part = (side: number, f: number, height: number, w: number, l: number, up = 0) =>
        put(x + uz*side + ux*f, y+up, z - ux*side + uz*f, height, w, l, yaw);
      for (const s of [-1,1]) {
        part(2.3*s,0,3.05,.12,3.45);
        part(.72*s,.99,.88,.04,2.11);
      }
      part(0,-3.29,3,2.28,.11);
      part(3.33,3.38,4.96,.16,.16);
      part(0,0,.2,2.49,3.69,2.81);
    }
    const posts = o.posts;
    if (posts) for (let i=0; i<posts.length; i+=4)
      put(ox+posts[i],posts[i+1],oz+posts[i+2],posts[i+3],.22);
    const t = o.trees;
    for (let i = 0; i < t.length; i += 6) {
      const kind = t[i + 5];
      if (kind < 4) put(t[i] + ox, t[i + 1], t[i + 2] + oz, 4.5 * t[i + 3], [.22, .45, .245, .17][kind] * t[i + 3]);
    }
    for (const k of ['lamp', 'light', 'bin', 'bench', 'stop'] as const) {
      const a = o.props[k];
      for (let i = 0; i < a.length; i += 5) {
        const x = a[i] + ox, y = a[i + 1], z = a[i + 2] + oz, yaw = a[i + 3], type = a[i + 4];
        if (k === 'bench' || k === 'bin') {
          put(x, y, z, .96, k === 'bench' ? .85 : .46, .23, yaw);
        } else if (k === 'stop') {
          const ux = Math.sin(yaw), uz = Math.cos(yaw);
          put(x - ux*.5, y, z - uz*.5, 2.6, 2.66, .1, yaw);
          put(x - uz*.6 + ux*.05, y, z + ux*.6 + uz*.05, .52, 1.8, .18, yaw);
          put(x + ux*.1, y+2.32, z + uz*.1, .33, 2.8, .89, yaw);
        } else {
          put(x, y, z, k === 'light' ? 6.2 : type === 1 ? 3.6 : 9.2, .14);
        }
      }
    }
    // 只与本地固定街景和已接受的原车位做比较。换车、离开街区再回来都不会重新刷出重叠的车。
    const a = o.props.parked;
    let n = 0;
    for (let i = 0; i < a.length; i += PARKED_STRIDE) {
      const x = a[i]+ox, z = a[i+2]+oz;
      const car = { slot:slotAt(x,z), x,y:a[i+1],z, yaw:a[i+3],code:a[i+4],pitch:a[i+5],bank:a[i+6] };
      if (!indexCar(cells,car,this.hits)) continue;
      if (i !== n) a.copyWithin(n,i,i+PARKED_STRIDE);
      n += PARKED_STRIDE;
    }
    if (n !== a.length) o.props.parked = a.subarray(0,n);
    this.m.set(o.t, cells);
  }
  remove(t: number) { this.m.delete(t); }

  /** 玩家停放的车随存档和租约移动，独立于地块的装卸。返回的清理函数在上车或还车时调用。 */
  park(p: Point & { y: number }, yaw: number, hl: number, hw: number, height: number, owner?: Solid['owner']) {
    const box: Solid = {
      x:p.x, y:p.y, z:p.z, ux:Math.sin(yaw), uz:Math.cos(yaw), hl,hw,height,owner,
      // 下车后仍可能被其他车辆撞到，碰撞格不能持有旧的车损快照。
      get damage() { return owner?.damage; },
    };
    this.parked.add(box);
    return () => this.parked.delete(box);
  }

  /** 跨瓦片边缘时也检查对角格。地铁入口及立柱最多探出原瓦片约 5 米。 */
  private query(x0: number, z0: number, x1: number, z1: number) {
    const c = this.city, [ox, oz] = c.bounds, tile = c.tile;
    const i0 = Math.max(0, Math.floor((x0 - 5 - ox) / tile)), j0 = Math.max(0, Math.floor((z0 - 5 - oz) / tile));
    const i1 = Math.min(c.nx - 1, Math.floor((x1 + 5 - ox) / tile)), j1 = Math.min(c.nz - 1, Math.floor((z1 + 5 - oz) / tile));
    this.hits.clear();
    this.barriers.near(x0,z0,x1,z1,this.hits);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.m.get(j * c.nx + i)?.near(x0, z0, x1, z1, this.hits);
    // 只在车位变化时重建挪过的车位，车流与路人每帧仍只查询相邻网格。
    if (this.parking.changed) {
      for (const s of this.hits) if (s.car && this.parking.vacant(s.car.slot)) this.hits.delete(s);
      if (this.parkingVersion !== this.parking.version) {
        this.relocated = new Cells<Solid>(6);
        for (const car of this.parking.parked) indexCar(this.relocated,car);
        this.parkingVersion = this.parking.version;
      }
      this.relocated.near(x0,z0,x1,z1,this.hits);
    }
    for (const s of this.parked) {
      const pad = s.hl + s.hw;
      if (s.x >= x0-pad && s.x <= x1+pad && s.z >= z0-pad && s.z <= z1+pad) this.hits.add(s);
    }
    return this.hits;
  }
  streetCarNear(p: Point & { y:number }, range: number) {
    let nearest: StreetCar | null = null;
    for (const { car } of this.query(p.x-range,p.z-range,p.x+range,p.z+range)) {
      if (!car || this.parking.sliding.has(car)) continue;
      const d = carReach(p,car,car.yaw,parkedType(car.code));
      if (d >= range || this.city.ray(p.x,p.y+1,p.z,car.x,car.y+1,car.z) < 1) continue;
      range = d;
      nearest = car;
    }
    return nearest && { car:nearest, distance:range };
  }
  private candidate = new Contact();
  /** 车身与整块路边障碍接触。一次只返回最深的一处，接触法线不会和相邻墙面混在一起。 */
  vehicleContact(a: Box & { y:number; height:number; lift?:number }, hit: Contact) {
    const rx = Math.abs(a.ux)*a.hl+Math.abs(a.uz)*a.hw;
    const rz = Math.abs(a.uz)*a.hl+Math.abs(a.ux)*a.hw;
    hit.depth = 0;
    let obstacle: Solid | undefined;
    const q = this.candidate;
    for (const b of this.query(a.x-rx,a.z-rz,a.x+rx,a.z+rz)) {
      const base = a.y+(a.lift ?? 0);
      if (base > b.y+b.height || base+a.height < b.y || (b.car && this.parking.sliding.has(b.car))) continue;
      if (b.hl ? boxContact(a,b,q) : circleContact(a,b.x,b.z,b.hw,q)) {
        if (q.depth > hit.depth) { Object.assign(hit,q); obstacle = b; }
      }
    }
    return obstacle;
  }
  push(p: Point, y: number, r: number, overCar?: (s: Solid) => boolean) {
    let hit = false;
    for (const s of this.query(p.x - r, p.z - r, p.x + r, p.z + r)) {
      // 受撞腾空的人能从车顶经过。滑动的车已在车辆求解器内，不能再按原车位推人。
      if (overCar && (s.car || this.parked.has(s)) &&
          ((s.car && this.parking.sliding.has(s.car)) || overCar(s))) continue;
      if (y > s.y + s.height || y + 1.5 < s.y) continue;
      if (s.hl) {
        if (pushBody(p,r,s)) hit = true;
        continue;
      }
      const dx = p.x - s.x, dz = p.z - s.z, d2 = dx * dx + dz * dz, R = r + s.hw;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2);
      p.x = s.x + (d > 1e-6 ? dx / d : 1) * R;
      p.z = s.z + (d > 1e-6 ? dz / d : 0) * R;
      hit = true;
    }
    return hit;
  }
  /** 在同一层找到安全落点。读档时车辆仍停在保存位置，先试最近一侧，再检查周围空位。 */
  arrival(x: number, z: number, yaw: number, level?: number) {
    const C = this.city, y = C.spawnHeight(x,z,level);
    const clear = (a: number, b: number) => {
      const q = { x:a, z:b };
      for (let i=0; i<4; i++) {
        const wall = C.resolve(q,y,.35);
        if (!this.push(q,y,.35) && !wall) break;
      }
      if (Math.abs(C.heightAt(q.x,q.z,y)-y) > .9 || (C.wet(q.x,q.z) && !C.deckAt(q.x,q.z,y))) return null;
      if (C.resolve(q,y,.31) || this.push(q,y,.31)) return null;
      return q;
    };
    let spot = clear(x,z);
    for (let i=0; !spot && i<16; i++) {
      const a = yaw + Math.PI * (i%8) / 4, d = i < 8 ? 1.65 : 3.1;
      spot = clear(x+Math.cos(a)*d,z-Math.sin(a)*d);
    }
    const p = spot ?? { x,z };
    return { ...p, y:C.heightAt(p.x,p.z,y) };
  }

  /** 镜头到焦点的线段与树干和街景的第一次相交，保留近平面宽度。 */
  ray(x: number, y: number, z: number, dx: number, dy: number, dz: number, radius = .14, moving?: readonly Solid[]) {
    let best = 1;
    const hits = this.query(Math.min(x,x+dx)-radius,Math.min(z,z+dz)-radius,Math.max(x,x+dx)+radius,Math.max(z,z+dz)+radius);
    if (moving) for (const car of moving) hits.add(car);
    for (const s of hits) {
      let lo = 0, hi = best;
      const slab = (p: number, v: number, half: number) => {
        if (Math.abs(v) < 1e-9) return Math.abs(p) <= half;
        const a = (-half - p) / v, b = (half - p) / v;
        lo = Math.max(lo, Math.min(a, b));
        hi = Math.min(hi, Math.max(a, b));
        return lo <= hi;
      };
      if (!slab(y - s.y - s.height / 2, dy, s.height / 2 + radius)) continue;
      const a = x - s.x, b = z - s.z;
      if (s.hl) {
        if (!slab(a * s.ux + b * s.uz, dx * s.ux + dz * s.uz, s.hl + radius)) continue;
        if (!slab(a * s.uz - b * s.ux, dx * s.uz - dz * s.ux, s.hw + radius)) continue;
        if (s.damage) lo = outlineRay(carOutline(s.damage,s.hl,s.hw),
          a*s.uz-b*s.ux,a*s.ux+b*s.uz,dx*s.uz-dz*s.ux,dx*s.ux+dz*s.uz,radius,lo,hi);
      } else {
        const m = dx * dx + dz * dz, k = a * dx + b * dz;
        const dist = a * a + b * b - (s.hw + radius) ** 2, disc = k * k - m * dist;
        if (m < 1e-9) {
          if (dist <= 0 && lo > 0 && lo <= hi) best = lo;
          continue;
        }
        if (disc < 0) continue;
        const q = Math.sqrt(disc);
        lo = Math.max(lo, (-k - q) / m);
        hi = Math.min(hi, (-k + q) / m);
      }
      if (lo > 0 && lo <= hi) best = lo;
    }
    return best;
  }
}
