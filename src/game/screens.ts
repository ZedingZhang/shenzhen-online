// 手机、大地图、地铁、拍照、暂停与设置。
import * as THREE from 'three';
import type { Game } from './game';
import { HOMES, PAY, PERF, PLACES, QUESTS, RANK, SIGHTS } from './data';
import { hhmm, points } from './state';
import { arriveAt, findExit, metroOpen, metroTrips, recommendTrip, stationQuery, type Trip } from './metro';
import { searchList } from '../ui/search';
import { currentQuest } from './progress';
import { mapPlaces } from './places';
import { Surf } from '../world/city';
import { streetKey } from '../world/parking';
import { plateText } from '../world/plates';
import { el, esc } from '../ui/ui';
import { QUALITY, type Quality } from '../engine/renderer';
import { readPreferences, type Preferences } from '../engine/quality';
import { clamp } from '../util/math';

export const CREDIT = '地图数据 © OpenStreetMap 贡献者（ODbL）· 地形 Terrain Tiles / SRTM';
const btn = (t: string, f: () => void, primary = false, off = false) => { const b = el('button', 'btn' + (primary ? ' p' : '')); b.textContent = t; b.disabled = off; b.onclick = f; return b; };
export class Screens {
  private close: (() => void) | null = null; private yaw = 0; private pitch = 0; private zoom = 50; private finder: HTMLElement | null = null; private hit: string | null = null;
  constructor(private g: Game) {}
  phone(start = 'order') {
    const g = this.g, s = g.s, ui = g.ui, again = (id: string) => { this.close?.(); this.phone(id); };
    const order = (sec: HTMLElement) => {
      sec.append(el('h3', '', '骑手接单')); const a = g.jobs.active; if (a) { sec.append(el('p', '', `进行中：${esc(a.o.from)} → ${esc(a.o.to)}，¥${a.o.fee}`), btn('取消订单', () => { g.jobs.cancel(); this.close?.(); })); return; }
      if (!s.scooter) { sec.append(el('p', '', '还没有电动车。租一辆当天有效，送到你旁边的路边；买下来就一直是你的。也可以扫共享单车跑近单。')); const f = el('div', 'seg'); f.style.cssText = 'border:0;gap:10px;margin-bottom:16px'; f.append(btn('租一天 ¥35', () => { if (g.jobs.rent('scooter')) this.close?.(); }, true), btn('买一辆 ¥2800', () => { if (g.jobs.rent('scooter', true)) this.close?.(); })); sec.append(f); } else if (!g.scooter) {
        sec.append(btn('重新安排电动车',() => {
          if (g.jobs.deliver('scooter')) { g.save(); this.close?.(); }
        },true));
      } else if (g.player.ride !== g.scooter) {
        const { x,z } = g.scooter.pos;
        sec.append(btn('导航到电动车',() => { g.setDest({ x,z,name:'你的电动车' }); this.close?.(); },true),
          document.createTextNode(' '),btn('把电动车叫到身边 ¥6',() => {
            if (g.jobs.deliver('scooter',6)) { g.save(); this.close?.(); }
          }));
      }
      const L = g.jobs.list('food'), m = el('div', 'menu'); m.style.marginTop = '14px'; for (const o of L) { const b = el('button', '', `<span>${esc(o.from)} → ${esc(o.to)}</span><small>取餐约 ${g.ui.dist(o.pickup)} · 送餐 ${g.ui.dist(o.km*1000)} · 限时 ${Math.floor(o.limit / 60)} 分 ${o.limit % 60} 秒</small><em>¥${o.fee}</em>`); b.onclick = () => { this.close?.(); g.jobs.accept('food', o); }; m.append(b); } sec.append(m); if (!L.length) sec.append(el('p', '', '附近没有能接的单，往商圈走走再看。')); sec.append(el('p', '', `<small>累计 ${s.rider.n} 单，准时 ${s.rider.good} 单。饭点和雨天单价更高。</small>`));
    };
    const drive = (sec: HTMLElement) => {
      sec.append(el('h3', '', '网约车')); const a = g.jobs.active; if (a) { sec.append(el('p', '', `进行中：${esc(a.o.from)} → ${esc(a.o.to)}，¥${a.o.fee}`), btn('取消订单', () => { g.jobs.cancel(); this.close?.(); })); return; } if (!s.car) { sec.append(el('p', '', '路边停放的车可按 F 免费开。接网约车订单需要租用新能源车，¥180 一天，取车点在附近路边。'), btn('租一天 ¥180', () => { if (g.jobs.rent('car')) this.close?.(); }, true)); return; }
      if (!g.car || g.player.ride !== g.car) { sec.append(el('p', '', '先上你租的车再接单。'), btn('导航到我的车', () => { if (g.car) g.setDest({ x: g.car.pos.x, z: g.car.pos.z, name: '你租的车' }); this.close?.(); }, true), document.createTextNode(' '), btn('把车叫到身边 ¥20', () => { if (g.jobs.deliver('car',20)) { g.save(); this.close?.(); } })); return; }
      const L = g.jobs.list('ride'), m = el('div', 'menu'); for (const o of L) { const b = el('button', '', `<span>${esc(o.from)} → ${esc(o.to)}</span><small>接客约 ${g.ui.dist(o.pickup)} · 行程 ${g.ui.dist(o.km*1000)}</small><em>¥${o.fee}</em>`); b.onclick = () => { this.close?.(); g.jobs.accept('ride', o); }; m.append(b); } sec.append(m); if (!L.length) sec.append(el('p', '', '附近暂时没有乘客，开远一点试试。')); sec.append(el('p', '', `<small>累计 ${s.driver.n} 单，评分 ${s.driver.rate.toFixed(2)}。急刹和碰擦会掉分。</small>`));
    };
    const homes = (sec: HTMLElement) => { sec.append(el('h3', '', '租房')); const c = el('div', 'menu'); for (const h of HOMES) { const cur = s.home === h.id, old = HOMES.find((q) => q.id === s.home), need = h.deposit - (old?.deposit ?? 0), b = el('button', '', `<span>${esc(h.name)}${cur ? '（现住）' : ''}</span><small>${esc(h.text)}<br>¥${h.day} / 天，押金 ¥${h.deposit}</small><em>${cur ? '导航' : '看房'}</em>`); b.onclick = async () => { const d = g.homeDoor.get(h.id)!; this.close?.(); if (cur) { g.setDest({ x: d.x, z: d.z, name: h.name }); return; } if (!s.home) { ui.toast('先去南头古城找陈姨安顿下来'); return; } const at = Math.hypot(d.x - g.player.pos.x, d.z - g.player.pos.z); if (at > 60) { g.setDest({ x: d.x, z: d.z, name: h.name }); ui.toast('已导航过去，到楼下再打开租房就能签'); return; } if (!(await ui.confirm('签租约', `${h.name}，每天 ¥${h.day}，押金 ¥${h.deposit}。原来的押金会退还，${need > 0 ? `今天需要补 ¥${need}` : `今天退回 ¥${-need}`}。`, '签'))) return; if (need > 0 && !g.pay(need, '押金差额')) return; if (need < 0) g.money(-need, '退押金'); s.home = h.id; g.audio.quest(); ui.banner('新家', h.name); g.check(); g.save(); }; c.append(b); } sec.append(c); };
    const album = (sec: HTMLElement) => { const n = Object.keys(s.sights).length; sec.append(el('h3', '', `图鉴 ${n} / ${SIGHTS.length}`)); const c = el('div', 'cards'); for (const q of SIGHTS) { const v = s.sights[q.id], k = el('div', 'card' + (v ? ' done' : ''), `${v?.img ? `<img src="${v.img}" alt="">` : ''}<b>${esc(q.name)}</b><small>${v ? `第 ${v.day} 天 ${hhmm(v.hour)}<br>` : ''}${esc(v ? q.info : q.best ? `推荐：${q.best}` : '还没去过')}</small>`); k.style.cursor = 'pointer'; k.onclick = () => { g.setDest({ x: q.x, z: q.z, name: q.name }); this.close?.(); }; c.append(k); } sec.append(c, el('p', '', '<small>点卡片导航过去，到了按 P 拍照打卡。</small>')); };
    const state = (sec: HTMLElement) => {
      const P = points(s), t = P.reduce((a, p) => a + p[1], 0), o = s.office;
      sec.append(el('h3', '', `${esc(s.name)} · 来深第 ${s.day} 天`));
      const kv = el('dl', 'kv', `<dt>住处</dt><dd>${esc(HOMES.find((h) => h.id === s.home)?.name ?? '还没有')}</dd><dt>工作</dt><dd>${o ? `${PLACES.office.name} ${RANK[o.level]}，日薪 ¥${PAY[o.level]}，在岗 ${o.days} 天${o.level < PERF.length ? `，晋升进度 ${Math.min(99, Math.round((o.perf / PERF[o.level]) * 100))}%` : ''}` : '待业'}</dd><dt>跑单</dt><dd>${s.rider.n} 单</dd><dt>出车</dt><dd>${s.driver.n} 单</dd><dt>地铁</dt><dd>${s.metro} 次</dd>`);
      sec.append(kv);
      const records=(g.world.solids.parking.snapshot() ?? []).flatMap(c=>c.traffic?.theft ?
        [{...c.traffic.theft,slot:c.slot,plate:plateText(c.traffic.type,streetKey(c))}] : [])
        .sort((a,b)=>b.day-a.day || b.hour-a.hour);
      if (records.length) {
        sec.append(el('h3','','车辆报案记录'));
        const list=el('dl','kv');
        for (const {day,hour,road,reported,slot,plate} of records) {
          const status=reported ? '已报警' : g.peds.driverStatus(slot);
          list.append(el('dt','',plate),el('dd','',`${status} · 第 ${day} 天 ${hhmm(hour)}<br>${esc(road)}`));
        }
        sec.append(list);
      }
      sec.append(el('h3', '', `入户积分 ${t} / 100`)); const st = el('div', 'stat'); for (const [n, v] of P) { st.append(el('span', '', n), el('div', 'bar', `<i style="width:${Math.min(100, v * 2.5)}%;background:var(--pri)"></i>`), el('span', '', `${v} 分`)); } sec.append(st);
    };
    const quests = (sec: HTMLElement) => {
      let ch = '';
      const current = currentQuest(s);
      QUESTS.forEach((quest,i) => {
        if (i > s.quest) return;
        const q = i === s.quest && current ? current : quest;
        if (q.ch !== ch) {
          ch = q.ch;
          sec.append(el('h3','',ch),el('ul','steps'));
        }
        const u = sec.lastElementChild!;
        u.append(el('li',i < s.quest ? 'ok' : '',
          `<b>${esc(q.title)}</b><br>${esc(q.step)}${i === s.quest ? `<br><small>${esc(q.tip)}</small>` : ''}`));
      });
      if (!current) return;
      const order = g.jobs.active;
      if (order) sec.append(btn('查看进行中的订单',() => again(order.kind === 'ride' ? 'drive' : 'order'),true));
      else if (s.quest === 3 && s.flags.aqiang) sec.append(btn('去接外卖单',() => again('order'),true));
      else if (s.quest === 8) sec.append(btn('打开图鉴',() => again('album'),true));
      else if (s.quest === 9) sec.append(btn('查看房源',() => again('home'),true));
      else if (s.quest === 10 || s.quest === 11) sec.append(btn('查看状态',() => again('state'),true));
      else sec.append(btn('导航到当前目标',() => { g.questTarget(true); this.close?.(); },true));
      sec.scrollTop = sec.scrollHeight;
    };
    this.close = ui.phone([{ id: 'order', name: '接单', render: order }, { id: 'drive', name: '网约车', render: drive }, { id: 'quest', name: '任务', render: quests }, { id: 'home', name: '租房', render: homes }, { id: 'album', name: '图鉴', render: album }, { id: 'state', name: '状态', render: state }, { id: 'set', name: '设置', render: (sec) => this.settingsBody(sec) }], start, `${hhmm(s.hour)} · 余额 ¥${s.money.toLocaleString('zh-CN')}`, () => { this.close = null; });
  }
  map() {
    const g = this.g, w = g.world, p = g.player, a = g.jobs.active;
    const order = !a ? '' : a.kind === 'food' ? (a.stage ? '送餐' : '取餐') : (a.stage ? '送客' : '接客');
    g.ui.bigmap({
      player:{ x:p.pos.x, z:p.pos.z, yaw:p.yaw }, dest:g.dest, route:g.route, order,
      places:mapPlaces(g), credit:CREDIT,
      pick: d => {
        if (d?.name === '自选目的地') {
          const [x0,z0] = w.city.bounds;
          const i = Math.floor((d.x-x0)/4), j = Math.floor((d.z-z0)/4);
          if (i < 0 || j < 0 || i >= w.coverW || j >= w.coverH) return '这里超出了地图范围，请重新选择';
          const surface = w.cover[j*w.coverW+i];
          if ((surface === Surf.Water || surface === Surf.Sea) && !w.city.hasDeck(d.x,d.z))
            return '这里是水面，请选择岸边或桥上的地点';
        }
        g.setDest(d);
      },
      quest:g.s.quest < QUESTS.length ? () => g.questTarget(true) : undefined,
    });
  }

  // ---------------------------------------------------------------- 地铁
  metro(from: string) {
    const g = this.g, city = g.world.city, dest = g.dest;
    if (!metroOpen(g.s.hour)) { g.ui.toast('地铁运营时间 6:30 到 23:00'); return; }
    const here = city.station(from), trips = metroTrips(city, from, dest);
    const suggestion = dest && recommendTrip(trips,here,dest,g.world.metroAt,g.nav);
    const recommended = suggestion?.trip;
    if (suggestion) suggestion.trip.exit = suggestion.exit;
    const body = el('div', 'body metro-panel'), list = el('div', 'metro'), input = el('input');
    input.type = 'text';
    input.placeholder = '搜索站名，回车乘车';
    input.setAttribute('aria-label', '搜索车站');
    body.append(input, list);
    let close = () => {};
    searchList(input, list, () => {
      const { name:query, ref } = stationQuery(input.value);
      const results: Trip[] = [];
      for (const trip of trips) {
        if (ref ? trip.station.name !== query : !trip.station.name.includes(query)) continue;
        if (!ref) results.push(trip);
        else {
          const exit = findExit(trip.station, dest ?? trip.station, ref);
          if (exit) results.push({ ...trip, exit });
        }
      }
      // 站名完全相同时优先，例如“南山”排在“南山书城”前。
      const preferred = query || ref ? results.find(t => t.station.name === query) : recommended;
      if (preferred) results.unshift(...results.splice(results.indexOf(preferred), 1));
      for (const t of results) {
        const b = el('button');
        if (ref) {
          b.append(el('span', 'transfer-tip', `从 ${esc(t.exit.ref)} 口出站`));
        } else if (t === recommended && dest) {
          const walk = suggestion?.walk;
          const length = walk == null ? '直线 ' + g.ui.dist(t.exit.distance) : '步行约 ' + g.ui.dist(walk);
          b.append(el('span', 'transfer-tip', `去${esc(dest.name)} · ${esc(t.exit.ref)} 口出站后${length}`));
        }
        const changes = t.via.length ? '在' + t.via.join('、') + '换乘' : '直达';
        const lines = el('span', 'line-tags');
        for (const i of t.lines) {
          const line = city.lines[i];
          const tag = el('i', '', esc(line.name));
          tag.style.backgroundColor = line.color;
          lines.append(tag);
        }
        b.append(el('strong', '', esc(t.station.name)), el('span', 'trip-price', `约 ${t.min} 分钟 · ¥${t.fare}`),
          lines, el('small', '', `${t.stops} 站 · ${esc(changes)}`));
        b.disabled = t.fare > g.s.money;
        if (b.disabled) b.append(el('small', 'transfer-tip', '余额不足'));
        b.onclick = () => { close(); void this.travel(from, t); };
        list.append(b);
      }
      if (!results.length) list.append(el('p', '', query === from ? '已经在这个站了' : ref ? '未找到对应的出口，试试只输入站名' : '没有找到这个站，试试只输入部分站名'));
    });
    close = g.ui.window(`${from}站`, here.lines.map(l => city.lines[l].name).join(' · '), body, { small: true });
    input.focus({ preventScroll: true });
  }
  private async travel(from: string, trip: Trip) {
    const g = this.g, { station, fare, min, exit } = trip, to = station.name;
    const entrance = g.world.metroAt.find(m => m.name === to && m.x === exit.x && m.z === exit.z);
    if (!entrance) { g.ui.toast('这个出站口暂不可用'); return; }
    if (g.s.money < fare) { g.ui.toast('余额不足','bad'); return; }
    g.busy = true;
    let arrived = false;
    const { x,z } = arriveAt(entrance);
    // 画面变黑的同时就下载目的地。失败了由 goTo 重试并提示。
    g.world.prepareArrival(x,z)?.catch(() => {});
    try {
      await g.ui.fade(`${from}  →  ${to} · ${exit.ref} 口`, async () => {
        arrived = await g.goTo(x,z,entrance.yaw);
        if (!arrived) return;
        g.pay(fare, `地铁 ${from} → ${to}`);
        g.audio.metro();
        g.pass(min);
        g.s.metro++;
      }, 250, g.settled);
    } finally { g.busy = false; }
    if (!arrived) {
      g.ui.toast('目的地地图未能加载，仍在原站，未扣费。请联网后重试','bad');
      return;
    }
    g.ui.banner(`${to} · ${exit.ref} 口`, `${hhmm(g.s.hour)} 到站`);
    g.check();
    g.save();
  }

  // ---------------------------------------------------------------- 拍照
  shoot() { const g = this.g; if (g.player.driving) { g.ui.toast('先停车下来再拍'); return; } g.shotMode = true; this.yaw = g.cam.yaw; this.pitch = 0.05; this.zoom = 55; g.ui.showHud(false); this.finder = g.ui.overlay('finder', '<div><span class="hit"></span><br><small>左键或空格拍照 · 滚轮变焦 · P 或 Esc 收起</small></div>'); g.audio.open(); }
  private end() { const g = this.g; this.finder?.remove(); this.finder = null; g.shotMode = false; g.ui.showHud(true); g.cam.snap(); g.engine.camera.fov = g.cam.fov; g.engine.camera.updateProjectionMatrix(); g.player.human.group.visible = true; }
  shotFrame(dt: number) {
    if (this.g.player.reaction) {
      this.end();
      this.g.cam.update(dt,this.g.input,this.g.player);
      return;
    }
    const g = this.g, I = g.input, c = g.engine.camera, p = g.player, k = 0.0022 * I.sensitivity * (this.zoom / 55); void dt; if (I.enabled) { this.yaw -= I.dx * k; this.pitch = clamp(this.pitch - I.dy * k, -1.2, 1.3); this.zoom = clamp(this.zoom + I.wheel * 4, 14, 72); } p.human.group.visible = false; c.position.set(p.pos.x, p.pos.y + 1.62, p.pos.z); c.lookAt(c.position.x + Math.sin(this.yaw) * Math.cos(this.pitch), c.position.y + Math.sin(this.pitch), c.position.z + Math.cos(this.yaw) * Math.cos(this.pitch)); if (c.fov !== this.zoom) { c.fov = this.zoom; c.updateProjectionMatrix(); } c.updateMatrixWorld();
    let hit: string | null = null, bd = 1e9; for (const q of SIGHTS) { const d = Math.hypot(q.x - p.pos.x, q.z - p.pos.z); if (d > q.r) continue; const y = g.world.city.ground(q.x, q.z) + q.h, v = new THREE.Vector3(q.x, y, q.z).project(c), inside = d < Math.max(30, q.r * 0.3) && q.h < 8, ok = inside || (v.z < 1 && Math.abs(v.x) < 0.8 && Math.abs(v.y) < 0.95); if (ok && d < bd) { bd = d; hit = q.id; } } this.hit = hit; const q = SIGHTS.find((x) => x.id === hit), t = q ? `${q.name}${g.s.sights[q.id] ? '（已打卡）' : ''}` : '对准一处景点就能打卡'; const h = this.finder?.querySelector('.hit'); if (h && h.textContent !== t) h.textContent = t; if (I.hit('Mouse0') || I.hit('Space')) this.snap(); else if (I.hit('KeyP') || I.hit('Escape')) this.end();
  }
  private snap() {
    const g = this.g, cv = g.engine.renderer.domElement, s = g.s; g.world.render(0); const c = document.createElement('canvas'); c.width = 320; c.height = 200; const W = cv.width, H = cv.height, r = Math.min(W / 320, H / 200); c.getContext('2d')!.drawImage(cv, (W - 320 * r) / 2, (H - 200 * r) / 2, 320 * r, 200 * r, 0, 0, 320, 200); g.audio.shutter(); const f = g.ui.overlay('flash', ''); setTimeout(() => f.remove(), 500); const q = SIGHTS.find((x) => x.id === this.hit); if (!q) { g.ui.toast('拍得不错，不过这里不是打卡点'); return; } const first = !s.sights[q.id]; s.sights[q.id] = { day: s.day, hour: s.hour, img: c.toDataURL('image/jpeg', 0.72) };
    if (first) { s.mood = clamp(s.mood + 9, 0, 100); this.end(); g.busy = true; g.audio.good(); void g.ui.talk(q.name, [q.info]).then(() => { g.busy = false; g.ui.toast(`打卡 ${Object.keys(s.sights).length} / ${SIGHTS.length}`, 'good'); g.check(); g.save(); }); } else { g.ui.toast('换了一张新照片'); g.save(); }
  }

  // ---------------------------------------------------------------- 暂停与设置
  pause() { const g = this.g, b = el('div', 'body'), m = el('div', 'menu'); b.append(m); let close = () => {}; const it = (n: string, note: string, f: () => void) => { const k = el('button', '', `<span>${n}</span><small>${note}</small>`); k.onclick = () => { g.audio.click(); close(); f(); }; m.append(k); }; it('继续', '回到南山', () => {}); it('保存', '每天睡觉和坐地铁时也会自动保存', () => g.save(false)); it('设置', '画质、音量、鼠标', () => this.settings()); it('操作说明', '键位一览', () => this.help()); it('回到标题', '会先保存', () => { g.save(); location.reload(); }); close = g.ui.window('暂停', hhmm(g.s.hour), b, { small: true, onClose: () => g.resumed() }); g.audio.motor(null); }
  help() { const b = el('div', 'body', `<dl class="kv">${[['WASD', '走动；开车时 W 油门、S 刹车倒车、A D 转向'], ['鼠标', '转镜头，滚轮拉近拉远'], ['Shift', '跑步、骑自行车加速'], ['空格', '跳；骑车和开车时刹车'], ['E', '对话、进店、取餐、上下客'], ['F', '上车、停稳后下车，或扫共享单车。对来车按 F 拦车，靠近慢车再按 F 抢车，Esc 取消。司机会追车、报警，可在手机「状态」里查看'], ['Tab', '手机：接单、网约车、任务、租房、图鉴、状态'], ['M', '地图，可搜索和设目的地'], ['P', '拍照打卡'], ['V', '开车时切换驾驶位和跟车视角'], ['H', '喇叭、车铃'], ['R', '修复受损汽车，需先停稳'], ['Esc', '暂停']].map(([k, v]) => `<dt><kbd>${k}</kbd></dt><dd>${v}</dd>`).join('')}</dl>`); this.g.ui.window('操作说明', '', b, { small: true, onClose: () => this.g.resumed() }); }
  settings(done: () => void = () => this.g.resumed()) { const b = el('div', 'body'); this.settingsBody(b); this.g.ui.window('设置', '', b, { small: true, onClose: done }); }
  private settingsBody(b: HTMLElement) {
    const g = this.g, row = (n: string, e: HTMLElement) => { const r = el('div', 'setrow', `<span>${n}</span>`); r.append(e); b.append(r); }, range = (v: number, max: number, f: (v: number) => void) => { const i = el('input'); i.type = 'range'; i.min = '0'; i.max = String(max); i.step = '0.05'; i.value = String(v); i.oninput = () => { f(Number(i.value)); this.keep(); }; return i; }, seg = el('div', 'seg'); const choices: [Quality | 'auto', string][] = [['auto','自动'], ['low','流畅'], ['medium','均衡'], ['high','精细']];
    const label = () => g.autoQuality ? '画质 · ' + QUALITY[g.engine.quality].label : '画质';
    for (const [q, text] of choices) {
      const active = g.autoQuality ? q === 'auto' : g.quality === q;
      const k = el('button', active ? 'on' : '', text);
      k.setAttribute('aria-pressed', String(active));
      k.onclick = () => {
        g.autoQuality = q === 'auto';
        void g.changeQuality(q === 'auto' ? g.engine.quality : q);
        seg.querySelectorAll('button').forEach(x => {
          x.classList.toggle('on',x === k);
          x.setAttribute('aria-pressed',String(x === k));
        });
        seg.previousElementSibling!.textContent = label();
        this.keep();
      };
      seg.append(k);
    }
    row(label(), seg);
    row('音量', range(g.audio.vol, 1, (v) => g.audio.setVolume(v, g.audio.music))); row('音乐', range(g.audio.music, 1, (v) => g.audio.setVolume(g.audio.vol, v))); row('鼠标灵敏度', range(g.input.sensitivity, 2.5, (v) => { g.input.sensitivity = Math.max(0.1, v); }));
  }
  private keep() { const g = this.g; try { localStorage.setItem('laishen-set', JSON.stringify({ q: g.autoQuality ? undefined : g.quality, v: g.audio.vol, m: g.audio.music, s: g.input.sensitivity })); } catch { /* 存不了就用默认值 */ } }
  static prefs(): Preferences {
    try { return readPreferences(localStorage.getItem('laishen-set')); } catch { return {}; }
  }
}
