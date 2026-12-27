// 车身局部坐标 +Z 向前、+X 向左。车头、车尾、左侧、右侧各保存压溃程度与受力中心。
// 只在有效冲量发生时替换记录，正常行驶、重复解穿透和停车不产生分配。
import { clamp, smooth } from '../util/math';
import type { Box, Contact } from './collision';

export interface Damage {
  depth: number[];
  at: number[];
}

// 渲染和碰撞共用，长度单位为米。前后沿车宽衰减，左右沿车长衰减。
export const CRUSH = {
  flat: .03, endRadius: 1.42, sideRadius: 1.58,
  edge: .04, endBand: 1.22, sideBand: .65,
  endBase: .075, endGain: .32, sideBase: .024, sideGain: .095,
  axle: .6, archStart: .22, archEnd: .62, archMin: .31,
} as const;

/** 保险杠和门板接触高度上的压入量。轮拱附近保留轮胎所占的空间。 */
export function panelInset(d: Damage, panel: number, along: number, half: number) {
  const level = d.depth[panel];
  if (!level) return 0;
  const c = CRUSH, end = panel<2;
  const profile = 1-smooth(c.flat,end ? c.endRadius : c.sideRadius,Math.abs(along-d.at[panel]*half));
  if (end) return level*profile*(c.endBase+c.endGain*level);
  const arch = smooth(c.archStart,c.archEnd,Math.abs(Math.abs(along)-c.axle*half));
  return level*profile*(c.sideBase+c.sideGain*level)*(c.archMin+(1-c.archMin)*arch);
}

export function validDamage(d?: Damage) {
  return !!d && Array.isArray(d.depth) && Array.isArray(d.at) && d.depth.length===4 && d.at.length===4 &&
    d.depth.every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
    d.at.every(n=>Number.isFinite(n) && Math.abs(n)<=1);
}

export function dent(car: Box, q: Contact, old: Damage | undefined, closing: number, delta: number, softness = 1) {
  // 单位质量吸收的碰撞能量与相对法向速度 × 冲量/质量成正比。擦边只计向内的分量。
  const speed = Math.sqrt(Math.max(0,closing*delta))*softness;
  if (speed<1.4) return old;
  const dx=q.x-car.x, dz=q.z-car.z;
  const f = (dx*car.ux+dz*car.uz)/car.hl, l = (dx*car.uz-dz*car.ux)/car.hw;
  const front = Math.abs(f)-Math.abs(l)+.35*(Math.abs(q.nx*car.ux+q.nz*car.uz)-.5)>=0;
  const i = front ? (f>0 ? 0 : 1) : (l>0 ? 2 : 3);
  const before = old?.depth[i] ?? 0;
  const amount = clamp((speed-1)/16)**.84;
  const level = Math.min(1,Math.hypot(before,amount));
  if (level-before<.002) return old;
  const depth = old ? old.depth.slice() : [0,0,0,0];
  const at = old ? old.at.slice() : [0,0,0,0];
  const weight = amount*amount/(amount*amount+before*before);
  at[i] += (clamp(front ? l : f,-1,1)-at[i])*weight;
  depth[i] = level;
  return {depth,at};
}

// 仅车头明显压溃时损失部分牵引力。仍能驶离路口、制动和倒车。
export const drivePower = (d?: Damage) => d ? 1-.42*smooth(.48,1,d.depth[0]) : 1;

export function damageLabel(d: Damage) {
  const worst = Math.max(...d.depth), part = ['车头','车尾','左侧','右侧'][d.depth.indexOf(worst)];
  const level = worst<.25 ? '擦伤' : worst<.62 ? '凹陷' : '重损';
  return part+level+(drivePower(d)<.97 ? ' · 动力下降' : '');
}
