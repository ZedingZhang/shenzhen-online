// 标题界面与捏人。
import type { Game } from './game';
import type { Look } from '../actors/humanoid';
import { WEEK, hhmm, load, newSave, weekday, type Save } from './state';
import { el, esc } from '../ui/ui';
import { CREDIT } from './screens';

export const DEFAULT_LOOK: Look = { skin: 0xf3cfb3, hair: 0x17130f, hairStyle: 0, top: 'tee', topCol: 0xf4f4f0, topCol2: 0x00756f, bottom: 'pants', botCol: 0x2b3140, shoe: 0xf2f2f0, bag: 0x2a3346, glasses: false, height: 1, slim: 1 };
export async function title(g: Game): Promise<void> {
  for (;;) {
    g.titleCam = { hour: 18.55, a: 1.1 }; g.player.human.group.visible = false; const d = load(), info = d ? `${d.name} · 第 ${d.day} 天 ${WEEK[weekday(d.day)]} ${hhmm(d.hour)}` : null, r = await g.ui.title(info, CREDIT);
    if (r === 'settings') { await new Promise<void>((res) => g.screens.settings(res)); continue; } if (r === 'load' && d) { await g.ui.fade('', () => g.begin(d, false)); return; } if (d && !(await g.ui.confirm('重新来过？', `现有进度（${info}）会在新游戏第一次保存时被覆盖。`, '重新来过', '取消'))) continue; const s = await register(g); if (s) { let p: Promise<void> = Promise.resolve(); await g.ui.fade('南头古城站', async () => { p = g.begin(s, true); await g.ui.wait(200); while (!g.running) await g.ui.wait(50); }, 500); await p; return; }
  }
}
function register(g: Game) {
  return new Promise<Save | null>((res) => {
    const look: Look = { ...DEFAULT_LOOK }; let out: Save | null = null; const p = g.player, cam = g.engine.camera, X = 943.3, Z = 1504.4; g.titleCam = null; p.place(X, Z, 0.4); p.human.group.visible = true; g.cam.update = () => {}; cam.fov = 38; cam.updateProjectionMatrix(); const y = p.pos.y, a = 0.4, dx = Math.sin(a), dz = Math.cos(a); cam.position.set(X + dx * 4.3, y + 1.35, Z + dz * 4.3); cam.lookAt(X + dz * -0.75, y + 0.96, Z + dx * 0.75); const b = el('div', 'body'), f = el('div', 'make'); b.append(f); const redraw = () => g.setLook(look); redraw(); const tick = setInterval(() => p.human.update(0.033, 0), 33);
    const row = (n: string, e: HTMLElement) => { f.append(el('span', '', n), e); }, name = el('input'); name.type = 'text'; name.maxLength = 8; name.placeholder = '阿深'; row('名字', name);
    const seg = <T extends string | number>(opts: [T, string][], cur: () => T, set: (v: T) => void) => { const s = el('div', 'seg'); s.style.width = 'fit-content'; for (const [v, t] of opts) { const k = el('button', cur() === v ? 'on' : '', esc(t)); k.onclick = () => { set(v); s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === k)); redraw(); }; s.append(k); } return s; };
    const sw = (cols: number[], cur: () => number, set: (v: number) => void) => { const s = el('div', 'sw'); for (const c of cols) { const k = el('button', cur() === c ? 'on' : ''); k.style.background = '#' + c.toString(16).padStart(6, '0'); k.title = '颜色'; k.onclick = () => { set(c); s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === k)); redraw(); }; s.append(k); } return s; };
    row('身形', seg<number>([[1, '高一点'], [0.92, '小巧']], () => look.slim, (v) => { look.slim = v; look.height = v < 1 ? 0.95 : 1; })); row('发型', seg<number>([[0, '碎发'], [1, '寸头'], [2, '中长'], [3, '马尾'], [4, '丸子头']], () => look.hairStyle, (v) => { look.hairStyle = v as Look['hairStyle']; })); row('发色', sw([0x17130f, 0x3a261a, 0x6b4426, 0x8a3324, 0x47526b], () => look.hair, (v) => { look.hair = v; })); row('肤色', sw([0xf6d8c0, 0xf3cfb3, 0xe2b08c, 0xd49f7a, 0xa8754f], () => look.skin, (v) => { look.skin = v; }));
    row('上衣', seg<Look['top']>([['tee', 'T 恤'], ['hoodie', '卫衣'], ['shirt', '衬衫']], () => look.top, (v) => { look.top = v; })); row('颜色', sw([0xf4f4f0, 0x26282c, 0x00756f, 0x35608f, 0xd9482b, 0xe6b84d], () => look.topCol, (v) => { look.topCol = v; })); row('下装', seg<Look['bottom']>([['pants', '长裤'], ['shorts', '短裤'], ['skirt', '裙子']], () => look.bottom, (v) => { look.bottom = v; })); row('颜色', sw([0x2b3140, 0x1e1f23, 0x4d5c75, 0x8b8577, 0x6a3f35], () => look.botCol, (v) => { look.botCol = v; })); row('眼镜', seg<string>([['0', '不戴'], ['1', '戴']], () => (look.glasses ? '1' : '0'), (v) => { look.glasses = v === '1'; }));
    const foot = el('footer'), go = el('button', 'btn p', '上地铁'); foot.append(go); const close = g.ui.window('你是谁', '带着一个箱子来到南山', b, { small: true, footer: foot, onClose: () => { clearInterval(tick); cam.fov = 58; cam.updateProjectionMatrix(); delete (g.cam as { update?: unknown }).update; res(out); } }), win = b.closest('.veil') as HTMLElement; win.style.placeItems = 'center start'; win.style.paddingLeft = '6vw'; win.style.background = 'linear-gradient(90deg,rgba(14,16,20,.55),transparent 62%)'; win.onmousedown = null; go.onclick = () => { out = newSave(name.value.trim() || '阿深', look); close(); };
  });
}
