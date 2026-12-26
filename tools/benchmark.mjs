// npm run benchmark -- --width=1920 --height=1080 --runs=3
// Node 22.13+，Chrome / Edge。默认启动独立的本地 Vite 服务和一次性浏览器目录。
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {createServer} from 'vite';
import {sampleScene} from './bench-page.mjs';

const {values:args} = parseArgs({options:{
  ...Object.fromEntries(['width','height','frames','warmup','runs','quality','scenes','port','out']
    .map(k=>[k,{type:'string'}])),
  uncapped:{type:'boolean',default:false},
}});
const number = (key,fallback,min,max) => {
  const v = Number(args[key] ?? fallback);
  if (!Number.isInteger(v) || v<min || v>max) throw Error('--'+key+' 范围为 '+min+' 到 '+max);
  return v;
};
const width = number('width',1280,320,7680), height = number('height',720,240,4320);
const frames = number('frames',180,10,3600), warmup = number('warmup',90,10,900);
const runs = number('runs',1,1,20), quality = args.quality ?? 'high';
const scenes = (args.scenes ?? 'street,rain,bay').split(',');
if (!['low','medium','high'].includes(quality)) throw Error('画质可选 low、medium、high');
if (!scenes.every(s=>['street','rain','bay','drive'].includes(s))) throw Error('场景可选 street、rain、bay、drive');
const root = resolve(import.meta.dirname,'..');
const chrome = [
  process.env.CHROME_BIN,
  ...[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap(p=>[join(p,'Google/Chrome/Application/chrome.exe'),join(p,'Microsoft/Edge/Application/msedge.exe')]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',
].find(p=>p && existsSync(p));
if (!chrome) throw Error('请将 CHROME_BIN 设为本机 Chrome 或 Edge 的可执行文件路径');
if (typeof WebSocket === 'undefined') throw Error('需要提供 WebSocket 的 Node.js，建议 Node 24');

const tmp = realpathSync(tmpdir());
const profile = mkdtempSync(join(tmp,'laishen-bench-'));
let server, browser, ws, fatal, nextId = 0;
const pending = new Map();
const fail = reason => {
  fatal ??= new Error(reason);
  for (const p of pending.values()) p.reject(fatal);
  pending.clear();
};
function send(method,params={}) {
  return new Promise((resolve,reject)=>{
    const id = ++nextId;
    pending.set(id,{resolve,reject});
    ws.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true,timeout:240000});
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(check,label) {
  const deadline = Date.now()+90000;
  do {
    if (fatal) throw fatal;
    const r = await check();
    if (r) return r;
    await delay(100);
  } while (Date.now()<deadline);
  throw Error('等待超时，'+label);
}
async function start() {
  let port;
  if (args.port) port = number('port',0,1,65535);
  else {
    server = await createServer({ root,configFile:false,logLevel:'error',
      server:{host:'127.0.0.1',port:0,hmr:false,watch:null} });
    await server.listen();
    port = server.httpServer.address().port;
  }
  browser = spawn(chrome, [
    '--headless=new','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
    '--disable-extensions','--disable-background-networking','--remote-debugging-port=0',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding','--force-device-scale-factor=1',
    // 仅用于比较渲染余量。默认保留浏览器的帧调度，避免把吞吐量当作实际显示帧率。
    ...(args.uncapped ? ['--disable-frame-rate-limit','--disable-gpu-vsync'] : []),
    '--window-size='+width+','+height,'--enable-gpu','--mute-audio','about:blank',
  ], {windowsHide:true,stdio:'ignore'});
  browser.on('error',e=>fail(e.message));
  browser.on('exit',()=>fail('测试浏览器已退出'));
  const file = join(profile,'DevToolsActivePort');
  const debugPort = await waitFor(()=>existsSync(file) && Number(readFileSync(file,'utf8').split(/\s/)[0]),'浏览器启动');
  const url = await waitFor(async()=>{
    const pages = await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();
    return pages.find(p=>p.type==='page')?.webSocketDebuggerUrl;
  },'本地测试页面');
  ws = new WebSocket(url);
  await new Promise((ok,no)=>{ws.onopen=ok; ws.onerror=no;});
  ws.onclose = ()=>fail('测试页面已关闭');
  ws.onmessage = e=>{
    const {id,method,result,error,params} = JSON.parse(e.data);
    if (method === 'Runtime.exceptionThrown') fail(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
      fail(params.args.map(a=>a.value ?? a.description).join(' '));
    if (!pending.has(id)) return;
    const p = pending.get(id);
    pending.delete(id);
    if (error) p.reject(new Error(error.message));
    else p.resolve(result);
  };
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:'+port+'/'});
  await delay(350);
  await waitFor(async()=>{
    try { return await evaluate('!!(window.pause && window.w && window.g && window.fresh)'); }
    catch (e) { if (!e.message.includes('context')) throw e; }
  },'游戏调试入口，仅支持本机开发版');
  await evaluate('window.pause(true)');
}
try {
  await start();
  const rows = [];
  for (let run=1; run<=runs; run++) for (const scene of scenes) {
    const options = {scene,quality,frames,warmup,uncapped:args.uncapped};
    const value = await evaluate('('+sampleScene.toString()+')('+JSON.stringify(options)+')');
    if (args.uncapped) value.uncapped = true;
    if (!rows.length) console.log(value.renderer,' '+value.width+'×'+value.height,quality,
      args.uncapped ? '尝试解除帧率限制' : '默认帧调度');
    if (value.gpuSamples > 0 && value.gpuSamples !== frames)
      console.warn(scene, '仅收到', value.gpuSamples, '/', frames, '帧 GPU 计时，本轮 GPU 统计留空');
    rows.push({run,...value});
    console.log(run,scene,value.fps+' fps','GPU',value.gpuMs?.median ?? '—','ms',
      '提交',value.submitMs.median,'ms','绘制',value.calls.median,'三角形',value.triangles.median);
  }
  if (runs > 1) {
    const median = values => {
      const a = values.filter(Number.isFinite).sort((x,y) => x-y);
      if (!a.length) return '—';
      const i = Math.floor(a.length/2);
      return a.length%2 ? a[i] : +((a[i]+a[i-1])*.5).toFixed(3);
    };
    console.log(runs+' 轮中位数，提交与 GPU 耗时单位为毫秒');
    console.table(scenes.map(scene => {
      const list = rows.filter(row => row.scene === scene);
      return {
        scene, fps:median(list.map(r => r.fps)), submit:median(list.map(r => r.submitMs.median)),
        gpu:median(list.map(r => r.gpuMs?.median)), gpuP95:median(list.map(r => r.gpuMs?.p95)),
        draws:median(list.map(r => r.calls.median)), triangles:median(list.map(r => r.triangles.median)),
      };
    }));
  }
  if (args.out) writeFileSync(args.out,JSON.stringify(rows,null,2)+'\n');
} finally {
  if (ws?.readyState === WebSocket.OPEN) {
    await Promise.race([send('Browser.close').catch(()=>{}), delay(1500)]);
    ws.close();
  }
  for (let i=0; browser?.exitCode===null && i<25; i++) await delay(100);
  if (browser?.exitCode === null) browser.kill();
  await server?.close();
  // 仅清理本次 mkdtemp 创建的目录，绝不访问常用浏览器的个人资料。
  if (existsSync(profile) && dirname(profile)===tmp && basename(profile).startsWith('laishen-bench-') && realpathSync(profile)===profile) {
    rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
