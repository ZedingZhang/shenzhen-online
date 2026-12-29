// 近景车流使用可驾驶的车壳和真人骨骼。远处退回同车牌的实例，保留车窗里的司机轮廓。
import * as THREE from 'three';
import { drivePose, seatLift } from '../actors/driving';
import { footGround, stepOutFeet } from '../actors/walk';
import { B } from '../actors/figure';
import { Human } from '../actors/humanoid';
import { skipHidden } from '../engine/sceneGraph';
import { damp, smooth } from '../util/math';
import { modelFor, type Model } from './carDesign';
import type { City } from './city';
import type { Damage } from './damage';
import type { PedModel } from './peds';
import { registration } from './plates';
import type { Car } from './traffic';
import { CarMesh } from './vehicles';

const rest=new THREE.Quaternion();

interface Cab {
  vehicle: CarMesh;
  driver: Human;
  look: number;
  glance: number;
  damage?: Damage;
}

export class Drivers {
  readonly group=skipHidden(new THREE.Group());
  private active=new Map<Car,Cab>();
  private idle=new Map<Model,Cab[]>();
  private looks:number[]=[];
  private plate=new THREE.Vector3();
  constructor(private people:PedModel[],private city:City) {
    people.forEach((p,k)=>{ if (p.seated) this.looks.push(k); });
  }

  index(c:Car) { return this.looks[(c.plateKey-1)%this.looks.length] ?? 0; }

  private enter(c:Car) {
    const plate=registration(c.type,c.plateKey,this.plate), model=modelFor(c.type,plate);
    let cab=this.idle.get(model)?.pop();
    const look=this.index(c), person=this.people[look];
    if (!cab) {
      const vehicle=new CarMesh(c.type,c.color,c.plateKey,true);
      const driver=new Human(person.seated!,person.height);
      driver.action='sit';
      driver.mesh.castShadow=false;
      this.group.add(vehicle.group,driver.group);
      cab={vehicle,driver,look,glance:0};
    }
    const {vehicle,driver}=cab;
    cab.look=look;
    cab.glance=0;
    driver.group.scale.setScalar(person.height);
    vehicle.setColor(c.color);
    vehicle.registration.copy(plate);
    vehicle.group.visible=driver.group.visible=true;
    this.active.set(c,cab);
    return cab;
  }

  /** 从本帧握住方向盘的坐姿起步。先松手转身，髋部移出车门后才站直。 */
  exchange(c:Car,side:number,open:number,exit:THREE.Vector3,out:number,player:Human,from:THREE.Vector3,enter:number) {
    const cab=this.active.get(c);
    if (!cab) return;
    const {driver,vehicle}=cab;
    vehicle.door(side,open);
    if (out>0) this.stand(c,driver,side,exit,out);
    if (enter>0) {
      vehicle.seatDriver(player.group);
      drivePose(player.bones,player.group.scale.y,c.steer,true);
      this.stand(c,player,side,from,1-enter,true);
    }
  }

  private stand(c:Car,human:Human,side:number,exit:THREE.Vector3,t:number,entering=false) {
    const {group,bones}=human;
    const move=smooth(.08,.89,t), rise=smooth(.5,1,t), turn=smooth(0,.58,t);
    const tilt=Math.sin(Math.PI*t);
    group.position.x+=(exit.x-group.position.x)*move;
    group.position.z+=(exit.z-group.position.z)*move;
    // 玩家先移到门洞中间再坐下，路径不会切过后门立柱。
    if (entering) group.position.addScaledVector(this.forward.set(Math.sin(c.yaw),0,Math.cos(c.yaw)),.34*tilt);
    group.position.y+=(exit.y+.92*group.scale.y-group.position.y)*rise+(c.type==='bus' ? .46 : -.07)*tilt;
    group.rotation.set(c.pitch*(1-smooth(0,.32,t)),c.yaw+side*turn*(entering ? -1.21 : Math.PI/2),0,'YXZ');
    for (let i=B.root;i<=B.handR;i++) bones[i].quaternion.slerp(rest,smooth(0,.62,t));
    const floor=footGround(this.city,group.position,group.rotation.y,group.scale.y,exit.y);
    stepOutFeet(bones,floor,group.scale.y,seatLift(group.scale.y),t);
    bones[B.chest].rotation.x+=.46*tilt;
    bones[B.spine].rotation.z+=side*.23*tilt;
    bones[B.head].rotation.x+=.24*tilt;
    bones[B.armL].rotation.z+=.21*turn;
    bones[B.armR].rotation.z-=.21*turn;
  }

  private forward=new THREE.Vector3();
  close(c:Car) { this.active.get(c)?.vehicle.door(1,0); }

  leave(c:Car) {
    const cab=this.active.get(c);
    if (!cab) return;
    this.close(c);
    this.active.delete(c);
    const {vehicle,driver}=cab;
    vehicle.group.visible=driver.group.visible=false;
    let pool=this.idle.get(vehicle.model);
    if (!pool) this.idle.set(vehicle.model,pool=[]);
    pool.push(cab);
  }
  clear() { for (const c of this.active.keys()) this.leave(c); }

  begin(eye:THREE.Vector3) {
    // 进入与退出距离错开，站在阈值附近不会频繁来回切换。
    for (const c of this.active.keys()) {
      if (!c.on || (eye.x-c.x)**2+(eye.z-c.z)**2+(eye.y-c.y)**2>24**2) this.leave(c);
    }
  }

  draw(c:Car,d2:number,dt:number,glance:number) {
    if (c.type==='scooter' || !this.looks.length) return false;
    let cab=this.active.get(c);
    if (!cab) {
      if (d2>21**2) return false;
      cab=this.enter(c);
    }
    const {vehicle,driver}=cab, person=this.people[cab.look];
    if (cab.damage!==c.damage) vehicle.setDamage(cab.damage=c.damage);
    vehicle.group.position.set(c.x,c.y,c.z);
    vehicle.group.rotation.set(c.pitch,c.yaw,0,'YXZ');
    vehicle.follow(c.pedal,c.steer,c.braking);
    driver.mesh.geometry=d2<9**2 ? person.seated! : person.mid;
    vehicle.seatDriver(driver.group);
    driver.update(dt,0);
    drivePose(driver.bones,person.height,c.steer,c.braking);
    cab.glance=damp(cab.glance,glance,8,dt);
    driver.bones[B.head].rotation.y+=cab.glance;
    return true;
  }
}
