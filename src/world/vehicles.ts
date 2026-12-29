// 车辆外形：沿车长放样出车身和座舱，轮子、灯、牌照另加。朝向 +z，原点在地面中心。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { tag, boxG, loft, type G } from './geometry';
import type { Damage } from './damage';
import { crumple, panelGeometry, PanelState } from './damageMaterial';
import { sedan, alloyWheel } from './sedan';
import { registration, plateParts } from './plates';
import { plateAtlas, PLATE_GLSL } from './plateAtlas';
import { cabin, Instruments, steeringWheel } from './cabin';
import { van } from './van';
import { DRIVER_X, driverSeat, seatLift, WHEEL, wheelTurn } from '../actors/driving';
import { Scooter } from './scooter';
import { playerAxles, TYRE_RADIUS, type Chassis } from '../actors/dynamics';
import { env } from './materials';
import { splitDepth } from '../engine/sceneGraph';
import type { City } from './city';
import { clamp } from '../util/math';
import { ContactShadows } from './contact';
import { slotAt, StreetParking } from './parking';
import { GlassView, GLASS as GLASS_GLSL } from './glass';

import { CAR_AXLES, VAN_AXLES, CAR_SIZE, PARKED_STRIDE, parkedType, type CarType } from './vehicleSize';
export { CAR_SIZE, type CarType } from './vehicleSize';
export const CAR_TYPES: CarType[] = ['sedan', 'suv', 'taxi', 'bus', 'van', 'scooter'];

const wheels = (r: number, w: number, x: number, zs: number[]): G[] => {
  // 轮胎底部是正十八边形的一条边，用内切半径让这条边落在模型的 y=0 平面。
  const segments = 18, y = r * Math.cos(Math.PI / segments);
  return zs.flatMap((z) => [-1, 1].flatMap((s) => [
    tag(new THREE.CylinderGeometry(r, r, w, segments).rotateZ(Math.PI / 2).translate(x * s, y, z), 0x17181a),
    tag(new THREE.CylinderGeometry(r * .62, r * .62, w + .02, 10).rotateZ(Math.PI / 2).translate(x * s, y, z), 0xa8adb2),
    tag(new THREE.CylinderGeometry(r * .2, r * .2, w + .04, 8).rotateZ(Math.PI / 2).translate(x * s, y, z), 0x44484c),
  ]));
};
const lamps = (w: number, y: number, zf: number, zb: number, h = 0.12): G[] => [-1, 1].flatMap((s) => [tag(boxG(0.34, h, 0.1, s * (w - 0.22), y, zf), 0xf4f6f8, 1), tag(boxG(0.36, h, 0.08, s * (w - 0.2), y + 0.14, zb), 0xa01418, 2)]);
const GLASS = 0x11161a;

/** 返回 [喷漆部分, 其余部分] */
function model(t: CarType): [G, G] {
  if (t === 'bus') {
    const paint = [tag(loft([[-5.3, 1.18, 0.4, 3.0], [-5.2, 1.25, 0.34, 3.08], [5.1, 1.25, 0.34, 3.08], [5.3, 1.16, 0.42, 2.96]], 0.16), 0xffffff)], g: G[] = [tag(boxG(2.53, 1.05, 9.4, 0, 1.95, -0.2), GLASS), tag(boxG(2.2, 1.5, 0.06, 0, 1.95, 5.3), GLASS), tag(boxG(1.9, 0.9, 0.05, 0, 2.1, -5.31), GLASS), tag(boxG(1.5, 0.26, 0.08, 0, 2.84, 5.29), 0xffa21a, 3), tag(boxG(1.6, 0.24, 5, 0, 3.18, -0.6), 0xd8dadc), ...wheels(0.48, 0.3, 1.06, [-3.3, 3.2]), ...lamps(1.2, 0.72, 5.27, -5.28, 0.2)];
    for (const z of [-3.6, -1.6, 0.6, 2.4, 4.3]) g.push(tag(boxG(2.56, 1.06, 0.09, 0, 1.95, z), 0xe6ebee)); g.push(tag(boxG(0.03, 2.1, 1.2, -1.26, 1.45, 3.7), GLASS), tag(boxG(0.03, 2.1, 1.2, -1.26, 1.45, -0.6), GLASS), ...plateParts(t)); return [mergeGeometries(paint)!, mergeGeometries(g)!];
  }
  if (t === 'scooter') {
    const paint = [loft([[-0.82, 0.1, 0.62, 0.74], [-0.6, 0.15, 0.42, 0.78], [-0.2, 0.15, 0.34, 0.74], [-0.02, 0.13, 0.28, 0.4], [0.36, 0.13, 0.28, 0.38], [0.5, 0.15, 0.36, 0.9], [0.62, 0.12, 0.5, 1.0]], 0.6, 12), new THREE.TorusGeometry(0.27, 0.05, 6, 14, Math.PI * 0.8).rotateY(Math.PI / 2).translate(0, 0.27, 0.72)].map((g) => tag(g, 0xffffff));
    const w = (z: number) => [tag(new THREE.TorusGeometry(0.21, 0.06, 8, 18).rotateY(Math.PI / 2).translate(0, 0.27, z), 0x17181a), tag(new THREE.CylinderGeometry(0.15, 0.15, 0.07, 12).rotateZ(Math.PI / 2).translate(0, 0.27, z), 0x9aa0a4)];
    const g = [...w(-0.62), ...w(0.72), tag(boxG(0.26, 0.09, 0.62, 0, 0.8, -0.4), 0x1c1e20), tag(boxG(0.62, 0.04, 0.04, 0, 1.04, 0.46), 0x25282b), tag(boxG(0.14, 0.12, 0.06, 0, 0.92, 0.65), 0xf6f6f0, 1), tag(boxG(0.14, 0.06, 0.05, 0, 0.7, -0.83), 0xa01418, 2), ...[-1, 1].flatMap((s) => [tag(new THREE.CylinderGeometry(0.008, 0.008, 0.2, 5).translate(s * 0.24, 1.14, 0.46), 0x25282b), tag(boxG(0.12, 0.07, 0.02, s * 0.27, 1.25, 0.46), 0x25282b)])]; return [mergeGeometries(paint)!, mergeGeometries(g)!];
  }
  const paint: G[] = [], g: G[] = [];
  if (t === 'van') {
    paint.push(loft([[-2.7, 0.86, 0.36, 1.98], [-2.6, 0.95, 0.26, 2.05], [0.9, 0.95, 0.24, 2.08], [1.5, 0.94, 0.24, 1.94], [2.15, 0.92, 0.26, 1.16], [2.55, 0.86, 0.3, 0.92], [2.7, 0.7, 0.4, 0.74]], 0.22)); g.push(tag(loft([[1.12, 0.84, 1.16, 1.92], [1.5, 0.85, 1.14, 1.87], [2.1, 0.82, 1.1, 1.24]], 0.3), GLASS), tag(boxG(1.93, 0.52, 0.8, 0, 1.5, 0.85), GLASS), ...wheels(0.34, 0.24, VAN_AXLES.halfTrack, [VAN_AXLES.rear, VAN_AXLES.front]), ...lamps(0.9, 0.7, 2.58, -2.68));
  } else {
    const s = t === 'suv' ? 0.16 : t === 'taxi' ? 0.1 : 0, L = t === 'taxi' ? 0.97 : 1;
    paint.push(loft(([[-2.38, 0.66, 0.42, 0.82], [-2.28, 0.82, 0.3, 0.94], [-1.8, 0.91, 0.2, 1.0], [-0.8, 0.93, 0.17, 0.99], [0.7, 0.93, 0.17, 0.95], [1.5, 0.91, 0.19, 0.86], [2.05, 0.85, 0.22, 0.77], [2.3, 0.72, 0.28, 0.68], [2.38, 0.5, 0.36, 0.6]] as [number, number, number, number][]).map(([z, w, a, b]) => [z * L, w + s * 0.2, a + s * 0.4, b + s] as [number, number, number, number]), 0.44));
    const back = t === 'sedan' ? -1.95 : -2.2, rb = t === 'sedan' ? -1.05 : -1.75, top = 1.44 + s * 1.5; g.push(tag(loft([[back, 0.66, 0.86 + s, 0.98 + s], [rb, 0.7, 0.86 + s, top - 0.06], [-0.4, 0.72, 0.86 + s, top], [0.3, 0.71, 0.84 + s, top - 0.05], [1.25, 0.72, 0.8 + s, 0.9 + s]], 0.42), GLASS)); paint.push(loft([[rb - 0.12, 0.56, top - 0.12, top - 0.04], [rb + 0.1, 0.6, top - 0.1, top + 0.012], [-0.4, 0.62, top - 0.08, top + 0.03], [0.24, 0.6, top - 0.1, top - 0.015], [0.4, 0.55, top - 0.14, top - 0.07]], 0.5));
    for (const x of [-1, 1]) { paint.push(boxG(0.2, 0.12, 0.13, x * 0.98, 0.98 + s, 0.74)); for (const z of [0.02, -1.0]) g.push(tag(boxG(0.03, top - 0.98 - s, 0.07, x * 0.715, (top + 0.86 + s) / 2, z), 0x0c0e10)); }
    g.push(...wheels(0.33 + s * 0.2, 0.23, CAR_AXLES.halfTrack, [CAR_AXLES.rear * L, CAR_AXLES.front * L]), ...lamps(0.86, 0.66 + s, 2.22 * L, -2.32 * L), tag(boxG(0.9, 0.12, 0.05, 0, 0.42 + s, 2.36 * L), 0x1a1c1e)); if (t === 'taxi') g.push(tag(boxG(0.62, 0.16, 0.2, 0, top + 0.1, -0.35), 0xf2f6ff, 3));
  }
  g.push(...plateParts(t));
  return [mergeGeometries(paint.map((q) => (q.attributes.glow ? q : tag(q, 0xffffff))))!, mergeGeometries(g)!];
}
const cache = new Map<CarType, [G, G]>();
export const carGeometry = (t: CarType) => { let g = cache.get(t); if (!g) cache.set(t, (g = model(t))); return g; };
const paintM = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.31, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 1.3 });

/** 1 前灯，2 尾灯，3 顶灯，4 倒车，5 高位制动，6 日行，7 车牌灯，8 玻璃，10/11 前后号牌，12 底托。负值是漆面。
 *  x 车灯启用，y 刹车，z 倒车。实例车将灯态保存在独立属性里，玩家车用 uniform。 */
function trimMaterial(lamp = new THREE.Vector3(), glass?: GlassView, plate = new THREE.Vector3()) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.43, metalness: 0.2, envMapIntensity: 1.3 });
  if (glass) {
    m.defines = { ...m.defines, LOCAL_GLASS: 1 };
    m.transparent = true;
    m.depthWrite = false;
    m.opacity = .4;
    m.side = THREE.DoubleSide;
    // 这张纹理只在 onBeforeCompile 绑定到 uniform，随车窗材质一起释放。
    m.addEventListener('dispose', () => glass.walls.dispose());
  }
  m.onBeforeCompile = (s) => {
    if (glass) Object.assign(s.uniforms, {
      uWalls: { value: glass.walls }, uHorizon: { value: glass.horizon }, uZenith: { value: glass.zenith },
    });
    Object.assign(s.uniforms, {
      uNight: env.uNight, uWet: env.uWet, uLamp: { value: lamp },
      uPlates: {value:plateAtlas()}, uReg: {value:plate},
    });
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
      attribute float glow;
      varying float vGl;
      varying vec3 vLamp, vReg;
      #ifdef USE_INSTANCING_COLOR
        attribute vec3 lamp, registration;
      #else
        uniform vec3 uLamp, uReg;
      #endif`).replace('#include <color_vertex>', `#include <color_vertex>
      vGl = glow > 11.5 ? 0. : glow;
      #ifdef USE_INSTANCING_COLOR
        if (glow >= 0.) vColor.rgb = color;
        vLamp = lamp;
        vReg = registration;
      #else
        vLamp = uLamp;
        vReg = uReg;
      #endif`).replace('#include <begin_vertex>', `#include <begin_vertex>
      if (glow > 9.5 && vReg.x < .5) transformed.x *= 440./480.;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      #define PANEL_TRIM
      varying float vGl;
      varying vec3 vLamp;
      uniform float uNight, uWet;
      ${PLATE_GLSL}
      ${GLASS_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vGl > 9.5) diffuseColor.rgb = plateColor(vColor.rg);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (vGl > 9.5) roughnessFactor = .52;
        else if (vGl < -.5) roughnessFactor = .32 - .08 * uWet;
        else if (vGl > .5) roughnessFactor = .16;`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        if (vGl > 9.5) metalnessFactor = .05;
        else if (vGl > 7.5) metalnessFactor = .52;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        #if defined(LOCAL_GLASS) && !defined(USE_INSTANCING)
          if (vGl > 7.5) {
            vec3 eye = normalize(vViewPosition);
            vec3 reflected = inverseTransformDirection(reflect(-eye, normal), viewMatrix);
            vec3 wp = cameraPosition - (vec4(vViewPosition,0.) * viewMatrix).xyz;
            float fresnel = .19 + .47 * pow(1. - clamp(dot(normal,eye),0.,1.),3.);
            float edge = pow(1. - clamp(dot(normal,eye),0.,1.),3.);
            diffuseColor.a += .37 * edge + (vGl > 8.5 ? .19 : 0.);
            diffuseColor.a *= mix(.09,1.,smoothstep(.68,1.84,length(vViewPosition)));
            totalEmissiveRadiance += streetGlass(reflected,wp) * vec3(.76,.91,1.) * fresnel;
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
  private alloy?: THREE.MeshStandardMaterial;
  private windows?: THREE.MeshStandardMaterial;
  private wheel?: THREE.Mesh;
  private instruments?: Instruments;
  private rotation = 0;
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private transform = new THREE.Matrix4();

  readonly registration: THREE.Vector3;
  constructor(readonly type: CarType, color: number, plateKey = color) {
    this.registration = registration(type,plateKey);
    this.trim = trimMaterial(this.lamp,undefined,this.registration);
    this.paint.color.set(color);
    if (type === 'scooter') {
      this.scooter = new Scooter(this.group, this.paint, this.trim);
      return;
    }
    const detailed = type === 'sedan' || type === 'suv' || type === 'van';
    const [a,b,glass] = type === 'van' ? van() : detailed ? sedan(type === 'suv') : carGeometry(type);
    this.group.add(this.body);
    this.body.position.y = .54;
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
    if (glass) {
      this.glass = new GlassView();
      this.windows = crumple(trimMaterial(this.lamp,this.glass),this.panels);
      const panes = new THREE.Mesh(glass,this.windows);
      const interior = new THREE.Mesh(cabin(type),this.shell);
      this.surfaces.push({mesh:panes,base:glass},{mesh:interior,base:interior.geometry});
      interior.receiveShadow = true;
      panes.position.y = interior.position.y = -.54;
      this.body.add(panes,interior);
      const seat = driverSeat(type);
      this.instruments = new Instruments();
      this.instruments.mesh.position.set(0,seat.y-.54,seat.z);
      this.body.add(this.instruments.mesh);
      this.wheel = new THREE.Mesh(steeringWheel(),this.trim);
      this.wheel.position.set(DRIVER_X,seat.y+WHEEL.y-.54,seat.z+WHEEL.z);
      this.wheel.rotation.x = WHEEL.rake;
      this.body.add(this.wheel);
      this.alloy = trimMaterial(this.lamp,undefined,this.registration);
      this.wheels = new THREE.InstancedMesh(alloyWheel(), this.alloy, 4);
      this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.wheels.castShadow = this.wheels.receiveShadow = true;
      splitDepth(this.wheels);
      this.group.add(this.wheels);
      this.spin(0);
      this.wheels.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .35, 0), 2.2);
    }
  }
  /** 主角留在场景根节点，座位跟随车身俯仰和侧倾，独立于轮胎的旋转。 */
  seatDriver(g: THREE.Group) {
    const { y,z } = driverSeat(this.type);
    g.position.set(DRIVER_X,y+seatLift(g.scale.y)-this.body.position.y,z)
      .applyQuaternion(this.body.quaternion).add(this.body.position)
      .applyQuaternion(this.group.quaternion).add(this.group.position);
    g.quaternion.copy(this.group.quaternion).multiply(this.body.quaternion);
  }
  private contact = new THREE.Vector3();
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
      this.transform.makeRotationFromEuler(this.euler).setPosition(x,TYRE_RADIUS+travel,z);
      this.wheels.setMatrixAt(i, this.transform);
    }
    this.wheels.instanceMatrix.needsUpdate = true;
  }
  get braking() { return this.lamp.y > .5; }
  setDamage(d?: Damage) {
    this.panels?.set(d);
    for (const {mesh,base} of this.surfaces) mesh.geometry = d ? panelGeometry(base) : base;
  }
  setColor(c: number) { this.paint.color.set(c); }
  animate(distance: number, speed: number, state: Chassis, brake: boolean, steering = 0, city?: City) {
    this.lamp.set(1, state.braking || brake ? 1 : 0, speed < -.1 ? 1 : 0);
    if (this.scooter) { this.scooter.spin(distance,steering); return; }
    this.body.rotation.set(state.pitch, 0, state.roll);
    this.instruments?.update((speed < 0 ? -1 : 1)*Math.hypot(speed,state.lateral),state.pitch);
    this.rotation = (this.rotation + distance / TYRE_RADIUS) % (2 * Math.PI);
    this.spin(state.steer,city);
  }
  park(city?: City) {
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
  }
}

/** 远处仍可看见车窗和前后灯，车身、玻璃、轮胎合并为一次绘制。 */
function distantCar(t: CarType): G {
  const [l, w, h] = CAR_SIZE[t], parts: G[] = [];
  const body = (g: G) => tag(g, 0xffffff, -1);
  if (t === 'scooter') {
    parts.push(body(boxG(.3, .38, 1.38, 0, .5, -.02)), tag(boxG(.31, .1, .55, 0, .75, -.3), 0x232329));
    for (const s of [-1, 1]) parts.push(tag(boxG(.12, .5, .5, 0, .25, s * .62), 0x15161a));
    parts.push(body(boxG(.3, .5, .2, 0, .71, .55)), tag(boxG(.18, .12, .04, 0, .86, .65), 0xffffff, 1), tag(boxG(.16, .08, .03, 0, .62, -.72), 0x9b1315, 2));
  } else {
    const tall = t === 'bus' || t === 'van', sedan = t === 'sedan', belt = tall ? h * .5 : h * .6;
    const end = l * (tall ? .95 : .86), roof = t === 'taxi' ? h - .14 : h;
    parts.push(body(loft([[-l, w * .86, .3, belt - .04], [-end, w, .2, belt + .08], [end, w, .2, belt], [l, w * .83, .29, belt - .12]], .27, 8)));
    const rz = -l * (sedan ? .42 : tall ? .96 : .71), fz = l * (tall ? t === 'van' ? .53 : .94 : .19);
    parts.push(tag(loft([[-end, w * .8, belt, tall ? roof - .1 : belt + .12], [rz, w * .86, belt, roof - .04], [fz, w * .86, belt - .02, roof - .04], [l * (tall ? .99 : .61), w * .8, belt - .08, t === 'bus' ? roof - .12 : belt + .02]], .28, 8), 0x263340, 8));
    parts.push(body(boxG(w * 1.52, .085, fz - rz, 0, roof - .06, (rz + fz) / 2)));
    for (const s of [-1, 1]) {
      for (const a of [-1, 1]) parts.push(tag(boxG(.23, tall ? .78 : .6, tall ? .79 : .58, (w - .085) * s, tall ? .39 : .3, l * .61 * a), 0x17181a));
      parts.push(tag(boxG(.34, .1, .13, w * .68 * s, belt - .22, l * .99), 0xdce4ea, 1), tag(boxG(.44, .1, .12, w * .63 * s, belt - .13, -l * .99), 0x9b1315, 2));
    }
    if (t === 'taxi') parts.push(tag(boxG(.62, .14, .2, 0, h - .08, -.35), 0xf2f6ff, 3));
  }
  return mergeGeometries(parts)!;
}
const batches = new Map<CarType, [G, G]>();
function batchGeometry(t: CarType) {
  let pair = batches.get(t);
  if (!pair) {
    const [a, b] = carGeometry(t);
    const near = mergeGeometries([a, b])!;
    (near.getAttribute('glow').array as Float32Array).fill(-1, 0, a.getAttribute('position').count);
    batches.set(t, pair = [near, distantCar(t)]);
  }
  return pair;
}

type Batch = {
  mesh: THREE.InstancedMesh; lamp: THREE.InstancedBufferAttribute; reg: THREE.InstancedBufferAttribute;
  crush?: THREE.InstancedBufferAttribute; locus?: THREE.InstancedBufferAttribute;
};
let fleetDamaged: THREE.MeshStandardMaterial | undefined, fleetDepth: THREE.MeshDepthMaterial | undefined;
let fleetMaterial: THREE.MeshStandardMaterial | undefined;
export class CarPool {
  readonly group = new THREE.Group();
  private batches = new Map<CarType, Batch[]>();
  private mat = new THREE.Matrix4();
  private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private q = new THREE.Quaternion();
  private c = new THREE.Color();
  private reg = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private v = new THREE.Vector3();
  private eye = new THREE.Vector3();

  constructor(types: CarType[], private max: number) {
    for (const t of types) {
      const [near,far] = batchGeometry(t);
      this.batches.set(t,[this.createBatch(t,near,false),this.createBatch(t,far,true)]);
    }
  }

  private createBatch(t: CarType, base: G, far: boolean, damaged = false) {
    const max = this.max;
    const material = damaged ? fleetDamaged ??= crumple(trimMaterial()) : fleetMaterial ??= trimMaterial();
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
    return batch;
  }

  begin(eye: THREE.Vector3) {
    this.eye.copy(eye);
    for (const batches of this.batches.values()) for (const b of batches) b.mesh.count = 0;
  }
  add(t: CarType, x: number, y: number, z: number, yaw: number, pitch: number, bank: number, color: number, lit = true, braking = false, plateKey = color, damage?: Damage) {
    const pos = this.v.set(x, y, z);
    const near = pos.distanceToSquared(this.eye)<72**2;
    const batches = this.batches.get(t)!;
    // 只细分附近确实受损的车。平直的格栅、车牌和保险杠也能一起向内弯曲。
    const batch = near && damage && t!=='scooter'
      ? batches[2] ??= this.createBatch(t,panelGeometry(batchGeometry(t)[0],true),false,true)
      : batches[near ? 0 : 1];
    const { mesh, lamp, reg, crush, locus } = batch;
    const i = mesh.count;
    if (i >= mesh.instanceMatrix.count) return;
    this.mat.compose(pos, this.q.setFromEuler(this.e.set(pitch, yaw, bank)), this.one);
    mesh.setMatrixAt(i, this.mat);
    mesh.setColorAt(i, this.c.set(color));
    lamp.setXYZ(i, lit ? 1 : 0, braking ? 1 : 0, 0);
    if (near && t!=='scooter') {
      const id = registration(t,plateKey,this.reg);
      reg.setXYZ(i,id.x,id.y,id.z);
    }
    if (damage && crush && locus) {
      const d = damage.depth, p = damage.at;
      crush.setXYZW(i,d[0],d[1],d[2],d[3]);
      locus.setXYZW(i,p[0],p[1],p[2],p[3]);
    }
    mesh.count++;
  }
  end() {
    for (const batches of this.batches.values()) for (const { mesh, lamp, reg, crush, locus } of batches) {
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
  private pool = new CarPool(['sedan', 'suv', 'van'], 768);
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
  private addCar(x:number, y:number, z:number, yaw:number, code:number, pitch:number, bank:number, slot:number, damage?:Damage) {
    const type = parkedType(code), [hl, hw] = CAR_SIZE[type];
    this.contacts.add(x, y, z, yaw, pitch, bank, hw + .47, hl + .41);
    this.pool.add(type,x,y,z,yaw,pitch,bank,streetColor(code),false,false,slot,damage);
  }
  update(cam: THREE.Vector3) {
    if (this.version === this.parking.version && cam.distanceToSquared(this.last) < 4 ** 2) return;
    this.version = this.parking.version;
    this.last.copy(cam);
    this.pool.begin(cam);
    this.contacts.begin(cam);
    for (const { x,y,z,yaw,code,pitch,bank,slot,damage } of this.parking.parked) {
      if ((x-cam.x)**2 + (z-cam.z)**2 <= 350**2) this.addCar(x,y,z,yaw,code,pitch,bank,slot,damage);
    }
    const changed = this.parking.changed;
    for (const { data, ox, oz } of this.tiles.values()) {
      for (let i = 0; i < data.length; i += PARKED_STRIDE) {
        const x = data[i] + ox, z = data[i + 2] + oz;
        if ((x - cam.x) ** 2 + (z - cam.z) ** 2 > 350 ** 2) continue;
        const slot = slotAt(x,z);
        if (changed && this.parking.vacant(slot)) continue;
        this.addCar(x,data[i+1],z,data[i+3],data[i+4],data[i+5],data[i+6],slot);
      }
    }
    this.pool.end();
    this.contacts.end();
  }
}
