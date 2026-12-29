import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { G } from './geometry';
import { CAR_SIZE, type CarType } from './vehicleSize';

export const DOOR_ANGLE=1.22;

// 普通车门的铰链在前缘，公交从右前方的双开门上下车。
export function hinge(type:CarType) {
  return type==='van' ? 1.79 : type==='bus' ? 4.306 : .937;
}

/** 车门接缝处的三角面不共享顶点。每面整体标记，开门时不会拉长相邻的车身。 */
export function doorPanel(g:G,side:number,from=-Infinity,to=Infinity) {
  const p=g.attributes.position;
  const a=new Int8Array(p.count);
  for (let i=0;i<p.count;i+=3) {
    const z=(p.getZ(i)+p.getZ(i+1)+p.getZ(i+2))/3;
    if (z>from && z<to) a.fill(side,i,i+3);
  }
  g.setAttribute('door',new THREE.Int8BufferAttribute(a,1));
  return g;
}

export function joinPanels(parts:G[]) {
  for (const p of parts) if (!p.attributes.door)
    p.setAttribute('door',new THREE.Int8BufferAttribute(new Int8Array(p.attributes.position.count),1));
  return mergeGeometries(parts)!;
}

/** 门板和车损都在车身局部空间里计算。共用模型的车各自持有门角。 */
export class Door {
  readonly value=new THREE.Vector4();
  constructor(private type:CarType) {}
  open(side:number,amount:number) {
    if (!amount) this.value.set(0,0,1,0);
    else if (this.type==='bus') this.value.set(-2,0,amount,0);
    else {
      const a=side*amount*DOOR_ANGLE;
      this.value.set(side*(CAR_SIZE[this.type][1]-.033),hinge(this.type),Math.cos(a),Math.sin(a));
    }
  }
}

// 开门变换放在凹陷之后。渲染和阴影通道共用，法线只旋转不平移。
export function animateDoor(shader:THREE.WebGLProgramParametersWithUniforms,door:Door) {
  shader.uniforms.uDoor=door;
  shader.vertexShader=shader.vertexShader.replace('#include <common>',`#include <common>
    uniform vec4 uDoor;
    attribute float door;
    vec2 swing(vec2 p) { return mat2(uDoor.z,uDoor.w,-uDoor.w,uDoor.z)*p; }`)
    .replace('#include <beginnormal_vertex>',`#include <beginnormal_vertex>
      if (uDoor.x*door>0. && abs(door)<1.5) objectNormal.xz=swing(objectNormal.xz);`)
    .replace('#include <project_vertex>',`
      if (uDoor.x*door>0.) {
        if (abs(door)>1.5) transformed.xz+=vec2(-.125,(door+2.5)*1.15)*uDoor.z;
        else transformed.xz=uDoor.xy+swing(transformed.xz-uDoor.xy);
      }
      #include <project_vertex>`);
}
