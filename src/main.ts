import './style.css';
import { Engine } from './engine/renderer';
import { Input } from './engine/input';
import { Audio } from './audio/audio';
import { City } from './world/city';
import { World } from './world/world';
import { UI } from './ui/ui';
import { Game } from './game/game';
import { pickSites } from './game/sites';
import { Screens } from './game/screens';
import { DEFAULT_LOOK, title } from './game/start';

async function boot() {
  const canvas = document.getElementById('gl') as HTMLCanvasElement, input = new Input(canvas), audio = new Audio(), ui = new UI(input, audio), step = async (label: string, p: number) => { ui.loading(label, p); await ui.wait(0); };
  try {
    const engine = new Engine(canvas), pf = Screens.prefs(); if (pf.q) engine.setQuality(pf.q); if (pf.v !== undefined) audio.setVolume(pf.v, pf.m ?? 0.5); if (pf.s) input.sensitivity = pf.s; await step('翻开南山区的地图', 0.05); const city = await City.load('map/', (p) => ui.loading('翻开南山区的地图', 0.05 + p * 0.22)), world = new World(city, engine, 'map/'); engine.onResize = (w, h) => world.water?.setSize(w, h); const sites = pickSites(city); world.reserve = [...sites.signs.map((q) => ({ x: q.d.x, z: q.d.z })), ...city.pois.filter((p) => p.name).map((p) => ({ x: p.dx, z: p.dz }))]; await world.build(step, { x: 900, z: 1500 });
    await step('路上开始有车，街上开始有人', 0.9); const g = new Game(engine, world, input, audio, ui, DEFAULT_LOOK, sites); await step('天亮了', 1); let last = performance.now(), manual = false; const loop = (t: number) => { requestAnimationFrame(loop); if (manual) return; const dt = Math.min(0.05, Math.max(0.001, (t - last) / 1000)); last = t; g.watchFps(dt); g.frame(dt); input.endFrame(); }; g.titleCam = { hour: 18.55, a: 1.1 }; requestAnimationFrame(loop);
    if (import.meta.env.DEV) { const { installDebug } = await import('./debug'); installDebug(world, g, input, (v) => { manual = v; last = performance.now(); }); } ui.loaded(); addEventListener('beforeunload', () => { if (g.running && !g.jobs.active) g.save(); }); await title(g);
  } catch (e) { console.error(e); ui.fail(`没能打开：${e instanceof Error ? e.message : String(e)}`); }
}
void boot();
