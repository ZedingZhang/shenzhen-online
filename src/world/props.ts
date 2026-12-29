// 街道小件：路灯、庭院灯、长椅、垃圾桶、红绿灯、公交站、空调外机、停放车辆、店招、地铁口。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FONT } from '../engine/textures';
import { busPanels, MetroEntrances } from './transit';
import { LampField } from './lampField';
import { env } from './materials';
import { SIGN_N, type PropKind, type TileOut } from './tilegen';
import { ParkedCars } from './vehicles';
import { BIKE_COLORS, bikeGeometry, bikeLodGeometry, bikeMaterial } from '../actors/bike';
import { ContactShadows } from './contact';
import { InstanceBatch } from './instanceBatch';
import { hash2 } from '../util/math';

import { tag, type G } from './geometry';

/** glow：0 普通，1 路灯，2 红，3 黄，4 绿，5 灯箱 */
const box = (w: number, h: number, d: number, x: number, y: number, z: number, col: number, glow = 0) => tag(new THREE.BoxGeometry(w, h, d).translate(x, y, z), col, glow);
const cyl = (r0: number, r1: number, h: number, x: number, y: number, z: number, col: number, glow = 0, seg = 8) => tag(new THREE.CylinderGeometry(r1, r0, h, seg).translate(x, y + h / 2, z), col, glow);
const STEEL = 0x8d9296, DARK = 0x33373b;
// 所有小件本地 +z 朝向道路
const GEO: Record<PropKind, () => G[]> = {
  lamp: () => [], bench: () => [box(1.7, 0.06, 0.46, 0, 0.44, 0, 0x8a5c36), box(1.7, 0.34, 0.05, 0, 0.72, -0.22, 0x8a5c36), box(0.07, 0.44, 0.42, -0.7, 0.22, 0, DARK), box(0.07, 0.44, 0.42, 0.7, 0.22, 0, DARK)],
  bin: () => [box(0.42, 0.86, 0.4, -0.23, 0.46, 0, 0x4a7f56), box(0.42, 0.86, 0.4, 0.23, 0.46, 0, 0x3f6f9a), box(0.94, 0.06, 0.46, 0, 0.92, 0, DARK), box(0.26, 0.08, 0.02, -0.23, 0.76, 0.205, 0x16181a), box(0.26, 0.08, 0.02, 0.23, 0.76, 0.205, 0x16181a)],
  parked: () => [], bikes: () => [],
  light: () => [cyl(0.12, 0.09, 6.2, 0, 0, 0, STEEL), tag(new THREE.CylinderGeometry(0.06, 0.08, 4.6, 8).rotateZ(Math.PI / 2).translate(2.2, 6.05, 0), STEEL), ...[1.6, 4.2].flatMap((x) => [box(0.36, 1.02, 0.18, x, 5.9, 0.12, 0x1a1c1e), ...[0, 1, 2].map((i) => tag(new THREE.CircleGeometry(0.125, 14).translate(x, 6.22 - i * 0.32, 0.22), 0x222222, 2 + i))]), box(0.3, 0.66, 0.16, 0, 2.7, 0.14, 0x1a1c1e), tag(new THREE.CircleGeometry(0.11, 12).translate(0, 2.86, 0.23), 0x222222, 2), tag(new THREE.CircleGeometry(0.11, 12).translate(0, 2.56, 0.23), 0x222222, 4)],
  ac: () => [box(0.82, 0.56, 0.32, 0, 0, 0, 0xdcdcd6), tag(new THREE.CircleGeometry(0.21, 12).translate(-0.12, 0, 0.165), 0x4c5052)],
  planter: () => [box(1.4, 0.5, 0.5, 0, 0.25, 0, 0xb8b2a6)],
  stop: () => [
    box(5.6,.1,1.78,0,2.6,.1,0xe0e4df),
    ...[-2.6,2.6].map(x=>box(.12,2.6,.12,x,1.3,-.5,STEEL)),
    box(5.26,.09,.12,0,2.39,-.5,STEEL),
    ...[-2.35,.82,1.9].map(x=>box(.076,.34,.078,x,2.385,-.5,DARK)),
    box(.1,.46,.1,1.9,.23,-.5,STEEL),
    box(3.42,1.79,.156,-.8,1.35,-.514,0x223133),
    box(3.6,.068,.36,-.6,.48,.05,0xb6936d),
    ...[-2,-.65,.72].map(x=>box(.08,.48,.25,x,.24,.05,DARK)),
    box(.96,1.91,.126,1.9,1.4,-.5,0x214444),
    box(5.6,.34,.08,0,2.44,.93,0x11694f),
    box(4.84,.036,.08,0,2.543,.51,0xffeacd,5),
  ],
};
const lampTall = () => [cyl(0.13, 0.07, 9.2, 0, 0, 0, STEEL), tag(new THREE.CylinderGeometry(0.04, 0.055, 2.4, 6).rotateX(Math.PI / 2 - 0.12).translate(0, 9.25, 1.1), STEEL), box(0.3, 0.1, 0.85, 0, 9.4, 2.3, 0xc8ccd0), box(0.24, 0.03, 0.7, 0, 9.34, 2.3, 0xfff2d8, 1), cyl(0.2, 0.17, 0.5, 0, 0, 0, DARK)], lampLow = () => [cyl(0.07, 0.05, 3.3, 0, 0, 0, DARK), cyl(0.16, 0.2, 0.4, 0, 3.3, 0, 0xfff0d2, 1), cyl(0.26, 0.05, 0.12, 0, 3.7, 0, DARK)];

/** 红绿灯相位：0/1 两个方向轮流放行；traffic.ts 用同一个函数 */
export const CYCLE = 44;
export function signal(axis: number, t: number): 'g' | 'y' | 'r' { const p = (((t + axis * (CYCLE / 2)) % CYCLE) + CYCLE) % CYCLE; return p < 18 ? 'g' : p < 21 ? 'y' : 'r'; }
export const uSig = { value: new THREE.Vector2() };
export function propMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
  m.onBeforeCompile = (s) => { s.uniforms.uNight = env.uNight; s.uniforms.uSig = uSig; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow; varying float vGl; varying float vAx;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGl = glow; vAx = 0.;\n#ifdef USE_INSTANCING_COLOR\nvAx = instanceColor.r > .75 ? 0. : 1.;\n#endif').replace('#include <color_vertex>', 'vColor = vec4(color, 1.).xyzw;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGl, vAx; uniform float uNight; uniform vec2 uSig;').replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (vGl > .5) { float g = floor(vGl + .5), st = vAx < .5 ? uSig.x : uSig.y; if (g == 1.) totalEmissiveRadiance += vec3(1., .84, .6) * 7. * uNight; else if (g == 5.) totalEmissiveRadiance += diffuseColor.rgb * (.1 + 1.1 * uNight); else if (g - 2. == st) totalEmissiveRadiance += (g == 2. ? vec3(1., .08, .05) : g == 3. ? vec3(1., .7, .1) : vec3(.1, 1., .5)) * 3.2; }`); };
  return m;
}

// ================================================================ 招牌
const NAMES = '隆江猪脚饭|沙县小吃|桂林米粉|潮汕牛肉丸|肠粉王|湛江生蚝|重庆小面|兰州拉面|椰子鸡|港式茶餐厅|烧腊快餐|煲仔饭|粥粉面饭|柳州螺蛳粉|麻辣烫|东北饺子馆|湘味小炒|糖水铺|凉茶铺|手打柠檬茶|奶茶研究所|鲜榨果汁|便利店|24H 便利店|烟酒茶行|水果鲜生|鲜果时光|百货超市|生活超市|五金建材|水电维修|开锁换锁|家电维修|手机维修|数码快修|电脑城|打印复印|图文快印|快递驿站|菜鸟快递点|理发店|美发沙龙|美甲美睫|足浴养生|推拿按摩|健身工作室|瑜伽空间|大药房|平价药房|中医馆|口腔诊所|宠物医院|房屋中介|租房找我|公寓直租|单身公寓|酒店住宿|宾馆|洗衣店|干洗|裁缝铺|眼镜店|花店|烘焙坊|蛋糕房|咖啡馆|精品咖啡|小酒馆|烧烤大排档|深夜食堂|海鲜排档|火锅|早餐店|包子铺|豆浆油条|面点王子|酸菜鱼|黄焖鸡米饭|木桶饭|盖浇饭|日料居酒屋|韩式炸鸡|披萨|汉堡炸鸡|卤味|炒货|彩票|母婴用品|文具店|书店|服装店|鞋包|电动车行|单车维修|汽车美容|洗车|驾校报名|培训中心'.split('|');
const TALL = '宾馆|网吧|公寓|招租|药房|火锅|住宿|桌球|茶馆|烧烤|理发|超市|足浴|当铺|酒店|KTV|手机|电玩|饭店|牙科|押金|租房|外贸|美容'.split('|');
const COLS: [string, string][] = [['#b3191f', '#fff4d0'], ['#0f6b3c', '#ffffff'], ['#f2c12e', '#8d1410'], ['#1b4f9c', '#ffffff'], ['#f5f2ea', '#b01c22'], ['#22252a', '#ffd98a'], ['#e8631c', '#ffffff'], ['#3a2a22', '#f4e2c4'], ['#ffffff', '#1c6b4a'], ['#7a1f5c', '#ffffff']];
let atlas: { tex: THREE.Texture; uv: [number, number, number, number][] } | null = null;
export function signs() {
  if (atlas) return atlas; const S = 2048, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d')!, uv: [number, number, number, number][] = []; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#222'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < SIGN_N; i++) { const w = S / 6, h = 88, x = (i % 6) * w, y = Math.floor(i / 6) * (h + 2), [bg, fg] = COLS[Math.floor(hash2(i, 4) * COLS.length)], t = NAMES[i % NAMES.length]; g.fillStyle = bg; g.fillRect(x, y, w - 2, h); g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(x, y, w - 2, 5); g.fillStyle = fg; let fs = 54; g.font = `800 ${fs}px ${FONT}`; const m = g.measureText(t).width; if (m > w - 30) fs *= (w - 30) / m; g.font = `800 ${fs}px ${FONT}`; g.fillText(t, x + w / 2 - 1, y + h / 2 + 3); uv.push([x / S, 1 - (y + h) / S, (x + w - 2) / S, 1 - y / S]); }
  const y0 = 16 * 90 + 6; for (let i = 0; i < 24; i++) { const w = S / 24, h = S - y0 - 4, x = i * w, [bg, fg] = COLS[Math.floor(hash2(i, 9) * COLS.length)], t = TALL[i % TALL.length]; g.fillStyle = bg; g.fillRect(x, y0, w - 2, h); g.fillStyle = fg; g.font = `800 66px ${FONT}`; [...t].forEach((ch, k) => g.fillText(ch, x + w / 2, y0 + (h * (k + 0.5)) / t.length)); uv.push([x / S, 1 - (y0 + h) / S, (x + w - 2) / S, 1 - y0 / S]); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; return (atlas = { tex, uv });
}
export function signMaterial() { const m = new THREE.MeshStandardMaterial({ map: signs().tex, roughness: 0.5, side: THREE.DoubleSide }); m.onBeforeCompile = (s) => { s.uniforms.uNight = env.uNight; s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uNight * 1.15;'); }; return m; }
/** 文字牌（地标、站名用） */
export function textPlane(text: string, w: number, h: number, bg: string, fg: string, px = 64): THREE.Mesh { const c = document.createElement('canvas'); c.width = Math.round((w / h) * px * 2); c.height = px * 2; const g = c.getContext('2d')!; g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; let fs = px * 1.3; g.font = `800 ${fs}px ${FONT}`; const m = g.measureText(text).width; if (m > c.width * 0.92) fs *= (c.width * 0.92) / m; g.font = `800 ${fs}px ${FONT}`; g.fillText(text, c.width / 2, c.height / 2 + px * 0.06); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; const mat = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.12, roughness: 0.6 }); mat.onBeforeCompile = (q) => { q.uniforms.uNight = env.uNight; q.fragmentShader = q.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= 1. + uNight * 6.;'); }; return new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); }

type StreetTile = { props: TileOut['props']; ox: number; oz: number };
const STREET = ['bench', 'bin', 'ac', 'planter', 'stop', 'light'] as const;
const RANGE = { bench: 145, bin: 120, ac: 180, planter: 145, stop: 355, light: 380 };
type StreetKind = typeof STREET[number];
const lampFar = () => [
  box(.14, 9.2, .14, 0, 4.6, 0, STEEL),
  box(.1, .1, 2.3, 0, 9.2, 1.1, STEEL),
  box(.3, .15, .85, 0, 9.2, 2.3, 0xfff2d8, 1),
];

export class Props {
  readonly parked = new ParkedCars();
  readonly group = new THREE.Group();
  // 同一份材质交替画普通、实例化和带实例颜色的网格，会反复切换着色器，所以各用一份。
  private mat = propMaterial();
  private tintedMat = propMaterial();
  readonly entrances = new MetroEntrances(propMaterial());
  private sign = signMaterial();
  readonly lamps = new LampField();
  private tiles = new Map<number, StreetTile>();
  private last = new THREE.Vector3(Infinity, 0, 0);
  private contacts = new ContactShadows(96);
  private checkedOut = new Set<string>();
  private batch = (parts: G[], shadow = true, tinted = false) => new InstanceBatch(this.group, mergeGeometries(parts)!, tinted ? this.tintedMat : this.mat, shadow, 64, tinted);
  private street = Object.fromEntries(STREET.map(k => [k, this.batch(GEO[k](), true, k === 'light')])) as Record<StreetKind, InstanceBatch>;
  private posters = (() => {
    const { geometry, material } = busPanels();
    return new InstanceBatch(this.group, geometry, material, false);
  })();
  private tall = this.batch(lampTall());
  private low = this.batch(lampLow());
  private far = this.batch(lampFar(), false);
  private bikeMat = bikeMaterial();
  private bike = new InstanceBatch(this.group, bikeGeometry(), this.bikeMat, true, 64, true);
  private bikeFar = new InstanceBatch(this.group, bikeLodGeometry(), this.bikeMat, false, 64, true);
  private batches = [...Object.values(this.street), this.posters, this.tall, this.low, this.far, this.bike, this.bikeFar];

  /** 各瓦片里高杆路灯的世界坐标，供近处点光源挑选 */
  readonly lampAt = new Map<number, Float32Array>();
  lampVersion = 0;
  constructor() { this.group.add(this.parked.group, this.contacts.mesh); }

  update(night: number, clock: number, cam: THREE.Vector3) {
    this.parked.update(cam);
    if (night >= .01) this.lamps.update(cam, this.lampVersion, this.tiles.values());
    const phase = (a: number) => ({ r: 0, y: 1, g: 2 })[signal(a, clock)];
    uSig.value.set(phase(0), phase(1));
    if (this.last.distanceToSquared(cam) < 3 ** 2) return;
    this.last.copy(cam);
    this.contacts.begin(cam);
    for (const b of this.batches) b.begin();
    // 原始 384 米地块内的一盏灯可见时，不必同时提交整个地块的单车和空调外机。
    for (const [t, { props, ox, oz }] of this.tiles) {
      const cx = cam.x - ox, cz = cam.z - oz;
      for (const k of STREET) {
        const d = props[k], batch = this.street[k], range = RANGE[k] ** 2;
        for (let i = 0; i < d.length; i += 5) {
          if ((d[i] - cx) ** 2 + (d[i+2] - cz) ** 2 > range) continue;
          if (k === 'stop') this.posters.add(d[i]+ox, d[i+1], d[i+2]+oz, d[i+3]);
          batch.add(d[i]+ox, d[i+1], d[i+2]+oz, d[i+3], k === 'light' ? (d[i+4] ? 0x808080 : 0xffffff) : undefined);
        }
      }
      const l = props.lamp;
      for (let i = 0; i < l.length; i += 5) {
        const dist = (l[i] - cx) ** 2 + (l[i+2] - cz) ** 2;
        const tall = l[i+4] === 0;
        if (dist > (tall ? 550 ** 2 : 215 ** 2)) continue;
        const x = l[i]+ox, y = l[i+1], z = l[i+2]+oz, yaw = l[i+3];
        (tall ? dist < 132 ** 2 ? this.tall : this.far : this.low).add(x, y, z, yaw);
      }
      const a = props.bikes;
      for (let i = 0; i < a.length; i += 5) {
        const dist = (a[i] - cx) ** 2 + (a[i+2] - cz) ** 2;
        if (dist > 137 ** 2 || this.checkedOut.has(t + '/' + i)) continue;
        const x = a[i]+ox, y = a[i+1], z = a[i+2]+oz, yaw = a[i+3];
        (dist < 27 ** 2 ? this.bike : this.bikeFar).add(x, y, z, yaw, BIKE_COLORS[a[i+4]]);
        this.contacts.add(x,y,z,yaw,0,0,.36,1.05,.4,false);
      }
    }
    for (const b of this.batches) b.end();
    this.contacts.end();
  }
  /** 单车移出原车桩后，重新装入该地块也不会多出一辆。 */
  borrowBike(id: string) {
    this.checkedOut.add(id);
    this.last.x = Infinity;
    return () => { this.checkedOut.delete(id); this.last.x = Infinity; };
  }
  bikeNear(x: number, z: number, r: number) {
    let hit: { x: number; z: number; yaw: number; kind: number; id: string } | null = null;
    for (const [t, { props, ox, oz }] of this.tiles) {
      const a = props.bikes;
      for (let i = 0; i < a.length; i += 5) {
        const dx = a[i] + ox - x, dz = a[i+2] + oz - z;
        if (dx*dx + dz*dz >= r*r) continue;
        const id = t + '/' + i;
        if (this.checkedOut.has(id)) continue;
        r = Math.hypot(dx,dz);
        hit = { x: a[i]+ox, z: a[i+2]+oz, yaw: a[i+3], kind: a[i+4], id };
      }
    }
    return hit;
  }
  build(o: TileOut, parent: THREE.Object3D, ox: number, oz: number) {
    this.tiles.set(o.t, { props: o.props, ox, oz });
    this.last.x = Infinity;
    const lp: number[] = [], l = o.props.lamp;
    for (let i = 0; i < l.length; i += 5) if (l[i+4] === 0) {
      // 瓦片的朝向已经指向路面，灯头、光斑和点光源沿同一局部 +Z 轴。
      lp.push(l[i]+ox + Math.sin(l[i+3])*2.3, l[i+1] + 9.12, l[i+2]+oz + Math.cos(l[i+3])*2.3);
    }
    this.lampAt.set(o.t, new Float32Array(lp));
    this.lampVersion++;
    this.parked.add(o.t, o.props.parked, ox, oz);
    if (o.signs.length) { const s = o.signs, n = s.length / 8, pos = new Float32Array(n * 12), nor = new Float32Array(n * 12), uv = new Float32Array(n * 8), idx: number[] = [], U = signs().uv; for (let i = 0; i < n; i++) { const [x, y, z, nx, nz, w, h, id] = s.subarray(i * 8, i * 8 + 8), tx = (nz * w) / 2, tz = (-nx * w) / 2, r = U[id] ?? U[0]; pos.set([x - tx, y - h / 2, z - tz, x + tx, y - h / 2, z + tz, x + tx, y + h / 2, z + tz, x - tx, y + h / 2, z - tz], i * 12); for (let k = 0; k < 4; k++) nor.set([nx, 0, nz], i * 12 + k * 3); uv.set([r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]], i * 8); idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx); const m = new THREE.Mesh(g, this.sign); m.userData.own = true; m.receiveShadow = true; parent.add(m); }
  }
  remove(t: number) { this.tiles.delete(t); this.lampAt.delete(t); this.lampVersion++; this.parked.remove(t); this.last.x = Infinity; }
}
