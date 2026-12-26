import './style.css';
import { Engine } from './engine/renderer';
import { releaseScene } from './engine/gpuResources';
import { Input } from './engine/input';
import { Audio } from './audio/audio';
import { City } from './world/city';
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
  const url = new URL('map/cover.png', document.baseURI).href;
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
        worker.postMessage(url);
      });
      if (data) return data;
    } catch {
      // 无法创建工作线程时转到下方的兼容路径。
    } finally {
      job?.terminate();
    }
  }
  return readCover(url);
}

async function boot() {
  const canvas = document.getElementById('gl') as HTMLCanvasElement, input = new Input(canvas), audio = new Audio(), ui = new UI(input, audio), step = async (label: string, p: number) => { ui.loading(label, p); await ui.wait(0); };
  try {
    const pf = Screens.prefs(), engine = new Engine(canvas,pf.q);
    if (pf.v !== undefined) audio.setVolume(pf.v,pf.m ?? .5);
    if (pf.s) input.sensitivity = pf.s;
    await step('翻开南山区的地图',.05);
    const [{ world, files, sites }, cover] = await Promise.all([
      City.read('map/', p => ui.loading('翻开南山区的地图',.05+p*.22)).then(files => {
        const city = City.from(...files), world = new World(city,engine);
        return { world, files, sites:pickSites(city) };
      }),
      backgroundCover(),
    ]);
    engine.onResize = (w,h) => world.water?.setSize(w,h);
    world.reserve = [
      ...sites.signs.map(q => ({ x:q.d.x, z:q.d.z })),
      ...world.city.pois.filter(p => p.name).map(p => ({ x:p.dx, z:p.dz })),
    ];
    const [,people] = await Promise.all([
      world.build(step, { x:900, z:1500 }, files, cover),
      preparePeople(),
    ]);
    world.onStreamError = err => ui.toast(err.message);
    await step('路上开始有车，街上开始有人', 0.9); const g = new Game(engine, world, input, audio, ui, DEFAULT_LOOK, sites, people, pf.q === undefined);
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
      requestAnimationFrame(loop);
      if (manual || lost || document.hidden) return;
      const interval = (t - last) / 1000;
      last = t;
      g.watchFps(interval);
      g.frame(Math.min(.05, Math.max(.001, interval)));
      input.endFrame();
    };
    g.titleCam = { hour: 18.55, a: 1.1 };
    requestAnimationFrame(loop);
    if (import.meta.env.DEV) { const { installDebug } = await import('./debug'); installDebug(world, g, input, (v) => { manual = v; last = performance.now(); }); } ui.loaded(); addEventListener('beforeunload', () => { if (g.running && !g.jobs.active) g.save(); }); await title(g);
  } catch (e) { console.error(e); ui.fail(`没能打开：${e instanceof Error ? e.message : String(e)}`); }
}
void boot();
