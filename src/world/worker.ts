// 瓦片工作线程：自己持有一份城市数据，按请求生成几何并把缓冲区转移回主线程。
import { City } from './city';
import { buildTile, deckMesh, massMesh } from './tilegen';

let city: City;
const bufs = (o: unknown, s = new Set<ArrayBuffer>()): Set<ArrayBuffer> => { if (ArrayBuffer.isView(o)) s.add(o.buffer as ArrayBuffer); else if (o && typeof o === 'object') for (const v of Object.values(o)) bufs(v, s); return s; };
const post = (m: Record<string, unknown>) => (self as unknown as Worker).postMessage(m, [...bufs(m)]);

export type Req =
  | { k: 'init'; files: [ArrayBuffer, ArrayBuffer] }
  | { k: 'tile'; t: number; block: Int16Array }
  | { k: 'region'; id: number; x: number; z: number; buildings: number[]; decks: number[] };
self.onmessage = (e: MessageEvent<Req>) => {
  const q = e.data;
  try {
    if (q.k === 'init') {
      // 主线程已下载过地图，工作线程只解码，不重复请求或计算商店门口。
      city = City.from(...q.files, undefined, false);
      post({ k: 'ready' });
    } else if (q.k === 'tile') {
      post({ k: 'tile', o: buildTile(city, q.t, q.block) });
    } else {
      const mass = massMesh(city, q.buildings.map(i => city.buildings[i]), q.x, q.z);
      const decks = q.decks.length ? deckMesh(city, q.decks, q.x, q.z) : null;
      post({ k: 'region', id: q.id, mass, decks });
    }
  } catch (err) {
    post({ k: 'error', m: err instanceof Error ? err.stack : String(err) });
  }
};
