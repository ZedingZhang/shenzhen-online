import * as THREE from 'three';
import type { Player, Ride } from '../actors/player';
import { footGround } from '../actors/walk';
import { playerAxles } from '../actors/dynamics';
import type { Traffic } from './traffic';
import type { Peds } from './peds';
import type { Walker } from './pedestrianPhysics';
import { CAR_SIZE } from './vehicles';
import { ContactShadows } from './contact';
import { Surf, type City } from './city';
import { clamp, makeRng } from '../util/math';

const MAX = 256, SPRAY = 0, DROPS = 1, DUST = 2, SMOKE = 3;

/** 后轮扬起的水雾、草地上的尘土和脚步水花共享一批点精灵。
 * 位置、速度和出生时刻写入环形缓冲，GPU 计算飞行、下落和消散。
 */
export class MotionFx {
  readonly group = new THREE.Group();
  private contacts = new ContactShadows(240);
  private pos = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage);
  private velocity = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage);
  private params = new THREE.BufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
  private uniforms = { uTime: { value: 0 }, uNight: { value: 0 }, uHeight: { value: 720 } };
  private points: THREE.Points;
  private rng = makeRng(326);
  private index = 0;
  private liveUntil = 0;
  private budget = 0;
  private dirty = false;
  private foot = new THREE.Vector3();

  constructor(private city: City) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.pos);
    geo.setAttribute('velocity', this.velocity);
    geo.setAttribute('params', this.params);
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 velocity;
        attribute vec4 params;
        uniform float uTime, uHeight, uNight;
        varying vec4 tint;
        void main() {
          float t = uTime - params.x;
          if (t < 0. || t >= params.y) {
            gl_Position = vec4(2.,2.,2.,1.); gl_PointSize = 1.; return;
          }
          float k = t / params.y, kind = params.w;
          bool drop = kind == 1.;
          vec3 p = position + velocity * t * (1. - (drop ? .04 : .42) * k);
          p.y -= (drop ? 4.9 : (kind < 1. ? 1.7 : .18)) * t * t;
          vec4 q = modelViewMatrix * vec4(p, 1.);
          gl_Position = projectionMatrix * q;
          float size = params.z * (drop ? 1. : .28 + k * 1.75);
          gl_PointSize = clamp(size * uHeight * .5 * projectionMatrix[1][1] / max(.5,-q.z), 1.25, 112.);
          vec3 color = kind < 2. ? vec3(.67,.8,.94) : (kind == 2. ? vec3(.59,.41,.23) : vec3(.48,.5,.52));
          float a = (drop ? .62 : (kind < 1. ? .13 : .26)) * (1. - k) * smoothstep(.45,1.5,-q.z);
          tint = vec4(color * mix(1., drop ? .48 : .23, uNight), a);
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 tint;
        void main() {
          vec2 p = gl_PointCoord * 2. - 1.;
          float k = max(0., 1. - dot(p,p));
          gl_FragColor = vec4(tint.rgb, tint.a * k*k);
        }`,
    }));
    this.points.frustumCulled = this.points.visible = false;
    this.points.renderOrder = 20;
    this.group.add(this.contacts.mesh, this.points);
  }
  reset() {
    this.index = this.liveUntil = this.budget = this.uniforms.uTime.value = 0;
    this.params.array.fill(0);
    this.points.visible = false;
  }
  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, type: number) {
    const i = this.index++ % MAX, t = this.uniforms.uTime.value, drop = type === DROPS;
    const life = drop ? .20 + this.rng() * .17 : (.33 + this.rng() * .22) * (type === SPRAY ? 1 : 1.7);
    const size = drop ? .012 + this.rng() * .038 : .26 + this.rng() * .39;
    this.pos.setXYZ(i, x, y, z);
    this.velocity.setXYZ(i, vx, vy, vz);
    this.params.setXYZW(i, t, life, size, type);
    this.liveUntil = Math.max(this.liveUntil, t + life);
    this.dirty = true;
  }
  /** 与脚步声共用落地事件，停在墙边不会原地溅水。 */
  step(p: Player, wet: number, land: boolean) {
    if (p.ride || wet < .38) return;
    const { x, z } = land ? p.pos : p.human.boneWorld(p.human.stepIndex%2 ? 'footL' : 'footR',this.foot);
    const y = this.city.heightAt(x,z,p.pos.y);
    if (!this.hard(x, z, y)) return;
    for (let i = 0; i < (land ? 22 : 7); i++) {
      const a = this.rng() * 6.283, v = (.35 + this.rng() * 1.2) * wet;
      this.spawn(x,y+.04,z,Math.sin(a) * v, v * .84, Math.cos(a) * v, DROPS);
    }
  }
  private hard(x: number, z: number, y: number) {
    const s = this.city.surface(x,z);
    return !(s === Surf.Grass || s === Surf.Wood || s === Surf.Median || s === Surf.Dirt ||
      s === Surf.Sand || s === Surf.Farm || s === Surf.Wetland) || !!this.city.deckAt(x,z,y);
  }
  private trail(dt: number, p: Player, wet: number, cheap: boolean) {
    if (!p.ride || Math.abs(p.speed) < 3 || !p.grounded) { this.budget = 0; return; }
    const { x, y, z } = p.pos, speed = Math.abs(p.speed);
    const hard = this.hard(x,z,y);
    const mode = wet > .22 && hard ? SPRAY : !hard && wet < .35 ? DUST : p.chassis.slip > .35 && wet < .2 ? SMOKE : -1;
    if (mode < 0) { this.budget = 0; return; }
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), sign = Math.sign(p.speed);
    const axles = p.driving ? playerAxles(p.ride.type) : null;
    const amount = clamp((speed - 3) / 14) * (p.driving ? 1 : .43) * (cheap ? .42 : 1);
    this.budget += dt * amount * (mode === SPRAY ? 285 * wet : mode === SMOKE ? p.chassis.slip * 140 : 90);
    const n = Math.min(MAX, Math.floor(this.budget));
    this.budget -= n;
    for (let i = 0; i < n; i++) {
      const side = this.rng() < .5 ? 1 : -1;
      const arm = (axles ? (sign > 0 ? -axles.rear : axles.front) : .56) + speed * dt * this.rng();
      const offset = (axles?.halfTrack ?? .04) * side;
      const sx = x - fx * arm * sign + fz * offset, sz = z - fz * arm * sign - fx * offset;
      const h = y + .09 + Math.sin(p.ride.pitch) * arm * sign + offset * Math.sin(p.ride.bank);
      const drop = mode === SPRAY && this.rng() > .32;
      const out = side * (.22 + this.rng() * (drop ? 2.4 : 2.1)), along = -p.speed * this.rng() * .21;
      this.spawn(sx, h, sz, fx * along + fz * out, .3 + this.rng() * (drop ? 2.3 : 1.05), fz * along - fx * out, drop ? DROPS : mode);
    }
  }

  private impactShadow(w: Walker) {
    const r = w.reaction;
    if (!r || r.support) return;
    const flat = Math.sin(r.tilt), lift = Math.max(0,r.hip-w.y-.93*(w.scale ?? 1));
    const floor = footGround(this.city,w,r.heading,1);
    const pitch = -Math.atan(floor(0,.5)-floor(0,-.5));
    const bank = Math.atan((floor(.5,0)-floor(-.5,0))*Math.cos(pitch));
    this.contacts.add(w.x,w.y,w.z,r.heading,pitch,bank,.5,.45+.66*flat,.44/(1+2*lift),false);
  }

  update(dt: number, p: Player, traffic: Traffic, peds: Peds, eye: THREE.Vector3, rides: (Ride | null)[],
      wet: number, night: number, height: number, cheap: boolean) {
    const sh = this.contacts;
    sh.begin(eye);
    if (p.reaction && !p.ride) this.impactShadow(p.walker);
    else if (!p.ride && p.human.group.visible) {
      const { x, y, z } = p.pos, h = this.city.heightAt(x,z,y);
      const floor = footGround(this.city,p.pos,p.yaw,1,h);
      const pitch = -Math.atan(floor(0,.5)-floor(0,-.5));
      const bank = Math.atan((floor(.5,0)-floor(-.5,0))*Math.cos(pitch));
      sh.add(x,h,z,p.yaw,pitch,bank,.52,.42,.49 / (1 + Math.abs(y - h)),false);
    }
    for (const r of rides) if (r) {
      const { x, y, z } = r.pos, [hl, hw] = CAR_SIZE[r.type];
      sh.add(x, y, z, r.yaw, r.pitch, r.bank, hw + .45, hl + .43, r.kind === 'car' ? .8 : .45/(1+2*(r.lift ?? 0)), r.kind === 'car');
    }
    for (const c of traffic.cars) if (c.on) {
      const [hl, hw] = CAR_SIZE[c.type];
      sh.add(c.x, c.y, c.z, c.yaw, c.pitch, 0, hw + .44, hl + .38, .68/(1+2*(c.fallen?.lift ?? 0)), c.type !== 'scooter');
      if (c.fallen && c.rider && !c.rider.reaction) {
        const w = c.rider;
        sh.add(w.x,w.y,w.z,w.yaw ?? 0,0,0,.5,.45,.44,false);
      }
    }
    for (const h of peds.list) if (h.on && h.d<48 && !h.body?.reaction) sh.add(h.x,h.y,h.z,h.yaw,0,0,.5,.45,.44,false);
    for (const w of traffic.contacts?.people ?? []) if (w.reaction) this.impactShadow(w);
    sh.end();

    this.uniforms.uTime.value += dt;
    this.uniforms.uNight.value = night;
    this.uniforms.uHeight.value = height;
    if (dt > 0) this.trail(dt, p, wet, cheap);
    this.points.visible = this.uniforms.uTime.value < this.liveUntil;
    if (this.dirty) {
      this.points.geometry.setDrawRange(0, Math.min(this.index, MAX));
      this.pos.needsUpdate = this.params.needsUpdate = this.velocity.needsUpdate = true;
      this.dirty = false;
    }
  }
}
