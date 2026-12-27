import { Grid, area, bbox, diff, fromC, inter, offsetLines, simplifyRing, toC, toPolys } from './lib.mjs';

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

function bridgeSegments(roads,decks) {
  const spans = new Map();
  for (const [id,a,b] of decks) {
    if (!spans.has(id)) spans.set(id,new Uint8Array(roads[id][6].length/2-1));
    spans.get(id).fill(1,a,b);
  }
  return spans;
}

/** 只修正伸入地面车行道的临街墙体。主线程、建模线程、门口和碰撞共用同一份轮廓。 */
export function clearStreetFronts({ roads, buildings, kinds, decks = [] }) {
  const streets = new Grid(48), bridges = bridgeSegments(roads,decks);
  for (const [id,[kind,,,width,flags,,points]] of roads.entries()) {
    const walk = sidewalkWidth[kinds[kind]], deck = bridges.get(id);
    if (!walk || kinds[kind] === 'living_street' || ((flags & 4) && !deck)) continue;
    const line = toC(unpack(points)), half = width / 20;
    // 同一条路可同时有地面和高架部分，只让紧贴地面的部分参与退界。
    for (let i=0; i<line.length-1;) {
      if (deck?.[i]) { i++; continue; }
      let end = i+1;
      while (end<line.length-1 && end<i+7 && !deck?.[end]) end++;
      const section = line.slice(i,end+1);
      const [x,z,u,v] = bbox([fromC(section)]);
      streets.add([x-half,z-half,u+half,v+half],{ section,half,walk });
      i=end;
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

/** 道路从站房和商业裙楼下穿时，仅挖掉底层通道，保留上层轮廓和两侧落地的墙。
 * 直接写成共用的建筑分块，导航、车辆碰撞、遮雨和渲染不必另设通行白名单。 */
export function openStreetPassages({roads,buildings,kinds,decks},ground) {
  const spans = bridgeSegments(roads,decks), grid = new Grid(48);
  const cars = kinds.indexOf('pedestrian');
  for (const [id,[kind,,,width,,,packed,y]] of roads.entries()) {
    if (kind>=cars) continue;
    // 下穿道路也要保留两侧人行道，避免步行路线贴在通道侧墙内。
    const line = unpack(packed), half = width/20;
    const margin = half+(sidewalkWidth[kinds[kind]] ?? .6)+.25;
    for (let i=0; i+3<line.length; i+=2) {
      const x = line[i], z = line[i+1], u = line[i+2], v = line[i+3], k = i/2;
      const len = Math.hypot(u-x,v-z);
      if (len<.01) continue;
      const deck = spans.get(id)?.[k];
      const a = deck ? y[k]/10 : null, b = deck ? y[k+1]/10 : null;
      grid.add([Math.min(x,u)-margin,Math.min(z,v)-margin,Math.max(x,u)+margin,Math.max(z,v)+margin],
        {x,z,u,v,len,half,a,b,margin});
    }
  }

  let changed = 0;
  const supports = [];
  for (const building of buildings) {
    const [style,height,min,level,seed,name,packed] = building;
    if (style>=8 || building[7]===2) continue;
    const rings = packed.map(unpack), box = bbox([rings[0]]), [x0,z0,x1,z1] = box;
    const base = level/10, top = base+height/10, sections = [];
    let ceiling = -Infinity, footprint;
    for (const seg of grid.get(box)) {
      const {x,z,u,v,a,b,len,half,margin} = seg;
      if (Math.min(x,u)>x1+margin || Math.max(x,u)<x0-margin ||
          Math.min(z,v)>z1+margin || Math.max(z,v)<z0-margin) continue;
      if (a!==null && Math.min(a,b)>=top-.3) continue;
      sections.push(seg);
      // 用整辆车经过的范围判定，狭长的墙角也可能挡住外侧车道。
      // 与运行时相同，只有首环是实体，后续环只扣除内院，不能在楼外再长出一块底座。
      footprint ??= diff([toC(rings[0])],rings.slice(1).map(toC));
      seg.drive ??= offsetLines([toC([x,z,u,v])],Math.max(1,half-.35));
      for (const path of inter(footprint,seg.drive)) {
        const p = fromC(path);
        for (let i=0; i<p.length; i+=2) {
          const px = p[i], pz = p[i+1];
          const t = Math.max(0,Math.min(1,((px-x)*(u-x)+(pz-z)*(v-z))/(len*len)));
          const y = a===null ? ground(px,pz) : a+(b-a)*t;
          if (y<top-.3 && y+3.6>base+min/10) ceiling = Math.max(ceiling,y+5.2);
        }
      }
    }
    if (!Number.isFinite(ceiling)) continue;
    const mh = Math.max(35,Math.ceil((ceiling-base)*10));
    if (min) {
      // 既有架空层只补足坡道所需的净高，保留原有的支撑结构。
      building[1] = Math.max(height,mh+5);
      building[2] = mh;
      changed++;
      continue;
    }
    const carve = compact => {
      const cuts = [];
      for (const seg of sections) {
        const {x,z,u,v,margin,half} = seg, key = compact ? 'narrow' : 'cut';
        seg[key] ??= offsetLines([toC([x,z,u,v])],compact ? half+.85 : margin);
        cuts.push(...seg[key]);
      }
      const cores = [];
      for (const poly of toPolys(diff(footprint,cuts))) {
        const parts = poly.map(p=>pack(simplifyRing(fromC(p),.12)));
        if (Math.abs(area(unpack(parts[0])))<2) continue;
        cores.push(parts.filter((ring,i)=>!i || Math.abs(area(unpack(ring)))>.5));
      }
      return cores;
    };
    // 空间很窄时优先保证车道净空，同时保留支撑站房的墙体。
    let cores = carve(false);
    if (!cores.length) cores = carve(true);
    if (!cores.length) continue;
    // 只侵入车道一小角时，只退让外墙，不把整栋楼拆成上下两层。
    if (cores.length===1 && cores[0].length===1 && rings.length===1) {
      const remaining = Math.abs(area(unpack(cores[0][0])));
      const ratio = remaining/Math.abs(area(rings[0]));
      if (ratio>=.82 || (height<=mh+5 && ratio>=.35)) {
        building[6] = cores[0];
        changed++;
        continue;
      }
    }
    building[1] = Math.max(height,mh+5);
    building[2] = mh;
    // 末位标识底层墙体，不在它们和上层之间再生成屋顶、女儿墙或楼顶设备。
    for (const core of cores) supports.push([style,mh,0,level,seed,name,core,1]);
    changed++;
  }
  buildings.push(...supports);
  return changed;
}
