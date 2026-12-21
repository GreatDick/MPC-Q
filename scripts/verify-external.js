#!/usr/bin/env node
/**
 * v1.12.0 回归验证（隔离 APPDATA，不影响本机真实配置）：
 *  - 自动播放下一集：单文件打开时自动按同目录自然排序连播第 2、3 集；最后一集结束不回头循环
 *  - 关闭「自动播放下一集」后停在当前文件；单文件循环不触发同目录连播；显式多文件列表不额外追加
 *  - 外部滤镜：vf / af 真实写入 mpv，外部音频滤镜与响度归一化自动组合、清理
 *  - 无效外部滤镜保存被拒绝、配置与当前 mpv 滤镜保持不变
 *  - 外部解码器：vd / ad 写入 mpv 并实际解码播放；非法格式被拒绝
 *  - 外部渲染器：参数校验（非法驱动、GPU 接口/上下文不匹配被拒绝）
 *  - 设置窗口「扩展」页：导航、控件、GPU 接口联动上下文、保存失败提示且窗口不关闭、保存成功关闭
 *  - 重启后自定义 --vo / --gpu-api / --gpu-context 真正生效且播放正常
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9294;
const ORIG = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/';
const TMP = path.join(os.tmpdir(), 'mpvq-external-test-' + process.pid);
const MEDIA_DIR = path.join(TMP, 'media');
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(APPDATA, { recursive: true });
const MEDIA_SRC = path.join(ORIG, 'ffmpeg-test.mp4');
const MEDIA_SRC2 = path.join(ORIG, 'ffmpeg-test2.mp4');
const EP1 = path.join(MEDIA_DIR, '剧集 1.mp4');
const EP2 = path.join(MEDIA_DIR, '剧集 2.mp4');
const EP3 = path.join(MEDIA_DIR, '剧集 3.mp4');
fs.copyFileSync(MEDIA_SRC, EP1);
fs.copyFileSync(MEDIA_SRC2, EP2);
fs.copyFileSync(MEDIA_SRC, EP3);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 240) : ''}`);
}

let idSeq = 500;
const nextId = () => idSeq++;
async function cdp(ws, method, params) {
  const id = nextId();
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
async function openWs(url) { const ws = new WebSocket(url); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); return ws; }
async function targetOf(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); const f = list.find(predicate); if (f) return f; }
    catch (e) { /* retry */ }
    await sleep(200);
  }
  return null;
}
const settingsFile = path.join(APPDATA, 'MPV-Q', 'settings.json');
function readDiskSettings() { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { return {}; } }

async function launch() {
  const env = { ...process.env, APPDATA, MPVQ_TEST_NO_DIALOG: '1', MPVQ_TEST_NO_SHELL: '1' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const target = await targetOf(t => t.type === 'page' && t.url.includes('index.html'));
  if (!target) throw new Error('main page missing: ' + logs.slice(-2000));
  const ws = await openWs(target.webSocketDebuggerUrl);
  for (let i = 0; i < 60; i++) {
    if (await ev(ws, `!!window.__mpvq && !!window.__mpvq.player`)) break;
    await sleep(300);
  }
  await sleep(700);
  return { child, ws };
}
async function closeApp(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  try { await ev(app.ws, `window.mpvq.windowAction('close'); true`).catch(() => {}); } catch (e) { /* ignore */ }
  await new Promise(r => { app.child.once('exit', r); setTimeout(() => { try { app.child.kill(); } catch (e) {} r(); }, 8000); });
}
const applyRaw = async (ws, patch) => ev(ws,
  `(async()=>{try{await window.mpvq.setSettings(${JSON.stringify(patch)});return 'OK'}catch(e){return 'ERR:'+String((e&&e.message)||e)}})()`);
const apply = async (ws, patch) => { const r = await applyRaw(ws, patch); await sleep(350); return r; };
const props = async (ws, names) => {
  try { return JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpvq.getProps(${JSON.stringify(names)})))()`)); }
  catch (e) { return {}; }
};
const propStr = v => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
const normPath = p => String(p || '').replace(/\//g, '\\').toLowerCase();
async function waitFor(fn, timeout = 7000, step = 200) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(step);
  }
  return last;
}

(async () => {
  let app = null;
  try {
    app = await launch();
    let ws = app.ws;
    await apply(ws, {
      audio: { audioDevice: 'null', volumeNormalize: false },
      playback: { autoplayNext: true, keepOpen: true, loopMode: 'off', rememberPos: false }
    });

    // ===== 1. 自动播放下一集：单文件同目录自然排序连播 =====
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    await sleep(900);
    let p = await props(ws, ['path', 'playlist', 'playlist-pos', 'eof-reached']);
    check('单文件打开：播放列表只有 1 项并开始播放第 1 集',
      normPath(p.path) === normPath(EP1) && Array.isArray(p.playlist) && p.playlist.length === 1,
      JSON.stringify({ path: p.path, len: p.playlist && p.playlist.length }));

    const gotEp2 = await waitFor(async () => {
      const q = await props(ws, ['path', 'playlist', 'playlist-pos']);
      return normPath(q.path) === normPath(EP2) ? q : null;
    }, 8000);
    check('第 1 集播完自动切到同目录第 2 集', !!gotEp2, JSON.stringify(gotEp2 && { path: gotEp2.path, len: gotEp2.playlist && gotEp2.playlist.length, pos: gotEp2['playlist-pos'] }));
    check('自动连播把第 2 集追加进播放列表（保留第 1 集）',
      !!gotEp2 && Array.isArray(gotEp2.playlist) && gotEp2.playlist.length === 2 &&
      normPath(gotEp2.playlist[0].filename) === normPath(EP1) && normPath(gotEp2.playlist[1].filename) === normPath(EP2),
      JSON.stringify(gotEp2 && gotEp2.playlist && gotEp2.playlist.map(e => e.filename)));

    const gotEp3 = await waitFor(async () => {
      const q = await props(ws, ['path', 'playlist', 'playlist-pos']);
      return normPath(q.path) === normPath(EP3) ? q : null;
    }, 8000);
    check('第 2 集播完继续自动切到第 3 集', !!gotEp3, JSON.stringify(gotEp3 && { path: gotEp3.path, len: gotEp3.playlist && gotEp3.playlist.length, pos: gotEp3['playlist-pos'] }));
    check('连播链第 3 集加入播放列表且顺序正确',
      !!gotEp3 && gotEp3.playlist.length === 3 && normPath(gotEp3.playlist[2].filename) === normPath(EP3) && gotEp3['playlist-pos'] === 2,
      JSON.stringify(gotEp3 && { list: gotEp3.playlist.map(e => e.filename), pos: gotEp3['playlist-pos'] }));

    // 第 3 集结束后：同目录已是最后一集，不回头循环，列表不再变化
    await sleep(3200);
    p = await props(ws, ['path', 'playlist', 'eof-reached', 'pause']);
    check('最后一集播完停在第 3 集，不循环回第 1 集、不重复追加',
      normPath(p.path) === normPath(EP3) && p.playlist.length === 3 && p['eof-reached'] === true,
      JSON.stringify({ path: p.path, len: p.playlist.length, eof: p['eof-reached'] }));

    // ===== 2. 关闭自动播放下一项 =====
    await apply(ws, { playback: { autoplayNext: false, keepOpen: true } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    await sleep(3400);
    p = await props(ws, ['path', 'playlist', 'eof-reached']);
    check('关闭自动播放下一项：第 1 集播完停住，不切第 2 集',
      normPath(p.path) === normPath(EP1) && p.playlist.length === 1 && p['eof-reached'] === true,
      JSON.stringify({ path: p.path, len: p.playlist.length, eof: p['eof-reached'] }));

    // ===== 2b. 关闭「保持画面」（keep-open=no）时自动连播仍生效 =====
    await apply(ws, { playback: { autoplayNext: true, keepOpen: false, loopMode: 'off' } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    const koEp2 = await waitFor(async () => {
      const q = await props(ws, ['path', 'playlist']);
      return normPath(q.path) === normPath(EP2) ? q : null;
    }, 8000);
    check('keep-open=no 时单文件播完也能自动播放第 2 集',
      !!koEp2 && Array.isArray(koEp2.playlist) && koEp2.playlist.length === 2,
      JSON.stringify(koEp2 && { path: koEp2.path, len: koEp2.playlist && koEp2.playlist.length }));
    await apply(ws, { playback: { keepOpen: true } });

    // ===== 3. 单文件循环：不触发同目录连播 =====
    await apply(ws, { playback: { autoplayNext: true, loopMode: 'one' } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    await sleep(3300);
    p = await props(ws, ['path', 'playlist', 'time-pos', 'loop-file', 'eof-reached']);
    check('单文件循环时不自动追加下一集',
      normPath(p.path) === normPath(EP1) && p.playlist.length === 1 && p['loop-file'] === 'inf',
      JSON.stringify({ path: p.path, len: p.playlist.length, 'loop-file': p['loop-file'], pos: p['time-pos'] }));

    // ===== 4. 显式多文件列表不触发同目录追加 =====
    await apply(ws, { playback: { autoplayNext: true, loopMode: 'off' } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP2)}, ${JSON.stringify(EP1)}], false); true`);
    await sleep(5400);
    p = await props(ws, ['path', 'playlist', 'eof-reached']);
    check('显式多文件播放列表播到末尾不追加同目录文件',
      normPath(p.path) === normPath(EP1) && p.playlist.length === 2,
      JSON.stringify({ path: p.path, len: p.playlist.length, eof: p['eof-reached'] }));

    // ===== 5. 外部滤镜：写入 mpv 并与响度归一化组合 =====
    // 模拟用户在 mpv.conf / 脚本里已有的基础滤镜：外部滤镜必须追加而不是覆盖它
    await ev(ws, `window.mpvq.mpv('vf',['add','lavfi=[hflip]']); true`);
    await sleep(200);
    let r = await apply(ws, { external: { videoFilters: 'lavfi=[negate]', audioFilters: 'lavfi=[volume=0.5]' } });
    check('合法外部滤镜保存成功', r === 'OK', r);
    p = await props(ws, ['vf', 'af']);
    check('外部视频滤镜写入 mpv vf', propStr(p.vf).includes('lavfi') && propStr(p.vf).includes('negate'), propStr(p.vf));
    check('外部滤镜追加而不覆盖已有基础滤镜', propStr(p.vf).includes('hflip'), propStr(p.vf));
    check('外部音频滤镜写入 mpv af', propStr(p.af).includes('lavfi') && propStr(p.af).includes('volume'), propStr(p.af));

    r = await apply(ws, { audio: { volumeNormalize: true } });
    p = await props(ws, ['af']);
    check('外部音频滤镜与响度归一化同时存在', propStr(p.af).includes('volume') && propStr(p.af).includes('loudnorm'), propStr(p.af));

    r = await apply(ws, { external: { audioFilters: '' } });
    p = await props(ws, ['af']);
    check('清空外部音频滤镜后只保留响度归一化', !propStr(p.af).includes('volume') && propStr(p.af).includes('loudnorm'), propStr(p.af));

    r = await apply(ws, { audio: { volumeNormalize: false } });
    p = await props(ws, ['af']);
    check('关闭响度归一化后 af 清空', r === 'OK' && Array.isArray(p.af) && p.af.length === 0, propStr(p.af));

    // 无效滤镜：拒绝保存，配置与运行中的 mpv 都不变
    const beforeBad = await props(ws, ['vf']);
    const diskBeforeBad = readDiskSettings();
    r = await applyRaw(ws, { external: { videoFilters: 'nosuchfilter=abc' } });
    await sleep(300);
    p = await props(ws, ['vf']);
    const diskAfterBad = readDiskSettings();
    check('无效外部视频滤镜被拒绝并返回错误', String(r).startsWith('ERR:'), r);
    check('无效滤镜不改变当前 mpv 滤镜', propStr(p.vf).includes('negate'), propStr(p.vf));
    check('无效滤镜不写入配置文件',
      diskAfterBad.external && diskAfterBad.external.videoFilters === 'lavfi=[negate]' &&
      diskAfterBad.external.videoFilters === diskBeforeBad.external.videoFilters,
      JSON.stringify(diskAfterBad.external && diskAfterBad.external.videoFilters));

    // ===== 6. 外部解码器：vd / ad 写入并实际可用 =====
    r = await apply(ws, { external: { videoDecoder: 'h264', audioDecoder: 'aac' } });
    p = await props(ws, ['vd', 'ad']);
    check('外部解码器保存成功并写入 mpv vd/ad', r === 'OK' && String(p.vd).includes('h264') && String(p.ad).includes('aac'), JSON.stringify({ vd: p.vd, ad: p.ad }));

    await apply(ws, { playback: { autoplayNext: false } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    const decoded = await waitFor(async () => {
      const q = await props(ws, ['path', 'time-pos', 'video-codec', 'audio-codec']);
      return normPath(q.path) === normPath(EP1) && typeof q['time-pos'] === 'number' && q['time-pos'] > 0.8 ? q : null;
    }, 4000);
    check('指定 h264/aac 解码器后视频仍正常解码播放',
      !!decoded && /h\.?264/i.test(String(decoded['video-codec'] || '')) && /aac/i.test(String(decoded['audio-codec'] || '')),
      JSON.stringify(decoded));

    const diskBeforeDec = readDiskSettings();
    r = await applyRaw(ws, { external: { videoDecoder: 'h264, bad decoder!' } });
    const diskAfterDec = readDiskSettings();
    check('非法解码器列表被拒绝且不落盘',
      String(r).startsWith('ERR:') && diskAfterDec.external.videoDecoder === diskBeforeDec.external.videoDecoder &&
      diskAfterDec.external.videoDecoder === 'h264', r);

    r = await apply(ws, { external: { videoDecoder: '', audioDecoder: '' } });
    p = await props(ws, ['vd', 'ad']);
    check('清空外部解码器后恢复 mpv 默认', r === 'OK' && !String(p.vd || '').includes('h264') && !String(p.ad || '').includes('aac'),
      JSON.stringify({ vd: p.vd, ad: p.ad }));

    // ===== 7. 外部渲染器参数校验 =====
    r = await apply(ws, { external: { vo: 'gpu', gpuApi: 'd3d11', gpuContext: 'd3d11' } });
    let saved = await ev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
    let disk = readDiskSettings();
    check('合法外部渲染器设置保存成功并落盘',
      r === 'OK' && JSON.parse(saved).external.vo === 'gpu' &&
      disk.external.vo === 'gpu' && disk.external.gpuApi === 'd3d11' && disk.external.gpuContext === 'd3d11',
      JSON.stringify(disk.external));

    r = await applyRaw(ws, { external: { gpuApi: 'vulkan', gpuContext: 'win' } });
    disk = readDiskSettings();
    check('GPU 接口与上下文不匹配被拒绝', String(r).startsWith('ERR:') && /不匹配/.test(String(r)), r);
    check('不匹配的渲染器设置未落盘', disk.external.gpuApi === 'd3d11' && disk.external.gpuContext === 'd3d11', JSON.stringify(disk.external));

    r = await applyRaw(ws, { external: { vo: 'evil-vo' } });
    check('不支持的视频输出驱动被拒绝', String(r).startsWith('ERR:') && /不支持的视频渲染器/.test(String(r)), r);

    // ===== 8. 设置窗口「扩展」页 UI =====
    await ev(ws, `window.mpvq.settingsOpen('external'); true`);
    const stTarget = await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 10000);
    if (!stTarget) throw new Error('settings window missing');
    const sws = await openWs(stTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 40; i++) { if (await ev(sws, `!!window.__mpvqSettings && !!document.querySelector('[data-key="external.videoFilters"]')`)) break; await sleep(250); }
    const ui = JSON.parse(await ev(sws, `JSON.stringify({
      title: document.getElementById('settings-title').textContent,
      nav: Array.from(document.querySelectorAll('#settings-nav .nav-item')).map(b=>b.dataset.section),
      active: (document.querySelector('#settings-nav .nav-item.active')||{}).dataset && document.querySelector('#settings-nav .nav-item.active').dataset.section,
      hasVf: !!document.querySelector('[data-key="external.videoFilters"]'),
      hasAf: !!document.querySelector('[data-key="external.audioFilters"]'),
      hasVd: !!document.querySelector('[data-key="external.videoDecoder"]'),
      hasAd: !!document.querySelector('[data-key="external.audioDecoder"]'),
      hasVo: !!document.querySelector('.dd[data-key="external.vo"]'),
      hasGpuApi: !!document.querySelector('.dd[data-key="external.gpuApi"]'),
      hasGpuCtx: !!document.querySelector('.dd[data-key="external.gpuContext"]'),
      voVal: (document.querySelector('.dd[data-key="external.vo"] .dd-value')||{}).dataset && document.querySelector('.dd[data-key="external.vo"] .dd-value').dataset.value,
      gpuVal: (document.querySelector('.dd[data-key="external.gpuApi"] .dd-value')||{}).dataset && document.querySelector('.dd[data-key="external.gpuApi"] .dd-value').dataset.value,
      ctxVal: (document.querySelector('.dd[data-key="external.gpuContext"] .dd-value')||{}).dataset && document.querySelector('.dd[data-key="external.gpuContext"] .dd-value').dataset.value
    })`));
    check('设置导航包含「扩展」且页面标题/控件完整',
      ui.title === '扩展' && ui.nav.includes('external') && ui.active === 'external' &&
      ui.hasVf && ui.hasAf && ui.hasVd && ui.hasAd && ui.hasVo && ui.hasGpuApi && ui.hasGpuCtx,
      JSON.stringify(ui));
    check('扩展页回显已保存的外部渲染器设置',
      ui.voVal === 'gpu' && ui.gpuVal === 'd3d11' && ui.ctxVal === 'd3d11',
      JSON.stringify({ vo: ui.voVal, api: ui.gpuVal, ctx: ui.ctxVal }));

    // 切换 GPU 接口 → 上下文自动联动
    await ev(sws, `document.querySelector('.dd[data-key="external.gpuApi"] .dd-value').click(); true`);
    await sleep(120);
    await ev(sws, `document.querySelector('.dd[data-key="external.gpuApi"] .dd-list button[data-value="vulkan"]').click(); true`);
    await sleep(200);
    const linked = JSON.parse(await ev(sws, `JSON.stringify({
      api: document.querySelector('.dd[data-key="external.gpuApi"] .dd-value').dataset.value,
      ctx: document.querySelector('.dd[data-key="external.gpuContext"] .dd-value').dataset.value,
      stateCtx: window.__mpvqSettings.settings.external.gpuContext
    })`));
    check('切换 GPU 接口为 Vulkan 时上下文自动切换为 winvk',
      linked.api === 'vulkan' && linked.ctx === 'winvk' && linked.stateCtx === 'winvk', JSON.stringify(linked));

    // 切回 d3d11，自动联动回 d3d11
    await ev(sws, `document.querySelector('.dd[data-key="external.gpuApi"] .dd-value').click(); true`);
    await sleep(100);
    await ev(sws, `document.querySelector('.dd[data-key="external.gpuApi"] .dd-list button[data-value="d3d11"]').click(); true`);
    await sleep(150);

    // 输入无效滤镜点击保存：提示失败、窗口保持打开、配置不变
    await ev(sws, `(()=>{const t=document.querySelector('[data-key="external.videoFilters"]');t.value='nosuchfilter=abc';t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('btn-settings-save').click();return true})()`);
    await sleep(900);
    const afterBadSave = JSON.parse(await ev(sws, `JSON.stringify({
      toast: (document.getElementById('settings-toast')||{}).textContent || '',
      toastVisible: !document.getElementById('settings-toast').classList.contains('hidden'),
      open: !document.getElementById('settings-overlay').classList.contains('hidden')
    })`).catch(() => '{}'));
    disk = readDiskSettings();
    check('设置页保存无效滤镜：提示保存失败且不关闭页面',
      /保存失败/.test(afterBadSave.toast) && afterBadSave.toastVisible && afterBadSave.open,
      JSON.stringify(afterBadSave));
    check('设置页保存无效滤镜后配置文件保持原值', disk.external.videoFilters === 'lavfi=[negate]', disk.external.videoFilters);

    // 改为合法滤镜并保存：成功落盘、设置窗口关闭
    await ev(sws, `(()=>{const t=document.querySelector('[data-key="external.videoFilters"]');t.value='lavfi=[hqdn3d=1.5:1.5:6:6]';t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('btn-settings-save').click();return true})()`);
    await sleep(1000);
    disk = readDiskSettings();
    check('设置页保存合法滤镜成功并落盘',
      disk.external.videoFilters === 'lavfi=[hqdn3d=1.5:1.5:6:6]' && disk.external.gpuApi === 'd3d11' && disk.external.gpuContext === 'd3d11',
      JSON.stringify({ vf: disk.external.videoFilters, api: disk.external.gpuApi, ctx: disk.external.gpuContext }));
    p = await props(ws, ['vf']);
    check('设置页保存后新视频滤镜在运行中的 mpv 立即生效', propStr(p.vf).includes('hqdn3d'), propStr(p.vf));
    const stStillOpen = !!(await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 400));
    check('保存成功后独立设置窗口已关闭', !stStillOpen);

    // 清理运行中的滤镜，保持重启场景干净
    // 切换到自定义渲染器时播放内核已热重启，运行中手动追加的基础滤镜被清空；这里重新模拟 mpv.conf 里的基础滤镜。
    await ev(ws, `window.mpvq.mpv('vf',['add','lavfi=[hflip]']); true`);
    await sleep(150);
    await apply(ws, { external: { videoFilters: '', audioFilters: '', videoDecoder: '', audioDecoder: '' } });
    p = await props(ws, ['vf', 'af']);
    check('清空外部滤镜只移除播放器管理的滤镜，保留基础滤镜',
      !propStr(p.vf).includes('negate') && propStr(p.vf).includes('hflip') && !propStr(p.af).includes('volume'), JSON.stringify({ vf: p.vf, af: p.af }));

    // ===== 9. 重启应用：自定义渲染器启动参数真实生效 =====
    await closeApp(app);
    app = await launch();
    ws = app.ws;
    p = await props(ws, ['vo', 'gpu-api', 'gpu-context']);
    const voStr = propStr(p.vo);
    const apiStr = propStr(p['gpu-api']);
    const ctxStr = propStr(p['gpu-context']);
    check('重启后自定义渲染器参数生效',
      voStr.includes('"name":"gpu"') && !voStr.includes('gpu-next') && apiStr.includes('d3d11') && ctxStr.includes('d3d11'),
      JSON.stringify({ vo: p.vo, 'gpu-api': p['gpu-api'], 'gpu-context': p['gpu-context'] }));

    await apply(ws, { audio: { audioDevice: 'null' }, playback: { autoplayNext: false } });
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(EP1)}], false); true`);
    const playing = await waitFor(async () => {
      const q = await props(ws, ['path', 'time-pos', 'video-codec']);
      return normPath(q.path) === normPath(EP1) && typeof q['time-pos'] === 'number' && q['time-pos'] > 0.6 ? q : null;
    }, 5000);
    check('使用自定义渲染器仍能正常播放视频', !!playing, JSON.stringify(playing));
  } catch (e) {
    check('脚本异常: ' + (e && e.message ? e.message : e), false);
  } finally {
    try { await closeApp(app); } catch (e) { /* ignore */ }
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\nResult: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) { console.log('Failed: ' + failed.map(f => f.name).join(' | ')); process.exit(1); }
  process.exit(0);
})();