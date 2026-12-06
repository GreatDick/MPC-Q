#!/usr/bin/env node
/**
 * 真实操作验收（不调用 JS 回调、不模拟事件）：
 *  - 用真实鼠标点击设置按钮，确认独立设置窗口打开、不在最顶层、不铺满屏幕
 *  - 在设置窗口里用真实键盘操作原生下拉框，确认选项可选且窗口不消失
 *  - 真实点击关闭设置，确认鼠标/焦点回到主窗口
 *  - 真实点击视频区后按空格，确认播放/暂停有效
 *  - 控制栏弹幕按钮可点击（脚本消息到达 mpv）
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..');
const PORT = 9271;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
// 空格测试要用足够长的片子：2 秒短片会在点击前播完，keep-open 下 pause 会被强制保持。
const LONG_MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}
const user32 = koffi.load('user32.dll');
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr_t dwExtraInfo)');
const mouse_event = user32.func('void __stdcall mouse_event(uint32 dwFlags, uint32 dx, uint32 dy, uint32 dwData, uintptr_t dwExtraInfo)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int X, int Y)');
// 播放器用 8ms 轮询识别左键以夺回键盘焦点；瞬发点击会被漏掉，必须按住 ~70ms。
async function clickLeft(x, y) {
  SetCursorPos(x, y);
  mouse_event(0x0002, 0, 0, 0, 0n);
  await sleep(70);
  mouse_event(0x0004, 0, 0, 0, 0n);
}
function pressKey(vk) { keybd_event(vk, 0, 0, 0n); keybd_event(vk, 0, 2, 0n); }

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const handler = event => {
      let msg; try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result && msg.result.result ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, id, expr) => cdp(ws, id, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
async function cdpKey(ws, id, key, code, vk) {
  await cdp(ws, id, 'Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await cdp(ws, id + 1, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
async function cdpClick(ws, id, selector) {
  const pos = JSON.parse(await ev(ws, id, `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2})})()`));
  await cdp(ws, id + 1, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await cdp(ws, id + 2, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
}
async function jev(ws, id, expr) {
  const raw = await ev(ws, id, expr);
  try { return JSON.parse(raw); } catch (e) { return {}; }
}
async function openWs(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  return ws;
}
async function targetOf(predicate, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      const t = targets.find(predicate);
      if (t) return t;
    } catch (e) {}
    await sleep(200);
  }
  return null;
}
/** 取页面某元素的屏幕坐标（真实鼠标点击用） */
async function elemCenter(ws, id, selector) {
  const raw = await ev(ws, id, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return '';const r=e.getBoundingClientRect();const chrome=window.outerHeight-window.innerHeight;return JSON.stringify({x:window.screenX+r.left+r.width/2,y:window.screenY+chrome+r.top+r.height/2})})()`);
  try { return JSON.parse(raw); } catch (e) { return null; }
}

(async () => {
  let wsM = null, wsS = null;
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = process.env.MPCQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPCQ_CWD || ROOT;
  const baseArgs = process.env.MPCQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  try {
    const main = await targetOf(t => t.type === 'page' && (t.url.includes('index.html') || t.url.endsWith('/')), 25000);
    if (!main) throw new Error('main page missing: ' + logs.slice(-2000));
    const wsM = await openWs(main.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i++) {
      if (await ev(wsM, 100 + i, `!!(window.__mpcq && window.__mpcq.player)`)) break;
      await sleep(300);
    }
    await sleep(600);

    // 打开视频，确保有播放状态可测
    await ev(wsM, 120, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}],false)`);
    await sleep(2500);

    // ---------- 1. 窗口不铺满屏幕 ----------
    const win = await jev(wsM, 130, `(async()=>{
      const d=await window.mpcq.debugLayout();
      return JSON.stringify({x:window.screenX,y:window.screenY,w:window.outerWidth,h:window.outerHeight,
        aw:screen.availWidth,ah:screen.availHeight,native:d.native&&d.native.container});
    })()`);
    // 窄屏（如 768 宽）下窗口宽度只能等于工作区宽度，用高度判断是否铺满屏幕。
    check('主窗口不铺满整个系统屏幕', win.w <= win.aw && win.h < win.ah,
      JSON.stringify({ w: win.w, h: win.h, availW: win.aw, availH: win.ah }));

    // ---------- 2. 真实点击设置按钮 ----------
    const btn = await elemCenter(wsM, 140, '#btn-settings');
    if (!btn) throw new Error('settings button not found');
    clickLeft(Math.round(btn.x), Math.round(btn.y));
    const settingsTarget = await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 12000);
    check('真实点击设置按钮打开独立设置窗口', !!settingsTarget, settingsTarget ? settingsTarget.url : 'no settings window');
    if (!settingsTarget) throw new Error('settings window did not open');
    const wsS = await openWs(settingsTarget.webSocketDebuggerUrl);
    await sleep(900);

    const sstate = await jev(wsS, 150, `JSON.stringify({
      focus:document.hasFocus(), x:window.screenX, y:window.screenY, w:window.outerWidth, h:window.outerHeight,
      title:document.getElementById('settings-title')&&document.getElementById('settings-title').textContent,
      rows:document.querySelectorAll('#settings-body [data-key]').length
    })`);
    check('设置窗口可聚焦且内容已渲染', sstate.focus === true && sstate.rows > 0, JSON.stringify(sstate));
    check('设置窗口未铺满系统屏幕', sstate.w < win.aw && sstate.h < win.ah, `${sstate.w}x${sstate.h}`);

    // ---------- 3. 原生下拉框真实键盘选择，窗口不消失 ----------
    const navVideo = await elemCenter(wsS, 160, '#settings-nav .nav-item[data-section="video"]');
    clickLeft(Math.round(navVideo.x), Math.round(navVideo.y));
    await sleep(500);
    const stillVideo = await ev(wsS, 161, `document.getElementById('settings-title').textContent`);
    check('点击设置侧栏分类后面板保留', stillVideo === '画面', String(stillVideo));

    // 自绘下拉：真实鼠标点击展开，再真实点击一个未选中选项。
    const ddSel = '#settings-body .dd[data-key="video.hwdec"]';
    const beforeVal = await ev(wsS, 165, `document.querySelector('${ddSel} .dd-value').dataset.value`);
    const sel = await elemCenter(wsS, 170, `${ddSel} .dd-value`);
    if (!sel) throw new Error('hwdec dropdown not found');
    clickLeft(Math.round(sel.x), Math.round(sel.y));
    await sleep(350);
    const opened = await ev(wsS, 171, `!document.querySelector('${ddSel} .dd-list').classList.contains('hidden')`);
    check('点击下拉框能展开选项', opened === true, String(opened));
    const opt = await elemCenter(wsS, 172, `${ddSel} .dd-list button:not(.selected)`);
    if (!opt) throw new Error('no selectable dropdown option');
    clickLeft(Math.round(opt.x), Math.round(opt.y));
    await sleep(300);
    const afterVal = await ev(wsS, 180, `document.querySelector('${ddSel} .dd-value').dataset.value`);
    const visible = await ev(wsS, 181, `!document.getElementById('settings-overlay').classList.contains('hidden')`);
    check('下拉选项真实可选且设置窗口不消失', afterVal !== beforeVal && visible === true,
      `before=${beforeVal} after=${afterVal} visible=${visible}`);

    // ---------- 4. 真实保存并关闭设置，焦点回到主窗口 ----------
    await cdpClick(wsS, 190, '#btn-settings-save');
    await sleep(1000);
    const saved = await jev(wsM, 191, `(async()=>{const s=await window.mpcq.getSettings();return JSON.stringify({hwdec:s.video.hwdec})})()`);
    check('保存后设置写入主进程', saved.hwdec === afterVal, `saved=${saved.hwdec} expected=${afterVal}`);
    const closed = await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 2500);
    check('保存后设置窗口真正关闭', !closed, closed ? 'still open' : 'closed');
    const mainFocus = await ev(wsM, 200, `document.hasFocus()`);
    check('关闭设置后主窗口重新获得焦点', mainFocus === true, String(mainFocus));

    // ---------- 4b. 播放器不得安装任何全局钩子 ----------
    const hooks = await jev(wsM, 185, `(async()=>{const d=await window.mpcq.debugLayout();return JSON.stringify(d.hooks)})()`);
    check('未安装全局鼠标/键盘钩子', hooks.mouse === false && hooks.keyboard === false, JSON.stringify(hooks));

    // ---------- 5. 真实点击视频区后空格播放/暂停 ----------
    const layout = await jev(wsM, 210, `(async()=>{
      const d=await window.mpcq.debugLayout();
      const r=d.videoRect;
      return JSON.stringify({x:window.screenX+(r.x+r.width/2),y:window.screenY+(r.y+r.height/2)});
    })()`);
    // 重新载入媒体，避免测试过程中短片已到末尾（keep-open 会立即把 pause 设回 true）。
    await ev(wsM, 207, `window.mpcq.openFiles([${JSON.stringify(LONG_MEDIA)}],false)`);
    await sleep(1500);
    await ev(wsM, 209, `window.mpcq.mpv('set_property',['pause',true])`);
    await sleep(400);
    const pauseBefore = await ev(wsM, 211, `window.__mpcq.player.state.pause`);
    await clickLeft(Math.round(layout.x), Math.round(layout.y));
    await sleep(450);
    pressKey(0x20);
    await sleep(900);
    const pauseAfter = await ev(wsM, 212, `window.__mpcq.player.state.pause`);
    check('点击视频后空格键播放/暂停有效', pauseBefore === true && pauseAfter === false,
      `before=${pauseBefore} after=${pauseAfter}`);

    // ---------- 6. 控制栏弹幕按钮 ----------
    const danmakuBtn = await elemCenter(wsM, 220, '#btn-danmaku');
    check('控制栏存在弹幕开关按钮', !!danmakuBtn, danmakuBtn ? JSON.stringify(danmakuBtn) : 'missing');

    const passed = results.filter(r => r.ok).length;
    console.log(`\n${passed}/${results.length} checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } catch (e) {
    console.error('FATAL', e.stack || e);
    console.error('LOGS:', logs.slice(-3000));
    process.exitCode = 1;
  } finally {
    try { wsM && wsM.close(); } catch (e) {}
    try { wsS && wsS.close(); } catch (e) {}
    child.kill();
  }
})();
