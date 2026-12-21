#!/usr/bin/env node
/**
 * 验收播放区交互：
 *  1) 音量滑块点击后没有橙色焦点框
 *  2) 播放区滚轮真实调整音量
 *  3) 空闲双击：有播放历史重播最近文件，无历史才打开选择框（测试环境禁用原生对话框）
 *  4) 用户停止后双击重新播放上一个视频
 *  5) 播放中双击仍切换暂停
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..');
const PORT = 9295;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

const user32 = koffi.load('user32.dll');
const HWND = koffi.pointer('HWND', koffi.opaque());
const GetForegroundWindow = user32.func('HWND __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hWnd)');
function hwndOf(v) {
  if (Buffer.isBuffer(v)) return process.arch === 'x64' ? v.readBigUInt64LE(0) : BigInt(v.readUInt32LE(0));
  return BigInt(v);
}
function forceForeground(hwnd) { SetForegroundWindow(hwnd); }

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const handler = event => {
      let msg; try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result && msg.result.result !== undefined ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, id, expr) => cdp(ws, id, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
const jev = async (ws, id, expr) => { const raw = await ev(ws, id, expr); try { return JSON.parse(raw); } catch (e) { return {}; } };
async function openWs(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  return ws;
}
async function targetOf(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      const found = list.find(predicate);
      if (found) return found;
    } catch (e) { /* retry */ }
    await sleep(250);
  }
  return null;
}

(async () => {
  const env = { ...process.env, MPVQ_TEST_NO_DIALOG: '1' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = process.env.MPVQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPVQ_CWD || ROOT;
  const baseArgs = process.env.MPVQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  let ws;
  try {
    const target = await targetOf(t => t.type === 'page' && t.url.includes('index.html'));
    if (!target) throw new Error('main page missing: ' + logs.slice(-2000));
    ws = await openWs(target.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i++) {
      if (await ev(ws, 100 + i, `!!window.__mpvq && !!window.__mpvq.player`)) break;
      await sleep(300);
    }
    await sleep(700);
    const layout = await jev(ws, 110, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    const mainHwnd = BigInt(layout.parentHwnd || '0');

    // 1. 音量滑块焦点框
    const sliderPos = await jev(ws, 111, `JSON.stringify((()=>{const e=document.getElementById('volume');if(!e)return null;const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})())`);
    if (!sliderPos.x) throw new Error('volume slider missing');
    await cdp(ws, 112, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: sliderPos.x, y: sliderPos.y, button: 'left', clickCount: 1 });
    await cdp(ws, 113, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: sliderPos.x, y: sliderPos.y, button: 'left', clickCount: 1 });
    const focusState = await jev(ws, 114, `JSON.stringify((()=>{const e=document.getElementById('volume');const s=getComputedStyle(e);return{style:s.outlineStyle,width:s.outlineWidth,shadow:s.boxShadow}})())`);
    check('音量滑块点击后没有焦点方框',
      (focusState.style === 'none' || focusState.width === '0px') && (focusState.shadow === 'none' || !focusState.shadow),
      JSON.stringify(focusState));

    // 2. 空闲双击 -> 有历史重播最近文件，无历史打开选择视频分支
    async function doubleClick(id) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await ev(ws, id, `window.mpvq.focusMain(); true`);
        forceForeground(mainHwnd);
        await sleep(220);
        await ev(ws, id + 1, `window.mpvq.simulateDoubleClick(); true`);
        await sleep(700);
        const state = await jev(ws, id + 2, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
        if (state.native.stats && Number(state.native.stats.dblclick) > 0) return state;
      }
      return await jev(ws, id + 3, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    }
    const emptyProps = await jev(ws, 120, `(async()=>JSON.stringify(await window.mpvq.getProps(['path'])))()`);
    // 直接从配置读取历史，避免依赖渲染层接口在 CDP 上下文里的返回值。
    let hasHistory = false;
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA || '', 'MPV-Q', 'settings.json'), 'utf8'));
      hasHistory = Array.isArray(cfg.playback && cfg.playback.recentFiles) && cfg.playback.recentFiles.length > 0;
    } catch (e) { /* 首次运行时没有配置文件 */ }
    const expectedAction = hasHistory ? 'replay' : 'open';
    const emptyDbl = await doubleClick(121);
    if (hasHistory) await sleep(1600);
    check('空闲双击按播放历史重播最近文件或打开选择框',
      !emptyProps.path && emptyDbl.lastDoubleClickAction === expectedAction,
      `path=${JSON.stringify(emptyProps.path)} action=${emptyDbl.lastDoubleClickAction} hasHistory=${hasHistory} expected=${expectedAction} native=${JSON.stringify(emptyDbl.native && emptyDbl.native.stats)}`);

    // 3. 滚轮调音量（真实 OS 滚轮事件）
    await ev(ws, 130, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}],false); true`);
    await sleep(2500);
    let wheelOk = false, wheelDetail = '';
    for (let attempt = 0; attempt < 3 && !wheelOk; attempt++) {
      await ev(ws, 131, `window.mpvq.mpv('set_property',['volume',50]); true`);
      await ev(ws, 132, `window.mpvq.focusMain(); true`);
      forceForeground(mainHwnd);
      await sleep(220);
      await ev(ws, 133, `window.mpvq.simulateWheel(120); true`);
      await sleep(600);
      const st = await jev(ws, 134, `(async()=>{const p=await window.mpvq.getProps(['volume']);const d=await window.mpvq.debugLayout();return JSON.stringify({volume:p.volume,wheel:d.lastWheelAction})})()`);
      wheelOk = st.volume > 50 && String(st.wheel || '').endsWith(':up');
      wheelDetail = JSON.stringify(st) + ' attempt=' + (attempt + 1);
    }
    check('播放区滚轮向上增大音量', wheelOk, wheelDetail);

    // 4. 用户停止后播放键恢复三角图标，并双击重播最近视频
    await ev(ws, 139, `window.mpvq.mpv('set_property',['pause',false]); true`);
    await sleep(250);
    await ev(ws, 140, `document.getElementById('btn-stop').click(); true`);
    await sleep(600);
    const stoppedProps = await jev(ws, 141, `(async()=>JSON.stringify(await window.mpvq.getProps(['path'])))()`);
    const stoppedLayout = await jev(ws, 142, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    check('停止后没有正在播放的视频', !stoppedProps.path && stoppedLayout.stoppedByUser === true,
      `path=${JSON.stringify(stoppedProps.path)} stopped=${stoppedLayout.stoppedByUser}`);
    const stopIconState = await jev(ws, 147, `JSON.stringify((()=>{
      const play=document.querySelector('#btn-play .i-play');
      const pause=document.querySelector('#btn-play .i-pause');
      return {playHidden:play.classList.contains('hidden'),pauseHidden:pause.classList.contains('hidden'),state:document.getElementById('status-state').textContent};
    })())`);
    check('停止后播放键显示播放三角而不是暂停图标',
      stopIconState.playHidden === false && stopIconState.pauseHidden === true,
      JSON.stringify(stopIconState));
    const replayDbl = await doubleClick(143);
    await sleep(1800);
    const afterReplay = await jev(ws, 146, `(async()=>JSON.stringify(await window.mpvq.getProps(['path'])))()`);
    check('停止后双击重新播放上一个视频',
      replayDbl.lastDoubleClickAction === 'replay' && !!afterReplay.path,
      `action=${replayDbl.lastDoubleClickAction} path=${JSON.stringify(afterReplay.path)}`);

    // 5. 播放中双击切换暂停
    let pauseOk = false, pauseDetail = '';
    for (let attempt = 0; attempt < 3 && !pauseOk; attempt++) {
      await ev(ws, 150, `window.mpvq.mpv('set_property',['pause',true]); window.mpvq.mpv('seek',[0,'absolute','exact']); true`);
      await sleep(300);
      const st = await doubleClick(151);
      const p = await jev(ws, 154, `(async()=>JSON.stringify((await window.mpvq.getProps(['pause'])).pause))()`);
      pauseOk = st.lastDoubleClickAction === 'pause' && p === false;
      pauseDetail = `action=${st.lastDoubleClickAction} pause=${p}`;
    }
    check('播放中双击仍切换暂停', pauseOk, pauseDetail);
  } catch (e) {
    console.error('FATAL', e && e.stack || e);
    check('播放器交互验收完成', false, String(e && e.message || e));
  } finally {
    if (ws) ws.close();
    child.kill();
    const passed = results.filter(r => r.ok).length;
    console.log(`${passed}/${results.length} checks passed`);
    process.exit(passed === results.length ? 0 : 1);
  }
})();
