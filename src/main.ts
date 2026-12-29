import './style.css';
import { Engine } from './engine/renderer';
import { releaseScene } from './engine/gpuResources';
import { Input } from './engine/input';
import { Audio } from './audio/audio';
import { City } from './world/city';
import { readInitialMapFile } from './world/tileBlocks';
import { readCover, type Cover } from './world/cover';
import { preparePeople } from './world/peds';
import { World } from './world/world';
import { UI } from './ui/ui';
import { Game } from './game/game';
import { pickSites } from './game/sites';
import { Screens } from './game/screens';
import { DEFAULT_LOOK, title } from './game/start';

/** 与城市数据解码和贴图生成并行。部分浏览器不支持离屏画布时复用主线程解码路径。 */
async function backgroundCover() {
  // Chrome 冷启动时，直接对尚在预加载的 PNG 调用 Response.blob() 可能失败。
  // 先完整读取字节，再把同一份 Blob 交给工作线程或兼容解码路径。
  const source = new Blob([await readInitialMapFile('map/cover.png')], { type:'image/png' });
  if (typeof OffscreenCanvas !== 'undefined') {
    let job: Worker | undefined;
    try {
      job = new Worker(new URL('./world/coverWorker.ts',import.meta.url),{type:'module'});
      const worker = job;
      const data = await new Promise<Cover | null>(resolve => {
        const timer = setTimeout(() => resolve(null),30000);
        const done = (value: Cover | null) => { clearTimeout(timer); resolve(value); };
        worker.onmessage = e => done(e.data);
        worker.onerror = e => { e.preventDefault(); done(null); };
        worker.onmessageerror = () => done(null);
        worker.postMessage(source);
      });
      if (data) return data;
    } catch {
      // 无法创建工作线程时转到下方的兼容路径。
    } finally {
      job?.terminate();
    }
  }
  return readCover(source);
}

async function boot() {
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const input = new Input(canvas), audio = new Audio(), ui = new UI(input, audio);
  const step = async (label: string, p: number) => { ui.loading(label, p); await ui.wait(0); };
  try {
    await step('准备画面', .03);
    const pf = Screens.prefs(), engine = new Engine(canvas,pf.q);
    if (pf.v !== undefined) audio.setVolume(pf.v,pf.m ?? .5);
    if (pf.s) input.sensitivity = pf.s;
    await step('翻开南山区的地图',.05);
    // 店门查询、城市索引和人物建模可与地表解码同时进行。
    const [data,cover,people] = await Promise.all([
      City.read('map/', p => ui.loading('翻开南山区的地图',.05+p*.2)).then(async files => {
        await step('找出街巷和店门',.26);
        const city = City.from(...files), sites = pickSites(city);
        await step('铺开远处的天际线',.28);
        const world = new World(city,engine);
        engine.onResize = (w,h) => world.water?.setSize(w,h);
        return { files,city,world,sites };
      }),
      backgroundCover(),
      preparePeople(),
    ]);
    const { files,city,world,sites } = data;
    const stall = sites.rolls;
    world.clearings.push({ x:stall.x, z:stall.z, r:2.9 });
    world.solids.addShop({ ...stall, y:city.ground(stall.x,stall.z) });
    world.reserve = [
      stall.counter,
      ...sites.signs.map(q => ({ x:q.d.x, z:q.d.z })),
      ...world.city.pois.filter(p => p.name).map(p => ({ x:p.dx, z:p.dz })),
    ];
    await world.build(step, { x:900, z:1500 }, files, cover);
    world.onStreamError = err => ui.toast(err.message);
    await step('路上开始有车，街上开始有人', 0.9); const g = new Game(engine, world, input, audio, ui, DEFAULT_LOOK, sites, people, pf.q === undefined);
    await step('准备城市光影', .93);
    await g.prepareTitle();
    await step('点亮深圳湾', .98);
    g.frame(.001);
    await step('天亮了', 1);
    let last = performance.now(), manual = false, lost = false;
    const reset = () => { last = performance.now(); input.reset(); };
    document.addEventListener('visibilitychange',reset);
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      lost = true;
      reset();
      audio.motor(null);
      ui.loading('画面暂时中断，正在恢复',.3);
      world.water.releaseGraphics();
      world.sky.releaseGraphics();
      engine.releaseGraphics();
      releaseScene(world.scene);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      // Three.js 会重建渲染器，按需生成的环境光、阴影和水面镜像也要刷新。
      world.sky.restoreGraphics(engine.renderer);
      engine.resize();
      reset();
      lost = false;
      ui.loaded();
      if (g.running && !g.busy && !g.shotMode && !ui.busy) g.screens.pause();
    });
    const loop = (t: number) => {
      if (ui.failed) return;
      requestAnimationFrame(loop);
      if (manual || lost || document.hidden) return;
      // 地图全屏不透明且自行按需绘制。其他菜单仍能看到街景，降低刷新率即可。
      if (ui.mapOpen) { last = t; return; }
      if (g.running && ui.busy && !g.busy && t - last < 1000 / 24) return;
      const interval = (t - last) / 1000;
      last = t;
      g.watchFps(interval);
      g.frame(Math.min(.05, Math.max(.001, interval)));
      input.endFrame();
    };
    requestAnimationFrame(loop);
    if (import.meta.env.DEV) {
      const { installDebug } = await import('./debug');
      installDebug(world,g,input,v => { manual = v; last = performance.now(); });
    }
    ui.loaded();
    void g.warm();
    addEventListener('beforeunload', () => { if (g.running && !g.busy) g.save(); });
    await title(g);
  } catch (e) { console.error(e); ui.fail(`没能打开：${e instanceof Error ? e.message : String(e)}`); }
}
void boot();
