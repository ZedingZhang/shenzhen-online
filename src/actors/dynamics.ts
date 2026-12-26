// 米、秒、弧度。车辆坐标 +Z 向前，+X 向左。渲染层只读取这些状态。
import { clamp, damp, smooth } from '../util/math';
import { VAN_AXLES, type CarType } from '../world/vehicleSize';

export const WHEELBASE = 2.84;
export const PLAYER_AXLES = { front: WHEELBASE / 2, rear: -WHEELBASE / 2, halfTrack: .798 };
export const playerAxles = (type: CarType) => type === 'van' ? VAN_AXLES : PLAYER_AXLES;
export const TYRE_RADIUS = 0.34;
const towardZero = (v: number, change: number) => Math.abs(v) <= change ? 0 : v - Math.sign(v) * change;

export class Chassis {
  steer = 0;
  yawRate = 0;
  lateral = 0;
  roll = 0;
  pitch = 0;
  braking = false;
  slip = 0;
  private shiftDelay = 0;
  private rollRate = 0;
  private pitchRate = 0;

  reset() {
    this.steer = this.yawRate = this.lateral = this.slip = this.shiftDelay = 0;
    this.roll = this.pitch = this.rollRate = this.pitchRate = 0;
    this.braking = false;
  }

  /** 单轨模型，先算纵向附着力，再给转向分配剩余抓地力。步长不超过 1/120 秒。 */
  step(dt: number, v: number, ax: number, ay: number, hand: boolean, boost: boolean, wet: number, soft: boolean, slope: number, wheelbase = WHEELBASE) {
    const grip = (soft ? 0.66 : 1) * (1 - 0.30 * clamp(wet));
    const speed = Math.abs(v), top = soft ? 7 : boost ? 33 : 25;
    const braking = ay * v < 0;
    const brakeForce = (hand ? 11.8 : 9.5) * grip;
    let next = v;
    this.shiftDelay = Math.max(0, this.shiftDelay - dt);
    if (ay >= 0) this.shiftDelay = 0;
    this.braking = hand || braking || this.shiftDelay > 0;
    if (this.braking) {
      next = towardZero(v, brakeForce * dt);
      // 按住 S 刹停后稍作停顿再倒车，轻点刹车不会立刻后溜。
      if (v > 0 && !next && ay < 0) this.shiftDelay = 0.32;
    } else if (ay) {
      const limit = ay > 0 ? top : 6;
      const motor = (ay > 0 ? 5.5 : 3.2) * Math.max(0, 1 - (speed / limit) ** 1.65);
      next += ay * Math.min(motor, 6.8 * grip) * dt;
    } else {
      next = towardZero(v, (soft ? 2.6 : 0.68 + 0.0019 * v * v) * dt);
    }
    // 正坡度表示车头朝上。停车时自动驻车，在坡上也能稳定上下客。
    if (next !== 0) {
      const gravity = 9.81 * Math.sin(slope) * dt;
      next = towardZero(next, Math.sign(next) * gravity);
    }
    if (next > top) next = damp(next, top, soft ? 2.3 : 1.25, dt);
    if (next < -6) next = damp(next, -6, 2.3, dt);

    const limit = 0.60 / (1 + 1.3 * (speed / 10.5) ** 2);
    this.steer = damp(this.steer, -ax * limit, ax ? 6.8 : 10.5, dt);
    const request = next * Math.tan(this.steer) / wheelbase;
    const accel = (next - v) / dt;
    const load = Math.min(0.92, Math.abs(accel) / (11.8 * grip));
    const sideGrip = 10.2 * grip * Math.sqrt(1 - load * load);
    const gripRate = sideGrip / Math.max(speed, 1);
    const lock = hand ? smooth(3, 11, speed) : 0;
    const targetRate = clamp(request, -gripRate, gripRate) + request * lock * 0.52;
    this.yawRate = damp(this.yawRate, targetRate, 7 + 5 * grip, dt);
    // 车身转过去时质心仍有惯性。侧滑速度有上限，松手后随附着力收敛。
    const corner = next * this.yawRate, loss = Math.max(0, Math.abs(next * request) - sideGrip);
    const drift = -(corner * (0.025 + wet * 0.026 + lock * 0.23) + Math.sign(corner) * loss * 0.12);
    this.lateral = damp(this.lateral, clamp(drift, -speed * 0.27, speed * 0.27), 8.5 * grip, dt);
    this.slip = smooth(2, 8, speed) * clamp(lock + loss / 10 + Math.abs(this.lateral) * 0.12);
    if (Math.abs(next) < 0.025) { this.yawRate = this.lateral = this.slip = 0; }

    // 带阻尼的车身侧倾和俯仰，轮胎的落点由地形单独决定。
    const roll = clamp(corner * 0.0068, -0.07, 0.07), pitch = clamp(-accel * 0.0042, -0.04, 0.055);
    this.rollRate += ((roll - this.roll) * 120 - 16 * this.rollRate) * dt;
    this.pitchRate += ((pitch - this.pitch) * 155 - 18 * this.pitchRate) * dt;
    this.roll += this.rollRate * dt;
    this.pitch += this.pitchRate * dt;
    return next;
  }

  impact(speed: number, front: boolean) {
    this.pitchRate += (front ? 1 : -1) * Math.min(0.9, speed * 0.055);
    this.lateral *= 0.25;
    this.yawRate *= 0.5;
  }
}

export function bikeBrake(v: number, dt: number, wet: number, electric: boolean) {
  return towardZero(v, (electric ? 7.8 : 6.3) * (1 - clamp(wet) * 0.24) * dt);
}
