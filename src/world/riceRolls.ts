// 青旅旁的小食档。定格部件合并提交，价目牌与点单窗口复用同一份菜单。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Human, buildHumanGeometry, randomLook } from '../actors/humanoid';
import { FONT } from '../engine/textures';
import { MENUS, ROLLS } from '../game/data';
import type { Stall } from '../game/sites';
import { makeRng } from '../util/math';
import type { City } from './city';
import { tag } from './geometry';
import { env } from './materials';
import { propMaterial } from './props';

const GREEN = 0x1c5549, DARK = 0x263935, CREAM = 0xf4e5c5, RED = 0xae3720;
const STEEL = 0xbac2bd, HONEY = 0xd99b50, WOOD = 0x8f512b;

function lettering() {
  const c = document.createElement('canvas');
  c.width = 1536; c.height = 1024;
  const g = c.getContext('2d')!, ink = '#193e37', red = '#aa2e1a', paper = '#fff0c8';
  function label(s: string, x: number, y: number, size: number, color: string, brush = false) {
    g.font = `bold ${size}px ${brush ? '"STKaiti","KaiTi",serif' : FONT}`;
    g.fillStyle = color;
    g.fillText(s,x,y);
  }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = paper; g.fillRect(0,0,c.width,c.height);
  g.strokeStyle = red; g.lineWidth = 7;
  g.strokeRect(15,15,1506,300);
  g.strokeStyle = '#c18a42'; g.lineWidth = 3;
  g.strokeRect(31,31,1474,268);
  label([...ROLLS].join(' '),768,173,202,red,true);
  for (const [x,t] of [[157,'现磨'],[1379,'即蒸']] as const) {
    g.fillStyle = red; g.beginPath(); g.arc(x,165,86,0,Math.PI*2); g.fill();
    g.strokeStyle = paper; g.beginPath(); g.arc(x,165,78,0,Math.PI*2); g.stroke();
    label(t,x,168,60,paper,true);
  }
  // 右边的点餐牌，大字和价钱可从街边辨认。
  g.fillStyle = ink; g.fillRect(0,340,850,684);
  g.strokeStyle = '#cfb781'; g.lineWidth = 5; g.strokeRect(17,357,816,650);
  label('堂 食  ·  外 带',425,450,78,'#ffe294');
  g.strokeStyle = '#ffe294'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(68,523); g.lineTo(782,523); g.stroke();
  for (const [i,dish] of MENUS.rolls.dishes.entries()) {
    const y = 608+i*148;
    g.textAlign = 'left'; label(dish.name,58,y,75,paper);
    g.textAlign = 'right'; label('¥'+dish.price,794,y,75,'#ffcf7b');
  }
  // 柜台前的圆形碗筷标记和短招牌。
  g.fillStyle = red; g.fillRect(868,340,668,684);
  g.strokeStyle = paper; g.lineWidth = 12;
  g.beginPath(); g.arc(1202,678,291,0,Math.PI*2); g.stroke();
  g.fillStyle = paper;
  g.beginPath(); g.arc(1202,680,190,0,Math.PI); g.fill();
  g.fillRect(1002,658,400,17); g.fillRect(1116,858,172,22);
  for (const x of [1124,1202,1280]) {
    g.beginPath(); g.moveTo(x,618); g.bezierCurveTo(x+52,560,x-48,542,x+6,475); g.stroke();
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

function shop() {
  const parts: THREE.BufferGeometry[] = [], signs: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: number, glow = 0) => parts.push(tag(g,color,glow));
  const box = (x:number,y:number,z:number,w:number,h:number,d:number,color:number,glow=0) =>
    add(new THREE.BoxGeometry(w,h,d).translate(x,y,z),color,glow);
  const pot = (x:number,y:number,z:number,base:number,top:number,h:number,color:number) =>
    add(new THREE.CylinderGeometry(top,base,h,16).translate(x,y+h/2,z),color);
  function sign(x:number,y:number,z:number,w:number,h:number,u:number,v:number,a:number,b:number) {
    const face = new THREE.PlaneGeometry(w,h).translate(x,y,z);
    const uv = face.attributes.uv;
    for (let i=0; i<uv.count; i++) uv.setXY(i,(u+uv.getX(i)*a)/1536,1-(v+(1-uv.getY(i))*b)/1024);
    signs.push(face);
  }
  // 地基顺着街沿压入坡地。三面封闭，内墙贴浅色瓷砖。
  box(0,-.085,0,4.26,.42,2.62,0x6e766f);
  box(0,1.55,-1.24,4.22,3.23,.12,GREEN);
  box(0,1.64,-1.165,4,2.54,.03,0xadbbb1);
  for (let i=0; i<=18; i++) box(-1.98+i*.22,1.64,-1.14,.009,2.54,.011,0x83988d);
  for (let i=0; i<=11; i++) box(0,.45+i*.22,-1.14,4,.009,.011,0x829989);
  for (const s of [-1,1]) {
    box(2.06*s,1.5,0,.12,3.08,2.53,GREEN);
    box(2.01*s,1.36,1.21,.13,2.8,.15,DARK);
    box(1.95*s,1.41,1.298,.028,2.83,.013,HONEY);
    for (let i=0; i<14; i++) box(2.12*s,1.33,i*.18-1.19,.04,2.52,.04,0x336558);
  }
  box(0,2.73,0,4.44,.19,2.83,DARK);
  box(0,2.66,.21,3.95,.043,2.25,WOOD);
  box(0,3.14,1.18,4.42,.98,.23,GREEN);
  sign(0,3.14,1.302,4.30,.9,4,4,1528,323);
  box(0,3.657,1.18,4.52,.065,.46,RED);
  // 斜撑、帆布遮阳篷和独立垂边。
  for (let i=0; i<17; i++) {
    const x = (i-8)*.26, col = i%2 ? CREAM : RED;
    add(new THREE.BoxGeometry(.261,.046,1.18).rotateX(.22).translate(x,2.621,1.746),col);
    box(x,2.407,2.313,.261,.18,.037,col);
    box(x,2.347,2.336,.261,.025,.009,HONEY);
  }
  for (const x of [-1.86,1.86]) {
    add(new THREE.BoxGeometry(.042,.048,1.14).rotateX(-.46).translate(x,2.2,1.747),DARK);
    box(x,2.24,1.28,.055,.5,.057,HONEY);
  }
  box(0,2.55,1.23,3.91,.037,.05,0xffdf98,5);
  // 柜台，木条包面、搪瓷碗和点餐牌。
  box(0,.48,.84,4,.89,.79,0x583621);
  for (let i=0;i<38;i++) box((i-18.5)*.104,.47,1.241,.084,.84,.04,WOOD);
  box(0,.12,1.245,4,.12,.055,GREEN);
  box(0,.937,.9,4.18,.086,.86,STEEL);
  box(0,.869,1.288,4.15,.032,.035,HONEY);
  sign(0,.519,1.28,.627,.627,871,345,659,670);
  box(1.39,1.64,1.118,1.06,.948,.11,WOOD);
  sign(1.39,1.64,1.177,1.012,.895,6,346,839,670);
  box(1.39,2.36,1.11,.033,.52,.022,DARK);
  for (const x of [-1.53,-.58,.55]) {
    box(x,2.47,.87,.028,.33,.028,DARK);
    pot(x,2.19,.87,.161,.065,.144,RED);
    add(new THREE.SphereGeometry(.074,10,6).translate(x,2.176,.87),0xffdd89,5);
  }
  box(0,1.65,-.93,3.85,.046,.4,WOOD);
  box(0,.62,-.94,3.87,.98,.42,GREEN);
  box(0,1.14,-.92,3.95,.06,.5,STEEL);
  for (let i=0;i<12;i++) {
    const x = i*.24-1.73;
    for (let j=0; j<=i%4; j++) pot(x,1.674+j*.029,-.915,.063,.106,.09,CREAM);
    pot(x,1.741+(i%4)*.029,-.915,.102,.104,.009,GREEN);
  }
  // 抽屉式蒸柜、蒸笼和调味瓶。
  box(-1.55,1.34,.82,.73,.72,.62,DARK);
  for (let i=0; i<5; i++) {
    const y = 1.065+.136*i;
    box(-1.55,y,1.152,.697,.11,.065,STEEL);
    box(-1.55,y,1.216,.268,.037,.072,WOOD);
  }
  box(-1.55,1.697,.82,.78,.03,.67,STEEL);
  for (let i=0;i<3;i++) {
    pot(-.88,.978+i*.128,1.008,.224,.225,.117,HONEY);
    pot(-.88,1.077+i*.128,1.008,.227,.225,.022,WOOD);
  }
  pot(-.88,1.364,1.008,.231,.17,.055,0xdcb068);
  box(-.88,1.434,1.008,.112,.034,.04,WOOD);
  for (const [i,color] of [RED,0x5a361f,0xe5ac46].entries()) {
    const x = .216+i*.138;
    pot(x,.98,1.087,.049,.048,.165,color);
    pot(x,1.145,1.087,.048,.013,.057,CREAM);
  }
  for (let j=0; j<5; j++) pot(-.268,.982+j*.025,1.07,.084,.141,.07,CREAM);
  const frame = new THREE.Mesh(mergeGeometries(parts)!,propMaterial());
  frame.castShadow = frame.receiveShadow = true;
  const map = lettering();
  const mat = new THREE.MeshStandardMaterial({map, emissiveMap:map, emissive:0xffffff, roughness:.7});
  const panels = new THREE.Mesh(mergeGeometries(signs)!,mat);
  panels.receiveShadow = true;
  const group = new THREE.Group();
  group.add(frame,panels);
  return { group, mat };
}

/** 低密度暖白水汽。粒子只在着色器里改变位置，远处不绘制。 */
function steam() {
  const geometry = new THREE.BufferGeometry();
  const seeds = new Float32Array(18*3), rng = makeRng(27);
  for (let i=0; i<seeds.length; i++) seeds[i] = rng();
  geometry.setAttribute('position',new THREE.BufferAttribute(seeds,3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0,.45,0),1);
  const material = new THREE.ShaderMaterial({
    uniforms:{ uTime:{ value:0 }, uHeight:{ value:720 } },
    transparent:true, depthWrite:false,
    vertexShader:`
      uniform float uTime, uHeight;
      varying float opacity;
      void main(){
        float age = fract(position.x + uTime * (.36 + .15*position.y));
        float x = (position.z-.5)*.26 + age*.14*sin(age*4. + 6.28*position.y);
        vec3 p = vec3(x, .88*age, (position.y-.5)*.23);
        vec4 eye = modelViewMatrix*vec4(p,1.);
        opacity = smoothstep(.0,.22,age)*pow(1.-age,1.23)*.112;
        gl_PointSize = clamp((.065 + .27*age)*uHeight*projectionMatrix[1][1]/max(.5,-eye.z),1.,144.);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader:`
      varying float opacity;
      void main(){
        vec2 d = gl_PointCoord - .5;
        float a = 1.-smoothstep(.0,.25,dot(d,d));
        gl_FragColor = vec4(1.,.97,.91,opacity*a);
      }`,
  });
  const cloud = new THREE.Points(geometry,material);
  cloud.position.set(-.88,1.436,1.04);
  return cloud;
}

function build(site: Stall, city: City, { group,mat }: ReturnType<typeof shop>) {
  const look = { ...randomLook(makeRng(450)), skin:0xe8b089, hair:0x312221, hairStyle:4 as const,
    top:'shirt' as const, topCol:0xf1e8cf, botCol:GREEN, glasses:false, height:.97, bag:null };
  const seller = new Human(buildHumanGeometry(look), look.height);
  seller.group.position.set(-.08,.12,.09);
  seller.action = 'talk';
  const cloud = steam();
  group.add(seller.group, cloud);
  group.position.set(site.x,city.heightAt(site.x,site.z,city.ground(site.x,site.z)+.35),site.z);
  group.rotation.y = site.yaw;
  return { group,mat,seller,cloud };
}

export class RiceRollShop {
  private detail?: ReturnType<typeof build>;
  private parts?: ReturnType<typeof shop>;
  /** 店面可以提前建好编译，走近时再加上老板并放进场景。 */
  get model() { return (this.parts ??= shop()).group; }
  constructor(readonly site: Stall) {}
  get counter() { return this.site.counter; }
  update(scene: THREE.Scene, city: City, eye: THREE.Vector3, dt: number, height: number) {
    const q = this.site, d = (eye.x-q.x)**2 + (eye.z-q.z)**2;
    if (d > 128**2) {
      if (this.detail) this.detail.group.visible = false;
      return;
    }
    if (!this.detail) {
      this.detail = build(q,city,this.parts ??= shop());
      scene.add(this.detail.group);
    }
    const { group,mat,seller,cloud } = this.detail;
    group.visible = true;
    mat.emissiveIntensity = .27 + env.uNight.value*.55;
    seller.group.visible = d < 45**2;
    if (seller.group.visible && dt) seller.update(dt,0);
    cloud.visible = d < 25**2;
    if (cloud.visible) {
      cloud.material.uniforms.uTime.value += dt;
      cloud.material.uniforms.uHeight.value = height;
    }
  }
}
