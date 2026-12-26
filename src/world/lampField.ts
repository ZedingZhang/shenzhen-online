import * as THREE from 'three';
import type { TileOut } from './tilegen';

const SIZE = 640; // 一格一米。四周留出至少 40 米，移动时不必每帧更新。
type StreetTile = { props: Pick<TileOut['props'], 'lamp'>; ox: number; oz: number };

/** 路灯光斑只作用于地面和标线。红通道累加照度，绿通道存灯杆底部的海拔，区分桥下和桥面。 */
export class LampField {
  private readonly pixels = new Uint8Array(SIZE * SIZE * 2);
  private readonly map = new THREE.DataTexture(this.pixels, SIZE, SIZE, THREE.RGFormat);
  private readonly center = new THREE.Vector2(Infinity, Infinity);
  private version = -1;
  readonly uniforms = { tLamps: { value:this.map }, uLampCenter: { value:this.center } };

  constructor() {
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
  }

  update(cam: THREE.Vector3, version: number, tiles: Iterable<StreetTile>) {
    const c = this.center;
    if (version === this.version && Math.max(Math.abs(cam.x-c.x), Math.abs(cam.z-c.y)) < 30) return;
    // 对齐整米，移动窗口后同一点仍落在相同的像素位置。
    c.set(Math.round(cam.x),Math.round(cam.z));
    this.version = version;
    this.pixels.fill(0);
    for (const { props,ox,oz } of tiles) {
      const a = props.lamp;
      for (let i=0; i<a.length; i+=5) {
        const x = a[i] + ox - c.x, z = a[i+2] + oz - c.y, tall = a[i+4] === 0;
        if (Math.abs(x) > SIZE/2+12 || Math.abs(z) > SIZE/2+12) continue;
        const u = x + SIZE/2 - .5, v = z + SIZE/2 - .5;
        if (tall) this.stamp(u + Math.sin(a[i+3])*2.3, v + Math.cos(a[i+3])*2.3, a[i+1], 9.5);
        else this.stamp(u, v, a[i+1], 4);
      }
    }
    this.map.needsUpdate = true;
  }

  private stamp(u: number, v: number, y: number, radius: number) {
    const h = THREE.MathUtils.clamp(Math.round((y + 8) * .5), 0, 255);
    const left = Math.max(0, Math.ceil(u-radius)), right = Math.min(SIZE-1, Math.floor(u+radius));
    const top = Math.max(0, Math.ceil(v-radius)), bottom = Math.min(SIZE-1, Math.floor(v+radius));
    for (let j=top; j<=bottom; j++) for (let i=left; i<=right; i++) {
      const d = Math.sqrt((u-i)**2+(v-j)**2)/radius;
      if (d >= 1) continue;
      const t = (j*SIZE + i)*2, value = Math.round(128 * (d < .25 ? 1-2.2*d : .6*(1-d)));
      if (value >= this.pixels[t]) this.pixels[t+1] = h;
      this.pixels[t] = Math.min(255, this.pixels[t]+value);
    }
  }
}

export const LAMP_GLSL = /* glsl */ `
uniform sampler2D tLamps;
uniform vec2 uLampCenter;
uniform float uNight;
vec3 lampLight(vec3 p) {
  if (uNight < .01) return vec3(0.);
  vec2 delta = p.xz - cameraPosition.xz;
  float d2 = dot(delta, delta);
  if (d2 > 280.*280.) return vec3(0.);
  vec2 uv = (p.xz - uLampCenter) / ${SIZE}. + .5;
  vec2 lamp = textureLod(tLamps, uv, 0.).rg;
  float level = 1. - smoothstep(1.4, 3.6, abs(p.y - (510.*lamp.g - 8.)));
  float falloff = 1. - smoothstep(225.*225., 280.*280., d2);
  return vec3(.51, .296, .132) * (uNight * lamp.r * level * falloff);
}`;
