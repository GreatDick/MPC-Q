'use strict';
/**
 * 系统级验收：确认播放器运行期间不劫持系统输入。
 * 真实启动记事本 → 输入文字 → 打开系统菜单 → 等待一段时间后重复。
 * 同时断言播放器没有安装任何全局钩子。
 */
const { spawn } = require('child_process');
const path = require('path');
const koffi = require('koffi');

const ROOT = path.resolve(__dirname, '..');
const PORT = 19228;
const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');

const HWND = koffi.pointer('HWND', koffi.opaque());
const EnumProc = koffi.proto('__stdcall', 'SysEnumProc', 'bool', ['HWND', 'void *']);
const EnumWindows = user32.func('bool __stdcall EnumWindows(void *lpEnumFunc, void *lParam)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(HWND hWnd, void *lpString, int nMaxCount)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(HWND hWnd, void *lpString, int nMaxCount)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(HWND hWnd)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hWnd)');
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint dwFlags, uintptr_t dwExtraInfo)');
const GetCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function fetchJson(url) {
  const r = await fetch(url);
  return r.json();
}
async function openWs(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const pending = new Map();
  ws.onmessage = raw => {
    const m = JSON.parse(raw.data || raw.toString());
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) return p.reject(new Error(JSON.stringify(m.error)));
    p.resolve(m.result && m.result.result && m.result.result.value);
  };
  ws.__pending = pending;
  return ws;
}
let reqId = 0;
function ev(ws, expr) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.__pending.delete(id); reject(new Error('CDP timeout ' + id)); }, 8000);
    ws.__pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
}

function listWindows() {
  const found = [];
  const cb = koffi.register((hwnd) => {
    if (!hwnd || !IsWindowVisible(hwnd)) return true;
    const titleBuf = Buffer.alloc(512);
    const clsBuf = Buffer.alloc(256);
    const n = GetWindowTextW(hwnd, titleBuf, 256);
    const c = GetClassNameW(hwnd, clsBuf, 128);
    found.push({
      hwnd: BigInt(hwnd),
      title: n ? titleBuf.toString('utf16le', 0, n) : '',
      cls: c ? clsBuf.toString('utf16le', 0, c) : ''
    });
    return true;
  }, koffi.pointer(EnumProc));
  try { EnumWindows(cb, null); } finally { koffi.unregister(cb); }
  return found;
}

function press(vk) {
  keybd_event(vk, 0, 0, 0n);
  keybd_event(vk, 0, 2, 0n);
}

function findNotepad() {
  return listWindows().find(w => /^Not/i.test(w.cls) || /无标题|记事本|notepad/i.test(w.title));
}

(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const exe = process.env.MPCQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPCQ_CWD || ROOT;
  const args = [...(process.env.MPCQ_EXE ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'];
  const child = spawn(exe, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d.toString(); });
  child.stderr.on('data', d => { logs += d.toString(); });
  let notepad = null;
  let ws = null;

  try {
    let targets = [];
    for (let i = 0; i < 60; i++) {
      try {
        targets = await fetchJson(`http://127.0.0.1:${PORT}/json`);
        if (targets.some(t => t.type === 'page' && t.url.includes('index.html'))) break;
      } catch (e) {}
      await sleep(300);
    }
    const main = targets.find(t => t.type === 'page' && t.url.includes('index.html'));
    if (!main) throw new Error('main page not found: ' + logs.slice(-2000));
    ws = await openWs(main.webSocketDebuggerUrl);
    await sleep(1500);

    // 1) 播放器自身不得有全局钩子
    const proto = await ev(ws, `JSON.stringify({mpcq:typeof window.mpcq, dbg:typeof (window.mpcq&&window.mpcq.debugLayout), ready:!!window.__mpcq})`);
    const hooksRaw = await ev(ws, `(async()=>{const d=await window.mpcq.debugLayout();return JSON.stringify(d.hooks)})()`);
    const hooks = JSON.parse(hooksRaw);
    check('播放器未安装全局鼠标/键盘钩子', hooks.mouse === false && hooks.keyboard === false, JSON.stringify(hooks));

    // 2) 真实启动记事本，验证系统键盘输入可用
    notepad = spawn('C:/Windows/System32/notepad.exe', [], { stdio: 'ignore' });
    let np = null;
    for (let i = 0; i < 40 && !np; i++) { await sleep(250); np = findNotepad(); }
    if (!np) throw new Error('notepad window not found');
    SetForegroundWindow(np.hwnd);
    await sleep(1200);
    // 首次激活需要用一次 Esc 让记事本真正拿到输入焦点（Windows 前台锁定）。
    press(0x1B);
    await sleep(200);
    SetForegroundWindow(np.hwnd);
    await sleep(400);
    const beforeTitle = findNotepad().title;
    press(0x41); // A
    await sleep(800);
    const afterTitle = findNotepad().title;
    check('播放器运行时其它程序仍可接收键盘输入', afterTitle !== beforeTitle || afterTitle.includes('*'),
      `before="${beforeTitle}" after="${afterTitle}"`);

    // 3) 系统菜单（Alt+F）仍可打开
    press(0x1B); // 关闭可能的弹层
    await sleep(200);
    SetForegroundWindow(np.hwnd);
    keybd_event(0x12, 0, 0, 0n); press(0x46); keybd_event(0x12, 0, 2, 0n);
    await sleep(500);
    const menuWindows = listWindows().filter(w => /^#32/.test(w.cls));
    check('系统菜单仍能打开', menuWindows.length > 0, `menus=${menuWindows.length}`);
    press(0x1B);
    await sleep(300);

    // 4) 持续运行一段时间后重复验证（用户反馈"运行一会儿"后失效）
    await sleep(20000);
    const hooks2 = JSON.parse(await ev(ws, `(async()=>{const d=await window.mpcq.debugLayout();return JSON.stringify(d.hooks)})()`));
    check('运行 20 秒后仍无全局钩子', hooks2.mouse === false && hooks2.keyboard === false, JSON.stringify(hooks2));

    keybd_event(0x12, 0, 0, 0n); press(0x46); keybd_event(0x12, 0, 2, 0n);
    await sleep(400);
    const menus2 = listWindows().filter(w => /^#32/.test(w.cls));
    check('运行 20 秒后系统菜单仍可打开', menus2.length > 0, `menus=${menus2.length}`);
    press(0x1B);

    // 5) 播放器自身仍可操作（侧边面板按钮真实点击用 JS 触发，验证 DOM 路径）
    const panelOk = await ev(ws, `(async()=>{document.getElementById('btn-playlist').click();
      await new Promise(r=>setTimeout(r,400));
      const open=document.body.classList.contains('side-panel-open')&&!document.getElementById('playlist-panel').classList.contains('hidden');
      const r=document.getElementById('video-area').getBoundingClientRect();
      window.__mpcqPanels.hideAll();
      const closed=!document.body.classList.contains('side-panel-open');
      return JSON.stringify({open,closed,videoWidth:r.width});})()`);
    const p = JSON.parse(panelOk);
    check('侧边面板打开时视频区让位且可关闭', p.open === true && p.closed === true && p.videoWidth > 0, panelOk);

    const passed = results.filter(r => r.ok).length;
    console.log(`\n${passed}/${results.length} system checks passed`);
    if (passed !== results.length) process.exitCode = 1;
  } catch (e) {
    console.error('FATAL', e.stack || e);
    console.error('LOGS:', logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { child.kill(); } catch (e) {}
    try { if (notepad) notepad.kill(); } catch (e) {}
    // 清理可能残留的记事本实例（只关闭本次测试启动的标题）
  }
})();
