import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { splitTiles, encodeHeights, mapAssetPath } from '../src/world/mapPacking.ts';

// 原始文件保留供开发、数据再利用和旧版本回退。分区和差分地形只进入生产包。
export function mapAssets() {
  let files, folder;
  return {
    name:'map-assets', apply:'build',
    config() {
      const read = name => readFileSync(new URL('../public/map/' + name, import.meta.url));
      const city = read('city.json'), map = JSON.parse(city), tiles = read('tiles.bin'), heights = read('terrain.bin');
      const width = (map.bounds[2]-map.bounds[0])/map.cell+1;
      // 片头镜头、人才公园与南头古城出生点。覆盖精细画质的 900 米加载半径。
      files = splitTiles(map,tiles.buffer.slice(tiles.byteOffset,tiles.byteOffset+tiles.byteLength),
        [[900,1500],[980,1560],[-1750,-1485]],980);
      files.set('height', encodeHeights(new Int16Array(heights.buffer,heights.byteOffset,heights.byteLength/2),width));
      const hash = createHash('sha256').update(city).update(read('cover.png'));
      for (const [name,bytes] of files) hash.update(name).update(bytes);
      folder = 'areas-' + hash.digest('hex').slice(0,12) + '/';
      return { define:{ 'import.meta.env.MAP_FOLDER':JSON.stringify(folder) } };
    },
    generateBundle() {
      for (const [name,source] of files)
        this.emitFile({ type:'asset', fileName:'map/' + folder + name + '.bin', source });
    },
    transformIndexHtml() {
      const assets = ['city.json', 'cover.png', folder + 'height.bin', folder + 'start.bin'];
      return assets.map(name => ({
        tag:'link', injectTo:'head',
        attrs:{ rel:'preload', href:'./map/' + mapAssetPath(name,folder), as:'fetch', crossorigin:'anonymous' },
      }));
    },
  };
}
