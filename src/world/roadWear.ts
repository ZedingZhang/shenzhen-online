// 路面旧化层：轮迹、补丁、灌缝、井盖、雨水篦子和盲道。
// 只输出一个乘在画面上的系数，光照、阴影和湿路倒影都沿用下面的沥青，不用再算一遍。
import * as THREE from 'three';
import { env, NOISE } from './materials';

/** uv = 沿路里程、距中线米数；fa = 路宽、车道数、随机种子、类别（tilegen 的 WEAR） */
const FRAGMENT = /* glsl */ `
varying vec2 vR; varying vec3 vW; flat varying vec4 vI;
uniform float uWet;
${NOISE}
float box(vec2 p, vec2 half_, vec2 w) { vec2 d = smoothstep(half_ + w, half_ - w, abs(p)); return d.x * d.y; }
void main() {
  float s = vR.x, x = vR.y, w = vI.x, n = vI.y, seed = vI.z, kind = vI.w;
  float dist = length(vW - cameraPosition), fade = 1. - smoothstep(70., 170., dist);
  if (fade < .004) discard;
  vec2 aa = clamp(fwidth(vR) * .7, vec2(.004), vec2(1.5));
  float near = 1. - smoothstep(.12, .5, max(aa.x, aa.y));
  if (kind > 2.5) { // 盲道：黄色条砖，每块 30 厘米，四条导向棱
    float rib = smoothstep(.2, .32, abs(fract(x / .075) - .5)), joint = 1. - box(vec2(fract(s / .3) - .5, 0.), vec2(.475, 1.), vec2(aa.x / .3, .1));
    vec3 c = vec3(1.42, 1.1, .46) * (.84 + .26 * vn(vec2(s * 1.7, x * 3.) + seed)) * (1. - .22 * rib * near) * (1. - .3 * joint * near);
    gl_FragColor = vec4(mix(vec3(1.), c, fade), 1.);
    return;
  }
  float lw = (w - .8) / n, c = (x + w * .5 - .4) / lw, lane = clamp(floor(c), 0., n - 1.), u = (c - lane - .5) * lw, edge = w * .5 - abs(x);
  float slow = vn(vec2(s * .045, lane * 5.3 + seed * 91.)), m = 1.;
  // 车轮反复碾过的两条带发暗，车道中间留着滴落的油渍
  float track = exp(-pow((abs(u) - .82) / .3, 2.)), oil = exp(-pow(u / .24, 2.));
  m *= 1. - track * (.07 + .16 * slow) - oil * (.03 + .12 * slow * vn(vec2(s * .5, seed * 7.)));
  m *= .95 + .1 * vn(vec2(s * .22, x * 5.5 + seed * 13.));
  // 路边积灰，紧贴路缘有一道潮痕
  if (kind != 1.) m *= 1. + .16 * smoothstep(1., .25, edge) * vn(vec2(s * .4, seed * 31.)) - .34 * smoothstep(.16, .02, edge);
  // 挖补过的沥青颜色更深，四周有切缝
  float cell = floor(s / 11.), h = h12(vec2(cell + seed * 577., lane + 3.));
  if (h < (kind == 2. ? .2 : kind == 1. ? .05 : .13)) {
    float r = h12(vec2(cell, seed * 311. + lane)), len = 1.3 + 3.4 * r, half_ = min(lw * .5, .55 + 1.1 * fract(r * 7.3));
    vec2 p = vec2(s - (cell + .5) * 11., u - (fract(r * 13.) - .5) * (lw - 2. * half_));
    float in_ = box(p, vec2(len, half_), aa), core = box(p, vec2(len - .05, half_ - .05), aa);
    m *= mix(1., (fract(r * 29.) < .75 ? .74 : 1.17) * (.95 + .1 * vn(vec2(s, x) * 3.)), in_) * (1. - .4 * (in_ - core));
  }
  // 沿车道开挖的管沟，回填后是一条长条
  if (kind != 1. && h12(vec2(floor(s / 70.), seed * 733.)) < .22) {
    float at = (h12(vec2(floor(s / 70.), seed * 97.)) - .5) * (w - 3.), t = abs(x - at), tr = smoothstep(.45 + aa.y, .45 - aa.y, t);
    m *= mix(1., .82, tr) * (1. - .16 * smoothstep(.04 + aa.y, .01, abs(t - .45)) * near);
  }
  if (kind == 1.) { // 桥面伸缩缝
    float q = abs(fract(s / 48. + .25) - .5) * 48.;
    m *= mix(1., .42, smoothstep(.13 + aa.x, .11, q) * min(1., .13 / aa.x));
    m *= mix(1., 1.3, smoothstep(.34 + aa.x, .3, q) * (1. - smoothstep(.13, .15, q)) * near);
  }
  if (near > .01) {
    // 灌过沥青的裂缝：横缝贯穿路面，网裂只成片出现
    float k = floor(s / 17.), o = (h12(vec2(k, seed * 419.)) - .5) * 11., wob = (vn(vec2(x * .8, k + seed * 50.)) - .5) * 1.1;
    if (h12(vec2(k, seed * 53.)) < (kind == 1. ? .15 : .5)) m *= 1. - .42 * near * smoothstep(.035 + aa.x, .012, abs(s - (k + .5) * 17. - o - wob));
    float worn = smoothstep(.64, .8, vn(vec2(s, x) * .13 + seed * 60.));
    if (worn > 0.) {
      // 龟裂：裂纹把路面分成巴掌大的多边形，取两个最近格点的距离差
      vec2 q = vec2(s, x) * 3.1 + .5 * vec2(vn(vec2(s, x) * 2.), vn(vec2(x, s) * 2. + 7.)), i = floor(q), f = q - i;
      float d1 = 9., d2 = 9.;
      for (int a = -1; a < 2; a++) for (int b = -1; b < 2; b++) {
        vec2 g = vec2(a, b), o = vec2(h12(i + g), h12(i + g + 47.)), r = g + o - f; float d = dot(r, r);
        if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d);
      }
      float e = sqrt(d2) - sqrt(d1), fine = 1. - smoothstep(.015, .06, max(aa.x, aa.y));
      m *= 1. - worn * (.07 + .2 * fine * smoothstep(.09, .02, e));
    }
  }
  vec3 tint = vec3(m);
  if (kind != 1.) {
    // 井盖偏在车道一侧，外圈是新补的混凝土
    float g = floor(s / 26.), a = h12(vec2(g + seed * 211., lane + 17.));
    if (a < (n > 2.5 ? .3 : .52)) {
      vec2 p = vec2(s - (g + .5) * 26. - (fract(a * 37.) - .5) * 14., u - (fract(a * 91.) - .5) * 1.3);
      float d = length(p), e = max(aa.x, aa.y), disc = smoothstep(.36 + e, .36 - e, d), ring = smoothstep(.52 + e, .52 - e, d) * (1. - disc);
      vec2 grid = abs(fract(p * 9.) - .5);
      float cast_ = (fract(a * 53.) < .3 ? 2.1 : .82) * (1. - .28 * near * smoothstep(.3, .42, max(grid.x, grid.y)));
      tint = mix(tint, vec3(1.42, 1.4, 1.34), ring * .8);
      tint = mix(tint, vec3(1., .97, .93) * cast_, disc);
      tint *= 1. - .62 * near * smoothstep(.026 + e, .008, abs(d - .36));
    }
    // 贴着路缘的雨水篦子
    vec2 p = vec2(abs(fract(s / 27. + seed) - .5) * 27., edge - .3);
    float grate = box(p, vec2(.38, .2), aa);
    if (grate > 0. && w > 5.) tint = mix(tint, vec3(mix(.55, mix(1.15, .16, smoothstep(.2, .3, abs(fract(p.x / .085) - .5))), near)), grate);
  }
  gl_FragColor = vec4(mix(vec3(1.), tint, fade * (1. - .45 * uWet)), 1.);
}`;

export function wearMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uWet: env.uWet },
    vertexShader: /* glsl */ `
      attribute vec2 guv; attribute vec4 fa;
      varying vec2 vR; varying vec3 vW; flat varying vec4 vI;
      void main() {
        vR = guv; vI = fa;
        vec4 p = modelMatrix * vec4(position, 1.);
        vW = p.xyz;
        gl_Position = projectionMatrix * viewMatrix * p;
      }`,
    fragmentShader: FRAGMENT,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -10,
    // 颜色相乘。目标的透明度保存着湿路标记，原样保留。
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}
