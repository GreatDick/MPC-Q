#!/usr/bin/env node
/**
 * 验收 m3u8 / 网络地址播放链路：
 *  - 地址归一化（裸域名、HLS、rtmp、本地 .m3u8 列表、非法输入）
 *  - 「打开网络地址」窗口可从菜单/快捷键入口打开，提交后写进最近动作并交给 mpv
 *  - 自定义请求头、User-Agent 等网络设置真实映射到 mpv 属性
 *  - 右键菜单与设置导航包含网络入口，中英文词条可用
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const PORT = 9331;
const MEDIA_PORT = 9332;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { normalizeMediaSource, isNetworkSource, SUPPORTED_MEDIA } = require(path.join(ROOT, 'src/main/mpv-controller'));
const results = [];
let seq = 1;
function check(name, ok, detail) { results.push(!!ok); console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`); }

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const h = e => {
      let m; try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', h);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result && m.result.result !== undefined ? m.result.result.value : m.result);
    };
    ws.addEventListener('message', h); ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, expr) => cdp(ws, seq++, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
const jev = async (ws, expr) => { const r = await ev(ws, expr); try { return JSON.parse(r); } catch (_) { return r; } };

async function findTarget(match, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      const t = list.find(x => x.type === 'page' && match(x.url));
      if (t) return t;
    } catch (_) {}
    await sleep(250);
  }
  return null;
}

/** 起一个本地 HTTP 服务，提供 MP4 与标准 HLS 播放列表 + TS 分片，做真实网络起播验证。 */
async function startMediaServer() {
  // 生成 TS 片段只依赖编码能力，固定用随源码分发的 x64 mpv；
  // MPCQ_MPV_EXE 是「被测播放器使用哪个 mpv」的开关，两者不要混用。
  const mpvExe = path.join(ROOT, 'vendor', 'mpv', 'x64', 'mpv.exe');
  const tsPath = path.join(os.tmpdir(), 'mpcq-verify-hls-seg.ts');
  if (fs.existsSync(tsPath)) { try { fs.unlinkSync(tsPath); } catch (e) {} }
  execFileSync(mpvExe, [
    MEDIA, '--no-config', '--no-audio', `--o=${tsPath.replace(/\\/g, '/')}`,
    '--of=mpegts', '--ovc=mpeg2video', '--msg-level=all=warn'
  ], { stdio: 'ignore', timeout: 90000 });
  if (!fs.existsSync(tsPath) || fs.statSync(tsPath).size < 1000) throw new Error('HLS TS 分片生成失败');
  const mp4 = fs.readFileSync(MEDIA);
  const ts = fs.readFileSync(tsPath);
  const playlist = [
    '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MEDIA-SEQUENCE:0', '#EXTINF:6.0,', '/seg.ts', '#EXT-X-ENDLIST', ''
  ].join('\n');
  const server = http.createServer((req, res) => {
    if (req.url === '/stream.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': mp4.length, 'Accept-Ranges': 'bytes' });
      res.end(mp4);
    } else if (req.url === '/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(playlist) });
      res.end(playlist);
    } else if (req.url === '/seg.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': ts.length });
      res.end(ts);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(MEDIA_PORT, '127.0.0.1', resolve));
  return { server, tsPath };
}

/** 轮询 mpv 属性，直到拿到有效 time-pos。 */
async function waitPlayback(ws) {
  let out = {};
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    out = await jev(ws, `(async()=>JSON.stringify(await window.mpcq.getProps(['path','time-pos','pause'])))()`) || {};
    if (typeof out['time-pos'] === 'number' && out['time-pos'] > 0) return out;
  }
  return out;
}

(async () => {
  // ---------- 纯函数 ----------
  check('HLS 地址原样保留（含查询串）',
    normalizeMediaSource('  https://example.com/live/index.m3u8?token=abc  ') === 'https://example.com/live/index.m3u8?token=abc');
  check('裸域名自动补 https',
    normalizeMediaSource('example.com/live.m3u8') === 'https://example.com/live.m3u8');
  check('rtmp / rtsp 流支持',
    normalizeMediaSource('rtmp://host/live/stream') === 'rtmp://host/live/stream' &&
    normalizeMediaSource('rtsp://192.168.1.2/cam') === 'rtsp://192.168.1.2/cam');
  check('本地 .m3u8 播放列表支持',
    normalizeMediaSource('C:\\Videos\\list.m3u8') === 'C:\\Videos\\list.m3u8' &&
    SUPPORTED_MEDIA.test('.m3u8'));
  check('非法输入被拒绝',
    normalizeMediaSource('随便一段文字') === '' && normalizeMediaSource('') === '');
  check('网络分类正确',
    isNetworkSource('https://x/a.m3u8') === true && isNetworkSource('file:///C:/a.mp4') === false);

  const settingsHtml = fs.readFileSync(path.join(ROOT, 'src/renderer/settings.html'), 'utf8');
  check('设置导航含网络分类', /data-section="network"/.test(settingsHtml));
  const uiJs = fs.readFileSync(path.join(ROOT, 'src/renderer/js/app.js'), 'utf8');
  check('Ctrl+U 与右键菜单入口已绑定',
    /e\.key === 'u'/.test(uiJs) && /open-url/.test(uiJs));

  // ---------- 真实应用 ----------
  let mediaServer = null;
  let tsPath = '';
  try {
    const started = await startMediaServer();
    mediaServer = started.server;
    tsPath = started.tsPath;
    check('本地 HTTP 流服务已就绪', true, `http://127.0.0.1:${MEDIA_PORT}/index.m3u8`);
  } catch (e) {
    check('本地 HTTP 流服务已就绪', false, e.stack || e.message);
  }
  const settingsPath = path.join(process.env.APPDATA || '', 'MPC-Q', 'settings.json');
  const backup = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  env.MPCQ_TEST_NO_DIALOG = '1'; env.MPCQ_UPDATE_API_BASE = 'http://127.0.0.1:1';
  const exe = process.env.MPCQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const baseArgs = process.env.MPCQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  try {
    const main = await findTarget(u => u.includes('index.html') || u.endsWith('/'));
    check('应用可启动', !!main, main ? '' : logs.slice(-1200));
    if (main) {
      const ws = new WebSocket(main.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      for (let i = 0; i < 60; i++) { if (await ev(ws, `!!window.__mpcq && !!window.__mpcq.player`)) break; await sleep(300); }

      const conf = await jev(ws, `(async()=>JSON.stringify(await window.mpcq.getSettings()))()`);
      check('网络设置默认存在', !!conf.network && conf.network.cache === 'auto' && conf.network.tlsVerify === true,
        JSON.stringify(conf.network));

      const spec = await jev(ws, `JSON.stringify(window.__mpcq.contextMenu.build())`);
      const fileMenu = Array.isArray(spec) ? spec.find(x => x.label === '文件') : null;
      const labels = fileMenu && Array.isArray(fileMenu.items) ? fileMenu.items.map(x => x.label) : [];
      check('右键文件菜单含打开网络地址', labels.some(x => /打开网络地址/.test(x)), JSON.stringify(labels.slice(0, 5)));

      const i18n = await jev(ws, `(()=>{window.i18n.setLanguage('en-US',false);const a=window.t('立即播放');const b=window.t('网络');window.i18n.setLanguage('zh-CN',false);return JSON.stringify({a,b})})()`);
      check('中英文词条可用', i18n && i18n.a === 'Play' && i18n.b === 'Network', JSON.stringify(i18n));

      // 打开对话框
      await ev(ws, `window.mpcq.openUrlDialog(false); true`);
      const urlTarget = await findTarget(u => u.includes('url.html'), 12000);
      check('网络地址窗口可打开', !!urlTarget, urlTarget ? urlTarget.url : logs.slice(-600));
      if (urlTarget) {
        const wsU = new WebSocket(urlTarget.webSocketDebuggerUrl);
        await new Promise((r, j) => { wsU.onopen = r; wsU.onerror = j; });
        for (let i = 0; i < 40; i++) { if (await ev(wsU, `!!window.__mpcqUrlDialog`)) break; await sleep(200); }
        await ev(wsU, `window.__mpcqUrlDialog.input.value='example.com/live/index.m3u8'; window.__mpcqUrlDialog.submit(); true`);
        await sleep(700);
        const dbg = await jev(ws, `(async()=>JSON.stringify(await window.mpcq.debugLayout()))()`);
        check('裸域名提交后补全 https 并交给 mpv',
          !!dbg.lastNetworkAction && dbg.lastNetworkAction.url === 'https://example.com/live/index.m3u8' &&
          dbg.lastNetworkAction.append === false, JSON.stringify(dbg.lastNetworkAction));
        const closed = await jev(ws, `(async()=>JSON.stringify(await window.mpcq.debugLayout()))()`);
        check('提交后对话框自动关闭', closed && closed.urlWindowOpen === false, JSON.stringify(closed && closed.urlWindowOpen));
      }

      // 追加模式
      const appended = await jev(ws, `(async()=>{await window.mpcq.openUrl('rtmp://host/live/stream',true);return JSON.stringify((await window.mpcq.debugLayout()).lastNetworkAction)})()`);
      check('网络地址可追加到播放列表', appended && appended.append === true && appended.url === 'rtmp://host/live/stream',
        JSON.stringify(appended));

      // 设置真实写入 mpv
      await ev(ws, `(async()=>{await window.mpcq.setSettings({network:{headers:'Referer: https://example.com/\\nX-Token: abc',userAgent:'MPC-Q-Test',cache:'yes'}});return true})()`);
      await sleep(400);
      const props = await jev(ws, `(async()=>JSON.stringify(await window.mpcq.getProps(['http-header-fields','user-agent','cache'])))()`);
      const headers = Array.isArray(props['http-header-fields']) ? props['http-header-fields'] : [];
      check('请求头映射到 mpv', headers.some(h => /Referer: https:\/\/example\.com\//.test(h)) && headers.some(h => /X-Token: abc/.test(h)),
        JSON.stringify(headers));
      // mpv 把 yes 读回 true、no 读回 false（与 no 的读回行为一致）。
      check('User-Agent 与缓存设置映射到 mpv', props['user-agent'] === 'MPC-Q-Test' && (props.cache === 'yes' || props.cache === true),
        JSON.stringify({ ua: props['user-agent'], cache: props.cache }));

      // ---- 真实网络起播（本地 HTTP 服务，不依赖公网）----
      await ev(ws, `window.mpcq.openUrl('http://127.0.0.1:${MEDIA_PORT}/stream.mp4',false); true`);
      const httpState = await waitPlayback(ws);
      check('HTTP 视频地址真实起播',
        typeof httpState['time-pos'] === 'number' && httpState['time-pos'] > 0 &&
        /127\.0\.0\.1/.test(httpState.path || ''), JSON.stringify(httpState));

      await ev(ws, `window.mpcq.openUrl('http://127.0.0.1:${MEDIA_PORT}/index.m3u8',false); true`);
      const hlsState = await waitPlayback(ws);
      check('HLS .m3u8 地址真实起播',
        typeof hlsState['time-pos'] === 'number' && hlsState['time-pos'] > 0 &&
        /index\.m3u8/.test(hlsState.path || ''), JSON.stringify(hlsState));
    }
  } catch (e) {
    check('应用验收无异常', false, e.stack || e.message);
  } finally {
    if (child.exitCode === null) await new Promise(r => { child.once('exit', r); setTimeout(() => { child.kill(); r(); }, 7000); });
    await sleep(250);
    if (backup === null) { try { fs.unlinkSync(settingsPath); } catch (e) {} }
    else fs.writeFileSync(settingsPath, backup, 'utf8');
    if (mediaServer) await new Promise(r => mediaServer.close(r));
    if (tsPath) { try { fs.unlinkSync(tsPath); } catch (e) {} }
  }

  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
