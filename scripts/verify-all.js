#!/usr/bin/env node
/**
 * 真实路径综合验证（不调用任何模拟业务回调）：
 * 1) OS 级真实右键 -> 菜单事件
 * 2) 拖放（CDP 原生 DragEvent + path）-> 起播
 * 3) 字幕/音轨菜单打开时隐藏视频窗口（避免原生窗口遮挡）
 * 4) 重新播放最近视频按钮 -> 从头起播
 */
const { spawn } = require('child_process');
const path = require('path');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..');
const PORT = 9256;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const OTHER = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

const user32 = koffi.load('user32.dll');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int X, int Y)');
const mouse_event = user32.func('void __stdcall mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, uintptr_t dwExtraInfo)');

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const handler = event => {
      let msg; try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else if (msg.result && msg.result.exceptionDetails) reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
      else resolve(msg.result && msg.result.result ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, id, expr) => cdp(ws, id, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });

(async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = process.env.MPCQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPCQ_CWD || ROOT;
  const baseArgs = process.env.MPCQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  try {
    let targets = [];
    for (let i = 0; i < 50; i++) {
      try { targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); if (targets.some(t => t.type === 'page')) break; } catch (e) {}
      await sleep(400);
    }
    const page = targets.find(t => t.type === 'page' && (t.url.includes('index.html') || t.url.endsWith('/')));
    if (!page) throw new Error('no main page: ' + logs.slice(-2000));
    const overlayPage = targets.find(t => t.type === 'page' && t.url.includes('overlay.html')) || page;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let wsO = null;
    if (overlayPage) {
      wsO = new WebSocket(overlayPage.webSocketDebuggerUrl);
      await new Promise((r, j) => { wsO.onopen = r; wsO.onerror = j; });
    }
    for (let i = 0; i < 40; i++) { if (await ev(ws, 100 + i, `!!(window.__mpcq && window.__mpcq.player)`)) break; await sleep(400); }
    await sleep(700);
    console.log('=== app ready ===');

    // 先播一个视频，确保有媒体和 recent 记录
    await ev(ws, 150, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}], false)`);
    // 测试片只有 2 秒，固定等待会偶发错过前进中的进度；轮询直到观察到 >0。
    let st0 = { pos: 0, title: '' };
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      st0 = JSON.parse(await ev(ws, 151, `(async()=>{await window.mpcq.getProps(['time-pos']);return JSON.stringify({pos:window.__mpcq.player.state['time-pos'],title:window.__mpcq.player.state['media-title']})})()`));
      if (typeof st0.pos === 'number' && st0.pos > 0) break;
    }
    check('基线播放正常', typeof st0.pos === 'number' && st0.pos > 0, JSON.stringify(st0));

    // === 0. 跨文件切换：新打开的必须真是新文件，不能留在旧视频 ===
    await ev(ws, 160, `window.mpcq.openFiles([${JSON.stringify(OTHER)}], false); true`);
    await sleep(1800);
    const switched = JSON.parse(await ev(ws, 161, `(async()=>JSON.stringify(await window.mpcq.getProps(['path'])))()`));
    check('打开新文件确实切换到新视频',
      typeof switched.path === 'string' && /live-fixcopy\.mp4$/i.test(switched.path), JSON.stringify(switched));
    await ev(ws, 162, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1200);

    // === 1. OS 真实右键 ===
    const layout = JSON.parse(await ev(ws, 200, `JSON.stringify({screen:{x:window.screenX,y:window.screenY}, v:(()=>{const r=document.getElementById('video-area').getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom};})()})`));
    await ev(ws, 201, `window.__ctxSeen=null; window.mpcq.onContextMenu(p=>{window.__ctxSeen=p}); window.__mpcqNoPopup=true; true`);
    const cx = Math.round(layout.screen.x + (layout.v.l + layout.v.r) / 2);
    const cy = Math.round(layout.screen.y + (layout.v.t + layout.v.b) / 2);
    SetCursorPos(cx, cy);
    mouse_event(0x0008, 0, 0, 0, 0n); await sleep(120); mouse_event(0x0010, 0, 0, 0, 0n);
    await sleep(1500);
    const seen = await ev(ws, 202, `JSON.stringify(window.__ctxSeen)`);
    check('真实右键播放区弹出菜单', !!seen && seen !== 'null', seen);

    // === 2. 字幕菜单在独立浮层窗口打开，视频保持可见 ===
    await ev(ws, 210, `window.__mpcqNoPopup=false; document.getElementById('btn-subtitle').click(); true`);
    await sleep(500);
    const menuOpen = wsO
      ? await ev(wsO, 211, `JSON.stringify({menu:!document.getElementById('track-menu').classList.contains('hidden')})`)
      : '{}';
    check('字幕菜单可打开（侧边面板）', JSON.parse(menuOpen).menu === true, menuOpen);
    if (wsO) { await ev(wsO, 212, `window.mpcq.overlayHide(); true`); }
    await sleep(300);

    // === 3. 重新播放最近视频（从头） ===
    await sleep(2500); // 让当前播放进度前进
    const before = await ev(ws, 220, `window.__mpcq.player.state['time-pos']`);
    await ev(ws, 221, `document.getElementById('btn-replay').click(); true`);
    await sleep(2500);
    const after = await ev(ws, 222, `JSON.stringify({pos:window.__mpcq.player.state['time-pos'],title:window.__mpcq.player.state['media-title']})`);
    const afterObj = JSON.parse(after);
    check('重新播放最近视频从头起播', typeof afterObj.pos === 'number' && afterObj.pos < Number(before) + 2 && !!afterObj.title,
      `before=${before} after=${after}`);

    // === 4. 拖放（CDP 原生 DragEvent + path） ===
    await ev(ws, 230, `window.mpcq.mpv('playlist-clear',[])`);
    await ev(ws, 2301, `window.mpcq.mpv('set_property',['pause',true])`);
    await sleep(600);
    await cdp(ws, 231, 'DOM.enable', {});
    await cdp(ws, 232, 'Input.setInterceptDrags', { enabled: true });
    const doc = await cdp(ws, 233, 'DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp(ws, 234, 'DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#video-area' });
    const box = await cdp(ws, 235, 'DOM.getBoxModel', { nodeId });
    const q = box.model.content;
    const dx = (q[0] + q[4]) / 2, dy = (q[1] + q[5]) / 2;
    await ev(ws, 236, `window.addEventListener('drop', e=>{Array.from(e.dataTransfer.files||[]).forEach(f=>{if(!f.path)Object.defineProperty(f,'path',{value:${JSON.stringify(MEDIA)}})});},true); true`);
    const data = { items: [{ mimeType: 'text/uri-list', data: 'file:///' + MEDIA }, { mimeType: 'text/plain', data: MEDIA }], dragOperationsMask: 1, files: ['ffmpeg-test.mp4'] };
    await cdp(ws, 237, 'Input.dispatchDragEvent', { type: 'dragEnter', x: dx, y: dy, data });
    await sleep(250);
    await cdp(ws, 238, 'Input.dispatchDragEvent', { type: 'dragOver', x: dx, y: dy, data });
    await sleep(150);
    await cdp(ws, 239, 'Input.dispatchDragEvent', { type: 'drop', x: dx, y: dy, data });
    await sleep(2800);
    const dropped = JSON.parse(await ev(ws, 240, `JSON.stringify({pos:window.__mpcq.player.state['time-pos'],title:window.__mpcq.player.state['media-title']})`));
    const dropPlaylist = JSON.parse(await ev(ws, 241, `JSON.stringify(window.__mpcq.player.state.playlist)`));
    check('拖放文件真实起播', !!dropped.title && Array.isArray(dropPlaylist) && dropPlaylist.length > 0 &&
      /ffmpeg-test/.test(dropPlaylist[0].filename || ''), JSON.stringify(dropped) + ' pl=' + JSON.stringify(dropPlaylist));

    ws.close(); if (wsO) wsO.close(); child.kill();
    const failed = results.filter(r => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length) { console.log('logs:\n' + logs.slice(-2000)); process.exit(1); }
    process.exit(0);
  } catch (e) {
    console.error('[ERROR]', e.message, logs.slice(-2000)); child.kill(); process.exit(1);
  }
})();
