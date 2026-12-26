// 界面层：HUD、对话、菜单、手机、地图、标题与设置。只负责显示和取回玩家的选择，不改游戏数值。
import type { Input } from '../engine/input';
import type { Audio } from '../audio/audio';
import type { CityMap } from './map';
import { clamp } from '../util/math';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }
export interface Opt { text: string; note?: string; off?: boolean }
export interface HudData { time: string; date: string; next: { text: string; hot: boolean } | null; quest: { title: string; step: string; dist: string } | null; sat: number; energy: number; mood: number; money: number; stamina: number; exhausted: boolean; keys: string }
export interface MapMark { x: number; z: number; icon: string; col: string; label?: string }

export class UI {
  private root = document.getElementById('ui')!; private hudEl: HTMLElement; private q: Record<string, HTMLElement> = {}; private mini: HTMLCanvasElement; private map: CityMap | null = null; private stack: { el: HTMLElement; key: (e: KeyboardEvent) => void }[] = []; private toasts: HTMLElement; private fadeEl: HTMLElement; private gameEl: HTMLElement | null = null; private lastHud = '';
  onModal: (open: boolean) => void = () => {};
  constructor(private input: Input, private audio: Audio) {
    this.hudEl = el('div', 'hud off', `<div class="clock"><b></b><span></span><br><div class="next"></div></div><div class="quest"><h4></h4><p></p><small></small></div>
      <div class="needs"><span>饱食</span><div class="bar"><i data-k="sat"></i></div><em data-n="sat"></em><span>精力</span><div class="bar"><i data-k="energy"></i></div><em data-n="energy"></em><span>心情</span><div class="bar"><i data-k="mood"></i></div><em data-n="mood"></em><div class="cash"></div></div>
      <div class="mini"><canvas width="372" height="372"></canvas><div></div></div><div class="stam bar"><i></i></div><div class="prompt"></div><div class="keys"></div>`);
    for (const k of ['clock b', 'clock span', 'next', 'quest', 'quest h4', 'quest p', 'quest small', 'cash', 'stam', 'stam i', 'prompt', 'keys', 'mini div']) this.q[k] = this.hudEl.querySelector('.' + k)!; this.mini = this.hudEl.querySelector('canvas')!; this.toasts = el('div', 'toasts'); this.fadeEl = el('div', 'fade'); this.root.append(this.hudEl, this.toasts, this.fadeEl);
    addEventListener('keydown', (e) => { const t = this.stack[this.stack.length - 1]; if (!t || e.repeat || (e.target instanceof HTMLInputElement && e.key !== 'Escape' && e.key !== 'Enter')) return; if (['Tab', 'Escape', 'Space', 'Enter'].includes(e.code)) e.preventDefault(); e.stopImmediatePropagation(); t.key(e); }, true);
  }
  setMap(m: CityMap) { this.map = m; }
  get busy() { return this.stack.length > 0; }
  private push(e: HTMLElement, key: (e: KeyboardEvent) => void) { if (!this.stack.length) { this.input.enabled = false; this.input.keys.clear(); this.input.unlock(); this.onModal(true); } this.stack.push({ el: e, key }); this.root.insertBefore(e, this.fadeEl); }
  private pop(e: HTMLElement) { e.remove(); this.stack = this.stack.filter((s) => s.el !== e); if (!this.stack.length) { this.input.enabled = true; this.input.lock(); this.onModal(false); queueMicrotask(() => this.input.flush()); setTimeout(() => this.input.flush(), 0); } }

  // ---------------------------------------------------------------- 加载与转场
  private loadEl: HTMLElement | null = null;
  loading(label: string, p: number) { if (!this.loadEl) { this.loadEl = el('div', 'load', '<div><h1>来深</h1><div class="bar"><i></i></div><p></p></div>'); this.root.append(this.loadEl); } (this.loadEl.querySelector('.bar i') as HTMLElement).style.width = `${Math.round(p * 100)}%`; this.loadEl.querySelector('p')!.textContent = label; }
  loaded() { const e = this.loadEl; if (!e) return; e.classList.add('gone'); setTimeout(() => e.remove(), 700); this.loadEl = null; }
  fail(msg: string) { this.loading(msg, 0); }
  /** 黑场：淡出 → 执行 → 淡入 */
  async fade(text: string, mid: () => void | Promise<void>, hold = 250) { this.fadeEl.textContent = text; this.fadeEl.classList.add('on'); this.input.enabled = false; await this.wait(380); await mid(); await this.wait(hold); this.fadeEl.classList.remove('on'); if (!this.stack.length) this.input.enabled = true; }
  wait(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)); }

  // ---------------------------------------------------------------- HUD
  showHud(on: boolean) { this.hudEl.classList.toggle('off', !on); }
  hud(d: HudData) {
    this.q['stam'].classList.toggle('on', d.stamina < 0.99); this.q['stam'].classList.toggle('out', d.exhausted); this.q['stam i'].style.width = `${d.stamina * 100}%`; const key = JSON.stringify({ ...d, stamina: 0, sat: Math.round(d.sat), energy: Math.round(d.energy), mood: Math.round(d.mood) }); if (key === this.lastHud) return; this.lastHud = key; const q = this.q;
    q['clock b'].textContent = d.time; q['clock span'].textContent = d.date; q['next'].textContent = d.next?.text ?? ''; q['next'].style.display = d.next ? '' : 'none'; q['next'].classList.toggle('hot', !!d.next?.hot); q['quest'].style.display = d.quest ? '' : 'none'; if (d.quest) { q['quest h4'].textContent = d.quest.title; q['quest p'].textContent = d.quest.step; q['quest small'].textContent = d.quest.dist; }
    for (const [k, col] of [['sat', '#e9a45b'], ['energy', '#7fc6e8'], ['mood', '#f0889a']] as const) { const v = d[k], b = this.hudEl.querySelector(`[data-k=${k}]`) as HTMLElement; b.style.width = `${v}%`; b.style.background = v < 20 ? '#ff5a4a' : col; b.classList.toggle('low', v < 20); this.hudEl.querySelector(`[data-n=${k}]`)!.textContent = String(Math.round(v)); }
    q['cash'].textContent = `余额 ¥${d.money.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`; q['keys'].innerHTML = d.keys;
  }
  prompt(key: string | null, text = '') { const p = this.q['prompt']; if (!key) { p.classList.remove('on'); return; } const h = `<kbd>${key}</kbd>${esc(text)}`; if (p.dataset.h !== h) { p.dataset.h = h; p.innerHTML = h; } p.classList.add('on'); }
  toast(msg: string, kind: '' | 'good' | 'bad' = '') { const t = el('div', 'toast ' + kind); t.textContent = msg; this.toasts.append(t); while (this.toasts.children.length > 5) this.toasts.firstChild!.remove(); setTimeout(() => { t.classList.add('gone'); setTimeout(() => t.remove(), 420); }, 3600 + msg.length * 45); }
  banner(big: string, small = '') { this.root.querySelectorAll('.banner').forEach((b) => b.remove()); const b = el('div', 'banner', `<b>${esc(big)}</b><span>${esc(small)}</span>`); this.hudEl.after(b); setTimeout(() => { b.classList.add('gone'); setTimeout(() => b.remove(), 700); }, 2600); }
  gameHud(cells: [string, string][] | null) { if (!cells) { this.gameEl?.remove(); this.gameEl = null; return; } if (!this.gameEl) { this.gameEl = el('div', 'game'); this.root.append(this.gameEl); } const h = cells.map(([a, b]) => `<div>${esc(a)}<b>${esc(b)}</b></div>`).join(''); if (this.gameEl.dataset.h !== h) { this.gameEl.dataset.h = h; this.gameEl.innerHTML = h; } }
  /** 教室里的字幕：不打断操作；传 null 收起 */
  private cap: HTMLElement | null = null; private capT = 0;
  caption(who: string | null, text = '', sec = 4) { clearTimeout(this.capT); this.cap?.remove(); this.cap = null; if (!who) return; const e = (this.cap = this.overlay('caption', `<b>${esc(who)}</b><span>${esc(text)}</span>`)); this.capT = window.setTimeout(() => { e.classList.add('gone'); setTimeout(() => e.remove(), 350); }, sec * 1000); }
  /** 微信消息：一条条冒出来 */
  private note: HTMLElement | null = null;
  message(from: string, texts: string[]) { this.note?.remove(); const e = (this.note = this.overlay('vx', `<header><i>${esc(from[0])}</i><b>${esc(from)}</b><small>微信 · 刚刚</small></header>`)); texts.forEach((t, i) => setTimeout(() => { const p = el('p'); p.textContent = t; e.append(p); if (i) this.audio.click(); }, i * 1100)); setTimeout(() => { e.classList.add('gone'); setTimeout(() => e.remove(), 400); }, 6500 + texts.length * 1400); }
  private speedEl: HTMLElement | null = null; private jobEl: HTMLElement | null = null;
  private prevSpeed: number | null = null;
  speed(v: number | null) {
    if (this.prevSpeed === v) return;
    this.prevSpeed = v;
    this.speedEl ??= this.hudEl.appendChild(el('div', 'speed', '<b></b>公里/时')); this.speedEl.classList.toggle('on', v !== null); if (v !== null) this.speedEl.firstElementChild!.textContent = String(v); }
  /** 进行中的订单 */
  job(j: { title: string; text: string; k: number; hot: boolean } | null) { if (!j) { this.jobEl?.remove(); this.jobEl = null; return; } this.jobEl ??= this.hudEl.appendChild(el('div', 'job', '<b></b><span></span><div class="bar"><i></i></div>')); const e = this.jobEl; e.querySelector('b')!.textContent = j.title; e.querySelector('span')!.textContent = j.text; (e.querySelector('i') as HTMLElement).style.width = `${j.k * 100}%`; e.classList.toggle('hot', j.hot); }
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
    g.translate(S / 2, S / 2); g.rotate(rot); g.scale(k, k); g.translate(-x, -z); const h = b.c.width / b.s / 2; g.drawImage(b.c, b.x - h, b.z - h, h * 2, h * 2); if (route.length > 1) { g.strokeStyle = 'rgba(228,87,46,.92)'; g.lineWidth = 7 / k; g.lineJoin = g.lineCap = 'round'; g.beginPath(); g.moveTo(x, z); for (const p of route) g.lineTo(p[0], p[1]); g.stroke(); } g.restore();
    const c = Math.cos(rot), s = Math.sin(rot), R = S / 2 - 16; for (const m of marks) { const a = m.x - x, d = m.z - z; let px = (a * c - d * s) * k, py = (a * s + d * c) * k; const D = Math.hypot(px, py); if (D > R) { if (!m.label) continue; px *= R / D; py *= R / D; } g.fillStyle = m.col; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(S / 2 + px, S / 2 + py, m.label ? 14 : 11, 0, 7); g.fill(); g.stroke(); if (m.icon) { g.fillStyle = '#fff'; g.font = 'bold 15px "Microsoft YaHei",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(m.icon, S / 2 + px, S / 2 + py + 1); } }
    this.arrow(g, S / 2, S / 2, rot - yaw + Math.PI, 1.3); g.fillStyle = '#23262b'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('北', S / 2 + Math.sin(rot) * (S / 2 - 18), S / 2 - Math.cos(rot) * (S / 2 - 18));
  }
  private arrow(g: CanvasRenderingContext2D, x: number, y: number, a: number, k: number) { g.save(); g.translate(x, y); g.rotate(a); g.scale(k, k); g.fillStyle = '#00756f'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath(); g.stroke(); g.fill(); g.restore(); }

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
  bigmap(px: number, pz: number, yaw: number, marks: MapMark[], places: { name: string; x: number; z: number; tag: string; big?: boolean }[], route: [number, number][], pick: (x: number, z: number, name: string) => void, clear: () => void, credit: string) {
    const M = this.map!, C = M.city, v = el('div', 'bigmap', `<canvas></canvas><div class="side"><h2>南山区地图</h2><p>点地名或地图任意位置设为目的地。滚轮缩放，拖动平移。</p><input type="text" placeholder="搜索地铁站、景点、吃饭的地方" maxlength="20"><div></div></div><button class="btn close">关闭 M</button><span class="credit">${esc(credit)}</span>`), cv = v.querySelector('canvas')!, g = cv.getContext('2d')!, dpr = Math.min(2, devicePixelRatio || 1); let cx = px, cz = pz, k = 0.3, drag: [number, number] | null = null, moved = 0, raf = 0;
    const paint = () => { raf = 0; const W = innerWidth * dpr, H = innerHeight * dpr; if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; } const s = k * dpr; M.draw(g, cx, cz, s, W, H, true); const P = (x: number, z: number): [number, number] => [W / 2 + (x - cx) * s, H / 2 + (z - cz) * s]; g.lineJoin = g.lineCap = 'round';
      g.strokeStyle = '#00756f'; g.lineWidth = 2.5 * dpr; g.setLineDash([12 * dpr, 7 * dpr]); g.beginPath(); for (let i = 0; i < C.border.length; i += 2) { const [a, b] = P(C.border[i], C.border[i + 1]); if (i) g.lineTo(a, b); else g.moveTo(a, b); } g.closePath(); g.globalAlpha = 0.55; g.stroke(); g.globalAlpha = 1; g.setLineDash([]);
      if (route.length > 1) { g.strokeStyle = 'rgba(228,87,46,.92)'; g.lineWidth = 5 * dpr; g.beginPath(); g.moveTo(...P(px, pz)); for (const p of route) g.lineTo(...P(p[0], p[1])); g.stroke(); }
      g.textAlign = 'center'; g.textBaseline = 'middle'; const used: [number, number, number, number][] = [], text = (t: string, a: number, b: number, col: string, px2: number) => { const w = t.length * px2 * 0.56, q: [number, number, number, number] = [a - w, b - px2 * 0.8, a + w, b + px2 * 0.8]; if (a < -80 || b < -30 || a > W + 80 || b > H + 30 || used.some((u) => u[0] < q[2] && u[2] > q[0] && u[1] < q[3] && u[3] > q[1])) return; used.push(q); g.font = `600 ${px2}px "Microsoft YaHei",sans-serif`; g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 4 * dpr; g.strokeText(t, a, b); g.fillStyle = col; g.fillText(t, a, b); };
      for (const q of C.stations) { const [a, b] = P(q.x, q.z); if (a < -40 || b < -40 || a > W + 40 || b > H + 40) continue; g.fillStyle = '#fff'; g.strokeStyle = C.lines[q.lines[0]]?.color ?? '#1c9b58'; g.lineWidth = 2.6 * dpr; g.beginPath(); g.arc(a, b, (q.lines.length > 1 ? 6.5 : 5) * dpr, 0, 7); g.fill(); g.stroke(); }
      for (const p of places) if (p.big) text(p.name, ...P(p.x, p.z), p.tag === '景' ? '#b0471f' : '#2f5d43', 13.5 * dpr); if (k > 0.09) for (const q of C.stations) { const [a, b] = P(q.x, q.z); text(q.name, a, b + 15 * dpr, '#1f4f7a', 12 * dpr); } if (k > 0.16) for (const p of C.places) if (p.kind === 0 || p.kind > 1) text(p.name, ...P(p.x, p.z), '#6a6256', 12 * dpr); if (k > 0.7) for (const p of places) if (!p.big) text(p.name, ...P(p.x, p.z), '#5b5048', 11.5 * dpr);
      for (const m of marks) { const [a, b] = P(m.x, m.z), y = b - (m.label ? 16 * dpr : 0); g.fillStyle = m.col; g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.beginPath(); g.arc(a, y, 11.5 * dpr, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.font = `bold ${12 * dpr}px "Microsoft YaHei",sans-serif`; g.fillText(m.icon, a, y + dpr); } const [a, b] = P(px, pz); this.arrow(g, a, b, Math.PI - yaw, dpr * 1.15); };
    const draw = () => { raf ||= requestAnimationFrame(paint); }, close = () => { removeEventListener('resize', draw); cancelAnimationFrame(raf); this.pop(v); }, list = v.querySelector('.side div')!, inp = v.querySelector('input')!;
    const fill = () => { const t = inp.value.trim(); list.innerHTML = ''; const cl = el('button', '', '<b style="color:var(--acc)">清除目的地</b>'); cl.onclick = () => { clear(); close(); }; if (!t) list.append(cl); const L = (t ? places.filter((p) => p.name.includes(t)) : places.filter((p) => p.big || p.tag === '站')).slice(0, 90); for (const p of L) { const b = el('button', '', `<i>${p.tag}</i>${esc(p.name)}<small>${this.dist(Math.hypot(p.x - px, p.z - pz))}</small>`); b.onclick = () => { pick(p.x, p.z, p.name); close(); }; list.append(b); } if (!L.length) list.append(el('p', '', '没有找到，换个词试试')); }; inp.oninput = fill; fill();
    cv.onmousedown = (e) => { drag = [e.clientX, e.clientY]; moved = 0; }; v.onmousemove = (e) => { if (!drag) return; cx -= (e.clientX - drag[0]) / k; cz -= (e.clientY - drag[1]) / k; moved += Math.abs(e.clientX - drag[0]) + Math.abs(e.clientY - drag[1]); drag = [e.clientX, e.clientY]; draw(); }; cv.onmouseup = (e) => { if (drag && moved < 5) { pick(cx + (e.clientX - innerWidth / 2) / k, cz + (e.clientY - innerHeight / 2) / k, '自选目的地'); close(); } drag = null; };
    cv.onwheel = (e) => { const nk = clamp(k * Math.pow(1.2, -Math.sign(e.deltaY)), 0.035, 4), ox = e.clientX - innerWidth / 2, oy = e.clientY - innerHeight / 2; cx += ox / k - ox / nk; cz += oy / k - oy / nk; k = nk; draw(); }; (v.querySelector('.close') as HTMLElement).onclick = close; addEventListener('resize', draw); this.push(v, (e) => { if (e.code === 'Escape' || (e.code === 'KeyM' && !(e.target instanceof HTMLInputElement))) close(); }); this.audio.open(); paint();
  }
  dist(d: number) { return d < 950 ? `${Math.round(d / 10) * 10} 米` : `${(d / 1000).toFixed(1)} 公里`; }

  // ---------------------------------------------------------------- 标题
  title(hasSave: string | null, credit: string): Promise<'new' | 'load' | 'settings'> { return new Promise((res) => { const t = el('div', 'title', `<div class="in"><h1>来深</h1><p>深圳第三人称模拟 · 第一版 南山区</p></div><div class="foot">${esc(credit)}<br>道路、楼宇与店名来自开放地图；人物、公司、价格与剧情均为虚构；地标外形为示意还原，本作非任何机构官方作品。</div>`), box = t.querySelector('.in')!; const add = (text: string, r: 'new' | 'load' | 'settings', p = false) => { const b = el('button', 'btn' + (p ? ' p' : '')); b.textContent = text; b.onclick = () => { this.audio.start(); this.audio.click(); this.pop(t); res(r); }; box.append(b); }; if (hasSave) add(`继续：${hasSave}`, 'load', true); add(hasSave ? '重新来过' : '来深圳', 'new', !hasSave); add('设置', 'settings'); this.push(t, () => {}); }); }
}
