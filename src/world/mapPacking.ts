/** 生产包沿用 tiles.bin 的索引格式。空索引表示这块地表在另一个文件中。 */
type Grid = { nx:number; nz:number; tile:number; bounds:number[] };
export const areaName = (t: number, nx: number) =>
  Math.floor((t % nx)/6) + '-' + Math.floor(t/(nx*6));

/** 路网、底图和原始回退文件也跟随分区版本，避免更新后旧桥面覆盖到新地形上。 */
export function mapAssetPath(path: string, folder?: string) {
  return folder && !path.includes(folder) ? path + '?v=' + folder.slice(0,-1) : path;
}

export function splitTiles(grid: Grid, source: ArrayBuffer, centers: [number,number][], radius: number) {
  const { nx,nz,tile,bounds } = grid, n = nx*nz;
  const index = new Uint32Array(source,0,n+1), data = new Int16Array(source,index.byteLength);
  const groups = new Map<string, number[]>();
  for (let t = 0; t < n; t++) {
    const x = bounds[0] + (t%nx)*tile, z = bounds[1] + Math.floor(t/nx)*tile;
    const start = centers.some(([cx,cz]) =>
      Math.hypot(Math.max(x-cx,0,cx-x-tile), Math.max(z-cz,0,cz-z-tile)) <= radius);
    const key = start ? 'start' : areaName(t,nx);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(t);
  }
  const files = new Map<string, Uint8Array>();
  for (const [key,ids] of groups) {
    const bytes = new ArrayBuffer(index.byteLength + ids.reduce((v,t) => v + 2*(index[t+1]-index[t]),0));
    const offsets = new Uint32Array(bytes,0,n+1), out = new Int16Array(bytes,index.byteLength);
    let p = 0, prev = 0;
    for (const t of ids) {
      offsets.fill(p,prev,t+1);
      out.set(data.subarray(index[t],index[t+1]),p);
      p += index[t+1]-index[t];
      prev = t+1;
    }
    offsets.fill(p,prev);
    files.set(key,new Uint8Array(bytes));
  }
  return files;
}

/** 用相邻高度预测本格。残差按 16 位环绕，高低字节分区使 HTTP 压缩更有效。 */
export function encodeHeights(heights: Int16Array, width: number) {
  const n = heights.length, out = new Uint8Array(4 + n*2);
  new DataView(out.buffer).setUint32(0,width,true);
  for (let i = 0; i < n; i++) {
    const delta = heights[i] - (heights[i-1] ?? 0) - (heights[i-width] ?? 0) + (heights[i-width-1] ?? 0);
    const signed = delta << 16 >> 16, value = (signed << 1) ^ (signed >> 15);
    out[4+i] = value;
    out[4+n+i] = value >> 8;
  }
  return out;
}

export function decodeHeights(bytes: ArrayBuffer) {
  const width = new DataView(bytes).getUint32(0,true), data = new Uint8Array(bytes,4);
  const n = data.length / 2;
  if (!width || !n || n % width !== 0) throw Error('地形尺寸不匹配');
  const heights = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const value = data[i] | data[i+n] << 8, delta = (value >>> 1) ^ -(value & 1);
    heights[i] = delta + (heights[i-1] ?? 0) + (heights[i-width] ?? 0) - (heights[i-width-1] ?? 0);
  }
  return heights.buffer;
}
