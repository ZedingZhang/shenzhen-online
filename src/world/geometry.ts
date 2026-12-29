import * as THREE from 'three';

export type G = THREE.BufferGeometry;

/** 固定、无旋转的地图网格。扁平地表和细长高架只靠包围球容易误入侧面的视锥。 */
export function staticBounds(mesh: THREE.Mesh, offset: THREE.Vector3) {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  const box = g.boundingBox!.clone().translate(offset);
  mesh.intersectsFrustum = f => f.intersectsBox(box) && f.intersectsObject(mesh);
  return box;
}

/** 顶点着色与发光类别。去掉独立 UV 和索引后，不同材质的零件可以共用一次绘制。 */
export function tag(g: G, col: number, glow = 0): G {
  const n = g.attributes.position.count, c = new THREE.Color(col);
  const colors = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  for (let i = 0; i < n; i++) colors.setXYZ(i, c.r, c.g, c.b);
  g.setAttribute('color', colors);
  g.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  g.deleteAttribute('uv');
  return g.index ? g.toNonIndexed() : g;
}

/** 截面环：z、半宽、底、顶；round 越小越方 */
export function loft(st: [number, number, number, number][], round = 0.42, seg = 24): G {
  const pos: number[] = [], idx: number[] = []; for (const [z, w, y0, y1] of st) for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); pos.push(Math.sign(c) * Math.abs(c) ** round * w, (y0 + y1) / 2 + (Math.sign(s) * Math.abs(s) ** round * (y1 - y0)) / 2, z); }
  for (let j = 0; j + 1 < st.length; j++) for (let i = 0; i < seg; i++) { const a = j * seg + i, b = j * seg + ((i + 1) % seg), c = a + seg, d = b + seg; idx.push(a, b, c, b, d, c); }
  for (const [j, f] of [[0, 1], [st.length - 1, 0]]) { const k = pos.length / 3, [z, , y0, y1] = st[j]; pos.push(0, (y0 + y1) / 2, z); for (let i = 0; i < seg; i++) { const a = j * seg + i, b = j * seg + ((i + 1) % seg); if (f) idx.push(k, b, a); else idx.push(k, a, b); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  const z0 = st[0][0], z1 = st[st.length - 1][0]; if (z0 > z1) { const q = g.index!.array as Uint16Array; for (let i = 0; i < q.length; i += 3) { const t = q[i]; q[i] = q[i + 1]; q[i + 1] = t; } } g.computeVertexNormals(); return g;
}
export const boxG = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** 由有序截线生成连续曲面，可在折边处拆开以获得硬法线。 */
export function surface(rows: [number,number,number][][], flip = false) {
  const n = rows[0].length, indices: number[] = [];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flat(2), 3));
  for (let j = 1; j < rows.length; j++) for (let i = 1; i < n; i++) {
    const a = (j - 1) * n + i - 1, b = a + 1, c = a + n, d = c + 1;
    if (flip) indices.push(a, c, b, b, c, d);
    else indices.push(a, b, c, b, d, c);
  }
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
