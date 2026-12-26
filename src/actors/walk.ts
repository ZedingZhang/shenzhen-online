import * as THREE from 'three';
import { B } from './figure';
import { plantFoot } from './grip';
import { clamp, smooth } from '../util/math';

/** 人物局部坐标，+Z 向前；高度相对人物原点，已扣除身高缩放。 */
export type FootGround = (x: number, z: number) => number;
export const WALK_STRIDE = 1.35;
// 落点略偏向上坡侧，给低处的脚留出伸展余量，避免换脚时骨盆突然下沉。
export const STEP_SHIFT = .72, MAX_GRADE = .18;

// figure.ts 中脚踝在 (±.092, .07, -.008)，鞋底从 -.07 延伸到 .168。
const heel = -.062, toe = .176, ankle = .07, halfWidth = .045;
const target = () => ({ pos: new THREE.Vector3(), rot: new THREE.Quaternion() });
const left = target(), right = target(), sides = [1,-1] as const;
const v = new THREE.Vector3(), angles = new THREE.Euler();

function step(out: typeof left, side: number, t: number, w: number, shift: number, floor: FootGround) {
  // 支撑期鞋底在世界坐标中不动，后 42% 的周期抬脚摆回。先脚跟着地，再绕脚尖蹬离。
  const swing = clamp((t-.58)/.42);
  const z = -.008 + shift + w*WALK_STRIDE*(.24-t+smooth(0,1,swing)), x = side*.092;
  const lift = w*.067*Math.sin(Math.PI*swing)**2;
  const roll = w*(.68*(smooth(.37,.62,t)-smooth(.62,.88,t)) -
    .18*(1-smooth(0,.12,t)+smooth(.86,1,t)));
  const pitch = Math.atan(clamp((floor(x,z+toe)-floor(x,z+heel))/(toe-heel),-.5,.5));
  const bank = Math.atan(clamp((floor(x+halfWidth,z)-floor(x-halfWidth,z))/(2*halfWidth),-.4,.4)*Math.cos(pitch));
  out.rot.setFromEuler(angles.set(-pitch+roll,0,bank));
  const pivot = roll > 0 ? toe : heel;
  v.set(0,-ankle,pivot).applyQuaternion(out.rot);
  out.pos.set(x-v.x,0,z+pivot-v.z);

  // 坡顶或坡脚的两端可能分属不同地形三角形，按旋转后的鞋底重新校验接触高度。
  let y = -Infinity;
  for (let i=0; i<3; i++) for (let s=-1; s<=1; s+=2) {
    v.set(s*halfWidth,-ankle,heel+(toe-heel)*i/2).applyQuaternion(out.rot);
    y = Math.max(y, floor(out.pos.x+v.x,out.pos.z+v.z)-v.y);
  }
  out.pos.y = y+lift+.0015;
}

/** 用完整腿长限制骨盆高度，避免下坡时脚够不到地面。 */
export function walkFeet(bones: THREE.Bone[], phase: number, w: number, grade: number, floor: FootGround) {
  const cycle = phase/(2*Math.PI)+.75;
  const shift = STEP_SHIFT*w*grade;
  step(left,1,cycle-Math.floor(cycle),w,shift,floor);
  step(right,-1,cycle+.5-Math.floor(cycle+.5),w,shift,floor);
  const root = bones[B.root];
  const length = bones[B.shinL].position.length()+bones[B.footL].position.length()-.002;
  root.position.y = .92 - .05*w*Math.sin(phase-.19)**2;
  for (const side of sides) {
    const { pos } = side > 0 ? left : right;
    v.copy(bones[side > 0 ? B.legL : B.legR].position).applyQuaternion(root.quaternion);
    const reach = Math.sqrt(Math.max(0,length**2-(pos.x-v.x)**2-(pos.z-v.z)**2));
    root.position.y = Math.min(root.position.y,pos.y-v.y+reach);
  }
  for (const side of sides) {
    const { pos, rot } = side > 0 ? left : right;
    plantFoot(bones,side,pos.x,pos.y,pos.z);
    bones[side > 0 ? B.footL : B.footR].quaternion.multiply(rot);
  }
}
