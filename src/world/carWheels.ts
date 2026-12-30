// 动态车轮和合入车流的静态车轮使用同一套轮圈图案。局部外侧为 +X。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUS_RADIUS, TYRE_RADIUS } from '../actors/dynamics';
import { BUS_AXLES, CAR_AXLES } from './vehicleSize';
import { type Point, type WheelStyle } from './carDesign';
import { loft, surface, tag, type G } from './geometry';

// 车流轮辐标记里同时保存轴心 z，轮胎保持在原接地点，只有轮圈随里程旋转。
export const HUB_TAG=18;
const wheels = new Map<string,G>();
// 轮圈外缘约占轮胎半径的七成。厢式车和公交用带通风孔的钢轮，胎壁更厚。
const RIM: Record<WheelStyle,number> = {split:.243,blade:.257,turbine:.25,spoke:.234,steel:.206};
export const caliper=tag(loft([[.118,.011,-.061,.061],[.145,.018,-.081,.081],
  [.175,.017,-.07,.07],[.188,.013,-.045,.045]],.46,8).translate(.073,0,0),0xb2221d);

export function alloyWheel(style: WheelStyle = 'split', rolling = true) {
  const key=style+Number(rolling), cached=wheels.get(key);
  if (cached) return cached;
  const parts: G[] = [], n=rolling ? 36 : 24, R=TYRE_RADIUS;
  const part=(g:G,c:number)=>parts.push(tag(g,c));
  const disk=(x:number, r:number, width:number, c:number, steps=n) =>
    part(new THREE.CylinderGeometry(r,r,width,steps).rotateZ(-Math.PI/2).translate(x,0,0),c);
  const radial=(x:number,r:number,a:number): Point => [x,r*Math.cos(a),r*Math.sin(a)];
  const band=(x:number,r:number,x1:number,r1:number,color:number) => part(surface(
    Array.from({length:n+1},(_,i)=>[radial(x,r,2*Math.PI*i/n),radial(x1,r1,2*Math.PI*i/n)])),color);
  const rim=RIM[style], steel=style==='steel';
  const section=rolling ? [[-.113,.21],[-.117,.294],[-.095,R-.01],[-.075,R],[-.047,R],
    [-.044,R-.007],[-.038,R-.007],[-.035,R],[.035,R],[.038,R-.007],[.044,R-.007],
    [.047,R],[.075,R],[.095,R-.01],[.117,.3],[.12,(.3+rim)/2],[.113,rim]] :
    [[-.108,R],[.083,R],[.118,.303],[.114,rim]];
  part(surface(section.map(([x,r])=>Array.from({length:n+1},(_,i)=>radial(x,r,i*2*Math.PI/n)))),0x191c21);
  if (rolling) {
    disk(-.034,rim+.009,.151,0x1b2129);
    disk(.046,rim-.038,.022,0x70767a);
    band(.1205,rim+.023,.1205,rim+.028,0x363b40);
    band(.103,rim-.023,.12,rim-.011,0x4e5762);
  } else {
    // 车外主要能看见制动盘与轮辐，内侧由轮拱内衬遮挡。
    part(new THREE.CircleGeometry(rim,n).rotateY(Math.PI/2).translate(.056,0,0),0x23282e);
    band(.056,rim-.004,.113,rim,0x59626b);
    if (!steel && style!=='blade') part(new THREE.CircleGeometry(.141,16).rotateY(Math.PI/2).translate(.064,0,0),0x596068);
    if (style==='blade') part(new THREE.BoxGeometry(.031,.144,.061).translate(.073,0,.15),0xb2221d);
  }
  const spokeStart=parts.length;
  band(.117,rim-.014,.119,rim+.002,style==='turbine' ? 0x727d87 : steel ? 0x9aa1a8 : 0xbcc6ce);
  if (steel) {
    // 冲压辐板从轮辋凹进去，再在轮毂四周鼓起，外圈开一圈通风孔。
    band(.104,.146,.09,rim-.006,0x9ca4ab);
    band(.113,.094,.104,.146,0xaab1b7);
    band(.09,.048,.113,.094,0x8a9299);
    for (let i=0;i<10;i++) {
      const a=i*Math.PI/5;
      part(new THREE.CircleGeometry(.0165,rolling ? 12 : 7).scale(1.25,.82,1).rotateY(Math.PI/2).rotateX(a)
        .translate(.103,.158*Math.cos(a),.158*Math.sin(a)),0x14171b);
    }
  }
  const count=steel ? 0 : style==='turbine' ? 9 : style==='spoke' ? 7 : 5;
  for (let i=0;i<count;i++) {
    const a=2*Math.PI*i/count;
    // 各段按半径、起止偏角和凸起深度定义，拉丝面与内侧深灰倒角分别着色。
    const spoke=(rows:[number,number,number,number][],color:number)=>part(surface(rows.map(
      ([r,l,h,x])=>[radial(x,r,a+l),radial(x,r,a+h)]),true),color);
    if (style==='turbine') {
      spoke([[.038,-.34,.34,.102],[.129,-.26,.16,.111],[rim,-.028,.398,.109]],0x191f27);
      spoke([[.048,-.35,-.04,.109],[.147,-.245,.018,.119],[rim,-.018,.14,.119]],0x909ba5);
    } else if (style==='blade') {
      spoke([[.044,-.39,.39,.096],[.142,-.256,.095,.107],[rim,-.32,.236,.113]],0x111720);
      spoke([[.042,-.35,.21,.105],[.146,-.246,-.042,.123],[rim,-.303,-.216,.121]],0xd1d6db);
      spoke([[.132,-.12,.04,.118],[rim,.123,.226,.12]],0x919eab);
    } else if (style==='split') {
      for (const s of [-1,1]) {
        spoke([[.042,s*.19-.193,s*.19+.193,.102],[.125,s*.18-.086,s*.18+.086,.117],
          [rim,s*.245-.053,s*.245+.053,.121]],s===1 ? 0xd5dce0 : 0x9eabb5);
      }
    } else {
      spoke([[.043,-.372,.372,.108],[rim,-.107,.107,.12]],0xc0c7ce);
    }
    if (rolling && style!=='spoke') {
      spoke([[.048,.26,.37,.093],[rim,.23,.294,.104]],0x4d5865);
    }
  }
  if (rolling) {
    disk(.084,.059,.051,0x434b53,20);
    disk(.11,.036,.015,0xb9c4ca,16);
    disk(.119,.026,.006,0x252c35,16);
    for (let i=0;i<5;i++) {
      const a=i*.4*Math.PI;
      part(new THREE.CylinderGeometry(.007,.007,.012,6).rotateZ(Math.PI/2)
        .translate(.113,.046*Math.cos(a),.046*Math.sin(a)),0x151920);
    }
  } else {
    part(new THREE.CircleGeometry(.059,10).rotateY(Math.PI/2).translate(.112,0,0),0x939da6);
    part(new THREE.CircleGeometry(.036,10).rotateY(Math.PI/2).translate(.114,0,0),0x212833);
  }
  if (!rolling) for (const p of parts.slice(spokeStart)) p.getAttribute('glow').array.fill(HUB_TAG);
  const wheel=mergeGeometries(parts)!;
  wheels.set(key,wheel);
  return wheel;
}

export function roadWheel(style:WheelStyle, bus:boolean, rolling=true) {
  if (!bus) return alloyWheel(style,rolling);
  const key='bus'+Number(rolling);
  let wheel=wheels.get(key);
  if (!wheel) {
    const k=BUS_RADIUS/TYRE_RADIUS;
    wheel=alloyWheel('steel',rolling).clone().scale(1.31,k,k);
    wheels.set(key,wheel);
  }
  return wheel;
}

export function fixedWheels(style: WheelStyle, axles=CAR_AXLES) {
  return placeWheels(roadWheel(style,axles===BUS_AXLES,false),axles);
}

function placeWheels(wheel:G, axles:typeof CAR_AXLES) {
  return [axles.front,axles.rear].flatMap(z=>[-1,1].map(s=>{
    const g=wheel.clone().rotateY(s>0 ? 0 : Math.PI).translate(s*axles.halfTrack,axles===BUS_AXLES ? BUS_RADIUS : TYRE_RADIUS,z);
    const tags=g.getAttribute('glow').array;
    for (let i=0;i<tags.length;i++) if (tags[i]===HUB_TAG) tags[i]+=z;
    return g;
  }));
}


/** 中距离省去胎沟和内侧，留一圈窄轮辋和会转动的简化轮辐。 */
export function simpleWheels(style: WheelStyle) {
  const r=RIM[style]-.006, n=style==='turbine' ? 9 : style==='spoke' ? 7 : 5;
  const disk=(radius:number,x:number,c:number)=>tag(new THREE.CircleGeometry(radius,12).rotateY(Math.PI/2).translate(x,0,0),c);
  const tyre=tag(new THREE.CylinderGeometry(TYRE_RADIUS,TYRE_RADIUS,.212,12,1,true).rotateZ(-Math.PI/2),0x171a1d);
  const rim=mergeGeometries([tyre,disk(TYRE_RADIUS,.106,0x171a1d),disk(r,.109,0xa3acb5),
    disk(r-.017,.112,0x242931),disk(.048,.116,0x949fab)])!;
  const point=(radius:number,a:number):Point=>[.115,radius*Math.cos(a),radius*Math.sin(a)];
  const blades=Array.from({length:n},(_,i)=>{
    const a=2*Math.PI*i/n, f=style==='turbine' ? .21 : -.1;
    return surface([[point(.025,a-.46),point(.025,a+.46)],[point(r,a+f-.087),point(r,a+f+.087)]],true);
  });
  const spokes=tag(mergeGeometries(blades)!,style==='turbine' ? 0x8994a1 : 0xbdc9d2,HUB_TAG);
  return placeWheels(mergeGeometries([rim,spokes])!,CAR_AXLES);
}
