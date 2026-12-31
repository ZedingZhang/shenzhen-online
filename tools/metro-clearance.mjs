// 站口面向街道，立柱和靠路侧的站牌也须避开转弯车身。只在编图时找一次位置。
import { createServer } from 'vite';

export async function moveEntrances(map,terrain) {
  const vite=await createServer({
    configFile:false,appType:'custom',server:{middlewareMode:true,hmr:false,watch:null,ws:false},
    optimizeDeps:{noDiscovery:true},
  });
  try {
    const {City}=await vite.ssrLoadModule('/src/world/city.ts');
    const {blocksTraffic}=await vite.ssrLoadModule('/src/world/roadOverlap.ts');
    const city=new City(map,terrain,new Int16Array(),new Uint32Array(),false);
    const occupied = ({x,y,z,yaw}) => {
      const ux=Math.sin(yaw), uz=Math.cos(yaw);
      return blocksTraffic(city,x,y,z,3.05,2.49,3.69,yaw) ||
        blocksTraffic(city,x+3.33*uz+3.38*ux,y,z-3.33*ux+3.38*uz,4.96,.16,.16,yaw);
    };
    const place = (x,z) => {
      const m=city.metroEntrance(x,z);
      if (!occupied(m)) return;
      // 优先垂直于道路后退，遇到楼角、桥底时沿街挪动，保留正门前的进站空间。
      for (let d=.5; d<=16; d+=.5) for (const i of [0,1,-1,2,-2,3,-3,4,-4,5,-5,6,-6,7,-7]) {
        const a=m.yaw+i*Math.PI/8, u=Math.round((x-d*Math.sin(a))*10)/10, v=Math.round((z-d*Math.cos(a))*10)/10;
        const p=city.metroEntrance(u,v);
        if (occupied(p) || city.intersectsDeck(u,p.y,v,2.6,3.4)) continue;
        const ux=Math.sin(p.yaw), uz=Math.cos(p.yaw);
        if ([0,1.6,-1.6,3,-3,4.3].some(k=>city.insideBuilding(u+k*ux,v+k*uz,
          k>4 ? .7 : Math.abs(k)>2 ? 1.8 : 2.44))) continue;
        return p;
      }
      throw Error(`地铁口 ${x},${z} 没有可用的退让空间`);
    };
    let moved=0;
    for (const s of map.stations) for (const entry of s.ent) {
      const p=place(entry[0],entry[1]);
      if (p) { entry[0]=p.x; entry[1]=p.z; moved++; }
    }
    return moved;
  } finally {
    await vite.close();
  }
}
