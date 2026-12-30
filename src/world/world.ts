// 世界装配与流式加载：近处瓦片按距离装卸，远处用低精度地面 + 常驻的建筑主体。
import * as THREE from 'three';
import { Cells, Surf, WATER_DROP, type City, type CityFiles, type Line } from './city';
import type { DeckOut, Mesh, TileOut } from './tilegen';
import type { Req } from './worker';
import { TileBlocks } from './tileBlocks';
import { bitsMaterial, env, facadeMaterial, groundMaterial, marksMaterial, railMaterial, toGeometry } from './materials';
import { wearMaterial } from './roadWear';
import { staticBounds } from './geometry';
import { Water, WATER_Y } from './water';
import { RainCover } from './rainCover';
import { Sky } from './sky';
import { fleetGlass } from './glass';
import { Grass, Trees } from './trees';
import { Props } from './props';
import { Solids } from './solids';
import { Landmarks, farScenery } from './landmarks';
import { QUALITY, type Engine, type Quality } from '../engine/renderer';
import { skipHidden, staticGroup } from '../engine/sceneGraph';
import type { Cover } from './cover';
import { smooth } from '../util/math';

const REGION = 1152; // 建筑主体按 3×3 块瓦片合并
interface Region { id: number; x: number; z: number; buildings: number[]; decks: number[] }
interface Detail { mesh: THREE.Mesh; box: THREE.Box3; range: number }
interface Tile { group: THREE.Group; t: number }
type Job = Exclude<Req, { k: 'init' }>;
interface Slot { w: Worker; active: Job[] }
type Msg = { k: 'ready' } | { k: 'tile'; o: TileOut } | { k: 'region'; id: number; mass: Mesh | null; decks: DeckOut | null } | { k: 'error'; m: string };

export class World {
  /** 装入后不再移动的街区、桥梁和站口 */
  private fixed = staticGroup();
  scene = skipHidden(new THREE.Scene()); sky: Sky; water: Water; trees = new Trees(); grass: Grass; props = new Props(); solids: Solids; landmarks: Landmarks; /** 地表类别图（4 米一格），地图界面也用 */ cover!: Uint8Array; coverW = 0; coverH = 0;
  private readonly rainCover = new RainCover();
  readonly facade = facadeMaterial(); private ground = groundMaterial(this.props.lamps,this.rainCover); private groundDS: THREE.MeshStandardMaterial; private marks = marksMaterial(this.props.lamps); private wear = wearMaterial(); private bits = bitsMaterial(); private rail = railMaterial();
  private detail: Detail[] = [];
  private tiles = new Map<number, Tile>();
  private blocks: TileBlocks;
  private pending = new Set<number>();
  private workers: Slot[] = [];
  private retry: Job[] = [];
  private retried = new Set<Job>();
  private queue: number[] = [];
  private regions: Region[] = [];
  private mask!: THREE.DataTexture;
  private lights: THREE.PointLight[] = [];
  private incoming: TileOut[] = [];
  private onTile: ((error?: Error) => void) | null = null;
  onStreamError?: (error: Error) => void;
  regionsLeft = 0;
  time = 0;
  near = 700;
  constructor(readonly city: City, private engine: Engine) { this.blocks = new TileBlocks(city); this.sky = new Sky(this.scene, engine.renderer, this.rainCover); this.grass = new Grass(city); this.solids = new Solids(city,this.props.parked.parking); this.scene.add(this.fixed, this.grass.mesh, this.props.group, this.trees.group); this.groundDS = this.ground.clone(); this.groundDS.onBeforeCompile = this.ground.onBeforeCompile; this.groundDS.side = THREE.DoubleSide; this.water = null!; this.landmarks = null!; }

  async build(step: (label: string, p: number) => Promise<void>, at: { x: number; z: number }, files: CityFiles, cover: Cover) {
    await step('描出深圳湾的岸线', 0.3);
    const n = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 4) - 2));
    const workers = Array.from({ length: n }, () => new Promise<void>((resolve, reject) => {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      const e: Slot = { w, active: [] };
      let up = false;
      w.onmessage = (m: MessageEvent<Msg>) => {
        if (m.data.k === 'ready') { up = true; resolve(); }
        else if (!up && m.data.k === 'error') reject(new Error('地图数据读取失败：' + m.data.m));
        else this.receive(m.data, e);
      };
      const lost = (reason: string) => {
        w.terminate();
        this.workers = this.workers.filter(s => s !== e);
        if (!up) return reject(new Error('地图工作线程启动失败：' + reason));
        if (!this.workers.length) return this.report(new Error('地图加载中断，请刷新后重试'));
        // 未完成的任务交给其余线程，不让 pending 永久占住队列。
        for (const job of e.active) this.failed(job,reason);
        this.pump();
      };
      w.onerror = err => lost(err.message);
      w.onmessageerror = () => lost('地图数据传输失败');
      w.postMessage({ k: 'init', files:[files[0], files[1]] });
      this.workers.push(e);
    }));
    try {
      this.installCover(cover);
      this.farGround(cover.terrain);
      await Promise.all(workers);
    } catch (error) {
      for (const { w } of this.workers) w.terminate();
      throw error;
    }
    this.clearings.push(...this.landmarks.wheel.clearings);
    this.solids.addSupports(this.landmarks.wheel.supports);
    this.scene.add(this.water.mesh, this.landmarks.group, farScenery(this.facade));
    this.metro();
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffd2a0, 0, 24, 1.6);
      // 镜像共用主镜头的灯光配置，避免相同材质按两种灯光数量重复编译。
      l.layers.enable(1);
      this.lights.push(l);
      this.scene.add(l);
    }
    await step('把楼一栋栋立起来', 0.42);
    // 只分桶一次，避免每个区块遍历全市的建筑和高架。
    const [x0, z0, x1, z1] = this.city.bounds, cols = Math.ceil((x1 - x0) / REGION);
    const regionAt = (x: number, z: number) => {
      if (x < x0 || z < z0 || x >= x1 || z >= z1) return;
      return this.regions[Math.floor((z - z0) / REGION) * cols + Math.floor((x - x0) / REGION)];
    };
    for (let z = z0; z < z1; z += REGION) for (let x = x0; x < x1; x += REGION) {
      this.regions.push({ id: 0, x, z, buildings: [], decks: [] });
    }
    for (const b of this.city.buildings) regionAt(b.cx, b.cz)?.buildings.push(b.id);
    this.city.decks.forEach((d, i) => {
      const p = this.city.roads[d.road].p;
      regionAt(p[d.a * 2], p[d.a * 2 + 1])?.decks.push(i);
    });
    const dist = (r: Region) => (r.x + REGION / 2 - at.x) ** 2 + (r.z + REGION / 2 - at.z) ** 2;
    this.regions = this.regions.filter(r => r.buildings.length || r.decks.length).sort((a, b) => dist(a) - dist(b));
    this.regions.forEach((r, i) => { r.id = i; });
    this.regionsLeft = this.regions.length;
    this.water.setSize(this.engine.renderer.domElement.width, this.engine.renderer.domElement.height);
    this.setQuality();
    const need = this.wanted(at.x, at.z).filter(t => this.dist(t, at.x, at.z) < 300);
    this.stream(at.x, at.z);
    await new Promise<void>((ok, reject) => {
      let timeout: ReturnType<typeof setTimeout>;
      const regionCount = Math.min(24, this.regions.length);
      this.onTile = error => {
        clearTimeout(timeout);
        if (error) {
          this.onTile = null;
          for (const { w } of this.workers) w.terminate();
          reject(error);
          return;
        }
        this.flush(99);
        const loaded = need.filter(t => this.tiles.has(t)).length;
        const blocks = this.regions.length - this.regionsLeft;
        const k = (need.length ? loaded / need.length : 1) * .5 + .5 * (regionCount ? Math.min(1, blocks / regionCount) : 1);
        void step('把楼一栋栋立起来', .45 + k * .4);
        if (k >= 1) { this.onTile = null; ok(); return; }
        // 慢设备只要有进展就继续等，连续没有回包才报错。
        timeout = setTimeout(() => this.onTile?.(new Error('街区加载超时，请刷新后重试')), 40000);
      };
      this.onTile();
    });
  }
  setQuality() { const q = QUALITY[this.engine.quality]; this.near = q.near; this.trees.range = q.treeRange; this.trees.far = q.near; this.water.reflect = q.reflect; this.grass.mesh.visible = q.grass > 0; if (q.grass) this.grass.setDensity(q.grass); this.sky.setShadows(q.shadow, q.shadowRange, q.farShadow); this.sx = Infinity; }

  /** 编好某一档画质要用的着色器。extra 是还没有放进场景的模型，limit 是同时编译的数量。 */
  prepare(q: Quality, extra: THREE.Object3D[] = [], limit?: number) {
    return this.engine.prepare(this.scene,[this.scene,...extra],limit,
      run => this.sky.withFarShadow(QUALITY[q].farShadow > 0,run));
  }

  // ---------------------------------------------------------------- 远景地面
  private installCover({width,height,surface,shore}: Cover) {
    this.coverW = width;
    this.coverH = height;
    this.cover = surface;
    const [x0,z0,x1,z1] = this.city.bounds;
    const t = new THREE.DataTexture(shore,width/2,height/2,THREE.RedFormat);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    this.water = new Water(t,[x0,z0,x1-x0,z1-z0]);
    this.landmarks = new Landmarks(this.city,this.facade);
  }
  private farGround(d: Uint8Array) {
    const C = this.city, W = this.coverW/2, H = this.coverH/2, [x0,z0] = C.bounds;
    const t = new THREE.DataTexture(d, W, H, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    this.mask = new THREE.DataTexture(new Uint8Array(C.nx * C.nz), C.nx, C.nz, THREE.RedFormat); this.mask.needsUpdate = true;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 }); m.onBeforeCompile = (s) => { Object.assign(s.uniforms, { tCov: { value: t }, tMask: { value: this.mask }, uB: { value: new THREE.Vector4(x0, z0, C.nx * C.tile, C.nz * C.tile) } }); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vG; uniform vec4 uB;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvG = (position.xz - uB.xy) / uB.zw;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vG; uniform sampler2D tCov, tMask;').replace('#include <color_fragment>', 'if (texture2D(tMask, vG).r > .5) discard; vec4 cv = texture2D(tCov, vG); if (cv.a < .5) discard; diffuseColor.rgb = cv.rgb / max(cv.a, .01);'); };
    const S = 3, cells = 48, n = (C.nx * C.tile) / C.cell, nz = (C.nz * C.tile) / C.cell; // 每 48 米一个顶点，每 48 格一片
    for (let bz = 0; bz < nz; bz += S * cells) for (let bx = 0; bx < n; bx += S * cells) { const w = Math.min(cells, (n - bx) / S), h = Math.min(cells, (nz - bz) / S), p: number[] = [], nr: number[] = [], ix: number[] = []; const o: [number, number, number] = [0, 1, 0]; for (let j = 0; j <= h; j++) for (let i = 0; i <= w; i++) { const gi = bx + i * S, gj = bz + j * S, x = x0 + gi * C.cell, z = z0 + gj * C.cell; C.normal(x, z, o); p.push(x, C.terrain[gj * C.gw + gi] / 50 - 0.1, z); nr.push(...o); if (i < w && j < h) { const q = j * (w + 1) + i; ix.push(q, q + w + 1, q + 1, q + 1, q + w + 1, q + w + 2); } } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nr, 3)); g.setIndex(ix); const me = new THREE.Mesh(g, m); me.receiveShadow = true; me.layers.enable(1); me.matrixAutoUpdate = false; staticBounds(me, me.position); this.scene.add(me); }
  }
  // 所有出入口都可查询、导航。走近后才为站名分配画布和贴图。
  readonly metroAt: { g?: THREE.Group; x: number; y: number; z: number; yaw: number; name: string; ref: string; lines: Line[] }[] = [];
  private metro() {
    for (const s of this.city.stations) {
      const lines = [...new Map(s.lines.map(i => [this.city.lines[i].name, this.city.lines[i]])).values()];
      s.ent.forEach(([x, z, ref], i) => {
        const r = this.city.nearestRoad(x,z,70);
        let yaw = r ? Math.atan2(r.uz, -r.ux) : 0;
        // 从街上看向正门。道路中心线的测绘方向不能决定出口朝哪边开。
        if (r && (r.x-x)*r.uz - (r.z-z)*r.ux < 0) yaw += Math.PI;
        const m = { x, y:this.city.ground(x,z)+.15, z, yaw, name:s.name, ref:ref || String.fromCharCode(65+i), lines };
        this.metroAt.push(m);
        this.solids.addEntrance(m);
      });
    }
  }
  private metroX = Infinity;
  private metroZ = Infinity;
  private updateMetro(focus: THREE.Vector3) {
    if ((focus.x-this.metroX)**2 + (focus.z-this.metroZ)**2 < 12**2) return;
    this.metroX = focus.x;
    this.metroZ = focus.z;
    for (const m of this.metroAt) {
      const distance = Math.abs(m.x-focus.x) + Math.abs(m.z-focus.z);
      // 在显示边界之外多保留一段，来回过街时无需反复创建站名贴图。
      if (m.g && distance > 600) {
        this.props.entrances.release(m.g);
        m.g = undefined;
      }
      const visible = distance < 420;
      if (visible && !m.g) {
        const g = m.g = this.props.entrances.build(m.name, m.ref, m.lines);
        g.position.set(m.x, m.y, m.z);
        g.rotation.y = m.yaw;
        g.userData.metro = m.name;
        this.fixed.add(g);
        g.updateMatrixWorld(true);
        g.traverse(o => { o.matrixAutoUpdate = false; });
      }
      if (m.g) m.g.visible = visible;
    }
  }

  // ---------------------------------------------------------------- 流式加载
  private dist(t: number, x: number, z: number) { const C = this.city, tx = C.bounds[0] + (t % C.nx) * C.tile, tz = C.bounds[1] + Math.floor(t / C.nx) * C.tile; return Math.hypot(Math.max(tx - x, 0, x - tx - C.tile), Math.max(tz - z, 0, z - tz - C.tile)); }
  private wanted(x: number, z: number): number[] { const C = this.city, R = this.near, o: number[] = [], i0 = Math.floor((x - R - C.bounds[0]) / C.tile), i1 = Math.floor((x + R - C.bounds[0]) / C.tile), j0 = Math.floor((z - R - C.bounds[1]) / C.tile), j1 = Math.floor((z + R - C.bounds[1]) / C.tile); for (let j = Math.max(0, j0); j <= Math.min(C.nz - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(C.nx - 1, i1); i++) { const t = j * C.nx + i; if (this.dist(t, x, z) < R) o.push(t); } return o.sort((a, b) => this.dist(a, x, z) - this.dist(b, x, z)); }
  /** 某点周围的瓦片是否就绪 */
  ready(x: number, z: number, r = 120) { return this.wanted(x, z).every((t) => this.dist(t, x, z) > r || this.tiles.has(t)); }
  /** 要装的街区都已装好 */
  get settled() { return !this.queue.length && !this.pending.size && !this.incoming.length; }
  /** 传送先取到落脚点的地表，再卸载出发地。断网时仍能在原地继续玩。 */
  prepareArrival(x: number, z: number) {
    return this.blocks.ensure(this.wanted(x,z).filter(t => this.dist(t,x,z) <= 120));
  }
  private retryStreamAt = 0;
  private stream(x: number, z: number) {
    this.sx = x; this.sz = z;
    const w = this.wanted(x, z);
    this.queue = w.filter(t => !this.tiles.has(t) && !this.pending.has(t));
    for (const [t] of this.tiles) if (this.dist(t,x,z) > this.near + 260) this.drop(t);
    if (this.time >= this.retryStreamAt) {
      this.retryStreamAt = 0;
      this.blocks.ensure(this.queue)?.then(() => this.pump(), () => {
        if (!this.retryStreamAt && this.queue.some(t => !this.blocks.get(t))) {
          this.retryStreamAt = this.time + 10;
          this.report(new Error('部分街区下载失败，联网后将自动重试'));
        }
        this.pump();
      });
    }
    this.pump();
  }
  private next = 0;
  private pump() {
    for (const e of this.workers) while (e.active.length < 2) {
      let job = this.retry.shift();
      if (!job && this.queue.length && (this.next >= this.regions.length || this.pending.size < 4)) {
        const i = this.queue.findIndex(t => this.blocks.get(t));
        const t = this.queue[i], block = i >= 0 ? this.blocks.get(t) : undefined;
        if (block) {
          this.queue.splice(i,1);
          this.pending.add(t);
          // 不把 subarray 的整块底层 ArrayBuffer 一起复制给工作线程。
          job = { k:'tile', t, block:block.slice() };
        }
      }
      if (!job && this.next < this.regions.length) {
        job = { k: 'region', ...this.regions[this.next++] };
      }
      if (!job) break;
      e.active.push(job);
      e.w.postMessage(job);
    }
  }
  private report(error: Error) {
    if (this.onTile) this.onTile(error);
    else {
      console.error(error);
      this.onStreamError?.(error);
    }
  }
  private failed(job: Job, message: string) {
    if (!this.retried.delete(job)) {
      this.retried.add(job);
      this.retry.push(job);
      return;
    }
    if (job.k === 'tile') this.pending.delete(job.t);
    else this.regionsLeft--;
    console.error('街区生成失败', job.k, job.k === 'tile' ? job.t : job.id, message);
    this.report(new Error('部分街区未能加载，请刷新后重试'));
  }
  private receive(m: Msg, e: Slot) {
    // 每个工作线程按发送顺序同步处理任务。
    const job = e.active.shift();
    if (!job) return;
    if (m.k === 'error') this.failed(job,m.m);
    else {
      this.retried.delete(job);
      if (m.k === 'tile') this.incoming.push(m.o);
      else if (m.k === 'region') this.region(m);
    }
    this.pump();
    this.onTile?.();
  }
  private region(m: Extract<Msg, { k: 'region' }>) {
    this.regionsLeft--;
    const r = this.regions[m.id];
    const add = (d: Mesh | null | undefined, mat: THREE.Material, range = Infinity, shadow = true) => {
      if (!d) return;
      const mesh = new THREE.Mesh(toGeometry(d, mat === this.rail ? 'uv' : 'guv'), mat);
      mesh.position.set(r.x, 0, r.z);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.layers.enable(2); // 远景投影不依赖镜面层的距离裁剪
      mesh.updateMatrixWorld();
      mesh.matrixAutoUpdate = false;
      this.fixed.add(mesh);
      // 以实际几何边界判断，跨越多个区块的长桥不会从中间消失。
      this.detail.push({ mesh, box: staticBounds(mesh, mesh.position), range });
    };
    add(m.mass, this.facade);
    if (m.decks) this.solids.addBarriers(m.decks.barriers);
    add(m.decks?.deck, this.groundDS, 5200);
    add(m.decks?.rail, this.rail, 1400);
    add(m.decks?.marks, this.marks, 900, false);
    add(m.decks?.wear, this.wear, 175, false);
  }
  /** 有真实店名或剧情招牌的门口，随机店招让开 */
  reserve: { x: number; z: number }[] = [];
  private kept: Cells<{ x: number; z: number }> | null = null;
  private clearSigns(a: Float32Array, ox: number, oz: number) { if (!a.length || !this.reserve.length) return a; if (!this.kept) { this.kept = new Cells(16); for (const p of this.reserve) this.kept.add([p.x, p.z, p.x, p.z], p); } const o: number[] = []; for (let i = 0; i < a.length; i += 8) { const x = a[i] + ox, z = a[i + 2] + oz, r = a[i + 5] / 2 + 2.6; if (a[i + 6] < 2 && [...this.kept.near(x - r, z - r, x + r, z + r)].some((p) => Math.hypot(p.x - x, p.z - z) < r)) continue; for (let k = 0; k < 8; k++) o.push(a[i + k]); } return Float32Array.from(o); }
  /** 观景处不长树：大南山山顶朝东的一侧 */
  clearings: { x: number; z: number; r: number }[] = [{ x: -3462, z: 3328, r: 24 }, { x: -3432, z: 3322, r: 27 }, { x: -3398, z: 3312, r: 30 }];
  private clearTrees(a: Float32Array, ox: number, oz: number) {
    const size = this.city.tile;
    const zones = this.clearings.filter(c => c.x+c.r >= ox && c.x-c.r < ox+size && c.z+c.r >= oz && c.z-c.r < oz+size);
    if (!zones.length) return a;
    let n = 0;
    for (let i=0; i<a.length; i+=6) {
      const x = a[i]+ox, z = a[i+2]+oz;
      if (zones.some(c => (c.x-x)**2 + (c.z-z)**2 < c.r**2)) continue;
      if (i !== n) a.copyWithin(n, i, i+6);
      n += 6;
    }
    return a.subarray(0,n);
  }
  /** 传送等待时不经过帧循环，直接把到货的瓦片装上 */
  pumpTiles() { this.flush(4); }
  bikeNear(x: number, z: number, r: number) { return this.props.bikeNear(x,z,r); }
  /** 每帧最多装入 n 块，避免卡顿 */
  private flush(n: number) { const some = this.incoming.length > 0; while (n-- > 0 && this.incoming.length) this.install(this.incoming.shift()!); return some; }
  private install(o: TileOut) {
    this.pending.delete(o.t);
    // 地铁传送前派发的任务可能现在才完成。丢掉过期网格，避免占用显存。
    if (this.tiles.has(o.t) || this.dist(o.t, this.sx, this.sz) > this.near + 260) return;
    const C = this.city, ox = C.bounds[0] + (o.t % C.nx) * C.tile, oz = C.bounds[1] + Math.floor(o.t / C.nx) * C.tile, g = new THREE.Group(); g.position.set(ox, 0, oz);
    const add = (d: Mesh | null, m: THREE.Material, cast = false, recv = true) => {
      if (!d) return;
      const e = new THREE.Mesh(toGeometry(d), m);
      e.castShadow = cast;
      e.receiveShadow = recv;
      e.userData.own = true;
      staticBounds(e, g.position);
      g.add(e);
      return e;
    };
    add(o.ground, this.ground); add(o.under, this.ground); add(o.water, this.water.inland, false, false); add(o.marks, this.marks); add(o.wear, this.wear, false, false); add(o.relief, this.facade, true); add(o.bits, this.bits, true); o.trees = this.clearTrees(o.trees, ox, oz); this.trees.add(o.t, o.trees, ox, oz); o.signs = this.clearSigns(o.signs, ox, oz);
    // 车位先做碰撞筛选，再用同一份结果创建模型和阴影。
    this.solids.add(o, ox, oz);
    this.props.build(o, g, ox, oz);
    this.fixed.add(g); g.updateMatrixWorld(true); g.traverse((e) => { e.matrixAutoUpdate = false; });
    C.raster.set(o.t, o.raster); this.grass.invalidate(ox, oz); this.tiles.set(o.t, { group: g, t: o.t }); (this.mask.image.data as Uint8Array)[o.t] = 255; this.mask.needsUpdate = true;
  }
  private drop(t: number) { const e = this.tiles.get(t)!; this.tiles.delete(t); this.trees.remove(t); this.props.remove(t); this.solids.remove(t); this.city.raster.delete(t); e.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); else if (o instanceof THREE.Mesh && o.userData.own) o.geometry.dispose(); }); e.group.removeFromParent(); (this.mask.image.data as Uint8Array)[t] = 0; this.mask.needsUpdate = true; }

  // ---------------------------------------------------------------- 每帧
  private sx = 1e9; private sz = 1e9;
  update(dt: number, hour: number, focus: THREE.Vector3) {
    this.time += dt;
    const cam = this.engine.camera;
    if (Math.hypot(focus.x - this.sx, focus.z - this.sz) > 40 || (this.retryStreamAt && this.time >= this.retryStreamAt)) {
      this.stream(focus.x, focus.z);
    }
    const installed = this.flush(1);
    this.sky.update(hour, dt, this.time, focus);
    const sky = this.sky.mat.uniforms;
    fleetGlass.update(this.city,focus,cam.position,sky.uHor.value,sky.uTop.value);
    if (this.sky.rain > .03 || this.sky.wet.uWet.value > .01) this.rainCover.update(this.city,cam.position);
    const n = this.sky.night;
    // 雾已完全盖住的远景不再传给 GPU，保留主城天际线和山顶远眺。
    const fogRange = 3.1 / this.sky.fog.density;
    for (const { mesh, box, range } of this.detail) {
      const d = box.distanceToPoint(cam.position);
      mesh.visible = d <= Math.min(range, fogRange);
      // 倒影保留近岸街区与桥梁。单独建模的地标和山体不受此限制。
      if (d < (range === Infinity ? 2600 : 750)) mesh.layers.enable(1);
      else mesh.layers.disable(1);
    }
    env.uTime.value = this.time; env.uNight.value = n; env.uRain.value = this.sky.rain; env.uWet.value = this.sky.wet.uWet.value;
    const late = hour < 5 ? smooth(1.5, 0, hour) : 1; env.uLit.value.set(hour > 17 || hour < 5 ? 0.07 + 0.36 * late * (1 - smooth(21.5, 24, hour) * 0.6) : 0.35, hour > 17 || hour < 5 ? 0.06 + 0.44 * smooth(17.5, 20, hour > 12 ? hour : 24) * (hour < 5 ? late : 1 - smooth(22.8, 24, hour) * 0.45) : 0.12, hour > 8 || hour < 1 ? 0.86 : 0.22); env.uShow.value = hour > 18.6 && hour < 23 ? Math.min(smooth(18.6, 19.3, hour), 1 - smooth(22.6, 23, hour)) : hour >= 23 || hour < 5 ? 0.08 : 0;
    this.grass.mesh.visible = QUALITY[this.engine.quality].grass > 0 && cam.position.distanceToSquared(focus) < 60 ** 2;
    if (this.grass.mesh.visible) this.grass.update(focus, this.time); /* 装街区的这一帧已经够忙，路灯和街具推迟到没有新街区时再重算 */ if (!installed) this.props.update(n, this.time, cam.position); this.landmarks.update(this.time, cam.position); this.updateMetro(focus);
    const u = this.water.mat.uniforms, s = this.sky.mat.uniforms; u.uSun.value.copy(this.sky.lightDir); u.uSunCol.value.copy(this.sky.sun.color).multiplyScalar(this.sky.sun.intensity * 0.3); u.uSky.value.copy(s.uHor.value); u.uTop.value.copy(s.uTop.value); u.uRain.value = this.sky.rain; this.water.mesh.position.set(Math.round(cam.position.x / 200) * 200, 0, Math.round(cam.position.z / 200) * 200); this.water.mesh.updateMatrixWorld();
    this.updateLights(focus, n, dt);
  }

  private lightFocus = new THREE.Vector3(Infinity, 0, 0);
  private lampVersion = -1;
  private targets: (THREE.Vector3 | null)[] = [];
  private updateLights(p: THREE.Vector3, night: number, dt: number) {
    if (night <= .01) {
      for (const l of this.lights) l.intensity = 0;
      this.lightFocus.x = Infinity;
      return;
    }
    // 停在原地时复用附近灯位。跨路口时保留仍在前四名的灯，换灯先渐隐。
    const moved = p.distanceToSquared(this.lightFocus);
    if (moved > 2.5 ** 2 || this.lampVersion !== this.props.lampVersion) {
      this.lightFocus.copy(p);
      this.lampVersion = this.props.lampVersion;
      const near: { d: number; pos: THREE.Vector3 }[] = [];
      for (const a of this.props.lampAt.values()) for (let i = 0; i < a.length; i += 3) {
        const d = (a[i]-p.x)**2 + (a[i+2]-p.z)**2;
        if (d < 60 ** 2) near.push({ d, pos: new THREE.Vector3().fromArray(a,i) });
      }
      const best = near.sort((a,b) => a.d-b.d).slice(0, this.lights.length);
      this.targets = this.lights.map(l => {
        const i = best.findIndex(t => t.pos.equals(l.position));
        return i < 0 ? null : best.splice(i,1)[0].pos;
      });
      for (let i = 0; i < this.lights.length && best.length; i++) this.targets[i] ??= best.shift()!.pos;
    }
    const power = 70 * night;
    const step = moved > 40**2 ? 100 : dt * 440;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i], target = this.targets[i];
      if (!target || !target.equals(l.position)) {
        l.intensity = Math.max(0, l.intensity - step);
        if (l.intensity || !target) continue;
        l.position.copy(target);
      }
      const d = (p.x - target.x)**2 + (p.z - target.z)**2;
      const intensity = power * (1 - smooth(36**2,60**2,d));
      l.intensity += THREE.MathUtils.clamp(intensity - l.intensity, -step, step);
    }
  }
  private waterScanT = -Infinity;
  private waterPlane: number | null = null;
  private scanEye = new THREE.Vector3();
  private scanView = new THREE.Quaternion();
  private sample = new THREE.Vector3();

  /** 视锥内均匀取样，根据可见面积选择海面或最近的湖面作为唯一镜面。 */
  private visibleWater(cam: THREE.PerspectiveCamera) {
    if (!this.water.reflect || cam.position.y > 260) return null;
    if (this.time >= this.waterScanT && this.time - this.waterScanT < .25 &&
        cam.position.distanceToSquared(this.scanEye) < 8 ** 2 &&
        Math.abs(cam.quaternion.dot(this.scanView)) > .99) return this.waterPlane;
    this.scanEye.copy(cam.position);
    this.scanView.copy(cam.quaternion);
    this.waterScanT = this.time;
    const eye = cam.position, C = this.city, q = this.sample, [x0,z0] = C.bounds;
    const aboveLake = Math.max(1, eye.y - C.ground(eye.x,eye.z) + WATER_DROP);
    let sea = 0, lake = 0, min = Infinity, level = 0;
    for (let j = 0; j < 12; j++) for (let i = 0; i < 15; i++) {
      // 将屏幕格点反投影到近似水位，随后用地形修正湖面的高度。
      q.set((i+.5)/7.5 - 1, (j+.5)/6 - 1, 0).unproject(cam).sub(eye).normalize();
      if (q.y >= -.002) continue;
      let d = aboveLake / -q.y;
      if (d > 920) continue;
      let x = eye.x + q.x*d, z = eye.z + q.z*d;
      const u = Math.floor((x-x0)/4), v = Math.floor((z-z0)/4);
      if (u >= 0 && v >= 0 && u < this.coverW && v < this.coverH && this.cover[v*this.coverW+u] === Surf.Water) {
        const h = C.ground(x,z) - WATER_DROP;
        if (h < eye.y && d < this.near) {
          lake++;
          if (d < min) { min = d; level = Math.round(h * 4) * .25; }
        }
        continue;
      }
      d = eye.y / -q.y;
      if (d <= 0 || d > 900) continue;
      x = eye.x + q.x*d; z = eye.z + q.z*d;
      const a = Math.floor((x-x0)/4), b = Math.floor((z-z0)/4);
      if (a < 0 || b < 0 || a >= this.coverW || b >= this.coverH || this.cover[b*this.coverW+a] === Surf.Sea) sea++;
    }
    this.waterPlane = lake > sea && lake >= 3 ? level : sea >= 3 ? WATER_Y : null;
    return this.waterPlane;
  }

  render(fade = 0) {
    const cam = this.engine.camera;
    // 反射查询也依赖逆视图矩阵，拍照、驾驶和标题镜头都要先同步。
    cam.updateMatrixWorld();
    this.trees.update(cam, this.time);
    this.water.update(this.engine.renderer, this.scene, cam, this.time, this.visibleWater(cam));
    this.engine.grade.uniforms.uFade.value = fade;
    this.engine.render(this.scene, this.sky.exposure, this.sky.night, this.sky.atmo);
  }
  get stats() { return { tiles: this.tiles.size, pending: this.pending.size, regionsLeft: this.regionsLeft }; }
}
