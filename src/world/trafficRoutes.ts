import { type Edge, type Nav } from './nav';
import { type Road, K } from './city';
import { laneCount } from './roadShape';
import { longVehicle } from './trafficTurns';
import { type CarType } from './vehicleSize';
import type { Reversal, Turnarounds } from './turnaround';

export interface Turn {
  e: Edge;
  dir: number;
  dot: number;
  bend: number;
  /** 大于 0 为右转。 */
  cross: number;
  weight: number;
  back?: Reversal;
  outer?: boolean;
  checked?: boolean;
  after?: Turn;
}
type Entry = {e:Edge; dir:number; type:CarType; lane:number};

/** 小型环岛若一直沿用同名道路的直行权重，内圈的车会绕许多圈才找到出口。 */
export function circular(r:Road) {
  const p=r.p;
  return r.oneway && r.len<240 && Math.hypot(p[0]-p[p.length-2],p[1]-p[p.length-1])<1;
}

export function usableRoad(r: Road, type: CarType) {
  if (r.kind===K.service || r.kind>K.tertiaryLink) return false;
  if (type==='scooter') return r.kind!==K.motorway && r.kind!==K.motorwayLink;
  return type!=='bus' || r.kind<=K.tertiary;
}

/** 把选出口和执行转向分开。沿短连接道向前查到可继续行驶的道路，避免把死路留到桥头再处理。 */
export class TrafficRoutes {
  private exits = new Map<number,boolean>();
  private tangent = {x:0,y:0,z:0,ux:0,uz:1};
  constructor(private nav: Nav, private turns: Turnarounds) {}

  private outgoing(from:Edge,dir:number,type:CarType) {
    const node=dir>0 ? from.n1 : from.n0;
    // 在路口内侧取进出切线，正好落在节点上时可能会量到下一段的朝向。
    const h=this.nav.pose(from.r,dir>0 ? from.s1-.01 : from.s0+.01,dir,0,this.tangent);
    const hx=h.ux, hz=h.uz, turns:Turn[]=[];
    for (const id of this.nav.at(node)) {
      const e=this.nav.edges[id], d=e.n0===node ? 1 : -1;
      if (e===from || (d<0 && e.r.oneway)) continue;
      const allowed=usableRoad(e.r,type);
      if (!allowed) {
        // 主路走到尽头时可借连接道驶离，公交不进小区支路。
        const link=type==='bus' && e.r.kind>=K.motorwayLink && e.r.kind<=K.tertiaryLink && e.r.w>=5;
        const access=type==='van' && e.r.kind===K.service && e.r.w>=4.5;
        if (!link && !access) continue;
      }
      const ds=Math.min(4,e.len/2);
      const q=this.nav.pose(e.r,d>0 ? e.s0+ds : e.s1-ds,d,0,this.tangent);
      const dot=q.ux*hx+q.uz*hz, cross=hx*q.uz-hz*q.ux;
      if (dot<(longVehicle(type) ? -.53 : -.75)) continue;
      // 某些三岔路只有一个较急的出口。长车优先直行或走大弯，必要时减速走锐角出口。
      const weight=allowed && (!longVehicle(type) || dot>=-.33) ? (dot>.85 ? 5 : dot>.3 ? 1.6 : 1)*
        (e.r.kind<=4 ? 2 : e.r.kind<=6 ? .8 : e.r.kind===7 ? .15 : 1)*(e.r===from.r ? circular(e.r) ? .12 : 1.6 : 1) : 0;
      let bend=dot;
      if (e.len>ds+1 && dot>.3 && from.r!==e.r) {
        const s=Math.min(12,e.len-.01);
        const t=this.nav.pose(e.r,d>0 ? e.s0+s : e.s1-s,d,0,this.tangent);
        bend=Math.min(dot,t.ux*hx+t.uz*hz);
      }
      turns.push({e,dir:d,dot,bend,cross,weight});
    }
    return turns;
  }

  viable(e:Edge, dir:number, type:CarType): boolean {
    const family=type==='bus' ? 0 : type==='van' ? 1 : type==='scooter' ? 2 : type==='suv' ? 3 : type==='taxi' ? 4 : 5;
    const key=(e.id*2+Number(dir<0))*6+family;
    const old=this.exits.get(key);
    if (old!==undefined) return old;
    // 搜索时再次回到同一有向边，说明可以绕行成环。
    this.exits.set(key,true);
    if (this.outgoing(e,dir,type).some(t=>this.viable(t.e,t.dir,type))) return true;
    // 主路和辅路有时在地图边缘合并后一起截断，末端只有驶入的单行线。
    // 它们可正常驶离，不能把前一段路判成尽头，迫使支路来车在汇入口原地掉头。
    if (e.r.oneway && e.s1-e.s0>=18 &&
        this.nav.at(e.n1).every(id=>{
          const other=this.nav.edges[id];
          return id===e.id || other.r.kind>=K.pedestrian || (other.r.oneway && other.n1===e.n1);
        })) return true;
    if (this.turns.plan(e,dir,type)) return true;
    this.exits.set(key,false);
    return false;
  }

  choices({e,dir,lane,type}: Entry) {
    const turns:Turn[]=[];
    let connector:Turn|undefined, across:Turn|undefined;
    for (const next of this.outgoing(e,dir,type)) {
      if (!this.viable(next.e,next.dir,type)) continue;
      if (!next.weight) {
        if (!connector || next.dot>connector.dot) connector=next;
        continue;
      }
      // 有直行出口时不允许从最左侧横穿几条车道右转，反之亦然。
      if (next.dot<.7 && type!=='scooter' && (next.cross>0 ? lane<laneCount(e.r,dir)-1 : lane>0)) {
        if (!across || next.dot>across.dot) across=next;
        continue;
      }
      turns.push(next);
    }
    if (turns.length) return turns;
    if (across || connector) return [(across ?? connector)!];
    const back=this.turns.plan(e,dir,type,lane) ?? (lane ? this.turns.plan(e,dir,type) : undefined);
    return back ? [{e,dir:-dir,dot:-1,bend:-1,cross:0,weight:0,back}] : [];
  }

  pick(c: Entry): Turn | undefined {
    const turns=this.choices(c);
    if (!turns.length) return;
    let k=Math.random()*turns.reduce((sum,t)=>sum+t.weight,0);
    return turns.find(t=>(k-=t.weight)<=0) ?? turns.at(-1);
  }
}
