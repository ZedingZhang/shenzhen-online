// 标题界面与捏人。
import type { Game } from './game';
import type { Look } from '../actors/humanoid';
import { WEEK, hhmm, load, newSave, weekday, type Save } from './state';
import { el, esc } from '../ui/ui';
import { damp, dampAngle } from '../util/math';
import { CREDIT } from './screens';

export const DEFAULT_LOOK: Look = { skin: 0xf3cfb3, hair: 0x17130f, hairStyle: 0, top: 'tee', topCol: 0xf4f4f0, topCol2: 0x00756f, bottom: 'pants', botCol: 0x2b3140, shoe: 0xf2f2f0, bag: 0x2a3346, glasses: false, height: 1, slim: 1 };
export async function title(g: Game): Promise<void> {
  for (;;) {
    g.titleCam = { hour: 18.55, a: 1.1 }; g.player.human.group.visible = false; const d = load(), info = d ? `${d.name} · 第 ${d.day} 天 ${WEEK[weekday(d.day)]} ${hhmm(d.hour)}` : null, r = await g.ui.title(info, CREDIT);
    if (r === 'settings') {
      await new Promise<void>(res => g.screens.settings(res));
      continue;
    }
    if (r === 'load' && d) {
      await g.ui.fade('回到深圳', () => g.begin(d,false), undefined, g.settled);
      return;
    }
    if (d && !(await g.ui.confirm('重新来过？', `现有进度（${info}）会在新游戏第一次保存时被覆盖。`, '重新来过', '取消'))) continue;
    const s = await register(g);
    if (!s) continue;
    let intro: Promise<void> = Promise.resolve();
    await g.ui.fade('南头古城站', async () => {
      intro = g.begin(s,true);
      // 开场对白需要在黑场结束后操作。加载失败时让错误交给启动页显示。
      while (!g.running) await Promise.race([intro,g.ui.wait(50)]);
    }, 500, g.settled);
    await intro;
    return;
  }
}
/** 以面板之外的可用区域取景。缩放只影响预览，退出时恢复普通跟随镜头。 */
function preview(g: Game, win: HTMLElement, look: Look) {
  const p = g.player, cam = g.engine.camera, oldFov = cam.fov;
  const stage = el('div','preview'), tools = el('div','preview-tools');
  const front = el('button','','正面'), back = el('button','','背面'), zoom = el('button','','看细节');
  win.classList.add('creator');
  win.onmousedown = null;
  tools.append(el('span','','拖动旋转'), front, back, zoom);
  stage.append(tools);
  win.append(stage);
  const base = .4, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let yaw = base, lastX = 0, half = false, blend = 0;
  let fit = 1;
  const layout = () => {
    const rect = stage.getBoundingClientRect(), room = Math.max(90, rect.height - tools.offsetHeight - 32);
    const w = Math.max(1,win.clientWidth), h = Math.max(1,win.clientHeight);
    fit = Math.max(.08,Math.min(room*.84,rect.width*1.65)/h);
    cam.fov = 36;
    cam.setViewOffset(w,h, w*.5-rect.left-rect.width*.5, h*.5-rect.top-room*.52, w,h);
  };
  front.onclick = () => { yaw = base; };
  back.onclick = () => { yaw = base + Math.PI; };
  zoom.onclick = () => {
    half = !half;
    zoom.textContent = half ? '看全身' : '看细节';
  };
  stage.onpointerdown = e => {
    if (e.target !== stage || e.button !== 0 || !e.isPrimary) return;
    stage.setPointerCapture(e.pointerId);
    lastX = e.clientX;
    stage.classList.add('turning');
  };
  stage.onpointermove = e => {
    if (!stage.hasPointerCapture(e.pointerId)) return;
    yaw += (e.clientX-lastX) * .013;
    lastX = e.clientX;
    p.yaw = yaw;
  };
  stage.onlostpointercapture = () => stage.classList.remove('turning');
  // 在浏览器完成媒体查询和排版后再取景，避免读到上一次窗口大小的面板宽度。
  const observer = new ResizeObserver(layout);
  observer.observe(stage);
  observer.observe(win);
  layout();
  g.preview = dt => {
    blend = reduce ? Number(half) : damp(blend,Number(half),13,dt);
    p.yaw = reduce ? yaw : dampAngle(p.yaw,yaw,16,dt);
    p.sync();
    p.human.update(dt,0);
    const y = p.pos.y, scale = look.height;
    const distance = (1.94 - 1.01*blend)*scale / (2*Math.tan(Math.PI/10)*fit);
    const center = (.96 + .495*blend)*scale;
    cam.position.set(p.pos.x+Math.sin(base)*distance,y+center+.23-.16*blend,p.pos.z+Math.cos(base)*distance);
    cam.lookAt(p.pos.x,y+center,p.pos.z);
  };
  g.preview(0);
  return () => {
    observer.disconnect();
    g.preview = null;
    cam.fov = oldFov;
    cam.clearViewOffset();
  };
}

function register(g: Game) {
  return new Promise<Save | null>((res) => {
    const look = { ...DEFAULT_LOOK };
    let out: Save | null = null;
    g.titleCam = null;
    g.player.place(943.3,1504.4,.4);
    g.player.human.group.visible = true;
    const b = el('div', 'body'), f = el('div', 'make');
    b.append(f);
    const redraw = () => g.setLook(look);
    redraw();
    const row = (n: string, e: HTMLElement) => { f.append(el('span', '', n), e); }, name = el('input'); name.type = 'text'; name.maxLength = 8; name.placeholder = '阿深'; row('名字', name);
    const seg = <T extends string | number>(opts: [T, string][], cur: () => T, set: (v: T) => void) => { const s = el('div', 'seg'); s.style.width = 'fit-content'; for (const [v, t] of opts) { const k = el('button', cur() === v ? 'on' : '', esc(t)); k.onclick = () => { set(v); s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === k)); redraw(); }; s.append(k); } return s; };
    const sw = (cols: number[], cur: () => number, set: (v: number) => void) => { const s = el('div', 'sw'); for (const c of cols) { const k = el('button', cur() === c ? 'on' : ''); k.style.background = '#' + c.toString(16).padStart(6, '0'); k.title = '颜色'; k.onclick = () => { set(c); s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === k)); redraw(); }; s.append(k); } return s; };
    row('身形', seg<number>([[1, '高一点'], [0.92, '小巧']], () => look.slim, (v) => { look.slim = v; look.height = v < 1 ? 0.95 : 1; })); row('发型', seg<number>([[0, '碎发'], [1, '寸头'], [2, '中长'], [3, '马尾'], [4, '丸子头']], () => look.hairStyle, (v) => { look.hairStyle = v as Look['hairStyle']; })); row('发色', sw([0x17130f, 0x3a261a, 0x6b4426, 0x8a3324, 0x47526b], () => look.hair, (v) => { look.hair = v; })); row('肤色', sw([0xf6d8c0, 0xf3cfb3, 0xe2b08c, 0xd49f7a, 0xa8754f], () => look.skin, (v) => { look.skin = v; }));
    row('上衣', seg<Look['top']>([['tee', 'T 恤'], ['hoodie', '卫衣'], ['shirt', '衬衫']], () => look.top, (v) => { look.top = v; })); row('颜色', sw([0xf4f4f0, 0x26282c, 0x00756f, 0x35608f, 0xd9482b, 0xe6b84d], () => look.topCol, (v) => { look.topCol = v; })); row('下装', seg<Look['bottom']>([['pants', '长裤'], ['shorts', '短裤'], ['skirt', '裙子']], () => look.bottom, (v) => { look.bottom = v; })); row('颜色', sw([0x2b3140, 0x1e1f23, 0x4d5c75, 0x8b8577, 0x6a3f35], () => look.botCol, (v) => { look.botCol = v; })); row('眼镜', seg<string>([['0', '不戴'], ['1', '戴']], () => (look.glasses ? '1' : '0'), (v) => { look.glasses = v === '1'; }));
    const foot = el('footer'), go = el('button', 'btn p', '上地铁');
    foot.append(go);
    const close = g.ui.window('你是谁', '带着一个箱子来到南山', b, {
      small: true, footer: foot, onClose: () => { restore(); res(out); },
    });
    const restore = preview(g,b.closest('.veil') as HTMLElement,look);
    name.setAttribute('aria-label', '名字');
    name.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.repeat) return;
      e.preventDefault();
      go.click();
    };
    name.focus({ preventScroll: true });
    go.onclick = () => { out = newSave(name.value.trim() || '阿深', look); close(); };
  });
}
