import * as THREE from 'three';
import { smooth } from '../util/math';
import type { DriverResponse } from '../world/driverResponse';
import { B } from './figure';
import { holdAt } from './grip';
import type { Human } from './humanoid';

const phones=new WeakMap<Human,THREE.Mesh>();
const shell=new THREE.BoxGeometry(.075,.153,.013);
const screen=new THREE.PlaneGeometry(.066,.139);
const black=new THREE.MeshStandardMaterial({color:0x19202b,roughness:.42});
const lit=new THREE.MeshBasicMaterial({color:0x9cddff});
const ear=new THREE.Vector3(), palm=new THREE.Vector3();

export function hidePhone(h:Human) {
  const phone=phones.get(h);
  if (phone) phone.visible=false;
}

/** 在普通行走或站姿的基础上加手势。手机跟随耳朵，手再去够机身，换骨架时不留道具。 */
export function driverGesture(h:Human,response:DriverResponse) {
  const {phase,age}=response;
  if (phase==='demand') {
    const k=smooth(0,.28,age);
    const knock=Math.max(0,Math.cos(age*14))**2;
    h.bones[B.chest].rotation.x+=.19*k;
    h.bones[B.head].rotation.x+=.11*k;
    h.group.localToWorld(palm.set(-.13,1.27+.055*knock,.41+.17*knock));
    holdAt(h,-1,palm,k);
    h.group.localToWorld(palm.set(.31,1.39+.12*Math.sin(age*8),.36));
    holdAt(h,1,palm,k);
    return;
  }
  if (phase!=='call' && phase!=='reported') return;
  let phone=phones.get(h);
  if (!phone) {
    phone=new THREE.Mesh(shell,black);
    const display=new THREE.Mesh(screen,lit);
    display.position.z=.007;
    phone.add(display);
    phone.name='司机手机';
    h.group.add(phone);
    phones.set(h,phone);
  }
  const t=phase==='call' ? age : 1.1-age;
  const take=smooth(0,.25,t), lift=smooth(.5,.95,t);
  phone.visible=t>.12;
  h.bones[B.head].rotation.x+=take*(.55*(1-lift)+.08*Math.sin(7*age)*lift);
  h.bones[B.head].rotation.z-=.13*lift;
  h.bones[B.head].localToWorld(ear.set(-.099,.086,.032));
  h.group.worldToLocal(ear);
  phone.position.set(-.22,.91+.36*take,.1+.26*take).lerp(ear,lift);
  phone.position.x-=.12*Math.sin(lift*Math.PI);
  phone.rotation.set(.52*(1-lift),Math.PI*(1-.5*lift),-.24*lift,'YXZ');
  phone.localToWorld(palm.set(0,-.029,-.026));
  holdAt(h,-1,palm,take);
}
