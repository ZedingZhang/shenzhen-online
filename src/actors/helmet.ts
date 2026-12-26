// 电动车半盔，挂在头骨上。织带和后反光条都与盔壳合批。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type Point = [number,number,number];
const LINER = 0x15292c, JADE = 0x007d78, SHELL = 0xf5f0d9;
export function helmet() {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: number) => {
    const c = new THREE.Color(color);
    const a = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*3),3);
    for (let i = 0; i < a.count; i++) a.setXYZ(i,c.r,c.g,c.b);
    g.setAttribute('color',a);
    g.deleteAttribute('uv');
    parts.push(g.index ? g.toNonIndexed() : g);
  };
  const tube = (points: Point[], radius: number, color: number) => {
    const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
    add(new THREE.TubeGeometry(path,points.length*2,radius,6,false),color);
  };
  const cap = (lo: number, hi: number, r: number, col: number) => {
    const g = new THREE.SphereGeometry(1,32,lo === 0 ? 12 : 2,0,Math.PI*2,lo,hi-lo), a = g.attributes.position;
    for (let i = 0; i < a.count; i++) {
      const x = a.getX(i), y = a.getY(i), z = a.getZ(i);
      const ear = .091*THREE.MathUtils.smoothstep(z,.11,.82);
      a.setXYZ(i,.134*x*r,.08 + .227*y + (.064*y + ear)*(1-y),.153*z*r-.012);
    }
    g.computeVertexNormals();
    add(g,col);
  };
  cap(0,1.38,1,SHELL);
  cap(1.38,1.47,1,JADE);
  cap(1.47,Math.PI/2,1,LINER);
  // 遮阳檐、铆钉、下颌扣和后反光片。
  add(new THREE.SphereGeometry(1,24,8).scale(.122,.009,.092).rotateX(.08).translate(0,.171,.102),LINER);
  for (const s of [-1,1]) {
    add(new THREE.CylinderGeometry(.017,.017,.009,16).rotateZ(Math.PI/2).translate(.13*s,.122,.01),LINER);
    add(new THREE.CylinderGeometry(.009,.009,.012,12).rotateZ(Math.PI/2).translate(.131*s,.122,.01),0xb3bfc0);
    tube([[.123*s,.091,.025],[.089*s,.045,.026],[.057*s,-.008,.018],[0,-.02,.017]],.006,LINER);
    tube([[.114*s,.086,-.064],[.085*s,.043,-.018],[.074*s,.019,.021]],.005,LINER);
    tube([[.034*s,.272,-.093],[.034*s,.296,-.064],[.034*s,.303,-.029]],.005,JADE);
  }
  add(new THREE.BoxGeometry(.031,.015,.016).translate(.023,-.017,.016),0x8f3525);
  tube([[-.053,.148,-.147],[0,.149,-.161],[.053,.148,-.147]],.008,0xdb4728);
  const m = new THREE.Mesh(mergeGeometries(parts)!,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.4}));
  m.castShadow = m.receiveShadow = true;
  return m;
}
