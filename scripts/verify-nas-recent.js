#!/usr/bin/env node
/**
 * 验收 NAS（SMB UNC）最近播放与续播：
 *  1) 播放 UNC 视频后写入最近播放（不再被网络存储过滤掉）
 *  2) 停止后仍保留最近播放 + 稳定续播位置记录
 *  3) 停止后重新打开最近播放，从停止点继续
 *  4) 停止后关闭应用再启动，最近播放仍在，可直接重播并回到上次位置
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9297;
const LOCAL_MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const UNC_MEDIA = '\\\\localhost\\C$\\workbuddy\\annieweb-cleanup-backup-20261204\\.tmp\\live-fixcopy.mp4';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-nas-recent-test-'));
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(APPDATA, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 360) : ''}`);
}
let idSeq = 4000;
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
async function waitFor(fn, timeout = 10000, step = 250) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(step); }
  return last;
}
async function targetOf(pred, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      const t = list.find(pred);
      if (t) return t;
    } catch (e) { /* retry */ }
    await sleep(200);
  }
  return null;
}
async function launch() {
  const env = { ...process.env, APPDATA, MPVQ_TEST_NO_DIALOG: '1', MPVQ_TEST_NO_SHELL: '1' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const child = spawn(path.join(ROOT, 'node_modules/electron/dist/electron.exe'),
    ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  const target = await targetOf(t => t.type === 'page' && t.url.includes('index.html'));
  if (!target) throw new Error('未找到页面调试目标: ' + logs.slice(-600));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  for (let i = 0; i < 60; i++) {
    if (await ev(ws, `!!(window.__mpvq && window.__mpvq.player && window.mpvq)`)) break;
    await sleep(250);
  }
  await sleep(500);
  return { child, ws };
}
async function closeGracefully(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  try { await ev(app.ws, `window.mpvq.windowAction('close'); true`); } catch (e) { /* ignore */ }
  await new Promise(r => {
    app.child.once('exit', r);
    setTimeout(() => { try { app.child.kill(); } catch (e) {} r(); }, 9000);
  });
}
const settingsFile = path.join(APPDATA, 'MPV-Q', 'settings.json');
function readDisk() { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { return {}; } }
async function waitMedia(ws, minPos = 0.6) {
  return waitFor(async () => {
    const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
    return p.path && typeof p['time-pos'] === 'number' && p['time-pos'] >= minPos && p['vo-configured'] ? p : null;
  }, 12000);
}

(async () => {
  let app = null;
  try {
    if (!fs.existsSync(LOCAL_MEDIA)) throw new Error('测试媒体不存在: ' + LOCAL_MEDIA);
    if (!fs.existsSync(UNC_MEDIA)) throw new Error('本机管理共享 UNC 路径不可访问: ' + UNC_MEDIA);

    app = await launch();
    let ws = app.ws;
    await ev(ws, `(async()=>{await window.mpvq.setSettings({audio:{audioDevice:'null'},playback:{autoplayNext:false,keepOpen:true,rememberPos:true}});return true})()`);
    await sleep(400);

    // 1) 打开 UNC 视频：最近播放必须写入 UNC，而不是被过滤
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(UNC_MEDIA)}], false).then(()=>true)`);
    const loaded = await waitMedia(ws);
    await sleep(500);
    const dbg1 = await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify(x))`).then(s => JSON.parse(s));
    const recentNorm = p => String(p || '').replace(/\//g, '\\').toLowerCase();
    check('UNC 视频能正常加载播放', !!loaded && recentNorm(loaded.path) === recentNorm(UNC_MEDIA),
      JSON.stringify(loaded));
    check('UNC 视频写入最近播放列表',
      Array.isArray(dbg1.recentFiles) && dbg1.recentFiles.some(f => recentNorm(f) === recentNorm(UNC_MEDIA)),
      JSON.stringify(dbg1.recentFiles));

    // 2) 暂停并停止：保留最近播放、写入稳定续播位置
    await ev(ws, `window.mpvq.mpv('set_property',['pause',true]); true`);
    await sleep(250);
    const beforeStop = await props(ws, ['time-pos']);
    await ev(ws, `window.mpvq.signalStop(); true`);
    await sleep(800);
    const dbgStop = await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify(x))`).then(s => JSON.parse(s));
    const disk1 = readDisk();
    const resumeMap = (disk1.playback && disk1.playback.resumePositions) || {};
    const resumeKeys = Object.keys(resumeMap);
    check('停止后最近播放仍保留 UNC 文件',
      Array.isArray(dbgStop.recentFiles) && dbgStop.recentFiles.some(f => recentNorm(f) === recentNorm(UNC_MEDIA)),
      JSON.stringify(dbgStop.recentFiles));
    check('停止后写入网络存储稳定续播位置',
      resumeKeys.length > 0 && resumeKeys.some(k => k.includes('localhost')) &&
      resumeMap[resumeKeys.find(k => k.includes('localhost'))].pos > 0.3,
      JSON.stringify(resumeMap));

    // 3) 停止后重播最近播放：从停止点继续
    const replayOk = await ev(ws, `window.mpvq.replayRecent(0)`);
    const resumed = await waitMedia(ws, 0.6);
    const resumedPos = await waitFor(async () => {
      const p = await props(ws, ['time-pos']);
      return p['time-pos'] > beforeStop['time-pos'] + 0.1 ? p : null;
    }, 4000);
    check('停止后重播最近播放能打开同一 UNC 视频并恢复进度',
      replayOk === true && !!resumed && recentNorm(resumed.path) === recentNorm(UNC_MEDIA) &&
      !!resumedPos && resumedPos['time-pos'] >= beforeStop['time-pos'] - 0.4,
      JSON.stringify({ replayOk, beforeStop, resumed, resumedPos }));

    // 4) 再次暂停停止 → 关闭应用 → 重新启动 → 重播最近播放仍能恢复进度
    await ev(ws, `window.mpvq.mpv('set_property',['pause',true]); true`);
    await sleep(250);
    const beforeStop2 = await props(ws, ['time-pos']);
    await ev(ws, `window.mpvq.signalStop(); true`);
    await sleep(750);
    const diskStop2 = readDisk();
    const map2 = (diskStop2.playback && diskStop2.playback.resumePositions) || {};
    const key2 = Object.keys(map2).find(k => k.includes('localhost'));
    const savedStopPos = key2 ? map2[key2].pos : 0;
    await closeGracefully(app);
    app = null;
    await sleep(500);

    app = await launch();
    ws = app.ws;
    await sleep(400);
    const dbgRestart = await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify(x))`).then(s => JSON.parse(s));
    check('关闭应用再启动后最近播放仍记得上次 UNC 视频',
      Array.isArray(dbgRestart.recentFiles) && dbgRestart.recentFiles.some(f => recentNorm(f) === recentNorm(UNC_MEDIA)),
      JSON.stringify(dbgRestart.recentFiles));
    const replayOk2 = await ev(ws, `window.mpvq.replayRecent(0)`);
    const afterRestart = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return p.path && p['vo-configured'] && typeof p['time-pos'] === 'number' &&
        p['time-pos'] >= Math.max(0.6, savedStopPos - 0.5) ? p : null;
    }, 12000);
    check('重新启动后重播最近播放会回到上次保持的位置',
      replayOk2 === true && !!afterRestart && recentNorm(afterRestart.path) === recentNorm(UNC_MEDIA) &&
      afterRestart['time-pos'] >= savedStopPos - 0.6 && afterRestart['time-pos'] <= savedStopPos + 3.5,
      JSON.stringify({ replayOk2, beforeStop2, savedStopPos, afterRestart }));

    await closeGracefully(app);
    app = null;
  } catch (e) {
    check('验收过程无异常', false, e && e.stack ? e.stack : String(e));
  } finally {
    if (app && app.child) await closeGracefully(app).catch(() => {});
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();