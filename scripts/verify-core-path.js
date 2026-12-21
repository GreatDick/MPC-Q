#!/usr/bin/env node
/**
 * 外部播放内核路径选择验证（隔离 APPDATA，真实启动 Electron + mpv）：
 *  1) 设置 → 扩展页包含「外置 mpv.exe 路径」输入框与「选择…」浏览按钮，并明确说明解码器/渲染器不是文件路径
 *  2) 不存在或非 mpv 的 .exe 被拒绝保存，配置保持原值
 *  3) 合法外置 mpv.exe 保存后热重启并显示为外置内核，播放画面与进度保持
 *  4) 清空外置内核路径恢复随包内置内核并正常播放
 */
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9297;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const BUNDLED_MPV = path.join(ROOT, 'vendor', 'mpv', 'x64', 'mpv.exe');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-corepath-'));
const CUSTOM_DIR = path.join(TMP, 'custom-mpv');
fs.mkdirSync(CUSTOM_DIR, { recursive: true });
for (const name of ['mpv.exe', 'vulkan-1.dll']) {
  const src = path.join(ROOT, 'vendor', 'mpv', 'x64', name);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(CUSTOM_DIR, name));
}
const CUSTOM_MPV = path.join(CUSTOM_DIR, 'mpv.exe');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 300) : ''}`);
}
const normPath = p => String(p || '').replace(/\//g, '\\').toLowerCase();

let idSeq = 810;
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
async function connectTarget(match) {
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      target = list.find(t => t.type === 'page' && match(t));
    } catch (e) { /* retry */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('未找到调试目标');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  return ws;
}
async function launch(appdata, extraEnv = {}) {
  const env = { ...process.env, APPDATA: appdata, MPVQ_TEST_NO_DIALOG: '1', MPVQ_TEST_NO_SHELL: '1', ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const child = spawn(path.join(ROOT, 'node_modules/electron/dist/electron.exe'),
    ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  const ws = await connectTarget(t => t.url.includes('index.html'));
  for (let i = 0; i < 60; i++) {
    if (await ev(ws, `!!(window.__mpvq && window.__mpvq.player && window.mpvq)`)) break;
    await sleep(250);
  }
  await sleep(500);
  return { child, ws, logs: () => logs };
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
  await sleep(300);
  return r;
};
const status = async ws => JSON.parse(await ev(ws, `window.mpvq.renderStatus().then(s=>JSON.stringify(s))`));

(async () => {
  let app = null;
  let app2 = null;
  let sws = null;
  try {
    const APPDATA = path.join(TMP, 'appdata');
    fs.mkdirSync(APPDATA, { recursive: true });
    app = await launch(APPDATA);
    const ws = app.ws;
    await apply(ws, {
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null' },
      playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: false },
      external: { corePath: '', vo: '', gpuApi: 'auto', gpuContext: 'auto', videoFilters: '', audioFilters: '', videoDecoder: '', audioDecoder: '' }
    });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    const loaded0 = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && typeof p['time-pos'] === 'number' && p['time-pos'] > 0.6 && p['vo-configured'] ? p : null;
    }, 9000);
    const st0 = await status(ws);
    check('初始使用随包内置 mpv 内核并正常播放',
      !!loaded0 && st0.ready === true && st0.core && st0.core.custom === false &&
      normPath(st0.core.path) === normPath(BUNDLED_MPV),
      JSON.stringify({ loaded0, core: st0.core }));

    // 打开设置 → 扩展页
    await ev(ws, `window.mpvq.settingsOpen('external').then(()=>true)`);
    sws = await connectTarget(t => t.url.includes('settings.html'));
    for (let i = 0; i < 50; i++) {
      if (await ev(sws, `!!window.__mpvqSettings && !!document.querySelector('[data-key="external.corePath"]')`)) break;
      await sleep(250);
    }
    const ui = JSON.parse(await ev(sws, `JSON.stringify({
      hasCoreInput: !!document.querySelector('input[data-key="external.corePath"][type="text"]'),
      hasBrowse: !!document.querySelector('.path-browse-btn[data-browse="external.corePath"]'),
      browseCount: document.querySelectorAll('.path-browse-btn').length,
      chooseFileApi: typeof window.mpvq.chooseFile,
      pageText: document.body.innerText
    })`));
    check('扩展页提供外置 mpv.exe 路径输入框与「选择…」浏览按钮（且仅内核路径可选文件）',
      ui.hasCoreInput && ui.hasBrowse && ui.browseCount === 1 && ui.chooseFileApi === 'function',
      JSON.stringify({ hasCoreInput: ui.hasCoreInput, hasBrowse: ui.hasBrowse, browseCount: ui.browseCount, chooseFileApi: ui.chooseFileApi }));
    check('页面明确说明解码器/渲染器是 mpv 内置名称而非可选择的 .dll/.exe 路径',
      ui.pageText.includes('不是可单独选择的 .dll/.exe 路径') &&
      ui.pageText.includes('不是 DLL/EXE 路径') &&
      ui.pageText.includes('不能选择 madVR 等外部渲染器文件路径'),
      '说明文案存在');

    // 非法路径校验
    const bad1 = await apply(ws, { external: { corePath: 'C:/definitely-not-exists/mpv.exe' } });
    const bad2 = await apply(ws, { external: { corePath: process.execPath } });
    const settingsPath = path.join(APPDATA, 'MPV-Q', 'settings.json');
    const disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    check('不存在或非 mpv 的可执行文件被拒绝保存且配置保持为空',
      String(bad1).startsWith('ERR:') && String(bad2).startsWith('ERR:') && (disk.external.corePath || '') === '',
      JSON.stringify({ bad1, bad2, saved: disk.external.corePath }));

    // 合法外置内核（使用同版本现成 mpv.exe 验证路径选择与热切换流程）
    const posBefore = (await props(ws, ['time-pos']))['time-pos'];
    const good = await apply(ws, { external: { corePath: CUSTOM_MPV } });
    const stCustom = await waitFor(async () => {
      const s = await status(ws);
      if (!s || !s.ready || !s.core || s.core.custom !== true) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] &&
        typeof p['time-pos'] === 'number' && p['time-pos'] >= Math.max(0.2, posBefore - 1.5)
        ? { s, p } : null;
    }, 12000);
    check('合法外置 mpv.exe 路径保存成功，热重启为外置内核并保留播放画面与进度',
      good === 'OK' && !!stCustom && stCustom.s.pid !== st0.pid &&
      normPath(stCustom.s.core.path) === normPath(CUSTOM_MPV) &&
      normPath(stCustom.s.core.path) !== normPath(BUNDLED_MPV) &&
      stCustom.p['time-pos'] >= Math.max(0.2, posBefore - 1.5),
      JSON.stringify({ good, custom: CUSTOM_MPV, posBefore, stCustom }));

    // 清空路径恢复内置
    const posBefore2 = (await props(ws, ['time-pos']))['time-pos'];
    const cleared = await apply(ws, { external: { corePath: '' } });
    const stBack = await waitFor(async () => {
      const s = await status(ws);
      if (!s || !s.ready || !s.core || s.core.custom !== false) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] &&
        typeof p['time-pos'] === 'number' && p['time-pos'] >= Math.max(0.2, posBefore2 - 1.5)
        ? { s, p } : null;
    }, 12000);
    check('清空外置内核路径后恢复随包内置 mpv 并继续播放',
      cleared === 'OK' && !!stBack && !!stCustom && normPath(stBack.s.core.path) === normPath(BUNDLED_MPV) &&
      stBack.s.pid !== stCustom.s.pid &&
      stBack.p['time-pos'] >= Math.max(0.2, posBefore2 - 1.5),
      JSON.stringify({ cleared, posBefore2, stBack }));

    // 模拟一个能通过 --version 校验、但实际启动即退出的坏外置内核：应自动回退随包内置内核并恢复画面
    const fakeDir = path.join(TMP, 'fake-core');
    fs.mkdirSync(fakeDir, { recursive: true });
    fs.writeFileSync(path.join(fakeDir, 'main.go'), `package main
import ("fmt"; "os")
func main() {
  for _, a := range os.Args[1:] {
    if a == "--version" { fmt.Println("mpv v0.42.0-fake"); return }
  }
  os.Exit(1)
}
`, 'utf8');
    const fakeExe = path.join(fakeDir, 'fake-mpv.exe');
    execFileSync('go', ['build', '-o', fakeExe, 'main.go'], { cwd: fakeDir, windowsHide: true, stdio: 'ignore' });
    const posBeforeFake = (await props(ws, ['time-pos']))['time-pos'];
    const saveFake = await apply(ws, { external: { corePath: fakeExe } });
    const stFallback = await waitFor(async () => {
      const s = await status(ws);
      if (!s || !s.ready || !s.core || !s.core.fallback || s.core.custom) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] &&
        typeof p['time-pos'] === 'number' && p['time-pos'] >= Math.max(0.2, posBeforeFake - 1.5)
        ? { s, p } : null;
    }, 18000);
    check('外置内核实际启动失败时自动回退随包内置内核并恢复播放画面',
      saveFake === 'OK' && !!stFallback &&
      normPath(stFallback.s.core.path) === normPath(BUNDLED_MPV) &&
      stFallback.s.mode === 'configured' &&
      stFallback.p['time-pos'] >= Math.max(0.2, posBeforeFake - 1.5),
      JSON.stringify({ saveFake, posBeforeFake, stFallback }));

    // 模拟 mpv 可执行文件根本无法 spawn（文件存在但不是有效 PE，例如被杀毒软件损坏/权限异常）。
    // Node 只触发 error 不保证触发 exit；这里验证仍会走渲染器降级并重试，而不是界面永久卡死。
    await closeApp(app); app = null;
    const badExe = path.join(TMP, 'broken-mpv.exe');
    fs.writeFileSync(badExe, 'this is not a valid PE executable', 'utf8');
    app2 = await launch(APPDATA, { MPVQ_MPV_EXE: badExe });
    const stSpawnFail = await waitFor(async () => {
      const s = await status(app2.ws);
      return s && s.mode === 'direct3d' && s.retries >= 3 && !s.ready ? s : null;
    }, 15000);
    check('mpv 可执行文件 spawn 失败时自动渲染器降级并重试，不会卡在配置模式',
      !!stSpawnFail && stSpawnFail.mode === 'direct3d' && stSpawnFail.retries >= 3 && stSpawnFail.ready === false,
      JSON.stringify(stSpawnFail));
  } catch (e) {
    check('验证脚本执行完成', false, e && e.stack || e);
  } finally {
    if (sws) { try { sws.close(); } catch (e) {} }
    try { await closeApp(app); } catch (e) {}
    try { await closeApp(app2); } catch (e) {}
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`\nResult: ${passed}/${results.length} passed`);
  if (passed !== results.length) console.log('Failed: ' + results.filter(r => !r.ok).map(r => r.name).join(' | '));
  process.exit(passed === results.length ? 0 : 1);
})();