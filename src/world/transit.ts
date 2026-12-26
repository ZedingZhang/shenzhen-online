// 交通设施的标牌和结构。站名来自地图，遮雨棚、后墙与照明在所有出入口间复用。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FONT } from '../engine/textures';
import type { Line } from './city';
import { boxG, tag, type G } from './geometry';
import { env } from './materials';

type Pen = CanvasRenderingContext2D;
function panel(width: number, height: number, draw: (g: Pen) => void) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  draw(c.getContext('2d')!);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const mat = new THREE.MeshStandardMaterial({
    map, emissiveMap:map, emissive:0xffffff, emissiveIntensity:.22, roughness:.69,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-2,
  });
  mat.onBeforeCompile = s => {
    s.uniforms.uNight = env.uNight;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= 1. + uNight * 3.35;');
  };
  return mat;
}

function text(g: Pen, value: string, x: number, y: number, size: number, color = '#fbf9ed',
              limit = g.canvas.width, align: CanvasTextAlign = 'center', weight = 700) {
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.font = weight + ' ' + size + 'px ' + FONT;
  g.fillText(value, x, y, limit);
}

function facet(w: number, h: number, x: number, y: number, z: number, yaw = 0,
    x0 = 0, y0 = 0, x1 = 1, y1 = 1) {
  const p = new THREE.PlaneGeometry(w,h).rotateY(yaw).translate(x,y,z), uv = p.attributes.uv;
  for (let i=0; i<uv.count; i++) {
    uv.setXY(i, x0+uv.getX(i)*(x1-x0), 1-y1+uv.getY(i)*(y1-y0));
  }
  return p;
}

const steel = 0x89989c, trim = 0x33474b, stone = 0xc4c6bf, dark = 0x183035;
const green = 0x137967, ivory = 0xeee8d2;
function metroFrame(material: THREE.Material) {
  const frame: G[] = [], glass: G[] = [], group = new THREE.Group();
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number, c = steel, glow = 0) =>
    frame.push(tag(boxG(w,h,d,x,y,z), c, glow));

  // 台阶与盲道。地铁按 E 进入，首级和人行道齐平。
  bar(4.56,.22,.28,0,.11,-3.28,stone);
  bar(4.52,2.78,.12,0,1.53,-3.32,dark);
  bar(4.46,.072,6.93,0,.018,.12,trim);
  for (let i=0; i<13; i++) {
    const z = 2.86 - i * .466;
    bar(4.4,.035,.432,0,.046,z,new THREE.Color(0x83868a).multiplyScalar(1-i*.077).getHex());
    bar(4.36,.02,.031,0,.071,z+.2,i < 2 ? ivory : steel);
  }
  bar(4.3,.027,.23,0,.068,3.29,0xe3ae3a);
  for (const x of [-.72, .72]) {
    bar(.052,.76,.052,x,.431,2.75);
    bar(.052,.76,.052,x,.431,-.84);
    bar(.069,.071,4.22,x,.81,.99,trim);
  }

  for (const s of [-1,1]) {
    bar(.24,.54,6.9,2.3*s,.21,0,stone);
    bar(.27,.07,6.93,2.3*s,.515,0,steel);
    bar(.14,.14,7.36,2.29*s,2.93,0,trim);
    for (const z of [-3.28,-1.1,1.1,3.28]) {
      bar(.116,2.53,.106,2.3*s,1.71,z,steel);
      bar(.156,.12,.17,2.3*s,.591,z,trim);
    }
    bar(.057,.054,6.5,2.19*s,.99,0);
    bar(.037,.074,6.53,2.305*s,1.33,0,green);
    bar(.038,.024,6.53,2.305*s,1.43,0,ivory);
    bar(.11,.03,6.14,1.59*s,2.766,0,0xffeed2,5);
    glass.push(facet(6.51,2.34,2.3*s,1.72,0,s*Math.PI/2));
  }
  for (const z of [-3.45,-2.2,-1.1,0,1.1,2.2,3.45]) bar(4.75,.106,.07,0,2.85,z);
  glass.push(new THREE.PlaneGeometry(5.03,7.43).rotateX(-Math.PI/2).translate(0,3,0));
  bar(4.86,.84,.21,0,3.088,3.592,dark);
  for (const s of [-1,1]) {
    bar(5.06,.09,.168,0,3.55,3.72*s,steel);
    bar(.17,.09,7.38,2.44*s,3.55,0,steel);
  }
  for (const s of [-1,1]) {
    bar(.124,.54,7.4,2.405*s,3.28,0,dark);
    bar(.03,.089,7.4,2.473*s,3.159,0,green,5);
  }
  bar(4.95,.44,.11,0,3.29,-3.65,dark);
  bar(4.65,.048,.067,0,2.65,3.506,ivory,5);
  bar(.18,4.06,.18,3.33,2,3.38);
  bar(.32,.62,.31,3.33,.28,3.38,trim);
  bar(.96,1.10,.26,3.33,4.46,3.38,dark);

  const shell = new THREE.Mesh(mergeGeometries(frame)!,material);
  shell.receiveShadow = shell.castShadow = true;
  const windows = new THREE.Mesh(mergeGeometries(glass)!,new THREE.MeshStandardMaterial({
    color:0x9cbec6, transparent:true, opacity:.32, roughness:.17, metalness:.18,
    side:THREE.DoubleSide, depthWrite:false, forceSinglePass:true,
  }));
  group.add(shell,windows,metroArt());
  return group;
}

/** 进站指示、立牌和后墙共用一张图。向下收窄的墙面与灯带延续台阶的透视。 */
function metroArt() {
  const map = panel(640,512,g => {
    g.fillStyle = '#212d32';
    g.fillRect(0,0,640,512);
    const wall = g.createLinearGradient(0,0,0,344);
    wall.addColorStop(0,'#b4c0bc');
    wall.addColorStop(.5,'#626e72');
    wall.addColorStop(1,'#121f25');
    g.fillStyle = wall;
    g.fillRect(0,0,640,350);
    for (let i=0; i<6; i++) {
      const x = i*30, y = i*42+12;
      g.fillStyle = '#202e36';
      g.fillRect(x,y,640-x*2,9);
      g.fillStyle = '#eee7ce';
      g.fillRect(x+21,y+6,640-2*x-42,5);
    }
    g.fillStyle = '#17272c';
    g.fillRect(138,249,364,102);
    for (let i=0; i<7; i++) {
      g.fillStyle = '#404d50';
      g.fillRect(144-i*9,270+i*13,352+18*i,4);
    }
    g.fillStyle = '#132c30';
    g.fillRect(141,68,358,85);
    text(g,'↓   乘车    Trains',320,112,38);
    g.fillStyle = '#077462';
    g.fillRect(0,352,144,160);
    text(g,'M',72,408,96);
    text(g,'地 铁',72,481,32);
    text(g,'深圳地铁     METRO',392,398,39);
    text(g,'进站    ENTRANCE    ↓',392,477,35);
  });
  const pieces = [
    facet(4.33,2.52,0,1.39,-3.246,0,.003,.004,.997,348/512),
    facet(2.4,.32,0,3.29,-3.714,Math.PI,147/640,354/512,.996,441/512),
  ];
  for (const s of [-1,1]) {
    pieces.push(facet(.902,1.048,3.33,4.46,3.38+s*.137,s<0?Math.PI:0,2/640,354/512,142/640,510/512));
    pieces.push(facet(2.22,.331,2.475*s,3.31,1.58,s*Math.PI/2,147/640,447/512,.996,510/512));
  }
  return new THREE.Mesh(mergeGeometries(pieces)!,map);
}

export class MetroEntrances {
  private template?: THREE.Group;
  private sign = facet(4.73,.733,0,3.09,3.702);
  private labels = new WeakMap<THREE.Group,THREE.MeshStandardMaterial>();
  constructor(private frame: THREE.Material) {}
  build(name: string, ref: string, lines: Pick<Line,'name'|'color'>[]) {
    const group = (this.template ??= metroFrame(this.frame)).clone();
    // 换乘站列出所有不同线路。出口编号和线色取自当前游戏地图。
    const map = panel(768,120,g => {
      g.fillStyle = '#10353b';
      g.fillRect(0,0,768,120);
      g.fillStyle = '#0c7968';
      g.fillRect(0,0,101,120);
      text(g,'M',51,42,66);
      text(g,'METRO',51,93,19);
      const room = 734 - 101 - lines.length*76 - 98;
      text(g,name,121,61,61,'#fffdf4',room,'left');
      lines.forEach(({name,color},i) => {
        const x = 634-(lines.length-i-1)*76;
        g.fillStyle = color;
        g.beginPath();
        g.arc(x,61,33,0,2*Math.PI);
        g.fill();
        text(g,name.replace('号线',''),x,61,40,'#fff',58);
      });
      g.fillStyle = '#f5b744';
      g.fillRect(686,0,82,120);
      text(g,ref,727,49,54,'#112d35',72);
      text(g,'出入口',727,95,17,'#112d35');
    });
    group.add(new THREE.Mesh(this.sign,map));
    this.labels.set(group,map);
    return group;
  }
  release(group: THREE.Group) {
    // 雨棚、背板、标牌几何由所有车站复用。只有站名和出口编号是这个入口独有的。
    group.removeFromParent();
    const label = this.labels.get(group);
    if (!label) return;
    label.map?.dispose();
    label.dispose();
    this.labels.delete(group);
  }
}

/** 候车亭灯箱。同一批次只需要一张 1024² 图集，正背面各有一张南山风景画。 */
export function busPanels() {
  const material = panel(1024,1024,g => {
    const fill = (c: string, x: number, y: number, w: number, h: number) => {
      g.fillStyle = c;
      g.fillRect(x,y,w,h);
    };
    const disc = (c: string, x: number, y: number, r: number) => {
      g.fillStyle = c;
      g.beginPath();
      g.arc(x,y,r,0,Math.PI*2);
      g.fill();
    };
    fill('#083838',0,0,1024,1024);
    const sky = g.createLinearGradient(0,0,0,319);
    sky.addColorStop(0,'#ffb488');
    sky.addColorStop(1,'#ffdfae');
    g.fillStyle = sky;
    g.fillRect(0,0,768,414);
    disc('#fff7ce',539,207,127);
    // 深圳湾、春笋和滨海步道
    for (let i=0; i<30; i++) {
      const h = 38 + (i*151 % 57) + (i>14 && i<26 ? 65 : 0);
      fill(i%2?'#d68070':'#c97063',i*26,323-h,19+(i%4)*4,h);
    }
    g.fillStyle = '#1d5363';
    g.beginPath();
    g.moveTo(512,317);
    g.quadraticCurveTo(491,204,544,41);
    g.quadraticCurveTo(598,193,574,317);
    g.fill();
    for (let i=0; i<19; i++) {
      const h = 15+(57*i%68);
      fill('#306c78',i*41,320-h,31,h);
    }
    fill('#318489',0,317,768,97);
    for (let i=0; i<13; i++) fill('#fdc58a',468+23*Math.sin(i*7),322+i*7,138-i*8,3);
    text(g,'去看海',44,115,82,'#113d47',400,'left',900);
    text(g,'深圳湾公园',49,185,31,'#77393a',351,'left');
    text(g,'S H E N Z H E N   B A Y',49,52,17,'#77393a',328,'left');
    text(g,'南 山   ·   海 岸',48,370,22,'#fff2d0',310,'left');

    fill('#d7ead4',0,416,768,414);
    disc('#ff9863',580,531,66);
    for (let i=0; i<4; i++) {
      g.fillStyle = ['#87c4b5','#39988b','#176467','#164352'][i];
      g.beginPath();
      g.moveTo(0,830);
      for (let x=0;x<=768;x+=6) {
        const h = 703 + 57*i - 105*Math.sin(.005*x+i*.39-.95) - 31*Math.sin(.018*x-i*.7) - 11*Math.sin(.044*x+i*4);
        g.lineTo(x, Math.min(830,h));
      }
      g.lineTo(768,830);
      g.fill();
    }
    text(g,'登南山',44,549,82,'#0e433c',402,'left',900);
    text(g,'N A N S H A N   P A R K',48,483,17,'#296756',350,'left');
    text(g,'南 山   ·   山 林',48,782,22,'#fff6df',310,'left');
    fill('#f2eedc',773,0,251,518);
    fill('#17665c',773,0,251,125);
    text(g,'候车指引',899,52,46);
    text(g,'BUS  STOP',899,97,24);
    for (const [i,s] of ['有序排队','先下后上','礼让座位','带好随身物品'].entries()) {
      disc('#138b7a',809,187+i*86,10);
      text(g,s,832,187+i*86,27,'#194e50',180,'left');
      fill('#a0beb1',798,229+i*86,201,2);
    }
    fill('#11694f',0,840,1024,184);
    text(g,'公共汽车',38,934,99,'#fff9e5',426,'left');
    text(g,'B U S',512,940,67,'#fff9e5',175,'left');
    text(g,'南 山',893,940,59);
    fill('#ffcf74',739,883,5,101);
  });
  const parts = [
    facet(3.28,1.68,-.8,1.35,-.432,0,.004,.003,.746,.4),
    facet(3.28,1.68,-.8,1.35,-.595,Math.PI,.004,.41,.746,.806),
  ];
  for (const s of [-1,1]) {
    parts.push(facet(.875,1.838,1.9,1.4,-.5+.068*s,s<0?Math.PI:0,.759,.003,.997,.5));
  }
  parts.push(facet(1.65,.294,-1.91,2.44,.976,0,.004,.825,.997,.996));
  return { geometry:mergeGeometries(parts)!, material };
}
