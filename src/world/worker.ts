// 瓦片工作线程：自己持有一份城市数据，按请求生成几何并把缓冲区转移回主线程。
import { City } from './city';
import { buildTile, deckMesh, massMesh, type Mesh } from './tilegen';

let city: City;
const bufs = (o: unknown, s = new Set<ArrayBuffer>()): Set<ArrayBuffer> => { if (ArrayBuffer.isView(o)) s.add(o.buffer as ArrayBuffer); else if (o && typeof o === 'object') for (const v of Object.values(o)) bufs(v, s); return s; };
const post = (m: Record<string, unknown>) => (self as unknown as Worker).postMessage(m, [...bufs(m)]);

export type Req = { k: 'init'; base: string } | { k: 'tile'; t: number; density: number } | { k: 'region'; id: number; x0: number; z0: number; size: number };
self.onmessage = async (e: MessageEvent<Req>) => {
  const q = e.data;
  try {
    if (q.k === 'init') { city = await City.load(q.base); post({ k: 'ready' }); } else if (q.k === 'tile') { const o = buildTile(city, q.t, q.density); post({ k: 'tile', o }); }
    else { const In = (x: number, z: number) => x >= q.x0 && z >= q.z0 && x < q.x0 + q.size && z < q.z0 + q.size, mass: Mesh | null = massMesh(city, city.buildings.filter((b) => In(b.cx, b.cz)), q.x0, q.z0), ids = city.decks.map((_, i) => i).filter((i) => { const d = city.decks[i], p = city.roads[d.road].p; return In(p[d.a * 2], p[d.a * 2 + 1]); }); post({ k: 'region', id: q.id, mass, decks: ids.length ? deckMesh(city, ids, q.x0, q.z0) : null }); }
  } catch (err) { post({ k: 'error', m: `${JSON.stringify(q)}: ${err instanceof Error ? err.stack : err}` }); }
};
