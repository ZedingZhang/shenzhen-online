// 主循环与玩法：时间、需求、交互、导航、主线。工作相关在 jobs.ts，手机和各类窗口在 screens.ts。
import * as THREE from 'three';
import type { Engine } from '../engine/renderer';
import { AutoQuality } from '../engine/quality';
import { QUALITY, type Quality } from '../engine/renderer';
import type { World } from '../world/world';
import { Nav, type Mode } from '../world/nav';
import { FootPath } from '../world/footPath';
import { Traffic, type Block, type Car } from '../world/traffic';
import { Peds, type PedModel } from '../world/peds';
import { Cells, type Poi } from '../world/city';
import { textPlane } from '../world/props';
import { carReach, streetKey, streetType, type StreetCar } from '../world/parking';
import type { DriverEvent } from '../world/driverResponse';
import { plateText } from '../world/plates';
import { streetPaint } from '../world/vehicles';
import type { AutoType } from '../world/vehicleSize';
import { Takeover } from '../actors/takeover';
import { B } from '../actors/figure';
import { aimLights } from '../world/roadLights';
import { Hostel } from '../world/hostel';
import { RiceRollShop } from '../world/riceRolls';
import { MotionFx } from '../world/motionFx';
import { Bystander } from '../actors/bystander';
import { BIKE_COLORS } from '../actors/bike';
import { umbrellaGeometry, umbrellaMaterial } from '../actors/umbrella';
import { FollowCam, Player, Ride } from '../actors/player';
import { Human, buildHumanGeometry, randomLook, type Look } from '../actors/humanoid';
import type { Input } from '../engine/input';
import type { Audio } from '../audio/audio';
import type { MapMark, UI } from '../ui/ui';
import { CityMap } from '../ui/map';
import { Guide } from './guide';
import type { Door, Sites } from './sites';
import { ShopSigns } from './shopsigns';
import { Jobs, orderTarget } from './jobs';
import { completed, currentQuest, officeHours } from './progress';
import { routeLength, type Destination } from './places';
import { Screens } from './screens';
import { drawOnce, rareModels } from './warmup';
import { HOMES, MENUS, PLACES, QUESTS, ROLLS, SIGHTS } from './data';
import { WEEK, add, hhmm, isWork, points, store, tempOf, weatherOf, weekday, type Parked, type Save } from './state';
import { clamp, smooth, makeRng } from '../util/math';

export interface Npc { id: string; name: string; h: Human; stand?: Bystander; x: number; z: number; yaw: number; hello: number; on: () => boolean; talk: () => Promise<void> }
interface Act { d: number; key: string; text: string; run: () => void | Promise<void> }
const COMPILE_LIMIT = 2; // 画面还在播放时，同时在后台编译的着色器数量
const AUTO_NAMES = {sedan:'轿车',suv:'SUV',van:'面包车',taxi:'出租车',bus:'公交车'};
export const MIN_PER_SEC = 0.4; // 现实 1 分钟 = 游戏 24 分钟，一整天约一小时；睡觉和上班会快进

export class Game {
  /** 角色创建期间使用独立的镜头控制，关闭时恢复跟随。 */
  preview: ((dt: number) => void) | null = null;
  private hostel?: Hostel;
  private effects: MotionFx;
  streetCar: Ride | null = null;
  private taking?: Takeover;
  private wave=0;
  private footPath: FootPath;
  private routeX = Infinity;
  private routeZ = Infinity;
  private repairT = 0;
  private lastPoint: [number,number] = [0,0];
  s!: Save; nav: Nav; traffic: Traffic; peds: Peds; player: Player; cam: FollowCam; map: CityMap; guide: Guide; jobs: Jobs; screens: Screens; running = false; busy = false; dest: Destination | null = null; route: [number, number][] = []; private routeT = 0; private stale = false; private lost = 0; private routeMode: Mode = 'foot'; private act: Act | null = null; private actT = 0; private pois = new Cells<Poi>(24); npcs: Npc[] = []; homeDoor: Map<string, Door>; officeDoor: Door; hallDoor: Door; private shops: ShopSigns; scooter: Ride | null = null; car: Ride | null = null; private bikes: Ride[] = []; private labelT = 0; private label = ''; private saveT = 0; private hudT = 0; private marks: MapMark[] = []; titleCam: { hour: number; a: number } | null = null; shotMode = false; private blocks: Block[] = []; private crashT = 0; private outT = 0; private shown = 0; private fadeV = 0; time = 0;
  readonly rolls: RiceRollShop;
  constructor(readonly engine: Engine, readonly world: World, readonly input: Input, readonly audio: Audio, readonly ui: UI, look: Look, sites: Sites, people: PedModel[], public autoQuality = true) {
    const C = world.city; this.nav = new Nav(C); this.traffic = new Traffic(C,this.nav,160,world.solids,people); this.peds = new Peds(C, this.nav, people, 190, 12, world.solids); this.player = new Player(world, this.traffic, look); this.cam = new FollowCam(engine.camera); this.map = new CityMap(world); this.guide = new Guide(C); this.jobs = new Jobs(this); this.screens = new Screens(this); ui.setMap(this.map); world.scene.add(this.player.human.group, this.traffic.group, this.peds.group, this.guide.group);
    this.peds.onDriverEvent=(slot,event)=>this.driverEvent(slot,event);
    for (const p of C.pois) this.pois.add([p.dx, p.dz, p.dx, p.dz], p);
    for (const q of sites.signs) { const w = 0.62 * q.text.length + 0.8, m = textPlane(q.text, w, 0.86, q.bg, '#ffffff'), d = q.d; m.position.set(d.x - d.nx * 0.7, C.ground(d.x, d.z) + 3.25, d.z - d.nz * 0.7); m.rotation.y = Math.atan2(d.nx, d.nz); world.scene.add(m); if (d === sites.homes.get('hostel')) this.hostel = new Hostel(d,m); }
    this.rolls = new RiceRollShop(sites.rolls);
    this.homeDoor = sites.homes; this.officeDoor = sites.office; this.hallDoor = sites.hall; this.shops = new ShopSigns(C, this.pois); world.scene.add(this.shops.group);
    this.footPath = new FootPath(C, world.solids, this.traffic.cars);
    this.effects = new MotionFx(C);
    world.scene.add(this.effects.group);
    this.player.onStep = (run) => {
      const wet = this.player.groundWet();
      audio.step(C.surface(this.player.pos.x, this.player.pos.z), run, wet > .4);
      this.effects.step(this.player, wet, false);
    };
    this.player.onLand = () => { audio.land(); this.effects.step(this.player, this.player.groundWet(), true); };
    this.player.onPedestrianHit = speed => audio.bump(speed);
    this.player.onUnseated = ride => this.releaseRide(ride);
    this.player.onWater = () => ui.toast('前面是水，过不去'); this.player.onCrash = (v, car) => this.crash(v, car); this.traffic.onHonk = (c) => { const d = Math.hypot(c.x - this.player.pos.x, c.z - this.player.pos.z); if (d < 40) audio.horn(1 - d / 45); }; input.onLockLost = () => { if (this.taking) return this.cancelTake(); if (this.running && !ui.busy && !this.busy && !this.shotMode && performance.now() - this.shown > 900) this.screens.pause(); }; ui.onModal = open => { if (open) audio.motor(null); else this.shown = performance.now(); };
    const o = QUALITY[engine.quality];
    this.traffic.setMax(o.cars);
    this.peds.setMax(o.crowd, o.rigs);
    this.addNpcs();
  }
  private governor = new AutoQuality();
  private nextQuality?: Quality;
  /** 选定的画质。着色器还在后台编译时，画面仍是上一档。 */
  get quality() { return this.nextQuality ?? this.engine.quality; }

  /** 灯光配置不同的画质要换一整套着色器，先编好再切换，期间照常运行。被后来的选择取代时返回 false。 */
  async changeQuality(q: Quality) {
    this.nextQuality = q;
    const shadows = (v: Quality) => QUALITY[v].farShadow > 0;
    if (shadows(q) !== shadows(this.engine.quality)) await this.world.prepare(q,[this.rare],COMPILE_LIMIT);
    if (this.nextQuality !== q) return false;
    this.setQuality(q);
    return true;
  }
  setQuality(q: Quality) {
    this.nextQuality = undefined;
    this.governor.reset();
    if (q === this.engine.quality) return;
    this.engine.setQuality(q);
    this.world.setQuality();
    const o = QUALITY[q];
    this.traffic.setMax(o.cars);
    this.peds.setMax(o.crowd, o.rigs);
  }
  watchFps(dt: number) {
    if (!this.autoQuality || !this.running || this.nextQuality || document.hidden || this.ui.busy || this.busy || this.shotMode) return;
    const next = this.governor.sample(dt, this.engine.quality);
    if (!next) return;
    void this.changeQuality(next).then(done => {
      if (done && this.autoQuality) this.ui.toast(`已自动调到“${QUALITY[next].label}”画质，可在设置里手动选择`);
    });
  }

  private rareGroup?: THREE.Group;
  private get rare() {
    if (!this.rareGroup) {
      const group = this.rareGroup = rareModels(this.world.props.entrances);
      if (this.hostel) group.add(this.hostel.model);
      group.add(this.rolls.model);
    }
    return this.rareGroup;
  }
  /** 标题界面停留时在后台编好还没露面的物体。 */
  warm(limit = COMPILE_LIMIT) { return this.world.prepare(this.engine.quality,[this.rare],limit); }
  /** 开局时画面还盖着黑场。等着色器编完，再把样本画一遍，之后上车、撑伞就不会停顿。 */
  private async drawRare() {
    await this.warm(Infinity);
    drawOnce(this.world.scene,this.rare,this.player.pos,() => this.world.render());
  }
  setLook(l: Look) { this.player.setLook(l); }

  // ---------------------------------------------------------------- 开局与存档
  async begin(s: Save, fresh: boolean) {
    this.s = s; this.titleCam = null; this.setLook(s.look); const C = this.world.city; if (fresh) { const hd = this.homeDoor.get('hostel')!, far = (m: { x: number; z: number }) => Math.hypot(m.x - hd.x, m.z - hd.z), e = this.world.metroAt.filter((m) => m.name === '南头古城').sort((a, b) => far(a) - far(b))[0] ?? this.world.metroAt[0], n = C.nearestRoad(e.x, e.z, 80)!; const dx = n.x - e.x, dz = n.z - e.z, L = Math.hypot(dx, dz) || 1; s.x = e.x + (dx / L) * 5; s.z = e.z + (dz / L) * 5; s.yaw = Math.atan2(dx, dz); }
    this.clearRides();
    const parking = this.world.solids.parking;
    parking.restore(s.street);
    if (parking.current) this.streetCar = this.makeStreetCar(parking.current);
    if (s.scooter?.at) this.scooter = this.park(new Ride('scooter', 'scooter', 0xf2c230), s.scooter.at);
    if (s.car?.at) this.car = this.park(new Ride('car', 'sedan', s.car.color), s.car.at);
    this.player.ride = null;
    this.player.human.action = 'move';
    if (!await this.goTo(s.x,s.z,s.yaw,s.y)) {
      throw Error('存档位置附近的地图未能加载，请检查网络再试。进度已保留');
    }
    // 街区加载完成后再让停着的车辆按四个轮胎各自的路面高度落地。
    for (const r of [this.streetCar,this.car]) r?.mesh?.park(C);
    const ride = s.riding === 'street' ? this.streetCar :
      s.riding === 'car' ? this.car : s.riding === 'scooter' ? this.scooter : null;
    if (ride && Math.hypot(s.x-ride.pos.x, s.z-ride.pos.z) < 2) {
      this.player.mount(ride);
      this.cam.face(ride.yaw,this.player);
    }
    await this.drawRare();
    this.running = true;
    this.ui.showHud(true);
    if (s.order) this.jobs.restore(s.order);
    else if (s.destination !== undefined) this.setDest(s.destination);
    else this.questTarget();
    this.replan();
    // 部分旧档写在任务推进之前，读回后立即对齐已满足的条件。
    if (!fresh) this.check();
    if (fresh) { const d = this.dest!, q = this.nav.route(this.player.pos.x, this.player.pos.z, d.x, d.z, 'foot').pts, t = q.find((p) => Math.hypot(p[0] - this.player.pos.x, p[1] - this.player.pos.z) > 14) ?? q[1]; this.player.yaw = Math.atan2(t[0] - this.player.pos.x, t[1] - this.player.pos.z); const o = { x: this.player.pos.x + Math.sin(this.player.yaw) * 6, z: this.player.pos.z + Math.cos(this.player.yaw) * 6 }; this.world.city.resolve(o, this.player.pos.y, 0.4); this.world.solids.push(o, this.player.pos.y, 0.4); this.player.place(o.x, o.z, this.player.yaw); this.cam.face(this.player.yaw, this.player); await this.intro(); }
  }
  private clearRides() {
    this.player.parkFallenBike();
    for (const r of new Set([this.scooter,this.car,this.streetCar,this.player.ride,...this.bikes])) r?.dispose();
    this.scooter = this.car = this.streetCar = null;
    this.bikes = [];
  }
  private makeStreetCar(car: StreetCar) {
    const r = new Ride('car',streetType(car),streetPaint(car),undefined,streetKey(car));
    r.pos.set(car.x,car.y,car.z);
    r.yaw = car.yaw; r.pitch = car.pitch; r.bank = car.bank;
    r.damage = car.damage;
    r.sync();
    r.setParked(this.world.solids);
    this.world.scene.add(r.group);
    return r;
  }
  private takeStreetCar(car: StreetCar) {
    const r = this.makeStreetCar(car);
    const parking = this.world.solids.parking;
    // 下车后停在路边的车仍可能被撞，换车前同步这段时间的新损伤。
    if (this.streetCar && parking.current) parking.current.damage = this.streetCar.damage;
    this.streetCar?.dispose();
    parking.select(car);
    // 按键处理在本帧街景更新之后，立即撤下原车和阴影，避免首帧出现两辆车。
    this.world.props.parked.update(this.cam.cam.position);
    this.streetCar = r;
    this.board(r);
  }
  park(r: Ride, at: Parked) {
    r.pos.set(at.x,this.world.city.spawnHeight(at.x,at.z,at.y),at.z);
    r.yaw = at.yaw;
    if (r.kind==='car') r.damage = at.damage;
    r.park(this.world);
    this.world.scene.add(r.group);
    return r;
  }
  /** 传送：等目的地周围的街区装好再亮起来。 */
  /** 目的地周围的街区已经装完，黑场可以揭开。 */
  readonly settled = () => this.world.settled;
  async goTo(x: number, z: number, yaw = 0, level?: number) {
    const w = this.world;
    try {
      await w.prepareArrival(x,z);
    } catch {
      return false;
    }
    const old = this.player.pos.clone(), heading = this.player.yaw;
    this.effects.reset();
    this.jobs.offers = []; // 跨区后旧列表里的商家不再是附近商家。
    this.act = null;
    this.ui.prompt(null);
    this.actT = this.hudT = this.labelT = this.dataT = this.roadT = 0;
    this.player.place(x,z,yaw,w.city.spawnHeight(x,z,level));
    this.traffic.clear();
    this.taking=undefined;
    this.wave=0;
    this.peds.clear();
    this.blocks = [];
    for (const n of this.npcs) { n.stand = undefined; n.h.group.visible = false; }
    this.jobs.active?.waiting?.reset();
    w.update(.016, this.s?.hour ?? 10, this.player.pos);
    const t = performance.now();
    while (!w.ready(x,z) && performance.now()-t < 15000) {
      w.pumpTiles();
      await this.ui.wait(30);
    }
    if (!w.ready(x,z)) {
      this.player.place(old.x,old.z,heading,old.y);
      this.cam.face(heading,this.player);
      w.update(.016,this.s.hour,old);
      return false;
    }
    const p = w.solids.arrival(x,z,yaw,level);
    this.player.place(p.x,p.z,yaw,p.y);
    this.cam.face(yaw,this.player);
    if (this.running) this.replan(); // 读档时目的地还没定，由 begin 来算
    return true;
  }
  save(quiet = true) {
    const s = this.s, p = this.player;
    s.x = p.pos.x;
    s.z = p.pos.z;
    s.y = this.world.city.heightAt(s.x,s.z,p.pos.y);
    s.yaw = p.yaw;
    const at = (r: Ride | null): Parked | null => r ? { x:r.pos.x, y:r.pos.y, z:r.pos.z, yaw:r.yaw, damage:r.damage } : null;
    if (s.scooter) s.scooter.at = at(this.scooter);
    if (s.car) s.car.at = at(this.car);
    const parking = this.world.solids.parking, r = this.streetCar;
    if (r && parking.current) {
      const { x,y,z } = r.pos;
      Object.assign(parking.current,{ x,y,z,yaw:r.yaw,pitch:r.pitch,bank:r.bank,damage:r.damage });
    }
    s.street = parking.snapshot();
    s.riding = !p.ride ? undefined : p.ride === r ? 'street' : p.ride === this.car ? 'car' :
      p.ride === this.scooter ? 'scooter' : undefined;
    s.order = this.jobs.snapshot();
    s.destination = s.order ? undefined : this.dest;
    const ok = store(s);
    if (!quiet) this.ui.toast(ok ? '进度已保存' : '保存失败：浏览器存储空间不足', ok ? 'good' : 'bad');
  }

  // ---------------------------------------------------------------- 数值与主线
  money(v: number, why: string) { this.s.money = Math.round((this.s.money + v) * 10) / 10; if (v) { this.ui.toast(`${v > 0 ? '+' : '−'}¥${Math.abs(v).toFixed(Math.abs(v) % 1 ? 1 : 0)}  ${why}`, v > 0 ? 'good' : ''); if (v > 0) this.audio.coin(); } this.check(); }
  pay(v: number, why: string): boolean { if (this.s.money < v) { this.ui.toast(`余额不足，还差 ¥${Math.ceil(v - this.s.money)}`, 'bad'); this.audio.bad(); return false; } this.money(-v, why); return true; }
  /** 快进时间，按分钟计；sleep 表示睡觉 */
  pass(min: number, sleep = false) { const s = this.s, h = min / 60; s.hour += h; if (!sleep) { add(s, 'sat', -3.6 * h); add(s, 'energy', -3 * h); add(s, 'mood', -0.4 * h); } while (s.hour >= 24) { s.hour -= 24; s.day++; this.midnight(); } }
  private midnight() {
    const s = this.s, h = HOMES.find((q) => q.id === s.home); if (h) { if (s.money >= h.day) { s.money -= h.day; this.ui.toast(`房租 −¥${h.day}（${h.name}）`); } else if (h.id !== 'hostel') { s.home = 'hostel'; s.money += h.deposit; add(s, 'mood', -18); this.ui.message('房东', ['这边房租没有收到，房子先收回来了。', `押金 ¥${h.deposit} 退你，青旅那边还有床位。`]); } else { add(s, 'mood', -12); this.ui.message('陈姨', ['今晚的床位钱先记着。', '人没事就好，明天去跑几单。']); } }
    for (const k of ['scooter', 'car'] as const) { const r = s[k]; if (r && 'until' in r && !(k === 'scooter' && s.scooter!.own) && r.until < s.day) { const ride = this[k]; if (!ride || (this.player.ride !== ride && this.player.slidingRide !== ride)) { ride?.dispose(); this[k] = null; s[k] = null; this.ui.toast(k === 'car' ? '租的车到期，已被收回' : '租的电动车到期，已被收回'); } else r.until = s.day; } }
  }
  /** 任务推进：满足当前一步就跳到下一步 */
  check() {
    const s = this.s;
    if (!this.running || !s || !completed(s)) return;
    const old = QUESTS[s.quest]; s.quest++; add(s, 'mood', 8); this.audio.quest(); const q = QUESTS[s.quest]; this.ui.banner(q && q.ch !== old.ch ? q.ch : old.title, q && q.ch !== old.ch ? q.title : '完成'); this.questTarget(); setTimeout(() => this.check(), 3200);
  }
  private questDestination(): Destination | null {
    const s = this.s;
    const at = ({x,z}: {x:number;z:number},name: string) => ({x,z,name});
    switch (s.quest) {
      case 0: return at(this.homeDoor.get('hostel')!, '南头古城青旅');
      case 1: return at(this.rolls.counter, ROLLS);
      case 2: return s.home ? at(this.homeDoor.get(s.home)!, '住处') : null;
      case 3: {
        const n = this.npcs.find(p => p.id === 'aqiang');
        return !s.flags.aqiang && n ? at(n,n.name) : null;
      }
      case 4: case 5: return at(this.officeDoor, PLACES.office.name);
      case 6: return { x:830,z:1500,name:'人才公园湖边' };
      case 7: {
        const p = this.player.pos;
        let closest, best = Infinity;
        for (const m of this.world.metroAt) {
          const distance = Math.hypot(m.x-p.x,m.z-p.z);
          if (distance < best) { best = distance; closest = m; }
        }
        return closest ? at(closest,`${closest.name}站 ${closest.ref} 口`) : null;
      }
      case 12: return at(this.hallDoor, PLACES.hall.name);
      case 13: {
        const q = SIGHTS.find(p => p.id === 'dananshan')!;
        return at(q,q.name);
      }
      default: return null;
    }
  }
  questTarget(manual = false) {
    if (this.jobs.active) {
      if (manual) this.ui.toast('订单导航中，送达或取消后再更改路线');
      return;
    }
    const target = this.questDestination();
    if (manual && !target) {
      this.ui.toast('这一步没有固定地点，自由安排');
      return;
    }
    this.setDest(target);
  }
  setDest(d: Destination | null) {
    if (this.jobs.active) {
      const target = orderTarget(this.jobs.active);
      if (!d || d.x !== target.x || d.z !== target.z || d.name !== target.name) {
        this.ui.toast('订单导航中，送达或取消后再更改路线');
        return;
      }
    }
    this.dest = d;
    this.hudT = this.dataT = 0;
    this.route = [];
    this.routeT = 0;
    this.stale = true;
    this.lost = 0;
  }
  private mode(): Mode { return this.player.driving ? 'car' : this.player.ride ? 'bike' : 'foot'; }

  // ---------------------------------------------------------------- 人物
  private addNpcs() {
    const C = this.world.city, mk = (id: string, name: string, x: number, z: number, yaw: number, seed: number, look: Partial<Look>, talk: () => Promise<void>, on = () => true) => { const l = { ...randomLook(makeRng(seed)), ...look }, h = new Human(buildHumanGeometry(l), l.height); h.group.visible = false; this.world.scene.add(h.group); this.npcs.push({ id, name, h, x, z, yaw, hello: 0, on, talk }); }, near = (d: Door, side: number, out: number) => ({ x: d.x + d.nz * side + d.nx * out, z: d.z - d.nx * side + d.nz * out, yaw: Math.atan2(d.nx, d.nz) });
    const h = near(this.homeDoor.get('hostel')!, 1.6, 0.6); mk('chen', '陈姨', h.x, h.z, h.yaw, 5, { hairStyle: 4, hair: 0x3a3230, top: 'shirt', topCol: 0x9b4a5a, bottom: 'pants', bag: null, glasses: false, height: 0.94, slim: 1 }, () => this.talkChen());
    const g = C.nearestRoad(-2150, -1640, 160, (r) => r.kind >= 5 && r.kind <= 8 && !r.raised) ?? { x: -2030, z: -1430, ux: 1, uz: 0, r: { w: 8 } }, q = { x: g.x - g.uz * -(g.r.w / 2 + 2), z: g.z + g.ux * -(g.r.w / 2 + 2) }; C.resolve(q, C.ground(q.x, q.z), 0.5); mk('aqiang', '阿强', q.x, q.z, Math.atan2(g.x - q.x, g.z - q.z), 9, { hairStyle: 1, top: 'tee', topCol: 0xf2b21c, topCol2: 0x26282c, bottom: 'pants', botCol: 0x26282c, bag: null, glasses: false, height: 1.02, slim: 1 }, () => this.jobs.talkAqiang());
    const o = near(this.officeDoor, -1.8, 0.8); mk('lin', '小林', o.x, o.z, o.yaw, 21, { hairStyle: 3, top: 'hoodie', topCol: 0x3a5f7a, bottom: 'pants', bag: 0x222326, glasses: true, height: 0.95, slim: 0.92 }, () => this.jobs.talkLin(), () => this.s?.hour > 8.5 && this.s.hour < 20 && isWork(this.s.day));
    const bird = C.nearestRoad(4630, 895, 60, (r) => r.kind >= 15 && r.kind < 19); mk('zhou', '老周', bird?.x ?? 4630, bird?.z ?? 895, 0.2, 33, { hairStyle: 1, hair: 0xb8b4ac, top: 'shirt', topCol: 0x6a7a55, bottom: 'pants', botCol: 0x6a6257, bag: 0x3f5b4a, glasses: true, height: 0.98, slim: 1 }, () => this.talkZhou(), () => this.s?.hour > 6 && this.s.hour < 19.5);
    const v = C.nearestRoad(980, 1530, 300, (r) => r.kind >= 15 && r.kind < 19); mk('vol', '志愿者小何', v?.x ?? 980, v?.z ?? 1530, 0.6, 41, { hairStyle: 2, top: 'tee', topCol: 0xd9322c, topCol2: 0xffffff, bottom: 'pants', bag: null, glasses: false, height: 0.95, slim: 0.92 }, () => this.jobs.volunteer(), () => this.s?.hour > 8 && this.s.hour < 20);
  }
  private async intro() { this.busy = true; await this.ui.wait(700); await this.ui.talk('', ['地铁到站，你拖着箱子走上来。三月的风是热的。', '手机里两千六百块，一份没人回的简历，和一个床位的预订：南头古城，找陈姨。'], []); this.ui.banner('来深第一天', '南山区 · 南头古城站'); this.busy = false; this.ui.toast('跟着地上的箭头走。M 打开地图，Tab 打开手机'); }
  private async talkChen() {
    const s = this.s; if (!s.home) { const r = await this.ui.talk('陈姨', ['哎，是昨晚订床位那个吧？箱子放门口，不会有人拿的。', '六十一晚，按天算，每天夜里十二点从账上走。先住下，工作慢慢找。', '我 92 年来的，那时候这条巷子晚上连灯都没有。'], [{ text: '先住下', note: '¥60 / 晚' }, { text: '贵不贵啊？' }]); if (r === 1) await this.ui.talk('陈姨', ['你出去问一圈，六十能睡下铺的，只有我这儿。来，钥匙拿着。']); s.home = 'hostel'; s.flags.homeDay = s.day; await this.ui.talk('陈姨', ['饿了吧？隔壁榕记的肠粉是现磨的。晚上回来在门口叫我就行。']); this.audio.good(); this.check(); this.save(); return; }
    const L = s.quest >= 13 ? ['听说你材料都递了？那以后就是“本地人”了，记得请我喝早茶。'] : s.home !== 'hostel' ? ['搬出去啦？房子再好，也要按时吃饭。'] : [['下雨天路滑，送外卖别抢那两分钟。'], ['隔壁床那个小伙子，上个月转正了，请全屋吃的椰子鸡。'], ['城墙那边晚上亮灯，好看，走两步就到。']][s.day % 3]; const r = await this.ui.talk('陈姨', L, s.home === 'hostel' ? [{ text: '回屋休息' }, { text: '出去转转' }] : [{ text: '好嘞' }]); if (s.home === 'hostel' && r === 0) await this.rest();
  }
  private async talkZhou() { const s = this.s, first = !s.flags.zhou; s.flags.zhou = s.day; await this.ui.talk('老周', first ? ['嘘，轻点。看见那边浅滩上一排白的没有？', '脸黑、嘴像饭勺的，那是黑脸琵鹭，从北方飞几千公里来过冬。全世界也没多少只。', '人也一样，飞过来，找口吃的，歇歇脚。有的就不走了。'] : [['退潮的时候鸟最多，涨潮它们就换地方。', '我在这儿拍了十一年，你说值不值？'], ['对面流浮山看得清，说明明天是好天。']][s.day % 2]); add(s, 'mood', first ? 14 : 4); if (first) this.ui.toast('心情好多了', 'good'); }

  // ---------------------------------------------------------------- 睡觉、吃饭、地铁
  canSleep() { return this.s.hour >= 20 || this.s.hour < 6 || this.s.energy < 30; }
  private async rest() {
    const s = this.s, home = HOMES.find(h => h.id === s.home);
    if (!home) return;
    if (this.jobs.active) { this.ui.toast('手上还有订单，送完再休息吧'); return; }
    const evening = s.hour >= 6 && s.hour < 20;
    const night = s.hour >= 18 || s.hour < 6;
    const duration = 20 - s.hour, cost = Math.ceil(3.6 * duration);
    const choices = [
      { name:night ? '睡到明早' : '补眠三小时',
        note:this.canSleep() ? (night ? '过夜会按日扣房租' : '精力不足，先补个觉') : '晚八点后或精力低于 30 时可以睡觉',
        right:night ? '07:24' : hhmm(s.hour+3), off:!this.canSleep() },
      { name:'小憩一小时', note:'恢复精力和心情', right:hhmm(s.hour+1) },
    ];
    if (evening && duration > 1) choices.push({
      name:'休息到晚上', note:s.sat > cost ? `饱食减少约 ${cost} 点，醒来后可以过夜` : '饱食不足，先去吃点东西',
      right:'20:00', off:s.sat <= cost,
    });
    const selected = await this.ui.menu(home.name, `${hhmm(s.hour)} · 房租 ¥${home.day} / 晚`, choices);
    if (selected < 0) return;
    if (selected === 0) { await this.sleep(); return; }
    const hours = selected === 2 ? duration : 1;
    await this.ui.fade(selected === 2 ? '转眼就到晚上了' : '躺了一小时', () => {
      this.pass(hours*60);
      add(s, 'energy', 16*hours);
      add(s, 'mood', 3*hours);
    }, 400);
    this.save();
  }
  async sleep() {
    const s = this.s, h = HOMES.find(q => q.id === s.home);
    if (!h || !this.canSleep() || this.jobs.active) return;
    const night = s.hour >= 18 || s.hour < 6;
    const len = night ? (7.4 - s.hour + 24) % 24 : 3;
    this.audio.motor(null);
    await this.ui.fade(night ? '一夜好眠' : '眯了一会儿', async () => {
      this.pass(len*60,true);
      add(s,'energy',(night ? 100 : 40)*h.q);
      add(s,'sat',-14);
      add(s,'mood',6+h.mood);
      if (night) s.flags.slept = 1;
      const d = this.homeDoor.get(s.home!)!;
      if (this.player.ride) this.leaveRide(true);
      await this.goTo(d.x+d.nx*1.2, d.z+d.nz*1.2, Math.atan2(d.nx,d.nz));
    }, 700, this.settled);
    this.ui.banner(`第 ${s.day} 天`, `${WEEK[weekday(s.day)]} · ${tempOf(s.day, s.hour)}℃`);
    this.check();
    this.save();
  }
  async eat(kind: string, name: string) { const m = MENUS[kind], s = this.s, i = await this.ui.menu(name, m.title, m.dishes.map((d) => ({ name: d.name, note: d.note, right: `¥${d.price}`, off: d.price > s.money }))); if (i < 0) return; const d = m.dishes[i]; if (!this.pay(d.price, d.name)) return; await this.ui.fade(d.name, () => { this.pass(m.min); add(s, 'sat', d.sat); add(s, 'mood', d.mood); if (d.energy) add(s, 'energy', d.energy); }, 500); if (d.sat >= 14) s.meals++; this.check(); this.save(); }
  private board(r: Ride) {
    if (r.kind === 'bike') this.bikes = this.bikes.filter(b => b !== r);
    this.player.mount(r);
    const d = this.dest;
    if (d && !this.jobs.active && Math.hypot(d.x-r.pos.x,d.z-r.pos.z) < .01) this.questTarget();
    this.cam.idle = 9;
    this.umb(false);
    if (r.kind === 'car') {
      this.audio.carDoor();
      this.save();
    } else this.audio.click();
  }
  leaveRide(force = false) {
    const r = this.player.dismount(force);
    if (!r) { this.ui.toast('这里没有下车空间，往前挪一点试试'); return; }
    this.releaseRide(r);
    if (r.kind === 'car' && !force) {
      this.audio.carDoor();
      this.save();
    }
  }
  private releaseRide(r: Ride) {
    this.audio.motor(null);
    if (r.kind === 'bike') {
      this.bikes.push(r);
      while (this.bikes.length > 6) this.bikes.shift()!.dispose();
    }
  }
  private crash(v: number, car: boolean) {
    if (this.player.reaction) this.audio.bump(v);
    if (this.crashT>0) return;
    if (!this.player.reaction) this.audio.crash(v);
    if (car) this.jobs.bump(v);
    else if (v>5) {
      add(this.s,'energy',-2);
      add(this.s,'mood',-2);
      this.ui.toast(this.player.slidingRide ? '摔下车了，等车停稳后按 F 扶起' : this.player.ride ? '撞了一下，慢点骑' : '被车撞倒了，过马路看着点','bad');
    }
    if (!this.player.reaction || v>5) this.crashT = 2.5;
  }

  private hail(c:Car,take:boolean) {
    this.traffic.stop(c,take);
    if (take) {
      this.taking=new Takeover(c,this.player);
      this.wave=0;
      this.ui.prompt('Esc','取消抢车');
    } else {
      this.wave=.76;
      this.ui.toast('已招手拦车，靠近前门按 F 抢车');
      this.audio.horn(.38);
    }
  }

  private cancelTake() {
    if (this.taking && this.taking.time>=.8) this.ui.caption(null);
    this.taking=undefined;
    this.player.approach=undefined;
    this.traffic.release();
    this.ui.prompt(null);
  }

  /** 拦停期间仍走正常车流和碰撞求解。人被撞开、车被顶走、没有下车空间时放弃交接。 */
  private takeFrame(dt:number) {
    const grab=this.taking!, c=grab.car, p=this.player, traffic=this.traffic;
    if (p.reaction || !p.grounded || p.ride || this.input.hit('Escape')) return this.cancelTake();
    if (!traffic.canTake(c,p.pos)) {
      this.cancelTake();
      this.ui.toast('请靠近车门再试');
      return;
    }
    const before=grab.time;
    const response=grab.advance(dt,p,traffic);
    if (before<.2 && grab.time>=.2) {
      this.ui.prompt(null);
      this.audio.carDoor();
    }
    if (before<.8 && grab.time>=.8) {
      this.ui.caption('司机','你干什么？松手！',1.6,true);
      this.audio.bump(2.6);
    }
    if (response===undefined) return;
    if (!response) {
      this.cancelTake();
      this.ui.toast('车门外没有下车空间');
      return;
    }
    const car=traffic.take(c);
    if (!car) return this.cancelTake();
    this.taking=undefined;
    this.ui.prompt(null);
    if (car.traffic) car.traffic.theft={day:this.s.day,hour:this.s.hour,road:c.e.r.name || '附近道路'};
    this.peds.driverOut(c,response,traffic.drivers.index(c));
    this.takeStreetCar(car);
    const mesh=this.streetCar!.mesh!;
    mesh.follow(c.pedal,0,false);
    mesh.closeDoor(grab.side,grab.open);
    this.ui.caption('司机','喂！我的车！',1.7,true);
  }

  private driverEvent(slot:number,event:DriverEvent) {
    const car=this.world.solids.parking.get(slot), theft=car?.traffic?.theft;
    if (!car || !theft || theft.reported) return;
    if (event==='chase') return this.ui.caption('司机','站住！停车！',1.65,true);
    if (event==='demand') return this.ui.caption('司机','下车！快把车还给我！',1.85,true);
    const plate=plateText(streetType(car),streetKey(car));
    if (event==='call') {
      this.ui.caption('司机',`喂，110 吗？我的车被抢了！车牌是${plate}。`,2.65,true);
      return;
    }
    theft.reported=true;
    this.save();
    this.audio.click();
    this.ui.toast(`司机已报警 · ${plate} · ${theft.road}`,'bad');
  }

  /** F 和 E 独立。车停在店门口或取餐点时，仍可按 F 上车。 */
  private vehicleAction(allowPayment = true): Act | null {
    const p = this.player, pos = p.pos, w = this.world;
    if (p.ride || p.reaction || !p.grounded || this.taking) return null;
    const candidates: Act[] = [];
    const add = (d: number, text: string, run: Act['run']) => candidates.push({ d,text,run,key:'F' });
    for (const r of [this.scooter,...this.bikes]) if (r && p.slidingRide!==r && Math.abs(pos.y-r.pos.y) < 1.8) {
      const d = Math.hypot(pos.x-r.pos.x,pos.z-r.pos.z)-.6;
      if (d < 1.6) add(d,r.kind === 'bike' ? '骑上单车' : '骑上电动车',() => this.board(r));
    }
    const label = (type:AutoType,car?:StreetCar) =>
      '开车 · '+AUTO_NAMES[type]+(car?.traffic?.theft?.reported ? ' · 已报案' : '');
    const range = 1.45;
    for (const r of [this.car,this.streetCar]) if (r) {
      const d = carReach(pos,r.pos,r.yaw,r.type,r.damage);
      if (d < range && w.city.ray(pos.x,pos.y+1,pos.z,r.pos.x,r.pos.y+1,r.pos.z) === 1)
        add(d,r === this.car ? '开车 · 租用车辆' : label(r.type as AutoType,w.solids.parking.current),() => this.board(r));
    }
    const near = w.solids.streetCarNear(pos,range);
    if (near) add(near.distance,label(streetType(near.car),near.car),() => this.takeStreetCar(near.car));
    const target=this.traffic?.carNear(pos,range);
    if (target && target.car.type!=='scooter') {
      const {car,take,distance}=target;
      add(distance,(take ? '抢车 · ' : '拦车 · ')+AUTO_NAMES[target.car.type],()=>this.hail(car,take));
    }
    const bs = allowPayment && pos.y < w.city.ground(pos.x,pos.z)+2 && w.bikeNear(pos.x,pos.z,2.6);
    if (bs) add(1.4,'扫一辆共享单车  ¥1.5',() => {
      if (this.pay(1.5,'共享单车')) {
        const r = new Ride('bike','scooter',BIKE_COLORS[bs.kind],w.props.borrowBike(bs.id));
        this.park(r,{ x:bs.x,z:bs.z,yaw:bs.yaw });
        this.board(r);
      }
    });
    return candidates.sort((a,b) => a.d-b.d)[0] ?? null;
  }

  /** 眼前能做的事，取最近的一件 */
  private look(includeVehicle = true): Act | null {
    if (this.player.reaction) return null;
    const p = this.player, x = p.pos.x, z = p.pos.z, s = this.s, L: Act[] = [];
    const put = (d: number, max: number, text: string, run: Act['run'], key = 'E') => {
      if (d < max) L.push({ d,key,text,run });
    };
    const D = (q: { x: number; z: number }) => Math.hypot(q.x-x, q.z-z);
    const C = this.world.city;
    const raised = p.pos.y > C.ground(x,z)+2 && !!C.deckAt(x,z,p.pos.y);
    const job = !raised && this.jobs.act();
    if (job) return { d:0,key:'E',...job };
    if (p.ride) {
      if (p.canDismount) return { d:0,key:'F',text:p.driving ? '下车' : '停好车',run:() => this.leaveRide() };
      return null;
    }
    for (const n of this.npcs) if (n.h.group.visible && !n.stand?.body.reaction && Math.abs(n.h.group.position.y-p.pos.y) < 1.8)
      put(D(n.h.group.position) - .6, 2, `和${n.name}聊聊`, async () => { n.hello=9; await n.talk(); });
    const vehicle = includeVehicle && this.vehicleAction();
    if (vehicle) L.push(vehicle);
    if (raised) return L.sort((a,b) => a.d-b.d)[0] ?? null;
    for (const m of this.world.metroAt) if (Math.abs(m.x - x) < 6) put(D(m) - 2.6, 2, `进站  ${m.name} ${m.ref}口`, () => this.screens.metro(m.name));
    if (s.home) { const h = HOMES.find((q) => q.id === s.home)!, d = this.homeDoor.get(h.id)!; put(D(d), 2.4, this.canSleep() ? '回屋睡觉' : '回屋休息', () => this.rest()); }
    if (D(this.officeDoor) < 2.6) {
      const hours = officeHours(s);
      const text = hours.open ? (s.office ? '上班打卡' : `进${PLACES.office.name}`) : (s.office ? '查看打卡时间' : '查看面试时间');
      put(D(this.officeDoor),2.6,text,() => this.jobs.office());
    }
    put(D(this.hallDoor), 2.6, `进${PLACES.hall.name}`, () => this.hall());
    const counter = this.rolls.counter;
    if ((x-counter.x)*counter.nx + (z-counter.z)*counter.nz > -1.25)
      put(D(counter), 2.1, '点餐  ' + ROLLS, () => this.eat('rolls', ROLLS));
    for (const q of this.pois.near(x - 3, z - 3, x + 3, z + 3)) { const d = Math.hypot(q.dx + q.nx * 0.8 - x, q.dz + q.nz * 0.8 - z), k = q.kind; if (k === 'food') { const c = /椰子鸡|火锅|海鲜|牛肉|烤|料理|酒楼|酒家|大排档|蚝/.test(q.name) ? 'coco' : 'rice'; put(d, 2.6, `进店  ${q.name}`, () => this.eat(c, q.name)); } else if (k === 'fast' || k === 'cafe' || k === 'store') put(d, 2.6, `进店  ${q.name}`, () => this.eat(k, q.name)); else if (k === 'bar') put(d, 2.6, `进店  ${q.name}`, () => { if (s.hour > 5 && s.hour < 17) this.ui.toast('下午五点以后才开门'); else return this.eat('bar', q.name); }); else if (k === 'cinema') put(d, 2.6, `看电影  ¥45  ${q.name}`, async () => { if (this.pay(45, '电影票')) await this.ui.fade('灯暗下来了', () => { this.pass(125); add(s, 'mood', 22); }, 700); }); else if (k === 'library' || k === 'museum') put(d, 2.6, `进去看看  ${q.name}`, async () => { if (s.hour < 9 || s.hour > 20) { this.ui.toast('开放时间 9:00 到 20:00'); return; } await this.ui.fade(k === 'library' ? '翻了一小时书' : '在展厅里慢慢走了一圈', () => { this.pass(60); add(s, 'mood', 10); add(s, 'energy', 4); }, 600); }); }
    L.sort((a, b) => a.d - b.d); return L[0] ?? null;
  }
  private async hall() { const s = this.s; if (!isWork(s.day) || s.hour < 9 || s.hour > 17.5) { this.ui.toast('办事时间：工作日 9:00 到 17:30'); return; } const t = points(s).reduce((a, p) => a + p[1], 0); if (s.flags.hukou) { await this.ui.talk('窗口', ['您的材料已经受理过了，后面留意短信就好。']); return; } if (t < 100 || s.quest < 12) { await this.ui.talk('窗口', [`您好，目前积分 ${t} 分，满 100 分可以递交入户材料。`, '明细在您手机的“状态”里能看到。']); return; } await this.ui.talk('窗口', ['身份证、居住登记、社保清单……齐了。', '好的，受理成功。', '欢迎您。来了，就是深圳人。']); s.flags.hukou = s.day; this.audio.quest(); this.check(); this.save(); }
  private async ending() { const s = this.s; s.flags.ending = s.day; this.busy = true; const dark = s.hour > 18.5 || s.hour < 5.8; this.ui.showHud(false); this.cine = 0.0001; await this.ui.wait(1600); await this.ui.talk('', [dark ? '整片后海亮着。每一格灯后面，大概都有一个人在想明天的事。' : '楼群一直铺到海边，海那边是另一座城市的山。', `第 ${s.day} 天。你跑过 ${s.rider.n} 单外卖，出过 ${s.driver.n} 趟车，上过 ${s.office?.days ?? 0} 天班，在这座城市拍过 ${Object.keys(s.sights).length} 张照片。`, '刚下地铁那天的箱子，还在床底下。', '手机震了一下，是陈姨：“周末过来喝早茶。”']); await this.ui.fade('', () => { this.cine = 0; this.ui.showHud(true); this.cam.snap(); }, 300); this.busy = false; this.check(); this.ui.banner('来了就是深圳人', '主线完成，日子还长'); this.save(); }

  // ---------------------------------------------------------------- 每帧
  frame(dt: number) {
    this.nav.scout(150);
    this.time += dt; const w = this.world, I = this.input, p = this.player, ui = this.ui;
    this.effects.group.visible = !this.titleCam && (this.running || !!this.preview);
    if (this.titleCam) { aimLights(null); this.titleFrame(dt); return; } if (this.cine) { this.cine += dt; this.cineFrame(); }
    if (!this.running) {
      // 读档黑场里由 goTo 装配目的地，避免用尚未就位的玩家坐标请求无关街区。
      if (!this.preview) return;
      this.preview(dt);
      w.update(dt, this.s?.hour ?? 10, p.pos);
      this.effects.update(0, p, this.traffic, this.peds, this.engine.camera.position, [],
        0, w.sky.night, this.engine.renderer.domElement.height, true);
      w.render(this.fadeV);
      return;
    }
    const s = this.s, paused = ui.busy, live = !paused && !this.busy; if (live) { this.pass(dt * MIN_PER_SEC); if (live && Math.abs(p.speed) > 4.5 && !p.ride) add(s, 'energy', -dt * 0.035); if (s.sat <= 0 || s.energy <= 0) this.faint(); }
    const taking=this.taking;
    p.frozen = !live || this.shotMode || !!taking; p.energyFactor = clamp(Math.min(s.energy, s.sat) / 25, 0.45, 1); this.crashT -= dt; w.sky.weather = weatherOf(s.day, s.hour);
    if (!paused) {
      // 车流与主角先读同一时刻的行人位置。随后按同一小步推进附近车辆，最后行人再迈步。
      const me: Block = {
        x:p.pos.x, z:p.pos.z, y:p.pos.y, r:p.driving ? 1.6 : .45,
        vx:p.reaction ? p.walker.vx : Math.sin(p.yaw)*p.speed,
        vz:p.reaction ? p.walker.vz : Math.cos(p.yaw)*p.speed, me:true,
      };
      const bl = [...this.blocks, me];
      if (taking?.driver) bl.push(taking.driver.body);
      for (const n of this.npcs) if (n.h.group.visible && n.stand) bl.push(n.stand.body);
      const order = this.jobs.active;
      if (order?.rider?.group.visible && order.waiting) bl.push(order.waiting.body);
      for (const r of [this.car,this.streetCar]) if (r && p.ride !== r)
        bl.push({ x:r.pos.x,z:r.pos.z,y:r.pos.y,r:1.4,vx:0,vz:0 });
      this.traffic.density = this.flow();
      this.traffic.plan(dt,w.time,p.pos.x,p.pos.z,this.engine.camera,bl,p.driving && p.groundSpeed<.75 ? p.body : undefined);
      p.approach=live ? taking?.target(p) : undefined;
      p.update(dt, I, this.cam.yaw);
      p.ride?.mesh?.doorFrame(dt);
      if (this.wave>0) {
        this.wave=Math.max(0,this.wave-dt);
        if (!p.ride && !p.reaction) {
          const k=smooth(0,.26,this.wave)*smooth(.76,.54,this.wave);
          const b=p.human.bones;
          b[B.armR].rotation.set(-2.34*k,0,-.4*k);
          b[B.foreR].rotation.set(-.58*k,0,.31*k*Math.sin(16*this.wave));
        }
      }
      if (this.shotMode) this.screens.shotFrame(dt);
      else if (this.cine) this.cineFrame();
      else {
        taking?.frameCamera(dt,p,this.cam,!!(I.dx || I.dy || I.wheel));
        this.cam.update(dt, I, p);
      }
      this.engine.camera.updateMatrixWorld();
      this.traffic.finish(this.engine.camera,dt);
      if (this.taking && live) this.takeFrame(dt);
      this.peds.density = this.crowd();
      this.peds.rain = w.sky.rain > .35;
      this.blocks = this.peds.update(dt,p.pos.x,p.pos.y,p.pos.z,this.engine.camera,this.traffic,{
        r:.4,v:p.speed,body:p.driving ? p.body : undefined,
        slot:p.ride && p.ride===this.streetCar ? w.solids.parking.current?.slot : undefined,
      });
      if (live) this.jobs.update(dt);
      this.npcFrame(dt);
    }
    this.shops.update(dt, p.pos.x, p.pos.z);
    // 镜头在车厢外。雨丝按落点遮挡，伞、脚步与声音按人物位置判断。
    const eye = this.engine.camera.position;
    this.hostel?.update(w.scene, w.city, eye);
    this.rolls.update(w.scene,w.city,eye,paused ? 0 : dt,this.engine.renderer.domElement.height);
    w.update(dt, s.hour, p.pos);
    const sheltered = p.sheltered;
    const covered = p.driving || sheltered;
    const umbrella = !covered && !p.ride && !p.reaction && !this.taking && !this.wave && w.sky.rain > .35 && p.human.action === 'move';
    if (!p.ride) p.human.hold = umbrella ? 1 : 0;
    this.umb(umbrella);
    const box = this.scooter?.mesh?.scooter?.cargo;
    if (box) box.visible = this.jobs.active?.kind === 'food';
    for (const r of [this.car,this.streetCar]) if (r) {
      const u = w.sky.mat.uniforms;
      r.mesh?.glass?.update(w.city,r.pos,eye,u.uHor.value,u.uTop.value);
    }
    aimLights(p, w.sky.night, w.sky.wet.uWet.value);
    const rides = [this.car, this.streetCar, this.scooter, ...this.bikes];
    if (p.ride?.kind === 'bike') rides.push(p.ride);
    this.effects.update(paused ? 0 : dt, p, this.traffic, this.peds, eye, rides,
      p.groundWet(sheltered), w.sky.night, this.engine.renderer.domElement.height, this.engine.quality === 'low');
    this.navigate(dt, live); if (live && !this.shotMode && !taking) this.keys(dt); this.hud(dt); this.ambient(dt, covered); w.render(this.fadeV); this.saveT += dt; if (this.saveT > 40 && live) { this.saveT = 0; this.save(); }
  }
  private umbrella: THREE.Mesh | null = null;
  private umb(on: boolean) {
    if (on && !this.umbrella) {
      this.umbrella = new THREE.Mesh(umbrellaGeometry(true), umbrellaMaterial(0x00817c));
      this.umbrella.castShadow = this.umbrella.receiveShadow = true;
      this.player.human.group.add(this.umbrella);
    }
    if (this.umbrella) this.umbrella.visible = on;
  }
  private flow() { const h = this.s.hour; return h < 5 ? 0.18 : h < 7 ? 0.2 + (h - 5) * 0.25 : h < 9.6 ? 0.85 : h < 17 ? 0.62 : h < 19.8 ? 0.85 : h < 22.5 ? 0.6 : 0.35; }
  private crowd() { const h = this.s.hour; return (h < 5.5 ? 0.07 : h < 7 ? 0.3 : h < 9.5 ? 0.9 : h < 11.4 ? 0.55 : h < 13.5 ? 0.95 : h < 17 ? 0.6 : h < 21.5 ? 1 : h < 23.3 ? 0.55 : 0.2) * (this.world.sky.rain > 0.4 ? 0.55 : 1); }
  private npcFrame(dt: number) {
    const p = this.player.pos, city = this.world.city;
    for (const n of this.npcs) {
      const g = n.h.group, origin = g.visible ? g.position : n;
      if (Math.hypot(origin.x-p.x,origin.z-p.z)>=90 || !n.on()) {
        g.visible = false;
        n.stand = undefined;
        continue;
      }
      if (!g.visible) {
        g.visible = true;
        g.position.set(n.x,city.heightAt(n.x,n.z,city.ground(n.x,n.z)+.4),n.z);
        g.rotation.y = n.yaw;
        n.stand = new Bystander(n.h);
      }
      n.hello -= dt;
      if (n.stand?.update(dt,this.world,this.traffic,this.player)) continue;
      const d = Math.hypot(n.x-p.x,n.z-p.z);
      const a = Math.atan2(p.x-n.x,p.z-n.z), df = Math.atan2(Math.sin(a-g.rotation.y),Math.cos(a-g.rotation.y));
      if (n.hello>0) g.rotation.y += df*Math.min(1,dt*5);
      n.h.lookYaw += ((d<6 ? clamp(df,-1,1)*.7 : 0)-n.h.lookYaw)*Math.min(1,dt*5);
      const wave = (n.id==='chen' && !this.s.home) || (n.id==='aqiang' && this.s.quest===3 && !this.s.flags.aqiang);
      n.h.action = n.hello>0 ? 'talk' : d<9 && d>2.4 && wave ? 'wave' : n.id==='aqiang' ? 'phone' : 'move';
      n.h.update(dt,0);
      if (!this.player.driving && !this.player.reaction && d<.55 && Math.abs(p.y-g.position.y)<1.8) {
        p.x -= (n.x-p.x)/(d||1)*.05;
        p.z -= (n.z-p.z)/(d||1)*.05;
      }
    }
  }
  /** 从当前位置重新规划到目的地的路线。长途要算几十毫秒，换区和读档时在黑场里先算好。 */
  private replan() {
    const d = this.dest;
    if (!d) return;
    const p = this.player.pos, mode = this.mode();
    this.stale = false;
    this.routeT = this.lost = 0;
    this.routeMode = mode;
    this.route = this.nav.route(p.x,p.z,d.x,d.z,mode).pts.slice(1);
    this.routeX = Infinity;
    this.lastPoint = [p.x,p.z];
  }
  private navigate(dt: number, live: boolean) {
    const p = this.player.pos, d = this.dest;
    if (d && live) {
      this.routeT -= dt;
      const near = Math.hypot(d.x-p.x,d.z-p.z), mode = this.mode();
      if (mode !== this.routeMode || this.lost > 1.2 || (!this.route.length && near > 30 && this.routeT < -3)) this.stale = true;
      if (this.stale) this.replan();
      const driving = mode === 'car', bike = mode === 'bike', path = this.route;
      const gap = driving ? 9 : bike ? 2.7 : 1.22;
      const dist = (q: [number,number]) => Math.hypot(q[0]-p.x,q[1]-p.z);
      const canSkip = (i: number) => driving || this.footPath.canSkip(p.x,p.y,p.z,path[i+1],bike);
      while (path.length > 1) {
        const step = dist(path[0]);
        if (step >= gap || (step > .34 && !canSkip(0))) break;
        this.lastPoint = path.shift()!;
      }
      // 仅当投影确实越过路点且到投影的连线可通行时才裁掉路段。站着不动不能消耗路线。
      let closest = path.length ? dist(path[0]) : near;
      let skip = 0;
      for (let i = 0; i < Math.min(12,path.length-1); i++) {
        const [x,z] = path[i], [nx,nz] = path[i+1], dx = nx-x, dz = nz-z;
        const t = clamp(((p.x-x)*dx + (p.z-z)*dz)/(dx*dx + dz*dz || 1));
        if (t < .025) continue;
        const qx = x+t*dx, qz = z+t*dz, delta = Math.hypot(qx-p.x,qz-p.z);
        if (delta >= closest-.15) continue;
        closest = delta;
        if (delta > (driving ? 12 : bike ? 3.5 : 1.85)) continue;
        if (this.nav.clear(p.x,p.z,qx,qz) && canSkip(i)) skip = i+1;
      }
      if (skip) {
        this.lastPoint = path[skip-1];
        path.splice(0,skip);
      }
      // 车道长直段可超过百米，判断偏航要算到当前路段的距离。
      if (path.length) {
        const [x,z] = this.lastPoint, dx = path[0][0]-x, dz = path[0][1]-z;
        const t = clamp(((p.x-x)*dx+(p.z-z)*dz)/(dx*dx+dz*dz || 1));
        closest = Math.min(closest, Math.hypot(p.x-x-dx*t,p.z-z-dz*t));
      }
      this.repairT -= dt;
      if (!driving && (Math.hypot(p.x-this.routeX,p.z-this.routeZ) >= 1.45 ||
          (this.repairT <= 0 && Math.abs(this.player.speed) > .1))) {
        this.routeX = p.x; this.routeZ = p.z;
        this.repairT = .65;
        const parked = (r: Ride | null) => r && r !== this.player.ride &&
          Math.abs(r.pos.x-d.x) < .01 && Math.abs(r.pos.z-d.z) < .01;
        const reach = parked(this.car) || parked(this.streetCar) ? 2.95 : parked(this.scooter) ? 1.6 : 0;
        this.footPath.repair(p.x,p.y,p.z,path,bike,reach);
      }
      this.lost = closest > (driving ? 34 : 26) ? this.lost + dt : 0;
      if (near < 3.2 && !this.jobs.active && d.name === '自选目的地') {
        this.setDest(null);
        this.ui.toast('到了');
      }
    }
    this.guide.update(this.time, this.shotMode ? null : this.dest, this.route, p, this.player.driving);
  }
  private keys(dt: number) {
    const I = this.input;
    if (this.player.reaction) {
      this.act = null;
      this.actT = 0;
      this.ui.prompt(null);
      if (I.hit('Escape')) this.screens.pause();
      return;
    }
    const ride = this.player.ride;
    if (ride?.damage && I.hit('KeyR')) {
      if (!this.player.canDismount) this.ui.toast('停稳后才能修车');
      else if (!this.player.repairCar()) this.ui.toast('车身周围空间不足，挪开一点再修车');
      else {
        this.audio.click();
        this.ui.toast('车辆已修复','good');
        this.save();
      }
      return;
    }
    const f = I.hit('KeyF'), e = I.hit('KeyE');
    this.actT -= dt;
    if (this.actT <= 0 || e || f) { this.actT = .09; this.act = this.look(!e); }
    this.ui.prompt(this.act?.key ?? null,this.act?.text);
    const a = f && this.act?.key !== 'F' ? this.vehicleAction(false) : this.act;
    if (a && (a.key === 'F' ? f : e)) {
      this.act = null; this.actT = 0; this.busy = true;
      Promise.resolve(a.run()).catch(err => console.error(err)).finally(() => { this.busy = false; this.check(); });
      return;
    }
    if (this.player.ride && f) {
      if (this.player.canDismount) this.leaveRide();
      else this.ui.toast('先停稳');
    }
    if (I.hit('Tab')) this.screens.phone(); else if (I.hit('KeyM')) this.screens.map(); else if (I.hit('KeyP')) this.screens.shoot(); else if (I.hit('Escape')) this.screens.pause(); else if (I.hit('KeyH')) { if (this.player.driving) this.audio.horn(); else if (this.player.ride) this.audio.bikeBell(); }
  }
  private dataT = 0;
  private hud(dt: number) {
    const s = this.s, p = this.player, ui = this.ui, d = this.dest;
    this.hudT -= dt;
    this.dataT -= dt;
    if (this.dataT <= 0) {
      this.dataT = .075;
      const q = currentQuest(s);
      const len = d ? routeLength(p.pos, d, this.route) : 0;
      if (this.jobs.active) this.jobs.hud(ui.dist(len));
      const keys = this.taking ? '<kbd>Esc</kbd>取消抢车'
        : p.reaction ? '<kbd>Esc</kbd>暂停'
        : p.driving ? '<kbd>W</kbd>油门<kbd>S</kbd>刹车/倒车<kbd>A D</kbd>转向<kbd>空格</kbd>手刹<kbd>V</kbd>视角<kbd>H</kbd>喇叭<kbd>F</kbd>下车'
        : p.ride ? (p.supportsSprint ? '<kbd>Shift</kbd>加速' : '<kbd>W</kbd>前进') + '<kbd>空格</kbd>刹车<kbd>F</kbd>下车<kbd>M</kbd>地图'
        : '<kbd>Tab</kbd>手机<kbd>M</kbd>地图<kbd>P</kbd>拍照<kbd>F</kbd>上车/拦车<kbd>Shift</kbd>跑';
      ui.hud({ time: hhmm(s.hour), date: `第 ${s.day} 天 ${WEEK[weekday(s.day)]} · ${{ sunny: '晴', cloudy: '多云', rain: '下雨' }[this.world.sky.weather]} ${tempOf(s.day, s.hour)}℃`, next: s.sat < 20 ? { text: '肚子咕咕叫，找点吃的', hot: true } : s.energy < 18 ? { text: '困得不行了，回去睡一觉', hot: true } : null, quest: q ? { title: q.ch + ' · ' + q.title, step: q.step, dist: d && !this.jobs.active ? `${d.name} · ${ui.dist(len)}` : q.tip } : { title: '自由生活', step: '主线已完成', dist: d ? `${d.name} · ${ui.dist(len)}` : '' }, sat: s.sat, energy: s.energy, mood: s.mood, money: s.money, stamina: p.supportsSprint ? p.stamina : 1, exhausted: p.exhausted, keys });
    }
    ui.speed(p.ride ? Math.round(p.groundSpeed*3.6) : null,p.ride?.damage,p.canDismount);
    if (this.hudT <= 0) { this.hudT = 0.5; this.marks = this.markers(); this.labelT -= 0.5; if (this.labelT <= 0) { this.labelT = 2; this.label = this.world.city.label(p.pos.x, p.pos.z); const inD = this.world.city.inDistrict(p.pos.x, p.pos.z); if (!inD && this.outT <= 0) { this.outT = 60; this.ui.toast('已经出了南山区，第一版的内容都在南山'); } this.outT -= 2; } } ui.minimap(p.pos.x, p.pos.z, this.cam.yaw, p.yaw, this.marks, this.route, this.label, p.driving);
  }
  private markers(): MapMark[] {
    const p = this.player.pos, s = this.s, marks: MapMark[] = [];
    const put = (x: number, z: number, icon: string, col: string, label?: string) => {
      if (label || (x-p.x)**2+(z-p.z)**2 < 420**2) marks.push({x,z,icon,col,label});
    };
    for (const q of this.world.metroAt) put(q.x,q.z,'铁','#1f4f7a');
    for (const q of this.pois.near(p.x-300,p.z-300,p.x+300,p.z+300))
      if (q.kind === 'food' || q.kind === 'fast') put(q.dx,q.dz,'饭','#c77b2a');
    put(this.rolls.counter.x,this.rolls.counter.z,'饭','#c77b2a');
    for (const q of SIGHTS) put(q.x,q.z,s.sights[q.id] ? '✓' : '景',s.sights[q.id] ? '#8a8f86' : '#b0471f');
    if (s.home) {
      const h = this.homeDoor.get(s.home)!;
      put(h.x,h.z,'家','#00756f','家');
    }
    if (s.office) put(this.officeDoor.x,this.officeDoor.z,'班','#4a4f8c');
    for (const n of this.npcs) if (n.h.group.visible) put(n.h.group.position.x,n.h.group.position.z,'人','#7a5aa0');
    if (this.scooter && this.player.ride !== this.scooter) put(this.scooter.pos.x,this.scooter.pos.z,'电','#b98a00');
    if (this.car && this.player.ride !== this.car) put(this.car.pos.x,this.car.pos.z,'车','#3f6f9a');
    if (this.streetCar && this.player.ride !== this.streetCar) put(this.streetCar.pos.x,this.streetCar.pos.z,'驾','#197977');
    if (this.dest) put(this.dest.x,this.dest.z,'★','#e4572e',this.dest.name);
    return marks;
  }
  private roadT = 0;
  private roadDistance = 90;
  private ambient(dt: number, sheltered: boolean) {
    const p = this.player;
    this.roadT -= dt;
    if (this.roadT <= 0) {
      this.roadT = p.driving ? .10 : .24;
      this.roadDistance = this.world.city.nearestRoad(p.pos.x, p.pos.z, 90, q => q.kind <= 4)?.d ?? 90;
    }
    this.audio.motor(p.ride && p.ride.kind !== 'bike' && !this.ui.busy ? p.speed : null, this.input.axis()[1] > 0 ? 1 : 0); this.audio.update(dt, { night: this.world.sky.night, rain: this.world.sky.rain, indoor: false, sheltered, road: this.roadDistance, crowd: 0, speed: p.driving ? 0 : Math.abs(p.speed) }); if (!this.s.flags.ending && this.s.quest === 13 && !this.busy && !this.ui.busy && Math.hypot(p.pos.x + 3474, p.pos.z - 3328) < 70) void this.ending(); }
  private async faint() { if (this.busy) return; this.busy = true; const s = this.s; if (this.player.ride) this.leaveRide(true); this.jobs.cancel(true); const fee = Math.min(s.money, 260); await this.ui.fade('眼前一黑……', async () => { s.money -= fee; this.pass(240, true); s.sat = Math.max(s.sat, 45); s.energy = Math.max(s.energy, 50); add(s, 'mood', -15); const d = this.homeDoor.get(s.home ?? 'hostel')!; await this.goTo(d.x + d.nx * 1.5, d.z + d.nz * 1.5, 0); }, 900, this.settled); await this.ui.talk('陈姨', ['可算醒了！路人把你扶回来的。', `医药费 ¥${Math.round(fee)} 我帮你垫了，从你账上走的。命比工作要紧，听见没有？`]); this.busy = false; }
  /** 结局的镜头：从山顶升起，慢慢摇过后海和深圳湾 */
  private cine = 0;
  private cineFrame() { const c = this.engine.camera, t = this.cine, k = 1 - Math.exp(-t * 0.35), a = Math.min(2, 1.5 + t * 0.02), p = this.player.pos, X = p.x + 14 * k, Y = p.y + 3 + 55 * k, Z = p.z - 6 * k; c.position.set(X, Y, Z); c.lookAt(X + Math.sin(a) * 100, Y - 7, Z + Math.cos(a) * 100); c.updateMatrixWorld(); }
  async prepareTitle() {
    this.titleCam = { hour:18.55, a:1.1 };
    this.player.human.group.visible = false;
    this.titleFrame(0, false);
    await this.world.prepare(this.engine.quality);
  }
  private titleFrame(dt: number, draw = true) { const t = this.titleCam!, c = this.engine.camera; t.a += dt * 0.012; const a = t.a; c.position.set(980 + Math.cos(a) * 520, 74, 1480 + Math.sin(a) * 420); c.lookAt(640, 118, 1330); c.updateMatrixWorld(); const f = new THREE.Vector3(980, 5, 1560); this.traffic.density = 0.9; this.traffic.update(dt, this.world.time, 900, 1500, c, []); this.world.update(dt, t.hour, f); if (draw) this.world.render(0); }
  resumed() { this.shown = performance.now(); }
}
