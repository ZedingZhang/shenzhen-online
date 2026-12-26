import * as THREE from 'three';

/**
 * WebGL 上下文丢失时，趁旧渲染器仍在，解除几何、材质和实例属性的 GPU 资源绑定。
 * 保留场景树、顶点数组和纹理源。重复引用的素材只处理一次，下一次渲染会自动上传。
 */
export function releaseScene(scene: THREE.Scene) {
  const geometry = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const maps = new Set<THREE.Texture>();
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Points ||
          o instanceof THREE.Line || o instanceof THREE.Sprite)) return;
    geometry.add(o.geometry);
    if (Array.isArray(o.material)) for (const m of o.material) materials.add(m);
    else materials.add(o.material);
    if (o.customDepthMaterial) materials.add(o.customDepthMaterial);
    if (o instanceof THREE.InstancedMesh) o.dispose();
    if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose();
  });
  for (const g of geometry) g.dispose();
  for (const m of materials) {
    for (const v of Object.values(m)) if (v instanceof THREE.Texture) maps.add(v);
    if (m instanceof THREE.ShaderMaterial) for (const u of Object.values(m.uniforms)) {
      if (u.value instanceof THREE.Texture) maps.add(u.value);
    }
    m.dispose();
  }
  for (const t of maps) if (!t.isRenderTargetTexture) t.dispose();
}
