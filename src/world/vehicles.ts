// 车辆外形：沿车长放样出车身和座舱，轮子、灯、牌照另加。朝向 +z，原点在地面中心。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { tag, boxG, loft, type G } from './geometry';
import type { Damage } from './damage';
import { crumple, panelGeometry, PanelState } from './damageMaterial';
import { driverShell, streetShell } from './sedan';
import { caliper, fixedWheels, HUB_TAG, roadWheel } from './carWheels';
import { distantShell } from './carDistance';
import { modelFor, profiles, type Model } from './carDesign';
import { registration } from './plates';
import { plateAtlas, PLATE_GLSL } from './plateAtlas';
import { cabin, Instruments, steeringWheel } from './cabin';
import { van } from './van';
import { bus } from './bus';
import { joinPanels } from './carDoor';
import { DRIVER_X, driverSeat, seatLift, WHEEL, wheelTurn } from '../actors/driving';
import { Scooter } from './scooter';
import { BUS_RADIUS, playerAxles, TYRE_RADIUS, type Chassis } from '../actors/dynamics';
import { env } from './materials';
import { splitDepth } from '../engine/sceneGraph';
import type { City } from './city';
import { clamp, smooth } from '../util/math';
import { ContactShadows } from './contact';
import { slotAt, StreetParking, streetKey, streetType, type StreetCar } from './parking';
import { cabinLift, fleetGlass, GlassView, GLASS as GLASS_GLSL } from './glass';

import { BUS_AXLES, VAN_AXLES, CAR_SIZE, PARKED_STRIDE, parkedType, type CarType } from './vehicleSize';
export { CAR_SIZE, type CarType } from './vehicleSize';
export const CAR_TYPES: CarType[] = ['sedan', 'suv', 'taxi', 'bus', 'van', 'scooter'];

/** 返回 [喷漆部分, 其余部分] */
function model(t: Model): [G, G] {
  if (t === 'bus') {
    const [paint,trim,glass]=bus();
    return [paint,joinPanels([trim,glass,...fixedWheels('spoke',BUS_AXLES)])];
  }
  if (t === 'scooter') {
    const paint = [loft([[-0.82, 0.1, 0.62, 0.74], [-0.6, 0.15, 0.42, 0.78], [-0.2, 0.15, 0.34, 0.74], [-0.02, 0.13, 0.28, 0.4], [0.36, 0.13, 0.28, 0.38], [0.5, 0.15, 0.36, 0.9], [0.62, 0.12, 0.5, 1.0]], 0.6, 12), new THREE.TorusGeometry(0.27, 0.05, 6, 14, Math.PI * 0.8).rotateY(Math.PI / 2).translate(0, 0.27, 0.72)].map((g) => tag(g, 0xffffff));
    const w = (z: number) => [tag(new THREE.TorusGeometry(0.21, 0.06, 8, 18).rotateY(Math.PI / 2).translate(0, 0.27, z), 0x17181a), tag(new THREE.CylinderGeometry(0.15, 0.15, 0.07, 12).rotateZ(Math.PI / 2).translate(0, 0.27, z), 0x9aa0a4)];
    const g = [...w(-0.62), ...w(0.72), tag(boxG(0.26, 0.09, 0.62, 0, 0.8, -0.4), 0x1c1e20), tag(boxG(0.62, 0.04, 0.04, 0, 1.04, 0.46), 0x25282b), tag(boxG(0.14, 0.12, 0.06, 0, 0.92, 0.65), 0xf6f6f0, 1), tag(boxG(0.14, 0.06, 0.05, 0, 0.7, -0.83), 0xa01418, 2), ...[-1, 1].flatMap((s) => [tag(new THREE.CylinderGeometry(0.008, 0.008, 0.2, 5).translate(s * 0.24, 1.14, 0.46), 0x25282b), tag(boxG(0.12, 0.07, 0.02, s * 0.27, 1.25, 0.46), 0x25282b)])]; return [mergeGeometries(paint)!, mergeGeometries(g)!];
  }
  if (t === 'van') {
    const [paint,trim,glass]=van();
    return [paint,joinPanels([trim,glass,...fixedWheels('spoke',VAN_AXLES)])];
  }
  return streetShell(t);
}
const cache = new Map<Model, [G,G]>();
export function carGeometry(t: Model) {
  let g=cache.get(t);
  if (!g) cache.set(t,g=model(t));
  return g;
}
const paintM = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.31, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 1.3 });

function paintReflections(material: THREE.MeshPhysicalMaterial, view: GlassView) {
  material.onBeforeCompile=s=>{
    Object.assign(s.uniforms,{
      uNight:env.uNight, uWet:env.uWet, uWalls:{value:view.walls},
      uHorizon:{value:view.horizon}, uZenith:{value:view.zenith},
    });
    s.fragmentShader=s.fragmentShader.replace('#include <common>',`#include <common>
      #define BODY_PAINT
      uniform float uNight, uWet;
      ${GLASS_GLSL}`)
      .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
        roughnessFactor -= .08*uWet;`)
      .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
        totalEmissiveRadiance += coatReflection(vViewPosition,normal);`);
  };
}

/** 1 前灯，2 尾灯，3 顶灯，4 倒车，5 高位制动，6 日行，7 车牌灯，8 玻璃，10/11 前后号牌，12 底托。负值是漆面。
 *  x 车灯启用，y 刹车。玩家车 z 为倒车灯，车流复用 z 传递轮圈转角。 */
function trimMaterial(lamp = new THREE.Vector3(), glass?: GlassView, plate = new THREE.Vector3()) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.43, metalness: 0.2, envMapIntensity: 1.3 });
  if (glass) {
    m.defines = { ...m.defines, LOCAL_GLASS: 1 };
    m.transparent = true;
    m.depthWrite = false;
    m.opacity = glass===fleetGlass ? .29 : .4;
    m.side = THREE.DoubleSide;
    // 这张纹理只在 onBeforeCompile 绑定到 uniform，随车窗材质一起释放。
    if (glass!==fleetGlass) m.addEventListener('dispose', () => glass.walls.dispose());
  }
  m.onBeforeCompile = (s) => {
    const view=glass ?? fleetGlass;
    Object.assign(s.uniforms, {
      uWalls: { value: view.walls }, uHorizon: { value: view.horizon }, uZenith: { value: view.zenith },
      uNight: env.uNight, uWet: env.uWet, uLamp: { value: lamp },
      uPlates: {value:plateAtlas()}, uReg: {value:plate},
    });
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
      attribute float glow;
      varying float vGl;
      varying vec3 vLamp, vReg;
      #ifdef FLEET
        attribute vec3 lamp, registration;
        varying vec3 vWindowRay;
      #else
        uniform vec3 uLamp, uReg;
      #endif`).replace('#include <color_vertex>', `#include <color_vertex>
      vGl = glow > 11.5 ? 0. : glow;
      #ifdef FLEET
        if (glow >= 0.) vColor.rgb = color;
        vLamp = vec3(lamp.xy,0.);
        if (glow>8.01 && glow<9.5) {
          mat4 car = modelMatrix * instanceMatrix;
          vWindowRay = position - (cameraPosition-car[3].xyz)*mat3(car);
          vec3 offset = vec3(0.,fract(glow)-.1,0.);
          // 厢式车和公交的前排更靠前，公交方向盘还向左偏。
          if (offset.y>.3) offset.xz = offset.y>.55
            ? vec2(${driverSeat('bus').x-DRIVER_X},${driverSeat('bus').z-driverSeat('sedan').z})
            : vec2(0.,${driverSeat('van').z-driverSeat('sedan').z});
          vColor.rgb = position - offset;
        }
        vReg = registration;
      #else
        vLamp = uLamp;
        vReg = uReg;
      #endif`).replace('#include <begin_vertex>', `#include <begin_vertex>
      if (glow > 9.5 && glow < 12.5 && vReg.x < .5) transformed.x *= 440./480.;
      #ifdef FLEET
        if (glow > 13.) {
          float axle = glow-${HUB_TAG.toFixed(1)};
          vec2 hub = vec2(abs(axle)>2. ? ${BUS_RADIUS} : ${TYRE_RADIUS},axle);
          float c = cos(lamp.z), s = sin(lamp.z);
          transformed.yz = hub + mat2(c,s,-s,c)*(transformed.yz-hub);
        }
      #endif`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      #define PANEL_TRIM
      varying float vGl;
      varying vec3 vLamp;
      uniform float uNight, uWet;
      ${PLATE_GLSL}
      ${GLASS_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vGl > 9.5) diffuseColor.rgb = plateColor(vColor.rg);
        #ifdef FLEET
          else if (vGl > 8.01) diffuseColor.rgb = cabinTint(vColor.rgb,vLamp.x);
        #endif`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (vGl > 9.5) roughnessFactor = .52;
        else if (vGl < -.5) roughnessFactor = .28 - .08 * uWet;
        else if (vGl > .5) roughnessFactor = .16;`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        if (vGl > 9.5) metalnessFactor = .05;
        else if (vGl > 7.5) metalnessFactor = .52;
        else if (vGl < -.5) metalnessFactor = .31;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        #ifdef FLEET
          if (vGl < -.5) totalEmissiveRadiance += coatReflection(vViewPosition,normal);
        #endif
        #if defined(LOCAL_GLASS) || defined(FLEET)
          if (vGl > 7.5 && vGl < 9.5) {
            vec3 eye = normalize(vViewPosition);
            vec3 reflected = inverseTransformDirection(reflect(-eye, normal), viewMatrix);
            vec3 wp = cameraPosition - (vec4(vViewPosition,0.) * viewMatrix).xyz;
            float edge = pow(1. - clamp(dot(normal,eye),0.,1.),3.);
            #ifdef LOCAL_GLASS
              diffuseColor.a += .37 * edge + (vGl > 8.95 ? .19 : 0.);
              diffuseColor.a *= mix(.09,1.,smoothstep(.68,1.84,length(vViewPosition)));
              float fresnel = .19 + .47 * edge;
            #else
              float fresnel = (.16 + .43 * edge) * (1. - smoothstep(24.,62.,length(vViewPosition)));
            #endif
            if (fresnel > .001) totalEmissiveRadiance += streetGlass(reflected,wp) * vec3(.76,.91,1.) * fresnel;
          }
        #endif
        if (vGl > 9.5) {
          vec2 offset = vec2(abs(vColor.r-.5)-.26, (1.-vColor.g)*.30);
          float lamp = vGl > 10.5 ? vLamp.x*uNight*(.31+.49*exp(-15.*dot(offset,offset))) : 0.;
          totalEmissiveRadiance += diffuseColor.rgb*(.12+lamp*vec3(1.,.98,.91));
        } else if (vGl > .5 && vLamp.x > .5) {
          float light = max(uNight, .48 * uWet);
          vec3 e = vec3(0.);
          if (vGl < 1.5) e = vec3(1., .98, .91) * (.16 + 4.2 * light);
          else if (vGl < 2.5) e = vec3(1., .005, .012) * (.035 + .72 * light + 1.13 * vLamp.y);
          else if (vGl < 3.5) e = vec3(.6, .8, 1.) * (.12 + 1.65 * uNight);
          else if (vGl < 4.5) e = vec3(2.5) * vLamp.z;
          else if (vGl < 5.5) e = vec3(1.88, .006, .012) * vLamp.y;
          else if (vGl < 6.5) e = vec3(.75, .91, 1.) * (1.25 + light * 1.6);
          else if (vGl < 7.5) e = vec3(.15, .26, .18) * light;
          totalEmissiveRadiance += e;
        }`);
  };
  return m;
}
export const PAINTS = [0xf4f5f6, 0xf4f5f6, 0xe9ebec, 0x1b1d20, 0x1b1d20, 0x8f959b, 0x5c6268, 0x26415f, 0x8c1f24, 0x2f5147, 0xc9b38e, 0x7ea6c4];

export const streetColor = (code: number) => PAINTS[Math.floor(code * 7.3) % PAINTS.length];
export const streetPaint = (car:StreetCar) => car.traffic ? car.traffic.color : streetColor(car.code);

/** 单独一辆（玩家用），颜色可换 */
export class CarMesh {
  readonly group = new THREE.Group();
  private body = new THREE.Group();
  private paint = paintM.clone();
  private panels?: PanelState;
  private surfaces: {mesh: THREE.Mesh; base:G}[] = [];
  private shell?: THREE.MeshStandardMaterial;
  private depth?: THREE.MeshDepthMaterial;
  private lamp = new THREE.Vector3();
  readonly glass?: GlassView;
  readonly scooter?: Scooter;
  private trim: THREE.MeshStandardMaterial;
  private wheels?: THREE.InstancedMesh;
  private calipers?: THREE.InstancedMesh;
  private alloy?: THREE.MeshStandardMaterial;
  private windows?: THREE.MeshStandardMaterial;
  private wheel?: THREE.Mesh;
  private instruments?: Instruments;
  private rotation = 0;
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private transform = new THREE.Matrix4();

  readonly registration: THREE.Vector3;
  readonly model: Model;
  constructor(readonly type: CarType, color: number, plateKey = color, fleet = false) {
    this.registration = registration(type,plateKey);
    const model = this.model = modelFor(type,this.registration);
    this.trim = trimMaterial(this.lamp,undefined,this.registration);
    this.paint.color.set(color);
    if (model === 'scooter') {
      this.scooter = new Scooter(this.group, this.paint, this.trim);
      return;
    }
    const [a,b,glass] = model==='van' ? van() : model==='bus' ? bus() : driverShell(model);
    this.group.add(this.body);
    this.body.position.y = .54;
    this.glass = fleet ? fleetGlass : new GlassView();
    paintReflections(this.paint,this.glass);
    this.panels = new PanelState(type);
    this.shell = crumple(trimMaterial(this.lamp,undefined,this.registration),this.panels);
    this.depth = crumple(new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking}),this.panels);
    for (const m of [new THREE.Mesh(a,crumple(this.paint,this.panels)),new THREE.Mesh(b,this.shell)]) {
      m.customDepthMaterial = this.depth;
      m.position.y = -.54;
      m.castShadow = m.receiveShadow = true;
      this.body.add(m);
      this.surfaces.push({mesh:m,base:m.geometry});
    }
    this.windows = crumple(trimMaterial(this.lamp,this.glass),this.panels);
    const panes = new THREE.Mesh(glass,this.windows);
    const interior = new THREE.Mesh(cabin(type),this.shell);
    this.surfaces.push({mesh:panes,base:glass},{mesh:interior,base:interior.geometry});
    interior.receiveShadow = true;
    panes.position.y = interior.position.y = -.54;
    this.body.add(panes,interior);
    const seat = driverSeat(type);
    if (!fleet) {
      this.instruments = new Instruments();
      this.instruments.mesh.position.set(seat.x-DRIVER_X,seat.y-.54,seat.z);
      this.body.add(this.instruments.mesh);
    }
    this.wheel = new THREE.Mesh(steeringWheel(),this.trim);
    this.wheel.position.set(seat.x,seat.y+WHEEL.y-.54,seat.z+WHEEL.z);
    this.wheel.rotation.x = WHEEL.rake;
    this.body.add(this.wheel);
    this.alloy = trimMaterial(this.lamp,undefined,this.registration);
    const wheel = model==='van' || model==='bus' ? 'spoke' : profiles[model].wheel;
    this.wheels = new THREE.InstancedMesh(roadWheel(wheel,type==='bus',!fleet || wheel==='blade'), this.alloy, 4);
    this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wheels.castShadow = this.wheels.receiveShadow = true;
    splitDepth(this.wheels);
    this.group.add(this.wheels);
    this.wheels.boundingSphere = new THREE.Sphere(new THREE.Vector3(0,.35,0),type==='bus' ? 4.2 : 2.35);
    if (wheel==='blade') {
      this.calipers=new THREE.InstancedMesh(caliper,this.alloy,4);
      this.calipers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.calipers.boundingSphere=this.wheels.boundingSphere;
      this.calipers.receiveShadow=true;
      this.group.add(this.calipers);
    }
    this.spin(0);
  }
  /** 主角留在场景根节点，座位跟随车身俯仰和侧倾，独立于轮胎的旋转。 */
  seatDriver(g: THREE.Group) {
    const { x,y,z } = driverSeat(this.type);
    g.position.set(x,y+seatLift(g.scale.y)-this.body.position.y,z)
      .applyQuaternion(this.body.quaternion).add(this.body.position)
      .applyQuaternion(this.group.quaternion).add(this.group.position);
    g.quaternion.copy(this.group.quaternion).multiply(this.body.quaternion);
  }
  private contact = new THREE.Vector3();
  private get radius() { return this.type==='bus' ? BUS_RADIUS : TYRE_RADIUS; }
  private spin(steer: number, city?: City) {
    if (!this.wheels) return;
    // 阿克曼转向，内侧前轮比外侧多转一点。
    if (this.wheel) this.wheel.rotation.z = wheelTurn(steer);
    const axles = playerAxles(this.type), wheelbase = axles.front-axles.rear;
    const curvature = Math.tan(steer) / wheelbase;
    const { position,quaternion,rotation } = this.group;
    const loaded = city?.raster.has(city.tileOf(position.x,position.z));
    const vertical = Math.cos(rotation.x)*Math.cos(rotation.z);
    for (let i = 0; i < 4; i++) {
      const side = (i & 1) ? 1 : -1, front = i >= 2, x = side * axles.halfTrack;
      const angle = front ? Math.atan(wheelbase * curvature / (1 - x * curvature)) : 0;
      this.euler.set(this.rotation * side, angle + (side > 0 ? 0 : Math.PI), 0);
      const z = front ? axles.front : axles.rear;
      // 四个接地点未必共面。车身取平均坡向，悬架单独吸收路沿和折坡的剩余高度差。
      let travel = 0;
      if (city && loaded) {
        const q = this.contact.set(x,0,z).applyQuaternion(quaternion).add(position);
        const h = city.heightAt(q.x,q.z,position.y+.35);
        if (Math.abs(h-q.y)<.4) travel = clamp((h-q.y)/vertical,-.075,.047);
      }
      this.transform.makeRotationFromEuler(this.euler).setPosition(x,this.radius+travel,z);
      this.wheels.setMatrixAt(i,this.transform);
      if (this.calipers) {
        // 卡钳固定在转向节上，只随车轮转向、升降。
        this.euler.x=0;
        this.transform.makeRotationFromEuler(this.euler).setPosition(x,this.radius+travel,z);
        this.calipers.setMatrixAt(i,this.transform);
      }
    }
    this.wheels.instanceMatrix.needsUpdate = true;
    if (this.calipers) this.calipers.instanceMatrix.needsUpdate=true;
  }
  get braking() { return this.lamp.y > .5; }
  private closing?:{side:number;amount:number;t:number};
  get closingDoor() { return !!this.closing; }
  door(side:number,amount:number) { this.panels?.door.open(side,amount); }
  closeDoor(side:number,amount:number) {
    this.door(side,amount);
    this.closing={side,amount,t:0};
  }
  doorFrame(dt:number) {
    const d=this.closing;
    if (!d) return;
    d.t+=dt;
    this.door(d.side,d.amount*smooth(.37,0,d.t));
    if (d.t>=.37) this.closing=undefined;
  }
  setDamage(d?: Damage) {
    this.panels?.set(d);
    for (const {mesh,base} of this.surfaces) mesh.geometry = d ? panelGeometry(base) : base;
  }
  setColor(c: number) { this.paint.color.set(c); }
  /** 近景车流没有独立的底盘模拟，直接读取路程，镜头远近切换时轮辐相位保持一致。 */
  follow(distance:number, steer:number, braking:boolean) {
    this.lamp.set(1,braking ? 1 : 0,0);
    this.rotation=(distance/this.radius)%(2*Math.PI);
    this.spin(steer);
  }
  animate(distance: number, speed: number, state: Chassis, brake: boolean, steering = 0, city?: City) {
    this.lamp.set(1, state.braking || brake ? 1 : 0, speed < -.1 ? 1 : 0);
    if (this.scooter) { this.scooter.spin(distance,steering); return; }
    this.body.rotation.set(state.pitch, 0, state.roll);
    this.instruments?.update((speed < 0 ? -1 : 1)*Math.hypot(speed,state.lateral),state.pitch);
    this.rotation = (this.rotation + distance / this.radius) % (2 * Math.PI);
    this.spin(state.steer,city);
  }
  park(city?: City) {
    this.closing=undefined;
    this.door(1,0);
    this.lamp.set(0, 0, 0);
    this.scooter?.spin(0,0);
    this.body.rotation.set(0, 0, 0);
    this.instruments?.update(0,0);
    this.spin(0,city);
  }
  dispose() {
    this.paint.dispose();
    this.trim.dispose();
    this.alloy?.dispose();
    this.shell?.dispose();
    this.depth?.dispose();
    this.windows?.dispose();
    this.instruments?.mesh.dispose();
    this.wheels?.dispose();
    this.calipers?.dispose();
  }
}

/** 远处仍可看见车窗和前后灯，车身、玻璃、轮胎合并为一次绘制。 */
function distantCar(t: Model): G {
  if (t!=='bus' && t!=='van' && t!=='scooter') return distantShell(t);
  const [l,w,h] = CAR_SIZE[t], parts: G[] = [];
  const body = (g: G) => tag(g, 0xffffff, -1);
  if (t === 'scooter') {
    parts.push(body(boxG(.3, .38, 1.38, 0, .5, -.02)), tag(boxG(.31, .1, .55, 0, .75, -.3), 0x232329));
    for (const s of [-1, 1]) parts.push(tag(boxG(.12, .5, .5, 0, .25, s * .62), 0x15161a));
    parts.push(body(boxG(.3, .5, .2, 0, .71, .55)), tag(boxG(.18, .12, .04, 0, .86, .65), 0xffffff, 1), tag(boxG(.16, .08, .03, 0, .62, -.72), 0x9b1315, 2));
  } else {
    const belt=h*.5, end=l*.95;
    parts.push(body(loft([[-l,w*.86,.3,belt-.04],[-end,w,.2,belt+.08],[end,w,.2,belt],[l,w*.83,.29,belt-.12]],.27,8)));
    const rz=-l*.96, fz=l*(t==='van' ? .53 : .94);
    parts.push(tag(loft([[-end,w*.8,belt,h-.1],[rz,w*.86,belt,h-.04],[fz,w*.86,belt-.02,h-.04],
      [l*.99,w*.8,belt-.08,t==='bus' ? h-.12 : belt+.02]],.28,8),0x263340,8+cabinLift(t)));
    parts.push(body(boxG(w*1.52,.085,fz-rz,0,h-.06,(rz+fz)/2)));
    for (const s of [-1,1]) {
      for (const a of [-1,1]) parts.push(tag(new THREE.CylinderGeometry(.39,.39,.23,8).rotateZ(Math.PI/2)
        .translate((w-.085)*s,.39,l*.61*a),0x17181a));
      parts.push(tag(boxG(.34,.1,.13,w*.68*s,belt-.22,l*.99),0xdce4ea,1),
        tag(boxG(.44,.1,.12,w*.63*s,belt-.13,-l*.99),0x9b1315,2));
    }
  }
  return mergeGeometries(parts)!;
}
const bodies=new Map<Model,G>(), simple=new Map<Model,G>(), distant=new Map<Model,G>();
function batchGeometry(model: Model, medium: boolean) {
  const cache = medium ? simple : bodies;
  let geo=cache.get(model);
  if (!geo) {
    const [a,b]=medium && model!=='scooter' && model!=='bus' && model!=='van'
      ? streetShell(model,true) : carGeometry(model);
    geo=mergeGeometries([a,b])!;
    (geo.getAttribute('glow').array as Float32Array).fill(-1,0,a.getAttribute('position').count);
    cache.set(model,geo);
  }
  return geo;
}

type Batch = {
  mesh: THREE.InstancedMesh; lamp: THREE.InstancedBufferAttribute; reg: THREE.InstancedBufferAttribute;
  crush?: THREE.InstancedBufferAttribute; locus?: THREE.InstancedBufferAttribute;
};
function trafficMaterial() {
  const m=trimMaterial();
  m.defines={...m.defines,FLEET:1};
  return m;
}
let fleetDamaged: THREE.MeshStandardMaterial | undefined, fleetDepth: THREE.MeshDepthMaterial | undefined;
let fleetMaterial: THREE.MeshStandardMaterial | undefined;
export class CarPool {
  readonly group = new THREE.Group();
  private batches: Batch[] = [];
  private levels = new Map<CarType,{near: Map<Model,Batch>; medium: Map<Model,Batch>; damaged: Map<Model,Batch>; far: Map<Model,Batch>}>();
  private mat = new THREE.Matrix4();
  private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private q = new THREE.Quaternion();
  private c = new THREE.Color();
  private reg = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private v = new THREE.Vector3();
  private eye = new THREE.Vector3();

  constructor(types: CarType[], private max: number) {
    for (const t of types) this.levels.set(t,{near:new Map(),medium:new Map(),damaged:new Map(),far:new Map()});
  }

  private createBatch(t: CarType, base: G, far: boolean, damaged = false) {
    const max = this.max;
    const material = damaged ? fleetDamaged ??= crumple(trafficMaterial()) : fleetMaterial ??= trafficMaterial();
    // 停放车和车流共享顶点，只有变换、灯态和颜色分别更新。
    const geo = new THREE.BufferGeometry();
    geo.setIndex(base.index);
    for (const k in base.attributes) geo.setAttribute(k, base.attributes[k]);
    const lamp = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    // 编号每段只有 15 位。远景和两轮车没有牌面，所有实例复用一个零值。
    const shared = far || t==='scooter';
    const reg = new THREE.InstancedBufferAttribute(new Uint16Array(shared ? 3 : max*3),3,false,shared ? max : 1);
    if (!shared) reg.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('lamp', lamp);
    geo.setAttribute('registration',reg);
    const mesh = new THREE.InstancedMesh(geo, material, max);
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = !far;
    mesh.count = 0;
    mesh.visible = false;
    mesh.setColorAt(0, this.c.set(0xffffff));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    splitDepth(mesh);
    this.group.add(mesh);
    const batch: Batch = {mesh,lamp,reg};
    if (damaged) {
      mesh.customDepthMaterial = fleetDepth ??= crumple(new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking}));
      const [hl,hw] = CAR_SIZE[t];
      const crush = batch.crush = new THREE.InstancedBufferAttribute(new Uint8Array(max*4),4,true);
      const locus = batch.locus = new THREE.InstancedBufferAttribute(new Int8Array(max*4),4,true);
      geo.setAttribute('crush',crush.setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('locus',locus.setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('shellSize',new THREE.InstancedBufferAttribute(new Float32Array([hw,hl]),2,false,max));
    }
    this.batches.push(batch);
    return batch;
  }

  begin(eye: THREE.Vector3) {
    this.eye.copy(eye);
    for (const b of this.batches) b.mesh.count = 0;
  }
  add(t: CarType, x: number, y: number, z: number, yaw: number, pitch: number, bank: number, color: number, lit = true, braking = false, plateKey = color, damage?: Damage, distance = 0) {
    const pos = this.v.set(x, y, z);
    const d2=pos.distanceToSquared(this.eye), near=d2<72**2;
    // 远景省去车牌和内饰，仍由同一个车辆身份选择外观。只细分近处受损车的车壳。
    const levels=this.levels.get(t)!;
    const model=t==='scooter' ? t : modelFor(t,registration(t,plateKey,this.reg));
    const damaged=near && !!damage && t!=='scooter';
    const medium=near && !damaged && d2>=28**2 && (t==='sedan' || t==='suv' || t==='taxi');
    const map=!near ? levels.far : damaged ? levels.damaged : medium ? levels.medium : levels.near;
    let batch=map.get(model);
    if (!batch) {
      let base: G;
      if (near) base=batchGeometry(model,medium);
      else {
        base=distant.get(model) ?? distantCar(model);
        distant.set(model,base);
      }
      batch=this.createBatch(t,damaged ? panelGeometry(base,true) : base,!near,damaged);
      map.set(model,batch);
    }
    const { mesh, lamp, reg, crush, locus } = batch;
    const i = mesh.count;
    if (i >= mesh.instanceMatrix.count) return;
    this.mat.compose(pos, this.q.setFromEuler(this.e.set(pitch, yaw, bank)), this.one);
    mesh.setMatrixAt(i, this.mat);
    mesh.setColorAt(i, this.c.set(color));
    lamp.setXYZ(i, lit ? 1 : 0, braking ? 1 : 0, (distance/(t==='bus' ? BUS_RADIUS : TYRE_RADIUS))%(2*Math.PI));
    if (near && t!=='scooter') reg.setXYZ(i,this.reg.x,this.reg.y,this.reg.z);
    if (damage && crush && locus) {
      const d = damage.depth, p = damage.at;
      crush.setXYZW(i,d[0],d[1],d[2],d[3]);
      locus.setXYZW(i,p[0],p[1],p[2],p[3]);
    }
    mesh.count++;
  }
  end() {
    for (const { mesh, lamp, reg, crush, locus } of this.batches) {
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      const attrs = [mesh.instanceMatrix,mesh.instanceColor!,lamp,reg];
      if (crush && locus) attrs.push(crush,locus);
      for (const a of attrs) {
        if (a.usage === THREE.StaticDrawUsage) continue;
        a.clearUpdateRanges();
        a.addUpdateRange(0, mesh.count * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }
}

/** 路边停车位随瓦片装卸，沿用原始车位计算碰撞。 */
export class ParkedCars {
  readonly parking = new StreetParking();
  private version = -1;
  private pool = new CarPool(['sedan', 'suv', 'van', 'taxi', 'bus'], 768);
  readonly group = this.pool.group;
  private contacts = new ContactShadows(192);
  constructor() { this.group.add(this.contacts.mesh); }
  private tiles = new Map<number, { data: Float32Array; ox: number; oz: number }>();
  private last = new THREE.Vector3(Infinity, 0, 0);
  add(t: number, data: Float32Array, ox: number, oz: number) {
    if (!data.length) return;
    this.tiles.set(t, { data, ox, oz });
    this.last.x = Infinity;
  }
  remove(t: number) { if (this.tiles.delete(t)) this.last.x = Infinity; }
  private addCar(x:number, y:number, z:number, yaw:number, type:CarType, color:number, pitch:number, bank:number, key:number, damage?:Damage) {
    const [hl, hw] = CAR_SIZE[type];
    this.contacts.add(x, y, z, yaw, pitch, bank, hw + .47, hl + .41);
    this.pool.add(type,x,y,z,yaw,pitch,bank,color,false,false,key,damage);
  }
  update(cam: THREE.Vector3) {
    if (this.version === this.parking.version && cam.distanceToSquared(this.last) < 4 ** 2) return;
    this.version = this.parking.version;
    this.last.copy(cam);
    this.pool.begin(cam);
    this.contacts.begin(cam);
    for (const car of this.parking.parked) {
      const {x,y,z,yaw,pitch,bank,damage}=car;
      if ((x-cam.x)**2 + (z-cam.z)**2 <= 350**2)
        this.addCar(x,y,z,yaw,streetType(car),streetPaint(car),pitch,bank,streetKey(car),damage);
    }
    const changed = this.parking.changed;
    for (const { data, ox, oz } of this.tiles.values()) {
      for (let i = 0; i < data.length; i += PARKED_STRIDE) {
        const x = data[i] + ox, z = data[i + 2] + oz;
        if ((x - cam.x) ** 2 + (z - cam.z) ** 2 > 350 ** 2) continue;
        const slot = slotAt(x,z);
        if (changed && this.parking.vacant(slot)) continue;
        const code=data[i+4];
        this.addCar(x,data[i+1],z,data[i+3],parkedType(code),streetColor(code),data[i+5],data[i+6],slot);
      }
    }
    this.pool.end();
    this.contacts.end();
  }
}
