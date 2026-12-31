// 让正常车流控制器通过真实路口。固定绿灯和下一出口，检查碰撞修正之前的完整车身。
export function createTrials({city,nav,traffic,solids,barriers,VehicleBody,VehicleContacts,Contact,carSpeed,laneCount,road=1,camera}) {
  const body = new VehicleBody(), walls = new VehicleContacts(), hit = new Contact(), car = traffic.cars[0];
  const at=(e,dir,s,off=0,wide=false)=>nav.pose(e.r,dir>0 ? e.s0+s : e.s1-s,dir,off,{},wide);
  const routes=traffic.routes, round=n=>Math.round(n*100)/100;
  const lanes=(e,dir,type)=>type==='scooter' ? 1 : laneCount(e.r,dir);
  const count=(hist,key)=>hist[key]=(hist[key] ?? 0)+1;
  if (camera) {
    traffic.setMax(1);
    traffic.density=0;
  }
  let reach;
  const key=(e,d)=>e.id*2+Number(d<0);
  nav.stops=()=>[];
  routes.pick=c=>routes.choices(c).sort((a,b)=>b.dot-a.dot)[0];

  // 道口内的斑马线常把进弯路段切得比车身还短。能从上游同车道驶入时，留足刹车距离。
  function approach(e,dir,lane,type,next) {
    let distance=e.len, target=26;
    const visited=new Set([e]);
    for (let i=0;i<8;i++) {
      // 进弯前要留足制动距离，避免直接以巡航速度生成在弯道中段。
      target=Math.max(target,distance-e.len+23);
      while (distance>=target) {
        const s=distance-target, p=at(e,dir,s), q=at(e,dir,s+10);
        if (p.ux*q.ux+p.uz*q.uz>.9) break;
        target+=10;
      }
      if (distance>=target) break;
      const node=dir>0 ? e.n0 : e.n1;
      let best;
      for (const id of nav.at(node)) {
        const prev=nav.edges[id], d=prev.n1===node ? 1 : -1;
        if (visited.has(prev) || (prev.r.oneway && d<0) || !(reach ? reach.has(key(prev,d)) : traffic.usable(prev.r,type))) continue;
        for (let j=0;j<lanes(prev,d,type);j++) {
          if (reach && !reach.get(key(prev,d)).has(j)) continue;
          const from={e:prev,dir:d,type,lane:j};
          const t=routes.choices(from).find(b=>b.e===e && b.dir===dir);
          if (!t || t.dot<-.3 || (best && t.dot<=best.next.dot)) continue;
          const offset=traffic.laneOff(prev.r,j,type==='scooter',d);
          if (type!=='scooter' && traffic.exitLane(t,offset)!==lane) continue;
          best={...from,next:{...t,after:next}};
        }
      }
      if (!best) break;
      ({e,dir,lane,next}=best);
      visited.add(e);
      distance+=e.len;
    }
    const remain=Math.min(e.len-.01,Math.max(23,target-(distance-e.len)));
    return {e,dir,lane,next,remain,length:distance-e.len+remain};
  }

  let crash, entered, exit, passed;
  const turn=traffic.turn.bind(traffic);
  traffic.turn=c=>{
    const before=c.e, turnTo=c.next;
    if (!turn(c)) return false;
    if (entered) passed+=before.len;
    if (c.e===exit.e && c.dir===exit.dir && turnTo===exit) entered=true;
    return true;
  };
  const contact=c=>{
    body.setTraffic(c.type,c,c.yaw,c.v);
    const obstacle=solids.vehicleContact(body,hit);
    if (obstacle) return obstacle.car ? 'park' : barriers.vehicleContact(body,hit) ? 'wall' : 'prop';
    if (walls.wallContact(body,city,hit)) return 'building';
  };
  traffic.avoidContact=c=>{ crash=contact(c); };

  // 以掉头点的道路横断面为基准，检查最远的车角。路口加宽处按实际铺装和桥面复核。
  function curb(c,p) {
    const ux=Math.sin(c.yaw), uz=Math.cos(c.yaw), sin=Math.sin(p.yaw), cos=Math.cos(p.yaw);
    body.setTraffic(c.type,c,c.yaw,c.v);
    const side=(c.x-p.x)*cos-(c.z-p.z)*sin-p.approach;
    const a=body.hl*(ux*cos-uz*sin), b=body.hw*(uz*cos+ux*sin);
    if (Math.abs(side)+Math.abs(a)+Math.abs(b)<=p.halfWidth+.01) return 0;
    for (const i of [-1,1]) for (const j of [-1,1]) {
      const past=Math.abs(side+a*i+b*j)-p.halfWidth;
      if (past<=.01) continue;
      const x=c.x+ux*i*body.hl+uz*j*body.hw, z=c.z+uz*i*body.hl-ux*j*body.hw;
      if (city.surface(x,z)!==road && city.roadHeight(x,z,c.y)===null) return past;
    }
    return 0;
  }

  function trial(a,b,lane,type,fps=20,dbg=false,through=false) {
    const {e,dir}=a, sc=type==='scooter', wide=type==='van'||type==='bus', ut=e===b.e && !b.terminal;
    const c=car, start=through ? {e,dir,lane,next:b,remain:e.len-.02,length:e.len-.02} : approach(e,dir,lane,type,b);
    const {e:first,dir:d}=start;
    const remain=Math.min(start.remain,first.len-traffic.startInset(first,d,type));
    start.length-=start.remain-remain;
    const off=traffic.laneOff(first.r,start.lane,sc,d);
    const q=at(first,d,first.len-remain,off,wide), s=d>0 ? first.s1-remain : first.s0+remain;
    const y=traffic.yAt(q,q.x,q.z);
    const forward=at(first,d,first.len-remain+Math.min(8,remain-.01));
    const v=Math.min(q.ux*forward.ux+q.uz*forward.uz<.85 ? 3.4 : Infinity,carSpeed(first.r)*(through ? .65 : 1),type==='bus' ? 11 : sc ? 6 : 13,
      Math.sqrt(6.8*Math.max(0,remain-5)+8),Math.sqrt(6.8*Math.max(0,start.length-(ut ? 6 : 4))+(ut ? 0 : 8)));
    Object.assign(c,{on:true,e:first,dir:d,off,entryInset:0,bend:undefined,reversal:undefined,type,s,hs:s,lane:start.lane,stuck:0,
      x:q.x,z:q.z,y,v,yaw:Math.atan2(q.ux,q.uz),pitch:0,cap:1,next:b.terminal ? undefined : start.next,waiting:undefined,queued:false,damage:undefined,
      body:undefined,rider:undefined,dodge:undefined,makeRoom:undefined,hold:0,retry:0,red:false,scan:0,shift:0,aim:0,braking:false,steer:0});
    // 泊车带占用外缘时，从已经让开的道路中心一侧驶入，不把测试车辆直接放在临停车里。
    if (first.r.kind>=5 && first.r.kind<=7) {
      const probe=at(first,d,first.len-remain+Math.min(4,remain),off,wide);
      const shift=traffic.chooseOffset(c,probe);
      c.x+=q.uz*shift; c.z-=q.ux*shift; c.shift=c.aim=shift;
    }
    const debug=[];
    let dist=0, reverse=false, away=0, loop;
    function result(err,value) {
      return {err,fps,r:e.r.id,t:b.e.r.id,a:e.id,b:b.e.id,dir,d:b.dir,lane,x:round(c.x),z:round(c.z),y:round(c.y),
        type,dot:round(b.dot),through,reverse,ex:round(value),dist:round(dist),start:round(start.length),trace:dbg ? debug : undefined};
    }
    if (contact(c)) {
      const shift=traffic.chooseOffset(c,q);
      c.x=q.x+q.uz*shift; c.z=q.z-q.ux*shift; c.shift=c.aim=shift;
    }
    const init=contact(c);
    if (init) return result('init-'+init,hit.depth);
    crash=undefined; exit=b; entered=false; passed=0;
    for (let i=0;i<fps*(35+start.length/3);i++) {
      const {x,z,y,yaw}=c;
      if (camera) {
        const turn=c.reversal;
        traffic.update(1/fps,i/fps,x,z,camera,[]);
        if (c.damage || c.fallen || c.body?.impact>.01) return result('impact',c.body?.impact ?? 0);
        const plan=c.reversal ?? turn;
        if (plan?.halfWidth) {
          const past=curb(c,plan);
          if (past) return result('curb',past);
        }
      } else traffic.drive(c,1/fps,i/fps,x+70,z);
      const ds=Math.hypot(c.x-x,c.z-z);
      dist+=ds;
      if (dbg && (i%Math.max(1,Math.floor(fps/4))===0 || crash))
        debug.push([i,c.e.id,c.dir,c.lane,...[c.s,c.hs,c.x,c.z,c.y,c.yaw,c.v,c.shift,dist].map(round),c.reversal?.leg].join(' '));
      if (crash) return result(crash,hit.depth);
      if (!c.on) {
        const last=at(c.e,c.dir,c.e.len,c.off,wide);
        const lateral=Math.abs((c.x-last.x)*last.uz-(c.z-last.z)*last.ux);
        const passedEnd=(c.x-last.x)*last.ux+(c.z-last.z)*last.uz>=-.05 && lateral<3;
        if (passedEnd && ((b.terminal && c.e===e) || entered)) return result('',lateral);
        return result('off',dist);
      }
      if (!Number.isFinite(c.x+c.z+c.v+c.y+c.yaw)) return result('nan',dist);
      if (Math.abs(c.y-y)>.25+.25*ds) return result('jump',Math.abs(c.y-y));
      if (Math.abs(c.yaw-yaw)>ds*.68+.005) return result('yaw',Math.abs(c.yaw-yaw));
      if (city.surface(c.x,c.z)!==road && city.roadHeight(c.x,c.z,c.y)===null) {
        away+=ds;
        if (away>7 || (away>.8 && city.wet(c.x,c.z))) return result('offroad',away);
      } else away=0;
      if (c.reversal) {
        reverse=true;
        if (c.reversal.loop) loop={e:c.e,dir:-c.dir};
      } else if (loop && c.e===loop.e && c.dir===loop.dir) {
        // 极短的三角形路端共用同一块路面。检查掉头后确实驶回了来路。
        const q=nav.pose(c.e.r,c.hs,c.dir,c.off,{},wide);
        if (Math.hypot(c.x-q.x,c.z-q.z)<2 && Math.cos(c.yaw-Math.atan2(q.ux,q.uz))>.9 &&
            Math.abs(c.v)>1) return result('',dist);
      }
      else if (ut && c.dir===b.dir && c.e===b.e) {
        if (!reverse) return result('instant',dist);
        entered=true;
      }
      if (entered && !c.reversal && !loop) {
        const progress=(c.hs-(c.dir>0 ? c.e.s0 : c.e.s1))*c.dir;
        const closest=nav.pose(c.e.r,c.hs,c.dir,c.off,{},wide);
        const delta=Math.hypot(c.x-closest.x,c.z-closest.z);
        const aligned=delta<3 && Math.cos(c.yaw-Math.atan2(closest.ux,closest.uz))>.7;
        // 出口若紧接尽头，车会在到达边界之前完成调头。此时应验证回程，而非强求越过调头起点。
        const returned=reverse && c.e===b.e && c.dir===-b.dir;
        if (aligned && (ut || returned || progress+passed>=Math.min(b.e.len*.78,18))) return result('',delta);
        if (delta>20) return result('lost',delta);
      }
      if (dist>start.length+53) return result('lost',dist);
    }
    return result('stuck',dist);
  }

  const summary={trials:0,ramps:0,reversals:0,failures:0,exits:0,paths:0};
  const allNodes=new Set(), roads=new Set();
  function survey(type,filter=()=>true,fps=20,through=false) {
    const bad=[], groups={}, failures={}, nodes=new Set(), start=performance.now();
    let total=0, ramps=0;
    const entries=[];
    reach=new Map();
    const append=(e,dir,lane)=>{
      if (!reach.has(key(e,dir))) reach.set(key(e,dir),new Set());
      const seen=reach.get(key(e,dir));
      if (seen.has(lane)) return;
      seen.add(lane);
      entries.push({e,dir,lane});
    };
    for (const e of nav.edges) if (traffic.usable(e.r,type)) {
      for (const dir of e.r.oneway ? [1] : [1,-1])
        for (let lane=0;lane<lanes(e,dir,type);lane++) append(e,dir,lane);
    }
    // 公交和厢式车可能要借一段连接道驶离主路，这些路不能直接生成车流，也要一路走到出口。
    for (const a of entries) {
      const {e,dir,lane}=a;
      const choices=routes.choices({...a,type});
      for (const b of choices) {
        const offset=traffic.laneOff(e.r,lane,type==='scooter',dir);
        append(b.e,b.dir,type==='scooter' ? 0 : traffic.exitLane(b,offset));
      }
      if (!choices.length && routes.viable(e,dir,type)) {
        if (through) continue;
        choices.push({e,dir,dot:1,terminal:true});
      }
      if (through && e.len<=26) continue;
      for (const b of through ? choices.sort((a,b)=>b.dot-a.dot).slice(0,1) : choices) {
        const group=b.terminal ? 'exit' : e===b.e ? 'ut' : b.dot<.7 ? 'turn' :
          e.r.kind>=9 || b.e.r.kind>=9 ? 'ramp' : e.r.deck || b.e.r.deck ? 'bridge' : e.r===b.e.r ? 'same' : 'merge';
        if (!filter(a,b,group,lane)) continue;
        const result=trial(a,b,lane,type,fps,false,through || !!b.terminal);
        nodes.add(dir>0 ? e.n1 : e.n0);
        allNodes.add(dir>0 ? e.n1 : e.n0);
        roads.add(e.r.id);
        if (result.reverse) summary.reversals++;
        if (b.terminal) summary.exits++;
        if (e.r.kind>=9 || b.e.r.kind>=9) ramps++;
        total++; count(groups,group);
        if (result.err) { count(failures,result.err); bad.push(result); }
      }
    }
    summary.trials+=total;
    summary.ramps+=ramps;
    summary.failures+=bad.length;
    if (through) summary.paths+=total;
    console.log(type,through ? '全段' : '路口',total,'次',nodes.size,'个节点',ramps,'次涉及匝道',
      round((performance.now()-start)/1000)+'s',groups,failures);
    return bad;
  }
  return {trial,survey,approach,summary,allNodes,roads};
}
