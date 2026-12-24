// 水面：海面用平面反射 + 菲涅尔 + 法线扰动 + 太阳高光；内陆河湖共用同一着色器，但倒影取天空色。
import * as THREE from 'three';
import * as T from '../engine/textures';

export const WATER_Y = 0;
export class Water {
  mesh: THREE.Mesh; reflect = true; readonly mat: THREE.ShaderMaterial; /** 河湖材质：没有平面反射 */ readonly inland: THREE.ShaderMaterial;
  private rt: THREE.WebGLRenderTarget; private cam = new THREE.PerspectiveCamera(); private texM = new THREE.Matrix4(); hide: THREE.Object3D[] = [];

  /** shore：离岸远近图，box：它覆盖的 [x0, z0, 宽, 高] */
  constructor(shore: THREE.Texture, box: [number, number, number, number]) {
    this.rt = new THREE.WebGLRenderTarget(960, 540, { type: THREE.HalfFloatType, samples: 0 });
    this.mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { tRef: { value: null }, tNor: { value: null }, uTexM: { value: this.texM }, uTime: { value: 0 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uDeep: { value: new THREE.Color(0x16302b) }, uShallow: { value: new THREE.Color(0x6b7350) }, tShore: { value: null }, uBox: { value: new THREE.Vector4() }, uSky: { value: new THREE.Color() }, uTop: { value: new THREE.Color() }, uRef: { value: 1 }, uRain: { value: 0 } }]),
      fog: true,
      vertexShader: /* glsl */ `uniform mat4 uTexM; varying vec4 vR; varying vec3 vW;
        #include <common>
        #include <fog_pars_vertex>
        void main(){ vec4 w = modelMatrix * vec4(position,1.); vW = w.xyz; vR = uTexM * w; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `uniform sampler2D tRef, tNor, tShore; uniform vec4 uBox; uniform float uTime, uRef, uRain; uniform vec3 uSun, uSunCol, uDeep, uShallow, uSky, uTop; varying vec4 vR; varying vec3 vW;
        #include <common>
        #include <fog_pars_fragment>
        float h1(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        vec2 drops(vec2 p){ vec2 o = vec2(0.); for(int k=0;k<2;k++){ vec2 c = floor(p), f = fract(p) - .5; float t = fract(uTime * .9 + h1(c + float(k)*7.)); vec2 d = f - (vec2(h1(c*1.3), h1(c*2.7)) - .5) * .5; float r = length(d); float w = sin((r - t * .5) * 42.) * smoothstep(.06, 0., abs(r - t*.5)) * (1. - t); o += normalize(d + 1e-4) * w; p = p * 1.31 + 3.7; } return o; }
        void main(){
          vec3 V = normalize(cameraPosition - vW); float dist = length(cameraPosition - vW);
          vec3 n1 = texture2D(tNor, vW.xz * .055 + vec2(uTime*.010, uTime*.006)).xyz * 2. - 1., n2 = texture2D(tNor, vW.xz * .16 - vec2(uTime*.018, -uTime*.012)).xyz * 2. - 1., n3 = texture2D(tNor, vW.xz * .011 + uTime*.002).xyz*2.-1.;
          vec3 n4 = texture2D(tNor, vW.xz * .43 + vec2(-uTime*.035, uTime*.028)).xyz * 2. - 1.; float gust = smoothstep(-.35, .45, n3.x + n3.y), near = smoothstep(60., 6., dist); // 阵风吹过的水面更皱
          vec2 dn = (n1.xy * .55 + n2.xy * .5 + n4.xy * .42 * near) * mix(.45, 1.35, gust) + n3.xy * .3 + drops(vW.xz * 1.6) * uRain * smoothstep(40., 5., dist);
          vec3 N = normalize(vec3(dn.x, mix(3.4, 5.88, uRef), dn.y)); // 没有倒影时靠更明显的波纹撑住水感
          float F = .02 + .98 * pow(1. - max(dot(N, V), 0.), 5.), shore = texture2D(tShore, (vW.xz - uBox.xy) / uBox.zw).r;
          vec2 uv = vR.xy / vR.w + dn * vec2(.018, .040); // 倒影沿视线方向拉得更长
          vec2 su = vec2(.0012, .0045) * (1. + gust); vec3 ref = mix(mix(uSky, uTop, smoothstep(.05, .75, reflect(-V, N).y)) * 1.25, (texture2D(tRef, clamp(uv, .002, .998)).rgb * 2. + texture2D(tRef, clamp(uv + su, .002, .998)).rgb + texture2D(tRef, clamp(uv - su, .002, .998)).rgb) * .25, uRef);
          F = mix(max(F, .16), F, uRef); float light = dot(uSunCol, vec3(.3333)) * .30 * max(uSun.y, 0.) + dot(uSky, vec3(.3333)) * .55 + .003, ca = pow(1. - abs(n1.x + n2.y), 6.) * shore;
          vec3 body = mix(uDeep, uShallow, clamp(shore * .85 + .12 * n3.x, 0., 1.)) * light * (1. + ca * .8 * uSun.y) * mix(vec3(1.), normalize(uSunCol + .01) * 1.732, .35);
          vec3 H = normalize(V + uSun), G = normalize(vec3(dn.x*.20,1.,dn.y*.20)); float ndh = max(dot(G, H), 0.), sp = pow(ndh, 900.) * 5. + pow(ndh, 90.) * .10;
          vec3 col = mix(body, ref * mix(vec3(1.), vec3(.86,.93,.90), 1. - F), clamp(F * 1.05 + .035, 0., 1.)) + uSunCol * sp * smoothstep(0., .06, uSun.y);
          col = mix(col, vec3(light * .55), smoothstep(.93, 1., shore + n2.x * .10) * .28); // 岸边一线细沫
          gl_FragColor = vec4(col, 1.);
          #include <fog_fragment>
        }`,
    });
    const u = this.mat.uniforms; u.tRef.value = this.rt.texture; u.tShore.value = shore; (u.uBox.value as THREE.Vector4).set(...box); u.tNor.value = T.waterNormals(); u.uTexM.value = this.texM;
    this.inland = this.mat.clone(); const v = this.inland.uniforms; v.tRef.value = this.rt.texture; v.tShore.value = shore; v.tNor.value = u.tNor.value; for (const k of ['uTime', 'uSun', 'uSunCol', 'uSky', 'uTop', 'uRain', 'fogColor', 'fogDensity']) v[k] = u[k]; v.uRef = { value: 0 };
    const g = new THREE.PlaneGeometry(80000, 80000, 60, 60).rotateX(-Math.PI / 2); this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = -50;
  }
  setSize(w: number, h: number) { this.rt.setSize(Math.max(64, w >> 1), Math.max(64, h >> 1)); }

  /** 渲染倒影。水面在视野内才做 */
  update(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number, nearSea: boolean) {
    this.mat.uniforms.uTime.value = time;
    const on = this.reflect && nearSea && camera.position.y < 260; this.mat.uniforms.uRef.value = on ? 1 : 0; if (!on) return;
    const v = this.cam, h = camera.position.y - WATER_Y; if (h < 0.1) return;
    v.copy(camera, false); v.far = 9000; v.layers.set(1);
    // 关于水平面镜像：位置取反，视线与上方向的 y 分量取反
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir); dir.y *= -1; const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion); up.y *= -1;
    v.position.set(camera.position.x, WATER_Y - h, camera.position.z); v.up.copy(up); v.lookAt(v.position.clone().add(dir)); v.updateMatrixWorld(); v.projectionMatrix.copy(camera.projectionMatrix);
    this.texM.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
    // 斜裁剪近平面，水下部分不进入倒影
    const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(WATER_Y + 0.02)).applyMatrix4(v.matrixWorldInverse), cp = new THREE.Vector4(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant), e = v.projectionMatrix.elements, q = new THREE.Vector4();
    q.x = (Math.sign(cp.x) + e[8]) / e[0]; q.y = (Math.sign(cp.y) + e[9]) / e[5]; q.z = -1; q.w = (1 + e[10]) / e[14]; cp.multiplyScalar(2 / cp.dot(q));
    e[2] = cp.x; e[6] = cp.y; e[10] = cp.z + 1; e[14] = cp.w;
    const vis = this.hide.map((o) => o.visible); this.hide.forEach((o) => (o.visible = false)); this.mesh.visible = false;
    const sh = r.shadowMap.autoUpdate, old = r.getRenderTarget(); r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.rt); r.clear(); r.render(scene, v); r.setRenderTarget(old); r.shadowMap.autoUpdate = sh;
    this.mesh.visible = true; this.hide.forEach((o, i) => (o.visible = vis[i]));
  }
}
