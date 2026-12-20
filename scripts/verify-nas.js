#!/usr/bin/env node
/**
 * v1.11.0 网络存储（NAS / WebDAV）回归验证（隔离 APPDATA，不影响本机真实配置）：
 *  - 主窗口入口：标题栏 NAS 按钮、右键菜单「网络存储 (NAS)…」
 *  - NAS 窗口：空状态 → 添加表单（SMB / WebDAV 切换）→ 测试连接失败/成功 → 保存 → 浏览目录
 *  - 密码加密落盘（DPAPI 或回退编码，不得出现明文），列表接口不回传密码
 *  - WebDAV 目录浏览、中文/空格文件名、Range 代理播放（视频 + 音频）、文件夹播放/追加
 *  - SMB（本机临时共享 \\127.0.0.1\mpcqtest）浏览与 UNC 直接播放、错误映射
 *  - 跨域重定向不转发 Authorization、URL 内嵌凭据拆分、编辑留空保留密码 / 清除密码
 *  - 会话恢复（上次连接与路径）、中英文切换、删除确认、窗口关闭与主窗口聚焦
 * 前置条件：本机存在临时 SMB 共享 mpcqtest（测试结束由调用方清理）。
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const PORT = 9281;
let mainConn = null;
let mev = null;
const ORIG = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/';
const MP4_1 = fs.readFileSync(path.join(ORIG, 'ffmpeg-test.mp4'));
const MP4_2 = fs.readFileSync(path.join(ORIG, 'ffmpeg-test2.mp4'));

const USER = 'nasuser';
const PASS = 'NasPass_123!';
const SMB_SHARE = 'mpcqtest';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeWav(seconds, rate = 8000) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34); buf.write('data', 36);
  buf.writeUInt32LE(n, 40); buf.fill(128, 44);
  return buf;
}
const WAV_DATA = makeWav(8);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 220) : ''}`);
}

// ---------- 本地模拟 WebDAV 服务器 ----------
const NOW = Date.now() - 3600 * 1000;
const files = new Map([
  ['/root-video.mp4', { data: MP4_1, type: 'video/mp4', mtime: NOW }],
  ['/root-video2.mp4', { data: MP4_2, type: 'video/mp4', mtime: NOW }],
  ['/电影/测试 视频.mp4', { data: MP4_1, type: 'video/mp4', mtime: NOW }],
  ['/音乐/测试音频.wav', { data: WAV_DATA, type: 'audio/wav', mtime: NOW }],
  ['/readme.txt', { data: Buffer.from('ignore me'), type: 'text/plain', mtime: NOW }],
  ['/电影/poster.jpg', { data: Buffer.from('jpg'), type: 'image/jpeg', mtime: NOW }]
]);
const dirs = new Set(['/', '/电影', '/电影/子目录', '/音乐', '/空目录']);
function parentOf(p) { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); }
function childrenOf(dir) {
  const out = [];
  for (const d of dirs) if (d !== '/' && parentOf(d) === dir) out.push({ href: d, dir: true });
  for (const [f, info] of files) if (parentOf(f) === dir) out.push({ href: f, dir: false, info });
  return out;
}
function xmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function responseXml(href, isDir, info) {
  let props = '';
  if (isDir) props = '<D:resourcetype><D:collection/></D:resourcetype>';
  else {
    props = '<D:resourcetype/>'
      + `<D:getcontentlength>${info.data.length}</D:getcontentlength>`
      + `<D:getlastmodified>${new Date(info.mtime).toUTCString()}</D:getlastmodified>`
      + `<D:getcontenttype>${info.type}</D:getcontenttype>`;
  }
  return `<D:response><D:href>${xmlEsc(href)}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

const davLog = [];
const EXPECTED_AUTH = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
let evilPort = 0;
let evilHits = 0;
const evilAuthHeaders = [];

const evilServer = http.createServer((req, res) => {
  evilHits++;
  evilAuthHeaders.push(req.headers.authorization || '');
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="evil"' });
  res.end('no');
});

const davServer = http.createServer((req, res) => {
  let p;
  const rawUrl = req.url || '/';
  try { p = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname); }
  catch (e) { p = rawUrl; }
  if (p.length > 1) p = p.replace(/\/+$/, ''); // 目录 URL 允许带尾部斜杠
  if (p === '/bounce') {
    res.writeHead(302, { Location: `http://127.0.0.1:${evilPort}/bounce-target` });
    res.end();
    return;
  }
  const auth = req.headers.authorization || '';
  davLog.push({ method: req.method, path: p, auth: !!auth, authOk: auth === EXPECTED_AUTH, range: req.headers.range || '' });
  if (auth !== EXPECTED_AUTH) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mpcq"' });
    res.end('Unauthorized');
    return;
  }
  if (req.method === 'PROPFIND') {
    req.resume();
    if (!dirs.has(p) && !files.has(p)) { res.writeHead(404); res.end('not found'); return; }
    const blocks = [];
    if (dirs.has(p)) {
      blocks.push(responseXml(encodeURI(p === '/' ? '/' : p + '/'), true));
      for (const c of childrenOf(p)) {
        let href = encodeURI(c.href) + (c.dir ? '/' : '');
        // 其中一个条目使用绝对 URL，覆盖解析器对绝对 href 的兼容
        if (c.href === '/root-video2.mp4') href = `http://127.0.0.1:${PORT}${href}`;
        blocks.push(responseXml(href, c.dir, c.info));
      }
    } else {
      blocks.push(responseXml(encodeURI(p), false, files.get(p)));
    }
    const body = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${blocks.join('')}</D:multistatus>`;
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const info = files.get(p);
    if (!info) { res.writeHead(404); res.end('not found'); return; }
    const data = info.data;
    const total = data.length;
    const headers = {
      'Content-Type': info.type, 'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(info.mtime).toUTCString(), 'ETag': `"mpcq-${total}"`
    };
    let start = 0, end = total - 1, status = 200;
    if (req.headers.range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
      if (m) {
        if (m[1] === '' && m[2] !== '') start = Math.max(0, total - Number(m[2]));
        else { start = Number(m[1] || 0); if (m[2] !== '') end = Math.min(total - 1, Number(m[2])); }
        if (start > end || start >= total) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); res.end(); return; }
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(data.subarray(start, end + 1));
    return;
  }
  res.writeHead(405);
  res.end();
});

// ---------- 应用启动与 CDP ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpcq-nas-'));
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(APPDATA, { recursive: true });
const STORE_FILE = path.join(APPDATA, 'MPC-Q', 'nas-connections.json');

const env = { ...process.env, APPDATA, MPCQ_TEST_NO_DIALOG: '1', MPCQ_TEST_NO_SHELL: '1' };
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const exe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
let logs = '';
let child = null;
let exited = false;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 1;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      ws,
      cdp(method, params) {
        const mid = id++;
        return new Promise((res, rej) => {
          const timer = setTimeout(() => { pending.delete(mid); rej(new Error('CDP timeout ' + method)); }, 20000);
          pending.set(mid, msg => { clearTimeout(timer); if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result); });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      }
    }));
    ws.addEventListener('message', ev => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) { const fn = pending.get(msg.id); pending.delete(msg.id); fn(msg); }
    });
    ws.addEventListener('error', () => reject(new Error('ws error')));
  });
}
function makeEv(c) {
  return async (expression) => {
    const r = await c.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r && r.result ? r.result.value : undefined;
  };
}
async function targets() {
  try { return await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); } catch (e) { return []; }
}
async function waitFor(ev, expr, timeout = 10000, interval = 150) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const v = await ev(expr); if (v) return v; } catch (e) { /* 页面可能正在跳转/关闭 */ }
    await sleep(interval);
  }
  return null;
}
async function openNasTarget() {
  let list = [];
  for (let i = 0; i < 80; i++) {
    list = await targets();
    const t = list.find(x => x.type === 'page' && x.url.includes('nas.html'));
    if (t) return t;
    await sleep(200);
  }
  throw new Error('NAS window target not found; logs=' + logs.slice(-1500));
}
async function waitNasClosed(timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const list = await targets();
    if (!list.some(x => x.type === 'page' && x.url.includes('nas.html'))) return true;
    await sleep(150);
  }
  return false;
}
function readStore() {
  try { return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch (e) { return null; }
}
const json = s => { try { return JSON.parse(s); } catch (e) { return null; } };

(async () => {
  await new Promise((resolve, reject) => {
    davServer.once('error', reject);
    davServer.listen(0, '127.0.0.1', () => resolve());
  });
  const davPort = davServer.address().port;
  await new Promise((resolve, reject) => {
    evilServer.once('error', reject);
    evilServer.listen(0, '127.0.0.1', () => resolve());
  });
  evilPort = evilServer.address().port;
  const DAV_URL = `http://127.0.0.1:${davPort}`;

  child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  child.on('exit', () => { exited = true; });

  let list = [];
  for (let i = 0; i < 80; i++) {
    list = await targets();
    if (list.some(t => t.type === 'page' && t.url.includes('index.html'))) break;
    await sleep(400);
  }
  const mainTarget = list.find(t => t.type === 'page' && t.url.includes('index.html'));
  if (!mainTarget) throw new Error('main page not found; logs=' + logs.slice(-2000));
  mainConn = await connect(mainTarget.webSocketDebuggerUrl);
  mev = makeEv(mainConn);
  await mev(`window.__errs=[]; window.addEventListener('error',e=>window.__errs.push(String(e.message))); window.addEventListener('unhandledrejection',e=>window.__errs.push('rej:'+String(e.reason))); true`);
  await waitFor(mev, `!!window.__mpcq && !!window.__mpcq.player`);
  await sleep(1800);
  // 无声卡/远程会话环境没有 WASAPI 播放设备，音频独播会初始化失败；改用 mpv 的空音频输出设备验证音频链路。
  await mev(`window.mpcq.mpv('set_property',['audio-device','null']).then(()=>true).catch(()=>false)`);

  // ---------- 1. 主窗口入口 ----------
  const entry = json(await mev(`JSON.stringify({
    btn: !!document.getElementById('btn-nas'),
    btnTitle: (document.getElementById('btn-nas')||{}).title || '',
    menu: (()=>{ const walk = items => { for (const it of (items||[])) { if (!it) continue; if (it.id === 'nas-open') return it; if (it.type === 'submenu') { const r = walk(it.items); if (r) return r; } } return null; }; return walk(window.__mpcq.contextMenu.build()); })()
  })`));
  check('主窗口标题栏存在 NAS 入口按钮', entry && entry.btn && /网络存储/.test(entry.btnTitle), entry && entry.btnTitle);
  check('右键菜单文件子菜单包含「网络存储 (NAS)…」', entry && entry.menu && /网络存储/.test(entry.menu.label || ''), entry && entry.menu && entry.menu.label);

  // ---------- 2. 打开 NAS 窗口（点击按钮） ----------
  await mev(`document.getElementById('btn-nas').click(); true`);
  let nasTarget = await openNasTarget();
  let nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  let nev = makeEv(nasConn);
  await nev(`window.__errs=[]; window.addEventListener('error',e=>window.__errs.push(String(e.message))); window.addEventListener('unhandledrejection',e=>window.__errs.push('rej:'+String(e.reason))); true`);
  const emptyReady = await waitFor(nev, `!!window.__mpcqNas && window.__mpcqNas.state.view === 'empty' && document.getElementById('nas-content').textContent.includes('没有保存的存储')`, 8000);
  check('首次打开 NAS 窗口显示空状态', !!emptyReady);

  // 点击添加 → 默认 SMB 表单
  await nev(`document.getElementById('nas-add-btn').click(); true`);
  const addForm = json(await nev(`JSON.stringify({ view: window.__mpcqNas.state.view, title: document.querySelector('.nas-form-title').textContent, host: !!document.getElementById('nas-f-host'), share: !!document.getElementById('nas-f-share'), url: !!document.getElementById('nas-f-url') })`));
  check('点击添加进入新建存储表单且默认为 SMB 字段', addForm && addForm.view === 'form' && addForm.host && addForm.share && !addForm.url && /新建存储/.test(addForm.title), JSON.stringify(addForm));

  // 切换 WebDAV
  await nev(`document.querySelector('[data-action="set-proto"][data-proto="webdav"]').click(); true`);
  const davForm = json(await nev(`JSON.stringify({ proto: window.__mpcqNas.state.form.protocol, url: !!document.getElementById('nas-f-url'), host: !!document.getElementById('nas-f-host'), selfSigned: document.body.textContent.includes('允许自签名 HTTPS 证书') })`));
  check('切换 WebDAV 后显示地址与自签名证书选项', davForm && davForm.proto === 'webdav' && davForm.url && !davForm.host && davForm.selfSigned, JSON.stringify(davForm));

  const setField = async (field, value) => nev(`(()=>{ const el=document.querySelector('[data-field="${field}"]'); if(!el) return false; el.value=${JSON.stringify(value)}; el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  const formMsg = () => nev(`(()=>{ const el=document.getElementById('nas-form-msg'); return el ? (el.className + '|' + el.textContent) : ''; })()`);

  // 错误密码测试连接
  await setField('url', DAV_URL);
  await setField('username', USER);
  await setField('password', 'wrong-password');
  await nev(`document.querySelector('[data-action="test"]').click(); true`);
  const badMsg = await waitFor(nev, `(()=>{ const el=document.getElementById('nas-form-msg'); return el && el.classList.contains('err') ? el.textContent : ''; })()`, 10000);
  check('WebDAV 错误密码测试连接返回友好错误', !!badMsg && badMsg.includes('认证失败'), badMsg);

  // 正确密码测试
  await setField('password', PASS);
  await nev(`document.querySelector('[data-action="test"]').click(); true`);
  const okMsg = await waitFor(nev, `(()=>{ const el=document.getElementById('nas-form-msg'); return el && el.classList.contains('ok') ? el.textContent : ''; })()`, 10000);
  check('WebDAV 正确密码测试连接成功并返回条目数', !!okMsg && okMsg.includes('连接成功') && okMsg.includes('5'), okMsg);

  // 保存
  await nev(`document.querySelector('[data-action="save"]').click(); true`);
  const savedBrowse = json(await nev(`JSON.stringify({ view: window.__mpcqNas.state.view, loading: window.__mpcqNas.state.browse.loading, path: window.__mpcqNas.state.browse.path, names: [...document.querySelectorAll('.nas-row-name')].map(e=>e.textContent), side: document.querySelectorAll('.nas-conn').length })`));
  // 等待加载完成
  const browseReady = await waitFor(nev, `window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length > 0`, 10000);
  const rootNames = json(await nev(`JSON.stringify([...document.querySelectorAll('.nas-row-name')].map(e=>e.textContent))`));
  check('保存 WebDAV 连接后进入目录浏览并隐藏非媒体文件', !!browseReady && rootNames && rootNames.length === 5 &&
    rootNames[0] === '电影' && rootNames.includes('音乐') && rootNames.includes('空目录') && rootNames.includes('root-video.mp4') && rootNames.includes('root-video2.mp4') && !rootNames.includes('readme.txt'),
    JSON.stringify(rootNames));
  check('侧边栏出现已保存的连接', json(await nev(`JSON.stringify([...document.querySelectorAll('.nas-conn-name')].map(e=>e.textContent))`))?.length === 1, savedBrowse && savedBrowse.side);

  // 存储与加密检查
  const store = readStore();
  const rawConn = store && Array.isArray(store.connections) ? store.connections[0] : null;
  const storeText = fs.existsSync(STORE_FILE) ? fs.readFileSync(STORE_FILE, 'utf8') : '';
  check('密码加密落盘（e: DPAPI 或 p: 回退），文件中不含明文密码', !!rawConn && typeof rawConn.password === 'string' && /^[ep]:/.test(rawConn.password) && !storeText.includes(PASS), rawConn && rawConn.password.slice(0, 22));
  check('保存的 WebDAV 配置字段规范（地址不含凭据、用户名正确）', !!rawConn && rawConn.protocol === 'webdav' && rawConn.url === DAV_URL && rawConn.username === USER && rawConn.hasPassword === undefined, rawConn && rawConn.url);
  const listFromMain = json(await mev(`window.mpcq.nasList().then(l=>JSON.stringify(l))`));
  check('nasList 不返回密码字段且 hasPassword 正确', !!listFromMain && listFromMain.length === 1 && listFromMain[0].hasPassword === true && !('password' in listFromMain[0]) && !JSON.stringify(listFromMain).includes(PASS), JSON.stringify(listFromMain));

  // ---------- 3. 进入中文目录 / 语言切换 ----------
  const clickRowByName = async (ev, name) => ev(`(()=>{ const rows=[...document.querySelectorAll('.nas-row')]; const r=rows.find(x=>{ const n=x.querySelector('.nas-row-name'); return n && n.textContent===${JSON.stringify(name)}; }); if(!r) return false; r.click(); return true; })()`);
  await clickRowByName(nev, '电影');
  const movieReady = await waitFor(nev, `window.__mpcqNas.state.browse.path === '电影' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length > 0`, 8000);
  const movieNames = json(await nev(`JSON.stringify([...document.querySelectorAll('.nas-row-name')].map(e=>e.textContent))`));
  check('浏览中文目录：显示子目录与含空格/中文的视频，隐藏图片', !!movieReady && movieNames && movieNames.includes('子目录') && movieNames.includes('测试 视频.mp4') && !movieNames.includes('poster.jpg'), JSON.stringify(movieNames));

  // 空目录
  await nev(`document.querySelector('.nas-crumb[data-crumb=""]').click(); true`);
  await waitFor(nev, `window.__mpcqNas.state.browse.path === '' && !window.__mpcqNas.state.browse.loading`, 8000);
  await clickRowByName(nev, '空目录');
  const emptyFolder = await waitFor(nev, `window.__mpcqNas.state.browse.path === '空目录' && !window.__mpcqNas.state.browse.loading && document.getElementById('nas-content').textContent.includes('此文件夹为空')`, 8000);
  check('空文件夹显示空状态提示', !!emptyFolder);

  // 语言切换
  await mev(`window.mpcq.previewLanguage('en-US'); true`);
  const enText = await waitFor(nev, `document.getElementById('nas-content').textContent.includes('This folder is empty') && document.body.textContent.includes('Saved storage') && document.body.textContent.includes('Play all')`, 6000);
  check('切换到英文后 NAS 窗口界面同步翻译', !!enText, (await nev(`document.getElementById('nas-content').textContent`))?.replace(/\s+/g, ' ').slice(0, 120));
  await mev(`window.mpcq.previewLanguage('zh-CN'); true`);
  const zhText = await waitFor(nev, `document.getElementById('nas-content').textContent.includes('此文件夹为空') && document.body.textContent.includes('播放全部')`, 6000);
  check('切回中文后界面恢复中文', !!zhText);

  // 返回根目录 → 进入电影 → 播放含空格/中文视频
  await nev(`document.querySelector('.nas-crumb[data-crumb=""]').click(); true`);
  await waitFor(nev, `window.__mpcqNas.state.browse.path === '' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length === 5`, 8000);
  await clickRowByName(nev, '电影');
  await waitFor(nev, `window.__mpcqNas.state.browse.path === '电影' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length > 0`, 8000);
  await clickRowByName(nev, '测试 视频.mp4');
  const nasClosed1 = await waitNasClosed(8000);
  check('点击媒体文件播放后 NAS 窗口自动关闭', nasClosed1);
  const videoPathOk = await waitFor(mev, `window.mpcq.mpv('get_property',['path']).then(p=>String(p||'').includes('/dav/') && String(p||'').includes('.mp4'))`, 12000);
  check('视频通过本机代理地址送入 mpv', !!videoPathOk, await mev(`window.mpcq.mpv('get_property',['path']).then(p=>String(p||''))`));
  let prevT = -1; let advanced = false;
  for (let i = 0; i < 50; i++) {
    const t = await mev(`window.mpcq.mpv('get_property',['time-pos']).then(v=>typeof v==='number'?v:-1).catch(()=>-1)`);
    if (typeof t === 'number' && t >= 0) {
      if (prevT >= 0 && t > prevT + 0.05) { advanced = true; break; }
      prevT = t;
    }
    await sleep(200);
  }
  check('WebDAV 视频实际播放且播放进度前进', advanced, 'time-pos=' + prevT);
  const titleShown = await waitFor(mev, `document.body.textContent.includes('测试 视频.mp4')`, 4000);
  check('播放列表/界面显示解码后的中文文件名', !!titleShown);
  const mediaLogs = davLog.filter(e => e.method === 'GET' && e.path === '/电影/测试 视频.mp4');
  check('代理转发携带 Authorization 与 Range（Range 且获得 206 支持）', mediaLogs.length > 0 && mediaLogs.every(e => e.auth && e.authOk) && mediaLogs.some(e => !!e.range), JSON.stringify(mediaLogs.slice(0, 3)));
  const recentsAfterNas = json(await mev(`window.mpcq.getRecentFiles().then(l=>JSON.stringify(l||[]))`));
  check('最近播放不记录 NAS 临时代理地址与 UNC 路径', Array.isArray(recentsAfterNas) && !recentsAfterNas.some(f => String(f).includes('127.0.0.1') || /^\\\\/.test(String(f))), JSON.stringify(recentsAfterNas));

  // 重新打开 NAS：会话恢复
  await mev(`window.mpcq.nasOpen(); true`);
  nasTarget = await openNasTarget();
  nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  nev = makeEv(nasConn);
  const restored = await waitFor(nev, `window.__mpcqNas && window.__mpcqNas.state.view === 'browse' && window.__mpcqNas.state.browse.path === '电影' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length > 0`, 10000);
  check('重新打开 NAS 窗口恢复上次连接与目录路径', !!restored, json(await nev(`JSON.stringify(window.__mpcqNas && { v: window.__mpcqNas.state.view, p: window.__mpcqNas.state.browse.path })`)));

  // 播放整个文件夹（根目录 2 个视频）
  await nev(`document.querySelector('.nas-crumb[data-crumb=""]').click(); true`);
  await waitFor(nev, `window.__mpcqNas.state.browse.path === '' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length === 5`, 8000);
  await nev(`document.querySelector('.nas-toolbar [data-action="folder-play"]').click(); true`);
  const nasClosed2 = await waitNasClosed(8000);
  const pl2ok = await waitFor(mev, `window.mpcq.mpv('get_property',['playlist']).then(pl=>JSON.stringify(pl||[])).then(s=>s.includes('root-video.mp4') && s.includes('root-video2.mp4') && (JSON.parse(s)||[]).length===2)`, 12000);
  const pl2 = json(await mev(`window.mpcq.mpv('get_property',['playlist']).then(pl=>JSON.stringify(pl||[]))`));
  check('WebDAV 文件夹播放：替换播放列表为 2 个视频并关闭 NAS 窗口', nasClosed2 && !!pl2ok && pl2 && pl2.length === 2, JSON.stringify((pl2 || []).map(x => x.filename)));

  // 追加单个音频到播放列表 + 播放音频
  await mev(`window.mpcq.nasOpen(); true`);
  nasTarget = await openNasTarget();
  nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  nev = makeEv(nasConn);
  await waitFor(nev, `window.__mpcqNas && window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading`, 10000);
  await clickRowByName(nev, '音乐');
  await waitFor(nev, `window.__mpcqNas.state.browse.path === '音乐' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length > 0`, 8000);
  await nev(`(()=>{ const row=[...document.querySelectorAll('.nas-row')].find(x=>x.querySelector('.nas-row-name')?.textContent==='测试音频.wav'); if(!row) return false; const btn=row.querySelector('[data-row-action="file-append"]'); if(!btn) return false; btn.click(); return true; })()`);
  const appendToast = await waitFor(nev, `document.getElementById('nas-toast').textContent.includes('已加入播放列表') && document.getElementById('nas-toast').textContent.includes('测试音频.wav')`, 5000);
  const pl3ok = await waitFor(mev, `window.mpcq.mpv('get_property',['playlist']).then(pl=>JSON.stringify(pl||[])).then(s=>(JSON.parse(s)||[]).length===3)`, 6000);
  check('音频文件可单独追加到播放列表（保留现有队列）', !!appendToast && !!pl3ok, appendToast);
  // 点击音频行直接播放
  await clickRowByName(nev, '测试音频.wav');
  const nasClosed3 = await waitNasClosed(8000);
  const audioPathOk = await waitFor(mev, `window.mpcq.mpv('get_property',['path']).then(p=>String(p||'').includes('/dav/') && String(p||'').toLowerCase().includes('.wav'))`, 12000);
  let at1 = -1, audioAdvanced = false;
  for (let i = 0; i < 50; i++) {
    const t = await mev(`window.mpcq.mpv('get_property',['time-pos']).then(v=>typeof v==='number'?v:-1).catch(()=>-1)`);
    if (typeof t === 'number' && t >= 0) {
      if (at1 >= 0 && t > at1 + 0.05) { audioAdvanced = true; break; }
      at1 = t;
    }
    await sleep(200);
  }
  const audioLogs = davLog.filter(e => e.method === 'GET' && e.path === '/音乐/测试音频.wav');
  const audioProps = await mev(`window.mpcq.getProps(['pause','duration','time-pos','idle-active']).then(p=>JSON.stringify(p))`);
  check('WebDAV 音频通过代理实际播放并前进', nasClosed3 && !!audioPathOk && audioAdvanced && audioLogs.length > 0 && audioLogs.every(e => e.auth && e.authOk), 'time-pos=' + at1 + ' closed=' + nasClosed3 + ' pathOk=' + !!audioPathOk + ' logs=' + audioLogs.length + ' auth=' + audioLogs.every(e => e.auth && e.authOk) + ' props=' + audioProps);

  // ---------- 4. 后端接口级校验（主窗口调用） ----------
  const connId = listFromMain[0].id;
  const apiChecks = JSON.parse(await mev(`(async()=>{
    const out = {};
    out.badSmb = await window.mpcq.nasTest({ protocol:'smb', host:'127.0.0.1', share:'mpcq_no_such_share_xyz' });
    out.badScheme = await window.mpcq.nasTest({ protocol:'webdav', url:'ftp://example.com/dav' });
    out.emptyUrl = await window.mpcq.nasTest({ protocol:'webdav', url:'' });
    out.badHost = await window.mpcq.nasSave({ protocol:'smb', host:'bad host', share:'x' });
    out.badShare = await window.mpcq.nasSave({ protocol:'smb', host:'127.0.0.1', share:'a/b' });
    out.embedCred = await window.mpcq.nasTest({ protocol:'webdav', url:'http://${USER}:${PASS}@127.0.0.1:${davPort}', username:'', password:'' });
    out.redirect = await window.mpcq.nasTest({ protocol:'webdav', url:'http://127.0.0.1:${davPort}/bounce', username:'${USER}', password:'${PASS}' });
    out.missing = await window.mpcq.nasBrowse(${JSON.stringify(connId)}, '不存在');
    out.traversal = await window.mpcq.nasBrowse(${JSON.stringify(connId)}, '../secret');
    return JSON.stringify(out);
  })()`));
  check('SMB 共享不存在时返回友好错误', apiChecks.badSmb && apiChecks.badSmb.ok === false && /SMB|共享|路径/.test(apiChecks.badSmb.error || ''), JSON.stringify(apiChecks.badSmb));
  check('WebDAV 仅允许 http/https 且地址必填', apiChecks.badScheme && !apiChecks.badScheme.ok && /http/.test(apiChecks.badScheme.error || '') && apiChecks.emptyUrl && !apiChecks.emptyUrl.ok, JSON.stringify([apiChecks.badScheme, apiChecks.emptyUrl]));
  check('保存时校验 SMB 主机与共享名', apiChecks.badHost && !apiChecks.badHost.ok && apiChecks.badShare && !apiChecks.badShare.ok, JSON.stringify([apiChecks.badHost, apiChecks.badShare]));
  check('URL 内嵌 user:pass@ 自动拆分为凭据并能连接', apiChecks.embedCred && apiChecks.embedCred.ok === true && apiChecks.embedCred.count === 5, JSON.stringify(apiChecks.embedCred));
  check('跨域重定向不转发 Authorization（401 且目标服务器未收到认证头）', apiChecks.redirect && apiChecks.redirect.ok === false && evilHits > 0 && evilAuthHeaders.every(h => !h), 'evilHits=' + evilHits + ' auth=' + JSON.stringify(evilAuthHeaders));
  check('浏览不存在路径返回友好错误', apiChecks.missing && apiChecks.missing.ok === false && (apiChecks.missing.error || '').includes('不存在'), JSON.stringify(apiChecks.missing));
  check('拒绝包含 .. 的路径穿越', apiChecks.traversal && apiChecks.traversal.ok === false, JSON.stringify(apiChecks.traversal));

  // 清除密码的语义（临时连接）
  const clearPw = JSON.parse(await mev(`(async()=>{
    const r1 = await window.mpcq.nasSave({ protocol:'webdav', name:'临时测试', url:'${DAV_URL}', username:'${USER}', password:'${PASS}' });
    const id = r1.connection && r1.connection.id;
    const r2 = await window.mpcq.nasSave({ id, protocol:'webdav', name:'临时测试', url:'${DAV_URL}', username:'${USER}', password:'', clearPassword:true });
    const t = await window.mpcq.nasTest({ id, protocol:'webdav', url:'${DAV_URL}', username:'${USER}', password:'' });
    await window.mpcq.nasDelete(id);
    return JSON.stringify({ r1, r2, t });
  })()`));
  check('clearPassword 可清除已保存密码，随后测试连接失败', clearPw.r1 && clearPw.r1.ok && clearPw.r1.connection.hasPassword === true && clearPw.r2 && clearPw.r2.ok && clearPw.r2.connection.hasPassword === false && clearPw.t && clearPw.t.ok === false, JSON.stringify(clearPw.t));

  // ---------- 5. SMB 界面流程 ----------
  await mev(`window.mpcq.nasOpen(); true`);
  nasTarget = await openNasTarget();
  nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  nev = makeEv(nasConn);
  await waitFor(nev, `window.__mpcqNas && window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading`, 10000);
  await nev(`document.getElementById('nas-add-btn').click(); true`);
  await waitFor(nev, `window.__mpcqNas.state.view === 'form' && !!document.getElementById('nas-f-host')`, 4000);
  await setField('name', '本地SMB');
  await setField('host', '127.0.0.1');
  await setField('share', SMB_SHARE);
  await nev(`document.querySelector('[data-action="test"]').click(); true`);
  const smbTestMsg = await waitFor(nev, `(()=>{ const el=document.getElementById('nas-form-msg'); return el && el.classList.contains('ok') ? el.textContent : ''; })()`, 12000);
  check('SMB 连接测试成功', !!smbTestMsg && smbTestMsg.includes('连接成功'), smbTestMsg);
  await nev(`document.querySelector('[data-action="save"]').click(); true`);
  const smbReady = await waitFor(nev, `window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading && [...document.querySelectorAll('.nas-row-name')].some(e=>e.textContent==='ffmpeg-test.mp4')`, 12000);
  const smbNames = json(await nev(`JSON.stringify([...document.querySelectorAll('.nas-row-name')].map(e=>e.textContent))`));
  check('SMB 共享目录浏览（文件夹优先，过滤非媒体文件）', !!smbReady && smbNames && smbNames[0] === '子目录' && smbNames.includes('ffmpeg-test.mp4') && smbNames.length === 2, JSON.stringify(smbNames));
  const sideCount = json(await nev(`JSON.stringify([...document.querySelectorAll('.nas-conn-name')].map(e=>e.textContent))`));
  check('侧边栏可保存多个固定地址', Array.isArray(sideCount) && sideCount.length === 2 && sideCount.includes('本地SMB'), JSON.stringify(sideCount));

  // 进入子目录播放 UNC
  await clickRowByName(nev, '子目录');
  const subReady = await waitFor(nev, `window.__mpcqNas.state.browse.path === '子目录' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length === 1`, 10000);
  await clickRowByName(nev, 'ffmpeg-test2.mp4');
  const nasClosed4 = await waitNasClosed(8000);
  const uncPathOk = await waitFor(mev, `window.mpcq.mpv('get_property',['path']).then(p=>String(p||'')==='\\\\\\\\127.0.0.1\\\\${SMB_SHARE}\\\\子目录\\\\ffmpeg-test2.mp4')`, 12000);
  const uncPath = await mev(`window.mpcq.mpv('get_property',['path']).then(p=>String(p||''))`);
  let ut1 = -1, uncAdvanced = false;
  for (let i = 0; i < 50; i++) {
    const t = await mev(`window.mpcq.mpv('get_property',['time-pos']).then(v=>typeof v==='number'?v:-1).catch(()=>-1)`);
    if (typeof t === 'number' && t >= 0) {
      if (ut1 >= 0 && t > ut1 + 0.05) { uncAdvanced = true; break; }
      ut1 = t;
    }
    await sleep(200);
  }
  check('SMB 媒体文件以 UNC 路径直接播放并前进', nasClosed4 && !!subReady && !!uncPathOk && uncAdvanced, uncPath + ' time-pos=' + ut1);

  // 重开会话恢复 SMB + 返回上级 + 文件夹播放
  await mev(`window.mpcq.nasOpen(); true`);
  nasTarget = await openNasTarget();
  nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  nev = makeEv(nasConn);
  const smbRestored = await waitFor(nev, `window.__mpcqNas && window.__mpcqNas.state.view === 'browse' && window.__mpcqNas.state.browse.path === '子目录' && window.__mpcqNas.state.activeId && window.__mpcqNas.state.connections.length === 2 && !window.__mpcqNas.state.browse.loading`, 10000);
  check('SMB 会话恢复上次连接与子目录', !!smbRestored);
  await nev(`document.querySelector('.nas-toolbar [data-action="up"]').click(); true`);
  const upReady = await waitFor(nev, `window.__mpcqNas.state.browse.path === '' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-row').length === 2`, 10000);
  await nev(`document.querySelector('.nas-toolbar [data-action="folder-play"]').click(); true`);
  const nasClosed5 = await waitNasClosed(8000);
  const smbPlOk = await waitFor(mev, `window.mpcq.mpv('get_property',['playlist']).then(pl=>JSON.stringify(pl||[])).then(s=>{ const a=JSON.parse(s)||[]; return a.length===1 && String(a[0].filename).includes('ffmpeg-test.mp4') && !String(a[0].filename).includes('ffmpeg-test2'); })`, 12000);
  check('SMB 文件夹播放：替换为共享根目录视频并返回上级正常', !!upReady && nasClosed5 && !!smbPlOk, await mev(`window.mpcq.mpv('get_property',['playlist']).then(pl=>JSON.stringify((pl||[]).map(x=>x.filename)))`));

  // ---------- 6. 编辑留空密码 / 删除 ----------
  await mev(`window.mpcq.nasOpen(); true`);
  nasTarget = await openNasTarget();
  nasConn = await connect(nasTarget.webSocketDebuggerUrl);
  nev = makeEv(nasConn);
  await waitFor(nev, `window.__mpcqNas && window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading && document.querySelectorAll('.nas-conn').length === 2`, 10000);
  // 点击侧边栏 WebDAV 连接（名字为默认 host:port）
  await nev(`(()=>{ const rows=[...document.querySelectorAll('.nas-conn')]; const r=rows.find(x=>x.querySelector('.nas-conn-sub')?.textContent.includes('WEBDAV')); if(!r) return false; r.click(); return true; })()`);
  await waitFor(nev, `window.__mpcqNas.state.browse.loading === false && document.querySelectorAll('.nas-row').length === 5`, 10000);
  // 点开 WebDAV 连接编辑
  await nev(`(()=>{ const rows=[...document.querySelectorAll('.nas-conn')]; const r=rows.find(x=>x.querySelector('.nas-conn-sub')?.textContent.includes('WEBDAV')); if(!r) return false; r.querySelector('.nas-conn-edit').click(); return true; })()`);
  const editForm = json(await nev(`JSON.stringify({ mode: window.__mpcqNas.state.form && window.__mpcqNas.state.form.mode, hasPassword: window.__mpcqNas.state.form && window.__mpcqNas.state.form.hasPassword, pwVal: (document.querySelector('[data-field="password"]')||{}).value, pwPh: (document.querySelector('[data-field="password"]')||{}).placeholder || '', clear: document.body.textContent.includes('清除已保存的密码'), del: document.body.textContent.includes('删除') })`));
  check('编辑已保存连接：密码留空、显示保留密码提示与清除选项', editForm && editForm.mode === 'edit' && editForm.hasPassword === true && editForm.pwVal === '' && /留空/.test(editForm.pwPh) && editForm.clear && editForm.del, JSON.stringify(editForm));
  await setField('name', '家里的 NAS');
  await nev(`document.querySelector('[data-action="save"]').click(); true`);
  const renamed = await waitFor(nev, `window.__mpcqNas.state.view === 'browse' && !window.__mpcqNas.state.browse.loading && document.body.textContent.includes('家里的 NAS')`, 10000);
  const dvConn = listFromMain[0].id;
  const keepTest = json(await mev(`window.mpcq.nasTest({ id:${JSON.stringify(dvConn)}, protocol:'webdav', url:'${DAV_URL}', username:'${USER}', password:'' }).then(r=>JSON.stringify(r))`));
  const storeAfterEdit = readStore();
  const dvRaw = storeAfterEdit && storeAfterEdit.connections.find(c => c.id === dvConn);
  check('编辑名称且密码留空时沿用原密码（配置仍加密）', !!renamed && keepTest && keepTest.ok === true && dvRaw && /^[ep]:/.test(dvRaw.password) && dvRaw.name === '家里的 NAS', JSON.stringify(keepTest));

  // 删除 WebDAV（两次点击确认）
  await nev(`(()=>{ const rows=[...document.querySelectorAll('.nas-conn')]; const r=rows.find(x=>x.querySelector('.nas-conn-name')?.textContent==='家里的 NAS'); if(!r) return false; r.querySelector('.nas-conn-edit').click(); return true; })()`);
  await waitFor(nev, `window.__mpcqNas.state.view === 'form' && window.__mpcqNas.state.form.mode === 'edit'`, 4000);
  await nev(`document.querySelector('[data-action="delete"]').click(); true`);
  const armed = await waitFor(nev, `(()=>{ const b=document.querySelector('[data-action="delete"]'); return b && b.textContent.includes('确认删除') ? b.textContent : ''; })()`, 3000);
  await nev(`document.querySelector('[data-action="delete"]').click(); true`);
  const deleted = await waitFor(nev, `window.__mpcqNas.state.view === 'browse' && window.__mpcqNas.state.connections.length === 1 && document.querySelectorAll('.nas-conn').length === 1`, 10000);
  check('删除连接需要二次确认，删除后自动切换到剩余连接', !!armed && !!deleted, armed);

  // 删除剩余 SMB
  await nev(`(()=>{ const r=document.querySelector('.nas-conn'); if(!r) return false; r.querySelector('.nas-conn-edit').click(); return true; })()`);
  await waitFor(nev, `window.__mpcqNas.state.view === 'form' && window.__mpcqNas.state.form.mode === 'edit'`, 4000);
  await nev(`document.querySelector('[data-action="delete"]').click(); true`);
  await sleep(200);
  await nev(`document.querySelector('[data-action="delete"]').click(); true`);
  const allGone = await waitFor(nev, `window.__mpcqNas.state.view === 'empty' && window.__mpcqNas.state.connections.length === 0 && document.getElementById('nas-content').textContent.includes('没有保存的存储')`, 10000);
  const storeEmpty = readStore();
  check('删除全部连接后回到空状态且配置文件已清空', !!allGone && storeEmpty && Array.isArray(storeEmpty.connections) && storeEmpty.connections.length === 0, storeEmpty && storeEmpty.connections && storeEmpty.connections.length);

  // 关闭前收集当前 NAS 窗口的未捕获错误
  const nasErrs = json(await nev(`JSON.stringify(window.__errs||[])`));
  // 关闭按钮
  await nev(`document.getElementById('nas-close').click(); true`);
  const closedByBtn = await waitNasClosed(6000);
  check('标题栏关闭按钮可关闭 NAS 窗口', closedByBtn);

  // 页面错误检查
  const mainErrs = json(await mev(`JSON.stringify(window.__errs||[])`));
  check('主窗口渲染进程无未捕获错误', Array.isArray(mainErrs) && mainErrs.length === 0, JSON.stringify(mainErrs));
  check('NAS 窗口渲染进程无未捕获错误', Array.isArray(nasErrs) && nasErrs.length === 0, JSON.stringify(nasErrs));

  // 汇总
  await sleep(300);
  const failed = results.filter(r => !r.ok);
  console.log(`\nNAS verification: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('FAILED: ' + failed.map(f => f.name).join(' | '));
    process.exitCode = 1;
  }
})().catch(err => {
  console.error('[FATAL]', err && err.stack ? err.stack : err);
  console.error('--- logs tail ---\n' + logs.slice(-2500));
  process.exitCode = 1;
}).finally(async () => {
  try { if (mainConn) { try { await mev(`window.mpcq.nasClose(); true`); } catch (e) {} } } catch (e) {}
  await sleep(300);
  try { if (child && !exited) { child.kill(); } } catch (e) { /* ignore */ }
  try { davServer.close(); evilServer.close(); } catch (e) { /* ignore */ }
  setTimeout(() => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    process.exit(process.exitCode || 0);
  }, 600);
});