import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BoxGeometry, Color, Group, Matrix4, MeshBasicMaterial, Vector3 } from 'three';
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
const { MotionFx } = await load('world/motionFx');
const { InstanceBatch } = await load('world/instanceBatch');
const { bikeGeometry } = await load('actors/bike');
const { umbrellaGeometry } = await load('actors/umbrella');
const { Chassis, bikeBrake } = await load('actors/dynamics');
const { randomLook } = await load('actors/humanoid');
const { makeRng } = await load('util/math');
const { City, Surf } = await load('world/city');
const { pushBox, Solids } = await load('world/solids');
const { FootPath } = await load('world/footPath');
const { buildTile, massMesh } = await load('world/tilegen');
const { GlassView } = await load('world/glass');
const { Grass } = await load('world/trees');
const { sedan, alloyWheel } = await load('world/sedan');
const { CarPool, CAR_TYPES } = await load('world/vehicles');

function flatCity() {
  return {
    tile: 384, nx: 4, nz: 4, bounds: [-768, -768, 768, 768],
    resolve: () => false, heightAt: () => 0, ground: () => 0, surface: () => Surf.Road,
    deckAt: () => null, ray: () => 1,
  };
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
  const ch = new Chassis(), step = v => ch.step(1 / 120, v, -1, -1, false, false, 0, false, 0);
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
    for (let i = 0; i < 240; i++) assert.equal(ch.step(1 / 120, 0, 0, 0, false, false, 1, false, slope), 0);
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

test('高速撞墙不穿透，沿墙擦过不会按全部车速结算', () => {
  for (const headOn of [true, false]) {
    const p = actor(), hits = [];
    p.speed = 30;
    p.onCrash = v => hits.push(v);
    const axis = headOn ? 'z' : 'x';
    p.w.city.resolve = (q, y, r) => {
      const wall = headOn ? 5 : .91;
      if (q[axis] + r <= wall) return false;
      q[axis] = wall - r; return true;
    };
    for (let i = 0; i < 10; i++) p.update(.05, controls(0, 1), 0);
    if (headOn) {
      assert.ok(p.pos.z <= 5 - 2.38 + 1e-4 && p.speed < .2);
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

test('近远车共用实例池，切换细节不重复绘制，无非法几何数值', () => {
  const pool = new CarPool(CAR_TYPES, 8);
  pool.begin(new Vector3());
  for (const type of CAR_TYPES) {
    pool.add(type, 5, 0, 0, 0, 0, 0xff1010, true, true);
    pool.add(type, 99, 0, 0, 0, 0, 0x222222, false);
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

test('南头文化街青旅路口会绕开停放车辆与建筑，并在原路线接回目的地', () => {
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
  const edge = {x:x+Math.cos(yaw)*5.24,z:z-Math.sin(yaw)*5.24};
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
