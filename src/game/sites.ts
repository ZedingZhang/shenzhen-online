// 住处、公司、办事大厅各自挑一栋有门、门口走得通的楼。
import { Style, type City } from '../world/city';
import { HOMES, PLACES } from './data';
export interface Door { x: number; z: number; nx: number; nz: number }
export interface Stall {
  x:number; z:number; yaw:number; halfWidth:number; halfDepth:number; counter: Door;
}
/** 临街肠粉档紧邻青旅东南角，正面向南头文化街，站位在柜台前 1.25 米。 */
export function riceRollSite(d: Door): Stall {
  const { nx,nz } = d, yaw = Math.atan2(nx,nz), halfWidth = 2.12, halfDepth = 1.3;
  const x = d.x + nz*7.9 - nx*2, z = d.z - nx*7.9 - nz*2;
  const counter = { x:x + nx*(halfDepth+1.25), z:z + nz*(halfDepth+1.25), nx,nz };
  return { x,z,yaw,halfWidth,halfDepth,counter };
}
export interface Sites { rolls: Stall; homes: Map<string, Door>; office: Door; hall: Door; signs: { d: Door; text: string; bg: string }[] }
export function pickSites(C: City): Sites {
  const door = (x: number, z: number, village = false): Door => {
    if (village) { const b = C.buildingsIn(x - 160, z - 160, x + 160, z + 160).filter((q) => q.style === Style.Village && q.min < 1 && q.area > 50).sort((a, q) => Math.hypot(a.cx - x, a.cz - z) - Math.hypot(q.cx - x, q.cz - z)).find((q) => { const e = C.doorOf(q.cx, q.cz); return e && !C.insideBuilding(e.dx + e.nx * 2, e.dz + e.nz * 2, 0.5) && C.nearestRoad(e.dx + e.nx * 3, e.dz + e.nz * 3, 14); }); if (b) { x = b.cx; z = b.cz; } }
    const d = C.doorOf(x, z); return d ? { x: d.dx + d.nx * 0.9, z: d.dz + d.nz * 0.9, nx: d.nx, nz: d.nz } : { x, z, nx: 0, nz: 1 };
  };
  const homes = new Map(HOMES.map((h) => [h.id, door(...h.at, h.village)])), office = door(...PLACES.office.at), hall = door(...PLACES.hall.at), S = (d: Door, text: string, bg: string) => ({ d, text, bg });
  return { rolls:riceRollSite(homes.get('hostel')!), homes, office, hall, signs: [S(homes.get('hostel')!, '南头青年旅舍', '#a4482c'), S(homes.get('village')!, '吉屋出租', '#a02c2c'), S(homes.get('flat')!, '桃园公寓', '#3c5a4a'), S(homes.get('bay')!, '湾畔公寓', '#22303a'), S(office, PLACES.office.name, '#00756f'), S(hall, PLACES.hall.name, '#8c2f28')] };
}
