// 单车模型：停放点用合并后的静态几何，骑行时用带转动部件的版本。朝向 +z。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const BIKE_COLORS = [0x2fc3b0, 0xf5c518, 0x2f7fd6];

// 白色的管件用车架颜色，其余保留轮圈、坐垫、刹车和反光片本色。
export function bikeMaterial(tint = new THREE.Color()) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .41, metalness: .32 });
  mat.onBeforeCompile = s => {
    s.uniforms.uPaint = { value: tint };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uPaint;')
      .replace('#include <color_vertex>', `#include <color_vertex>
        if (color.r < .99 || color.g < .99 || color.b < .99) vColor.rgb = color.rgb;
        else vColor.rgb *= uPaint;`);
  };
  return mat;
}

const paint = (g: THREE.BufferGeometry, col: number) => { const c = new THREE.Color(col), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g.index ? g.toNonIndexed() : g; };
const tube = (a: number[], b: number[], r: number, col: number, seg = 7) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), g = new THREE.CylinderGeometry(r, r, d.length(), seg); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())); g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); return paint(g, col); };
const R = 0.33, DARK = 0x1c1e20, W = 0xffffff, SIL = 0xb8bcc0;
const box = (w: number, h: number, l: number, x: number, y: number, z: number, col: number) =>
  paint(new THREE.BoxGeometry(w,h,l).translate(x,y,z), col);

function wheel() {
  const o = [
    paint(new THREE.TorusGeometry(R - .023, .023, 7, 28).rotateY(Math.PI / 2), DARK),
    paint(new THREE.TorusGeometry(R - .049, .011, 5, 26).rotateY(Math.PI / 2), SIL),
    paint(new THREE.CylinderGeometry(.035,.035,.09,10).rotateZ(Math.PI/2), SIL),
    box(.023,.025,.07,0,0,.23,0xffa218),
  ];
  for (let i = 0; i < 16; i++) {
    const a = i / 8 * Math.PI;
    o.push(tube([i % 2 ? .039 : -.039, 0, 0], [0, Math.sin(a)*.281,Math.cos(a)*.281], .0025, SIL, 3));
  }
  return o;
}

const frame = () => [
  tube([0,.34,-.05],[0,.85,-.2],.029,W),
  tube([0,.34,-.05],[0,.78,.4],.034,W),
  tube([0,.66,-.14],[0,.82,.38],.02,W),
  tube([0,.76,-.175],[0,.886,-.21],.022,SIL),
  paint(new THREE.SphereGeometry(1,12,6).scale(.096,.039,.14).translate(0,.907,-.205), DARK),
  box(.074,.023,.074,0,.872,-.205,0x484c4e),
  paint(new THREE.CylinderGeometry(.09,.09,.02,16).rotateZ(Math.PI/2).translate(.075,.34,-.05), DARK),
  tube([.075,.422,-.05],[.075,.365,-.52],.013,DARK),
  tube([.075,.261,-.05],[.075,.29,-.52],.009,DARK),
  tube([-.1,.34,-.05],[.1,.34,-.05],.024,SIL),
  ...[-.057,.057].flatMap(x => [
    tube([x,R,-.52],[0,.34,-.05],.014,W),
    tube([x,R,-.52],[0,.71,-.16],.014,W),
    tube([x,R,-.52],[x,.718,-.706],.008,DARK),
    tube([x,.72,-.725],[x,.72,-.32],.01,0x464b50),
  ]),
  box(.13,.022,.4,0,.713,-.526,W),
  box(.106,.064,.028,0,.68,-.73,0xc32d1c),
  box(.096,.132,.1,0,.597,-.52,0x414446),
  box(.07,.041,.06,0,.77,-.173,0x272a2b),
];

function steering() {
  const p = [
    tube([0,.72,.38],[0,1.02,.34],.022,SIL),
    tube([0,1.02,.34],[0,1.055,.263],.018,SIL),
    tube([-.278,1.055,.263],[.278,1.055,.263],.015,SIL),
    box(.30,.016,.218,0,.77,.561,DARK),
    box(.108,.057,.031,0,.883,.705,0xebe9de),
    box(.08,.046,.052,0,1.075,.25,0x2d3237),
  ];
  for (const s of [-1,1]) {
    p.push(tube([0,.8,.4],[.052*s,R,.55],.016,W),
      tube([.275*s,1.055,.263],[.27*s,1.055,.131],.019,DARK),
      tube([.27*s,1.055,.263],[.27*s,1.022,.18],.008,SIL,5),
      tube([.052*s,R,.55],[.12*s,.77,.633],.006,DARK,4));
    for (let i = 0; i < 3; i++) {
      const y = .77 + i*.096, x = (.15 + .015*i)*s;
      p.push(tube([x,y,.44],[x,y,.69],.006,DARK,4),
        tube([-x,y,.565+s*.125],[x,y,.565+s*.125],.006,DARK,4));
    }
    for (let i = 0; i < 5; i++) {
      const k = -.14 + i * .07;
      p.push(tube([k,.77,.565+s*.125],[1.25*k,.962,.565+s*.125],.0045,DARK,4),
        tube([s*.15,.77,.565+.85*k],[s*.18,.962,.565+.85*k],.0045,DARK,4));
    }
  }
  return p;
}
const crank = () => [-1,1].flatMap(s => [
  tube([s*.092,0,0],[s*.092,s*.17,0],.012,SIL),
  box(.096,.02,.071,s*.134,s*.17,0,DARK),
  box(.07,.013,.009,s*.14,s*.17,-.036,0xffad12),
]);

/** 远处骑行者用的简化车身 */
export function bikeLodGeometry(): THREE.BufferGeometry {
  const o = [tube([0, 0.34, -0.05], [0, 0.86, -0.2], 0.022, W, 4), tube([0, 0.34, -0.05], [0, 0.8, 0.4], 0.024, W, 4), tube([0, 0.74, -0.16], [0, 0.82, 0.38], 0.018, W, 4), tube([0, R, -0.52], [0, 0.34, -0.05], 0.018, W, 4), tube([0, R, -0.52], [0, 0.74, -0.16], 0.016, W, 4), tube([0, 1.02, 0.34], [0, R, 0.55], 0.02, W, 4), tube([-0.28, 1.02, 0.26], [0.28, 1.02, 0.26], 0.015, DARK, 4), paint(new THREE.BoxGeometry(0.15, 0.055, 0.25).translate(0, 0.9, -0.21), DARK), paint(new THREE.BoxGeometry(0.3, 0.17, 0.22).translate(0, 0.86, 0.56), 0x9aa0a4)];
  for (const z of [-0.52, 0.55]) o.push(paint(new THREE.TorusGeometry(R - 0.02, 0.024, 4, 16).rotateY(Math.PI / 2).translate(0, R, z), DARK)); return mergeGeometries(o)!;
}
export function bikeGeometry(): THREE.BufferGeometry { const w1 = wheel().map((g) => g.translate(0, R, -0.52)), w2 = wheel().map((g) => g.translate(0, R, 0.55)); return mergeGeometries([...frame(), ...steering(), ...w1, ...w2,
    ...crank().map(g => g.rotateX(.6).translate(0,.34,-.05)), tube([0,.32,-.25],[-.21,.01,-.36],.013,DARK)])!; }

export class RideBike {
  group = new THREE.Group();
  private wheels: THREE.Mesh[] = [];
  private crank: THREE.Mesh;
  private fork = new THREE.Group();
  private tint = new THREE.Color();
  constructor(color = 0x2f7fd6) {
    this.tint.setHex(color);
    const m = bikeMaterial(this.tint);
    this.group.add(new THREE.Mesh(mergeGeometries(frame())!, m));
    this.fork.position.set(0, .8, .4);
    this.fork.add(new THREE.Mesh(mergeGeometries(steering())!.translate(0,-.8,-.4), m));
    this.group.add(this.fork);
    const wg = mergeGeometries(wheel())!;
    for (const z of [-.52,.55]) {
      const w = new THREE.Mesh(wg, m);
      w.position.set(0,R,z);
      this.wheels.push(w);
      if (z < 0) this.group.add(w);
      else { w.position.sub(this.fork.position); this.fork.add(w); }
    }
    this.crank = new THREE.Mesh(mergeGeometries(crank())!,m);
    this.crank.position.set(0,.34,-.05);
    this.group.add(this.crank);
    this.group.traverse(o => { o.castShadow = o.receiveShadow = true; });
  }
  dispose() {
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
    this.group.traverse(o => {
      if (o instanceof THREE.Mesh) {
        geometries.add(o.geometry);
        materials.add(o.material);
      }
    });
    geometries.forEach(g => g.dispose());
    materials.forEach(m => m.dispose());
  }
  setColor(c: number) { this.tint.setHex(c); }
  spin(dist: number, phase: number, steer: number) {
    for (const w of this.wheels) w.rotation.x = (w.rotation.x + dist / R) % (2*Math.PI);
    this.crank.rotation.x = phase;
    this.fork.rotation.y = steer;
  }
}
