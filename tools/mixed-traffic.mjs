// 有红绿灯和其他车辆时，重复急弯、匝道汇入、窄路会车和多个节点组成的路口。
// 道路编号、里程、车流随机种子。里程用于查找边，避免道路拆分使后续边编号变化。
import { PerspectiveCamera } from 'three';
const sites=[
  [3831,1902.1,9306], [9302,1.75,23432], [20282,260.05,47404], [2893,233.14,6803],
  [25092,1.35,57386], [1064,598.67,3017], [4925,89.44,11790], [5752,1.75,14106],
  [1093,67.77,3074], [685,9.68,1900], [5852,53.41,14473], [24471,133.87,56204],
  [23254,412.14,53675], [15864,22.61,37980], [496,94.44,1415], [20343,61.09,47617],
  [25344,24.51,57832], [20206,277.6,47298], [3755,1666.31,8999], [13737,78.67,33768],
  [17269,622.09,40917], [16816,36.78,39951], [9292,11.03,23419], [6012,99.61,14849],
  [24821,736.55,56821], [19263,5385.34,44976], [1519,53.33,4080], [952,46.47,2739],
  [6857,135.94,16937], [24157,13.83,55599], [12415,44.4,30463], [2308,484.37,5536],
  [23524,500.03,54345], [3827,534.27,9263], [12094,9.97,29828], [19725,7.8,46196],
  [1625,681.72,4281],
];

export function mixedTraffic({city,nav,solids,Traffic,VehicleBody,VehicleContacts,Contact,boxContact,road}) {
  const hits=new Contact(), walls=new VehicleContacts(), probe=new VehicleBody();
  const cam=new PerspectiveCamera(68,1.6,.2,400), seconds=180, fps=20, random=Math.random;
  const totals={sites:0,spawn:0,transitions:0,ramps:0,reversed:0,failures:0};
  try {
    for (const [id,s,run] of sites) {
      let seed=764463+run;
      Math.random=()=>(seed=Math.imul(16807,seed)>>>0)/4294967296;
      const sim=new Traffic(city,nav,85,solids);
      const e=nav.edgesOf(id).find(e=>s>=e.s0 && s<=e.s1);
      const {x,z}=nav.pose(e.r,e.s1-.1,1,0,{});
      cam.position.set(x+3,city.ground(x,z)+6,z+6);
      cam.lookAt(x,cam.position.y-3,z);
      cam.updateMatrixWorld();
      sim.setMax(85);
      const result={spawn:0,transitions:0,ramps:0,reversed:0,failures:0};
      const boxes=sim.cars.map(()=>new VehicleBody()), active=[], history=new Map();
      let time=0;
      const fail=(c,reason)=>{
        const st=history.get(c);
        if (st.failures.has(reason)) return;
        st.failures.add(reason);
        ++result.failures;
        console.error(JSON.stringify({id,run,time,reason,car:c.seed,type:c.type,road:c.e.r.id,x:c.x,z:c.z}));
      };
      const drive=sim.drive.bind(sim);
      sim.drive=(c,...args)=>{
        if (!history.has(c)) {
          history.set(c,{failures:new Set(),since:time,started:time,x:c.x,z:c.z,away:0});
          ++result.spawn;
        }
        const from=c.e, y=c.y, reverse=c.reversal;
        drive(c,...args);
        if (!c.on) {
          history.delete(c);
          return;
        }
        if (c.e!==from) {
          ++result.transitions;
          if (from.r.kind>=9 || c.e.r.kind>=9) ++result.ramps;
        }
        if (reverse && !c.reversal) ++result.reversed;
        if (Math.abs(y-c.y)>.45 && Math.hypot(c.x-x,c.z-z)<100) fail(c,'高度跳变');
      };
      // 远景碰撞修正会把车推离墙体，须在修正前检查。近景同时检查物理步的实际冲量。
      const avoid=sim.avoidContact.bind(sim);
      sim.avoidContact=c=>{
        probe.setTraffic(c.type,c,c.yaw,c.v);
        if (solids.vehicleContact(probe,hits) || walls.wallContact(probe,city,hits)) fail(c,'静物接触');
        avoid(c);
      };
      for (let i=0;i<seconds*fps;i++) {
        time=i/fps;
        sim.update(1/fps,time,x,z,cam,[]);
        active.length=0;
        for (const c of sim.cars) {
          if (!c.on) continue;
          const state=history.get(c);
          if (c.body?.impact>.35 || c.damage || c.fallen) fail(c,'碰撞');
          const d=Math.hypot(c.x-x,c.z-z);
          if (d>100 || Math.hypot(c.x-state.x,c.z-state.z)>3) {
            state.since=state.started=time;
            state.x=c.x; state.z=c.z;
          } else if (c.queued) state.since=time;
          if (d>100) continue;
          if (time-state.since>90 || time-state.started>150) fail(c,'长时间未驶出');
          if (city.surface(c.x,c.z)!==road && city.roadHeight(c.x,c.z,c.y)===null) {
            state.away+=Math.abs(c.v)/fps;
            if (state.away>7) fail(c,'驶出路面');
          } else state.away=0;
          const box=boxes[c.seed].setTraffic(c.type,c,c.yaw,c.v);
          for (const p of active) {
            if (Math.abs(c.y-p.y)>2 || Math.abs(c.x-p.x)>11 || Math.abs(c.z-p.z)>11) continue;
            if (boxContact(box,boxes[p.seed],hits) && hits.depth>.05) fail(c,'车身重叠');
          }
          active.push(c);
        }
      }
      if (!result.transitions && !result.reversed) throw Error('未经过路口或完成掉头 '+id);
      totals.sites++;
      for (const key of Object.keys(result)) totals[key]+=result[key];
      console.log(id,e.r.name,JSON.stringify(result));
    }
  } finally {
    Math.random=random;
  }
  return totals;
}
