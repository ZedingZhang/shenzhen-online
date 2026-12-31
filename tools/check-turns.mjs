// 全图车流回归。固定绿灯逐个出口行驶，再沿完整长路段驶入弯道。
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { PerspectiveCamera } from 'three';
import { mixedTraffic } from './mixed-traffic.mjs';
import { createTrials } from './traffic-trials.mjs';

const vite = await createServer({
  configFile:false,appType:'custom',server:{middlewareMode:true,hmr:false,watch:null,ws:false},
  optimizeDeps:{noDiscovery:true},
});
const load = path=>vite.ssrLoadModule('/src/world/'+path+'.ts');
const {City,CAR_KINDS,Surf} = await load('city');
const {laneCount} = await load('roadShape');
const {Wheel} = await load('wheel');
const {buildTile,deckMesh} = await load('tilegen');
const {Solids} = await load('solids');
const {VehicleBody,VehicleContacts} = await load('vehiclePhysics');
const {Traffic} = await load('traffic');
const {Contact,boxContact} = await load('collision');
const {Nav,carSpeed} = await load('nav');
await vite.close();

const read = name=>readFileSync(new URL('../public/map/'+name,import.meta.url)).buffer;
const city = City.from(read('city.json'),read('terrain.bin'),read('tiles.bin'),false);
const nav=new Nav(city), solids=new Solids(city), barriers=new Solids(city);
const traffic=new Traffic(city,nav,1,solids);
const decks=deckMesh(city,city.decks.map((_,i)=>i),0,0);
solids.addBarriers(decks.barriers);
barriers.addBarriers(decks.barriers);
for (const station of city.stations)
  for (const [x,z] of station.ent) solids.addEntrance(city.metroEntrance(x,z));
solids.addSupports(new Wheel().supports);
for (let t=0;t<city.nx*city.nz;t++) {
  const x=city.bounds[0]+t%city.nx*city.tile, z=city.bounds[1]+Math.floor(t/city.nx)*city.tile;
  if (![...city.roadsIn(x-18,z-18,x+city.tile+18,z+city.tile+18)].some(i=>city.roads[i].kind<CAR_KINDS)) continue;
  const out=buildTile(city,t);
  solids.add(out,x,z);
  city.raster.set(t,out.raster);
}
console.log('已加载',city.raster.size,'个车行街区');
if (process.argv.includes('--mixed')) {
  const totals=mixedTraffic({city,nav,solids,Traffic,VehicleBody,VehicleContacts,Contact,boxContact,road:Surf.Road});
  console.log(JSON.stringify(totals));
  if (totals.failures) process.exitCode=1;
} else {
  const close=process.argv.includes('--uturn');
  const {survey,summary,allNodes,roads}=createTrials({
    camera:close ? new PerspectiveCamera() : undefined,
    city,nav,traffic,solids,barriers,VehicleBody,VehicleContacts,Contact,carSpeed,laneCount,road:Surf.Road,
  });
  for (const type of ['bus','van','scooter','sedan','suv','taxi']) {
    const passes=close ? [20,30,60,120].map(fps=>[fps,false]) : [[20,false],[20,true]];
    for (const [fps,through] of passes) {
      const failures=survey(type,close ? (_a,_b,group)=>group==='ut' : undefined,fps,through);
      for (const failure of failures.slice(0,30)) console.error(JSON.stringify(failure));
    }
  }
  console.log(JSON.stringify({...summary,nodes:allNodes.size,roads:roads.size}));
  if (summary.failures) process.exitCode=1;
}
