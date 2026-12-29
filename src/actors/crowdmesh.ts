// 远处的人群：把走、跑、骑车等动作按帧烘焙成骨骼矩阵贴图，几百人只用几十次绘制。
import * as THREE from 'three';
import { umbrellaGeometry, umbrellaMaterial } from './umbrella';
import { Human, humanMaterial, strideOf, type Action } from './humanoid';
import { bikeLodGeometry } from './bike';
import { splitDepth } from '../engine/sceneGraph';
import { MAX_GRADE, STEP_SHIFT } from './walk';

export const CLIP = { walk: 0, run: 1, umbrella: 2, phone: 3, ride: 4 } as const;
const FRAMES = 32, BONES = 17, SPEC: [Action, number, 0 | 1][] = [['move', 1.4, 0], ['move', 3.4, 0], ['move', 1.4, 1], ['phone', 1.4, 0], ['ride', 4, 0]];

/** 直接拿近景人物的程序动画采样，远近动作完全一致 */
function bake(geo: THREE.BufferGeometry): THREE.DataTexture {
  const w = BONES * 3, data = new Float32Array(w * FRAMES * SPEC.length * 4);
  const flat = () => 0;
  SPEC.forEach(([action, speed, hold], c) => {
    const floor = c === CLIP.walk || c === CLIP.phone || c === CLIP.umbrella ? flat : undefined;
    const h = new Human(geo, 1), dt = action === 'ride' ? 1 / FRAMES : strideOf(speed) / speed / FRAMES; h.action = action; h.hold = hold;
    for (let i = -FRAMES * 3; i < FRAMES; i++) {
      h.pedal = (i / FRAMES) * Math.PI * 2; h.phase = ((i - 1) / FRAMES) * Math.PI * 2; h.update(dt, speed, floor); if (i < 0) continue;
      h.group.updateMatrixWorld(true); const m = new THREE.Matrix4(), e = m.elements;
      for (let b = 0; b < BONES; b++) { m.multiplyMatrices(h.bones[b].matrixWorld, h.mesh.skeleton.boneInverses[b]); for (let r = 0; r < 3; r++) data.set([e[r], e[r + 4], e[r + 8], e[r + 12]], ((c * FRAMES + i) * w + b * 3 + r) * 4); }
    }
  });
  const t = new THREE.DataTexture(data, w, FRAMES * SPEC.length, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t;
}
const HEAD = /* glsl */ `#include <common>
  uniform highp sampler2D tBone; attribute vec4 anim; attribute vec4 skinIndex, skinWeight;
  mat4 boneAt(float b){ float f = fract(anim.y) * ${FRAMES}.; int i = int(f), c = int(anim.x + .5) * ${FRAMES}, x = int(b + .5) * 3, a = c + i, n = c + (i + 1) % ${FRAMES}; float t = f - float(i);
    vec4 r0 = mix(texelFetch(tBone, ivec2(x, a), 0), texelFetch(tBone, ivec2(x, n), 0), t), r1 = mix(texelFetch(tBone, ivec2(x + 1, a), 0), texelFetch(tBone, ivec2(x + 1, n), 0), t), r2 = mix(texelFetch(tBone, ivec2(x + 2, a), 0), texelFetch(tBone, ivec2(x + 2, n), 0), t);
    return transpose(mat4(r0, r1, r2, vec4(0., 0., 0., 1.))); }
  mat4 pose(){ return boneAt(skinIndex.x) * skinWeight.x + boneAt(skinIndex.y) * skinWeight.y; }
  vec3 onSlope(vec3 p){
    float leg = 1. - smoothstep(.16, .88, position.y);
    p.z += leg * ${STEP_SHIFT} * clamp(anim.w, -${MAX_GRADE}, ${MAX_GRADE});
    p.y += leg * dot(anim.zw, p.xz);
    return p;
  }`;

export class CrowdMesh {
  group = new THREE.Group(); private n: number; private body: THREE.InstancedMesh[]; private anim: THREE.InstancedBufferAttribute[]; private bikes: THREE.InstancedMesh[]; private umb: THREE.InstancedMesh; private m = new THREE.Matrix4(); private o = new THREE.Matrix4(); private c = new THREE.Color();
  /** geos 是中景模型，far 是更简的远景模型（不投影子），两组外观一一对应 */
  constructor(geos: THREE.BufferGeometry[], far: THREE.BufferGeometry[], caps: number[], total: number, rig: THREE.BufferGeometry) {
    this.n = geos.length; geos = [...geos, ...far]; caps = [...caps, ...caps];
    const tBone = { value: bake(rig) }, mat = humanMaterial(true), base = mat.onBeforeCompile;
    mat.onBeforeCompile = (s, r) => { base.call(mat, s, r); s.uniforms.tBone = tBone; s.vertexShader = s.vertexShader.replace('#include <common>', HEAD).replace('#include <beginnormal_vertex>', 'mat4 bM = pose(); vec3 objectNormal = mat3(bM) * normal;').replace('#include <begin_vertex>', 'vec3 transformed = onSlope((bM * vec4(position, 1.)).xyz);'); }; mat.customProgramCacheKey = () => 'crowd';
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); depth.onBeforeCompile = (s) => { s.uniforms.tBone = tBone; s.vertexShader = s.vertexShader.replace('#include <common>', HEAD).replace('#include <begin_vertex>', 'vec3 transformed = onSlope((pose() * vec4(position, 1.)).xyz);'); }; depth.customProgramCacheKey = () => 'crowdDepth';
    const setup = (m: THREE.InstancedMesh) => { m.count = 0; m.frustumCulled = false; m.castShadow = m.receiveShadow = true; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); return m; };
    this.anim = caps.map((n) => new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute);
    this.body = geos.map((g, k) => { g.setAttribute('anim', this.anim[k]); const m = setup(new THREE.InstancedMesh(g, mat, Math.max(1, caps[k]))); m.customDepthMaterial = depth; if (k >= this.n) m.castShadow = false; return m; });
    const bg = bikeLodGeometry(), bm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.35 }); this.bikes = [0, 1].map((f) => { const m = setup(new THREE.InstancedMesh(bg, bm, total)); if (f) m.castShadow = false; return m; });
    this.umb = setup(new THREE.InstancedMesh(umbrellaGeometry(false), umbrellaMaterial(), total));
    for (const m of [...this.bikes, this.umb]) { m.setColorAt(0, this.c.set(0xffffff)); splitDepth(m); }
  }
  begin() { for (const m of this.body) m.count = 0; for (const m of this.bikes) m.count = 0; this.umb.count = 0; }
  private at(x: number, y: number, z: number, yaw: number, s: number) { return this.m.makeRotationY(yaw).multiply(this.o.makeScale(s, s, s)).setPosition(x, y, z); }
  person(k: number, far: boolean, x: number, y: number, z: number, yaw: number, s: number,
         clip: number, phase: number, across = 0, along = 0) {
    if (far) k += this.n;
    const b = this.body[k], i = b.count++;
    b.setMatrixAt(i, this.at(x, y, z, yaw, s));
    this.anim[k].setXYZW(i, clip, phase / (Math.PI * 2), across, along);
  }
  addBike(far: boolean, x: number, y: number, z: number, yaw: number, s: number, col: number) { const b = this.bikes[far ? 1 : 0], i = b.count++; b.setMatrixAt(i, this.at(x, y, z, yaw, s)); b.setColorAt(i, this.c.set(col)); }
  addUmbrella(x: number, y: number, z: number, yaw: number, s: number, col: number) { const i = this.umb.count++; this.umb.setMatrixAt(i, this.at(x, y, z, yaw, s)); this.umb.setColorAt(i, this.c.set(col)); }
  end() { this.body.forEach((m, k) => { m.visible = m.count > 0; if (m.count) m.instanceMatrix.needsUpdate = this.anim[k].needsUpdate = true; }); for (const m of [...this.bikes, this.umb]) { m.visible = m.count > 0; if (m.count) m.instanceMatrix.needsUpdate = m.instanceColor!.needsUpdate = true; } }
}
