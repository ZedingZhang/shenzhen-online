// 从 Overpass 拉取南山区的 OSM 原始数据，从 AWS 公开地形瓦片拉取高程，缓存到 data/raw/。
// 已存在的文件会跳过；想重新拉取就删掉对应文件。
import { mkdir, writeFile, access, readFile } from 'node:fs/promises';

const OUT = new URL('../data/raw/', import.meta.url);
/** 覆盖范围：南山区陆域，四周多留一圈做远景 [南, 西, 北, 东] */
export const BBOX = [22.462, 113.862, 22.652, 114.022];
const B = BBOX.join(',');
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const UA = { 'User-Agent': 'nanshan-map-build/0.1 (open source game map script)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (f) => access(new URL(f, OUT)).then(() => true, () => false);

const QUERIES = {
  'boundary.json': `[out:json][timeout:180];relation["boundary"="administrative"]["admin_level"="6"]["name"~"南山区"](${B});out geom;`,
  'roads.json': `[out:json][timeout:300];way["highway"](${B});out geom qt;`,
  'landuse.json': `[out:json][timeout:300];(way["natural"](${B});relation["natural"](${B});way["landuse"](${B});relation["landuse"](${B});way["leisure"](${B});relation["leisure"](${B});way["waterway"](${B});relation["waterway"="riverbank"](${B});way["amenity"~"university|school|hospital|parking"](${B});relation["amenity"~"university|school|hospital"](${B});way["place"](${B}););out geom qt;`,
  'rail.json': `[out:json][timeout:180];(way["railway"](${B});node["railway"](${B});node["public_transport"="station"](${B}););out geom qt;`,
  'poi.json': `[out:json][timeout:300];(node["name"]["shop"](${B});node["name"]["amenity"](${B});node["name"]["tourism"](${B});node["name"]["leisure"](${B});node["name"]["place"](${B});node["name"]["natural"="peak"](${B});node["name"]["office"](${B});way["name"]["tourism"](${B});way["name"]["shop"="mall"](${B});way["man_made"](${B}););out center qt;`,
};
// 建筑分成南北多片，避免单次请求过大
const N = 5;
for (let i = 0; i < N; i++) {
  const s = BBOX[0] + ((BBOX[2] - BBOX[0]) * i) / N, n = BBOX[0] + ((BBOX[2] - BBOX[0]) * (i + 1)) / N, b = [s.toFixed(5), BBOX[1], n.toFixed(5), BBOX[3]].join(',');
  QUERIES[`buildings-${i}.json`] = `[out:json][timeout:300];(way["building"](${b});relation["building"](${b});way["building:part"](${b}););out geom qt;`;
}

async function overpass(q) {
  for (let t = 0; t < 9; t++) {
    const url = MIRRORS[t % MIRRORS.length];
    try {
      const r = await fetch(url, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(320000) });
      if (r.ok) { const txt = await r.text(), j = JSON.parse(txt); if (!j.remark) return txt; console.log('  服务器提示：', j.remark); }
      else console.log(`  ${new URL(url).host} 返回 ${r.status}，换一个`);
    } catch (e) { console.log(`  ${new URL(url).host} 失败：${e.message}`); }
    await sleep(4000 + t * 4000);
  }
  throw new Error('所有 Overpass 镜像都失败了');
}

await mkdir(new URL('dem/', OUT), { recursive: true });
for (const [f, q] of Object.entries(QUERIES)) {
  if (await exists(f)) { console.log('已有', f); continue; }
  const txt = await overpass(q); await writeFile(new URL(f, OUT), txt); console.log('完成', f, (txt.length / 1e6).toFixed(1) + 'MB', JSON.parse(txt).elements.length, '个要素'); await sleep(2000);
}

// 高程：Terrarium 编码的 PNG 瓦片，z13 约 17.6 米一个像素
const Z = 13, X = (lon) => Math.floor(((lon + 180) / 360) * 2 ** Z), Y = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z);
for (let x = X(BBOX[1]); x <= X(BBOX[3]); x++) for (let y = Y(BBOX[2]); y <= Y(BBOX[0]); y++) {
  const f = `dem/${Z}-${x}-${y}.png`; if (await exists(f)) continue;
  for (let t = 0; ; t++) try { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`, { headers: UA, signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(String(r.status)); await writeFile(new URL(f, OUT), Buffer.from(await r.arrayBuffer())); console.log('完成', f); break; } catch (e) { if (t > 4) throw e; await sleep(2000); }
}
console.log('全部完成');
void readFile;
