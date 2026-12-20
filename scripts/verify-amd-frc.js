#!/usr/bin/env node
/**
 * AMD 插帧（AFMF / mpv amf_frc）回归（隔离 APPDATA，真实启动 Electron + mpv）：
 *  1) 渲染状态中包含 AMD 插帧字段；随包 x64 mpv 确实带有 amf_frc 滤镜
 *  2) 未安装可用 AMD 驱动时启用会被明确拒绝并说明原因（不再保存一个“设置了没用”的开关）
 *  3) 外部视频滤镜链里手写 amf_frc 会被拒绝，避免空闲挂载在加载文件时导致无画面
 *  4) 在测试用 AMD 环境下启用：配置持久化、自动切到 D3D11/D3D11VA 启动参数、
 *     amf_frc 初始化失败会自动回退为普通播放（有画面、不残留 amf_frc 滤镜）并记录失败原因
 *  5) 设置页「画面」中能看到 AMD 插帧开关/选项/状态与失败或生效信息；重启后保持持久化
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9299;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpcq-amdfrc-test-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 360) : ''}`);
}
let idSeq = 2000;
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
  try { return JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpcq.getProps(${JSON.stringify(names)})))()`)); }
  catch (e) { return {}; }
};
async function waitFor(fn, timeout = 9000, step = 250) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(step); }
  return last;
}
async function targetOf(pred, timeout = 10000) {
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
async function launch(appdata, extraEnv = {}) {
  const env = { ...process.env, APPDATA: appdata, MPCQ_TEST_NO_DIALOG: '1', MPCQ_TEST_NO_SHELL: '1', ...extraEnv };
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
    if (await ev(ws, `!!(window.__mpcq && window.__mpcq.player && window.mpcq)`)) break;
    await sleep(250);
  }
  await sleep(500);
  return { child, ws };
}
async function closeApp(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  try { await ev(app.ws, `window.mpcq.windowAction('close'); true`).catch(() => {}); } catch (e) { /* ignore */ }
  await new Promise(r => {
    app.child.once('exit', r);
    setTimeout(() => { try { app.child.kill(); } catch (e) {} r(); }, 8000);
  });
}
const getSettings = async ws => JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpcq.getSettings()))()`));
const renderStatus = async ws => JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpcq.renderStatus()))()`));
const applyRaw = ws => async patch => ev(ws, `(async()=>{try{await window.mpcq.setSettings(${JSON.stringify(patch)});return 'OK'}catch(e){return 'ERR:'+String((e&&e.message)||e)}})()`);
const settingsFile = appdata => path.join(appdata, 'MPC-Q', 'settings.json');
async function openMediaAndWait(ws) {
  await ev(ws, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
  return waitFor(async () => {
    const p = await props(ws, ['path', 'time-pos', 'vo-configured']);
    return p.path && typeof p['time-pos'] === 'number' && p['time-pos'] > 0.4 && p['vo-configured'] ? p : null;
  }, 10000);
}

(async () => {
  let app = null;
  try {
    // ===== 1. 普通环境：检测结果、拒绝假开关、拒绝手写 amf_frc =====
    const APPDATA1 = path.join(TMP, 'appdata-normal');
    fs.mkdirSync(APPDATA1, { recursive: true });
    app = await launch(APPDATA1, { MPCQ_TEST_FAKE_AMD: '' });
    let ws = app.ws;
    const apply1 = applyRaw(ws);
    await apply1({ general: { language: 'zh-CN' }, audio: { audioDevice: 'null' } });
    await sleep(400);
    const baseStatus = await renderStatus(ws);
    const a0 = baseStatus.amdFrc || {};
    check('渲染状态包含 AMD 插帧信息且随包 x64 mpv 支持 amf_frc',
      !!baseStatus.amdFrc && a0.enabled === false && a0.filterAvailable === true && a0.state === 'off',
      JSON.stringify(a0));

    if (!a0.supported) {
      check('未安装可用 AMD 驱动时给出明确原因（不再有静默无效的开关）',
        typeof a0.reason === 'string' && /AMD|驱动|未检测/.test(a0.reason),
        JSON.stringify({ reason: a0.reason, hw: a0.detectedDisplayAdapters, hardwareDetected: a0.hardwareDetected }));
      check('通过 mpv DXGI 枚举拿到真实适配器列表（适配器名称与 --d3d11-adapter 一致）',
        Array.isArray(a0.detectedDisplayAdapters) && a0.detectedDisplayAdapters.length > 0 &&
        a0.detectedDisplayAdapters.every(x => typeof x === 'string' && x.length > 0),
        JSON.stringify(a0.detectedDisplayAdapters));
    }

    let r = await apply1({ video: { amdFrc: { enabled: true } } });
    let disk = JSON.parse(fs.readFileSync(settingsFile(APPDATA1), 'utf8'));
    if (!a0.supported) {
      check('没有可用 AMD 驱动时启用被拒绝且不会写入 enabled=true',
        String(r).startsWith('ERR:') && /无法启用 AMD 插帧/.test(String(r)) && disk.video.amdFrc.enabled === false,
        JSON.stringify({ r, enabled: disk.video.amdFrc.enabled }));
      check('拒绝原因明确指出缺少 AMD 驱动/显卡',
        /AMD 显卡驱动|未检测到 AMD 显卡/.test(String(r)), String(r));
    } else {
      check('真实 AMD 驱动环境下启用 AMD 插帧可保存', r === 'OK' && disk.video.amdFrc.enabled === true, JSON.stringify({ r, enabled: disk.video.amdFrc.enabled }));
    }

    r = await apply1({ external: { videoFilters: 'amf_frc' } });
    disk = JSON.parse(fs.readFileSync(settingsFile(APPDATA1), 'utf8'));
    check('外部视频滤镜链手写 amf_frc 被拒绝，避免加载文件时无画面',
      String(r).startsWith('ERR:') && /amf_frc/.test(String(r)) && /AMD 插帧/.test(String(r)) && disk.external.videoFilters === '',
      JSON.stringify({ r, vf: disk.external.videoFilters }));

    const uiTarget = await (async () => { await ev(ws, `window.mpcq.settingsOpen('video'); true`); return targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 10000); })();
    if (!uiTarget) throw new Error('settings window missing');
    const sws = new WebSocket(uiTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => { sws.onopen = res; sws.onerror = rej; });
    for (let i = 0; i < 40; i++) {
      if (await ev(sws, `!!window.__mpcqSettings && !!document.querySelector('[data-key="video.amdFrc.enabled"]')`)) break;
      await sleep(250);
    }
    await sleep(500);
    const ui = JSON.parse(await ev(sws, `JSON.stringify({
      toggle: !!document.querySelector('[data-key="video.amdFrc.enabled"]'),
      profile: (document.querySelector('.dd[data-key="video.amdFrc.profile"] .dd-value')||{}).dataset && document.querySelector('.dd[data-key="video.amdFrc.profile"] .dd-value').dataset.value,
      mv: (document.querySelector('.dd[data-key="video.amdFrc.mvSearch"] .dd-value')||{}).dataset && document.querySelector('.dd[data-key="video.amdFrc.mvSearch"] .dd-value').dataset.value,
      fallback: !!document.querySelector('[data-key="video.amdFrc.fallback"]'),
      indicator: !!document.querySelector('[data-key="video.amdFrc.indicator"]'),
      statusText: (document.getElementById('amd-frc-status')||{}).textContent || ''
    })`));
    check('设置页「画面」有 AMD 插帧开关与选项，并展示驱动/滤镜/当前状态',
      ui.toggle && ui.profile === 'auto' && ui.mv === 'native' && ui.fallback && ui.indicator &&
      /AMD 显卡 \/ 驱动/.test(ui.statusText) && /插帧滤镜/.test(ui.statusText) && /当前状态/.test(ui.statusText),
      JSON.stringify(ui));
    await ev(ws, `window.mpcq.windowAction('close-settings'); true`).catch(() => {});
    await closeApp(app); app = null;

    // ===== 2. 模拟 AMD 环境：验证启用流程、D3D11 启动参数、失败自动回退不黑屏、持久化 =====
    const APPDATA2 = path.join(TMP, 'appdata-fake-amd');
    fs.mkdirSync(APPDATA2, { recursive: true });
    app = await launch(APPDATA2, { MPCQ_TEST_FAKE_AMD: '1' });
    ws = app.ws;
    const apply2 = applyRaw(ws);
    await apply2({
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null' },
      playback: { autoplayNext: false, keepOpen: true, rememberPos: false }
    });
    await sleep(500);
    r = await apply2({ video: { amdFrc: { enabled: true, profile: 'high', mvSearch: 'performance', fallback: true, indicator: true } } });
    disk = JSON.parse(fs.readFileSync(settingsFile(APPDATA2), 'utf8'));
    check('模拟 AMD 环境可保存完整 AMD 插帧设置',
      r === 'OK' && disk.video.amdFrc.enabled === true && disk.video.amdFrc.profile === 'high' &&
      disk.video.amdFrc.mvSearch === 'performance' && disk.video.amdFrc.fallback === true && disk.video.amdFrc.indicator === true,
      JSON.stringify({ r, amd: disk.video.amdFrc }));

    // 启用会重启播放内核，等待新内核 ready
    await waitFor(async () => { const st = await renderStatus(ws); return st.ready ? st : null; }, 12000, 300);
    await sleep(500);
    const stOn = await renderStatus(ws);
    check('启用 AMD 插帧后启动参数强制走 gpu-next + D3D11 + D3D11VA 互操作',
      stOn.configured && stOn.configured.vo === 'gpu-next' && stOn.configured.gpuApi === 'd3d11' && stOn.configured.gpuContext === 'd3d11' && stOn.amdFrc.enabled === true,
      JSON.stringify({ configured: stOn.configured, active: stOn.active }));

    const loaded = await openMediaAndWait(ws);
    await sleep(1400);
    const stPlay = await renderStatus(ws);
    const a1 = stPlay.amdFrc || {};
    const p1 = await props(ws, ['path', 'time-pos', 'vo-configured', 'vf']);
    await sleep(700);
    const p2 = await props(ws, ['time-pos', 'vo-configured']);
    const dbg = JSON.parse(await ev(ws, `window.mpcq.debugLayout().then(x=>JSON.stringify({ videoVisible: x.videoVisible, currentFile: x.currentFile }))`));
    const vfHasAmf = String(JSON.stringify(p1.vf || p1)).includes('amf_frc') || String(JSON.stringify(p2.vf || p2)).includes('amf_frc');
    if (a1.state === 'failed') {
      check('amf_frc 初始化失败时自动回退普通播放：视频仍在播放、窗口可见、不残留 amf_frc',
        !!loaded && p2['vo-configured'] === true && typeof p2['time-pos'] === 'number' && p2['time-pos'] > 0.5 && dbg.videoVisible === true && !vfHasAmf && !!a1.error,
        JSON.stringify({ loaded: !!loaded, p1, p2, dbg, state: a1.state, error: a1.error }));
      check('amf_frc 失败原因包含 mpv 日志中的真实底层错误（非只有通用提示）',
        /(?:amf_frc:|user_filter_wrapper:|autoconvert:|vf:|Failed to|Creating filter)/i.test(String(a1.error || '')) &&
        /Failed to load AMF|AMF library|Creating filter|Failed to create|can't find video conversion|autoconvert/i.test(String(a1.error || '')),
        JSON.stringify({ error: a1.error }));
    } else {
      check('真实 AMD 环境下 amf_frc 生效且视频正常输出',
        a1.state === 'active' && p2['vo-configured'] === true && dbg.videoVisible === true,
        JSON.stringify({ p1, p2, dbg, amd: a1 }));
    }
    check('amf_frc 滤镜参数反映档位/搜索/回退/指示器设置',
      String(a1.filter || '').includes('amf_frc') && String(a1.filter || '').includes('profile=high') &&
      String(a1.filter || '').includes('mv-search=performance') && String(a1.filter || '').includes('fallback=yes') &&
      String(a1.filter || '').includes('indicator=yes'),
      JSON.stringify({ filter: a1.filter, state: a1.state }));

    // 重复打开/切换文件与更改档位：每条视频链最多只能有一个 amf_frc，绝不能叠成 2 倍/4 倍插帧。
    const countAmfFrc = p => (Array.isArray(p && p.vf) ? p.vf : [])
      .filter(f => /amf_frc/i.test(String((f && (f.name || f.filter)) || ''))).length;
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}], false).then(()=>true)`);
    await sleep(1700);
    const pReload = await props(ws, ['vf', 'vo-configured', 'time-pos']);
    const stReload = await renderStatus(ws);
    const countReload = countAmfFrc(pReload);
    check('重复加载/切换文件后 mpv 中最多只有一个 amf_frc 实例',
      !!pReload['vo-configured'] && countReload <= 1 && (stReload.amdFrc.state !== 'active' || countReload === 1),
      JSON.stringify({ count: countReload, state: stReload.amdFrc.state, vf: pReload.vf }));
    r = await apply2({ video: { amdFrc: { profile: 'super' } } });
    await sleep(1800);
    const pChanged = await props(ws, ['vf', 'vo-configured']);
    const stChanged = await renderStatus(ws);
    const countChanged = countAmfFrc(pChanged);
    check('更改 AMD 插帧档位后仍只有一个 amf_frc 实例',
      r === 'OK' && !!pChanged['vo-configured'] && countChanged <= 1 && (stChanged.amdFrc.state !== 'active' || countChanged === 1),
      JSON.stringify({ r, count: countChanged, state: stChanged.amdFrc.state, vf: pChanged.vf }));

    // 播放中关闭 AMD 插帧：恢复普通滤镜链，配置与 mpv 都不残留
    r = await apply2({ video: { amdFrc: { enabled: false } } });
    await waitFor(async () => { const s = await renderStatus(ws); return s.ready ? s : null; }, 12000, 300);
    await sleep(600);
    const diskOff = JSON.parse(fs.readFileSync(settingsFile(APPDATA2), 'utf8'));
    const stOff = await renderStatus(ws);
    const pOff = await props(ws, ['vf', 'vo-configured', 'path']);
    check('关闭 AMD 插帧后配置落盘为 false，渲染状态回到未启用',
      r === 'OK' && diskOff.video.amdFrc.enabled === false && stOff.amdFrc.state === 'off' && stOff.configured.gpuApi === 'auto',
      JSON.stringify({ r, enabled: diskOff.video.amdFrc.enabled, configured: stOff.configured, amd: stOff.amdFrc }));
    await closeApp(app); app = null;

    // 重启后设置持久化（含 profile 等子项）
    app = await launch(APPDATA2, { MPCQ_TEST_FAKE_AMD: '1' });
    ws = app.ws;
    const savedAfterRestart = await getSettings(ws);
    const stored = JSON.parse(fs.readFileSync(settingsFile(APPDATA2), 'utf8'));
    check('重启后 AMD 插帧配置保持持久化（关闭状态与其它子项不丢失）',
      savedAfterRestart.video.amdFrc && savedAfterRestart.video.amdFrc.enabled === false &&
      stored.video.amdFrc.profile === 'super' && stored.video.amdFrc.mvSearch === 'performance' &&
      stored.video.amdFrc.fallback === true && stored.video.amdFrc.indicator === true,
      JSON.stringify(savedAfterRestart.video.amdFrc));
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