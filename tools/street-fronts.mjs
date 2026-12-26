import { Grid, area, bbox, diff, fromC, inter, offsetLines, simplifyRing, toC } from './lib.mjs';

export const sidewalkWidth = { primary:4.2, secondary:4.2, tertiary:3.2, residential:2.2, unclassified:2.2, living_street:1.4 };

// city.json 里的建筑与道路都是以分米为单位的差分坐标。
function unpack(points) {
  let x = 0, z = 0;
  return points.map((d,i) => (i%2 ? z += d : x += d) / 10);
}

function pack(ring) {
  const a = ring.map(v => Math.round(v * 10));
  return a.map((v,i) => i < 2 ? v : v-a[i-2]);
}

/** 只修正伸入地面车行道的临街墙体。主线程、建模线程、门口和碰撞共用同一份轮廓。 */
export function clearStreetFronts({ roads, buildings, kinds }) {
  const streets = new Grid(48);
  for (const [kind,,,width,flags,,points] of roads) {
    const walk = sidewalkWidth[kinds[kind]];
    if (!walk || kinds[kind] === 'living_street' || (flags & 4)) continue; // 共享街巷和高架不退界
    const line = toC(unpack(points)), half = width / 20;
    for (let i=0; i<line.length-1; i+=7) {
      const section = line.slice(i,i+8);
      const [x,z,u,v] = bbox([fromC(section)]);
      streets.add([x-half,z-half,u+half,v+half],{ section,half,walk });
    }
  }

  let changed = 0;
  for (const [style,,min,,,,rings] of buildings) {
    // 不改架空层、雨棚、特殊造型及带内院的建筑，也不切开楼体。
    if (min || style >= 8 || rings.length !== 1) continue;
    const original = unpack(rings[0]), polygon = [toC(original)], cuts = [];
    for (const s of streets.get(bbox([original]))) {
      s.asphalt ??= offsetLines([s.section],s.half-.1);
      if (!inter(polygon,s.asphalt).length) continue;
      cuts.push(...offsetLines([s.section],s.half+s.walk+.25));
    }
    if (!cuts.length) continue;
    const rest = diff(polygon,cuts);
    if (rest.length !== 1) continue;
    const ring = simplifyRing(fromC(rest[0]),.12);
    // 路网误穿楼群时保留原建筑，交由行人局部绕行。
    if (Math.abs(area(ring)) < Math.max(12,Math.abs(area(original)) * .68)) continue;
    const clipped = pack(ring);
    const points = unpack(clipped);
    const corners = new Set();
    for (let i=0; i<points.length; i+=2) corners.add(points[i]+','+points[i+1]);
    if (corners.size !== points.length/2) continue;
    rings[0] = clipped;
    changed++;
  }
  return changed;
}
