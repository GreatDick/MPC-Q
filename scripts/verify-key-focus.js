#!/usr/bin/env node
/** 验证：真实点击视频画面后，空格键仍能播放/暂停（mpv 子进程抢焦点的回归测试）。 */
const { spawn } = require('child_process');
const path = require('path');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..'); const PORT = 9269;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const user32=koffi.load('user32.dll');
const keybd_event=user32.func('void __stdcall keybd_event(uint8 bVk,uint8 bScan,uint32 dwFlags,uintptr_t dwExtraInfo)');
const mouse_event=user32.func('void __stdcall mouse_event(uint32 dwFlags,uint32 dx,uint32 dy,uint32 dwData,uintptr_t dwExtraInfo)');
const SetCursorPos=user32.func('bool __stdcall SetCursorPos(int X,int Y)');
async function cdp(ws,id,method,params){return new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error('timeout')),10000);const h=e=>{let m;try{m=JSON.parse(e.data)}catch(x){return}if(m.id!==id)return;clearTimeout(t);ws.removeEventListener('message',h);resolve(m.result&&m.result.result?m.result.result.value:m.result)};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}))})}
const ev=(ws,id,e)=>cdp(ws,id,'Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});
(async()=>{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
  const exe=process.env.MPCQ_EXE||path.join(ROOT,'node_modules/electron/dist/electron.exe');
  const cwd=process.env.MPCQ_CWD||ROOT;
  const args=(process.env.MPCQ_EXE?[]:['.']).concat([`--remote-debugging-port=${PORT}`,'--no-sandbox','--in-process-gpu','--use-angle=swiftshader']);
  const child=spawn(exe,args,{cwd,env,stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  try{
    let targets=[];for(let i=0;i<60;i++){try{targets=await fetch(`http://127.0.0.1:${PORT}/json`).then(r=>r.json());if(targets.some(t=>t.type==='page'))break}catch(e){}await sleep(400)}
    const page=targets.find(t=>t.type==='page'&&(t.url.includes('index.html')||t.url.endsWith('/')));
    const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
    for(let i=0;i<50;i++){if(await ev(ws,100+i,`!!(window.__mpcq&&window.__mpcq.player)`))break;await sleep(400)}
    await ev(ws,200,`window.mpcq.openFiles([${JSON.stringify(MEDIA)}],false)`);await sleep(2200);
    await ev(ws,201,`window.mpcq.mpv('seek',[0,'absolute','exact'])`);await sleep(250);
    await ev(ws,202,`window.mpcq.mpv('set_property',['pause',true])`);await sleep(250); const dbgRaw = await ev(ws,2021,`(async()=>JSON.stringify(await window.mpcq.debugLayout()))()`); console.log('HOOKS:', (dbgRaw||'').slice(0,200));
    const before=JSON.parse(await ev(ws,203,`JSON.stringify({pause:window.__mpcq.player.state.pause})`));
    const L=JSON.parse(await ev(ws,204,`JSON.stringify({x:window.screenX,y:window.screenY,r:(()=>{const r=document.getElementById('video-area').getBoundingClientRect();return{l:r.left,t:r.top,r:r.right,b:r.bottom}})()})`));
    const cx=Math.round(L.x+(L.r.l+L.r.r)/2), cy=Math.round(L.y+(L.r.t+L.r.b)/2);
    SetCursorPos(cx,cy);mouse_event(0x0002,0,0,0,0n);mouse_event(0x0004,0,0,0,0n);
    await sleep(500);
    keybd_event(0x20,0,0,0n);await sleep(70);keybd_event(0x20,0,2,0n);
    await sleep(800);
    const after=JSON.parse(await ev(ws,205,`JSON.stringify({pause:window.__mpcq.player.state.pause})`));
    const ok=before.pause===true&&after.pause===false;
    console.log(`${ok?'[PASS]':'[FAIL]'} 点击视频后空格键仍可暂停 -> before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    ws.close();child.kill();process.exit(ok?0:1);
  }catch(e){console.error(e.message,logs.slice(-2000));child.kill();process.exit(1)}
})();
