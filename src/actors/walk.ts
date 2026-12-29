import * as THREE from 'three';
import { B } from './figure';
import { plantFoot } from './grip';
import { clamp, lerp, smooth } from '../util/math';
import type { City } from '../world/city';

/** 人物局部坐标，+Z 向前；高度相对人物原点，已扣除身高缩放。 */
export type FootGround = (x: number, z: number) => number;
export function footGround(city: City, pos: { x: number; y: number; z: number }, yaw: number,
                           scale: number, ground = city.heightAt(pos.x,pos.z,pos.y)): FootGround {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  return (dx,dz) => {
    const y = city.heightAt(pos.x+scale*(dx*cos+dz*sin),pos.z+scale*(dz*cos-dx*sin),ground);
    // 保留路缘和身体缓动带来的高度差，排除桥下道路等不在同一层的采样点。
    return ((Math.abs(y-ground) > .32 ? ground : y)-pos.y)/scale;
  };
}

export const runWeight = (speed: number) => clamp((speed-2.4)/2.2);
export const strideOf = (speed: number) => lerp(1.35,3,runWeight(speed));
// 落点略偏向上坡侧，给低处的脚留出伸展余量，避免换脚时骨盆突然下沉。
export const STEP_SHIFT = .72, MAX_GRADE = .18;

// figure.ts 中脚踝在 (±.092, .07, -.008)，鞋底从 -.07 延伸到 .168。
const heel = -.062, toe = .176, ankle = .07, halfWidth = .045;
const target = () => ({ pos: new THREE.Vector3(), rot: new THREE.Quaternion(), lift: 0 });
const left = target(), right = target(), sides = [1,-1] as const;
const v = new THREE.Vector3(), angles = new THREE.Euler();

function soleHeight(out: typeof left, floor: FootGround, x: number, z: number, rise = 0) {
  v.set(x,rise-ankle,z).applyQuaternion(out.rot);
  return floor(out.pos.x+v.x,out.pos.z+v.z)-v.y;
}

function step(out: typeof left, side: number, t: number, w: number, shift: number, floor: FootGround,
              stride: number, run: number, stanceWidth=.092) {
  // 支撑期后移的距离等于身体前进的距离。跑步主要延长腾空和摆腿时间，不能把腿拉到步幅那么长。
  const stance = lerp(.783,.87,run)/stride;
  const swing = clamp((t-stance)/(1-stance));
  // 收腿再前摆，避免脚在腾空时伸得太远，把骨盆向下拽。
  const sweep = smooth(0,1,swing) + 5*run*(.5-swing)*(swing*(1-swing))**2;
  const z = -.008 + shift + w*(lerp(.324,.30,run)+stride*(sweep-t)), x = side*stanceWidth;
  const arc = Math.sin(Math.PI*swing);
  const lift = w*lerp(.067*arc*arc,arc*(.6+.4*arc)*(.23+.065*Math.cos(Math.PI*swing)),run);
  // 快跑时更早蹬地，脚跟抬高后再向前摆腿。
  const push = stance+lerp(.04,.09,run);
  const roll = w*(lerp(.68,1.32,run)*(smooth(lerp(.37,.105,run),push,t)-smooth(push+.14*run,lerp(.88,.85,run),t)) -
    lerp(.18,.09,run)*(1-smooth(0,lerp(.12,.07,run),t)+smooth(.86,1,t)));
  const pitch = Math.atan(clamp((floor(x,z+toe)-floor(x,z+heel))/(toe-heel),-.5,.5));
  const bank = Math.atan(clamp((floor(x+halfWidth,z)-floor(x-halfWidth,z))/(2*halfWidth),-.4,.4)*Math.cos(pitch));
  out.rot.setFromEuler(angles.set(-pitch+roll,0,bank));
  const pivot = roll > 0 ? toe : heel;
  v.set(0,-ankle,pivot).applyQuaternion(out.rot);
  out.pos.set(x-v.x,0,z+pivot-v.z);

  // 同一平面只需检查四角。若鞋底跨过凸起的坡顶，再沿边缘细分，找到两块坡面交线处的最高点。
  const a = soleHeight(out,floor,-halfWidth,heel), b = soleHeight(out,floor,halfWidth,heel);
  const c = soleHeight(out,floor,-halfWidth,toe), d = soleHeight(out,floor,halfWidth,toe);
  const mid = soleHeight(out,floor,0,(heel+toe)/2);
  let y = Math.max(a,b,c,d,mid);
  if (mid > (a+b+c+d)/4+.00025) {
    for (const side of sides) {
      for (let i=1; i<20; i++) y = Math.max(y,soleHeight(out,floor,side*halfWidth,lerp(heel,toe,i/20)));
      for (let i=1; i<8; i++) y = Math.max(y,soleHeight(out,floor,halfWidth*(i/4-1),side>0 ? toe : heel));
    }
  }
  if (roll > .55) {
    // 冲刺蹬地时，鞋底前缘上翘的包边也可能先碰到地面。
    y = Math.max(y,soleHeight(out,floor,0,toe+.009,.006));
  }
  out.lift = lift;
  out.pos.y = y+lift+.0015;
}

/** 下蹲发力，双脚一前一后撑住身体。骨盆可以向前探，足底仍按坡面定位。 */
export function braceFeet(bones:THREE.Bone[],floor:FootGround,weight:number,retreat=0) {
  for (const side of sides) {
    const out=side>0 ? left : right;
    // 后脚先撤、前脚再跟。用骨盆后移量抵消支撑脚的滑动，摆动脚留出离地高度。
    const swing=side>0 ? smooth(.34,1,retreat) : smooth(0,.66,retreat);
    const shift=side*.135*weight+.68*(retreat-swing);
    step(out,side,0,0,shift,floor,1,0,.092+.073*weight);
    const {pos,rot}=out;
    pos.y+=.085*Math.sin(Math.PI*swing);
    plantFoot(bones,side,pos.x,pos.y,pos.z);
    bones[side>0 ? B.footL : B.footR].quaternion.multiply(rot);
  }
}

/** 从踏板收脚到站立。插值脚踝位置再反解膝盖，低座椅起身时鞋底也不会扫进路面。 */
export function stepOutFeet(bones:THREE.Bone[],floor:FootGround,scale:number,lift:number,t:number) {
  for (const side of sides) {
    const out=side>0 ? left : right;
    const k=smooth(.08,.84,t), pedal=(side>0 ? .686 : .708)/scale;
    step(out,side,0,0,(pedal+.008)*(1-k),floor,1,0);
    const {pos,rot}=out;
    const x=lerp((side>0 ? .127 : -.046)/scale,pos.x,k);
    const y=lerp((-.116-lift)/scale,pos.y,k);
    plantFoot(bones,side,x,Math.max(y,pos.y),pos.z);
    bones[side>0 ? B.footL : B.footR].quaternion.multiply(rot);
  }
}

/** 用完整腿长限制骨盆高度，避免下坡时脚够不到地面。 */
export function walkFeet(bones: THREE.Bone[], phase: number, w: number, grade: number, floor: FootGround, speed: number) {
  const stride = strideOf(speed), run = runWeight(speed);
  const cycle = phase/(2*Math.PI)+.75;
  const shift = STEP_SHIFT*w*grade;
  step(left,1,cycle-Math.floor(cycle),w,shift,floor,stride,run);
  step(right,-1,cycle+.5-Math.floor(cycle+.5),w,shift,floor,stride,run);
  const root = bones[B.root];
  const length = bones[B.shinL].position.length()+bones[B.footL].position.length()-.002;
  root.position.set(0,lerp(.92,.905,run) - w*lerp(.05,.086,run)*Math.sin(phase-lerp(.19,.88,run))**2,0);
  for (const side of sides) {
    const { pos, lift } = side > 0 ? left : right;
    v.copy(bones[side > 0 ? B.legL : B.legR].position).applyQuaternion(root.quaternion);
    const reach = Math.sqrt(Math.max(0,length**2-(pos.x-v.x)**2-(pos.z-v.z)**2));
    // 支撑腿必须够到路面。摆动腿允许收回到可及范围，避免快跑时头部随每次抬脚突然下沉。
    root.position.y = Math.min(root.position.y,pos.y-v.y+reach+2*lift);
  }
  for (const side of sides) {
    const { pos, rot } = side > 0 ? left : right;
    plantFoot(bones,side,pos.x,pos.y,pos.z);
    bones[side > 0 ? B.footL : B.footR].quaternion.multiply(rot);
  }
}
