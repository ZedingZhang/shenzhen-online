// 存档与数值。
import type { Order } from './jobs';
import type { Destination } from './places';
import type { Look } from '../actors/humanoid';
import { validDamage, type Damage } from '../world/damage';
import { validStreetCar, type StreetCar } from '../world/parking';
import { clamp } from '../util/math';
/** 高度只用于区分桥上、桥下。旧存档缺少 y 时仍在地面恢复。 */
export interface Parked { x: number; y?: number; z: number; yaw: number; damage?: Damage }
export interface Save {
  /** 缺少字段时按旧存档恢复主线，null 表示玩家主动清除了导航。 */
  destination?: Destination | null;
  order?: Order;
  riding?: 'car' | 'scooter' | 'street';
  /** 挪过的路边车和从车流接管的车。最近驾驶的车放最后，只有撞移的车时用 displaced 区分。 */
  street?: StreetCar[];
  v: 1; name: string; look: Look; day: number; hour: number; x: number; y?: number; z: number; yaw: number; money: number; sat: number; energy: number; mood: number; home: string | null; quest: number;
  scooter: null | { own: boolean; until: number; at: Parked | null }; car: null | { until: number; at: Parked | null; color: number };
  office: null | { level: number; perf: number; days: number; last: number }; rider: { n: number; good: number; on: number }; driver: { n: number; rate: number }; sights: Record<string, { day: number; hour: number; img: string }>; volunteer: { n: number; last: number }; flags: Record<string, number>; metro: number; meals: number; log: string[];
}
const KEY = 'laishen-save-1';
export const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const weekday = (day: number) => day % 7; // 第 1 天是周一
export const isWork = (day: number) => weekday(day) >= 1 && weekday(day) <= 5;
export const hhmm = (h: number) => { const m = Math.floor(((h % 24) + 24) % 24 * 60 + 1e-6); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const newSave = (name: string, look: Look): Save => ({ v: 1, name, look, day: 1, hour: 9.2, x: 0, z: 0, yaw: 0, money: 2600, sat: 62, energy: 78, mood: 70, home: null, quest: 0, scooter: null, car: null, office: null, rider: { n: 0, good: 0, on: 0 }, driver: { n: 0, rate: 5 }, sights: {}, volunteer: { n: 0, last: 0 }, flags: {}, metro: 0, meals: 0, log: [] });
export function load(): Save | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Save | null;
    if (!s || s.v !== 1 || typeof s.day !== 'number' || !s.look) return null;
    const d = s.destination;
    if (d != null && (!Number.isFinite(d.x) || !Number.isFinite(d.z) || typeof d.name !== 'string'))
      delete s.destination;
    if (s.street !== undefined && (!Array.isArray(s.street) || !s.street.every(validStreetCar))) delete s.street;
    for (const car of s.street ?? []) {
      const t=car.traffic?.theft;
      if (car.traffic && t!==undefined && (!t || !Number.isSafeInteger(t.day) || t.day<1 ||
          !Number.isFinite(t.hour) || t.hour<0 || t.hour>=24 || typeof t.road!=='string' ||
          (t.reported!==undefined && t.reported!==true))) delete car.traffic.theft;
    }
    for (const car of [s.car?.at,...(s.street ?? [])]) {
      if (car?.damage && !validDamage(car.damage)) delete car.damage;
    }
    const a = s.order;
    if (a !== undefined && (!a?.o || !['ride','food'].includes(a.kind) || ![0,1].includes(a.stage) ||
        typeof a.o.from !== 'string' || typeof a.o.to !== 'string' ||
        ![a.o.ax,a.o.az,a.o.bx,a.o.bz,a.o.km,a.o.limit,a.o.fee,a.left,a.total,a.chatT,a.bumps].every(Number.isFinite) ||
        a.total <= 0 || a.o.fee < 0)) delete s.order;
    return s;
  } catch { return null; }
}
/** 空间不足时丢掉照片再试一次 */
export function store(s: Save): boolean { try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { try { const t = { ...s, sights: Object.fromEntries(Object.entries(s.sights).map(([k, v]) => [k, { ...v, img: '' }])) }; localStorage.setItem(KEY, JSON.stringify(t)); return true; } catch { return false; } } }
export const add = (s: Save, k: 'sat' | 'energy' | 'mood', v: number) => { s[k] = clamp(s[k] + v, 0, 100); };
/** 入户积分明细 */
export function points(s: Save): [string, number][] { return [['在岗天数', Math.min(40, (s.office?.days ?? 0) * 4)], ['跑单与出车', Math.min(24, Math.floor((s.rider.n + s.driver.n) * 0.8))], ['城市打卡', Math.min(24, Object.keys(s.sights).length * 2)], ['志愿服务', Math.min(24, s.volunteer.n * 8)], ['稳定居所', s.home && s.home !== 'hostel' ? 10 : 0], ['储蓄', Math.min(12, Math.floor(s.money / 2500))]]; }
/** 当天天气：上午、下午、晚上各一段 */
export function weatherOf(day: number, hour: number): 'sunny' | 'cloudy' | 'rain' { if (day <= 1) return 'sunny'; const k = Math.floor(hour / 8), v = Math.sin(day * 78.233 + k * 12.9898) * 43758.5453, r = v - Math.floor(v); return r < 0.56 ? 'sunny' : r < 0.8 ? 'cloudy' : 'rain'; }
export const tempOf = (day: number, hour: number) => Math.round(22 + Math.sin(((hour - 9) / 24) * Math.PI * 2) * 4 + Math.sin(day * 1.7) * 2 - (weatherOf(day, hour) === 'rain' ? 2 : 0));
