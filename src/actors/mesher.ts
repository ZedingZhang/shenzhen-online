// 人物网格的搭建工具：放样、扫掠、曲面片，带骨骼权重和三级精度。
import * as THREE from 'three';

export type V3 = [number, number, number];
/** 骨骼 a, 骨骼 b, a→b 权重；可选第三根骨骼及其权重 */
export type W = [number, number, number?, number?, number?];
/** 材质种类，着色器按它区分质感 */
export const K = { skin: 0, cloth: 1, hair: 2, hard: 3, camo: 4 } as const;
export type Lod = 0 | 1 | 2;
export interface Ring {
  c: V3; rx: number; /** 前半深度 */ rz: number; /** 后半深度，缺省同前 */ rb?: number; w: W; col: number;
  /** 截面方圆程度：1 椭圆，越小越方 */ pow?: number;
  /** 截面横轴方向（xy 平面内），缺省沿 x */ u?: [number, number];
  /** 前后倾斜：y 随 z 的变化率 */ tilt?: number;
  /** 该环只在不超过此级别的精度里出现，缺省一直保留 */ lod?: Lod;
}
interface LoftOpt { capA?: boolean; capB?: boolean; /** 沿截面径向的位移（衣褶等） */ disp?: (a: number, y: number) => number; /** 截面平面内的变形 */ warp?: (x: number, z: number) => [number, number] }
interface SweepOpt { seg?: number; closed?: boolean }

export class Mesher {
  pos: number[] = []; col: number[] = []; si: number[] = []; sw: number[] = []; idx: number[] = []; kinds: number[] = [];
  /** 后续顶点的材质种类 */ kind: number = K.cloth;
  private c = new THREE.Color(); private welds: { a: [number, number]; b: [number, number]; r: number }[] = [];
  constructor(readonly lod: Lod) {}
  get mark() { return this.pos.length / 3; }
  vert(x: number, y: number, z: number, w: W, col: number | THREE.Color) {
    const c = typeof col === 'number' ? this.c.set(col) : col, t = w[2] ?? 0, t2 = w[4] ?? 0;
    this.kinds.push(this.kind); this.pos.push(x, y, z); this.col.push(c.r, c.g, c.b); this.si.push(w[0], w[1], w[3] ?? 0, 0); this.sw.push(1 - t - t2, t, t2, 0); return this.mark - 1;
  }
  /** 把相邻两排顶点缝成面片；flip 决定朝向 */
  private stitch(a: number, b: number, n: number, flip: boolean) { for (let i = 0; i < n; i++) { const p = a + i, q = b + i; if (flip) this.idx.push(p, p + 1, q, q, p + 1, q + 1); else this.idx.push(p, q, p + 1, q, q + 1, p + 1); } }
  private cap(ring: number, seg: number, w: W, col: number, flip: boolean) { let x = 0, y = 0, z = 0; for (let i = 0; i < seg; i++) { x += this.pos[(ring + i) * 3]; y += this.pos[(ring + i) * 3 + 1]; z += this.pos[(ring + i) * 3 + 2]; } const c = this.vert(x / seg, y / seg, z / seg, w, col); for (let i = 0; i < seg; i++) if (flip) this.idx.push(c, ring + i + 1, ring + i); else this.idx.push(c, ring + i, ring + i + 1); }
  segs(n: number) { return this.lod === 0 ? n : this.lod === 1 ? Math.max(6, Math.round(n * 0.38)) : n > 16 ? 6 : 4; }

  /** 沿一串截面环放样，角度 0 在 +x 侧，π/2 在正前方 */
  loft(all: Ring[], seg0: number, o: LoftOpt = {}): [number, number] {
    const rings = all.filter((r) => (r.lod ?? 2) >= this.lod), seg = this.segs(seg0), from = this.mark, rows: number[] = []; let dir = 0;
    for (let j = 0; j + 1 < rings.length; j++) { const u = rings[j].u ?? [1, 0], a = rings[j].c, b = rings[j + 1].c; dir += u[1] * (b[0] - a[0]) - u[0] * (b[1] - a[1]); }
    for (const r of rings) {
      rows.push(this.mark); const u = r.u ?? [1, 0], e = r.pow ?? 1;
      for (let i = 0; i <= seg; i++) {
        const a = ((i % seg) / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), d = o.disp && !this.lod ? o.disp(a, r.c[1]) : 0; let x = Math.sign(ca) * Math.abs(ca) ** e * (r.rx + d), z = Math.sign(sa) * Math.abs(sa) ** e * ((sa < 0 ? r.rb ?? r.rz : r.rz) + d);
        if (o.warp) [x, z] = o.warp(x, z); this.vert(r.c[0] + u[0] * x, r.c[1] + u[1] * x + (r.tilt ?? 0) * z, r.c[2] + z, r.w, r.col);
      }
    }
    const flip = dir > 0; for (let j = 0; j + 1 < rows.length; j++) this.stitch(rows[j], rows[j + 1], seg, flip);
    if (o.capA) this.cap(rows[0], seg, rings[0].w, rings[0].col, flip); if (o.capB) { const r = rings[rings.length - 1]; this.cap(rows[rows.length - 1], seg, r.w, r.col, !flip); } return [from, this.mark];
  }
  /** 沿折线扫掠扁椭圆截面：n 是各点朝外的方向，w 半宽，t 半厚 */
  sweep(p: V3[], n: V3[], w: number[], t: number[], skin: W | ((i: number) => W), col: number | ((i: number) => number), o: SweepOpt = {}): [number, number] {
    const seg = this.lod ? Math.min(o.seg ?? 6, 4) : o.seg ?? 6, from = this.mark, T = new THREE.Vector3(), N = new THREE.Vector3(), S = new THREE.Vector3(), L = p.length, rows: number[] = [], sk = (i: number) => (typeof skin === 'function' ? skin(i) : skin), cl = (i: number) => (typeof col === 'function' ? col(i) : col);
    for (let i = 0; i < L; i++) {
      const a = p[o.closed ? (i + L - 1) % L : Math.max(0, i - 1)], b = p[o.closed ? (i + 1) % L : Math.min(L - 1, i + 1)]; T.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize(); N.set(...n[i]); N.addScaledVector(T, -N.dot(T)).normalize(); S.crossVectors(T, N); rows.push(this.mark);
      for (let k = 0; k <= seg; k++) { const q = ((k % seg) / seg) * Math.PI * 2, x = Math.cos(q) * w[i], y = Math.sin(q) * t[i]; this.vert(p[i][0] + S.x * x + N.x * y, p[i][1] + S.y * x + N.y * y, p[i][2] + S.z * x + N.z * y, sk(i), cl(i)); }
    }
    for (let i = 0; i + 1 < L; i++) this.stitch(rows[i], rows[i + 1], seg, false); if (o.closed) this.stitch(rows[L - 1], rows[0], seg, false);
    else { if (w[0] > 0.0015) this.cap(rows[0], seg, sk(0), cl(0), false); if (w[L - 1] > 0.0015) this.cap(rows[L - 1], seg, sk(L - 1), cl(L - 1), true); } return [from, this.mark];
  }
  /** 参数曲面：u 向右、v 向上时正面朝观察者 */
  grid(nu: number, nv: number, f: (u: number, v: number) => V3, skin: W | ((u: number, v: number) => W), col: number | ((u: number, v: number) => number | THREE.Color), both = false): [number, number] {
    const from = this.mark; for (let side = 0; side < (both ? 2 : 1); side++) { const k = this.mark; for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) this.vert(...f(i / nu, j / nv), typeof skin === 'function' ? skin(i / nu, j / nv) : skin, typeof col === 'function' ? col(i / nu, j / nv) : col); for (let j = 0; j < nv; j++) this.stitch(k + (j + 1) * (nu + 1), k + j * (nu + 1), nu, side === 1); } return [from, this.mark];
  }
  /** 贴在曲面上的星形色块：轮廓按逆时针给出 */
  patch(out: [number, number][], c: [number, number], on: (x: number, y: number) => V3, skin: W, col: number) {
    const k = this.vert(...on(...c), skin, col), n = out.length; for (const f of [0.55, 1]) for (const [x, y] of out) this.vert(...on(c[0] + (x - c[0]) * f, c[1] + (y - c[1]) * f), skin, col);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = k + 1 + i, b = k + 1 + j; this.idx.push(k, a, b, a, a + n, b, b, a + n, b + n); }
  }
  /** 现成几何体，m 里的坐标是模型空间 */
  geo(g: THREE.BufferGeometry, skin: W, col: number, m: THREE.Matrix4) { const q = g.clone().applyMatrix4(m), k = this.mark, p = q.attributes.position; for (let i = 0; i < p.count; i++) this.vert(p.getX(i), p.getY(i), p.getZ(i), skin, col); if (q.index) for (let i = 0; i < q.index.count; i++) this.idx.push(k + q.index.getX(i)); else for (let i = 0; i < p.count; i++) this.idx.push(k + i); }
  /** 两块布料交界处互相借用法线，光影连成一片 */
  weld(a: [number, number], b: [number, number], r: number) { if (!this.lod) this.welds.push({ a, b, r }); }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3)); g.setAttribute('kind', new THREE.Float32BufferAttribute(this.kinds, 1)); g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4)); g.setIndex(this.idx); g.computeVertexNormals(); this.seams(g); for (const w of this.welds) this.blend(g, w.a, w.b, w.r); return g;
  }
  /** 合并同位置顶点的法线，消除接缝 */
  private seams(g: THREE.BufferGeometry) {
    const p = g.attributes.position, n = g.attributes.normal;
    // 人体局部坐标在 ±8 米内，三个 16 位量化分量可以精确装进一个 JS 数值。
    // 无接缝的顶点只记录索引，遇到第二个重合顶点才分配数组。
    const first = new Map<number,number | number[]>();
    for (let i=0; i<p.count; i++) {
      const x = Math.round(p.getX(i)*4000), y = Math.round(p.getY(i)*4000), z = Math.round(p.getZ(i)*4000);
      const key = x + 65536 * (y + 65536*z);
      const a = first.get(key);
      if (a === undefined) first.set(key,i);
      else if (typeof a === 'number') first.set(key,[a,i]);
      else a.push(i);
    }
    const v = new THREE.Vector3(), sum = new THREE.Vector3();
    for (const a of first.values()) {
      if (typeof a === 'number') continue;
      sum.set(0,0,0);
      for (const i of a) sum.add(v.fromBufferAttribute(n,i));
      sum.normalize();
      for (const i of a) if (v.fromBufferAttribute(n,i).dot(sum) > .3) n.setXYZ(i,sum.x,sum.y,sum.z);
    }
  }

  private blend(g: THREE.BufferGeometry, A: [number, number], B: [number, number], r: number) {
    const p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3();
    // 只比较袖口和裤腰附近可能相接的顶点。保留原来的求和顺序与两侧同步写回。
    const seam = ([lo,hi]: [number,number], [start,end]: [number,number]) => {
      const box = new THREE.Box3(), indices: number[] = [];
      for (let i=start; i<end; i++) box.expandByPoint(v.fromBufferAttribute(p,i));
      box.expandByScalar(r);
      for (let i=lo; i<hi; i++) if (box.containsPoint(v.fromBufferAttribute(p,i))) indices.push(i);
      return indices;
    };
    const a = seam(A,B), b = seam(B,A);
    if (!a.length || !b.length) return;
    const out: number[] = [];
    for (const [source,target] of [[a,b],[b,a]]) for (const i of source) {
      let x = 0, y = 0, z = 0, near = 0;
      const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      for (const j of target) {
        const dx = px-p.getX(j), dy = py-p.getY(j), dz = pz-p.getZ(j);
        const d = dx*dx + dy*dy + dz*dz;
        if (d > r*r) continue;
        const k = 1 - Math.sqrt(d)/r;
        near = Math.max(near,k);
        x += n.getX(j)*k;
        y += n.getY(j)*k;
        z += n.getZ(j)*k;
      }
      if (!near) continue;
      const l = Math.hypot(x,y,z) || 1, k = near*.5;
      if ((x*n.getX(i) + y*n.getY(i) + z*n.getZ(i))/l < -.2) continue;
      x = n.getX(i)*(1-k) + (x/l)*k;
      y = n.getY(i)*(1-k) + (y/l)*k;
      z = n.getZ(i)*(1-k) + (z/l)*k;
      const q = Math.hypot(x,y,z) || 1;
      out.push(i,x/q,y/q,z/q);
    }
    for (let k=0; k<out.length; k+=4) n.setXYZ(out[k],out[k+1],out[k+2],out[k+3]);
  }
}

/** 按表插值（两端截断）；表按自变量递增 */
export function table(rows: number[][], x: number, k: number, smooth = false): number {
  if (x <= rows[0][0]) return rows[0][k]; for (let i = 1; i < rows.length; i++) if (x <= rows[i][0]) {
    const a = rows[i - 1], b = rows[i], t = (x - a[0]) / (b[0] - a[0]); if (!smooth) return a[k] + (b[k] - a[k]) * t;
    const p = rows[i - 2] ?? a, n = rows[i + 1] ?? b, h = b[0] - a[0], ma = ((b[k] - p[k]) / (b[0] - p[0])) * h, mb = ((n[k] - a[k]) / (n[0] - a[0])) * h, t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * a[k] + (t3 - 2 * t2 + t) * ma + (3 * t2 - 2 * t3) * b[k] + (t3 - t2) * mb;
  }
  return rows[rows.length - 1][k];
}
