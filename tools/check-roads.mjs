// 全图实车检查。手动运行 npm run check:roads，同时加载所有通行区域的栅格和碰撞体。
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const vite = await createServer({
  configFile:false,appType:'custom',server:{middlewareMode:true,hmr:false,watch:null,ws:false},
  optimizeDeps:{noDiscovery:true},
});
const load = path=>vite.ssrLoadModule('/src/world/'+path+'.ts');
const {City,CAR_KINDS,K,Surf} = await load('city');
const {deckHeight,laneCount,laneEdges} = await load('roadShape');
const {clipDeck} = await load('walkways');
const {buildTile,deckMesh} = await load('tilegen');
const {Solids} = await load('solids');
const {VehicleBody,VehicleContacts} = await load('vehiclePhysics');
const {CAR_AXLES,BUS_AXLES} = await load('vehicleSize');
const {Contact} = await load('collision');
const {Nav} = await load('nav');
await vite.close();

const read = name=>readFileSync(new URL('../public/map/'+name,import.meta.url)).buffer;
const city = City.from(read('city.json'),read('terrain.bin'),read('tiles.bin'),false);
const cars = city.roads.filter(r=>r.kind<CAR_KINDS);
const walls = new Solids(city), objects = new Solids(city), nav = new Nav(city);
const body = new VehicleBody(), hit = new Contact(), buildings = new VehicleContacts();
const junctions = new Map(), errors = new Map(), near = new Set();
const round = n=>Math.round(n*100)/100;
const carTracks = [0,-CAR_AXLES.halfTrack,CAR_AXLES.halfTrack];
const busTracks = [...carTracks,-BUS_AXLES.halfTrack,BUS_AXLES.halfTrack];
let lanes=0, length=0, stations=0, wheels=0, seams=0, tileEdges=0, barriers=0, railings=0;
function issue(reason,r,x,z,value,other='') {
  const key = reason+'/'+r.id+'/'+other, old = errors.get(key);
  if (!old || value>old.value) errors.set(key,{reason,road:r.id,name:r.name,x:round(x),z:round(z),value,other});
}
for (const r of cars) for (let i=1; i<r.n.length; i+=2)
  junctions.set(r.n[i],(junctions.get(r.n[i]) ?? 0)+1);

// 车轮未必经过步道伸进路肩的尖角。逐个检查真实步道三角形与相邻桥面的相交部分。
function checkPaving(r,mesh) {
  if (!mesh) return;
  const {idx,pos:p,surf} = mesh;
  for (let i=0; i<idx.length; i+=3) {
    if (surf[idx[i]]!==Surf.Path) continue;
    const a=3*idx[i], b=3*idx[i+1], c=3*idx[i+2];
    const x=p[a], z=p[a+2], u=p[b], v=p[b+2], s=p[c], t=p[c+2];
    const det=(u-x)*(t-z)-(v-z)*(s-x);
    if (Math.abs(det)<1e-5) continue;
    const x0=Math.min(x,u,s), z0=Math.min(z,v,t), x1=Math.max(x,u,s), z1=Math.max(z,v,t);
    near.clear();
    for (const d of city.dGrid.near(x0,z0,x1,z1,near)) {
      if (city.roads[d.road].kind>=CAR_KINDS || d.box[0]>x1 || d.box[1]>z1 || d.box[2]<x0 || d.box[3]<z0) continue;
      const poly = clipDeck([x,z,u,v,s,t],d);
      if (poly.length<6) continue;
      let area=0, low=Infinity, high=-Infinity;
      for (let j=0,k=poly.length-2; j<poly.length; k=j,j+=2) {
        const dx=poly[j]-x, dz=poly[j+1]-z;
        area+=(poly[k]-x)*dz-(poly[k+1]-z)*dx;
        const y = deckHeight(d,poly[j],poly[j+1]);
        if (y===null) continue;
        const b1=(dx*(t-z)-dz*(s-x))/det, b2=((u-x)*dz-(v-z)*dx)/det;
        const diff=p[a+1]+b1*(p[b+1]-p[a+1])+b2*(p[c+1]-p[a+1])-y;
        low=Math.min(low,diff);
        high=Math.max(high,diff);
      }
      // 边界裁剪的浮点残片不足 10 平方厘米。更高一层的天桥须留足车身与桥板净空。
      if (Math.abs(area)>.002 && high>=-.005 && low<3.75)
        issue('步道与桥面重叠',city.roads[d.road],x,z,Math.abs(area)/2,r.id);
    }
  }
}

for (let i=0; i<city.decks.length; i++) {
  const r = city.roads[city.decks[i].road], mesh = deckMesh(city,[i],0,0);
  walls.addBarriers(mesh.barriers);
  barriers+=mesh.barriers.length/8;
  if (r.kind<CAR_KINDS) continue;
  checkPaving(r,mesh.deck);
  // 金属扶手是渲染网格，单独把底边加入检查用的碰撞索引。
  if (!mesh.rail) continue;
  const p=mesh.rail.pos, lines=[];
  for (let j=0; j<p.length; j+=12) lines.push(...p.subarray(j,j+6),.045,1.1);
  walls.addBarriers(Float32Array.from(lines));
  railings+=lines.length/8;
}
for (let t=0; t<city.nx*city.nz; t++) {
  const x=city.bounds[0]+t%city.nx*city.tile, z=city.bounds[1]+Math.floor(t/city.nx)*city.tile;
  if (![...city.roadsIn(x-10,z-10,x+city.tile+10,z+city.tile+10)].some(id=>city.roads[id].kind<CAR_KINDS)) continue;
  const out=buildTile(city,t);
  city.raster.set(t,out.raster);
  objects.add(out,x,z);
}
console.log('已加载',city.raster.size,'个车行街区，防撞墙',barriers,'段，步道扶手',railings,'段');

const q = {}, middle = {};
function pose(r,s,dir,off,wide,out=q) {
  nav.pose(r,s,dir,off,out,wide);
  const raised = Number.isFinite(out.y);
  if (!raised) out.y=city.ground(out.x,out.z);
  return raised;
}
function clearance(r,x,y,z) {
  let top = y;
  for (const d of city.dGrid.at(x,z)) {
    const h = deckHeight(d,x,z);
    if (h===null || h<=y) continue;
    const gap=h-y, walk=city.roads[d.road].kind>=CAR_KINDS;
    if (gap>.16 && gap<(walk ? 3.75 : 4.1)) issue('路面重叠或净空不足',r,x,z,gap,d.road);
    if (gap<=.75) top=Math.max(top,h);
  }
  return top;
}

// 街区的裁切点不应被轮廓简化抹掉。检查行车轨迹穿过街区边界时，两侧是否都只有沥青。
function checkTileEdges(r,a,b) {
  if (Number.isFinite(a.y)) return;
  const size=city.tile;
  for (const axis of ['x','z']) {
    const origin=city.bounds[axis==='x' ? 0 : 1], lo=Math.min(a[axis],b[axis]), hi=Math.max(a[axis],b[axis]);
    for (let cut=origin+Math.ceil((lo-origin)/size)*size; cut<hi; cut+=size) {
      const t=(cut-a[axis])/(b[axis]-a[axis]);
      for (const eps of [-.0001,.0001]) {
        const x=axis==='x' ? cut+eps : a.x+(b.x-a.x)*t, z=axis==='z' ? cut+eps : a.z+(b.z-a.z)*t;
        const id=city.tileOf(x,z);
        if (id<0) continue;
        const u=x-city.bounds[0]-id%city.nx*size, v=z-city.bounds[1]-Math.floor(id/city.nx)*size;
        const mask=city.blocks.materialMask(id,city.raster.get(id),u,v);
        tileEdges++;
        if (mask!==(1<<Surf.Road)) issue('街区边界沥青断裂或重叠',r,x,z,mask ?? 0,id);
      }
    }
  }
}

// 规则采样可能漏掉窄于采样间距的桥板尖角。求实际行车轨迹与四条边的交点，在两侧各测五毫米。
function checkSeams(r,dir,off,{at,run,spans}) {
  const a=nav.pose(r,at+.00001,dir,off,{}), b=nav.pose(r,at+run-.00001,dir,off,{});
  checkTileEdges(r,a,b);
  if (!spans.length) return;
  const dx=b.x-a.x, dz=b.z-a.z, len=Math.hypot(dx,dz);
  if (len<.01) return;
  const height = t=>{
    pose(r,at+.00001+(run-.00002)*t,dir,off,false);
    return clearance(r,q.x,q.y,q.z);
  };
  for (const d of spans) {
    if (d.box[0]>Math.max(a.x,b.x) || d.box[1]>Math.max(a.z,b.z) ||
        d.box[2]<Math.min(a.x,b.x) || d.box[3]<Math.min(a.z,b.z)) continue;
    for (const [p,v] of [[d.a0,d.b0],[d.a1,d.b1],[d.a0,d.a1],[d.b0,d.b1]]) {
      const ux=v[0]-p[0], uz=v[2]-p[2], det=dx*uz-dz*ux;
      if (Math.abs(det)<1e-6) continue;
      const x=p[0]-a.x, z=p[2]-a.z, t=(x*uz-z*ux)/det, w=(x*dz-z*dx)/det;
      if (t<=0 || t>=1 || w<0 || w>1) continue;
      const eps=Math.min(.005/len,t*.98,(1-t)*.98);
      if (eps<1e-6) continue;
      const step=Math.abs(height(t-eps)-height(t+eps));
      seams++;
      if (step>.05) issue('桥板边缘台阶',r,q.x,q.z,step,d.road);
    }
  }
}

function contacts(r,dir,s,off,nearDeck,type) {
  if (type!=='sedan' && r.oneway && r.lanes===1 && r.shoulder) pose(r,s,dir,off,true);
  const {x,y,z,ux,uz}=q;
  body.set(type,q,Math.atan2(ux,uz),0);
  if (nearDeck && walls.vehicleContact(body,hit)) issue(type+' 擦护栏',r,x,z,hit.depth);
  // 尽头车库的墙应当挡车，只有车头越过封闭终点才撞墙不算通道受阻。
  const dead = r.kind===K.service && ((s<body.hl && junctions.get(r.n[1])===1) ||
    (s>r.len-body.hl && junctions.get(r.n.at(-1))===1));
  if (!dead && buildings.wallContact(body,city,hit)) issue(type+' 擦建筑',r,x,z,hit.depth);
  const prop = objects.vehicleContact(body,hit);
  if (!prop) return;
  // 住宅街道有平行停靠的车辆。检验是否保留了供车辆绕行的中间通道。
  if (prop.car && r.kind>=K.residential && r.kind<=K.living && Math.abs(ux*prop.ux+uz*prop.uz)>.93) {
    pose(r,s,dir,0,false,middle);
    body.set(type,middle,Math.atan2(ux,uz),0);
    if (!objects.vehicleContact(body,hit)) return;
  }
  issue(type+(prop.car ? ' 车位挡路' : ' 路旁设施挡路'),r,x,z,hit.depth);
}

for (const r of cars) {
  const cu = nav.cumOf(r);
  const grade = r.kind<=K.secondary || r.kind>=K.motorwayLink ? .115 : r.kind===K.service ? .215 : .175;
  const segments = [];
  for (let j=1; j<cu.length; j++) {
    const k=j*2, p=r.p, pad=r.w+5, run=cu[j]-cu[j-1];
    if (run<.001) continue;
    near.clear();
    city.dGrid.near(Math.min(p[k-2],p[k])-pad,Math.min(p[k-1],p[k+1])-pad,
      Math.max(p[k-2],p[k])+pad,Math.max(p[k-1],p[k+1])+pad,near);
    segments.push({at:cu[j-1],run,nearDeck:near.size>0,spans:[...near]});
  }
  for (const dir of [1,-1]) for (let lane=0; lane<laneCount(r,dir); lane++) {
    lanes++;
    length+=r.len;
    const [left,right] = laneEdges(r,dir,lane), off=(left+right)/2;
    for (const track of r.kind<=K.tertiary ? busTracks : carTracks) {
      let px,pz,prev,wasDeck;
      for (const segment of segments) {
        const {at,run,nearDeck}=segment;
        checkSeams(r,dir,off+track,segment);
        const count = Math.ceil(run/(nearDeck ? .25 : .65));
        // 断面两侧都要量，尤其是只有十几厘米长的短折线。
        for (let i=0; i<=count; i++) {
          const s=at+(i===0 ? .00005 : i===count ? run-.00005 : i*run/count);
          const raised=pose(r,s,dir,off+track,false), {x,y,z}=q;
          if (city.tileOf(x,z)<0) { prev=undefined; continue; }
          const top=nearDeck ? clearance(r,x,y,z) : y;
          if (prev!==undefined) {
            const dist=Math.hypot(x-px,z-pz), delta=Math.abs(top-prev);
            if (dist<1 && delta>.08+.2*dist) issue('路面台阶',r,x,z,delta);
            if (!track && !raised && !wasDeck && dist>.1 && delta>.012+grade*dist)
              issue('地面坡度超限',r,x,z,delta/dist);
          }
          px=x; pz=z; prev=top; wasDeck=raised;
          const actual=city.heightAt(x,z,y);
          if (Math.abs(actual-top)>.08) issue(track ? '车轮下方路面异常' : '物理路面与车道不符',r,x,z,Math.abs(actual-top));
          if (track) { wheels++; continue; }
          stations++;
          if (!raised && city.surface(x,z)!==Surf.Road) issue('车道中心缺沥青',r,x,z,city.surface(x,z));
          const traffic=city.roadHeight(x,z,y) ?? y;
          if (Math.abs(traffic-top)>.08) issue('车流与路面高差过大',r,x,z,Math.abs(traffic-top));
          q.y=top;
          contacts(r,dir,s,off,nearDeck,'sedan');
          contacts(r,dir,s,off,nearDeck,r.kind<=K.tertiary ? 'bus' : 'van');
        }
      }
    }
  }
}
console.log({roads:cars.length,lanes,laneKm:round(length/1000),stations,wheels,seams,tileEdges,issues:errors.size});
if (errors.size) {
  console.table([...errors.values()].slice(0,40).map(e=>({...e,value:round(e.value)})));
  process.exitCode = 1;
}
