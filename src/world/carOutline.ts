// 保险杠高度上的车身水平截面。局部 X 为车左、Z 为车头，顶点按逆时针排列。
// 保留凹面，细柱可以伸进凹痕，宽墙则会先被凹痕两侧挡住。
import { clamp, smooth } from '../util/math';
import { CRUSH, panelInset, type Damage } from './damage';
import type { Box, Contact } from './collision';

const cache = new WeakMap<Damage, {hl:number; hw:number; points:number[]}>();

/** 车损按不可变记录替换。只在损伤改变时重采样，转弯、停车和解穿透复用车身局部坐标。 */
export function carOutline(d: Damage, hl: number, hw: number) {
  const saved = cache.get(d);
  if (saved && saved.hl===hl && saved.hw===hw) return saved.points;
  const points: number[] = [];
  const add = (x:number,z:number) => {
    const end = panelInset(d,z>0 ? 0 : 1,x,hw)*(1-smooth(CRUSH.edge,CRUSH.endBand,hl-Math.abs(z)));
    const side = panelInset(d,x>0 ? 2 : 3,z,hl)*(1-smooth(CRUSH.edge,CRUSH.sideBand,hw-Math.abs(x)));
    x -= Math.sign(x)*side; z -= Math.sign(z)*end;
    // 侧面较长时，凹痕范围外的直线不必逐段参与碰撞。
    const n = points.length;
    if (n>=4 && ((points[n-2]===x && points[n-4]===x) || (points[n-1]===z && points[n-3]===z))) {
      points[n-2] = x; points[n-1] = z;
    } else points.push(x,z);
  };
  // 受损保险杠的两端向翼子板过渡，避免矩形尖角比已经弯曲的保险杠多伸出去一截。
  // 圆角限于相邻样点之间，只有这一角实际被压到时才收窄。
  const corner = (sx:number,sz:number) => {
    const end = panelInset(d,sz>0 ? 0 : 1,sx*hw,hw);
    const side = panelInset(d,sx>0 ? 2 : 3,sz*hl,hl);
    const radius = Math.min(.12,end+side,hl*.5,hw*.5);
    const x = sx*hw, z = sz*hl;
    if (radius<1e-5) { add(x,z); return; }
    const arc = radius*(1-Math.SQRT1_2), fromSide = sx===sz;
    add(x-(fromSide ? 0 : sx*radius),z-(fromSide ? sz*radius : 0));
    add(x-sx*arc,z-sz*arc);
    add(x-(fromSide ? sx*radius : 0),z-(fromSide ? 0 : sz*radius));
  };
  // 只细分受损面，直边保留端点。偶数等分保证正中碰撞左右对称。
  for (const [panel,sx,sz] of [[1,-1,-1],[2,1,-1],[0,1,1],[3,-1,1]]) {
    const half = panel<2 ? hw : hl;
    const steps = d.depth[panel] ? 2*Math.ceil(half/.14) : 1;
    corner(sx,sz);
    for (let i=1;i<steps;i++) {
      const s = half*(2*i/steps-1);
      if (panel===1) add(s,-hl);
      else if (panel===2) add(hw,s);
      else if (panel===0) add(-s,hl);
      else add(-hw,-s);
    }
  }
  cache.set(d,{hl,hw,points});
  return points;
}

interface Point {x:number; z:number}
const normal = {x:0,z:0};

/** 到凹多边形的有符号距离，内部为负；同时给出最近边或圆角的外法线。 */
export function outlineDistance(points: number[], x: number, z: number, out?: Point) {
  let inside = false, best = Infinity, nx = 0, nz = 0;
  let ax = points[points.length-2], az = points[points.length-1];
  for (let i=0;i<points.length;i+=2) {
    const bx = points[i], bz = points[i+1], ex = bx-ax, ez = bz-az;
    if ((az>z)!==(bz>z) && x<ax+(z-az)*ex/ez) inside = !inside;
    const t = clamp(((x-ax)*ex+(z-az)*ez)/(ex*ex+ez*ez));
    const dx = x-ax-t*ex, dz = z-az-t*ez, dist = dx*dx+dz*dz;
    if (dist<best-1e-12) {
      best = dist;
      nx = dist<1e-16 ? ez : dx;
      nz = dist<1e-16 ? -ex : dz;
    } else if (Math.abs(dist-best)<1e-12 && (dist<1e-16 || nx*dx+nz*dz>=0)) {
      // 圆恰好压在两条对称斜边上时，合并法线，不给正撞凭空添加侧向冲量。
      nx += dist<1e-16 ? ez : dx;
      nz += dist<1e-16 ? -ex : dz;
    }
    ax = bx; az = bz;
  }
  if (out) {
    const k = (inside && best>=1e-16 ? -1 : 1)/(Math.hypot(nx,nz) || 1);
    out.x = nx*k; out.z = nz*k;
  }
  return (inside ? -1 : 1)*Math.sqrt(best);
}

export function pushOutline(p: Point, radius: number, points: number[], x: number, z: number, ux: number, uz: number) {
  const x0 = x, z0 = z;
  // 凹面内圆可能同时碰到两侧，按最近边收敛到圆与轮廓相切的位置。
  for (let i=0;i<4;i++) {
    const depth = radius-outlineDistance(points,x,z,normal);
    if (depth<=1e-9) break;
    x += normal.x*depth; z += normal.z*depth;
  }
  if (x===x0 && z===z0) return false;
  p.x += (x-x0)*uz+(z-z0)*ux;
  p.z += (z-z0)*uz-(x-x0)*ux;
  return true;
}

/** 镜头沿线段扫过轮廓。分别求直边和端点圆的首次交点，擦边和很窄的凹陷也不会漏。 */
export function outlineRay(points: number[], x: number, z: number, dx: number, dz: number, r: number, lo: number, hi: number) {
  if (outlineDistance(points,x+dx*lo,z+dz*lo)<=r+1e-9) return lo;
  const speed2 = dx*dx+dz*dz;
  if (speed2<1e-16) return Infinity;
  let first = Infinity;
  for (let i=0,j=points.length-2;i<points.length;j=i,i+=2) {
    const sx = x-points[j], sz = z-points[j+1], ex = points[i]-points[j], ez = points[i+1]-points[j+1];
    const vn = dx*ez-dz*ex;
    if (vn<0) {
      const len2 = ex*ex+ez*ez, t = (r*Math.sqrt(len2)-sx*ez+sz*ex)/vn;
      if (t>=lo && t<=hi && t<first) {
        const u = (sx+t*dx)*ex+(sz+t*dz)*ez;
        if (u>=0 && u<=len2) first = t;
      }
    }
    if (r>0) {
      const dot = sx*dx+sz*dz, disc = dot*dot-speed2*(sx*sx+sz*sz-r*r);
      if (disc<0) continue;
      const t = (-dot-Math.sqrt(disc))/speed2;
      if (t>=lo && t<=hi && t<first) first = t;
    }
  }
  return first;
}

// 把两车轮廓投到接触切线 t 和法线 n 上。原点选车 A，避免地图大坐标相减。
// 缓冲只在本次同步接触计算内使用。
const first: number[] = [], second: number[] = [];
function project(a: Box, ox:number, oz:number, nx:number, nz:number, out:number[]) {
  const c = a.ux*nx+a.uz*nz, s = a.uz*nx-a.ux*nz;
  const t = ox*nz-oz*nx, n = ox*nx+oz*nz;
  const pts = a.damage && carOutline(a.damage,a.hl,a.hw);
  const count = pts ? pts.length : 8;
  out.length = count;
  for (let i=0;i<count;i+=2) {
    const x = pts ? pts[i] : i===0 || i===6 ? -a.hw : a.hw;
    const z = pts ? pts[i+1] : i<4 ? -a.hl : a.hl;
    out[i] = t+x*c-z*s;
    out[i+1] = n+x*s+z*c;
  }
}

class Overlap {
  depth = -Infinity;
  lo = 0; hi = 0; mid = 0; slope = 0;

  // 同一条切线坐标上，两个折线截面的间距分段线性，最大重叠量必在某一方的顶点处。
  // 只检查朝向对方的外边，不引入三角剖分的内部接缝。
  scan(vertices: number[], edges: number[], sign: number) {
    for (let i=0,j=edges.length-2;i<edges.length;j=i,i+=2) {
      const x = edges[j], z = edges[j+1], dx = edges[i]-x;
      if (dx*sign>=-1e-10) continue;
      const slope = (edges[i+1]-z)/dx;
      const left = Math.min(x,edges[i]), right = Math.max(x,edges[i]);
      for (let k=0;k<vertices.length;k+=2) {
        const t = vertices[k];
        if (t<left-1e-9 || t>right+1e-9) continue;
        const h = z+(clamp(t,left,right)-x)*slope, depth = sign*(h-vertices[k+1]);
        if (depth>this.depth+1e-7) {
          this.depth = depth;
          this.lo = this.hi = t;
          this.mid = (h+vertices[k+1])*.5;
          this.slope = slope;
        } else if (this.depth-depth<1e-7) {
          this.lo = Math.min(this.lo,t); this.hi = Math.max(this.hi,t);
        }
      }
    }
  }
}

const patch = new Overlap();

/** 凹陷会改变最短分离方向。比较两车的前后、左右轴，斜碰再沿接触边法线细化。 */
export function outlineContact(a: Box, b: Box, hit?: Contact) {
  const dx = b.x-a.x, dz = b.z-a.z;
  const parallel = Math.min(Math.abs(a.ux*b.ux+a.uz*b.uz),Math.abs(a.ux*b.uz-a.uz*b.ux))<1e-10;
  const axes = parallel ? 2 : 4;
  let best = Infinity, nx = 0, nz = 0, nextX = 0, nextZ = 0;
  for (let i=0;i<axes+2;i++) {
    if (i<axes) {
      const box = i<2 ? a : b;
      nx = i%2 ? box.uz : box.ux;
      nz = i%2 ? -box.ux : box.uz;
      if (nx*dx+nz*dz>0) { nx = -nx; nz = -nz; }
    } else {
      if (!nextX && !nextZ) break;
      nx = nextX; nz = nextZ;
    }
    project(a,0,0,nx,nz,first);
    project(b,dx,dz,nx,nz,second);
    patch.depth = -Infinity;
    patch.scan(first,second,1);
    patch.scan(second,first,-1);
    const {depth,lo,hi,mid,slope} = patch;
    if (depth<=1e-9) return false;
    if (depth>=best-1e-12) {
      if (i>=axes) break;
      continue;
    }
    best = depth;
    if (hit) {
      // 平面或凹痕两肩同时抵住时取支撑区中点，正撞不产生额外转矩。
      const t = (lo+hi)*.5;
      hit.nx = nx; hit.nz = nz; hit.depth = depth;
      hit.x = a.x+t*nz+mid*nx; hit.z = a.z-t*nx+mid*nz;
    }
    nextX = nextZ = 0;
    if (hi-lo<=.001 && Math.abs(slope)>=.0001) {
      const k = 1/Math.hypot(1,slope);
      nextX = (nx-slope*nz)*k;
      nextZ = (nz+slope*nx)*k;
    }
  }
  return true;
}
