// 减少每帧遍历场景和切换着色器的固定开销。
import * as THREE from 'three';

/** 整个分支隐藏时不更新它的矩阵。重新显示的那一帧，画之前会照常算好。自身必须留在原点。 */
export function skipHidden<T extends THREE.Object3D>(root: T): T {
  root.updateMatrixWorld = force => {
    for (const child of root.children) if (child.visible) child.updateMatrixWorld(force);
  };
  return root;
}

/** 放街区、桥梁这类装入后不再移动的网格。几千个节点不必每帧走一遍，由装入的一方算好矩阵。 */
export function staticGroup() {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.updateMatrixWorld = () => {};
  return group;
}

const depths = new Map<string,THREE.MeshDepthMaterial>();
/** three.js 默认让所有物体共用一份影子材质。普通、实例化、带实例颜色和蒙皮的物体交替绘制时，
 * 每次都要重新查找着色器。按类型各用一份，就不会来回切换。普通物体仍用默认的那份。 */
export function splitDepth(mesh: THREE.Mesh) {
  const kind = mesh instanceof THREE.SkinnedMesh ? 'skin' :
    mesh instanceof THREE.InstancedMesh ? mesh.instanceColor ? 'tinted' : 'instanced' : '';
  if (!kind) return;
  let m = depths.get(kind);
  if (!m) depths.set(kind,m = new THREE.MeshDepthMaterial());
  mesh.customDepthMaterial = m;
}
