// 行人：沿人行道和步道走动，近处换成带表情的骨骼人物，远处用合批人群。也负责画电动车上的骑手。
import * as THREE from 'three';
import { CAR_KINDS, K, Surf, type City, type Road } from './city';
import type { At, Edge, Nav } from './nav';
import type { Block, Traffic } from './traffic';
import { Human, buildHumanGeometry, randomLook } from '../actors/humanoid';
import { CLIP, CrowdMesh } from '../actors/crowdmesh';
import { strideOf } from '../actors/humanoid';
import { damp, dampAngle, hash2, makeRng } from '../util/math';

interface Ped { on: boolean; k: number; s: number; e: Edge; dir: number; side: number; lat: number; t: number; x: number; z: number; y: number; yaw: number; v: number; pace: number; phase: number; phone: boolean; umb: number; rig: number; d: number; wait: number }
const LOOKS = 14, CAPS = 260, UMB = [0x2f5a88, 0xb0303a, 0x2b2f36, 0x4f8a6a, 0xe0b84a];
export interface PedModel {
  near: THREE.BufferGeometry; mid: THREE.BufferGeometry; far: THREE.BufferGeometry; height: number;
}

/** 利用地图线程装配街区时的空档生成行人，分批让出主线程以便刷新加载界面。 */
export async function preparePeople(): Promise<PedModel[]> {
  const people: PedModel[] = [];
  for (let i=0; i<LOOKS; i++) {
    await new Promise<void>(resolve => setTimeout(resolve,0));
    const look = randomLook(makeRng(i*977 + 31));
    people.push({
      near: buildHumanGeometry(look), mid: buildHumanGeometry(look,1),
      far: buildHumanGeometry(look,2), height:look.height,
    });
  }
  return people;
}

export class Peds {
  group = new THREE.Group(); list: Ped[] = []; private n = 0; private mesh: CrowdMesh; private geos: THREE.BufferGeometry[] = []; private hs: number[] = []; private rigs: { h: Human; p: Ped | null }[] = []; private cand: Edge[] = []; private candT = 0; private bindT = 0; private q: At = { x: 0, z: 0, y: 0, ux: 0, uz: 0 }; density = 1; rain = false; private f = 0; private fr = new THREE.Frustum(); private pm = new THREE.Matrix4(); private sp = new THREE.Sphere(new THREE.Vector3(), 1.5);
  constructor(private city: City, private nav: Nav, people: PedModel[], readonly max = 190, rigs = 12) {
    const mid = people.map(p => p.mid), far = people.map(p => p.far);
    this.geos = people.map(p => p.near);
    this.hs = people.map(p => p.height);
    this.mesh = new CrowdMesh(mid, far, mid.map(() => Math.ceil(CAPS / LOOKS) + 6), CAPS, this.geos[0]); this.group.add(this.mesh.group); for (let i = 0; i < rigs; i++) { const h = new Human(this.geos[i % LOOKS], 1); h.group.visible = false; this.group.add(h.group); this.rigs.push({ h, p: null }); }
    for (let i = 0; i < max; i++) { const k = i % LOOKS; this.list.push({ on: false, k, s: this.hs[k] * (0.97 + hash2(i, 5) * 0.06), e: nav.edges[0], dir: 1, side: 1, lat: 0, t: 0, x: 0, z: 0, y: 0, yaw: 0, v: 0, pace: 1.1 + hash2(i, 9) * 0.6, phase: hash2(i, 3) * 6.28, phone: hash2(i, 11) < 0.2, umb: UMB[i % 5], rig: -1, d: 0, wait: 0 }); }
  }
  private rigCount = 0;
  setMax(n: number, rigs = this.rigs.length) {
    this.n = Math.min(n, this.max);
    this.rigCount = Math.min(rigs, this.rigs.length);
    this.list.forEach((p,i) => { if (i >= this.n) this.off(p); });
    this.bindT = 0;
  }
  clear() {
    for (const p of this.list) this.off(p);
    this.candT = this.bindT = 0;
    this.mesh.begin(); this.mesh.end();
  }
  private off(p: Ped) { p.on = false; if (p.rig >= 0) { this.rigs[p.rig].p = null; this.rigs[p.rig].h.group.visible = false; p.rig = -1; } }
  private ok(r: Road) { return r.kind >= CAR_KINDS ? r.kind < 21 && r.kind !== K.steps : r.kind >= 2 && r.kind <= 7; }
  private offset(p: Ped, r: Road) { return r.kind >= CAR_KINDS ? p.lat * Math.max(0.2, r.w / 2 - 0.45) : r.kind === K.living ? p.side * (r.w / 2 - 0.5) : p.side * (r.w / 2 + (r.kind <= 3 ? 3 : r.kind === 4 ? 2.3 : 1.7) + p.lat * (r.kind <= 4 ? 0.55 : 0.25)); }
  private spawn(px: number, pz: number, near: boolean) {
    const p = this.list.slice(0, this.n).find((k) => !k.on); if (!p || !this.cand.length) return; const e = this.cand[Math.floor(Math.random() * this.cand.length)]; if (e.len < 2) return; p.side = Math.random() < 0.5 ? 1 : -1; p.lat = Math.random() * 2 - 1; const dir = Math.random() < 0.5 ? 1 : -1, t = e.s0 + Math.random() * e.len, off = this.offset(p, e.r) * (e.r.kind < CAR_KINDS ? dir : 1), q = this.nav.pose(e.r, t, dir, off, this.q), d = Math.hypot(q.x - px, q.z - pz); if (d > 130 || d < (near ? 7 : 28)) return;
    const y = Number.isNaN(q.y) ? this.city.heightAt(q.x, q.z, this.city.ground(q.x, q.z) + 0.3) : q.y; this.sp.center.set(q.x, y + 1, q.z); if (!near && d < 75 && this.fr.intersectsSphere(this.sp)) return; const s = this.city.surface(q.x, q.z); if (s === Surf.Water || s === Surf.Sea || (s === Surf.Road && e.r.kind < CAR_KINDS && e.r.kind !== K.living) || this.city.insideBuilding(q.x, q.z, 0)) return;
    if (e.r.kind < CAR_KINDS) p.side *= dir; Object.assign(p, { on: true, e, dir, t, x: q.x, z: q.z, y, yaw: Math.atan2(q.ux, q.uz), v: 1, wait: 0 });
  }
  /** 走到节点后换路；沿车行道走的保持在同一侧 */
  private turn(p: Ped) { const node = p.dir > 0 ? p.e.n1 : p.e.n0, o = this.nav.at(node).map((i) => this.nav.edges[i]).filter((e) => e !== p.e && this.ok(e.r)); if (!o.length || Math.random() < 0.04) { p.dir *= -1; if (p.e.r.kind < CAR_KINDS) p.side *= -1; return; } const e = o[Math.floor(Math.random() * o.length)]; p.dir = e.n0 === node ? 1 : -1; p.e = e; p.t = p.dir > 0 ? e.s0 : e.s1; }

  update(dt: number, px: number, py: number, pz: number, cam: THREE.Camera, traffic: Traffic, me: { r: number; v: number }): Block[] {
    this.f++; this.candT -= dt; if (this.candT <= 0) { this.candT = 1.5; this.cand = []; for (const id of this.city.roadsIn(px - 110, pz - 110, px + 110, pz + 110)) { const r = this.city.roads[id]; if (!this.ok(r)) continue; const w = r.kind === K.pedestrian ? 3 : r.kind >= CAR_KINDS ? 1.3 : r.kind <= 4 ? 1.8 : 1.2; for (const e of this.nav.edgesOf(id)) for (let k = Math.ceil((e.len / 22) * w); k > 0; k--) this.cand.push(e); } }
    this.fr.setFromProjectionMatrix(this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); let live = 0; for (const p of this.list) if (p.on) live++; const want = Math.min(this.n * this.density, this.cand.length * 0.75), near = live < want * 0.3; for (let i = near ? 16 : 3; i > 0 && live < want; i--) this.spawn(px, pz, near);
    // 同一帧先分配骨骼，再填充远处人群。切换时不会同时显示两个模型或缺失一帧。
    this.bindT -= dt;
    if (this.bindT <= 0) {
      this.bindT = .3;
      for (const p of this.list) if (p.on) p.d = Math.hypot(p.x - px,p.z - pz);
      this.bind();
    }
    const blocks: Block[] = []; const M = this.mesh; M.begin();
    for (const p of this.list) {
      if (!p.on) continue; p.d = Math.hypot(p.x - px, p.z - pz); if (p.d > 150) { this.off(p); continue; } let q = this.nav.pose(p.e.r, p.t, p.dir, this.offset(p, p.e.r), this.q), g = 0; while (Math.hypot(q.x - p.x, q.z - p.z) < 1.6 && g++ < 10) { p.t += p.dir * 0.4; if (p.dir > 0 ? p.t >= p.e.s1 : p.t <= p.e.s0) this.turn(p); q = this.nav.pose(p.e.r, p.t, p.dir, this.offset(p, p.e.r), this.q); }
      const dx = q.x - p.x, dz = q.z - p.z, D = Math.hypot(dx, dz); if (D > 14) { this.off(p); continue; } let v = p.pace * (this.rain ? 1.35 : 1); // 玩家挡在前面就绕开半步
      const mx = px - p.x, mz = pz - p.z, md = p.d; let ax = dx / (D || 1), az = dz / (D || 1); if (md < me.r + 1.3 && Math.abs(p.y - py) < 2 && mx * ax + mz * az > 0) { const s = mx * az - mz * ax > 0 ? -1 : 1; ax += az * s * 0.9; az -= dx * s * 0.4; if (md < me.r + 0.5) v *= 0.3; } p.v = damp(p.v, v, 5, dt); p.yaw = dampAngle(p.yaw, Math.atan2(ax, az), 7, dt); const o = { x: p.x + Math.sin(p.yaw) * p.v * dt, z: p.z + Math.cos(p.yaw) * p.v * dt }; if ((this.f + p.k) % 3 === 0) { this.city.resolve(o, p.y, 0.3); if (md < me.r + 0.35 && Math.abs(p.y - py) < 1.5) { o.x -= (mx / (md || 1)) * 0.06; o.z -= (mz / (md || 1)) * 0.06; } } p.x = o.x; p.z = o.z;
      const h = this.city.heightAt(p.x, p.z, p.y); p.y = Math.abs(h - p.y) > 1.6 ? h : damp(p.y, h, 14, dt); p.phase += (p.v / strideOf(p.v)) * Math.PI * 2 * dt; if (p.d < 70) blocks.push({ x: p.x, z: p.z, y: p.y, r: 0.35, vx: Math.sin(p.yaw) * p.v, vz: Math.cos(p.yaw) * p.v });
      if (p.d > 47) {
        this.sp.center.set(p.x, p.y+1, p.z);
        if (!this.fr.intersectsSphere(this.sp)) continue;
      }
      const umbrella = this.rain && this.city.ceilingAt(p.x,p.z,p.y) === Infinity;
      if (p.rig < 0) {
        const clip = umbrella ? CLIP.umbrella : p.phone ? CLIP.phone : CLIP.walk;
        M.person(p.k,p.d > 45,p.x,p.y,p.z,p.yaw,p.s,clip,p.phase);
      } else {
        const h = this.rigs[p.rig].h;
        h.action = p.phone && !umbrella ? 'phone' : 'move';
        h.hold = umbrella ? 1 : 0;
      }
      if (umbrella) M.addUmbrella(p.x,p.y,p.z,p.yaw,p.s,p.umb);
    }
    for (const c of traffic.cars) if (c.on && c.type === 'scooter') { const d = Math.hypot(c.x - px, c.z - pz); this.sp.center.set(c.x,c.y+1,c.z); if (d < 190 && (d <= 47 || this.fr.intersectsSphere(this.sp))) M.person(c.seed % LOOKS, d > 45, c.x - Math.sin(c.yaw) * 0.05, c.y - 0.12, c.z - Math.cos(c.yaw) * 0.05, c.yaw, 1, CLIP.ride, 0.9 + (c.seed % 5) * 0.02); }
    M.end();
    for (const r of this.rigs) if (r.p) { const p = r.p, h = r.h; h.group.position.set(p.x, p.y, p.z); h.group.rotation.y = p.yaw; h.phase = p.phase - (p.v / strideOf(p.v)) * Math.PI * 2 * dt; const f = Math.atan2(px - p.x, pz - p.z) - p.yaw, a = Math.atan2(Math.sin(f), Math.cos(f)); h.lookYaw = damp(h.lookYaw, p.d < 3.5 && Math.abs(a) < 1.2 ? a * 0.7 : 0, 5, dt); h.update(dt, p.v); }
    return blocks;
  }
  private bind() { const near = this.list.filter((p) => p.on && p.d < 26).sort((a, b) => a.d - b.d).slice(0, this.rigCount), keep = new Set(near); for (const r of this.rigs) if (r.p && !keep.has(r.p)) { r.p.rig = -1; r.p = null; r.h.group.visible = false; } for (const p of near) { if (p.rig >= 0) continue; const i = this.rigs.findIndex((r) => !r.p); if (i < 0) break; const r = this.rigs[i]; r.p = p; p.rig = i; r.h.mesh.geometry = this.geos[p.k]; r.h.group.scale.setScalar(p.s); r.h.phase = p.phase; r.h.group.visible = true; } }
}
