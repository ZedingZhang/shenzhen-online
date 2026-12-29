import * as THREE from 'three';
import { clamp, lerp, smooth } from '../util/math';
import type { Car } from '../world/traffic';
import type { City } from '../world/city';
import { B } from './figure';
import { driverSeat, seatLift } from './driving';
import { holdAt, leanToReach } from './grip';
import type { Human } from './humanoid';
import { braceFeet, footGround, stepOutFeet, type FootGround } from './walk';

/** 公交踏板和过道比路面高。两脚分别采样，跨过踏板边缘时允许一脚先落地。 */
export function doorGround(c:Car,city:City,g:THREE.Group,ground:number):FootGround {
  const at=g.position, h=g.scale.y, yaw=g.rotation.y;
  const street=footGround(city,at,yaw,h,ground);
  if (c.type!=='bus') return street;
  const ux=Math.sin(c.yaw), uz=Math.cos(c.yaw), pitch=Math.tan(c.pitch);
  const across=(at.x-c.x)*uz-(at.z-c.z)*ux, along=(at.x-c.x)*ux+(at.z-c.z)*uz;
  const sin=Math.sin(yaw-c.yaw)*h, cos=Math.cos(yaw-c.yaw)*h;
  return (x,z)=>{
    const lateral=across+x*cos+z*sin;
    if (lateral< -1.23) return street(x,z);
    const forward=along+z*cos-x*sin;
    const platform=lateral<-.82 ? .528 : .803;
    return Math.max(street(x,z),(c.y+platform-forward*pitch-at.y)/h);
  };
}

const point=new THREE.Vector3(), elbow=new THREE.Vector3(), wrist=new THREE.Vector3();
const angles=new THREE.Euler(0,0,0,'YXZ'), to=new THREE.Quaternion();

function pose(h:Human,bone:number,x:number,y:number,z:number,k:number) {
  h.bones[bone].quaternion.slerp(to.setFromEuler(angles.set(x,y,z)),k);
}

/** 打开车门还不会使司机离座。抓紧上臂后，肩先受力，骨盆和腿随后越过门槛。 */
export function pullDriver(c:Car,side:number,exit:THREE.Vector3,driver:Human,player:Human,city:City,t:number) {
  const {group,bones}=driver, bus=c.type==='bus';
  const grab=smooth(.55,.82,t)*(1-smooth(1.36,1.54,t));
  const haul=smooth(.94,1.49,t), slide=smooth(1,1.58,t), rise=smooth(1.22,1.74,t);
  const twist=haul*(1-smooth(1.42,1.76,t)), flinch=smooth(.43,.77,t);
  const duck=smooth(.93,1.22,t)*(1-smooth(1.31,1.66,t));
  const wince=Math.sin(Math.PI*smooth(.82,1.25,t));
  const freed=smooth(1.13,1.6,t);
  const slip=Math.sin(Math.PI*smooth(1.32,1.77,t));
  const h=group.scale.y;
  // 司机用远侧的手撑住方向盘，另一只手被扯离。松手后张臂找平衡。
  const near=side>0 ? B.armL : B.armR, far=side>0 ? B.armR : B.armL;
  const hold=smooth(.57,.88,t), release=smooth(1,1.3,t);
  if (flinch>0 && release<1) bones[far+2].localToWorld(elbow.set(0,-.064,0));
  pose(driver,B.root,.05+.07*duck+.13*slip,side*.15*twist,side*.14*slip,hold);
  pose(driver,B.spine,.08+.14*duck,side*.12*twist,side*(.12*(1-haul)-.38*wince),hold);
  pose(driver,B.chest,.07+.14*duck,side*(.33*flinch-.29*freed),-side*.09*wince,flinch);
  pose(driver,B.head,.06+.18*duck,side*(.75-.64*haul),side*.21*wince,flinch);
  pose(driver,near,-1.29+.52*freed+.56*slip,0,side*(.59+.67*wince+.52*freed-.28*slip),hold);
  pose(driver,near+1,-.84+.45*wince+.36*slip,0,0,hold);
  pose(driver,far,-.56-.25*duck-.54*slip,0,-side*(.29+.72*freed-.56*slip),release);
  pose(driver,far+1,-.69-.48*slip,0,0,release);
  if (flinch>0 && release<1) holdAt(driver,-side,elbow,flinch*(1-release));
  if (slide>0) {
    group.position.x=lerp(group.position.x,exit.x,slide);
    group.position.z=lerp(group.position.z,exit.z,slide);
    const lift=bus ? .28*Math.sin(Math.PI*slide) : -.012*duck+.055*haul*(1-rise);
    group.position.y=lerp(group.position.y,exit.y+.92*h,rise)+lift;
    group.rotation.set(c.pitch*(1-haul),c.yaw+side*1.41*smooth(.98,1.6,t),0,'YXZ');
    stepOutFeet(bones,doorGround(c,city,group,exit.y),h,seatLift(h),slide);
  }
  if (t<.49 || t>=1.54) return;

  // 公交车的驾驶座在门对面，主角必须先踩上踏步、走到过道里，再把人向外拉。
  const g=player.group, ph=g.scale.y;
  const extend=smooth(.48,.8,t)*(1-smooth(.98,1.4,t));
  const strain=smooth(.83,1.11,t)*(1-smooth(1.25,1.56,t));
  const stand=g.position.y;
  if (bus) {
    const ux=Math.sin(c.yaw), uz=Math.cos(c.yaw);
    const aisle=smooth(.49,.83,t)*(1-smooth(.97,1.52,t));
    const dz=driverSeat('bus').z+.05;
    g.position.x=lerp(g.position.x,c.x+ux*dz-uz*.11,aisle);
    g.position.z=lerp(g.position.z,c.z+uz*dz+ux*.11,aisle);
    const step=smooth(.06,.39,aisle)*.52+smooth(.42,.69,aisle)*.28;
    g.position.y=lerp(stand,c.y-dz*Math.tan(c.pitch),aisle)+step;
  }
  const low=clamp((g.position.y+1.39*ph-group.position.y-.46*h)*1.55,.24,1);
  const k=grab*(.82+.18*extend);
  const floor=doorGround(c,city,g,stand);
  const root=player.bones[B.root];
  root.position.y-=(.19*low+.12*strain)*k;
  root.position.z+=(.16*extend-.03*strain)*k;
  pose(player,B.spine,.25+.46*low*extend-.14*strain,0,side*.11*strain,grab);
  pose(player,B.chest,.12+.3*low*extend-.08*strain,-side*.17*strain,0,grab);
  pose(player,B.head,-.53*low*extend+.16*strain,side*.1,0,grab);

  // 由肩肘实测位置决定抓取点，身高、车身俯仰和司机挣扎都会改变手的位置。
  if (grab>0) {
    bones[near].getWorldPosition(point);
    bones[near+1].getWorldPosition(elbow);
    bones[near+2].getWorldPosition(wrist);
    point.lerp(elbow,.23);
    elbow.lerp(wrist,.12);
    const engage=smooth(.73,.88,t)*(1-smooth(1.31,1.43,t));
    leanToReach(player,-side,point,engage);
    leanToReach(player,side,elbow,engage);
    holdAt(player,-side,point,grab);
    holdAt(player,side,elbow,smooth(.61,.88,t)*(1-smooth(1.31,1.51,t)));
  }
  braceFeet(player.bones,floor,k,smooth(1.03,1.46,t));
}
