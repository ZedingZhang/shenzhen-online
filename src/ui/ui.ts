// 界面层：HUD、对话、菜单、手机、地图、标题与设置。只负责显示和取回玩家的选择，不改游戏数值。
import type { Input } from '../engine/input';
import type { Audio } from '../audio/audio';
import { drawArrow, type CityMap } from './map';
import { createAtlas, type AtlasOptions } from './atlas';
import { damageLabel, type Damage } from '../world/damage';
import { distanceText } from '../game/places';

import { el, esc } from './dom';
export { el, esc } from './dom';
export interface Opt { text: string; note?: string; off?: boolean }
export interface HudData { time: string; date: string; next: { text: string; hot: boolean } | null; quest: { title: string; step: string; dist: string } | null; sat: number; energy: number; mood: number; money: number; stamina: number; exhausted: boolean; keys: string }
export interface MapMark { x: number; z: number; icon: string; col: string; label?: string }

export class UI {
  private root = document.getElementById('ui')!; private hudEl: HTMLElement; private q: Record<string, HTMLElement> = {}; private mini: HTMLCanvasElement; private map: CityMap | null = null; private stack: { el: HTMLElement; key: (e: KeyboardEvent) => void }[] = []; private toasts: HTMLElement; private fadeEl: HTMLElement; private gameEl: HTMLElement | null = null; private lastHud?: HudData;
  onModal: (open: boolean) => void = () => {};
  constructor(private input: Input, private audio: Audio) {
    this.hudEl = el('div', 'hud off', `<div class="clock"><b></b><span></span><br><div class="next"></div></div><div class="quest"><h4></h4><p></p><small></small></div>
      <div class="needs"><span>饱食</span><div class="bar"><i data-k="sat"></i></div><em data-n="sat"></em><span>精力</span><div class="bar"><i data-k="energy"></i></div><em data-n="energy"></em><span>心情</span><div class="bar"><i data-k="mood"></i></div><em data-n="mood"></em><div class="cash"></div></div>
      <div class="mini"><canvas width="372" height="372"></canvas><div></div></div><div class="stam bar"><i></i></div><div class="prompt"></div><div class="keys"></div>`);
    for (const k of ['clock b', 'clock span', 'next', 'quest', 'quest h4', 'quest p', 'quest small', 'cash', 'stam', 'stam i', 'prompt', 'keys', 'mini div']) this.q[k] = this.hudEl.querySelector('.' + k)!; this.mini = this.hudEl.querySelector('canvas')!; this.toasts = el('div', 'toasts'); this.fadeEl = el('div', 'fade'); this.root.append(this.hudEl, this.toasts, this.fadeEl);
    addEventListener('keydown', e => {
      const top = this.stack.at(-1);
      if (!top || e.isComposing || e.keyCode === 229) return;
      // 输入法、文本编辑、滑杆和已聚焦按钮保留原生键盘操作。
      if (e.target instanceof HTMLInputElement && !['Escape', 'Tab'].includes(e.code)) return;
      if (e.target instanceof HTMLButtonElement && (e.key === 'Enter' || e.code === 'Space')) {
        if (e.repeat) e.preventDefault();
        return;
      }
      if (['Tab', 'Escape', 'Space', 'Enter'].includes(e.code)) e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      top.key(e);
      if (e.code === 'Tab' && this.stack.at(-1) === top) {
        const items = [...top.el.querySelectorAll<HTMLElement>('button:enabled, input:enabled, a[href]')]
          .filter(item => item.getClientRects().length);
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
        items[next]?.focus();
      }
    }, true);
  }
  setMap(m: CityMap) { this.map = m; }
  get busy() { return this.stack.length > 0; }
  get mapOpen() { return this.stack.at(-1)?.el.classList.contains('bigmap') === true; }
  private resumeTimer = 0;
  private suspend() {
    clearTimeout(this.resumeTimer);
    this.input.enabled = false;
    this.input.reset();
    this.input.unlock();
    this.onModal(true);
  }
  private resume() {
    // 当前事件的 Promise 回调可能马上打开下一句对话或另一个窗口。
    // 等这次切换完成再把鼠标交还给镜头，避免光标锁在上一个按钮上。
    clearTimeout(this.resumeTimer);
    this.resumeTimer = window.setTimeout(() => {
      if (this.busy || this.fadeEl.classList.contains('on')) return;
      this.input.reset();
      this.input.enabled = true;
      this.onModal(false);
      this.input.lock();
    }, 0);
  }
  private push(e: HTMLElement, key: (e: KeyboardEvent) => void) {
    const prev = this.stack.at(-1);
    if (prev) prev.el.inert = true;
    else this.suspend();
    this.stack.push({ el: e, key });
    this.root.insertBefore(e, this.fadeEl);
  }
  private pop(e: HTMLElement) {
    e.remove();
    this.stack = this.stack.filter(s => s.el !== e);
    const top = this.stack.at(-1);
    if (top) top.el.inert = false;
    else this.resume();
  }

  // ---------------------------------------------------------------- 加载与转场
  private loadEl = document.getElementById('boot')!;
  failed = false;
  loading(label: string, p: number) {
    if (this.failed) return;
    const e = this.loadEl, percent = Math.round(p*100) + '%';
    e.classList.remove('gone');
    (e.querySelector('.bar i') as HTMLElement).style.width = percent;
    const status = e.querySelector('p')!;
    if (status.textContent !== label) status.textContent = label;
    e.querySelector('span')!.textContent = percent;
  }
  loaded() { if (!this.failed) this.loadEl.classList.add('gone'); }
  fail(msg: string) {
    if (this.failed) return;
    // 初次读档失败也会结束黑场，取消它排队的鼠标锁定，保留重试按钮的焦点。
    this.suspend();
    this.loading(msg,0);
    this.failed = true;
    this.loadEl.querySelector('span')!.textContent = '';
    const retry = el('button','btn p','重新加载');
    retry.onclick = () => location.reload();
    this.loadEl.querySelector('.arrival')!.append(retry);
    retry.focus();
  }
  /** 黑场：淡出 → 执行 → 淡入。给了 ready 就多等一会儿，直到它返回 true，最多 1.5 秒。 */
  async fade(text: string, mid: () => void | Promise<void>, hold = 250, ready?: () => boolean) {
    this.fadeEl.textContent = text;
    this.fadeEl.classList.add('on');
    this.suspend();
    try {
      await this.wait(380);
      await mid();
      await this.wait(hold);
      for (let i = 0; ready && !ready() && i < 50; i++) await this.wait(30);
    } finally {
      this.fadeEl.classList.remove('on');
      if (!this.busy) this.resume();
    }
  }
  wait(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)); }

  // ---------------------------------------------------------------- HUD
  showHud(on: boolean) { this.hudEl.classList.toggle('off', !on); }
  hud(d: HudData) {
    const q = this.q, last = this.lastHud;
    this.lastHud = d;
    if (last?.stamina !== d.stamina) {
      q['stam'].classList.toggle('on',d.stamina < .99);
      q['stam i'].style.width = `${d.stamina*100}%`;
    }
    if (last?.exhausted !== d.exhausted) q['stam'].classList.toggle('out',d.exhausted);
    if (last?.time !== d.time) q['clock b'].textContent = d.time;
    if (last?.date !== d.date) q['clock span'].textContent = d.date;
    if (!last || last.next?.text !== d.next?.text || last.next?.hot !== d.next?.hot) {
      q['next'].textContent = d.next?.text ?? '';
      q['next'].style.display = d.next ? '' : 'none';
      q['next'].classList.toggle('hot', !!d.next?.hot);
    }
    if (!last || !!last.quest !== !!d.quest) q['quest'].style.display = d.quest ? '' : 'none';
    if (d.quest) {
      if (last?.quest?.title !== d.quest.title) q['quest h4'].textContent = d.quest.title;
      if (last?.quest?.step !== d.quest.step) q['quest p'].textContent = d.quest.step;
      if (last?.quest?.dist !== d.quest.dist) q['quest small'].textContent = d.quest.dist;
    }
    for (const [k,col] of [['sat','#e9a45b'],['energy','#7fc6e8'],['mood','#f0889a']] as const) {
      const v = d[k];
      if (last && Math.round(last[k]) === Math.round(v) && (last[k] < 20) === (v < 20)) continue;
      const b = this.hudEl.querySelector<HTMLElement>(`[data-k=${k}]`)!;
      b.style.width = `${v}%`;
      b.style.background = v < 20 ? '#ff5a4a' : col;
      b.classList.toggle('low', v < 20);
      this.hudEl.querySelector(`[data-n=${k}]`)!.textContent = String(Math.round(v));
    }
    if (last?.money !== d.money) q['cash'].textContent = `余额 ¥${d.money.toLocaleString('zh-CN')}`;
    if (last?.keys !== d.keys) q['keys'].innerHTML = d.keys;
  }
  prompt(key: string | null, text = '') { const p = this.q['prompt']; if (!key) { p.classList.remove('on'); return; } const h = `<kbd>${key}</kbd>${esc(text)}`; if (p.dataset.h !== h) { p.dataset.h = h; p.innerHTML = h; } p.classList.add('on'); }
  toast(msg: string, kind: '' | 'good' | 'bad' = '') { const t = el('div', 'toast ' + kind); t.textContent = msg; this.toasts.append(t); while (this.toasts.children.length > 5) this.toasts.firstChild!.remove(); setTimeout(() => { t.classList.add('gone'); setTimeout(() => t.remove(), 420); }, 3600 + msg.length * 45); }
  banner(big: string, small = '') { this.root.querySelectorAll('.banner').forEach((b) => b.remove()); const b = el('div', 'banner', `<b>${esc(big)}</b><span>${esc(small)}</span>`); this.hudEl.after(b); setTimeout(() => { b.classList.add('gone'); setTimeout(() => b.remove(), 700); }, 2600); }
  gameHud(cells: [string, string][] | null) { if (!cells) { this.gameEl?.remove(); this.gameEl = null; return; } if (!this.gameEl) { this.gameEl = el('div', 'game'); this.root.append(this.gameEl); } const h = cells.map(([a, b]) => `<div>${esc(a)}<b>${esc(b)}</b></div>`).join(''); if (this.gameEl.dataset.h !== h) { this.gameEl.dataset.h = h; this.gameEl.innerHTML = h; } }
  /** 教室里的字幕：不打断操作；传 null 收起 */
  private cap: HTMLElement | null = null; private capT = 0;
  caption(who: string | null, text = '', sec = 4, high = false) { clearTimeout(this.capT); this.cap?.remove(); this.cap = null; if (!who) return; const e = (this.cap = this.overlay(high ? 'caption high' : 'caption', `<b>${esc(who)}</b><span>${esc(text)}</span>`)); this.capT = window.setTimeout(() => { e.classList.add('gone'); setTimeout(() => e.remove(), 350); }, sec * 1000); }
  /** 微信消息：一条条冒出来 */
  private note: HTMLElement | null = null;
  message(from: string, texts: string[]) { this.note?.remove(); const e = (this.note = this.overlay('vx', `<header><i>${esc(from[0])}</i><b>${esc(from)}</b><small>微信 · 刚刚</small></header>`)); texts.forEach((t, i) => setTimeout(() => { const p = el('p'); p.textContent = t; e.append(p); if (i) this.audio.click(); }, i * 1100)); setTimeout(() => { e.classList.add('gone'); setTimeout(() => e.remove(), 400); }, 6500 + texts.length * 1400); }
  private speedEl: HTMLElement | null = null; private jobEl: HTMLElement | null = null;
  private prevSpeed: number | null = null;
  private prevDamage?: Damage;
  private repairable = false;
  speed(v: number | null, damage?: Damage, repairable = false) {
    if (this.prevSpeed===v && this.prevDamage===damage && this.repairable===repairable) return;
    const box = this.speedEl ??= this.hudEl.appendChild(el('div','speed','<b></b>公里/时<div class="damage"></div>'));
    box.classList.toggle('on',v!==null);
    if (v!==null) box.firstElementChild!.textContent = String(v);
    if (this.prevDamage!==damage || this.repairable!==repairable) {
      const line = box.lastElementChild!;
      line.textContent = damage ? damageLabel(damage) : '';
      if (damage && repairable) line.append(el('kbd','','R'),'修车');
      this.prevDamage = damage;
      this.repairable = repairable;
    }
    this.prevSpeed = v;
  }
  /** 进行中的订单 */
  job(j: { title: string; text: string; k: number; hot: boolean } | null) {
    if (!j) { this.jobEl?.remove(); this.jobEl = null; return; }
    const e = this.jobEl ??= this.hudEl.appendChild(el('div','job','<b></b><span></span><div class="bar"><i></i></div>'));
    const title = e.querySelector('b')!, description = e.querySelector('span')!;
    if (title.textContent !== j.title) title.textContent = j.title;
    if (description.textContent !== j.text) description.textContent = j.text;
    e.querySelector('i')!.style.width = `${(j.k*100).toFixed(1)}%`;
    e.classList.toggle('hot',j.hot);
  }
  overlay(cls: string, html: string): HTMLElement { const e = el('div', cls, html); this.root.insertBefore(e, this.fadeEl); return e; }

  private lastMap = {
    x: Infinity, z: Infinity, cam: 0, yaw: 0, marks: null as MapMark[] | null, wide: false,
    route: null as [number,number][] | null, count: 0, firstX: 0, firstZ: 0, label: '',
  };

  /** 朝镜头方向旋转的小地图；开车时视野更大 */
  minimap(x: number, z: number, camYaw: number, yaw: number, marks: MapMark[], route: [number, number][], label: string, wide: boolean) {
    if (!this.map || this.hudEl.classList.contains('off')) return;
    const last = this.lastMap, firstX = route[0]?.[0] ?? 0, firstZ = route[0]?.[1] ?? 0;
    // 路线会原地裁掉走过的节点，所以还需要比较长度和首个坐标。
    if (last.marks === marks && last.wide === wide && last.route === route && last.label === label &&
        last.count === route.length && last.firstX === firstX && last.firstZ === firstZ &&
        Math.abs(last.x-x) < .18 && Math.abs(last.z-z) < .18 &&
        Math.abs(last.cam-camYaw) < .001 && Math.abs(last.yaw-yaw) < .004) return;
    Object.assign(last, { x,z,cam:camYaw,yaw,marks,wide,route,count:route.length,firstX,firstZ,label });
    const cv = this.mini, g = cv.getContext('2d')!, S = cv.width, k = wide ? 0.62 : 1.05, b = this.map.local(x, z); if (this.q['mini div'].textContent !== label) this.q['mini div'].textContent = label; const rot = camYaw - Math.PI; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#eeebe2'; g.fillRect(0, 0, S, S); g.save(); g.beginPath(); g.arc(S / 2, S / 2, S / 2, 0, 7); g.clip();
    g.translate(S / 2, S / 2); g.rotate(rot); g.scale(k, k); g.translate(-x, -z); const h = b.c.width / b.s / 2; g.drawImage(b.c, b.x - h, b.z - h, h * 2, h * 2); if (route.length) { g.strokeStyle = 'rgba(228,87,46,.92)'; g.lineWidth = 7 / k; g.lineJoin = g.lineCap = 'round'; g.beginPath(); g.moveTo(x, z); for (const p of route) g.lineTo(p[0], p[1]); g.stroke(); } g.restore();
    const c = Math.cos(rot), s = Math.sin(rot), R = S / 2 - 16; for (const m of marks) { const a = m.x - x, d = m.z - z; let px = (a * c - d * s) * k, py = (a * s + d * c) * k; const D = Math.hypot(px, py); if (D > R) { if (!m.label) continue; px *= R / D; py *= R / D; } g.fillStyle = m.col; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(S / 2 + px, S / 2 + py, m.label ? 14 : 11, 0, 7); g.fill(); g.stroke(); if (m.icon) { g.fillStyle = '#fff'; g.font = 'bold 15px "Microsoft YaHei",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(m.icon, S / 2 + px, S / 2 + py + 1); } }
    drawArrow(g, S / 2, S / 2, rot - yaw + Math.PI, 1.3); g.fillStyle = '#23262b'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('北', S / 2 + Math.sin(rot) * (S / 2 - 18), S / 2 - Math.cos(rot) * (S / 2 - 18));
  }

  // ---------------------------------------------------------------- 对话
  /** 逐句显示；最后一句可带选项。返回选中的下标（无选项为 0） */
  async talk(who: string, lines: string[], opts: Opt[] = []): Promise<number> { let r = 0; for (let i = 0; i < lines.length; i++) r = await this.line(who, lines[i], i === lines.length - 1 ? opts : []); return r; }
  private line(who: string, text: string, opts: Opt[]): Promise<number> {
    return new Promise((res) => {
      const e = el('div', 'talk', `${who ? `<div class="who">${esc(who)}</div>` : ''}<div class="box"><p></p><div class="opts"></div><span class="go"></span></div>`), p = e.querySelector('p')!, os = e.querySelector('.opts') as HTMLElement, go = e.querySelector('.go')!; let n = 0, done = false; this.audio.open(); os.style.display = 'none';
      const tick = setInterval(() => { n += 2; p.textContent = text.slice(0, n); if (n >= text.length) finish(); }, 28), born = performance.now();
      const finish = () => { clearInterval(tick); if (done) return; done = true; p.textContent = text; if (opts.length) { os.style.display = ''; opts.forEach((o, i) => { const b = el('button', '', `<i>${i + 1}</i><span>${esc(o.text)}</span>${o.note ? `<em>${esc(o.note)}</em>` : ''}`); b.disabled = !!o.off; b.onclick = (ev) => { ev.stopPropagation(); close(i); }; os.append(b); }); } else go.textContent = '空格 / 点击 继续'; };
      const close = (i: number) => { if (opts[i]?.off) return; clearInterval(tick); this.audio.click(); this.pop(e); res(i); }, adv = () => { if (performance.now() - born < 120) return; if (!done) finish(); else if (!opts.length) close(0); }; e.onclick = adv;
      this.push(e, (k) => { const d = Number(k.key); if (done && d >= 1 && d <= opts.length) close(d - 1); else if (['Space', 'Enter', 'KeyE'].includes(k.code)) adv(); else if (k.code === 'Escape' && done && opts.length) close(opts.length - 1); });
    });
  }
  /** 随堂测的一道题：限时、立刻告诉对错 */
  quiz(title: string, q: string, options: string[], right: number, seconds: number): Promise<boolean> {
    return new Promise((res) => {
      const e = el('div', 'talk', `<div class="who">${esc(title)}</div><div class="box"><div class="bar" style="background:#e8e1d3;margin:-4px 0 14px"><i style="width:100%;background:var(--gold);transition:none"></i></div><p${q.includes('\n') ? ' class="code"' : ''}>${esc(q)}</p><div class="opts" style="grid-template-columns:1fr 1fr"></div></div>`), os = e.querySelector('.opts')!, bar = e.querySelector('.bar i') as HTMLElement, t0 = performance.now(); let over = false;
      const btn = options.map((o, i) => { const b = el('button', '', `<i>${i + 1}</i><span>${esc(o)}</span>`); b.onclick = () => choose(i); os.append(b); return b; });
      const tm = setInterval(() => { const k = 1 - (performance.now() - t0) / 1000 / seconds; bar.style.width = `${Math.max(0, k * 100)}%`; if (k <= 0) choose(-1); }, 60);
      const choose = (i: number) => { if (over) return; over = true; clearInterval(tm); btn[right].classList.add('right'); if (i !== right && i >= 0) btn[i].classList.add('wrong'); if (i === right) this.audio.good(); else this.audio.bad(); setTimeout(() => { this.pop(e); res(i === right); }, i === right ? 750 : 1500); };
      this.push(e, (k) => { const d = Number(k.key); if (d >= 1 && d <= options.length) choose(d - 1); });
    });
  }

  // ---------------------------------------------------------------- 窗口
  /** 通用窗口，返回关闭函数；esc 触发 onClose */
  window(title: string, sub: string, body: HTMLElement, o: { small?: boolean; footer?: HTMLElement; keys?: string[]; closable?: boolean; onClose?: () => void } = {}): () => void {
    const v = el('div', 'veil'), w = el('div', 'win' + (o.small ? ' s' : ''), `<header><h2>${esc(title)}</h2><small>${esc(sub)}</small>${o.closable === false ? '' : '<button class="x">关闭 Esc</button>'}</header>`), can = o.closable !== false; w.append(body); if (o.footer) w.append(o.footer); v.append(w); let open = true; const close = () => { if (!open) return; open = false; this.pop(v); o.onClose?.(); }; if (can) (w.querySelector('.x') as HTMLElement).onclick = close; v.onmousedown = (e) => { if (e.target === v && can) close(); };
    this.audio.open(); this.push(v, (k) => { if (can && (k.code === 'Escape' || o.keys?.includes(k.code))) close(); }); return close;
  }
  /** 选一项（点菜、购物）；取消返回 -1 */
  menu(title: string, sub: string, items: { name: string; note: string; right: string; off?: boolean }[]): Promise<number> {
    return new Promise((res) => { let r = -1; const b = el('div', 'body'), m = el('div', 'menu'); b.append(m); const close = this.window(title, sub, b, { small: true, onClose: () => res(r) }); items.forEach((it, i) => { const k = el('button', '', `<span>${esc(it.name)}</span><small>${esc(it.note)}</small><em>${esc(it.right)}</em>`); k.disabled = !!it.off; k.onclick = () => { this.audio.click(); r = i; close(); }; m.append(k); }); });
  }
  confirm(title: string, text: string, yes = '确定', no = '取消'): Promise<boolean> { return new Promise((res) => { let r = false; const b = el('div', 'body'); b.textContent = text; const f = el('footer'), n = el('button', 'btn'), y = el('button', 'btn p'); n.textContent = no; y.textContent = yes; f.append(n, y); const close = this.window(title, '', b, { small: true, footer: f, onClose: () => res(r) }); n.onclick = close; y.onclick = () => { r = true; close(); }; }); }

  /** 手机：左侧标签，右侧内容由回调生成 */
  phone(tabs: { id: string; name: string; render: (s: HTMLElement, refresh: () => void) => void }[], start: string, sub: string, onClose: () => void) {
    const b = el('div', 'phone'), nav = el('nav'), sec = el('section'); b.append(nav, sec); let cur = start; const show = () => { nav.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.id === cur)); sec.innerHTML = ''; tabs.find((t) => t.id === cur)!.render(sec, show); };
    for (const t of tabs) { const k = el('button'); k.dataset.id = t.id; k.textContent = t.name; k.onclick = () => { cur = t.id; this.audio.click(); show(); }; nav.append(k); } show(); return this.window('手机', sub, b, { keys: ['Tab'], onClose });
  }

  // ---------------------------------------------------------------- 大地图
  bigmap(data: AtlasOptions) {
    const atlas = createAtlas(this.map!, data, () => this.pop(atlas.root));
    this.push(atlas.root, atlas.key);
    this.audio.open();
    atlas.open();
  }
  dist(d: number) { return distanceText(d); }

  // ---------------------------------------------------------------- 标题
  title(hasSave: string | null, credit: string): Promise<'new' | 'load' | 'settings'> { return new Promise((res) => { const t = el('div', 'title', `<div class="in"><h1>来深</h1><p>深圳第三人称模拟 · 第一版 南山区</p></div><div class="foot">${esc(credit)}<br>道路、楼宇与店名来自开放地图；人物、公司、价格与剧情均为虚构；地标外形为示意还原，本作非任何机构官方作品。</div>`), box = t.querySelector('.in')!; const add = (text: string, r: 'new' | 'load' | 'settings', p = false) => { const b = el('button', 'btn' + (p ? ' p' : '')); b.textContent = text; b.onclick = () => { this.audio.start(); this.audio.click(); this.pop(t); res(r); }; box.append(b); }; if (hasSave) add(`继续：${hasSave}`, 'load', true); add(hasSave ? '重新来过' : '来深圳', 'new', !hasSave); add('设置', 'settings'); this.push(t, e => { if (e.key === 'Enter') box.querySelector('button')?.click(); }); }); }
}
