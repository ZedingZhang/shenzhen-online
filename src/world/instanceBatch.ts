import * as THREE from 'three';
import { splitDepth } from '../engine/sceneGraph';

/** 静态街景的可见实例。仅移动一小段距离或街区装卸时更新。
 * 一批的几何体和材质都共享，扩容时只释放旧的实例缓冲。
 */
export class InstanceBatch {
  private mesh: THREE.InstancedMesh;
  private matrix = new THREE.Matrix4();
  private color = new THREE.Color();

  constructor(private parent: THREE.Group, private geo: THREE.BufferGeometry, private mat: THREE.Material,
      private shadow = true, capacity = 64, private tinted = false,
      private setup?: (m: THREE.InstancedMesh) => void) {
    this.mesh = this.create(capacity);
  }
  private create(n: number) {
    const m = new THREE.InstancedMesh(this.geo, this.mat, n);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.castShadow = m.receiveShadow = this.shadow;
    m.matrixAutoUpdate = m.frustumCulled = m.visible = false;
    m.count = 0;
    if (this.tinted) this.tint(m);
    splitDepth(m);
    this.setup?.(m);
    this.parent.add(m);
    return m;
  }
  /** 有没有实例颜色对应两套着色器。会上色的批次创建时就分配，免得第一次上色时重新编译。 */
  private tint(m: THREE.InstancedMesh) {
    if (m.instanceColor) return;
    this.tinted = true;
    m.setColorAt(0, this.color);
    m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    splitDepth(m);
    this.setup?.(m);
  }
  private grow(required = 0) {
    const old = this.mesh;
    let next = old.instanceMatrix.count * 2;
    while (next < required) next *= 2;
    const m = this.create(next);
    m.count = old.count;
    m.instanceMatrix.array.set(old.instanceMatrix.array);
    if (old.instanceColor) m.instanceColor!.array.set(old.instanceColor.array);
    old.removeFromParent();
    old.dispose();
    this.mesh = m;
  }
  begin() { this.mesh.count = 0; }
  add(x: number, y: number, z: number, yaw: number, color?: number, scale = 1) {
    if (this.mesh.count === this.mesh.instanceMatrix.count) this.grow();
    const m = this.mesh, i = m.count++, a = Math.sin(yaw) * scale, b = Math.cos(yaw) * scale;
    m.setMatrixAt(i, this.matrix.set(b,0,a,x, 0,1,0,y, -a,0,b,z, 0,0,0,1));
    if (color === undefined) return;
    this.tint(m);
    m.setColorAt(i, this.color.setHex(color));
  }
  /** 成组复制有实例颜色的地块，保留非等比缩放。父组只有水平平移。 */
  append(source: THREE.InstancedMesh, ox: number, oz: number) {
    if (source.count === 0) return;
    const end = this.mesh.count + source.count;
    if (end > this.mesh.instanceMatrix.count) this.grow(end);
    const m = this.mesh, a = m.instanceMatrix.array;
    this.tint(m);
    const matrices = source.instanceMatrix.array, colors = source.instanceColor!.array;
    a.set(source.count === source.instanceMatrix.count ? matrices : matrices.subarray(0,source.count*16), m.count*16);
    m.instanceColor!.array.set(source.count === source.instanceColor!.count ? colors : colors.subarray(0,source.count*3), m.count*3);
    for (let i = m.count*16+12; i < end*16; i += 16) {
      a[i] += ox;
      a[i+2] += oz;
    }
    m.count = end;
  }
  end() {
    const m = this.mesh;
    m.visible = m.count > 0;
    if (!m.visible) return;
    for (const attr of [m.instanceMatrix, m.instanceColor]) {
      if (!attr) continue;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, attr.itemSize * m.count);
      attr.needsUpdate = true;
    }
  }
}
