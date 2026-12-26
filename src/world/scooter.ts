// 骑手的电动车。车身与前叉分开合批，两只轮毂复用几何；路上远车另用简模。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { boxG, loft, tag, type G } from './geometry';

const TYRE = 0x191b20, RUBBER = 0x232c32, INK = 0x243439, RIM = 0x53606a;
const SILVER = 0xb2c1c5, CREAM = 0xf5eed9, ORANGE = 0xfa7b25;
const R = .246, FORK = .485;
type P = [number,number,number];
const round = (w: number,h: number,d: number,r: number,x: number,y: number,z: number) =>
  new RoundedBoxGeometry(w,h,d,2,r).translate(x,y,z);
const tube = (a: P,b: P,r: number) => {
  const start = new THREE.Vector3(...a), dir = new THREE.Vector3(...b).sub(start);
  const c = new THREE.CylinderGeometry(r,r,dir.length(),8);
  const center = start.addScaledVector(dir,.5);
  return c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize()))
    .translate(center.x,center.y,center.z);
};
const oval = (x: number,y: number,z: number, w: number,h: number,d: number) =>
  new THREE.SphereGeometry(1,16,10).scale(w,h,d).translate(x,y,z);
const merge = (parts: G[]) => mergeGeometries(parts)!;

function wheels() {
  const parts = [tag(new THREE.TorusGeometry(.19,.056,10,32).rotateY(Math.PI/2),TYRE)];
  const disc = (r: number,w: number,x: number,c: number) =>
    parts.push(tag(new THREE.CylinderGeometry(r,r,w,24).rotateZ(Math.PI/2).translate(x,0,0),c));
  disc(.15,.068,0,INK);
  disc(.071,.108,0,RIM);
  for (const side of [-1,1]) {
    parts.push(tag(new THREE.TorusGeometry(.147,.009,5,28).rotateY(Math.PI/2).translate(.038*side,0,0),SILVER));
    disc(.03,.012,side*.055,SILVER);
    for (let i=0; i<8; i++) {
      const spoke = boxG(.012,.085,.016,.04*side,.105,0).rotateX(i*Math.PI/4);
      parts.push(tag(spoke,SILVER));
    }
    parts.push(tag(boxG(.009,.012,.035,.054*side,.148,0),ORANGE));
  }
  return merge(parts);
}

function insulatedCase() {
  const parts = [
    tag(round(.49,.39,.39,.038,0,1.037,-.665),0xffb925),
    tag(round(.507,.067,.41,.023,0,1.227,-.665),INK),
    tag(round(.49,.023,.39,.011,0,1.26,-.665),0xfed058),
    tag(boxG(.473,.045,.009,0,.943,-.865),CREAM),
    tag(boxG(.452,.024,.012,0,.897,-.865),INK),
    tag(boxG(.04,.08,.014,0,1.178,-.87),INK),
    tag(boxG(.051,.025,.015,0,1.158,-.88),SILVER),
  ];
  for (const s of [-1,1]) {
    parts.push(tag(boxG(.032,.36,.395,.175*s,1.027,-.665),INK));
    parts.push(tag(boxG(.01,.044,.348,.246*s,.943,-.665),CREAM));
    parts.push(tag(boxG(.01,.056,.134,.248*s,1.12,-.665),INK));
    for (let i=0; i<2; i++) {
      const x = -.068 + i*.085;
      parts.push(tag(tube([x+.05,1.058,-.867],[x,1.058+s*.038,-.867],.012),INK));
    }
  }
  return merge(parts);
}

function makeScooter() {
  const paint: G[] = [], trim: G[] = [], fork: G[] = [], bars: G[] = [];
  const panel = (g: G) => paint.push(tag(g,0xffffff));
  const part = (g: G,c = INK,glow = 0) => trim.push(tag(g,c,glow));
  const front = (g: G,c = INK,glow = 0) => bars.push(tag(g,c,glow));
  // 低踏板，防滑条，两侧有包边。
  panel(round(.39,.096,.62,.044,0,.223,.135));
  part(round(.355,.026,.552,.012,0,.273,.127),RUBBER);
  for (let i=-3; i<=3; i++) part(boxG(.015,.01,.4,i*.046,.287,.137),RIM);
  panel(loft([[-.767,.093,.56,.659],[-.726,.153,.53,.698],[-.575,.187,.514,.722],
    [-.34,.181,.439,.724],[-.233,.173,.233,.717],[-.106,.163,.205,.675],[-.063,.131,.249,.464]],.55));
  // 电池侧盖、坐垫、尾灯和后货架。
  part(loft([[-.672,.126,.692,.725],[-.568,.175,.678,.792],[-.41,.184,.683,.815],
    [-.219,.17,.68,.796],[-.107,.126,.66,.78],[-.047,.1,.674,.748],[-.034,.083,.69,.721]],.57),RUBBER);
  part(round(.279,.051,.055,.023,0,.632,-.749),0xd81d21,2);
  part(round(.273,.187,.022,.01,0,.44,-.798),INK);
  part(boxG(.197,.082,.018,0,.458,-.807),0x9ed8bd);
  part(boxG(.118,.019,.014,0,.386,-.811),0xc4231b);
  part(round(.35,.039,.365,.018,0,.825,-.672),RIM);
  for (const s of [-1,1]) {
    part(tube([.121*s,.632,-.68],[.142*s,.805,-.789],.018),SILVER);
    part(tube([.137*s,.67,-.463],[.142*s,.807,-.534],.018),SILVER);
    part(tube([.16*s,.832,-.553],[.16*s,.832,-.806],.017),SILVER);
    part(tube([.175*s,.567,-.62],[.18*s,.502,-.279],.007),CREAM);
    part(tube([.18*s,.502,-.279],[.165*s,.449,-.223],.007),CREAM);
    part(tube([.146*s,.534,-.618],[.089*s,.247,-.545],.026),RIM);
    part(tube([.091*s,.247,-.544],[.106*s,.277,-.213],.037));
    part(tube([.188*s,.198,-.172],[.188*s,.198,.31],.011),SILVER);
    part(oval(.154*s,.635,-.713,.034,.023,.036),ORANGE);
    part(boxG(.011,.031,.134,.182*s,.62,-.369),INK);
    part(boxG(.012,.01,.085,.188*s,.619,-.369),SILVER);
  }
  // 竖向前围和可随车把转动的前轮挡泥板。
  panel(loft([[.18,.144,-.447,-.305],[.25,.194,-.506,-.342],[.46,.202,-.532,-.389],
    [.665,.194,-.59,-.401],[.823,.168,-.595,-.425],[.897,.122,-.555,-.44]],.53).rotateX(-Math.PI/2));
  part(tube([0,.87,.49],[0,1.054,.467],.043),RIM);
  part(round(.12,.151,.025,.012,0,.724,.59),INK);
  part(boxG(.064,.011,.024,0,.729,.601),SILVER);
  fork.push(tag(new THREE.TorusGeometry(.261,.028,8,24,Math.PI*.73)
    .rotateZ(.31).rotateY(-Math.PI/2).scale(2.74,1,1).translate(0,R,.63),0xffffff));
  for (const s of [-1,1]) {
    front(tube([.081*s,R,.63],[.081*s,.558,.527],.023),SILVER);
    front(tube([.08*s,R,.63],[.08*s,.401,.577],.032));
    front(tube([.056*s,.995,.488],[.223*s,1.067,.325],.022),SILVER);
    front(tube([.208*s,1.067,.325],[.343*s,1.067,.325],.022),RUBBER);
    front(tube([.323*s,1.067,.325],[.344*s,1.067,.325],.023),RIM);
    front(tube([.185*s,1.066,.341],[.304*s,1.059,.38],.009),SILVER);
    front(tube([.19*s,1.072,.363],[.254*s,1.238,.388],.009));
    front(oval(.272*s,1.248,.388,.066,.041,.021),RUBBER);
    front(oval(.272*s,1.248,.376,.057,.034,.013),0x8195a2);
    front(oval(.157*s,1.018,.509,.034,.023,.024),ORANGE);
  }
  fork.push(tag(round(.32,.155,.205,.062,0,1.032,.457),0xffffff));
  front(round(.252,.13,.058,.026,0,1.031,.548),INK);
  front(round(.211,.084,.043,.02,0,1.031,.566),CREAM,1);
  front(round(.174,.04,.03,.013,0,1.032,.58),0xb5d9e6,6);
  front(round(.182,.022,.086,.011,0,1.111,.413),RUBBER);
  front(boxG(.122,.004,.051,0,1.124,.412),0x479b9e);
  return { body: merge(paint), trim: merge(trim), shield: merge(fork), bars: merge(bars),
    wheel: wheels(), cargo: insulatedCase() };
}

let geometry: ReturnType<typeof makeScooter> | undefined;
export class Scooter {
  private fork = new THREE.Group();
  private wheels: THREE.Mesh[] = [];
  readonly cargo: THREE.Mesh;
  constructor(parent: THREE.Group, paint: THREE.Material, trim: THREE.Material) {
    const g = geometry ??= makeScooter();
    this.fork.position.z = FORK;
    parent.add(this.fork);
    const add = (geo: G, material: THREE.Material, steer = false) => {
      const m = new THREE.Mesh(geo,material);
      m.castShadow = m.receiveShadow = true;
      if (steer) { m.position.z = -FORK; this.fork.add(m); }
      else parent.add(m);
      return m;
    };
    add(g.body,paint);
    add(g.trim,trim);
    add(g.shield,paint,true);
    add(g.bars,trim,true);
    this.cargo = add(g.cargo,trim);
    this.cargo.visible = false;
    for (const z of [-.545,.63]) {
      const wheel = add(g.wheel,trim,z > 0);
      wheel.position.y = R;
      wheel.position.z += z;
      this.wheels.push(wheel);
    }
  }
  spin(distance: number, steering: number) {
    this.fork.rotation.y = steering;
    for (const wheel of this.wheels) wheel.rotation.x = (wheel.rotation.x + distance / R) % (2*Math.PI);
  }
}
