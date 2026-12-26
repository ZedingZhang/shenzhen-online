import type { Quality } from './renderer';

export interface Preferences { q?: Quality; v?: number; m?: number; s?: number }

/** 旧版存档保留其画质选择。缺失的 q 表示自动，音量、音乐和灵敏度各自独立。 */
export function readPreferences(raw: string | null): Preferences {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return {};
    const num = (x: unknown, lo: number, hi: number) =>
      typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : undefined;
    return {
      q: p.q === 'high' || p.q === 'medium' || p.q === 'low' ? p.q : undefined,
      v: num(p.v,0,1), m: num(p.m,0,1), s: num(p.s,.1,2.5),
    };
  } catch { return {}; }
}

/** 使用真实帧间隔，排除短暂卡顿和切换画质时的编译。变慢时逐档降低，避免在档位间来回跳。 */
export class AutoQuality {
  private elapsed = 0;
  private frames = 0;
  private slow = 0;
  private warmup = 1.5;

  reset() { this.elapsed = this.frames = this.slow = 0; this.warmup = 1.5; }

  sample(dt: number, current: Quality): Quality | null {
    if (current === 'low' || dt <= 0 || !Number.isFinite(dt)) return null;
    const t = Math.min(.10,dt);
    if (this.warmup > 0) { this.warmup -= t; return null; }
    this.elapsed += t;
    this.frames++;
    if (dt > 1/34) this.slow++;
    if (this.elapsed < 5) return null;
    const lower = this.frames / this.elapsed < 33 && this.slow / this.frames > .35;
    this.elapsed = this.frames = this.slow = 0;
    return lower ? (current === 'high' ? 'medium' : 'low') : null;
  }
}
