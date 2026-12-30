// 乘用车车身。+Z 向前，轮胎、车灯和车窗与车流共用造型，驾驶时再补齐舱内结构。
import * as THREE from 'three';
import { cabinLift } from './glass';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { plateParts } from './plates';
import { CAR_AXLES, CAR_SIZE } from './vehicleSize';
import { boxG, loft, surface, tag, type G } from './geometry';
import { across, sparseAcross, carEnd, contour, JOIN, sideInset, tailTip } from './carEnds';
import { profiles, type Passenger, type Point as P } from './carDesign';
import { fixedWheels, simpleWheels } from './carWheels';
import { doorPanel, hinge, joinPanels } from './carDoor';
export { alloyWheel } from './carWheels';

const CHROME=0xb3bdc4, TRIM=0x141b23, GLASS=0x1d2d3c, WHITE=0xffffff, SEAM=0x38434c;
const AXLE=CAR_AXLES.front, R=.389;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
export type Shell = [paint:G,trim:G,windows:G];
const sillOf=(type:'sedan'|'suv'|'taxi')=>type==='suv' ? .198 : .163;
// 中距离车身只取门槛、下沿、腰线和窗台四道。
const LEAN=[0,2,6,contour.length-1];
const shells=new Map<Passenger,Shell>();
const fleet=new Map<Passenger,[G,G]>(), simplified=new Map<Passenger,[G,G]>();

export function sedan(suv=false): Shell {
  return driverShell(suv ? 'suv' : 'sedan');
}

export function driverShell(model: Passenger): Shell {
  let shell=shells.get(model);
  if (!shell) shells.set(model,shell=build(model,'driver'));
  return shell;
}

export function streetShell(model: Passenger, medium=false): [G,G] {
  const cache=medium ? simplified : fleet;
  let shell=cache.get(model);
  if (!shell) {
    const [paint,trim,panes]=build(model,medium ? 'medium' : 'near');
    const tyres=medium ? simpleWheels : fixedWheels;
    shell=[paint,mergeGeometries([trim,panes,...tyres(profiles[model].wheel)])!];
    cache.set(model,shell);
  }
  return shell;
}

function beltLine(model: Passenger) {
  const shape=profiles[model], sport=model==='sport' || model==='coupe';
  const [rearH,hip,mid,fin,frontH]=shape.shoulder, width=CAR_SIZE[shape.type][1];
  const sections: P[]=[
    [-JOIN,width-.03,rearH],[-1.89,width-.004,mix(rearH,hip,.61)],[-AXLE,width,hip],
    [-.92,width-(sport ? .026 : .014),mix(hip,mid,.46)],[-.18,width-(sport ? .035 : .017),mid],
    [.73,width-.019,mix(mid,fin,.69)],[1.14,width-.008,mix(mid,fin,.91)],[AXLE,width-.004,fin],
    [1.871,width-.013,mix(fin,frontH,.56)],[JOIN,width-.037,frontH],
  ];
  function belt(z:number) {
    let i=1;
    while (i<sections.length-1 && sections[i][0]<z) i++;
    const [z0,w0,h0]=sections[i-1], [z1,w1,h1]=sections[i], t=(z-z0)/(z1-z0);
    return {w:mix(w0,w1,t),h:mix(h0,h1,t)};
  }
  return {sections,belt,width,sport};
}

const handleZ=(model: Passenger)=>profiles[model].roof[5][0]+.174;
export function frontHandle(model:Passenger) {
  const z=handleZ(model), {w,h}=beltLine(model).belt(z);
  const inset=sideInset(1-.091/(h-sillOf(profiles[model].type)));
  return new THREE.Vector3(w+.009-inset,h-.091,z);
}

function build(model: Passenger, level: 'driver'|'near'|'medium'): Shell {
  const driving=level==='driver', detail=level!=='medium';
  const US=detail ? across : sparseAcross;
  const shape=profiles[model], suv=shape.type==='suv', taxi=model==='taxi';
  const tall=model==='suv' || taxi;
  const satin=model==='sedan' || tall, sill=sillOf(shape.type);
  const paint: G[]=[], trim: G[]=[], windows: G[]=[];
  const metal=(g:G)=>paint.push(tag(g,WHITE));
  const part=(g:G,c=TRIM,lamp=0)=>trim.push(tag(g,c,lamp));
  // 车流在玻璃标记的小数位保留座舱相对高度，用于在车窗里投影头枕和靠背。
  const lift=driving ? 0 : cabinLift(shape.type);
  const pane=(g:G,rear=false)=>windows.push(tag(g,GLASS,(rear ? 9 : 8)+lift));
  const box=(w:number,h:number,d:number,x:number,y:number,z:number,c=TRIM,lamp=0)=>part(boxG(w,h,d,x,y,z),c,lamp);
  const {sections,belt,width,sport}=beltLine(model);
  const end=(z:number): P=>[z,belt(z).w-.054,belt(z).h];
  const cab=[end(shape.rear),...shape.roof,end(shape.front)];
  const crown=(w:number,h:number,z:number,r:number)=>US.map((u):P=>[w*u,h+r*(1-u*u),z]);
  const cap=(z:number)=>{
    const {w,h}=belt(z);
    return crown(w-.054,h,z,.046);
  };
  const roof=cab.map(([z,w,h],i)=>crown(w,h,z,i>2 && i<9 ? .056 : .046));
  const cuts=new Set([...sections.map(p=>p[0]),shape.front,shape.rear]);
  const post=cab[6][0], pivot=hinge(shape.type);
  if (driving) { cuts.add(post); cuts.add(pivot); }
  const steps=driving ? 22 : detail ? 14 : 6;
  for (const a of [-AXLE,AXLE]) {
    for (let i=0;i<=steps;i++) cuts.add(a+R*Math.cos(i*Math.PI/steps));
    for (const sign of [-1,1]) cuts.add(a+sign*.404);
  }
  const zs=[...cuts].sort((a,b)=>a-b).filter((v,i,all)=>!i || v-all[i-1]>.0001);
  const ends=[false,true].map(front=>{
    const z=front ? JOIN : -JOIN, {w,h}=belt(z);
    const deck=sections.map(p=>p[0]).filter(z=>front ? z>shape.front : z<shape.rear);
    if (front) deck.unshift(shape.front); else deck.push(shape.rear);
    const corner=carEnd(model,front,w,h,sill,deck.map(cap),paint,trim,detail);
    // 两条冲压筋沿引擎盖收向车头。
    if (front && detail) for (const side of [-1,1]) {
      const ridge=deck.map(z=>{
        const {w,h}=belt(z), t=(z-shape.front)/(JOIN-shape.front), u=side*mix(.855,.61,t);
        return [-.025,0,.04].map((du):P=>[(w-.054)*(u+du),h+.046*(1-(u+du)**2)+(du ? .001 : .011),z]);
      });
      metal(surface(ridge,true));
    }
    return corner;
  });
  box(1.43,.105,4.29,0,sill+.032,0);
  for (const s of [-1,1]) {
    const door=(list:G[],lo=-Infinity,hi=Infinity)=>{
      if (driving) doorPanel(list.at(-1)!,s,lo,hi);
    };
    function side(z:number): P[] {
      const {w,h}=belt(z), d=Math.abs(Math.abs(z)-AXLE);
      const low=d>R+.00001 ? sill : .335+Math.sqrt(Math.max(0,R*R-d*d));
      const arch=THREE.MathUtils.smoothstep(low,sill,.43);
      return contour.map(([inset,t],i)=>{
        const flare=i<5 ? mix(inset,i===1 ? -.005 : .002,arch) : inset;
        // 轮拱上方只把被切到的截线往上推，腰线尽量保持平直。
        return [(w-flare)*s,Math.max(mix(sill,h,t),low+t*.11),z];
      });
    }
    // 某一高度上的侧面 X 坐标，供贴在车侧的零件使用。
    const skin=(z:number,y:number,off:number)=>{
      const {w,h}=belt(z);
      return s*(w-sideInset((y-sill)/(h-sill))+off);
    };
    const rows=zs.map(side);
    const flank=[...ends[0](s),...rows,...ends[1](s).reverse()];
    // 近景在腰线处拆开法线，折边才清楚。
    for (const rows of detail ? [flank.map(r=>r.slice(0,7)),flank.map(r=>r.slice(6))] : [flank.map(r=>LEAN.map(i=>r[i]))]) {
      metal(surface(rows,s<0));
      door(paint,post,pivot);
    }
    for (const a of [-AXLE,AXLE]) {
      const edge=rows.filter(r=>Math.abs(r[0][2]-a)<.405);
      // 折回的轮眉、上方的弧形内衬和内侧封板，低机位或转向时也看不到穿透车厢的空隙。
      part(surface(edge.map(([[x,y,z]]):P[]=>[[x,y,z],[.638*s,y,z]]),s>0),0x12151a);
      part(surface(edge.map(([[,y,z]]):P[]=>[[.638*s,.15,z],[.638*s,y,z]]),s<0),0x0e1116);
      if (detail) part(surface(edge.map(([[x,y,z],[x1,y1]]):P[]=>[
        [x+.002*s,y,z],[x1+.002*s,Math.min(y+(suv ? .038 : .013),y1),z]]),s<0),suv ? TRIM : SEAM);
    }
    // 前后唇从保险杠转角接到轮拱。
    if (detail) for (const e of [-1,1]) {
      const lip=[AXLE+.404,JOIN].map(z=>[0,e<0 ? .066 : .055].map((t):P=>{
        const y=mix(sill,belt(e*z).h,t);
        return [skin(e*z,y,.006),y-(t ? 0 : .004),e*z];
      }));
      part(surface(lip,s*e<0));
    }
    // 门窗下缘和车顶边缘之间做连续的侧玻璃，D 柱和前风挡边框盖住切口。
    const edge=(i:number,k:number,offset=0): P=>{
      const [z,width,y]=cab[i], {w,h}=belt(z);
      return [s*(mix(w-.054,width,k)+offset),mix(h,y,k),z];
    };
    const panel=(i:number,j:number,a=0,b=1,off=0,inside=false)=>surface(cab.slice(i,j+1).map(
      (_,p)=>[edge(i+p,a,off),edge(i+p,b,off)]),(s<0)!==inside);
    metal(panel(0,2));
    pane(panel(2,6),true);
    pane(panel(6,10));
    door(windows);
    metal(panel(10,11));
    if (driving) {
      part(surface(cab.map(([z],i)=>[[.838*s,.252,z],edge(i,0)]),s>0));
      door(trim,post,cab[10][0]);
      // 开门后露出的内侧门板厚度与扶手。
      const h=belt(post).h;
      box(.075,h-.26,.047,(width-.066)*s,.13+h/2,post+.023);
      door(trim);
      box(.07,.065,.46,(width-.13)*s,h-.224,post+.35,0x383f46);
      door(trim);
      part(panel(0,2,0,1,0,true));
      part(panel(10,11,0,1,0,true));
    }
    if (detail) {
      part(panel(2,10,0,.087,.006));
      door(trim,post);
      part(panel(2,10,.906,1,.008));
      if (satin) { part(panel(2,10,.008,.036,.009),CHROME); door(trim,post); }
    }
    const frame=cab.map((_,i):P[]=>{
      const [x,y,z]=edge(i,1);
      return [[x+.01*s,y-.022,z], [x+.008*s,y+.006,z], [x-.043*s,y+.01,z]];
    });
    metal(surface(detail ? frame : frame.map(r=>[r[0],r[2]]),s<0));
    if (driving) {
      // 外侧门框背面会被剔除。驾驶位可见的顶衬和 A 柱沿同一条玻璃边界向舱内折回。
      const lining=cab.map(([z,w,h]):P[]=>[
        [s*(w+.004),h-.014,z],[s*(w-.017),h-.043,z],[s*(w-.054),h-.022,z],
        [s*(w-.062),h+.003,z],[s*w,h+.004,z],[s*(w+.004),h-.014,z],
      ]);
      part(surface(lining,s>0),0x292d34);
      part(surface(lining.slice(7).map(row=>row.slice(1,3)),s>0).translate(-s*.002,-.002,-.002),0x55585f);
      part(panel(9,10,0,.18,-.008,true));
    }
    for (const i of tall ? [2,3,6,10] : [2,6,10]) {
      const breadth=i===6 ? .055 : .027;
      const column=[-breadth,breadth].map(dz=>[0,1].map((k):P=>{
        const [x,y,z]=edge(i,k,.013);
        return [x,y,z+dz];
      }));
      part(surface(column,s<0));
      if (driving) part(surface(column,s>0));
    }
    if (tall) {
      const pillar=[[-.016,.064],[.056,.145]].map(([lower,upper]):P[]=>{
        const a=edge(3,0,.017),b=edge(3,1,.017);
        return [[a[0],a[1],a[2]+lower],[b[0],b[1],b[2]+upper]];
      });
      metal(surface(pillar,s<0));
    }

    if (taxi) {
      // 蓝色车腰下的白色大门板，随车身收分，不盖住轮拱开口。
      const livery=rows.filter(r=>Math.abs(r[0][2])<1.03);
      const white=detail ? [1,2,3,4] : LEAN.slice(0,3);
      part(surface(livery.map(r=>white.map(i=>{
        const [x,y,z]=r[i];
        return [x+s*.004,y,z] as P;
      })),s<0),0xf4f6f8);
      door(trim,post,pivot);
      if (detail) part(surface(livery.map(r=>[r[4],r[5]].map(([x,y,z]):P=>[x+s*.004,y,z])),s<0),0x219dc2);
      if (detail) door(trim,post,pivot);
    }
    if (!detail) {
      metal(boxG(.224,.09,.154,(width+.067)*s,belt(.734).h+.085,.738));
      box(.048,.062,2,(width-.041)*s,sill+.022,0);
      for (const z of [-.945,handleZ(model)]) {
        const {h}=belt(z);
        part(surface([z-.086,z+.086].map(v=>[[skin(z,h-.119,.008),h-.119,v],[skin(z,h-.088,.008),h-.088,v]]),s<0),SEAM);
      }
      continue;
    }
    // 充电口或油箱盖沿后翼子板铺设，避开后门和轮拱。
    if (s===(sport ? 1 : -1) && !taxi) {
      const port=[-1.84,-1.827,-1.692,-1.676].map((z,i)=>{
        const {h}=belt(z), d=i===0 || i===3 ? .024 : .046;
        return [[skin(z,h-.09-d,.004),h-.09-d,z],[skin(z,h-.09+d,.004),h-.09+d,z]] as P[];
      });
      part(surface(port,s<0),SEAM);
      metal(surface(port.map(([a,b],i)=>{
        const dz=i===0 ? .006 : i===3 ? -.006 : 0;
        return [[a[0]+s*.002,a[1]+.006,a[2]+dz],[b[0]+s*.002,b[1]-.006,b[2]+dz]];
      }),s<0));
    }
    // 门板切缝逐段落在实际侧面上，后门沿着轮拱上缘收进。把手下沿有窄阴影。
    for (const z of [-1.155,cab[6][0],.937]) {
      const seam=[-.0045,.0045].map(dz=>contour.slice(1).map((_,k):P=>{
        const i=k+1;
        const t=contour[i][1], w=z+dz+(z<-1 ? Math.max(0,.848-t)*.302 : -.04*(1-t));
        const [x,y]=side(w)[i];
        return [x+s*.005,y,w];
      }));
      part(surface(seam,s<0),SEAM);
    }
    for (const z of [-.945,cab[6][0]+.174]) {
      const {h}=belt(z), x=skin(z,h-.091,0), chrome=model==='suv';
      box(.013,.039,.183,x,h-.099,z,TRIM);
      if (z>post) door(trim);
      const handle=boxG(.02,.021,.161,x+.009*s,h-.091,z);
      if (chrome) part(handle,CHROME); else metal(handle);
      if (z>post) door(chrome ? trim : paint);
    }
    // 侧裙、外后视镜的底座、镜壳、镜片和转向灯。
    box(.06,suv ? .102 : .054,2.043,(width-.049)*s,sill+.018,0);
    box(.016,.012,1.975,(width-.017)*s,sill+(suv ? .071 : .046),0,satin ? CHROME : SEAM);
    const my=belt(.734).h+.105, mx=width+.068;
    const m0=trim.length, m1=paint.length;
    // 支臂从门上的三角座斜向伸入镜壳，镜面向驾驶位内收。
    part(new THREE.CylinderGeometry(.027,.046,.226,8).rotateZ(-s*.94).translate((width-.029)*s,my-.078,.725));
    const mirror=(g:G)=>g.scale(.86,1.08,1).rotateY(s*.387).translate(mx*s,my,.72);
    const n=driving ? 20 : 10;
    part(mirror(loft([[-.079,.116,-.061,.043],[-.043,.129,-.066,.044],[.052,.114,-.055,.024]],.63,n)));
    const shell=mirror(loft([[-.055,.126,-.032,.05],[.012,.137,-.037,.062],[.081,.103,-.029,.041],
      [.106,.067,-.018,.013]],.68,n));
    if (model==='coupe' || model==='crossover') part(shell); else metal(shell);
    part(mirror(loft([[-.082,.104,-.051,.035],[-.078,.108,-.052,.036]],.54,n)),0x8196a6,8);
    part(mirror(boxG(.151,.011,.017,0,-.011,.101)),0xd9e5ea);
    if (driving) {
      for (let i=m0;i<trim.length;i++) doorPanel(trim[i],s);
      for (let i=m1;i<paint.length;i++) doorPanel(paint[i],s);
    }
    if (sport) {
      // 前轮后方的侧导流口。
      part(surface([.791,.874,.936].map((z,i)=>{
        const {w,h}=belt(z), k=[.045,.116,.18][i];
        return [[(w+.003)*s,h-.173-k,z],[(w+.007)*s,h-.149,z]];
      }),s<0));
    }
    // 尾灯在后翼子板的延伸段也参与刹车。
    const [,lo,hi]=tailTip(model);
    const tail=[-JOIN,-2.01,-1.895,-1.812].map((z,i)=>{
      const {h}=belt(z), y=mix(sill,h,(lo+hi)*.5+.016*i);
      const r=[(hi-lo)*(h-sill)/2,.023,.014,.002][i];
      return [y-r,y+r].map((v):P=>[skin(z,v,i ? .009 : .017),v,z]);
    });
    part(surface(tail,s<0),0xcd1321,2);
    if (model==='suv') {
      const rail=[[-1.723,1.605],[-1.489,1.676],[-.132,1.698],[.293,1.603]];
      part(surface(rail.map(([z,y])=>[[s*.61,y-.03,z],[s*.61,y,z]]),s<0),CHROME);
      part(surface(rail.map(([z,y])=>[[s*.584,y,z],[s*.61,y,z]]),s>0),SEAM);
    }
  }
  // 前后玻璃、车顶和高位制动灯共用截线。封好从司机座位能看到的内表面。
  const rearTop=tall ? 3 : 4;
  pane(surface(roof.slice(0,rearTop+1),true),true);
  pane(surface(roof.slice(8),true));
  if (model==='sedan' || taxi) metal(surface(roof.slice(rearTop,9),true));
  else {
    metal(surface(roof.slice(rearTop,6),true));
    part(surface(roof.slice(5,8),true),0x182730,8);
    metal(surface(roof.slice(7,9),true));
  }
  if (driving) {
    part(surface(roof.slice(rearTop,9)));
    for (const front of [false,true]) {
      const edge=front ? roof.at(-1)! : roof[0];
      const row=(y:number,z:number)=>edge.map(([x]):P=>[x,y,z]);
      const top=front ? (suv ? .994 : .838) : .89, z=front ? .804 : -1.053;
      part(surface([edge,row(top,z),row(.239,z)],!front));
    }
  }
  const [z,w,h]=cab[rearTop];
  // 挡风玻璃边缘的黑色陶瓷带、雨刷与高位制动灯沿玻璃弧度铺设。
  const onGlass=(i:number,t:number,u:number,off:number): P=>{
    const at=(j:number)=>{
      const row=roof[j];
      let k=1;
      while (k<US.length-1 && US[k]<u) k++;
      const f=(u-US[k-1])/(US[k]-US[k-1]);
      return row[k].map((v,a)=>mix(row[k-1][a],v,f));
    };
    const a=at(i), b=at(i+1);
    return [mix(a[0],b[0],t),mix(a[1],b[1],t)+off,mix(a[2],b[2],t)+(i<5 ? -off : off)];
  };
  const band=(i:number,t0:number,t1:number,us:number[],off:number,c=TRIM,lamp=0)=>
    part(surface([t0,t1].map(t=>us.map(u=>onGlass(i,t,u,off))),true),c,lamp);
  if (detail) {
    band(10,.81,1,US,.004);
    band(8,0,.1,US,.003);
    band(rearTop-1,.77,1,US,.005);
  }
  if (detail) for (const side of [-1,1]) {
    const blade=[0,.38,.74,1].map(t=>{
      const u=(side<0 ? -.895 : -.015)+t*.794;
      return [onGlass(10,.837-.126*t,u,.011),onGlass(10,.898-.126*t,u,.011)];
    });
    part(surface(blade));
  }
  if (tall || model==='coupe') {
    const depth=tall ? .292 : .175;
    if (!detail) box(1.23,.045,depth,0,h+.042,z-depth/2,0x202630);
    else metal(loft([[z-depth,w-.121,h+.017,h+.063],[z,w-.065,h+.024,h+.082],
      [z+.157,w-.092,h+.038,h+.064]],.4,12));
    box(.523,.024,.021,0,h+.042,z-depth,0x710615,5);
  } else {
    band(rearTop-1,.784,.937,[-.353,0,.353],.009,0x760c12,5);
  }
  const top=cab[6][2]+.056;
  if (taxi && detail) roofSign(trim,top);
  else if (taxi) box(.58,.151,.265,0,top+.061,-.2,0xe8f1ff,3);
  else if (detail && (satin || sport)) {
    const [finZ,,finY]=cab[5];
    metal(loft([[finZ-.205,.019,finY+.035,finY+.113],[finZ-.142,.031,finY+.039,finY+.092],
      [finZ-.02,.012,finY+.042,finY+.058]],.59,8));
  }
  trim.push(...plateParts(shape.type,driving));
  grounded(paint,sill);
  if (driving) return [joinPanels(paint),joinPanels(trim),joinPanels(windows)];
  return [mergeGeometries(paint)!,mergeGeometries(trim)!,mergeGeometries(windows)!];
}

// 车身下缘照不到天光，越靠近路面越暗。写进顶点颜色，近景、中景和驾驶车同样生效。
export function grounded(paint:G[],sill:number) {
  for (const {attributes:{position,color}} of paint) for (let i=0;i<position.count;i++) {
    const k=mix(.66,1,THREE.MathUtils.smoothstep(position.getY(i),sill-.03,sill+.36));
    color.setXYZ(i,color.getX(i)*k,color.getY(i)*k,color.getZ(i)*k);
  }
}

// 车顶灯箱的前后两面用同一组笔画拼出 TAXI，背面也能正读。
function roofSign(parts:G[],y:number) {
  parts.push(tag(loft([[-.336,.256,y-.022,y+.122],[-.293,.309,y-.027,y+.147],
    [-.111,.309,y-.027,y+.147],[-.066,.256,y-.022,y+.122]],.26,12),0xe4ebed));
  for (const s of [-1,1]) {
    const face=-.201+s*.139;
    parts.push(tag(boxG(.491,.119,.02,0,y+.061,face),0x102025));
    const stroke=(x:number,bottom:number,w:number,h:number,slant=0)=>{
      const row=(t:number):P[]=>[-1,1].map(k=>[s*(x+k*w/2+slant*t),y+bottom+h*t,face+s*.012]);
      parts.push(tag(surface([row(0),row(1)]),0xc5fbe8,3));
    };
    stroke(-.153,.086,.083,.018); stroke(-.153,.016,.018,.073);
    stroke(-.087,.016,.018,.088,.03); stroke(-.028,.016,.018,.088,-.03); stroke(-.057,.042,.05,.016);
    stroke(.019,.016,.022,.088,.061); stroke(.08,.016,.022,.088,-.061);
    stroke(.148,.016,.022,.088); stroke(.148,.016,.068,.014); stroke(.148,.09,.068,.014);
  }
}
