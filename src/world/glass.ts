// 从车旁的真实建筑轮廓中提取一圈墙面。玻璃像素只查两次表，不用六台反射相机。
import * as THREE from 'three';
import type { City } from './city';
import { driverSeat } from '../actors/driving';
import type { AutoType } from './vehicleSize';

// 实例批次用玻璃标记的小数位传递驾驶座高度，头枕和司机轮廓跟随不同车型。
export const cabinLift=(type:AutoType)=>.1+driverSeat(type).y-driverSeat('sedan').y;

const N = 512, radius = 240, angle = 2 * Math.PI / N;
const dx = Float32Array.from({ length: N }, (_, i) => Math.sin((i + .5) * angle));
const dz = Float32Array.from({ length: N }, (_, i) => Math.cos((i + .5) * angle));

export class GlassView {
  // 每个方位保留两个平面，分别是最近的墙和仰角最高的天际线。
  private data = new Float32Array(N * 2 * 4);
  readonly walls = new THREE.DataTexture(this.data, N, 2, THREE.RGBAFormat, THREE.FloatType);
  readonly horizon = new THREE.Color();
  readonly zenith = new THREE.Color();
  private nearest = new Float32Array(N);
  private highest = new Float32Array(N);
  private last = new THREE.Vector3(Infinity, 0, 0);

  constructor(private spacing = 1.4) {}

  update(city: City, p: THREE.Vector3, eye: THREE.Vector3, horizon: THREE.Color, top: THREE.Color) {
    if (eye.distanceToSquared(p) > 38**2) return;
    this.horizon.copy(horizon);
    this.zenith.copy(top);
    if (p.distanceToSquared(this.last) < this.spacing**2) return;
    this.last.copy(p);
    this.data.fill(0);
    this.nearest.fill(radius);
    this.highest.fill(0);
    for (const b of city.buildingsIn(p.x-radius,p.z-radius,p.x+radius,p.z+radius)) {
      // 架空雨棚不应在车窗里变成堵住整条街的实墙。
      if (b.canopy) continue;
      const y = b.base + b.h;
      if (y < p.y + 3 || b.h < 3) continue;
      for (const r of b.rings) {
        for (let i = 0, j = r.length-2; i < r.length; j = i, i += 2) {
          const ax = r[j]-p.x, az = r[j+1]-p.z, bx = r[i]-p.x, bz = r[i+1]-p.z;
          const len = Math.hypot(bx-ax,bz-az);
          if (len < .4) continue;
          const nx = (bz-az)/len, nz = (ax-bx)/len, plane = nx*ax+nz*az;
          if (Math.abs(plane) < .3 || Math.abs(plane) > radius) continue;
          let a = Math.atan2(ax,az)/angle, end = Math.atan2(bx,bz)/angle;
          if (end < a - N/2) end += N;
          if (a < end - N/2) a += N;
          const limit = Math.max(a,end) - .5;
          for (let k = Math.ceil(Math.min(a,end)-.5); k < limit; k++) {
            const key = (k + N) % N;
            const distance = plane / (nx*dx[key] + nz*dz[key]);
            if (distance < 1 || distance > radius || !Number.isFinite(distance)) continue;
            const slope = (y-p.y-1.2) / distance;
            const w = plane + p.x*nx + p.z*nz;
            if (distance < this.nearest[key]) {
              this.nearest[key] = distance;
              this.store(key, nx,nz,w,y);
            }
            if (slope > this.highest[key]) {
              this.highest[key] = slope;
              this.store(key+N, nx,nz,w,y);
            }
          }
        }
      }
    }
    this.walls.needsUpdate = true;
  }
  private store(i: number, x: number, z: number, plane: number, top: number) {
    this.data[i*4] = x; this.data[i*4+1] = z;
    this.data[i*4+2] = plane; this.data[i*4+3] = top;
  }
}

// 车流和路边车共用镜头附近的楼宇轮廓，按街区内的移动距离分摊查询。
export const fleetGlass = new GlassView(5);

export const GLASS = /* glsl */ `
#if defined(LOCAL_GLASS) || defined(FLEET) || defined(BODY_PAINT)
uniform sampler2D uWalls;
uniform vec3 uHorizon, uZenith;
vec3 streetGlass(vec3 d, vec3 p) {
  vec3 env = mix(uHorizon, uZenith, smoothstep(.02,.92,d.y));
  env = env * .72 + vec3(.023,.034,.045) * uNight;
  if (d.y < -.075 || d.y > .998) return env * (d.y < 0. ? .18 : 1.);
  float u = fract(atan(d.x, d.z) * .15915494);
  for (int k = 0; k < 2; k++) {
    vec4 wall = textureLod(uWalls, vec2(u, .25 + float(k)*.5), 0.);
    float den = dot(d.xz,wall.xy);
    if (abs(den) < .0001) continue;
    float t = (wall.z - dot(p.xz,wall.xy))/den;
    vec3 q = p + t*d;
    if (t < .5 || t > 400. || q.y > wall.w) continue;
    vec2 uv = vec2(dot(q.xz,vec2(wall.y,-wall.x)), wall.w-q.y)/vec2(2.4,3.3);
    vec2 w = abs(fract(uv)-.5);
    float windowPane = 1. - smoothstep(.23,.44,max(w.x,w.y));
    vec3 tint = vec3(.16,.21,.29) * (.38 + .28 * abs(wall.x));
    float lit = fract(sin(dot(floor(uv),vec2(11.1,31.7))) * 235.65);
    vec3 light = mix(vec3(.92,.69,.42),vec3(.52,.77,.94),lit);
    float pattern = windowPane * smoothstep(.57,.82,lit);
    // 远处窗格逐渐混成一片，减轻行车时的闪烁。
    float warm = mix(pattern, .12, smoothstep(45.,154.,t));
    tint *= (1.-uNight*.89) * (.72+.28*windowPane);
    tint += light * (.87*warm+.014) * uNight;
    return mix(tint,env,.08+smoothstep(100.,320.,t)*.55);
  }
  return env;
}

// 漆面只取低强度的环境倒影，掠射角更明显。远处仍走原来的天空环境贴图。
#if defined(FLEET) || defined(BODY_PAINT)
vec3 coatReflection(vec3 view, vec3 n) {
  float range = 1.-smoothstep(12.,29.,length(view));
  if (range <= .001) return vec3(0.);
  vec3 eye = normalize(view);
  vec3 d = inverseTransformDirection(reflect(-eye,n),viewMatrix);
  vec3 p = cameraPosition-(vec4(view,0.)*viewMatrix).xyz;
  float edge = pow(1.-clamp(dot(n,eye),0.,1.),3.);
  return streetGlass(d,p)*range*(.039+.116*edge);
}
#endif
#endif
#ifdef FLEET
  varying vec3 vWindowRay;
  // 在车窗内投影两排座椅。车流的玻璃保持不透明，不需要按车辆排序或另画一遍内饰。
  float cushion(vec3 p, vec3 d, vec3 radius) {
    vec3 o = p/radius, ray = d/radius;
    vec3 q = o + ray * clamp(-dot(o,ray)/dot(ray,ray),0.,3.);
    return 1.-smoothstep(.48,1.37,dot(q*q,q*q));
  }
  float seatShadow(vec3 p, vec3 d, float z) {
    // 选取视线在椅背深度处经过的那侧，分开头枕与带收肩的椅背。
    float t = clamp((z-p.z)*d.z/max(d.z*d.z,.0001),0.,2.7);
    float x = p.x+d.x*t < 0. ? -.395 : .395;
    float head = cushion(p-vec3(x,1.092,z),d,vec3(.139,.107,.058));
    float back = cushion(p-vec3(x,.734,z+.042),d,vec3(.23,.254,.096));
    return max(head,back);
  }
  vec3 cabinTint(vec3 p, float occupied) {
    vec3 d = normalize(vWindowRay);
    float seat = max(seatShadow(p,d,-.15),seatShadow(p,d,-1.097));
    if (occupied > .5) {
      float driver = cushion(p-vec3(.395,1.187,.054),d,vec3(.104,.144,.118));
      float shoulders = cushion(p-vec3(.395,.925,.075),d,vec3(.212,.164,.14));
      seat = max(seat,max(shoulders,driver));
    }
    float light = smoothstep(.858,1.,p.y+d.y*1.34)*(1.-smoothstep(1.19,1.48,p.y+d.y*1.55));
    return mix(vec3(.015,.021,.029),vec3(.074,.104,.127),light*(1.-.88*seat));
  }
#endif`;
