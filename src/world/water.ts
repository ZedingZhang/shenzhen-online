// 海、湖共用一次平面反射，远处和看不见的水域退回天空与法线扰动。
import * as THREE from 'three';
import * as T from '../engine/textures';

export const WATER_Y = 0;
export class Water {
  mesh: THREE.Mesh; reflect = true; readonly mat: THREE.ShaderMaterial; readonly inland: THREE.ShaderMaterial;
  private rt: THREE.WebGLRenderTarget; private cam = new THREE.PerspectiveCamera(); private texM = new THREE.Matrix4();
  private target = new THREE.Vector3();
  private clip = new THREE.Plane();
  private cp = new THREE.Vector4();
  private q = new THREE.Vector4();

  private reflectedAt = -Infinity;
  private lastY = Infinity;
  private lastEye = new THREE.Vector3();
  private lastView = new THREE.Quaternion();
  private lastFov = 0;

  /** shore：离岸远近图，box：它覆盖的 [x0, z0, 宽, 高] */
  constructor(shore: THREE.Texture, box: [number, number, number, number]) {
    this.rt = new THREE.WebGLRenderTarget(640, 360, { type: THREE.HalfFloatType, samples: 0 });
    this.mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { tRef: { value: null }, tNor: { value: null }, uTexM: { value: this.texM }, uTime: { value: 0 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uDeep: { value: new THREE.Color(0x16302b) }, uShallow: { value: new THREE.Color(0x6b7350) }, tShore: { value: null }, uBox: { value: new THREE.Vector4() }, uSky: { value: new THREE.Color() }, uTop: { value: new THREE.Color() }, uRef: { value: 0 }, uPlane: { value: 0 }, uRain: { value: 0 } }]),
      fog: true,
      vertexShader: /* glsl */ `uniform mat4 uTexM; varying vec4 vR; varying vec3 vW;
        #include <common>
        #include <fog_pars_vertex>
        void main(){ vec4 w = modelMatrix * vec4(position,1.); vW = w.xyz; vR = uTexM * w; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `uniform sampler2D tRef, tNor, tShore; uniform vec4 uBox; uniform float uTime, uRef, uPlane, uRain; uniform vec3 uSun, uSunCol, uDeep, uShallow, uSky, uTop; varying vec4 vR; varying vec3 vW;
        #include <common>
        #include <fog_pars_fragment>
        float h1(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        vec2 drops(vec2 p){ vec2 o = vec2(0.); for(int k=0;k<2;k++){ vec2 c = floor(p), f = fract(p) - .5; float t = fract(uTime * .9 + h1(c + float(k)*7.)); vec2 d = f - (vec2(h1(c*1.3), h1(c*2.7)) - .5) * .5; float r = length(d); float w = sin((r - t * .5) * 42.) * (1. - smoothstep(0., .06, abs(r - t*.5))) * (1. - t); o += normalize(d + 1e-4) * w; p = p * 1.31 + 3.7; } return o; }
        void main(){
          vec3 V = normalize(cameraPosition - vW); float dist = length(cameraPosition - vW);
          vec3 n1 = texture2D(tNor, vW.xz * .055 + vec2(uTime*.010, uTime*.006)).xyz * 2. - 1., n2 = texture2D(tNor, vW.xz * .16 - vec2(uTime*.018, -uTime*.012)).xyz * 2. - 1., n3 = texture2D(tNor, vW.xz * .011 + uTime*.002).xyz*2.-1.;
          vec3 n4 = texture2D(tNor, vW.xz * .43 + vec2(-uTime*.035, uTime*.028)).xyz * 2. - 1.; float gust = smoothstep(-.35, .45, n3.x + n3.y), near = 1. - smoothstep(6., 60., dist); // 阵风吹过的水面更皱
          vec2 dn = (n1.xy * .55 + n2.xy * .5 + n4.xy * .42 * near) * mix(.45, 1.35, gust) + n3.xy * .3;
          if (uRain > .02 && dist < 40.) dn += drops(vW.xz * 1.6) * uRain * (1. - smoothstep(5., 40., dist));
          float factor = uRef * (1. - smoothstep(.32, 1.25, abs(uPlane - vW.y)));
          vec3 N = normalize(vec3(dn.x, mix(3.4, 5.88, factor), dn.y));
          float F = .02 + .98 * pow(1. - clamp(dot(N, V), 0., 1.), 5.);
          float shore = textureLod(tShore, (vW.xz - uBox.xy) / uBox.zw, 2.35).r; // 用低级别 mip 平滑约 24 米的岸线
          vec3 ref = mix(uSky, uTop, smoothstep(.05, .75, reflect(-V, N).y)) * 1.16;
          if (factor > .01 && vR.w > .01) {
            vec2 uv = vR.xy / vR.w + dn * vec2(.017, .036);
            vec2 edge = min(uv, 1. - uv);
            factor *= smoothstep(0., .055, min(edge.x, edge.y));
            vec2 su = vec2(.0012, .0045) * (1. + gust);
            vec3 mirror = .5 * textureLod(tRef,uv,0.).rgb +
              .25 * (textureLod(tRef,uv+su,0.).rgb + textureLod(tRef,uv-su,0.).rgb);
            ref = mix(ref, mirror, factor);
          }
          F = max(F, mix(.16, .085, factor));
          float light = dot(uSunCol, vec3(.3333)) * .30 * max(uSun.y, 0.) + dot(uSky, vec3(.3333)) * .55 + .003, ca = pow(max(0.,1. - abs(n1.x + n2.y)), 6.) * shore;
          vec3 body = mix(uDeep, uShallow, clamp(shore * .85 + .12 * n3.x, 0., 1.)) * light * (1. + ca * .8 * uSun.y) * mix(vec3(1.), normalize(uSunCol + .01) * 1.732, .35);
          vec3 H = normalize(V + uSun), G = normalize(vec3(dn.x*.20,1.,dn.y*.20)); float ndh = max(dot(G, H), 0.), sp = pow(ndh, 900.) * 5. + pow(ndh, 90.) * .10;
          vec3 col = mix(body, ref * mix(vec3(1.), vec3(.86,.93,.90), 1. - F), clamp(F * 1.05 + .035, 0., 1.)) + uSunCol * sp * smoothstep(0., .06, uSun.y);
          col = mix(col, vec3(light * .55), smoothstep(.93, 1., shore + n2.x * .10) * .28); // 岸边一线细沫
          gl_FragColor = vec4(col, 1.);
          #include <fog_fragment>
        }`,
    });
    const u = this.mat.uniforms; u.tShore.value = shore; (u.uBox.value as THREE.Vector4).set(...box); u.tNor.value = T.waterNormals(); u.uTexM.value = this.texM;
    this.inland = this.mat.clone();
    u.tRef.value = this.rt.texture;
    const v = this.inland.uniforms;
    for (const k of ['uTime','uSun','uSunCol','uSky','uTop','uRain','uPlane','uTexM','tShore','tNor','tRef','fogColor','fogDensity']) v[k] = u[k];
    const g = new THREE.PlaneGeometry(80000, 80000, 60, 60).rotateX(-Math.PI / 2); this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 10;
  }
  releaseGraphics() {
    this.rt.dispose();
    this.reflectedAt = -Infinity;
  }
  setSize(w: number, h: number) {
    // 水纹已经对镜像做了三点滤波，没必要以窗口分辨率渲染。
    const scale = Math.min(.4, 640 / Math.max(w, h));
    this.reflectedAt = -Infinity;
    this.rt.setSize(Math.max(64, Math.round(w * scale)), Math.max(64, Math.round(h * scale)));
  }

  /** 渲染倒影。水面在视野内才做 */
  update(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number, plane: number | null) {
    const u = this.mat.uniforms, v = this.cam;
    u.uTime.value = time;
    u.uRef.value = this.inland.uniforms.uRef.value = 0;
    if (!this.reflect || plane === null || camera.position.y > 260) return;
    const h = camera.position.y - plane;
    if (h < .1) return;
    // 复用上次的投影矩阵。观察点明显变化时立即刷新，静止时只需更新天空和灯光。
    const moved = camera.position.distanceToSquared(this.lastEye), angle = 1 - Math.abs(camera.quaternion.dot(this.lastView));
    const interval = moved < .01 && angle < 2e-6 ? .16 : .047;
    u.uRef.value = plane === WATER_Y ? 1 : 0;
    this.inland.uniforms.uRef.value = 1;
    if (this.lastY === plane && time >= this.reflectedAt && time - this.reflectedAt < interval &&
        this.lastFov === camera.fov && moved < 2.25 && angle < .0003) return;
    this.lastEye.copy(camera.position);
    this.lastView.copy(camera.quaternion);
    this.lastFov = camera.fov;
    this.lastY = u.uPlane.value = plane;
    this.reflectedAt = time;
    v.copy(camera, false); v.far = 9000; v.layers.set(1);
    // 关于水平面镜像：位置取反，视线与上方向的 y 分量取反
    camera.getWorldDirection(this.target);
    this.target.y *= -1;
    v.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    v.up.y *= -1;
    v.position.set(camera.position.x, plane - h, camera.position.z);
    v.lookAt(this.target.add(v.position));
    v.updateMatrixWorld();
    v.updateProjectionMatrix();
    // 镜像投影只翻转屏幕横坐标。裁掉最高地平线以上的像素，留出水纹扰动、倾斜和滤波边距。
    const m = camera.matrixWorld.elements, e = v.projectionMatrix.elements;
    const horizon = !camera.view?.enabled && m[5] > .001 ? .5 + (m[9] + Math.abs(m[1]) / e[0]) * e[5] / (2 * m[5]) : 1;
    const rows = Math.ceil(this.rt.height * THREE.MathUtils.clamp(horizon + .12, .12, 1));
    this.rt.scissorTest = rows < this.rt.height;
    this.rt.scissor.set(0, 0, this.rt.width, rows);
    this.texM.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
    // 斜裁剪近平面，水下部分不进入倒影
    const pl = this.clip.setComponents(0, 1, 0, -(plane + .02)).applyMatrix4(v.matrixWorldInverse);
    const cp = this.cp.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant), q = this.q;
    q.x = (Math.sign(cp.x) + e[8]) / e[0]; q.y = (Math.sign(cp.y) + e[9]) / e[5]; q.z = -1; q.w = (1 + e[10]) / e[14]; cp.multiplyScalar(2 / cp.dot(q));
    e[2] = cp.x; e[6] = cp.y; e[10] = cp.z + 1; e[14] = cp.w;
    // 只有第 1 层进入镜像。水面、雨滴、草丛等留在主镜头，不会采样当前渲染目标。
    const sh = r.shadowMap.autoUpdate, old = r.getRenderTarget(); r.shadowMap.autoUpdate = false;
    try {
      r.setRenderTarget(this.rt);
      r.render(scene, v);
    } finally {
      r.setRenderTarget(old);
      r.shadowMap.autoUpdate = sh;
    }
  }
}
