// 受撞时仍使用行人原来的骨架。物理层给出骨盆、旋转轴和腾空轨迹，四肢随受力方向收放。
import * as THREE from 'three';
import { clamp, lerp, smooth } from '../util/math';
import { hipClearance, type Walker } from '../world/pedestrianPhysics';
import type { City } from '../world/city';
import { B } from './figure';
import type { Human } from './humanoid';
import { footGround } from './walk';

const axis = new THREE.Vector3(), sample = new THREE.Vector3();
const pivot = new THREE.Vector3();
const target = new THREE.Quaternion(), angles = new THREE.Euler(0,0,0,'YXZ');

/** 在每个关节下方采样。斜坡上倒地不能只按骨盆所在点的高度托住整个身体。 */
function support(h: Human, p: Walker, city: City, settle: number, helmet: boolean) {
  const bones = h.bones, scale = h.group.scale.y, r = p.reaction!;
  h.group.updateMatrixWorld(true);
  let correction = -Infinity;
  const offset = (bone:number, radius:number, y=0, z=0, x=0) => {
    sample.set(x,y,z).applyMatrix4(bones[bone].matrixWorld);
    const ground = city.heightAt(sample.x,sample.z,p.y);
    const floor = Math.abs(ground-p.y)<.52 ? ground : p.y;
    const height = r.support ? Math.max(floor,r.hip-hipClearance(r,scale)) : floor;
    return height+radius*scale-sample.y;
  };
  const test = (bone:number, radius:number, y=0, z=0, x=0) => {
    correction = Math.max(correction,offset(bone,radius,y,z,x));
  };
  test(B.head,.155,.135); test(B.chest,.145,.09); test(B.root,.16);
  if (helmet) {
    test(B.head,.164,.139,-.012);
    test(B.head,.016,.17,.18);
    test(B.head,.017,.17,.133,.106);
    test(B.head,.017,.17,.133,-.106);
  }
  for (const i of [0,3]) {
    if (h.mesh.geometry.userData.backpack) {
      const side = i===0 ? 1 : -1;
      test(B.chest,.041,-.18,-.252,side*.075);
      test(B.chest,.045,.085,-.18,side*.085);
    }
    test(B.legL+i,.09); test(B.shinL+i,.078);
    test(B.footL+i,.04,-.024,-.025); test(B.footL+i,.036,-.026,.146);
    for (const x of [-.025,.025]) {
      test(B.footL+i,.016,-.054,-.048,x);
      test(B.footL+i,.016,-.054,.169,x);
    }
  }
  // 躯干先落稳，肩关节再绕水平轴转动，让手掌贴上坡面，避免一只手撑起整个身体。
  const base = correction;
  for (const i of [0,3]) {
    if (settle>0) {
      const arm = bones[B.armL+i];
      const dy = offset(B.handL+i,.049,-.11)-base;
      sample.sub(pivot.setFromMatrixPosition(arm.matrixWorld));
      const length = sample.length();
      const from = Math.asin(clamp(sample.y/length,-1,1));
      const to = Math.asin(clamp((sample.y+dy)/length,-1,1));
      axis.set(-sample.z,0,sample.x);
      if (axis.lengthSq()>1e-5) {
        arm.parent!.getWorldQuaternion(target).invert();
        axis.normalize().applyQuaternion(target);
        arm.quaternion.premultiply(target.setFromAxisAngle(axis,clamp(to-from,-.78,.78)*settle));
        arm.updateMatrixWorld(true);
      }
    }
    test(B.armL+i,.085); test(B.foreL+i,.06); test(B.handL+i,.049,-.11);
  }
  const down = r.grounded || r.support || r.rise>0;
  bones[B.root].position.y += Math.max(down ? -.15 : 0,correction)/scale;
}

export function impactPose(h: Human, p: Walker, city: City, dt: number, helmet = false) {
  const r = p.reaction!, yaw = p.yaw ?? 0, scale = h.group.scale.y;
  const forward = Math.cos(r.heading-yaw), side = Math.sin(r.heading-yaw);
  const stumble = r.kind==='stumble', speed = Math.hypot(p.vx,p.vz);
  const g = h.group, b = h.bones;
  g.position.set(p.x,p.y,p.z);
  g.rotation.set(0,yaw,0);
  h.action = 'move'; h.hold = 0; h.bracing = false;
  h.lookYaw = h.lookPitch = 0;
  const floor = footGround(city,p,yaw,scale);
  h.update(dt,stumble ? Math.min(speed,3.4) : 0,floor);
  const blend = (i:number,x:number,y:number,z:number,w:number) => {
    target.setFromEuler(angles.set(x,y,z));
    b[i].quaternion.slerp(target,w);
  };
  if (stumble) {
    // 重心失衡时跨步找支撑，手臂反向摆开，脚底仍走正常坡面 IK。
    const w = smooth(0,.09,r.age)*(1-smooth(.32,.69,r.age));
    const sway = Math.sin(13*r.age)*w;
    blend(B.spine,r.tilt*forward,.16*sway,-side*r.tilt+.1*sway,w);
    blend(B.head,-.14*forward,-.38*side,0,w);
    for (const s of [1,-1]) {
      const i = s===1 ? B.armL : B.armR;
      blend(i,-.43+.38*s*sway,0,s*(.95+.32*side*s),w);
      blend(i+1,-.66-.21*s*sway,0,0,w);
    }
    return;
  }

  // 以骨盆为轴倾倒，角色原本的朝向决定是向前扑、向后仰还是侧翻。
  const up = r.rise;
  const weight = Math.max(smooth(0,.14,r.age),smooth(.25,.7,r.tilt))*(1-smooth(.7,1,up));
  const flight = smooth(.025,.55,r.hip-p.y-hipClearance(r,scale))*(1-smooth(0,.2,r.down));
  const prone = Math.max(0,forward), back = Math.max(0,-forward);
  const flat = smooth(.55,1.5,r.tilt), tuck = Math.sin(Math.PI*up);
  const swing = Math.sin(r.age*7+r.spin)*flight;
  const settle = smooth(.02,.5,r.down)*(1-smooth(0,.35,up));
  const slope = floor(side*.52,forward*.52)-floor(-side*.52,-forward*.52);
  g.position.y += Math.max(0,r.hip-p.y-.93*scale);
  const root = b[B.root];
  root.position.y = lerp(root.position.y,(r.hip-g.position.y)/scale,weight);
  axis.set(forward,0,-side);
  // 仰卧时背包垫高了肩背，重心向脚跟一侧倾斜，避免整个人平移到空中。
  const bag = h.mesh.geometry.userData.backpack;
  const incline = (bag ? .12*back : 0)-.075*prone*settle;
  root.quaternion.setFromAxisAngle(axis,r.tilt-(Math.atan(slope/1.04)+incline)*flat*(1-flight));
  blend(B.spine,(.08+.1*back)*(1-.6*settle)+tuck*(.34+.38*back),.12*swing,.1*side,weight);
  blend(B.chest,(.07-(bag ? .24 : .14)*settle)*back+.24*tuck,.12*side+.16*swing,.16*side*tuck,weight);
  blend(B.neck,-.17*prone+(.08-.33*settle)*back,0,0,weight);
  blend(B.head,-.17*prone+(.12-.25*settle)*back,.95*prone*flat*r.side+.12*swing,.08*side,weight);
  for (const s of [1,-1]) {
    const arm = s===1 ? B.armL : B.armR, leg = s===1 ? B.legL : B.legR;
    const lower = Math.max(0,side*s)*flat;
    const reach = lerp(.3+.47*flat+.6*flight+.22*s*swing,.44+.08*s,settle);
    const shoulder = lerp(.15*prone-.42*back-.9*lower-.68*flight+.25*s*swing,.14*prone+.07*back-.5*lower,settle);
    blend(arm,shoulder-.32*tuck,.1*s,s*(reach*(1-lower)-.23*lower),weight);
    blend(arm+1,lerp(-.28-.78*lower-.57*flight+.22*s*swing,-.15-.22*prone,settle)-.85*tuck,0,0,weight);
    const bend = lerp(.22+.2*(s*r.side+1)+.65*flight+.33*s*swing,.12+.21*(s*r.side+1),settle);
    const hip = lerp(-.54*bend*(1-prone)-.24*flight+.06*prone,-.5*bend+.08*back-.03*prone,settle);
    blend(leg,hip-1.3*tuck,.12*s*flat,s*(.12-.22*lower+.11*flight),weight);
    blend(leg+1,clamp(bend+1.68*tuck,.08,2.38),0,0,weight);
    blend(leg+2,-.27*bend-.46*tuck+.15*flight,0,0,weight);
  }
  support(h,p,city,settle*flat,helmet);
}
