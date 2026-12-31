// 水平面接触。局部 +Z 向前，+X 向左，法线始终从第二个物体指向第一个。
import { clamp } from '../util/math';
import { carOutline, outlineContact, pushOutline } from './carOutline';
import type { Damage } from './damage';

interface Point { x: number; z: number }
export interface Box extends Point { ux: number; uz: number; hl: number; hw: number; damage?: Damage }
export class Contact {
  x = 0; z = 0; nx = 0; nz = 0; depth = 0;
}

/** 圆先与完整包围盒粗测，受损车辆再按凹面计算所需分离位移。 */
export function pushBox(p: Point, r: number, x: number, z: number, ux: number, uz: number, hl: number, hw: number, damage?: Damage) {
  const dx = p.x - x, dz = p.z - z, f = dx * ux + dz * uz, l = dx * uz - dz * ux;
  if (Math.abs(f) >= hl + r || Math.abs(l) >= hw + r) return false;
  if (damage) return pushOutline(p,r,carOutline(damage,hl,hw),l,f,ux,uz);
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

export function pushBody(p: Point, r: number, a: Box) {
  return pushBox(p,r,a.x,a.z,a.ux,a.uz,a.hl,a.hw,a.damage);
}

export function circleContact(a: Box, x: number, z: number, r: number, hit: Contact) {
  hit.x = x; hit.z = z;
  if (!pushBody(hit,r,a)) return false;
  const dx = x-hit.x, dz = z-hit.z;
  hit.depth = Math.hypot(dx,dz);
  if (hit.depth < 1e-8) return false;
  hit.nx = dx/hit.depth; hit.nz = dz/hit.depth;
  hit.x += hit.nx*r; hit.z += hit.nz*r;
  return true;
}

// 沿切线裁剪两条接触边。正面平撞取重合部分的中点，斜撞取迎向对方的角。
function edgeCenter(a: Box, nx: number, nz: number) {
  const forward = a.ux*nx+a.uz*nz, side = a.uz*nx-a.ux*nz;
  return (Math.abs(side) < .02 ? 0 : Math.sign(side)*a.hw*forward)
    - (Math.abs(forward) < .02 ? 0 : Math.sign(forward)*a.hl*side);
}

/** 高速交会时，帧首和帧尾都可能分开，四条分离轴同时重叠的那段时间才是真正的碰撞。
 * 车身按本步的朝向平移，vx、vz 为相对位移，时间范围为 0 到 1。 */
export function sweptBoxes(a: Box, b: Box, vx: number, vz: number) {
  const x=a.x-b.x, z=a.z-b.z;
  const c=Math.abs(a.ux*b.ux+a.uz*b.uz), s=Math.abs(a.ux*b.uz-a.uz*b.ux);
  let enter=0, leave=1;
  function overlap(d:number,v:number,r:number) {
    if (Math.abs(v)<1e-9) return Math.abs(d)<r;
    const middle=-d/v, half=r/Math.abs(v);
    enter=Math.max(enter,middle-half);
    leave=Math.min(leave,middle+half);
    return enter<leave;
  }
  return overlap(x*a.ux+z*a.uz,vx*a.ux+vz*a.uz,a.hl+c*b.hl+s*b.hw) &&
    overlap(x*a.uz-z*a.ux,vx*a.uz-vz*a.ux,a.hw+c*b.hw+s*b.hl) &&
    overlap(x*b.ux+z*b.uz,vx*b.ux+vz*b.uz,b.hl+c*a.hl+s*a.hw) &&
    overlap(x*b.uz-z*b.ux,vx*b.uz-vz*b.ux,b.hw+c*a.hw+s*a.hl);
}

/** 四条分离轴中选最小分离向量。仅检查停车位时不必计算接触点。 */
export function boxContact(a: Box, b: Box, hit?: Contact) {
  const dx = a.x-b.x, dz = a.z-b.z;
  const c = Math.abs(a.ux*b.ux+a.uz*b.uz), s = Math.abs(a.ux*b.uz-a.uz*b.ux);
  const af = a.hl+c*b.hl+s*b.hw-Math.abs(dx*a.ux+dz*a.uz);
  const al = a.hw+c*b.hw+s*b.hl-Math.abs(dx*a.uz-dz*a.ux);
  const bf = b.hl+c*a.hl+s*a.hw-Math.abs(dx*b.ux+dz*b.uz);
  const bl = b.hw+c*a.hw+s*a.hl-Math.abs(dx*b.uz-dz*b.ux);
  const depth = Math.min(af,al,bf,bl);
  if (depth <= 0) return false;
  if (a.damage || b.damage) return outlineContact(a,b,hit);
  if (!hit) return true;
  // a 是参考面时，接触点是 b 轮廓向 a 的投影；反过来同理。
  const first = depth === af || depth === al;
  const ref = first ? a : b, other = first ? b : a;
  const front = first ? depth === af : depth === bf;
  let nx = front ? ref.ux : ref.uz, nz = front ? ref.uz : -ref.ux;
  const rx = other.x-ref.x, rz = other.z-ref.z;
  if (rx*nx+rz*nz < 0) { nx = -nx; nz = -nz; }
  const half = front ? ref.hw : ref.hl;
  const extent = (front ? ref.hl : ref.hw)-depth*.5;
  const offset = rx*nz-rz*nx;
  const span = front ? c*other.hw+s*other.hl : c*other.hl+s*other.hw;
  const side = Math.min(c,s) < .02
    ? (Math.max(-half,offset-span)+Math.min(half,offset+span))*.5
    : clamp(offset-edgeCenter(other,nx,nz),-half,half);
  hit.depth = depth;
  hit.nx = first ? -nx : nx; hit.nz = first ? -nz : nz;
  hit.x = ref.x + nx*extent + nz*side;
  hit.z = ref.z + nz*extent - nx*side;
  return true;
}
