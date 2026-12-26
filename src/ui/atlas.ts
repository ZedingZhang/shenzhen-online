import { categories, distanceText, placeIndex, routeLength, type Category, type Destination, type Place } from '../game/places';
import { clamp } from '../util/math';
import { AtlasLayer, type MapView } from './atlasLayer';
import { el, esc } from './dom';
import type { CityMap } from './map';
import { searchList } from './search';

export interface AtlasOptions {
  player: MapView['player'];
  places: Place[];
  dest: Destination | null;
  route: [number, number][];
  order: string;
  credit: string;
  pick: (d: Destination | null) => string | void;
  quest?: () => void;
}

export function createAtlas(map: CityMap, options: AtlasOptions, onClose: () => void) {
  const { player, places, dest, route, order, credit } = options;
  const root = el('div', 'bigmap', `
    <canvas></canvas>
    <section class="side">
      <header><h2>南山区地图</h2><button class="back-quest">导航到任务</button></header>
      <div class="itinerary">
        <button class="fit"><small></small><b></b></button><button class="clear">清除</button>
      </div>
      <input type="text" aria-label="搜索地点" placeholder="搜地名、地铁站、吃饭的地方" maxlength="40">
      <nav aria-label="地点分类"></nav>
      <div class="result-note"></div>
      <div class="results"></div>
    </section>
    <button class="btn close">关闭 M</button>
    <div class="map-tools">
      <button aria-label="放大地图">＋</button><button aria-label="缩小地图">−</button>
      <button class="locate">定位</button>
    </div>
    <div class="map-hint" role="status"></div>
    <span class="credit">${esc(credit)}</span>`);
  const cv = root.querySelector('canvas')!, layer = new AtlasLayer(map, cv, places);
  const side = root.querySelector<HTMLElement>('.side')!, input = root.querySelector('input')!;
  const nav = root.querySelector('nav')!, list = root.querySelector<HTMLElement>('.results')!;
  const note = root.querySelector<HTMLElement>('.result-note')!, hint = root.querySelector<HTMLElement>('.map-hint')!;
  const view: MapView = { cx:player.x, cz:player.z, scale:.36, player, dest, route };
  let raf = 0;
  const paint = () => { raf = 0; layer.draw(view); };
  const draw = () => { raf ||= requestAnimationFrame(paint); };
  const close = () => {
    removeEventListener('resize', draw);
    cancelAnimationFrame(raf);
    onClose();
  };
  const left = () => side.getBoundingClientRect().right;
  const focus = (x: number, z: number, scale: number) => {
    view.scale = scale;
    view.cx = x - (left() - 64) / (2*scale);
    view.cz = z;
    draw();
  };
  const locate = () => focus(player.x, player.z, .7);
  const fit = () => {
    let minX = player.x, maxX = minX, minZ = player.z, maxZ = minZ;
    const include = (x: number, z: number) => {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    };
    if (dest) include(dest.x, dest.z);
    for (const [x,z] of route) include(x,z);
    const scale = Math.min((cv.clientWidth-left()-190)/(maxX-minX || 1), (cv.clientHeight-190)/(maxZ-minZ || 1));
    focus((minX+maxX)/2, (minZ+maxZ)/2, clamp(scale,.025,.85));
  };
  const zoom = (by: number, x = (cv.clientWidth+left()-64)/2, z = cv.clientHeight/2) => {
    const next = clamp(view.scale * by,.025,4);
    view.cx += (x-cv.clientWidth/2)*(1/view.scale-1/next);
    view.cz += (z-cv.clientHeight/2)*(1/view.scale-1/next);
    view.scale = next;
    draw();
  };
  const [plus, minus, center] = root.querySelectorAll<HTMLButtonElement>('.map-tools button');
  plus.onclick = () => zoom(1.5);
  minus.onclick = () => zoom(1/1.5);
  center.onclick = locate;
  root.querySelector<HTMLButtonElement>('.close')!.onclick = close;
  const choose = (d: Destination | null) => {
    if (order) {
      if (d) focus(d.x,d.z,Math.max(view.scale,1.1));
      hint.textContent = '订单导航中，可查看地点，送达或取消后再更改路线';
      return;
    }
    const message = options.pick(d);
    if (message) hint.textContent = message;
    else close();
  };
  const quest = root.querySelector<HTMLButtonElement>('.back-quest')!;
  if (options.quest && !order) quest.onclick = () => { options.quest!(); close(); };
  else quest.remove();
  if (dest) {
    const fitBtn = root.querySelector<HTMLButtonElement>('.fit')!;
    fitBtn.querySelector('small')!.textContent = (order || '导航中') + ' · ' + distanceText(routeLength(player,dest,route)) + ' · 查看全程';
    fitBtn.querySelector('b')!.textContent = dest.name;
    fitBtn.title = dest.name;
    fitBtn.onclick = fit;
    const clear = root.querySelector<HTMLButtonElement>('.clear')!;
    if (order) clear.remove();
    else clear.onclick = () => choose(null);
  } else root.querySelector('.itinerary')!.remove();

  hint.textContent = order ? '订单导航中 · 选择地点可在图上查看' : '点击设为目的地 · 滚轮缩放 · 拖动平移';
  const search = placeIndex(places, player);
  let category: Category = '附近';
  for (const name of categories) {
    const button = el('button', '', name);
    button.onclick = () => {
      input.value = '';
      category = name;
      refresh();
    };
    nav.append(button);
  }
  const refresh = searchList(input, list, () => {
    const text = input.value.trim();
    for (const button of nav.querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(!text && button.textContent === category));
    const matches = search(text,category);
    const shown = matches.slice(0,90);
    note.textContent = (matches.length > shown.length ? '最近 ' : '共 ') + shown.length + ' 处 · 直线距离';
    if (!shown.length) list.append(el('p', '', '没有找到，试试更短的地名或选择上方分类'));
    for (const { place:p, distance } of shown) {
      const name = p.name + (p.detail ? ' ' + p.detail : '');
      const b = el('button', '', `<i>${esc(p.pin ?? p.tag)}</i><span>${esc(name)}</span><small>${distanceText(distance)}</small>`);
      b.title = name;
      b.onclick = () => choose({ x:p.x, z:p.z, name });
      list.append(b);
    }
  });

  let drag: { id:number; x:number; y:number; moved:number } | null = null;
  cv.onpointerdown = e => {
    if (e.button || !e.isPrimary) return;
    input.blur();
    cv.setPointerCapture(e.pointerId);
    drag = { id:e.pointerId, x:e.clientX, y:e.clientY, moved:0 };
  };
  cv.onpointermove = e => {
    if (!drag) {
      cv.style.cursor = layer.hit(e.clientX,e.clientY) ? 'pointer' : 'grab';
      return;
    }
    if (drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dz = e.clientY - drag.y;
    view.cx -= dx/view.scale;
    view.cz -= dz/view.scale;
    drag.moved += Math.abs(dx) + Math.abs(dz);
    drag.x = e.clientX;
    drag.y = e.clientY;
    cv.style.cursor = 'grabbing';
    draw();
  };
  cv.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    const click = drag.moved < 5;
    drag = null;
    if (click) choose(layer.hit(e.clientX,e.clientY) ?? {
      x:view.cx + (e.clientX - cv.clientWidth/2)/view.scale,
      z:view.cz + (e.clientY - cv.clientHeight/2)/view.scale,
      name:'自选目的地',
    });
  };
  cv.onlostpointercapture = () => { drag = null; cv.style.cursor = 'grab'; };
  cv.onwheel = e => { e.preventDefault(); zoom(1.2 ** -Math.sign(e.deltaY), e.clientX, e.clientY); };
  const key = (e: KeyboardEvent) => {
    if (e.code === 'Escape' || e.code === 'KeyM') close();
    if (e.code === 'Slash') { e.preventDefault(); input.focus(); }
  };
  const open = () => {
    addEventListener('resize', draw);
    if (dest) fit();
    else focus(player.x, player.z, .36);
  };
  return { root, open, key };
}
