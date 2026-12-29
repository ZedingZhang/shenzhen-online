// 南头青旅。单张图集画室内陈设和店牌，框架、檐口、百叶和壁灯合并成一个静态网格。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FONT } from '../engine/textures';
import { makeRng } from '../util/math';
import { env } from './materials';
import { tag } from './geometry';
import { propMaterial } from './props';
import type { City } from './city';

interface Site { x: number; z: number; nx: number; nz: number }
const W = 2048, H = 1024;
const TILE = 0x23635e, FRAME = 0x184343, BRONZE = 0xc49451, IVORY = 0xf5ebce, RED = 0x8a3628;

function artwork() {
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!, rng = makeRng(83);
  const rect = (x: number,y: number,w: number,h: number,c: string) => { g.fillStyle = c; g.fillRect(x,y,w,h); };
  const text = (s: string,x: number,y: number,size: number,c: string,weight = 700) => {
    g.font = `${weight} ${size}px ${FONT}`;
    g.fillStyle = c;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(s,x,y);
  };
  const disc = (x: number,y: number,r: number,c: string) => {
    g.fillStyle = c; g.beginPath(); g.arc(x,y,r,0,Math.PI*2); g.fill();
  };
  // 横匾、巷口双面小灯箱。
  rect(0,0,1568,260,'#913728');
  g.strokeStyle = '#e5b178'; g.lineWidth = 3;
  g.strokeRect(17,17,1534,226);
  text('南 头 青 年 旅 舍',784,108,143,'#ffedc4',800);
  text('N A N T O U      Y O U T H      H O S T E L',784,198,36,'#f1bd85',600);
  rect(1760,0,286,848,'#165454');
  g.strokeStyle = '#efce9c'; g.lineWidth = 6;
  g.strokeRect(1778,18,249,810);
  text('青',1903,371,173,'#fdf0cf');
  text('旅',1903,574,173,'#fdf0cf');
  text('24 H',1903,744,57,'#efce9c');
  disc(1903,158,81,'#efce9c'); disc(1936,128,74,'#165454');
  text('✧',1880,122,45,'#ffedc4');
  // 接待台，窗格对应 8.4 米立面。夜里透出暖光。
  g.save(); g.translate(0,300); g.beginPath();g.rect(0,0,1680,560);g.clip();
  const wall = g.createLinearGradient(0,0,0,520);
  wall.addColorStop(0,'#352922');wall.addColorStop(.45,'#b99264');wall.addColorStop(1,'#402d25');
  g.fillStyle = wall;g.fillRect(0,0,1680,560);
  rect(0,330,1680,230,'#3d3027');
  for (let i = 20; i < 1680; i += 125) {
    rect(i,0,9,86,'#503629');
    rect(i+8,0,2,86,'#bc8a5c');
  }
  rect(0,75,1680,17,'#40291f');
  rect(0,87,1680,4,'#ffd796');
  // 左窗的木格钥匙柜。
  rect(55,125,444,182,'#34251c');
  for (let j = 0; j < 3; j++) for (let i = 0; i < 9; i++) {
    const x = 63+i*48, y = 133+j*57;
    rect(x,y,44,52,'#745037'); rect(x+2,y+3,40,45,'#442f24');
    rect(x+16,y+38,12,5,'#e6cf94');
    if (rng() < .69) { disc(x+22,y+10,4,'#ffce81');rect(x+20,y+12,4,16,'#daa253'); }
  }
  rect(16,306,500,225,'#654639');
  for (let i = 20; i < 506; i += 17) rect(i,310,4,230,'#453124');
  rect(8,294,520,17,'#dfb77a'); rect(8,312,520,7,'#473023');
  rect(145,242,93,44,'#242a29'); rect(180,285,24,10,'#222825');
  text('接  待',307,349,38,'#f0d5a0');
  // 门后走廊。
  rect(520,92,402,338,'#573b2e'); rect(604,146,222,230,'#261f1e');
  rect(655,166,115,205,'#d5a360'); rect(669,180,86,188,'#74503b');
  rect(723,269,24,6,'#ffdc98');
  g.beginPath();g.moveTo(604,376);g.lineTo(826,376);g.lineTo(1020,560);g.lineTo(382,560);g.closePath();
  g.fillStyle='#ae8459';g.fill();
  text('欢迎    光临',730,121,29,'#f9d999');
  // 右窗留言板，便签和地图。
  rect(969,116,380,238,'#5e3625');rect(979,126,360,218,'#be8f5e');
  for (let i = 0; i < 21; i++) {
    g.save();g.translate(1015+(i%7)*48,160+Math.floor(i/7)*64);g.rotate((rng()-.5)*.48);
    rect(-19,-23,39,49,['#efc783','#eae2ca','#b2cbbe','#ed9b7d'][i%4]);
    disc(0,-17,3,'#904631');
    for (let j = 0; j < 3; j++) rect(-13,j*5-7,10+rng()*17,1.6,'#927765');
    g.restore();
  }
  rect(1400,94,234,327,'#234849');
  text('来 深',1517,186,58,'#ffdb9c');
  text('南  山    ·    深  圳',1517,242,18,'#e6d9ab');
  for (let i = 0; i < 14; i++) rect(1405+i*16,390,14,-(32+rng()*86),'#447467');
  for (const x of [100,430,724,1040,1300,1530]) {
    const glow = g.createRadialGradient(x,140,1,x,140,140);
    glow.addColorStop(0,'#ffe4a3da');glow.addColorStop(1,'#ffc77700');
    g.fillStyle = glow;g.fillRect(x-140,0,280,280);
    rect(x-2,0,4,105,'#38251d');disc(x,114,13,'#fff3bc');
    rect(x-22,101,44,10,'#51382c');
  }
  const glass = g.createLinearGradient(0,0,0,480);
  glass.addColorStop(0,'#4d7a8377');glass.addColorStop(.52,'#3052545e');glass.addColorStop(1,'#0d2628a6');
  g.fillStyle=glass;g.fillRect(0,0,1680,560);
  g.restore();
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

function entrance() {
  const group = new THREE.Group(), parts: THREE.BufferGeometry[] = [], panels: THREE.BufferGeometry[] = [];
  const part = (geo: THREE.BufferGeometry, paint: number, glow = 0) => parts.push(tag(geo,paint,glow));
  const box = (x: number,y: number,z: number,w: number,h: number,d: number,col: number,lit = 0) =>
    part(new THREE.BoxGeometry(w,h,d).translate(x,y,z),col,lit);
  const panel = (x: number,y: number,z: number,w: number,h: number,u: number,v: number,a: number,b: number,rot = 0) => {
    const p = new THREE.PlaneGeometry(w,h).rotateY(rot).translate(x,y,z), uv = p.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i,(u+uv.getX(i)*a)/W,1-(v+(1-uv.getY(i))*b)/H);
    panels.push(p);
  };
  // 加深的门洞、两侧窗格和低于手腕的实心墙裙。凸出量小于角色碰撞半径。
  box(.55,1.14,.046,8.66,2.93,.08,FRAME);
  panel(.55,1.11,.091,8.4,2.8,3,302,1674,556);
  for (const x of [-3.65,-2.72,-1.85,-.97,0,.97,1.82,2.67,3.52,4.75]) {
    box(x,1.14,.122,.066,2.93,.075,TILE);
    box(x+.028,1.14,.163,.009,2.92,.01,BRONZE);
  }
  for (const y of [2.08,2.49]) box(.55,y,.125,8.53,.074,.09,TILE);
  for (const s of [-1,1]) {
    const x = s > 0 ? 2.87 : -2.31, w = s > 0 ? 3.73 : 2.62;
    box(x,.139,.134,w,.88,.075,TILE);
    box(x,.605,.153,w+.07,.073,.14,BRONZE);
    box(x,.561,.179,w,.05,.03,IVORY);
    box(s*.49,.145,.129,.93,.28,.1,TILE);
    box(s*.49,.305,.15,.93,.044,.08,BRONZE);
    box(s*.087,1.11,.204,.032,.49,.042,BRONZE);
    for (const y of [.91,1.31]) box(s*.087,y,.17,.033,.04,.09,FRAME);
  }
  // 雨檐、木格栅、横匾。
  box(.55,2.535,.495,8.84,.105,1.01,FRAME);
  box(.55,2.605,.986,8.84,.14,.067,TILE);
  box(.55,2.52,1.026,8.86,.025,.032,BRONZE);
  for (let i = 0; i < 41; i++) box(-3.73+.214*i,2.471,.55,.103,.026,.79,0x86553b);
  box(.55,2.47,.84,8.18,.023,.049,0xffe4aa,5);
  box(.55,3.095,.12,8.53,.99,.185,FRAME);
  for (let i = 0; i < 53; i++) box(-3.61+i*.16,3.11,.221,.12,.93,.038,0x945736);
  box(0,3.119,.257,5.34,.875,.17,RED);
  panel(0,3.119,.345,5.24,.861,4,4,1560,252);
  // 伸向巷道的双面竖牌和一对门灯。
  for (const y of [2.95,4.22]) box(4.12,y,.351,.065,.06,.70,FRAME);
  box(4.12,3.625,.934,.164,1.86,.62,FRAME);
  for (const s of [-1,1]) {
    panel(4.12+s*.085,3.625,.934,.60,1.80,1764,4,278,838,s*Math.PI/2);
    const x = s*1.32;
    box(x,2.27,.35,.036,.4,.036,FRAME);
    part(new THREE.SphereGeometry(.108,12,8).scale(1,1.33,1).translate(x,2.046,.35),0xffdd90,5);
    part(new THREE.CylinderGeometry(.075,.115,.069,12).translate(x,2.17,.35),BRONZE);
    box(x,1.90,.35,.105,.02,.104,BRONZE);
  }
  const body = new THREE.Mesh(mergeGeometries(parts)!,propMaterial());
  body.castShadow = body.receiveShadow = true;
  const map = artwork();
  const mat = new THREE.MeshStandardMaterial({map,emissiveMap:map,emissive:0xffffff,emissiveIntensity:.21,roughness:.31,metalness:.12});
  mat.onBeforeCompile = s => {
    s.uniforms.uNight = env.uNight;
    s.fragmentShader = s.fragmentShader.replace('#include <common>','#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\ntotalEmissiveRadiance *= 1. + 3.35*uNight;');
  };
  const signs = new THREE.Mesh(mergeGeometries(panels)!, mat);
  signs.receiveShadow = true;
  group.add(body,signs);
  return group;
}

/** 只在这栋楼附近创建细节。换地图后按实际墙面收窄招牌。 */
export class Hostel {
  private detail?: THREE.Group;
  private placed = false;
  /** 模型可以提前建好编译，走近时才量墙面、放进场景。 */
  get model() { return this.detail ??= entrance(); }
  constructor(private d: Site, private sign: THREE.Mesh) {}
  update(scene: THREE.Scene, city: City, cam: THREE.Vector3) {
    const d = this.d;
    const near = (cam.x-d.x)**2 + (cam.z-d.z)**2 < 130**2;
    if (near && !this.placed) {
      this.placed = true;
      const m = this.model;
      const x = d.x-.9*d.nx, z = d.z-.9*d.nz;
      m.position.set(x,city.heightAt(x,z,city.ground(x,z)+.35),z);
      m.rotation.y = Math.atan2(d.nx,d.nz);
      const wall = city.insideBuilding(x-d.nx*.18,z-d.nz*.18);
      const same = (u: number) => wall && city.insideBuilding(x+d.nz*u-d.nx*.18,z-d.nx*u-d.nz*.18) === wall;
      while (m.scale.x > .45 && (!same(-3.9*m.scale.x) || !same(5.0*m.scale.x))) m.scale.x *= .93;
      scene.add(m);
      m.updateMatrixWorld(true);
      m.traverse(c => { c.matrixAutoUpdate = false; });
    }
    if (this.detail && this.placed) this.detail.visible = near;
    this.sign.visible = !near;
  }
}
