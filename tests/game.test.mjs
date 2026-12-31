import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { createServer } from 'vite';

// 使用项目本身的 TypeScript 加载方式，测试不需要浏览器、网络或额外依赖。
const vite = await createServer({
  configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const load = path => vite.ssrLoadModule('/src/' + path + '.ts');
const { Player, Ride } = await load('actors/player');
const { AutoQuality, readPreferences } = await load('engine/quality');
const { Engine } = await load('engine/renderer');
const { MotionFx } = await load('world/motionFx');
const { InstanceBatch } = await load('world/instanceBatch');
const { bikeGeometry } = await load('actors/bike');
const { umbrellaGeometry } = await load('actors/umbrella');
const { Chassis, bikeBrake } = await load('actors/dynamics');
const { randomLook } = await load('actors/humanoid');
const { makeRng } = await load('util/math');
const { City, Cells, Surf } = await load('world/city');
const { pushBox, Solids } = await load('world/solids');
const { carOutline } = await load('world/carOutline');
const { Contact } = await load('world/collision');
const { FootPath } = await load('world/footPath');
const { buildTile, massMesh } = await load('world/tilegen');
const { GlassView } = await load('world/glass');
const { Grass } = await load('world/trees');
const { sedan, alloyWheel } = await load('world/sedan');
const { CarPool, CAR_TYPES, ParkedCars } = await load('world/vehicles');

function flatCity() {
  return {
    tile: 384, nx: 4, nz: 4, bounds: [-768, -768, 768, 768],
    buildingsIn: () => [], resolve: () => false, heightAt: () => 0, ground: () => 0, surface: () => Surf.Road, lane: () => false,
    deckAt: () => null, roadHeight: () => null, ceilingAt: () => Infinity, ray: () => 1, wet: () => false,
  };
}
// 测试场景也用真实的楼边、内外判定和高度筛选。
function addWall(city,x0,z0,x1,z1) {
  const b = {box:[x0,z0,x1,z1],style:0,base:0,min:0,h:10,
    rings:[new Float32Array([x0,z0,x1,z0,x1,z1,x0,z1])]};
  if (!city.bGrid) Object.assign(city,{ buildings:[],buildingsIn:City.prototype.buildingsIn,nearbyWalls:new Set(),
    bGrid:new Cells(48),resolve:City.prototype.resolve });
  city.bGrid.add(b.box,city.buildings.length);
  city.buildings.push(b);
  return b;
}
function carVertices({damage,hl,hw}) {
  return damage ? carOutline(damage,hl,hw) : [-hw,-hl,hw,-hl,hw,hl,-hw,hl];
}
function actor(car = true, wet = 0) {
  const city = flatCity();
  const world = { city, solids: new Solids(city), sky: { wet: { uWet: { value: wet } } } };
  const p = new Player(world, { push: () => null }, randomLook(makeRng(123)));
  if (car) p.mount({ pos: new Vector3(), yaw: 0, pitch: 0, bank: 0, kind: 'car', type: 'sedan', sync() {}, setParked() {} });
  return p;
}
function controls(ax = 0, ay = 0, ...keys) {
  const pressed = new Set(keys);
  return { axis: () => [ax, ay], enabled: true, keys: new Set(keys), hit: k => pressed.delete(k) };
}
const near = (value, want, tolerance) => assert.ok(Math.abs(value - want) <= tolerance, `${value} vs ${want} ± ${tolerance}`);

test('72 km/h 制动，湿地距离增加，手刹与油门同时按下仍能停车', () => {
  const stop = (wet, input) => {
    const p = actor(true, wet);
    p.speed = 20;
    for (let i = 0; i < 360 && p.speed > 0; i++) p.update(1 / 60, input, 0);
    assert.equal(p.speed, 0);
    near(p.pos.z, p.odo, 1e-6);
    return p.odo;
  };
  const dry = stop(0, controls(0, -1)), wet = stop(1, controls(0, -1)), hand = stop(0, controls(0, 1, 'Space'));
  near(dry, 400 / (2 * 9.5), .02);
  near(wet, dry / .7, .02);
  assert.ok(hand < dry);
  for (const electric of [true, false]) {
    assert.ok(bikeBrake(5, .1, 0, electric) < bikeBrake(5, .1, 1, electric));
    assert.equal(bikeBrake(-.1, .1, 1, electric), 0);
  }
});

test('刹停与倒车之间有驻车时间，静止打方向不转动车身', () => {
  const ch = new Chassis(), step = v => ch.step(1 / 120, v, -1, -1, false, 0, false, 0);
  let v = step(.01);
  for (let i = 0; i < 30; i++) v = step(v);
  assert.equal(v, 0);
  assert.equal(ch.yawRate, 0);
  for (let i = 0; i < 60; i++) v = step(v);
  assert.ok(v < -1 && ch.yawRate < 0);
  ch.reset();
  assert.equal(ch.lateral, 0);
  assert.equal(ch.pitch, 0);
  for (const slope of [-.18, .18]) {
    for (let i = 0; i < 240; i++) assert.equal(ch.step(1 / 120, 0, 0, 0, false, 1, false, slope), 0);
  }
});

test('20–144 Hz 加速、转弯、刹车结果一致，坡度与路面参与动力计算', () => {
  function run(fps, slope = 0, soft = false) {
    const p = actor();
    p.w.city.heightAt = (x, z) => slope * z;
    if (soft) p.w.city.surface = () => Surf.Grass;
    for (const [sec, input] of [[3, controls(0, 1)], [1, controls(-1, 1)], [1, controls(0, 0, 'Space')]]) {
      for (let i = 0; i < sec * fps; i++) p.update(1 / fps, input, 0);
    }
    return p;
  }
  const base = run(120);
  for (const hz of [20, 30, 60, 75, 144]) {
    const p = run(hz);
    assert.ok(p.pos.distanceTo(base.pos) < .12, '位置差超过 12 cm @ ' + hz);
    near(p.yaw, base.yaw, .01);
    near(p.speed, base.speed, .02);
  }
  assert.ok(run(60, .09).odo < base.odo);
  assert.ok(run(60, -.09).odo > base.odo);
  assert.ok(run(60, 0, true).odo < base.odo * .7);
});

test('跳跃高度与帧率无关，落地只触发一次，传送清除滞空状态', () => {
  for (const fps of [20, 30, 60, 144]) {
    const p = actor(false), input = controls(0, 0, 'Space');
    let peak = 0, land = 0;
    p.onLand = () => land++;
    for (let i = 0; i < fps; i++) {
      p.update(1 / fps, input, 0);
      peak = Math.max(peak, p.pos.y);
    }
    near(peak, 4.7 ** 2 / 27, .006);
    assert.equal(land, 1);
    p.update(.03, controls(0, 0, 'Space'), 0);
    p.place(50, 20);
    assert.ok(p.grounded && !p.vy && !p.human.air);
  }
});

test('三种汽车和电动车行驶中按下或松开左右 Shift 均不改变车速和轨迹', () => {
  for (const type of ['sedan','suv','van','scooter']) {
    const base = actor(false), shifted = actor(false);
    const kind = type==='scooter' ? 'scooter' : 'car';
    for (const p of [base,shifted]) {
      Object.assign(p.w.city,{raster:new Map(),tileOf:()=>0});
      p.mount(new Ride(kind,type,0xffcc22));
    }
    const gas = controls(0,1), input = controls(0,1);
    for (const key of ['ShiftLeft',null,'ShiftRight',null]) {
      input.keys.clear();
      if (key) input.keys.add(key);
      for (let i=0;i<240;i++) {
        base.update(1/60,gas,0);
        shifted.update(1/60,input,0);
        assert.equal(shifted.speed,base.speed,type);
        assert.ok(shifted.pos.equals(base.pos),type);
        assert.equal(shifted.stamina,base.stamina,type);
      }
    }
    if (kind==='scooter') near(base.speed,9.5,.001);
    for (const p of [base,shifted]) p.ride.dispose();
  }
});

test('步行和骑自行车时左右 Shift 仍能提速', () => {
  for (const kind of [null,'bike']) {
    const speed = (...keys) => {
      const p = actor(false), input = controls(0,1,...keys);
      if (kind) p.mount(new Ride(kind,'scooter',0xffcc22));
      for (let i=0;i<60;i++) p.update(1/60,input,0);
      p.ride?.dispose();
      return p.speed;
    };
    const normal = speed();
    assert.ok(speed('ShiftLeft')>normal && speed('ShiftRight')>normal);
  }
});

test('三种汽车按住 W 均可达到车型极速，刹停距离符合制动力', () => {
  for (const [type,top,minTime,maxTime] of [['sedan',210,6,8],['suv',195,8,10],['van',160,12,16]]) {
    for (const hz of [30,60]) {
      const p = actor(), gas = controls(0,1);
      p.ride.type = type;
      p.w.city.bounds = [-6000,-6000,6000,6000];
      let hundred = 0;
      for (let i=1;i<=70*hz;i++) {
        p.update(1/hz,gas,0);
        assert.ok(p.speed*3.6<=top+.01 && !p.chassis.braking);
        if (!hundred && p.speed*3.6>=100) hundred = i/hz;
        if (top-p.speed*3.6<.02) break;
      }
      near(p.speed*3.6,top,.02);
      p.update(.05,controls(0,1),0);
      near(p.speed*3.6,top,.02);
      const from = p.pos.z;
      const initial = p.speed;
      for (let i=0;i<8*hz && p.speed>0;i++) p.update(1/hz,controls(0,-1),0);
      assert.equal(p.speed,0);
      near(p.pos.z-from,initial**2/(2*9.5),.004);
      assert.ok(hundred>minTime && hundred<maxTime);
    }
  }
});

test('高速过草地保留惯性，高速掠过窄障碍和行人时不漏检', async () => {
  const { walkerAt } = await load('world/pedestrianPhysics');
  const p = actor();
  p.speed = 210/3.6;
  p.w.city.surface = () => Surf.Grass;
  p.update(.05,controls(0,1),0);
  assert.ok(p.speed>57.9 && p.speed<210/3.6);
  for (const hz of [20,60,144]) {
    const car = actor();
    car.speed = 210/3.6;
    const person = walkerAt({x:.74,y:0,z:6.13},0,1);
    car.contacts.people.push(person);
    let hits = 0;
    car.onPedestrianHit = () => hits++;
    for (let i=0;i<Math.ceil(hz*.15);i++) car.update(1/hz,controls(0,1),0);
    assert.equal(hits,1);
    assert.equal(person.reaction.kind,'launch');
    assert.ok(person.vz>40 && person.vx>0);
    const obstacle = actor();
    obstacle.speed = 210/3.6;
    obstacle.w.solids.park(new Vector3(0,0,6.13),0,.05,.14,1.2);
    for (let i=0;i<Math.ceil(hz*.15);i++) obstacle.update(1/hz,controls(0,1),0);
    assert.ok(obstacle.pos.z<3.71 && obstacle.speed<0);
  }
});

test('兴海大道高架两侧护栏挡住高速车辆，匝道、桥下和行车道保持通畅', async () => {
  const { Nav } = await load('world/nav');
  const { deckMesh } = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const r = city.roads[1546], at = (s,offset=0) => nav.pose(r,s,1,offset,{});
  const ids = city.decks.flatMap((d,i)=>d.road===r.id ? [i] : []);
  const { barriers } = deckMesh(city,ids,-6144,1536);
  assert.ok(barriers.length && barriers.every(Number.isFinite));
  solids.addBarriers(barriers);
  for (const offset of [-6.04,6.04]) {
    const q = at(1500,offset);
    assert.equal(solids.push({...q},q.y,.2),true);
    assert.equal(solids.push({...q},city.ground(q.x,q.z),.2),false);
  }
  const ramp = at(315,6.04), origin = at(1500);
  assert.equal(solids.push(ramp,ramp.y,.32),false);
  assert.equal(solids.push({...origin},origin.y,1),false);
  const yaw = Math.atan2(origin.ux,origin.uz);
  for (const hz of [20,60,144]) for (const angle of [-Math.PI/2,-.215,.215,Math.PI/2]) {
    const p = actor();
    Object.assign(p.w,{city,solids});
    p.pos.set(origin.x,origin.y,origin.z);
    p.yaw = yaw+angle;
    p.speed = 210/3.6;
    let impact = 0;
    p.onCrash = speed => { impact = Math.max(impact,speed); };
    for (let i=0;i<hz;i++) {
      p.update(1/hz,controls(),0);
      const offset = (p.pos.x-origin.x)*origin.uz-(p.pos.z-origin.z)*origin.ux;
      const points = carVertices(p.body), angle = p.yaw-yaw;
      for (let j=0;j<points.length;j+=2) {
        const side = offset+points[j]*Math.cos(angle)+points[j+1]*Math.sin(angle);
        assert.ok(Math.abs(side)<r.w/2+.14);
      }
      assert.ok(p.pos.y>9);
      assert.equal(solids.vehicleContact(p.body,new Contact()),undefined);
    }
    assert.ok(impact>2);
    if (Math.abs(angle)<.3) assert.ok(p.speed>45);
    else assert.ok(p.speed<0);
  }
});

test('兴海大道高架双向六条车道不受桥下灯杆阻挡，桥下仍有矮灯照明', async () => {
  const { Nav } = await load('world/nav');
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { Contact } = await load('world/collision');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const loaded = new Set(), car = new VehicleBody(), hit = new Contact();
  let under = 0, lowered = 0;
  for (const [id,from] of [[1546,1430],[1548,1100]]) {
    for (const side of [-3.55,0,3.55]) for (let s=from; s<from+1700; s+=2) {
      const q = nav.pose(city.roads[id],s,1,side,{});
      const t = city.tileOf(q.x,q.z);
      if (!loaded.has(t)) {
        loaded.add(t);
        const tile = buildTile(city,t), lamps = tile.props.lamp;
        const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
        solids.add(tile,ox,oz);
        for (let i=0;i<lamps.length;i+=5) {
          const x=ox+lamps[i], y=lamps[i+1], z=oz+lamps[i+2];
          if (!city.hasDeck(x,z) || city.ceilingAt(x,z,y)>y+9.2) continue;
          assert.equal(lamps[i+4],1);
          assert.ok(city.ceilingAt(x,z,y)>=y+3.82);
          under++;
        }
        const signals = tile.props.light;
        for (let i=0;i<signals.length;i+=5) {
          const x=ox+signals[i], y=signals[i+1], z=oz+signals[i+2], ground=city.ground(x,z);
          if (y>=ground) continue;
          assert.ok(y+6.2<city.ceilingAt(x,z,ground));
          assert.ok(y+5.39>ground+3.15);
          lowered++;
        }
      }
      car.set('sedan',q,Math.atan2(q.ux,q.uz),0);
      assert.equal(solids.vehicleContact(car,hit),undefined);
    }
  }
  assert.ok(under>0 && lowered>0);
});

test('宝石路只在有桥面的区段抬高车流，兴海大道高架不再长出树冠', async () => {
  const { Nav } = await load('world/nav');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const road = city.roads[19267];
  for (const s of [430,1080,1200,1600]) {
    const q = nav.pose(road,s,1,0,{});
    assert.ok(Number.isNaN(q.y));
    const point = city.nearestRoad(q.x,q.z,4,r=>r===road);
    near(point.y,city.ground(q.x,q.z),1e-4);
  }
  const deck = nav.pose(road,5600,1,0,{});
  assert.equal(city.deckAt(deck.x,deck.z,deck.y).road,road.id);
  const q = nav.pose(city.roads[1546],1230,1,0,{});
  assert.ok(city.intersectsDeck(q.x,city.ground(q.x,q.z),q.z,3,10));
  assert.ok(!city.intersectsDeck(q.x,city.ground(q.x,q.z),q.z,3,2));
  const t = city.tileOf(q.x,q.z), {trees} = buildTile(city,t);
  const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
  let count = 0;
  for (let i=0;i<trees.length;i+=6) {
    const kind = trees[i+5];
    if (kind>=4) continue;
    const x = ox+trees[i], z = oz+trees[i+2];
    const top = trees[i+1]+trees[i+3]*[9.5,10,9.8,7.3][kind];
    if (city.hasDeck(x,z)) assert.ok(top<=city.ceilingAt(x,z,trees[i+1]));
    count++;
  }
  assert.ok(count>100);
});

test('高速撞墙不穿透，沿墙擦过不会按全部车速结算', () => {
  for (const speed of [30,210/3.6]) for (const headOn of [true,false]) {
    const p = actor(), hits = [];
    p.speed = speed;
    p.onCrash = v => hits.push(v);
    if (headOn) addWall(p.w.city,-100,5,100,12);
    else addWall(p.w.city,.91,-100,8,100);
    const front = () => p.pos.z+Math.max(...carVertices(p.body).filter((_,i)=>i%2));
    // 回弹后仍踩着油门，直到车再次抵墙。整个过程都要在墙前。
    let bounced = false;
    for (let i=0;i<24;i++) {
      p.update(.05,controls(0,1),0);
      if (headOn) assert.ok(front()<=5+1e-4);
      bounced ||= p.speed<0;
    }
    if (headOn) {
      assert.ok(bounced && Math.abs(p.speed)<.2);
      near(front(),5,.001);
      assert.ok(p.pos.z>5-2.38+.14 && p.pos.z<5-2.38+.18);
      assert.equal(hits.length, 1);
    } else {
      assert.ok(p.pos.z > 10);
      assert.equal(hits.length, 0);
    }
  }
});

test('有向矩形外角不误撞，障碍物跨瓦片和镜头碰撞都考虑高度', () => {
  const q = { x: 1.27, z: 2.27 };
  assert.equal(pushBox(q, .3, 0, 0, 0, 1, 2, 1), false);
  q.x = .1; q.z = .1;
  assert.equal(pushBox(q, .3, 0, 0, 1, 0, 2, 1), true);
  near(q.z, 1.3, 1e-6);
  const city = flatCity(), solids = new Solids(city);
  solids.add({ t: 5, trees: [383.9, 0, 383.9, 1, 0, 0], props: { lamp: [], light: [], parked: [], bin: [], bench: [], stop: [] } }, -384, -384);
  assert.equal(solids.push({ x: .04, z: .04 }, 0, .3), true);
  assert.equal(solids.push({ x: -.1, z: -.1 }, 7, .3), false);
  assert.ok(solids.ray(0, 1, 2, 0, 0, -4) < .5);
  assert.equal(solids.ray(0, 6, 2, 0, 0, -4), 1);
  solids.remove(5);
  assert.equal(solids.push({ x: 0, z: 0 }, 0, .3), false);
});

test('停车占用车位，下车无处落脚时仍在车上，上车和回收都会释放碰撞体', () => {
  const p = actor(false), solids = p.w.solids, r = new Ride('scooter','scooter',0xf2c230);
  r.yaw = Math.PI/4;
  r.setParked(solids);
  const hit = () => solids.push({x:0,z:0},0,.32);
  assert.equal(hit(),true);
  assert.equal(solids.push({x:0,z:0},5,.32),false);
  p.mount(r);
  assert.equal(hit(),false);
  const release = solids.park(new Vector3(0,0,0),0,3,3,1.5);
  assert.equal(p.dismount(),null);
  assert.equal(p.ride,r);
  release();
  const block = solids.park(new Vector3(.57,0,-.57),Math.PI/4,.65,.24,1.5);
  assert.equal(p.dismount(),r);
  assert.ok(p.pos.x < 0 && p.pos.z > 0);
  block();
  assert.equal(hit(),true);
  assert.ok(solids.ray(0,.75,-3,0,0,5)<1);
  r.dispose();
  assert.equal(hit(),false);
});

test('草地增量更新和重建结果相同，水泥地不提交空实例', () => {
  const c = flatCity(), grass = new Grass(c);
  grass.setDensity(.45);
  const eye = new Vector3();
  grass.update(eye, 0);
  assert.equal(grass.mesh.geometry.instanceCount, 0);
  c.surface = (x, z) => x + Math.sin(z) > 0 ? Surf.Grass : Surf.Road;
  grass.invalidate(0, 0);
  const points = g => {
    const geo = g.mesh.geometry, data = geo.attributes.inst.array;
    return Array.from({ length: geo.instanceCount }, (_, i) => data.slice(i * 4, i * 4 + 4).join(',')).sort();
  };
  for (const [x, z] of [[0, 0], [4, -2], [-6, -5], [-2, 8], [5, 3]]) {
    eye.set(x, 0, z);
    grass.update(eye, 1);
    const fresh = new Grass(c); fresh.setDensity(.45); fresh.update(eye, 0);
    assert.deepEqual(points(grass), points(fresh));
  }
});

test('粤 B 号牌分车型编排，车流和车位的号码稳定，前后不镜像', async () => {
  const { registration, GLYPHS, plateParts } = await load('world/plates');
  const { slotAt } = await load('world/parking');
  const key = slotAt(-2191.20,-1694.23);
  assert.ok(!registration('sedan',key).equals(registration('sedan',key|0)));
  for (const type of CAR_TYPES) {
    if (type==='scooter') {
      assert.equal(plateParts(type).length,0);
      continue;
    }
    const seen = new Set(), styles = new Set();
    for (let i=1;i<=180;i++) {
      const id = registration(type,i);
      assert.ok(id.equals(registration(type,i)));
      const [style,a,b] = id.toArray();
      styles.add(style);
      const text = Array.from({length:style===0 ? 5 : 6},(_,j) =>
        GLYPHS[((j<3 ? a : b)>>(j%3*5))&31]).join('');
      if (style===0) {
        assert.match(text,/^[0-9A-HJ-NP-Z]{5}$/);
        assert.ok(text.replace(/\d/g,'').length<=2);
      } else assert.match(text,style===1 ? /^[DF]\d{5}$/ : /^\d{5}D$/);
      seen.add(text);
    }
    assert.equal(seen.size,180);
    assert.deepEqual([...styles].sort(),type==='bus' ? [2] : type==='taxi' ? [1] : [0,1]);
    for (const detailed of [false,true]) {
      const faces = plateParts(type,detailed).filter(g=>[10,11].includes(g.attributes.glow.getX(0)));
      assert.equal(faces.length,2);
      for (const [i,face] of faces.entries()) {
        const {position,color,normal,glow} = face.attributes;
        const sign = i===0 ? 1 : -1;
        for (let j=0;j<position.count;j++) {
          assert.equal(glow.getX(j),10+i);
          near(normal.getZ(j),sign,1e-6);
          near(position.getX(j)*sign,(color.getX(j)-.5)*.48,1e-6);
          assert.ok(position.getZ(j)*sign>2);
        }
      }
    }
  }
});

test('车速超过 140 后，驾驶舱指针和进度条继续同步到 240 公里/时', async () => {
  const { Instruments } = await load('world/cabin');
  const dash = new Instruments(), m = new Matrix4();
  for (const km of [0,90,140,160,195,210,240,250]) {
    dash.update(km/3.6,0);
    const scale = Math.min(km/240,1);
    dash.mesh.getMatrixAt(1,m);
    near(Math.atan2(m.elements[1],m.elements[0]),-1.97+3.94*scale,1e-6);
    dash.mesh.getMatrixAt(dash.mesh.count-1,m);
    near(m.elements[0],.003+.182*scale,1e-6);
    assert.ok(dash.mesh.count<=dash.mesh.instanceMatrix.count);
  }
});

test('近远车共用实例池，切换细节不重复绘制，无非法几何数值', () => {
  const pool = new CarPool(CAR_TYPES, 8);
  pool.begin(new Vector3());
  for (const type of CAR_TYPES) {
    pool.add(type, 5, 0, 0, 0, 0, 0, 0xff1010, true, true);
    pool.add(type, 99, 0, 0, 0, 0, 0, 0x222222, false);
  }
  pool.end();
  for (const mesh of pool.group.children) {
    assert.ok(mesh.visible);
    assert.equal(mesh.count, 1);
    assert.equal(mesh.geometry.attributes.lamp.getX(0), Number(mesh.castShadow));
    assert.equal(mesh.geometry.attributes.lamp.getY(0), Number(mesh.castShadow));
  }
  pool.begin(new Vector3()); pool.end();
  assert.ok(pool.group.children.every(m => !m.visible));
  for (const g of [...sedan(), alloyWheel(), ...pool.group.children.map(m => m.geometry)]) {
    for (const attr of Object.values(g.attributes)) assert.ok(attr.array.every(Number.isFinite));
  }
});

test('按车辆身份选择七种车身，挪车、换色、读档和切换远近都不会串款或重复绘制', async () => {
  const { CarMesh } = await load('world/vehicles');
  const { modelFor, profiles } = await load('world/carDesign');
  const { registration } = await load('world/plates');
  const { slotAt } = await load('world/parking');
  const { driverShell } = await load('world/sedan');
  const pool=new CarPool(['sedan','suv','taxi'],8), seen=new Set(), eye=new Vector3();
  for (const type of ['sedan','suv','taxi']) {
    for (let i=0;i<100;i++) {
      const slot=slotAt(-2187.98-i*6.2,-1668.53);
      const plate=registration(type,slot), style=modelFor(type,plate);
      if (seen.has(style)) continue;
      seen.add(style);
      assert.equal(profiles[style].type,type);
      const car=new CarMesh(type,0x468fa2,JSON.parse(JSON.stringify(slot)));
      car.setColor(0x222233);
      assert.equal(car.model,style);
      assert.ok(car.registration.equals(plate));
      if (type!=='taxi') {
        const [paint]=driverShell(style);
        assert.ok(car.group.getObjectByProperty('geometry',paint));
        assert.ok(car.group.getObjectByProperty('geometry',alloyWheel(profiles[style].wheel)));
      }
      car.dispose();
      const samples=[];
      for (const z of [3,44,109,7]) {
        pool.begin(eye);
        pool.add(type,0,0,z,0,0,0,z===3 ? 0x222233 : 0x468fa2,true,false,slot);
        pool.end();
        const active=pool.group.children.filter(m=>m.visible);
        assert.equal(active.length,1);
        const [mesh]=active, {position,glow,registration:reg}=mesh.geometry.attributes;
        assert.equal(mesh.count,1);
        if (z<72) assert.ok(new Vector3().fromBufferAttribute(reg,0).equals(plate));
        for (const lamp of [1,2]) assert.ok(glow.array.includes(lamp));
        if (z<72) for (const id of [5,10,11]) assert.ok(glow.array.includes(id));
        assert.ok(position.array.every(Number.isFinite));
        samples.push(mesh);
      }
      const [near,medium,far,back]=samples;
      assert.equal(near,back);
      const tris=mesh=>mesh.geometry.attributes.position.count/3;
      assert.ok(tris(near)>tris(medium)*2 && tris(medium)>tris(far)*3);
      assert.ok(tris(near)<7600 && tris(medium)<1800 && tris(far)<300);
    }
  }
  assert.deepEqual([...seen].sort(),Object.keys(profiles).sort());
  assert.equal(seen.size,7);
  assert.equal(pool.group.children.length,3*seen.size);
});

test('各款车的车轮落在同一平面，车灯和牌照朝外，车壳与物理尺寸相符', async () => {
  const { profiles } = await load('world/carDesign');
  const { streetShell, driverShell } = await load('world/sedan');
  const { CAR_SIZE, CAR_AXLES } = await load('world/vehicleSize');
  const { Raycaster } = await import('three');
  for (const [model,shape] of Object.entries(profiles)) {
    const [hl,hw,height]=CAR_SIZE[shape.type];
    for (const shell of [streetShell(model),streetShell(model,true),driverShell(model)]) {
      const [paint,trim]=shell;
      const {position,glow}=trim.attributes;
      if (shell.length===2) {
        const feet=new Set();
        for (let i=0;i<position.count;i++) {
          const y=position.getY(i);
          assert.ok(y>=-1e-6);
          if (y>1e-6) continue;
          const x=position.getX(i), z=position.getZ(i);
          near(Math.abs(x),CAR_AXLES.halfTrack,.122);
          near(Math.abs(z),CAR_AXLES.front,.001);
          feet.add(Math.sign(x)*2+Math.sign(z));
        }
        assert.equal(feet.size,4);
      }
      const p=paint.attributes.position;
      for (let i=0;i<p.count;i++) {
        assert.ok(Math.abs(p.getZ(i))<=hl+.01 && Math.abs(p.getX(i))<=hw+.225);
        assert.ok(p.getY(i)<=height+.066);
      }
      // 牌中心向内发射射线，先碰到牌面，再碰到格栅和车身。
      const meshes=[paint,trim].map(g=>new Mesh(g,new MeshBasicMaterial()));
      for (const s of [-1,1]) {
        const plate=s===1 ? 10 : 11, y=position.getY(glow.array.indexOf(plate));
        const ray=new Raycaster(new Vector3(0,y,s*(hl+1)),new Vector3(0,0,-s));
        const hit=ray.intersectObjects(meshes)[0];
        assert.equal(hit.object,meshes[1]);
        assert.equal(glow.getX(hit.face.a),plate);
      }
    }
  }
});

test('同批车各自按行驶距离转动轮辐，停车和车损不改变别车的轮圈、刹车或车牌', async () => {
  const { TYRE_RADIUS } = await load('actors/dynamics');
  const { HUB_TAG } = await load('world/carWheels');
  const { CAR_AXLES } = await load('world/vehicleSize');
  const pool=new CarPool(['sedan'],4);
  pool.begin(new Vector3());
  for (const [i,dist] of [0,.45,-.3].entries())
    pool.add('sedan',0,0,i*5,0,0,0,0xaaaaaa,i!==0,i===2,1,undefined,dist);
  pool.add('sedan',5,0,0,0,0,0,0xbbbbbb,true,false,1,crushed(),.2);
  pool.end();
  const intact=pool.group.children.find(m=>m.count===3);
  const {lamp,glow,registration}=intact.geometry.attributes;
  for (const [i,d] of [0,.45,-.3].entries()) {
    near(lamp.getZ(i),d/TYRE_RADIUS,1e-5);
    assert.equal(lamp.getY(i),i===2 ? 1 : 0);
    assert.equal(registration.getZ(i),registration.getZ(0));
  }
  for (const z of [CAR_AXLES.front,CAR_AXLES.rear])
    assert.ok(glow.array.some(tag=>Math.abs(tag-HUB_TAG-z)<1e-5));
  const dent=pool.group.children.find(m=>m.geometry.attributes.crush);
  assert.equal(dent.count,1);
  near(dent.geometry.attributes.lamp.getZ(0),.2/TYRE_RADIUS,1e-5);
});

test('运动轮圈转动时卡钳固定在转向节上，随前轮转向和悬架运动', async () => {
  const { CarMesh } = await load('world/vehicles');
  const car=new CarMesh('sedan',0x777777,1), state=new Chassis();
  const read=mesh=>Array.from({length:4},(_,i)=>{
    const m=new Matrix4();
    mesh.getMatrixAt(i,m);
    return m;
  });
  const start=read(car.calipers);
  state.steer=.35;
  const city={raster:new Set([0]),tileOf:()=>0,heightAt:x=>x*.03};
  car.animate(.36,6,state,false,0,city);
  const brakes=read(car.calipers), tyres=read(car.wheels);
  car.animate(.42,7,state,false,0,city);
  assert.deepEqual(read(car.calipers),brakes);
  assert.notDeepEqual(read(car.wheels),tyres);
  for (let i=0;i<4;i++) {
    assert.deepEqual(brakes[i].elements.slice(12),tyres[i].elements.slice(12));
    assert.notEqual(brakes[i].elements[13],start[i].elements[13]);
    assert.equal(brakes[i].elements[0]!==start[i].elements[0],i>=2);
  }
  car.dispose();
});

test('平地和斜坡车位按各车型轮距落地，过陡或四轮无法同时落地的位置不设车位', async () => {
  const { CAR_AXLES, VAN_AXLES, parkedPose } = await load('world/vehicleSize');
  const { carGeometry } = await load('world/vehicles');
  for (const type of ['sedan','suv','van']) {
    const axles = type === 'van' ? VAN_AXLES : CAR_AXLES;
    for (const grade of [0,.12,-.12]) {
      const road = (x,z) => 8.15 + grade*(x+.4*z);
      const yaw = 1.2, pose = parkedPose(Math.sin(yaw),Math.cos(yaw),axles,road);
      const g = new Group();
      g.rotation.set(pose.pitch,yaw,pose.bank,'YXZ');
      g.position.y = pose.y;
      g.updateMatrix();
      const vertices = carGeometry(type)[1].attributes.position;
      const low = [Infinity,Infinity,Infinity,Infinity], p = new Vector3();
      for (let i=0; i<vertices.count; i++) {
        p.fromBufferAttribute(vertices,i);
        const corner = (p.x > 0 ? 1 : 0) + (p.z > 0 ? 2 : 0);
        p.applyMatrix4(g.matrix);
        low[corner] = Math.min(low[corner],p.y-road(p.x,p.z));
      }
      for (const clearance of low) near(clearance,0,1e-5);
    }
  }
  assert.equal(parkedPose(0,1,CAR_AXLES,(x,z) => z*.6),null);
  assert.equal(parkedPose(0,1,CAR_AXLES,(x,z) => x*z*.05),null);
});

test('南头文化街坡道两辆路边车的四轮和接触阴影贴合路面，切换远景姿态不变', () => {
  const city = City.from(...mapFiles(),false), t = city.tileOf(-2188,-1665);
  const ox = city.bounds[0]+(t%city.nx)*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
  const parked = new ParkedCars();
  parked.add(t,buildTile(city,t).props.parked,ox,oz);
  const targets = [[-2187.98,-1668.53],[-2188.52,-1662.16]];
  for (const far of [false,true]) {
    parked.update(new Vector3(far ? -2290 : -2192,11,-1665));
    let cars = 0, shadows = 0;
    for (const mesh of parked.group.children) for (let i=0; i<mesh.count; i++) {
      const matrix = new Matrix4();
      mesh.getMatrixAt(i,matrix);
      const center = new Vector3().setFromMatrixPosition(matrix);
      if (!targets.some(([x,z]) => Math.hypot(center.x-x,center.z-z) < .02)) continue;
      const shadow = !!mesh.geometry.attributes.curve;
      if (shadow) shadows++;
      else cars++;
      const scale = new Vector3().setFromMatrixScale(matrix);
      for (const side of [-.82,.82]) for (const axle of [-1.42,1.42]) {
        const p = new Vector3(side/scale.x,0,axle/scale.z).applyMatrix4(matrix);
        near(p.y,city.ground(p.x,p.z) + (shadow ? .026 : 0),.01);
      }
    }
    assert.equal(cars,2);
    assert.equal(shadows,far ? 0 : 2);
  }
});

test('租车读档和下车后立即按坡向停稳，街区未加载也保留路面或桥面高度', async () => {
  const { Game } = await load('game/game');
  const city = City.from(...mapFiles(),false), p = actor(false);
  const world = Object.assign(p.w,{city,solids:new Solids(city),scene:new Group()});
  // 这里只检查车辆根节点在坡面上的变换。
  const car = Object.assign(Object.create(Ride.prototype),{
    kind:'car',type:'sedan',pos:new Vector3(),group:new Group(),
  });
  car.group.rotation.order = 'YXZ';
  const check = (heightAt) => {
    car.group.updateMatrix();
    for (const side of [-.798,.798]) for (const axle of [-1.42,1.42]) {
      const q = new Vector3(side,0,axle).applyMatrix4(car.group.matrix);
      near(q.y,heightAt(q.x,q.z),.001);
    }
  };
  const x = -2187.98, z = -1668.53, y = city.ground(x,z), t = city.tileOf(x,z);
  for (const yaw of [3.057,3.057-Math.PI]) {
    Game.prototype.park.call({world},car,{x,y,z,yaw});
    check((u,v) => city.ground(u,v));
  }
  city.raster.set(t,buildTile(city,t).raster);
  p.mount(car);
  car.pitch = car.bank = 0;
  assert.equal(p.dismount(),car);
  check((u,v) => city.ground(u,v));
  Game.prototype.park.call({world},car,{x:-816.85,z:-1472.65,y:28.12,yaw:-3.133665});
  check((u,v) => city.heightAt(u,v,28.12));
  car.dispose();
});

function mapFiles() {
  return ['city.json', 'terrain.bin', 'tiles.bin'].map(name => {
    const b = readFileSync('public/map/' + name);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  });
}

test('主线程和工作线程由同一份南山地图解码，建筑和路网一致', () => {
  const files = mapFiles();
  const a = City.from(...files), b = City.from(...files, false);
  assert.equal(a.buildings.length, b.buildings.length);
  assert.equal(a.roads.length, b.roads.length);
  assert.ok(a.pois.length > 0 && !b.pois.length);
  assert.equal(a.ground(-1749, -1485), b.ground(-1749, -1485));
  assert.ok(a.station('南头古城').ent.length > 0);
});

test('骑手握把跟随前叉，单车松开油门滑行，手刹优先于前进', () => {
  const p = actor(false);
  let released = 0;
  const bike = new Ride('bike','scooter',0xffcc22, () => released++);
  p.mount(bike);
  for (let i = 0; i < 60; i++) p.update(1/60,controls(0,1),0);
  const moving = p.speed;
  p.update(.05,controls(),0);
  assert.ok(p.speed > 0 && p.speed < moving);
  for (let i = 0; i < 60; i++) p.update(1/60,controls(0,1,'Space'),0);
  assert.equal(p.speed,0);
  for (const h of [.915,.94,1,1.04,1.08]) for (const steer of [-.55,0,.55]) {
    p.human.group.scale.setScalar(h);
    p.bikeSteer = steer;
    bike.bike.spin(0,.2,steer);
    p.sync();
    for (const side of [1,-1]) {
      const palm = p.human.bones[side > 0 ? 7 : 10].localToWorld(new Vector3(0,-.064,0));
      const handle = bike.bike.fork.localToWorld(new Vector3(.272*side,.255,-.2));
      assert.ok(palm.distanceTo(handle) < .005);
    }
  }
  assert.equal(p.dismount(), bike);
  assert.ok(p.ride === null && p.pos.distanceTo(bike.pos) > .7);
  bike.dispose();
  assert.equal(released,1);
});

test('电动车转向带动前叉，双手抓把，脚底贴踏板，停车下车收盔', () => {
  const p = actor(false), vehicle = new Ride('scooter','scooter',0xf2c230);
  p.mount(vehicle);
  const scooter = vehicle.mesh.scooter;
  for (let i=0; i<35; i++) p.update(1/60,controls(0,1),0);
  p.update(.05,controls(1,1),0);
  assert.ok(Math.abs(scooter.fork.rotation.y) > .02);
  assert.ok(Math.abs(scooter.wheels[0].rotation.x) > .02);
  assert.ok(p.helmet.visible);
  for (const height of [.915,.96,1,1.04,1.08]) for (const steer of [-.55,0,.55]) {
    p.human.group.scale.setScalar(height);
    p.bikeSteer = steer;
    scooter.spin(0,steer);
    p.sync();
    for (const side of [-1,1]) {
      const hand = p.human.bones[side > 0 ? 7 : 10].localToWorld(new Vector3(0,-.064,0));
      const handle = scooter.fork.localToWorld(new Vector3(.272*side,1.067,-.16));
      assert.ok(hand.distanceTo(handle) < .01,`握把误差 ${hand.distanceTo(handle)}, 身高系数 ${height}, 转向 ${steer}`);
      const sole = p.human.bones[side > 0 ? 13 : 16].localToWorld(new Vector3(0,-.10,.062));
      const step = vehicle.group.localToWorld(new Vector3(.109*side,.292,.166));
      assert.ok(sole.distanceTo(step) < .004);
    }
  }
  p.dismount();
  assert.equal(p.helmet.visible,false);
  assert.equal(scooter.fork.rotation.y,0);
  vehicle.dispose();
});

test('静态街景扩容后保留旧实例、颜色和变换，清空时不提交绘制', () => {
  const g = new Group(), batch = new InstanceBatch(g,new BoxGeometry(),new MeshBasicMaterial(),false,2);
  batch.begin();
  for (let i = 0; i < 15; i++) batch.add(i,2,-i,Math.PI/2,i % 2 ? 0xff0000 : 0x0000ff);
  batch.end();
  const mesh = g.children[0], m = new Matrix4();
  assert.equal(g.children.length,1);
  assert.equal(mesh.count,15);
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i,m);
    assert.ok(new Vector3(0,0,1).applyMatrix4(m).distanceTo(new Vector3(i+1,2,-i)) < 1e-5);
    assert.equal(mesh.instanceColor.getX(i),i%2);
  }
  batch.begin(); batch.end();
  assert.equal(mesh.visible,false);
  for (const g of [bikeGeometry(), umbrellaGeometry(true), umbrellaGeometry(false)]) {
    for (const a of Object.values(g.attributes)) assert.ok(a.array.every(Number.isFinite));
  }
});

test('会上色的街景批次一开始就带实例颜色，扩容前后着色器不变', () => {
  const g = new Group(), batch = new InstanceBatch(g,new BoxGeometry(),new MeshBasicMaterial(),false,2,true);
  assert.ok(g.children[0].instanceColor);
  batch.begin();
  for (let i = 0; i < 5; i++) batch.add(i,0,0,0,0xff0000);
  batch.end();
  assert.equal(g.children[0].instanceColor.count,8);
});

test('后台编译着色器时限制同时提交的数量，同类物体只编一次，灯光和渲染目标都会还原', async () => {
  const scene = new Group(), rare = new Group(), geo = new BoxGeometry(), shared = new MeshBasicMaterial();
  const parent = new Mesh(geo,shared);
  parent.add(new Mesh(geo,new MeshBasicMaterial()));
  scene.add(parent,new Mesh(geo,shared),new InstancedMesh(geo,shared,1));
  for (let i = 0; i < 4; i++) rare.add(new Mesh(geo,new MeshBasicMaterial()));
  const programs = [], compiled = [];
  let target = 'screen', lights = 'high', peak = 0;
  const engine = Object.create(Engine.prototype);
  engine.rt = 'hdr';
  engine.renderer = {
    info: { programs },
    getRenderTarget: () => target,
    setRenderTarget: t => { target = t; },
    compile(o, camera, from) {
      assert.equal(target,'hdr');
      assert.equal(lights,'low');
      assert.equal(from,scene);
      o.traverse(q => compiled.push([q.material.id,!!q.isInstancedMesh].join()));
      const ready = performance.now() + 25;
      programs.push({ usedTimes:1, isReady:() => performance.now() >= ready });
      peak = Math.max(peak,programs.filter(p => !p.isReady()).length);
    },
  };
  await engine.prepare(scene,[scene,rare],2,run => {
    lights = 'low';
    try { run(); } finally { lights = 'high'; }
    assert.equal(target,'screen');
  });
  assert.equal(compiled.length,7);
  assert.equal(new Set(compiled).size,7);
  assert.equal(peak,2);
  assert.equal(lights,'high');
  assert.ok(programs.every(p => p.isReady()));
});

test('远景实例按树种拼接，跨地块保留坐标、形状和颜色，卸载没有残影', () => {
  const source = new Group(), dest = new Group(), geo = new BoxGeometry(), mat = new MeshBasicMaterial();
  const a = new InstanceBatch(source,geo,mat,false,16), b = new InstanceBatch(dest,geo,mat,false,1);
  a.begin();
  for (let i = 0; i < 12; i++) a.add(i,2,i+2,-Math.PI/2,0x00ff00,2);
  a.end();
  b.begin();
  b.append(source.children[0],384,-768);
  b.append(source.children[0],0,0);
  b.end();
  assert.equal(dest.children.length,1);
  const mesh = dest.children[0], m = new Matrix4();
  assert.equal(mesh.count,24);
  mesh.getMatrixAt(4,m);
  assert.ok(new Vector3(0,0,1).applyMatrix4(m).distanceTo(new Vector3(386,2,-762)) < 1e-5);
  mesh.getMatrixAt(16,m);
  assert.equal(m.elements[12],4);
  assert.equal(mesh.instanceColor.getY(16),1);
  b.begin();
  b.end();
  assert.equal(mesh.visible,false);
  assert.equal(mesh.count,0);
});

test('车窗倒影在角度接缝两侧连续，近楼和较高的远楼都能入镜', () => {
  const view = new GlassView(), p = new Vector3(), sky = new Color();
  const wall = (d,h) => ({ base: 0, h, rings: [Float32Array.of(-5,d,5,d,5,d+1,-5,d+1)] });
  const map = { buildingsIn: () => [wall(25,80),wall(10,10)] };
  view.update(map,p,p,sky,sky);
  const { data, width } = view.walls.image;
  assert.ok(data.every(Number.isFinite));
  for (const col of [0,width-1]) {
    near(Math.abs(data[4*col+2]),10,1e-6);
    assert.equal(data[4*col+3],10);
    assert.equal(data[(width+col)*4+3],80);
  }
  const v = view.walls.version;
  view.update(map,p,p,sky,sky);
  assert.equal(view.walls.version,v);
  p.z = 100;
  view.update(map,p,p,sky,sky);
  assert.equal(data[3],0);
  assert.ok(view.walls.version > v);
  view.walls.dispose();
});

test('轮胎和脚步水花有固定预算，暂停时静止，停车和传送可清空', () => {
  const p = actor(true,1), fx = new MotionFx(p.w.city);
  const update = dt => fx.update(dt,p,{cars:[]},{list:[]},p.pos,[p.ride],1,1,720,false);
  p.speed = 24;
  for (let i = 0; i < 300; i++) update(1/60);
  assert.ok(fx.points.visible);
  assert.equal(fx.points.geometry.drawRange.count,256);
  const old = fx.index;
  update(0);
  assert.equal(fx.index,old);
  p.speed = 0;
  for (let i = 0; i < 70; i++) update(1/60);
  assert.equal(fx.points.visible,false);
  p.ride = null;
  fx.step(p,1,true);
  update(1/60);
  assert.equal(fx.points.visible,true);
  fx.reset();
  update(1/60);
  assert.equal(fx.points.visible,false);
  assert.equal(fx.index,0);
});

test('自动画质忽略偶发长帧，连续掉帧才调低，读取损坏的偏好也不影响开局', () => {
  const auto = new AutoQuality();
  for (let i = 0; i < 700; i++) assert.equal(auto.sample(i % 103 ? 1/60 : .55, 'high'), null);
  let q = 'high';
  for (let i = 0; i < 200; i++) {
    const next = auto.sample(1/24,q);
    if (next) { q = next; auto.reset(); }
  }
  assert.equal(q,'medium');
  for (let i = 0; i < 200; i++) q = auto.sample(1/22,q) ?? q;
  assert.equal(q,'low');
  assert.deepEqual(readPreferences('null'), {});
  assert.deepEqual(readPreferences('not-json'), {});
  assert.equal(readPreferences('{"q":"ultra","s":"fast"}').q,undefined);
  assert.equal(readPreferences('{"v":0.2}').q,undefined);
  assert.deepEqual(readPreferences('{"q":"medium","s":-2,"v":0,"m":3}'),{q:'medium',s:.1,v:0,m:1});
});

test('道路退界只裁掉伸进街道的一侧，保留高架下建筑、雨棚和内院', async () => {
  const { clearStreetFronts } = await import('../tools/street-fronts.mjs');
  const road = [0,0,2,72,0,[],[0,-200,0,400]];
  const wall = [15,-50,165,0,0,100,-165,0];
  const buildings = [
    [4,180,0,0,0,-1,[wall]], [4,180,40,0,0,-1,[wall]],
    [8,60,0,0,0,-1,[wall]], [4,180,0,0,0,-1,[wall,[90,-10,0,20,20,0,0,-20]]],
  ];
  const map = { kinds:['residential'], roads:[road], buildings };
  road[4] = 4;
  assert.equal(clearStreetFronts(map),0);
  road[4] = 0;
  assert.equal(clearStreetFronts(map),1);
  let x = 0;
  const xs = buildings[0][6][0].filter((_,i) => i%2 === 0).map(dx => x += dx);
  assert.ok(Math.min(...xs) >= 58);
  assert.equal(Math.max(...xs),180);
  for (const b of buildings.slice(1)) assert.equal(b[6][0],wall);
  assert.equal(clearStreetFronts(map),0);
});

async function streetCrowd(city,solids,model,count = 6) {
  const { Peds } = await load('world/peds'), { Nav } = await load('world/nav');
  const nav = new Nav(city), cam = new PerspectiveCamera();
  const people = Array.from({length:14},() => ({
    near:model ?? new BoxGeometry(),mid:new BoxGeometry(),far:new BoxGeometry(),height:1,
  }));
  const crowd = new Peds(city,nav,people,count,1,solids);
  crowd.setMax(count);
  crowd.density = 0;
  const tick = (x,z,dt=1/30) => crowd.update(dt,x,city.ground(x,z),z,cam,{cars:[]},{r:.4,v:0});
  return { crowd, nav, tick };
}

function shoeGaps(model,city) {
  // 测变形后的整圈鞋底，包括弧形鞋尖，避免只测脚踝高度漏掉前掌穿地。
  const pos = model.attributes.position, v = new Vector3(), soles = [[],[]];
  for (let i=0; i<pos.count; i++) {
    if (pos.getY(i) <= .03) soles[pos.getX(i)>0 ? 0 : 1].push(i);
  }
  return (h,y) => {
    h.group.updateMatrixWorld(true);
    return soles.map(indices => {
      let gap = Infinity;
      for (const i of indices) {
        h.mesh.getVertexPosition(i,v).applyMatrix4(h.mesh.matrixWorld);
        gap = Math.min(gap,v.y-city.heightAt(v.x,v.z,y));
      }
      return gap;
    });
  };
}

test('主角在南头文化街慢走、常速和冲刺上下坡，脚步与鞋底触地同步，停稳后双脚贴地', async () => {
  const { Nav } = await load('world/nav');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const t = city.tileOf(-2185,-1662), tile = buildTile(city,t);
  city.raster.set(t,tile.raster);
  solids.add(tile,city.bounds[0]+t%city.nx*city.tile,city.bounds[1]+Math.floor(t/city.nx)*city.tile);
  const p = new Player({city,solids},{push:()=>null},randomLook(makeRng(123)));
  const h = p.human, gaps = shoeGaps(h.mesh.geometry,city);
  for (const dir of [-1,1]) for (const [keys,speed,fps,s] of [
    [['KeyC'],1.45,60,.92],[[],3.7,30,1],[['ShiftLeft'],6.6,20,1.08],[['ShiftRight'],6.6,144,.94],
  ]) {
    const q = nav.pose(city.roads[9097],dir<0 ? 282 : 273,dir,-dir*5.3,{});
    const yaw = Math.atan2(q.ux,q.uz), go = controls(0,1,...keys), stop = controls();
    h.group.scale.setScalar(s);
    p.place(q.x,q.z,yaw);
    const start = p.pos.y, steps = [0,0];
    p.onStep = () => {
      const foot = h.stepIndex%2 ? 0 : 1;
      assert.ok(gaps(h,p.pos.y)[foot] < .004);
      steps[foot]++;
    };
    let air = 0;
    for (let frame=0; frame<fps*1.5; frame++) {
      p.update(1/fps,go,yaw);
      const min = Math.min(...gaps(h,p.pos.y));
      assert.ok(min >= 0,`dir=${dir} speed=${speed} frame=${frame} gap=${min}`);
      // 跑步蹬地后有短暂腾空，走路始终至少有一只脚支撑。
      air = min > .004 ? air+1 : 0;
      assert.ok(air <= (speed < 2 ? 0 : Math.ceil(.12*fps)));
    }
    near(p.speed,speed,.01);
    assert.ok((start-p.pos.y)*dir > .15);
    assert.ok(steps.every(n => n>0));
    for (let i=0; i<fps; i++) p.update(1/fps,stop,yaw);
    assert.ok(gaps(h,p.pos.y).every(d => d >= 0 && d < .004));
  }
});

test('主角过坡顶、起跳、落地和斜坡转身时鞋底不穿地，空中不播放脚步', () => {
  const p = actor(false), city = p.w.city, h = p.human;
  city.ground = city.heightAt = (x,z) => .055*x+.18*z-.32*Math.max(0,z);
  const gaps = shoeGaps(h.mesh.geometry,city);
  for (const key of ['KeyC','ShiftLeft']) {
    h.group.scale.setScalar(.92);
    p.place(0,-2,0);
    const input = controls(0,1,key);
    let landed = 0, peak = 0;
    p.onLand = () => landed++;
    p.onStep = () => assert.ok(p.grounded);
    for (let i=0; i<420; i++) {
      const wasGrounded = p.grounded;
      p.update(1/144,i===230 ? controls(0,1,key,'Space') : input,i<370 ? 0 : Math.PI/2);
      const min = Math.min(...gaps(h,p.pos.y));
      assert.ok(min >= 0,`${key} frame=${i} gap=${min}`);
      if (p.grounded && (!wasGrounded || key==='KeyC')) assert.ok(min < .005);
      if (!p.grounded) peak = Math.max(peak,min);
    }
    assert.equal(landed,1);
    assert.ok(peak > .6);
  }
});

test('坡面接触阴影跟随纵横坡度，左右脚的水花从落脚处溅起', () => {
  const p = actor(false,1), city = p.w.city, fx = new MotionFx(city);
  city.ground = city.heightAt = (x,z) => .08*x-.14*z;
  const input = controls(0,1,'ShiftLeft'), yaw = .63;
  p.place(0,0,yaw);
  let count = 0;
  p.onStep = () => {
    const foot = p.human.boneWorld(count++%2 ? 'footR' : 'footL');
    const i = fx.index;
    fx.step(p,1,false);
    near(fx.pos.getX(i),foot.x,1e-5);
    near(fx.pos.getZ(i),foot.z,1e-5);
    near(fx.pos.getY(i),city.heightAt(foot.x,foot.z)+.04,1e-5);
  };
  for (let i=0; i<60; i++) p.update(1/60,input,yaw);
  assert.ok(count>=3);
  fx.update(1/60,p,{cars:[]},{list:[]},p.pos,[],1,0,720,false);
  const matrix = new Matrix4();
  fx.contacts.mesh.getMatrixAt(0,matrix);
  for (const x of [-1,1]) for (const z of [-1,1]) {
    const v = new Vector3(x,0,z).applyMatrix4(matrix);
    near(v.y-city.heightAt(v.x,v.z),.026,1e-5);
  }
});

test('南头文化街上下坡时两只鞋都不穿地，支撑脚着地，摆动脚有抬起', async () => {
  const { buildHumanGeometry } = await load('actors/humanoid');
  const city = City.from(...mapFiles(),false), tile = city.tileOf(-2185,-1662);
  city.raster.set(tile,buildTile(city,tile).raster);
  const model = buildHumanGeometry(randomLook(makeRng(6*977+31)));
  const { crowd, nav, tick } = await streetCrowd(city,new Solids(city),model);
  const e = nav.edgesOf(9097).find(e => e.s0 < 272 && e.s1 > 283);
  const measure = shoeGaps(model,city);
  const p = crowd.list[0];
  for (const [dir,s,fps,rain,phone] of [[-1,.94,60,false,false],[1,1.07,20,true,false],[-1,1,30,false,true]]) {
    crowd.clear();
    crowd.rain = rain;
    const t = dir < 0 ? 282 : 274, q = nav.pose(e.r,t,dir,-dir*5.3,{});
    const y = city.heightAt(q.x,q.z,city.ground(q.x,q.z));
    Object.assign(p,{on:true,e,t,s,dir,phone,side:-dir,phase:0,pace:1.4,v:1.4,
      x:q.x,z:q.z,y,yaw:Math.atan2(q.ux,q.uz)});
    const lifted = [0,0];
    for (let frame=0; frame<fps*4; frame++) {
      tick(q.x-5,q.z,1/fps);
      const h = crowd.rigs[p.rig].h;
      const gaps = measure(h,p.y);
      gaps.forEach((gap,foot) => lifted[foot] = Math.max(lifted[foot],gap));
      const contact = Math.min(...gaps);
      assert.ok(contact >= 0 && contact < .004, `dir=${dir} frame=${frame} gap=${contact}`);
    }
    assert.ok(lifted.every(h => h > .045));
    assert.ok((y-p.y)*dir > .4);
  }
});

test('平地支撑期间鞋底不会随身体向前滑动，步幅适应身高', async () => {
  const road = { id:0,kind:16,w:3,p:[0,-40,0,40],n:[0,0,1,1] };
  const city = { ...flatCity(),roads:[road],nodeCount:2,roadsIn:()=>[0],wet:()=>false };
  const { crowd, nav, tick } = await streetCrowd(city,new Solids(city));
  const p = crowd.list[0];
  for (const s of [.94,1.07]) {
    crowd.clear();
    Object.assign(p,{on:true,e:nav.edges[0],t:40,x:0,z:0,s,phase:.4*Math.PI*2,pace:1.4,v:1.4});
    tick(6,0,1/60);
    const h = crowd.rigs[p.rig].h, start = h.boneWorld('footL');
    for (let i=0; i<8; i++) {
      tick(6,0,1/60);
      near(h.boneWorld('footL').distanceTo(start),0,.001);
    }
    assert.ok(p.z > .19);
  }
});

test('路人切换为合批模型后仍按行进方向取纵横坡度，桥上不采下层地面', async () => {
  const road = { id:0,kind:16,w:3,p:[-40,0,40,0],n:[0,0,1,1] };
  const city = { ...flatCity(),roads:[road],nodeCount:2,roadsIn:()=>[0],wet:()=>false,
    surface:()=>Surf.Walk,heightAt:(x,z,y) => y > 5 ? 8+.12*x+.07*z : 0 };
  const { crowd, nav, tick } = await streetCrowd(city,new Solids(city));
  const p = crowd.list[0];
  Object.assign(p,{on:true,e:nav.edges[0],t:40,y:8,yaw:Math.PI/2,pace:1.4,v:1.4});
  tick(0,4);
  assert.equal(p.rig,0);
  const phase = p.phase;
  for (const distance of [32,46]) {
    crowd.setMax(6);
    tick(0,distance);
    assert.equal(p.rig,-1);
    const mesh = crowd.mesh.body.find(m => m.count > 0), anim = mesh.geometry.attributes.anim;
    near(anim.getZ(0),-.07,1e-6);
    near(anim.getW(0),.12,1e-6);
    near(anim.getY(0)*Math.PI*2,p.phase,1e-6);
    assert.ok(p.phase > phase);
  }
});

test('南头文化街两个方向的行人绕过树干并走过楼角，保持在人行道上', async () => {
  const city = City.from(...mapFiles(),false), solids = new Solids(city);
  const x = -2186.2, z = -1696.48, t = city.tileOf(x,z), tile = buildTile(city,t);
  city.raster.set(t,tile.raster);
  solids.add(tile,city.bounds[0]+t%city.nx*city.tile,city.bounds[1]+Math.floor(t/city.nx)*city.tile);
  const { crowd, nav, tick } = await streetCrowd(city,solids);
  const e = nav.edgesOf(9097).find(e => e.s0 < 243 && e.s1 > 259);
  for (const [a,stride] of [[tile.signs,8],[tile.props.ac,5]]) {
    assert.ok(a.length);
    for (let i=0; i<a.length; i+=stride) {
      const x = city.bounds[0]+t%city.nx*city.tile+a[i], z = city.bounds[1]+Math.floor(t/city.nx)*city.tile+a[i+2];
      const dx = stride === 8 ? a[i+4]*a[i+5]/2 : Math.cos(a[i+3])*.41;
      const dz = stride === 8 ? -a[i+3]*a[i+5]/2 : -Math.sin(a[i+3])*.41;
      const bottom = a[i+1] - (stride === 8 ? a[i+6]/2 : .28);
      for (const k of [-1,0,1]) assert.ok(bottom - city.ground(x+dx*k,z+dz*k) - .15 > 2.299);
    }
  }
  for (let s=243; s<=259; s+=.25) {
    const q = nav.pose(e.r,s,1,-5.3,{});
    assert.equal(city.resolve(q,city.ground(q.x,q.z),.34),false);
  }
  for (const [i,p] of crowd.list.entries()) {
    const dir = i<3 ? 1 : -1, lat = (i%3-1)*.9, t = dir>0 ? 243.535 : 258.25;
    const q = nav.pose(e.r,t,dir,-dir*(5.3+lat*.25),{});
    Object.assign(p,{on:true,e,t,dir,lat,side:-dir,pace:1.4,v:1.4,x:q.x,z:q.z,
      yaw:Math.atan2(q.ux,q.uz),y:city.heightAt(q.x,q.z,city.ground(q.x,q.z)+.3)});
  }
  for (let i=0; i<18*30; i++) {
    tick(x,z);
    for (const p of crowd.list) {
      assert.ok(p.on);
      assert.equal(city.resolve({...p},p.y,.295),false);
      assert.equal(solids.push({...p},p.y,.295),false);
      assert.notEqual(city.surface(p.x,p.z),Surf.Road);
    }
  }
  crowd.list.forEach((p,i) => assert.ok(i<3 ? p.z > -1680 : p.z < -1703));
});

test('行人不走机动车道，只从斑马线过街，没有斑马线的街角沿人行道转弯', async t => {
  const random = Math.random;
  t.after(() => { Math.random = random; });
  Math.random = makeRng(7);
  const city = City.from(...mapFiles(),false);
  let walked = 0, crossed = 0, turned = 0;
  // 桃园是双向分开的大路口，世界之窗的步道节点落在路中央。
  for (const name of ['桃园','世界之窗']) {
    const [x,z] = city.station(name).ent[0], solids = new Solids(city);
    for (let t=0; t<city.nx*city.nz; t++) {
      const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
      if (Math.hypot(Math.max(ox-x,0,x-ox-city.tile),Math.max(oz-z,0,z-oz-city.tile)) > 150) continue;
      const tile = buildTile(city,t);
      city.raster.set(t,tile.raster);
      solids.add(tile,ox,oz);
    }
    const { crowd, nav, tick } = await streetCrowd(city,solids,undefined,50);
    crowd.density = 1;
    // 华夏路过街点在随机人群的生成范围边缘。安排两人从不同路沿出发，
    // 保证每次都实际走过斑马线，其余人照常随机选路。
    if (name==='世界之窗') {
      const r=city.roads[14102], [a,b]=nav.edgesOf(r.id);
      assert.ok(r.crossing);
      for (const dir of [1,-1]) {
        const p=crowd.list[dir===1 ? 0 : 1], s=a.s1-dir*5, q=nav.pose(r,s,dir,.45,{});
        Object.assign(p,{on:true,e:dir===1?a:b,dir,t:s,lat:.45,pace:1.4,v:1.4,x:q.x,z:q.z,
          y:city.heightAt(q.x,q.z,city.ground(q.x,q.z)),yaw:Math.atan2(q.ux,q.uz)});
      }
    }
    const roads = new Map();
    for (let i=0; i<40*20; i++) {
      tick(x,z,.05);
      if (i%5) continue;
      for (const p of crowd.list) {
        if (!p.on) { roads.delete(p); continue; }
        if (roads.has(p) && roads.get(p) !== p.e.r.id) turned++;
        roads.set(p,p.e.r.id);
        if (Math.abs(p.y-city.ground(p.x,p.z)) > .6) continue;
        walked++;
        if (city.surface(p.x,p.z) !== Surf.Road) continue;
        const r = city.nearestRoad(p.x,p.z,30,r => r.kind < 15 && r.kind !== 7 && r.kind !== 8);
        if (!r || r.d > r.r.w/2-.1) continue;
        assert.ok(city.nearestRoad(p.x,p.z,2.3,r => r.crossing),`${name} ${p.x.toFixed(1)},${p.z.toFixed(1)}`);
        crossed++;
      }
    }
  }
  assert.ok(walked > 8000 && crossed > 20 && turned > 15,`${walked} ${crossed} ${turned}`);
});

test('地图编译只在有足够接坡距离的地面过街点调整匝道纵坡', async () => {
  const { gradeRoads } = await import('../tools/road-profile.mjs');
  const profile = (length,bridge=false) => {
    const ramp = {kind:11,car:true,width:5,oneway:true,n:[1,2,3],p:[[-length,0],[0,0],[length,0]]};
    const path = {kind:18,crossing:true,bridge,width:2.6,n:[4,2,5],p:[[0,-10],[0,0],[0,10]]};
    gradeRoads([ramp,path],new Map([[1,9],[3,9]]),()=>0,[],-1);
    assert.equal(ramp.y[0],9);
    assert.equal(ramp.y.at(-1),9);
    return ramp;
  };
  const ramp = profile(100), i = ramp.n.indexOf(2);
  for (const j of [i-1,i,i+1]) assert.equal(ramp.up[j],0);
  assert.ok(ramp.p[i-1][0]<=-3 && ramp.p[i+1][0]>=3);
  // 短引道与架空通道维持原来的 7.5% 纵坡。
  for (const r of [profile(60),profile(100,true)]) {
    near(r.y[r.n.indexOf(2)],9-r.p.at(-1)[0]*.075,.001);
  }
});

test('大冲深南大道回转匝道在两处斑马线前落地，行人双向过街不穿防撞墙', async () => {
  const { deckMesh } = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), solids = new Solids(city);
  const ramp = city.roads[13169], ids = city.decks.flatMap((d,i)=>d.road===ramp.id ? [i] : []);
  const { barriers } = deckMesh(city,ids,0,0);
  assert.ok(barriers.length);
  solids.addBarriers(barriers);
  const t = city.tileOf(1910,-1502), tile = buildTile(city,t);
  const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
  city.raster.set(t,tile.raster);
  solids.add(tile,ox,oz);
  const { crowd,nav,tick } = await streetCrowd(city,solids,undefined,4);
  // 深南大道的桥墩原本压住了两处过街点之间的步道边缘。
  assert.ok(city.blocksPier(1908.77,-1461.8,city.ground(1908.77,-1461.8),8.7,1.43));
  const walkers = [];
  for (const id of [13234,13235]) {
    const r = city.roads[id], [a,b] = nav.edgesOf(id);
    assert.ok(r.crossing && !r.raised);
    const {x,z} = nav.pose(r,a.s1,1,0,{});
    assert.equal(city.surface(x,z),Surf.Road);
    assert.ok(!city.lane(x,z) && city.lane(x-4,z));
    // 过街范围内是连续的地面沥青，斑马线直接画在上面。
    let painted = 0;
    for (let s=a.s1-2; s<=a.s1+2; s+=.1) {
      const q = nav.pose(r,s,1,0,{});
      near(city.heightAt(q.x,q.z,city.ground(q.x,q.z)+2),city.ground(q.x,q.z),.001);
      if (surfacesAt(tile.marks,q.x-ox,q.z-oz).length) painted++;
    }
    assert.ok(painted>12 && painted<30);
    for (const dir of [-1,1]) {
      const p = crowd.list[walkers.length], e = dir>0 ? a : b, s = a.s1-dir*5;
      const q = nav.pose(r,s,dir,0,{});
      assert.equal(city.surface(q.x,q.z),Surf.Path);
      Object.assign(p,{on:true,e,dir,t:s,pace:1.4,v:1.4,x:q.x,z:q.z,yaw:Math.atan2(q.ux,q.uz),
        y:city.heightAt(q.x,q.z,city.ground(q.x,q.z))});
      walkers.push({p,z,dir});
    }
  }
  for (let i=0; i<7*30; i++) {
    tick(1900,-1477);
    for (const p of crowd.list) {
      assert.ok(p.on && !city.lane(p.x,p.z));
      assert.equal(solids.push({...p},p.y,.29),false);
    }
  }
  for (const {p,z,dir} of walkers) assert.ok((p.z-z)*dir>3.5);
});

test('全图步行与骑行路线不穿防撞墙，同层步道的栏杆让出接入口', async () => {
  const { Nav } = await load('world/nav'), { deckMesh } = await load('world/tilegen');
  const { CAR_KINDS, CURB } = await load('world/city'), { deckHeight } = await load('world/roadShape');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const rails = new Cells(24), cars = [];
  for (const [i,d] of city.decks.entries()) {
    if (city.roads[d.road].kind<CAR_KINDS) { cars.push(i); continue; }
    const p = deckMesh(city,[i],0,0).rail?.pos;
    if (!p) continue;
    // 除碰撞体外，单独检验实际生成的每个栏杆四边形的底边。
    for (let j=0; j<p.length; j+=12) {
      const [x,y,z,u,h,v] = p.subarray(j,j+6);
      rails.add([Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v)],
        {road:d.road,x,y,z,dx:u-x,dy:h-y,dz:v-z});
    }
  }
  for (let i=0; i<cars.length; i+=80) solids.addBarriers(deckMesh(city,cars.slice(i,i+80),0,0).barriers);
  let paths = 0, crossings = 0;
  const q = {}, body = {};
  for (const r of city.roads) if (r.kind>=CAR_KINDS) {
    paths++;
    if (r.crossing) crossings++;
    for (const offset of r.crossing ? [-.85,0,.85] : [0]) {
      for (let s=0; s<r.len+.2; s+=.2) {
        nav.pose(r,Math.min(s,r.len),1,offset,q);
        if (!city.dGrid.at(q.x,q.z).length) continue;
        const y = Number.isNaN(q.y) ? city.ground(q.x,q.z)+CURB : q.y;
        body.x = q.x; body.z = q.z;
        if (solids.push(body,y,.34)) assert.fail(`步道 ${r.id} 的 ${s.toFixed(1)} 米处撞到防撞墙`);
        if (r.crossing && city.dGrid.at(q.x,q.z).some(d=>city.roads[d.road].kind<CAR_KINDS &&
            Math.abs((deckHeight(d,q.x,q.z) ?? Infinity)-y)<.55))
          assert.ok(!city.lane(q.x,q.z,y),`斑马线 ${r.id} 的 ${s.toFixed(1)} 米处不能通行`);
      }
    }
    for (let i=0; i+3<r.p.length; i+=2) {
      const x = r.p[i], z = r.p[i+1], u = r.p[i+2], v = r.p[i+3], dx = u-x, dz = v-z;
      for (const rail of rails.near(Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v))) {
        const det = dx*rail.dz-dz*rail.dx;
        if (rail.road===r.id || Math.abs(det)<.01) continue;
        const t = ((rail.x-x)*rail.dz-(rail.z-z)*rail.dx)/det, a = ((rail.x-x)*dz-(rail.z-z)*dx)/det;
        if (a<0 || a>1 || t<0 || t>1) continue;
        const px = x+dx*t, pz = z+dz*t, span = r.spans?.[i/2];
        const y = (span && deckHeight(span,px,pz)) ?? city.ground(px,pz)+CURB;
        const gap = rail.y+a*rail.dy-y;
        assert.ok(gap<=-1.1 || gap>1.7,`步道 ${r.id} 与 ${rail.road} 的栏杆相交`);
      }
    }
  }
  assert.ok(paths>=12518 && crossings>=1812);
});

test('架空斑马线贴合桥面，行人双向走过后能回到步道，车道两侧的护栏仍挡车', async () => {
  const { deckMesh } = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), solids = new Solids(city);
  const ids = city.decks.flatMap((d,i)=>d.road===1091 || d.road===1163 ? [i] : []);
  const {deck,marks,barriers} = deckMesh(city,ids,0,0);
  solids.addBarriers(barriers);
  const {crowd,nav,tick} = await streetCrowd(city,solids,undefined,2);
  const r = city.roads[1163], [a,b] = nav.edgesOf(r.id), mid = nav.pose(r,a.s1,1,0,{});
  const t = city.tileOf(mid.x,mid.z), tile = buildTile(city,t);
  city.raster.set(t,tile.raster);
  assert.ok(mid.y>city.ground(mid.x,mid.z)+4);
  let stripes = 0;
  for (let s=a.s1-3; s<a.s1+3; s+=.1) {
    const q = nav.pose(r,s,1,0,{});
    const road = surfacesAt(deck,q.x,q.z).filter(v=>v.surf===Surf.Road);
    assert.ok(road.length && !surfacesAt(deck,q.x,q.z).some(v=>v.surf===Surf.Path));
    near(q.y,road[0].y,.002);
    if (surfacesAt(marks,q.x,q.z).some(v=>Math.abs(v.y-q.y-.012)<.002)) stripes++;
  }
  assert.ok(stripes>20 && stripes<48);
  for (const dir of [1,-1]) {
    const p = crowd.list[dir===1 ? 0 : 1], s = a.s1-dir*6, q = nav.pose(r,s,dir,0,{});
    Object.assign(p,{on:true,e:dir===1?a:b,dir,t:s,lat:0,pace:1.4,v:1.4,x:q.x,z:q.z,y:q.y,yaw:Math.atan2(q.ux,q.uz)});
  }
  for (let i=0; i<9*30; i++) {
    tick(mid.x+15,mid.z);
    for (const p of crowd.list) assert.ok(p.on && !city.lane(p.x,p.z,p.y) && Math.abs(p.y-mid.y)<1.2);
  }
  for (const [i,p] of crowd.list.entries())
    assert.ok(((p.x-mid.x)*mid.ux+(p.z-mid.z)*mid.uz)*(i ? -1 : 1)>4);
  assert.ok(barriers.length>8);
  for (let i=0; i<barriers.length; i+=8) {
    const [x,y,z,u,h,v] = barriers.subarray(i,i+6);
    assert.ok(solids.push({x:(x+u)/2,z:(z+v)/2},(y+h)/2,.3));
  }
});

test('沿河绿道穿过桥下保留净高，路面和两岸分层', async () => {
  const city = City.from(...mapFiles(),false);
  for (const [x,z] of [[-4659.86,-15.88],[-4691.8,-2030.7],[-4663.85,-6.57],[-4700.25,-2038.16],
      [1276,1972],[1285,1974],[-2344,5021],[2086,-1495]]) {
    const ground = city.ground(x,z), ceiling = city.ceilingAt(x,z,ground);
    assert.ok(Number.isFinite(ceiling) && ceiling-ground>2.1,`${x},${z} 净空 ${ceiling-ground}`);
    assert.ok(!city.deckAt(x,z,ground));
  }
});

test('行人遇到楼墙会绕行，走不通就掉头，碰撞阻止移动时脚步和速度同时停止', async () => {
  const road = { id:0,kind:16,w:3,p:[0,-40,0,40],n:[0,0,1,1] };
  let width = 2;
  const city = { ...flatCity(),roads:[road],nodeCount:2,roadsIn:()=>[0],wet:()=>false,
    surface:()=>Surf.Walk,resolve:(p,y,r)=>pushBox(p,r,0,0,0,1,3,width) };
  const { crowd, nav, tick } = await streetCrowd(city,new Solids(city));
  const p = crowd.list[0];
  Object.assign(p,{on:true,e:nav.edges[0],t:32,z:-8,pace:1.5,v:1.5});
  for (let i=0; i<15*30; i++) {
    tick(7,0);
    assert.ok(p.on);
    assert.equal(city.resolve({...p},0,.29),false);
  }
  assert.ok(p.z > 6);
  width = 50;
  Object.assign(p,{x:0,z:-3.3,t:38.5,dir:1,yaw:0,scan:.5,v:1.5});
  const phase = p.phase;
  const [block] = tick(7,0);
  near(p.v,0,1e-6);
  near(p.phase,phase,1e-6);
  near(block.vz,0,1e-6);
  for (let i=0; i<120; i++) tick(7,0);
  assert.ok(p.on && p.dir === -1 && p.z < -7);
});

test('南头文化街楼角退让后入口畅通，临时停车时仍能绕行并接回青旅路线', () => {
  const C = City.from(...mapFiles(),false), solids = new Solids(C);
  const x = -2184.952, z = -1684.210;
  const ids = new Set();
  for (const dx of [-32,32]) for (const dz of [-32,32]) ids.add(C.tileOf(x+dx,z+dz));
  for (const t of ids) {
    const tile = buildTile(C,t);
    C.raster.set(t,tile.raster);
    solids.add(tile,C.bounds[0]+(t%C.nx)*C.tile,C.bounds[1]+Math.floor(t/C.nx)*C.tile);
  }
  const nav = new FootPath(C,solids);
  const dest = [-2182.5639,-1734.6733];
  const route = [[-2188.60,-1690.90],[-2183.4257,-1699.6018],[-2185.67,-1708.1961],dest];
  assert.equal(nav.clear(x,z,route[0],.3),true);
  solids.park({x:-2186.36,y:C.ground(-2186.36,-1689.6),z:-1689.6},-.08,2.38,.93,1.48);
  assert.equal(nav.clear(x,z,route[0],.3),false);
  nav.repair(x,C.heightAt(x,z),z,route,false);
  assert.deepEqual(route.at(-1),dest);
  let a = x, b = z;
  for (const pt of route) {
    if (pt[1] < -1705) break;
    assert.ok(nav.clear(a,b,pt,.3), JSON.stringify({a,b,pt,route}));
    assert.ok(Math.hypot(pt[0]-a,pt[1]-b) > .35);
    [a,b] = pt;
  }
  assert.ok(b < -1695);
});

test('摩天轮在远近切换和整周旋转中保持 28 个观景舱水平，支座随地块装卸', async () => {
  const { Wheel } = await load('world/wheel');
  const wheel = new Wheel(), origin = wheel.group.position;
  assert.equal(wheel.group.children.length,3);
  const pods = wheel.group.children.find(o => o.isInstancedMesh);
  assert.equal(pods.count,28);
  const fine = pods.geometry;
  const matrix = new Matrix4(), angle = new Vector3(), center = new Vector3();
  for (let frame=0; frame<=24; frame++) {
    const eye = frame%2 ? new Vector3() : origin;
    wheel.update(frame * Math.PI * 100 / 24, eye);
    wheel.group.updateMatrixWorld();
    assert.equal(pods.geometry === fine, frame%2 === 0);
    for (let i=0; i<pods.count; i++) {
      pods.getMatrixAt(i,matrix);
      angle.set(0,1,0).transformDirection(matrix).transformDirection(pods.matrixWorld);
      near(angle.y,1,1e-6);
      center.setFromMatrixPosition(matrix);
      near(center.length(),59.65,.001);
      assert.ok(center.y + pods.position.y > 6);
    }
  }
  const city = flatCity();
  city.bounds = [-6000,-1950,-5616,-1566];
  const solids = new Solids(city), supports = wheel.supports;
  solids.addSupports(supports);
  solids.add({ t:0, trees:[], props:{lamp:[],light:[],bin:[],bench:[],stop:[],parked:[]} },-6000,-1950);
  for (const s of supports) {
    const p = s.clone();
    assert.equal(solids.push(p,s.y,.32),true);
    near(p.distanceTo(s),2.82,.001);
  }
  solids.remove(0);
  assert.equal(solids.push(supports[0].clone(),origin.y,.32),false);
});

test('南海大道同一坐标区分桥上和地面，旧档缺失高度仍能加载，靠桥边停车从内侧落脚', () => {
  const C = City.from(...mapFiles(),false), solids = new Solids(C);
  const x = -816.85, z = -1472.65, yaw = -3.133665;
  const deck = C.spawnHeight(x,z,28.12), street = C.spawnHeight(x,z);
  near(deck,28.12,.01);
  assert.ok(deck-street > 12);
  near(C.spawnHeight(x,z,NaN),street,.001);
  near(C.spawnHeight(x,z,street+.42),street,.001);
  const park = point => solids.park({ ...point,y:deck },yaw,2.38,.93,1.48);
  const remove = park({x,z});
  const q = solids.arrival(x,z,yaw,deck);
  near(q.y,deck,.1);
  near(Math.hypot(q.x-x,q.z-z),1.28,.01);
  assert.equal(solids.push(q,deck,.32),false);
  const old = solids.arrival(x,z,yaw);
  near(old.x,x,.01);
  near(old.y,street,.01);
  remove();
  const off = C.roads[C.deckAt(x,z,deck).road].w/2-.51;
  const edge = {x:x+Math.cos(yaw)*off,z:z-Math.sin(yaw)*off};
  park(edge);
  const side = solids.arrival(edge.x,edge.z,yaw,deck);
  near(side.y,deck,.12);
  assert.equal(solids.push(side,deck,.3),false);
  assert.ok(C.deckAt(side.x,side.z,side.y));
});

test('地表原图保留四米精度，岸线区分湖和海，陆地透明度只扣除海面', async () => {
  const { bakeCover } = await load('world/cover');
  const { Sea,Water,Road,Grass } = Surf;
  const source = new Uint8Array([Sea,Sea,Water,Water,Road,Grass,Grass,Road, Sea,Sea,Water,Water,Grass,Sea,Road,Road]);
  const {terrain,shore,surface} = bakeCover(source,8,2);
  assert.equal(surface,source);
  assert.deepEqual([...shore],[0,0,191,255]);
  assert.deepEqual([terrain[3],terrain[7],terrain[11],terrain[15]],[0,255,191,255]);
  assert.ok(terrain[6] > terrain[4]);
  assert.equal(terrain.length+shore.length,20);
  assert.throws(()=>bakeCover(source,3,4),/尺寸/);
});

test('贴图噪声预计算保留原有种子、边缘平铺和非二次幂网格的精确数值', async () => {
  const { fractal } = await load('engine/textures');
  const { lerp } = await load('util/math');
  const size = 64;
  for (const base of [3,4,13,64]) {
    const out = new Float32Array(size*size);
    let sum = 0, amp = 1;
    for (let o=0; o<5 && (base<<o)<=size; o++) {
      const p = base<<o, rng = makeRng(81+o*101), grid = Float32Array.from({length:p*p},rng);
      const at = (x,y) => grid[(y%p)*p + x%p];
      for (let i=0; i<size*size; i++) {
        const x = i%size*p/size, y = Math.floor(i/size)*p/size;
        const a = Math.floor(x), b = Math.floor(y), smooth = f => f*f*(3-2*f);
        const row = j => lerp(at(a,j),at(a+1,j),smooth(x-a));
        out[i] += amp*lerp(row(b),row(b+1),smooth(y-b));
      }
      sum += amp;
      amp *= .7;
    }
    assert.deepEqual(fractal(size,base,5,81,.7),out.map(x=>x/sum));
  }
});

test('画面中断时释放共享网格和车窗贴图一次，保留用于恢复的场景与顶点', async () => {
  const { Scene, Mesh, Texture, ShaderMaterial } = await import('three');
  const { releaseScene } = await load('engine/gpuResources');
  const scene = new Scene(), box = new BoxGeometry(), tex = new Texture(), mat = new MeshBasicMaterial({ map:tex });
  const glass = new GlassView();
  const shader = new ShaderMaterial({ uniforms:{ uWalls:{ value:glass.walls } } });
  scene.add(new Mesh(box,mat),new Mesh(box,mat),new Mesh(box,shader));
  const resources = [box,tex,mat,glass.walls];
  const counts = [0,0,0,0];
  resources.forEach((o,i) => o.addEventListener('dispose',()=>counts[i]++));
  releaseScene(scene);
  assert.deepEqual(counts,[1,1,1,1]);
  assert.equal(scene.children.length,3);
  assert.equal(box.attributes.position.count,24);
  assert.ok(glass.walls.image.data.length > 0);
});

test('长桥在侧面视锥外不绘制，切换到能看见桥端的相机时仍可绘制', async () => {
  const { Frustum, Mesh } = await import('three');
  const { staticBounds } = await load('world/geometry');
  const parent = new Group(), bridge = new Mesh(new BoxGeometry(2, 1, 120));
  parent.position.set(12, 0, -70);
  parent.add(bridge);
  parent.updateMatrixWorld();
  const bounds = staticBounds(bridge, parent.position);
  const view = (x, z) => new Frustum().setFromProjectionMatrix(
    new Matrix4().makeOrthographic(x - 4, x + 4, 4, -4, .1, 18).multiply(new Matrix4().makeTranslation(0,0,-z))
  );
  const side = view(0, 0);
  assert.ok(side.intersectsObject(bridge));
  assert.equal(bridge.intersectsFrustum(side), false);
  assert.equal(bridge.intersectsFrustum(view(12, 0)), true);
  assert.equal(bridge.intersectsFrustum(view(12, -124)), true);
  assert.deepEqual(bounds.min.toArray(), [11, -.5, -130]);
  assert.deepEqual(bridge.geometry.boundingBox.min.toArray(), [-1, -.5, -60]);
});

test('路灯光斑贴合世界坐标，移动及跨瓦片重建不会偏移、残留或写到下一行', async () => {
  const { LampField } = await load('world/lampField');
  const lamps = new LampField();
  const map = lamps.uniforms.tLamps.value, c = lamps.uniforms.uLampCenter.value;
  const sample = (x,z) => {
    const { data,width,height } = map.image;
    const k = 2*((Math.floor(z) + height/2 - c.y)*width + Math.floor(x) + width/2 - c.x);
    return [data[k],data[k+1]*2-8];
  };
  const tile = { props: { lamp: new Float32Array([.5,20,1.2,0,0, 320,0,8,0,1]) }, ox:128, oz:-192 };
  const eye = new Vector3(128,5,-192);
  lamps.update(eye,1,[tile]);
  assert.deepEqual(sample(128.5,-188.5),[128,20]);
  assert.deepEqual(sample(128.5,-178.5),[0,-8]);
  assert.equal(sample(-191.5,-183.5)[0],0);
  const v = map.version, shoulder = sample(134,-188);
  lamps.update(eye.addScalar(5),1,[tile]);
  assert.equal(map.version,v);
  lamps.update(eye.addScalar(35.67),1,[tile]);
  assert.deepEqual(sample(134,-188),shoulder);
  assert.equal(map.version,v+1);
  lamps.update(eye,2,[]);
  assert.deepEqual(sample(128.5,-188.5),[0,-8]);
});

test('四个轮拱的内衬从车外与轮胎方向都能看见，没有透过去的缺口', async () => {
  const { Mesh, Raycaster } = await import('three');
  const { WHEELBASE } = await load('actors/dynamics');
  const trim = new Mesh(sedan()[1],new MeshBasicMaterial());
  for (const s of [-1,1]) for (const z of [-WHEELBASE/2, WHEELBASE/2]) {
    for (const dz of [-.27,0,.27]) {
      const side = new Raycaster(new Vector3(s*1.5,.48,z+dz),new Vector3(-s,0,0));
      near(side.intersectObject(trim)[0]?.point.x, s*.638, 1e-5);
    }
    const up = new Raycaster(new Vector3(s*.81,.4,z),new Vector3(0,1,0));
    near(up.intersectObject(trim)[0]?.point.y,.724,1e-5);
  }
});

test('地铁通道可步行进站，侧墙、顶棚和候车座椅随地块装卸，转角可跨格查询', () => {
  const city = { ...flatCity(), tileOf:()=>5 }, solids = new Solids(city);
  const m = { x:-.1, y:0, z:-.1, yaw:Math.PI/4 };
  const project = (s,f) => ({ x:m.x+(s+f)/Math.SQRT2, z:m.z+(f-s)/Math.SQRT2 });
  solids.addEntrance(m);
  const props = { lamp:[],light:[],bin:[],bench:[],parked:[],stop:[200,0,200,0,0] };
  solids.add({ t:5, trees:[], props },-384,-384);
  for (const z of [4,3,1,0,-2]) assert.equal(solids.push(project(0,z),0,.31),false);
  for (const p of [project(2.3,1),project(-2.3,0),project(.72,1),project(3.33,3.38),project(0,-3.29)]) {
    assert.equal(solids.push(p,0,.31),true);
  }
  assert.equal(solids.push(project(.72,1),1,.31),false);
  assert.ok(solids.ray(m.x,1.5,m.z,0,3,0) < .5);
  assert.equal(solids.push({ x:-184,z:-184 },0,.3),true);
  solids.remove(5);
  assert.equal(solids.push(project(2.3,1),0,.31),false);
});

test('南头古城附近的候车亭前没有穿插灯杆、树干和垃圾桶', () => {
  const c = City.from(...mapFiles(),false);
  const tile = buildTile(c,c.tileOf(-1800,-1445));
  const stops = tile.props.stop;
  assert.ok(stops.length >= 5);
  for (let k=0;k<stops.length;k+=5) {
    for (const a of [tile.trees,tile.props.lamp,tile.props.bin,tile.props.bikes]) {
      for (let i=0; i<a.length; i+=a===tile.trees ? 6 : 5) {
        assert.ok(Math.hypot(a[i]-stops[k],a[i+2]-stops[k+2]) > 3.65);
      }
    }
  }
});

test('天井的重复闭合点不会挤占内环索引，屋顶和架空层共享轮廓且法线相反', () => {
  const footprint = Float32Array.of(0,0, 10,0, 10,10, 0,10, 0,0);
  const hole = Float32Array.of(3,3, 3,7, 7,7, 7,3, 3,3);
  const tower = { rings:[footprint,hole], base:2, h:30, min:4, seed:.34, style:3 };
  const m = massMesh(flatCity(), [tower], 0, 0);
  assert.ok(m.idx instanceof Uint16Array);
  assert.equal(m.pos.length / 3, 32 + 8 + 8);
  let roof = 0, bottom = 0;
  for (let i=0; i<m.idx.length; i+=3) {
    const a = m.idx[i], b = m.idx[i+1], c = m.idx[i+2];
    const normal = m.nor[4*a+1];
    if (!normal) continue;
    const px = j => m.pos[3*j] - m.pos[3*a];
    const pz = j => m.pos[3*j+2] - m.pos[3*a+2];
    const area = (pz(b)*px(c) - px(b)*pz(c)) / 2;
    assert.ok(area*normal > 0);
    for (const j of [a,b,c]) {
      assert.equal(m.nor[4*j+1], normal);
      assert.equal(m.pos[3*j+1], normal > 0 ? 32 : 6);
      assert.equal(m.uv[2*j], m.pos[3*j]);
      assert.equal(m.uv[2*j+1], m.pos[3*j+2]);
    }
    if (normal > 0) roof += area;
    else bottom -= area;
  }
  assert.equal(roof, 84);
  assert.equal(bottom, 84);
});

test('大型地块保留 32 位索引，传给 Three.js 不截断顶点编号', async () => {
  const { toGeometry } = await load('world/materials');
  const building = { rings:[Float32Array.of(0,0, 10,0, 10,10, 0,10)], base:0, h:15, min:0, seed:.2, style:3 };
  for (const n of [3276,3277]) {
    const m = massMesh(flatCity(), Array(n).fill(building), 0, 0);
    assert.equal(m.pos.length / 3, n*20);
    assert.equal(m.idx.BYTES_PER_ELEMENT, n === 3276 ? 2 : 4);
    assert.equal(m.idx.reduce((prev, next) => Math.max(prev, next)), n*20-1);
    const geometry = toGeometry(m);
    assert.equal(geometry.index.array, m.idx);
    geometry.dispose();
  }
});

test('带退化内环的道路按真实轮廓三角化，投影面积与原始多边形一致', () => {
  const city = City.from(...mapFiles(),false);
  // 现有地图的 1944 号地块，路面第九个内环的首尾点相同，后面还有四个内环。
  const tile = city.tileOf(-2452,4430), d = city.tiles, start = city.tileIdx[tile];
  let p = start+2, q = p + d[start+1], expected = 0;
  for (let i=0; i<d[start]; i++) {
    const kind = d[p++], rings = d[p++];
    for (let r=0; r<rings; r++) {
      const n = d[p++];
      if (kind === Surf.Road) {
        let twice = 0;
        for (let j=0; j<n; j++) {
          const a = q+2*j, b = q+2*((j+1)%n);
          twice += d[a]*d[b+1] - d[a+1]*d[b];
        }
        expected += (r ? -1 : 1)*Math.abs(twice)/(2*80*80);
      }
      q += 2*n;
    }
  }
  const { idx, pos, surf } = buildTile(city,tile).ground;
  let area = 0;
  for (let i=0; i<idx.length; i+=3) {
    if (surf[idx[i]] !== Surf.Road) continue;
    const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3;
    area += ((pos[b+2]-pos[a+2])*(pos[c]-pos[a]) - (pos[b]-pos[a])*(pos[c+2]-pos[a+2]))/2;
  }
  assert.ok(expected > 0);
  near(area, expected, .02);
});

test('首屏地表预加载读取二进制，流中断时只重试一次，正常请求不重复', async t => {
  const { readInitialMapFile } = await load('world/tileBlocks');
  const data = Uint8Array.of(137,80,78,71,13,10,26,10);
  let count = 0, fail = 1;
  t.mock.method(globalThis,'fetch',async path => {
    assert.equal(path,'map/cover.png');
    count++;
    return { ok:true, arrayBuffer:async () => {
      if (fail-- > 0) throw new TypeError('Failed to fetch');
      return data.buffer;
    } };
  });
  assert.deepEqual(new Uint8Array(await readInitialMapFile('map/cover.png')),data);
  assert.equal(count,2);
  await readInitialMapFile('map/cover.png');
  assert.equal(count,3);
  fail = 3;
  await assert.rejects(readInitialMapFile('map/cover.png'),/cover\.png/);
  assert.equal(count,5);
});

test('差分地形逐格还原，包括负高度、溢出和边界', async () => {
  const { encodeHeights, decodeHeights } = await load('world/mapPacking');
  const [j, heights] = mapFiles(), city = JSON.parse(new TextDecoder().decode(j));
  const width = (city.bounds[2] - city.bounds[0])/city.cell + 1;
  const verify = (data, w) => {
    const result = decodeHeights(encodeHeights(data,w).buffer);
    assert.ok(Buffer.from(result).equals(Buffer.from(data.buffer)));
  };
  verify(new Int16Array(heights), width);
  verify(Int16Array.of(-32768,32767,-1,1,0,-8200), 2);
  assert.throws(() => decodeHeights(new ArrayBuffer(12)),/尺寸/);
});

test('首屏和后续分区无损覆盖南山所有瓦片，跨区并发请求只下载一次', async t => {
  const { splitTiles } = await load('world/mapPacking');
  const { TileBlocks } = await load('world/tileBlocks');
  const [j, h, tiles] = mapFiles(), full = City.from(j,h,tiles,false);
  const packs = splitTiles(full,tiles,[[900,1500],[980,1560],[-1750,-1485]],980);
  const start = City.from(j,h,packs.get('start').buffer,false);
  const blocks = new TileBlocks(start,'/map/','areas/');
  assert.ok(packs.get('start').length < tiles.byteLength/5);
  const ids = Array.from({length:full.nx*full.nz},(_,i) => i);
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    calls.push(url);
    const data = packs.get(url.split('/').at(-1).replace('.bin',''));
    return data ? new Response(data) : new Response('',{status:404});
  });
  for (const [x,z] of [[980,1560],[-1749,-1485]]) {
    const initial = ids.filter(t => {
      const u = (t%full.nx)*full.tile+full.bounds[0], v = Math.floor(t/full.nx)*full.tile+full.bounds[1];
      return Math.hypot(Math.max(u-x,0,x-u-full.tile),Math.max(v-z,0,z-v-full.tile)) < 900;
    });
    assert.equal(blocks.ensure(initial),undefined);
  }
  assert.equal(calls.length,0);
  await Promise.all([blocks.ensure(ids), blocks.ensure(ids)]);
  assert.equal(calls.length,packs.size-1);
  assert.equal(new Set(calls).size,calls.length);
  for (const id of ids) {
    const expected = full.tiles.subarray(full.tileIdx[id],full.tileIdx[id+1]);
    assert.deepEqual(blocks.get(id),expected,'瓦片 ' + id);
  }
  const worker = City.from(j,h,undefined,false), tile = full.tileOf(-2452,4430);
  assert.deepEqual(buildTile(worker,tile,blocks.get(tile).slice()).raster,buildTile(full,tile).raster);
});

test('地铁导航量到最近的可进站口，支持完整站名和换乘提示', async () => {
  const { metroTrips, metroOpen, nearestExit, stationQuery } = await load('game/metro');
  const city = City.from(...mapFiles(),false);
  const exit = nearestExit(city.station('南头古城'),{x:-1748.99,z:-1485.27});
  assert.equal(exit.ref,'C');
  assert.ok(exit.distance > 8 && exit.distance < 10);
  assert.equal(stationQuery(' 地铁 海上世界 站 ').name,'海上世界');
  assert.equal(stationQuery('海上世界地铁站').name,'海上世界');
  assert.deepEqual(stationQuery('海上世界站Ａ１口'),{name:'海上世界',ref:'A1'});
  assert.equal(metroOpen(6+29/60),false);
  assert.equal(metroOpen(6.5),true);
  assert.equal(metroOpen(23),true);
  assert.equal(metroOpen(23.02),false);
  const trips = metroTrips(city,'南头古城',{x:-2374,z:4836});
  const sea = trips.find(t => t.station.name === '海上世界');
  assert.deepEqual([sea.exit.ref,sea.fare,sea.stops,sea.min,sea.via],['A1',3,6,18,[]]);
  assert.deepEqual(trips.find(t => t.station.name === '大新').via,['桃园']);
  for (const origin of city.stations) {
    const results = metroTrips(city,origin.name,null);
    assert.equal(results.length,city.stations.length-1);
    assert.equal(new Set(results.map(t => t.station.name)).size, results.length);
    for (const {via,lines,station,min,stops} of results) {
      const ends = [origin.name,...via,station.name];
      let n = 0;
      assert.equal(lines.length,via.length+1);
      lines.forEach((line,i) => {
        const {stops} = city.lines[line], a = stops.indexOf(ends[i]), b = stops.indexOf(ends[i+1]);
        assert.ok(a >= 0 && b >= 0);
        n += Math.abs(a-b);
      });
      assert.equal(stops,n);
      assert.equal(min,Math.round(4+(23*n+45*via.length)/10));
    }
  }
});

test('输入完整地铁出口时按编号导航，未收录的出口不误选默认站口', async () => {
  const { placeIndex } = await load('game/places');
  const { findExit, stationQuery } = await load('game/metro');
  const station = {name:'南头古城', ent:[[9,0,'C'],[300,400,'E2']]};
  const origin = {x:0,z:0};
  const search = placeIndex([{station, name:'南头古城站',tag:'站',detail:'C 口',x:9,z:0}],origin);
  assert.equal(search('地铁南头古城站')[0].distance,9);
  for (const text of ['南头古城站 E2 口','南头古城地铁站ｅ２口','南头古城e2口']) {
    const {name,ref} = stationQuery(text);
    assert.equal(name,station.name);
    const exit = findExit(station,origin,ref);
    assert.deepEqual(exit,{ x:300,z:400,ref:'E2',distance:500 });
    const [{place,distance}] = search(text);
    assert.deepEqual([place.x,place.z,place.detail,distance],[300,400,'E2 口',500]);
  }
  assert.equal(search('南头古城站Z口').length,0);
  assert.equal(search('南头古城站')[0].place.detail,'C 口');
  assert.deepEqual(search('constructor'),[]);
});

test('地图搜索支持类别、距离、大小写、空白和完全匹配，单段路线有里程', async () => {
  const { placeIndex, routeLength, distanceText } = await load('game/places');
  const here = {x:0,z:0}, dest = {x:3,z:4,name:'自选目的地'};
  const search = placeIndex([
    {x:2,z:0,tag:'饭',name:'食堂'}, {x:1,z:0,tag:'饭',name:'Lotus'},
    {x:5,z:0,tag:'站',name:'海上世界站'}, {x:3,z:0,tag:'景',name:'海上世界 明华轮'},
    {x:1,z:2,tag:'站',name:'南山书城站'}, {x:10,z:0,tag:'站',name:'南山站'},
  ],here);
  assert.deepEqual(search('附近吃饭').map(r=>r.place.name),['Lotus','食堂']);
  assert.equal(search('lotUS')[0].place.name,'Lotus');
  assert.equal(search('海 上 世界明 华 轮')[0].place.tag,'景');
  assert.equal(search('海上世界地铁站')[0].place.tag,'站');
  assert.equal(search('', '地铁').length,3);
  assert.equal(search('南山站')[0].place.name,'南山站');
  assert.equal(distanceText(9.1),'9 米');
  assert.equal(routeLength(here,dest,[[3,4]]),5);
  assert.equal(routeLength(here,dest,[[3,0],[3,4]]),7);
});

test('老存档打开后继续主线，新存档能恢复订单和导航，损坏的订单单独忽略', async () => {
  const { load:read, store, newSave } = await load('game/state');
  const { Jobs, orderTarget } = await load('game/jobs');
  const saved = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let value = null;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:() => value, setItem:(_,v) => { value = v; },
  }});
  const o = {from:'餐厅',to:'小区',ax:1,az:2,bx:3,bz:4,fee:13.5,km:2,limit:500};
  try {
    const old = newSave('小南',{});
    assert.ok(store(old));
    assert.deepEqual(read(),old);
    const a = {kind:'food',o,stage:1,left:311.5,total:500,bumps:0,chatT:14};
    let dest;
    const jobs = new Jobs({setDest:d=>{dest=d;}});
    jobs.restore(a);
    assert.deepEqual(dest,{x:3,z:4,name:'小区'});
    const state = jobs.snapshot();
    assert.ok(!('rider' in state));
    assert.deepEqual(state,a);
    assert.ok(store({...old,order:state,riding:'scooter'}));
    assert.deepEqual(read().order,a);
    assert.equal(read().riding,'scooter');
    assert.deepEqual(orderTarget({...a,stage:0}),{x:1,z:2,name:'餐厅'});
    assert.ok(store({...old,order:{...a,o:null},destination:'bad'}));
    assert.deepEqual(read(),old);
    for (const destination of [null,dest]) {
      assert.ok(store({...old,destination}));
      assert.deepEqual(read().destination,destination);
    }
  } finally {
    if (saved) Object.defineProperty(globalThis,'localStorage',saved);
    else delete globalThis.localStorage;
  }
});

test('工业二路树和灯杆之间的短拐点不能在下一帧被导航裁掉', async () => {
  const { Game } = await load('game/game');
  // 望海路桥下留出步行净空后，原来的树和灯杆已不在此处。固定原场景的碰撞位置和半径。
  const C = {...flatCity(),bounds:[-2600,4800,-2216,5184],nx:1,nz:1}, solids = new Solids(C);
  const x = -2396.3921, z = 5035.6411, y = C.ground(x,z);
  solids.add({t:0,trees:[-2404.7758,0,5029.3767,1.093,0,0,-2396.7845,0,5035.2995,1.03,0,0],
    props:{lamp:[-2396.841,0,5036.1991,0,0],light:[],parked:[],bin:[],bench:[],stop:[]}},0,0);
  const goal = [-2407.2,5028.8], finish = [-2862.05,4678.3];
  for (const mode of ['foot','bike']) {
    const footPath = new FootPath(C,solids);
    const g = {
      mode: () => mode, routeMode: mode, nav:{clear:()=>true}, routeX:Infinity,
      route:[goal,finish], footPath, lastPoint:[x,z], guide:{update(){}},
      routeT:0, repairT:0, lost:0, dest:{x:finish[0],z:finish[1]}, player:{pos:{x,y,z},speed:0},
    };
    Game.prototype.navigate.call(g,1/60,true);
    const [step,next] = g.route;
    assert.ok(Math.hypot(step[0]-x,step[1]-z) < 1.22);
    assert.equal(footPath.clear(x,z,step,.30),true);
    assert.equal(footPath.clear(x,z,next,.30),false);
    for (let frame = 0; frame < 60; frame++) Game.prototype.navigate.call(g,1/60,true);
    assert.deepEqual(g.route[0],step);
    assert.deepEqual(g.route.at(-1),finish);
    g.player.pos = {x:step[0],y,z:step[1]};
    Game.prototype.navigate.call(g,1/60,true);
    assert.deepEqual(g.route[0],next);
  }
});

test('长直线遇到停在路口的车辆可绕行，行驶中的车和桥上车辆不改地面路线', () => {
  const C = {...flatCity(),wet:()=>false};
  const car = {type:'sedan',x:4,z:0,y:0,yaw:0,on:true,v:0};
  const fp = new FootPath(C,new Solids(C),[car]), dest = [55,0];
  for (const [speed,y,detour] of [[0,0,true],[8,0,false],[0,7,false]]) {
    car.v = speed; car.y = y;
    const route = [dest];
    fp.repair(0,0,0,route,false);
    assert.deepEqual(route.at(-1),dest);
    assert.equal(route.length > 1,detour);
    let p = [0,0];
    for (const q of route) {
      assert.equal(fp.clear(...p,q,.3),true);
      p = q;
    }
  }
});

test('青旅楼下能从门口走到肠粉柜台，不能穿过摊位，柜台前不碰低檐', async () => {
  const {pickSites} = await load('game/sites');
  const C = City.from(...mapFiles()), solids = new Solids(C), {homes,rolls} = pickSites(C);
  const home = homes.get('hostel'), dest = rolls.counter;
  assert.ok(Math.hypot(home.x-dest.x,home.z-dest.z) < 9);
  const t = C.tileOf(rolls.x,rolls.z), y = C.ground(rolls.x,rolls.z), tile = buildTile(C,t);
  C.raster.set(t,tile.raster);
  solids.addShop({...rolls,y});
  solids.add(tile,C.bounds[0]+(t%C.nx)*C.tile,C.bounds[1]+Math.floor(t/C.nx)*C.tile);
  assert.equal(solids.push({...rolls},y,.3),true);
  assert.equal(solids.push({...dest},y,.3),false);
  const fp = new FootPath(C,solids);
  assert.equal(fp.clear(home.x,home.z,[dest.x,dest.z],.3),true);
  const {Nav} = await load('world/nav');
  const route = new Nav(C).route(home.x,home.z,dest.x,dest.z,'foot').pts.slice(1);
  fp.repair(home.x,C.ground(home.x,home.z),home.z,route,false);
  assert.deepEqual(route,[[dest.x,dest.z]]);
});

test('街区索引损坏时不留半份缓存，分区并发失败时只读一次备用地图，断网后仍可重试', async t => {
  const {TileBlocks} = await load('world/tileBlocks');
  const grid = {nx:8,nz:1,tileIdx:new Uint32Array(9),tiles:new Int16Array()};
  const blocks = new TileBlocks(grid,'map/','areas/');
  const pack = (index,values) => {
    const b = new ArrayBuffer(index.length*4+values.length*2);
    new Uint32Array(b,0,index.length).set(index);
    new Int16Array(b,index.length*4).set(values);
    return new Response(b);
  };
  let online = false;
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    calls.push(url);
    if (url.endsWith('tiles.bin')) {
      if (!online) return new Response('',{status:503});
      return pack([0,1,2,3,4,5,6,7,8],[71,72,73,74,75,76,77,78]);
    }
    return pack([0,1,1,1,2,1,1,1,1],[42]);
  });
  await assert.rejects(blocks.ensure([0,1,7]));
  assert.equal(blocks.get(0),undefined);
  assert.equal(blocks.get(7),undefined);
  assert.equal(calls.filter(url => url.endsWith('tiles.bin')).length,1);
  online = true;
  await blocks.ensure([1,7]);
  assert.equal(blocks.get(0)[0],71);
  assert.equal(blocks.get(7)[0],78);
  assert.equal(blocks.ensure([0,1,7]),undefined);
  assert.equal(calls.filter(url => url.endsWith('tiles.bin')).length,2);
});

test('导航到自己停在路边的车，只需走到车旁，不必绕到车道另一侧', () => {
  const C = {...flatCity(),wet:()=>false}, solids = new Solids(C);
  solids.park({x:0,y:0,z:8},Math.PI/2,2.38,.93,1.48);
  const fp = new FootPath(C,solids), car = [0,8], route = [[6,4],[6,11],car];
  assert.equal(fp.clear(0,0,car,.3),false);
  fp.repair(0,0,0,route,false,2.95);
  assert.deepEqual(route,[car]);
});

test('地铁在目的地就绪后才扣费，未能到达时不改时间、次数或存档', async () => {
  const {Screens} = await load('game/screens');
  const to = {station:{name:'终点'},fare:3,min:18,exit:{x:1,z:2,ref:'C'}};
  let ready = false, msg = '', saved = 0, early = 0;
  const g = {
    s:{money:8,metro:0,hour:9}, busy:false,
    // 变黑之前就开始下载，提前下载失败不影响后面的流程。
    ui:{fade:(_,mid)=>{assert.equal(early,1);early=0;return mid();},banner(){},toast:t=>{msg=t;}},
    world:{metroAt:[{x:1,z:2,yaw:0,name:'终点'}],prepareArrival(x,z){
      assert.deepEqual([x,z],[1,7]);
      early++;
      return Promise.reject(Error('断网'));
    }},
    pay:fee=>{g.s.money-=fee;return true;},pass:min=>{g.s.hour+=min/60;},
    audio:{metro(){}},save(){saved++;},check(){},
    async goTo(x,z) {
      assert.deepEqual([x,z],[1,7]);
      assert.equal(g.busy,true);
      assert.equal(g.s.money,8);
      return ready;
    },
  };
  const ui = new Screens(g);
  await ui.travel('起点',to);
  assert.match(msg,/未扣费/);
  assert.deepEqual(g.s,{money:8,metro:0,hour:9});
  assert.equal(g.busy,false);
  assert.equal(saved,0);
  ready = true;
  await ui.travel('起点',to);
  assert.deepEqual(g.s,{money:5,metro:1,hour:9.3});
  assert.equal(g.busy,false);
  assert.equal(saved,1);
});

test('地铁站离开可见范围后保留一段，跨区释放独立站名，回来仍可重建', async () => {
  const {World} = await load('world/world');
  const station = {x:0,y:0,z:0,yaw:0,name:'南头古城',ref:'C',lines:[]};
  let built = 0, released = 0;
  const group = new Group();
  const world = {metroX:Infinity,metroZ:Infinity,fixed:group,metroAt:[station],props:{entrances:{
    build(){built++;return new Group();},release(g){released++;g.removeFromParent();},
  }}};
  const at = x => World.prototype.updateMetro.call(world,new Vector3(x,0,0));
  at(10);
  assert.equal(station.g.visible,true);
  at(465);
  assert.equal(station.g.visible,false);
  at(330);
  assert.equal(built,1);
  at(912);
  assert.equal(released,1);
  assert.equal(station.g,undefined);
  assert.equal(group.children.length,0);
  at(0);
  assert.equal(built,2);
  assert.equal(group.children.length,1);
});

test('任务提示和结算共享进度，见阿强之前的单不计入新手两单', async () => {
  const {currentQuest,completed} = await load('game/progress');
  const {newSave} = await load('game/state');
  const s = newSave('小南',{});
  s.quest = 3;
  s.rider.n = 3;
  assert.match(currentQuest(s).step,/阿强/);
  assert.equal(completed(s),false);
  s.flags.aqiang = 2;
  s.flags.aqiangN = s.rider.n;
  for (let n = 0; n <= 2; n++) {
    s.rider.n = n+3;
    assert.match(currentQuest(s).step,new RegExp(n+' / 2'));
    assert.doesNotMatch(currentQuest(s).tip,/找.*阿强/);
    assert.equal(completed(s),n === 2);
  }
  s.quest = 8;
  s.sights.spring = {day:2,hour:9,img:''};
  assert.match(currentQuest(s).step,/1 \/ 5/);
  s.quest = 10;
  s.money = 9400.6;
  assert.match(currentQuest(s).step,/599\.4/);
  s.quest = 14;
  assert.equal(currentQuest(s),undefined);
  assert.equal(completed(s),false);
});

test('阿强附近能接到青旅肠粉单，按取餐或接乘客路程排序，跨区后不复用旧单', async t => {
  const {Nav} = await load('world/nav'), {pickSites} = await load('game/sites');
  const {Jobs} = await load('game/jobs'), {ROLLS} = await load('game/data');
  const city = City.from(...mapFiles()), {rolls} = pickSites(city);
  t.mock.method(Math,'random',makeRng(124));
  const pos = {x:-2149,z:-1623};
  const j = new Jobs({world:{city},nav:new Nav(city),player:{pos},s:{day:2,hour:9},rolls});
  const nearby = j.list('food');
  assert.equal(nearby.length,3);
  assert.equal(nearby[0].from,ROLLS);
  near(nearby[0].ax,rolls.counter.x,.01);
  near(nearby[0].az,rolls.counter.z,.01);
  assert.equal(j.list('food'),nearby);
  pos.x = -2467; pos.z = 4844;
  const south = j.list('food');
  assert.notEqual(south,nearby);
  assert.ok(!south.some(o => o.from === ROLLS));
  for (const offers of [nearby,south,j.list('ride')]) {
    assert.equal(offers.length,3);
    assert.ok(offers.every((o,i) => o.pickup > 0 && (!i || o.pickup >= offers[i-1].pickup)));
  }
});

test('南头文化街取餐后能贴着连续停车位驶出，绕行后仍导航至一甲村', async () => {
  const C = City.from(...mapFiles(),false), solids = new Solids(C);
  const x = -2190.223, z = -1721.4529, end = [-2249.85,-1353.09];
  const ids = new Set();
  for (const dx of [-35,35]) for (const dz of [-35,35]) ids.add(C.tileOf(x+dx,z+dz));
  for (const t of ids) {
    const tile = buildTile(C,t);
    C.raster.set(t,tile.raster);
    solids.add(tile,C.bounds[0]+t%C.nx*C.tile,C.bounds[1]+Math.floor(t/C.nx)*C.tile);
  }
  const {Nav} = await load('world/nav');
  const route = new Nav(C).route(-2184.5,-1723.4,...end,'bike').pts.slice(1);
  const fp = new FootPath(C,solids);
  assert.equal(fp.clear(x,z,route[0],.42),false);
  fp.repair(x,C.ground(x,z),z,route,true);
  let u = x, v = z;
  for (const point of route) {
    assert.equal(fp.clear(u,v,point,.42),true);
    [u,v] = point;
    if (v-z > 13) break;
  }
  assert.ok(v-z > 13);
  assert.deepEqual(route.at(-1),end);
});

test('电动车贴障碍时能撑地调头，单按后退仍能倒车，松开方向不原地旋转', () => {
  function scooter() {
    const p = actor(false);
    p.mount(new Ride('scooter','scooter',0xffbb30));
    return p;
  }
  const p = scooter(), yaw = p.yaw;
  p.w.solids.park({x:0,y:0,z:1.38},Math.PI/2,2.38,.93,1.48);
  for (let i=0; i<60; i++) p.update(1/60,controls(1,0),0);
  assert.ok(p.yaw < yaw-1.1);
  assert.ok(p.pos.x < -.65);
  const q = scooter();
  for (let i=0; i<90; i++) q.update(1/60,controls(0,-1),0);
  assert.ok(q.pos.z < -.7 && q.speed < 0);
  for (let i=0; i<60; i++) q.update(1/60,controls(0,0,'Space'),0);
  near(q.yaw,0,1e-6);
  near(q.speed,0,1e-6);
});

test('短拐点有近身箭头，坡道箭头朝上，拍照时全部隐藏', async () => {
  const {Guide} = await load('game/guide');
  const guide = new Guide({...flatCity(),heightAt:(_,z)=>z*.22,ground:(_,z)=>z*.22});
  const route = [[0,1],[16,1]];
  guide.update(.1,{x:16,z:1},route,new Vector3(),false);
  assert.ok(guide.arrows.count >= 3);
  const m = new Matrix4();
  guide.arrows.getMatrixAt(0,m);
  const pos = new Vector3().setFromMatrixPosition(m), direction = new Vector3(0,0,1).transformDirection(m);
  assert.ok(pos.z > .6 && pos.z < 1);
  near(direction.y/direction.z,.22,1e-5);
  guide.update(.2,null,route,new Vector3(),false);
  assert.equal(guide.arrows.count,0);
  assert.equal(guide.ring.visible,false);
});

test('南头文化街临停车辆与建筑留有间距，路过车流绕开车列和楼角', async t => {
  const {PerspectiveCamera} = await import('three');
  const {Traffic} = await load('world/traffic'), {Nav} = await load('world/nav');
  const {CAR_SIZE,PARKED_STRIDE,parkedType} = await load('world/vehicleSize');
  const city = City.from(...mapFiles(),false), solids = new Solids(city);
  const x = -2190, z = -1691, y = city.ground(x,z), camera = new PerspectiveCamera(60,16/9,.1,3000);
  camera.position.set(x,y+2,z+7);
  camera.updateMatrixWorld();
  const ids = new Set();
  for (const dx of [-146,0,146]) for (const dz of [-146,0,146]) ids.add(city.tileOf(x+dx,z+dz));
  for (const id of ids) {
    const tile = buildTile(city,id);
    const ox = city.bounds[0]+(id%city.nx)*city.tile, oz = city.bounds[1]+Math.floor(id/city.nx)*city.tile;
    const cars = tile.props.parked;
    city.raster.set(id,tile.raster);
    solids.add(tile,ox,oz);
    for (let i = 0; i < cars.length; i += PARKED_STRIDE) {
      const [u,h,v,yaw,code] = cars.subarray(i,i+5);
      const [hl,hw,height] = CAR_SIZE[parkedType(code)];
      for (const k of [-1,0,1]) {
        const q = {x:ox+u+Math.sin(yaw)*(hl-hw)*k,z:oz+v+Math.cos(yaw)*(hl-hw)*k};
        assert.equal(city.resolve(q,h,hw,height),false);
      }
    }
  }
  t.mock.method(Math,'random',makeRng(230));
  const traffic = new Traffic(city,new Nav(city),80,solids);
  traffic.setMax(80);
  let seen = 0, shifting = 0;
  for (let i=0; i<1440; i++) {
    traffic.update(1/30,i/30,x,z,camera,[]);
    if (i%15) continue;
    for (const c of traffic.cars) if (c.on && Math.hypot(c.x-x,c.z-z) < 85) {
      seen++;
      if (Math.abs(c.shift) > .5) shifting++;
      const q = {x:c.x,z:c.z}, r = c.type === 'scooter' ? .27 : .88;
      assert.equal(city.resolve(q,c.y,r),false);
      assert.equal(solids.push(q,c.y,r),false);
    }
  }
  assert.ok(seen > 60 && shifting > 0,JSON.stringify({seen,shifting}));
});

// 新增或移除地图建筑后，仍按地理位置选取同一座连廊、凉亭。
function canopyNear(city,x,z) {
  const b = city.buildings.find(b=>b.canopy && Math.hypot(b.cx-x,b.cz-z)<1);
  assert.ok(b);
  return b;
}

test('坡地上的长廊保持净空，棚顶、底面、避雨和相机使用相同的高度', async () => {
  const {Canopy} = await load('world/city');
  const c = City.from(...mapFiles(),false), b = canopyNear(c,-2204.2,-1767);
  const {cx:x,cz:z,canopy:roof} = b, mesh = massMesh(c,[b],0,0);
  assert.ok(roof);
  assert.ok(Math.abs(mesh.pos[1]-mesh.pos[7]) > 7);
  for (let i=0; i<4; i++) {
    const [ax,ay,az] = mesh.pos.subarray(i*3,i*3+3);
    near(roof.top(ax,az),ay,1e-4);
    near(ay-mesh.pos[13+i*3],Canopy.thickness,1e-4);
    assert.ok(ay-Canopy.thickness-c.ground(ax,az) >= 4.9);
    assert.ok(mesh.nor[4*i+1] > 120 && mesh.nor[16+4*i+1] < -120);
  }
  const y = c.ground(x,z), bottom = roof.top(x,z)-Canopy.thickness;
  near(c.ceilingAt(x,z,y),bottom,1e-5);
  assert.equal(c.ceilingAt(x,z,bottom+2),Infinity);
  near(c.ray(x,y,z,x,y+10,z),(bottom-y)/10,1e-5);
  assert.equal(c.ray(x-4,y+1,z,x+4,y+1,z),1);
  for (const b of c.buildings) if (b.canopy) {
    const ring = b.rings[0];
    for (let i=0; i<ring.length; i+=2) {
      const x = ring[i], z = ring[i+1];
      assert.ok(b.canopy.top(x,z)-Canopy.thickness-c.ground(x,z) > 2.9);
    }
  }
});

test('操场连廊跨地块装卸立柱，树木让出廊内通道，湖中凉亭仍有水下支撑', async () => {
  const {inRing,WATER_DROP} = await load('world/city');
  const city = City.from(...mapFiles(),false), solids = new Solids(city);
  const b = canopyNear(city,-2204.2,-1767), ring = b.rings[0];
  const posts = [];
  for (const t of new Set([city.tileOf(ring[0],ring[1]),city.tileOf(ring[4],ring[5])])) {
    const tile = buildTile(city,t);
    const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
    solids.add(tile,ox,oz);
    for (let i=0; i<tile.posts.length; i+=4) {
      const [u,y,v,height] = tile.posts.subarray(i,i+4), x = ox+u, z = oz+v;
      if (!inRing(ring,x,z)) continue;
      posts.push({x,z,t});
      assert.equal(city.tileOf(x,z),t);
      near(city.ground(x,z),y,.001);
      near(city.ceilingAt(x,z,y),y+height,.001);
      assert.ok(solids.push({x,z},y,.35));
    }
    const trees = tile.trees;
    for (let i=0; i<trees.length; i+=6)
      if (trees[i+5] < 4) assert.ok(!inRing(ring,ox+trees[i],oz+trees[i+2]));
  }
  assert.equal(new Set(posts.map(p=>p.t)).size,2);
  assert.ok(posts.length >= 32);
  for (const p of posts) assert.ok(posts.every(q=>q===p || Math.hypot(q.x-p.x,q.z-p.z)>1));
  solids.remove(posts[0].t);
  for (const p of posts)
    assert.equal(solids.push({...p},city.ground(p.x,p.z),.1),p.t!==posts[0].t);
  const lake = canopyNear(city,-2963.2,-4050), tile = buildTile(city,city.tileOf(lake.cx,lake.cz));
  const ox = city.bounds[0]+tile.t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(tile.t/city.nx)*city.tile;
  let piles = 0;
  for (let i=0; i<tile.posts.length; i+=4) {
    const x=ox+tile.posts[i], z=oz+tile.posts[i+2];
    if (!inRing(lake.rings[0],x,z)) continue;
    assert.ok(tile.posts[i+1] < city.ground(x,z)-WATER_DROP);
    piles++;
  }
  assert.ok(piles>=4);
});

test('雨丝与地面共用局部遮雨图，棚内、棚外和桥面分层，静止或空地不反复上传', async () => {
  const {RainCover} = await load('world/rainCover');
  const city = City.from(...mapFiles(),false), cover = new RainCover();
  const texture = cover.uniforms.uRainCover.value, patch = cover.uniforms.uRainPatch.value;
  function top(x,z) {
    if (!patch.w) return -Infinity;
    const {data,width} = texture.image;
    const i = Math.floor((x-patch.x)*patch.w*width), j = Math.floor((z-patch.y)*patch.w*width);
    const k = (j*width+i)*2;
    return data[k+1] ? patch.z+data[k]/4 : -Infinity;
  }
  const x = -2204.2, z = -1767, y = city.ground(x,z)+2;
  cover.update(city,{x,y,z});
  near(top(x,z),canopyNear(city,-2204.2,-1767).canopy.top(x,z),.18);
  assert.equal(top(x-6,z),-Infinity);
  const initial = texture.version;
  cover.update(city,{x:x-4,y,z:z+1});
  assert.equal(texture.version,initial);
  cover.update(city,{x:3290.9,y:6,z:7392.3});
  assert.ok(texture.version > initial);
  const bridge = top(3290.9,7392.3);
  near(bridge,15.4,.15);
  assert.ok(bridge > 6 && bridge < 16);
  const old = texture.version;
  cover.update(city,{x:800,y:5,z:400});
  assert.equal(patch.w,0);
  assert.equal(texture.version,old);
  cover.update(city,{x,y,z});
  assert.ok(texture.version > old);
  near(top(x,z),canopyNear(city,-2204.2,-1767).canopy.top(x,z),.18);
});

test('遮雨图取叠桥最高面，街区切换后不留前一座桥的遮挡', async () => {
  const {RainCover} = await load('world/rainCover');
  const cover = new RainCover(), tex = cover.uniforms.uRainCover.value;
  const city = { rainSurfaces(x,z,u,v,visit) {
    if (x < 0) for (const y of [4,12,7]) visit([-2,-2,2,2],()=>y);
    visit([x+3,z+3,x+5,z+5],()=>6);
  }};
  cover.update(city,{x:0,y:2,z:0});
  const {data,width} = tex.image, k = (width/2*width+width/2)*2;
  assert.equal(cover.uniforms.uRainPatch.value.z+data[k]/4,12);
  assert.equal(data[k+1],255);
  cover.update(city,{x:80,y:2,z:0});
  assert.equal(data[k+1],0);
});

test('雨中骑车和开车穿过桥下，轮胎水膜逐渐消散，重新遇水后恢复湿路抓地力', () => {
  for (const fps of [30,60,120]) for (const kind of ['car','scooter']) {
    const p = actor(kind === 'car',1);
    if (kind === 'scooter') p.mount(new Ride(kind,'scooter',0xffbb30));
    let ceiling = Infinity;
    p.w.city.ceilingAt = () => ceiling;
    const dt = 1/fps, coast = controls();
    p.update(dt,coast,0);
    near(p.tireWet,1,1e-8);
    ceiling = 6;
    assert.ok(p.sheltered && p.groundWet() < .1);
    p.update(dt,coast,0);
    assert.ok(p.tireWet > .8 && p.tireWet < 1);
    for (let i=1; i<fps; i++) p.update(dt,coast,0);
    near(p.tireWet,.09+.91*Math.exp(-3),1e-5);
    ceiling = Infinity;
    for (let i=0;i<fps/2;i++) p.update(dt,coast,0);
    assert.ok(p.tireWet > .99);
    p.place(20,20);
    ceiling = 6;
    p.update(dt,coast,0);
    near(p.tireWet,p.groundWet(),1e-8);
    // 相同初速时，桥下面的制动距离应短于桥面露天段。
    const stop = roof => {
      ceiling = roof;
      p.place(0,0);
      p.speed = 9;
      const input = kind === 'car' ? controls(0,-1) : controls(0,0,'Space');
      for (let i=0; i<fps*3 && p.speed>0; i++) p.update(dt,input,0);
      near(p.speed,0,.01);
      return p.pos.z;
    };
    assert.ok(stop(6) < stop(Infinity)*.9);
  }
});

test('按出站后的步行路线选站，指定出口优先，预算用完不把直线当成步行里程', async () => {
  const { Nav } = await load('world/nav'), { World } = await load('world/world');
  const { recommendTrip, metroTrips, arriveAt } = await load('game/metro');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const gates = [];
  World.prototype.metro.call({city,metroAt:gates,solids:new Solids(city)});
  const origin = city.station('大新');
  const pick = (pos,router=nav) => recommendTrip(metroTrips(city,origin.name,pos),origin,pos,gates,router);
  const office = {x:-180.29,z:520.64};
  const a = pick(office);
  assert.deepEqual([a.trip.station.name,a.exit.ref,a.trip.fare,a.trip.min],['深大南','A',3,22]);
  near(a.exit.distance,378,2);
  // 海科路从裙楼下穿，步行不必再绕过整栋楼。
  near(a.walk,645,3);
  const start = arriveAt(gates.find(g=>g.name==='深大南' && g.ref==='A'));
  near(start.x,-353.62,.02);
  near(start.z,181.01,.02);
  const walk = (from,to) => {
    const path = nav.route(from.x,from.z,to.x,to.z,'foot');
    assert.ok(!path.direct);
    for (let i=1; i<path.pts.length; i++) {
      const [ax,az] = path.pts[i-1], [bx,bz] = path.pts[i];
      const n = Math.ceil(Math.hypot(bx-ax,bz-az));
      for (let j=1; j<=n; j++) {
        const x = ax+(bx-ax)*j/n, z = az+(bz-az)*j/n;
        assert.ok(!city.resolve({x,z},city.ground(x,z)+.15,.3,1.7),`步行路径穿墙 ${x},${z}`);
      }
    }
    return path.len;
  };
  near(walk(start,office),a.walk,.01);
  const q = pick({x:1000,z:1040});
  assert.deepEqual([q.trip.station.name,q.exit.ref],['后海','H']);
  assert.ok(q.walk < 800);
  const other = gates.find(g=>g.name==='后海' && g.ref==='M');
  assert.equal(pick(other).exit.ref,'M');
  assert.equal(pick(gates.find(g=>g.name==='大新')),undefined);
  const slow = {route(x,z,tx,tz,mode,budget) {
    budget.remaining = 0;
    return {direct:true,pts:[],len:379};
  }};
  assert.equal(pick(office,slow).walk,undefined);
  assert.equal(nav.route(start.x,start.z,office.x,office.z,'foot',{remaining:0}).direct,true);
  const dest = {x:560,z:3350}, port = pick(dest);
  // 海月站东侧通道恢复后走路距离更短。用实际路线核对推荐，不能拿站口的直线距离代替。
  const via = (name,ref)=>walk(arriveAt(gates.find(g=>g.name===name && g.ref===ref)),dest);
  const haiyue = via('海月','A'), bay = via('深圳湾口岸','C');
  assert.ok(haiyue<bay && bay<1600);
  assert.deepEqual([port.trip.station.name,port.exit.ref],['海月','A']);
  near(port.walk,haiyue,.01);
});

test('孤立的小路会重新接入主路网，原本相通的短路不会绕远', async () => {
  const { Nav } = await load('world/nav'), { World } = await load('world/world');
  const { arriveAt } = await load('game/metro');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), gates = [];
  World.prototype.metro.call({city,metroAt:gates,solids:new Solids(city)});
  const gate = (name,ref) => arriveAt(gates.find(g=>g.name===name && g.ref===ref));
  for (const [p,x,z,mode] of [
    [gate('世界之窗','A'),4200,-1613,'foot'],
    [gate('世界之窗','J'),3542,-780,'foot'],
    [gate('海上世界','A1'),-2374,4836,'bike'],
  ]) {
    const budget = {remaining:500};
    const path = nav.route(p.x,p.z,x,z,mode,budget);
    assert.ok(!path.direct && budget.remaining > 0);
    assert.ok(path.pts.length>2);
    assert.deepEqual(path.pts.at(-1),[x,z]);
  }
  const r = city.roads[4948], p = r.p;
  const short = nav.route(p[0],p[1],p[2],p[3],'foot');
  assert.ok(!short.direct && short.len<r.len+5);
});

test('刚面试通过时给出下个打卡时段，星期、整分钟边界和已下班状态与任务同步', async () => {
  const {officeHours,currentQuest} = await load('game/progress');
  const {newSave} = await load('game/state');
  const s = newSave('晓南',{});
  s.day=2; s.hour=11.8; s.quest=4;
  assert.ok(officeHours(s).open);
  assert.match(currentQuest(s).step,/今天.*面试/);
  s.flags.fail=2;
  assert.equal(officeHours(s).open,false);
  assert.match(currentQuest(s).step,/明天.*面试/);
  s.hour=12.8; s.office={level:1,perf:0,days:0,last:0}; s.quest=5;
  assert.equal(officeHours(s).open,false);
  assert.match(currentQuest(s).step,/明天 8:30–11:00/);
  assert.doesNotMatch(officeHours(s).message,/旷工/);
  for (const day of [5,6,7]) {
    s.day=day;
    assert.match(officeHours(s).hours,day===7?/明天/:/周一/);
  }
  s.day=8;
  for (const [time,open] of [[8.49,false],[8.5,true],[11.01,true],[11+1/60,false]]) {
    s.hour=time;
    assert.equal(officeHours(s).open,open);
  }
  s.hour=9; s.office.last=s.day;
  assert.equal(officeHours(s).open,false);
  assert.match(officeHours(s).message,/已下班.*明天/);
});

test('周五面试未通过，面试官、任务页和再次按 E 都提示周一重试', async () => {
  const {Jobs} = await load('game/jobs'), {currentQuest} = await load('game/progress');
  const {newSave} = await load('game/state');
  const s = newSave('晓南',{});
  s.quest = 4; s.day = 5; s.hour = 16;
  const text = [];
  let saved = 0;
  const g = {s,pass(min){s.hour+=min/60;},save(){saved++;},
    ui:{async talk(_,lines){text.push(...lines);},toast(line){text.push(line);}}};
  const jobs = {g,bugs:()=>[{}, {}, {}],ask:async()=>false};
  await Jobs.prototype.office.call(jobs);
  assert.equal(saved,1);
  assert.equal(s.office,null);
  assert.match(text.at(-1),/周一/);
  assert.match(currentQuest(s).step,/周一/);
  await Jobs.prototype.office.call(jobs);
  assert.match(text.at(-1),/已面试.*周一/);
  assert.equal(saved,1);
});

function testParking(p = actor(false)) {
  const parked = new ParkedCars(), city = p.w.city;
  Object.assign(city,{ tileOf:()=>10,raster:new Map([[10,1]]),spawnHeight:()=>0,wet:()=>false });
  const solids = new Solids(city,parked.parking), scene = new Group();
  Object.assign(p.w,{ scene,solids,props:{parked},bikeNear:()=>null });
  scene.add(p.human.group,parked.group);
  const data = new Float32Array([0,0,0,0,100,0,0, 5,0,0,0,805,0,0, 10,0,0,0,924,0,0]);
  const add = () => {
    solids.add({t:10,trees:[],props:{parked:data,lamp:[],light:[],bench:[],stop:[],bin:[]}},0,0);
    parked.add(10,data,0,0);
  };
  const eye = new Vector3(0,3,2);
  const counts = () => {
    parked.update(eye);
    let cars = 0, shadows = 0;
    for (const m of parked.group.children) {
      if (m.geometry.attributes.curve) shadows += m.count;
      else cars += m.count;
    }
    return [cars,shadows];
  };
  add();
  return {p,parked,solids,add,counts};
}

// 真实道路控制、步行碰撞和车门过渡，只有界面、声音和存储用替身。
async function roadDriver(type='sedan',side=1,speed=0,fps=30) {
  const {Game}=await load('game/game'), {FollowCam}=await load('actors/player');
  const {Traffic}=await load('world/traffic'), {Peds}=await load('world/peds'), {Nav}=await load('world/nav');
  const {driverSeat}=await load('actors/driving');
  const {p,solids,parked}=testParking(), city=p.w.city;
  const road={id:0,kind:4,w:7,len:240,p:[0,-120,0,120],n:[0,0,1,1],lanes:1,oneway:true};
  Object.assign(city,{roads:[road],nodeCount:2,roadsIn:()=>[0]});
  const nav=new Nav(city), geo=p.human.mesh.geometry;
  const people=Array.from({length:14},(_,i)=>({near:geo,mid:geo,far:geo,seated:i%2 ? geo : undefined,height:.98+i*.003}));
  const traffic=new Traffic(city,nav,1,solids,people), peds=new Peds(city,nav,people,0,1,solids);
  p.traffic=traffic;
  p.contacts=traffic.contacts;
  traffic.density=0;
  const car=traffic.cars[0], camera=new PerspectiveCamera();
  Object.assign(car,{type,on:true,dir:1,e:nav.edges[0],x:0,z:30,s:150,hs:150,v:speed,plateKey:4});
  p.place(1.82*side,30+driverSeat(type).z+(speed>5 ? 10 : .51),-side*Math.PI/2);
  camera.position.set(4,2,31);
  camera.updateMatrixWorld();
  const messages=[];
  const g=Object.assign(Object.create(Game.prototype),{
    player:p,world:p.w,traffic,peds,bikes:[],cam:new FollowCam(camera),input:controls(),
    s:{day:3,hour:14,money:900},
    ui:{prompt(){},toast(v){messages.push(v);},caption(){}},audio:{horn(){},carDoor(){},motor(){},bump(){},click(){}},save(){},
  });
  const events=[];
  peds.onDriverEvent=(slot,event)=>{
    events.push({slot,event});
    g.driverEvent(slot,event);
  };
  let time=0, blocks=[];
  const frame=(n=1)=>{
    const dt=1/fps;
    for (let i=0;i<n;i++) {
      const bl=[...blocks,{x:p.pos.x,y:0,z:p.pos.z,r:.45,vx:0,vz:0,me:true}];
      if (g.taking?.driver) bl.push(g.taking.driver.body);
      traffic.plan(dt,time+=dt,p.pos.x,p.pos.z,camera,bl);
      p.frozen=!!g.taking;
      p.approach=g.taking?.target(p);
      p.update(dt,g.input,g.cam.yaw);
      p.ride?.mesh?.doorFrame(dt);
      traffic.finish(camera,dt);
      if (g.taking) g.takeFrame(dt);
      blocks=peds.update(dt,p.pos.x,p.pos.y,p.pos.z,camera,traffic,{
        r:.4,v:p.speed,body:p.driving ? p.body : undefined,
        slot:p.ride && p.ride===g.streetCar ? parked.parking.current?.slot : undefined,
      });
    }
  };
  return {g,p,car,city,traffic,peds,frame,solids,parking:parked.parking,camera,messages,events};
}

test('近景真实司机和实例车流互斥，随坡度、刹车和方向盘摆姿，复用时车门关闭', async () => {
  const {traffic,car,camera}=await roadDriver();
  const {driverSeat,seatLift}=await load('actors/driving');
  const {B}=await load('actors/figure');
  const {drivers,pool}=traffic;
  car.pitch=-.16;
  traffic.finish(camera);
  const cab=drivers.active.get(car), h=cab.driver, seat=driverSeat(car.type);
  assert.equal(cab.look,7);
  const at=new Vector3(seat.x,seat.y+seatLift(h.group.scale.y),seat.z)
    .applyQuaternion(cab.vehicle.group.quaternion).add(cab.vehicle.group.position);
  near(at.distanceTo(h.group.position),0,1e-6);
  const hand=h.bones[B.armL].quaternion.clone();
  assert.equal(pool.group.children.some(m=>m.visible && m.count),false);
  car.steer=.42;
  car.braking=true;
  traffic.finish(camera);
  assert.ok(hand.angleTo(h.bones[B.armL].quaternion)>.1);
  assert.ok(cab.vehicle.braking);
  cab.vehicle.door(1,.85);
  camera.position.x=26;
  traffic.finish(camera);
  assert.equal(drivers.active.size,0);
  assert.equal(h.group.visible,false);
  assert.ok(pool.group.children.some(m=>m.visible && m.count));
  camera.position.x=2;
  traffic.finish(camera);
  assert.equal(drivers.active.get(car),cab);
  assert.equal(cab.vehicle.panels.door.value.x,0);
  traffic.clear();
  assert.equal(drivers.active.size,0);
});

test('招手拦车平缓停到身边，抢车只转交原车一次，保留司机外观、车牌、颜色和车损', async () => {
  const {g,p,car,traffic,peds,frame,parking}=await roadDriver('sedan',1,8);
  const {streetKey,streetType}=await load('world/parking');
  const {streetPaint}=await load('world/vehicles');
  car.damage={depth:[.58,0,.26,0],at:[.16,0,0,0]};
  const action=g.vehicleAction();
  assert.match(action.text,/拦车/);
  action.run();
  assert.equal(traffic.take(car),undefined);
  frame(8);
  assert.ok(car.v>0 && car.v<8);
  frame(78);
  assert.ok(car.v<.25 && Math.abs(car.z-p.pos.z)<.6);
  const cab=traffic.drivers.active.get(car), damage=car.damage, body=car.body;
  const plate=cab.vehicle.registration.clone();
  const grab=g.vehicleAction();
  assert.match(grab.text,/抢车/);
  grab.run();
  frame(25);
  assert.equal(p.driving,false);
  assert.ok(cab.vehicle.panels.door.value.w>.4);
  assert.ok(traffic.contacts.cars.includes(body));
  for (let i=0;i<62 && !p.driving;i++) frame();
  assert.ok(p.driving);
  assert.equal(traffic.take(car),undefined);
  assert.ok(!car.on && !traffic.drivers.active.has(car) && !traffic.contacts.cars.includes(body));
  assert.equal(peds.list.length,1);
  assert.equal(peds.list[0].k,cab.look);
  assert.equal(peds.list[0].body.reaction.kind,'stumble');
  assert.equal(peds.list[0].driver.slot,parking.current.slot);
  frame(15);
  assert.equal(p.ride.mesh.panels.door.value.x,0);
  assert.ok(p.ride.mesh.registration.equals(plate));
  assert.equal(p.ride.mesh.model,cab.vehicle.model);
  assert.equal(p.ride.damage,damage);
  assert.equal(streetKey(parking.current),car.plateKey);
  assert.equal(streetType(parking.current),'sedan');
  assert.equal(streetPaint(parking.current),car.color);
  assert.equal(parking.snapshot().length,1);
});

test('副驾侧、车尾和公交左侧也能抢车，先沿车身走到门边再上车，公交始终走右前门', async () => {
  const {CAR_SIZE}=await load('world/vehicleSize');
  for (const [type,side] of [['taxi',-1],['suv',1],['van',-1],['bus',1]]) {
    const {g,p,car,peds,frame,parking}=await roadDriver(type,side);
    if (type==='suv') p.place(.2,car.z-3.2);
    g.vehicleAction().run();
    const [hl,hw]=CAR_SIZE[type];
    let steps=0;
    while (g.taking && steps++<220) {
      frame();
      if (!p.driving) assert.ok(Math.abs(p.pos.x-car.x)>=hw+.26 || Math.abs(p.pos.z-car.z)>=hl+.26,type);
    }
    assert.equal(p.ride?.type,type,type);
    assert.ok(p.canDismount);
    assert.equal(parking.current.traffic.type,type);
    const out=peds.list[0];
    assert.equal(Math.sign(out.x-car.x),type==='bus' ? -1 : 1);
    if (type==='bus') assert.ok(out.z-car.z>3.85);
    const plate=p.ride.mesh.registration.clone();
    p.dismount();
    assert.equal(p.ride,null);
    g.vehicleAction().run();
    assert.equal(p.ride.type,type);
    assert.ok(p.ride.mesh.registration.equals(plate));
  }
});

test('隔墙、隔车、桥上桥下、公交车尾和骑手都不出现抢车提示，车门被挡则放弃交接', async () => {
  const {g,p,traffic,solids,city,car,peds,frame,messages}=await roadDriver();
  city.ray=()=>.3;
  assert.equal(traffic.carNear(p.pos,1.45),undefined);
  city.ray=()=>1;
  const remove=solids.park({x:1.15,y:0,z:30.4},0,.9,.04,1.5);
  assert.equal(traffic.carNear(p.pos,1.45),undefined);
  remove();
  p.pos.y=4;
  assert.equal(g.vehicleAction(),null);
  p.pos.y=0;
  for (const type of ['bus','scooter']) {
    car.type=type;
    assert.equal(g.vehicleAction(),null);
  }
  car.type='sedan';
  // 隔离桩只挡住车门展开的末端，玩家仍可以走到把手旁。
  const pole=solids.park({x:1.92,y:0,z:30.52},0,.07,.07,1.5);
  p.place(1.35,29.85);
  g.vehicleAction().run();
  frame(8);
  pole();
  assert.ok(messages.at(-1).includes('空间'));
  assert.ok(car.on && !g.taking && !traffic.stopped && !p.ride);
  assert.equal(peds.list.length,0);
});

test('抢车按 Esc、主角被撞或车被顶走均能中断，原司机继续开车，不遗留门角或车位', async () => {
  const {g,p,car,frame,traffic,peds,parking}=await roadDriver();
  for (const why of ['Esc','impact','car']) {
    p.place(1.42,car.z-.15);
    car.v=0;
    g.input=controls();
    g.vehicleAction().run();
    frame(18);
    const {vehicle}=traffic.drivers.active.get(car);
    assert.ok(vehicle.panels.door.value.x>0);
    if (why==='Esc') g.input=controls(0,0,'Escape');
    if (why==='impact') p.walker.reaction={kind:'fall'};
    if (why==='car') car.v=7;
    g.takeFrame(.01);
    assert.equal(vehicle.panels.door.value.x,0);
    assert.ok(!g.taking && !traffic.stopped && !p.approach && !p.ride);
    assert.ok(car.on && traffic.contacts.cars.includes(car.body));
    assert.equal(peds.list.length,0);
    assert.equal(parking.changed,false);
    p.walker.reaction=undefined;
  }
  frame(21);
  assert.ok(car.v>1);
});

test('抢来的公交车和原车位存档可以共存，换车、读档和车流重生不复用原车号牌', async t => {
  const {g,p,car,traffic,frame,solids,parking,camera}=await roadDriver('bus',-1);
  const {streetType,streetKey,validStreetCar}=await load('world/parking');
  const {newSave,load:restore}=await load('game/state'), {Game}=await load('game/game');
  const desc=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let value;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>value,setItem:(_,data)=>{value=data;},
  }});
  t.after(()=>{ if (desc) Object.defineProperty(globalThis,'localStorage',desc); else delete globalThis.localStorage; });
  const other=solids.streetCarNear({x:1.65,y:0,z:0},1.45).car;
  parking.select(other);
  const key=car.plateKey;
  g.s=newSave('路试',randomLook(makeRng(347)));
  g.s.money=0;
  g.dest={x:2,z:60,name:'自选目的地'};
  g.jobs={snapshot(){}};
  g.save=Game.prototype.save;
  g.vehicleAction().run();
  frame(120);
  const saved=restore(), original=p.ride.mesh.registration.clone();
  assert.equal(saved.money,0);
  assert.equal(saved.riding,'street');
  assert.deepEqual(saved.destination,g.dest);
  assert.equal(saved.street.length,2);
  const [first,bus]=saved.street;
  assert.equal(first.code,100);
  assert.equal(streetType(bus),'bus');
  assert.equal(streetKey(bus),key);
  assert.ok(bus.traffic.theft && !bus.traffic.theft.reported);
  const corrupt=structuredClone(saved);
  corrupt.street.at(-1).traffic.theft.road={};
  value=JSON.stringify(corrupt);
  const cleaned=restore().street.at(-1);
  assert.equal(streetKey(cleaned),key);
  assert.equal(cleaned.traffic.theft,undefined);
  value=JSON.stringify(saved);
  assert.ok(!validStreetCar({...bus,traffic:{type:'bike',color:0}}));
  assert.ok(!validStreetCar({...bus,slot:first.slot}));
  assert.ok(!validStreetCar({...bus,traffic:{type:'bus',color:-4}}));
  traffic.cand=[{...car.e,s0:12,len:3}];
  traffic.setMax(1);
  traffic.spawn(0,30,camera,true);
  assert.ok(car.on && car.plateKey!==key);
  traffic.clear();
  Object.assign(g,{drawRare:async()=>{},check(){},setDest(){},replan(){},
    goTo:async (x,z,yaw,y)=>{p.place(x,z,yaw,y);return true;}});
  g.ui.showHud=()=>{};
  await g.begin(saved,false);
  assert.equal(p.ride.type,'bus');
  assert.ok(p.ride.mesh.registration.equals(original));
  assert.equal(p.speed,0);
  g.leaveRide();
  g.takeStreetCar(first);
  const old=solids.streetCarNear({x:1.8,y:0,z:35},1.45).car;
  assert.equal(streetKey(old),key);
  assert.ok(solids.push({x:0,z:35},0,.3));
  g.leaveRide();
  g.takeStreetCar(old);
  assert.ok(p.ride.mesh.registration.equals(original));
  assert.equal(solids.push({x:0,z:35},0,.3),false);
});

test('开门时完整门板、侧窗和车内饰共用门角，车损细分不能把一面拉跨到车壳', async () => {
  const {CarMesh}=await load('world/vehicles');
  const {panelGeometry}=await load('world/damageMaterial');
  for (const type of ['sedan','suv','van','taxi','bus']) {
    const mesh=new CarMesh(type,0x335588,5,true);
    const tags=new Set();
    for (const {base} of mesh.surfaces) {
      const door=base.attributes.door;
      assert.equal(door.count,base.attributes.position.count);
      const split=panelGeometry(base);
      for (const geom of [base,split]) {
        const attr=geom.attributes.door.array,index=geom.index?.array,n=index?.length ?? attr.length;
        for (let i=0;i<n;i+=3) {
          const k=attr[index ? index[i] : i];
          if (k!==attr[index ? index[i+1] : i+1] || k!==attr[index ? index[i+2] : i+2]) assert.fail(type);
          tags.add(k);
        }
      }
    }
    assert.deepEqual([...tags].sort(),type==='bus' ? [-2,-3,0] : [-1,0,1]);
    mesh.dispose();
  }
});

test('主角开门、拽出司机和抢车入座时，收腿过程鞋底不穿过地面', async () => {
  for (const type of ['sedan','suv','taxi','van','bus']) {
    const {g,p,car,traffic,frame,city}=await roadDriver(type,type==='bus' ? -1 : 1);
    const grade=type==='sedan' ? 0 : type==='suv' || type==='bus' ? .09 : -.09;
    city.heightAt=city.ground=(x,z)=>grade*(z-30)+.03*x;
    p.place(p.pos.x,p.pos.z,p.yaw);
    const driverGaps=shoeGaps(p.human.mesh.geometry,city);
    let playerGaps;
    g.vehicleAction().run();
    let low=Infinity,step=0;
    while (g.taking && step++<130) {
      frame();
      if (!g.taking) break;
      const {driver}=traffic.drivers.active.get(car);
      low=Math.min(low,...driverGaps(driver,0));
      if (p.approach?.boarding || g.taking.time>=.17) {
        playerGaps??=shoeGaps(p.human.mesh.geometry,city);
        low=Math.min(low,...playerGaps(p.human,0));
      }
    }
    assert.ok(p.driving && playerGaps && low>=-.012,type+' '+low);
  }
});

test('拦停后留有车距仍可抢车，主角先走到门口，超时后这辆车重新出发', async () => {
  const {g,p,car,frame,traffic,peds}=await roadDriver();
  p.place(1.83,35.1);
  car.v=5;
  assert.match(g.vehicleAction().text,/拦车/);
  g.vehicleAction().run();
  car.v=0;
  const action=g.vehicleAction();
  assert.match(action.text,/抢车/);
  action.run();
  const start=p.pos.clone();
  frame(15);
  assert.equal(g.taking.elapsed,0);
  assert.ok(p.pos.distanceTo(start)>1 && p.pos.distanceTo(start)<2);
  assert.ok(car.on && !p.driving && !peds.list.length);
  frame(100);
  assert.equal(p.ride.type,'sedan');
  assert.equal(peds.list.length,1);

  const second=await roadDriver('suv',-1,7);
  second.g.vehicleAction().run();
  second.frame(30*9);
  assert.ok(!second.traffic.stopped && second.car.on && second.car.v>1);
  assert.ok(!second.p.driving && !second.peds.list.length);
});

test('主角够到把手再抓住司机，司机受拉才离座，落地后的失衡连续交给行人物理', async () => {
  const {driverSeat}=await load('actors/driving'), {B}=await load('actors/figure');
  for (const type of ['sedan','taxi','suv','van','bus']) {
    const side=type==='bus' ? -1 : 1, seat=driverSeat(type);
    const fps=type==='van' ? 60 : type==='bus' ? 20 : 30;
    const {g,p,frame,car,city,traffic,peds}=await roadDriver(type,side,0,fps);
    p.human.group.scale.setScalar(type==='van' ? .92 : type==='bus' ? 1.06 : 1);
    const grade=type==='sedan' ? 0 : type==='suv' || type==='bus' ? .09 : -.09;
    city.heightAt=city.ground=(x,z)=>grade*(z-30)+.03*x;
    p.place(p.pos.x,p.pos.z,p.yaw);
    const palm=s=>p.human.bones[s>0 ? B.handL : B.handR].localToWorld(new Vector3(0,-.064,0));
    g.vehicleAction().run();
    let opened=0,held=0,first,body,back=0;
    for (let i=0;g.taking && i<fps*5;i++) {
      frame();
      const grab=g.taking;
      if (!grab) break;
      const t=grab.time, {driver}=traffic.drivers.active.get(car);
      if (t>=.2 && t<=.36) {
        assert.ok(palm(side).distanceTo(grab.contact)<.035,type+' 把手');
        opened++;
      }
      if (t<1) near(driver.group.position.x-car.x,seat.x,.01);
      if (t>=.9 && t<=1.3) {
        const arm=side>0 ? B.armL : B.armR;
        const joint=i=>driver.bones[arm+i].getWorldPosition(new Vector3());
        assert.ok(palm(-side).distanceTo(joint(0).lerp(joint(1),.23))<.055,type+' 上臂 '+t);
        assert.ok(palm(side).distanceTo(joint(1).lerp(joint(2),.12))<.055,type+' 前臂 '+t);
        if (!held) first=p.human.group.position.clone();
        back=p.human.group.position.distanceTo(first);
        held++;
      }
      if (grab.driver) {
        body??=grab.driver.body;
        assert.equal(grab.driver.body,body);
        assert.equal(p.driving,false);
        assert.ok(car.on && !peds.list.length);
      }
    }
    assert.ok(opened>=fps*.11 && held>=fps*.31 && back>.37,type);
    assert.ok(p.driving && body && body.reaction.age>.4,type);
    assert.equal(body,peds.list[0].body);
    assert.ok((body.x-car.x)*side>2.05,type);
  }
});

test('司机在原车窗边交涉，起步后跑步追逐，追不上时掏手机报警一次再回到步道', async () => {
  const {g,p,car,peds,events,frame,parking,messages}=await roadDriver('suv');
  const {plateText}=await load('world/plates');
  const {B}=await load('actors/figure');
  car.e.r.name='测试大道';
  peds.setMax(0,0);
  g.vehicleAction().run();
  for (let i=0;g.taking && i<130;i++) frame();
  const ped=peds.list[0], {slot,traffic}=parking.current;
  const plate=plateText(car.type,car.plateKey);
  assert.deepEqual(traffic.theft,{day:3,hour:14,road:'测试大道'});
  frame(42);
  assert.equal(ped.driver.phase,'demand');
  assert.ok(ped.rig>=0 && ped.x>p.body.hw && ped.x<p.body.hw+.9);
  const h=peds.rigs[ped.rig].h, z=ped.z;
  g.input=controls(0,1);
  frame(67);
  assert.equal(ped.driver.phase,'chase');
  assert.ok(ped.v>4 && ped.z-z>4 && ped.x>p.body.hw+.3);
  let speed=ped.v;
  for (let i=0;i<180 && ped.driver.phase!=='call';i++) {
    frame();
    assert.ok(speed-ped.v<.4,'追不上时收步减速');
    speed=ped.v;
  }
  assert.equal(peds.driverStatus(slot),'正在报警');
  assert.ok(!events.some(e=>e.event==='call'));
  frame(34);
  const phone=h.group.getObjectByName('司机手机');
  assert.ok(phone?.visible && !traffic.theft.reported);
  const at=phone.getWorldPosition(new Vector3());
  assert.ok(at.distanceTo(h.boneWorld('head'))<.19);
  assert.ok(at.distanceTo(h.bones[B.handR].localToWorld(new Vector3(0,-.064,0)))<.065);
  frame(115);
  assert.equal(traffic.theft.reported,true);
  assert.deepEqual(events.map(e=>e.event),['demand','chase','call','reported']);
  assert.ok(messages.some(t=>t.includes(plate) && t.includes('测试大道')));
  assert.equal(g.s.money,900);
  assert.ok(!phone.visible && !ped.driver);
});

test('抢公交后不动，司机在右前门喊话再报警。车主回到人群后不遗留手机和骨骼', async () => {
  const {g,p,peds,events,frame,parking}=await roadDriver('bus',-1);
  peds.setMax(0,0);
  g.vehicleAction().run();
  frame(148);
  const ped=peds.list[0];
  assert.equal(ped.driver.phase,'demand');
  assert.ok(ped.x<p.pos.x-1.5 && ped.z-p.pos.z>3.7);
  frame(64);
  assert.equal(ped.driver.phase,'call');
  assert.ok(!parking.current.traffic.theft.reported);
  const phone=peds.rigs[ped.rig].h.group.getObjectByName('司机手机');
  assert.ok(phone.visible);
  frame(152);
  assert.deepEqual(events.map(e=>e.event),['demand','call','reported']);
  assert.ok(!phone.visible && !ped.driver && ped.rig<0 && ped.on);
  p.dismount();
  assert.equal(p.ride,null);
  assert.match(g.vehicleAction().text,/已报案/);
});

test('抢车后换车、切换街区和读档都只登记原车，旧存档无报案记录也能继续用车', async () => {
  const {g,p,peds,events,frame,parking,solids}=await roadDriver('taxi');
  g.vehicleAction().run();
  frame(91);
  const original=parking.current;
  const other=solids.streetCarNear({x:1.65,y:0,z:0},1.45).car;
  p.dismount();
  g.takeStreetCar(other);
  frame(8);
  assert.equal(peds.list[0].driver.phase,'call');
  const saved=structuredClone(parking.snapshot());
  parking.restore(saved);
  peds.clear();
  assert.equal(peds.driverStatus(original.slot),'正在报警');
  frame(105);
  const theft=parking.get(original.slot).traffic.theft;
  assert.equal(theft.reported,true);
  assert.equal(parking.current.slot,other.slot);
  assert.equal(parking.current.traffic,undefined);
  peds.clear();
  frame(105);
  assert.deepEqual(events.filter(e=>e.event==='reported'),[{slot:original.slot,event:'reported'}]);
  delete parking.get(original.slot).traffic.theft;
  peds.clear();
  frame(105);
  assert.equal(events.filter(e=>e.event==='reported').length,1);
});

test('司机追车被路桩挡住时不原地踏步，停下报警，离开街区后仍只登记一次', async () => {
  const {g,peds,parking,frame,events,solids}=await roadDriver();
  g.vehicleAction().run();
  for (let i=0;g.taking && i<120;i++) frame();
  const ped=peds.list[0];
  g.input=controls(0,1);
  frame(44);
  assert.ok(ped.v>4);
  const z=ped.z+1.1;
  const remove=solids.park({x:ped.x,y:0,z},0,.1,.13,1.65);
  frame(60);
  assert.equal(ped.driver.phase,'call');
  assert.ok(ped.z<z-.38 && ped.v===0);
  const phone=peds.rigs[ped.rig].h.group.getObjectByName('司机手机');
  assert.ok(phone.visible);
  peds.off(ped);
  assert.equal(phone.visible,false);
  remove();
  frame(160);
  assert.equal(parking.current.traffic.theft.reported,true);
  assert.equal(events.filter(e=>e.event==='reported').length,1);
});

test('松手后在入座前中断抢车，不留下第二个司机、行人碰撞体或报案', async () => {
  const {g,frame,car,traffic,peds,events,parking}=await roadDriver('taxi');
  g.vehicleAction().run();
  for (let i=0;g.taking && !g.taking.driver && i<120;i++) frame();
  const body=g.taking.driver.body;
  frame(2);
  assert.ok(traffic.contacts.people.includes(body));
  g.input=controls(0,0,'Escape');
  frame(3);
  assert.ok(car.on && !g.taking && !parking.changed);
  assert.equal(traffic.drivers.active.get(car).vehicle.panels.door.value.x,0);
  assert.ok(!traffic.contacts.people.includes(body) && !peds.list.length && !events.length);
});

test('路边车不会和树干、另一辆车重叠，开走再加载也不会补出第二辆车', () => {
  const {solids} = testParking();
  const add = () => {
    const data = new Float32Array([
      0,0,0,0,107,0,0,       // 左侧车头有树
      5,0,0,0,790,0,0,
      7,0,2,Math.PI/4,98,0,0, // 斜穿前车一角
      12,0,0,0,924,0,0,
    ]);
    const props = { parked:data,lamp:[],light:[],bench:[],stop:[],bin:[] };
    solids.add({t:10,trees:[.8,0,2.1,1,0,0],props},0,0);
    assert.deepEqual(Array.from(props.parked),[5,0,0,0,790,0,0,12,0,0,0,924,0,0]);
  };
  add();
  assert.equal(solids.push({x:0,z:0},0,.3),false);
  assert.equal(solids.push({x:7,z:2},0,.3),false);
  const car = solids.streetCarNear({x:6.4,y:0,z:0},1.45).car;
  assert.equal(car.code,790);
  solids.parking.select(car);
  solids.remove(10);
  add();
  assert.equal(solids.push({x:5,z:0},0,.3),false);
  assert.equal(solids.push({x:12,z:0},0,.3),true);
});

test('路边车按车身边缘选最近一辆，不能隔墙、跨楼层或在空中上车', async () => {
  const {Game} = await load('game/game');
  const {p,solids} = testParking();
  const g = Object.assign(Object.create(Game.prototype),{player:p,world:p.w,bikes:[]});
  const prompt = () => g.vehicleAction()?.text;
  assert.equal(prompt(), '开车 · 轿车');
  p.place(2.64,0);
  assert.equal(prompt(), '开车 · SUV');
  p.place(10,-3.55);
  assert.equal(prompt(), '开车 · 面包车');
  p.pos.y = 5;
  assert.equal(prompt(),undefined);
  p.pos.y = 0;
  p.grounded = false;
  assert.equal(prompt(),undefined);
  p.grounded = true;
  p.w.city.ray = () => .35;
  assert.equal(prompt(),undefined);
  p.w.city.ray = () => 1;
  assert.equal(solids.streetCarNear(p.pos,1.45).car.code,924);
  p.pos.z = -4.5;
  assert.equal(prompt(),undefined);
});

test('上车和换车同步释放原车位的模型、阴影和碰撞，地块重载后仍能开回旧车', () => {
  const {p,solids,parked,add,counts} = testParking();
  const parking = parked.parking;
  const hit = (x,z) => solids.push({x,z},0,.32);
  const at = (x,z) => solids.streetCarNear({x,y:0,z},1.45)?.car;
  assert.deepEqual(counts(),[3,3]);
  const first = at(-1.5,0);
  assert.ok(hit(0,0));
  assert.ok(solids.ray(-2,1,0,4,0,0)<1);
  parking.select(first);
  assert.deepEqual(counts(),[2,2]);
  assert.equal(hit(0,0),false);
  assert.equal(solids.ray(-2,1,0,4,0,0),1);
  assert.equal(at(-1.5,0),undefined);
  Object.assign(parking.current,{x:14,z:18,yaw:1.4});
  parking.select(at(6.62,0));
  assert.equal(first.x,0);
  assert.equal(hit(14,18),true);
  assert.equal(hit(5,0),false);
  assert.equal(at(14,19.4).slot,first.slot);
  assert.deepEqual(counts(),[2,2]);
  const saved = JSON.parse(JSON.stringify(parking.snapshot()));
  solids.remove(10); parked.remove(10);
  parking.restore();
  assert.deepEqual(counts(),[0,0]);
  parking.restore(saved);
  add();
  assert.deepEqual(counts(),[2,2]);
  assert.equal(hit(0,0),false);
  assert.equal(hit(5,0),false);
  assert.equal(hit(14,18),true);
  parking.select(at(14,19.4));
  assert.equal(hit(14,18),false);
  assert.equal(hit(5,0),true);
  assert.equal(parking.snapshot().length,2);
  assert.equal(at(6.6,0).code,805);
  parking.restore();
  assert.deepEqual(counts(),[3,3]);
  assert.equal(hit(0,0),true);
  assert.equal(p.ride,null);
});

test('坐在路边车里叫租车和电动车，交付位置避开当前车头和车尾', async () => {
  const { Jobs } = await load('game/jobs');
  const { CAR_SIZE } = await load('world/vehicleSize');
  const player = actor(true), world = player.w;
  world.city.nearestRoad = () => ({ x:2.88,z:0,ux:0,uz:1,r:{w:8,kind:4} });
  world.city.wet = () => false;
  const jobs = new Jobs({ player,world,traffic:player.traffic });
  // 模拟面包车停在路边。第一处可容纳行人的空位距车心 4 米，放下轿车会相互穿插。
  player.ride.type = 'van';
  const car = jobs.spot('car');
  assert.ok(Math.abs(car.z) >= CAR_SIZE.van[0]+CAR_SIZE.sedan[0]);
  world.city.nearestRoad = () => ({ x:4.78,z:0,ux:0,uz:1,r:{w:8,kind:4} });
  const scooter = jobs.spot('scooter');
  assert.ok(Math.abs(scooter.z) >= CAR_SIZE.van[0]+CAR_SIZE.scooter[0]);
});

test('开路边车保留租车和导航，行驶中不能跳车，读档时坐在原车内且车速归零', async t => {
  const {Game} = await load('game/game'), {Jobs} = await load('game/jobs');
  const {newSave,load:restore} = await load('game/state');
  const {FollowCam} = await load('actors/player');
  const desc = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let value;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:() => value,setItem:(_,s) => { value = s; },
  }});
  t.after(() => {
    if (desc) Object.defineProperty(globalThis,'localStorage',desc);
    else delete globalThis.localStorage;
  });
  const {p,solids,parked,counts} = testParking();
  counts();
  const parkedVan = parked.group.children.find(m=>m.count && m.geometry.attributes.registration &&
    m.instanceMatrix.array[12]===10);
  const original = new Vector3().fromBufferAttribute(parkedVan.geometry.attributes.registration,0);
  const ui = {showHud(){},toast(){},prompt(){}};
  const g = Object.assign(Object.create(Game.prototype),{
    player:p,world:p.w,bikes:[],npcs:[],ui,cam:new FollowCam(new PerspectiveCamera()),drawRare:async()=>{},
    audio:{click(){},carDoor(){},motor(){}},check(){},setDest(d){this.dest=d;this.stale=true;},
    nav:{route:(...q)=>({pts:[[q[0],q[1]],[q[2],q[3]]]})},
    goTo:async (x,z,yaw,y)=>{p.place(x,z,yaw,y);return true;},
  });
  g.jobs = new Jobs(g);
  const s = newSave('司机',randomLook(makeRng(75)));
  Object.assign(s,{x:11.6,z:0,money:0,car:{at:{x:25,z:0,y:0,yaw:0},until:2,color:0x7ea6c4},
    destination:{x:10,z:78,name:'自选目的地'}});
  await g.begin(s,false);
  // 路线在黑场里就算好，画面亮起后的第一帧不用再算。
  assert.equal(g.stale,false);
  assert.deepEqual(g.route,[[10,78]]);
  const rental = g.car;
  const act = g.vehicleAction();
  assert.equal(act.key,'F');
  act.run();
  assert.equal(p.ride,g.streetCar);
  assert.equal(p.ride.type,'van');
  assert.equal(g.car,rental);
  assert.equal(solids.push({x:10,z:0},0,.3),false);
  assert.ok(p.ride.mesh.registration.equals(original));
  const drive = controls(0,1);
  for (let i=0;i<240 && (p.pos.z<=6 || p.speed<=6);i++) p.update(1/60,drive,0);
  assert.ok(p.pos.z>6 && p.speed>6);
  g.input = controls(0,0,'KeyF');
  g.keys(1/60);
  assert.equal(p.driving,true);
  g.save();
  const saved = restore();
  assert.equal(saved.riding,'street');
  assert.equal(saved.money,0);
  assert.deepEqual(saved.destination,s.destination);
  assert.equal(saved.car.at.x,25);
  assert.equal(saved.street.length,1);
  assert.equal(saved.street[0].code,924);
  assert.equal(saved.street[0].z,p.pos.z);
  await g.begin(saved,false);
  assert.equal(p.driving,true);
  assert.equal(p.speed,0);
  assert.equal(p.ride.type,'van');
  assert.equal(p.pos.z,saved.street[0].z);
  assert.ok(p.ride.mesh.registration.equals(original));
  assert.equal(solids.push({x:10,z:0},0,.3),false);
  // 网约车乘客只上租用的车，不能通过换车绕过租约。
  g.jobs.active = {kind:'ride',stage:0,o:{ax:p.pos.x,az:p.pos.z}};
  assert.equal(g.jobs.act(),null);
  g.jobs.active = null;
  g.leaveRide();
  assert.ok(!p.driving && !restore().riding);
  assert.equal(solids.push({x:10,z:saved.street[0].z},0,.3),true);
  assert.equal(g.vehicleAction().text,'开车 · 面包车');
  p.place(1.6,0);
  g.vehicleAction().run();
  assert.equal(p.ride.type,'sedan');
  assert.equal(restore().street.length,2);
  g.leaveRide();
  p.place(11.6,saved.street[0].z);
  g.vehicleAction().run();
  assert.equal(p.ride.type,'van');
  assert.equal(restore().street.length,2);
  value = JSON.stringify({...saved,street:[{slot:123,code:-2}]});
  const invalid = restore();
  assert.equal(invalid.street,undefined);
  assert.equal(invalid.car.color,0x7ea6c4);
  g.clearRides();
});

test('驾驶位随坡度和悬架运动，主角握住方向盘，切换内外视角和下车不丢失外观', async () => {
  const { FollowCam } = await load('actors/player');
  const { B } = await load('actors/figure');
  const { WHEEL } = await load('actors/driving');
  const { p,solids } = testParking(), scene = p.w.scene;
  const cam = new FollowCam(new PerspectiveCamera(58,16/9,.2,26000));
  const input = (...keys) => ({...controls(0,0,...keys),dx:0,dy:0,wheel:0,sensitivity:1});
  for (const [type,height] of [['sedan',1],['suv',.95],['van',1]]) {
    const r = new Ride('car',type,0xffffff);
    scene.add(r.group);
    r.pos.set(42,0,53); r.pitch=-.155; r.bank=.062; r.yaw=1.96;
    r.setParked(solids);
    p.setLook({...randomLook(makeRng(73)),height,hairStyle:4,bag:0x143859,slim:height===1?1:.92});
    const h = p.human, normal = h.mesh.geometry;
    p.mount(r);
    assert.notEqual(h.mesh.geometry,normal);
    assert.ok(h.group.visible && r.mesh.windows.transparent);
    const q = new Vector3();
    for (const steer of [-.6,0,.6]) {
      Object.assign(p.chassis,{steer,pitch:.028,roll:-.041,braking:steer<0});
      h.update(.1,0);
      p.sync(0);
      scene.updateMatrixWorld(true);
      for (const side of [-1,1]) {
        const bone = h.bones[side>0 ? B.handL : B.handR];
        q.set(-side*.032,-.073,0);
        bone.localToWorld(q); r.mesh.wheel.worldToLocal(q);
        near(q.x,side*WHEEL.radius,.001);
        near(q.y,0,.001);
        near(q.z,0,.001);
      }
      // 用实际蒙皮后的鞋底和最高的丸子头顶点检查车外穿模。
      const local = r.mesh.body.matrixWorld.clone().invert().multiply(h.mesh.matrixWorld);
      let min=Infinity, max=-Infinity;
      for (let i=0;i<h.mesh.geometry.attributes.position.count;i++) {
        h.mesh.getVertexPosition(i,q).applyMatrix4(local);
        min=Math.min(min,q.y+.54); max=Math.max(max,q.y+.54);
      }
      assert.ok(min>.21 && max<({sedan:1.429,suv:1.63,van:1.9})[type]);
    }
    cam.update(1/60,input('KeyV'),p);
    assert.ok(cam.cam.position.distanceTo(h.boneWorld('eye'))<.16);
    assert.ok(cam.cam.getWorldDirection(q).dot(r.group.getWorldDirection(new Vector3()))>.96);
    cam.update(1/60,input('KeyV'),p);
    assert.ok(cam.cam.position.distanceTo(p.pos)>3);
    assert.ok(h.group.visible);
    cam.update(1/60,input('KeyV'),p);
    assert.equal(p.dismount(),r);
    cam.update(1/60,input(),p);
    assert.ok(h.group.visible && h.mesh.geometry===normal);
    assert.ok(cam.cam.position.distanceTo(p.pos)>.9);
    assert.ok(solids.push({x:42,z:53},0,.3));
    r.dispose();
  }
});

test('路边车高速上坡和下坡时车身沿坡面前进，不随车速下陷或悬空', () => {
  const { p } = testParking(), C = p.w.city;
  for (const slope of [.13,-.13]) {
    C.heightAt = C.ground = (_x,z) => z*slope;
    const r = new Ride('car','sedan',0xffffff);
    r.pos.set(30,0,0);
    r.park(p.w);
    p.mount(r);
    p.speed = 17;
    const drive = controls(0,1);
    for (let i=0;i<120;i++) {
      p.update(1/60,drive,0);
      near(p.pos.y,C.ground(p.pos.x,p.pos.z),.003);
      near(r.pitch,-Math.atan(slope),.001);
    }
    assert.ok(p.pos.z>30);
    assert.equal(p.dismount(),r);
    r.dispose();
  }
});

test('南头文化街驾驶位车辆压到路沿时，四轮独立贴地，停稳后没有车轮悬空', async () => {
  const { TYRE_RADIUS } = await load('actors/dynamics');
  const city = City.from(...mapFiles(),false), p = actor(false);
  p.w.city=city; p.w.solids=new Solids(city);
  // 原来按一米栅格判定为压路缘的位置，四个轮胎实际都在沥青上。
  // 同一辆车再横移三十厘米，验证压上真实路缘时四轮分别贴合两种材质。
  for (const [type,cx,z,yaw] of [
    ['sedan',-2187.61747,-1672.815,3.0569272],
    ['van',-2186.898437,-1681.28751,3.0569272],
    ['suv',-2193.3899,-1770.931573,-2.9918668],
  ]) for (const dx of [0,.3]) {
    const x=cx+dx;
    const id=city.tileOf(x,z);
    if (!city.raster.has(id)) city.raster.set(id,buildTile(city,id).raster);
    const r=new Ride('car',type,0xffffff);
    r.yaw=yaw; r.pos.set(x,city.ground(x,z),z);
    r.park(p.w);
    const check=()=>{
      r.group.updateMatrix();
      const m=new Matrix4(), materials=new Set();
      for (let i=0;i<4;i++) {
        r.mesh.wheels.getMatrixAt(i,m);
        const q=new Vector3().setFromMatrixPosition(m);
        q.y-=TYRE_RADIUS;
        q.applyMatrix4(r.group.matrix);
        materials.add(city.surface(q.x,q.z));
        near(q.y,city.heightAt(q.x,q.z,r.pos.y),.003);
      }
      assert.deepEqual(materials,new Set(dx ? [Surf.Road,Surf.Walk] : [Surf.Road]));
    };
    check();
    p.mount(r);
    for (let i=0;i<28;i++) p.update(1/60,controls(0,0,'Space'),0);
    check();
    assert.equal(p.dismount(),r);
    check();
    r.dispose();
  }
});

test('有行人也完全由玩家控制油门和刹车，只在实际接触时施加反作用力', () => {
  for (const wet of [0,1]) {
    const p = actor(true,wet), free = actor(true,wet), gas = controls(0,1);
    p.speed = free.speed = 18;
    const w = {x:0,y:0,z:30,vx:0,vz:0,r:.36};
    p.contacts.people.push(w);
    let hits = 0;
    p.onPedestrianHit = () => hits++;
    for (let i=0;i<240;i++) {
      p.update(1/120,gas,0);
      free.update(1/120,gas,0);
      assert.equal(p.chassis.braking,false);
      if (!hits) {
        near(p.pos.z,free.pos.z,1e-8);
        near(p.speed,free.speed,1e-8);
        assert.equal(w.z,30);
      } else {
        assert.ok(p.pos.z>27 && free.speed-p.speed>0 && free.speed-p.speed<2);
        break;
      }
    }
    assert.equal(hits,1);
    const v = p.speed;
    for (let i=0;i<30;i++) p.update(1/60,controls(0,0,'Space'),0);
    assert.ok(p.chassis.braking && p.speed<v-2);
    assert.equal(hits,1);
  }
});

test('正向和倒车按车速踉跄、摔倒或撞飞，偏心冲量方向正确，落地后起身', async () => {
  const { CAR_SIZE } = await load('world/vehicleSize');
  for (const [type,yaw,speed,fps,side,kind] of [
    ['sedan',.7,1.8,60,-.45,'stumble'], ['sedan',-.8,5.5,30,.5,'fall'],
    ['van',2.9,-6,144,-.5,'fall'], ['suv',-1.8,17,60,.48,'launch'], ['sedan',.7,33,20,-.6,'launch'],
  ]) {
    const p = actor(), [hl,hw] = CAR_SIZE[type];
    const s = Math.sin(yaw), c = Math.cos(yaw), dir = Math.sign(speed);
    const where = (f,l,y=0) => ({x:s*f+c*l,z:c*f-s*l,y,r:.36,vx:0,vz:0});
    const start = dir*(hl+.46), person = where(start,side);
    const by = where(start,hw+.65), below = where(start,0,-5), behind = where(-start,0);
    p.ride.type = type;
    p.yaw = yaw; p.speed = speed;
    p.contacts.people.push(person,by,below,behind);
    let hits = 0, peak = 0, tilt = 0, down = false, rising = false, seen = false;
    p.onPedestrianHit = () => hits++;
    for (let i=0;i<8*fps;i++) {
      p.update(1/fps,hits ? controls(0,0,'Space') : controls(),yaw);
      const r = person.reaction;
      if (!r) { if (seen) break; continue; }
      if (!seen) {
        assert.equal(r.kind,kind);
        assert.ok((person.vx*s+person.vz*c)*dir>.6*Math.abs(speed));
        assert.ok((person.vx*c-person.vz*s)*side>0);
        seen = true;
      }
      peak = Math.max(peak,r.hip-person.y-.93);
      tilt = Math.max(tilt,r.tilt);
      down ||= r.grounded;
      rising ||= r.rise>0;
    }
    assert.equal(hits,1);
    assert.ok(seen && !person.reaction);
    assert.equal(peak>.5,kind==='launch');
    assert.equal(tilt>1.4,kind!=='stumble');
    assert.equal(down && rising,kind!=='stumble');
    assert.deepEqual(by,where(start,hw+.65));
    assert.deepEqual(below,where(start,0,-5));
    assert.deepEqual(behind,where(-start,0));
  }
});

test('撞击按接触点相对速度传递动量，车身侧滑和旋转也能推人，平行或远离时不触发', async () => {
  const { VehicleBody,VehicleContacts } = await load('world/vehiclePhysics');
  function impact(speed,lateral,spin,x,z,vx=0,vz=0) {
    const a = new VehicleBody().set('sedan',{x:0,z:0,y:0},0,speed,lateral,spin);
    const p = {x,z,y:0,vx,vz,r:.36}, contacts = new VehicleContacts();
    contacts.people.push(p);
    contacts.step(1/120,flatCity(),undefined,a);
    near(a.vx/a.invMass+68*p.vx,lateral/a.invMass+68*vx,.001);
    near(a.vz/a.invMass+68*p.vz,speed/a.invMass+68*vz,.001);
    return p;
  }
  assert.equal(impact(12,0,0,0,2.7,0,10).reaction.kind,'stumble');
  assert.equal(impact(7,0,0,0,2.7,0,-2).reaction.kind,'launch');
  assert.ok(impact(10,5,0,1.27,.8).vx>4);
  assert.ok(impact(0,0,1.2,1.28,2).vx>1);
  assert.equal(impact(10,0,0,1.28,0).reaction,undefined);
  assert.equal(impact(-6,0,0,0,2.7).reaction,undefined);
  assert.equal(impact(0,0,0,0,2.7,0,-2).reaction,undefined);
  const graze = impact(30,0,0,1.28,2.34);
  assert.equal(graze.reaction.kind,'fall');
  assert.ok(graze.vx>graze.vz && graze.vz>0);
});

test('车辆接触只消除相向速度，追尾传递动量，重车受推较小，偏心侧撞产生旋转', async () => {
  const { VehicleBody,collide } = await load('world/vehiclePhysics');
  const { Contact,boxContact } = await load('world/collision');
  const car = (type,x,z,v,yaw=0) => new VehicleBody().set(type,{x,z,y:0},yaw,v);
  const energy = a => (a.vx**2+a.vz**2)/a.invMass+a.omega**2/a.invInertia;
  const resolve = (a,b) => {
    const q = new Contact();
    assert.ok(boxContact(a,b,q));
    const before = energy(a)+energy(b);
    const momentum = k => a[k]/a.invMass+b[k]/b.invMass;
    const x = momentum('vx'), z = momentum('vz');
    collide(a,q,b);
    assert.ok(!boxContact(a,b));
    near(momentum('vx'),x,1e-6); near(momentum('vz'),z,1e-6);
    assert.ok(energy(a)+energy(b) <= before+1e-6);
  };
  const light = car('sedan',0,4.7,5), a = car('sedan',0,0,22);
  resolve(a,light);
  assert.ok(light.speed>12 && light.speed>a.speed && a.speed>10);
  near(a.omega,0,1e-7); near(light.omega,0,1e-7);
  const bus = car('bus',0,7.6,5), b = car('sedan',0,0,22);
  resolve(b,bus);
  assert.ok(bus.speed>5 && bus.speed<light.speed && b.speed<a.speed);
  const still = car('suv',0,0,0), side = car('sedan',-3.28,1.5,15,Math.PI/2);
  resolve(still,side);
  assert.ok(still.lateral>1 && still.omega>.1 && side.speed<15);
  for (const v of [12,15]) {
    const behind = car('sedan',0,0,12), ahead = car('sedan',0,4.75,v);
    resolve(behind,ahead);
    near(behind.impact,0,1e-6); near(behind.speed,12,1e-6); near(ahead.speed,v,1e-6);
  }
});

test('正撞停放车辆会回弹，擦过车侧能前进，被侧撞仍在滑动时不能下车', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { boxContact } = await load('world/collision');
  const p = actor(), hits = [];
  p.onCrash = v => hits.push(v);
  const release = p.w.solids.park({x:0,z:6,y:0},0,2.38,.93,1.5);
  p.speed = 28;
  for (let i=0;i<10;i++) p.update(.05,controls(),0);
  assert.equal(hits.length,1);
  assert.ok(p.pos.z<=1.24 && p.speed<0 && p.speed>-2);
  near(p.yaw,0,1e-6);
  release();
  p.place(0,0,0,0);
  const other = new VehicleBody().set('suv',{x:-3.38,z:0,y:0},Math.PI/2,16);
  p.contacts.cars.push(other);
  p.update(.025,controls(),0);
  assert.ok(!boxContact(p.body,other));
  assert.ok(p.chassis.lateral>3 && !p.canDismount);
  assert.equal(hits.length,2);
  assert.ok(p.pos.x>0);
  p.contacts.cars.length = 0;
  p.place(0,0,.03,0);
  p.w.solids.park({x:2.1,y:0,z:6},0,5,.96,1.2);
  p.speed = 22;
  for (let i=0;i<10;i++) p.update(.05,controls(),0);
  assert.ok(p.speed>17 && p.pos.z>9);
  assert.equal(hits.length,2);
});

test('路人横穿时会尝试避让，没能躲开时切换到受力骨架，起身后从落点继续走', async () => {
  const { Traffic } = await load('world/traffic');
  for (const fps of [20,60,144]) {
    const p = actor(), city = p.w.city;
    const road = {id:0,kind:16,w:3,p:[-40,8,40,8],n:[0,0,1,1]};
    Object.assign(city,{roads:[road],nodeCount:2,roadsIn:()=>[0],wet:()=>false,surface:()=>Surf.Walk});
    const { crowd,nav } = await streetCrowd(city,p.w.solids);
    crowd.setMax(6,0); // 低画质没有常驻骨架时仍要能看到受撞动作。
    const traffic = new Traffic(city,nav,0,p.w.solids), cam = new PerspectiveCamera();
    p.traffic = traffic;
    p.contacts = traffic.contacts;
    const walker = crowd.list[0], dt = 1/fps;
    Object.assign(walker,{on:true,e:nav.edges[0],t:39.4,x:-.6,z:8,dir:1,lat:0,pace:1.4,v:1.4,yaw:Math.PI/2});
    const people = () => crowd.update(dt,p.pos.x,0,p.pos.z,cam,traffic,{r:.4,v:p.speed,body:p.body});
    let blocks = people(), hits = 0, fastest = 0, high = 0, low = Infinity, resumed = 0;
    const body = blocks[0];
    p.speed = 17;
    p.onPedestrianHit = () => hits++;
    for (let i=0;i<7*fps;i++) {
      const x = walker.x, z = walker.z;
      traffic.plan(dt,i*dt,p.pos.x,p.pos.z,cam,blocks);
      p.update(dt,hits ? controls(0,0,'Space') : controls(0,1),0);
      traffic.finish(cam);
      blocks = people();
      assert.equal(blocks.length,1);
      assert.equal(blocks[0],body);
      assert.ok(walker.on && Math.hypot(walker.x-x,walker.z-z)<24*dt);
      if (body.reaction) {
        assert.equal(body.reaction.kind,'launch');
        const h = crowd.rigs[walker.rig].h;
        assert.ok(h.group.visible);
        const hip = h.boneWorld('root').y;
        high = Math.max(high,hip);
        if (body.reaction.grounded) low = Math.min(low,hip);
      } else if (hits) resumed += Math.hypot(walker.x-x,walker.z-z);
      else fastest = Math.max(fastest,walker.v);
    }
    assert.equal(hits,1);
    assert.ok(fastest>2 && high>1.75 && low>.1 && low<.45 && resumed>1);
    assert.ok(!body.reaction && walker.rig===-1 && walker.v>0);
  }
});

test('行人避让停在步道上的车，车门旁有人时改从另一面下车', async () => {
  const p = actor(), city = p.w.city;
  const road = {id:0,kind:16,w:5,p:[0,-50,0,50],n:[0,0,1,1]};
  Object.assign(city,{roads:[road],nodeCount:2,roadsIn:()=>[0],wet:()=>false,surface:()=>Surf.Walk});
  const {crowd,nav} = await streetCrowd(city,p.w.solids);
  const cam = new PerspectiveCamera(), walker = crowd.list[0];
  Object.assign(walker,{on:true,e:nav.edges[0],t:43,z:-7,dir:1,lat:0,pace:1.5,v:1.5,yaw:0});
  p.update(1/60,controls(),0);
  for(let i=0;i<330;i++){
    crowd.update(1/30,0,0,0,cam,{cars:[]},{r:.4,v:0,body:p.body});
    assert.equal(pushBox({...walker},.35,0,0,0,1,2.38,.93),false);
  }
  assert.ok(walker.on && walker.z>5);
  p.contacts.people.push({x:1.66,z:.08,y:0,r:.36,vx:0,vz:0});
  p.ride.park = ()=>{};
  assert.ok(p.dismount());
  assert.ok(p.pos.x < -1);
});

test('与车流追尾时在同一时间步传递动量，迎面撞击后分离，不反复结算，跨层车辆互不干扰', async () => {
  const { Traffic } = await load('world/traffic'), { Nav } = await load('world/nav');
  const { boxContact } = await load('world/collision');
  for (const [direction,y] of [[1,0],[-1,0],[1,6]]) {
    const p = actor(), city = p.w.city;
    const r = {id:0,kind:6,w:8,len:200,p:[0,-100,0,100],n:[0,0,1,1],lanes:2,oneway:true};
    Object.assign(city,{roads:[r],nodeCount:2,roadsIn:()=>[0],wet:()=>false,ground:()=>y});
    const nav = new Nav(city), cam = new PerspectiveCamera();
    const traffic = new Traffic(city,nav,1,p.w.solids);
    p.traffic = traffic;
    p.contacts = traffic.contacts;
    const c = traffic.cars[0];
    Object.assign(c,{type:'sedan',on:true,dir:direction,e:nav.edges[0],x:0,y,z:5,
      yaw:direction===1 ? 0 : Math.PI,off:0,v:direction===1 ? 4 : 18,s:105,hs:105});
    const hits = [];
    p.speed = 18;
    p.onCrash = v => hits.push(v);
    const dt = 1/20;
    for (let i=0;i<10;i++) {
      traffic.plan(dt,i*dt,0,p.pos.z,cam,[]);
      p.update(dt,controls(),0);
      traffic.finish(cam);
      if (!y) assert.equal(boxContact(p.body,c.body),false);
    }
    if (y) assert.ok(p.speed>16 && hits.length===0);
    else {
      assert.equal(hits.length,1);
      if (direction===1) assert.ok(c.v>7 && p.speed>6 && p.speed<12);
      else assert.ok(p.speed<0 && c.z-p.pos.z>4.76);
    }
  }
});

test('多车夹挤时冲量会从前面的电动车传给行人，车辆不持续重叠', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { boxContact,circleContact,Contact } = await load('world/collision');
  const { hipClearance } = await load('world/pedestrianPhysics');
  const p = actor(), q = new Contact();
  p.speed = 24;
  const front = new VehicleBody().set('scooter',{x:0,z:4.3,y:0},0,0);
  const rear = new VehicleBody().set('sedan',{x:0,z:-7,y:0},0,22);
  const person = {x:0,y:0,z:front.z+front.hl+.5+.36,r:.36,vx:0,vz:0};
  p.contacts.cars.push(rear,front);
  p.contacts.people.push(person);
  let first;
  for (let i=0;i<240;i++) {
    p.update(1/120,controls(0,1),0);
    const r = person.reaction;
    first ??= r?.last;
    for (const b of [front,rear,p.body]) {
      if (b!==p.body && boxContact(p.body,b,q)) assert.ok(q.depth<.01);
      if (circleContact(b,person.x,person.z,person.r-.01,q)) {
        assert.ok(r && r.hip-hipClearance(r,1)>b.height*.5-.03);
      }
    }
  }
  assert.equal(first,front);
  assert.ok(p.groundSpeed>5 && person.z>10);
});

test('步行主角被来车碰到后双方交换动量，车流同步保留反作用力', async () => {
  const { Traffic } = await load('world/traffic'), { Nav } = await load('world/nav');
  const p = actor(false), city = p.w.city;
  const r = {id:0,kind:6,w:8,len:200,p:[0,-100,0,100],n:[0,0,1,1],lanes:2,oneway:true};
  Object.assign(city,{roads:[r],nodeCount:2,roadsIn:()=>[0]});
  const nav = new Nav(city), cam = new PerspectiveCamera(), hits = [];
  const traffic = new Traffic(city,nav,1,p.w.solids);
  p.traffic = traffic;
  p.contacts = traffic.contacts;
  p.onCrash = (v,car) => hits.push({v,car});
  const c = traffic.cars[0];
  Object.assign(c,{type:'sedan',on:true,e:nav.edges[0],z:-2.8,v:12,s:97,hs:97});
  traffic.plan(.05,0,0,0,cam,[{x:0,y:0,z:0,r:.45,vx:0,vz:0,me:true}]);
  const initial = c.body.speed;
  p.update(.05,controls(),0);
  const after = c.body.speed;
  traffic.finish(cam);
  assert.ok(hits.length===1 && hits[0].v>11 && !hits[0].car);
  assert.ok(c.v<initial && c.v>initial*.9 && p.pos.z>0);
  near(c.v,after,1e-8);
  assert.equal(p.reaction.kind,'launch');
  assert.ok(p.pos.z-c.z>=c.body.hl+p.walker.r-.01);
  assert.equal(p.contacts.people.length,0);
});

test('整面车侧平行撞墙时不凭空旋转，斜撞墙角会带动车身偏转', async () => {
  const { VehicleBody,VehicleContacts } = await load('world/vehiclePhysics');
  const city = flatCity(), contacts = new VehicleContacts();
  addWall(city,1,-100,8,100);
  const a = new VehicleBody().set('sedan',{x:.08,y:0,z:0},0,0,4);
  contacts.step(1/120,city,undefined,a);
  near(a.omega,0,1e-6);
  assert.ok(a.vz===0 && a.vx<=0 && a.x+.93<=1);
  a.set('sedan',{x:0,y:0,z:0},.05,22);
  contacts.step(1/120,city,undefined,a);
  assert.ok(a.omega<0 && a.speed>19 && a.x<0);
});

test('路边车被撞后滑移停稳，旧车位释放、模型和碰撞一致，存档不会把受撞车当成玩家的车', () => {
  for (const current of [false,true]) {
    const {p,solids,parked,counts,add} = testParking(actor());
    const parking = parked.parking;
    if (current) parking.select(solids.streetCarNear({x:10,y:0,z:0},1).car);
    const before = counts(), hits = [];
    p.place(0,-8,0,0);
    p.speed = 18;
    p.onCrash = v => hits.push(v);
    const coast = controls(), stop = controls(0,0,'Space');
    let moved = false;
    for (let i=0;i<120;i++) {
      p.update(1/30,i>8 ? stop : coast,0);
      p.contacts.finish(p.w.city,solids);
      const car = [...parking.parked][0];
      if (!car) continue;
      const { hl,hw } = p.body;
      const front = Math.max(...carVertices(p.body).filter((_,j)=>j%2));
      const rear = Math.min(...carVertices({hl,hw,damage:car.damage}).filter((_,j)=>j%2));
      assert.ok(car.z+rear>=p.pos.z+front-1e-5);
      if (parking.sliding.has(car)) {
        moved = true;
        assert.equal(solids.streetCarNear(car,.4),null);
      }
    }
    assert.ok(moved && hits.length===1 && hits[0]>8 && hits[0]<12);
    assert.equal(parking.sliding.size,0);
    assert.deepEqual(counts(),before);
    const car = [...parking.parked][0];
    assert.ok(car.z>4);
    const snapshot = JSON.parse(JSON.stringify(parking.snapshot()));
    parking.restore(snapshot);
    solids.remove(10); parked.remove(10); add();
    assert.equal(parking.current?.code,current ? 924 : undefined);
    assert.equal(solids.push({x:0,z:0},0,.32),false);
    assert.equal(solids.push({x:0,z:car.z},0,.32),true);
    assert.deepEqual(counts(),before);
    const found = solids.streetCarNear({x:1.4,z:car.z,y:0},1);
    assert.equal(found.car.slot,car.slot);
    parking.select(found.car);
    parking.restore(JSON.parse(JSON.stringify(parking.snapshot())));
    assert.equal(parking.current.slot,car.slot);
    assert.equal(solids.push({x:0,z:car.z},0,.32),false);
  }
});

test('上下长坡能识别同层行人，撞飞后沿实际坡面落地，脚和头不埋进坡里', async () => {
  const { impactPose } = await load('actors/impactPose');
  for (const grade of [-.15,0,.15]) {
    const p = actor(true,.5), gas = controls(0,1), h = actor(false).human;
    const ground = (_x,z) => grade*z;
    p.w.city.ground = p.w.city.heightAt = ground;
    p.speed = 22;
    p.ride.pitch = -Math.atan(grade);
    const w = {x:0,y:46*grade,z:46,vx:0,vz:0,r:.36,scale:h.group.scale.y,yaw:Math.PI/2};
    p.contacts.people.push(w);
    let hits = 0, down = 0;
    p.onPedestrianHit = () => hits++;
    for (let i=0;i<200;i++) {
      p.update(1/20,gas,0);
      assert.equal(p.chassis.braking,false);
      if (!w.reaction) { if (hits) break; continue; }
      near(w.y,ground(w.x,w.z),.01);
      assert.ok(p.speed>15);
      impactPose(h,w,p.w.city,1/20);
      if (!w.reaction.grounded) continue;
      down++;
      for (const bone of ['head','root','handL','handR','footL','footR']) {
        const point = h.boneWorld(bone);
        assert.ok(point.y>=ground(point.x,point.z)-.02);
      }
    }
    assert.equal(hits,1);
    assert.ok(down>10 && !w.reaction);
  }
});

test('行人被夹在墙前时不会穿墙、反复弹起或一直卡在倒地姿态', () => {
  for (const speed of [1.1,4.5,17]) {
    const p = actor(), wall = 4.05, w = {x:0,z:3.15,y:0,vx:0,vz:0,r:.36};
    addWall(p.w.city,-100,wall,100,wall+8);
    p.contacts.people.push(w);
    p.speed = speed;
    let hits = 0;
    p.onPedestrianHit = () => hits++;
    for (let i=0;i<420;i++) {
      p.update(1/60,controls(0,1),0);
      assert.ok(w.z+w.r<=wall+.001);
    }
    assert.equal(hits,1);
    assert.ok(!w.reaction);
  }
});

test('剧情人物也会被撞倒，起身后从落点走回原位，途中不会瞬移', async () => {
  const { Bystander } = await load('actors/bystander');
  const p = actor(), h = actor(false).human;
  p.w.city.wet = () => false;
  h.group.position.set(.45,0,3.1);
  const npc = new Bystander(h);
  p.contacts.people.push(npc.body);
  p.speed = 5;
  let hits = 0, far = 0;
  p.onPedestrianHit = () => hits++;
  for (let i=0;i<600;i++) {
    const pos = h.group.position.clone();
    p.update(1/60,hits ? controls(0,-1) : controls(),0);
    npc.update(1/60,p.w,p.traffic,p);
    if (npc.body.reaction) assert.equal(npc.body.reaction.kind,'fall');
    const next = h.group.position;
    assert.ok(Math.hypot(pos.x-next.x,pos.z-next.z)<.14);
    far = Math.max(far,next.z);
  }
  assert.equal(hits,1);
  assert.ok(far>5 && !npc.body.reaction);
  near(h.group.position.x,.45,.001);
  near(h.group.position.z,3.1,.001);
  assert.equal(npc.body.vz,0);
});

test('乘客倒地、离车太远或在另一层时不能上车，走回后接驾和存档正常', async () => {
  const { Jobs } = await load('game/jobs');
  const p = actor(), world = p.w;
  world.scene = new Group();
  world.city.nearestRoad = () => null;
  const jobs = new Jobs({world,player:p,car:p.ride,setDest(){},save(){},audio:{open(){}},ui:{caption(){}}});
  const o = {from:'车站',to:'小区',ax:0,az:0,bx:50,bz:0,fee:13,km:1,limit:240};
  const order = {kind:'ride',stage:0,o,left:240,total:240,bumps:0,chatT:14};
  jobs.restore(order);
  const w = jobs.active.waiting.body;
  assert.equal(jobs.act().text,'乘客上车');
  w.reaction = {kind:'fall'};
  assert.deepEqual(jobs.snapshot(),order);
  assert.equal(jobs.act(),null);
  w.reaction = undefined;
  w.x = 12;
  assert.equal(jobs.act(),null);
  w.x = 3; w.y = -5;
  assert.equal(jobs.act(),null);
  w.y = 0;
  await jobs.act().run();
  assert.equal(jobs.active.stage,1);
  assert.ok(!jobs.active.rider && !jobs.active.waiting);
  assert.equal(world.scene.children.length,0);
});

test('同一撞击在湿路上滑行更远，离开车身后即使玩家下车也会继续落地和起身', async () => {
  const { VehicleContacts,VehicleBody } = await load('world/vehiclePhysics');
  const city = flatCity();
  function slide(wet) {
    const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,16), contacts = new VehicleContacts();
    const w = {x:0,y:0,z:2.7,r:.36,vx:0,vz:0};
    contacts.people.push(w);
    contacts.step(1/120,city,undefined,a,wet);
    assert.equal(w.reaction.kind,'launch');
    let landing = 0;
    for (let i=0;i<960 && w.reaction;i++) {
      contacts.step(1/120,city,undefined,undefined,wet);
      if (w.reaction?.grounded && !landing) landing = w.z;
    }
    assert.ok(landing>12 && !w.reaction);
    return {landing,z:w.z};
  }
  const dry = slide(0), rain = slide(1);
  near(dry.landing,rain.landing,1e-6);
  assert.ok(rain.z>dry.z+1);
});

test('腾空落在停放的车顶时会由车身托住并滑落，不会瞬间横移到车外', async () => {
  const { VehicleContacts,VehicleBody } = await load('world/vehiclePhysics');
  const { hipClearance } = await load('world/pedestrianPhysics');
  const city = flatCity(), solids = new Solids(city), contacts = new VehicleContacts();
  const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,17);
  const w = {x:.04,y:0,z:2.72,r:.36,vx:0,vz:0};
  solids.park({x:0,y:0,z:15.8},0,2.38,.93,1.48);
  contacts.people.push(w);
  contacts.step(1/120,city,solids,a);
  let firstTilt, lastTilt;
  for (let i=0;i<960 && w.reaction;i++) {
    const { x,z } = w;
    contacts.step(1/120,city,solids);
    assert.ok(Math.hypot(w.x-x,w.z-z)<.16);
    const r = w.reaction;
    if (r?.support) {
      firstTilt ??= r.tilt;
      lastTilt = r.tilt;
      assert.ok(r.hip-hipClearance(r,1)>1.45);
    }
  }
  assert.ok(firstTilt-lastTilt>.15 && w.z>19 && !w.reaction);
});

test('倒地后被另一辆车轻碰会换方向滑动，身体不瞬间弹回站姿', async () => {
  const { VehicleContacts,VehicleBody } = await load('world/vehiclePhysics');
  const city = flatCity(), contacts = new VehicleContacts();
  const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,5.5);
  const w = {x:0,y:0,z:2.72,r:.36,vx:0,vz:0};
  contacts.people.push(w);
  contacts.step(1/120,city,undefined,a);
  for (let i=0;i<480 && w.reaction?.rest<.16;i++) contacts.step(1/120,city);
  const { hip,heading } = w.reaction;
  assert.ok(hip<.25 && w.reaction.grounded);
  const b = new VehicleBody().set('sedan',{x:w.x,y:0,z:w.z+3.22},Math.PI,2.7);
  contacts.step(1/120,city,undefined,b);
  contacts.step(1/120,city);
  assert.ok(b.pedestrianHit>2 && w.vz<-2);
  near(w.reaction.hip,hip,.02);
  near(w.reaction.heading,heading,.02);
  for (let i=0;i<480 && w.reaction;i++) contacts.step(1/120,city);
  assert.equal(w.reaction,undefined);
});

test('被撞离原步道后按落点所在的一侧重新接路，正反方向都不横穿车道', async () => {
  const city = flatCity(), solids = new Solids(city);
  const old = {id:0,kind:16,w:3,p:[-40,0,40,0],n:[0,0,1,1]};
  const road = {id:1,kind:4,w:8,p:[-40,20,0,20,40,20],n:[0,2,1,3,2,4]};
  Object.assign(city,{roads:[old,road],nodeCount:5,roadsIn:()=>[0,1],surface:()=>Surf.Walk,
    nearestRoad:()=>({r:road,i:1,t:.25,x:10,z:20,ux:1,uz:0})});
  const { crowd,nav,tick } = await streetCrowd(city,solids);
  for (const dir of [1,-1]) for (const side of [1,-1]) {
    const p = crowd.list[0], z = 20+side*6.3;
    Object.assign(p,{on:true,e:nav.edges[0],t:50,x:10,z:0,dir,lat:0,pace:1.4,v:0,yaw:dir*Math.PI/2});
    p.body = {x:10,y:0,z,r:.36,vx:0,vz:0,moved:true,walker:true,yaw:p.yaw};
    for (let j=0;j<60;j++) tick(0,20);
    assert.equal(p.e.r,road);
    assert.ok((p.x-10)*dir>1);
    near(p.z,z,.05);
  }
});

test('主角与路人受到同一撞击时速度、倾倒、腾空和起身逐步一致，20–144 Hz 都能恢复控制', async () => {
  const { VehicleContacts, VehicleBody } = await load('world/vehiclePhysics');
  const { CAR_SIZE } = await load('world/vehicleSize');
  const { walkerAt } = await load('world/pedestrianPhysics');
  for (const [type,v,yaw,side,fps,grade,kind] of [
    ['sedan',2,0,0,60,0,'stumble'], ['van',-5.8,1.75,-.5,144,.08,'fall'],
    ['suv',6,-.8,.55,30,-.11,'fall'], ['sedan',17,2.2,-.44,20,-.04,'launch'],
    ['bus',13,-2.4,.62,60,0,'launch'],
  ]) {
    const p = actor(false,.7), city = p.w.city, ref = new VehicleContacts();
    const ux = Math.sin(yaw), uz = Math.cos(yaw), f = -(CAR_SIZE[type][0]+.43)*Math.sign(v);
    city.ground = city.heightAt = (x,z) => (x*ux+z*uz)*grade;
    p.place(0,0,yaw+.84);
    const w = walkerAt(p.pos,p.yaw,p.human.group.scale.y);
    const car = () => new VehicleBody().set(type,{x:f*ux-side*uz,y:f*grade,z:f*uz+side*ux},yaw,v);
    const a = car(), b = car();
    ref.cars.push(b);
    ref.people.push(w);
    p.contacts.cars.push(a);
    let hits = 0, lands = 0, steps = 0, high = 0, low = Infinity, gettingUp = false;
    p.onCrash = (speed,driving) => { hits++; assert.ok(!driving && speed>1); };
    p.onLand = () => lands++;
    p.onStep = () => steps++;
    const dt = 1/fps, n = Math.ceil(dt*120);
    for (let i=0;i<10*fps;i++) {
      p.update(dt,controls(),0);
      for (let j=0;j<n;j++) ref.step(dt/n,city,undefined,undefined,.7);
      near(p.pos.x,w.x,1e-7);
      near(p.pos.z,w.z,1e-7);
      near(p.pos.y,w.y,1e-7);
      near(a.speed,b.speed,1e-7);
      assert.equal(p.reaction?.kind,w.reaction?.kind);
      if (!p.reaction) { if (hits) break; continue; }
      assert.equal(p.reaction.kind,kind);
      near(p.reaction.hip,w.reaction.hip,1e-7);
      near(p.reaction.tilt,w.reaction.tilt,1e-7);
      near(p.reaction.heading,w.reaction.heading,1e-7);
      near(p.groundSpeed,Math.hypot(w.vx,w.vz),1e-7);
      const hip = p.human.boneWorld('root').y-p.pos.y;
      high = Math.max(hip,high);
      low = Math.min(hip,low);
      gettingUp ||= p.reaction.rise>0;
    }
    assert.equal(hits,1);
    assert.equal(steps,0);
    assert.equal(lands,kind==='stumble'?0:1);
    assert.equal(gettingUp,kind!=='stumble');
    assert.equal(high>1.25,kind==='launch');
    assert.equal(low<.45,kind!=='stumble');
    assert.ok(p.grounded && !p.reaction && !p.human.air && !p.vy);
    const from = p.pos.clone();
    p.contacts.cars.length = 0;
    for (let i=0;i<fps;i++) p.update(dt,controls(0,1),p.yaw);
    assert.ok(p.pos.distanceTo(from)>2 && steps>0);
  }
});

test('主角受撞期间不叠加跑跳和脚步，落地只响一次，起身后能重新跳跃', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const p = actor(false), a = new VehicleBody().set('sedan',{x:0,y:0,z:-2.78},0,14);
  p.contacts.cars.push(a);
  let steps = 0, land = 0, hits = 0;
  p.onStep = () => steps++;
  p.onLand = () => land++;
  p.onCrash = () => hits++;
  p.human.hold = 1;
  p.update(1/120,controls(),0);
  assert.equal(p.reaction.kind,'launch');
  assert.equal(p.human.hold,0);
  p.contacts.cars.length = 0;
  for (let i=0;i<960 && p.reaction;i++) {
    p.update(1/120,controls(1,-1,'ShiftLeft','Space'),.7);
    assert.equal(p.speed,0);
    assert.equal(p.human.air,0);
    assert.equal(p.stamina,1);
  }
  assert.ok(!p.reaction && p.grounded);
  assert.deepEqual([hits,steps,land],[1,0,1]);
  p.update(.05,controls(),0);
  assert.ok(p.grounded && !p.vy);
  p.update(.05,controls(0,0,'Space'),0);
  assert.ok(!p.grounded && p.vy>0);
});

test('主角跳起时受撞保留空中的高度和竖直速度，换位置后清除撞击状态', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  for (const tick of [21,55]) {
    const p = actor(false);
    p.update(1/120,controls(0,0,'Space'),0);
    for (let i=1;i<tick;i++) p.update(1/120,controls(),0);
    const height = p.pos.y, vy = p.vy;
    assert.ok(!p.grounded && height>.5);
    const a = new VehicleBody().set('sedan',{x:0,y:0,z:-2.75},0,6);
    p.contacts.cars.push(a);
    p.update(1/120,controls(),0);
    assert.equal(p.reaction.kind,'fall');
    near(p.reaction.hip-.93*p.human.group.scale.y,height,.03);
    near(p.human.group.position.y,height,.03);
    near(p.vy,vy-13.5/120,1e-6);
    p.place(20,-10,1.5);
    p.update(1/60,controls(),0);
    assert.ok(!p.reaction && p.grounded && !p.vy && !p.human.air);
    near(p.human.group.position.distanceTo(p.pos),0,1e-6);
    assert.ok(p.human.boneWorld('head').y>1.4);
    near(p.groundSpeed,0,1e-6);
  }
});

test('主角贴着停稳的车、车侧平行走或从高架桥上通过都不会触发受撞', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  for (const [x,z,v,y] of [[0,3.4,0,0],[1.289,0,11,0],[0,-3,14,5]]) {
    const p = actor(false), c = new VehicleBody().set('sedan',{x,y:0,z},0,v);
    p.contacts.cars.push(c);
    p.w.city.heightAt = () => y;
    p.place(0,0,0,y);
    p.onCrash = () => assert.fail('误触发撞击');
    const input = controls(0,1,'ShiftLeft');
    for (let i=0;i<60;i++) {
      p.update(1/60,input,0);
      assert.equal(p.reaction,undefined);
      near(p.pos.y,y,1e-6);
      near(c.speed,v,1e-6);
    }
    if (!v) near(p.pos.z,z-c.hl-p.walker.r,.01);
    else assert.ok(p.pos.z>5);
  }
});

test('主角被撞后不能滑出可行走边界或落水，站起来仍能离开', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  for (const boundary of ['map','water','deck']) {
    const p = actor(false), city = p.w.city, z = boundary==='map' ? city.bounds[3]-31 : 0;
    if (boundary==='water') {
      city.wet = (x,z) => z>1;
      city.surface = (x,z) => city.wet(x,z) ? Surf.Sea : Surf.Road;
    }
    if (boundary==='deck') city.heightAt = (x,z) => z>1 ? -6 : 0;
    p.place(0,z,0);
    p.contacts.cars.push(new VehicleBody().set('sedan',{x:0,y:0,z:z-2.8},0,18));
    p.update(1/120,controls(),0);
    assert.equal(p.reaction.kind,'launch');
    p.contacts.cars.length = 0;
    for (let i=0;i<480 && p.reaction;i++) {
      p.update(1/60,controls(),0);
      assert.ok(p.pos.z<=z+1);
      assert.equal(p.pos.y,0);
    }
    assert.ok(!p.reaction && p.grounded);
    p.yaw = Math.PI;
    for (let i=0;i<60;i++) p.update(1/60,controls(0,1),Math.PI);
    assert.ok(p.pos.z<z-1);
  }
});

test('主角被公交从身后撞飞时镜头避开车身，暂停可用，上车和拍照不会打断动作', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { FollowCam } = await load('actors/player'), { Game } = await load('game/game');
  const p = actor(false), camera = new PerspectiveCamera(58,16/9,.05,300), cam = new FollowCam(camera);
  const input = Object.assign(controls(0,0,'KeyE','KeyF','KeyP','Escape'),{sensitivity:1,dx:0,dy:0,wheel:0});
  let paused = 0;
  const g = Object.assign(Object.create(Game.prototype),{
    player:p, input, act:{run:()=>assert.fail('执行了过期的互动')}, actT:10,
    screens:{pause:()=>paused++}, ui:{prompt:act=>assert.equal(act,null)},
  });
  p.contacts.cars.push(new VehicleBody().set('bus',{x:0,y:0,z:-5.7},0,13));
  for (let i=0;i<60;i++) {
    p.update(1/60,input,cam.yaw);
    cam.update(1/60,input,p);
    camera.updateMatrixWorld();
    const screen = p.human.boneWorld('root').project(camera);
    assert.ok(p.human.group.visible && Math.abs(screen.x)<.9 && Math.abs(screen.y)<.9 && screen.z<1);
    assert.equal(p.reaction.kind,'launch');
  }
  assert.ok(Math.abs(cam.yaw)>1);
  g.keys(1/60);
  assert.equal(paused,1);
  assert.equal(g.act,null);
  assert.equal(g.vehicleAction(),null);
  assert.equal(g.look(),null);
  assert.ok(!p.ride && p.reaction);
});

test('主角倒地时背包、四肢贴合坡面，侧摔和仰卧起身都不埋进地面', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics'), { DEFAULT_LOOK } = await load('game/start');
  const p = actor(false), v = new Vector3();
  p.setLook({...DEFAULT_LOOK,bag:0x222326});
  const mesh = p.human.mesh;
  for (const [yaw,slope] of [[Math.PI,.08],[0,-.1],[Math.PI/2,.07]]) {
    const ground = (x,z) => slope*z+.02*x;
    p.w.city.heightAt = ground;
    p.place(0,0,yaw);
    p.contacts.cars.push(new VehicleBody().set('sedan',{x:0,y:ground(0,-2.75),z:-2.75},0,6));
    for (let i=0;i<=135;i++) {
      p.update(1/60,controls(),0);
      p.contacts.cars.length = 0;
      if (![55,80,115,135].includes(i)) continue;
      p.human.group.updateMatrixWorld(true);
      let gap = Infinity;
      for (let j=0;j<mesh.geometry.attributes.position.count;j++) {
        mesh.getVertexPosition(j,v).applyMatrix4(mesh.matrixWorld);
        gap = Math.min(gap,v.y-ground(v.x,v.z));
      }
      assert.ok(gap>-.015 && gap<.04,`朝向 ${yaw} 第 ${i} 帧离地 ${gap}`);
    }
  }
});

test('主角朝来车跑和顺车流跑使用相对速度，侧向受力会改变落点', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  for (const [yaw,v,kind] of [[0,8,'stumble'],[Math.PI,8,'launch'],[Math.PI/2,6,'fall']]) {
    const p = actor(false), input = controls(0,1,'ShiftLeft');
    p.place(0,0,yaw);
    for (let i=0;i<60;i++) p.update(1/60,input,yaw);
    const a = new VehicleBody().set('sedan',{x:p.pos.x,y:0,z:p.pos.z-2.745},0,v);
    p.contacts.cars.push(a);
    p.update(1/120,input,yaw);
    assert.equal(p.reaction.kind,kind);
    if (yaw===Math.PI/2) assert.ok(p.walker.vx>3 && p.walker.vz>5);
    else near(p.reaction.strength,v-6.6*Math.cos(yaw),.35);
  }
});

test('主角倒地后再被轻推能改变滑动方向，不重播落地声', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const p = actor(false), input = controls();
  let lands = 0, hits = 0;
  p.onLand = () => lands++;
  p.onCrash = () => hits++;
  const strike = (z,yaw,v) => {
    p.contacts.cars.push(new VehicleBody().set('sedan',{x:p.pos.x,y:0,z:p.pos.z+z},yaw,v));
    p.update(1/120,input,0);
    p.contacts.cars.length = 0;
  };
  strike(-2.75,0,5.5);
  for (let i=0;i<480 && p.reaction.rest<.16;i++) p.update(1/120,input,0);
  assert.ok(p.reaction.grounded);
  strike(3.2,Math.PI,2.7);
  assert.ok(p.reaction.hip<.3 && p.walker.vz<-2);
  for (let i=0;i<480 && p.reaction;i++) p.update(1/120,input,0);
  assert.ok(p.grounded && !p.reaction);
  assert.deepEqual([hits,lands],[2,1]);
});

test('骑车被撞时轻碰稳住车把、重撞人车分离，侧倒的单车和电动车停稳后还能骑走', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics'), { Game } = await load('game/game');
  for (const type of ['bike','scooter']) for (const [v,kind] of [[1.5,'stumble'],[5,'fall'],[14,'launch']]) {
    const p = actor(false), ride = new Ride(type,'scooter',0xffcc22);
    const g = Object.assign(Object.create(Game.prototype),{
      player:p, world:p.w, bikes:[], scooter:type==='scooter'?ride:null,
      audio:{motor(){},click(){}}, cam:{}, umb(){}, jobs:{},
    });
    let drops = 0, lands = 0, hits = 0;
    p.onUnseated = r => { drops++; assert.equal(r,ride); g.releaseRide(r); };
    p.onCrash = () => hits++;
    p.onLand = () => lands++;
    ride.yaw = Math.PI/2;
    p.mount(ride);
    const a = new VehicleBody().set('sedan',{x:0,y:0,z:-2.81},0,v);
    p.contacts.cars.push(a);
    p.update(1/60,controls(),0);
    assert.equal(p.reaction.kind,kind);
    assert.ok(!p.canDismount && a.speed>v*.65);
    const light = kind==='stumble';
    assert.equal(p.ride===ride,light);
    assert.equal(p.slidingRide===ride,!light);
    let tilt = 0;
    for (let i=0;i<540 && (p.reaction||p.slidingRide);i++) {
      p.update(1/60,controls(),0);
      tilt = Math.max(tilt,Math.abs(ride.group.rotation.z));
      assert.equal(p.contacts.cars.length,1);
    }
    assert.ok(!p.reaction && !p.slidingRide && p.grounded);
    assert.deepEqual([hits,drops,lands],light ? [1,0,0] : [1,1,1]);
    if (light) {
      assert.ok(tilt>.06 && tilt<.4 && p.ride===ride);
    } else {
      assert.ok(Math.abs(ride.tip)>1 && p.pos.distanceTo(ride.pos)>1.2);
      assert.ok(Math.abs(ride.pos.x)>1.2 && a.speed>v*.55);
      assert.ok(p.w.solids.push(ride.pos.clone(),0,.25));
      assert.equal(g.bikes.length,type==='bike'?1:0);
      p.place(ride.pos.x,ride.pos.z+1.2,ride.yaw);
      const act = g.vehicleAction(false);
      assert.match(act.text,/骑上/);
      act.run();
      assert.ok(p.ride===ride && !ride.tip && !g.bikes.length);
      assert.ok(!p.w.solids.push(ride.pos.clone(),0,.25));
    }
    const start = p.pos.clone();
    for (let i=0;i<40;i++) p.update(1/60,controls(0,1),p.yaw);
    assert.ok(p.pos.distanceTo(start)>.6);
    ride.dispose();
  }
});

function mounted(kind, speed, yaw=0, wet=0) {
  const p = actor(false, wet), ride = new Ride(kind,'scooter',0xffcc22);
  ride.yaw = yaw;
  p.mount(ride);
  p.speed = speed;
  return p;
}

test('骑车前轮撞人，双方按相对速度失衡或倒地，偏心撞击把人和车推往相反两侧', () => {
  for (const kind of ['bike','scooter']) for (const sign of [-1,1]) {
    const yaw=.85, ux=Math.sin(yaw), uz=Math.cos(yaw);
    for (const [speed,expected] of [[2,'stumble'],[6,'fall'],[9.4,'launch']]) {
      const p=mounted(kind,speed,yaw), bike=p.ride;
      const person={x:ux*1.26+uz*.21*sign,y:0,z:uz*1.26-ux*.21*sign,r:.36,vx:0,vz:0};
      p.contacts.people.push(person);
      let crashes=0, drops=0;
      p.onCrash=()=>crashes++;
      p.onUnseated=()=>drops++;
      for (let i=0;i<18 && !p.reaction;i++) p.update(1/120,controls(),yaw);
      const label=kind+' '+speed;
      assert.ok(person.reaction && p.reaction,label);
      assert.equal(p.reaction.kind,expected,label);
      assert.equal(person.reaction.kind,expected,label);
      assert.ok(p.pos.length()<.4 && person.vx*ux+person.vz*uz>0,label);
      assert.ok((person.vx*uz-person.vz*ux)*sign>0,label);
      assert.ok((p.walker.vx*uz-p.walker.vz*ux)*sign<0,label);
      assert.equal(!!p.ride,expected==='stumble');
      for (let i=0;i<480 && (p.reaction||p.slidingRide||person.reaction);i++) p.update(1/60,controls(),yaw);
      assert.ok(!p.reaction&&!p.slidingRide&&!person.reaction,label);
      assert.deepEqual([crashes,drops],[1,expected==='stumble'?0:1],label);
      bike.dispose();
    }
  }
});

test('两轮车慢速挪车、同向擦过、上下层错开均不会撞飞行人', () => {
  for (const kind of ['bike','scooter']) for(const [x,y,speed,vz] of [[0,0,.24,0],[0,0,6,6],[.84,0,9,0],[0,5,9,0]]) {
    const p=mounted(kind,speed),bike=p.ride;
    const w={x,y,z:1.21,r:.36,vx:0,vz};
    p.contacts.people.push(w);
    p.update(1/60,controls(),0);
    assert.ok(!w.reaction&&!p.reaction&&p.ride===bike);
    bike.dispose();
  }
});

test('高速侧撞后人和两轮车均离地，各自旋转落地，车架滑停并可扶起', async () => {
  const {VehicleBody}=await load('world/vehiclePhysics');
  for(const kind of ['bike','scooter']) for(const fps of [20,60,144]) {
    const p=mounted(kind,5,Math.PI/2),bike=p.ride;
    const car=new VehicleBody().set('sedan',{x:.04,y:0,z:-3.18},0,19);
    p.contacts.cars.push(car);
    let high=0,person=0,split=0,crashes=0;
    p.onCrash=()=>crashes++;
    for(let i=0;i<9*fps;i++) {
      p.update(1/fps,controls(),0);
      if(p.reaction) {
        high=Math.max(high,bike.group.position.y);
        person=Math.max(person,p.reaction.hip);
        if(bike.group.position.y>.72 && p.reaction.hip>1.2) split=Math.max(split,p.pos.distanceTo(bike.pos));
      }
      if (crashes&&!p.reaction&&!p.slidingRide) break;
    }
    assert.ok(person>1.9 && high>.8 && split>1,kind+' '+fps+' '+[person,high,split]);
    assert.ok(!p.ride&&!p.reaction&&!p.slidingRide&&Math.abs(bike.tip)>1);
    assert.ok(bike.group.position.y<.5 && p.pos.distanceTo(bike.pos)>1.2);
    assert.equal(crashes,1);
    p.mount(bike);
    assert.ok(!bike.tip && !bike.group.position.y);
    bike.dispose();
  }
});

test('汽车撞到车流里的电动车，骑手只有一个，独立落地后走回落点再骑走', async () => {
  const { Traffic }=await load('world/traffic'), { Nav }=await load('world/nav');
  for (const [yaw,speed,hz] of [[0,22,60],[Math.PI,20,30],[Math.PI/2,20,120]]) {
    const p = actor(), city=p.w.city;
    const r = {id:0,kind:6,w:8,len:400,p:[0,-200,0,200],n:[0,0,1,1],lanes:2,oneway:true};
    Object.assign(city,{roads:[r],nodeCount:2,roadsIn:()=>[0]});
    const nav = new Nav(city), cam = new PerspectiveCamera();
    const traffic = new Traffic(city,nav,1,p.w.solids);
    p.traffic=traffic; p.contacts=traffic.contacts;traffic.setMax(1);traffic.density=0;
    const c=traffic.cars[0];
    const {crowd}=await streetCrowd(city,p.w.solids);
    crowd.setMax(0,0);
    const dt=1/hz;
    p.speed=speed;
    Object.assign(c,{type:'scooter',on:true,e:nav.edges[0],z:4,yaw,v:4,s:204,hs:204});
    let peak=0, lift=0, split=0, down=false, walking=false, mounted=false, hitSound=0;
    p.onPedestrianHit=()=>hitSound++;
    const last=new Vector3();
    for(let i=0;i<20*hz;i++) {
      traffic.plan(dt,0,p.pos.x,p.pos.z,cam,[]);
      p.update(dt,i<.48*hz?controls():controls(0,0,'Space'),0);
      traffic.finish(cam);
      crowd.update(dt,p.pos.x,0,p.pos.z,cam,traffic,{r:.4,v:p.speed,body:p.body});
      const rider=c.rider;
      if (c.fallen) {
        assert.ok(crowd.riderRigs[0].group.visible);
        assert.ok(crowd.mesh.body.every(m=>m.count===0));
        peak=Math.max(peak,rider.reaction?.hip??0);
        lift=Math.max(lift,c.fallen.lift);
        split=Math.max(split,Math.hypot(c.x-rider.x,c.z-rider.z));
        down ||= !!rider.reaction?.grounded;
        walking ||= !rider.reaction && Math.hypot(rider.vx,rider.vz)>1;
        last.set(rider.x,rider.y,rider.z);
      } else if (down) {
        assert.ok(!crowd.riderRigs[0].group.visible);
        assert.ok(Math.hypot(last.x-c.x,last.z-c.z)<1.5);
        mounted=true;
        break;
      }
    }
    assert.equal(hitSound,1);
    assert.ok(peak>1.4 && lift>.12 && split>2 && walking && mounted,[yaw,peak,lift,split,walking,mounted].join(' '));
  }
});

test('车损取决于法向冲击和受撞位置，追尾损伤双方，贴墙平移及反复顶住不累积', async () => {
  const {VehicleBody,collide}=await load('world/vehiclePhysics');
  const {Contact,boxContact}=await load('world/collision');
  const body=(z,v,x=0)=>new VehicleBody().set('sedan',{x,y:0,z},0,v);
  const crash=(v,x=0)=>{
    const a=body(0,v), b=body(4.75,0,x), q=new Contact();
    assert.ok(boxContact(a,b,q));
    collide(a,q,b);
    return [a,b];
  };
  const [a,b]=crash(18,.72);
  assert.ok(a.damage.depth[0]>.55 && b.damage.depth[1]>.55);
  assert.ok(a.damage.at[0]>0 && b.damage.at[1]<0);
  assert.ok(!a.damage.depth[1] && !b.damage.depth[0]);
  assert.ok(crash(6)[0].damage.depth[0]<a.damage.depth[0]);
  assert.equal(crash(.9)[0].damage,undefined);
  const c=body(0,35);
  const side={x:.93,z:0,nx:-1,nz:0,depth:.01};
  collide(c,side);
  assert.equal(c.damage,undefined);
  c.vx=9;
  collide(c,side);
  assert.ok(c.damage.depth[2]>.4 && c.damage.depth[0]===0);
  const saved=c.damage;
  for(let n=0;n<250;n++) {c.vx=.05;collide(c,{...side,x:c.x+.93,depth:.0001})}
  assert.equal(c.damage,saved);
  c.vx=-9;
  collide(c,{...side,x:c.x-.93,nx:1});
  assert.ok(c.damage.depth[3]>.4 && c.damage.depth[2]>.4);
});

test('驾驶重撞后车壳单独变形，车头受损降低牵引力，停稳修好后动力和网格恢复', async () => {
  const {Game}=await load('game/game');
  const {drivePower}=await load('world/damage');
  for(const type of ['sedan','suv','van']){
    const p=actor(false), ride=new Ride('car',type,0xff1122), other=new Ride('car',type,0xff1122);
    Object.assign(p.w.city,{raster:new Map(),tileOf:()=>0});
    const original=other.mesh.body.children[0].geometry;
    assert.equal(ride.mesh.body.children[0].geometry,original);
    p.mount(ride);
    const remove=p.w.solids.park({x:0,y:0,z:4},Math.PI/2,8,.2,2);
    p.speed=20;
    for(let i=0;i<20 && !ride.damage;i++)p.update(1/60,controls(),0);
    remove();
    assert.ok(ride.damage.depth[0]>.9 && drivePower(ride.damage)<.7);
    assert.notEqual(ride.mesh.body.children[0].geometry,original);
    assert.equal(other.mesh.body.children[0].geometry,original);
    assert.equal(other.mesh.panels.depth.x,0);
    assert.ok(ride.mesh.panels.depth.x>.9);
    const accelerate=()=>{p.place(0,0,0,0);for(let i=0;i<60;i++)p.update(1/60,controls(0,1),0);return p.speed};
    const reduced=accelerate();
    let saved=0;
    const repair=()=>Game.prototype.keys.call({player:p,input:controls(0,0,'KeyR'),save:()=>saved++,ui:{toast(){}},audio:{click(){}}},1/60);
    repair();
    assert.ok(ride.damage && !saved);
    p.place(0,0,0,0);
    repair();
    assert.ok(!ride.damage&&!p.body.damage&&saved===1);
    assert.equal(ride.mesh.body.children[0].geometry,original);
    assert.equal(ride.mesh.panels.depth.x,0);
    assert.ok(accelerate()>reduced*1.4);
    ride.dispose();other.dispose();
  }
});

test('撞移的路边车、租车与玩家停放的汽车保留各自车损，换车和读档不串车', async t => {
  const {Game}=await load('game/game'), {Jobs}=await load('game/jobs');
  const {newSave,load:restore}=await load('game/state');
  const {FollowCam}=await load('actors/player');
  const desc=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let value;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>value,setItem:(_,s)=>{value=s}}});
  t.after(()=>{if(desc)Object.defineProperty(globalThis,'localStorage',desc);else delete globalThis.localStorage});
  const {p,solids,parked,counts}=testParking();
  const g=Object.assign(Object.create(Game.prototype),{
    player:p,world:p.w,bikes:[],npcs:[],ui:{showHud(){},toast(){},prompt(){}},cam:new FollowCam(new PerspectiveCamera()),drawRare:async()=>{},
    audio:{click(){},carDoor(){},motor(){}},check(){},setDest(){},questTarget(){},
    goTo:async(x,z,yaw,y)=>{p.place(x,z,yaw,y);return true},
  });
  g.jobs=new Jobs(g);
  const s=newSave('司机',randomLook(makeRng(75)));
  Object.assign(s,{x:0,z:-6,car:{at:{x:0,z:-6,y:0,yaw:0},until:2,color:0x7ea6c4},riding:'car'});
  await g.begin(s,false);
  p.speed=19;
  for(let i=0;i<170;i++){
    p.update(1/60,controls(0,0,'Space'),0);
    p.contacts.finish(p.w.city,solids);
  }
  assert.ok(p.ride.damage.depth[0]>.5);
  const street=[...solids.parking.parked][0];
  assert.ok(street.damage.depth[1]>.5);
  assert.deepEqual(counts(),[3,3]);
  const near=parked.group.children.find(m=>m.count&&m.geometry.attributes.registration&&m.instanceMatrix.array[12]===0);
  assert.ok(near.geometry.attributes.crush.getY(0)>.5);
  g.save();
  await g.begin(restore(),false);
  assert.equal(p.ride,g.car);
  assert.ok(g.car.mesh.panels.depth.x>.5);
  assert.ok(g.player.canDismount);
  g.leaveRide();
  p.place(street.x+1.5,street.z,0,0);
  g.vehicleAction().run();
  assert.equal(p.ride,g.streetCar);
  assert.ok(p.ride.mesh.panels.depth.y>.5 && p.ride.mesh.panels.depth.x===0);
  g.car.yaw=Math.PI; g.car.park(p.w);
  p.yaw=Math.PI; p.speed=15;
  for(let i=0;i<100 && !g.car.damage.depth[1];i++) p.update(1/60,controls(),Math.PI);
  assert.ok(g.car.damage.depth[1]>0);
  g.save();
  const saved=restore();
  assert.ok(saved.street.at(-1).damage.depth[0]>0 && saved.car.at.damage.depth[1]>0);
  saved.car.at.damage.at=[42];
  saved.street[0].damage.depth[0]=12;
  value=JSON.stringify(saved);
  const fixed=restore();
  assert.ok(!fixed.car.at.damage && !fixed.street[0].damage && fixed.street[0].slot===street.slot);
});

test('骑手脱座时人、车架和行人的水平总动量守恒，轻车架受到更大的速度变化', async () => {
  const {VehicleBody,VehicleContacts}=await load('world/vehiclePhysics');
  const {mountRider}=await load('world/riderPhysics');
  const {FallenBike}=await load('actors/fallenBike');
  const city=flatCity();
  for (const bike of [true,false]) for (const side of [-1,1]) {
    const body=new VehicleBody().set('scooter',{x:0,y:0,z:0},.57,9.4);
    const rider={x:0,y:0,z:0,vx:0,vz:0,r:.36,scale:.95};
    mountRider(body,rider,bike);
    const z=body.hl+.35, x=side*.2;
    const person={x:z*body.ux+x*body.uz,y:0,z:z*body.uz-x*body.ux,r:.36,vx:.17,vz:-.1};
    const frameMass=bike?18:89, riderMass=68*rider.scale**2;
    const before=k=>body[k]*(riderMass+frameMass)+68*person[k];
    const px=before('vx'), pz=before('vz');
    const contacts=new VehicleContacts();
    contacts.people.push(person);
    contacts.step(1/120,city,undefined,body);
    assert.equal(rider.reaction.kind,'launch');
    const frame=new FallenBike(body,bike);
    const after=k=>frameMass*frame[k]+riderMass*rider[k]+68*person[k];
    near(after('vx'),px,1e-7);
    near(after('vz'),pz,1e-7);
    const delta=v=>Math.hypot(v.vx-body.vx,v.vz-body.vz);
    assert.equal(delta(frame)>delta(rider),bike);
    assert.ok(Math.hypot(frame.vx-rider.vx,frame.vz-rider.vz)>2);
  }
});

test('高速擦过车把时只失衡，左右擦碰引起相反的偏航，骑手能恢复控制', () => {
  for (const kind of ['scooter','bike']) for(const sign of [-1,1]) {
    const p=mounted(kind,9.45), ride=p.ride;
    const w={x:.77*sign,y:0,z:1.27,r:.36,vx:0,vz:0};
    p.contacts.people.push(w);
    for(let i=0;i<12&&!p.reaction;i++) p.update(1/120,controls(0,1),0);
    assert.equal(p.reaction.kind,'stumble');
    assert.equal(w.reaction.kind,'stumble');
    assert.ok(p.body.omega*sign<0 && w.vx*sign>0);
    assert.ok(p.speed>8 && p.ride===ride);
    for(let i=0;i<120;i++) p.update(1/60,controls(0,1),0);
    assert.ok(p.ride===ride && !p.reaction && !w.reaction);
    ride.dispose();
  }
});

test('撞坏一角只影响该侧灯光，修复后近光、制动和倒车照明恢复', async () => {
  const {roadLights,aimLights}=await load('world/roadLights');
  for (const type of ['sedan','suv','van']) for (let corner=0;corner<4;corner++) {
    const ride={type,pos:new Vector3(),yaw:.6,pitch:.12,bank:.05,mesh:{braking:true}};
    const p={driving:true,speed:-2,ride};
    const end=corner<2?0:1;
    ride.damage={depth:[0,0,0,0],at:[0,0,0,0]};
    ride.damage.depth[end]=.91;
    ride.damage.at[end]=corner%2?-.78:.78;
    aimLights(p,1,0);
    const expected=[1,1,1,1];
    expected[corner]=0;
    assert.deepEqual(roadLights.uLamps.value.toArray(),expected);
    assert.ok(roadLights.uBeam.value.y>.7 && roadLights.uBeam.value.z===1);
    ride.damage=undefined;
    aimLights(p,1,0);
    assert.deepEqual(roadLights.uLamps.value.toArray(),[1,1,1,1]);
  }
  aimLights(null);
  assert.equal(roadLights.uCar.value.w,0);
});

test('中速正撞后骑手向前摔时被行人的腿挡住，起身时不重叠', () => {
  for (const hz of [20,60,144]) {
    const p=mounted('bike',4.1), bike=p.ride;
    const w={x:0,y:0,z:1.262,r:.36,vx:0,vz:0};
    p.contacts.people.push(w);
    let gap=Infinity, fall=false;
    for(let i=0;i<hz*5;i++) {
      p.update(1/hz,controls(),0);
      const r=p.reaction;
      if (!r) continue;
      fall ||= r.kind==='fall' && w.reaction?.kind==='stumble';
      if (!r.grounded) continue;
      const span=.68*p.walker.scale*Math.sin(r.tilt);
      const dx=p.pos.x-w.x+Math.sin(r.heading)*span, dz=p.pos.z-w.z+Math.cos(r.heading)*span;
      gap=Math.min(gap,Math.hypot(dx,dz));
    }
    assert.ok(fall && Number.isFinite(gap) && gap>.53,[hz,fall,gap].join(' '));
    assert.ok(!p.reaction&&!p.slidingRide&&!w.reaction);
    bike.dispose();
  }
});

test('高速抛出的两轮车受桥底净空约束，雨天落地滑得更远', async () => {
  const {VehicleBody}=await load('world/vehiclePhysics');
  for(const kind of ['scooter','bike']) {
    const slide=(roof,wet)=>{
      const p=mounted(kind,5,Math.PI/2,wet),bike=p.ride;
      p.w.city.ceilingAt=()=>roof;
      p.contacts.cars.push(new VehicleBody().set('sedan',{x:0,y:0,z:-3.21},0,28));
      let peak=0;
      for(let i=0;i<540;i++) {
        p.update(1/60,controls(),0);
        peak=Math.max(peak,bike.lift);
        if (!p.reaction&&!p.slidingRide&&i>20) break;
      }
      assert.ok(!p.ride && !p.reaction && !p.slidingRide && !bike.lift);
      bike.dispose();
      return {peak,distance:bike.pos.length()};
    };
    const dry=slide(Infinity,0), wet=slide(Infinity,1), low=slide(2,0);
    assert.ok(low.peak>.3 && low.peak<=.85 && dry.peak>1.25);
    assert.ok(wet.distance>dry.distance+2);
  }
});

test('事故车挡在骑手和倒地的电动车之间，骑手能绕到车后扶起电动车', async () => {
  const {Traffic}=await load('world/traffic'),{Nav}=await load('world/nav');
  const {VehicleBody}=await load('world/vehiclePhysics');
  const {walkerAt}=await load('world/pedestrianPhysics');
  const p=actor(),city=p.w.city,cam=new PerspectiveCamera();
  const road={id:0,kind:6,w:8,len:400,p:[0,-200,0,200],n:[0,0,1,1],lanes:2,oneway:true};
  Object.assign(city,{roads:[road],nodeCount:2,roadsIn:()=>[0]});
  const nav=new Nav(city), traffic=new Traffic(city,nav,1,p.w.solids);
  p.traffic=traffic; p.contacts=traffic.contacts;
  traffic.setMax(1); traffic.density=0;
  const c=traffic.cars[0], rider=walkerAt({x:0,y:0,z:-5},0,1);
  Object.assign(c,{type:'scooter',on:true,e:nav.edges[0],z:5,s:205,hs:205,rider});
  // 只考察车架已经滑停、骑手站起后的寻路。
  c.body=c.fallen=Object.assign(new VehicleBody().set('scooter',c,0,0),{
    stopped:true,tip:1.43,bank:0,pitch:0,detached:rider,hw:.56,height:.6,
  });
  let side=0;
  for(let i=0;i<600&&c.fallen;i++) {
    traffic.plan(1/60,0,0,0,cam,[],p.body);
    p.update(1/60,controls(),0);
    traffic.finish(cam);
    if(Math.abs(rider.z)<2.3) side=Math.max(side,Math.abs(rider.x));
  }
  assert.ok(side>1.25 && rider.z>3.5 && !c.fallen);
});

function crushed(panel=0,level=1,offset=0) {
  const d = {depth:[0,0,0,0],at:[0,0,0,0]};
  d.depth[panel] = level;
  d.at[panel] = offset;
  return d;
}

test('五种汽车按各自受损部位缩进，车轮附近少压缩，无损面和同款车辆不受影响', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { circleContact } = await load('world/collision');
  const { panelInset } = await load('world/damage');
  const q = new Contact();
  for (const type of ['sedan','taxi','suv','bus','van']) for (const yaw of [0,.76,-2.74]) {
    const a = new VehicleBody().set(type,{x:4012,y:0,z:-5891},yaw,0);
    const pristine = {...a};
    const probe = (body,x,z) => circleContact(body,a.x+x*a.uz+z*a.ux,a.z-x*a.ux+z*a.uz,.06,q);
    for (const sign of [-1,1]) {
      a.damage = crushed(sign>0 ? 0 : 1);
      const face = carVertices(a);
      assert.equal(carVertices(a),face);
      near(panelInset(a.damage,sign>0 ? 0 : 1,0,a.hw),.395,1e-9);
      assert.ok(!probe(a,0,sign*(a.hl-.2)));
      assert.ok(probe(pristine,0,sign*(a.hl-.2)) && probe(a,0,-sign*a.hl));
      assert.ok(probe(a,0,sign*(a.hl-.35)));
      near(q.depth,.015,.001);
      near(q.nx,-sign*a.ux,1e-6);
      near(q.nz,-sign*a.uz,1e-6);
      a.damage = crushed(sign>0 ? 2 : 3);
      assert.notEqual(carVertices(a),face);
      assert.ok(!probe(a,sign*a.hw,0) && probe(a,-sign*a.hw,0));
      assert.ok(probe(a,sign*(a.hw-.075),0));
      near(q.depth,.016,.001);
      a.damage = crushed(sign>0 ? 2 : 3,1,.6);
      assert.ok(probe(a,sign*a.hw,.6*a.hl));
      assert.ok(q.depth>.02 && q.depth<.03);
    }
  }
});

test('窄柱可以探入凹痕，宽墙先抵住两肩，撞到斜面时冲量方向随之改变', async () => {
  const { VehicleBody, VehicleContacts, collide } = await load('world/vehiclePhysics');
  const { boxContact } = await load('world/collision');
  const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,6);
  a.damage = crushed();
  const q = new Contact(), contacts = new VehicleContacts();
  const narrow = flatCity(), wide = flatCity();
  const pillar = addWall(narrow,-.08,2.15,.08,3);
  addWall(wide,-8,2.15,8,3);
  assert.ok(!contacts.wallContact(a,narrow,q));
  assert.ok(contacts.wallContact(a,wide,q));
  near(q.depth,.072,.002);
  near(q.x,0,1e-8); near(q.nz,-1,1e-8);
  a.z = .18;
  assert.ok(contacts.wallContact(a,narrow,q));
  near(q.depth,.019,.002);
  pillar.min = a.height+.3;
  assert.ok(!contacts.wallContact(a,narrow,q));
  for (const sign of [-1,1]) {
    a.set('sedan',{x:0,y:0,z:0},0,6);
    a.damage = crushed(0,1,sign*.8);
    const post = {x:sign*.75,z:2.14,ux:0,uz:1,hl:.05,hw:.02};
    // 原矩形的最小分离轴指向一侧，前方其实还留有空间。
    assert.ok(!boxContact(a,post,q) && !boxContact(post,a));
    assert.ok(boxContact(a,{...post,x:-post.x},q));
    assert.ok(boxContact(a,{...post,z:2.005}));
    a.damage = crushed();
    assert.ok(boxContact(a,{...post,x:sign*.65,z:2.2,hw:.06,hl:.075},q));
    assert.ok(q.nx*sign>.32 && q.nz<-.88);
    collide(a,q);
    assert.ok(a.vx*sign>.5 && a.omega*sign>1);
    assert.ok(a.vx**2+a.vz**2+a.omega**2*a.invMass/a.invInertia<6**2);
  }
});

test('两车同时压溃后按凹陷接触，倒序求解法线相反，分开时不再重复扣速', async () => {
  const { VehicleBody, VehicleContacts, collide } = await load('world/vehiclePhysics');
  const { boxContact } = await load('world/collision');
  for (const yaw of [0,-1.2,2.15]) {
    const a = new VehicleBody().set('sedan',{x:-103,y:0,z:814},yaw,9);
    const at = d => ({x:a.x+a.ux*d,y:0,z:a.z+a.uz*d});
    const b = new VehicleBody().set('sedan',at(4.55),yaw,0);
    a.damage = crushed(); b.damage = crushed(1);
    const q = new Contact(), back = new Contact();
    assert.ok(boxContact({...a,damage:undefined},b) && boxContact(a,{...b,damage:undefined}));
    assert.ok(!boxContact(a,b,q));
    const contacts = new VehicleContacts();
    contacts.cars.push(b);
    contacts.step(1/120,flatCity(),undefined,a);
    near(a.speed,9,1e-8); near(a.impact,0,1e-8); near(b.speed,0,1e-8);
    Object.assign(b,at(4.43));
    assert.ok(boxContact(a,b,q) && boxContact(b,a,back));
    near(q.depth,.0133,.001); near(q.depth,back.depth,1e-9);
    near(q.nx,-back.nx,1e-9); near(q.nz,-back.nz,1e-9);
    near(q.x,back.x,1e-8); near(q.z,back.z,1e-8);
    collide(a,q,b);
    assert.ok(!boxContact(a,b) && a.impact>3 && b.impact>3);
    near(a.omega,0,1e-7); near(b.omega,0,1e-7);
    near(a.speed+b.speed,9,1e-8);
  }
});

test('行人进入原车框不会被提前撞飞，接触受损保险杠才触发冲量', async () => {
  const { VehicleBody, VehicleContacts } = await load('world/vehiclePhysics');
  const city = flatCity(), contacts = new VehicleContacts();
  const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,9);
  a.damage = crushed();
  const p = {x:0,y:0,z:2.41,r:.36,vx:0,vz:0};
  contacts.people.push(p);
  contacts.step(1/120,city,undefined,a);
  assert.ok(!p.reaction && !p.moved && !a.pedestrianHit);
  near(p.z,2.41,1e-9); near(a.speed,9,1e-9);
  a.z += .085;
  contacts.step(1/120,city,undefined,a);
  assert.ok(a.pedestrianHit>8 && p.reaction.kind==='launch' && p.vz>0);
  near(p.vx,0,1e-6);
});

test('停车、读档和车位重载后，镜头、行人、寻路及车辆探测共用受损轮廓', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const { p,solids,add } = testParking();
  const car = solids.streetCarNear({x:0,y:0,z:2.68},1).car;
  const path = new FootPath(p.w.city,solids);
  const beam = () => solids.ray(0,.52,4,0,0,-3,0);
  const point = {x:0,y:0,z:2.41};
  const other = new VehicleBody().set('sedan',{x:0,y:0,z:4.66},0,0);
  const q = new Contact();
  near(beam(),(4-2.38)/3,1e-7);
  assert.ok(!path.open(0,point.z,.36));
  solids.parking.damage(car,crushed());
  const check = () => {
    near(beam(),(4-2.38+.395)/3,1e-7);
    near(solids.ray(0,.52,4,0,0,-3,.14),(4-2.38+.395-.14)/3,.0002);
    assert.ok(!solids.push({...point},0,.36) && path.open(0,point.z,.36));
    assert.ok(solids.push({...point,z:2.3},0,.36));
    assert.equal(solids.vehicleContact(other,q),undefined);
    const next = solids.streetCarNear(point,.6);
    near(next.distance,.425,.001);
    assert.equal(solids.streetCarNear(point,.38),null);
    return next.car;
  };
  check();
  const save = structuredClone(solids.parking.snapshot());
  solids.parking.restore(save);
  solids.remove(10); add();
  solids.parking.select(check());
  assert.equal(beam(),1);
  const ride = new Ride('car','sedan',0xffffff);
  ride.setParked(solids);
  assert.ok(solids.vehicleContact(other,q));
  ride.damage = crushed();
  assert.ok(!solids.vehicleContact(other,q));
  near(beam(),(4-2.38+.395)/3,1e-7);
  ride.damage = undefined;
  assert.ok(solids.vehicleContact(other,q));
  near(beam(),(4-2.38)/3,1e-7);
  ride.dispose();
});

test('贴住路桩、墙、人或车时修车不会挤开对方，腾出空间后恢复完整外框', async () => {
  const { Game } = await load('game/game');
  const { VehicleBody } = await load('world/vehiclePhysics');
  const p = actor(), d = crushed(), messages = [];
  p.ride.damage = d;
  p.update(1/60,controls(),0);
  let saved = 0;
  const repair = () => Game.prototype.keys.call({player:p,input:controls(0,0,'KeyR'),
    save:()=>saved++,ui:{toast:m=>messages.push(m)},audio:{click(){}}},1/60);
  const post = {x:0,y:0,z:2.23};
  const remove = p.w.solids.park(post,0,0,.09,1);
  assert.equal(p.w.solids.vehicleContact(p.body,new Contact()),undefined);
  repair(); remove();
  const wall = addWall(p.w.city,-.1,2.2,.1,3);
  repair(); wall.min = 3;
  const b = new VehicleBody().set('sedan',{x:0,y:0,z:4.66},0,0);
  p.contacts.cars.push(b);
  repair(); b.y = 6;
  const walker = {x:0,y:0,z:2.41,r:.36,vx:0,vz:0};
  p.contacts.people.push(walker);
  repair();
  assert.equal(saved,0);
  assert.equal(messages.length,4);
  assert.ok(messages.every(m=>m.includes('空间不足')));
  assert.equal(p.body.damage,d); assert.equal(p.ride.damage,d);
  assert.equal(b.z,4.66); assert.equal(walker.z,2.41);
  assert.ok(!walker.reaction && !b.impact);
  walker.z += .5;
  repair();
  assert.equal(saved,1);
  assert.ok(!p.body.damage && !p.ride.damage);
  p.w.solids.park(post,0,0,.09,1);
  assert.ok(p.w.solids.vehicleContact(p.body,new Contact()));
});

test('车流只给近处受损车细分车壳，同款完好车和远车保留原网格', () => {
  const pool = new CarPool(['sedan'],4), eye = new Vector3();
  const add = (z,damage) => pool.add('sedan',0,0,z,0,0,0,0xbbbbbb,true,false,112,damage);
  pool.begin(eye); add(0); add(4,crushed()); add(98,crushed()); pool.end();
  // 批次在第一次遇到对应车型与距离时创建，加载顺序不影响分组。
  assert.equal(pool.group.children.length,3);
  const near = pool.group.children.find(m=>m.castShadow && !m.geometry.attributes.crush);
  const far = pool.group.children.find(m=>!m.castShadow);
  const damaged = pool.group.children.find(m=>m.geometry.attributes.crush);
  assert.ok([near,far,damaged].every(m=>m.visible && m.count===1));
  assert.ok(!near.geometry.attributes.crush && !far.geometry.attributes.crush);
  assert.ok(damaged.geometry.index.count>near.geometry.attributes.position.count);
  assert.equal(damaged.geometry.attributes.crush.getX(0),1);
  pool.begin(eye); add(0); add(4); pool.end();
  assert.ok(!damaged.visible && !far.visible && near.count===2);
});

test('撞击当步只校正压溃后仍重叠的距离，抵住细柱也不会反复弹回原车长', async () => {
  const { VehicleBody, collide } = await load('world/vehiclePhysics');
  const { boxContact } = await load('world/collision');
  for (const gap of [4.72,4.53,4.32]) {
    const a = new VehicleBody().set('sedan',{x:0,y:0,z:0},0,30);
    const b = new VehicleBody().set('sedan',{x:0,y:0,z:gap},0,0);
    const q = new Contact();
    assert.ok(boxContact(a,b,q));
    collide(a,q,b);
    assert.ok(!boxContact(a,b));
    near(b.z-a.z,Math.max(gap,4.4433),.0001);
    near(b.z+a.z,gap,1e-8);
    near(a.speed+b.speed,30,1e-8);

    const p = actor(), parked = {type:'sedan'};
    p.w.solids.park({x:0,y:0,z:gap},0,2.38,.93,1.48,parked);
    p.body.set('sedan',p.pos,0,30);
    p.contacts.step(1/120,p.w.city,p.w.solids,p.body);
    assert.ok(parked.damage.depth[1]===1 && p.body.damage.depth[0]===1);
    near(gap-p.body.z,b.z-a.z,1e-7);
    assert.equal(p.w.solids.vehicleContact(p.body,q),undefined);
  }
  for (const hz of [20,60,144]) {
    const p = actor();
    p.w.solids.park({x:0,y:0,z:8},0,0,.14,1.2);
    p.speed = 210/3.6;
    let hits = 0;
    p.onCrash = () => hits++;
    const q = new Contact(), gas = controls(0,1);
    for (let i=0;i<4*hz;i++) {
      p.update(1/hz,gas,0);
      assert.equal(p.w.solids.vehicleContact(p.body,q),undefined);
    }
    assert.equal(hits,1);
    near(p.pos.z,8-.14-2.38+.395,.001);
    near(p.yaw,0,1e-6);
    near(p.speed,0,.001);
  }
});

// 路面用实际输出的三角形复核，避免高度查询和网格生成共用同一个错误。
function surfacesAt(mesh,x,z) {
  const hits = [];
  if (!mesh) return hits;
  const {pos:p,idx} = mesh;
  for (let i=0; i<idx.length; i+=3) {
    const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3;
    const dx = x-p[a], dz = z-p[a+2], ux = p[b]-p[a], uz = p[b+2]-p[a+2];
    const vx = p[c]-p[a], vz = p[c+2]-p[a+2], det = ux*vz-uz*vx;
    if (Math.abs(det)<1e-7) continue;
    const u = (dx*vz-dz*vx)/det, v = (ux*dz-uz*dx)/det;
    if (u>=-1e-5 && v>=-1e-5 && u+v<=1.00001)
      hits.push({surf:mesh.surf?.[idx[i]],y:p[a+1]+u*(p[b+1]-p[a+1])+v*(p[c+1]-p[a+1])});
  }
  return hits;
}

test('反向记录的两段弯道共享完整横断面，取高不会延伸到桥头以外', async () => {
  const {prepareRoads,deckSegment,deckHeight} = await load('world/roadShape');
  const road = (id,p) => ({id,p,w:8,kind:2,y:[9,10],n:[1,27]});
  const a = road(1,[-30,0,0,0]), b = road(2,[0,30,0,0]);
  prepareRoads([a,b],15);
  const u = deckSegment(flatCity(),a,0,4), v = deckSegment(flatCity(),b,0,4);
  assert.deepEqual(u.b0,v.b1);
  assert.deepEqual(u.b1,v.b0);
  near(Math.abs(u.b1[0]),4,1e-5);
  near(Math.abs(u.b1[2]),4,1e-5);
  near(deckHeight(u,u.b1[0],u.b1[2]),10.02,.0001);
  assert.equal(deckHeight(u,-30.08,0),null);
  assert.equal(deckHeight(v,0,30.08),null);
});

test('瓦片压缩后的反折轮廓不会把千平方米的草地三角形画到路上', async () => {
  const {surfacePolygons} = await import('../tools/surface-polygons.mjs');
  const {ShapeUtils,Vector2} = await import('three');
  const ring = [128.6375,207.75,93.3,203.5375,179.5,269.7875,166.325,238.025,180.2,271.4625,91.825,203.3625];
  let total = 0;
  for (const part of surfacePolygons([ring],0,0)) {
    const contours = part.map(p=>Array.from({length:p.length/2},(_,i)=>new Vector2(p[i*2],p[i*2+1])));
    const faces = ShapeUtils.triangulateShape(contours[0],contours.slice(1)), p = contours.flat();
    for (const f of faces) total += Math.abs(ShapeUtils.area(f.map(i=>p[i])));
  }
  near(total,91.56,.12);
  const square = [0,0,0,12,12,12,12,0], hole = [4,4,8,4,8,8,4,8];
  assert.deepEqual(surfacePolygons([square,hole],0,0),[[square,hole]]);
});

test('临海大道、海秀路和春园路加宽桥头接回沥青，后海大桥保留水面和两侧护栏', async () => {
  const {Nav} = await load('world/nav'), {deckMesh} = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  // 临海大道和海秀路的坡脚已退到沿河步道以外，仍取加宽断面的外侧。
  for (const [x,z] of [[-4732.69,113.94],[-4743.13,-2093.47],[3701.346,-8749.679]]) {
    const t = city.tileOf(x,z), tile = buildTile(city,t);
    const u = x-city.bounds[0]-t%city.nx*city.tile, v = z-city.bounds[1]-Math.floor(t/city.nx)*city.tile;
    const faces = surfacesAt(tile.ground,u,v);
    assert.ok(faces.length>0 && faces.every(f=>f.surf===Surf.Road));
    near(faces[0].y,city.ground(x,z),.001);
    for (let i=0; i<tile.marks.pos.length; i+=3) {
      const [x,y,z] = tile.marks.pos.subarray(i,i+3);
      assert.ok(x>=-.001 && z>=-.001 && x<=city.tile+.001 && z<=city.tile+.001 && Number.isFinite(y));
    }
  }
  const r = city.roads[10714], q = nav.pose(r,124,1,0,{});
  const tile = buildTile(city,city.tileOf(q.x,q.z));
  city.raster.set(tile.t,tile.raster);
  assert.ok(city.wet(q.x,q.z));
  near(city.heightAt(q.x,q.z,q.y),q.y,.001);
  const solids = new Solids(city), ids = city.decks.flatMap((d,i)=>d.road===r.id ? [i] : []);
  solids.addBarriers(deckMesh(city,ids,0,0).barriers);
  for (const side of [-1,1]) {
    const edge = nav.pose(r,124,1,side*(r.w/2+.29),{});
    assert.ok(solids.push(edge,edge.y,.2));
    assert.ok(!solids.push({...q},q.y,1));
  }
});

test('主辅路交汇处和引道落地点没有横向台阶，桥头和急弯的车道中心铺满沥青', async () => {
  const {Nav} = await load('world/nav'), {laneCount,laneEdges,deckHeight} = await load('world/roadShape');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  // 临海大道、广深公路、留仙大道的楼梯曾伸入车道，匝道及支路还有横向的高差。
  for (const [id,start,end] of [[7306,0,22],[19200,44,64],[22716,298,345],[9373,0,14],
    [23711,0,19],[24496,418,460],[20658,49,64],[20397,68,82],[20,4,13],
    [7276,390,401],[9966,34,43],[22872,99,110],[12802,331,339],[7612,355,360]]) {
    const r = city.roads[id];
    assert.ok(r.len>start);
    for (const dir of [1,-1]) for (let lane=0; lane<laneCount(r,dir); lane++) {
      const [a,b] = laneEdges(r,dir,lane);
      let last;
      for (let s=start; s<Math.min(end,r.len); s+=.1) {
        const {x,y,z} = nav.pose(r,s,dir,(a+b)/2,{});
        const tile = city.tileOf(x,z);
        if (!city.raster.has(tile)) city.raster.set(tile,buildTile(city,tile).raster);
        const raised = Number.isFinite(y), base = raised ? y : city.ground(x,z);
        const top = city.heightAt(x,z,base);
        const msg = [r.name,id,dir,lane,s.toFixed(2)].join(' ');
        if (!raised) assert.equal(city.surface(x,z),Surf.Road,msg);
        if (last) {
          const dist = Math.hypot(x-last.x,z-last.z);
          const margin = !raised && !last.raised ? .028 : .08;
          assert.ok(Math.abs(top-last.top)<margin+.2*dist,msg);
        }
        for (const d of city.dGrid.at(x,z)) {
          const h = deckHeight(d,x,z);
          if (h!==null) assert.ok(h-base<.16 || h-base>=3.75,msg);
        }
        last = {x,z,top,raised};
      }
    }
  }
  assert.ok(!city.roads[10046].spans,'贴地步道直接在南山大道辅路边收口');
  const depot = city.buildings.find(b=>b.part===2 && b.name==='深圳地铁前海车辆段');
  assert.ok(city.roads[6021].y.every(y=>y>depot.base+depot.h+.1));
});

test('窄路轮迹按真实边界判定沥青、水面和岸边，车流与玩家在同一层行驶', async () => {
  const {Nav} = await load('world/nav'), {laneEdges} = await load('world/roadShape');
  const {Traffic} = await load('world/traffic');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), traffic = new Traffic(city,nav,1);
  // 斜向路沿和近水的急弯。1 米栅格中心在岸外或路缘上，轮胎仍在沥青上。
  for (const [x,z] of [[3893.06,556.02],[1330.96,-1277.59],[8008.92,4749.94],
    [5897.13,-7446.02],[6183.27,-8051.33],[-6209.53,-3454.53],[-1880.93,726.41],[-6527.79,-7552.1]]) {
    const t = city.tileOf(x,z), tile = buildTile(city,t);
    city.raster.set(t,tile.raster);
    const u = x-city.bounds[0]-t%city.nx*city.tile, v = z-city.bounds[1]-Math.floor(t/city.nx)*city.tile;
    assert.ok(surfacesAt(tile.ground,u,v).some(face=>face.surf===Surf.Road),[x,z].join(' '));
    assert.equal(city.surface(x,z),Surf.Road);
    near(city.heightAt(x,z,city.ground(x,z)),city.ground(x,z),.001);
  }
  // 岸边和桥头的沥青一直铺到桥板下，不在轮胎下方露出路缘。
  for (const [x,z] of [[-4159.68823,1271.88379],[-3681.39246,-2315.90052],[2953.69157,-875.73403]]) {
    const t=city.tileOf(x,z), base=city.ground(x,z);
    city.raster.set(t,buildTile(city,t).raster);
    assert.equal(city.surface(x,z),Surf.Road);
    const top=city.roadHeight(x,z,base);
    assert.ok(top!==null && Math.abs(top-base)<.03);
    near(city.heightAt(x,z,base),top,.001);
  }
  const x=6157.55, z=-8115.96, t=city.tileOf(x,z);
  city.raster.set(t,buildTile(city,t).raster);
  assert.ok(city.wet(x,z));
  near(city.heightAt(x,z,31.58),city.roadHeight(x,z,31.58),.001);
  for (const [id,lane,s] of [[17401,2,6.17],[13168,0,4.66],[14800,0,77.98]]) {
    const r=city.roads[id], [a,b]=laneEdges(r,1,lane), q=nav.pose(r,s,1,(a+b)/2,{});
    const t=city.tileOf(q.x,q.z), low=Number.isFinite(q.y) ? q.y : city.ground(q.x,q.z);
    city.raster.set(t,buildTile(city,t).raster);
    const top=city.heightAt(q.x,q.z,low);
    near(traffic.yAt(q,q.x,q.z),top,.002);
    near(traffic.deckY(q.x,q.z,low,NaN),top,.002);
  }
});

test('道路跨过街区边界，两侧的渲染三角形都铺到界线且没有路缘重叠', () => {
  const city=City.from(...mapFiles(),false);
  for (const [x,z] of [[3335.59,-8704],[-2683.8,512],[-3072,-1968.98],[6528,-1772.47],[-5760,-7568.35]]) {
    for (const d of [-.001,.001]) {
      const t=city.tileOf(x+d,z+d), tile=buildTile(city,t);
      const u=x+d-city.bounds[0]-t%city.nx*city.tile, v=z+d-city.bounds[1]-Math.floor(t/city.nx)*city.tile;
      assert.deepEqual(new Set(surfacesAt(tile.ground,u,v).map(q=>q.surf)),new Set([Surf.Road]),[x,z,d].join(' '));
    }
  }
});

test('车头和车尾通过匝道、支路和场站入口时不擦防撞墙、建筑或路边设施', async () => {
  const {Nav} = await load('world/nav'), {deckMesh} = await load('world/tilegen');
  const {laneEdges} = await load('world/roadShape');
  const {VehicleBody,VehicleContacts} = await load('world/vehiclePhysics');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const body = new VehicleBody(), walls = new VehicleContacts(), hit = new Contact();
  solids.addBarriers(deckMesh(city,city.decks.map((_,i)=>i),0,0).barriers);
  const loaded = new Set();
  for (const [id,dir,lane,s] of [
    [7306,-1,0,7.5],[13952,1,0,12.53],[2371,1,0,815.97],[14009,1,0,7.76],
    [8633,1,0,0],[5659,1,0,0],[5657,1,3,300.5],[8471,1,3,0],
    [3819,1,0,41.23],[64,-1,0,12.31],[13998,-1,0,176.6],
    [8094,-1,0,336.5],[16846,1,0,5],[21359,1,0,911],[986,1,0,2.48],[16069,-1,0,17.8],
  ]) {
    const r = city.roads[id], [a,b] = laneEdges(r,dir,lane);
    assert.ok(s<=r.len);
    const q = nav.pose(r,s,dir,(a+b)/2,{});
    if (!Number.isFinite(q.y)) q.y = city.ground(q.x,q.z);
    for (const dx of [-9,9]) for (const dz of [-9,9]) {
      const t = city.tileOf(q.x+dx,q.z+dz);
      if (loaded.has(t)) continue;
      loaded.add(t);
      solids.add(buildTile(city,t),city.bounds[0]+t%city.nx*city.tile,city.bounds[1]+Math.floor(t/city.nx)*city.tile);
    }
    for (const type of ['sedan',r.kind<=4 ? 'bus' : 'van']) {
      body.set(type,q,Math.atan2(q.ux,q.uz),0);
      assert.ok(!walls.wallContact(body,city,hit),id+' '+type+' 擦建筑');
      assert.ok(!solids.vehicleContact(body,hit),id+' '+type+' 擦护栏或路侧设施');
    }
  }
});

test('留仙大道天桥先在路缘齐平再爬升，双层路口用折返梯接通两侧入口', async () => {
  const {K} = await load('world/city'), {Nav} = await load('world/nav');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const entry = city.roads[22710], bridge = city.roads[22708];
  near(entry.y[0],entry.y[1],.12);
  near(entry.y[1],bridge.y[0],.01);
  assert.ok(bridge.y[1]-bridge.y[0]<bridge.len*.2);
  const stairs = city.roads.find(r=>r.kind===K.steps && r.n[1]===24979 && r.n.at(-1)===24961);
  assert.ok(stairs && stairs.len>30);
  near(stairs.y[0],city.roads[14622].y.at(-1),.01);
  near(stairs.y.at(-1),city.roads[14607].y[5],.01);
  let last = nav.pose(stairs,0,1,0,{}).y;
  for (let s=.15; s<stairs.len; s+=.15) {
    const q = nav.pose(stairs,s,1,0,{});
    assert.ok(Math.abs(q.y-last)<.12);
    last = q.y;
  }
});

test('上层道路保持净空，匝道汇入口让出边线，导航高度与桥面三角形一致', async () => {
  const {Nav} = await load('world/nav'), {deckMesh} = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  for (const [a,b,x,z] of [
    [1812,1813,-3611,5230],[14677,14696,2516,-3183],
    [25669,25692,7805,-7019],[25669,25691,7797.1,-7019.6],
  ]) {
    const level = id=>city.nearestRoad(x,z,1,r=>r.id===id).y;
    assert.ok(level(a)-level(b)>5.45);
  }
  const r = city.roads[1546], ids = city.decks.flatMap((d,i)=>d.road===r.id ? [i] : []);
  const {deck,marks} = deckMesh(city,ids,-6144,1536);
  for (const at of [180,280,315,342,430]) {
    const q = nav.pose(r,at,1,r.w/2-.32,{}), x = q.x+6144, z = q.z-1536;
    const lane = surfacesAt(deck,x,z).find(f=>f.surf===Surf.Road);
    near(lane.y,q.y,.001);
    const lines = surfacesAt(marks,x,z);
    if (at===315) assert.equal(lines.length,0);
    else near(lines[0].y,lane.y+.012,.001);
  }
  for (let s=335; s<370; s+=2) {
    const q = nav.pose(city.roads[2305],s,1,0,{});
    near(city.heightAt(q.x,q.z,q.y),q.y,.11);
  }
  // 龙苑路经过山谷的地面段不能跟着远处的桥整体升高。
  const g = city.nearestRoad(5229.9,-3681.4,2,r=>r.name==='龙苑路');
  near(g.y,city.ground(g.x,g.z),.01);
});

test('站房和洗车棚可下穿，收费站连接两端，车辆段上盖车道不会穿楼', async () => {
  const {Nav} = await load('world/nav');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const toll = city.nearestRoad(-924.2,-3977,1).r;
  assert.ok(toll.n.length>=4 && nav.at(toll.n[1]).length>=2 && nav.at(toll.n.at(-1)).length>=2);
  for (const [id,from,to] of [[26106,16,126],[26484,544,625],[10593,315,352],[809,72,83],[toll.id,2,13]]) {
    for (let at=from; at<=to; at++) {
      const {x,z} = nav.pose(city.roads[id],at,1,0,{}), y = city.ground(x,z);
      const clearance = city.ceilingAt(x,z,y)-y;
      assert.ok(clearance>4 && clearance<10,`${id} 的 ${at} 米处净高 ${clearance}`);
      assert.ok(!city.resolve({x,z},y,1.1,2.6));
    }
  }
  const q = nav.pose(city.roads[6015],1,1,0,{}), base = city.insideBuilding(q.x,q.z);
  assert.equal(base.name,'深圳地铁前海车辆段');
  assert.ok(q.y>base.base+base.h);
  assert.ok(!city.resolve({...q},q.y,1.1,2.6));
});

test('道路、地表和底图使用同一分区版本，开发环境仍能直接读原文件', async () => {
  const { mapAssetPath } = await load('world/mapPacking');
  const folder = 'areas-536e4c230abd/';
  for (const file of ['city.json','cover.png','terrain.bin','tiles.bin']) {
    const path = 'map/'+file;
    assert.equal(mapAssetPath(path),path);
    assert.equal(mapAssetPath(path,folder),path+'?v=areas-536e4c230abd');
  }
  const tile = 'map/'+folder+'3-7.bin';
  assert.equal(mapAssetPath(tile,folder),tile);
});

test('平行高架、辅路和宽度变化的接缝给整辆轿车留出空间', async () => {
  const { Nav } = await load('world/nav'), { deckMesh } = await load('world/tilegen');
  const { VehicleBody } = await load('world/vehiclePhysics'), { Traffic } = await load('world/traffic');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const sections = [
    [1546,1548,3950,4200],[1823,1821,10,265],[24474,24475,0,50],
    [20661,20766,410,435],[7644,7658,0,907],[11469,11466,0,440],
    [11566,11554,0,13],[11566,11570,13,26],[3769,4094,0,10],[5532,258,0,10],
  ];
  const roads = new Set(sections.flatMap(([a,b])=>[a,b]));
  const ids = city.decks.flatMap((d,i)=>roads.has(d.road) ? [i] : []);
  const walls = deckMesh(city,ids,0,0).barriers;
  assert.ok(walls.length>0 && walls.every(Number.isFinite));
  solids.addBarriers(walls);
  const driver = Traffic.prototype, car = new VehicleBody(), hit = new Contact();
  for (const [id,,start,end] of sections) {
    const r = city.roads[id];
    for (const dir of r.oneway ? [1] : [1,-1]) for (let lane=0; lane<driver.lanes(r); lane++) {
      const offset = driver.laneOff(r,lane,false);
      for (let at=start+.5; at<=end; at++) {
        const q = nav.pose(r,at,dir,offset,{});
        if (!Number.isFinite(q.y)) q.y = city.ground(q.x,q.z);
        car.set('sedan',q,Math.atan2(q.ux,q.uz),0);
        assert.equal(solids.vehicleContact(car,hit),undefined,`道路 ${id} 第 ${lane+1} 车道 ${at} 米处与护栏碰撞`);
      }
    }
  }
});

async function turnFixture() {
  const { Nav } = await load('world/nav'), { deckMesh } = await load('world/tilegen');
  const { Traffic } = await load('world/traffic');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), solids = new Solids(city);
  const roads = new Set([6012,6013,6015,7522,7542,7580,7640,7648,7658,16760,16847,17448,17449,
    19266,19267,19405,19467,20820,20831,21166,23668,23698,23711,23713,25529,25534,25559,25571]);
  const ids = city.decks.flatMap((d,i)=>roads.has(d.road) ? [i] : []);
  const walls = deckMesh(city,ids,0,0).barriers;
  assert.ok(walls.length && walls.every(Number.isFinite));
  solids.addBarriers(walls);
  return {city,nav,solids,traffic:new Traffic(city,nav,1,solids)};
}

test('急弯和并道口容得下整辆长车，回头弯内外两侧护栏仍能挡车', async () => {
  const { VehicleBody } = await load('world/vehiclePhysics');
  const {city,nav,solids,traffic} = await turnFixture();
  const body = new VehicleBody(), hit = new Contact();
  for (const [id,start,end] of [[6013,340,367],[6015,0,9],[6012,0,30],[7640,618,632],
    [17448,134,182],[16847,0,19],[19467,258,280],[20820,26,39],[23698,0,24],[23713,20,30]]) {
    const r = city.roads[id], type = r.kind<=4 ? 'bus' : 'van';
    for (const dir of r.oneway ? [1] : [1,-1]) for (let lane=0;lane<traffic.lanes(r);lane++) {
      const off = traffic.laneOff(r,lane,false);
      for (let s=start;s<=end;s+=.25) {
        const q = nav.pose(r,s,dir,off,{},true);
        if (!Number.isFinite(q.y)) q.y = city.ground(q.x,q.z);
        body.set(type,q,Math.atan2(q.ux,q.uz),0);
        assert.ok(!solids.vehicleContact(body,hit),`${id} 第 ${lane+1} 车道 ${s} 米处擦护栏`);
      }
    }
  }
  const {a0,a1,b0,b1} = city.roads[6015].spans[0];
  for (const [a,b] of [[a0,b0],[a1,b1]]) {
    const [x,y,z] = a.map((v,i)=>(v+b[i])/2);
    for (const t of [.1,.5,.9]) {
      assert.ok(solids.push({x:a[0]+t*(b[0]-a[0]),z:a[2]+t*(b[2]-a[2])},y,.35));
    }
    body.set('bus',{x,y,z},0,0);
    assert.ok(solids.vehicleContact(body,hit));
    body.y -= 5;
    assert.ok(!solids.vehicleContact(body,hit));
  }
});

test('公交和厢式车从进弯到驶出不擦墙、不消失，近场物理和远处车流都能通过', async t => {
  const {city,nav,solids,traffic} = await turnFixture();
  const cam = new PerspectiveCamera(), c = traffic.cars[0];
  traffic.setMax(1);
  traffic.density = 0;
  nav.stops = () => []; // 单车绿灯通行，排除等待信号灯的时间。
  const contact = solids.vehicleContact.bind(solids);
  solids.vehicleContact = (a,h) => {
    const wall = contact(a,h);
    assert.ok(!wall,`${c.type} 在道路 ${c.e.r.id} 上碰到护栏，侵入 ${h.depth} 米`);
    return wall;
  };
  const random = t.mock.method(Math,'random',makeRng(101));
  for (const [id,s,dir,lane,v,dist,exit] of [
    [6013,332,1,0,11,65,6012], [7522,300,1,0,11,70,7542], [7640,597,1,0,11,56,7648],
    [17448,111,1,0,11,87,17449], [19467,245,1,2,12,54,19405],
    [21166,27.98,-1,1,12,49,19266], [23668,365.77,-1,0,11,52,23668], [23698,22,-1,0,7,36,23713],
    [25529,.015,1,0,7,49,25534], [25559,30,-1,0,7,49,25571],
  ]) for (const [fps,far] of [[20,0],[60,0],[30,70]]) {
    traffic.clear();
    random.mock.mockImplementation(makeRng(101));
    const r = city.roads[id], type = r.kind<=4 ? 'bus' : 'van';
    const e = nav.edgesOf(id).find(edge=>s>=edge.s0 && s<=edge.s1);
    const off = traffic.laneOff(r,lane,false), q = nav.pose(r,s,dir,off,{},true);
    const y = Number.isFinite(q.y) ? q.y : city.ground(q.x,q.z);
    Object.assign(c,{on:true,type,e,dir,lane,off,s,hs:s,v,cap:1,x:q.x,y,z:q.z,yaw:Math.atan2(q.ux,q.uz),
      pitch:0,stuck:0,seed:734,scan:0,aim:0,shift:0,damage:undefined,next:undefined});
    let distance = 0;
    for (let i=0; i<18*fps && distance<dist; i++) {
      const {x,z} = c;
      cam.position.set(x+far,y+4,z);
      traffic.update(1/fps,i/fps,x+far,z,cam,[]);
      assert.ok(c.on && !c.damage,`${id} 过弯中断或受损`);
      distance += Math.hypot(c.x-x,c.z-z);
    }
    assert.ok(distance>=dist,`${id} 卡在弯中`);
    assert.equal(c.e.r.id,exit);
    const out = nav.pose(c.e.r,c.hs,c.dir,c.off,{},true);
    assert.ok(Math.hypot(out.x-c.x,out.z-c.z)<3,`${id} 未回到出口车道`);
  }
});


// 使用真实道路、桥面、临停车和建筑。在单车用例里只固定信号和出口，控制器与碰撞求解仍逐帧运行。
async function trafficScene(count=1) {
  const { Nav }=await load('world/nav'), { Traffic }=await load('world/traffic');
  const { deckMesh }=await load('world/tilegen'), { VehicleBody }=await load('world/vehiclePhysics');
  const city=City.from(...mapFiles(),false), nav=new Nav(city), solids=new Solids(city);
  const sim=new Traffic(city,nav,count,solids), cam=new PerspectiveCamera(), loaded=new Set(), walls=new Set();
  const body=new VehicleBody(), hit=new Contact();
  sim.setMax(count);
  sim.density=0;
  nav.stops=()=>[];
  function place(c,type,id,s,v,dir=1,lane=0) {
    const r=city.roads[id], e=nav.edgesOf(id).find(e=>s>=e.s0 && s<=e.s1);
    const off=sim.laneOff(r,lane,type==='scooter',dir);
    const p=nav.pose(r,s,dir,off,{},type==='bus' || type==='van');
    const y=Number.isFinite(p.y) ? p.y : city.ground(p.x,p.z);
    Object.assign(c,{on:true,type,e,s,hs:s,dir,lane,off,cap:1,v,x:p.x,z:p.z,y,yaw:Math.atan2(p.ux,p.uz),
      pitch:0,stuck:0,scan:0,aim:0,shift:0,damage:undefined,next:undefined});
    const area=new Set(city.roadsIn(c.x-135,c.z-135,c.x+135,c.z+135));
    const ids=city.decks.flatMap((d,i)=>area.has(d.road) && !walls.has(i) ? [i] : []);
    ids.forEach(i=>walls.add(i));
    if (ids.length) solids.addBarriers(deckMesh(city,ids,0,0).barriers);
    for (const dx of [-120,0,120]) for (const dz of [-120,0,120]) {
      const t=city.tileOf(c.x+dx,c.z+dz);
      if (t<0 || t>=city.nx*city.nz || loaded.has(t)) continue;
      loaded.add(t);
      const out=buildTile(city,t);
      city.raster.set(t,out.raster);
      solids.add(out,city.bounds[0]+t%city.nx*city.tile,city.bounds[1]+Math.floor(t/city.nx)*city.tile);
    }
  }
  function check(c) {
    const context=c.type+' 在道路 '+c.e.r.id+' 的 '+c.hs.toFixed(1)+' 米处';
    assert.ok(c.on && !c.damage && !c.fallen && !(c.body?.impact>.1),context+' 受损或消失');
    body.setTraffic(c.type,c,c.yaw,c.v);
    assert.ok(!solids.vehicleContact(body,hit) && !sim.contacts.wallContact(body,city,hit),context+' 碰到静物或护栏');
  }
  return {sim,nav,city,solids,cam,place,check};
}

test('实际车流在路端、短连接道和连续弯掉头，驶上驶下匝道，近处和远处均连续过弯',async ()=>{
  const {sim,cam,place,check,nav}=await trafficScene();
  const c=sim.cars[0];
  for (const [type,id,s,speed,via,exit,dir,min,reverse,grade] of [
    ['sedan',2,109,9,2,2,-1,56,true,0],                        // 深湾路尽头
    ['van',18035,143,8,18094,18090,1,58,true,0],               // 竹香一路 1.8 米连接道
    ['sedan',21554,.1,3,21374,21374,1,37,true,0],             // 龙珠大道同一条折线内的回头弯
    ['bus',9293,.2,7,9301,9298,1,44,false,0],                 // 桃园路短直道后连续转弯
    ['van',162,55,11,173,173,1,98,false,1],
    ['van',173,519,11,164,164,1,98,false,-1],
  ]) for (const [fps,far] of [[20,0],[60,0],[30,70]]) {
    sim.clear();
    sim.routes.pick=from=>{
      const choices=sim.routes.choices(from);
      return choices.find(t=>t.e.r.id===via) ?? choices.sort((a,b)=>b.dot-a.dot)[0];
    };
    place(c,type,id,s,speed);
    const label=type+' 道路 '+id+' '+fps+' Hz', start=c.y;
    let moved=0,backed=false;
    for (let i=0;i<25*fps && moved<min;i++) {
      const {x,y,z,yaw}=c;
      cam.position.set(x+far,y+4,z);
      sim.update(1/fps,i/fps,x+far,z,cam,[]);
      check(c);
      const ds=Math.hypot(c.x-x,c.z-z);
      moved+=ds;
      if (c.v<-.15) backed=true;
      assert.ok(Math.abs(c.y-y)<.23+ds*.25 && ds<=22/fps,label+' 路面跳变');
      assert.ok(Math.abs(c.yaw-yaw)<.35*ds+.002,label+' 突然转身');
    }
    assert.ok(moved>=min && !c.reversal && c.dir===dir && c.e.r.id===exit,label+' 未通过，当前道路 '+c.e.r.id+'，行程 '+moved);
    if (reverse) assert.ok(backed,label+' 应倒车调整');
    if (grade) assert.ok((c.y-start)*grade>3,label+' 未跟随桥面高度');
    const q=nav.pose(c.e.r,c.hs,c.dir,c.off,{},type==='van'||type==='bus');
    assert.ok(Math.hypot(c.x-q.x,c.z-q.z)<3 && Math.cos(c.yaw-Math.atan2(q.ux,q.uz))>.65,label+' 未回正');
  }
});
test('小学路两辆车迎面绕过路边车列，近景和远景都能错身驶离',async ()=>{
  const {boxContact}=await load('world/collision');
  const {VehicleBody}=await load('world/vehiclePhysics');
  const {sim,cam,place,check}=await trafficScene(2);
  const [a,b]=sim.cars, left=new VehicleBody(), right=new VehicleBody();
  sim.routes.pick=from=>sim.routes.choices(from).sort((a,b)=>b.dot-a.dot)[0];
  for (const [type,other,fps,far] of [['sedan','suv',20,0],['suv','van',30,0],['van','sedan',20,58],['scooter','suv',60,0]]) {
    sim.clear();
    place(a,type,1096,22,6);
    place(b,other,1096,102,6,-1);
    const x=(a.x+b.x)/2+far,z=(a.z+b.z)/2;
    cam.position.set(x,a.y+5,z);
    for (let i=0;i<26*fps && (a.hs<86 || b.hs>38);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(a); check(b);
      assert.ok(!boxContact(left.setTraffic(a.type,a,a.yaw,a.v),right.setTraffic(b.type,b,b.yaw,b.v)),type+' 会车重叠');
    }
    assert.ok(a.hs>=86 && b.hs<=38,type+' 和 '+other+' 会车后未驶离 '+[a.hs,b.hs]);
  }
});

test('横向等灯车辆在车道之外，互相等待也不会把旧红灯传给整队车',async ()=>{
  const { TrafficGaps }=await load('world/trafficGaps');
  const gaps=new TrafficGaps(), a={on:true,type:'sedan',x:0,y:0,z:0,v:0,yaw:0,seed:0};
  const b={...a,x:5,z:7,yaw:-Math.PI/2,seed:1,red:true};
  const block={...b,r:1,vx:0,vz:0,car:b};
  assert.equal(gaps.follow(a,0,1,[block]).lead,Infinity);
  b.x=block.x=1;
  assert.ok(gaps.follow(a,0,1,[block]).lead<6);
  a.waiting=b; b.waiting=a; b.yaw=0;
  assert.equal(gaps.queued(a),true);
  b.red=false; b.queued=true;
  assert.equal(gaps.queued(a),false);
  assert.equal(gaps.queued(b),false);
});

test('跨地图边界的路段保留在界内，同一节点不把车瞬间接到另一个位置',()=>{
  const city=City.from(...mapFiles(),false), nodes=new Map();
  const [x0,z0,x1,z1]=city.bounds;
  for (const r of city.roads) {
    for (let i=0;i<r.p.length;i+=2) {
      const x=r.p[i],z=r.p[i+1];
      if (x<x0-.001 || x>x1+.001 || z<z0-.001 || z>z1+.001) assert.fail('道路越界 '+r.id);
    }
    for (let i=0;i<r.n.length;i+=2) {
      const index=r.n[i]*2, key=r.n[i+1], x=r.p[index], z=r.p[index+1];
      const p=nodes.get(key);
      if (p) assert.ok(Math.hypot(x-p[0],z-p[1])<.01,'节点错接 '+key);
      else nodes.set(key,[x,z]);
    }
  }
});

test('小学路支路的后车在掉头区外等候，两车顺序完成掉头并驶离',async ()=>{
  const {sim,cam,place,check}=await trafficScene(2);
  const [a,b]=sim.cars;
  sim.routes.pick=from=>sim.routes.choices(from).sort((a,b)=>b.dot-a.dot)[0];
  for (const [fps,far] of [[20,0],[30,70],[60,0]]) {
    sim.clear();
    place(a,'sedan',1156,97,4);
    place(b,'suv',1156,84,5);
    const x=a.x+far,z=a.z;
    let waited=false;
    cam.position.set(x,a.y+6,z);
    for (let i=0;i<32*fps && (b.dir>0 || b.hs>95);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(a); check(b);
      if (a.reversal && b.v<.3) waited=true;
      assert.ok(!a.reversal || !b.reversal,'两车同时占用掉头区');
    }
    assert.ok(waited && a.dir<0 && b.dir<0 && b.hs<=95,'未能依次驶离 '+[a.hs,b.hs]);
  }
});

test('岸湾一街有多条车道，绕行临停车时不会为对面停车而转上人行道',async ()=>{
  const {sim,cam,place,check,nav}=await trafficScene(1);
  const c=sim.cars[0];
  sim.routes.pick=from=>sim.routes.choices(from).sort((a,b)=>b.dot-a.dot)[0];
  for (const [type,fps] of [['sedan',20],['suv',30],['taxi',60]]) {
    sim.clear();
    place(c,type,4012,152,7,-1,1);
    for (let i=0;i<26*fps && c.hs>54;i++) {
      const {x,y,z}=c;
      cam.position.set(x,y+4,z);
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(c);
      const p=nav.pose(c.e.r,c.hs,c.dir,0,{});
      const side=(c.z-p.z)*p.ux-(c.x-p.x)*p.uz;
      assert.ok(side>0 && side<c.e.r.w/2-.8,'离开本方向车道 '+side);
    }
    assert.ok(c.hs<=54,'绕行后未通过');
  }
});

test('两车交汇的帧首和帧尾没有重叠，也要检查车角在帧中的相交',async ()=>{
  const {sweptBoxes,boxContact}=await load('world/collision');
  const a={x:-2.1,z:1.85,ux:0,uz:1,hl:1,hw:1};
  const b={...a,x:0,z:0};
  assert.equal(boxContact(a,b),false);
  assert.equal(boxContact({...a,x:-1.85,z:2.1},b),false);
  assert.equal(sweptBoxes(a,b,.25,.25),true);
  assert.equal(sweptBoxes(a,b,.25,.45),false);
  assert.equal(sweptBoxes(a,b,0,0),false);
});

test('玩家车辆可以在停车场窄弯三把掉头，也可以低速转入斜向支路',async ()=>{
  const {city,sim,solids,place,nav}=await trafficScene();
  const player=new Player({city,solids},sim,randomLook(makeRng(123)));
  const car=new Ride('car','sedan',0xffffff);
  // 低速打满方向，转向半径约 4.27 米。每次换挡均刹停，方向盘和车轮由真实底盘控制。
  const radius=4.27, a=Math.acos((radius-2.2)/(2*radius));
  for (const [id,s,legs,out,station,dir] of [
    [13980,55.17,[[a,1],[2*a-Math.PI,-1],[a,1]],14005,17.97,1],
    [25035,2.5,[[1.935,-1]],25034,4.12,-1],
  ]) {
    place(sim.cars[0],'sedan',id,s,0);
    const q=nav.pose(city.roads[id],s,1,.95,{});
    car.pos.set(q.x,sim.yAt(q,q.x,q.z),q.z);
    car.pitch=car.bank=0;
    car.yaw=Math.atan2(q.ux,q.uz);
    player.mount(car);
    for (const [arc,turn] of legs) {
      let remain=Math.abs(arc)*radius;
      for (let i=0;i<1600;i++) {
        const {x,y,z}=player.pos;
        const brake=remain<player.speed**2/19+.005;
        const pedal=i<68 || brake || Math.abs(player.speed)>=1.32 ? 0 : Math.sign(arc);
        const hit=player.drive(1/120,-turn,pedal,brake||i<68,0);
        assert.ok(!hit && !player.body.damage && Math.abs(player.pos.y-y)<.02,'撞墙或跳层 '+id);
        remain-=Math.hypot(player.pos.x-x,player.pos.z-z);
        if (brake && !player.speed) break;
      }
      assert.ok(remain<.02 && !player.speed,'未完成弧段 '+id);
    }
    const goal=nav.pose(city.roads[out],station,dir,.95,{});
    assert.ok(Math.hypot(player.pos.x-goal.x,player.pos.z-goal.z)<1,'未驶入目标车道 '+id);
    assert.ok(Math.cos(player.yaw-Math.atan2(goal.ux,goal.uz))>.97,'出弯方向不正确 '+id);
  }
});

test('宝安大道主辅路同向驶离地图，支路车辆不在汇入口前误掉头',async ()=>{
  const {sim,cam,place,check,nav}=await trafficScene();
  const c=sim.cars[0];
  place(c,'taxi',1093,60,6,-1);
  sim.routes.pick=from=>sim.routes.choices(from).sort((a,b)=>b.dot-a.dot)[0];
  const out=nav.edgesOf(1024).at(-1);
  assert.equal(out.n1,nav.edgesOf(1036).at(-1).n1);
  let moved=0;
  for (let i=0;i<820 && c.on;i++) {
    const {x,y,z}=c;
    cam.position.set(x,y+5,z);
    sim.update(.05,i*.05,x,z,cam,[]);
    if (c.on) check(c);
    assert.ok(!c.reversal && c.v>=0,'在汇入口前掉头');
    moved+=Math.hypot(c.x-x,c.z-z);
  }
  const end=nav.pose(out.r,out.s1,1,c.off,{});
  assert.ok(!c.on && c.e===out && moved>170 && Math.hypot(c.x-end.x,c.z-end.z)<1,'车辆应开到路端才离场');
});

test('学苑大道附近的短支路先让回程车驶出，再让下一辆车进去掉头',async ()=>{
  const {sim,cam,place,check}=await trafficScene(2);
  const [a,b]=sim.cars;
  sim.routes.pick=from=>{
    const turns=sim.routes.choices(from);
    return turns.find(t=>t.e.r.id===23204 && t.dir===(from===b && from.e.r.id===23284 ? -1 : 1))
      ?? turns.sort((a,b)=>b.dot-a.dot)[0];
  };
  place(a,'sedan',23204,10,3);
  place(b,'suv',23284,23,5,-1);
  const x=a.x,z=a.z;
  cam.position.set(x,a.y+6,z);
  let entered=false, reversed=false;
  for (let i=0;i<700 && !(reversed && b.hs>32 && b.dir===1);i++) {
    sim.update(.05,i*.05,x,z,cam,[]);
    check(a); check(b);
    if (b.e.r.id===23204 && b.dir===-1) {
      entered=true;
      assert.ok(a.hs>25,'回程车辆还没有驶离');
    }
    if (entered && b.dir===1) reversed=true;
  }
  assert.ok(entered && reversed && b.hs>32,'第二辆车应完成掉头并驶离');
});

test('学苑大道斜接的路端按外侧车道实际位置给掉头留下空间',async ()=>{
  const {sim,nav,cam,place,check}=await trafficScene();
  const c=sim.cars[0];
  for (const type of ['sedan','scooter','suv','taxi','bus']) {
    sim.clear();
    place(c,type,23254,538,6,1,1);
    const end=nav.pose(c.e.r,c.e.s1,1,0,{});
    let entered=false;
    for (let i=0;i<480 && c.dir===1;i++) {
      const {x,y,z}=c;
      cam.position.set(x,y+6,z);
      sim.update(.05,i*.05,x,z,cam,[]);
      check(c);
      if (c.reversal) entered=true;
      const along=(end.x-c.x)*end.ux+(end.z-c.z)*end.uz;
      assert.ok(along>0,type+' 车心驶过路端');
    }
    assert.ok(entered && c.dir<0,type+' 未掉头');
    const p=nav.pose(c.e.r,c.hs,c.dir,c.off,{});
    assert.ok(Math.hypot(c.x-p.x,c.z-p.z)<.8,type+' 回程里程和车身位置不一致');
  }
  // 这里有一条厢式车可通行的服务道路，它会继续转入支路。
  sim.clear();
  place(c,'van',23254,538,6,1,1);
  for (let i=0;i<400 && (c.e.r.id===23254 || c.hs<8);i++) {
    const {x,y,z}=c;
    cam.position.set(x,y+6,z);
    sim.update(.05,i*.05,x,z,cam,[]);
    check(c);
    assert.ok(!c.reversal,'厢式车不应在仍可通行时掉头');
  }
  assert.equal(c.e.r.id,23205);
  assert.ok(c.hs>=8);
});

test('广深沿江高速渐宽段连续设防，中山园路辅路的白线处没有桥板横切', async () => {
  const { Nav } = await load('world/nav'), { deckMesh } = await load('world/tilegen');
  const { deckHeight, lineOffset } = await load('world/roadShape');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const a = city.roads[258], b = city.roads[5532], from = a.spans.at(-1), to = b.spans[0];
  const ids = city.decks.flatMap((d,i)=>d.road===a.id || d.road===b.id ? [i] : []);
  const solids = new Solids(city);
  solids.addBarriers(deckMesh(city,ids,0,0).barriers);
  for (const sign of [-1,1]) {
    const u = sign>0 ? from.b1 : from.b0, v = sign>0 ? to.a1 : to.a0;
    near(Math.hypot(u[0]-v[0],u[1]-v[1],u[2]-v[2]),0,.001);
    const edge = (r,i,s) => nav.pose(r,s,1,lineOffset(r,i,sign*(r.w/2-.32)),{});
    const lhs = edge(a,a.p.length/2-1,a.len), rhs = edge(b,0,0);
    near(Math.hypot(lhs.x-rhs.x,lhs.z-rhs.z),0,.001);
    const len = Math.hypot(v[0]-to.a[0],v[2]-to.a[2]);
    for (let dx=-2; dx<=2; dx+=.5) {
      const x = v[0]+dx*(to.b[0]-to.a[0])/to.L-.16*(v[0]-to.a[0])/len;
      const z = v[2]+dx*(to.b[2]-to.a[2])/to.L-.16*(v[2]-to.a[2])/len;
      assert.ok(solids.push({x,z},v[1],.3));
    }
  }
  const main = city.roads[20101].spans, ramp = city.roads[20206];
  for (let s=344; s<=354; s++) {
    const q = nav.pose(ramp,s,1,-2.18,{});
    const y = main.map(d=>deckHeight(d,q.x,q.z)).find(v=>v!==null);
    assert.ok(y!==undefined);
    near(y,q.y,.12);
  }
});

test('低桥下的岸墙和路缘不冒出车道，桥外石岸仍接到人行道', async () => {
  const { WALL } = await load('world/tilegen'), { CURB } = await load('world/city');
  const { deckHeight } = await load('world/roadShape');
  const city = City.from(...mapFiles(),false);
  // 临海大道、梦海大道贴近河岸的低桥，以及南坪快速的引道。
  for (const [x,z,river] of [[-4722.17,-1349.54,true],[-4207.33,-1785.28,true],[3264.78,-4719.83,false]]) {
    const t = city.tileOf(x,z), { pos:p, surf } = buildTile(city,t).ground;
    const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
    let below = 0, outside = 0;
    for (let i=0; i<surf.length; i++) {
      if (surf[i]!==WALL.bank && surf[i]!==WALL.curb) continue;
      // 岸墙四边形的第三、第四个点为顶边，长边中间也不能从桥面穿出。
      const a = i*3+6, b = a+3;
      const n = Math.ceil(Math.hypot(p[b]-p[a],p[b+2]-p[a+2])/.4);
      for (let j=.5; j<n; j++) {
        const u = ox+p[a]+(p[b]-p[a])*j/n, v = oz+p[a+2]+(p[b+2]-p[a+2])*j/n;
        const y = p[a+1]+(p[b+1]-p[a+1])*j/n;
        const ground = city.ground(u,v), bridge = city.deckAt(u,v,ground);
        if (bridge && bridge.floor) {
          assert.ok(y<=deckHeight(bridge,u,v)+.002,`道路 ${bridge.road} 在 ${u},${v} 有凸起`);
          if (surf[i]===WALL.bank && Math.hypot(x-u,z-v)<1) below++;
        } else if (surf[i]===WALL.bank && Math.abs(y-ground-CURB)<.001) outside++;
      }
      i+=3;
    }
    if (river) assert.ok(below>0 && outside>0);
  }
});

test('未标注的车道数沿同一条路推断，已有标注和分方向车道不被改写', async () => {
  const { assignLanes, taggedLanes, roadWidth } = await import('../tools/road-lanes.mjs');
  let x = 0, node = 0;
  const road = (lanes,length=200,o={}) => {
    const r = {highway:'primary',name:'甲路',oneway:true,n:[node,node+1],p:[[x,0],[x+length,0]],lanes,...o};
    x += length; node++;
    return r;
  };
  const chain = [road(4),road(0),road(0),road(2)];
  x += 500; node += 5;
  const alone = [
    road(0,200,{name:'乙路',highway:'tertiary'}),road(0,200,{name:'丙路',highway:'secondary',oneway:false}),
    road(0,200,{name:'',highway:'service',oneway:false}),
  ];
  assignLanes([...chain,...alone]);
  // 展宽位置未知时取窄的一侧。
  assert.deepEqual(chain.map(r=>r.lanes),[4,2,2,2]);
  assert.deepEqual(alone.map(r=>r.lanes),[2,2,1]);
  for (const r of [...chain,...alone]) near(r.width,roadWidth(r),1e-9);

  // 两条对向单行线只隔 7 米：不减车道，只压缩推断路段的宽度。
  const a = {highway:'primary',name:'丁路',oneway:true,n:[90,91],p:[[0,900],[300,900]],lanes:0};
  const b = {...a,n:[92,93],p:[[300,907],[0,907]]};
  assignLanes([a,b]);
  assert.equal(a.lanes,3);
  assert.ok(a.width>=9.6 && a.width<roadWidth(a));

  assert.deepEqual(taggedLanes({lanes:'3','lanes:forward':'1','lanes:backward':'2'},'residential',false),
    {lanes:3,ahead:1,oneway:false});
  // 两个方向之和与总数相符时，单行是误标；不符时只采信总数。
  assert.equal(taggedLanes({lanes:'5','lanes:forward':'3','lanes:backward':'2'},'secondary',true).oneway,false);
  assert.deepEqual(taggedLanes({lanes:'1','lanes:forward':'1','lanes:backward':'1'},'service',false),{lanes:1,ahead:0});
  assert.deepEqual(taggedLanes({lanes:'32'},'trunk',true),{lanes:3,ahead:3});
});

test('车流、中线和停止线使用同一份分方向车道数', async () => {
  const { Traffic } = await load('world/traffic'), { laneLines } = await load('world/tilegen');
  const { laneCount } = await load('world/roadShape');
  const driver = Traffic.prototype;
  for (const [lanes,ahead,oneway,want] of [[3,1,false,[1,2]],[3,2,false,[2,1]],[3,undefined,false,[2,1]],
    [5,3,false,[3,2]],[2,undefined,false,[1,1]],[4,undefined,false,[2,2]],[1,undefined,false,[1,1]],[3,undefined,true,[3,0]]]) {
    const r = {kind:4,w:lanes*3.3+.6,lanes,ahead,oneway};
    assert.deepEqual([laneCount(r,1),laneCount(r,-1)],want);
    const lines = laneLines(r), middle = lines.filter(([s,,c])=>c[2]<100 && Math.abs(s)<r.w/2-.4).map(q=>q[0]);
    if (oneway || lanes<2) assert.equal(middle.length,0);
    else assert.ok(middle.length>0);
    const centers = [];
    for (const dir of oneway ? [1] : [1,-1]) for (let i=0; i<driver.lanes(r,dir); i++) {
      const at = dir*driver.laneOff(r,i,false,dir);
      for (const s of middle) assert.ok((at-s)*dir>.9,`${lanes} 车道的 ${dir} 方向越过中线`);
      if (lanes>1) for (const [s] of lines) assert.ok(Math.abs(at-s)>.9,'车辆骑线行驶');
      centers.push(at);
    }
    centers.sort((a,b)=>a-b);
    for (let i=1; i<centers.length && lanes>1; i++) near(centers[i]-centers[i-1],(r.w-.8)/lanes,1e-6);
  }
});

test('地图中的车道数与路宽相符，分方向车道保留到运行时', () => {
  const city = City.from(...mapFiles(),false);
  const drive = city.roads.filter(r=>r.kind<15 && r.kind!==8);
  for (const r of drive) {
    assert.ok(r.lanes>=1 && r.lanes<=7);
    assert.ok((r.w-.6)/r.lanes>=2.95,`道路 ${r.id} 的车道过窄`);
    if (r.ahead) assert.ok(!r.oneway && r.ahead<r.lanes);
  }
  const split = drive.filter(r=>r.name==='红木街' && r.lanes===3).map(r=>r.ahead).sort();
  assert.deepEqual(split,[1,2]);
  const joint = drive.find(r=>r.name==='打石二路' && r.lanes===5);
  assert.ok(joint && !joint.oneway && joint.ahead===3);
  // 单行的三级道路以两车道为主，不能退回到一条车道的默认值。
  const length = n => drive.filter(r=>r.kind===4 && r.oneway && r.lanes===n).reduce((s,r)=>s+r.len,0);
  assert.ok(length(2)>length(1)*5);
});

test('对向单行线路面重叠时，两条路在重叠正中合画一道双黄线', async () => {
  const { Nav } = await load('world/nav');
  const { divider, neighbors } = await load('world/roadOverlap');
  const city = City.from(...mapFiles(),false), nav = new Nav(city);
  const tiles = new Map();
  let checked = 0;
  for (const r of city.roads.filter(r=>r.name==='创业二路' && r.oneway && !r.deck)) {
    let s = 0;
    for (let i=0; i<r.p.length/2-1; i++) {
      const L = Math.hypot(r.p[i*2+2]-r.p[i*2],r.p[i*2+3]-r.p[i*2+1]), start = s;
      s += L;
      const middle = divider(city,neighbors(city,r,i),r,i);
      if (!middle || L<30 || start<40 || s>r.len-40) continue;
      const off = middle.at(.5);
      if (off===undefined) continue;
      assert.ok(off<-1.2 && off>-r.w/2+.3);
      const q = nav.pose(r,start+L/2,1,off,{});
      const t = city.tileOf(q.x,q.z);
      if (!tiles.has(t)) tiles.set(t,buildTile(city,t).marks);
      const ox = city.bounds[0]+t%city.nx*city.tile, oz = city.bounds[1]+Math.floor(t/city.nx)*city.tile;
      // 分界线两侧各一根黄线，正中留空。
      for (const [d,yellow] of [[-.14,true],[0,false],[.14,true]]) {
        const found = markAt(tiles.get(t),q.x-q.uz*d-ox,q.z+q.ux*d-oz);
        assert.equal(found,yellow,`道路 ${r.id} 在 ${q.x},${q.z} 偏 ${d} 米`);
      }
      checked++;
    }
  }
  assert.ok(checked>=4,String(checked));
});

/** 标线网格在某点是否为黄色 */
function markAt({pos,idx,index,col},x,z) {
  const tri = idx ?? index;
  for (let k=0; k<tri.length; k+=3) {
    const [a,b,c] = [tri[k]*3,tri[k+1]*3,tri[k+2]*3];
    const side = (i,j) => (pos[j]-pos[i])*(z-pos[i+2])-(pos[j+2]-pos[i+2])*(x-pos[i]);
    const u = side(a,b), v = side(b,c), w = side(c,a);
    if ((u>=0 && v>=0 && w>=0) || (u<=0 && v<=0 && w<=0)) if (col[a+2]<col[a]*.5) return true;
  }
  return false;
}

test('隐藏的人物不更新矩阵，重新显示时位置正确；影子材质按物体类型分开', async () => {
  const {skipHidden,staticGroup,splitDepth} = await load('engine/sceneGraph');
  const root = skipHidden(new Group()), person = new Group(), hand = new Group();
  person.add(hand);
  root.add(person);
  hand.position.x = 1;
  person.visible = false;
  person.position.x = 5;
  root.updateMatrixWorld();
  assert.equal(hand.matrixWorld.elements[12],0);
  person.visible = true;
  root.updateMatrixWorld();
  assert.equal(hand.matrixWorld.elements[12],6);
  // 街区装入时自己算一次，之后场景遍历不再碰它。
  const fixed = staticGroup(), tile = new Group();
  tile.position.x = 384;
  fixed.add(tile);
  root.add(fixed);
  tile.updateMatrixWorld(true);
  tile.position.x = 0;
  root.updateMatrixWorld(true);
  assert.equal(tile.matrixWorld.elements[12],384);

  const box = new BoxGeometry(), mat = new MeshBasicMaterial();
  const plain = new Mesh(box,mat), a = new InstancedMesh(box,mat,1), b = new InstancedMesh(box,mat,1), tinted = new InstancedMesh(box,mat,1);
  tinted.setColorAt(0,new Color());
  for (const m of [plain,a,b,tinted]) splitDepth(m);
  assert.equal(plain.customDepthMaterial,undefined);
  assert.equal(a.customDepthMaterial,b.customDepthMaterial);
  assert.notEqual(a.customDepthMaterial,tinted.customDepthMaterial);
});

test('寻路草稿反复使用不串线，提前查完挡路的楼也不改变路线', async () => {
  const { Nav } = await load('world/nav');
  const city = City.from(...mapFiles(),false), nav = new Nav(city), fresh = new Nav(city);
  const trips = [[-1748,-1485,900,1300,'car'],[603,-500,-2400,-1500,'bike'],[-1748,-1485,-900,-600,'foot']];
  const first = trips.map(t => nav.route(...t));
  assert.ok(first.every(r => !r.direct && r.pts.length > 5));
  for (let i = 0; i < 3; i++) fresh.scout(1);
  fresh.scout(Infinity);
  assert.deepEqual([...trips].reverse().map(t => fresh.route(...t)).reverse(),first);
  assert.deepEqual(trips.map(t => nav.route(...t)),first);
});

test('黑场等目的地街区装完再揭开，一直装不完时到上限也会揭开', async () => {
  const {UI} = await load('ui/ui');
  const run = async ready => {
    const on = new Set(), waits = [];
    const ui = {fadeEl:{classList:{add:c=>on.add(c),remove:c=>on.delete(c)}},suspend(){},resume(){},busy:false,
      wait:async ms=>{assert.ok(on.has('on'));waits.push(ms);}};
    await UI.prototype.fade.call(ui,'到站',()=>{},250,ready);
    assert.ok(!on.has('on'));
    return waits;
  };
  assert.deepEqual(await run(),[380,250]);
  assert.deepEqual(await run(()=>true),[380,250]);
  let left = 3;
  assert.deepEqual(await run(()=>!left--),[380,250,30,30,30]);
  assert.equal((await run(()=>false)).reduce((a,b)=>a+b),380+250+1500);
});

test('路面旧化层贴着车道铺，盲道只落在人行道上，类别和坐标都有效', async () => {
  const { WEAR } = await load('world/tilegen');
  const city = City.from(...mapFiles(),false), t = city.tileOf(262,951), tile = buildTile(city,t);
  const { pos, uv, fa, idx } = tile.wear;
  assert.ok(idx.length>300);
  let paving = 0;
  for (let i=0; i<pos.length/3; i++) {
    const [x,y,z] = pos.subarray(i*3,i*3+3), [w,lanes,seed,kind] = fa.subarray(i*4,i*4+4);
    assert.ok(x>=-.001 && z>=-.001 && x<=city.tile+.001 && z<=city.tile+.001 && Number.isFinite(y));
    assert.ok(w>0 && lanes>=1 && seed>=0 && seed<=1 && Number.isFinite(uv[i*2]));
    // 弯道外侧按斜接点略微放宽
    assert.ok(Math.abs(uv[i*2+1])<=w/2*1.55+.01,`偏离中线 ${uv[i*2+1]}，路宽 ${w}`);
    if (kind===WEAR.tactile) paving++;
  }
  assert.ok(paving>40);
  // 每个盲道三角形的重心都在人行道栅格上，比车道高一级路缘
  const n = city.tile;
  for (let k=0; k<idx.length; k+=3) {
    const v = [idx[k],idx[k+1],idx[k+2]];
    if (fa[v[0]*4+3]!==WEAR.tactile) continue;
    const at = a => (pos[v[0]*3+a]+pos[v[1]*3+a]+pos[v[2]*3+a])/3;
    const x = at(0), z = at(2);
    assert.equal(tile.raster[Math.min(n-1,Math.floor(z))*n+Math.min(n-1,Math.floor(x))],Surf.Walk);
    near(at(1)-city.ground(x+city.bounds[0]+t%city.nx*n,z+city.bounds[1]+Math.floor(t/city.nx)*n),.164,.03);
  }
});

test('导向箭头画在各自车道内，整枚位于停止线之前', async () => {
  const { laneArrows, junctionCuts } = await load('world/tilegen');
  const { laneEdges, laneCount } = await load('world/roadShape');
  const city = City.from(...mapFiles(),false);
  let checked = 0;
  for (const r of city.roads) if (r.kind<=4) for (const q of laneArrows(city,r)) {
    let start = 0;
    for (let i=0; i<q.i; i++) start += Math.hypot(r.p[i*2+2]-r.p[i*2],r.p[i*2+3]-r.p[i*2+1]);
    const tail = start+q.s, tip = tail+q.dir*6;
    assert.ok(Math.min(tail,tip)>3.9 && Math.max(tail,tip)<r.len-3.9);
    assert.ok(junctionCuts(city,r).some(([a,b]) => { const d = q.dir>0 ? a-tip : tip-b; return d>6 && d<21; }));
    const lanes = Array.from({length:laneCount(r,q.dir)},(_,i)=>laneEdges(r,q.dir,i));
    const lane = lanes.find(([a,b])=>q.off>a && q.off<b);
    assert.ok(lane);
    for (const part of q.shape) for (const [a,b] of part) {
      assert.ok(a>=0 && a<=6);
      assert.ok(q.off+b>lane[0]+.1 && q.off+b<lane[1]-.1,`道路 ${r.id} 的箭头压线`);
    }
    checked++;
  }
  assert.ok(checked>1000,String(checked));
});

test('厢式车和公交的车轮着地、车牌朝外，风挡没有被车身挡住，外形不超出碰撞尺寸', async () => {
  const { van, distantVan } = await load('world/van');
  const { bus } = await load('world/bus');
  const { carGeometry } = await load('world/vehicles');
  const { CAR_SIZE, VAN_AXLES, BUS_AXLES } = await load('world/vehicleSize');
  const { driverSeat } = await load('actors/driving');
  const { Raycaster } = await import('three');
  for (const [type,shell,axles] of [['van',van(),VAN_AXLES],['bus',bus(),BUS_AXLES]]) {
    const [hl,hw,height]=CAR_SIZE[type], [paint,trim]=shell;
    const p=paint.attributes.position;
    for (let i=0;i<p.count;i++) {
      assert.ok(Math.abs(p.getX(i))<=hw+.01 && Math.abs(p.getZ(i))<=hl+.01,type);
      assert.ok(p.getY(i)>=.2 && p.getY(i)<=height+.01,type);
    }
    const feet=new Set(), all=carGeometry(type)[1].attributes.position;
    for (let i=0;i<all.count;i++) {
      assert.ok(all.getY(i)>=-1e-6);
      if (all.getY(i)<1e-6) feet.add(Math.sign(all.getX(i))+','+(all.getZ(i)>0 ? axles.front : axles.rear));
    }
    assert.equal(feet.size,4);
    const meshes=[paint,trim].map(g=>new Mesh(g,new MeshBasicMaterial())), {position,glow}=trim.attributes;
    for (const s of [-1,1]) {
      const id=s===1 ? 10 : 11, y=position.getY(glow.array.indexOf(id))-.07; // 首个顶点在牌面上沿
      const hit=new Raycaster(new Vector3(0,y,s*(hl+1)),new Vector3(0,0,-s)).intersectObjects(meshes)[0];
      assert.equal(hit.object,meshes[1]);
      assert.equal(glow.getX(hit.face.a),id,type);
    }
    // 从司机眼睛向前看，中间和左右都能直接看到路面。
    const seat=driverSeat(type), eye=new Vector3(seat.x,seat.y+.72,seat.z+.05);
    for (const [x,y] of [[0,0],[0,-.16],[-.3,-.05],[.16,-.02]]) {
      const hit=new Raycaster(eye,new Vector3(x,y,1).normalize()).intersectObjects(meshes);
      assert.equal(hit.length,0,type+' 视线 '+[x,y]);
    }
  }
  for (const g of distantVan()) {
    const p=g.attributes.position;
    for (let i=0;i<p.count;i++) assert.ok(Math.abs(p.getZ(i))<=2.72 && Math.abs(p.getX(i))<=.98 && p.getY(i)<=2.11);
  }
});

test('车门把手贴在车侧漆面上，拉门的手不会悬空', async () => {
  const { driverShell, frontHandle } = await load('world/sedan');
  const { profiles } = await load('world/carDesign');
  const { van } = await load('world/van');
  const { Raycaster } = await import('three');
  const check=(name,paint,h)=>{
    const ray=new Raycaster(new Vector3(2,h.y-.05,h.z),new Vector3(-1,0,0));
    const hit=ray.intersectObject(new Mesh(paint,new MeshBasicMaterial()))[0];
    assert.ok(hit && h.x-hit.point.x>-.012 && h.x-hit.point.x<.03,name+' '+(h.x-hit?.point.x));
  };
  for (const model of Object.keys(profiles)) check(model,driverShell(model)[0],frontHandle(model));
  check('van',van()[0],new Vector3(.949,.989,.612));
});

test('平台配色的电动车带保温箱，通勤车不带，远近切换保持一致', () => {
  const pool=new CarPool(['scooter'],8);
  for (const z of [4,100]) {
    pool.begin(new Vector3());
    for (const [i,color] of [0xf2c230,0x2a8fe0,0xf4f4f4,0x2b2f36].entries())
      pool.add('scooter',i,0,z,0,0,0,color,true,false,i+1);
    pool.end();
    const active=pool.group.children.filter(m=>m.visible);
    assert.deepEqual(active.map(m=>m.count),[2,2]);
    const [box,plain]=active.map(m=>{
      const p=m.geometry.attributes.position;
      let top=0;
      for (let i=0;i<p.count;i++) if (p.getZ(i)<-.5) top=Math.max(top,p.getY(i));
      assert.ok(p.count/3<2400);
      for (const lamp of [1,2]) assert.ok(m.geometry.attributes.glow.array.includes(lamp));
      return top;
    });
    assert.ok(box>1.2 && plain<.9);
  }
});

test('学苑大道双车道排队掉头，外侧轿车为正在换挡的公交留出车尾空间',async ()=>{
  for (const [fps,far] of [[60,0],[20,0],[30,70]]) {
    const {sim,cam,place,check}=await trafficScene(2);
    const [bus,car]=sim.cars;
    place(bus,'bus',23254,551,1.3);
    place(car,'sedan',23254,548,0,1,1);
    car.stuck=3;
    const x=bus.x+far,z=bus.z;
    cam.position.set(x,bus.y+5,z);
    let started=false;
    for (let i=0;i<36*fps && !(car.dir<0 && car.x>2894);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(bus); check(car);
      if (bus.reversal) {
        started=true;
        assert.notEqual(car.dodge?.sign,1,'轿车在公交换挡时钻入了掉头区');
      }
    }
    assert.ok(started && bus.dir<0 && car.dir<0 && car.x>2894,'公交和轿车都应完成掉头');
  }
});

test('学苑大道附近窄路会车，前方有路树时不能只看车心就向路外急转',async ()=>{
  for (const [fps,far] of [[20,0],[30,70]]) {
    const {sim,cam,place,check}=await trafficScene(2);
    const [a,b]=sim.cars;
    sim.routes.pick=from=>sim.routes.choices(from).sort((p,q)=>q.dot-p.dot)[0];
    // 对面车辆刚从临停车旁绕出。复现两车开始准备让行时的位置、前视里程与偏角。
    place(a,'sedan',23285,87.09,4.97,-1);
    place(b,'sedan',23285,83.45,5.09);
    Object.assign(a,{s:82.89,x:2613.13,z:-6844.53,yaw:.05,shift:-.27});
    Object.assign(b,{s:87.97,x:2615.37,z:-6840.06,yaw:-3.21,shift:.06});
    const x=a.x+far,z=a.z;
    cam.position.set(x,a.y+5,z);
    for (let i=0;i<14*fps && a.z<-6828;i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(a); check(b);
      assert.ok(a.x>2611.9,'车辆冲过路缘');
    }
    assert.ok(a.z>=-6828 && b.z<-6853,'车辆应完成会车并回到各自车道');
  }
});

test('转入支路时，已在对向停止线外等灯的车不能挡住转弯车辆和后面的骑手',async ()=>{
  const {sim,cam,nav,place,check}=await trafficScene(3);
  const [a,b,rider]=sim.cars;
  sim.routes.pick=from=>sim.routes.choices(from).sort((p,q)=>q.dot-p.dot)[0];
  // 支路入口的实测姿态。车头尚未回正，沿当前朝向直行会对着红灯前的车辆。
  place(a,'sedan',23204,27.9,0);
  place(b,'sedan',23204,32.93,0,-1);
  place(rider,'scooter',23204,23.54,.81);
  Object.assign(a,{s:32.1,x:2728.53,z:-6874.37,yaw:1.03});
  Object.assign(b,{s:28.81,x:2733.07,z:-6869.39,yaw:-3.13,red:true});
  Object.assign(rider,{e:a.e,s:26.5,x:2729.09,z:-6878.74,yaw:.05});
  nav.stops=r=>r.id===23204 ? [[30.53,-1]] : [];
  const x=a.x,z=a.z;
  cam.position.set(x,a.y+5,z);
  for (let i=0;i<600 && rider.z<-6863;i++) {
    sim.update(1/60,i/60,x,z,cam,[]);
    check(a); check(b); check(rider);
    assert.ok(b.red && Math.abs(b.z+6869.39)<.1,'对向车应保持停车');
  }
  assert.ok(a.z>-6859 && rider.z>=-6863,'转弯车辆与骑手应在当前相位内驶出路口');
});

test('多车道末端连续有车掉头时，邻道久候的厢式车也应有机会转入支路',async ()=>{
  const {sim,cam,place,check}=await trafficScene(2);
  const [van,suv]=sim.cars;
  place(van,'van',23254,547.54,0);
  place(suv,'suv',23254,544.55,0,1,1);
  Object.assign(van,{s:553.02,x:2884.45,z:-6904.30,yaw:-1.57,stuck:10});
  Object.assign(suv,{s:549.12,x:2884.33,z:-6907.55,yaw:-1.57,stuck:4.97});
  const x=van.x,z=van.z;
  cam.position.set(x,van.y+5,z);
  let through=false,turned=false;
  for (let i=0;i<20*60 && !(suv.dir<0 && suv.x>2894);i++) {
    sim.update(1/60,i/60,x,z,cam,[]);
    check(van); check(suv);
    if (van.e.r.id===23205) through=true;
    if (suv.reversal) {
      assert.ok(through,'掉头车辆应先让久候的邻道车辆通过');
      turned=true;
    }
  }
  assert.ok(through && turned && suv.dir<0 && suv.x>2894,'厢式车和 SUV 都应驶离');
});

async function checkTurnCorners(type,roads,lanes) {
  const {sim,cam,place,check,nav}=await trafficScene();
  const {CAR_SIZE}=await load('world/vehicleSize');
  const {carSpeed}=await load('world/nav');
  const [hl,hw]=CAR_SIZE[type],c=sim.cars[0];
  for (const [id,dir] of roads) {
    const edges=nav.edgesOf(id), e=dir>0 ? edges.at(-1) : edges.find(t=>t.s1>30);
    const dist=Math.min(26,e.len-.01), s=dir>0 ? e.s1-dist : e.s0+dist;
    for (const lane of lanes) for (const [fps,far] of [[20,70],[30,70],[60,70],[20,0],[30,0],[60,0]]) {
      sim.clear();
      place(c,type,id,s,Math.min(carSpeed(e.r),type==='bus' ? 11 : 13,Math.sqrt(6.8*(dist-6))),dir,lane);
      const x=c.x+far,z=c.z;
      cam.position.set(x,c.y+5,z);
      let plan;
      const info=[type,id,dir,lane,fps,far].join('/');
      for (let i=0;i<fps*35 && c.dir===dir;i++) {
        sim.update(1/fps,i/fps,x,z,cam,[]);
        check(c);
        plan ??= c.reversal;
        if (!plan) continue;
        const side=(c.x-plan.x)*Math.cos(plan.yaw)-(c.z-plan.z)*Math.sin(plan.yaw)-plan.approach;
        const span=hl*Math.abs(Math.sin(c.yaw-plan.yaw))+hw*Math.abs(Math.cos(c.yaw-plan.yaw));
        const edge=Math.abs(side)+span-e.r.w/2;
        assert.ok(edge<=.001,info+' 车角扫过路缘 '+edge+' 米');
      }
      assert.ok(plan && c.dir===-dir,info+' 未完成掉头');
    }
  }
}

test('学苑大道和乾丰二路两侧车道的公交掉头时，前后角都留在路缘内',async ()=>{
  await checkTurnCorners('bus',[[23254,1],[23254,-1],[21557,1]],[0,1]);
});

test('厢式车在短路、斜接路口和 6.2 米窄路掉头时，换挡前后车角都在路缘内',async ()=>{
  await checkTurnCorners('van',[[10080,1],[22023,1],[15091,1],[15117,1],[1525,1],[1525,-1],[2005,-1]],[0]);
});

test('学苑大道公交开始倒车时，已超过公交掉头起点的邻道骑手也能退让',async ()=>{
  const {sim,cam,place,check}=await trafficScene(2);
  const [bus,bike]=sim.cars;
  for (const [fps,far] of [[60,0],[20,0],[30,70]]) {
    sim.clear();
    place(bus,'bus',23254,554.02,.2);
    place(bike,'scooter',23254,552.56,0);
    const x=bus.x+far,z=bus.z;
    cam.position.set(x,bus.y+5,z);
    let gaveWay=false;
    for (let i=0;i<fps*35 && !(bike.dir<0 && bike.x>2894);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(bus); check(bike);
      if (bus.reversal && bike.v<-.1) gaveWay=true;
    }
    assert.ok(gaveWay && bus.dir<0 && bike.dir<0 && bike.x>2894,'骑手应为公交车尾留出空间，随后两车都应驶离');
  }
});

test('邻道厢式车已来不及刹停时，准备掉头的骑手等它先转入支路',async ()=>{
  const {sim,cam,place,check,city}=await trafficScene(2);
  const {VAN_AXLES}=await load('world/vehicleSize');
  const [bike,van]=sim.cars;
  for (const [fps,far] of [[60,0],[20,0],[30,70]]) {
    sim.clear();
    place(bike,'scooter',23254,547.23,.69);
    place(van,'van',23254,547.31,1.27);
    Object.assign(bike,{s:550.47,x:2880.53,z:-6908.68,yaw:-1.57});
    Object.assign(van,{s:552.82,x:2884.67,z:-6904.29,yaw:-1.58,stuck:5.18});
    van.next=sim.routes.choices(van).find(o=>o.e.r.id===23205);
    const x=bike.x+far,z=bike.z;
    cam.position.set(x,bike.y+5,z);
    let passed=false;
    for (let i=0;i<fps*25 && !(passed && bike.dir<0 && bike.x>2894);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(van); check(bike);
      if (van.e.r.id===23205) {
        checkWheelSupport(city,van,VAN_AXLES);
        if (van.z>-6896) passed=true;
      }
    }
    assert.ok(passed && bike.dir<0 && bike.x>2894,'转入支路的厢式车和掉头的骑手应先后驶离');
  }
});

test('双向丁字桥的斜切口承托转弯后轮，高架入口的车辆要给车尾留足桥面',async ()=>{
  const {sim,city,nav}=await trafficScene();
  const edge=nav.edgesOf(9763)[0], p=nav.pose(edge.r,edge.s0,1,0,{});
  for (let i=-16;i<=16;i++) for (let j=-16;j<=16;j++) {
    const y=city.roadHeight(p.x+i*.1,p.z+j*.1,p.y);
    assert.ok(y!==null && Math.abs(y-p.y)<.04,'丁字桥面有缺口或台阶');
  }
  const ramp=nav.edgesOf(18845)[0];
  const s=sim.startInset(ramp,1,'van');
  assert.ok(s>2.7 && sim.startInset(edge,1,'van')===0);
  const q=nav.pose(ramp.r,s,1,0,{});
  assert.ok(city.roadHeight(q.x-q.ux*2.7,q.z-q.uz*2.7,q.y)!==null);
});

function checkWheelSupport(city,c,axles) {
  const ux=Math.sin(c.yaw),uz=Math.cos(c.yaw);
  for (const a of [axles.front,axles.rear]) for (const b of [-axles.halfTrack,axles.halfTrack]) {
    const x=c.x+a*ux+b*uz, z=c.z+a*uz-b*ux;
    assert.ok(city.surface(x,z)===Surf.Road || city.roadHeight(x,z,c.y)!==null,
      c.type+' 车轮离开道路 '+c.e.r.id+'，位置 '+x.toFixed(2)+' / '+z.toFixed(2));
  }
}

test('香庭二街的三角形路端比车身更短，车辆在进入前掉头并驶回原路',async ()=>{
  const {sim,cam,place,check,city}=await trafficScene();
  const {CAR_AXLES}=await load('world/vehicleSize');
  const c=sim.cars[0];
  for (const [type,fps,far,road] of [['suv',20,70,18849],['suv',60,0,18579],['taxi',30,0,18849],['sedan',60,0,18849]]) {
    sim.clear();
    place(c,type,18579,127,7);
    c.next=sim.routes.choices(c).find(v=>v.e.r.id===road);
    assert.ok(c.next);
    const x=c.x+far,z=c.z;
    cam.position.set(x,c.y+6,z);
    let reverse=false;
    for (let i=0;i<fps*25 && !(c.x<8785 && c.dir<0);i++) {
      sim.update(1/fps,i/fps,x,z,cam,[]);
      check(c);
      if (c.reversal) checkWheelSupport(city,c,CAR_AXLES);
      if (c.v<-.5) reverse=true;
    }
    assert.ok(reverse && c.e.r.id===18579 && c.dir<0 && c.x<8785);
  }
});

test('学苑大道和致远北路的折返弯，公交从两侧车道进入时轮胎都在路面上',async ()=>{
  const {sim,cam,place,check,nav,city}=await trafficScene();
  const {BUS_AXLES}=await load('world/vehicleSize');
  const c=sim.cars[0];
  for (const [id,to] of [[22649,22648],[23514,23513],[25814,25815]]) {
    for (const lane of [0,1]) for (const [fps,far] of [[60,0],[20,70]]) {
      sim.clear();
      const e=nav.edgesOf(id).at(-1);
      place(c,'bus',id,e.s1-26,11,1,lane);
      const x=c.x+far,z=c.z;
      cam.position.set(x,c.y+6,z);
      let reverse=false;
      for (let i=0;i<fps*34 && !(c.e.r.id===to && c.hs>24);i++) {
        sim.update(1/fps,i/fps,x,z,cam,[]);
        check(c);
        checkWheelSupport(city,c,BUS_AXLES);
        if (c.reversal) reverse=true;
      }
      assert.ok(reverse && c.e.r.id===to && c.hs>24);
    }
  }
});

test('滨海大道斜交梦海大道，等灯的车头不占交叉车道',async ()=>{
  const {sim,nav,cam,place,check}=await trafficScene(2);
  const [coast,dream]=sim.cars;
  const {Nav}=await load('world/nav');
  nav.stops=Nav.prototype.stops;
  sim.routes.pick=from=>sim.routes.choices(from).sort((a,b)=>b.dot-a.dot)[0];
  for (const start of [21,38]) {
    sim.clear();
    place(coast,'sedan',5795,322,4,1,0);
    place(dream,'suv',5755,12,5,1,2);
    const x=-4014,z=309.5;
    cam.position.set(x,coast.y+5,z);
    let a=false,b=false,stopped=0;
    for(let i=0;i<20*60 && !(a&&b);i++) {
      sim.update(.05,start+i/20,x,z,cam,[]);
      if (!a) check(coast);
      if (!b) check(dream);
      if (coast.x>-4007) a=true;
      if (dream.z>318) b=true;
      if (coast.red && !a && coast.v<.2) stopped=Math.max(stopped,coast.hs);
    }
    // 停止线在 332.19 米处，斜交路口车头需要提前给右侧驶入的车留出余量。
    assert.ok(stopped>325 && stopped<328,'停车位置过于靠近交叉车道');
    assert.ok(a && b,'两个方向都要驶出路口');
  }
});

test('窄路腾空时按来到路口的先后放行，不能总由数组里靠前的车抢先',async ()=>{
  const {sim,place}=await trafficScene(3);
  const [straight,side,leaving]=sim.cars;
  place(straight,'sedan',23204,32.95,0,-1);
  place(side,'sedan',23284,7.15,0,-1);
  place(leaving,'sedan',23204,11,4);
  const gates=sim.junctions;
  for (const c of [side,straight]) c.next=sim.routes.choices(c).find(t=>t.e===leaving.e);
  const gap=(c,time)=>gates.limit(c,time,Infinity,Infinity,sim.cars);
  gates.begin(0);
  assert.ok(gap(side,0)<1 && gap(straight,0)<1,'窄路尚未腾空，两车都应等候');
  leaving.on=false;
  gates.begin(.05);
  assert.ok(gap(straight,.05)<1,'虽先计算，后到的直行车仍应让行');
  assert.equal(gap(side,.05),Infinity);
});

test('孤立短路不生成反复掉头的车，附近无公交可走的道路也能生成其他车型',async t=>{
  const {sim,cam,nav,city}=await trafficScene(8);
  const random=Math.random;
  t.after(()=>{ Math.random=random; });
  Math.random=makeRng(4080);
  const e=nav.edgesOf(1519)[0];
  const {x,z}=nav.pose(e.r,e.s1-.1,1,0,{});
  sim.density=1;
  cam.position.set(x+3,city.ground(x,z)+6,z+6);
  cam.lookAt(x,cam.position.y-3,z);
  cam.updateMatrixWorld();
  for (let i=0;i<80;i++) sim.update(.05,i/20,x,z,cam,[]);
  assert.ok(sim.cand.some(u=>u===e),'仍应使用与路网相连的桥面');
  assert.ok(sim.cand.every(u=>u.r.id!==1521),'ACC-11 两头都没有机动车出口');
  assert.equal(sim.canSpawn('bus'),false);
  assert.ok(!sim.cars[1].on && sim.cars.slice(2).some(c=>c.on),'公交车后面仍能生成其他车辆');
  const main=nav.edgesOf(23254)[0];
  const next=nav.pose(main.r,main.s0+1,1,0,{});
  sim.candidates(next.x,next.z);
  assert.equal(sim.canSpawn('bus'),true,'回到大路后应重新允许生成公交');
});
