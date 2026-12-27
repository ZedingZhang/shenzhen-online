// 三份工作与志愿服务：外卖骑手、网约车、程序员。
import type { Game } from './game';
import { Style, type Poi } from '../world/city';
import { Human, buildHumanGeometry, randomLook } from '../actors/humanoid';
import { Bystander } from '../actors/bystander';
import { Ride } from '../actors/player';
import { CAR_SIZE } from '../world/vehicles';
import { carReach } from '../world/parking';
import { BUGS, CHAT, PAY, PERF, PLACES, RANK, ROLLS, type Quiz } from './data';
import { officeHours } from './progress';
import { add, weatherOf, type Parked } from './state';
import { makeRng, pick, shuffle } from '../util/math';

export interface Offer { from: string; to: string; ax: number; az: number; bx: number; bz: number; km: number; fee: number; limit: number }
type LocalOffer = Offer & { pickup: number };
export interface Order { kind: 'food' | 'ride'; o: Offer; stage: 0 | 1; left: number; total: number; bumps: number; chatT: number }
interface Active extends Order { rider: Human | null; waiting?: Bystander }

export function orderTarget({ stage, o }: Order) {
  return stage ? { x:o.bx, z:o.bz, name:o.to } : { x:o.ax, z:o.az, name:o.from };
}
const TOUR: Quiz[] = [{ q: '有游客问：“坐地铁去世界之窗，坐几号线？”', o: ['1 号线或 2 号线', '9 号线', '5 号线', '只能打车'], a: 0 }, { q: '“对面那片山和楼是哪里？”', o: ['珠海', '香港', '广州', '东莞'], a: 1 }, { q: '“那栋像竹笋的楼有多高？”', o: ['约 200 米', '约 600 米', '约 390 米', '约 100 米'], a: 2 }, { q: '“南山区是因为什么得名的？”', o: ['大南山', '一家公司', '一条河', '一座桥'], a: 0 }, { q: '“冬天来深圳湾看什么鸟最出名？”', o: ['孔雀', '企鹅', '黑脸琵鹭', '丹顶鹤'], a: 2 }, { q: '“海上世界那条船叫什么？”', o: ['泰坦尼克号', '明华轮', '辽宁舰', '雪龙号'], a: 1 }, { q: '“南头古城最早在哪个朝代设郡？”', o: ['清', '明', '唐', '东晋'], a: 3 }];

export class Jobs {
  active: Active | null = null;
  offers: LocalOffer[] = [];
  private at = 0;
  private lastX = Infinity;
  private lastZ = Infinity;
  private kind: 'food' | 'ride' = 'food';
  constructor(private g: Game) {}
  /** 优先给一张取餐近的单，保留另外两张随机单。跨街区后重新计算接驾和取餐路程。 */
  list(kind: 'food' | 'ride'): LocalOffer[] {
    const g = this.g, p = g.player.pos, now = g.s.day*24 + g.s.hour;
    if (this.kind === kind && this.offers.length && now-this.at < .5 &&
        Math.hypot(this.lastX-p.x,this.lastZ-p.z) < 60) return this.offers;
    this.kind = kind;
    this.at = now;
    this.lastX = p.x;
    this.lastZ = p.z;
    const C = g.world.city, offers: LocalOffer[] = [], h = g.s.hour;
    const peak = (h > 11 && h < 13.5) || (h > 17 && h < 20.5), rain = weatherOf(g.s.day,h) === 'rain';
    type Merchant = Pick<Poi,'dx'|'dz'|'nx'|'nz'|'name'>;
    const nearby = (q: Merchant) => (q.dx-p.x)**2 + (q.dz-p.z)**2;
    const food: Merchant[] = [];
    if (kind === 'food') {
      for (const q of C.pois) if (['food','fast','cafe'].includes(q.kind) &&
          nearby(q) < 1300**2 && C.inDistrict(q.dx,q.dz)) food.push(q);
      const { x,z,nx,nz } = g.rolls.counter;
      const shop = { dx:x-nx,dz:z-nz,nx,nz,name:ROLLS };
      if (nearby(shop) < 1300**2) food.push(shop);
      food.sort((a,b) => nearby(a)-nearby(b));
    }
    for (let i = 0; i < 60 && offers.length < 3; i++) {
      if (kind === 'food') {
        if (!food.length) break;
        const first = !offers.length && i < 5, a = first ? food[i%food.length] : pick(food);
        const d = this.drop(a.dx,a.dz,350,1500);
        if (!d) continue;
        const ax = a.dx+a.nx, az = a.dz+a.nz;
        const nr = C.nearestRoad(ax+a.nx*2,az+a.nz*2,45,r => r.kind < 20);
        if (!nr || C.ray(ax,C.ground(ax,az)+1.2,az,nr.x,C.ground(nr.x,nr.z)+1.2,nr.z) < .98) continue;
        const direct = Math.hypot(ax-p.x,az-p.z);
        const pickup = direct < 7 && g.nav.clear(p.x,p.z,ax,az) ? direct : g.nav.route(p.x,p.z,ax,az,'bike').len;
        const r = g.nav.route(ax,az,d.x,d.z,'bike').len;
        if (r > 3600 || pickup > 2600) continue;
        const fee = (6 + r*.0034 + pickup*.0012)*(peak ? 1.25 : 1)*(rain ? 1.4 : 1);
        offers.push({ from:a.name || '小饭馆',to:d.name,ax,az,bx:d.x,bz:d.z,km:r/1000,pickup,
          fee:Math.round(fee*10)/10,limit:Math.round((r+pickup)/6.2+80) });
        if (food.length > 1) food.splice(food.indexOf(a),1);
      } else {
        const a = this.curb(p.x,p.z,180,900);
        if (!a) continue;
        const b = this.curb(a.x,a.z,900,4200);
        if (!b) continue;
        const r = g.nav.route(a.x,a.z,b.x,b.z,'car').len;
        const pickup = g.nav.route(p.x,p.z,a.x,a.z,'car').len;
        if (r > 9000 || r < 700 || pickup > 2600) continue;
        const fee = (11+r*.0036)*(peak ? 1.3 : 1)*(h > 23 || h < 6 ? 1.4 : 1)*(rain ? 1.25 : 1);
        offers.push({from:a.name,to:b.name,ax:a.x,az:a.z,bx:b.x,bz:b.z,km:r/1000,pickup,
          fee:Math.round(fee),limit:Math.round((r+pickup)/9+100)});
      }
    }
    return this.offers = offers.sort((a,b) => a.pickup-b.pickup);
  }
  private drop(x: number, z: number, r0: number, r1: number) { const C = this.g.world.city; for (let i = 0; i < 14; i++) { const a = Math.random() * 6.28, r = r0 + Math.random() * (r1 - r0), X = x + Math.cos(a) * r, Z = z + Math.sin(a) * r, L = C.buildingsIn(X - 45, Z - 45, X + 45, Z + 45).filter((b) => b.min < 1 && b.area > 90 && [Style.Tower, Style.Slab, Style.Village, Style.Office, Style.Glass].includes(b.style)); if (!L.length) continue; const b = pick(L), d = C.doorOf(b.cx, b.cz); if (!d || !C.inDistrict(d.dx, d.dz)) continue; const n = C.nearestRoad(d.dx + d.nx * 4, d.dz + d.nz * 4, 45, (q) => q.kind < 20); if (!n || C.ray(d.dx + d.nx * 0.8, C.ground(d.dx, d.dz) + 1.2, d.dz + d.nz * 0.8, n.x, C.ground(n.x, n.z) + 1.2, n.z) < 0.98) continue; const px = d.dx + d.nx * 1.2, pz = d.dz + d.nz * 1.2, no = 1 + Math.floor(Math.random() * 30); return { x: px, z: pz, name: b.name || `${C.label(px, pz).split(' · ')[0]} ${no} 栋` }; } return null; }
  /** 路边可以停车上下客的一点 */
  private curb(x: number, z: number, r0: number, r1: number) { const C = this.g.world.city; for (let i = 0; i < 16; i++) { const a = Math.random() * 6.28, r = r0 + Math.random() * (r1 - r0), q = C.nearestRoad(x + Math.cos(a) * r, z + Math.sin(a) * r, 120, (e) => e.kind >= 2 && e.kind <= 6 && !e.raised && e.len > 60); if (!q || !C.inDistrict(q.x, q.z)) continue; const off = q.r.w / 2 - 1.1, X = q.x - q.uz * off, Z = q.z + q.ux * off; if (C.insideBuilding(X, Z, 1)) continue; const l = C.label(X, Z); return { x: X, z: Z, name: q.r.name || l.split(' · ')[0] || '路边' }; } return null; }

  accept(kind: 'food' | 'ride', o: Offer) {
    this.restore({ kind, o, stage:0, left:o.limit, total:o.limit, bumps:0, chatT:14 });
    this.g.audio.good();
    this.g.ui.toast(kind === 'food' ? `接单成功，先去取餐：${o.from}` : `接单成功，去接乘客：${o.from}`, 'good');
    this.g.save();
  }
  /** 只保存订单数据。乘客模型、材质和场景引用不写入 localStorage。 */
  snapshot(): Order | undefined {
    if (!this.active) return;
    const { kind, o, stage, left, total, bumps, chatT } = this.active;
    return { kind, o, stage, left, total, bumps, chatT };
  }
  restore(order: Order) {
    this.active?.rider?.dispose();
    this.offers = [];
    this.active = { ...order, rider:null };
    this.g.setDest(orderTarget(order));
    if (order.kind !== 'ride' || order.stage !== 0) return;
    const { o } = order, city = this.g.world.city;
    const look = randomLook(makeRng(Math.floor(Math.random() * 1e6)));
    const rider = new Human(buildHumanGeometry(look), look.height);
    const q = city.nearestRoad(o.ax, o.az, 30);
    const x = o.ax - (q?.uz ?? 0)*3.1, z = o.az + (q?.ux ?? 0)*3.1;
    rider.group.position.set(x,city.heightAt(x,z,city.ground(x,z)+.4),z);
    rider.group.rotation.y = q ? Math.atan2(q.uz,-q.ux) : 0;
    this.g.world.scene.add(rider.group);
    this.active.rider = rider;
    this.active.waiting = new Bystander(rider);
  }
  cancel(silent = false) { const a = this.active; if (!a) return; a.rider?.dispose(); this.active = null; this.g.ui.job(null); this.g.questTarget(); if (!silent) { add(this.g.s, 'mood', -4); this.g.ui.toast('订单已取消', 'bad'); this.g.save(); } }
  bump(v: number) { const g = this.g, fix = Math.round(v * v * 0.5); if (v > 7 && g.player.driving) { g.s.money = Math.max(0, g.s.money - fix); g.ui.toast(`车辆受损，维修费 ¥${fix}`, 'bad'); } if (g.player.ride === g.car && this.active?.kind === 'ride' && this.active.stage === 1) { this.active.bumps++; g.ui.caption('乘客', pick(['“哎哟！师傅稳一点！”', '“我还不想这么快见到同事……”', '“安全带系好了，没事，没事。”']), 3); } }
  /** 走到取送点时可以做的事 */
  act(): { text: string; run: () => Promise<void> } | null {
    const a = this.active; if (!a) return null; const g = this.g, p = g.player, x = a.stage ? a.o.bx : a.o.ax, z = a.stage ? a.o.bz : a.o.az, d = Math.hypot(p.pos.x - x, p.pos.z - z); if (a.kind === 'food') { if (d > 7 || Math.abs(p.speed) > 6) return null; return a.stage ? { text: '送达', run: () => this.done() } : { text: `取餐  ${a.o.from}`, run: async () => { await g.ui.fade('“您的餐齐了，慢走”', () => { g.pass(3); }, 300); a.stage = 1; g.setDest(orderTarget(a)); g.save(); g.audio.good(); } }; }
    if (!p.driving || p.ride !== g.car || d>11 || p.groundSpeed>1.2) return null;
    if (a.stage) return { text:'乘客下车', run:() => this.done() };
    // 乘客可能被撞离原上车点。等人站稳、回到车辆附近且在同一层才能上车。
    const w = a.waiting?.body;
    if (w && (w.reaction || Math.hypot(p.pos.x-w.x,p.pos.z-w.z)>11 || Math.abs(p.pos.y-w.y)>1.8)) return null;
    return { text:'乘客上车', run:async () => {
      a.rider?.dispose();
      a.rider = null;
      a.waiting = undefined;
      a.stage = 1;
      g.setDest(orderTarget(a));
      g.save();
      g.audio.open();
      g.ui.caption('乘客', `“去${a.o.to}，谢谢。”`, 4);
    } };
  }
  private async done() {
    const g = this.g, a = this.active!, s = g.s, late = a.left < 0; this.active = null; g.ui.job(null);
    if (a.kind === 'food') { const pay = late ? Math.round(a.o.fee * 0.55 * 10) / 10 : a.o.fee, tip = !late && a.left > a.total * 0.3 && Math.random() < 0.45 ? pick([2, 3, 5]) : 0; s.rider.n++; if (!late) s.rider.good++; add(s, 'energy', -2.2); add(s, 'mood', late ? -5 : 2); g.money(pay + tip, late ? '配送费（超时扣款）' : tip ? `配送费，含打赏 ¥${tip}` : '配送费'); if (!late && Math.random() < 0.4) g.ui.caption('顾客', pick(['“辛苦了，路上慢点。”', '“放门口就好，谢谢！”', '“这么快？还是烫的。”', '“下这么大雨还送来，谢谢啊。”'].slice(0, s.day && weatherOf(s.day, s.hour) === 'rain' ? 4 : 3)), 3); }
    else { const star = Math.max(1, 5 - a.bumps * 0.8 - (late ? 1 : 0)), tip = star >= 5 && Math.random() < 0.35 ? pick([5, 8, 10]) : 0; s.driver.rate = Math.round(((s.driver.rate * Math.min(20, s.driver.n) + star) / (Math.min(20, s.driver.n) + 1)) * 100) / 100; s.driver.n++; add(s, 'energy', -3); g.money(Math.round(a.o.fee * (star >= 4 ? 1 : 0.85)) + tip, `车费 · 评分 ${star.toFixed(1)}`); }
    g.questTarget(); g.check(); g.save();
  }
  update(dt: number) {
    const a = this.active;
    if (!a) return;
    const g = this.g;
    a.left -= dt;
    if (a.rider) {
      const p = g.player.pos, h = a.rider, d = Math.hypot(p.x-h.group.position.x,p.z-h.group.position.z);
      h.group.visible = d < 160;
      if (h.group.visible && !a.waiting?.update(dt,g.world,g.traffic,g.player)) {
        h.action = d < 40 ? 'wave' : 'phone';
        h.update(dt,0);
      }
    }
    if (a.kind === 'ride' && a.stage === 1 && g.player.ride === g.car) { a.chatT -= dt; if (a.chatT <= 0) { a.chatT = 26 + Math.random() * 16; g.ui.caption('乘客', pick(CHAT), 6); } }
  }
  hud(distance: string) {
    const a = this.active;
    if (!a) return;
    const m = Math.max(0, Math.ceil(a.left));
    this.g.ui.job({ title: a.kind === 'food' ? (a.stage ? `送往 ${a.o.to}` : `取餐 ${a.o.from}`) : a.stage ? `前往 ${a.o.to}` : `去接乘客 ${a.o.from}`, text: a.left > 0 ? `¥${a.o.fee} · ${distance} · 剩 ${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : `¥${a.o.fee} · ${distance} · 已超时`, k: Math.max(0, a.left / a.total), hot: a.left < a.total * 0.2 });
  }

  // ---------------------------------------------------------------- 租车
  /** 叫车与租车共用。检查车头、车身、车尾，沿路边挑空位，避免交付时压住玩家。 */
  private spot(kind: 'scooter' | 'car') {
    const g = this.g, C = g.world.city, p = g.player.pos, car = kind === 'car';
    const [hl, hw, h] = CAR_SIZE[car ? 'sedan' : 'scooter'];
    const driving = g.player.ride?.kind === 'car' ? g.player.ride : null;
    const usable = (x: number, z: number, yaw: number) => {
      const y = C.heightAt(x,z,C.ground(x,z)+.3);
      for (const step of [0,-1,1]) {
        const q = { x: x + Math.sin(yaw)*step*(hl-hw), z: z + Math.cos(yaw)*step*(hl-hw) };
        if ((q.x-p.x)**2 + (q.z-p.z)**2 < (hw+.68)**2 || C.wet(q.x,q.z)) return false;
        // 正在开的车已从停车碰撞中移除。叫车时也要避开它的车头和车尾。
        if (driving && carReach({ ...q,y },p,driving.yaw,driving.type,driving.damage) < hw+.07) return false;
        if (Math.abs(C.heightAt(q.x,q.z,y)-y) > .55 || C.resolve(q,y,hw+.07,h) ||
            g.world.solids.push(q,y,hw+.07) || g.traffic.push(q,y,hw+.07)) return false;
      }
      return true;
    };
    const road = C.nearestRoad(p.x,p.z,car ? 160 : 26, r => !r.raised &&
      (car ? r.kind >= 2 && r.kind <= 8 : r.kind < 20));
    if (road) {
      const { x,z,ux,uz,r } = road;
      const off = car ? r.w/2 - 1.12 : r.kind < 15 ? r.w/2+.78 : 0;
      const yaw = Math.atan2(ux,uz);
      for (const k of [0,1,-1,2,-2,3,-3,4,-4,5,-5,6,-6]) {
        const step = k*(car ? 4 : 1.65);
        const at = { x:x-uz*off+ux*step, z:z+ux*off+uz*step, yaw };
        if (usable(at.x,at.z,yaw)) return at;
      }
    }
    // 园区里可能找不到可停车的车行道，检查附近空地。
    for (const d of [3.8,6,9,14,21]) for (let i = 0; i < 12; i++) {
      const yaw = g.cam.yaw + Math.PI*i/6, x = p.x + Math.sin(yaw)*d, z = p.z + Math.cos(yaw)*d;
      if (usable(x,z,yaw) && C.ray(p.x,p.y+1,p.z,x,C.ground(x,z)+1,z) === 1) return { x,z,yaw };
    }
    g.ui.toast('附近没有足够的停车空间，去开阔的路边再试试');
    return null;
  }
  deliver(kind: 'scooter' | 'car', fee = 0, at: Parked | null = this.spot(kind)) {
    const g = this.g, old = g[kind];
    if (!at || (old && (g.player.ride === old || g.player.slidingRide === old))) return false;
    if (fee && !g.pay(fee,kind === 'car' ? '代驾挪车' : '挪车费')) return false;
    if (kind==='car' && old?.damage) at = {...at,damage:old.damage};
    old?.dispose();
    g[kind] = g.park(new Ride(kind,kind === 'car' ? 'sedan' : 'scooter',
      kind === 'car' ? g.s.car!.color : 0xf2c230),at);
    g.setDest({ x:at.x, z:at.z, name:kind === 'car' ? '你租的车' : '你的电动车' });
    return true;
  }
  rent(kind: 'scooter' | 'car', buy = false): boolean {
    const g = this.g, s = g.s, at = this.spot(kind);
    if (!at || (g[kind] && (g.player.ride === g[kind] || g.player.slidingRide === g[kind]))) return false;
    if (kind === 'scooter') { if (!g.pay(buy ? 2800 : 35, buy ? '买下一辆电动车' : '电动车日租')) return false; s.scooter = { own: buy || !!s.scooter?.own, until: s.day, at: null }; } else { if (!g.pay(180, '新能源车日租')) return false; s.car = { until: s.day, at: null, color: pick([0xf4f5f6, 0x7ea6c4, 0x2f5147, 0x8f959b]) }; } this.deliver(kind,0,at); g.save(); return true;
  }
  async talkAqiang() {
    const g = this.g, s = g.s; if (!s.flags.aqiang) { await g.ui.talk('阿强', ['新来的？看你盯着我的车半天了。', '跑外卖不难：手机点“接单”，挑顺路的，先取后送，别超时。', '车可以租，三十五一天，手机上点一下就送到路边。中午和晚饭点单价高，下雨更高，但也更滑。'], [{ text: '我试两单' }]); s.flags.aqiang = s.day; s.flags.aqiangN = s.rider.n; if (!s.scooter) { await g.ui.talk('阿强', ['头一天别租了，我这辆备用的先借你骑，今天骑完放路边就行。']); s.scooter = { own: false, until: s.day, at: null }; this.deliver('scooter'); } g.audio.good(); g.ui.toast('Tab 打开手机，在“接单”里挑一单'); g.check(); g.save(); return; }
    await g.ui.talk('阿强', [s.rider.n > 30 ? [`${s.rider.n} 单了？你现在比我还熟路。`] : s.rider.n >= 2 ? ['上手挺快。记住，红灯该停就停，一单几块钱，命就一条。'] : ['先接一单跑起来，跑着跑着路就熟了。']][0]);
  }
  async talkLin() { const g = this.g, s = g.s; if (!s.office) { await g.ui.talk('小林', ['你是来面试的吧？进门左转，面试官人很好，就是爱问边界条件。', '问到不会的就说不会，别硬编，他听得出来。']); return; } await g.ui.talk('小林', [pick(['中午一起去吃猪脚饭？排队的都是骑手，那就对了。', '今天需求评审，记得带上水，会很长。', '我租在桃园，走路二十分钟，便宜的是房租，贵的是鞋。', '周五别发布。周五千万别发布。'])]); add(s, 'mood', 2); }

  // ---------------------------------------------------------------- 上班
  async office() {
    const g = this.g, s = g.s, ui = g.ui;
    if (this.active) { ui.toast('先把手上的单送完'); return; }
    const schedule = officeHours(s);
    if (!schedule.open) { ui.toast(schedule.message); return; }
    if (!s.office) {
      await ui.talk('面试官', ['坐。简历我看过了，不问八股，看三段代码，说说哪里不对。', '一题二十五秒，答错不要紧，说说思路就行。']);
      let ok = 0;
      for (const [i,q] of this.bugs(3).entries()) if (await this.ask(`面试 ${i+1} / 3`,q,25)) ok++;
      g.pass(60);
      if (ok < 1) {
        s.flags.fail = s.day;
        add(s,'mood',-8);
        await ui.talk('面试官',[`今天状态不太好？回去看看，${officeHours(s).hours} 可以再试一次。`]);
        g.save();
        return;
      }
      s.office = {level:ok >= 3 ? 1 : 0, perf:0, days:0, last:0};
      await ui.talk('面试官',[
        ok >= 3 ? '三题全对。直接按初级工程师定级。' : '基础还行，先从实习生做起，转正看表现。',
        `欢迎加入鹏汐。${officeHours(s).hours} 来公司门口打卡就行。`,
      ]);
      g.audio.quest();
      g.check();
      g.save();
      return;
    }
    const o = s.office;
    if (g.player.ride) g.leaveRide(); o.last = s.day; let score = 0; await ui.fade(`${PLACES.office.name} · 上午`, () => g.pass(Math.max(0, (11 - s.hour) * 60)), 400);
    for (const [i, q] of this.bugs(2).entries()) { if (await this.ask(`工单 ${i + 1} / 2 · ${RANK[o.level]}`, q, 22 - o.level * 2)) score++; } await ui.fade('午饭：公司食堂，菜不错，饭要自己盛', () => { g.pass(Math.max(0, (14 - s.hour) * 60)); add(s, 'sat', 48); }, 500);
    const ev = pick([{ w: '产品经理', t: ['有个小需求，客户明天要看。真的很小，就加一个按钮。'], o: [['先问清楚这个按钮按下去会发生什么', 1, 0, '一问才知道，按钮背后是一整套新流程。排到了下周。'], ['行，我来做', 1.4, -9, '按钮确实不大，后面的接口写到了傍晚。'], ['今天排满了', 0, 3, '产品找了隔壁组，隔壁组也说排满了。']] }, { w: '小林', t: ['线上报警了，我一个人看不过来，能搭把手吗？'], o: [['一起看日志', 1.5, 2, '是一个只加不删的缓存。两个人二十分钟就定位了。'], ['先把手上的活干完', 0.3, -2, '小林自己扛到四点，晚上请他喝了杯奶茶。']] }, { w: '主管', t: ['下午的评审你来讲吧，就讲你做的那块。'], o: [['讲', 1.6, -3, '前两分钟有点抖，后来就顺了。有人问了个好问题，你答上来了。'], ['这次先不讲', 0.2, 1, '你坐在第二排，把别人的讲法记了下来。']] }]), r = await ui.talk(ev.w, ev.t, ev.o.map((x) => ({ text: x[0] as string }))), c = ev.o[r]; score += c[1] as number; add(s, 'mood', c[2] as number); await ui.talk('', [c[3] as string]);
    await ui.fade('下午', () => g.pass(Math.max(0, (18.6 - s.hour) * 60)), 350); const late = await ui.talk('', ['六点半。窗外天色暗下来，一半的人还坐着。'], [{ text: '收拾东西，下班' }, { text: '再干两小时', note: `加班费 ¥${Math.round(PAY[o.level] * 0.35)}` }]); let pay = PAY[o.level]; if (late === 1) { await ui.fade('九点。食堂的夜宵是绿豆沙', () => { g.pass(150); add(s, 'sat', 14); }, 400); score += 0.8; pay = Math.round(pay * 1.35); add(s, 'mood', -7); add(s, 'energy', -8); } add(s, 'energy', -14); o.days++; o.perf += score / 2.4; g.money(pay, `${RANK[o.level]}日薪`);
    if (o.level < PERF.length && o.perf >= PERF[o.level]) { o.level++; await ui.talk('主管', ['有个好消息，你的晋升过了。', `从今天起就是${RANK[o.level]}，日薪 ¥${PAY[o.level]}。请大家喝奶茶是传统，不强制。`]); g.audio.quest(); } await g.goTo(g.officeDoor.x + g.officeDoor.nx * 2, g.officeDoor.z + g.officeDoor.nz * 2, Math.atan2(g.officeDoor.nx, g.officeDoor.nz)); g.check(); g.save();
  }
  private seen: Quiz[] = [];
  /** 抽题，最近做过的先不出 */
  private bugs(n: number) { const o = shuffle(BUGS.filter((q) => !this.seen.includes(q))).slice(0, n); this.seen = [...this.seen, ...o].slice(-9); return o; }
  /** 选项打乱后出题 */
  private ask(title: string, q: Quiz, sec: number) { const o = shuffle(q.o.map((t, i) => ({ t, ok: i === q.a }))); return this.g.ui.quiz(title, q.q, o.map((x) => x.t), o.findIndex((x) => x.ok), sec); }
  async volunteer() { const g = this.g, s = g.s; if (s.volunteer.last === s.day) { await g.ui.talk('志愿者小何', ['今天的服务时长已经记上啦，明天还来吗？']); return; } const r = await g.ui.talk('志愿者小何', ['你好！今天游客多，我们在做问路服务，缺一个人手。', '大概两个小时，会记志愿时长，入户积分也认。'], [{ text: '我来帮忙', note: '约 2 小时' }, { text: '下次吧' }]); if (r) return; let ok = 0; for (const [i, q] of shuffle(TOUR).slice(0, 3).entries()) if (await this.ask(`问路 ${i + 1} / 3`, q, 15)) ok++; await g.ui.fade('红马甲在太阳底下有点晃眼', () => { g.pass(120); }, 500); s.volunteer.n++; s.volunteer.last = s.day; add(s, 'mood', 6 + ok * 3); g.audio.good(); await g.ui.talk('志愿者小何', [ok === 3 ? '三个全答对，你比我还熟！' : '辛苦啦，水在那边，自己拿。', `累计 ${s.volunteer.n} 次志愿服务，已经登记。`]); g.check(); g.save(); }
}
