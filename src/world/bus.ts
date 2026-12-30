// 公交的前风挡和驾驶室侧窗留出真正的开口。车流、玩家和停放批次共用一套车壳。
import * as THREE from 'three';
import { doorPanel, hinge, joinPanels } from './carDoor';
import { cabinLift } from './glass';
import type { Point as P } from './carDesign';
import { boxG, loft, surface, tag, type G } from './geometry';
import { plateParts } from './plates';
import { BUS_AXLES } from './vehicleSize';
import { grounded, type Shell } from './sedan';

const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
// 前围是一张曲面：平面上两角收圆，风挡以上略向后仰。u 从中线到侧围，侧围停在 z=5 附近。
const across=[0,.2,.4,.56,.7,.8,.88,.94,.98,1], U=[...across.slice(1).reverse().map(u=>-u),...across];
function front(u:number,y:number,depth=0): P {
  const a=Math.abs(u), k=Math.max(0,y-1.3);
  const lean=.075*k+.02*k*k+.12*Math.max(0,.5-y);
  return [u*1.25+Math.sign(u)*depth*a**8,y,5.302-lean-.07*a*a-.225*(1-Math.sqrt(1-a**7))+depth*(1-a**10)];
}
// 深圳街头的 K8 前脸：漆面在中间拱起，黑色面罩从两侧垂到前灯。
const smile=(u:number)=>1.235-.345*Math.abs(u)**2.3;

// 206 的点阵，每个数字三列五行。
const digits=['111001111100111','111101101101111','111100111101111'];

let shell: Shell | undefined;
export function bus(): Shell {
  if (shell) return shell;
  const paint:G[]=[], trim:G[]=[], glass:G[]=[];
  const dark=0x17212a, rail=0xd2dadd;
  const metal=(g:G)=>paint.push(tag(g,0xffffff));
  const part=(g:G,color=dark,lamp=0)=>trim.push(tag(g,color,lamp));
  const box=(w:number,h:number,d:number,x:number,y:number,z:number,c=dark,lamp=0)=>
    part(boxG(w,h,d,x,y,z),c,lamp);
  const pane=(g:G)=>glass.push(tag(g,0x162532,8+cabinLift('bus')));

  // 下车体与贯通的窗带。轮拱内壁压到轮胎后面，司机座椅下方有单独的地台。
  metal(loft([[-5.29,1.16,.4,2.96],[-5.18,1.24,.34,3.04],[-4.92,1.24,.34,3.04]],.13));
  metal(boxG(2.48,.36,9.93,0,2.831,-.125));
  metal(boxG(2.48,.345,8.87,0,1.171,-.675));
  // 驾驶室腰线只沿左侧外壳延伸，右前门到驾驶位之间要留出真实的通道。
  metal(boxG(.095,.345,1.24,1.192,1.171,4.38));
  // 前围漆面、面罩和路牌共用曲面。风挡是开口，从驾驶位能直接看到路面。
  const wrap=(rows:((u:number)=>number)[],depth=0,us=U)=>surface(rows.map(y=>us.map(u=>front(u,y(u),depth))));
  metal(wrap([()=>.35,()=>.5,()=>.68,u=>mix(.68,smile(u),.5),smile]));
  part(wrap([smile,u=>mix(smile(u),1.335,.5),()=>1.335]),0x0d1217,8);
  part(wrap([()=>2.6,()=>2.8,()=>2.985]),0x0d1217,8);
  metal(surface([[2.985,0],[3.028,.05],[3.041,.2]].map(([y,back])=>U.map((u):P=>{
    const p=front(u,2.985);
    return [p[0]*(1-back*.12),y,p[2]-back*(1-.6*Math.abs(u)**6)];
  }))));
  for (const s of [-1,1]) part(wrap([()=>1.335,()=>1.95,()=>2.6],0,(s<0 ? [-1,-.98,-.94,-.9] : [.9,.94,.98,1])),0x0d1217,8);
  box(1.81,.56,8.81,0,.658,-.645);
  box(1.64,.333,1.3,.084,.544,4.409);
  box(2.48,1.345,8.53,0,1.99,-.84,0x14242f,8);
  box(2.24,1.018,.035,0,2.022,-5.292,0x14242f,8);
  // 车顶电池舱和空调做成一整条白色导流罩，侧面开百叶。
  part(loft([[-3.5,.66,3,3.045],[-3.05,.9,3,3.19],[-2.7,.93,3,3.225],[1.55,.93,3,3.235],[2.15,.86,3,3.18],
    [2.75,.62,3,3.045]],.36,18),0xd6dce0);
  for (const z of [-2.1,-1.1,-.1,.9]) {
    part(new THREE.CylinderGeometry(.24,.24,.014,14).translate(0,3.238,z),0x343d44);
    for (const s of [-1,1]) for (const y of [3.09,3.125,3.16]) box(.02,.013,.62,s*.925,y,z,0x4b555c);
  }
  for (const side of [-1,1]) {
    const x=side*1.213;
    // 双侧轮拱和白色腰线。
    for (const [a,b] of [[-5.12,-3.86],[-2.74,2.64],[side>0 ? 3.76 : 4.89,5]])
      metal(boxG(.08,.693,b-a,x,.685,(a+b)/2));
    for (const z of [BUS_AXLES.rear,BUS_AXLES.front]) {
      const rows=Array.from({length:17},(_,i)=>{
        const a=i*Math.PI/16, y=.48+.55*Math.sin(a), f=z+.55*Math.cos(a);
        return [[side*1.25,y,f],[side*1.25,1.061,f],[side*.896,y,f]] as [number,number,number][];
      });
      metal(surface(rows.map(r=>r.slice(0,2)),side>0));
      part(surface(rows.map(r=>[r[0],r[2]]),side<0),0x11171d);
    }
    box(.035,.103,side>0 ? 10.1 : 8.87,x*1.023,1.164,side>0 ? -.05 : -.675,rail);
    box(.028,.022,side>0 ? 10.1 : 8.87,x*1.023,1.077,side>0 ? -.05 : -.675,rail);
    // 粘接式侧窗只露出窄缝，上部有推拉气窗。
    for (const z of [-4.86,-3.24,-1.62,0,1.62,3.24]) box(.05,1.349,.046,side*1.226,1.994,z,0x0c1115);
    for (const z of [-4.05,-2.43,.81,2.43]) box(.02,.34,.018,side*1.243,2.49,z,0x0c1115);
    box(.03,.026,8.233,side*1.234,2.317,-.807,0x0c1115);
    // 裙板分缝、检修门、轮廓反光条。
    for (const z of [-3.95,-2.6,-1.3,-.35,.85,2.05]) if (Math.abs(z-BUS_AXLES.rear)>.6 && !(side<0 && z<-1 && z>-2.3))
      box(.006,.62,.011,side*1.2535,.69,z,0x3b444c);
    box(.008,.012,4.6,side*1.254,.462,-.05,0x3b444c);
    if (side>0) for (const y of [.62,.66,.7,.74,.78]) box(.008,.015,.82,1.254,y,-4.52,0x252c33);
    // 前门、驾驶室侧玻璃与立柱。
    box(.106,1.424,.123,side*1.186,1.981,3.448);
    if (side>0) {
      box(.06,1.382,.05,1.217,1.99,4.66);
      pane(surface([[[1.22,1.328,3.436],[1.22,2.66,3.436]],[[1.22,1.328,4.96],[1.22,2.66,4.86]]]));
      box(.082,.413,.058,1.178,1.205,4.67);
    } else {
      box(.07,1.35,.29,-1.216,1.994,3.601);
      box(.05,1.35,.1,-1.212,1.994,4.9);
    }
    box(.08,1.33,.1,side*1.155,1.985,4.98);
    // 后视镜从路牌两侧伸出，支臂下弯，镜壳前圆后平。
    const arm=new THREE.CatmullRomCurve3([[1.18,2.72,4.98],[1.33,2.74,5.1],[1.43,2.62,5.14],[1.43,2.4,5.12]]
      .map(([x,y,z])=>new THREE.Vector3(side*x,y,z)));
    part(new THREE.TubeGeometry(arm,9,.024,7));
    part(loft([[5.045,.092,1.92,2.43],[5.09,.104,1.9,2.45],[5.15,.096,1.92,2.44],[5.185,.05,1.99,2.36]],.55,14)
      .translate(side*1.43,0,0),0x12171c);
    box(.166,.31,.012,side*1.43,2.27,5.041,0x6c8793,8);
    box(.166,.13,.012,side*1.43,2.02,5.041,0x6c8793,8);
    // 复式前灯、竖排尾灯、轮廓标示灯与尾部倒车灯。
    // 组合灯顺着面罩的下摆向外上方收尖，里面并排两只透镜，下缘一条日行灯。
    const patch=(path:[number,number,number][],color:number,depth:number,lamp=0)=>{
      const rows:P[][]=[];
      path.forEach(([u,l,h],i)=>{
        if (i) for (const b of across) if (b>path[i-1][0]+.015 && b<u-.015) {
          const [u0,l0,h0]=path[i-1], t=(b-u0)/(u-u0);
          rows.push([l0+(l-l0)*t,h0+(h-h0)*t].map(y=>front(side*b,y,depth)));
        }
        rows.push([l,h].map(y=>front(side*u,y,depth)));
      });
      part(surface(rows,side>0),color,lamp);
    };
    patch([[.5,.715,.735],[.6,.635,.84],[.75,.6,.905],[.88,.605,.945],[.96,.65,.962],[1,.72,.955]],0x0d1217,.006);
    patch([[.53,.72,.734],[.62,.652,.668],[.76,.62,.637],[.88,.625,.643],[.97,.68,.7]],0xe5f1ff,.012,6);
    for (const [u,y,r] of [[.66,.752,.062],[.805,.765,.072]]) {
      const [x,,z]=front(side*u,y,.012), tilt=side*Math.atan2(.14*u+.35*u**6,1.25);
      const lens=(radius:number,off:number,c:number,lamp=0)=>
        part(new THREE.CircleGeometry(radius,14).rotateY(tilt).translate(x,y,z+off),c,lamp);
      lens(r,.004,0x77838c); lens(r*.8,.008,0xf1f5f6,1);
    }
    patch([[.88,.72,.87],[.95,.745,.89]],0xe8923a,.012);
    patch([[.62,.4,.475],[.86,.405,.48],[.96,.42,.475]],0x161b20,.006);
    patch([[.7,.422,.452],[.84,.425,.457]],0xcbd4d8,.011);
    box(.177,.676,.077,side*1.038,.864,-5.261);
    box(.143,.364,.054,side*1.038,.97,-5.291,0xb22126,2);
    box(.143,.111,.054,side*1.038,.666,-5.291,0xadaeb0,4);
    for (const z of [-4.5,-1.2,1.2,4.93]) box(.022,.059,.091,side*1.255,.495,z,0xffae22,3);
  }
  for (const s of [-1,1]) {
    const z=hinge('bus')+.29*s, start=trim.length, leaf=s<0 ? -3 : -2;
    box(.061,.994,.58,-1.245,.848,z,0x242b32);
    box(.035,.594,.477,-1.267,.87,z,0x19303e,8);
    for (const off of [-.267,.267]) box(.069,2.32,.048,-1.247,1.5,z+off);
    for (let i=start;i<trim.length;i++) doorPanel(trim[i],leaf);
    pane(surface([[[-1.234,1.332,z-.274],[-1.234,2.68,z-.274]],
      [[-1.234,1.332,z+.274],[-1.234,2.68,z+.274]]],true));
    doorPanel(glass.at(-1)!,leaf);
    box(.035,.59,.494,-1.254,.87,-1.62+s*.31,0x19303e,8);
  }
  box(.049,.88,1.257,-1.237,.875,-1.62,0x242b32);
  for (const off of [-.612,0,.612]) box(.066,2.294,.055,-1.234,1.504,-1.62+off);
  // 右侧踏步、驾驶位后隔断和仪表台两端，第一视角不会看穿车底。
  box(.44,.186,1.198,-1.003,.435,4.33,0x354149);
  box(.063,.018,1.189,-1.193,.527,4.33,0xebb538);
  box(1.98,.168,1.788,.17,.719,4.206,0x354149);
  box(2.2,.256,.36,0,1.27,4.965,0x303941);
  box(.041,1.4,.045,-.883,1.981,4.748,0xebb538);
  box(.04,.04,.443,-.873,1.347,3.53,0xeab637);
  const screen=[-.9,-.7,-.45,0,.45,.7,.9];
  pane(surface([1.335,1.65,2,2.35,2.6].map(y=>screen.map(u=>front(u,y)))));
  // 对开雨刮，臂从中间的转轴伸向两侧。
  for (const side of [-1,1]) {
    const blade=(points:[number,number][],r:number)=>part(surface(points.map(([u,y])=>
      [-r,r].map(d=>front(side*u,y+d,.014))),side<0));
    blade([[.08,1.4],[.3,1.405],[.5,1.435],[.72,1.5]],.013);
    blade([[.06,1.31],[.2,1.36],[.4,1.418]],.009);
  }
  box(2.2,.36,.12,0,2.8,5.0);
  part(wrap([()=>.352,()=>.405],.006,U.slice(1,-1)),0x1b2026);
  part(wrap([()=>.545,()=>.553],.003),0x3b444c);
  box(.3,.075,.012,0,.985,5.302,0xc3cbd0);
  box(.262,.045,.014,0,.985,5.304,0x222b33);
  box(.62,.17,.012,0,.69,5.298,0x1b2026);
  box(.788,.072,.019,0,2.817,-5.289,0x89171a,5);
  for (let i=0;i<4;i++) box(1.452,.037,.03,0,1.282-i*.084,-5.29);
  for (let i=0;i<3;i++) for (let k=0;k<15;k++) if (digits[i][k]==='1')
    box(.032,.028,.012,.72-i*.15-(k%3-1)*.037,2.5+(2-Math.floor(k/3))*.035,-5.313,0xff5a2c,3);
  box(2.2,.1,.05,0,.42,-5.275,0x1b2026);
  // 点阵路牌：左侧红色线路号，右侧两行黄色站名。站名用示意笔画，不对应真实线路。
  const dot=(x:number,y:number,w:number,h:number,c:number)=>{
    const [,,z]=front(x/1.25,y,.008);
    box(w,h,.008,x,y,z,c,3);
  };
  for (let i=0;i<3;i++) for (let k=0;k<15;k++) if (digits[i][k]==='1')
    dot(-.76+i*.205+(k%3-1)*.05,2.8+(2-Math.floor(k/3))*.048,.044,.04,0xff3a24);
  for (const [y,n] of [[2.862,5],[2.742,6]]) for (let i=0;i<n;i++) {
    const x=-.08+i*.142;
    for (const [dx,dy,w,h] of [[0,.033,.088,.01],[0,0,.1,.01],[0,-.036,.084,.01],[-.03,-.004,.01,.076],[(i%3-1)*.026+.012,.004,.01,.07]])
      dot(x+dx,y+dy,w,h,0xf8a421);
  }
  trim.push(...plateParts('bus',true));
  grounded(paint,.34);
  shell=[joinPanels(paint),joinPanels(trim),joinPanels(glass)];
  return shell;
}
