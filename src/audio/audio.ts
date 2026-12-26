// 全部声音由 WebAudio 实时合成：环境声、脚步、铃声、界面音和一段会自己变化的背景音乐。
import { clamp } from '../util/math';
import { Surf } from '../world/city';

export class Audio {
  private ctx: AudioContext | null = null; private master!: GainNode; private sfx!: GainNode; private amb!: GainNode; private mus!: GainNode; private noise!: AudioBuffer; private wind!: GainNode; private rainG!: GainNode; private rainF!: BiquadFilterNode; private road!: GainNode; private crick!: GainNode; private hall!: GainNode;
  private eng: { o: OscillatorNode; o2: OscillatorNode; g: GainNode; f: BiquadFilterNode; w: GainNode } | null = null; private birdT = 2; private next = 0; private bar = 0; private seedN = 1; vol = 0.8; music = 0.5;
  /** 浏览器要求用户点击后才能出声 */
  start() {
    if (this.ctx) { void this.ctx.resume(); return; } let c: AudioContext; try { c = new AudioContext(); } catch { return; } this.ctx = c; const G = (v: number, to: AudioNode) => { const g = c.createGain(); g.gain.value = v; g.connect(to); return g; };
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.connect(c.destination); this.master = G(this.vol, comp); this.sfx = G(0.9, this.master); this.amb = G(0.7, this.master); this.mus = G(this.music * 0.5, this.master);
    const n = c.createBuffer(1, c.sampleRate * 3, c.sampleRate), d = n.getChannelData(0); let b = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = b * 0.97 + w * 0.03; d[i] = w * 0.5 + b * 3; } for (let i = 0; i < 4000; i++) { const t = i / 4000; d[i] = d[i] * t + d[d.length - 4000 + i] * (1 - t); } this.noise = n;
    const loop = (type: BiquadFilterType, f: number, q: number) => { const s = c.createBufferSource(); s.buffer = n; s.loop = true; const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const g = G(0, this.amb); s.connect(fl).connect(g); s.start(0, Math.random() * 2); return [g, fl] as const; };
    [this.wind] = loop('lowpass', 420, 0.5); [this.rainG, this.rainF] = loop('highpass', 900, 0.3); [this.road] = loop('lowpass', 160, 0.7); [this.hall] = loop('bandpass', 480, 0.6);
    // 虫鸣：两路高频振荡器被低频方波开合
    this.crick = G(0, this.amb); for (const [f, r] of [[4300, 17], [3750, 13.5]]) { const o = c.createOscillator(), g = G(0, this.crick), l = c.createOscillator(), lg = c.createGain(); lg.gain.value = 0.5; lg.connect(g.gain); o.type = 'sine'; o.frequency.value = f; o.connect(g); l.type = 'square'; l.frequency.value = r; l.connect(lg); o.start(); l.start(); }
    this.next = c.currentTime + 1.5;
  }
  setVolume(v: number, m: number) { this.vol = v; this.music = m; if (!this.ctx) return; const t = this.ctx.currentTime; this.master.gain.setTargetAtTime(v, t, 0.05); this.mus.gain.setTargetAtTime(m * 0.5, t, 0.1); }

  private tone(f: number, dur: number, vol: number, type: OscillatorType = 'sine', at = 0, out: AudioNode = this.sfx, slide = 0) { const c = this.ctx; if (!c) return; const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, f + slide), t + dur); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g).connect(out); o.start(t); o.stop(t + dur + 0.05); }
  private burst(dur: number, vol: number, type: BiquadFilterType, f: number, q = 0.8, at = 0) { const c = this.ctx; if (!c) return; const t = c.currentTime + at, s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain(); s.buffer = this.noise; fl.type = type; fl.frequency.value = f; fl.Q.value = q; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); s.connect(fl).connect(g).connect(this.sfx); s.start(t, Math.random() * 2.5, dur + 0.05); }

  step(s: Surf, run: boolean, wet: boolean) { const v = (run ? 0.3 : 0.17) * (0.85 + Math.random() * 0.3); if (s === Surf.Grass || s === Surf.Wood) this.burst(0.13, v * 0.9, 'bandpass', 1500 + Math.random() * 500, 0.7); else if (s === Surf.Track) this.burst(0.09, v, 'lowpass', 520, 0.8); else { this.burst(0.07, v, 'lowpass', 900 + Math.random() * 300, 1); this.tone(130 + Math.random() * 30, 0.06, v * 0.5, 'sine', 0, this.sfx, -50); } if (wet) this.burst(0.12, v * 0.7, 'highpass', 3200, 0.6, 0.02); }
  /** 电车的电机声和胎噪；speed 米/秒，关掉传 null */
  motor(speed: number | null, load = 0) { const c = this.ctx; if (!c) return; if (!this.eng) { const o = c.createOscillator(), o2 = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(), w = c.createGain(), s = c.createBufferSource(), wf = c.createBiquadFilter(); o.type = 'sawtooth'; o2.type = 'sine'; f.type = 'lowpass'; f.frequency.value = 500; g.gain.value = w.gain.value = 0; o.connect(f); o2.connect(f); f.connect(g).connect(this.master); s.buffer = this.noise; s.loop = true; wf.type = 'lowpass'; wf.frequency.value = 520; s.connect(wf).connect(w).connect(this.master); o.start(); o2.start(); s.start(); this.eng = { o, o2, g, f, w }; }

    const e = this.eng, t = c.currentTime, S = (p: AudioParam, value: number) => p.setTargetAtTime(value, t, .09);
    const v = Math.abs(speed ?? 0);
    // 高速挡的转速增长放缓，继续用风噪表现提速，避免极速时持续尖啸。
    const pitch = v<=16 ? v : 16+15*(1-Math.exp(-(v-16)/15));
    S(e.g.gain, speed === null ? 0 : .012 + load*.02 + Math.min(.014,v*.0007));
    S(e.w.gain, speed === null ? 0 : Math.min(.13,v*.0073)+Math.min(.07,v*.0012));
    S(e.o.frequency, 58+pitch*9);
    S(e.o2.frequency, 150+pitch*27);
    S(e.f.frequency, 380+pitch*34);
  }
  crash(v: number) { const k = clamp(v / 14, 0.25, 1); this.burst(0.32, 0.7 * k, 'lowpass', 700); this.burst(0.18, 0.35 * k, 'bandpass', 2400, 1.2, 0.02); this.tone(74, 0.26, 0.5 * k, 'sine', 0, this.sfx, -30); }
  horn(v = 1) { this.tone(415, 0.4, 0.09 * v, 'sawtooth'); this.tone(523, 0.4, 0.07 * v, 'sawtooth'); }
  metro() { [784, 988, 1175].forEach((f, i) => this.tone(f, 0.7, 0.09, 'sine', i * 0.2)); this.burst(2.6, 0.24, 'lowpass', 420, 0.7, 0.8); }
  bump(speed: number) {
    const k = clamp(speed/14,.12,1);
    this.burst(.07+.09*k,.34*k,'lowpass',480);
    this.burst(.045,.15*k,'bandpass',880,.85);
  }
  land() { this.burst(0.16, 0.4, 'lowpass', 400); }
  carDoor() {
    this.burst(.06,.16,'bandpass',1870,1.1);
    this.burst(.21,.45,'lowpass',420,.9,.11);
    this.tone(97,.17,.19,'sine',.11,this.sfx,-42);
  }
  click() { this.tone(880, 0.05, 0.08, 'triangle'); }
  open() { this.tone(520, 0.08, 0.07, 'triangle'); this.tone(780, 0.1, 0.07, 'triangle', 0.05); }
  good() { [660, 880, 1320].forEach((f, i) => this.tone(f, 0.25, 0.1, 'triangle', i * 0.08)); }
  bad() { this.tone(240, 0.22, 0.12, 'triangle', 0, this.sfx, -70); this.tone(180, 0.3, 0.1, 'triangle', 0.12, this.sfx, -40); }
  coin() { this.tone(1180, 0.07, 0.08, 'square'); this.tone(1570, 0.16, 0.06, 'square', 0.07); }
  quest() { [523, 659, 784, 1046].forEach((f, i) => { this.tone(f, 0.5, 0.09, 'triangle', i * 0.11); this.tone(f * 2, 0.4, 0.03, 'sine', i * 0.11); }); }
  bikeBell() { for (let i = 0; i < 2; i++) for (const f of [2100, 2860, 4100]) this.tone(f, 0.5, 0.07, 'sine', i * 0.16); }
  honk() { this.tone(392, 0.35, 0.1, 'sawtooth'); this.tone(494, 0.35, 0.08, 'sawtooth'); }
  bounce(v = 1) { this.tone(105, 0.12, 0.5 * v, 'sine', 0, this.sfx, -45); this.burst(0.05, 0.25 * v, 'lowpass', 800); }
  rim() { this.tone(610, 0.3, 0.12, 'triangle'); this.tone(930, 0.2, 0.08, 'triangle'); }
  swish() { this.burst(0.28, 0.3, 'bandpass', 2600, 0.9); }
  /** 手机震动 */
  vibrate() { for (let i = 0; i < 3; i++) { this.tone(158, 0.17, 0.3, 'square', i * 0.26); this.burst(0.17, 0.2, 'lowpass', 320, 1, i * 0.26); } this.tone(1046, 0.16, 0.09, 'sine', 0.8); this.tone(1568, 0.3, 0.08, 'sine', 0.92); }
  chalk() { this.burst(0.05, 0.1 + Math.random() * 0.07, 'bandpass', 3000 + Math.random() * 1400, 2.5); }
  here() { const f = 210 + Math.random() * 130; this.tone(f, 0.22, 0.12, 'triangle', 0, this.sfx, -50); this.tone(f * 2, 0.18, 0.04, 'triangle', 0, this.sfx, -80); }
  shutter() { this.burst(0.03, 0.5, 'highpass', 2500); this.burst(0.05, 0.4, 'bandpass', 1800, 1, 0.07); }
  whistle() { const c = this.ctx; if (!c) return; for (const [a, d] of [[0, 0.16], [0.24, 0.5]]) { this.tone(2350, d, 0.14, 'square', a); this.tone(2410, d, 0.1, 'sine', a); } }
  meow() { const c = this.ctx; if (!c) return; const t = c.currentTime, o = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(520, t); o.frequency.linearRampToValueAtTime(790, t + 0.18); o.frequency.linearRampToValueAtTime(480, t + 0.6); f.type = 'bandpass'; f.Q.value = 3; f.frequency.setValueAtTime(900, t); f.frequency.linearRampToValueAtTime(1900, t + 0.2); f.frequency.linearRampToValueAtTime(800, t + 0.6); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22, t + 0.07); g.gain.linearRampToValueAtTime(0, t + 0.62); o.connect(f).connect(g).connect(this.sfx); o.start(t); o.stop(t + 0.7); }
  /** 上下课铃 */
  bell() { const n = [659, 523, 587, 392, 392, 587, 659, 523]; n.forEach((f, i) => { const at = i * 0.42 + (i > 3 ? 0.35 : 0); this.tone(f, 1.5, 0.1, 'sine', at); this.tone(f * 2.76, 0.7, 0.025, 'sine', at); this.tone(f * 2, 1, 0.03, 'sine', at); }); }

  private bird() { const base = 2400 + Math.random() * 2200, n = 2 + Math.floor(Math.random() * 5), c = this.ctx!; for (let i = 0; i < n; i++) { const t = c.currentTime + i * (0.1 + Math.random() * 0.06), o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(base * (0.9 + Math.random() * 0.2), t); o.frequency.exponentialRampToValueAtTime(base * (0.8 + Math.random() * 0.6), t + 0.09); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.028 + Math.random() * 0.02, t + 0.02); g.gain.linearRampToValueAtTime(0, t + 0.1); o.connect(g).connect(this.amb); o.start(t); o.stop(t + 0.12); } }

  /** 每帧更新环境声；indoor 时外面的声音变闷 */
  update(dt: number, o: { night: number; rain: number; indoor: boolean; sheltered: boolean; road: number; crowd: number; speed: number }) {
    const c = this.ctx; if (!c || c.state !== 'running') return; const t = c.currentTime, S = (g: AudioParam, v: number) => g.setTargetAtTime(v, t, 0.35), out = o.indoor ? 0.16 : 1;
    S(this.wind.gain, (0.05 + clamp(o.speed / 10) * 0.09) * out); S(this.rainG.gain, o.rain * (o.indoor ? 0.03 : o.sheltered ? 0.07 : 0.13)); S(this.rainF.frequency, o.indoor || o.sheltered ? 500 : 1100); S(this.road.gain, clamp(1 - o.road / 90) * 0.16 * out); S(this.crick.gain, o.night * (1 - o.rain) * 0.012 * out); S(this.hall.gain, o.indoor ? o.crowd * 0.05 : 0);
    this.birdT -= dt; if (this.birdT <= 0) { this.birdT = 1.2 + Math.random() * 5; if (o.night < 0.4 && o.rain < 0.3 && !o.indoor) this.bird(); }
    while (this.next < t + 0.6 && this.music > 0.01) { this.phrase(this.next, o.night); this.next += 60 / (o.night > 0.5 ? 62 : 74) * 4; } if (this.next < t) this.next = t + 0.2;
  }
  private rnd() { this.seedN = (this.seedN * 16807) % 2147483647; return this.seedN / 2147483647; }
  /** 一小节：铺底和弦 + 随机五声音阶旋律，每几小节留白 */
  private phrase(at: number, night: number) {
    const c = this.ctx!, beat = 60 / (night > 0.5 ? 62 : 74), chords = [[0, 4, 7, 11], [-3, 0, 4, 7], [-7, -3, 0, 4], [-5, -1, 2, 7]], ch = chords[this.bar % 4], root = night > 0.5 ? 50 : 53, f = (m: number) => 440 * Math.pow(2, (m - 69) / 12), rest = this.bar % 24 >= 16; this.bar++; if (rest) return;
    const pad = (m: number, v: number) => { const o = c.createOscillator(), g = c.createGain(), l = c.createBiquadFilter(); o.type = 'triangle'; o.frequency.value = f(m); o.detune.value = (this.rnd() - 0.5) * 8; l.type = 'lowpass'; l.frequency.value = 900; g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + beat); g.gain.linearRampToValueAtTime(0, at + beat * 4.6); o.connect(l).connect(g).connect(this.mus); o.start(at); o.stop(at + beat * 4.7); };
    for (const n of ch) pad(root + n, 0.055); pad(root + ch[0] - 12, 0.08);
    const key = (m: number, t: number, v: number) => { for (const [k, a] of [[1, 1], [2, 0.25], [3, 0.08]]) { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = f(m) * k; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v * a, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6); o.connect(g).connect(this.mus); o.start(t); o.stop(t + 1.7); } };
    const pent = [0, 2, 4, 7, 9, 12, 14, 16], q = night > 0.5 ? 0.3 : 0.46; for (let i = 0; i < 8; i++) if (this.rnd() < q) key(root + 12 + pent[Math.floor(this.rnd() * pent.length)], at + i * beat * 0.5 + this.rnd() * 0.015, 0.07 + this.rnd() * 0.04);
  }
}
