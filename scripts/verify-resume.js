#!/usr/bin/env node
/**
 * 验收续播：
 *  1) 播放中按「停止」会把播放点写入 watch_later，不关闭播放器重播能续播
 *  2) 关闭播放器再打开同一文件也能续播
 *  3) 关闭「记住播放位置」后不写续播记录
 *  4) 视频正常播放到结尾后清除记录，再次打开（含关闭重开）从头播放
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..');
const PORT = 9298;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const user32 = koffi.load('user32.dll');
const HWND = koffi.pointer('HWND', koffi.opaque());
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hWnd)');
function forceForeground(hwnd) { SetForegroundWindow(hwnd); }
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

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
async function openWs(url) { const ws = new WebSocket(url); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); return ws; }
async function targetOf(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); const f = list.find(predicate); if (f) return f; }
    catch (e) { /* retry */ }
    await sleep(250);
  }
  return null;
}
async function launch(env) {
  const exe = process.env.MPVQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPVQ_CWD || ROOT;
  const baseArgs = process.env.MPVQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const target = await targetOf(t => t.type === 'page' && t.url.includes('index.html'));
  if (!target) throw new Error('main page missing: ' + logs.slice(-2000));
  const ws = await openWs(target.webSocketDebuggerUrl);
  for (let i = 0; i < 60; i++) { if (await ev(ws, 100 + i, `!!window.__mpvq && !!window.__mpvq.player`)) break; await sleep(300); }
  await sleep(600);
  return { child, ws };
}
async function closeApp(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(r => { child.once('exit', r); setTimeout(r, 8000); child.kill(); });
}
async function closeGracefully(ws, child) {
  try { await ev(ws, 900, 'window.close(); true'); } catch (e) { /* 窗口已关闭 */ }
  if (!child || child.exitCode !== null) return;
  await new Promise(r => { child.once('exit', r); setTimeout(() => { child.kill(); r(); }, 5000); });
}
function watchLaterDir() {
  return path.join(process.env.APPDATA || '', 'MPV-Q', 'mpv', 'watch_later');
}
function clearRecords() {
  const dir = watchLaterDir();
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) {} }
}
function hasRecord() {
  const dir = watchLaterDir();
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some(f => { try { return /start=\d/.test(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { return false; } });
}
function maxRecordStart() {
  const dir = watchLaterDir();
  if (!fs.existsSync(dir)) return 0;
  let max = 0;
  for (const f of fs.readdirSync(dir)) {
    try {
      const m = /^start=([\d.]+)/m.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (m) max = Math.max(max, Number(m[1]) || 0);
    } catch (e) { /* ignore */ }
  }
  return max;
}

(async () => {
  let app = null;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  try {
    // 首次启动让应用建好 watch_later 目录，再清空历史记录。
    clearRecords();
    app = await launch(env);
    const ws = app.ws;

    // 1. 播放到可记忆位置，按「停止」，检查记录写入。
    await ev(ws, 200, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1800);
    await ev(ws, 201, `window.mpvq.mpv('set_property',['pause',true]); true`);
    await sleep(200);
    const beforeStop = await jev(ws, 202, `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos'])))()`);
    check('播放中取得播放点', typeof beforeStop['time-pos'] === 'number' && beforeStop['time-pos'] > 0.3,
      JSON.stringify(beforeStop));

    await ev(ws, 203, `window.mpvq.signalStop(); true`);
    await sleep(700);
    check('停止后写入续播记录', hasRecord(), `dir=${watchLaterDir()}`);
    const afterStop = await jev(ws, 204, `(async()=>JSON.stringify(await window.mpvq.getProps(['path','playlist'])))()`);
    check('停止后播放列表已清空',
      !afterStop.path && Array.isArray(afterStop.playlist) && afterStop.playlist.length === 0,
      JSON.stringify(afterStop));

    // 2. 不关闭播放器，重新打开同一文件，应从停止处继续。
    await ev(ws, 205, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1600);
    const resumed = await jev(ws, 206, `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos','path'])))()`);
    check('不关闭播放器重播能从停止点续播',
      typeof resumed['time-pos'] === 'number' && resumed['time-pos'] > 0.4,
      `before=${beforeStop['time-pos']} after=${resumed['time-pos']}`);

    // 续播必须静默完成：不弹「从头/继续」面板，视频区也不被 330px 侧栏挤偏。
    const layout = await jev(ws, 207, `JSON.stringify({
      panel: document.body.classList.contains('side-panel-open'),
      prompt: !!document.getElementById('resume-toast'),
      marginRight: parseFloat(getComputedStyle(document.getElementById('video-area')).marginRight) || 0
    })`);
    check('续播不弹询问面板且视频区不偏移',
      layout.panel === false && layout.prompt === false && layout.marginRight === 0,
      JSON.stringify(layout));

    // 3. 关闭播放器再打开，仍能续播。
    await closeApp(app.child);
    app = null;
    app = await launch(env);
    await ev(app.ws, 210, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1600);
    const afterRestart = await jev(app.ws, 211, `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos'])))()`);
    check('关闭重开后仍能续播', typeof afterRestart['time-pos'] === 'number' && afterRestart['time-pos'] > 0.4,
      JSON.stringify(afterRestart));

    // 4. 关闭播放器再打开，保持空闲：首次双击应直接播放上次文件并从记录位置续播。
    await closeApp(app.child);
    app = null;
    app = await launch(env);
    const ws2 = app.ws;
    const beforeFirst = await jev(ws2, 220, `(async()=>JSON.stringify(await window.mpvq.getProps(['path','time-pos'])))()`);
    const layout2 = await jev(ws2, 221, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    const mainHwnd = BigInt(layout2.parentHwnd || '0');
    let firstDouble = null;
    for (let attempt = 0; attempt < 3 && !firstDouble; attempt++) {
      await ev(ws2, 222 + attempt * 3, `window.mpvq.focusMain(); true`);
      forceForeground(mainHwnd);
      await sleep(220);
      await ev(ws2, 223 + attempt * 3, `window.mpvq.simulateDoubleClick(); true`);
      await sleep(1100);
      const st = await jev(ws2, 224 + attempt * 3, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
      if (st.native && st.native.stats && Number(st.native.stats.dblclick) > 0) firstDouble = st;
    }
    await sleep(900);
    const afterFirst = await jev(ws2, 232, `(async()=>JSON.stringify(await window.mpvq.getProps(['path','time-pos'])))()`);
    check('关闭重开后首次双击播放上次文件并从记录位置续播',
      !beforeFirst.path && !!firstDouble && firstDouble.lastDoubleClickAction === 'replay' &&
      !!afterFirst.path && typeof afterFirst['time-pos'] === 'number' && afterFirst['time-pos'] > 0.4,
      `before=${JSON.stringify(beforeFirst)} action=${firstDouble && firstDouble.lastDoubleClickAction} after=${JSON.stringify(afterFirst)}`);

    // 5. 关闭「记住播放位置」：已有旧记录也不能被沿用，且停止不再写新记录。
    const settingsPath = path.join(process.env.APPDATA || '', 'MPV-Q', 'settings.json');
    const backup = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
    try {
      await ev(app.ws, 2120, `window.mpvq.setSettings({playback:{rememberPos:true, autoplayNext:false}}); true`);
      await sleep(300);
      clearRecords();
      await ev(app.ws, 2121, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
      await sleep(1800);
      await ev(app.ws, 2122, `window.mpvq.signalStop(); true`);
      await sleep(700);
      const oldStart = maxRecordStart();
      check('关闭记忆前已有可复用的旧续播记录', oldStart > 0.9, `start=${oldStart}`);

      await ev(app.ws, 212, `window.mpvq.setSettings({playback:{rememberPos:false}}); true`);
      await sleep(350);
      // 故意保留上面的旧 watch_later，验证关闭记忆后打开同一文件不会跳到旧位置。
      await ev(app.ws, 2123, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
      await sleep(550);
      const fresh = await jev(app.ws, 2124, `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos','pause'])))()`);
      check('关闭记住播放位置后不沿用旧续播记录，从头播放',
        typeof fresh['time-pos'] === 'number' && fresh['time-pos'] < 1.0 && fresh.pause === false,
        `oldStart=${oldStart} fresh=${JSON.stringify(fresh)}`);

      await ev(app.ws, 2125, `window.mpvq.signalStop(); true`);
      await sleep(600);
      clearRecords();
      await ev(app.ws, 213, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
      await sleep(1200);
      await ev(app.ws, 214, `window.mpvq.signalStop(); true`);
      await sleep(600);
      check('关闭记住播放位置后停止不写记录', !hasRecord(), `dir=${watchLaterDir()}`);
    } finally {
      if (backup) fs.writeFileSync(settingsPath, backup, 'utf8');
    }

    // 6. 正常播到片尾：记录必须被清掉，重开（含退出再打开）从头播放。
    // 本段验证的是「播完后停在片尾」的续播语义，关闭自动播放下一集，避免同目录自动连播切到别的文件。
    await ev(app.ws, 215, `window.mpvq.setSettings({playback:{rememberPos:true, autoplayNext:false}}); true`);
    await sleep(300);
    clearRecords();
    await ev(app.ws, 216, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(7200); // 测试片约 6 秒，留出播完并进入 keep-open 的时间
    const eofProps = await jev(app.ws, 217, `(async()=>JSON.stringify(await window.mpvq.getProps(['eof-reached','time-pos','duration'])))()`);
    check('视频已播到片尾', eofProps['eof-reached'] === true, JSON.stringify(eofProps));
    const eofUi = await jev(app.ws, 2171, `JSON.stringify({
      seek: document.getElementById('seekbar').value,
      glow: document.getElementById('progress-glow').style.width,
      current: document.getElementById('time-current').textContent,
      total: document.getElementById('time-total').textContent,
      state: document.getElementById('status-state').textContent
    })`);
    check('播完时进度条显示在终点',
      Number(eofUi.seek) === 1000 && eofUi.glow === '100%' && eofUi.current === eofUi.total,
      JSON.stringify(eofUi));
    check('播完片尾后不保留续播记录', !hasRecord(), `dir=${watchLaterDir()}`);
    await closeGracefully(app.ws, app.child);
    app = null;
    await sleep(800); // mpv 退出时文件落盘有短暂延迟
    check('正常退出后仍不写片尾记录', !hasRecord(), `dir=${watchLaterDir()}`);
    app = await launch(env);
    await ev(app.ws, 218, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(600); // 只等文件稳定加载，不要等播到 1 秒以上
    const afterEofRestart = await jev(app.ws, 219,
      `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos','pause','eof-reached','duration'])))()`);
    check('播完的视频关闭重开后从头播放',
      typeof afterEofRestart['time-pos'] === 'number' && afterEofRestart['time-pos'] < 1.2 &&
      afterEofRestart['eof-reached'] === false,
      JSON.stringify(afterEofRestart));
    await sleep(650);
    const afterEofAdvance = await jev(app.ws, 2191,
      `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos','pause'])))()`);
    check('播完重开后自动继续播放，无需再次点击播放',
      afterEofRestart.pause === false && afterEofAdvance.pause === false &&
      typeof afterEofAdvance['time-pos'] === 'number' &&
      afterEofAdvance['time-pos'] > afterEofRestart['time-pos'] + 0.2,
      `first=${JSON.stringify(afterEofRestart)} next=${JSON.stringify(afterEofAdvance)}`);
    const restartUi = await jev(app.ws, 2192, `JSON.stringify({
      seek: document.getElementById('seekbar').value,
      glow: document.getElementById('progress-glow').style.width
    })`);
    check('播完重开后进度条回到起点', Number(restartUi.seek) < 400 && restartUi.glow !== '100%',
      JSON.stringify(restartUi));

    // 7. 同一次运行中再次播完，再打开同一文件也要立刻自动从头播放。
    await sleep(5200);
    const sameEof = await jev(app.ws, 2193,
      `(async()=>JSON.stringify(await window.mpvq.getProps(['eof-reached'])))()`);
    check('同会话内再次播到片尾', sameEof['eof-reached'] === true, JSON.stringify(sameEof));
    await ev(app.ws, 2194, `window.mpvq.replayRecent(); true`);
    await sleep(600);
    const sameReplay = await jev(app.ws, 2195,
      `(async()=>JSON.stringify(await window.mpvq.getProps(['time-pos','pause','eof-reached'])))()`);
    check('同会话内播完重播会自动从头播放',
      typeof sameReplay['time-pos'] === 'number' && sameReplay['time-pos'] < 1.2 &&
      sameReplay.pause === false && sameReplay['eof-reached'] === false,
      JSON.stringify(sameReplay));

    await ev(app.ws, 220, `window.mpvq.setSettings({playback:{autoplayNext:true}}); true`);
    await sleep(250);
    await closeApp(app.child);
    app = null;
  } catch (e) {
    check('验收过程无异常', false, e && e.stack ? e.stack : String(e));
  } finally {
    if (app && app.child) await closeApp(app.child);
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
