import type { Vector3 } from 'three';
import { clamp, damp, dampAngle, smooth } from '../util/math';
import { DOOR_ANGLE, hinge } from '../world/carDoor';
import type { Car, Traffic } from '../world/traffic';
import { CAR_SIZE } from '../world/vehicleSize';
import { B } from './figure';
import { grip } from './grip';
import type { FollowCam, Player } from './player';

/** 同一辆车从减速到交接全程保留车流碰撞体，只有在司机走出车门后才切换。 */
export class Takeover {
  readonly side:number;
  elapsed=0;
  private handle:number;
  private bus:boolean;
  private detour=false;
  private tracking=true;

  constructor(readonly car:Car,p:Player) {
    const c=car, dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const left=dx*Math.cos(c.yaw)-dz*Math.sin(c.yaw);
    this.bus=c.type==='bus';
    this.side=this.bus || left<0 ? -1 : 1;
    this.detour=this.bus && left>0;
    this.handle=this.bus ? hinge('bus') : c.type==='van' ? .612 : 0;
  }

  get open() { return smooth(.19,.58,this.elapsed)*.94; }

  /** 从前后保险杠旁边绕到门边。公交只有右前门，从左边来时先绕过车头。 */
  target(p:Player) {
    const c=this.car, s=this.side, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    const [hl,hw]=CAR_SIZE[c.type], dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const along=dx*ux+dz*uz, left=dx*uz-dz*ux;
    const step=smooth(.19,.56,this.elapsed), boarding=this.elapsed>=1;
    const x=s*(hw+.414+step*(this.bus ? .18 : .55)-.51*smooth(.72,1,this.elapsed));
    const z=this.handle-.15-.61*smooth(.31,.67,this.elapsed);
    const point=(a:number,b:number,yaw?:number)=>({x:c.x+a*uz+b*ux,z:c.z-a*ux+b*uz,yaw,boarding});
    if (this.detour) {
      if (along<hl+.4 && left>hw) return point(hw+.51,hl+.55);
      this.detour=false;
    }
    if (!this.elapsed && Math.abs(along)>hl && s*left<hw+.34) return point(s*(hw+.54),Math.sign(along)*(hl+.53));
    const near=Math.hypot(x-left,z-along)<.5 || this.elapsed;
    return point(x,z,near ? c.yaw-s*(Math.PI/2-.32) : undefined);
  }

  /** 车头绕行时镜头也绕到门外，避免钻进驾驶室。玩家转动鼠标就交还镜头。 */
  frameCamera(dt:number,p:Player,cam:FollowCam,manual:boolean) {
    if (manual) this.tracking=false;
    if (!this.tracking) return;
    const c=this.car, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    const dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const front=dx*ux+dz*uz-this.handle, left=dx*uz-dz*ux;
    const side=clamp(left,-1,1), angle=Math.atan2(-side,-front);
    const target=c.yaw+(this.elapsed ? -this.side*(this.bus ? 2.08 : 1.24) : angle);
    cam.yaw=dampAngle(cam.yaw,target,this.elapsed ? 4 : 9,dt);
    cam.pitch=damp(cam.pitch,this.bus ? .12 : .18,5,dt);
  }

  /** 检查门板最外缘，避免旁边的护栏、墙或车辆被打开的门穿过。 */
  private clear(p:Player,traffic:Traffic) {
    const c=this.car, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    if (this.bus) return true;
    const hw=CAR_SIZE[c.type][1], r=c.type==='van' ? 1.43 : 1.08;
    for (const a of [.41,.94*DOOR_ANGLE]) {
      const side=this.side*(hw+r*Math.sin(a)), z=hinge(c.type)-r*Math.cos(a);
      const q={x:c.x+side*uz+z*ux,z:c.z-side*ux+z*uz}, y=c.y-z*Math.tan(c.pitch);
      if (p.w.city.resolve(q,y,.16) || p.w.solids.push(q,y,.16) || traffic.push(q,y,.16)) return false;
    }
    return true;
  }

  private reach(p:Player) {
    const t=this.elapsed,c=this.car,s=this.side;
    const h=p.human.group.scale.y,b=p.human.bones;
    const k=smooth(0,.2,t)*(1-smooth(.43,.65,t));
    b[B.chest].rotation.x+=.28*k+.29*smooth(.8,1,t);
    if (k<=0) return;
    const a=this.bus ? 0 : DOOR_ANGLE*this.open, length=hinge(c.type)-this.handle;
    const x=s*(CAR_SIZE[c.type][1]+length*Math.sin(a));
    const z=this.handle+length*(1-Math.cos(a));
    const y=this.bus ? 1.27 : c.type==='van' ? .99 : c.type==='sedan' ? .814 : .91;
    const dx=c.x+x*Math.cos(c.yaw)+z*Math.sin(c.yaw)-p.pos.x;
    const dz=c.z-x*Math.sin(c.yaw)+z*Math.cos(c.yaw)-p.pos.z;
    const lx=(dx*Math.cos(p.yaw)-dz*Math.sin(p.yaw))/h;
    const ly=(c.y+y-z*Math.tan(c.pitch)-p.pos.y)/h;
    const lz=(dx*Math.sin(p.yaw)+dz*Math.cos(p.yaw))/h;
    grip(b,s,.25*s+(lx-.25*s)*k, .79+(ly-.79)*k,.12+(lz-.12)*k);
  }

  /** undefined 表示仍在接近或开门，null 表示空间被占用。 */
  advance(dt:number,p:Player,traffic:Traffic):Vector3 | null | undefined {
    const c=this.car;
    if (!traffic.stationary(c)) return this.elapsed ? null : undefined;
    if (!this.elapsed) {
      const q=this.target(p);
      if (q.yaw===undefined || Math.hypot(q.x-p.pos.x,q.z-p.pos.z)>.15) return;
    }
    if (!this.clear(p,traffic)) return null;
    const exit=p.exitPoint(c,c.yaw,c.type,c.pitch,this.side);
    if (!exit) return null;
    this.elapsed+=dt;
    this.reach(p);
    const out=smooth(.4,1.08,this.elapsed), enter=smooth(1,1.53,this.elapsed);
    traffic.drivers.exchange(c,this.side,this.open,exit,out,p.human,p.pos,enter);
    if (enter===1) return exit;
  }
}
