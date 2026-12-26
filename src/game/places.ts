import { HOMES, PLACES, ROLLS, SIGHTS } from './data';
import type { Game } from './game';
import { findExit, nearestExit, stationQuery } from './metro';
import type { Station } from '../world/city';

export interface Destination { x: number; z: number; name: string }
export interface Place extends Destination {
  tag: string;
  detail?: string;
  pin?: string;
  station?: Station;
}
export const categories = ['附近', '地铁', '吃饭', '景点', '住处'] as const;
export type Category = typeof categories[number];
const tags: Record<string, string> = {
  food: '饭', fast: '饭', cafe: '饮', bar: '酒', mall: '购', store: '店', library: '书', museum: '馆', cinema: '影',
};

export function mapPlaces(g: Game) {
  const city = g.world.city;
  const places: Place[] = [];
  for (const q of SIGHTS) {
    places.push({ x:q.x, z:q.z, name:q.name, tag:'景', pin:g.s.sights[q.id] ? '✓' : '景' });
  }
  for (const h of HOMES) {
    const d = g.homeDoor.get(h.id)!;
    places.push({ name:h.name, x:d.x, z:d.z, tag:'住', pin:g.s.home === h.id ? '家' : undefined });
  }
  places.push({ name:PLACES.office.name, x:g.officeDoor.x, z:g.officeDoor.z, tag:'班', pin:g.s.office ? '班' : undefined });
  places.push({ name:PLACES.hall.name, x:g.hallDoor.x, z:g.hallDoor.z, tag:'办' });
  for (const n of g.npcs) if (n.on()) places.push({ name:n.name, x:n.x, z:n.z, tag:'人', pin:'人' });
  for (const r of [g.scooter, g.car]) if (r && r !== g.player.ride) {
    const car = r === g.car;
    places.push({ name:car ? '你租的车' : '你的电动车', x:r.pos.x, z:r.pos.z, tag:'车', pin:car ? '车' : '电' });
  }
  if (g.streetCar && g.streetCar !== g.player.ride) {
    const { x,z } = g.streetCar.pos;
    places.push({ name:'上次开的车',x,z,tag:'车',pin:'驾' });
  }
  const stall = g.rolls.counter;
  places.push({ x:stall.x, z:stall.z, name:ROLLS, tag:'饭', pin:'饭' });
  for (const q of city.stations) {
    const e = nearestExit(q, g.player.pos);
    places.push({ name:q.name + '站', x:e.x, z:e.z, tag:'站', station:q, detail:e.ref ? e.ref + ' 口' : '' });
  }
  for (const q of city.places) if (q.kind > 0 && !SIGHTS.some(s => s.name === q.name)) {
    places.push({ name:q.name, x:q.x, z:q.z, tag:q.kind === 1 ? '山' : q.kind === 2 ? '园' : '校' });
  }
  for (const q of city.pois) if (tags[q.kind] && q.name) {
    places.push({ name:q.name, x:q.dx + q.nx, z:q.dz + q.nz, tag:tags[q.kind] });
  }
  return places;
}

const aliases: Record<string, string> = {
  地铁:'站', 地铁站:'站', 车站:'站', 坐地铁:'站', 站:'站',
  饭:'饭', 吃饭:'饭', 餐馆:'饭', 餐厅:'饭', 饭店:'饭', 美食:'饭饮', 咖啡:'饮', 奶茶:'饮', 夜宵:'饭酒',
  景点:'景山园馆', 打卡:'景', 公园:'园', 住处:'住', 租房:'住', 住宿:'住', 睡觉:'住',
  公司:'班', 上班:'班', 办事:'办', 商场:'购', 购物:'购店', 便利店:'店', 电影:'影', 图书馆:'书', 博物馆:'馆',
};
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** 同类按直线距离排序，完全匹配优先。站点的距离量到可进站的入口。 */
export function placeIndex(places: Place[], origin: { x: number; z: number }) {
  const all = places.map(p => ({
    place:p, key:normalize(p.name), distance:Math.hypot(p.x - origin.x, p.z - origin.z),
  })).sort((a, b) => a.distance - b.distance);
  return (text: string, category: Category = '附近') => {
    const query = normalize(text).replace(/^附近的?/, '');
    if (!query) {
      if (category === '附近') return all.filter(r => '站饭饮店酒人车景住办班馆书影'.includes(r.place.tag));
      return all.filter(r => aliases[category].includes(r.place.tag));
    }
    const tags = Object.hasOwn(aliases, query) ? aliases[query] : undefined;
    if (tags) return all.filter(r => tags.includes(r.place.tag) || r.key === query);
    const { name, ref } = stationQuery(query);
    if (ref && name) {
      const match = all.find(r => r.place.station?.name === name);
      if (match?.place.station) {
        const e = findExit(match.place.station,origin,ref);
        if (!e) return [];
        const place = { ...match.place, x:e.x, z:e.z, detail:ref + ' 口' };
        return [{ ...match, place, distance:e.distance }];
      }
    }
    const word = query.replace(/^地铁/, '').replace(/地铁站$/, '站');
    const exact = [], partial = [];
    for (const row of all) {
      if (row.key === word) exact.push(row);
      else if (row.key.includes(word)) partial.push(row);
    }
    return exact.concat(partial);
  };
}

export function routeLength(start: { x:number; z:number }, dest: Destination, route: [number,number][]) {
  let { x, z } = start, length = 0;
  if (!route.length) return Math.hypot(dest.x - x, dest.z - z);
  for (const [nx, nz] of route) {
    length += Math.hypot(nx - x, nz - z);
    x = nx; z = nz;
  }
  return length;
}

export function distanceText(d: number) {
  if (d < 30) return Math.round(d) + ' 米';
  return d < 950 ? Math.round(d / 10) * 10 + ' 米' : (d / 1000).toFixed(1) + ' 公里';
}
