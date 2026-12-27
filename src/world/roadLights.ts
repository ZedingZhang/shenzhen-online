// 把玩家的近光、制动灯和倒车灯投到路面与墙上。无需为每盏车灯再渲染一次场景。
import { CRUSH } from './damage';
import { smooth } from '../util/math';
import { Vector4 } from 'three';
import type { Player } from '../actors/player';
import { CAR_SIZE } from './vehicleSize';

export const roadLights = {
  uCar: { value: new Vector4(0, 0, 0, 0) },      // 车身中心、半长
  uAxes: { value: new Vector4() },               // 前向、纵坡、横坡
  uLamps: { value: new Vector4(1,1,1,1) }, // 左前、右前、左后、右后灯光强度
  uBeam: { value: new Vector4() },               // 前灯、尾灯、倒车、灯间半距
};

export function aimLights(p: Player | null, night = 0, wet = 0) {
  const car = roadLights.uCar.value;
  car.w = 0;
  if (!p?.ride?.mesh) return;
  const { pos, yaw, pitch, bank, mesh, damage } = p.ride;
  const lamps = roadLights.uLamps.value;
  lamps.setScalar(1);
  if (damage) {
    const [hl,hw] = CAR_SIZE[p.ride.type];
    for (let i=0;i<4;i++) {
      const end = i<2 ? 0 : 1, side = i%2 ? 3 : 2;
      const x = (side===2 ? 1 : -1)*.62, z = (end===0 ? 1 : -1)*(hl-.08);
      const front = damage.depth[end]*(1-smooth(CRUSH.flat,CRUSH.endRadius,Math.abs(x-damage.at[end]*hw)));
      const across = damage.depth[side]*(1-smooth(CRUSH.flat,CRUSH.sideRadius,Math.abs(z-damage.at[side]*hl)));
      lamps.setComponent(i,1-smooth(.25,.48,Math.max(front,across*.55)));
    }
  }
  const dark = Math.max(night, .48 * wet), beam = dark * (p.driving ? 1 : .56);
  const red = (dark * .14 + (mesh.braking ? .74 : 0)) * (p.driving ? 1 : .42);
  const reverse = p.speed < -.1 ? 1 : 0;
  if (beam + red + reverse < .01) return;
  car.set(pos.x, pos.y, pos.z, p.driving ? CAR_SIZE[p.ride.type][0] : .9);
  roadLights.uAxes.value.set(Math.sin(yaw), Math.cos(yaw), Math.tan(-pitch), Math.tan(bank));
  roadLights.uBeam.value.set(beam, red, reverse, p.driving ? .69 : 0);
}

export const LIGHT_GLSL = /* glsl */ `
uniform vec4 uCar, uAxes, uBeam, uLamps;
vec3 roadLight(vec3 wp, vec3 color) {
  if (uCar.w < .1) return vec3(0.);
  vec3 q = wp - uCar.xyz;
  if (dot(q,q) > 43.*43.) return vec3(0.);
  float z = dot(q.xz, uAxes.xy), x = dot(q.xz, vec2(uAxes.y, -uAxes.x));
  float height = q.y - dot(vec2(z,x), uAxes.zw);
  float t = abs(z) - uCar.w;
  if (t < -.08 || abs(height) > 3.5) return vec3(0.);
  vec2 side = vec2(x-uBeam.w,x+uBeam.w);
  vec3 light = vec3(0.);
  if (z > 0. && uBeam.x > .001) {
    // 截止线随车身坡度起伏，中心束窄，左右有较宽的散射区。
    float cut = 1. - smoothstep(.58 - t * .014, 1.25 + t * .023, height);
    float high = smoothstep(-.48 - .08*t, .12, height);
    float width = .44 + .19*t;
    vec2 u = side / width;
    vec2 intensity = (exp(-u*u)+.38*exp(-.21*u*u))*uLamps.xy;
    float cone = max(intensity.x,intensity.y);
    float fall = smoothstep(.05, 3.1, t) * (1. - smoothstep(17., 39., t)) / (1. + .011*t*t);
    light = vec3(.91, .96, 1.) * uBeam.x * cut * high * cone * fall * 1.55;
  } else if (z < 0. && t < 8.) {
    vec2 u = side / (.38 + .24*t);
    vec2 tails = exp(-u*u - .84*t - 1.3*height*height)*uLamps.zw;
    float tail = max(tails.x,tails.y);
    vec2 reverse = exp(-.45*u*u - .43*t - height*height)*uLamps.zw;
    float backup = max(reverse.x,reverse.y)*(1.-smoothstep(4.,8.,t));
    light = vec3(1., .012, .02) * uBeam.y * tail + vec3(.95,.98,1.) * uBeam.z * backup * .63;
  }
  return light * (vec3(.078) + .82 * color) * smoothstep(-.08,.22,t);
}`;
