// 手掌随车把或伞柄定位。用两段骨长求肩、肘角，保留胸椎的前倾和呼吸。
import * as THREE from 'three';
import { B } from './figure';
import { clamp } from '../util/math';

const chest = new THREE.Matrix4(), back = new THREE.Quaternion();
const axis = new THREE.Vector3(), pole = new THREE.Vector3(), elbow = new THREE.Vector3();
const rest = new THREE.Vector3(), dir = new THREE.Vector3();
const down = new THREE.Vector3(0, -1, 0), palm = .064;

/** 目标在人物局部坐标内，+x 是人物左手。向身体两侧弯曲肘部，避免瞬间反折。 */
export function grip(bones: THREE.Bone[], side: number, x: number, y: number, z: number, wrist?: THREE.Quaternion) {
  const arm = bones[side > 0 ? B.armL : B.armR];
  const fore = bones[side > 0 ? B.foreL : B.foreR];
  const hand = bones[side > 0 ? B.handL : B.handR];
  chest.identity();
  for (let i = B.root; i <= B.chest; i++) {
    bones[i].updateMatrix();
    chest.multiply(bones[i].matrix);
  }
  chest.invert();
  axis.set(x,y,z).applyMatrix4(chest).sub(arm.position);
  const a = fore.position.length(), b = hand.position.length() + (wrist ? 0 : palm);
  const distance = clamp(axis.length(), Math.abs(a-b) + .001, a + b - .001);
  axis.normalize();
  const reach = .5 * (distance + (a*a - b*b) / distance);
  const bend = Math.sqrt(Math.max(0, a*a - reach*reach));
  pole.set(side * .4, -.7, -.8);
  pole.addScaledVector(axis, -pole.dot(axis)).normalize();
  elbow.copy(axis).multiplyScalar(reach).addScaledVector(pole, bend);
  dir.copy(axis).multiplyScalar(distance).sub(elbow).normalize();
  arm.quaternion.setFromUnitVectors(rest.copy(fore.position).normalize(), elbow.normalize());
  back.copy(arm.quaternion).invert();
  fore.quaternion.setFromUnitVectors(down, dir.applyQuaternion(back));
  if (wrist) {
    // 目标是手腕而非掌心，抵消肩肘旋转，让蜷拢的手指始终贴着方向盘。
    hand.quaternion.copy(fore.quaternion).invert().multiply(back);
    hand.quaternion.multiply(back.setFromRotationMatrix(chest)).multiply(wrist);
  } else hand.quaternion.identity();
}

/** 脚腕定位在踏板上方，膝盖向前略向外，脚底在车身局部空间内保持水平。 */
export function plantFoot(bones: THREE.Bone[], side: number, x: number, y: number, z: number) {
  const root = bones[B.root], thigh = bones[side > 0 ? B.legL : B.legR];
  const shin = bones[side > 0 ? B.shinL : B.shinR], foot = bones[side > 0 ? B.footL : B.footR];
  back.copy(root.quaternion).invert();
  axis.set(x,y,z).sub(root.position).applyQuaternion(back).sub(thigh.position);
  const a = shin.position.length(), b = foot.position.length();
  const distance = clamp(axis.length(), Math.abs(a-b)+.001, a+b-.001);
  axis.normalize();
  const reach = .5 * (distance + (a*a-b*b)/distance);
  pole.set(side*.16,0,1).applyQuaternion(back);
  pole.addScaledVector(axis,-pole.dot(axis)).normalize();
  elbow.copy(axis).multiplyScalar(reach).addScaledVector(pole, Math.sqrt(Math.max(0,a*a-reach*reach)));
  dir.copy(axis).multiplyScalar(distance).sub(elbow).normalize();
  thigh.quaternion.setFromUnitVectors(rest.copy(shin.position).normalize(),elbow.normalize());
  back.copy(thigh.quaternion).invert();
  shin.quaternion.setFromUnitVectors(rest.copy(foot.position).normalize(),dir.applyQuaternion(back));
  foot.quaternion.copy(root.quaternion).multiply(thigh.quaternion).multiply(shin.quaternion).invert();
}
