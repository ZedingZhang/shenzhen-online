import type { City, Station } from '../world/city';
import type { Nav } from '../world/nav';

type Position = { x: number; z: number };
export type Exit = Position & { ref: string; distance: number };
export interface Trip {
  station: Station;
  exit: Exit;
  lines: number[];
  via: string[];
  stops: number;
  fare: number;
  min: number;
  distance: number;
}

/** 地图按出发点选入口，乘车按最终目的地选出口。站中心只用来画线。 */
export function findExit(station: Station, target: Position, requested = '') {
  let best: Exit | undefined;
  for (const [i, [x, z, ref]] of station.ent.entries()) {
    const name = ref || String.fromCharCode(65 + i);
    if (requested && requested !== name) continue;
    const distance = Math.hypot(x - target.x, z - target.z);
    if (!best || distance < best.distance) best = { x, z, ref:name, distance };
  }
  return best;
}

export function nearestExit(station: Station, target: Position): Exit {
  return findExit(station,target) ?? { x: station.x, z: station.z, ref: '', distance: Math.hypot(station.x - target.x, station.z - target.z) };
}

type Entrance = Position & { name: string; yaw: number; ref: string };

/** 按站口朝向向街边走五米。预计路程与出站传送从同一个落脚点开始。 */
export function arriveAt(door: Position & {yaw:number}) {
  return { x:door.x + Math.sin(door.yaw)*5, z:door.z + Math.cos(door.yaw)*5 };
}

export function recommendTrip(trips: Trip[], origin: Station, dest: Position,
    entrances: Entrance[], nav: Pick<Nav,'route'>) {
  const limit = nearestExit(origin,dest).distance - 100;
  const byName = new Map(trips.map(t => [t.station.name,t]));
  const candidates = [];
  for (const gate of entrances) {
    const trip = byName.get(gate.name);
    if (!trip) continue;
    const distance = Math.hypot(gate.x-dest.x,gate.z-dest.z);
    if (distance >= limit) continue;
    if (distance < .1) return {trip, exit:{x:gate.x,z:gate.z,ref:gate.ref,distance}, walk:5};
    const start = arriveAt(gate);
    const lower = Math.hypot(start.x-dest.x,start.z-dest.z);
    candidates.push({trip,gate,start,lower,distance});
  }
  if (!candidates.length) return;
  candidates.sort((a,b) => a.lower-b.lower);
  const budget = { remaining: 2400 };
  let best: {trip:Trip; exit:Exit; walk?:number} | undefined;
  // 先各试一个相邻站出入口，再细选其余出口。避免多出口大站用完所有搜索次数。
  const stations = new Set<Trip>(), first = [], rest = [];
  for (const entry of candidates) {
    if (stations.size < 3 && !stations.has(entry.trip)) {
      first.push(entry);
      stations.add(entry.trip);
    } else rest.push(entry);
  }
  for (const {trip,gate,start,lower,distance} of first.concat(rest)) {
    if (budget.remaining <= 0) break;
    if (lower >= (best?.walk ?? Infinity)) continue;
    const exit = {x:gate.x,z:gate.z,ref:gate.ref,distance};
    const path = nav.route(start.x,start.z,dest.x,dest.z,'foot',budget);
    if (path.direct) {
      if (!best) best = {trip,exit};
    } else if (path.len < (best?.walk ?? Infinity)) best = {trip,exit,walk:path.len};
  }
  return best;
}

export function metroOpen(hour: number) {
  // 与 HUD 上显示的分钟保持一致。
  const minute = Math.floor(hour * 60 + 1e-6);
  return minute >= 390 && minute <= 1380;
}

function ticket(km: number) {
  if (km <= 4) return 2;
  if (km <= 12) return 2 + Math.ceil((km - 4) / 4);
  if (km <= 24) return 4 + Math.ceil((km - 12) / 6);
  return 6 + Math.ceil((km - 24) / 8);
}

/** 一次求出所有可到达站。状态包含线路编号，同名但不连通的两段线路不能直接穿越。 */
export function metroTrips(city: Pick<City, 'stations' | 'lines'>, from: string, target: Position | null) {
  const stations = new Map(city.stations.map(s => [s.name, s]));
  const here = stations.get(from);
  if (!here) return [];
  // 按十分之一分钟计算时间时，避免换乘顺序造成浮点数误差。
  type Step = { at: Station; line: number; cost: number; prev?: Step };
  const best = new Map<string, Step>(), queue: Step[] = [], reached = new Set([from]);
  const trips: Trip[] = [];
  function offer(at: Station, line: number, cost: number, prev?: Step) {
    const key = line + '|' + at.name;
    if ((best.get(key)?.cost ?? Infinity) <= cost) return;
    const node = { at, line, cost, prev };
    best.set(key, node);
    queue.push(node);
  }
  for (const line of here.lines) offer(here, line, 0);
  while (queue.length) {
    queue.sort((a, b) => b.cost - a.cost);
    const step = queue.pop()!, { at, line, cost } = step;
    if (best.get(line + '|' + at.name) !== step) continue;
    if (!reached.has(at.name)) {
      reached.add(at.name);
      const lines = [line], via: string[] = [];
      let km = 0, stops = 0;
      for (let q = step; q.prev; q = q.prev) {
        if (q.line !== q.prev.line) {
          lines.unshift(q.prev.line);
          via.unshift(q.at.name);
        } else {
          km += Math.hypot(q.at.x - q.prev.at.x, q.at.z - q.prev.at.z) * .00115;
          stops++;
        }
      }
      trips.push({
        station: at, exit: nearestExit(at, target ?? at), lines, via, stops,
        fare: ticket(km), min: Math.round(4 + cost / 10),
        distance: Math.hypot(at.x - here.x, at.z - here.z),
      });
    }
    const stops = city.lines[line].stops, i = stops.indexOf(at.name);
    for (const name of [stops[i - 1], stops[i + 1]]) {
      const next = stations.get(name);
      if (next) offer(next, line, cost + 23, step);
    }
    for (const l of at.lines) if (l !== line) offer(at, l, cost + 45, step);
  }
  return trips.sort((a, b) => a.distance - b.distance);
}

export function stationQuery(text: string) {
  const value = text.normalize('NFKC').replace(/\s+/g, '').replace(/^地铁/, '');
  const suffix = value.match(/([A-Za-z]\d*)口$/);
  const station = suffix ? value.slice(0,-suffix[0].length) : value;
  return { name:station.replace(/(?:地铁)?站$/, ''), ref:suffix?.[1].toUpperCase() ?? '' };
}
