// 玩家控制（步行、单车、电动车、汽车）与跟随镜头。
import * as THREE from 'three';
import { Human, buildHumanGeometry, type Look } from './humanoid';
import { RideBike } from './bike';
import type { World } from '../world/world';
import type { Traffic } from '../world/traffic';
import { CAR_SIZE, CarMesh, type CarType } from '../world/vehicles';
import { Surf } from '../world/city';
import type { Input } from '../engine/input';
import { clamp, damp, dampAngle, wrapPi } from '../util/math';

export type RideKind = 'bike' | 'scooter' | 'car';
/** 一辆能骑能开的车；没人骑时停在原地 */
export class Ride {
  pos = new THREE.Vector3(); yaw = 0; pitch = 0; group: THREE.Group; bike: RideBike | null = null; mesh: CarMesh | null = null;
  constructor(readonly kind: RideKind, readonly type: CarType, color: number) { if (kind === 'bike') { this.bike = new RideBike(color); this.group = this.bike.group; } else { this.mesh = new CarMesh(type, color); this.group = this.mesh.group; } this.group.rotation.order = 'YXZ'; }
  sync(lean = 0) { this.group.position.copy(this.pos); this.group.rotation.set(this.pitch, this.yaw, lean); }
}

export class Player {
  pos = new THREE.Vector3(); yaw = 0; vy = 0; grounded = true; /** 带符号的水平速度 */ speed = 0; human: Human; ride: Ride | null = null; frozen = false; stamina = 1; exhausted = false; energyFactor = 1; private airT = 0; private lean = 0; private pedal = 0; private stepAcc = 0; private steer = 0; private wetHint = 0; odo = 0;
  onStep: (run: boolean) => void = () => {}; onLand: () => void = () => {}; onCrash: (v: number, car: boolean) => void = () => {}; onWater: () => void = () => {};
  constructor(public w: World, private traffic: Traffic, look: Look) { this.human = new Human(buildHumanGeometry(look), look.height); this.human.group.rotation.order = 'YXZ'; }
  setLook(l: Look) { this.human.mesh.geometry.dispose(); this.human.mesh.geometry = buildHumanGeometry(l); this.human.group.scale.setScalar(l.height); }
  get driving() { return this.ride?.kind === 'car'; }
  place(x: number, z: number, yaw = this.yaw, y?: number) { this.pos.set(x, y ?? this.w.city.heightAt(x, z, this.w.city.ground(x, z) + 0.4), z); this.yaw = yaw; this.vy = 0; this.speed = 0; this.grounded = true; this.sync(); }
  mount(r: Ride) { this.ride = r; this.pos.copy(r.pos); this.yaw = r.yaw; this.speed = 0; this.steer = 0; this.human.action = r.kind === 'car' ? 'sit' : 'ride'; this.sync(); }
  /** 下车，站到车的左侧（被挡住就换一侧） */
  dismount(): Ride | null { const r = this.ride; if (!r) return null; this.ride = null; this.human.action = 'move'; this.speed = 0; this.lean = 0; r.yaw = this.yaw; r.pos.copy(this.pos); r.sync(); const d = r.kind === 'car' ? 1.7 : 0.75; for (const s of [1, -1, 1.6, -1.6]) { const p = { x: this.pos.x + Math.cos(this.yaw) * d * s, z: this.pos.z - Math.sin(this.yaw) * d * s }, q = { ...p }; this.w.city.resolve(q, this.pos.y, 0.3); if (Math.hypot(q.x - p.x, q.z - p.z) < 0.05 && !this.blocked(p.x, p.z)) { this.pos.x = p.x; this.pos.z = p.z; break; } } this.pos.y = this.w.city.heightAt(this.pos.x, this.pos.z, this.pos.y + 0.3); this.sync(); return r; }
  sync() { const g = this.human.group; g.position.copy(this.pos); g.rotation.set(0, this.yaw, this.lean); const r = this.ride; if (r) { r.pos.copy(this.pos); r.yaw = this.yaw; r.sync(this.lean); if (r.kind === 'scooter') g.position.y -= 0.12; else if (r.kind === 'bike') g.rotation.x = r.pitch; } }
  /** 水面与地图边界不能走 */
  private blocked(x: number, z: number) { const C = this.w.city, b = C.bounds; if (x < b[0] + 30 || z < b[1] + 30 || x > b[2] - 30 || z > b[3] - 30) return true; const s = C.surface(x, z); return (s === Surf.Water || s === Surf.Sea) && !C.deckAt(x, z, this.pos.y); }

  update(dt: number, input: Input, camYaw: number) {
    const [ax, ay] = this.frozen ? [0, 0] : input.axis(), k = input.keys, sprint = !this.frozen && (k.has('ShiftLeft') || k.has('ShiftRight')); this.wetHint -= dt;
    if (this.driving) this.drive(dt, ax, ay, !this.frozen && k.has('Space'), sprint); else this.walk(dt, ax, ay, input, camYaw, sprint);
    this.odo += Math.abs(this.speed) * dt; this.human.update(dt, this.ride ? 0 : Math.abs(this.speed)); this.sync();
  }
  private walk(dt: number, ax: number, ay: number, input: Input, camYaw: number, sprintKey: boolean) {
    const moving = ax !== 0 || ay !== 0, slow = input.keys.has('KeyC') || input.keys.has('ControlLeft'), L = Math.hypot(ax, ay) || 1, dir = Math.atan2((-ax / L) * Math.cos(camYaw) + (ay / L) * Math.sin(camYaw), (ax / L) * Math.sin(camYaw) + (ay / L) * Math.cos(camYaw)), C = this.w.city; let vx = 0, vz = 0; const rd = this.ride;
    if (rd) {
      const e = rd.kind === 'scooter', top = e ? (sprintKey ? 13 : 9.5) : (sprintKey && !this.exhausted ? 9.4 : 6.4) * (0.7 + 0.3 * this.energyFactor), d = moving ? wrapPi(dir - this.yaw) : 0, back = moving && Math.abs(d) > 2.5 && this.speed < 1;
      this.speed = moving ? damp(this.speed, back ? -1.4 : top * clamp(1.15 - Math.abs(d) * 0.55, 0.25, 1), e ? 1.1 : 0.9, dt) : damp(this.speed, 0, e ? 1.6 : 1.1, dt); if (moving && Math.abs(d) > 2.2 && this.speed > 1.5) this.speed = damp(this.speed, 0, 3, dt); if (input.keys.has('Space') && !this.frozen) this.speed = damp(this.speed, 0, 5, dt);
      const turn = back ? 0 : clamp(d * 2.6, -2.1, 2.1) * clamp(Math.abs(this.speed) / 2.5, 0.25, 1); this.yaw += turn * dt; this.lean = damp(this.lean, clamp(-turn * this.speed * 0.03, -0.34, 0.34), 6, dt); if (rd.bike) { if (moving && !back) this.pedal += this.speed * dt * 1.35; rd.bike.spin(this.speed * dt, this.pedal); this.human.pedal = this.pedal; } else this.human.pedal = 1.1;
    } else {
      this.lean = damp(this.lean, 0, 10, dt); const run = sprintKey && !this.exhausted && moving, tgt = moving ? (slow ? 1.45 : run ? 6.6 : 3.7) * (0.72 + 0.28 * this.energyFactor) : 0; this.speed = damp(this.speed, tgt, tgt > this.speed ? 7 : 11, dt); if (moving) this.yaw = dampAngle(this.yaw, dir, 12, dt); if (!this.frozen && input.enabled && input.hit('Space') && this.grounded) { this.vy = 4.7; this.grounded = false; }
    }
    vx = Math.sin(this.yaw) * this.speed; vz = Math.cos(this.yaw) * this.speed; const sp = sprintKey && moving && Math.abs(this.speed) > 4 && rd?.kind !== 'scooter'; this.stamina = clamp(this.stamina + (sp ? -dt / (rd ? 30 : 18) : dt / 8)); if (this.stamina <= 0) this.exhausted = true; else if (this.stamina > 0.3) this.exhausted = false;
    this.move(vx * dt, vz * dt); const g = C.heightAt(this.pos.x, this.pos.z, this.pos.y);
    if (this.grounded) { if (g < this.pos.y - 0.7) this.grounded = false; else this.pos.y = damp(this.pos.y, g, 18, dt); } if (!this.grounded) { this.vy -= 13.5 * dt; this.pos.y += this.vy * dt; this.airT += dt; if (this.pos.y <= g && this.vy <= 0) { this.pos.y = g; this.grounded = true; if (this.airT > 0.25) this.onLand(); this.airT = 0; this.vy = 0; } } this.human.air = this.grounded || rd ? 0 : this.airT;
    if (rd) { const e = 0.6, f = C.heightAt(this.pos.x + Math.sin(this.yaw) * e, this.pos.z + Math.cos(this.yaw) * e, this.pos.y + 0.2), b = C.heightAt(this.pos.x - Math.sin(this.yaw) * e, this.pos.z - Math.cos(this.yaw) * e, this.pos.y + 0.2); rd.pitch = damp(rd.pitch, clamp(-Math.atan2(f - b, 2 * e), -0.35, 0.35), 9, dt); }
    if (!rd && this.grounded && this.speed > 0.5) { this.stepAcc += this.speed * dt; const st = this.speed > 3 ? 1.35 : 0.72; if (this.stepAcc > st) { this.stepAcc = 0; this.onStep(this.speed > 4.4); } }
  }
  private move(dx: number, dz: number) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.14)), r = this.ride ? 0.42 : 0.3, C = this.w.city, x0 = this.pos.x, z0 = this.pos.z;
    for (let i = 0; i < n; i++) {
      const p = { x: this.pos.x + dx / n, z: this.pos.z + dz / n }; C.resolve(p, this.pos.y, r); this.w.solids.push(p, this.pos.y, r); const c = this.traffic.push(p, this.pos.y, r); if (c && c.v > 3.5) { this.onCrash(c.v, false); c.v *= 0.2; }
      if (this.blocked(p.x, p.z)) { if (this.wetHint <= 0) { this.wetHint = 6; this.onWater(); } if (!this.blocked(p.x, this.pos.z)) p.z = this.pos.z; else if (!this.blocked(this.pos.x, p.z)) p.x = this.pos.x; else { p.x = this.pos.x; p.z = this.pos.z; } }
      // 在高处时不允许走空：依次尝试沿单轴滑动
      if (this.grounded) { const y = this.pos.y, ok = (x: number, z: number) => C.heightAt(x, z, y) > y - 0.75; if (!ok(p.x, p.z)) { if (ok(p.x, this.pos.z)) p.z = this.pos.z; else if (ok(this.pos.x, p.z)) p.x = this.pos.x; else { p.x = this.pos.x; p.z = this.pos.z; } } }
      this.pos.x = p.x; this.pos.z = p.z; if (this.grounded) { const h = C.heightAt(p.x, p.z, this.pos.y); if (h > this.pos.y - 0.75) this.pos.y = h > this.pos.y ? Math.min(h, this.pos.y + 0.1) : Math.max(h, this.pos.y - 0.1); }
    }
    const want = Math.hypot(dx, dz), got = Math.hypot(this.pos.x - x0, this.pos.z - z0); if (want > 1e-4 && got < want * 0.6) { if (this.ride && Math.abs(this.speed) > 6) this.onCrash(Math.abs(this.speed), false); this.speed *= this.ride ? 0.8 : 0.9; }
  }
  private drive(dt: number, ax: number, ay: number, hand: boolean, boost: boolean) {
    const C = this.w.city, rd = this.ride!, [hl, hw] = CAR_SIZE[rd.type], deck = !!C.deckAt(this.pos.x, this.pos.z, this.pos.y), s = C.surface(this.pos.x, this.pos.z), soft = !deck && (s === Surf.Grass || s === Surf.Wood || s === Surf.Median || s === Surf.Sand || s === Surf.Wetland || s === Surf.Dirt || s === Surf.Farm); let v = this.speed; const top = (soft ? 7 : boost ? 33 : 25);
    if (ay > 0) v += v < -0.2 ? 11 * dt : 5.4 * Math.max(0, 1 - Math.pow(Math.max(0, v) / top, 1.6)) * dt; else if (ay < 0) v -= v > 0.3 ? 11 * dt : 3.2 * Math.max(0, 1 + v / 6) * dt; else v -= Math.sign(v) * Math.min(Math.abs(v), (0.7 + Math.abs(v) * 0.05) * dt); if (hand) v -= Math.sign(v) * Math.min(Math.abs(v), 13 * dt); if (v > top) v = damp(v, top, 1.5, dt);
    const lim = 0.6 / (1 + (v / 10.5) ** 2 * 1.5); this.steer = damp(this.steer, -ax * lim, ax ? 5.5 : 8, dt); const yr = (v * Math.tan(this.steer)) / 2.75; this.yaw += yr * dt; this.lean = damp(this.lean, clamp(yr * v * 0.0045, -0.05, 0.05), 5, dt);
    const n = Math.max(1, Math.ceil((Math.abs(v) * dt) / 0.3)); let hit = 0;
    for (let i = 0; i < n; i++) {
      const ux = Math.sin(this.yaw), uz = Math.cos(this.yaw), nx = this.pos.x + (ux * v * dt) / n, nz = this.pos.z + (uz * v * dt) / n; let mx = 0, mz = 0, tw = 0;
      for (const o of [hl - hw, 0, -(hl - hw)]) { const p = { x: nx + ux * o, z: nz + uz * o }, q = { ...p }; C.resolve(p, this.pos.y, hw, 1.5); this.w.solids.push(p, this.pos.y, hw - 0.05); const c = this.traffic.push(p, this.pos.y, hw - 0.1); if (c) { c.v *= 0.6; } const ex = p.x - q.x, ez = p.z - q.z; if (ex || ez) { mx = Math.abs(ex) > Math.abs(mx) ? ex : mx; mz = Math.abs(ez) > Math.abs(mz) ? ez : mz; tw += ((ex * uz - ez * ux) * o) / 7; } }
      const X = nx + mx, Z = nz + mz, f = v >= 0 ? hl : -hl; if (this.blocked(X + ux * f, Z + uz * f)) { hit = Math.max(hit, Math.abs(v)); v = 0; if (this.wetHint <= 0) { this.wetHint = 6; this.onWater(); } break; } const y = this.pos.y; if (C.heightAt(X, Z, y + 0.3) < y - 1.2) { hit = Math.max(hit, Math.abs(v)); v = 0; break; }
      if (mx || mz) { const along = Math.abs(mx * ux + mz * uz), tot = Math.hypot(mx, mz); hit = Math.max(hit, Math.abs(v) * (0.25 + (0.75 * along) / tot)); v *= along / tot > 0.6 ? 0.25 : 0.97; this.yaw += clamp(tw, -0.03, 0.03); } this.pos.x = X; this.pos.z = Z;
    }
    if (hit > 3.5) this.onCrash(hit, true); this.speed = v; const ux = Math.sin(this.yaw), uz = Math.cos(this.yaw), y = this.pos.y + 0.35, hf = C.heightAt(this.pos.x + ux * hl * 0.6, this.pos.z + uz * hl * 0.6, y), hb = C.heightAt(this.pos.x - ux * hl * 0.6, this.pos.z - uz * hl * 0.6, y), h = Math.max((hf + hb) / 2, C.heightAt(this.pos.x, this.pos.z, y) - 0.06); this.pos.y = damp(this.pos.y, h, 13, dt); rd.pitch = damp(rd.pitch, clamp(-Math.atan2(hf - hb, hl * 1.2), -0.35, 0.35), 9, dt); this.grounded = true;
  }
}

export class FollowCam {
  yaw = 0; pitch = 0.2; dist = 4.6; private cd = 4.6; private f = new THREE.Vector3(); private init = false; fov = 58; idle = 0; private k = 0;
  constructor(readonly cam: THREE.PerspectiveCamera) {}
  snap() { this.init = false; }
  /** 转到某个朝向；背后太挤时改从斜侧看 */
  face(yaw: number, p: Player, need = 3) { let best = yaw, bd = -1; const y = p.pos.y + 1.5; for (const o of [0, 0.6, -0.6, 1.1, -1.1, 1.5, -1.5]) { const a = yaw + o, t = p.w.city.ray(p.pos.x, y, p.pos.z, p.pos.x - Math.sin(a) * 5, y, p.pos.z - Math.cos(a) * 5) * 5; if (t > bd + 0.4) { bd = t; best = a; } if (bd >= need) break; } this.yaw = best; this.snap(); }
  update(dt: number, input: Input, p: Player) {
    const C = p.w.city, car = p.driving, s = 0.0024 * input.sensitivity; if (input.enabled) { this.yaw -= input.dx * s; this.pitch = clamp(this.pitch + input.dy * s, -0.72, 1.25); this.dist = clamp(this.dist * Math.pow(1.13, input.wheel), 1.5, 14); if (input.dx || input.dy) this.idle = 0; else this.idle += dt; }
    if (p.ride && this.idle > (car ? 0.7 : 1.2) && Math.abs(p.speed) > 2) this.yaw = dampAngle(this.yaw, p.speed < 0 && car ? this.yaw : p.yaw, car ? 2.6 : 1.3, dt); if (car && this.idle > 1.5) this.pitch = damp(this.pitch, 0.2, 0.8, dt);
    this.k = damp(this.k, car ? 1 : 0, 5, dt); const hy = (1.5 * p.human.group.scale.y) * (1 - this.k) + 1.5 * this.k, shoulder = 0.35 * (1 - this.k), g = this.init ? 1 - Math.exp(-(p.ride ? (car ? 22 : 14) : 20) * dt) : 1, sx = Math.cos(this.yaw) * -shoulder, sz = Math.sin(this.yaw) * shoulder; this.f.lerp(new THREE.Vector3(p.pos.x, p.pos.y + hy, p.pos.z), g);
    const dist = this.dist + (p.ride ? (car ? 3 : 1.2) : 0), cp = Math.cos(this.pitch), dx = -Math.sin(this.yaw) * cp, dy = Math.sin(this.pitch), dz = -Math.cos(this.yaw) * cp, f = this.f, X = f.x + sx, Z = f.z + sz, st = C.ray(f.x, f.y, f.z, X, f.y, Z), ox = f.x + sx * st * 0.8, oz = f.z + sz * st * 0.8; let want = dist; const t = C.ray(ox, f.y, oz, ox + dx * dist, f.y + dy * dist, oz + dz * dist); if (t < 1) want = Math.max(0.35, t * dist - 0.28);
    const ceil = Math.min(C.ceilingAt(ox, oz, p.pos.y), C.ceilingAt(ox + dx * want, oz + dz * want, p.pos.y)); if (f.y + dy * want > ceil - 0.22 && dy > 0.01) want = Math.max(0.35, Math.min(want, (ceil - 0.22 - f.y) / dy));
    this.cd = !this.init || want < this.cd ? want : damp(this.cd, want, 4, dt); this.init = true; const c = this.cam.position; c.set(ox + dx * this.cd, f.y + dy * this.cd, oz + dz * this.cd); const gy = Math.max(0.3, C.heightAt(c.x, c.z, p.pos.y + 0.4) + 0.25); if (c.y < gy) c.y = gy; this.cam.lookAt(ox, f.y + 0.05, oz);
    const fv = this.fov + clamp((Math.abs(p.speed) - 4) * (car ? 0.5 : 1.3), 0, car ? 12 : 9); if (Math.abs(this.cam.fov - fv) > 0.05) { this.cam.fov = damp(this.cam.fov, fv, 4, dt); this.cam.updateProjectionMatrix(); } p.human.group.visible = !car && this.cd > 0.7;
  }
}
