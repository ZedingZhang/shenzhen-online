// 路边障碍物与镜头避障。局部 +Z 为长轴，+X 为横轴，坐标单位是米。
import { CAR_SIZE, PARKED_STRIDE, parkedType } from './vehicleSize';
import { carReach, slotAt, StreetParking, type StreetCar } from './parking';
import { Cells, type City } from './city';
import type { TileOut } from './tilegen';
import { clamp } from '../util/math';

interface Point { x: number; z: number }
interface Entrance extends Point { y: number; yaw: number }
interface Solid extends Point {
  y: number; height: number;
  car?: StreetCar;
  /** hl 为 0 时是半径 hw 的立柱，其余为有方向的矩形。 */
  hl: number; hw: number; ux: number; uz: number;
}

// 新车位要给整个车身留出空间，包括转角处两辆斜停车辆的四个角。
function overlapsCar(a: Solid, b: Solid) {
  if (a.y > b.y+b.height || a.y+a.height < b.y) return false;
  if (!b.hl) return pushBox({x:b.x,z:b.z},b.hw,a.x,a.z,a.ux,a.uz,a.hl,a.hw);
  // 分离轴检测。两个矩形的长、短轴中有一条投影不相交就能停下。
  const dx = a.x-b.x, dz = a.z-b.z;
  const c = Math.abs(a.ux*b.ux+a.uz*b.uz), s = Math.abs(a.ux*b.uz-a.uz*b.ux);
  return Math.abs(dx*a.ux+dz*a.uz) < a.hl+c*b.hl+s*b.hw &&
    Math.abs(dx*a.uz-dz*a.ux) < a.hw+c*b.hw+s*b.hl &&
    Math.abs(dx*b.ux+dz*b.uz) < b.hl+c*a.hl+s*a.hw &&
    Math.abs(dx*b.uz-dz*b.ux) < b.hw+c*a.hw+s*a.hl;
}

function indexCar(cells: Cells<Solid>, car: StreetCar, check?: Set<Solid>) {
  const { x,y,z,yaw,code } = car, [hl,hw,height] = CAR_SIZE[parkedType(code)];
  const ux = Math.sin(yaw), uz = Math.cos(yaw);
  const rx = Math.abs(ux)*hl + Math.abs(uz)*hw, rz = Math.abs(uz)*hl + Math.abs(ux)*hw;
  const box = { x,y,z,ux,uz,hl,hw,height,car };
  if (check) {
    check.clear();
    for (const other of cells.near(x-rx,z-rz,x+rx,z+rz,check)) if (overlapsCar(box,other)) return false;
  }
  cells.add([x-rx,z-rz,x+rx,z+rz],box);
  return true;
}

/** 圆与有方向矩形的最小分离位移。外角为圆角，沿车尾擦过不会撞上虚空。 */
export function pushBox(p: Point, r: number, x: number, z: number, ux: number, uz: number, hl: number, hw: number) {
  const dx = p.x - x, dz = p.z - z, f = dx * ux + dz * uz, l = dx * uz - dz * ux;
  if (Math.abs(f) >= hl + r || Math.abs(l) >= hw + r) return false;
  let a = f - clamp(f, -hl, hl), b = l - clamp(l, -hw, hw);
  const d2 = a * a + b * b;
  if (d2 >= r * r) return false;
  if (d2 > 1e-14) {
    const k = r / Math.sqrt(d2) - 1;
    a *= k; b *= k;
  } else if (hl - Math.abs(f) < hw - Math.abs(l)) {
    a = (f >= 0 ? hl + r : -hl - r) - f;
  } else {
    b = (l >= 0 ? hw + r : -hw - r) - l;
  }
  p.x += ux * a + uz * b;
  p.z += uz * a - ux * b;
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
  park(p: Point & { y: number }, yaw: number, hl: number, hw: number, height: number) {
    const box: Solid = { x:p.x, y:p.y, z:p.z, ux:Math.sin(yaw), uz:Math.cos(yaw), hl,hw,height };
    this.parked.add(box);
    return () => this.parked.delete(box);
  }

  /** 跨瓦片边缘时也检查对角格。地铁入口及立柱最多探出原瓦片约 5 米。 */
  private query(x0: number, z0: number, x1: number, z1: number) {
    const c = this.city, [ox, oz] = c.bounds, tile = c.tile;
    const i0 = Math.max(0, Math.floor((x0 - 5 - ox) / tile)), j0 = Math.max(0, Math.floor((z0 - 5 - oz) / tile));
    const i1 = Math.min(c.nx - 1, Math.floor((x1 + 5 - ox) / tile)), j1 = Math.min(c.nz - 1, Math.floor((z1 + 5 - oz) / tile));
    this.hits.clear();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.m.get(j * c.nx + i)?.near(x0, z0, x1, z1, this.hits);
    // 只在换车或读档时重建挪过的车位，车流与路人每帧仍只查询相邻网格。
    if (this.parking.current) {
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
      if (!car) continue;
      const d = carReach(p,car,car.yaw,parkedType(car.code));
      if (d >= range || this.city.ray(p.x,p.y+1,p.z,car.x,car.y+1,car.z) < 1) continue;
      range = d;
      nearest = car;
    }
    return nearest && { car:nearest, distance:range };
  }
  push(p: Point, y: number, r: number) {
    let hit = false;
    for (const s of this.query(p.x - r, p.z - r, p.x + r, p.z + r)) {
      if (y > s.y + s.height || y + 1.5 < s.y) continue;
      if (s.hl) {
        if (pushBox(p, r, s.x, s.z, s.ux, s.uz, s.hl, s.hw)) hit = true;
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
  ray(x: number, y: number, z: number, dx: number, dy: number, dz: number, radius = .14) {
    let best = 1;
    for (const s of this.query(Math.min(x, x + dx) - radius, Math.min(z, z + dz) - radius, Math.max(x, x + dx) + radius, Math.max(z, z + dz) + radius)) {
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
