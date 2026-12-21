#!/usr/bin/env node
/**
 * 渲染器 / 播放内核恢复与旧配置迁移验证（隔离 APPDATA，真实启动 Electron + mpv）：
 *  1) 保存本机不可用的 GPU 后端（Vulkan）时，自动热重启 mpv 并回退到兼容模式，画面保持可见、进度恢复
 *  2) 改回默认渲染器后，自动热重启回配置模式，当前文件与播放进度保持不变
 *  3) 播放中 mpv 进程意外退出时自动重启内核并恢复当前文件与进度
 *  4) 旧版 mpv.conf 的 save-position-on-quit=yes 自动迁移为 no；旧 input.conf 的 q/f 绑定被停用并补 Shift+I；
 *     退出后 watch_later 保留 start 进度，重新打开同一文件可从上次位置继续
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9296;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-recovery-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 260) : ''}`);
}
const normPath = p => String(p || '').replace(/\//g, '\\').toLowerCase();

let idSeq = 700;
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
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(step);
  }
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
  for (let i = 0; i < 120 && !target; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      target = list.find(t => t.type === 'page' && t.url.includes('index.html'));
    } catch (e) { /* retry */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('未找到页面调试目标: ' + logs.slice(-800));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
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

(async () => {
  let app = null;
  let app2 = null;
  try {
    // ===== 1-3：热切换渲染器 + 自动回退 + 进程崩溃恢复 =====
    const APPDATA = path.join(TMP, 'appdata');
    fs.mkdirSync(APPDATA, { recursive: true });
    app = await launch(APPDATA);
    let ws = app.ws;
    await apply(ws, {
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null' },
      playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: false },
      external: { vo: '', gpuApi: 'auto', gpuContext: 'auto', videoFilters: '', audioFilters: '', videoDecoder: '', audioDecoder: '' }
    });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    const loaded = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'current-vo', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && typeof p['time-pos'] === 'number' && p['time-pos'] > 1.0 && p['vo-configured'] ? p : null;
    }, 9000);
    const status0 = JSON.parse(await ev(ws, `window.mpvq.renderStatus().then(s=>JSON.stringify(s))`));
    check('初始渲染器就绪且有画面', !!loaded && status0.ready === true && status0.fallback === false && !!status0.pid,
      JSON.stringify({ pos: loaded && loaded['time-pos'], status0 }));
    const pid0 = status0.pid;
    const posBeforeBad = (await props(ws, ['time-pos']))['time-pos'];

    // 保存本机不可用的 Vulkan：应自动回退到兼容模式并恢复播放
    const saveBad = await apply(ws, { external: { vo: 'gpu-next', gpuApi: 'vulkan', gpuContext: 'winvk' } });
    const fallbackState = await waitFor(async () => {
      const s = JSON.parse(await ev(ws, `window.mpvq.renderStatus().then(x=>JSON.stringify(x))`));
      if (!s || s.mode !== 'safe' || !s.fallback || !s.ready) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      const d = JSON.parse(await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify({visible:x.videoVisible,currentFile:x.currentFile}))`));
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] && d.visible &&
        typeof p['time-pos'] === 'number' && p['time-pos'] >= Math.max(0.3, posBeforeBad - 1.5)
        ? { s, p, d } : null;
    }, 12000);
    check('保存不可用的 Vulkan 后端后自动回退兼容模式并恢复画面与文件',
      saveBad === 'OK' && !!fallbackState && fallbackState.s.active && fallbackState.s.active.vo === 'gpu-next' &&
      fallbackState.s.active.gpuApi === 'auto' && fallbackState.s.configured.gpuApi === 'vulkan' &&
      fallbackState.s.pid !== pid0 && fallbackState.p['time-pos'] >= Math.max(0.3, posBeforeBad - 1.5),
      JSON.stringify({ saveBad, posBeforeBad, fallbackState }));

    // 改回默认渲染器：应热重启回配置模式，当前文件与进度保持
    const posBeforeGood = (await props(ws, ['time-pos']))['time-pos'];
    const saveGood = await apply(ws, { external: { vo: '', gpuApi: 'auto', gpuContext: 'auto' } });
    const configuredState = await waitFor(async () => {
      const s = JSON.parse(await ev(ws, `window.mpvq.renderStatus().then(x=>JSON.stringify(x))`));
      if (!s || s.mode !== 'configured' || s.fallback || !s.ready) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] && typeof p['time-pos'] === 'number' &&
        p['time-pos'] >= Math.max(0.2, posBeforeGood - 1.2) ? { s, p } : null;
    }, 10000);
    check('改回默认渲染器后热重启成功且播放进度没有归零',
      saveGood === 'OK' && !!configuredState && configuredState.s.pid !== fallbackState.s.pid &&
      configuredState.p['time-pos'] >= Math.max(0.2, posBeforeGood - 1.2),
      JSON.stringify({ posBeforeGood, configuredState }));

    // 制造 mpv 进程意外退出：应自动重启并恢复文件与进度
    const beforeKill = await props(ws, ['path', 'time-pos']);
    const pidBeforeKill = configuredState.s.pid;
    try { process.kill(pidBeforeKill); } catch (e) { /* 进程可能已退出 */ }
    const afterCrash = await waitFor(async () => {
      const s = JSON.parse(await ev(ws, `window.mpvq.renderStatus().then(x=>JSON.stringify(x))`));
      if (!s || !s.ready || !s.pid || s.pid === pidBeforeKill) return null;
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      const d = JSON.parse(await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify({visible:x.videoVisible,currentFile:x.currentFile}))`));
      return normPath(p.path) === normPath(MEDIA) && p['vo-configured'] && d.visible &&
        typeof p['time-pos'] === 'number' && p['time-pos'] >= Math.max(0.2, (beforeKill['time-pos'] || 0) - 1.5)
        ? { s, p, d } : null;
    }, 12000);
    check('播放中 mpv 意外退出后自动重启内核并恢复当前文件与画面',
      !!afterCrash && afterCrash.s.pid !== pidBeforeKill &&
      afterCrash.p['time-pos'] >= Math.max(0.2, (beforeKill['time-pos'] || 0) - 1.5),
      JSON.stringify({ beforeKill, afterCrash }));

    await closeApp(app); app = null;

    // ===== 4：旧版配置迁移 + 退出保存播放点 + 重开续播 =====
    const APPDATA2 = path.join(TMP, 'legacy-appdata');
    const MPVQ2 = path.join(APPDATA2, 'MPV-Q');
    const MPV2 = path.join(MPVQ2, 'mpv');
    fs.mkdirSync(MPV2, { recursive: true });
    fs.writeFileSync(path.join(MPV2, 'mpv.conf'),
      '# Aurora Player\nvo=gpu-next\ngpu-api=d3d11\nsave-position-on-quit=yes\nsub-auto=fuzzy\n', 'utf8');
    fs.writeFileSync(path.join(MPV2, 'input.conf'),
      'q quit\nf cycle fullscreen\nSPACE cycle pause\nMBTN_LEFT_DBL cycle pause\n', 'utf8');
    fs.writeFileSync(path.join(MPVQ2, 'settings.json'), JSON.stringify({
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null' },
      playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: true },
      external: { vo: '', gpuApi: 'auto', gpuContext: 'auto', videoFilters: '', audioFilters: '', videoDecoder: '', audioDecoder: '' }
    }, null, 2), 'utf8');
    app2 = await launch(APPDATA2);
    ws = app2.ws;
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos']);
      return normPath(p.path) === normPath(MEDIA) && typeof p['time-pos'] === 'number' && p['time-pos'] > 2.0 ? p : null;
    }, 9000);
    await ev(ws, `window.mpvq.mpv('set_property', ['pause', true]).then(()=>true)`);
    await sleep(300);
    const beforeClose = await props(ws, ['path', 'time-pos', 'pause']);
    await closeApp(app2); app2 = null;

    const confAfter = fs.readFileSync(path.join(MPV2, 'mpv.conf'), 'utf8');
    const inputAfter = fs.readFileSync(path.join(MPV2, 'input.conf'), 'utf8');
    const activeYes = /^\s*save-position-on-quit\s*=\s*yes\b/im.test(confAfter);
    const activeQ = /^\s*q\s+quit\b/im.test(inputAfter);
    const activeF = /^\s*f\s+cycle\s+fullscreen\b/im.test(inputAfter);
    const hasNo = /^\s*save-position-on-quit\s*=\s*no\b/im.test(confAfter);
    const hasReloadKey = /^\s*Shift\+I\s+load-input-conf\b/im.test(inputAfter);
    const wlDir = path.join(MPV2, 'watch_later');
    let savedStart = null;
    try {
      for (const f of fs.readdirSync(wlDir)) {
        const text = fs.readFileSync(path.join(wlDir, f), 'utf8');
        const m = text.match(/^start=([0-9.]+)/m);
        if (m && Number(m[1]) > 1.0) savedStart = Number(m[1]);
      }
    } catch (e) { /* 目录可能不存在 */ }
    check('旧版 mpv.conf 的 save-position-on-quit=yes 被迁移为 no',
      !activeYes && hasNo, JSON.stringify({ activeYes, hasNo }));
    check('旧版 input.conf 的 q/f 绑定被停用并补齐 Shift+I 重载绑定',
      !activeQ && !activeF && hasReloadKey, JSON.stringify({ activeQ, activeF, hasReloadKey }));
    check('旧配置下退出播放器仍完整写入了续播位置',
      !!beforeClose['time-pos'] && beforeClose.pause === true && savedStart !== null &&
      Math.abs(savedStart - beforeClose['time-pos']) < 1.2,
      JSON.stringify({ beforeClose, savedStart }));

    // 重开同一文件：应从上次位置继续播放
    app2 = await launch(APPDATA2);
    ws = app2.ws;
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    const resumed = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'pause', 'duration']);
      return normPath(p.path) === normPath(MEDIA) && typeof p['time-pos'] === 'number' &&
        p['time-pos'] >= Math.max(0.8, (savedStart || 1.8) - 1.2) ? p : null;
    }, 8000);
    check('重新打开同一文件从上次退出位置继续播放',
      !!resumed && typeof resumed['time-pos'] === 'number' && resumed['time-pos'] > 1.0,
      JSON.stringify(resumed));
  } catch (e) {
    check('验证脚本执行完成', false, e && e.stack || e);
  } finally {
    try { await closeApp(app); } catch (e) {}
    try { await closeApp(app2); } catch (e) {}
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`\nResult: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    console.log('Failed: ' + results.filter(r => !r.ok).map(r => r.name).join(' | '));
  }
  process.exit(passed === results.length ? 0 : 1);
})();