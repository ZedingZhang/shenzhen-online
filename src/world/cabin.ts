import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DRIVER_X, driverSeat, WHEEL } from '../actors/driving';
import { boxG, loft, tag, type G } from './geometry';
import type { CarType } from './vehicleSize';
import { joinPanels } from './carDoor';

const GRAPHITE = 0x1d222b, LEATHER = 0x41434a, METAL = 0x929fa8, SCREEN = 0x132539;
const cabins = new Map<CarType,G>();
let wheel: G | undefined;

/** 固定内饰与座椅按车型合并一次，坐标均相对驾驶座髋部。 */
export function cabin(type: CarType) {
  const cached = cabins.get(type);
  if (cached) return cached;
  const pieces: G[] = [], bus = type==='bus', van = type==='van' || bus, { y,z } = driverSeat(type);
  const part = (g:G,c=GRAPHITE,lamp=0) => pieces.push(tag(g,c,lamp));
  const box = (w:number,h:number,d:number,x:number,y:number,z:number,c=GRAPHITE,lamp=0) =>
    part(boxG(w,h,d,x,y,z),c,lamp);
  const leather = (w:number,h:number,x:number,y:number,z:number,c:number) => {
    part(loft([[0,w*.82,-.049,.049],[.032,w,-.069,.069],[h-.034,w*.93,-.074,.071],
      [h,w*.82,-.047,.047]],.46,16).rotateX(-Math.PI/2-.14).translate(x,y,z),c);
  };
  for (const s of [-1,1]) {
    if (bus && s<0) continue;
    const x = s*DRIVER_X;
    part(loft([[-.18,.241,-.23,-.066],[.2,.248,-.237,-.071],[.399,.227,-.23,-.064]],.32,16).translate(x,0,0),LEATHER);
    leather(.244,.562,x,-.052,-.153,GRAPHITE);
    leather(.178,.43,x,.031,-.121,LEATHER);
    for (const k of [-1,1]) {
      box(.018,.16,.018,x+k*.068,.536,-.228,METAL);
      leather(.047,.427,x+k*.19,.025,-.094,0x303640);
    }
    leather(.146,.203,x,.535,-.231,LEATHER);
    if (!van) {
      leather(.156,.193,x,.468,-1.174,LEATHER);
    }
    // 出风口和横贯中控的饰条。
    box(.156,.077,.019,s*.652,.294,.604,0x090d11);
    for (const v of [-1,0,1]) box(.146,.005,.012,s*.652,.294+v*.021,.592,METAL);
    box(.486,.009,.011,s*.432,.208,.596,0x52a598,7);
  }
  if (!van) {
    box(1.49,.55,.23,0,.15,-1.16);
    box(1.558,.124,.512,0,.345,-1.439,LEATHER);
  }
  box(.25,.238,1.113,0,-.077,.167);
  box(.217,.042,.472,0,.057,-.105,LEATHER);
  box(.098,.053,.136,0,.065,.274,METAL);
  box(.085,.068,.117,0,.083,.267);
  // 覆盖前围，玻璃下缘留深色仪表台。
  part(loft([[.595,.755,.096,.328],[.691,.815,.083,.391],[.823,.842,.04,.389],
    [1.106,.841,.02,van ? .247 : .315]],.23,18),0x262d36);
  box(1.52,.125,.341,0,.254,.822);
  box(1.508,.014,.018,0,.237,.599,METAL);
  box(1.392,.46,.222,0,-.102,.951);
  part(new THREE.CylinderGeometry(.054,.071,.34,12).rotateX(Math.PI/2+WHEEL.rake).translate(DRIVER_X,.38,.55));
  // 仪表盘与中控屏。只用低面数的刻线与色块，无每帧贴图上传。
  part(loft([[.59,.192,.348,.464],[.663,.206,.336,.515],[.908,.186,.29,.432]],.4,16).translate(DRIVER_X,0,0));
  box(.339,.108,.013,DRIVER_X,.407,.582,SCREEN);
  for (const s of [-1,1]) {
    for (let i=0;i<13;i++) {
      const a = (i-6)*.329;
      part(boxG(.005,i%3 ? .009 : .016,.004,0,.041,0).rotateZ(a)
        .translate(DRIVER_X+.09*s,.409,.571),i<2 ? 0xee7d4b : 0x8adada,7);
    }
  }
  box(.343,.169,.032,0,.416,.554);
  box(.315,.149,.015,0,.416,.536,SCREEN);
  box(.002,.108,.002,.045,.416,.526,0x395471);
  box(.187,.005,.002,-.049,.367,.526,0x3a516b);
  const geometry = joinPanels(pieces).translate(driverSeat(type).x-DRIVER_X,y,z);
  cabins.set(type,geometry);
  return geometry;
}

/** 方向盘自身转动，转轴固定在仪表台。 */
export function steeringWheel() {
  if (wheel) return wheel;
  const parts = [
    tag(new THREE.TorusGeometry(WHEEL.radius,.017,9,44),GRAPHITE),
    tag(new THREE.TorusGeometry(WHEEL.radius,.018,9,4,.14).rotateZ(Math.PI*.5-.07),0xd8af67),
    tag(new THREE.CylinderGeometry(.064,.069,.055,18).rotateX(Math.PI/2),LEATHER),
    tag(new THREE.TorusGeometry(.028,.003,5,20).translate(0,0,-.031),METAL),
  ];
  for (const a of [0,Math.PI,Math.PI*1.5]) {
    parts.push(tag(boxG(.127,.053,.026,.105,0,.007).rotateZ(a),GRAPHITE));
    parts.push(tag(boxG(.111,.009,.012,.103,-.023,-.006).rotateZ(a),METAL));
  }
  wheel = mergeGeometries(parts)!;
  return wheel;
}

// 两个指针、车速和挡位共用一个实例批次。仅在读数改变时更新矩阵。
const segment = new THREE.BoxGeometry(1,1,1);
const display = new THREE.MeshBasicMaterial({toneMapped:false});
const digits = ['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
export class Instruments {
  readonly mesh = new THREE.InstancedMesh(segment,display,32);
  private m = new THREE.Matrix4();
  private color = new THREE.Color();
  private last = NaN;
  constructor() {
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(.2,.36,.55),.49);
    this.mesh.count = 0;
  }
  private bar(x:number,y:number,z:number,w:number,h:number,a=0,color=0x94e5de) {
    const c = Math.cos(a), s = Math.sin(a), i = this.mesh.count++;
    this.m.set(w*c,-h*s,0,x, w*s,h*c,0,y, 0,0,.003,z, 0,0,0,1);
    this.mesh.setMatrixAt(i,this.m);
    this.mesh.setColorAt(i,this.color.setHex(color));
  }
  update(speed:number, pitch:number) {
    const km = Math.min(999,Math.round(Math.abs(speed)*3.6));
    const gear = !km ? 'P' : speed<0 ? 'R' : 'D';
    const load = Math.round(20*Math.max(-1,Math.min(1,-pitch*24)));
    const key = (speed < 0 ? -km : km)*100+load;
    if (this.last === key) return;
    this.last = key;
    this.mesh.count = 0;
    // 车速指针和中控进度条使用同一段 0–240 km/h 量程。
    const fraction = Math.min(km/240,1);
    for (const s of [-1,1]) {
      const a = s>0 ? -1.97+3.94*fraction : load*.09;
      this.bar(DRIVER_X+.09*s-.017*Math.sin(a),.409+.017*Math.cos(a),.562,.004,.041,a,0xffb562);
    }
    const text = km.toString().padStart(3);
    for (let i=0;i<4;i++) {
      if (i<3 && text[i]===' ') continue;
      const label = i===3 ? (gear==='D' ? 'abcdef' : 'abefg') : digits[Number(text[i])];
      const x = i===3 ? .092 : .003-.055*i;
      const color = i<3 ? 0xc0ece6 : gear==='R' ? 0xffb562 : 0x65d9c5;
      for (const k of label) {
        const dx = 'bc'.includes(k) ? -.02 : 'ef'.includes(k) ? .02 : 0;
        const dy = k==='a' ? .04 : k==='d' ? -.04 : k==='g' ? 0 : 'bf'.includes(k) ? .02 : -.02;
        const round = i===3 && gear==='D' && dx<0;
        this.bar(x+dx,.425+dy*.82,.52,dx ? .006 : .038,dx ? .031 : .006,round ? -.25*Math.sign(dy) : 0,color);
      }
      if (i===3 && gear==='R') this.bar(x,.408,.52,.006,.041,.77,color);
    }
    const length = .182*fraction;
    this.bar(.042-length/2,.367,.52,.003+length,.005);
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = true;
  }
}
