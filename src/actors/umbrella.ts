import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** 柄在人物右手。伞面按八片裁布放样，外沿在伞骨之间内收。 */
export function umbrellaGeometry(close: boolean) {
  const pieces: THREE.BufferGeometry[] = [];
  const part = (g: THREE.BufferGeometry, color: number) => {
    const c = new THREE.Color(color), count = g.attributes.position.count;
    const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    for (let i = 0; i < count; i++) colors.setXYZ(i, c.r, c.g, c.b);
    g.setAttribute('color',colors);
    g.deleteAttribute('uv');
    pieces.push(g);
  };
  const grid = close ? [0,.22,.43,.64,.8,.91,.947,.969,1] : [0,.54,.86,1];
  const steps = close ? 6 : 2;
  function point(i: number, u: number, r: number) {
    const a = (i+u) * Math.PI / 4, mid = 4 * u * (1-u);
    const d = .638 * r * (1 - .063 * mid*r*r);
    return new THREE.Vector3(d*Math.cos(a), 2.18 - .31*r*r + mid*r*(.018+.034*r), d*Math.sin(a));
  }
  for (let i = 0; i < 8; i++) {
    const p: number[] = [], ix: number[] = [];
    grid.forEach((r,j) => {
      for (let u = 0; u <= steps; u++) {
        const a = p.length/3, b = a+steps+1;
        point(i,u/steps,r).toArray(p,p.length);
        if (u < steps && j < grid.length-1) {
          if (j) ix.push(a,a+1,b);
          ix.push(b,a+1,b+1);
        }
      }
    });
    const fabric = new THREE.BufferGeometry();
    fabric.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
    fabric.setIndex(ix);
    fabric.computeVertexNormals();
    part(fabric, i % 2 ? 0xf3f3f3 : 0xffffff);
    if (close) {
      const arc = grid.slice(0,5).concat(1).map(r => point(i,0,r));
      part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arc),10,.004,4),0x28323a);
      const edge = Array.from({length:steps+1},(_,u) => point(i,u/steps,.969));
      part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge),steps,.005,4),0xbededf);
      const tip = point(i,0,1);
      part(new THREE.SphereGeometry(.012,6,4).translate(tip.x,tip.y,tip.z),0x454951);
    }
  }
  part(new THREE.CylinderGeometry(.008,.008,.97,6).translate(0,1.717,0),0x929697);
  if (close) {
    part(new THREE.CylinderGeometry(.014,.028,.064,8).translate(0,2.198,0),0x293137);
    const hook = [[0,1.33,0],[0,1.155,0],[0,1.103,.04],[0,1.117,.084],[0,1.16,.087]].map(p => new THREE.Vector3(...p));
    part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hook),12,.015,6),0x283238);
  }
  return mergeGeometries(pieces)!.translate(-.2,0,.16);
}

export function umbrellaMaterial(color = 0xffffff) {
  const m = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:.48, side:THREE.DoubleSide });
  m.onBeforeCompile = s => {
    s.uniforms.uFabric = { value:new THREE.Color(color) };
    s.vertexShader = s.vertexShader.replace('#include <common>','#include <common>\nuniform vec3 uFabric;')
      .replace('#include <color_vertex>', `#include <color_vertex>
        if (color.r < .85) vColor.rgb = color.rgb;
        else vColor.rgb *= uFabric;`);
  };
  return m;
}
