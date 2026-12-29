import { driverSeat } from '../actors/driving';
import { walkerAt } from './pedestrianPhysics';
import type { Block, Car } from './traffic';
import type { VehicleBody } from './vehiclePhysics';
import { trafficSlot } from './parking';

export type DriverEvent = 'chase' | 'demand' | 'call' | 'reported';
export type DriverListener = (slot:number,event:DriverEvent)=>void;

interface Pursuer {x:number; y:number; z:number; yaw:number; v:number; wait:number}

/** 同一名司机从被拽出到报案。只追自己的车，车主暂时被撞倒时由行人物理接管。 */
export class DriverResponse {
  readonly slot:number;
  private side:number;
  private door:number;
  phase:DriverEvent='chase';
  age=0;
  private effort=0;
  private shouted=false;
  private demanded=false;
  private slowing=false;
  facing:number;

  readonly body:Block;
  gait=0;

  constructor(c:Car,exit:{x:number;y:number;z:number},scale:number) {
    this.slot=trafficSlot(c.plateKey);
    this.side=c.type==='bus' ? -1 : 1;
    this.door=driverSeat(c.type).z;
    this.facing=c.yaw-this.side*Math.PI/2;
    const body=this.body=walkerAt(exit,c.yaw+this.side*Math.PI/2,scale);
    // 出门后向外踉跄两步，沿用行人的碰撞、坡面和失衡恢复，不能借机穿过隔离栏。
    const heading=c.yaw+this.side*1.66, strength=c.type==='bus' ? 2.65 : 2.32;
    body.vx=strength*Math.sin(heading);
    body.vz=strength*Math.cos(heading);
    this.body.reaction={
      kind:'stumble',age:.075,strength,heading,hip:exit.y+.93*scale,vy:0,
      tilt:0,tiltRate:0,spin:0,grounded:true,down:0,rest:0,rise:0,separated:0,side:this.side,last:c.body!,
    };
  }

  private change(to:DriverEvent,emit:DriverListener) {
    this.phase=to;
    this.age=0;
    // 车在窗边走走停停时只喊一次。
    if (to==='call' || to==='chase' && this.shouted || to==='demand' && this.demanded) return;
    if (to==='chase') this.shouted=true;
    if (to==='demand') this.demanded=true;
    emit(this.slot,to);
  }

  /** 返回追逐目标；停下交涉、报警时只转身。通话结束后接回普通步道。 */
  update(dt:number,p:Pursuer,slot:number|undefined,car:VehicleBody|undefined,emit:DriverListener) {
    this.age+=dt;
    this.effort+=dt;
    if (slot!==this.slot) car=undefined;
    if (car) {
      const dx=car.x+car.ux*this.door-p.x, dz=car.z+car.uz*this.door-p.z;
      this.facing=Math.atan2(dx,dz);
    }
    if (this.phase==='reported') return;
    if (this.phase==='call') {
      // 掏出手机、看屏幕拨号，再把听筒举到耳边才说话。
      if (this.age-dt<.92 && this.age>=.92) emit(this.slot,'call');
      if (this.age>=3.55) this.change('reported',emit);
      return;
    }
    if (this.slowing || !car || Math.abs(car.y-p.y)>1.65 || Math.hypot(car.x-p.x,car.z-p.z)>18 ||
        this.effort>5.8 || p.wait>.72 || (this.phase==='demand' && this.age>1.85)) {
      // 全速追赶后需要几步才能刹住。只沿原方向减速，仍经行人碰撞求解。
      this.slowing=true;
      if (p.v>.32 && p.wait<=.72) {
        return {x:p.x+Math.sin(p.yaw),z:p.z+Math.cos(p.yaw),pace:Math.max(0,p.v-8.5*dt)};
      }
      this.change('call',emit);
      return;
    }
    const left=this.side*(car.hw+.58);
    const x=car.x+car.uz*left+car.ux*this.door, z=car.z-car.ux*left+car.uz*this.door;
    const gap=Math.hypot(x-p.x,z-p.z);
    const demand=this.phase==='demand';
    if (gap<(demand ? .56 : .21) && Math.hypot(car.vx,car.vz)<1.1) {
      if (!demand) this.change('demand',emit);
      return;
    }
    if (demand || !this.shouted && gap>1.25) this.change('chase',emit);
    return {x,z,pace:Math.min(5.3,1.45+gap*2.6)};
  }

  get done() { return this.phase==='reported' && this.age>=1.1; }
}
