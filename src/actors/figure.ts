// 人物外形：头脸、发型、衣着、背包，全部按参数生成一张蒙皮网格。模型朝 +z，脚底在 y=0。
import * as THREE from 'three';
import { clamp, lerp, makeRng, smooth } from '../util/math';
import { K, Mesher, table, type Lod, type Ring, type V3, type W } from './mesher';

export interface Look {
  skin: number; hair: number; hairStyle: 0 | 1 | 2 | 3 | 4; // 0 短碎 1 寸头 2 中长 3 马尾 4 丸子
  top: 'tee' | 'hoodie' | 'shirt' | 'camo'; topCol: number; topCol2: number;
  bottom: 'pants' | 'shorts' | 'skirt' | 'camo'; botCol: number; shoe: number; bag: number | null; glasses: boolean; height: number; slim: number;
}
/** 前 17 根参与动作并烘焙给远处人群；其后的眼睛、睫毛、马尾只有近景模型用 */
export const B = { root: 0, spine: 1, chest: 2, neck: 3, head: 4, armL: 5, foreL: 6, handL: 7, armR: 8, foreR: 9, handR: 10, legL: 11, shinL: 12, footL: 13, legR: 14, shinR: 15, footR: 16, eye: 17, lash: 18, tail: 19 };
const CHIN = 1.545, EYE = 0.114, FACE_BONE_Y = 1.555;
export const REST: [number, number, number, number][] = [ // 父骨骼, 局部偏移
  [-1, 0, 0.93, 0], [0, 0, 0.11, 0], [1, 0, 0.2, 0], [2, 0, 0.23, -0.005], [3, 0, 0.085, 0.01],
  [2, 0.178, 0.165, -0.005], [5, 0.012, -0.265, 0], [6, 0, -0.245, 0], [2, -0.178, 0.165, -0.005], [8, -0.012, -0.265, 0], [9, 0, -0.245, 0],
  [0, 0.092, -0.03, 0], [11, 0, -0.415, 0.004], [12, 0, -0.415, -0.012], [0, -0.092, -0.03, 0], [14, 0, -0.415, 0.004], [15, 0, -0.415, -0.012],
  [4, 0, CHIN + EYE - 0.0015 - FACE_BONE_Y, 0.08], [4, 0, CHIN + EYE - 0.0015 - FACE_BONE_Y, 0.08], [4, 0, CHIN + 0.185 - FACE_BONE_Y, -0.115],
];
const WORLD: THREE.Vector3[] = []; REST.forEach(([p, x, y, z], i) => { WORLD[i] = new THREE.Vector3(x, y, z); if (p >= 0) WORLD[i].add(WORLD[p]); });

// ---------------------------------------------------------------- 颜色
const tmp = new THREE.Color(), tmp2 = new THREE.Color();
const shade = (c: number, k: number) => { tmp.set(c); return tmp.setRGB(clamp(tmp.r * k), clamp(tmp.g * k), clamp(tmp.b * k)).getHex(); };
const mix = (a: number, b: number, t: number) => tmp.set(a).lerp(tmp2.set(b), t).getHex();
const lum = (c: number) => { tmp.set(c); return tmp.r * 0.3 + tmp.g * 0.59 + tmp.b * 0.11; };

// ---------------------------------------------------------------- 头型。y 从下巴算起
const SKULL = [ // y, 半宽, 前, 后
  [-0.005, 0.013, 0.06, 0.02], [0, 0.026, 0.076, 0.012], [0.008, 0.0345, 0.0855, 0.002], [0.02, 0.0455, 0.0905, -0.012], [0.035, 0.0565, 0.0925, -0.028], [0.05, 0.0655, 0.0935, -0.046], [0.068, 0.0738, 0.0945, -0.066], [0.09, 0.081, 0.0955, -0.087],
  [0.115, 0.0845, 0.096, -0.1], [0.14, 0.0865, 0.0965, -0.107], [0.165, 0.0865, 0.0955, -0.109], [0.19, 0.0825, 0.09, -0.105], [0.212, 0.073, 0.079, -0.094], [0.23, 0.0575, 0.063, -0.077], [0.243, 0.039, 0.043, -0.055], [0.25, 0.02, 0.023, -0.033],
], N = 2.12;
const skull = (y: number) => { const hw = table(SKULL, y, 1, true), f = table(SKULL, y, 2, true), k = table(SKULL, y, 3, true), zc = f - (f - k) * 0.55; return { hw, zc, f: f - zc, k: zc - k }; };
const bump = (x: number, s: number) => Math.exp(-(x / s) * (x / s));
/** 脸部起伏：眉弓、眼窝、鼻、颧、唇、下巴 */
function relief(x: number, y: number) {
  const ax = Math.abs(x), t = clamp((0.126 - y) / 0.046), nose = y > 0.08 ? (0.002 + 0.0115 * t ** 1.5) * smooth(0.15, 0.118, y) : 0.0135 * smooth(0.0675, 0.079, y);
  return nose * bump(x, lerp(0.0062, 0.0092, t)) + 0.0042 * bump(ax - 0.0095, 0.0045) * bump(y - 0.0765, 0.0055) // 鼻梁、鼻翼
    - 0.0046 * bump(ax - 0.031, 0.016) * bump(y - EYE - 0.002, 0.012) + 0.0026 * bump(ax - 0.034, 0.012) * bump(y - EYE, 0.008) + 0.0012 * bump(ax - 0.03, 0.02) * bump(y - 0.141, 0.007)
    + 0.0022 * bump(ax - 0.043, 0.02) * bump(y - 0.086, 0.017) + bump(x, 0.0165) * (0.0026 * bump(y - 0.0565, 0.0042) + 0.0034 * bump(y - 0.0475, 0.0045) - 0.0014 * bump(y - 0.052, 0.0016) - 0.0018 * bump(y - 0.039, 0.005)) + 0.0036 * bump(x, 0.017) * bump(y - 0.018, 0.012);
}
/** 脸的正面：给定 x、y 求 z */
const faceZ = (x: number, y: number) => { const s = skull(y); return s.zc + s.f * Math.max(0, 1 - Math.min(1, Math.abs(x) / s.hw) ** N) ** (1 / N) + relief(x, y); };
const HC = { y: 0.135, z: -0.008 };
/** 所有外观共用头骨。按固定发型、发际线和网格采样点缓存半径与夹角，颜色和身高不参与。 */
const profiles = new Map<number, { radii: Map<number,number>; angles: Map<number,number> }>();
function profileAt(a: number) {
  let p = profiles.get(a);
  if (!p) {
    p = { radii:new Map(), angles:new Map() };
    profiles.set(a,p);
  }
  return p;
}

function skullRadius(dx: number, dy: number, dz: number) {
  let lo = 0, hi = .2;
  for (let i=0; i<14; i++) {
    const r = (lo+hi)*.5, y = HC.y + dy*r;
    let inside = y > -.005 && y < .2515;
    if (inside) {
      const s = skull(y), z = HC.z + dz*r - s.zc;
      inside = (Math.abs(dx*r)/s.hw)**N + (Math.abs(z)/(z>0 ? s.f : s.k))**N < 1;
    }
    if (inside) lo = r;
    else hi = r;
  }
  return lo;
}

/** 从颅心出发、与头顶夹角 th、方位 a（0 为正前）的头皮点，向外抬 off。 */
function scalp(th: number, a: number, off: number): V3 {
  const dx = Math.sin(th)*Math.sin(a), dy = Math.cos(th), dz = Math.sin(th)*Math.cos(a);
  const cache = profileAt(a).radii;
  let radius = cache.get(th);
  if (radius === undefined) {
    radius = skullRadius(dx,dy,dz);
    cache.set(th,radius);
  }
  const r = radius+off;
  return [dx*r, CHIN+HC.y+dy*r, HC.z+dz*r];
}

function angleAt(a: number, y: number) {
  const cache = profileAt(a).angles, stored = cache.get(y);
  if (stored !== undefined) return stored;
  const sa = Math.sin(a), ca = Math.cos(a);
  let lo = 0, hi = 2.6;
  for (let i=0; i<14; i++) {
    const m = (lo+hi)*.5, dx = Math.sin(m)*sa, dy = Math.cos(m), dz = Math.sin(m)*ca;
    const radius = skullRadius(dx,dy,dz);
    if (CHIN+HC.y+dy*radius-CHIN > y) lo = m;
    else hi = m;
  }
  cache.set(y,lo);
  return lo;
}
const outward = (p: V3): V3 => { const v = new THREE.Vector3(p[0], p[1] - CHIN - HC.y, p[2] - HC.z).normalize(); return [v.x, v.y, v.z]; };

function buildHead(b: Mesher, L: Look, fem: boolean) {
  const lod = b.lod, H: W = [B.head, B.head], base = new THREE.Color(L.skin), warm = new THREE.Color(L.skin).multiply(new THREE.Color(1, 0.78, 0.72)), c = new THREE.Color(); b.kind = K.skin;
  const ys = lod === 0 ? [-0.005, 0, 0.007, 0.015, 0.024, 0.033, 0.04, 0.0445, 0.0482, 0.052, 0.0555, 0.0595, 0.064, 0.0685, 0.0725, 0.077, 0.082, 0.088, 0.095, 0.102, 0.109, 0.116, 0.123, 0.131, 0.14, 0.151, 0.165, 0.182, 0.2, 0.22, 0.24, 0.25] : lod === 1 ? [-0.005, 0.01, 0.045, 0.08, 0.12, 0.17, 0.215, 0.25] : [-0.005, 0.03, 0.1, 0.18, 0.25], nu = lod === 0 ? 40 : lod === 1 ? 12 : 8;
  b.grid(nu, ys.length - 1, (u, v) => { // 正面的经线更密，五官才立得住
    const q = u * 2 - 1, a = Math.PI * (lod ? q : 0.36 * q + 0.64 * q ** 3), y = ys[Math.round(v * (ys.length - 1))], s = skull(y), sa = Math.sin(a), ca = Math.cos(a), x = Math.sign(sa) * Math.abs(sa) ** (2 / N) * s.hw, z = s.zc + Math.sign(ca) * Math.abs(ca) ** (2 / N) * (ca > 0 ? s.f : s.k); return [x, CHIN + y, z + (ca > 0 && !lod ? relief(x, y) * smooth(0, 0.3, ca) : 0)];
  }, H, (u, v) => { const q = u * 2 - 1, a = Math.PI * (lod ? q : 0.36 * q + 0.64 * q ** 3), y = ys[Math.round(v * (ys.length - 1))], x = Math.sin(a) * 0.085; if (Math.cos(a) < 0) return base; const k = 0.55 * bump(Math.abs(x) - 0.046, 0.017) * bump(y - 0.082, 0.014) + 0.4 * bump(x, 0.012) * bump(y - 0.078, 0.008) + 0.2 * bump(y - 0.015, 0.01); return c.copy(base).lerp(warm, k * (fem ? 1 : 0.75)); });
  // 脖子
  const nk = fem ? 0.9 : 1, dn = shade(L.skin, 0.9); b.loft([{ c: [0, 1.43, -0.012], rx: 0.058 * nk, rz: 0.056, w: [2, 3, 0.4], col: L.skin, lod: 1 }, { c: [0, 1.475, -0.006], rx: 0.051 * nk, rz: 0.052, w: [2, 3, 0.7], col: L.skin }, { c: [0, 1.52, 0], rx: 0.048 * nk, rz: 0.05, w: [3, 3], col: dn, lod: 1 }, { c: [0, 1.555, 0.004], rx: 0.05 * nk, rz: 0.052, w: [3, 4, 0.6], col: dn }, { c: [0, 1.6, 0], rx: 0.056 * nk, rz: 0.055, w: [4, 4], col: dn, lod: 1 }], 14);
  if (lod === 2) return;
  const on = (off: number) => (x: number, y: number): V3 => [x, CHIN + y, faceZ(x, y) + off + (lod ? 0.005 : 0)], ex = 0.0335, hc = lum(L.hair) > 0.12 ? shade(L.hair, 0.6) : L.hair, brow = mix(hc, L.skin, fem ? 0.22 : 0.08);
  if (lod === 1) { b.kind = K.hard; for (const s of [-1, 1]) { b.patch([[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, y]) => [s * ex + x * 0.0155, EYE + 0.001 + y * 0.0118]), [s * ex, EYE], on(0.001), H, 0x2a1c16); b.patch([[0.018, 0], [0, 0.004], [-0.018, 0], [0, -0.003]].map(([x, y]) => [s * 0.035 + x, 0.14 + y]), [s * 0.035, 0.14], on(0.001), H, brow); } return; }
  // 眼睛：杏仁形眼白、虹膜、瞳孔和高光，上睫毛单独一根骨骼以便眨眼
  const E: W = [B.eye, B.eye], A: W = [B.lash, B.lash], ew = fem ? 0.0168 : 0.016, hu = fem ? 0.0108 : 0.0092, hl = fem ? 0.0072 : 0.0062, up = (t: number) => hu * Math.max(0, 1 - Math.abs(t) ** 2.3) ** 0.8, low = (t: number) => -hl * Math.max(0, 1 - Math.abs(t) ** 2.2) ** 0.85;
  for (const s of [-1, 1]) {
    const Y = (t: number, y: number) => EYE + y + t * 0.0012, P = (t: number, y: number): [number, number] => [s * (ex + t * ew), Y(t, y)], ccw = <T,>(a: T[]) => (s > 0 ? a : [...a].reverse()); b.kind = K.hard;
    const alm: [number, number][] = []; for (let i = 0; i < 20; i++) { const q = (i / 20) * Math.PI * 2, t = Math.cos(q); alm.push(P(t, Math.sin(q) >= 0 ? up(t) : low(t))); } b.patch(ccw(alm), P(0, 0.001), on(0.0013), E, 0xf1ece6);
    const disc = (r: number, cx: number, cy: number, off: number, col: number, clip = 0) => { const o: [number, number][] = []; for (let i = 0; i < 16; i++) { const q = (i / 16) * Math.PI * 2, x = cx + Math.cos(q) * r, t = clamp(((x - s * ex) * s) / ew, -1, 1); o.push([x, clamp(EYE + cy + Math.sin(q) * r, Y(t, low(t) + clip), Y(t, up(t) - clip))]); } b.patch(o, [cx, EYE + cy], on(off), E, col); };
    const ir = fem ? 0.0098 : 0.0086; disc(ir, s * (ex - 0.0004), 0.0022, 0.0017, 0x1b110c); disc(ir * 0.82, s * (ex - 0.0004), 0.0016, 0.002, 0x4a2d1c, 0.0012); disc(ir * 0.48, s * (ex - 0.0004), 0.002, 0.0023, 0x0b0706); disc(0.0021, s * ex + 0.003, 0.0048, 0.0028, 0xffffff); disc(0.0009, s * ex - 0.0026, -0.0018, 0.0028, 0xcfd6dd);
    // 上睫毛线、双眼皮褶、下眼线、眉毛
    const band = (n: number, f: (t: number) => [number, number, number], off: number, skin: W, col: number, both = false) => b.grid(n, 1, (u, v) => { const t = s > 0 ? u : 1 - u, [x, y, h] = f(t); return on(off)(s * x, y + h * (v - 0.5)); }, skin, col, both);
    band(12, (q) => { const t = q * 2.16 - 1.02, h = lerp(0.0007, fem ? 0.0038 : 0.0029, smooth(0, 0.7, q)) * (q > 0.93 ? 0.55 : 1); return [ex + t * ew, Y(t, up(clamp(t, -1, 1))) + h * 0.32 + Math.max(0, t - 0.95) * 0.012, h]; }, 0.0029, A, 0x17100d, true);
    b.kind = K.skin; band(10, (q) => { const t = q * 1.9 - 0.9; return [ex + t * ew, Y(t, up(clamp(t, -1, 1)) * 0.86) + 0.0046, 0.0009 * Math.sin(Math.PI * clamp(q * 0.9 + 0.08))]; }, 0.0014, H, shade(L.skin, 0.55)); band(8, (q) => { const t = q * 1.5 - 0.6; return [ex + t * ew, Y(t, low(clamp(t, -1, 1))) - 0.0003, 0.0008]; }, 0.0018, E, shade(L.skin, 0.42));
    b.kind = K.hair; band(9, (q) => [lerp(0.0165, 0.0525, q), 0.1405 + 0.0046 * Math.sin(q * 2.5) - q * q * 0.0024, (fem ? 0.0036 : 0.0052) * (1 - q ** 2.2) ** 0.8 * lerp(0.72, 1, smooth(0, 0.25, q)) + 0.0004], 0.0013, H, brow);
    // 耳朵
    b.kind = K.skin; const ear = new THREE.SphereGeometry(1, 12, 10), p = ear.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i) * s, y = p.getY(i), z = p.getZ(i), r = Math.hypot(y, z), rim = smooth(0.45, 0.8, r); p.setXYZ(i, s * (x > 0 ? x * (0.35 + 0.65 * rim) : x), y * (y < 0 ? 0.92 : 1), z * (y < 0 ? 0.72 : 1)); } ear.computeVertexNormals();
    b.geo(ear, H, mix(L.skin, 0xd9705c, 0.13), new THREE.Matrix4().compose(new THREE.Vector3(s * 0.0845, CHIN + 0.108, -0.006), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.18, s * -0.42, s * -0.1)), new THREE.Vector3(0.0095, 0.029, 0.0185)));
  }
  // 嘴唇
  b.kind = K.skin; const lip = mix(L.skin, 0xb8493f, fem ? 0.52 : 0.34), mw = fem ? 0.0185 : 0.0205, line = (t: number) => 0.0514 + 0.0026 * t * t, lipBand = (f: (t: number) => [number, number], col: number, off: number) => b.grid(14, 2, (u, v) => { const t = u * 2 - 1, [lo, hi] = f(t); return on(off)(t * mw, lerp(lo, hi, v)); }, H, col), edge = (t: number) => Math.max(0, 1 - Math.abs(t) ** 2.4);
  lipBand((t) => [line(t), line(t) + edge(t) * (0.0052 - 0.0014 * bump(t, 0.16))], lip, 0.0009); lipBand((t) => [line(t) - edge(t) * 0.0064, line(t)], mix(lip, 0xffb0a0, 0.12), 0.0009); lipBand((t) => [line(t) - 0.0006 * edge(t) - 0.0001, line(t) + 0.0006 * edge(t) + 0.0001], mix(lip, 0x3a120e, 0.72), 0.0014);
  for (const s of [-1, 1]) b.patch([[1, 0], [0.5, 0.8], [-0.5, 0.8], [-1, 0], [-0.5, -0.8], [0.5, -0.8]].map(([x, y]) => [s * 0.0062 + x * 0.0024, 0.0712 + y * 0.0011]), [s * 0.0062, 0.0712], on(0.0011), H, mix(L.skin, 0x5a2018, 0.6));
  if (L.glasses) {
    b.kind = K.hard; const fr = 0x222226, gz = faceZ(ex, EYE) + 0.0125, loop: V3[] = [], n: V3[] = []; for (let i = 0; i < 22; i++) { const q = (i / 22) * Math.PI * 2, e = 0.82; loop.push([Math.sign(Math.cos(q)) * Math.abs(Math.cos(q)) ** e * 0.0235, Math.sign(Math.sin(q)) * Math.abs(Math.sin(q)) ** e * 0.0195, 0]); n.push([0, 0, 1]); }
    for (const s of [-1, 1]) { b.sweep(loop.map(([x, y]): V3 => [s * 0.0345 + x, CHIN + EYE - 0.001 + y, gz - Math.max(0, x * s) * 0.22]), n, loop.map(() => 0.0014), loop.map(() => 0.0016), H, fr, { seg: 5, closed: true }); b.sweep([[s * 0.0575, CHIN + EYE + 0.006, gz - 0.005], [s * 0.072, CHIN + EYE + 0.007, gz - 0.022], [s * 0.0885, CHIN + EYE + 0.009, 0.02], [s * 0.0905, CHIN + EYE + 0.007, -0.02]], [[s, 0, 0.6], [s, 0, 0.4], [s, 0, 0], [s, 0, 0]], [0.0022, 0.0022, 0.002, 0.002], [0.0011, 0.0011, 0.0011, 0.0011], H, fr, { seg: 4 }); }
    b.sweep([[-0.0115, CHIN + EYE + 0.002, gz], [0, CHIN + EYE + 0.0045, gz + 0.0015], [0.0115, CHIN + EYE + 0.002, gz]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], [0.0013, 0.0013, 0.0013], [0.0014, 0.0014, 0.0014], H, fr, { seg: 5 });
  }
}

// ---------------------------------------------------------------- 发型
const LINE = { // 发际线：方位 → 高度
  crop: [[0, 0.202], [0.45, 0.199], [0.8, 0.188], [1.0, 0.158], [1.12, 0.122], [1.3, 0.116], [1.42, 0.136], [1.75, 0.139], [1.95, 0.112], [2.3, 0.078], [2.7, 0.056], [3.1416, 0.05]],
  long: [[0, 0.204], [0.45, 0.2], [0.8, 0.186], [1.02, 0.155], [1.2, 0.132], [1.42, 0.137], [1.75, 0.137], [1.95, 0.108], [2.3, 0.07], [2.7, 0.048], [3.1416, 0.042]],
};
function buildHair(b: Mesher, L: Look) {
  const lod = b.lod, H: W = [B.head, B.head], hc = L.hair, r = makeRng(L.hairStyle * 7 + 3), st = L.top === 'camo' ? 1 : L.hairStyle, line = st < 2 ? LINE.crop : LINE.long; b.kind = K.hair;
  const vol = st === 1 ? [0.008, 0.0045] : st === 0 ? [0.023, 0.009] : st === 2 ? [0.019, 0.015] : [0.014, 0.0085], thick = (th: number) => lerp(vol[1], vol[0], smooth(1.45, 0.55, th)); // 顶部、两侧的厚度
  const nu = lod === 0 ? 40 : lod === 1 ? 14 : 8, nv = lod === 0 ? 10 : lod === 1 ? 5 : 3, ends: number[] = []; for (let i = 0; i <= nu; i++) ends.push(angleAt(((i / nu) * 2 - 1) * Math.PI, table(line, Math.abs((i / nu) * 2 - 1) * Math.PI, 1) - (lod === 2 && st !== 1 ? 0.018 * smooth(1, 0.5, Math.abs((i / nu) * 2 - 1) * Math.PI) : 0)));
  b.grid(nu, nv, (u, v) => { const a = (u * 2 - 1) * Math.PI, end = ends[Math.round(u * nu)], th = end * (1 - v), e = 1 - v, clump = st === 1 || lod ? 0 : 0.0022 * Math.sin(a * 13 + Math.sin(th * 4) * 1.6) * Math.sin(Math.min(1, e * 1.3) * Math.PI); return scalp(th, a, e > 0.999 ? (lod ? 0.003 : -0.001) : thick(th) * Math.min(1, ((1 - e) / 0.16) ** 0.5) + clump); }, H, (u, v) => (v < 0.01 ? shade(hc, 0.85) : hc));
  if (st === 1) return;
  /** 贴着头皮的一缕：从 (a0,th0) 到 (a1,th1)，两端离头皮 l0、l1 */
  const lock = (a0: number, t0: number, a1: number, t1: number, l0: number, l1: number, w: number, t: number, k = 1, skin: W = H) => { const n = lod ? 3 : 5, p: V3[] = [], ns: V3[] = [], ws: number[] = [], ts: number[] = []; for (let i = 0; i <= n; i++) { const q = i / n, pt = scalp(lerp(t0, t1, q), lerp(a0, a1, q ** 1.4), lerp(l0, l1, q) + Math.sin(q * Math.PI) * 0.004); p.push(pt); ns.push(outward(pt)); const f = Math.sin(Math.min(1, q * 1.7 + 0.35) * Math.PI * 0.5) * (1 - q ** 3) ** 0.7; ws.push(w * f + 0.0006); ts.push(t * f + 0.0004); } b.sweep(p, ns, ws, ts, skin, shade(hc, k), { seg: 5 }); };
  const fall = (a: number, bottom: number, w: number, t: number, off: number, k: number, curl: number) => { // 长发：先贴头皮，过了耳朵垂直落下
    const p: V3[] = [], n: V3[] = [], ws: number[] = [], ts: number[] = [], t1 = angleAt(a, 0.125), A = lod ? 2 : 5, D = lod ? 2 : 5, e = scalp(t1, a, off); for (let i = 0; i <= A; i++) { const q = i / A, pt = scalp(lerp(0.32, t1, q), a, lerp(thick(0.3) - 0.003, off, q)); p.push(pt); n.push(outward(pt)); ws.push(w * lerp(0.55, 1, q)); ts.push(t); }
    const l = Math.hypot(e[0], e[2] + 0.01), d: V3 = [e[0] / l, 0, (e[2] + 0.01) / l]; for (let i = 1; i <= D; i++) { const q = i / D, o = Math.sin(q * 2.4) * 0.006 - curl * q * q; p.push([e[0] + d[0] * o, lerp(e[1], CHIN + bottom, q), e[2] + d[2] * o]); n.push(d); const f = (1 - q ** 4) ** 0.6; ws.push(w * f + 0.0008); ts.push(t * f + 0.0006); } b.sweep(p, n, ws, ts, H, shade(hc, k), { seg: 6 }); };
  const fringe = (n: number, half: number, y: number, sweep: number, w: number, lift: number) => { for (let i = 0; i < n; i++) { const q = n > 1 ? (i / (n - 1)) * 2 - 1 : 0, a = q * half, e = clamp(a + sweep * (0.6 + r() * 0.5), -1.2, 1.2), thin = !lod && i % 3 === 1, yy = y + Math.abs(q) * -0.005 + (thin ? 0.012 : 0) + (r() - 0.5) * 0.016; lock(a * 0.62, 0.3 + r() * 0.12, e, angleAt(e, yy), thick(0.4) - 0.004, lift + (thin ? 0.0035 : 0) + r() * 0.0025, w * (thin ? 0.6 : 1 + r() * 0.35), 0.006, 0.88 + r() * 0.3); } };
  if (st === 0) {
    fringe(lod === 0 ? 13 : lod === 1 ? 4 : 0, 0.95, 0.16, 0.34, lod ? 0.026 : 0.0165, 0.006); if (lod) return;
    for (let i = 0; i < 20; i++) { const a = i * 2.4 + r() * 0.5, t0 = 0.12 + r() * 0.5; lock(a, t0, a + 0.35, t0 + 0.5 + r() * 0.2, 0.017, 0.026 - t0 * 0.008 + r() * 0.003, 0.013 + r() * 0.005, 0.0065, 0.88 + r() * 0.3); } // 头顶打碎
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) lock(s * (0.95 + i * 0.13), 0.8, s * (1.12 + i * 0.07), angleAt(s * (1.12 + i * 0.07), 0.112 + i * 0.006), 0.013, 0.003, 0.012, 0.005, 0.86 + r() * 0.2);
    for (let i = 0; i < 9; i++) { const a = Math.PI + (i / 8 - 0.5) * 2; lock(a, 0.95, a, angleAt(a, 0.056 + Math.abs(i - 4) * 0.006 + r() * 0.006), 0.014, 0.004, 0.015, 0.006, 0.86 + r() * 0.2); }
  } else if (st === 2) {
    const n = lod === 0 ? 10 : lod === 1 ? 4 : 2; for (const s of [-1, 1]) for (let i = 0; i < n; i++) { const a = lerp(1.0, 3.02, n > 1 ? i / (n - 1) : 0); fall(s * a, -0.048 + 0.03 * smooth(1.5, 0.95, a) + (lod ? 0 : r() * 0.012), lod ? 0.034 : 0.0215, lod ? 0.014 : 0.0095, 0.0155 + (lod ? 0 : (i % 2) * 0.003), 0.88 + r() * 0.24, 0.016); }
    b.grid(lod ? 8 : 18, 2, (u, v) => { const a = lerp(1.15, Math.PI * 2 - 1.15, u), p = scalp(angleAt(a, 0.115), a, 0.009), k = lerp(0.9, 1, v); return [p[0] * k, lerp(CHIN - 0.03, p[1] + 0.02, v), p[2] * k]; }, H, shade(hc, 0.7), true); // 内层，挡住脖子后面的空隙
    fringe(lod === 0 ? 13 : lod === 1 ? 4 : 0, 0.86, 0.151, 0.1, lod ? 0.026 : 0.016, 0.006);
  } else {
    if (lod < 2) fringe(lod === 0 ? 12 : 4, 0.84, 0.156, st === 3 ? 0.3 : -0.26, lod ? 0.024 : 0.0155, 0.006);
    if (!lod) { for (const s of [-1, 1]) for (let i = 0; i < 2; i++) { const a = s * (1.0 + i * 0.1), e = scalp(angleAt(a, 0.135), a, 0.006), p: V3[] = [scalp(0.75, a * 0.9, 0.012), scalp(angleAt(a, 0.165), a, 0.009), e, [e[0] * 1.02, CHIN + 0.095, e[2] + 0.004], [e[0] * 0.99, CHIN + 0.056 + i * 0.012, e[2] + 0.007]]; b.sweep(p, p.map(outward), [0.006, 0.009, 0.0075, 0.005, 0.0008], [0.004, 0.004, 0.0035, 0.003, 0.0006], H, shade(hc, 0.95 + i * 0.12), { seg: 6 }); }
      for (let i = 0; i < 16; i++) { const a = 0.5 + (i / 15) * (Math.PI * 2 - 1), bk = st === 3 ? 0.95 : 0.42, e = Math.PI + (a - Math.PI) * 0.12, t1 = Math.min(angleAt(a, table(line, a > Math.PI ? Math.PI * 2 - a : a, 1) + 0.014), 1.9), p0 = scalp(t1, a, 0.004), p2 = scalp(bk, e, 0.013), p: V3[] = [], n: V3[] = []; for (let k = 0; k <= 5; k++) { const q = k / 5, v = new THREE.Vector3(...p0).lerp(new THREE.Vector3(...p2), q), d = v.clone().sub(new THREE.Vector3(0, CHIN + HC.y, HC.z)), th = Math.acos(clamp(d.y / d.length(), -1, 1)), pt = scalp(th, Math.atan2(d.x, d.z), lerp(0.004, 0.0135, Math.min(1, q * 2))); p.push(pt); n.push(outward(pt)); } b.sweep(p, n, [0.001, 0.011, 0.014, 0.014, 0.011, 0.006], [0.001, 0.003, 0.0035, 0.0035, 0.004, 0.004], H, shade(hc, 0.9 + (i % 3) * 0.1), { seg: 6 }); } } // 向后梳拢的发束
    if (st === 3) {
      const Tl: W = lod ? H : [B.tail, B.tail], ty = CHIN + 0.187, strands = lod ? 1 : 6; if (!lod) { b.kind = K.cloth; b.geo(new THREE.TorusGeometry(0.0165, 0.0065, 7, 14), H, 0xc23a4a, new THREE.Matrix4().compose(new THREE.Vector3(0, ty, -0.126), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 0, 0)), new THREE.Vector3(1, 1, 1.2))); b.kind = K.hair; }
      for (let i = 0; i < strands; i++) { const q = (i / strands) * Math.PI * 2, ox = lod ? 0 : Math.cos(q), oz = lod ? 0 : Math.sin(q), ln = 0.235 - (lod ? 0 : (i % 3) * 0.018), k = lod ? 2.1 : 1, prof = [[0, 0, 0.35], [0.016, 0.026, 0.75], [-0.022, 0.047, 1], [-0.08, 0.052, 1.1], [-0.15, 0.043, 0.95], [-ln, 0.034, 0.12]].filter((_, j) => !lod || j % 2 === 1 || j === 0); b.sweep(prof.map(([y, z, f]): V3 => [ox * 0.0145 * f, ty + y, -0.122 - z + oz * 0.012 * f]), prof.map((): V3 => (lod ? [0, 0.3, -1] : [ox * 0.6, 0.2, oz - 0.4])), prof.map((v) => 0.0165 * v[2] * k), prof.map((v) => 0.0105 * v[2] * k), Tl, shade(hc, 0.9 + (i % 3) * 0.11), { seg: 7 }); }
    } else {
      const c = new THREE.Vector3(0, CHIN + 0.268, -0.055), R = 0.043; b.geo(lod ? new THREE.SphereGeometry(R, 6, 4) : new THREE.SphereGeometry(R * 0.93, 14, 10), H, hc, new THREE.Matrix4().makeScale(1.08, 0.86, 1.08).setPosition(c)); if (lod) return;
      for (let i = 0; i < 5; i++) { const p: V3[] = [], n: V3[] = [], ph = i * 1.257; for (let k = 0; k <= 9; k++) { const q = k / 9, e = lerp(-0.75, 1.2, q), a = ph + q * 3.4, d = new THREE.Vector3(Math.cos(a) * Math.cos(e), Math.sin(e) * 0.82, Math.sin(a) * Math.cos(e)); p.push([c.x + d.x * R * 1.06, c.y + d.y * R, c.z + d.z * R * 1.06]); n.push([d.x, d.y, d.z]); } b.sweep(p, n, p.map((_, k) => 0.0125 * Math.sin((k / 9) * Math.PI) ** 0.5 + 0.0005), p.map((_, k) => 0.005 * Math.sin((k / 9) * Math.PI) ** 0.5 + 0.0005), H, shade(hc, 0.88 + (i % 3) * 0.13), { seg: 6 }); }
      b.kind = K.cloth; b.geo(new THREE.TorusGeometry(0.031, 0.006, 6, 16).rotateX(Math.PI / 2), H, 0x2f3a52, new THREE.Matrix4().setPosition(0, c.y - 0.029, c.z + 0.002));
    }
  }
}
function buildCap(b: Mesher) { // 作训帽
  const H: W = [B.head, B.head], c = 0x66743f, y = CHIN; b.kind = K.camo;
  b.loft([{ c: [0, y + 0.166, -0.006], rx: 0.0965, rz: 0.108, rb: 0.112, w: H, col: c, lod: 0 }, { c: [0, y + 0.17, -0.006], rx: 0.0995, rz: 0.1115, rb: 0.1155, w: H, col: c }, { c: [0, y + 0.194, -0.006], rx: 0.0995, rz: 0.111, rb: 0.115, w: H, col: c, lod: 0 }, { c: [0, y + 0.196, -0.006], rx: 0.0975, rz: 0.109, rb: 0.113, w: H, col: c, lod: 0 }, { c: [0, y + 0.25, -0.01], rx: 0.1, rz: 0.106, rb: 0.112, w: H, col: c }, { c: [0, y + 0.263, -0.012], rx: 0.0965, rz: 0.101, rb: 0.108, w: H, col: c, lod: 1 }, { c: [0, y + 0.269, -0.012], rx: 0.085, rz: 0.088, rb: 0.095, w: H, col: c, lod: 0 }], 26, { capB: true });
  b.grid(b.lod ? 5 : 16, b.lod ? 1 : 3, (u, v) => { const a = (u * 2 - 1) * 1.12, k = 1 - v, reach = 0.058 * Math.cos(a * 1.28) ** 0.8 * k; return [Math.sin(a) * (0.098 + reach * 0.35), y + 0.176 - k * 0.017 - (a * a) * 0.011, -0.006 + Math.cos(a) * 0.11 + reach]; }, H, c, true);
  if (!b.lod) { b.kind = K.hard; b.patch([...Array(10)].map((_, i): [number, number] => { const q = Math.PI / 2 + (i / 10) * Math.PI * 2, r = i % 2 ? 0.0046 : 0.011; return [Math.cos(q) * r, 0.222 + Math.sin(q) * r]; }), [0, 0.222], (x, yy) => [x, y + yy, 0.1035 - (x * x) * 6], H, 0xc22a2a); }
}

// ---------------------------------------------------------------- 衣着
type Body = (y: number) => { x: number; f: number; k: number; c: number };
const TORSO = [ // y, 半宽, 前, 后
  [0.845, 0.171, 0.118, 0.123], [0.9, 0.168, 0.117, 0.121], [0.96, 0.155, 0.111, 0.109], [1.03, 0.142, 0.107, 0.095], [1.1, 0.141, 0.108, 0.095], [1.18, 0.146, 0.112, 0.101], [1.26, 0.153, 0.115, 0.107], [1.33, 0.158, 0.112, 0.109], [1.38, 0.158, 0.104, 0.106], [1.415, 0.151, 0.092, 0.1], [1.442, 0.133, 0.079, 0.089], [1.464, 0.105, 0.066, 0.075], [1.482, 0.073, 0.056, 0.062],
];
function buildClothes(b: Mesher, L: Look, fem: boolean, steering: boolean) {
  const lod = b.lod, S = L.slim, nk = fem ? 0.89 : 1, hood = L.top === 'hoodie', camo = L.top === 'camo', shirt = L.top === 'shirt', tc = L.topCol, bulk = hood ? 1.1 : camo ? 1.05 : shirt ? 1.02 : 1, cloth = camo ? K.camo : K.cloth, trim = hood ? shade(tc, 0.82) : L.topCol2 === tc ? 0xf4f4f0 : L.topCol2, ringer = L.top === 'tee' && (L.topCol2 >> 3) % 3 !== 0, sd = (L.topCol2 & 255) * 0.13;
  const body: Body = (y) => { const w = fem ? 1 - 0.07 * bump(y - 1.07, 0.09) + 0.035 * bump(y - 0.88, 0.07) : 1, up = smooth(1.49, 1.44, y), g = lerp(1, bulk, up); return { x: table(TORSO, y, 1, true) * lerp(nk, S, up) * w * g, f: table(TORSO, y, 2, true) * g * lerp(nk, fem ? 0.98 : 1, up), k: table(TORSO, y, 3, true) * g * lerp(nk, 1, up), c: y > 1.4 ? (y - 1.4) * -0.05 : 0.003 }; };
  const tw = (y: number): W => (y < 0.94 ? [0, 0] : y < 1.12 ? [0, 1, smooth(0.94, 1.12, y)] : y < 1.32 ? [1, 2, smooth(1.12, 1.32, y)] : y < 1.45 ? [2, 2] : [2, 3, clamp((y - 1.45) * 6, 0, 0.25)]), TILT = -0.32, tilt = (y: number) => TILT * smooth(1.4, 1.48, y);
  const ring = (y: number, col: number, l?: Lod, k = 1, d = 0): Ring => { const q = body(y); return { c: [0, y, q.c], rx: q.x * k + d, rz: q.f * k + d, rb: q.k * k + d, w: tw(y), col, pow: lerp(0.88, 1, smooth(1.36, 1.46, y)), lod: l, tilt: tilt(y) }; };
  const folds = (a: number, y: number) => (0.0022 * Math.sin(a * 5 + y * 26 + sd) + 0.0018 * Math.sin(a * 3 - y * 41 + sd * 2)) * smooth(1.42, 1.2, y) + 0.003 * Math.sin(a * 7 + sd) * smooth(0.98, 0.86, y);
  /** 躯干表面上的点：给定 x、y，前或后 */
  const on = (x: number, y: number, off = 0.003, back = false): V3 => { const q = body(y), e = 2 / lerp(0.88, 1, smooth(1.36, 1.46, y)), z = (1 - Math.min(0.98, Math.abs(x) / q.x) ** e) ** (1 / e) * (back ? -q.k : q.f); return [x, y + tilt(y) * z, q.c + z + (back ? -off : off)]; };
  b.kind = cloth; const hem = hood ? 0.872 : shirt ? 0.838 : camo ? 0.85 : 0.852;
  const lower: Ring[] = hood ? [ring(hem + 0.02, trim, 0, 0.88), ring(hem, trim, undefined, 0.93), ring(hem + 0.045, trim, 0, 0.94), ring(hem + 0.045, tc, 0, 0.945), ring(hem + 0.062, tc, 1, 1.03)] : [ring(hem + 0.03, shade(tc, 0.55), 0, 0.95), ring(hem + 0.002, shade(tc, 0.8), 0, 0.98), ring(hem, tc, undefined, 1, 0.002), ring(hem + 0.012, shade(tc, 0.93), 0, 1, 0.002), ring(hem + 0.014, tc, 0, 1, 0.001)];
  const neck: Ring[] = [ring(1.464, tc, 1), ring(1.48, tc)]; const torso = b.loft([...lower, ...[0.96, 1.0, 1.04, 1.08, 1.13, 1.18, 1.23, 1.28, 1.33, 1.37, 1.4, 1.42, 1.442].map((y, i) => ring(y, tc, i === 2 || i === 7 || i === 10 ? undefined : i === 5 || i === 9 || i === 12 ? 1 : 0)), ...neck], 28, { disp: folds, capB: lod > 0 });
  // 领口
  if (!lod && (L.top === 'tee' || hood)) { const nc = L.top === 'tee' ? (ringer ? trim : shade(tc, 0.86)) : shade(tc, 0.88), R = (y: number, r: number, k: number): Ring => ({ c: [0, y, -0.005], rx: r * nk, rz: r * 0.9 * k * nk, rb: r * 0.92 * nk, w: tw(1.47), col: nc, tilt: TILT }); b.loft([R(1.473, 0.079, 1), R(1.483, 0.0755, 1), R(1.489, 0.068, 1), R(1.486, 0.063, 1), R(1.462, 0.06, 1)], 24); }
  if (shirt || camo) { // 翻领、门襟和纽扣
    const cc = shirt ? shade(tc, 1.06) : tc, gap = 0.2, prof = [[1.462, 0.069], [1.5, 0.0625], [1.508, 0.0645], [1.506, 0.0705], [1.482, 0.097]];
    if (lod < 2) b.grid(lod ? 7 : 30, lod ? 2 : 4, (u, v) => { const a = lerp(gap, Math.PI * 2 - gap, u), j = lod ? [0, 2, 4][Math.round(v * 2)] : Math.round(v * 4), tip = Math.min(1, bump(a - gap, 0.42) + bump(Math.PI * 2 - gap - a, 0.42)), last = j === 4 ? 1 : 0, r = (prof[j][1] + last * tip * 0.01) * nk, z = Math.cos(a) * r * 0.92; return [Math.sin(a) * r, prof[j][0] - last * tip * 0.026 + TILT * z * 1.05, z - 0.003]; }, tw(1.47), cc, true);
    if (!lod) { b.grid(2, 16, (u, v) => { const y = lerp(hem + 0.004, 1.462, v), a = Math.PI / 2; return on((0.5 - u) * -0.03, y, 0.0024 + folds(a, y) * 0.9 + (u === 0.5 ? 0.0006 : 0)); }, (_, v) => tw(lerp(hem, 1.462, v)), shade(tc, 1.05)); b.kind = K.hard; for (let i = 0; i < 6; i++) { const y = 0.9 + i * 0.098; b.geo(new THREE.SphereGeometry(0.0052, 8, 5), tw(y), camo ? 0x3a4028 : lum(tc) > 0.6 ? 0xd9d5cc : 0xf6f4ee, new THREE.Matrix4().makeScale(1, 1, 0.45).setPosition(...on(0, y, 0.0045 + folds(Math.PI / 2, y)))); } b.kind = cloth;
      const pk = (cx: number, cy: number, w: number, h: number, off: number, col: number) => b.grid(6, 5, (u, v) => { const x = cx + (u - 0.5) * w, y = cy + (v - 0.5) * h, a = Math.atan2(0.1, x); return on(x, y, (v === 0 || v === 1 || u === 0 || u === 1 ? 0 : off) + 0.0008 + folds(a, y)); }, (_, v) => tw(cy + (v - 0.5) * h), col);
      pk(0.07 * S, 1.29, 0.075, 0.088, 0.0045, shade(tc, 0.97)); if (camo) { pk(-0.07 * S, 1.29, 0.075, 0.088, 0.0045, tc); for (const s of [-1, 1]) pk(s * 0.07 * S, 1.325, 0.082, 0.026, 0.008, tc); } }
  }
  if (camo) { b.kind = K.cloth; const bt = (y: number, l?: Lod): Ring => ({ ...ring(y, 0x2f2a1c, l, 1, 0.005), pow: 0.88 }); b.loft([bt(0.955), bt(0.958, 0), bt(0.993, 0), bt(0.996)], 24); if (!lod) { b.kind = K.hard; b.geo(new THREE.BoxGeometry(0.052, 0.036, 0.007), [0, 1, 0.2], 0xb89a48, new THREE.Matrix4().setPosition(...on(0, 0.9755, 0.007))); } }
  if (hood) {
    const p: V3[] = [], n: V3[] = [], w: number[] = [], t: number[] = [], M = lod === 0 ? 14 : 5; for (let i = 0; i <= M; i++) { const a = lerp(0.42, Math.PI * 2 - 0.42, i / M), bk = smooth(1.2, Math.PI, a > Math.PI ? Math.PI * 2 - a : a), r = 0.079 + bk * 0.024; p.push([Math.sin(a) * r, 1.468 + 0.018 * Math.sin(Math.min(1, bk * 1.3) * Math.PI) - 0.022 * bk + (1 - bk) * -0.016 * Math.max(0, Math.cos(a)), Math.cos(a) * r * 0.86 - 0.006]); n.push([Math.sin(a) * 0.75, 0.75, Math.cos(a) * 0.75]); w.push(lerp(0.017, 0.056, bk)); t.push(lerp(0.0105, 0.024, bk)); }
    b.sweep(p, n, w, t, [2, 2], (i) => shade(tc, i % 2 || lod ? 0.97 : 0.94), { seg: 10 });
    if (!lod) { b.grid(10, 5, (u, v) => { const y = lerp(0.935, 1.055, v), x = (u * 2 - 1) * lerp(0.105, u < 0.001 || u > 0.999 ? 0.062 : 0.068, smooth(0.25, 1, v)) * S; return on(x, y, (u === 0 || u === 1 || v === 0 ? 0.0015 : v === 1 ? 0.004 : 0.011) + folds(Math.atan2(0.1, x), y)); }, (_, v) => tw(lerp(0.935, 1.055, v)), shade(tc, 0.94)); for (const s of [-1, 1]) { const q: V3[] = [on(s * 0.028, 1.455, 0.014), on(s * 0.031, 1.42, 0.007), on(s * 0.032, 1.36, 0.005), on(s * 0.03, 1.315, 0.006)]; b.sweep(q, q.map((): V3 => [0, 0, 1]), [0.0028, 0.0028, 0.0028, 0.0034], [0.0028, 0.0028, 0.0028, 0.0034], [2, 2], (i) => (i === 3 ? 0x8a8a8a : 0xf0eee8), { seg: 5 }); } }
  }
  if (L.top === 'tee' && !lod && (L.topCol2 >> 2) % 2 && L.bag === null) for (const [y0, h, w] of [[1.296, 0.03, 0.13], [1.262, 0.008, 0.13], [1.245, 0.008, 0.085]]) b.grid(8, 2, (u, v) => { const x = (u - 0.5) * w, y = y0 + (v - 0.5) * h; return on(x, y, 0.0024 + folds(Math.atan2(0.1, x), y)); }, tw(y0), trim); // 胸前印花

  // 手臂与手
  const long = L.top !== 'tee', am = fem ? 0.89 : 1, inset = (1 - S) * 0.2; for (const [s, u, f, h] of [[1, B.armL, B.foreL, B.handL], [-1, B.armR, B.foreR, B.handR]] as const) {
    const sh = WORLD[u], el = WORLD[f], wr = WORLD[h], X = (x: number) => s * (Math.abs(x) - inset), at = (a: THREE.Vector3, c: THREE.Vector3, t: number): V3 => [X(lerp(a.x, c.x, t)), lerp(a.y, c.y, t), lerp(a.z, c.z, t)], side: [number, number] = [s, 0], sl = hood ? 1.13 : camo ? 1.08 : 1;
    const cap: Ring[] = ([[0, 0.1, 1.392, 0.05, 0.064, 0.1, 0], [22, 0.138, 1.393, 0.0535, 0.0655, 0.32, 2], [48, 0.163, 1.384, 0.0555, 0.0645, 0.6, 1], [70, 0.177, 1.363, 0.0555, 0.062, 0.82, 0], [88, 0.183, 1.332, 0.0545, 0.06, 0.96, 2]] as const).map(([d, x, y, rx, rz, w, l]) => { const q = (d * Math.PI) / 180; return { c: [X(x), y, -0.004], rx: rx * am * sl, rz: rz * am * sl, w: [2, u, w], col: tc, u: [s * Math.sin(q), Math.cos(q)], lod: l as Lod }; });
    const sf = (a: number, y: number) => 0.0022 * Math.sin(a * 3 + y * 55 + sd) * smooth(1.36, 1.24, y); let sleeve: [number, number]; b.kind = cloth;
    if (!long) { const e = at(sh, el, 0.62), hc2 = ringer ? trim : shade(tc, 0.92), R = (dy: number, k: number, col: number, l?: Lod): Ring => ({ c: [e[0], e[1] + dy, e[2]], rx: 0.061 * am * k, rz: 0.0665 * am * k, w: [u, u], col, u: side, lod: l }); sleeve = b.loft([...cap, { c: at(sh, el, 0.42), rx: 0.0565 * am, rz: 0.062 * am, w: [u, u], col: tc, u: side, lod: 0 }, R(0.016, 0.995, tc, 1), R(0.016, 1, hc2, 1), R(0, 1.02, lod === 2 ? tc : hc2), R(0.001, 0.96, shade(hc2, 0.8), 0), R(0.03, 0.88, shade(tc, 0.5), 0)], 18, { disp: sf }); }
    else {
      const cf = hood ? trim : shirt ? shade(tc, 1.04) : tc, A = (t: number, r: number, k: number, l?: Lod): Ring => ({ c: at(sh, el, t), rx: r * am * sl, rz: r * 1.08 * am * sl, w: [u, f, k], col: tc, u: side, lod: l }), F = (t: number, r: number, k: number, l?: Lod, col = tc): Ring => ({ c: at(el, wr, t), rx: r * am * sl, rz: r * 1.12 * am * sl, w: k < 1 ? [u, f, k] : [f, f], col, u: side, lod: l }), c0 = hood ? 0.029 : 0.0325;
      sleeve = b.loft([...cap, A(0.42, 0.0515, 0, 0), A(0.6, 0.049, 0, 1), A(0.78, 0.0475, 0.12, 0), A(0.9, 0.0465, 0.3, 0), A(1, 0.046, 0.5), F(0.09, 0.046, 0.7, 0), F(0.2, 0.0455, 0.88, 0), F(0.4, 0.0425, 1, 1), F(0.62, 0.0395, 1, 0), F(0.78, hood ? 0.0395 : 0.036, 1, 0), F(0.83, c0 * 1.08, 1, 0), F(0.83, c0 * 1.09, 1, 0, cf), F(0.985, c0, 1, undefined, cf), F(0.985, c0 * 0.88, 1, 0, shade(cf, 0.75)), F(0.9, c0 * 0.8, 1, 0, shade(cf, 0.5))], 18, { disp: (a, y) => sf(a, y) + 0.0028 * bump(y - el.y, 0.05) * Math.sin(y * 130 + a * 2) });
    }
    b.weld(torso, sleeve, 0.045); b.kind = K.skin; const sk = L.skin, q = (c: V3, rx: number, rz: number, w: W, l?: Lod): Ring => ({ c, rx: rx * am, rz: rz * am, w, col: sk, u: side, lod: l });
    const hx = steering ? wr.x : X(wr.x), hy = (d: number) => wr.y - d, HW: W = [h, h], arm: Ring[] = long ? [q(at(el, wr, 0.86), 0.022, 0.028, [f, f], 0)] : [q(at(sh, el, 0.45), 0.0425, 0.045, [u, u]), q(at(sh, el, 0.75), 0.0385, 0.041, [u, f, 0.1], 0), q(at(sh, el, 0.92), 0.0365, 0.0385, [u, f, 0.35], 0), q(at(el, wr, 0.04), 0.0365, 0.039, [u, f, 0.62], 1), q(at(el, wr, 0.2), 0.0375, 0.042, [u, f, 0.9], 0), q(at(el, wr, 0.4), 0.0345, 0.0395, [f, f], 1), q(at(el, wr, 0.7), 0.0255, 0.031, [f, f], 0)];
    b.loft([...arm, q(at(el, wr, 0.93), 0.02, 0.0265, [f, h, 0.2]), q([hx, hy(0.008), wr.z + 0.001], 0.0185, 0.0265, [f, h, 0.7], 0), q([hx, hy(0.028), wr.z + 0.003], 0.0175, 0.032, HW, 0), q([hx - s * 0.001, hy(0.055), wr.z + 0.003], 0.0165, 0.0385, HW), q([hx - s * 0.002, hy(0.079), wr.z + 0.002], 0.0135, 0.039, HW, 0), q([hx - s * 0.003, hy(0.09), wr.z + 0.002], 0.009, 0.035, HW, 0), ...(lod ? [q([hx - s * 0.012, hy(0.155), wr.z + 0.002], 0.008, 0.024, HW)] : [])], 14, { capB: true });
    if (steering) {
      // 四指绕过方向盘圆管，拇指从内侧扣住。横截面沿折弯后的指节转动。
      const finger = (z:number, r:number, path:number[][]) => {
        const centers: V3[] = path.map(([x,d]) => [hx-s*x,hy(d),wr.z+z]);
        const axes: V3[] = path.map((_,i) => {
          const a = path[Math.max(0,i-1)], e = path[Math.min(path.length-1,i+1)];
          const dx = e[0]-a[0], dy = e[1]-a[1], l = Math.hypot(dx,dy);
          return [s*dy/l,-dx/l,0];
        });
        const radii = path.map((_,i) => r*(i===path.length-1 ? .48 : 1));
        b.sweep(centers,axes,radii,radii,HW,sk,{seg:8});
      };
      for (let i=0;i<4;i++) finger((.028-i*.017)*am,.0084*am,[
        [0,.078],[.004,.094],[.017,.103],[.036,.103],[.051,.094],[.056,.082],[.055,.073+i*.003],
      ]);
      finger(.032*am,.011*am,[[.002,.023],[.015,.039],[.034,.046],[.049,.052],[.053,.06]]);
    } else if (!lod) {
      ([[0.0275, 0.06, 0.0079], [0.0095, 0.068, 0.0082], [-0.0085, 0.063, 0.0078], [-0.0255, 0.049, 0.0069]] as const).forEach(([z, ln, r], i) => { const c = 1 + i * 0.12, pts = [[0, 0.076], [0.001, 0.09], [0.0035 * c, 0.09 + ln * 0.36], [0.0095 * c, 0.09 + ln * 0.7], [0.0165 * c, 0.09 + ln * 0.95], [0.0185 * c, 0.09 + ln]]; b.sweep(pts.map(([x, d]): V3 => [hx - s * (0.002 + x), hy(d), wr.z + 0.002 + z * am * (1 - d * 0.6)]), pts.map((): V3 => [s, 0, 0]), [1.02, 1.05, 1, 0.94, 0.8, 0.32].map((k) => k * r * am), [0.95, 1, 0.96, 0.9, 0.75, 0.3].map((k) => k * r * am), HW, (j) => (j > 3 ? mix(sk, 0xe08a78, 0.16) : sk), { seg: 6 }); });
      const th = [[0.002, 0.02, 0.018], [0.007, 0.042, 0.036], [0.012, 0.064, 0.0455], [0.016, 0.083, 0.047], [0.017, 0.09, 0.046]]; b.sweep(th.map(([x, d, z]): V3 => [hx - s * x, hy(d), wr.z + z * am]), th.map((): V3 => [s, 0, 0.5]), [0.0125, 0.0115, 0.0098, 0.0085, 0.0035].map((v) => v * am), [0.0125, 0.0112, 0.0092, 0.0075, 0.003].map((v) => v * am), HW, sk, { seg: 6 });
    }
  }
  buildLegs(b, L, fem);
  if (L.bag !== null) buildBag(b, L.bag, (x, y, off, back) => on(x * S, y, off, back), body);
}

function buildLegs(b: Mesher, L: Look, fem: boolean) {
  const lod = b.lod, S = L.slim, full = L.bottom === 'pants' || L.bottom === 'camo', skirt = L.bottom === 'skirt', bc = L.botCol, cloth = L.bottom === 'camo' ? K.camo : K.cloth, g = fem ? 0.94 : 1, hip = fem ? 1.04 : 1; b.kind = cloth;
  const P = (y: number, rx: number, rz: number, rb: number, l?: Lod): Ring => ({ c: [0, y, -0.002], rx: rx * S * hip, rz, rb, w: [0, 0], col: skirt ? shade(bc, 0.45) : bc, pow: 0.9, lod: l }), pelvis = b.loft([P(0.985, 0.128, 0.09, 0.084), P(0.93, 0.138, 0.095, 0.094, 0), P(0.88, 0.147, 0.098, 0.1), P(0.845, 0.144, 0.094, 0.098, 1), P(0.815, 0.12, 0.08, 0.084, 0), P(0.795, 0.07, 0.052, 0.056)], 24, { capB: true });
  for (const [s, t, sh, ft] of [[1, B.legL, B.shinL, B.footL], [-1, B.legR, B.shinR, B.footR]] as const) {
    const x = s * 0.09, xt = s * (S < 1 ? 0.081 : 0.087), ky = WORLD[sh].y, u: [number, number] = [s, 0], R = (y: number, rx: number, rz: number, rb: number, w: W, col: number, l?: Lod, cx = x): Ring => ({ c: [cx, y, y < 0.5 ? -0.004 : 0], rx, rz, rb, w, col, u, lod: l }); let leg: [number, number] | null = null; b.kind = cloth;
    if (full) {
      const fold = (a: number, y: number) => 0.0035 * smooth(0.24, 0.1, y) * Math.sin(y * 170 + Math.sin(a) * 1.8) + 0.0022 * bump(y - ky, 0.07) * Math.sin(y * 120 + a * 2) + 0.0018 * Math.sin(a * 3 + y * 17 + s) * smooth(0.9, 0.75, y);
      leg = b.loft([R(0.875, 0.063, 0.082, 0.085, [0, t, 0.3], bc, 2, xt), R(0.83, 0.075, 0.091, 0.096, [0, t, 0.6], bc, 1, xt), R(0.78, 0.0785 * g, 0.09, 0.094, [0, t, 0.88], bc, 0, xt), R(0.72, 0.0755 * g, 0.085, 0.087, [t, t], bc, 0), R(0.64, 0.071 * g, 0.079, 0.08, [t, t], bc, 1), R(0.57, 0.066 * g, 0.073, 0.073, [t, sh, 0.08], bc, 0), R(0.525, 0.0635 * g, 0.071, 0.069, [t, sh, 0.25], bc, 0), R(ky, 0.062 * g, 0.07, 0.066, [t, sh, 0.5], bc), R(0.445, 0.0605 * g, 0.066, 0.066, [t, sh, 0.75], bc, 0), R(0.4, 0.0595 * g, 0.062, 0.067, [t, sh, 0.92], bc, 0), R(0.33, 0.0575 * g, 0.059, 0.066, [sh, sh], bc, 1), R(0.25, 0.0545 * g, 0.057, 0.062, [sh, sh], bc, 0), R(0.19, 0.0525 * g, 0.056, 0.059, [sh, sh], bc, 0), R(0.155, 0.0525 * g, 0.057, 0.058, [sh, sh], bc, 0), R(0.125, 0.0525 * g, 0.059, 0.058, [sh, ft, 0.1], bc, 0), R(0.098, 0.053 * g, 0.061, 0.067, [sh, ft, 0.35], bc, 0), R(0.066, 0.0535 * g, 0.064, 0.077, [sh, ft, 0.6], bc), R(0.067, 0.049 * g, 0.058, 0.071, [sh, ft, 0.6], shade(bc, 0.7), 0), R(0.1, 0.044 * g, 0.052, 0.048, [sh, ft, 0.3], shade(bc, 0.4), 0)], 18, { disp: fold });
    } else {
      if (!skirt) { const fold = (a: number, y: number) => 0.003 * Math.sin(a * 3 + y * 30 + s) * smooth(0.86, 0.6, y); leg = b.loft([R(0.875, 0.063, 0.082, 0.085, [0, t, 0.3], bc, 2, xt), R(0.83, 0.076, 0.092, 0.096, [0, t, 0.6], bc, 1, xt), R(0.78, 0.081, 0.093, 0.096, [0, t, 0.88], bc, 0, xt), R(0.7, 0.0815, 0.09, 0.091, [t, t], bc, 1), R(0.62, 0.082, 0.09, 0.09, [t, t], bc, 0), R(0.565, 0.083, 0.091, 0.09, [t, sh, 0.04], bc, 0), R(0.548, 0.0835, 0.0915, 0.0905, [t, sh, 0.06], shade(bc, 0.92), 0), R(0.53, 0.0835, 0.0915, 0.0905, [t, sh, 0.08], bc), R(0.531, 0.079, 0.087, 0.086, [t, sh, 0.08], shade(bc, 0.7), 0), R(0.6, 0.07, 0.078, 0.078, [t, t], shade(bc, 0.35), 0)], 18, { disp: fold }); }
      else if (!lod) { const dk = shade(bc, 0.45); leg = b.loft([R(0.875, 0.06, 0.078, 0.08, [0, t, 0.3], dk, 2, xt), R(0.83, 0.07, 0.081, 0.086, [0, t, 0.6], dk, 2, xt), R(0.77, 0.069 * g, 0.076, 0.078, [0, t, 0.9], dk), R(0.69, 0.063 * g, 0.074, 0.074, [t, t], dk), R(0.688, 0.055 * g, 0.064, 0.064, [t, t], dk)], 16); } // 裙下的安全裤
      b.kind = K.skin; const k = L.skin, sock = 0xf0efea; b.loft([skirt ? R(0.74, 0.056 * g, 0.064, 0.064, [t, t], k) : R(0.8, 0.064 * g, 0.074, 0.078, [0, t, 0.92], k), R(0.7, (skirt ? 0.057 : 0.062) * g, 0.069, 0.069, [t, t], k, 0), R(0.6, 0.0555 * g, 0.063, 0.063, [t, t], k, 1), R(0.53, 0.0505 * g, 0.057, 0.053, [t, sh, 0.2], k, 0), R(0.5, 0.0495 * g, 0.0575, 0.049, [t, sh, 0.42], k), R(0.47, 0.048 * g, 0.056, 0.047, [t, sh, 0.62], k, 0), R(0.435, 0.0465 * g, 0.05, 0.05, [t, sh, 0.85], k, 0), R(0.37, 0.0475 * g, 0.046, 0.061, [sh, sh], k, 1), R(0.31, 0.0455 * g, 0.043, 0.058, [sh, sh], k, 0), R(0.23, 0.037 * g, 0.038, 0.045, [sh, sh], k, 0), R(0.16, 0.0305 * g, 0.034, 0.037, [sh, sh], k)], 16);
      // 袜口下缘收进鞋帮并跟随脚踝旋转，蹬地时不会从鞋侧穿出。
      b.kind = K.cloth; b.loft([
        R(.158,.032*g,.0355,.0385,[sh,sh],sock),
        R(.15,.0325*g,.036,.039,[sh,ft,.05],sock,0),
        R(.11,.03*g,.035,.036,[sh,ft,.4],sock,1,x+s*.002),
        R(.075,.026*g,.036,.035,[sh,ft,.9],sock,undefined,x+s*.005),
      ],14);
    }
    if (leg) b.weld(pelvis, leg, 0.04);
    // 运动鞋：鞋底、鞋面、鞋口、鞋带
    const F: W = [ft, ft], hw = fem ? 0.93 : 1, sole = lum(L.shoe) > 0.6 ? 0xdedbd2 : 0xf2f0ea, warp = (px: number, pz: number): [number, number] => { const q = clamp((pz + 0.12) / 0.24); return [px * lerp(0.8, 1.04, smooth(0.1, 0.65, q)) * hw + s * 0.005 * Math.sin(q * Math.PI), pz]; }, Z = (y: number, zf: number, zb: number, w: number, col: number, l?: Lod, pow = 0.86, sk = F): Ring => ({ c: [x, y, (zf + zb) / 2], rx: w, rz: (zf - zb) / 2, w: sk, col, pow, lod: l });
    b.kind = K.hard; b.loft([Z(0, 0.168, -0.07, 0.041, sole), Z(0.006, 0.177, -0.076, 0.0455, sole, 0), Z(0.02, 0.179, -0.077, 0.046, sole, 0), Z(0.029, 0.177, -0.076, 0.0455, sole)], 18, { capA: true, warp });
    b.kind = K.cloth; const up = shade(L.shoe, 0.97), acc = lum(L.shoe) > 0.6 ? 0x8f98a5 : shade(L.shoe, lum(L.shoe) < 0.05 ? 3 : 0.55); b.loft([Z(0.026, 0.173, -0.073, 0.0435, up), Z(0.04, 0.171, -0.0745, 0.0435, up, 0, 0.9), Z(0.053, 0.157, -0.0745, 0.0422, up, 1, 0.95), Z(0.066, 0.13, -0.0745, 0.0402, up, 0, 1), Z(0.079, 0.098, -0.0745, 0.0385, up, 0, 1), Z(0.092, 0.07, -0.07, 0.037, up, 1, 1), Z(0.104, 0.056, -0.0635, 0.0355, acc, 0, 1, [ft, sh, 0.15]), Z(0.108, 0.05, -0.061, 0.032, acc, 0, 1, [ft, sh, 0.15]), Z(0.09, 0.044, -0.055, 0.027, shade(acc, 0.5), undefined, 1, [ft, sh, 0.15])], 18, { warp, capB: true });
    if (!lod) { for (let i = 0; i < 4; i++) { const y = 0.0625 + i * 0.0092, z = 0.134 - i * 0.0195, w = 0.0165 + i * 0.001, cx = x + s * 0.003; b.sweep([[cx - w, y - 0.004, z - 0.006], [cx, y + 0.0045, z + 0.003], [cx + w, y - 0.004, z - 0.006]], [[0, 1, 0.6], [0, 1, 0.6], [0, 1, 0.6]], [0.003, 0.0032, 0.003], [0.0022, 0.0024, 0.0022], F, lum(L.shoe) > 0.6 ? 0xfafaf8 : 0xe8e6e0, { seg: 5 }); }
      for (const o of [-1, 1]) { const p = [[0.034, 0.068, 0.043], [0.047, 0.03, 0.0405], [0.064, 0, 0.0365], [0.079, -0.022, 0.0335]].map(([y, z, w]): V3 => [x + o * w * hw + s * 0.003, y, z]); b.sweep(p, p.map((): V3 => [o, 0.3, 0]), [0.0055, 0.006, 0.005, 0.003], [0.0018, 0.002, 0.002, 0.0015], F, acc, { seg: 5 }); } }
  }
  if (skirt) { // 百褶裙：左右两半分别跟着大腿走
    b.kind = K.cloth; const rows = lod === 0 ? 6 : lod === 1 ? 3 : 2, n = lod === 0 ? 64 : lod === 1 ? 10 : 6, pt = (u: number, v: number): V3 => { const a = (u * 2 - 1) * Math.PI, d = 1 - v, sa = Math.sin(a), ca = Math.cos(a), e = smooth(0.1, 1.15, d) * 0.4 + clamp((d - 0.12) / 0.88) * 0.6, pl = lod ? 0 : 0.0065 * smooth(0.12, 0.9, d) * (Math.abs(((u * 16) % 1) - 0.375) < 0.2 ? 1 : -1); return [sa * (lerp(0.139 * S * hip, 0.205, e) + pl), lerp(0.985, 0.585, d), ca * (lerp(ca > 0 ? 0.1 : 0.103, ca > 0 ? 0.128 : 0.165, e) + pl)]; };
    b.grid(n, rows, pt, (u, v) => { const p = pt(u, v), t = smooth(0.93, 0.79, p[1]) * (p[2] < 0 ? lerp(1, 0.6, clamp(-p[2] / 0.13)) : 1), k = smooth(-0.1, 0.1, p[0]); return lod ? [0, k > 0.5 ? B.legL : B.legR, t * Math.abs(k * 2 - 1)] : [0, B.legL, t * k, B.legR, t * (1 - k)]; }, (u, v) => (lod ? bc : shade(bc, (Math.abs(((u * 16) % 1) - 0.375) < 0.2 ? 1.04 : 0.8) * (v < 0.01 ? 0.92 : 1))), lod === 0);
  }
}

function buildBag(b: Mesher, bg: number, on: (x: number, y: number, off: number, back: boolean) => V3, body: Body) {
  const lod = b.lod, C: W = [2, 2], back = -body(1.25).k - 0.012, dk = shade(bg, 0.68); b.kind = K.cloth;
  const box = (list: number[][], front: number, x: number, dep: number, col: number) => b.loft(list.map(([y, w, d, l]): Ring => ({ c: [0, y, front - (dep * d) / 2], rx: x * w, rz: (dep * d) / 2, w: C, col, pow: 0.5, lod: l as Lod })), lod ? 12 : 28, { capA: true, capB: true });
  box([[1.012, 0.72, 0.6, 1], [1.022, 0.9, 0.86, 0], [1.045, 0.985, 0.98, 2], [1.12, 1, 1.03, 0], [1.24, 0.99, 1, 1], [1.33, 0.95, 0.92, 0], [1.385, 0.87, 0.8, 2], [1.42, 0.72, 0.64, 0], [1.437, 0.5, 0.45, 1]], back, 0.142, 0.135, bg);
  if (lod < 2) box([[1.04, 0.86, 0.7, 1], [1.05, 0.97, 0.95, 0], [1.1, 1, 1, 1], [1.17, 0.98, 0.95, 0], [1.205, 0.9, 0.7, 1], [1.215, 0.8, 0.4, 0]], back - 0.115, 0.108, 0.062, shade(bg, 0.86));
  const strap = (p: V3[], n: V3[], w: number, t: number, col: number) => b.sweep(p, n, p.map(() => w), p.map(() => t), C, col, { seg: 4 });
  if (!lod) { // 拉链、提手、织带标
    const arc: V3[] = [], an: V3[] = []; for (let i = 0; i <= 14; i++) { const q = (i / 14) * Math.PI, x = Math.cos(q) * 0.1355, y = 1.2 + Math.sin(q) ** 0.75 * 0.187; arc.push([x * (y > 1.33 ? 0.96 : 1.02), y, back - 0.078]); an.push([Math.cos(q), Math.sin(q), 0]); } strap(arc, an, 0.0035, 0.0035, dk);
    strap([[-0.078, 1.195, back - 0.162], [0, 1.199, back - 0.17], [0.078, 1.195, back - 0.162]], [[0, 0.5, -1], [0, 0.5, -1], [0, 0.5, -1]], 0.0028, 0.0025, dk); strap([[-0.03, 1.42, back - 0.02], [-0.022, 1.455, back - 0.018], [0.022, 1.455, back - 0.018], [0.03, 1.42, back - 0.02]], [[-1, 0.4, 0], [-0.4, 1, 0], [0.4, 1, 0], [1, 0.4, 0]], 0.008, 0.003, dk); b.patch([[0.02, 0.009], [-0.02, 0.009], [-0.02, -0.009], [0.02, -0.009]].map(([x, y]): [number, number] => [x, y]), [0, 0], (x, y) => [-x, 1.125 + y, back - 0.115 - 0.0645], C, 0xe8e4da);
  }
  if (lod < 2) for (const s of [-1, 1]) { // 肩带：扁带贴着后背、肩头和前胸
    const f = (x: number, y: number, o = 0.0055) => on(s * x, y, o, false), k = (x: number, y: number, o = 0.0055) => on(s * x, y, o, true), top = (x: number, z: number): V3 => { let lo = 1.4, hi = 1.49; for (let i = 0; i < 10; i++) { const m = (lo + hi) / 2, q = body(m), zz = z / (z > 0 ? q.f : q.k); if ((x / q.x) ** 2 + zz * zz < 1) lo = m; else hi = m; } return [s * x, lo + 0.0085 - 0.32 * z * 0.8, z]; };
    const p: V3[] = [k(0.062, 1.36, 0.012), k(0.068, 1.41, 0.008), top(0.076, -0.045), top(0.083, -0.012), top(0.088, 0.022), f(0.094, 1.415, 0.008), f(0.099, 1.375), f(0.104, 1.32), f(0.11, 1.26), f(0.117, 1.2), f(0.126, 1.14), f(0.138, 1.09, 0.004)], sx = p[p.length - 1][0]; p.push([sx * 1.09, 1.062, 0.005], [sx * 0.98, 1.05, -0.07], [sx * 0.9, 1.045, back - 0.02]);
    const n: V3[] = p.map(([x, y, z], i) => (i < 2 ? [0, 0.2, -1] : i < 5 ? [s * 0.25, 1, i === 2 ? -0.45 : i === 4 ? 0.45 : 0] : i < 12 ? [x * 4, 0.05, 0.8] : [s, 0, z * 3 + y * 0])); const keep = p.map((_, i) => i).filter((i) => !lod || i % 3 === 0 || i === p.length - 1);
    b.sweep(keep.map((i) => p[i]), keep.map((i) => n[i]), keep.map((i) => (i < 9 ? 0.0225 : i < 11 ? 0.017 : 0.0095)), keep.map((i) => (i < 10 ? 0.0055 : 0.0025)), C, (i) => (keep[i] > 10 ? dk : shade(bg, 0.8)), { seg: 6 });
  }
}

export function buildHumanGeometry(L: Look, lod: Lod = 0, steering = false): THREE.BufferGeometry {
  const b = new Mesher(lod), fem = L.slim < 0.97; buildHead(b, L, fem); buildHair(b, L); if (L.top === 'camo') buildCap(b); buildClothes(b, L, fem, steering);
  const geometry = b.build();
  geometry.userData.backpack = L.bag!==null;
  return geometry;
}
