// 欢乐港湾「湾区之光」。轮盘、支架、全部观景舱各一次绘制。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { tag, loft, type G } from './geometry';
import { env } from './materials';
import { splitDepth } from '../engine/sceneGraph';

const N = 28, R = 56, PIVOT = R + 3.65, HUB = 66;
const STEEL = 0xe5ebed;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x,y,z);
const onRim = (angle: number, r: number, z: number) => V(Math.cos(angle) * r, Math.sin(angle) * r, z);
const feet = [-26,26].flatMap(x => [-13,13].map(z => V(x,0,z)));

function strut(a: THREE.Vector3, b: THREE.Vector3, r: number, sides = 5) {
  const d = b.clone().sub(a);
  return new THREE.CylinderGeometry(r,r,d.length(),sides,1,true)
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0,1,0), d.normalize()))
    .translate((a.x+b.x)*.5,(a.y+b.y)*.5,(a.z+b.z)*.5);
}

function structure(near: boolean) {
  const parts: G[] = [];
  for (const z of [-2.6,2.6]) {
    parts.push(tag(new THREE.TorusGeometry(R,.54,near ? 8 : 5,near ? 168 : 84).translate(0,0,z), STEEL, 1));
  }
  for (let i=0; i<N; i++) {
    const a = i * 2 * Math.PI/N, b = (i+1) * 2 * Math.PI/N;
    const s = i%2 ? -1 : 1;
    parts.push(tag(strut(onRim(a,2,s*4),onRim(a,R,s*2.6),.125,4), STEEL, 1));
    parts.push(tag(strut(onRim(a,R,-2.6),onRim(a,R,2.6),.25), STEEL));
    for (const side of [-1,1]) {
      const pivot = onRim(a,PIVOT,side*3.18);
      parts.push(tag(strut(onRim(a,R,side*2.6),pivot,.32),STEEL));
      if (!near) continue;
      parts.push(tag(strut(onRim(a+side*.058,R,side*2.6),pivot,.16),0xb5ceda));
      parts.push(tag(strut(onRim(a,R,side*2.6),onRim(b,R,-side*2.6),.085,4),STEEL));
      parts.push(tag(strut(onRim(a,2,side*3.8),onRim(b,R,side*2.6),.072,3),0xbfcfd7));
    }
  }
  parts.push(tag(new THREE.CylinderGeometry(3,3,10,20).rotateX(Math.PI/2), STEEL, 1));
  return mergeGeometries(parts)!;
}

function stands() {
  const parts: G[] = [];
  for (const p of feet) {
    parts.push(tag(strut(p,V(0,HUB,Math.sign(p.z)*4.5),1.42,12),STEEL));
    parts.push(tag(new THREE.CylinderGeometry(2.1,2.5,1.35,18).translate(p.x,.47,p.z),0x878f99));
    parts.push(tag(new THREE.CylinderGeometry(2.19,2.24,.14,18).translate(p.x,.91,p.z),0xb0e8fe,1));
  }
  return mergeGeometries(parts)!;
}

function cabin(near: boolean) {
  if (!near) return tag(new THREE.SphereGeometry(1,8,5).scale(2.18,2.12,3.16),0x91bfd1,2);
  const parts = [tag(loft([
    [-3.17,.82,-.85,.8],[-2.8,1.7,-1.64,1.58],[-1.6,2.1,-1.98,1.97],
    [1.6,2.1,-1.98,1.97],[2.8,1.7,-1.64,1.58],[3.17,.82,-.85,.8],
  ],.93,16),0x3e667e,3)];
  for (const z of [-1.64,0,1.64]) {
    parts.push(tag(new THREE.TorusGeometry(2,.082,5,20).scale(1.055,1,1).translate(0,0,z),STEEL));
  }
  for (const s of [-1,1]) {
    parts.push(tag(new THREE.SphereGeometry(1,12,5).scale(1.35,.29,2.6).translate(0,s*1.85,0),STEEL,2));
    parts.push(tag(new THREE.CylinderGeometry(.62,.62,.28,12).rotateX(Math.PI/2).translate(0,0,3.21*s),STEEL,2));
    parts.push(tag(new THREE.TorusGeometry(.73,.055,4,16).translate(0,0,s*3.24),0xdfffff,1));
    parts.push(tag(strut(V(s*2.1,-.24,-1.7),V(s*2.1,-.24,1.7),.058),0xb8cad1));
  }
  return mergeGeometries(parts)!;
}

function wheelMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .36, metalness: .36 });
  m.onBeforeCompile = shader => {
    shader.uniforms.uNight = env.uNight;
    shader.uniforms.uTime = env.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glow; uniform float uTime, uNight; varying vec3 vLed;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLed = vec3(0.);
        if (glow > .5) {
          if (glow < 1.5) {
            float a = .5 + .5 * sin(atan(position.y,position.x) * 3. - uTime * .48);
            vLed = mix(vec3(.075,.34,1.45),vec3(.55,1.22,1.3),a);
          } else if (glow < 2.5) vLed = vec3(1.35,.88,.48);
          else vLed = vec3(.45,.24,.135) * (.85 + .16 * position.y);
          vLed *= uNight;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLed;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vLed;');
  };
  return m;
}

export class Wheel {
  readonly group = new THREE.Group();
  private rings = [structure(false),structure(true)];
  private cabins = [cabin(false),cabin(true)];
  private mat = wheelMaterial();
  private rotor = new THREE.Mesh(this.rings[0],this.mat);
  private pods = new THREE.InstancedMesh(this.cabins[0],wheelMaterial(),N);
  private transform = new THREE.Matrix4();

  constructor() {
    this.group.position.set(-5830,3.3,-1770);
    this.group.rotation.y = .9;
    this.group.updateMatrix();
    this.rotor.position.y = this.pods.position.y = HUB;
    this.pods.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    splitDepth(this.pods);
    this.pods.boundingSphere = new THREE.Sphere(new THREE.Vector3(), PIVOT+4);
    this.group.add(this.rotor, this.pods, new THREE.Mesh(stands(), this.mat));
    this.update(0,this.group.position);
  }

  get supports() { return feet.map(p => p.clone().applyMatrix4(this.group.matrix)); }
  get clearings() {
    return [-24,-12,0,12,24].map(x => ({ ...V(x,0,0).applyMatrix4(this.group.matrix), r: 12 }))
      .concat(this.supports.map(p => ({ ...p, r: 6 })));
  }

  update(time: number, eye: THREE.Vector3) {
    const detail = eye.distanceToSquared(this.group.position) < 1150 ** 2 ? 1 : 0;
    this.rotor.geometry = this.rings[detail];
    this.pods.geometry = this.cabins[detail];
    const angle = this.rotor.rotation.z = time*.02;
    // 仅让舱轴沿圆周移动，舱底保持水平。
    for (let i=0; i<N; i++) {
      const a = angle + i * 2 * Math.PI/N;
      this.pods.setMatrixAt(i, this.transform.makeTranslation(Math.cos(a)*PIVOT, Math.sin(a)*PIVOT, 0));
    }
    this.pods.instanceMatrix.needsUpdate = true;
  }
}
