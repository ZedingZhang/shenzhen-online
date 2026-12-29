// 远景保留相同的车顶、前后悬、肩高和灯形。整车约两百多个三角面，无牌照和内饰。
import * as THREE from 'three';
import { cabinLift } from './glass';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { profiles, type Passenger, type Point } from './carDesign';
import { CAR_AXLES, CAR_SIZE } from './vehicleSize';
import { TYRE_RADIUS } from '../actors/dynamics';
import { boxG, surface, tag, type G } from './geometry';

export function distantShell(model: Passenger) {
  const {type,shoulder,nose,front,rear,roof}=profiles[model];
  const [l,w]=CAR_SIZE[type], [tail,hip,mid,fin]=shoulder, parts:G[]=[];
  const body=(g:G)=>parts.push(tag(g,0xffffff,-1));
  const glass=(g:G)=>parts.push(tag(g,0x263440,8+cabinLift(type)));
  const floor=type==='suv' ? .229 : .184;
  const flank: Point[]=[[-l,w-.18,tail],[-l+.18,w-.049,tail],[rear,w-.028,hip],[0,w-.025,mid],
    [front,w-.025,fin],[l-.22,w-.047,shoulder[4]],[l,w-.175,nose]];
  const cabin: Point[]=[flank[2],roof[1],roof[3],roof[5],roof[7],roof[9],flank[4]];
  const span=([z,x,y]:Point): Point[]=>[[-x,y,z],[x,y,z]];
  const edge=([z,,y]:Point): number=>y+(z===front || z===rear ? 0 : .035);
  const top=cabin.map(p=>span([p[0],p[1],edge(p)]));
  glass(surface(top.slice(0,3),true));
  body(surface(top.slice(2,5),true));
  glass(surface(top.slice(4),true));
  body(surface(flank.slice(0,3).map(span),true));
  body(surface(flank.slice(4).map(span),true));
  const tyre=tag(new THREE.CylinderGeometry(TYRE_RADIUS,TYRE_RADIUS,.21,8,1,true).rotateZ(Math.PI/2),0x16191d);
  const cap=(r:number,x:number,color:number)=>tag(new THREE.CircleGeometry(r,8).rotateY(Math.PI/2).translate(x,0,0),color);
  const wheel=mergeGeometries([tyre,cap(TYRE_RADIUS,.105,0x17191d),cap(.192,.108,0x535d65)])!;
  for (const s of [-1,1]) {
    body(surface(flank.map(([z,x,y])=>[[s*(x-.073),floor,z],[s*x,y-.136,z],[s*x,y,z]]),s<0));
    glass(surface(cabin.map(([z,x,y])=>{
      const h=z<0 ? mid+(hip-mid)*z/rear : mid+(fin-mid)*z/front;
      return [[s*(w-.025),h-.008,z],[s*x,edge([z,x,y]),z]];
    }),s<0));
    const [z,x,y]=s>0 ? flank.at(-1)! : flank[0];
    body(surface([span([z,x-.073,floor]),span([z,x,y-.136]),span([z,x,y])],s<0));
    if (type==='taxi') parts.push(tag(surface([-.99,1.005].map(z=>[[s*(w-.019),.26,z],[s*(w-.019),.798,z]]),s<0),0xf2f5f6));
    for (const a of [CAR_AXLES.front,CAR_AXLES.rear])
      parts.push(wheel.clone().rotateY(s>0 ? 0 : Math.PI).translate(s*CAR_AXLES.halfTrack,TYRE_RADIUS,a));
  }
  const bar=(width:number,y:number,z:number,c:number,lamp:number)=>{
    for (const s of [-1,1]) {
      const x=(w-.2-width/2)*s;
      parts.push(tag(new THREE.PlaneGeometry(width,.084).rotateY(z>0 ? 0 : Math.PI).translate(x,y,z),c,lamp));
    }
  };
  bar(model==='crossover' ? w-.2 : .338,nose-.1,l+.009,0xeceff1,1);
  bar(model==='aero' ? .404 : w-.2,tail-.128,-l-.009,0xb81923,2);
  const grille=model==='sedan'||model==='suv'||model==='taxi';
  parts.push(tag(new THREE.PlaneGeometry(.968,grille ? .34 : .108).translate(0,grille ? .433 : .293,l+.01),0x222732));
  if (type==='taxi') parts.push(tag(boxG(.6,.15,.249,0,1.716,-.21),0xeaf5ff,3));
  return mergeGeometries(parts)!;
}
