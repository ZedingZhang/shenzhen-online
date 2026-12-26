import * as THREE from 'three';
import type { City } from './city';

const SIZE = 128, STEP = .5, SPAN = SIZE * STEP;
const SCALE = 4, DEPTH = 255 / SCALE;
/** 檐下保留少量湿气。抓地力、溅水和地面反光共用这个比例。 */
export const SHELTER_WET = .09;

/** 相机附近 64 米的遮雨高度。两通道分别存相对高度和覆盖率。
 * 线性采样时按覆盖率还原棚面高度，檐口只有半米宽的过渡，不会出现沿边的斜墙。 */
export class RainCover {
  private readonly pixels = new Uint8Array(SIZE * SIZE * 2);
  private readonly texture = new THREE.DataTexture(this.pixels, SIZE, SIZE, THREE.RGFormat);
  private readonly patch = new THREE.Vector4(Infinity,Infinity,0,0);
  readonly uniforms = { uRainCover: { value: this.texture }, uRainPatch: { value: this.patch } };

  constructor() {
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
  }

  update(city: City, eye: {x: number; y: number; z: number}) {
    const patch = this.patch;
    // 雨丝最远 18 米，地面在 23 米前淡出遮挡。预留 8 米让相机移动，无需逐帧上传。
    if (Math.abs(eye.x-patch.x-SPAN/2) < 8 && Math.abs(eye.z-patch.y-SPAN/2) < 8 &&
        Math.abs(eye.y-patch.z-24) < 6) return;
    const x0 = Math.round(eye.x)-SPAN/2, z0 = Math.round(eye.z)-SPAN/2, y0 = Math.round(eye.y)-24;
    const data = this.pixels;
    let used = false;
    data.fill(0);
    city.rainSurfaces(x0,z0,x0+SPAN,z0+SPAN, ([a,b,c,d],height) => {
      const left = Math.max(0,Math.floor((a-x0)/STEP)), top = Math.max(0,Math.floor((b-z0)/STEP));
      const right = Math.min(SIZE,Math.ceil((c-x0)/STEP)), end = Math.min(SIZE,Math.ceil((d-z0)/STEP));
      for (let j=top; j<end; j++) for (let i=left; i<right; i++) {
        const y = height(x0+(i+.5)*STEP,z0+(j+.5)*STEP);
        if (y === null || y < y0) continue;
        const k = (j*SIZE+i)*2;
        data[k] = Math.min(255,Math.max(data[k],Math.round((y-y0)*SCALE)));
        data[k+1] = 255;
        used = true;
      }
    });
    patch.set(x0,z0,y0,used ? 1/SPAN : 0);
    if (used) this.texture.needsUpdate = true;
  }
}

export const RAIN_COVER = /* glsl */ `
  uniform highp sampler2D uRainCover;
  uniform vec4 uRainPatch;
  float rainCover(vec3 p) {
    if (uRainPatch.w == 0.) return 0.;
    vec2 uv = (p.xz - uRainPatch.xy) * uRainPatch.w;
    vec2 h = textureLod(uRainCover, uv, 0.).rg;
    return h.g * step((p.y - uRainPatch.z + .26) * h.g, h.r * ${DEPTH});
  }
`;
