#!/usr/bin/env node
/**
 * 验收 WebDAV 最近播放与续播：
 *  1) WebDAV 播放只在最近播放里保存 mpvq-nas://连接ID/相对路径 稳定引用，不写入临时代理令牌/端口
 *  2) 停止后保存稳定续播位置（键为 mpvq-nas://...），关闭应用再启动后最近播放仍可重播
 *  3) 重启后重新生成代理地址并恢复到上次停止位置
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const PORT = 9296;
const LOCAL_MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-nas-webdav-test-'));
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(APPDATA, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 360) : ''}`);
}

// 最小 WebDAV 文件服务器：支持 HEAD/GET/Range，用于让播放器内置代理真实拉流。
function startDavServer() {
  const data = fs.readFileSync(LOCAL_MEDIA);
  const server = http.createServer((req, res) => {
    if (req.method === 'PROPFIND') {
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end('<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"></D:multistatus>');
      return;
    }
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath !== '/live-fixcopy.mp4') { res.writeHead(404); res.end('not found'); return; }
    const common = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(data.length) };
    if (req.method === 'HEAD') { res.writeHead(200, common); res.end(); return; }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) { res.writeHead(416, { 'Content-Range': `bytes */${data.length}` }); res.end(); return; }
      let start = m[1] === '' ? Math.max(0, data.length - Number(m[2])) : Number(m[1]);
      let end = m[1] === '' || m[2] === '' ? data.length - 1 : Math.min(Number(m[2]), data.length - 1);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= data.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}` }); res.end(); return;
      }
      const chunk = data.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${data.length}`,
        'Content-Length': String(chunk.length)
      });
      res.end(chunk);
      return;
    }
    res.writeHead(200, common);
    res.end(data);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let idSeq = 4500;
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

(async () => {
  let app = null;
  let dav = null;
  try {
    if (!fs.existsSync(LOCAL_MEDIA)) throw new Error('测试媒体不存在: ' + LOCAL_MEDIA);
    dav = await startDavServer();
    app = await launch();
    let ws = app.ws;
    await ev(ws, `(async()=>{await window.mpvq.setSettings({audio:{audioDevice:'null'},playback:{autoplayNext:false,keepOpen:true,rememberPos:true}});return true})()`);
    await sleep(400);

    const saved = JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpvq.nasSave({protocol:'webdav',name:'TestDAV',url:'http://127.0.0.1:${dav.port}/',username:'',password:''})))()`));
    const connId = saved && saved.connection && saved.connection.id;
    check('可保存本地 WebDAV 连接', !!connId, JSON.stringify(saved));
    const playRes = JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpvq.nasPlay(${JSON.stringify(connId)},'live-fixcopy.mp4',false)))()`));
    const loaded = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return p.path && typeof p['time-pos'] === 'number' && p['time-pos'] > 0.6 && p['vo-configured'] ? p : null;
    }, 12000);
    check('WebDAV 视频经本机代理播放成功', playRes && playRes.ok === true && !!loaded && /^http:\/\/127\.0\.0\.1:\d+\/dav\//.test(loaded.path),
      JSON.stringify({ playRes, loaded }));
    await sleep(500);
    const dbg1 = await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify(x))`).then(s => JSON.parse(s));
    const stableRef = `mpvq-nas://${connId}/live-fixcopy.mp4`;
    check('WebDAV 最近播放保存稳定引用而非临时代理地址',
      Array.isArray(dbg1.recentFiles) && dbg1.recentFiles.includes(stableRef) &&
      !dbg1.recentFiles.some(f => /127\.0\.0\.1/.test(String(f))),
      JSON.stringify({ stableRef, recent: dbg1.recentFiles }));

    // 暂停并停止
    await ev(ws, `window.mpvq.mpv('set_property',['pause',true]); true`);
    await sleep(250);
    const beforeStop = await props(ws, ['time-pos']);
    await ev(ws, `window.mpvq.signalStop(); true`);
    await sleep(800);
    const disk1 = readDisk();
    const map1 = (disk1.playback && disk1.playback.resumePositions) || {};
    const savedPos = map1[stableRef.toLowerCase()] ? map1[stableRef.toLowerCase()].pos : 0;
    check('WebDAV 停止后写入稳定键续播位置',
      savedPos > 0.3 && Math.abs(savedPos - beforeStop['time-pos']) < 1.0 &&
      !Object.keys(map1).some(k => /127\.0\.0\.1/.test(k)),
      JSON.stringify({ beforeStop, map: map1 }));

    await closeGracefully(app);
    app = null;
    await sleep(500);

    app = await launch();
    ws = app.ws;
    await sleep(400);
    const dbg2 = await ev(ws, `window.mpvq.debugLayout().then(x=>JSON.stringify(x))`).then(s => JSON.parse(s));
    check('重启后最近播放仍保留 WebDAV 稳定引用',
      Array.isArray(dbg2.recentFiles) && dbg2.recentFiles.includes(stableRef),
      JSON.stringify(dbg2.recentFiles));
    const replayOk = await ev(ws, `window.mpvq.replayRecent(0)`);
    const afterRestart = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
      return p.path && p['vo-configured'] && typeof p['time-pos'] === 'number' &&
        p['time-pos'] >= savedPos - 0.5 ? p : null;
    }, 12000);
    check('重启后重播 WebDAV 最近播放会重建代理地址并恢复到上次位置',
      replayOk === true && !!afterRestart && /^http:\/\/127\.0\.0\.1:\d+\/dav\//.test(afterRestart.path) &&
      afterRestart['time-pos'] >= savedPos - 0.6 && afterRestart['time-pos'] <= savedPos + 3.5,
      JSON.stringify({ replayOk, savedPos, afterRestart }));

    await closeGracefully(app);
    app = null;
  } catch (e) {
    check('验收过程无异常', false, e && e.stack ? e.stack : String(e));
  } finally {
    if (app && app.child) await closeGracefully(app).catch(() => {});
    if (dav && dav.server) { try { dav.server.close(); } catch (e) { /* ignore */ } }
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();