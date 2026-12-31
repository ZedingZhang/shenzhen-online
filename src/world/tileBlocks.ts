import { areaName, mapAssetPath } from './mapPacking';
import type { City } from './city';

type Grid = Pick<City,'nx'|'nz'|'tiles'|'tileIdx'>;

export async function readMapFile(path: string, signal?: AbortSignal) {
  const result = await fetch(mapAssetPath(path,import.meta.env.MAP_FOLDER), { signal });
  if (!result.ok) throw Error(`地图文件 ${path} 读取失败（${result.status}）`);
  return result.arrayBuffer();
}

/** 首屏的预加载流可能在读取响应体时中断。仅在网络读取失败时从缓存或网络重取一次。 */
export async function readInitialMapFile(path: string) {
  try {
    return await readMapFile(path);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    try {
      return await readMapFile(path);
    } catch {
      throw Error(`地图文件 ${path} 未能下载，请检查网络再试`);
    }
  }
}

/** 地表只在主线程缓存，单个任务发给 Worker 的是它自己那几 KB。 */
export class TileBlocks {
  private data: (Int16Array | undefined)[] = [];
  private edges = new WeakMap<Uint8Array,number[][]>();
  private pending = new Map<string,Promise<void>>();
  private fallback?: Promise<void>;
  constructor(private grid: Grid, private base = 'map/', private folder = import.meta.env.MAP_FOLDER) {
    this.install(grid.tileIdx,grid.tiles);
  }
  private install(index: Uint32Array, data: Int16Array, area?: string) {
    if (index[0] !== 0 || index[index.length-1] !== data.length) throw Error('街区索引与数据大小不符');
    // 整份文件校验通过才更新缓存，避免失败的请求留下部分可见的索引。
    for (let t = 0; t < index.length-1; t++) {
      const a = index[t], b = index[t+1];
      if (a > b || b > data.length) throw Error('街区索引越界');
      if (area && (area === 'all' || areaName(t,this.grid.nx) === area) && !this.data[t] && a === b)
        throw Error('缺少街区数据');
    }
    for (let t = 0; t < index.length-1; t++) {
      const a = index[t], b = index[t+1];
      if (b > a) this.data[t] = data.subarray(a,b);
    }
  }
  get(t: number) { return this.data[t]; }
  /** 按八米宽的带索引轮廓边。直接读瓦片的 1/80 米定点坐标，卸载栅格时一起释放。 */
  materialMask(t: number, raster: Uint8Array, x: number, z: number) {
    const units=80, band=8*units;
    let rows = this.edges.get(raster);
    if (!rows) {
      const d = this.data[t];
      if (!d) return;
      rows = [];
      let p=2, k=p+d[1];
      for (let i=0; i<d[0]; i++) {
        const c=d[p++], rings=d[p++];
        for (let r=0; r<rings; r++) {
          const end=k+2*d[p++];
          let a=d[end-2], b=d[end-1];
          for (; k<end; k+=2) {
            const u=d[k], v=d[k+1];
            if (b!==v) {
              const last=Math.floor((Math.max(b,v)-1)/band);
              for (let j=Math.floor(Math.min(b,v)/band); j<=last; j++) (rows[j] ??= []).push(c,a,b,u,v);
            }
            a=u; b=v;
          }
        }
      }
      this.edges.set(raster,rows);
    }
    const px=x*units, pz=z*units, row=rows[Math.floor(pz/band)];
    if (!row) return;
    // 不同材质分开计算，同一材质的外环和洞用奇偶规则合并。
    let mask=0;
    for (let i=0; i<row.length; i+=5) {
      const a=row[i+1], b=row[i+2], u=row[i+3], v=row[i+4];
      if ((b>pz)!==(v>pz) && px<a+(u-a)*(pz-b)/(v-b)) mask ^= 1<<row[i];
    }
    return mask;
  }
  private async read(path: string, area: string) {
    const bytes = await readMapFile(this.base + path, AbortSignal.timeout?.(15000));
    const index = new Uint32Array(bytes,0,this.grid.nx*this.grid.nz+1);
    this.install(index,new Int16Array(bytes,index.byteLength),area);
  }
  private request(area: string, t: number) {
    const pending = this.pending.get(area);
    if (pending) return pending;
    const work = this.read(this.folder+area+'.bin',area).catch(() => {
      if (this.data[t]) return;
      // 分区损坏或部署切换时回退到原始文件。多块同时失败只发一次请求。
      return this.fallback ??= this.read('tiles.bin','all').finally(() => { this.fallback = undefined; });
    }).finally(() => { this.pending.delete(area); });
    this.pending.set(area,work);
    return work;
  }
  ensure(tiles: number[]) {
    const requests = new Set<Promise<void>>();
    for (const t of tiles) if (!this.data[t]) requests.add(this.request(areaName(t,this.grid.nx),t));
    if (requests.size) return Promise.all(requests);
  }
}
