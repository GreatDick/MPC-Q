#!/usr/bin/env node
/**
 * v1.12.1 回归验证（隔离 APPDATA，真实启动 Electron + mpv）：
 *  1) 右键「关于 MPC-Q」播放时不再只让视频左移：信息面板在右侧侧栏区域可见、内容完整、关闭后画面恢复
 *  2) 侧边面板（关于 / 轨道）在切换中英文后能随语言双向切换（不会把英文当成新原文卡住）
 *  3) 播完保留最后一帧：keep-open 生效时视频窗口保持可见、状态显示已播完，按空格从头重播
 *  4) keep-open=no：播完后回到待机；按空格能重新打开当前文件播放（不会对 idle 的 mpv 空 seek）
 *  5) 同时拖入视频 + 字幕：媒体开始播放后字幕正确挂载
 *  6) 设置窗口保存不覆盖主进程期间新增的最近播放记录
 *  7) 「重新加载 mpv 配置」真正重读 mpv.conf
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = 9295;
const ORIG = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/';
const TMP = path.join(os.tmpdir(), 'mpcq-regress-test-' + process.pid);
const APPDATA = path.join(TMP, 'appdata');
const DIR_ONE = path.join(TMP, 'single');
const DIR_TWO = path.join(TMP, 'second');
fs.mkdirSync(APPDATA, { recursive: true });
fs.mkdirSync(DIR_ONE, { recursive: true });
fs.mkdirSync(DIR_TWO, { recursive: true });
const ONLY = path.join(DIR_ONE, 'only.mp4');
const OTHER = path.join(DIR_TWO, 'second.mp4');
const SRT = path.join(TMP, 'dropped-sub.srt');
fs.copyFileSync(path.join(ORIG, 'ffmpeg-test.mp4'), ONLY);
fs.copyFileSync(path.join(ORIG, 'ffmpeg-test2.mp4'), OTHER);
fs.writeFileSync(SRT, '1\n00:00:00,000 --> 00:00:02,000\nMPCQ regression subtitle\n', 'utf8');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + String(detail).replace(/\s+/g, ' ').slice(0, 260) : ''}`);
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
const settingsFile = path.join(APPDATA, 'MPC-Q', 'settings.json');
function readDiskSettings() { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { return {}; } }

async function launch() {
  const env = { ...process.env, APPDATA, MPCQ_TEST_NO_DIALOG: '1', MPCQ_TEST_NO_SHELL: '1' };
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
    if (await ev(ws, `!!window.__mpcq && !!window.__mpcq.player`)) break;
    await sleep(300);
  }
  await sleep(700);
  return { child, ws };
}
async function closeApp(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  try { await ev(app.ws, `window.mpcq.windowAction('close'); true`).catch(() => {}); } catch (e) { /* ignore */ }
  await new Promise(r => { app.child.once('exit', r); setTimeout(() => { try { app.child.kill(); } catch (e) {} r(); }, 8000); });
}
const applyRaw = async (ws, patch) => ev(ws,
  `(async()=>{try{await window.mpcq.setSettings(${JSON.stringify(patch)});return 'OK'}catch(e){return 'ERR:'+String((e&&e.message)||e)}})()`);
const apply = async (ws, patch) => { const r = await applyRaw(ws, patch); await sleep(350); return r; };
const props = async (ws, names) => {
  try { return JSON.parse(await ev(ws, `(async()=>JSON.stringify(await window.mpcq.getProps(${JSON.stringify(names)})))()`)); }
  catch (e) { return {}; }
};
const normPath = p => String(p || '').replace(/\//g, '\\').toLowerCase();
const isWavError = r => typeof r === 'string' && r.startsWith('ERR:');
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
    const initRes = await apply(ws, {
      general: { language: 'zh-CN' },
      audio: { audioDevice: 'null', volumeNormalize: false },
      playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: false },
      external: { videoFilters: '', audioFilters: '' }
    });
    check('测试初始设置应用成功', initRes === 'OK', initRes);

    // ===== 1. 播放时右键菜单 → 关于 MPC-Q =====
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(ONLY)}], false); true`);
    const loaded1 = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'duration']);
      return normPath(p.path) === normPath(ONLY) && typeof p['time-pos'] === 'number' && p['time-pos'] > 0.25 ? p : null;
    }, 8000);
    await ev(ws, `window.mpcq.mpv('set_property', ['pause', true]).then(()=>true)`);
    await sleep(350);
    const beforeAbout = JSON.parse(await ev(ws, `JSON.stringify({
      video: (()=>{const r=document.getElementById('video-area').getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}})(),
      winW: innerWidth, side: document.body.classList.contains('side-panel-open'),
      menu: (()=>{const m=window.__mpcq.contextMenu.build(); return Array.isArray(m) && m.some(i=>i.id==='about')})()
    })`));
    check('测试视频已加载并暂停', !!loaded1 && beforeAbout.menu === true, JSON.stringify({ loaded: !!loaded1, menu: beforeAbout.menu }));
    await ev(ws, `window.__mpcq.contextMenu.run('about').then(()=>true)`);
    const aboutShown = await waitFor(async () => {
      const v = JSON.parse(await ev(ws, `JSON.stringify((()=>{
        const el=document.getElementById('about-overlay'); if(!el||el.classList.contains('hidden')) return null;
        const r=el.getBoundingClientRect(), vr=document.getElementById('video-area').getBoundingClientRect();
        return { left:r.left, right:r.right, width:r.width, height:r.height, top:r.top,
          videoLeft:vr.left, videoRight:vr.right, videoWidth:vr.width, winW:innerWidth, winH:innerHeight,
          info: document.getElementById('about-info').textContent.replace(/\\s+/g,' ').trim(),
          full: el.textContent.replace(/\\s+/g,' ').trim(), side: document.body.classList.contains('side-panel-open') };
      })())`));
      return v && v.info ? v : null;
    }, 5000);
    check('右键「关于 MPC-Q」后信息面板在窗口右侧可见（不再只让画面左移）',
      !!aboutShown && aboutShown.left >= aboutShown.videoRight - 1 && aboutShown.right >= aboutShown.winW - 5 &&
      aboutShown.width >= 300 && aboutShown.height >= 300 && aboutShown.side === true,
      JSON.stringify(aboutShown && { left: aboutShown.left, right: aboutShown.right, videoRight: aboutShown.videoRight, winW: aboutShown.winW }));
    check('关于面板显示版本、Electron、架构与 mpv 内核信息',
      !!aboutShown && /应用版本/.test(aboutShown.info) && /Electron/.test(aboutShown.info) && /架构/.test(aboutShown.info) &&
      /x64/.test(aboutShown.info) && /mpv/i.test(aboutShown.info) && /v\d+\.\d+\.\d+/.test(aboutShown.info),
      aboutShown && aboutShown.info);
    check('关于面板打开时视频区确实为右侧面板让位',
      !!aboutShown && aboutShown.videoWidth < beforeAbout.video.width - 200,
      JSON.stringify({ before: beforeAbout.video.width, after: aboutShown && aboutShown.videoWidth }));

    // 关闭按钮 → 面板隐藏、视频区恢复
    await ev(ws, `document.getElementById('btn-about-close').click(); true`);
    await sleep(500);
    const afterClose = JSON.parse(await ev(ws, `JSON.stringify({
      hidden: document.getElementById('about-overlay').classList.contains('hidden'),
      side: document.body.classList.contains('side-panel-open'),
      videoWidth: document.getElementById('video-area').getBoundingClientRect().width
    })`));
    check('关闭关于面板后恢复播放器布局', afterClose.hidden && afterClose.side === false && afterClose.videoWidth > beforeAbout.video.width - 10,
      JSON.stringify(afterClose));

    // ===== 2. 面板中英文双向切换 =====
    await ev(ws, `window.__mpcq.contextMenu.run('about').then(()=>true)`);
    await waitFor(async () => (await ev(ws, `document.getElementById('about-overlay').classList.contains('hidden')`)) === false, 4000);
    await ev(ws, `window.mpcq.previewLanguage('en-US'); true`);
    await sleep(450);
    const enAbout = await ev(ws, `document.getElementById('about-overlay').textContent.replace(/\\s+/g,' ').trim()`);
    check('关于面板在英文界面显示英文', /Application version/.test(enAbout) && /Architecture/.test(enAbout) && /Core/.test(enAbout), enAbout.slice(0, 120));
    await ev(ws, `window.mpcq.previewLanguage('zh-CN'); true`);
    await sleep(450);
    const zhAbout = await ev(ws, `document.getElementById('about-overlay').textContent.replace(/\\s+/g,' ').trim()`);
    check('关于面板切回中文能恢复中文（原文未丢失）', /应用版本/.test(zhAbout) && /架构/.test(zhAbout) && /内核/.test(zhAbout), zhAbout.slice(0, 120));
    await ev(ws, `document.getElementById('btn-about-close').click(); true`);
    await sleep(250);

    // 轨道面板：打开后切换语言再切回
    await ev(ws, `window.mpcq.overlayShow('track', {kind:'audio', tracks:[], current:'no'}); true`);
    await sleep(350);
    const trZh1 = await ev(ws, `document.getElementById('track-menu').textContent.replace(/\\s+/g,' ').trim()`);
    await ev(ws, `window.mpcq.previewLanguage('en-US'); true`);
    await sleep(400);
    const trEn = await ev(ws, `document.getElementById('track-menu').textContent.replace(/\\s+/g,' ').trim()`);
    await ev(ws, `window.mpcq.previewLanguage('zh-CN'); true`);
    await sleep(400);
    const trZh2 = await ev(ws, `document.getElementById('track-menu').textContent.replace(/\\s+/g,' ').trim()`);
    check('轨道面板英文显示正确', /Audio track/.test(trEn) && /No tracks available/.test(trEn) && /No audio/.test(trEn), trEn);
    check('轨道面板切回中文能恢复中文（含关闭按钮提示）',
      /音频轨道/.test(trZh1) && /音频轨道/.test(trZh2) && /无可用轨道/.test(trZh2) && trZh2 === trZh1,
      JSON.stringify({ zh1: trZh1, zh2: trZh2 }));
    await ev(ws, `window.mpcq.overlayHide(); true`);
    await sleep(250);

    // ===== 3. 播完保留最后一帧 + 空格重播 =====
    await apply(ws, { playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: false } });
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(ONLY)}], false); true`);
    await waitFor(async () => normPath((await props(ws, ['path'])).path) === normPath(ONLY), 5000);
    const endedKeep = await waitFor(async () => {
      const p = await props(ws, ['eof-reached']);
      const st = JSON.parse(await ev(ws, `JSON.stringify({ended: window.__mpcq.player.ended, loaded: window.__mpcq.player.mediaLoaded,
        visible: !!window.__mpcq.player.mediaLoaded && !window.__mpcq.player.dragHidden})`));
      return p['eof-reached'] === true && st.ended ? { p, st } : null;
    }, 6000);
    await sleep(500); // 跨过 350ms 的结束定时器
    const keepFrame = JSON.parse(await ev(ws, `(async()=>{
      const d = await window.mpcq.debugLayout();
      return JSON.stringify({ ended: window.__mpcq.player.ended, loaded: window.__mpcq.player.mediaLoaded,
        videoVisible: d.videoVisible, state: document.getElementById('status-state').textContent,
        seek: document.getElementById('seekbar').value });
    })()`));
    check('播完且开启保持画面时：最后一帧保留、不退回待机画面',
      !!endedKeep && keepFrame.ended === true && keepFrame.loaded === true && keepFrame.videoVisible === true &&
      /已播完/.test(keepFrame.state) && keepFrame.seek === '1000',
      JSON.stringify(keepFrame));
    // 空格键：从头重播
    await ev(ws, `window.dispatchEvent(new KeyboardEvent('keydown', {key:' ', bubbles:true})); true`);
    await sleep(750);
    const replayKeep = JSON.parse(await ev(ws, `(async()=>{
      const p = await window.mpcq.getProps(['eof-reached','time-pos','pause']);
      return JSON.stringify({ eof: p['eof-reached'], pos: p['time-pos'], pause: p.pause, ended: window.__mpcq.player.ended });
    })()`));
    check('播完后按空格从头重新播放',
      replayKeep.eof === false && replayKeep.ended === false && replayKeep.pause === false &&
      typeof replayKeep.pos === 'number' && replayKeep.pos < 1.3,
      JSON.stringify(replayKeep));

    // ===== 4. keep-open=no：播完回待机，空格重新打开当前文件 =====
    await apply(ws, { playback: { autoplayNext: true, keepOpen: false, loopMode: 'off', rememberPos: false } });
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(ONLY)}], false); true`);
    await waitFor(async () => normPath((await props(ws, ['path'])).path) === normPath(ONLY), 5000);
    const endedNoKeep = await waitFor(async () => {
      const d = JSON.parse(await ev(ws, `JSON.stringify({loaded: window.__mpcq.player.mediaLoaded, ended: window.__mpcq.player.ended})`));
      return d.loaded === false && d.ended === true ? true : null;
    }, 7000);
    await sleep(400);
    const noKeepUi = JSON.parse(await ev(ws, `(async()=>{
      const d = await window.mpcq.debugLayout();
      return JSON.stringify({ loaded: window.__mpcq.player.mediaLoaded, visible: d.videoVisible,
        hintDim: document.getElementById('center-hint').classList.contains('dim'), ended: window.__mpcq.player.ended });
    })()`));
    check('keep-open=no 播完后隐藏视频窗口并显示待机提示',
      !!endedNoKeep && noKeepUi.loaded === false && noKeepUi.visible === false && noKeepUi.hintDim === false && noKeepUi.ended === true,
      JSON.stringify(noKeepUi));
    await ev(ws, `window.dispatchEvent(new KeyboardEvent('keydown', {key:' ', bubbles:true})); true`);
    const reopened = await waitFor(async () => {
      const p = await props(ws, ['path', 'time-pos', 'pause', 'eof-reached']);
      return p.path && p.pause === false && p['eof-reached'] === false && typeof p['time-pos'] === 'number' ? p : null;
    }, 5000);
    check('keep-open=no 播完后按空格重新打开当前文件并开始播放',
      !!reopened && normPath(reopened.path) === normPath(ONLY) && reopened['time-pos'] < 1.4,
      JSON.stringify(reopened));
    await apply(ws, { playback: { autoplayNext: false, keepOpen: true, loopMode: 'off', rememberPos: false } });

    // ===== 5. 同时传入媒体 + 字幕 =====
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(ONLY)}, ${JSON.stringify(SRT)}], false).then(()=>true)`);
    const subTrack = await waitFor(async () => {
      const p = await props(ws, ['path', 'track-list']);
      if (normPath(p.path) !== normPath(ONLY) || !Array.isArray(p['track-list'])) return null;
      const sub = p['track-list'].find(t => t && t.type === 'sub' && t.external);
      return sub ? sub : null;
    }, 6000);
    check('同时传入视频 + 字幕：媒体播放时字幕成功挂载',
      !!subTrack, JSON.stringify(subTrack && { id: subTrack.id, external: subTrack.external, title: subTrack.title }));

    // ===== 6. 设置窗口保存不覆盖最新最近播放记录 =====
    // 先打开设置窗口（保存旧快照），再从主窗口播放另一个视频刷新 recentFiles，然后在设置窗口保存。
    await ev(ws, `window.mpcq.settingsOpen('general'); true`);
    const stTarget = await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 12000);
    if (!stTarget) throw new Error('settings window missing');
    const sws = await openWs(stTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i++) { if (await ev(sws, `!!window.__mpcqSettings && !!window.__mpcqSettings.settings`)) break; await sleep(250); }
    await sleep(300);
    await ev(ws, `window.mpcq.openFiles([${JSON.stringify(OTHER)}], false); true`);
    await waitFor(async () => normPath((await props(ws, ['path'])).path) === normPath(OTHER), 5000);
    await sleep(300);
    const recentBeforeSave = readDiskSettings().playback.recentFiles || [];
    await ev(sws, `document.getElementById('btn-settings-save').click(); true`);
    await sleep(900);
    const recentAfterSave = readDiskSettings().playback.recentFiles || [];
    check('打开设置窗口后新播放的文件已写入最近播放', recentBeforeSave.some(f => normPath(f) === normPath(OTHER)), JSON.stringify(recentBeforeSave.slice(0, 3)));
    check('设置窗口保存不会用旧快照覆盖最近播放记录',
      recentAfterSave.some(f => normPath(f) === normPath(OTHER)) && recentAfterSave.length >= recentBeforeSave.length,
      JSON.stringify(recentAfterSave.slice(0, 3)));

    // ===== 7. 「重新载入快捷键与播放设置」真正重读 input.conf 并重放设置 =====
    const inputBefore = await ev(ws, `window.mpcq.getInputConf()`);
    await ev(ws, `window.mpcq.setInputConf(${JSON.stringify(inputBefore + '\nF9 set pause yes\n')}).then(()=>true)`);
    // 先手动改音量，确认 reloadConfig 会重新套用设置
    await apply(ws, { playback: { defaultVolume: 80 } });
    await ev(ws, `window.mpcq.mpv('set_property', ['volume', 33]).then(()=>true)`);
    await sleep(250);
    await ev(ws, `window.mpcq.reloadConfig().then(()=>true)`);
    await sleep(600);
    const afterReload = await props(ws, ['volume', 'pause']);
    check('重新载入会重新应用播放设置（音量恢复为默认值）',
      typeof afterReload.volume === 'number' && Math.abs(afterReload.volume - 80) < 2,
      JSON.stringify({ volume: afterReload.volume }));
    await ev(ws, `window.mpcq.mpv('set_property', ['pause', false]).then(()=>window.mpcq.mpv('keypress', ['F9'])).then(()=>true)`);
    await sleep(500);
    const pauseAfterKey = await props(ws, ['pause']);
    check('重新载入后 input.conf 新增按键立即生效（F9 暂停）',
      pauseAfterKey.pause === true, JSON.stringify(pauseAfterKey));
    await ev(ws, `window.mpcq.setInputConf(${JSON.stringify(inputBefore)}).then(()=>true)`);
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