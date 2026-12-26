// 在独立的 Chromium 测试页内执行，使用项目开发版已有的调试入口。
// 此函数由 benchmark.mjs 序列化后通过本地调试协议调用，不能引用本文件外的闭包。
export async function sampleScene({scene, quality, frames, warmup, uncapped}) {
  const {g,w,input,pause,fresh} = window;
  const {Ride} = await import('/src/actors/player.ts');
  const {makeRng} = await import('/src/util/math.ts');
  const {weatherOf} = await import('/src/game/state.ts');
  const nextFrame = () => new Promise(r => requestAnimationFrame(r));
  const delay = ms => new Promise(r => setTimeout(r,ms));
  const p = g.player, r = g.engine.renderer, gl = r.getContext();
  // 无帧率限制时浏览器可提前提交几十帧。测量前清空预热队列，测量末尾等最后一帧
  // 的 GPU 命令完成。仅在边界插入同步点，不把正常的 CPU/GPU 并行变为逐帧串行。
  async function drain() {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    if (!fence) throw Error('GPU 同步点创建失败');
    try {
      gl.flush();
      const deadline = performance.now()+10000;
      for (;;) {
        await nextFrame();
        const status = gl.clientWaitSync(fence,0,0);
        if (status===gl.ALREADY_SIGNALED || status===gl.CONDITION_SATISFIED) return;
        if (status===gl.WAIT_FAILED || gl.isContextLost()) throw Error('GPU 同步失败');
        if (performance.now()>deadline) throw Error('等待 GPU 完成超时');
      }
    } finally { gl.deleteSync(fence); }
  }
  const random = Math.random;
  const reset = r.info.reset;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const queries = [];
  const bay = scene === 'bay', street = scene === 'street', drive = scene === 'drive', rain = scene === 'rain' || drive;
  pause(true);
  try {
    Math.random = makeRng(199);
    if (!g.running) await fresh();
    if (g.engine.quality !== quality) g.setQuality(quality);
    if (p.ride) p.dismount(true);
    if (g.car) { w.scene.remove(g.car.group); g.car.dispose?.(); g.car = null; }
    g.s.hour = street ? 9.21 : bay ? 18.53 : 21.1;
    g.s.day = 1;
    if (rain) {
      while (g.s.day < 366 && weatherOf(g.s.day,g.s.hour) !== 'rain') g.s.day++;
      if (g.s.day === 366) throw Error('没有找到雨天');
    }
    g.cam.pitch = .2;
    g.cam.dist = 4.6;
    g.cam.idle = 3;
    w.sky.weather = rain ? 'rain' : 'sunny';
    w.sky.rain = w.sky.wet.uWet.value = rain ? 1 : 0;
    w.sky.cloud = rain ? 1 : .12;
    g.setDest(null);
    g.s.quest = 14;
    const [x,z,yaw] = street ? [-1748.988119,-1485.272849,-1.295369814] :
      bay ? [943,1504,-1.7] : [603,-500,Math.PI+.016];
    await g.goTo(x,z,yaw);
    if (!bay && !street) {
      g.car = g.park(new Ride('car','sedan',0x7399b5), {x,z,yaw});
      p.mount(g.car);
    }
    const timeout = performance.now() + 60000;
    while (w.stats.pending || w.stats.regionsLeft || w.queue?.length) {
      if (performance.now() > timeout) throw Error('地图还没有加载完成');
      w.pumpTiles();
      await delay(12);
    }
    g.cam.yaw = yaw;
    g.cam.snap();
    g.cam.update(.05,input,p);
    w.time = 30;
    g.traffic.clear();
    g.peds.clear();
    g.blocks = [];
    Math.random = makeRng(500);
    const step = () => {
      if (bay) g.titleCam = {hour:18.53,a:1.1};
      g.frame(1/60);
      input.endFrame();
      g.titleCam = null;
    };
    for (let i=0; i<warmup; i++) { step(); await nextFrame(); }
    if (uncapped) await drain();
    if (drive) { input.keys.add('KeyW'); input.keys.add('ShiftLeft'); p.speed = 13; }
    // 主场景渲染会重新清零，合并此前已经提交的倒影和环境贴图工作。
    let extraCalls = 0, extraTriangles = 0;
    r.info.reset = () => {
      extraCalls += r.info.render.calls;
      extraTriangles += r.info.render.triangles;
      reset();
    };
    const cpu = [], gpu = [], frame = [], triangles = [], calls = [];
    if (ext) gl.getParameter(ext.GPU_DISJOINT_EXT);
    const start = await nextFrame();
    const realStart = performance.now();
    let last = start;
    for (let i=0; i<frames; i++) {
      reset();
      extraCalls = extraTriangles = 0;
      const q = ext && gl.createQuery();
      if (q) { gl.beginQuery(ext.TIME_ELAPSED_EXT,q); queries.push(q); }
      const t = performance.now();
      step();
      cpu.push(performance.now()-t);
      if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
      calls.push(extraCalls + r.info.render.calls);
      triangles.push(extraTriangles + r.info.render.triangles);
      const now = await nextFrame();
      frame.push(now-last);
      last = now;
    }
    if (uncapped) await drain();
    const elapsed = uncapped ? performance.now()-realStart : last-start;
    if (queries.length) {
      const deadline = performance.now()+2500;
      while (!gl.getQueryParameter(queries.at(-1),gl.QUERY_RESULT_AVAILABLE) && performance.now()<deadline)
        await nextFrame();
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        for (const q of queries) if (gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE))
          gpu.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
      }
    }
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('WebGL 报错或上下文丢失');
    const stats = a => {
      if (!a.length) return null;
      a.sort((x,y)=>x-y);
      return {
        median: +a[Math.floor(a.length/2)].toFixed(3),
        p95: +a[Math.floor(a.length*.95)].toFixed(3),
        mean: +(a.reduce((s,x)=>s+x,0)/a.length).toFixed(3),
      };
    };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      scene, quality:g.engine.quality, width:r.domElement.width, height:r.domElement.height, frames,
      renderer:debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
      fps:+(1000*frames/elapsed).toFixed(2), frameMs:stats(frame), submitMs:stats(cpu),
      gpuMs:gpu.length === frames ? stats(gpu) : null, gpuSamples:gpu.length, calls:stats(calls), triangles:stats(triangles),
      memory:r.info.memory, distance:+Math.hypot(p.pos.x-x,p.pos.z-z).toFixed(2),
      cars:g.traffic.cars.filter(c=>c.on).length, pedestrians:g.peds.list.filter(a=>a.on).length,
    };
  } finally {
    r.info.reset = reset;
    for (const q of queries) gl.deleteQuery(q);
    input.keys.clear();
    Math.random = random;
  }
}
