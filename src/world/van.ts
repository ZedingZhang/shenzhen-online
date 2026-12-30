// 可驾驶的厢式货车，比例取自深圳街头常见的五菱荣光、EV50 一类微面。
// 车侧、车头和尾门各是一张连续曲面，轮拱、灯具、格栅都贴着曲面铺，前风挡和前门窗是真正的开口。
import * as THREE from 'three';
import { cabinLift } from './glass';
import { doorPanel, hinge, joinPanels } from './carDoor';
import type { Point as P } from './carDesign';
import { boxG, loft, surface, tag, type G } from './geometry';
import { grounded, type Shell } from './sedan';
import { plateParts } from './plates';
import { TYRE_RADIUS } from '../actors/dynamics';
import { CAR_AXLES, VAN_AXLES } from './vehicleSize';

const INK=0x14181d, SEAM=0x3a4148, GLASS=0x1a2229, SILVER=0xb9c0c6, RED=0xc01824;
const SILL=.245, R=.402, NOSE=2.2, TAIL=-2.47, POST=.39, WALL=.94;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
// [最宽处以内的距离，门槛到窗台的比例]。.7 处的腰线从前灯一直连到尾灯。
const LOWER: [number,number][]=[[.04,0],[.014,.1],[.004,.24],[.01,.42],[.011,.6],[0,.7],[.008,.76],[.012,.9],[.02,1]];
// 窗台以上 [半宽，高度]，收到雨槽后接车顶。
const UPPER: [number,number][]=[[.92,1.1],[.917,1.24],[.898,1.6],[.868,1.88],[.838,1.95],[.765,2]];
// 车头和尾门各高度在中线上的前后位置。
const FRONT: [z:number,y:number][]=[[2.6,.245],[2.672,.3],[2.692,.4],[2.688,.52],[2.67,.64],[2.622,.74],[2.594,.79],[2.52,.88],[2.42,.95]];
const REAR=[2.62,2.68,2.692,2.69,2.652,2.648,2.645,2.64,2.634, 2.626,2.595,2.56,2.53,2.47];
const across=[0,.2,.4,.56,.7,.8,.88,.94,.98,1], U=[...across.slice(1).reverse().map(u=>-u),...across];

const width=(z:number)=>z>1.9 ? WALL-.05*((z-1.9)/(NOSE-1.9))**2 : z<-2.2 ? WALL-.02*((-2.2-z)/(-2.2-TAIL))**2 : WALL;
const belt=(z:number)=>z<1.3 ? 1.1 : 1.1-.062*((z-1.3)/(NOSE-1.3))**2;
const roofLift=(z:number)=>z>.9 ? -.034*((z-.9)/.55)**2 : 0;

function low(z:number) {
  let y=SILL;
  for (const a of [VAN_AXLES.front,VAN_AXLES.rear])
    if (Math.abs(z-a)<R) y=Math.max(y,.335+Math.sqrt(R*R-(z-a)**2));
  return y;
}
const flank=(z:number): P[]=>{
  const y0=low(z), arch=THREE.MathUtils.smoothstep(y0,SILL,.5);
  // 轮拱只挤压下方几道截线，腰线保持水平。
  return LOWER.map(([inset,t],i)=>[width(z)-(i<5 ? mix(inset,i===1 ? -.008 : 0,arch) : inset),
    Math.max(mix(SILL,belt(z),t),y0+t*.1),z]);
};
/** 车侧任意高度的 X 坐标。 */
function skin(y:number,z:number) {
  const rows=y<belt(z) ? LOWER.map(([i,t])=>[width(z)-i,mix(SILL,belt(z),t)]) : UPPER;
  let i=1;
  while (i<rows.length-1 && rows[i][1]<y) i++;
  const [a,b]=[rows[i-1],rows[i]];
  return mix(a[0],b[0],(y-a[1])/(b[1]-a[1]));
}
const ENDS={front:flank(NOSE),rear:[...flank(TAIL),...UPPER.slice(1).map(([x,y]): P=>[x,y,TAIL])]};
/** 端面。u 从中线绕到侧围，y 是中线高度，depth 是贴件离漆面的距离。 */
function face(front:boolean,u:number,y:number,depth=0): P {
  const a=Math.abs(u), side=front ? ENDS.front : ENDS.rear;
  const height=(i:number)=>front ? FRONT[i][1] : side[i][1];
  let i=1;
  while (i<side.length-1 && height(i)<y) i++;
  const t=(y-height(i-1))/(height(i)-height(i-1)), at=(f:(i:number)=>number)=>mix(f(i-1),f(i),t);
  const [x,edge]=[at(k=>side[k][0]),at(k=>side[k][1])];
  const z0=at(k=>front ? FRONT[k][0] : REAR[k]), reach=z0-(front ? NOSE : -TAIL);
  const round=front ? .4*a*a+.6*(1-Math.sqrt(1-a**7)) : .16*a*a+.84*(1-Math.sqrt(1-a**14));
  return [u*x+Math.sign(u)*depth*a**6,mix(y,edge,a**3),(front ? 1 : -1)*(z0-reach*round+depth*(1-a**10))];
}

function wheelsAt(sides:(s:number,z:number)=>void) {
  for (const s of [-1,1]) for (const z of [VAN_AXLES.front,VAN_AXLES.rear]) sides(s,z);
}

let shell: Shell | undefined;
export function van(): Shell {
  if (shell) return shell;
  const paint:G[]=[], trim:G[]=[], windows:G[]=[];
  const metal=(g:G)=>paint.push(tag(g,0xffffff));
  const part=(g:G,color=INK,lamp=0)=>trim.push(tag(g,color,lamp));
  const pane=(g:G)=>windows.push(tag(g,0x1c2a36,8+cabinLift('van')));

  // 端面贴件。每段给出横向位置和上下沿，沿曲面细分，不会沉进漆面。
  const band=(front:boolean,path:[u:number,low:number,high:number][],color:number,depth:number,lamp=0)=>{
    for (const s of [-1,1]) {
      const rows:P[][]=[];
      const add=(u:number,l:number,h:number)=>{
        const n=path.some(p=>p[2]-p[1]>.17) ? 4 : 1;
        rows.push(Array.from({length:n+1},(_,i)=>face(front,u*s,mix(l,h,i/n),depth)));
      };
      path.forEach(([u,l,h],i)=>{
        if (i) {
          const [u0,l0,h0]=path[i-1];
          for (const b of across) if (b>u0+.015 && b<u-.015) {
            const t=(b-u0)/(u-u0);
            add(b,mix(l0,l,t),mix(h0,h,t));
          }
        }
        add(u,l,h);
      });
      part(surface(rows,s>0===front),color,lamp);
    }
  };
  const body=(front:boolean,from:number,to:number)=>{
    const ys=front ? FRONT.map(r=>r[1]) : ENDS.rear.map(p=>p[1]);
    metal(surface(ys.slice(from,to).map(y=>U.map(u=>face(front,u,y))),!front));
  };
  // 保险杠和上方的面板之间留一道折边。
  body(true,0,5); body(true,4,FRONT.length);
  body(false,0,5); body(false,4,REAR.length);

  // 机盖从车头上沿接到风挡下沿，两侧落在翼子板上。
  const cowl=(u:number): P=>[u*.898,1.066+.052*(1-u*u),2.105+.105*(1-u*u)];
  metal(surface([0,.3,.65,1].map(t=>U.map((u):P=>{
    const a=face(true,u,FRONT.at(-1)![1]), b=cowl(u), k=.035*Math.sin(Math.PI*t)*(1-u**4);
    return [mix(a[0],b[0],t),mix(a[1],b[1],t)+k,mix(a[2],b[2],t)];
  }))));
  // 风挡略带弧度，下沿有雨刮和黑色陶瓷边。
  const top=(u:number): P=>[u*.838,1.921+.036*(1-u*u),1.424+.052*(1-u*u)];
  const shield=(t:number,u:number,off=0): P=>{
    const a=cowl(u), b=top(u), k=.03*Math.sin(Math.PI*t);
    return [mix(a[0],b[0],t),mix(a[1],b[1],t)+k*.6+off*.6,mix(a[2],b[2],t)+k*.8+off*.8];
  };
  const inner=[-1,-.7,-.35,0,.35,.7,1];
  pane(surface([1,.75,.5,.25,0].map(t=>inner.map(u=>shield(t,u))),true));
  part(surface([.055,0].map(t=>inner.map(u=>shield(t,u,.004))),true));
  part(surface([1,.955].map(t=>inner.map(u=>shield(t,u,.004))),true));
  for (const s of [-1,1]) part(surface([0,.5,1].map(t=>[.025,.052].map(w=>
    shield(w+.075*t,-.06+s*.42+(t-.5)*.68,.012))),true));

  // 车顶三道加强筋，前缘下弯接风挡。
  const roofs=[TAIL,-1.6,-.6,POST,.9,1.18].map(z=>U.map((u):P=>[u*.765,2+roofLift(z)+.056*(1-u*u),z]));
  metal(surface([...roofs,U.map(u=>{ const p=top(u); return [p[0]*.913,p[1]+.004,p[2]-.012] as P; })],true));
  for (const x of [-.44,0,.44]) {
    const y=2.054-.056*(x/.765)**2;
    metal(loft([[-2.3,.028,y-.03,y-.012],[-2.2,.045,y-.03,y+.013],[.7,.045,y-.03,y+.013],[.82,.028,y-.03,y-.012]],.6,8)
      .translate(x,0,0));
  }

  // 地板、隔断和前舱侧封板，从车窗和轮拱看不到地面。
  part(boxG(1.284,.56,2.9,0,.485,-1.06));
  part(boxG(1.5,.18,2.05,0,.332,1.3));
  part(boxG(1.72,1.5,.055,0,1.145,.43),0x333943);
  part(boxG(1.52,.5,.05,0,.72,2.2),0x20252b);
  const cuts=new Set([TAIL,-2.3,POST-.05,POST,-.98,.9,hinge('van'),NOSE,2.1]);
  for (const a of [VAN_AXLES.front,VAN_AXLES.rear]) {
    for (let i=0;i<=14;i++) cuts.add(a+R*Math.cos(i*Math.PI/14));
    for (const k of [-1,1]) cuts.add(a+k*(R+.012));
  }
  const zs=[...cuts].sort((a,b)=>a-b);
  const pivot=hinge('van');

  for (const s of [-1,1]) {
    const at=(p:P): P=>[p[0]*s,p[1],p[2]];
    // 门板、车窗和饰件一起绕铰链转动。
    const door=(list:G[],count=1)=>{ for (const g of list.slice(-count)) doorPanel(g,s,POST-.05,pivot); };
    const rows=zs.map(z=>flank(z).map(at));
    for (const half of [rows.map(r=>r.slice(0,6)),rows.map(r=>r.slice(5))]) {
      metal(surface(half,s<0));
      door(paint);
    }
    // 货厢上半部是实板，前门上方只留雨槽和车顶边。
    const upper=(z:number,from:number)=>UPPER.slice(from).map(([x,y]):P=>[x*s,y+roofLift(z),z]);
    metal(surface([TAIL,-1.6,-.98,POST].map(z=>upper(z,0)),s<0));
    metal(surface([POST,.9,1.18,1.41].map(z=>upper(z,3)),s<0));
    part(surface([-2.4,POST,.9,1.18,1.4].map(z=>{
      const [a,b]=upper(z,3);
      return [.42,.62].map((t):P=>[mix(a[0],b[0],t)+.007*s,mix(a[1],b[1],t),z]);
    }),s<0),SEAM);

    // 门后的立柱截面，开门后封住隔断两侧。
    part(surface([.3,.8,1.1,1.6,1.9].map(y=>[[.62*s,y,POST-.002],[s*(skin(y,POST)-.003),y,POST-.002]]),s<0),0x2b3138);

    // 冲压出的货厢假窗：四周斜边，中间一块平板。
    for (const [z0,z1] of [[-2.28,-1.13],[-.88,.2]]) {
      const ring=(d:number,off:number): P[]=>[[z0+d,1.19+d],[z1-d,1.19+d],[z1-d,1.79-d],[z0+d,1.79-d],[z0+d,1.19+d]]
        .map(([z,y])=>[s*(skin(y,z)+off),y,z]);
      metal(surface([ring(0,.001),ring(.024,.01)],s>0));
      const [a,b,c,d]=ring(.024,.01);
      metal(surface([[a,d],[b,c]],s<0));
    }
    // 贴在车侧的薄片。滑门、前门和油箱盖的缝都落在实际侧面上。
    const strip=(points:[z:number,y:number][],half:number,color=SEAM,vertical=true,off=.004)=>part(surface(
      points.map(([z,y])=>[-half,half].map((d):P=>{
        const [v,h]=vertical ? [z+d,y] : [z,y+d];
        return [s*(skin(h,v)+off),h,v];
      })),vertical ? s>0 : s<0),color);
    const heights=[.3,.45,.65,.815,.86,1,1.1];
    strip(heights.map(y=>[POST-.05,y]),.005);
    strip([1.1,1.24,1.6,1.88].map(y=>[POST-.05,y]),.005);
    strip([...heights,1.24,1.6,1.88].map(y=>[-.98,y]),.005);
    strip([.7,.815,.86,1,1.09].map(y=>[pivot,y]),.005);
    strip([[-.97,.3],[POST-.06,.3]],.004,SEAM,false);
    strip([[POST-.04,.3],[1.19,.3]],.004,SEAM,false);
    // 滑门导轨、货车侧面的红白反光标识。
    strip([[-2.36,.985],[-1.7,.985],[-1.02,.985]],.013,INK,false);
    strip([[-2.36,.973],[-1.7,.973],[-1.02,.973]],.003,SILVER,false,.007);
    for (let i=0;i<9;i++) {
      const z=-2.33+i*.274;
      strip([[z,.885],[z+.15,.885]],.02,RED,false,.005);
      strip([[z+.15,.885],[z+.258,.885]],.02,0xf2f3f1,false,.005);
    }
    // 滑门把手是竖槽，前门把手是横向拉手。
    part(boxG(.014,.13,.078,s*skin(.985,.2),.985,.2));
    part(boxG(.022,.108,.021,s*(skin(.985,.2)+.007),.985,.185),SILVER);
    const start=trim.length;
    part(boxG(.013,.052,.178,s*skin(.989,.612),.985,.612));
    part(boxG(.021,.022,.158,s*(skin(.989,.612)+.009),.989,.612),SILVER);
    for (const g of trim.slice(start)) doorPanel(g,s);

    // 前门玻璃与窗框。玻璃下沿埋在窗台里，前面有一块三角窗。
    const line=(a:number[],b:number[],r:number,painted=false)=>{
      const path=new THREE.LineCurve3(new THREE.Vector3(s*a[0],a[1],a[2]),new THREE.Vector3(s*b[0],b[1],b[2]));
      (painted ? metal : part)(new THREE.TubeGeometry(path,1,r,8));
    };
    pane(surface([[[.912*s,1.085,POST+.01],[.868*s,1.9,POST+.01]],[[.9*s,1.06,2.1],[.846*s,1.9,1.44]]],s<0));
    doorPanel(windows.at(-1)!,s);
    line([.846,1.91,1.42],[.898,1.06,2.12],.04,true);
    const frame=trim.length, edge=paint.length;
    line([.912,1.1,POST+.02],[.868,1.89,POST+.02],.03,true);
    line([.866,1.888,POST+.02],[.852,1.878,1.41],.022,true);
    line([.913,1.1,POST+.02],[.905,1.075,2.04],.017);
    line([.912,1.1,1.752],[.876,1.515,1.752],.014);
    // 后视镜座落在三角窗下角，镜壳前圆后平。
    line([.905,1.13,1.81],[1.02,1.2,1.8],.024);
    part(loft([[1.735,.071,1.13,1.35],[1.775,.082,1.115,1.366],[1.83,.077,1.123,1.358],[1.866,.046,1.165,1.316]],.6,14)
      .translate(1.052*s,0,0));
    part(boxG(.128,.205,.008,s*1.052,1.241,1.733),0x7b93a1,8);
    for (const g of paint.slice(edge)) doorPanel(g,s);
    for (const g of trim.slice(frame)) doorPanel(g,s);
    part(boxG(.05,.66,1.35,s*.862,.752,1.075));
    doorPanel(trim.at(-1)!,s);
    // 轮眉、轮拱内衬、挡泥板。
    for (const a of [VAN_AXLES.front,VAN_AXLES.rear]) {
      const lip=rows.filter(r=>Math.abs(r[0][2]-a)<R+.001);
      part(surface(lip.map(([[x,y,z]]):P[]=>[[x,y,z],[.62*s,y,z]]),s>0),0x111418);
      part(surface(lip.map(([[,y,z]]):P[]=>[[.62*s,.16,z],[.62*s,y,z]]),s<0),0x0e1115);
      part(surface(lip.map(([[x,y,z]]):P[]=>[[x+.003*s,y-.002,z],[x+.004*s,y+.011,z]]),s<0),SEAM);
      part(boxG(.19,.2,.012,s*.83,.25,a-R-.004));
    }
    part(boxG(.05,.05,2.42,s*.86,.232,-.02));
    // 竖长尾灯从尾门角包到侧围。
    const lamp=(y0:number,y1:number,color:number,tagged:number,off:number)=>part(surface([TAIL,TAIL+.045,TAIL+.09].map((z,i)=>
      [0,.35,.7,1].map((t):P=>{
        const y=mix(y0+.02*i,y1-.05*i,t);
        return [s*(skin(y,z)+off),y,z];
      })),s<0),color,tagged);
    lamp(.79,1.36,0x7d1019,2,.007);
  }

  // 车头：斜置的大灯、灯间窄格栅、保险杠进气口和雾灯座。
  band(true,[[.5,.79,.83],[.6,.765,.88],[.74,.752,.925],[.86,.765,.945],[.95,.8,.94],[.985,.85,.925]],0x59646e,.005);
  band(true,[[.525,.797,.826],[.62,.777,.867],[.74,.768,.905],[.86,.78,.925],[.94,.81,.92]],0xaebac2,.009);
  band(true,[[.63,.786,.85],[.79,.782,.884]],0xf5f7f4,.013,1);
  band(true,[[.53,.822,.832],[.62,.862,.875],[.74,.898,.914],[.86,.92,.934],[.94,.915,.926]],0xf4f8ff,.013,6);
  band(true,[[.83,.793,.888],[.92,.818,.885]],0xe8923a,.013);
  band(true,[[0,.752,.838],[.36,.757,.838],[.49,.782,.828]],INK,.004);
  for (const y of [.775,.798,.819]) band(true,[[0,y,y+.006],[.36,y+.003,y+.009],[.46,y+.004,y+.01]],0x68747d,.008);
  band(true,[[0,.838,.856],[.36,.838,.855],[.505,.828,.842]],SILVER,.009);
  band(true,[[0,.51,.672],[.42,.514,.67],[.53,.545,.65]],INK,.004);
  for (const y of [.545,.582,.62]) band(true,[[0,y,y+.012],[.42,y+.002,y+.014],[.49,y+.003,y+.014]],0x6e7a83,.008);
  band(true,[[.62,.53,.61],[.7,.51,.645],[.83,.518,.648],[.89,.555,.62]],INK,.004);
  band(true,[[.7,.552,.605],[.79,.556,.61]],0xc7d0d4,.009);
  band(true,[[0,.25,.318],[.7,.25,.316],[.94,.255,.31],[.99,.258,.305]],0x20252a,.006);
  band(true,[[0,.689,.696],[.7,.689,.696],[.93,.692,.699],[.995,.696,.703]],SEAM,.003);

  // 尾门：深色后窗、牌照凹槽和镀铬饰条，两侧尾灯分成刹车、转向和倒车三格。
  const g=(path:[number,number,number][],color:number,depth:number,lamp=0)=>band(false,path,color,depth,lamp);
  g([[0,1.2,1.78],[.7,1.21,1.775],[.8,1.26,1.73]],GLASS,.005,8);
  g([[0,1.185,1.2],[.7,1.195,1.21],[.815,1.25,1.262]],SEAM,.004);
  g([[0,.885,1.05],[.33,.885,1.05],[.36,.9,1.03]],0x2c3238,.004);
  g([[0,1.05,1.076],[.36,1.048,1.07]],SILVER,.012);
  g([[.845,.76,1.4],[.9,.755,1.41],[.96,.77,1.4],[1,.79,1.36]],0x7d1019,.007,2);
  g([[.862,1.1,1.36],[.92,1.1,1.37],[.965,1.11,1.35]],0xd3202c,.012,2);
  g([[.862,.945,1.08],[.92,.945,1.08],[.965,.95,1.075]],0xd98a3c,.012);
  g([[.862,.79,.925],[.92,.79,.925],[.965,.8,.925]],0xd7dde0,.012,4);
  g([[0,.683,.693],[.83,.683,.693]],SEAM,.004);
  g([[.822,.69,.73],[.83,.69,1.75]],SEAM,.004);
  g([[0,1.845,1.853],[.79,1.83,1.838]],SEAM,.004);
  g([[0,.255,.33],[.7,.255,.33],[.96,.26,.33]],0x20252a,.006);
  g([[.62,.4,.432],[.8,.4,.432]],0xa81521,.007);
  part(boxG(.42,.034,.03,0,1.872,-2.566),0x8d0f20,5);
  part(boxG(.44,.016,.012,.15,1.262,-2.656),INK);
  trim.push(...plateParts('van',true));
  grounded(paint,SILL);
  shell=[joinPanels(paint),joinPanels(trim),joinPanels(windows)];
  return shell;
}

/** 远景沿用同一组侧面与端面尺寸。货厢是实板，只有前门和风挡透光。 */
export function distantVan(): G[] {
  const parts:G[]=[], body=(g:G)=>parts.push(tag(g,0xffffff,-1));
  const glass=(g:G)=>parts.push(tag(g,0x263440,8+cabinLift('van')));
  const line=(z:number,y:number,x:number): P[]=>[[-x,y,z],[x,y,z]];
  const nose=[line(2.69,.25,.8),line(2.69,.66,.84),line(2.47,.95,.84),line(2.15,1.09,.9)];
  body(surface(nose));
  glass(surface([line(2.15,1.09,.9),line(1.43,1.94,.82)]));
  body(surface([line(1.43,1.94,.82),line(1,2.04,.79),line(-2.45,2.04,.79)]));
  body(surface([line(-2.45,2.04,.79),line(-2.64,1.2,.9),line(-2.68,.25,.9)]));
  parts.push(tag(new THREE.PlaneGeometry(1.36,.52).rotateY(Math.PI).rotateX(.09).translate(0,1.49,-2.63),0x20282f,8));
  for (const s of [-1,1]) {
    const at=(z:number,rows:number[][]): P[]=>rows.map(([x,y])=>[s*x,y,z]);
    const lower=[[.9,.25],[WALL,.84],[.92,1.1]], wall=[...lower,[.868,1.88],[.79,2.04]];
    body(surface([at(-2.66,wall),at(-2.45,wall),at(POST,wall)],s<0));
    body(surface([at(POST,lower),at(1.6,lower),at(2.2,[[.89,.25],[.9,.8],[.88,1.06]]),at(2.69,[[.8,.25],[.84,.66],[.84,.78]])],s<0));
    glass(surface([[[.92*s,1.1,POST],[.868*s,1.9,POST]],[[.9*s,1.08,2.14],[.83*s,1.93,1.43]]],s<0));
    parts.push(tag(new THREE.PlaneGeometry(.31,.13).rotateX(-.5).translate(.62*s,.84,2.6),0xe3e9ec,1),
      tag(new THREE.PlaneGeometry(.13,.55).rotateY(Math.PI).translate(.83*s,1.08,-2.69),0xb81923,2));
  }
  parts.push(tag(new THREE.PlaneGeometry(1,.17).translate(0,.59,2.7),0x20262c));
  const tyre=new THREE.CylinderGeometry(TYRE_RADIUS,TYRE_RADIUS,.2,8).rotateZ(Math.PI/2);
  wheelsAt((s,z)=>parts.push(tag(tyre.clone().translate(s*CAR_AXLES.halfTrack,TYRE_RADIUS,z),0x17191d)));
  return parts;
}
