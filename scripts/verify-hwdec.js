#!/usr/bin/env node
/**
 * 右键「硬件解码」菜单回归（隔离 APPDATA，真实启动 Electron + mpv）：
 *  1) 已保存设置为 auto 时，即使本机实际 hwdec-current=no，菜单也应勾选「自动」而不是「关闭」
 *  2) 菜单提供完整解码选项与「当前实际：…」只读状态行
 *  3) 从菜单切换设置会写入 settings.json、应用到 mpv，并更新菜单勾选
 *  4) 重启后仍保持所选值且菜单勾选一致
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9298;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-hwdec-test-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 320) : ''}`);
}
let idSeq = 1000;
async function cdp(ws, method, params) {
  const id = idSeq++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 12000);
    const handler = event => {
      let msg; try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else if (msg.result && msg.result.exceptionDetails) reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
      else resolve(msg.result && msg.result.result !== undefined ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, expr) => cdp(ws, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
const props = async (ws, names) => {
  try { return JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpvq.getProps(${JSON.stringify(names)})))()`)); }
  catch (e) { return {}; }
};
async function waitFor(fn, timeout = 9000, step = 250) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(step); }
  return last;
}
async function launch(appdata) {
  const env = { ...process.env, APPDATA: appdata, MPVQ_TEST_NO_DIALOG: '1', MPVQ_TEST_NO_SHELL: '1' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const child = spawn(path.join(ROOT, 'node_modules/electron/dist/electron.exe'),
    ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      target = list.find(t => t.type === 'page' && t.url.includes('index.html'));
    } catch (e) { /* retry */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('未找到页面调试目标: ' + logs.slice(-500));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  for (let i = 0; i < 60; i++) {
    if (await ev(ws, `!!(window.__mpvq && window.__mpvq.player && window.__mpvq.contextMenu && window.mpvq)`)) break;
    await sleep(250);
  }
  await sleep(500);
  return { child, ws };
}
async function closeApp(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  try { await ev(app.ws, `window.mpvq.windowAction('close'); true`).catch(() => {}); } catch (e) { /* ignore */ }
  await new Promise(r => {
    app.child.once('exit', r);
    setTimeout(() => { try { app.child.kill(); } catch (e) {} r(); }, 8000);
  });
}
const apply = async (ws, patch) => {
  const r = await ev(ws, `(async()=>{try{await window.mpvq.setSettings(${JSON.stringify(patch)});return 'OK'}catch(e){return 'ERR:'+String((e&&e.message)||e)}})()`);
  await sleep(250);
  return r;
};
const buildHwMenu = async ws => JSON.parse(await ev(ws, `(()=>{
  const built = window.__mpvq.contextMenu.build({x:0,y:0});
  const top = Array.isArray(built) ? built : ((built && built.items) || []);
  const find = arr => {
    for (const i of (arr || [])) {
      if (!i || i.type !== 'submenu') continue;
      if (i.label === '硬件解码' || i.label === 'Hardware decoding') return i;
      const r = find(i.items);
      if (r) return r;
    }
    return null;
  };
  const it = find(top);
  return JSON.stringify({ found: !!it, labels: top.map(x => x && x.label), items: it ? it.items : [], setting: window.__mpvq.player.state.hwdecSetting, actual: window.__mpvq.player.state['hwdec-current'] });
})()`));
const radioState = menu => {
  const out = {};
  for (const it of menu.items || []) {
    if (it && it.id && String(it.id).startsWith('hwdec:')) out[String(it.id).slice(6)] = !!it.checked;
  }
  return out;
};
const settingsFile = appdata => path.join(appdata, 'MPV-Q', 'settings.json');

(async () => {
  let app = null;
  try {
    const APPDATA = path.join(TMP, 'appdata');
    fs.mkdirSync(APPDATA, { recursive: true });
    app = await launch(APPDATA);
    let ws = app.ws;
    await apply(ws, {
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null' },
      playback: { autoplayNext: false, keepOpen: true, rememberPos: false },
      video: { hwdec: 'auto' }
    });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    const loaded = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'hwdec-current', 'vo-configured']);
      return p.path && typeof p['time-pos'] === 'number' && p['time-pos'] > 0.5 && p['vo-configured'] ? p : null;
    }, 9000);
    const actual = (await props(ws, ['hwdec-current']))['hwdec-current'];

    const m1 = await buildHwMenu(ws);
    const r1 = radioState(m1);
    const actualRow = (m1.items || []).find(i => i && i.enabled === false && String(i.label || '').includes('当前实际'));
    check('保存设置为 auto 时菜单勾选「自动」而不是被 hwdec-current=no 误导为「关闭」',
      !!loaded && m1.found && m1.setting === 'auto' && r1.auto === true && r1.no === false && r1['d3d11va'] === false,
      JSON.stringify({ actual, setting: m1.setting, radios: r1 }));

    check('菜单包含实际解码状态行与全部 10 个硬件解码选项',
      !!actualRow && String(actualRow.label).includes(String(actual)) && String(actualRow.label).includes('软件解码') && Object.keys(r1).length === 10 &&
      'auto-copy' in r1 && 'nvdec-copy' in r1 && 'cuda' in r1,
      JSON.stringify({ actualRow, optionCount: Object.keys(r1).length }));

    await ev(ws, `(async()=>{await window.__mpvq.contextMenu.run('hwdec:d3d11va'); return true})()`);
    const disk1 = JSON.parse(fs.readFileSync(settingsFile(APPDATA), 'utf8'));
    const p1 = await props(ws, ['hwdec', 'hwdec-current']);
    const m2 = await buildHwMenu(ws);
    const r2 = radioState(m2);
    await waitFor(async () => (await props(ws, ['hwdec'])).hwdec !== undefined, 3000);
    const p1b = await props(ws, ['hwdec', 'hwdec-current']);
    check('右键切换为 d3d11va 后写入配置、应用到 mpv 且菜单勾选更新',
      disk1.video && disk1.video.hwdec === 'd3d11va' && m2.setting === 'd3d11va' &&
      r2['d3d11va'] === true && r2.no === false && r2.auto === false &&
      String(JSON.stringify(p1b.hwdec)).includes('d3d11va'),
      JSON.stringify({ disk: disk1.video.hwdec, setting: m2.setting, radios: r2, mpv: p1b, before: p1 }));

    const afterToggle = await props(ws, ['path', 'vo-configured', 'pause']);
    const dbgToggle = JSON.parse(await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify({ videoVisible: x.videoVisible, currentFile: x.currentFile }))`));
    check('通过右键菜单切换硬件解码后视频窗口仍可见且有画面输出',
      !!afterToggle.path && afterToggle['vo-configured'] === true && dbgToggle.videoVisible === true,
      JSON.stringify({ afterToggle, dbgToggle }));

    await ev(ws, `(async()=>{await window.__mpvq.contextMenu.run('hwdec:auto-safe'); return true})()`);
    await sleep(300);
    const disk2 = JSON.parse(fs.readFileSync(settingsFile(APPDATA), 'utf8'));
    const m3 = await buildHwMenu(ws);
    const r3 = radioState(m3);
    check('连续切换为 auto-safe 后菜单只勾选 auto-safe',
      disk2.video.hwdec === 'auto-safe' && m3.setting === 'auto-safe' &&
      r3['auto-safe'] === true && r3['d3d11va'] === false && r3.auto === false,
      JSON.stringify({ disk: disk2.video.hwdec, setting: m3.setting, radios: r3 }));

    await closeApp(app); app = null;

    // 重启后验证持久化与菜单勾选
    app = await launch(APPDATA);
    ws = app.ws;
    await waitFor(async () => {
      const st = await ev(ws, `window.__mpvq.player.state.hwdecSetting`);
      return st === 'auto-safe';
    }, 4000);
    const m4 = await buildHwMenu(ws);
    const r4 = radioState(m4);
    const disk3 = JSON.parse(fs.readFileSync(settingsFile(APPDATA), 'utf8'));
    check('重启后仍保持 auto-safe，菜单勾选与配置一致',
      disk3.video.hwdec === 'auto-safe' && m4.setting === 'auto-safe' &&
      r4['auto-safe'] === true && r4.no === false,
      JSON.stringify({ disk: disk3.video.hwdec, setting: m4.setting, radios: r4 }));
  } catch (e) {
    check('验证脚本执行完成', false, e && e.stack || e);
  } finally {
    try { await closeApp(app); } catch (e) {}
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`\nResult: ${passed}/${results.length} passed`);
  if (passed !== results.length) console.log('Failed: ' + results.filter(r => !r.ok).map(r => r.name).join(' | '));
  process.exit(passed === results.length ? 0 : 1);
})();