// 世界装配与流式加载：近处瓦片按距离装卸，远处用低精度地面 + 常驻的建筑主体。
import * as THREE from 'three';
import { Cells, Surf, type City } from './city';
import type { Mesh, TileOut } from './tilegen';
import { bitsMaterial, env, facadeMaterial, groundMaterial, marksMaterial, railMaterial, toGeometry } from './materials';
import { Water } from './water';
import { Sky } from './sky';
import { Grass, Trees } from './trees';
import { Props, metroEntrance } from './props';
import { Solids } from './solids';
import { Landmarks, farScenery } from './landmarks';
import { QUALITY, type Engine } from '../engine/renderer';
import { smooth } from '../util/math';

const REGION = 1152; // 建筑主体按 3×3 块瓦片合并
interface Tile { group: THREE.Group; t: number }
type Msg = { k: 'ready' } | { k: 'tile'; o: TileOut } | { k: 'region'; id: number; mass: Mesh | null; decks: { deck: Mesh | null; rail: Mesh | null; marks: Mesh | null } | null } | { k: 'error'; m: string };

export class World {
  scene = new THREE.Scene(); sky: Sky; water: Water; trees = new Trees(); grass: Grass; props = new Props(); solids: Solids; landmarks: Landmarks; /** 地表类别图（4 米一格），地图界面也用 */ cover!: Uint8Array; coverW = 0; coverH = 0;
  readonly facade = facadeMaterial(); private ground = groundMaterial(); private groundDS: THREE.MeshStandardMaterial; private marks = marksMaterial(); private bits = bitsMaterial(); private rail = railMaterial();
  private tiles = new Map<number, Tile>(); private pending = new Set<number>(); private workers: { w: Worker; busy: number }[] = []; private queue: number[] = []; private regions: { id: number; x: number; z: number }[] = []; private mask!: THREE.DataTexture; private lights: THREE.PointLight[] = []; private incoming: TileOut[] = []; private onTile: (() => void) | null = null; regionsLeft = 0; time = 0; near = 700;
  constructor(readonly city: City, private engine: Engine, private base: string) { this.sky = new Sky(this.scene, engine.renderer); this.grass = new Grass(city); this.solids = new Solids(city); this.scene.add(this.grass.mesh); this.groundDS = this.ground.clone(); this.groundDS.onBeforeCompile = this.ground.onBeforeCompile; this.groundDS.side = THREE.DoubleSide; this.water = null!; this.landmarks = null!; }

  async build(step: (label: string, p: number) => Promise<void>, at: { x: number; z: number }) {
    await step('描出深圳湾的岸线', 0.3); await this.loadCover(); this.farGround(); this.scene.add(this.water.mesh, this.landmarks.group, farScenery(this.facade)); this.metro();
    for (let i = 0; i < 4; i++) { const l = new THREE.PointLight(0xffd2a0, 0, 24, 1.6); this.lights.push(l); this.scene.add(l); }
    const n = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 4) - 2)); await step('把楼一栋栋立起来', 0.42);
    await Promise.all(Array.from({ length: n }, () => new Promise<void>((ok, no) => { const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), e = { w, busy: 0 }; let up = false; w.onmessage = (m: MessageEvent<Msg>) => { if (m.data.k === 'ready') { up = true; ok(); } else if (!up && m.data.k === 'error') no(new Error('地图数据读取失败：' + m.data.m)); else this.receive(m.data, e); }; w.onerror = (q) => no(new Error('地图工作线程启动失败：' + q.message)); w.postMessage({ k: 'init', base: new URL(this.base, document.baseURI).href }); this.workers.push(e); })));
    const [x0, z0, x1, z1] = this.city.bounds; for (let z = z0, id = 0; z < z1; z += REGION) for (let x = x0; x < x1; x += REGION) this.regions.push({ id: id++, x, z }); this.regions.sort((a, b) => Math.hypot(a.x + 576 - at.x, a.z + 576 - at.z) - Math.hypot(b.x + 576 - at.x, b.z + 576 - at.z)); this.regionsLeft = this.regions.length;
    this.setQuality(); const need = this.wanted(at.x, at.z).filter((t) => this.dist(t, at.x, at.z) < 300).length; this.stream(at.x, at.z);
    await new Promise<void>((ok) => { const t0 = performance.now(), check = () => { this.flush(99); const k = Math.min(1, this.tiles.size / need) * 0.5 + 0.5 * Math.min(1, (this.regions.length - this.regionsLeft) / 24); void step('把楼一栋栋立起来', 0.45 + k * 0.4); if (k >= 1 || performance.now() - t0 > 40000) { this.onTile = null; ok(); } }; this.onTile = check; check(); });
  }
  setQuality() { const q = QUALITY[this.engine.quality]; this.near = q.near; this.trees.range = q.treeRange; this.trees.far = q.near; this.water.reflect = q.reflect; this.grass.mesh.visible = q.grass > 0; if (q.grass) this.grass.setDensity(q.grass); this.sky.setShadows(q.shadow, q.shadowRange, q.farShadow); }

  // ---------------------------------------------------------------- 远景地面
  private async loadCover() {
    const im = new Image(); im.src = this.base + 'cover.png'; await im.decode(); const W = (this.coverW = im.width), H = (this.coverH = im.height), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, W, H).data; this.cover = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) this.cover[i] = d[i * 4];
    const [x0, z0, x1, z1] = this.city.bounds, box: [number, number, number, number] = [x0, z0, x1 - x0, z1 - z0]; // 离岸图：陆地画白再模糊
    const s = document.createElement('canvas'); s.width = W >> 1; s.height = H >> 1; const sg = s.getContext('2d')!, im2 = g.createImageData(W, H); for (let i = 0; i < W * H; i++) { const v = this.cover[i] === Surf.Sea || this.cover[i] === Surf.Water ? 0 : 255; im2.data[i * 4] = im2.data[i * 4 + 1] = im2.data[i * 4 + 2] = v; im2.data[i * 4 + 3] = 255; } g.putImageData(im2, 0, 0); sg.filter = 'blur(3px)'; sg.drawImage(c, 0, 0, s.width, s.height); const t = new THREE.CanvasTexture(s); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    this.water = new Water(t, box); this.landmarks = new Landmarks(this.city, this.facade); this.water.hide.push(this.grass.mesh, this.sky.rainObject);
  }
  private farGround() {
    const C = this.city, W = this.coverW, H = this.coverH, [x0, z0] = C.bounds, col = [[150, 146, 138], [74, 75, 79], [160, 154, 146], [160, 150, 138], [84, 112, 52], [40, 62, 66], [70, 118, 56], [88, 104, 118], [150, 72, 56], [168, 160, 148], [92, 93, 97], [196, 180, 140], [90, 170, 190], [98, 124, 60], [64, 88, 40], [150, 126, 96], [138, 136, 131], [146, 138, 126], [92, 112, 74], [120, 132, 70], [0, 0, 0]], d = new Uint8Array(W * H * 4);
    for (let j = 0, i = 0; j < H; j++) for (let k = 0; k < W; k++, i++) { const s = this.cover[i], c = col[s] ?? col[0], n = 0.86 + 0.28 * ((Math.sin(k * 12.9898 + j * 78.233) * 43758.5453) % 1 + 1 - Math.floor((Math.sin(k * 12.9898 + j * 78.233) * 43758.5453) % 1 + 1)); d[i * 4] = c[0] * n; d[i * 4 + 1] = c[1] * n; d[i * 4 + 2] = c[2] * n; d[i * 4 + 3] = s === Surf.Sea ? 0 : 255; }
    const t = new THREE.DataTexture(d, W, H, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    this.mask = new THREE.DataTexture(new Uint8Array(C.nx * C.nz), C.nx, C.nz, THREE.RedFormat); this.mask.needsUpdate = true;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 }); m.onBeforeCompile = (s) => { Object.assign(s.uniforms, { tCov: { value: t }, tMask: { value: this.mask }, uB: { value: new THREE.Vector4(x0, z0, C.nx * C.tile, C.nz * C.tile) } }); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vG; uniform vec4 uB;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvG = (position.xz - uB.xy) / uB.zw;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vG; uniform sampler2D tCov, tMask;').replace('#include <color_fragment>', 'if (texture2D(tMask, vG).r > .5) discard; vec4 cv = texture2D(tCov, vG); if (cv.a < .5) discard; diffuseColor.rgb = cv.rgb / max(cv.a, .01);'); };
    const S = 3, cells = 18, n = (C.nx * C.tile) / C.cell, nz = (C.nz * C.tile) / C.cell; // 每 48 米一个顶点，每 18 格一片
    for (let bz = 0; bz < nz; bz += S * cells) for (let bx = 0; bx < n; bx += S * cells) { const w = Math.min(cells, (n - bx) / S), h = Math.min(cells, (nz - bz) / S), p: number[] = [], nr: number[] = [], ix: number[] = []; const o: [number, number, number] = [0, 1, 0]; for (let j = 0; j <= h; j++) for (let i = 0; i <= w; i++) { const gi = bx + i * S, gj = bz + j * S, x = x0 + gi * C.cell, z = z0 + gj * C.cell; C.normal(x, z, o); p.push(x, C.terrain[gj * C.gw + gi] / 50 - 0.1, z); nr.push(...o); if (i < w && j < h) { const q = j * (w + 1) + i; ix.push(q, q + w + 1, q + 1, q + 1, q + w + 1, q + w + 2); } } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nr, 3)); g.setIndex(ix); const me = new THREE.Mesh(g, m); me.receiveShadow = true; me.layers.enable(1); this.scene.add(me); }
  }
  private metro() { for (const s of this.city.stations) s.ent.forEach(([x, z, ref], i) => { const y = this.city.ground(x, z) + 0.15, r = this.city.nearestRoad(x, z, 70), g = metroEntrance(s.name, ref || String.fromCharCode(65 + i), this.city.lines[s.lines[0]]?.color ?? '#1c9b58'); g.position.set(x, y, z); g.rotation.y = r ? Math.atan2(r.uz, -r.ux) + (Math.abs(r.ux) > 0.7 ? 0 : 0) : 0; g.userData.metro = s.name; g.traverse((o) => { o.matrixAutoUpdate = true; }); this.metroAt.push({ g, x, z, name: s.name, ref: ref || String.fromCharCode(65 + i) }); g.visible = false; this.scene.add(g); }); }
  readonly metroAt: { g: THREE.Group; x: number; z: number; name: string; ref: string }[] = [];

  // ---------------------------------------------------------------- 流式加载
  private dist(t: number, x: number, z: number) { const C = this.city, tx = C.bounds[0] + (t % C.nx) * C.tile, tz = C.bounds[1] + Math.floor(t / C.nx) * C.tile; return Math.hypot(Math.max(tx - x, 0, x - tx - C.tile), Math.max(tz - z, 0, z - tz - C.tile)); }
  private wanted(x: number, z: number): number[] { const C = this.city, R = this.near, o: number[] = [], i0 = Math.floor((x - R - C.bounds[0]) / C.tile), i1 = Math.floor((x + R - C.bounds[0]) / C.tile), j0 = Math.floor((z - R - C.bounds[1]) / C.tile), j1 = Math.floor((z + R - C.bounds[1]) / C.tile); for (let j = Math.max(0, j0); j <= Math.min(C.nz - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(C.nx - 1, i1); i++) { const t = j * C.nx + i; if (this.dist(t, x, z) < R) o.push(t); } return o.sort((a, b) => this.dist(a, x, z) - this.dist(b, x, z)); }
  /** 某点周围的瓦片是否就绪 */
  ready(x: number, z: number, r = 120) { return this.wanted(x, z).every((t) => this.dist(t, x, z) > r || this.tiles.has(t)); }
  private stream(x: number, z: number) {
    const w = this.wanted(x, z); this.queue = w.filter((t) => !this.tiles.has(t) && !this.pending.has(t)); for (const [t] of this.tiles) if (this.dist(t, x, z) > this.near + 260) this.drop(t); this.pump();
  }
  private pump() { for (const e of this.workers) while (e.busy < 2) { const t = this.queue[0]; if (t !== undefined && (this.regionsLeft === 0 || this.pending.size < 4 || !this.regions.length)) { this.queue.shift(); this.pending.add(t); e.busy++; e.w.postMessage({ k: 'tile', t, density: QUALITY[this.engine.quality].treeRange > 50 ? 1 : 0.55 }); } else if (this.next < this.regions.length) { const r = this.regions[this.next++]; e.busy++; e.w.postMessage({ k: 'region', id: r.id, x0: r.x, z0: r.z, size: REGION }); } else if (t !== undefined) { this.queue.shift(); this.pending.add(t); e.busy++; e.w.postMessage({ k: 'tile', t, density: 1 }); } else break; } }
  private next = 0;
  private receive(m: Msg, e: { busy: number }) { e.busy--; if (m.k === 'error') { console.error('瓦片生成失败', m.m); if (this.regionsLeft && m.m.includes('"region"')) this.regionsLeft--; } else if (m.k === 'tile') this.incoming.push(m.o); else if (m.k === 'region') this.region(m); this.pump(); this.onTile?.(); }
  private region(m: Extract<Msg, { k: 'region' }>) { this.regionsLeft--; const r = this.regions.find((q) => q.id === m.id)!, add = (d: Mesh | null | undefined, mat: THREE.Material, sh = true) => { if (!d) return; const e = new THREE.Mesh(toGeometry(d, mat === this.rail ? 'uv' : 'guv'), mat); e.position.set(r.x, 0, r.z); e.castShadow = sh; e.receiveShadow = true; e.layers.enable(1); e.updateMatrixWorld(); e.matrixAutoUpdate = false; this.scene.add(e); }; add(m.mass, this.facade); add(m.decks?.deck, this.groundDS); add(m.decks?.rail, this.rail); add(m.decks?.marks, this.marks, false); }
  /** 有真实店名或剧情招牌的门口，随机店招让开 */
  reserve: { x: number; z: number }[] = [];
  private kept: Cells<{ x: number; z: number }> | null = null;
  private clearSigns(a: Float32Array, ox: number, oz: number) { if (!a.length || !this.reserve.length) return a; if (!this.kept) { this.kept = new Cells(16); for (const p of this.reserve) this.kept.add([p.x, p.z, p.x, p.z], p); } const o: number[] = []; for (let i = 0; i < a.length; i += 8) { const x = a[i] + ox, z = a[i + 2] + oz, r = a[i + 5] / 2 + 2.6; if (a[i + 6] < 2 && [...this.kept.near(x - r, z - r, x + r, z + r)].some((p) => Math.hypot(p.x - x, p.z - z) < r)) continue; for (let k = 0; k < 8; k++) o.push(a[i + k]); } return Float32Array.from(o); }
  /** 观景处不长树：大南山山顶朝东的一侧 */
  clearings: { x: number; z: number; r: number }[] = [{ x: -3462, z: 3328, r: 24 }, { x: -3432, z: 3322, r: 27 }, { x: -3398, z: 3312, r: 30 }];
  private clearTrees(a: Float32Array, ox: number, oz: number) { const o: number[] = []; let cut = false; for (let i = 0; i < a.length; i += 6) { if (this.clearings.some((c) => Math.hypot(a[i] + ox - c.x, a[i + 2] + oz - c.z) < c.r)) { cut = true; continue; } for (let k = 0; k < 6; k++) o.push(a[i + k]); } return cut ? Float32Array.from(o) : a; }
  /** 传送等待时不经过帧循环，直接把到货的瓦片装上 */
  pumpTiles() { this.flush(4); }
  private bikeAt = new Map<number, Float32Array>();
  /** 附近停着的共享单车 */
  bikeNear(x: number, z: number, r: number) { const C = this.city, t = C.tileOf(x, z), a = this.bikeAt.get(t); if (!a) return null; const ox = C.bounds[0] + (t % C.nx) * C.tile, oz = C.bounds[1] + Math.floor(t / C.nx) * C.tile; let best: { x: number; z: number; yaw: number; kind: number } | null = null, bd = r; for (let i = 0; i < a.length; i += 5) { const d = Math.hypot(a[i] + ox - x, a[i + 2] + oz - z); if (d < bd) { bd = d; best = { x: a[i] + ox, z: a[i + 2] + oz, yaw: a[i + 3], kind: a[i + 4] }; } } return best; }
  /** 每帧最多装入 n 块，避免卡顿 */
  private flush(n: number) { while (n-- > 0 && this.incoming.length) this.install(this.incoming.shift()!); }
  private install(o: TileOut) {
    this.pending.delete(o.t); if (this.tiles.has(o.t)) return; const C = this.city, ox = C.bounds[0] + (o.t % C.nx) * C.tile, oz = C.bounds[1] + Math.floor(o.t / C.nx) * C.tile, g = new THREE.Group(); g.position.set(ox, 0, oz);
    const add = (d: Mesh | null, m: THREE.Material, cast = false, recv = true) => { if (!d) return; const e = new THREE.Mesh(toGeometry(d), m); e.castShadow = cast; e.receiveShadow = recv; e.userData.own = true; g.add(e); return e; };
    add(o.ground, this.ground); add(o.under, this.ground); add(o.water, this.water.inland, false, false); add(o.marks, this.marks); add(o.relief, this.facade, true); add(o.bits, this.bits, true); o.trees = this.clearTrees(o.trees, ox, oz); this.trees.add(o.t, o.trees, g, ox, oz); o.signs = this.clearSigns(o.signs, ox, oz); this.props.build(o, g, ox, oz); this.solids.add(o, ox, oz); this.bikeAt.set(o.t, o.props.bikes); this.scene.add(g); g.updateMatrixWorld(true); g.traverse((e) => { e.matrixAutoUpdate = false; });
    C.raster.set(o.t, o.raster); this.tiles.set(o.t, { group: g, t: o.t }); (this.mask.image.data as Uint8Array)[o.t] = 255; this.mask.needsUpdate = true;
  }
  private drop(t: number) { const e = this.tiles.get(t)!; this.tiles.delete(t); this.trees.remove(t); this.props.remove(t); this.solids.remove(t); this.bikeAt.delete(t); this.city.raster.delete(t); e.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); else if (o instanceof THREE.Mesh && o.userData.own) o.geometry.dispose(); }); this.scene.remove(e.group); (this.mask.image.data as Uint8Array)[t] = 0; this.mask.needsUpdate = true; }

  // ---------------------------------------------------------------- 每帧
  private sx = 1e9; private sz = 1e9;
  update(dt: number, hour: number, focus: THREE.Vector3, sheltered = false) {
    this.time += dt; const cam = this.engine.camera, n = this.sky.night; if (Math.hypot(focus.x - this.sx, focus.z - this.sz) > 40) { this.sx = focus.x; this.sz = focus.z; this.stream(focus.x, focus.z); } this.flush(1);
    this.sky.update(hour, dt, this.time, cam.position, focus, sheltered); env.uTime.value = this.time; env.uNight.value = n; env.uWet.value = this.sky.wet.uWet.value;
    const late = hour < 5 ? smooth(1.5, 0, hour) : 1; env.uLit.value.set(hour > 17 || hour < 5 ? 0.07 + 0.36 * late * (1 - smooth(21.5, 24, hour) * 0.6) : 0.35, hour > 17 || hour < 5 ? 0.06 + 0.44 * smooth(17.5, 20, hour > 12 ? hour : 24) * (hour < 5 ? late : 1 - smooth(22.8, 24, hour) * 0.45) : 0.12, hour > 8 || hour < 1 ? 0.86 : 0.22); env.uShow.value = hour > 18.6 && hour < 23 ? Math.min(smooth(18.6, 19.3, hour), 1 - smooth(22.6, 23, hour)) : hour >= 23 || hour < 5 ? 0.08 : 0;
    this.trees.update(cam.position, this.time); if (this.grass.mesh.visible) this.grass.update(focus, this.time); this.props.update(n, this.time); this.landmarks.update(this.time); for (const m of this.metroAt) m.g.visible = Math.abs(m.x - focus.x) + Math.abs(m.z - focus.z) < 420;
    const u = this.water.mat.uniforms, s = this.sky.mat.uniforms; u.uSun.value.copy(this.sky.lightDir); u.uSunCol.value.copy(this.sky.sun.color).multiplyScalar(this.sky.sun.intensity * 0.3); u.uSky.value.copy(s.uHor.value); u.uTop.value.copy(s.uTop.value); u.uRain.value = this.sky.rain; this.water.mesh.position.set(Math.round(cam.position.x / 200) * 200, 0, Math.round(cam.position.z / 200) * 200); this.water.mesh.updateMatrixWorld();
    // 最近的几盏路灯用真正的点光源
    if (n > 0.05) { const near: [number, number, number, number][] = []; for (const a of this.props.lampAt.values()) for (let i = 0; i < a.length; i += 3) { const d = (a[i] - focus.x) ** 2 + (a[i + 2] - focus.z) ** 2; if (d < 3600) near.push([d, a[i], a[i + 1], a[i + 2]]); } near.sort((p, q) => p[0] - q[0]); this.lights.forEach((l, i) => { const q = near[i]; if (q) { l.position.set(q[1], q[2] + 7, q[3]); l.intensity = n * 85 * (1 - smooth(1600, 3600, q[0])); } else l.intensity = 0; }); } else for (const l of this.lights) l.intensity = 0;
  }
  private seaT = 0; private seaNear = false;
  render(fade = 0) { const cam = this.engine.camera; if (this.time - this.seaT > 0.5) { this.seaT = this.time; this.seaNear = false; for (let a = 0; a < 16 && !this.seaNear; a++) for (const r of [40, 140, 320, 600]) { const x = cam.position.x + Math.cos(a * 0.3927) * r, z = cam.position.z + Math.sin(a * 0.3927) * r, i = Math.floor((x - this.city.bounds[0]) / 4), j = Math.floor((z - this.city.bounds[1]) / 4); if (i < 0 || j < 0 || i >= this.coverW || j >= this.coverH || this.cover[j * this.coverW + i] === Surf.Sea) { this.seaNear = true; break; } } }
    this.water.update(this.engine.renderer, this.scene, cam, this.time, this.seaNear); this.engine.grade.uniforms.uFade.value = fade; this.engine.render(this.scene, this.sky.exposure, this.sky.night, this.sky.atmo); }
  get stats() { return { tiles: this.tiles.size, pending: this.pending.size, regionsLeft: this.regionsLeft }; }
}
