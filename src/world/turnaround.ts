// 掉头的起点和终点在同一道路断面上。所有弧段都随车轮滚动，倒车时反打方向。
import { type City, K } from './city';
import { laneEdges } from './roadShape';
import type { Edge, Nav } from './nav';
import type { Solids } from './solids';
import { TRAFFIC_SIZE, type CarType } from './vehicleSize';
import { VehicleBody, VehicleContacts } from './vehiclePhysics';
import { Contact } from './collision';

export interface Reversal {
  s: number;
  x: number;
  z: number;
  yaw: number;
  offset: number;
  approach: number;
  halfWidth?: number;
  loop?: boolean;
  hand: number;
  resume?: { e: Edge; s: number; lane: number; offset: number };
  radius: number;
  // 每段的弧长，负号表示倒挡。
  lengths: number[];
  leg: number;
  distance: number;
  pause: number;
}

function arcs(radius: number, offset: number, first: number) {
  // 对称的三段弧，横向净位移为 2R(1-2cos a)。更窄时再把中间的倒车分成两次。
  if (offset>=radius) return [Math.PI*offset];
  const c=(radius-offset)/(2*radius);
  if (!first) {
    const a=Math.acos(c);
    return [a,2*a-Math.PI,a].map(v=>v*radius);
  }
  const a=first*Math.PI/180, b=Math.acos(Math.cos(a)-c);
  if (b>=Math.PI/2) return [];
  return [a,a-b,Math.PI-2*b,a-b,a].map(v=>v*radius);
}

export class Turnarounds {
  private probe = new VehicleBody();
  private hit = new Contact();
  private buildings = new VehicleContacts();
  constructor(private city: City, private nav: Nav, private solids?: Solids) {}

  /** 用同一层的防撞墙、桥墩、停靠车辆和建筑核验整个动作，包括每次换挡时的四角。 */
  private clear(type:CarType, x:number, y:number, z:number, yaw:number, radius:number, lengths:number[], hand:number) {
    const body=this.probe, hit=this.hit, city=this.city;
    for (const length of lengths) {
      const steps=Math.ceil(Math.abs(length)/.26), step=length/steps, angle=hand*Math.abs(step)/radius;
      const chord=Math.sign(step)*2*radius*Math.sin(Math.abs(angle)/2);
      for (let i=0;i<steps;i++) {
        x+=chord*Math.sin(yaw+angle/2);
        z+=chord*Math.cos(yaw+angle/2);
        yaw+=angle;
        const road=city.roadHeight(x,z,y), h=road ?? city.ground(x,z);
        if (Math.abs(h-y)>.22 || (road===null && city.wet(x,z))) return false;
        y=h;
        body.setTraffic(type,{x,y,z},yaw,0);
        body.hl+=.09; body.hw+=.09;
        if (this.solids?.vehicleContact(body,hit) || this.buildings.wallContact(body,city,hit)) return false;
      }
    }
    return true;
  }

  private radius(type:CarType) {
    return type==='bus' ? 6.3 : type==='scooter' ? 1.55 : type==='van' ? 4.1 : 3.5;
  }

  /** 起点可能有横移和偏角。按实际方向计算四角到中线的最远距离，包括每次换挡的端点。 */
  private fit(plan:Reversal, type:CarType, aim:number, side:number, yaw:number) {
    const width=plan.halfWidth!;
    const [hl,hw]=TRAFFIC_SIZE[type];
    const radius=this.radius(type);
    let best=Infinity, reach=Infinity, chosen:number[]|undefined;
    // 路端首选一把或三把。长车前后角会扫上人行道时才分两次倒车。
    for (const delta of [0,-.15,.15,-.3,.3,-.45,.45]) {
      const offset=aim+delta;
      if (offset<=.25 || offset>=radius) continue;
      for (let first=0;first<86;first=first ? first+1 : 42) {
        const lengths=arcs(radius,offset,first);
        if (!lengths.length) break;
        let a=yaw-plan.yaw, z=side-plan.approach, span=0;
        for (const length of lengths) {
          const angle=Math.abs(length)/radius, n=Math.ceil(angle/.2);
          const center=z+Math.sign(length)*radius*Math.cos(a);
          for (let j=1;j<=n;j++) {
            const at=a+angle*j/n, cos=Math.cos(at);
            z=center-Math.sign(length)*radius*cos;
            span=Math.max(span,Math.abs(z)+hl*Math.abs(Math.sin(at))+hw*Math.abs(cos));
          }
          a+=angle;
          if (span>=best) break;
        }
        const score=span+Math.abs(delta)*.24;
        if (score<best) { best=score; reach=span; chosen=lengths; }
        if (!first && !delta && span<width-.015) return;
      }
      if (best<width-.055) break;
    }
    if (chosen) return {radius,hand:1,lengths:chosen,reach};
  }

  /** 斜着驶入窄路时，以路缘为换挡界限，最后一把回正到回程车道。
   * 在道路局部坐标下每步转过固定角度，倒挡时沿圆弧反向行驶。 */
  private constrained(plan:Reversal,type:CarType,side:number,yaw:number,margin:number) {
    const radius=this.radius(type), [hl,hw]=TRAFFIC_SIZE[type];
    const width=plan.halfWidth!, lengths:number[]=[];
    let angle=Math.atan2(Math.sin(yaw-plan.yaw),Math.cos(yaw-plan.yaw));
    let start=angle, z=side-plan.approach, x=0, sign=1;
    for (;angle<Math.PI;) {
      const next=Math.min(Math.PI,angle+.018/radius);
      const dz=radius*(Math.cos(angle)-Math.cos(next));
      const extent=hl*Math.abs(Math.sin(next))+hw*Math.abs(Math.cos(next));
      if (dz>0 && sign*z+dz+extent>width-margin) {
        if ((angle-start)*radius<.25 || lengths.length>=12) return;
        lengths.push(sign*(angle-start)*radius);
        sign=-sign;
        start=angle;
      }
      z+=sign*dz;
      x+=sign*radius*(Math.sin(next)-Math.sin(angle));
      if (Math.abs(z)+extent>width-.005) return;
      angle=next;
    }
    if (sign<0 || z<.55 || Math.abs(z-plan.offset)>1.25 || Math.abs(x)>2.5 || (angle-start)*radius<.75) return;
    lengths.push((angle-start)*radius);
    return {lengths,radius,hand:1};
  }

  private path(type:CarType,x:number,y:number,z:number,yaw:number,offset:number,hand=1) {
    const radius=Math.max(offset,this.radius(type));
    for (const first of offset>=radius ? [0] : [0,54,49,58,45]) {
      const lengths=arcs(radius,offset,first);
      if (lengths.length && this.clear(type,x,y,z,yaw,radius,lengths,hand)) return {lengths,radius,hand};
    }
  }

  /** 避让临停车时，车身实际起点可能已经靠近中线。根据剩余横距重新计算，而非平移原轨迹。 */
  enter(plan:Reversal, type:CarType, x:number, y:number, z:number, yaw:number) {
    const side=(x-plan.x)*Math.cos(plan.yaw)-(z-plan.z)*Math.sin(plan.yaw);
    const aim=plan.offset-plan.hand*side*.5;
    if (plan.halfWidth && aim<this.radius(type)) {
      const narrow=this.fit(plan,type,aim,side,yaw);
      const clear=narrow && this.clear(type,x,y,z,yaw,narrow.radius,narrow.lengths,1);
      if (narrow && (!clear || narrow.reach>plan.halfWidth-.012)) {
        for (const margin of [.06,.04,.08,.015,.1,.12,.15,.2,.03]) {
          const path=this.constrained(plan,type,side,yaw,margin);
          if (path && this.clear(type,x,y,z,yaw,path.radius,path.lengths,1)) return {...plan,...path};
        }
      }
      if (narrow && clear) return {...plan,...narrow};
    }
    for (const delta of [0,-.25,.25,-.5,.5,-.75,.75]) {
      const d=Math.max(.25,aim+delta);
      const path=this.path(type,x,y,z,yaw,d,plan.hand);
      if (path) return {...plan,...path};
    }
  }

  /** 单车道的回头弯可能在同一条折线上，也可能由极短的横向连接道拼成。 */
  private bends=new WeakMap<Edge,[number,number] | null>();
  simpleBend(e:Edge,type:CarType,from:number) {
    if (!e.r.oneway || e.r.lanes!==1 || e.len<10 || type==='scooter') return;
    let stations=this.bends.get(e);
    if (stations===undefined) {
      const r=e.r, c=this.nav.cumOf(r), p=r.p;
      stations=null;
      for (let i=1;i<c.length-2;i++) {
        if (c[i]<e.s0+4 || c[i]>e.s1-4) continue;
        const ux=p[i*2]-p[i*2-2], uz=p[i*2+1]-p[i*2-1];
        for (let j=i+1;j<c.length-1 && c[j]<e.s1-3 && c[j]-c[i]<10;j++) {
          const dx=p[j*2+2]-p[j*2], dz=p[j*2+3]-p[j*2+1];
          if (ux*dx+uz*dz<-.94*Math.hypot(ux,uz)*Math.hypot(dx,dz)) {
            stations=[c[i],c[j]];
            break;
          }
        }
      }
      this.bends.set(e,stations);
    }
    if (stations && stations[0]-from>3) return this.across(e,type,stations[0],e,stations[1]);
  }

  /** 在两条近似平行的单行道上找出同一个横断面，前进、倒车再前进，驶入反向车道。 */
  across(e:Edge,type:CarType,approach:number,to:Edge,depart:number,side=1,inset=0) {
    if (!e.r.oneway || !to.r.oneway || type==='scooter') return;
    const lane=side>0 ? to.r.lanes-1 : 0;
    const [l,r]=laneEdges(e.r,1,side>0 ? e.r.lanes-1 : 0), start=(l+r)/2-Math.sign(side)*inset;
    const [a,b]=laneEdges(to.r,1,lane), out=(a+b)/2-Math.sign(side)*inset;
    const radius=this.radius(type), pose={x:0,y:0,z:0,ux:0,uz:0};
    for (const back of [radius*.85,radius*.55,radius*1.15,radius*.24]) {
      const s=approach-back;
      if (s<e.s0+1) continue;
      const {x,y,z,ux,uz}=this.nav.pose(e.r,s,1,start,pose);
      const target=this.nav.pose(to.r,depart+.1,1,out,pose);
      const dot=target.ux*ux+target.uz*uz;
      if (dot>-.94) return;
      const exit=depart+.1+((x-target.x)*ux+(z-target.z)*uz)/dot;
      if (exit<depart || exit>to.s1) continue;
      const q=this.nav.pose(to.r,exit,1,out,pose);
      const span=(q.x-x)*uz-(q.z-z)*ux, offset=Math.abs(span)/2;
      // 两幅车道间有缺口时不能抄近路穿过隔离带。
      if (inset && Math.abs(span)-Math.abs(start)-Math.abs(out)>(e.r.w+to.r.w)/2+.15) return;
      if (offset>=(type==='bus' ? 5.6 : radius) || offset<.3) return;
      const yaw=Math.atan2(ux,uz), h=Number.isFinite(y) ? y : this.city.ground(x,z);
      const path=this.path(type,x,h,z,yaw,offset,Math.sign(span));
      if (path) return {s,x,z,yaw,offset,approach:start,...path,leg:0,distance:0,pause:0,resume:{e:to,s:exit,lane,offset:out}};
    }
  }

  /** 尽量取路端前的平直段。路宽不够车身横过来时在上一个路口改道。 */
  plan(e: Edge, dir: number, type: CarType, lane=0) {
    const bus=type==='bus', sc=type==='scooter', van=type==='van';
    const [hl,hw]=TRAFFIC_SIZE[type];
    if (e.r.oneway || e.r.kind<=K.trunk || e.r.w<2*hl+.5 ||
        e.len<(bus ? 18 : sc ? 6 : van ? 11 : 10)) return;
    const [l,r]=laneEdges(e.r,dir,lane);
    const offset=sc ? e.r.w/2-.9 : (l+r)/2;
    // 外侧车道的长车提前向内收，车尾外摆量由转弯圆心到外侧后角的距离决定。
    const halfWidth=e.r.w/2, r0=this.radius(type);
    const swing=Math.hypot(r0+hw,hl)-r0;
    const insetSide=bus ? swing+.7 : van ? swing+(e.len<18 ? .78 : .56) : hw+.2;
    const d=Math.max(.7,Math.min(offset,halfWidth-insetSide));
    const clearance=Math.hypot(Math.max(d,this.radius(type))+hw,hl)+.1;
    const inset=Math.max(clearance,sc ? d+1 : bus ? 10 : van ? 6.2 : 5.5);
    const end=dir>0 ? e.s1 : e.s0;
    for (let back=inset; back<=Math.min(e.len-3,inset+19); back+=1.5) {
      const s=end-dir*back;
      const p=this.nav.pose(e.r,s,dir,d,{x:0,y:0,z:0,ux:0,uz:0});
      // 斜接的路端会把外侧车道沿着行驶方向往前拉。按车身实际起点给最外侧前角留足距离。
      const mid=this.nav.pose(e.r,s,dir,0,{...p});
      if (back-(p.x-mid.x)*p.ux-(p.z-mid.z)*p.uz<clearance-.02) continue;
      const prev=this.nav.pose(e.r,s-dir*Math.min(e.len-back-.05,hl+4),dir,d,{...p});
      if (p.ux*prev.ux+p.uz*prev.uz<.92) continue;
      const {x,z}=p, yaw=Math.atan2(p.ux,p.uz), y=Number.isFinite(p.y) ? p.y : this.city.ground(x,z);
      // 选址时保留宽弧试转的余量，等车实际到达起点时再根据路宽收紧转向。
      const path=this.path(type,x,y,z,yaw,d);
      if (!path) continue;
      // 路弯内侧可能有路灯或桥柱。车身要横过来的位置也要能容纳窄弧。
      if (van && path.lengths.length>3 && !this.clear(type,x,y,z,yaw,r0,arcs(r0,d,62),1)) continue;
      return {s,x,z,yaw,offset:d,approach:d,halfWidth,...path,leg:0,distance:0,pause:0};
    }
  }
}
