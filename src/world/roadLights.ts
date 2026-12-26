// 把玩家的近光、制动灯和倒车灯投到路面与墙上。无需为每盏车灯再渲染一次场景。
import { Vector4 } from 'three';
import type { Player } from '../actors/player';
import { CAR_SIZE } from './vehicleSize';

export const roadLights = {
  uCar: { value: new Vector4(0, 0, 0, 0) },      // 车身中心、半长
  uAxes: { value: new Vector4() },               // 前向、纵坡、横坡
  uBeam: { value: new Vector4() },               // 前灯、尾灯、倒车、灯间半距
};

export function aimLights(p: Player | null, night = 0, wet = 0) {
  const car = roadLights.uCar.value;
  car.w = 0;
  if (!p?.ride?.mesh) return;
  const { pos, yaw, pitch, bank, mesh } = p.ride;
  const dark = Math.max(night, .48 * wet), beam = dark * (p.driving ? 1 : .56);
  const red = (dark * .14 + (mesh.braking ? .74 : 0)) * (p.driving ? 1 : .42);
  const reverse = p.speed < -.1 ? 1 : 0;
  if (beam + red + reverse < .01) return;
  car.set(pos.x, pos.y, pos.z, p.driving ? CAR_SIZE[p.ride.type][0] : .9);
  roadLights.uAxes.value.set(Math.sin(yaw), Math.cos(yaw), Math.tan(-pitch), Math.tan(bank));
  roadLights.uBeam.value.set(beam, red, reverse, p.driving ? .69 : 0);
}

export const LIGHT_GLSL = /* glsl */ `
uniform vec4 uCar, uAxes, uBeam;
vec3 roadLight(vec3 wp, vec3 color) {
  if (uCar.w < .1) return vec3(0.);
  vec3 q = wp - uCar.xyz;
  if (dot(q,q) > 43.*43.) return vec3(0.);
  float z = dot(q.xz, uAxes.xy), x = dot(q.xz, vec2(uAxes.y, -uAxes.x));
  float height = q.y - dot(vec2(z,x), uAxes.zw);
  float t = abs(z) - uCar.w;
  if (t < -.08 || abs(height) > 3.5) return vec3(0.);
  float side = abs(x) - uBeam.w;
  vec3 light = vec3(0.);
  if (z > 0. && uBeam.x > .001) {
    // 截止线随车身坡度起伏，中心束窄，左右有较宽的散射区。
    float cut = 1. - smoothstep(.58 - t * .014, 1.25 + t * .023, height);
    float high = smoothstep(-.48 - .08*t, .12, height);
    float width = .44 + .19*t;
    float u = side / width;
    float cone = exp(-u*u) + .38 * exp(-.21*u*u);
    float fall = smoothstep(.05, 3.1, t) * (1. - smoothstep(17., 39., t)) / (1. + .011*t*t);
    light = vec3(.91, .96, 1.) * uBeam.x * cut * high * cone * fall * 1.55;
  } else if (z < 0. && t < 8.) {
    float u = side / (.38 + .24*t);
    float tail = exp(-u*u - .84*t - 1.3*height*height);
    float backup = exp(-.45*u*u - .43*t - height*height) * (1. - smoothstep(4.,8.,t));
    light = vec3(1., .012, .02) * uBeam.y * tail + vec3(.95,.98,1.) * uBeam.z * backup * .63;
  }
  return light * (vec3(.078) + .82 * color) * smoothstep(-.08,.22,t);
}`;
