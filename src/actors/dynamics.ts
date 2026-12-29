// 米、秒、弧度。车辆坐标 +Z 向前，+X 向左。渲染层只读取这些状态。
import { clamp, damp, smooth } from '../util/math';
import { BUS_AXLES, CAR_MASS, VAN_AXLES, type CarType } from '../world/vehicleSize';

export const WHEELBASE = 2.84;
export const PLAYER_AXLES = { front: WHEELBASE / 2, rear: -WHEELBASE / 2, halfTrack: .798 };
export const playerAxles = (type: CarType) => type==='bus' ? BUS_AXLES : type==='van' ? VAN_AXLES : PLAYER_AXLES;
export const TYRE_RADIUS = 0.34;
export const BUS_RADIUS = .48;
// 平路极速 km/h、轮上功率 kW、起步牵引力 N、风阻系数与迎风面积的乘积 m²。
const DRIVES = {
  sedan: { top:210, power:151, force:8350, drag:.61 },
  suv:   { top:195, power:160, force:8850, drag:.86 },
  van:   { top:160, power:115, force:6680, drag:1.39 },
  taxi:  { top:145, power:110, force:6410, drag:.84 },
  bus:   { top:85, power:230, force:24800, drag:5.3 },
};
const MAX_BRAKE = 11.8, GRAVITY = 9.81;
const traction = (soft:boolean,wet:number) => (soft ? .66 : 1)*(1-.3*clamp(wet));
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
  step(dt: number, v: number, ax: number, ay: number, hand: boolean, wet: number, soft: boolean, slope: number, type: CarType = 'sedan', power = 1) {
    const grip = traction(soft,wet);
    const spec = DRIVES[type==='scooter' ? 'sedan' : type];
    const mass = CAR_MASS[type], speed = Math.abs(v), top = spec.top/3.6;
    const axles = playerAxles(type), wheelbase = axles.front-axles.rear;
    // 滚阻与车重成正比，空气阻力随车速平方增加。
    const resistance = .014*GRAVITY+.5*1.225*spec.drag*speed*speed/mass;
    const braking = ay * v < 0;
    const brakeForce = (hand ? MAX_BRAKE : 9.5) * grip * (type==='bus' ? .68 : 1);
    let next = v;
    this.shiftDelay = Math.max(0, this.shiftDelay - dt);
    if (ay >= 0) this.shiftDelay = 0;
    this.braking = hand || braking || this.shiftDelay > 0;
    if (this.braking) {
      next = towardZero(v, brakeForce * dt);
      // 按住 S 刹停后稍作停顿再倒车，轻点刹车不会立刻后溜。
      if (v > 0 && !next && ay < 0) this.shiftDelay = 0.32;
    } else if (ay<0) {
      next -= Math.min(3.2*Math.max(0,1-(speed/6)**1.65),6.8*grip)*dt;
    } else if (soft) {
      // 驶入松软地面时逐步消耗动能，避免高速压过一小块草地就瞬间减速。
      const drag = Math.min(4.8,2.6+.04*speed);
      next = ay ? Math.max(0,v+clamp((7-speed)*1.3,-drag,4.2*grip)*dt) : towardZero(v,drag*dt);
    } else if (ay>0) {
      // 低速受轮上扭矩和轮胎抓地力限制，高速受功率限制。W 沿用 82% 的油门开度。
      const force = Math.min(spec.force,spec.power*1000/Math.max(1,speed));
      const drive = Math.min(force*.82*power/mass,6.8*grip);
      const accel = Math.min(drive-resistance,Math.max(-resistance,(top-speed)*.9));
      next = Math.max(0,v+accel*dt);
    } else {
      next = towardZero(v,(resistance+.42+.005*speed)*dt);
    }
    // 正坡度表示车头朝上。停车时自动驻车，在坡上也能稳定上下客。
    if (next !== 0) {
      const gravity = GRAVITY * Math.sin(slope) * dt;
      next = towardZero(next, Math.sign(next) * gravity);
    }
    if (next > top) next = damp(next,top,1.25,dt);
    if (next < -6) next = damp(next, -6, 2.3, dt);

    // 高速减小最大前轮转角，轻点方向键也能微调车道。
    const limit = .60*(1-.34*smooth(25,56,speed))/(1+1.3*(speed/10.5)**2);
    this.steer = damp(this.steer, -ax * limit, ax ? 6.8 : 10.5, dt);
    const request = next * Math.tan(this.steer) / wheelbase;
    const accel = (next - v) / dt;
    const load = Math.min(0.92, Math.abs(accel) / (MAX_BRAKE * grip));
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
    // 静止车辆被侧撞时也会横移和偏转，不能因纵向速度为零而抹去冲量。
    if (Math.abs(next) < .025) {
      if (Math.abs(this.yawRate) < .01) this.yawRate = 0;
      if (Math.abs(this.lateral) < .02) this.lateral = 0;
      this.slip = 0;
    }

    // 带阻尼的车身侧倾和俯仰，轮胎的落点由地形单独决定。
    const roll = clamp(corner * 0.0068, -0.07, 0.07), pitch = clamp(-accel * 0.0042, -0.04, 0.055);
    this.rollRate += ((roll - this.roll) * 120 - 16 * this.rollRate) * dt;
    this.pitchRate += ((pitch - this.pitch) * 155 - 18 * this.pitchRate) * dt;
    this.roll += this.rollRate * dt;
    this.pitch += this.pitchRate * dt;
    return next;
  }

  /** 车厢按实际速度变化点头、侧倾。水平速度和偏航已由接触点的冲量计算。 */
  impact(longitudinal: number, lateral: number) {
    this.pitchRate = clamp(this.pitchRate+clamp(longitudinal*.055,-.95,.95),-1.45,1.45);
    this.rollRate = clamp(this.rollRate+clamp(lateral*.06,-1.1,1.1),-1.45,1.45);
  }
}

export function bikeBrake(v: number, dt: number, wet: number, electric: boolean) {
  return towardZero(v, (electric ? 7.8 : 6.3) * (1 - clamp(wet) * 0.24) * dt);
}
