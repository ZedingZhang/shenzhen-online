// 车牌和车灯一样合入饰件网格。车辆实例只带三个数，整个车队共用一张字形图。
import * as THREE from 'three';
import { boxG, loft, tag, type G } from './geometry';
import { CAR_SIZE, type CarType } from './vehicleSize';

export const GLYPHS = '0123456789ABCDEFGHJKLMNPRSTUVWXZ';

// 车位的厘米坐标键可能超过 32 位。搬动车辆、切换细节或读档都沿用原车位的键。
export function registration(type: CarType, key: number, out = new THREE.Vector3()) {
  let n = (key|0)^Math.imul(Math.trunc(key/4294967296),0x9e3779b1);
  n = Math.imul(n^(n>>>16),0x7feb352d);
  n = Math.imul(n^(n>>>15),0x846ca68b);
  n = (n^(n>>>16))>>>0;
  const style = type==='bus' ? 2 : type==='taxi' || n%100<(type==='van' ? 21 : 53) ? 1 : 0;
  // 每个分量保存三个五位字形编号。虚构号码完全由车辆身份生成，不使用真实登记信息。
  let value = 0;
  const prefix = n%5 ? 13 : 15; // D / F
  const letter = (n>>>12)%5, extra = (n>>>5)%3===0 ? (letter+2)%5 : -1;
  for (let i=0;i<6;i++) {
    n = (Math.imul(n,1664525)+1013904223)>>>0;
    let digit = (n>>>8)%10;
    if (style===0) {
      if (i===letter || i===extra) digit = 10+(n>>>12)%22;
      if (i===5) digit = 0;
    } else if (style===1 && !i) digit = prefix;
    else if (style===2 && i===5) digit = 13;
    value |= digit<<(i*5);
  }
  return out.set(style,value&32767,value>>>15);
}

/** 报警记录直接读取车牌网格所用的字形，蓝牌五位、绿牌六位。 */
export function plateText(type:CarType,key:number) {
  const {x:style,y,z}=registration(type,key);
  const value=y+(z<<15);
  let label='粤B·';
  for (let i=0;i<(style===0 ? 5 : 6);i++) label+=GLYPHS[(value>>>(5*i))&31];
  return label;
}

/** 每个端面只有一个牌面。颜色顶点的 RG 通道存 UV，前后分别标记 10、11。 */
export function plateParts(type: CarType, detailed = false) {
  const parts: G[] = [];
  if (type==='scooter') return parts;
  for (const s of [1,-1]) {
    const front = s===1;
    let y: number, z: number;
    if (type==='bus') { y = front ? .68 : .76; z = 5.318; }
    else if (type==='van') {
      y = front ? (detailed ? .39 : .55) : .626;
      z = detailed ? (front ? 2.748 : 2.713) : 2.718;
    } else {
      const lift = type==='suv' ? .105 : type==='taxi' ? .047 : 0;
      y = (front ? .427 : .516) + lift;
      z = CAR_SIZE[type][0] + .016;
    }
    // 底托和牌面在顶点着色器里一起适配蓝牌的窄宽度。
    const holder = loft([
      [s*(z-.026),.25,y-.079,y+.079],
      [s*(z-.005),.25,y-.079,y+.079],
      [s*(z-.002),.247,y-.076,y+.076],
    ],.093,detailed ? 16 : 8);
    parts.push(tag(holder,0x21242a,12));
    if (!front && detailed) for (const x of [-.123,.123])
      parts.push(tag(boxG(.064,.008,.016,x,y+.08,-z),0xc6cbc3,7));
    const plane = new THREE.PlaneGeometry(.48,.14).toNonIndexed();
    const uv = plane.getAttribute('uv');
    const face = tag(plane.rotateY(front ? 0 : Math.PI).translate(0,y,s*z),0,front ? 10 : 11);
    const a = face.getAttribute('color');
    for (let i=0;i<a.count;i++) a.setXY(i,uv.getX(i),uv.getY(i));
    parts.push(face);
  }
  return parts;
}
