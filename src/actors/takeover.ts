import { Vector3 } from 'three';
import { clamp, damp, dampAngle, smooth } from '../util/math';
import { DOOR_ANGLE, hinge } from '../world/carDoor';
import type { Car, Traffic } from '../world/traffic';
import type { DriverResponse } from '../world/driverResponse';
import { CAR_SIZE } from '../world/vehicleSize';
import { driverSeat } from './driving';
import { B } from './figure';
import { holdAt, leanToReach } from './grip';
import { braceFeet, footGround } from './walk';
import { modelFor } from '../world/carDesign';
import { frontHandle } from '../world/sedan';
import { registration } from '../world/plates';
import type { FollowCam, Player } from './player';

/** 同一辆车从减速到交接全程保留车流碰撞体，只有在主角坐稳后才切换。 */
export class Takeover {
  readonly side:number;
  elapsed=0;
  driver?:DriverResponse;
  private exit?:Vector3;
  private handle:Vector3;
  private contact=new Vector3();
  private bus:boolean;
  private detour=0;
  private tracking=true;

  constructor(readonly car:Car,p:Player) {
    const c=car, dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const left=dx*Math.cos(c.yaw)-dz*Math.sin(c.yaw);
    this.bus=c.type==='bus';
    this.side=this.bus ? -1 : 1;
    if (this.side*left<0) {
      const along=dx*Math.sin(c.yaw)+dz*Math.cos(c.yaw);
      this.detour=this.bus || along>=0 ? 1 : -1;
    }
    const model=modelFor(c.type,registration(c.type,c.plateKey));
    this.handle=model==='bus' ? new Vector3(-1.247,1.27,hinge('bus')+.023) :
      model==='van' ? new Vector3(.949,.989,.612) : frontHandle(model==='scooter' ? 'sedan' : model);
  }

  // 公交右前门离驾驶位较远，给上下踏步、穿过过道留出额外时间。
  get time() { return this.bus && this.elapsed>.49 ? .49+(this.elapsed-.49)/1.55 : this.elapsed; }
  get open() { return smooth(.19,.56,this.time)*.94; }
  get enter() { return smooth(1.62,2.15,this.time); }

  /** 从前后保险杠旁边绕到门边。公交只有右前门，从左边来时先绕过车头。 */
  target(p:Player) {
    const c=this.car, s=this.side, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    const [hl,hw]=CAR_SIZE[c.type], dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const along=dx*ux+dz*uz, left=dx*uz-dz*ux;
    const t=this.time, boarding=this.enter>0;
    const open=smooth(.15,.4,t), lean=smooth(.41,.67,t);
    const pull=smooth(.97,1.39,t), enter=smooth(1.35,1.64,t);
    const x=s*(hw+.41+(this.bus ? 0 : .45*open-.5*lean)+.79*pull-.73*enter);
    const z=this.handle.z-.15-.27*open+(driverSeat(c.type).z-this.handle.z+.41)*lean-(this.bus ? .28 : .44)*pull-.38*smooth(1.35,1.61,t);
    const closeup=this.tracking ? smooth(0,.61,t)*(1-smooth(1.5,2.15,t)) : 0;
    const point=(a:number,b:number,yaw?:number)=>({x:c.x+a*uz+b*ux,z:c.z-a*ux+b*uz,yaw,boarding,closeup});
    if (this.detour) {
      const end=this.detour;
      if (along*end<hl+.42 && s*left<-hw) return point(-s*(hw+.52),end*(hl+.58));
      if (s*left<hw+.34) return point(s*(hw+.48),end*(hl+.56));
      this.detour=0;
    }
    if (!t && Math.abs(along)>hl && s*left<hw+.34) return point(s*(hw+.54),Math.sign(along)*(hl+.53));
    const near=Math.hypot(x-left,z-along)<.5 || t;
    return point(x,z,near ? c.yaw-s*(Math.PI/2-.21+.14*lean-.67*pull) : undefined);
  }

  /** 车头绕行时镜头也绕到门外，避免钻进驾驶室。玩家转动鼠标就交还镜头。 */
  frameCamera(dt:number,p:Player,cam:FollowCam,manual:boolean) {
    if (manual) this.tracking=false;
    if (!this.tracking) return;
    const c=this.car, ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    const dx=p.pos.x-c.x, dz=p.pos.z-c.z;
    const front=dx*ux+dz*uz-this.handle.z, left=dx*uz-dz*ux;
    const side=clamp(left,-1,1), angle=Math.atan2(-side,-front);
    // 从车后侧看清抓手，松手时再转向门外，让司机和主角分列画面两侧。
    const view=this.bus ? 1.7 : .32+.96*smooth(1.12,1.74,this.time);
    const target=c.yaw+(this.elapsed ? -this.side*view : angle);
    cam.yaw=dampAngle(cam.yaw,target,this.elapsed ? 5 : 9,dt);
    cam.pitch=damp(cam.pitch,this.bus ? .07 : .19,5,dt);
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
    const t=this.time, c=this.car, h=p.human;
    const k=smooth(0,.176,t)*(1-smooth(.37,.51,t));
    if (!k) return;
    // 跟随同一铰链和把手旋转，开到一半松手让门靠惯性摆开，随后双手去拉司机。
    const q=this.contact.copy(this.handle);
    if (this.bus) {
      q.x-=.125*this.open;
      q.z+=.575*this.open;
    } else {
      const a=DOOR_ANGLE*this.open, pivot=CAR_SIZE[c.type][1]-.033;
      const r=hinge(c.type)-q.z, dx=q.x-pivot;
      q.x=pivot+dx*Math.cos(a)+r*Math.sin(a);
      q.z+=r*(1-Math.cos(a))+dx*Math.sin(a);
    }
    const y=q.y*Math.cos(c.pitch)-q.z*Math.sin(c.pitch);
    const z=q.z*Math.cos(c.pitch)+q.y*Math.sin(c.pitch);
    q.set(c.x+q.x*Math.cos(c.yaw)+z*Math.sin(c.yaw),c.y+y,c.z-q.x*Math.sin(c.yaw)+z*Math.cos(c.yaw));
    const b=h.bones, bend=this.bus ? .12 : .36;
    b[B.chest].rotation.x+=bend*k;
    b[B.spine].rotation.x+=bend*.84*k;
    b[B.head].rotation.x-=.26*k;
    const g=h.group, floor=footGround(p.w.city,g.position,g.rotation.y,g.scale.y);
    b[B.root].position.y-=(this.bus ? .02 : .12)*k;
    b[B.root].position.z+=.06*k;
    leanToReach(h,this.side,q,k);
    braceFeet(b,floor,k);
    holdAt(h,this.side,q,k);
  }

  /** undefined 表示仍在接近或开门，null 表示空间被占用。 */
  advance(dt:number,p:Player,traffic:Traffic):DriverResponse | null | undefined {
    const c=this.car;
    if (!traffic.stationary(c)) return this.elapsed ? null : undefined;
    if (!this.elapsed) {
      const q=this.target(p);
      if (q.yaw===undefined || Math.hypot(q.x-p.pos.x,q.z-p.pos.z)>.15) return;
    }
    if (!this.clear(p,traffic)) return null;
    if (!this.driver) this.exit=p.exitPoint(c,c.yaw,c.type,c.pitch,this.side) ?? undefined;
    if (!this.exit || !c.body) return null;
    this.elapsed+=dt;
    this.reach(p);
    this.driver=traffic.drivers.exchange(this,p,this.exit,dt);
    if (this.enter===1) return this.driver ?? null;
  }
}
