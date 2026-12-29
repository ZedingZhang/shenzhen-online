// 同一份局部形变用于可驾驶车、车流、停车批次和投影。保留共享顶点，不改动别的同款车。
import * as THREE from 'three';
import { CRUSH, type Damage } from './damage';
import { CAR_SIZE, type CarType } from './vehicleSize';
import { Door, animateDoor } from './carDoor';

export class PanelState {
  door:Door;
  depth = new THREE.Vector4(0,0,0,0);
  at = new THREE.Vector4(0,0,0,0);
  size: THREE.Vector2;
  constructor(type: CarType) {
    this.door=new Door(type);
    const [hl,hw] = CAR_SIZE[type];
    this.size = new THREE.Vector2(hw,hl);
  }
  set(d?: Damage) {
    if (d) { this.depth.fromArray(d.depth); this.at.fromArray(d.at); }
    else { this.depth.setScalar(0); this.at.setScalar(0); }
  }
}

// 原模型上长条形的门板、灯带、牌照框只有四个角。补上中间的采样点，
// 使相邻面在凹陷处一起弯曲。每种受损车型只生成一次，车流使用较粗的细分。
const detailed = new WeakMap<THREE.BufferGeometry,THREE.BufferGeometry>();
const fleet = new WeakMap<THREE.BufferGeometry,THREE.BufferGeometry>();
export function panelGeometry(base: THREE.BufferGeometry, instanced = false) {
  const cache = instanced ? fleet : detailed, limit = (instanced ? .32 : .18)**2;
  const cached = cache.get(base);
  if (cached) return cached;
  const fields = Object.entries(base.attributes);
  const pos = base.getAttribute('position');
  const vertices = fields.map(([,a])=>Array.from(a.array));
  const coords = vertices[fields.findIndex(([name])=>name==='position')];
  const indices: number[] = [];
  function length2(a: number, b: number) {
    a*=3; b*=3;
    return (coords[a]-coords[b])**2+(coords[a+1]-coords[b+1])**2+(coords[a+2]-coords[b+2])**2;
  }
  function split(a: number,b: number,c: number) {
    // 公交车顶和上半部车窗高于变形区域，仍用原三角面。
    if (instanced && coords[3*a+1]>=1.48 && coords[3*b+1]>=1.48 && coords[3*c+1]>=1.48) {
      indices.push(a,b,c); return;
    }
    const ab = length2(a,b), bc = length2(b,c), ca = length2(c,a);
    if (Math.max(ab,bc,ca)<=limit) { indices.push(a,b,c); return; }
    if (bc>ab && bc>=ca) [a,b,c]=[b,c,a];
    else if (ca>ab) [a,b,c]=[c,a,b];
    const mid = coords.length/3;
    for (let j=0;j<fields.length;j++) {
      const size = fields[j][1].itemSize, data = vertices[j];
      for (let k=0;k<size;k++) data.push((data[a*size+k]+data[b*size+k])*.5);
    }
    split(a,mid,c); split(mid,b,c);
  }
  for (let i=0;i<pos.count;i+=3) split(i,i+1,i+2);
  const geo = new THREE.BufferGeometry();
  for (let j=0;j<fields.length;j++) {
    const [name,attr] = fields[j];
    geo.setAttribute(name,new THREE.Float32BufferAttribute(vertices[j],attr.itemSize));
  }
  geo.setIndex(indices);
  cache.set(base,geo);
  return geo;
}

const vertex = /* glsl */`
  // 左右两侧、前后两端分别按冲击点离当前顶点的距离衰减。
  vDent = vec4(0.);
  if (dot(crush,vec4(1.))>.001) {
    vec2 uv = position.xz/shellSize;
    vec2 d = vec2(uv.y>0. ? crush.x : crush.y, uv.x>0. ? crush.z : crush.w);
    vec2 center = vec2(uv.y>0. ? locus.x : locus.y, uv.x>0. ? locus.z : locus.w);
    vec2 along = (uv-center)*shellSize;
    vec2 edge = shellSize.yx-abs(position.zx);
    vec2 radius = vec2(${CRUSH.endRadius},${CRUSH.sideRadius});
    vec2 footprint = 1.-smoothstep(vec2(${CRUSH.flat}),radius,abs(along));
    vec2 hit = d*footprint*(1.-smoothstep(vec2(${CRUSH.edge}),vec2(${CRUSH.endBand},${CRUSH.sideBand}),edge));
    float belt = smoothstep(.06,.3,position.y)*(1.-smoothstep(.82,1.48,position.y));
    // 纵梁向内缩，机盖中部向上折，轮胎底部和乘员舱保持原位。
    float crushZ = hit.x*belt;
    float crushX = hit.y*belt;
    transformed.z -= sign(uv.y)*crushZ*(${CRUSH.endBase}+${CRUSH.endGain}*d.x);
    float arch = smoothstep(${CRUSH.archStart},${CRUSH.archEnd},abs(abs(position.z)-${CRUSH.axle}*shellSize.y));
    transformed.x -= sign(uv.x)*crushX*(${CRUSH.sideBase}+${CRUSH.sideGain}*d.y)*mix(${CRUSH.archMin},1.,arch);
    transformed.y += crushZ*(.146*sin(9.8*edge.x-.38)+.022*sin(17.*position.x))*smoothstep(.46,.75,position.y);
    transformed.y += crushX*.032*sin(12.*position.z+6.*position.y);
    vDent = vec4(hit.x>hit.y ? along.x : along.y,position.y,max(hit.x,hit.y),max(crushX,crushZ));
  }
`;

const fragment = /* glsl */`
  #ifndef USE_INSTANCING
    // 用变形后的三角面修正凹痕处的反光，完整漆面沿用原来的平滑法线。
    vec3 fold = normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition)));
    normal = normalize(mix(normal,fold,.68*smoothstep(.07,.7,vDent.w)));
  #endif
  if (vDent.z>.018) {
    vec2 st = vDent.xy;
    // 车漆沿接触面拉出长短不一的刮痕，露出底漆和金属。
    float grain = fract(52.982 * fract(dot(floor(st*vec2(48.,216.)),vec2(.06711,.00583))));
    float h = st.y+.064*st.x+.013*sin(st.x*11.)+.005*grain;
    float cut = sin(156.*h)+.47*sin(353.*h+1.2)+.28*sin(23.*st.x+7.*h);
    float scrape = smoothstep(.6,1.29,cut)*smoothstep(.01,.17,vDent.w);
    float scar = (1.-smoothstep(.032,.09+.23*vDent.w,abs(h-.58)))*smoothstep(.012,.09,vDent.w);
    float chip = scar*min(1.,.87*scrape+.33*smoothstep(.4,1.,grain)*vDent.w);
    vec3 steel = mix(vec3(.042,.044,.047),vec3(.52,.49,.43),smoothstep(1.24,1.42,cut));
    diffuseColor.rgb = mix(diffuseColor.rgb*(1.-.43*vDent.w),steel,chip);
    roughnessFactor = mix(roughnessFactor,.79,min(1.,chip+.48*vDent.w));
    totalEmissiveRadiance *= 1.-smoothstep(.25,.48,vDent.w);
    #ifdef PANEL_TRIM
      if (vGl>.5 && vGl<6.5) diffuseColor.rgb *= 1.-.91*smoothstep(.24,.52,vDent.w);
    #endif
    #ifdef LOCAL_GLASS
      // 只在冲击一侧的窗沿出现放射裂纹，留出驾驶员的视野。
      vec2 r = st-vec2(.06,.99);
      float len = length(r), angle = atan(r.y,r.x);
      float line = abs(sin(5.*angle+.63*sin(3.*angle)+.19*sin(42.*len)))*len;
      float crack = (1.-smoothstep(.001,.009,line))*smoothstep(.28,.64,vDent.z)*(1.-smoothstep(.07,.39,len));
      diffuseColor.rgb += vec3(.45,.52,.56)*crack;
      diffuseColor.a = min(1.,diffuseColor.a+crack*.45);
    #endif
  }
`;

/** 玩家车读取单车参数，合批车读取实例属性。渲染深度时也复用相同的顶点位移。 */
export function crumple<T extends THREE.Material>(material:T, state?: PanelState) {
  const original = material.onBeforeCompile;
  const key = material.customProgramCacheKey()+(state ? '-dent' : '-fleet-dent');
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = function(shader, renderer) {
    original.call(this,shader,renderer);
    if (state) animateDoor(shader,state.door);
    if (state) Object.assign(shader.uniforms,{
      crush:{value:state.depth}, locus:{value:state.at}, shellSize:{value:state.size},
    });
    const storage = state ? 'uniform' : 'attribute';
    shader.vertexShader = shader.vertexShader.replace('#include <common>',`#include <common>
      ${storage} vec4 crush, locus;
      ${storage} vec2 shellSize;
      varying vec4 vDent;`).replace('#include <begin_vertex>','#include <begin_vertex>\n'+vertex);
    if (!(material instanceof THREE.MeshDepthMaterial)) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec4 vDent;')
        .replace('#include <lights_physical_fragment>',fragment+'\n#include <lights_physical_fragment>');
    }
  };
  return material;
}
