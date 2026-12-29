// 可驾驶的小面包车。货厢和驾驶室分开，轮拱与车门留下实际的开口。
import * as THREE from 'three';
import { cabinLift } from './glass';
import { doorPanel, hinge, joinPanels } from './carDoor';
import { boxG, loft, surface, tag, type G } from './geometry';
import type { Shell } from './sedan';
import { plateParts } from './plates';
import { VAN_AXLES } from './vehicleSize';

let shell: Shell | undefined;
export function van(): Shell {
  if (shell) return shell;
  const paint: G[] = [], trim: G[] = [], windows: G[] = [];
  const metal = (g:G) => paint.push(tag(g,0xffffff));
  const part = (g:G, color=0x232931, lamp=0) => trim.push(tag(g,color,lamp));
  const pane = (g:G) => windows.push(tag(g,0x1c2a36,8+cabinLift('van')));
  // 货厢、顶棚、车头和仪表台前围。
  metal(loft([[-2.69,.828,.749,1.97],[-2.62,.928,.718,2.045],[-2.5,.95,.728,2.08],
    [.21,.95,.729,2.08],[.417,.926,.714,2.05]],.145));
  metal(loft([[-2.696,.828,.333,.816],[-2.634,.928,.241,.875],[-2.505,.934,.24,.882]],.18));
  part(boxG(1.284,.568,2.936,0,.481,-1.078));
  metal(loft([[.18,.899,1.923,2.078],[1.2,.875,1.905,2.035],[1.47,.848,1.901,1.978]],.28));
  metal(loft([[2.069,.916,.245,1.165],[2.28,.915,.264,1.052],[2.606,.853,.31,.913],[2.698,.727,.345,.816]],.23));
  part(boxG(1.5,.18,2.05,0,.332,1.312));
  part(boxG(1.745,1.52,.062,0,1.165,.423),0x333943);
  pane(surface([[[-.829,1.932,1.451],[.829,1.932,1.451]],[[-.893,1.133,2.131],[.893,1.133,2.131]]],true));
  const { front,rear } = VAN_AXLES;
  for (const s of [-1,1]) {
    const line = (a:number[], b:number[], r:number, body=false) => {
      const path = new THREE.LineCurve3(new THREE.Vector3(s*a[0],a[1],a[2]),new THREE.Vector3(s*b[0],b[1],b[2]));
      const g = new THREE.TubeGeometry(path,1,r,8);
      if (body) metal(g); else part(g);
    };
    // 门窗、A 柱、后视镜和把手。
    const a = [.848,1.935,1.449], b = [.909,1.117,2.139];
    pane(surface([[[.917*s,1.098,.394],[.889*s,1.941,.394]],[[.91*s,1.098,2.126],[.848*s,1.935,1.45]]],s < 0));
    doorPanel(windows.at(-1)!,s);
    line(a,b,.057,true);
    line([.923,1.11,.398],[.892,1.937,.398],.048,true);
    const start=trim.length;
    line([.919,1.108,.397],[.914,1.108,2.118],.024);
    line([.924,1.12,1.761],[.889,1.535,1.761],.016);
    line([.907,1.11,1.831],[1.051,1.241,1.823],.037);
    part(boxG(.15,.234,.123,s*1.055,1.284,1.821));
    part(boxG(.13,.201,.014,s*1.055,1.288,1.757),0x698194,8);
    part(boxG(.024,.045,.187,.949*s,.989,.612));
    for (let i=start;i<trim.length;i++) doorPanel(trim[i],s);
    part(boxG(.019,.056,2.618,.95*s,.744,-1.16));
    part(boxG(.014,.046,.221,.957*s,.988,.073));
    part(boxG(.012,.016,2.46,.951*s,1.733,-1.13),0x777a82);
    part(boxG(.021,.057,.97,.846*s,.221,.802));
    // 轮眉和深色内衬。车头前轮的转向不用带动整块车身。
    const lip: [number,number,number][] = [[.913*s,.237,.341],[.915*s,.237,front-.403]];
    for (const z of [front,rear]) {
      const arch: [number,number,number][] = [];
      for (let i=0;i<=20;i++) {
        const t = i*Math.PI/20;
        arch.push([.935*s,.34+.403*Math.sin(t),z-.403*Math.cos(t)]);
      }
      if (z === front) lip.push(...arch,[.917*s,.238,front+.403],[.902*s,.238,2.22]);
      else {
        const edge: [number,number,number][] = [[.928*s,.24,-2.56],[.924*s,.24,rear-.403],...arch,
          [.924*s,.24,rear+.403],[.915*s,.24,.36]];
        metal(surface(edge.map(([x,y,w]) => [[x,y,w],[.945*s,.863,w]]),s<0));
      }
      const path = new THREE.CatmullRomCurve3(arch.map(v=>new THREE.Vector3(...v)));
      part(new THREE.TubeGeometry(path,20,.024,5));
      part(surface(arch.map(([x,y,w]) => [[x,y,w],[s*.648,y,w]]),s>0));
      part(surface(arch.map(([,y,w]) => [[s*.648,.204,w],[s*.648,y,w]]),s<0));
    }
    metal(surface(lip.map(([x,y,z]) => [[x,y,z],[s*.936,.974,z],[s*.914,1.114,z]]),s<0));
    doorPanel(paint.at(-1)!,s,.34,hinge('van'));
    part(boxG(.05,.639,1.39,s*.867,.762,1.091));
    doorPanel(trim.at(-1)!,s);
    // 前后组合灯。
    part(boxG(.37,.157,.076,s*.64,.757,2.662));
    part(boxG(.3,.092,.073,s*.639,.771,2.679),0xf6f5e5,1);
    part(boxG(.336,.019,.078,s*.637,.809,2.684),0xffffff,6);
    part(boxG(.138,.512,.064,s*.785,.886,-2.676),0xb21924,2);
    part(boxG(.144,.087,.073,s*.785,.811,-2.681),0xc8d3de,4);
  }
  part(boxG(1.719,.165,.164,0,.373,-2.658));
  part(boxG(.017,1.373,.016,0,1.255,-2.694));
  part(boxG(.453,.04,.069,0,1.89,-2.665),0x8d0f20,5);
  part(boxG(1.462,.152,.141,0,.388,2.673));
  part(boxG(.941,.238,.053,0,.653,2.692));
  for (let i=0;i<3;i++) part(boxG(.902,.015,.04,0,.584+i*.061,2.712),0x6f818c);
  trim.push(...plateParts('van',true));
  shell = [joinPanels(paint),joinPanels(trim),joinPanels(windows)];
  return shell;
}
