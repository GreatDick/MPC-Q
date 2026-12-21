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
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const PORT = 9331;
const MEDIA_PORT = 9332;
const RTSP_PORT = 9333;
const RTMP_PORT = 9334;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { normalizeMediaSource, isNetworkSource, SUPPORTED_MEDIA } = require(path.join(ROOT, 'src/main/mpv-controller'));
const results = [];
let seq = 1;
function check(name, ok, detail) { results.push(!!ok); console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`); }

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 20000);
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
  // MPVQ_MPV_EXE 是「被测播放器使用哪个 mpv」的开关，两者不要混用。
  const mpvExe = path.join(ROOT, 'vendor', 'mpv', 'x64', 'mpv.exe');
  const tsPath = path.join(os.tmpdir(), 'mpvq-verify-hls-seg.ts');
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

/**
 * 本地 RTSP 服务器：用生成的 TS 分片通过 RTP/AVP 33（MP2T）+ TCP interleaved 推送，
 * 让 mpv 走真正的 rtsp:// 拉流路径，而不只是验证字符串是否被接受。
 */
async function startRtspServer(ts) {
  const sdp = [
    'v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=MPV-Q RTSP verification',
    'c=IN IP4 0.0.0.0', 't=0 0', 'm=video 0 RTP/AVP 33',
    'a=rtpmap:33 MP2T/90000', 'a=control:track1', ''
  ].join('\r\n');
  const base = `rtsp://127.0.0.1:${RTSP_PORT}/live/`;
  const server = net.createServer(socket => {
    let buf = Buffer.alloc(0);
    let pumping = false;
    let pos = 0, seq = 1, clock = 0, destroyed = false;
    socket.setNoDelay(true);
    const reply = (status, cseq, extra, body, session) => {
      if (destroyed) return;
      const lines = [`RTSP/1.0 ${status}`, `CSeq: ${cseq}`];
      if (session) lines.push('Session: 12345678; timeout=60');
      (extra || []).forEach(x => lines.push(x));
      if (body) lines.push('Content-Type: application/sdp', `Content-Length: ${Buffer.byteLength(body)}`);
      socket.write(lines.join('\r\n') + '\r\n\r\n' + (body || ''));
    };
    const pump = () => {
      if (!pumping || destroyed) return;
      if (pos + 1316 > ts.length) pos = 0;
      const chunk = ts.subarray(pos, pos + 1316);
      pos += 1316;
      const rtp = Buffer.alloc(12 + chunk.length);
      rtp[0] = 0x80; rtp[1] = 33;                       // RTP v2, payload type 33 = MP2T
      rtp.writeUInt16BE(seq++ & 0xffff, 2);
      rtp.writeUInt32BE(clock >>> 0, 4);
      rtp.writeUInt32BE(0x1234abcd, 8);
      chunk.copy(rtp, 12);
      clock = (clock + 3000) >>> 0;                      // 90kHz 时钟
      const frame = Buffer.alloc(4 + rtp.length);
      frame[0] = 0x24; frame[1] = 0;                     // '$' + channel 0
      frame.writeUInt16BE(rtp.length, 2);
      rtp.copy(frame, 4);
      if (!socket.write(frame)) socket.once('drain', () => setImmediate(pump));
      else setImmediate(pump);
    };
    socket.on('data', data => {
      buf = Buffer.concat([buf, data]);
      while (true) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) break;
        const head = buf.subarray(0, end).toString('utf8');
        const lenMatch = /Content-Length:\s*(\d+)/i.exec(head);
        const len = lenMatch ? Number(lenMatch[1]) : 0;
        if (buf.length < end + 4 + len) break;
        buf = buf.subarray(end + 4 + len);
        const lines = head.split('\r\n');
        const [method, uri] = lines[0].split(' ');
        const cseq = (/CSeq:\s*(\d+)/i.exec(head) || [])[1] || '1';
        if (method === 'OPTIONS') {
          reply('200 OK', cseq, ['Public: OPTIONS, DESCRIBE, SETUP, PLAY, PAUSE, TEARDOWN, GET_PARAMETER'], null, false);
        } else if (method === 'DESCRIBE') {
          reply('200 OK', cseq, [`Content-Base: ${base}`], sdp, false);
        } else if (method === 'SETUP') {
          const transport = (/Transport:\s*(.+)/i.exec(head) || [])[1] || 'RTP/AVP/TCP;unicast;interleaved=0-1';
          reply('200 OK', cseq, [`Transport: ${transport};ssrc=1234ABCD`], null, true);
        } else if (method === 'PLAY') {
          reply('200 OK', cseq, ['Range: npt=0.000-', `RTP-Info: url=${base}track1;seq=1;rtptime=0`], null, true);
          if (!pumping) { pumping = true; pump(); }
        } else if (method === 'GET_PARAMETER') {
          reply('200 OK', cseq, ['Content-Length: 0'], null, true);
        } else if (method === 'TEARDOWN') {
          pumping = false; reply('200 OK', cseq, [], null, true);
          setTimeout(() => socket.end(), 30);
        } else {
          reply('200 OK', cseq, [], null, true);
        }
      }
    });
    socket.on('error', () => { pumping = false; });
    socket.on('close', () => { pumping = false; destroyed = true; });
  });
  await new Promise(resolve => server.listen(RTSP_PORT, '127.0.0.1', resolve));
  return { server, url: `rtsp://127.0.0.1:${RTSP_PORT}/live` };
}

/** 记录 mpv 是否真的向 rtmp:// 地址发起了 TCP 连接。 */
async function startRtmpProbe() {
  let connected = 0;
  const server = net.createServer(socket => { connected++; socket.destroy(); });
  await new Promise(resolve => server.listen(RTMP_PORT, '127.0.0.1', resolve));
  return { server, url: `rtmp://127.0.0.1:${RTMP_PORT}/live/stream`, count: () => connected };
}

/** 轮询 mpv 属性，直到拿到有效 time-pos。 */
async function waitPlayback(ws) {
  let out = {};
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    out = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getProps(['path','time-pos','pause'])))()`) || {};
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
  check('rtsps / rtmps / rtmpt / rtmpts 变体支持',
    ['rtsps://cam/live', 'rtmps://host/live', 'rtmpt://host/live', 'rtmpts://host/live']
      .every(u => normalizeMediaSource(u) === u) &&
    isNetworkSource('rtmps://host/live') === true);
  check('裸摄像头地址按端口推断 rtsp / rtmp',
    normalizeMediaSource('192.168.1.64:554/live') === 'rtsp://192.168.1.64:554/live' &&
    normalizeMediaSource('192.168.1.64:8554/cam') === 'rtsp://192.168.1.64:8554/cam' &&
    normalizeMediaSource('192.168.1.64:322/live') === 'rtsps://192.168.1.64:322/live' &&
    normalizeMediaSource('127.0.0.1:1935/live/stream') === 'rtmp://127.0.0.1:1935/live/stream' &&
    normalizeMediaSource('127.0.0.1:9332/stream.mp4') === 'http://127.0.0.1:9332/stream.mp4');
  check('流地址内嵌鉴权信息保留',
    normalizeMediaSource('user:pass@192.168.1.64:554/cam') === 'rtsp://user:pass@192.168.1.64:554/cam');
  check('本地 .m3u8 播放列表支持',
    normalizeMediaSource('C:\\Videos\\list.m3u8') === 'C:\\Videos\\list.m3u8' &&
    SUPPORTED_MEDIA.test('.m3u8'));
  const relProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-relative-probe-'));
  const relProbeFile = path.join(relProbeDir, 'relative-video.mp4');
  fs.writeFileSync(relProbeFile, 'probe');
  const relInput = path.relative(process.cwd(), relProbeFile);
  check('已存在的相对本地媒体路径按当前目录解析为绝对路径',
    normalizeMediaSource(relInput) === path.resolve(relProbeFile) &&
    normalizeMediaSource('relative-video.mp4') !== path.resolve(relProbeFile),
    `input=${relInput}`);
  try { fs.rmSync(relProbeDir, { recursive: true, force: true }); } catch (e) {}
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
  let rtspServer = null;
  let rtmpProbe = null;
  let tsPath = '';
  let rtspUrl = '';
  let rtmpUrl = '';
  try {
    const started = await startMediaServer();
    mediaServer = started.server;
    tsPath = started.tsPath;
    check('本地 HTTP 流服务已就绪', true, `http://127.0.0.1:${MEDIA_PORT}/index.m3u8`);
    const rtsp = await startRtspServer(fs.readFileSync(tsPath));
    rtspServer = rtsp.server; rtspUrl = rtsp.url;
    check('本地 RTSP 流服务已就绪', true, rtspUrl);
    const probe = await startRtmpProbe();
    rtmpProbe = probe; rtmpUrl = probe.url;
    check('本地 RTMP 探测服务已就绪', true, rtmpUrl);
  } catch (e) {
    check('本地流服务已就绪', false, e.stack || e.message);
  }
  const settingsPath = path.join(process.env.APPDATA || '', 'MPV-Q', 'settings.json');
  const backup = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  env.MPVQ_TEST_NO_DIALOG = '1'; env.MPVQ_UPDATE_API_BASE = 'http://127.0.0.1:1';
  const exe = process.env.MPVQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const baseArgs = process.env.MPVQ_EXE ? [] : ['.'];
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
      for (let i = 0; i < 60; i++) { if (await ev(ws, `!!window.__mpvq && !!window.__mpvq.player`)) break; await sleep(300); }

      const conf = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
      check('网络设置默认存在', !!conf.network && conf.network.cache === 'auto' && conf.network.tlsVerify === true,
        JSON.stringify(conf.network));

      const spec = await jev(ws, `JSON.stringify(window.__mpvq.contextMenu.build())`);
      const fileMenu = Array.isArray(spec) ? spec.find(x => x.label === '文件') : null;
      const labels = fileMenu && Array.isArray(fileMenu.items) ? fileMenu.items.map(x => x.label) : [];
      check('右键文件菜单含打开网络地址', labels.some(x => /打开网络地址/.test(x)), JSON.stringify(labels.slice(0, 5)));

      const i18n = await jev(ws, `(()=>{window.i18n.setLanguage('en-US',false);const a=window.t('立即播放');const b=window.t('网络');window.i18n.setLanguage('zh-CN',false);return JSON.stringify({a,b})})()`);
      check('中英文词条可用', i18n && i18n.a === 'Play' && i18n.b === 'Network', JSON.stringify(i18n));

      // 打开对话框
      await ev(ws, `window.mpvq.openUrlDialog(false); true`);
      const urlTarget = await findTarget(u => u.includes('url.html'), 12000);
      check('网络地址窗口可打开', !!urlTarget, urlTarget ? urlTarget.url : logs.slice(-600));
      if (urlTarget) {
        const wsU = new WebSocket(urlTarget.webSocketDebuggerUrl);
        await new Promise((r, j) => { wsU.onopen = r; wsU.onerror = j; });
        for (let i = 0; i < 40; i++) { if (await ev(wsU, `!!window.__mpvqUrlDialog`)) break; await sleep(200); }
        await ev(wsU, `window.__mpvqUrlDialog.input.value='example.com/live/index.m3u8'; window.__mpvqUrlDialog.submit(); true`);
        await sleep(700);
        const dbg = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
        check('裸域名提交后补全 https 并交给 mpv',
          !!dbg.lastNetworkAction && dbg.lastNetworkAction.url === 'https://example.com/live/index.m3u8' &&
          dbg.lastNetworkAction.append === false, JSON.stringify(dbg.lastNetworkAction));
        const closed = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
        check('提交后对话框自动关闭', closed && closed.urlWindowOpen === false, JSON.stringify(closed && closed.urlWindowOpen));
      }

      // 追加模式
      // 用本地 RTSP 地址验证追加，避免向不存在的主机发起 DNS/RTMP 连接拖慢后续断言。
      const appendUrl = rtspUrl || 'rtsp://127.0.0.1:9333/live';
      const appended = await jev(ws, `(async()=>{await window.mpvq.openUrl(${JSON.stringify(appendUrl)},true);return JSON.stringify((await window.mpvq.debugLayout()).lastNetworkAction)})()`);
      check('网络地址可追加到播放列表', appended && appended.append === true && appended.url === appendUrl,
        JSON.stringify(appended));

      // 设置真实写入 mpv
      await ev(ws, `(async()=>{await window.mpvq.setSettings({network:{headers:'Referer: https://example.com/\\nX-Token: abc',userAgent:'MPV-Q-Test',cache:'yes'}});return true})()`);
      await sleep(400);
      const props = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getProps(['http-header-fields','user-agent','cache'])))()`);
      const headers = Array.isArray(props['http-header-fields']) ? props['http-header-fields'] : [];
      check('请求头映射到 mpv', headers.some(h => /Referer: https:\/\/example\.com\//.test(h)) && headers.some(h => /X-Token: abc/.test(h)),
        JSON.stringify(headers));
      // mpv 把 yes 读回 true、no 读回 false（与 no 的读回行为一致）。
      check('User-Agent 与缓存设置映射到 mpv', props['user-agent'] === 'MPV-Q-Test' && (props.cache === 'yes' || props.cache === true),
        JSON.stringify({ ua: props['user-agent'], cache: props.cache }));

      // ---- 真实网络起播（本地 HTTP 服务，不依赖公网）----
      await ev(ws, `window.mpvq.openUrl('http://127.0.0.1:${MEDIA_PORT}/stream.mp4',false); true`);
      const httpState = await waitPlayback(ws);
      check('HTTP 视频地址真实起播',
        typeof httpState['time-pos'] === 'number' && httpState['time-pos'] > 0 &&
        /127\.0\.0\.1/.test(httpState.path || ''), JSON.stringify(httpState));

      await ev(ws, `window.mpvq.openUrl('http://127.0.0.1:${MEDIA_PORT}/index.m3u8',false); true`);
      const hlsState = await waitPlayback(ws);
      check('HLS .m3u8 地址真实起播',
        typeof hlsState['time-pos'] === 'number' && hlsState['time-pos'] > 0 &&
        /index\.m3u8/.test(hlsState.path || ''), JSON.stringify(hlsState));

      // ---- RTSP 传输方式设置 ----
      await ev(ws, `(async()=>{await window.mpvq.setSettings({network:{rtspTransport:'tcp',cache:'auto'}});return true})()`);
      await sleep(400);
      const rtspProp = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getProps(['rtsp-transport'])))()`);
      check('RTSP 传输方式映射到 mpv', rtspProp && rtspProp['rtsp-transport'] === 'tcp',
        JSON.stringify(rtspProp));

      // ---- RTSP 真实起播（本地服务器发送 RTP/TS）----
      await ev(ws, `window.mpvq.openUrl(${JSON.stringify(rtspUrl)},false); true`);
      const rtspState = await waitPlayback(ws);
      check('RTSP 地址真实起播',
        typeof rtspState['time-pos'] === 'number' && rtspState['time-pos'] > 0 &&
        /127\.0\.0\.1/.test(rtspState.path || ''), JSON.stringify(rtspState));

      // ---- RTMP 地址确实送达 mpv 并触发协议连接 ----
      await ev(ws, `window.mpvq.openUrl(${JSON.stringify(rtmpUrl)},false); true`);
      await sleep(800);
      const rtmpDbg = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
      check('RTMP 地址交给 mpv', rtmpDbg && rtmpDbg.lastNetworkAction && rtmpDbg.lastNetworkAction.url === rtmpUrl,
        JSON.stringify(rtmpDbg && rtmpDbg.lastNetworkAction));
      check('RTMP 触发真实协议连接', rtmpProbe && rtmpProbe.count() > 0,
        `connections=${rtmpProbe ? rtmpProbe.count() : 0}`);
    }
  } catch (e) {
    check('应用验收无异常', false, e.stack || e.message);
  } finally {
    if (child.exitCode === null) await new Promise(r => { child.once('exit', r); setTimeout(() => { child.kill(); r(); }, 7000); });
    await sleep(250);
    if (backup === null) { try { fs.unlinkSync(settingsPath); } catch (e) {} }
    else fs.writeFileSync(settingsPath, backup, 'utf8');
    if (mediaServer) await new Promise(r => mediaServer.close(r));
    if (rtspServer) await new Promise(r => rtspServer.close(r));
    if (rtmpProbe) await new Promise(r => rtmpProbe.server.close(r));
    if (tsPath) { try { fs.unlinkSync(tsPath); } catch (e) {} }
  }

  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
