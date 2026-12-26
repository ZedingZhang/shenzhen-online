/** 在 HDR 合成阶段沿反射线查深度。只处理近处湿润的硬质路面，未命中时沿用环境贴图。
 * 与主场景共享颜色、深度，无额外的全城反射相机。uRot 为从相机空间到世界空间的旋转。
 */
export const WET_ROAD = /* glsl */ `
uniform float uRoad;
vec3 roadReflection(vec3 base, float mask, float z) {
  vec3 p = posAt(v, z);
  vec3 up = vec3(uRot[0].y, uRot[1].y, uRot[2].y);
  vec3 eye = normalize(p);
  float cosine = -dot(eye, up);
  if (cosine < .026 || cosine > .95) return base;
  vec3 dir = reflect(eye, up);
  if (dir.z > -.03) return base;
  float noise = ign(gl_FragCoord.xy) - .5;
  float stride = (.16 + .013 * z) * (1. + .22 * noise);
  float prev = 0., t = stride;
  vec2 uv;
  for (int i = 0; i < 18; ++i) {
    vec3 q = p + dir * t;
    uv = .5 - .5 * q.xy / (uTan * q.z);
    if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.))) || t > 56.) break;
    float delta = -q.z - viewZ(textureLod(tDepth,uv,0.).r);
    if (delta > .015) {
      // 大的深度跳变一般是前景遮挡，避免车尾在屏幕边缘拉长。
      if (delta > stride + .58) break;
      float hi = t, lo = prev;
      for (int j = 0; j < 4; ++j) {
        float m = (lo + hi)*.5;
        vec3 mid = p + dir*m;
        vec2 st = .5 - .5 * mid.xy / (uTan * mid.z);
        if (-mid.z > viewZ(textureLod(tDepth,st,0.).r)) hi = m;
        else lo = m;
      }
      q = p + dir * hi;
      uv = .5 - .5 * q.xy / (uTan * q.z);
      float err = -q.z - viewZ(textureLod(tDepth,uv,0.).r);
      float trust = 1. - smoothstep(.14 + .065*stride, .7 + .09*stride, err);
      vec2 edge = min(uv, 1. - uv);
      trust *= smoothstep(.0, .075, min(edge.x,edge.y));
      trust *= smoothstep(.06, .45, hi) * (1. - smoothstep(28.,56.,hi));
      trust *= 1. - smoothstep(36., 64., z);
      // 粗糙路面反光比积水更散，路面上的细小起伏将灯光沿竖直方向打散。
      float rough = (1. - mask) * min(.04, .005 + .003 * hi);
      vec2 shift = vec2(ign(gl_FragCoord.yx) - .5, noise) * vec2(.32,1.) * rough;
      vec4 hit = textureLod(tScene, uv + shift, 0.);
      float fresnel = .10 + .8 * pow(1. - cosine, 3.);
      float w = trust * mask * fresnel * smoothstep(.7,1.,hit.a);
      return mix(base, min(hit.rgb, vec3(4.)), w);
    }
    prev = t;
    stride *= 1.31;
    t += stride;
  }
  return base;
}`;
