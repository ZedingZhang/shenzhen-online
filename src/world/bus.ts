// 公交的前风挡和驾驶室侧窗留出真正的开口。车流、玩家和停放批次共用一套车壳。
import { doorPanel, hinge, joinPanels } from './carDoor';
import { cabinLift } from './glass';
import { boxG, loft, surface, tag, type G } from './geometry';
import { plateParts } from './plates';
import { BUS_AXLES } from './vehicleSize';
import type { Shell } from './sedan';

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
  metal(boxG(2.48,.39,10.21,0,2.846,.015));
  metal(boxG(2.48,.345,8.87,0,1.171,-.675));
  // 驾驶室腰线只沿左侧外壳延伸，右前门到驾驶位之间要留出真实的通道。
  metal(boxG(.095,.345,1.35,1.192,1.171,4.435));
  metal(loft([[4.92,1.24,.34,1.343],[5.16,1.24,.34,1.343],[5.296,1.14,.39,1.303]],.16));
  box(1.81,.56,8.81,0,.658,-.645);
  box(1.64,.333,1.3,.084,.544,4.409);
  box(2.48,1.345,8.53,0,1.99,-.84,0x14242f,8);
  box(2.24,1.018,.035,0,2.022,-5.292,0x14242f,8);
  box(1.58,.209,4.9,0,3.14,-.69,0xd6dce0);
  for (const z of [-2.18,-1.236,-.29,.654]) box(1.153,.02,.543,0,3.245,z,0x434f56);
  for (const side of [-1,1]) {
    const x=side*1.213;
    // 双侧轮拱和白色腰线。
    for (const [a,b] of [[-5.12,-3.86],[-2.74,2.64],[side>0 ? 3.76 : 4.92,5.12]])
      metal(boxG(.08,.693,b-a,x,.685,(a+b)/2));
    for (const z of [BUS_AXLES.rear,BUS_AXLES.front]) {
      const rows=Array.from({length:17},(_,i)=>{
        const a=i*Math.PI/16, y=.48+.55*Math.sin(a), f=z+.55*Math.cos(a);
        return [[side*1.25,y,f],[side*1.25,1.061,f],[side*.896,y,f]] as [number,number,number][];
      });
      metal(surface(rows.map(r=>r.slice(0,2)),side>0));
      part(surface(rows.map(r=>[r[0],r[2]]),side<0),0x11171d);
    }
    box(.035,.103,side>0 ? 10.212 : 8.87,x*1.023,1.164,side>0 ? 0 : -.675,rail);
    for (const z of [-4.86,-3.24,-1.62,0,1.62,3.24]) box(.065,1.349,.087,side*1.23,1.994,z);
    box(.036,.04,8.233,side*1.239,2.317,-.807);
    // 前门、驾驶室侧玻璃与立柱。
    box(.106,1.424,.123,side*1.186,1.981,3.448);
    if (side>0) {
      box(.075,1.382,.06,1.217,1.99,4.66);
      pane(surface([[[1.22,1.328,3.436],[1.22,2.68,3.436]],[[1.22,1.328,5.144],[1.22,2.68,5.066]]]));
      box(.082,.413,.058,1.178,1.205,4.67);
    } else {
      box(.07,1.35,.29,-1.216,1.994,3.601);
      box(.07,1.35,.22,-1.216,1.994,5.011);
    }
    part(boxG(.161,1.415,.166,side*1.181,1.996,5.147));
    // 后视镜支臂和镜片。
    box(.35,.055,.057,side*1.289,2.53,5.046);
    box(.051,.387,.057,side*1.423,2.36,5.046);
    box(.194,.433,.135,side*1.423,2.109,5.049);
    box(.164,.396,.018,side*1.423,2.109,4.978,0x6c8793,8);
    // 复式前灯、竖排尾灯、轮廓标示灯与尾部倒车灯。
    box(.452,.248,.081,side*.895,.723,5.265);
    box(.349,.085,.024,side*.895,.705,5.313,0xe6edf1,1);
    box(.387,.034,.027,side*.895,.795,5.314,0xe5f1ff,6);
    box(.177,.676,.077,side*1.038,.864,-5.261);
    box(.143,.364,.054,side*1.038,.97,-5.291,0xb22126,2);
    box(.143,.111,.054,side*1.038,.666,-5.291,0xadaeb0,4);
    for (const z of [-4.5,-1.2,1.2,5.016]) box(.022,.059,.091,side*1.255,.495,z,0xffae22,3);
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
  box(2.35,.256,.38,0,1.301,5.004,0x303941);
  box(.041,1.4,.045,-.883,1.981,4.748,0xebb538);
  box(.04,.04,.443,-.873,1.347,3.53,0xeab637);
  pane(surface([[[-1.166,2.68,5.178],[1.166,2.68,5.178]],
    [[-1.166,1.298,5.302],[1.166,1.298,5.302]]],true));
  for (const side of [-1,1])
    part(boxG(.821,.022,.036,0,0,0).rotateZ(.12).translate(.534*side,1.432,5.316));
  box(2.419,.444,.247,0,2.817,5.155);
  box(2.225,.074,.05,0,1.314,5.29);
  box(1.22,.102,.041,0,1.065,5.293);
  box(.788,.072,.019,0,2.817,-5.289,0x89171a,5);
  for (let i=0;i<4;i++) box(1.452,.037,.03,0,1.282-i*.084,-5.29);
  // 线路显示屏与远光分开，亮度随昼夜变化。
  const digits=['111101101101111','111001111100111','111100111101111'];
  for (const [i,n] of [1,0,2].entries()) {
    for (let k=0;k<15;k++) if (digits[n][k]==='1')
      box(.049,.043,.027,(i-1)*.243+(k%3-1)*.056,2.809+(2-Math.floor(k/3))*.053,5.283,0xf8a421,3);
  }
  trim.push(...plateParts('bus',true));
  shell=[joinPanels(paint),joinPanels(trim),joinPanels(glass)];
  return shell;
}
