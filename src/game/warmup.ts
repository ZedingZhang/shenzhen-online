// 着色器要到物体第一次画出来才会编译，每一种都会让主线程停住一两百毫秒。
// 上车、撑伞、走近店门这些迟早会遇到的东西，各留一份样本，标题界面时就在后台编好。
import * as THREE from 'three';
import { helmet } from '../actors/helmet';
import { Ride } from '../actors/player';
import { umbrellaGeometry, umbrellaMaterial } from '../actors/umbrella';
import type { MetroEntrances } from '../world/transit';
import { CarPool } from '../world/vehicles';

/** 样本要一直留着。车辆收走时会销毁自己的材质，没有别处引用的着色器程序会随之删除，下次又要重编。 */
export function rareModels(entrances: MetroEntrances) {
  const group = new THREE.Group();
  for (const kind of ['car','bike','scooter'] as const) {
    group.add(new Ride(kind,kind === 'scooter' ? 'scooter' : 'sedan',0xffffff).group);
  }
  // 车流和路边车共用受损材质，被撞之后才创建。
  const dented = new CarPool(['sedan'],1), eye = new THREE.Vector3();
  dented.begin(eye);
  dented.add('sedan',0,0,0,0,0,0,0xffffff,true,false,1,{ depth:[.1,0,0,0], at:[0,0,0,0] });
  dented.end();
  const umbrella = new THREE.Mesh(umbrellaGeometry(true),umbrellaMaterial());
  umbrella.castShadow = umbrella.receiveShadow = true;
  group.add(dented.group,umbrella,helmet(),entrances.build('','',[]));
  return group;
}

/** 黑场里把样本真正画一遍，补上编译接口覆盖不到的阴影着色器，几何体和贴图也一并上传。 */
export function drawOnce(scene: THREE.Scene, group: THREE.Group, at: THREE.Vector3, render: () => void) {
  const culled: THREE.Object3D[] = [];
  group.traverse(o => {
    if (o.frustumCulled) culled.push(o);
    o.frustumCulled = false;
  });
  group.position.copy(at);
  scene.add(group);
  group.updateMatrixWorld(true);
  try { render(); }
  finally {
    scene.remove(group);
    for (const o of culled) o.frustumCulled = true;
  }
}
