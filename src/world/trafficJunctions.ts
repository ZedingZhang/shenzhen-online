// 短连接道把同一个路口分成多个节点。前车还在穿过路口时，交叉方向的车辆留在路口外。
import { K } from './city';
import type { Edge, Nav } from './nav';
import type { Car } from './traffic';
import { TRAFFIC_SIZE } from './vehicleSize';

interface Gate { x:number; z:number; margin:number; setback:number }
interface Junction { gates: Map<number,Gate> }
interface Passage { zone:Junction; from:Edge; ux:number; uz:number; time:number; turn:boolean; entered:boolean }

export class TrafficJunctions {
  private zones=new Map<number,Junction | null>();
  private queue=new Map<Car,{zone:Junction; seen:number; ready:boolean; pending?:Edge}>();
  private active=new Map<Car,Passage>();
  constructor(private nav:Nav) {}
  clear() { this.active.clear(); this.queue.clear(); }

  private roads(node:number) {
    return this.nav.at(node).map(id=>this.nav.edges[id]).filter(e=>e.r.kind<=K.tertiaryLink && e.r.kind!==K.service);
  }

  // 短尽头的回程车列可能一直排到掉头点，对向来车不能再占用唯一出口。
  private ends=new Map<number,boolean>();
  narrowEnd(e:Edge,dir:number) {
    if (e.r.oneway || e.r.w>8.5 || e.len>45) return false;
    const n=dir>0 ? e.n1 : e.n0;
    if (!this.ends.has(n)) this.ends.set(n,this.roads(n).length===1);
    return this.ends.get(n)!;
  }

  private at(node:number) {
    if (this.zones.has(node)) return this.zones.get(node);
    const arms=this.roads(node);
    if (arms.length<3 || arms.filter(e=>!e.r.oneway || e.n1===node).length<2) {
      this.zones.set(node,null);
      return;
    }
    const zone:Junction={gates:new Map()};
    const add=(n:number,edges:Edge[])=>{
      const e=edges[0];
      const p=this.nav.pose(e.r,n===e.n0 ? e.s0 : e.s1,1,0,{x:0,y:0,z:0,ux:0,uz:0});
      const margin=Math.min(9,Math.max(...edges.map(e=>e.r.w/2))+.65);
      // 斜交的两条单向主路，最外侧车道会在节点之前相交。路缘交点沿来向的
      // 距离为 (对方半宽 + 本路半宽 × cos θ) / sin θ。
      let setback=margin;
      const incoming=edges.filter(e=>e.n1===n && e.r.oneway && e.r.lanes>=2 && e.r.kind<=K.tertiary);
      if (incoming.length>1) {
        const ends=incoming.map(e=>this.nav.pose(e.r,e.s1-.01,1,0,{x:0,y:0,z:0,ux:0,uz:0}));
        for (let i=0;i<ends.length;i++) for (let j=0;j<i;j++) {
          const a=ends[i], b=ends[j], dot=a.ux*b.ux+a.uz*b.uz;
          if (dot<.25 || dot>.86) continue;
          const w=Math.max(incoming[i].r.w,incoming[j].r.w)/2;
          setback=Math.max(setback,Math.min(13,w*(1+dot)/Math.sqrt(1-dot*dot)+.65));
        }
      }
      zone.gates.set(n,{x:p.x,z:p.z,margin,setback});
      this.zones.set(n,zone);
    };
    add(node,arms);
    for (const n of zone.gates.keys()) {
      for (const e of this.roads(n)) {
        const other=e.n0===n ? e.n1 : e.n0;
        if (e.len>23 || this.zones.has(other) || zone.gates.size>=10) continue;
        const exits=this.roads(other);
        if (exits.length>=3) add(other,exits);
      }
    }
    return zone;
  }

  begin(clock:number) {
    for (const [c,request] of this.queue) if (!c.on || clock-request.seen>.18) this.queue.delete(c);
    for (const [c,pass] of this.active) {
      if (!c.on || c.fallen || clock-pass.time>16) {
        this.active.delete(c);
        continue;
      }
      if (pass.from!==c.e) pass.entered=true;
      if (pass.zone.gates.has(c.e.n0) && pass.zone.gates.has(c.e.n1)) continue;
      if (!pass.entered) {
        if (c.red || (c.v<.2 && clock-pass.time>2)) this.active.delete(c);
        continue;
      }
      const hl=TRAFFIC_SIZE[c.type][0];
      let inside=false;
      for (const gate of pass.zone.gates.values()) {
        if (Math.hypot(c.x-gate.x,c.z-gate.z)<gate.margin+hl+1.6) { inside=true; break; }
      }
      if (!inside) this.active.delete(c);
    }
  }

  /** 返回车头到等候点的距离。已进入的车辆优先清空路口，沿主路的同向直行车可连续通过。 */
  limit(c:Car,clock:number,signal:number,lead:number,cars:Car[]) {
    if (this.active.has(c) || !c.next || c.bend) return Infinity;
    if (c.next.back) {
      // 多车道路端有时还接了一条可通行的支路。连续掉头不能一直占用邻道。
      // 并排等候时，先让去支路或已经等得更久的车驶离。
      const back=c.next.back, left=(back.s-c.hs)*c.dir;
      if (!back.resume && c.v<.35 && left>TRAFFIC_SIZE[c.type][0]+1 && left<18) {
        for (const p of cars) {
          if (!p.on || p.e!==c.e || p.dir!==c.dir || p.lane===c.lane || !p.next ||
              p.reversal || p.bend || p.red || p.stuck<6 || p.fallen) continue;
          if (p.next.back && p.stuck<c.stuck+3) continue;
          const delta=(p.hs-c.hs)*c.dir;
          if (delta>-3 && delta<10) return 0;
        }
      }
      return Infinity;
    }
    const node=c.dir>0 ? c.e.n1 : c.e.n0, zone=this.at(node);
    if (!zone || zone.gates.has(c.dir>0 ? c.e.n0 : c.e.n1)) return Infinity;
    const p=zone.gates.get(node)!;
    const hl=TRAFFIC_SIZE[c.type][0];
    const front=(c.dir>0 ? c.e.s1-c.hs : c.hs-c.e.s0)-hl;
    const gap=front-p.setback;
    if (gap<-.85 || gap>24) return Infinity;
    if (!this.queue.has(c) && gap>=Math.max(6,c.v*1.65)) return Infinity;
    const ux=Math.sin(c.yaw), uz=Math.cos(c.yaw), turn=c.next.dot<.85;
    const stop=Math.max(0,gap);
    let waiting=this.queue.get(c);
    if (!waiting || waiting.zone!==zone) {
      waiting={zone,seen:clock,ready:false};
      this.queue.set(c,waiting);
    }
    waiting.seen=clock;
    // 等灯不能丢失先后顺序。只有到达队首且绿灯放行的车辆才参加本轮通行。
    const dest=c.next.e;
    const narrow=this.narrowEnd(dest,c.next.dir);
    const full=narrow && cars.some(p=>p!==c && p.on &&
      (p.e===dest || (p.next?.e===dest && this.active.has(p))));
    // 窄路一次只能容纳一辆车。出口刚腾空的那一帧，保留上一帧已在等候的
    // 车头的先后顺序，避免始终由数组中靠前的车辆抢先进路。
    const eligible=signal>=front+1 && lead>gap+1.2;
    waiting.pending=narrow && eligible ? dest : undefined;
    waiting.ready=!full && eligible;
    if (!waiting.ready) return full || p.setback>p.margin ? stop : Infinity;
    let follow=false;
    for (const other of this.active.values()) {
      if (other.zone!==zone) continue;
      const dot=ux*other.ux+uz*other.uz;
      if (zone.gates.size===1 && dot<-.94 && !turn && !other.turn) continue;
      if (dot>.92 && other.from===c.e && clock-other.time<3.2) {
        follow=true;
        continue;
      }
      return stop;
    }
    for (const [p,request] of this.queue) {
      if (p===c) break;
      if (request.zone===zone && p.e!==c.e && !follow && (request.ready || request.pending===dest)) return stop;
    }
    this.queue.delete(c);
    this.active.set(c,{zone,from:c.e,ux,uz,time:clock,turn,entered:false});
    return Infinity;
  }
}
