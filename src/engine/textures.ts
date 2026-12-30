// 全部贴图都在启动时用 canvas 生成，不依赖外部素材。
import * as THREE from 'three';
import { makeRng, lerp } from '../util/math';

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** 可平铺的分形噪声，返回 size×size 的 0..1 数组 */
export function fractal(size: number, base: number, octaves: number, seed: number, gain = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  const lo = new Uint32Array(size), hi = new Uint32Array(size), weight = new Float64Array(size);
  let amp = 1, tot = 0;
  for (let o = 0; o < octaves; o++) {
    const p = base << o; if (p > size) break;
    const r = makeRng(seed + o * 101), lat = new Float32Array(p * p); for (let i = 0; i < lat.length; i++) lat[i] = r();
    const k = p / size;
    // 横纵坐标使用相同的周期与平滑权重，每个八度只计算一行。
    for (let i=0; i<size; i++) {
      const t = i*k, j = Math.floor(t), f = t-j;
      lo[i] = j;
      hi[i] = j+1 === p ? 0 : j+1;
      weight[i] = f*f*(3-2*f);
    }
    for (let y=0; y<size; y++) {
      const a = lo[y]*p, b = hi[y]*p, sy = weight[y], row = y*size;
      for (let x=0; x<size; x++) {
        const x0 = lo[x], x1 = hi[x], sx = weight[x];
        out[row+x] += amp * lerp(lerp(lat[a+x0],lat[a+x1],sx), lerp(lat[b+x0],lat[b+x1],sx), sy);
      }
    }
    tot += amp; amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}

const canvas = (w: number, h = w) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
let aniso = 8;
export const setAnisotropy = (n: number) => { aniso = n; };
function tex(c: HTMLCanvasElement, srgb = true, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; return t;
}
function paint(size: number, fn: (i: number, x: number, y: number) => RGB | number[]): HTMLCanvasElement {
  const c = canvas(size), g = c.getContext('2d')!, im = g.createImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) { const p = fn(i, x, y); im.data[i * 4] = p[0]; im.data[i * 4 + 1] = p[1]; im.data[i * 4 + 2] = p[2]; im.data[i * 4 + 3] = p[3] ?? 255; }
  g.putImageData(im, 0, 0); return c;
}
export function normalFrom(h: Float32Array, size: number, strength: number): THREE.CanvasTexture {
  const c = canvas(size), g = c.getContext('2d')!, im = g.createImageData(size,size), d = im.data;
  for (let y=0; y<size; y++) {
    const row = y*size, above = ((y+size-1)%size)*size, below = ((y+1)%size)*size;
    for (let x=0; x<size; x++) {
      const nx = (h[row + (x ? x-1 : size-1)] - h[row + (x+1 === size ? 0 : x+1)]) * strength;
      const ny = (h[below+x] - h[above+x]) * strength;
      const length = Math.sqrt(nx*nx + ny*ny + 1), i = 4*(row+x);
      d[i] = (nx/length)*127 + 128;
      d[i+1] = (ny/length)*127 + 128;
      d[i+2] = (1/length)*127 + 128;
      d[i+3] = 255;
    }
  }
  g.putImageData(im,0,0);
  return tex(c,false);
}
const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export interface Pbr { map: THREE.Texture; normalMap?: THREE.Texture }
const cache = new Map<string, Pbr>();
const memo = (k: string, f: () => Pbr) => { let v = cache.get(k); if (!v) cache.set(k, (v = f())); return v; };

/** 地表贴图已合并进纹理数组，不再让缓存长期持有它们的原始 canvas。 */
export function releaseBaked(maps: (Pbr | null)[]) {
  for (const [key,entry] of cache) if (maps.includes(entry)) cache.delete(key);
}

export const grassTex = () => memo('grass', () => {
  const S = 512, n1 = fractal(S, 4, 5, 11), n2 = fractal(S, 64, 3, 12, 0.7), r = makeRng(5);
  const dark = hex('#4c6a2c'), light = hex('#86a24a');
  const c = paint(S, (i) => { const t = n1[i] * 0.55 + n2[i] * 0.45; const p = mix(dark,light,t); const k = 0.86 + n2[i] * 0.28; return [p[0] * k, p[1] * k, p[2] * k]; });
  const g = c.getContext('2d')!;
  for (let i = 0; i < 9000; i++) { const x = r() * S, y = r() * S, a = r() * 6.28, L = 4 + r() * 8; g.strokeStyle = r() < 0.5 ? `rgba(150,178,86,${0.1 + r() * 0.22})` : `rgba(44,66,22,${0.1 + r() * 0.22})`; g.lineWidth = 1 + r(); g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * L, y + Math.sin(a) * L); g.stroke(); }
  return { map: tex(c), normalMap: normalFrom(n2, S, 3) };
});
export const forestTex = () => memo('forest', () => {
  const S = 512, n1 = fractal(S, 4, 5, 21), n2 = fractal(S, 32, 4, 22, 0.7), r = makeRng(8);
  const dark = hex('#3a4a22'), light = hex('#6d7440');
  const c = paint(S, (i) => { const t = n1[i] * 0.6 + n2[i] * 0.4; return mix(dark,light,t); });
  const g = c.getContext('2d')!;
  for (let i = 0; i < 2600; i++) { const x = r() * S, y = r() * S; g.save(); g.translate(x, y); g.rotate(r() * 6.28); g.fillStyle = [`rgba(128,96,48,.55)`, `rgba(96,72,36,.5)`, `rgba(86,112,48,.55)`, `rgba(160,120,60,.4)`][(r() * 4) | 0]; g.beginPath(); g.ellipse(0, 0, 2 + r() * 4, 1 + r() * 2, 0, 0, 7); g.fill(); g.restore(); }
  return { map: tex(c), normalMap: normalFrom(n2, S, 4) };
});
export const asphaltTex = () => memo('asphalt', () => {
  // 晒旧的沥青发灰，表面露出浅色石子。灰度参照南海大道、东滨路的日间照片。
  const S = 512, n1 = fractal(S, 4, 4, 31), n2 = fractal(S, 128, 3, 32, 0.8), r = makeRng(33);
  const c = paint(S, (i) => { const v = 104 + n1[i] * 20 + (n2[i] - 0.5) * 50; return [v, v, v]; }), g = c.getContext('2d')!;
  for (let i = 0; i < 5200; i++) { const v = r() < 0.7 ? 150 + r() * 50 : 52 + r() * 24; g.fillStyle = `rgba(${v},${v * 0.98},${v * 0.94},${0.2 + r() * 0.34})`; g.fillRect(r() * S, r() * S, 1 + r() * 1.3, 1 + r() * 1.3); }
  return { map: tex(c), normalMap: normalFrom(n2, S, 1.3) };
});
export const concreteTex = () => memo('concrete', () => {
  const S = 512, n1 = fractal(S, 3, 5, 41), n2 = fractal(S, 64, 3, 42, 0.8);
  return { map: tex(paint(S, (i) => { const v = 186 + (n1[i] - 0.5) * 46 + (n2[i] - 0.5) * 20; return [v, v * 0.985, v * 0.95]; })), normalMap: normalFrom(n2, S, 0.8) };
});
/** 铺装：错缝砖。cols×rows 块 / 贴图 */
function pavers(key: string, cols: number, rows: number, base: RGB[], joint: RGB, seed: number, bevel = 2): Pbr {
  return memo(key, () => {
    const S = 512, n = fractal(S, 32, 4, seed), r = makeRng(seed), pal = Array.from({ length: cols * rows }, () => { const c = base[(r() * base.length) | 0], k = 0.93 + r() * 0.14; return [c[0] * k, c[1] * k, c[2] * k] as RGB; });
    const h = new Float32Array(S * S), bw = S / cols, bh = S / rows;
    const c = paint(S, (i, x, y) => {
      const row = Math.floor(y / bh), sx = (x + (row % 2) * bw * 0.5) % S, col = Math.floor(sx / bw), ex = Math.min(sx - col * bw, (col + 1) * bw - sx), ey = Math.min(y - row * bh, (row + 1) * bh - y), e = Math.min(ex, ey);
      const p = pal[row * cols + col], k = 0.88 + n[i] * 0.24, t = Math.min(1, e / bevel); h[i] = t * 0.8 + n[i] * 0.2;
      return mix(joint, [p[0] * k, p[1] * k, p[2] * k], t);
    });
    return { map: tex(c), normalMap: normalFrom(h, S, 2.2) };
  });
}
export const pavingTex = () => pavers('paving', 8, 16, [hex('#968f87'), hex('#a19a91'), hex('#8c857e'), hex('#9a948d'), hex('#918a82'), hex('#b2aca3')], hex('#66625b'), 51);
export const plazaTex = () => pavers('plaza', 4, 8, [hex('#b3b0aa'), hex('#aaa7a1'), hex('#bbb8b2'), hex('#a19e99')], hex('#7f7c76'), 52, 1.5);
export const deckTex = () => pavers('deck', 4, 8, [hex('#b9b5ac'), hex('#aeaaa1'), hex('#c2beb4')], hex('#7e7a72'), 53);
export const rubberTex = () => memo('rubber', () => { const S = 256, n = fractal(S, 64, 3, 61, 0.9); return { map: tex(paint(S, (i) => { const k = 0.8 + n[i] * 0.4; return [172 * k, 74 * k, 56 * k]; })), normalMap: normalFrom(n, S, 1.5) }; });
export const turfTex = () => memo('turf', () => { const S = 512, n = fractal(S, 64, 3, 71, 0.8); return { map: tex(paint(S, (i, _x, y) => { const k = 0.8 + n[i] * 0.4, s = y < S / 2 ? 1 : 0.88; return [74 * k * s, 124 * k * s, 56 * k * s]; })), normalMap: normalFrom(n, S, 2) }; });
export const courtTex = () => memo('court', () => { const S = 256, n = fractal(S, 64, 3, 81, 0.9); return { map: tex(paint(S, (i) => { const k = 0.9 + n[i] * 0.2; return [255 * k * 0.94, 255 * k * 0.94, 255 * k * 0.94]; })), normalMap: normalFrom(n, S, 0.8) }; });
/** 室内地砖：4×4 正方砖，细斑点，对缝铺 */
export const tileTex = () => memo('tile', () => {
  const S = 512, B = S / 4, n = fractal(S, 128, 2, 95, 0.9), n2 = fractal(S, 8, 3, 96), r = makeRng(97), pal = Array.from({ length: 16 }, () => 0.965 + r() * 0.07), h = new Float32Array(S * S);
  const c = paint(S, (i, x, y) => { const e = Math.min(x % B, B - (x % B), y % B, B - (y % B)), t = Math.min(1, e / 1.6), k = pal[((y / B) | 0) * 4 + ((x / B) | 0)] * (0.95 + n2[i] * 0.1) * (n[i] > 0.66 ? 0.93 : n[i] < 0.33 ? 1.035 : 1); h[i] = t; return mix([150, 146, 138], [218 * k, 214 * k, 205 * k], t); });
  return { map: tex(c), normalMap: normalFrom(h, S, 0.7) };
});
export const stoneTex = () => pavers('stone', 5, 6, [hex('#8f8a80'), hex('#9c968a'), hex('#837d72')], hex('#4f4b44'), 91, 5);
export const waterNormals = () => memo('water', () => { const S = 512, a = fractal(S, 8, 4, 95, 0.55); return { map: normalFrom(a, S, 5) }; }).map;

/** 叶簇图集：左上阔叶、右上榕树、左下棕榈叶、右下紫荆花，每格 960px；右侧 128px 是树皮 */
export const ATLAS_CELL = 480 / 1024;
export function foliageAtlas(): THREE.Texture {
  const S = 2048, H = 960, c = canvas(S), g = c.getContext('2d', { willReadFrequently: true })!, r = makeRng(77);
  const leaf = (x: number, y: number, a: number, L: number, W: number, col: RGB, sh: number, vein = true) => {
    g.save(); g.translate(x, y); g.rotate(a); const p = (k: number) => `rgb(${Math.min(255, col[0] * k)},${Math.min(255, col[1] * k)},${Math.min(255, col[2] * k)})`;
    g.fillStyle = p(sh); g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(L * 0.25, -W, L * 0.7, -W * 0.8, L, 0); g.bezierCurveTo(L * 0.7, W * 0.8, L * 0.25, W, 0, 0); g.fill();
    if (vein) { g.fillStyle = p(sh * 0.84); g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(L * 0.25, W, L * 0.7, W * 0.8, L, 0); g.fill(); g.strokeStyle = p(sh * 1.28); g.lineWidth = 1.1; g.beginPath(); g.moveTo(0, 0); g.lineTo(L * 0.94, 0); g.stroke(); }
    g.restore();
  };
  /** 一簇枝叶：先铺暗的底层，再画由中心散开的小枝，叶片沿枝互生 */
  const cluster = (ox: number, oy: number, twigs: number, len: number, wid: number, cols: string[], flower?: string[]) => {
    const pal = cols.map(hex), fl = flower?.map(hex), cx = ox + H / 2, cy = oy + H / 2, pickc = (p: RGB[]) => p[(r() * p.length) | 0], M = H * 0.46;
    g.save(); g.beginPath(); g.rect(ox + 3, oy + 3, H - 6, H - 6); g.clip();
    for (let layer = 0; layer < 3; layer++) for (let t = 0; t < twigs; t++) {
      const a0 = (t / twigs) * 6.283 + r() * 0.6, start = r() * 0.42 * M, reach = M * (0.72 + r() * 0.28) * (layer === 0 ? 0.84 : 1), bend = (r() - 0.5) * 0.9, n = Math.floor(((reach - start) / len) * 2.7), sh = [0.42, 0.68, 0.96][layer]; let x = cx + Math.cos(a0) * start, y = cy + Math.sin(a0) * start, a = a0;
      if (layer) { g.strokeStyle = `rgba(74,62,40,${layer === 2 ? 0.9 : 0.6})`; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y); }
      const pts: [number, number, number][] = []; for (let i = 0; i < n; i++) { a = a0 + bend * (i / n); x += Math.cos(a) * ((reach - start) / n); y += Math.sin(a) * ((reach - start) / n); pts.push([x, y, a]); if (layer) g.lineTo(x, y); } if (layer) g.stroke();
      pts.forEach(([px, py, pa], i) => { const k = i / n, side = i % 2 ? 1 : -1, L = len * (0.75 + r() * 0.5) * (1.05 - k * 0.3); leaf(px, py, pa + side * (0.75 + r() * 0.5), L, wid * (0.8 + r() * 0.4), pickc(pal), sh * (0.84 + r() * 0.3) * (0.86 + k * 0.22)); if (fl && layer === 2 && r() < 0.34) { const f = pickc(fl), R = len * 0.52; for (let q = 0; q < 5; q++) leaf(px, py, q * 1.257 + a0, R, R * 0.36, f, 0.86 + r() * 0.2, false); g.fillStyle = 'rgba(150,40,90,.7)'; g.beginPath(); g.arc(px, py, 3.2, 0, 7); g.fill(); } });
    }
    g.restore();
  };
  cluster(0, 0, 26, 74, 17, ['#567d33', '#668d3a', '#476d2b', '#7a9c45']);
  cluster(H, 0, 32, 54, 13.5, ['#3f6a2d', '#4c7833', '#355a27', '#5c8a3b']);
  cluster(H, H, 24, 66, 21, ['#5f8a42', '#74994b', '#4d7636'], ['#dc86b6', '#eba9cc', '#cb669f', '#f3cde0']);
  // 棕榈叶：一条羽状复叶横贯格子，小叶带明暗两面
  g.save(); g.translate(0, H); g.lineCap = 'round';
  for (let i = 0; i < 210; i++) { const t = i / 209, x = 32 + t * (H - 72), y = H / 2 + Math.sin(t * 2.2) * 16, L = (Math.sin(Math.min(1, t * 1.25 + 0.12) * Math.PI) * 0.36 + 0.05) * H * (0.9 + r() * 0.14); for (const s of [-1, 1]) { const v = 52 + r() * 48; for (const [o, k, w] of [[0, 1, 7], [1.6, 1.32, 2.4]] as const) { g.strokeStyle = `rgb(${v * 0.74 * k},${v * 1.18 * k},${v * 0.44 * k})`; g.lineWidth = w; g.beginPath(); g.moveTo(x + o, y); g.quadraticCurveTo(x + 40 + o, y + s * L * 0.5, x + 92 + o, y + s * L); g.stroke(); } } }
  g.strokeStyle = '#7d8c48'; g.lineWidth = 12; g.beginPath(); g.moveTo(8, H / 2); g.lineTo(H - 40, H / 2 + 12); g.stroke(); g.restore();
  // 树皮：四种各占 512px 高，纵向裂纹加斑块
  ['#6b5c4c', '#776d61', '#968e7e', '#695d50'].forEach((col, k) => { g.fillStyle = col; g.fillRect(1920, k * 512, 128, 512); g.save(); g.beginPath(); g.rect(1920, k * 512, 128, 512); g.clip(); for (let i = 0; i < 40; i++) { g.fillStyle = `rgba(${r() < 0.5 ? '40,34,24' : '190,186,168'},.13)`; g.beginPath(); g.ellipse(1920 + r() * 128, k * 512 + r() * 512, 6 + r() * 16, 10 + r() * 34, 0, 0, 7); g.fill(); } for (let i = 0; i < 130; i++) { const x = 1920 + r() * 128, y = k * 512 + r() * 512, l = 24 + r() * 90; g.strokeStyle = `rgba(${r() < 0.62 ? '24,18,12' : '222,208,186'},${0.16 + r() * 0.26})`; g.lineWidth = 1 + r() * 2.4; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + (r() - 0.5) * 12, y + l / 2, x + (r() - 0.5) * 9, y + l); g.stroke(); } g.restore(); });
  // 透明处填上叶色再生成多级贴图，远处叶缘才不会发黑
  const im = g.getImageData(0, 0, S, S), d = im.data, base: RGB[] = [hex('#4f7430'), hex('#3f662b'), hex('#567038'), hex('#6a8a48')];
  for (let i = 0, y = 0; y < S; y++) for (let x = 0; x < S; x++, i += 4) { const al = d[i + 3]; if (al > 250) continue; const b = base[(y < H ? 0 : 2) + (x < H ? 0 : 1)], k = al < 8 ? 0 : al / 255; d[i] = b[0] + (d[i] - b[0]) * k; d[i + 1] = b[1] + (d[i + 1] - b[1]) * k; d[i + 2] = b[2] + (d[i + 2] - b[2]) * k; }
  const t = new THREE.DataTexture(new Uint8Array(d.buffer), S, S); t.colorSpace = THREE.SRGBColorSpace; t.flipY = true; t.anisotropy = aniso; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
}
/** 竖向栏杆：透明贴图 */
export const railTex = () => memo('rail', () => {
  const c = canvas(128, 128), g = c.getContext('2d')!; g.clearRect(0, 0, 128, 128); g.fillStyle = '#d6d8d8';
  for (let i = 0; i < 8; i++) g.fillRect(i * 16 + 5, 0, 5, 128); g.fillRect(0, 100, 128, 7); g.fillRect(0, 0, 128, 12);
  return { map: tex(c) };
}).map;
export const FONT = '"Noto Sans SC","Source Han Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
/** 招牌图集：把一批文字排进一张大贴图，返回每条的 uv 矩形和宽高比 */
export function signAtlas(items: { text: string; bg: string; fg: string; sub?: string }[]): { tex: THREE.Texture; uv: { u0: number; v0: number; u1: number; v1: number; ar: number }[] } {
  const W = 2048, RH = 96, c = canvas(W, 2048), g = c.getContext('2d')!; let x = 0, y = 0;
  const uv = items.map((it) => {
    g.font = `700 56px ${FONT}`; const w = Math.ceil(Math.max(g.measureText(it.text).width, it.sub ? it.sub.length * 11 : 0) + 56);
    if (x + w > W) { x = 0; y += RH + 4; }
    g.fillStyle = it.bg; g.fillRect(x, y, w, RH); g.fillStyle = it.fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(it.text, x + w / 2, y + (it.sub ? 38 : 51)); if (it.sub) { g.font = `500 18px ${FONT}`; g.globalAlpha = 0.8; g.fillText(it.sub, x + w / 2, y + 79); g.globalAlpha = 1; }
    const o = { u0: x / W, u1: (x + w) / W, v0: 1 - (y + RH) / 2048, v1: 1 - y / 2048, ar: w / RH }; x += w + 4; return o;
  });
  return { tex: tex(c, true, false), uv };
}
