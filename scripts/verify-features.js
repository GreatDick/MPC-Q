#!/usr/bin/env node
/**
 * v1.10.0 新增功能回归验证（隔离 APPDATA，不影响本机真实配置）：
 *  - 复制当前画面到剪贴板（右键菜单 + Ctrl+C）
 *  - 媒体信息面板（文件/路径/分辨率/时长等，中英文动态翻译）
 *  - 快捷键帮助面板（F1 / ? 开关，Esc 关闭，中英文翻译）
 *  - 睡眠定时（状态栏倒计时、菜单取消项、到点自动暂停）
 *  - 播放列表导出 M3U（内容校验、空列表拒绝）
 *  - 打开文件所在文件夹（本地文件可定位、清空后返回 false）
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const PORT = 9276;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-features-'));
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(APPDATA, { recursive: true });
const EXPORT_PATH = path.join(TMP, 'exported-playlist.m3u8');
const ORIG = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/';
const MEDIA = ORIG + 'ffmpeg-test.mp4';
const MEDIA2 = ORIG + 'ffmpeg-test2.mp4';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

const env = { ...process.env, APPDATA, MPVQ_TEST_NO_DIALOG: '1', MPVQ_TEST_NO_SHELL: '1', MPVQ_TEST_EXPORT_PATH: EXPORT_PATH };
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const exe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
let logs = '';
const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
  { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', d => { logs += d; });
child.stderr.on('data', d => { logs += d; });
let exited = false;
child.on('exit', () => { exited = true; });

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
          const timer = setTimeout(() => { pending.delete(mid); rej(new Error('CDP timeout ' + method)); }, 15000);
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
    if (r && r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r && r.result ? r.result.value : undefined;
  };
}
async function targets() {
  try { return await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); } catch (e) { return []; }
}
async function waitFor(ev, expr, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const v = await ev(expr); if (v) return v; } catch (e) {}
    await sleep(150);
  }
  return null;
}
function findSub(items, label) {
  return (items || []).find(i => i && i.type === 'submenu' && i.label === label) || null;
}
function findItem(items, id) {
  for (const it of (items || [])) {
    if (!it) continue;
    if (it.id === id) return it;
    if (it.type === 'submenu') {
      const r = findItem(it.items, id);
      if (r) return r;
    }
  }
  return null;
}

(async () => {
  let list = [];
  for (let i = 0; i < 60; i++) {
    list = await targets();
    if (list.some(t => t.type === 'page' && t.url.includes('index.html'))) break;
    await sleep(400);
  }
  const main = list.find(t => t.type === 'page' && t.url.includes('index.html'));
  if (!main) throw new Error('main page not found; logs=' + logs.slice(-1500));
  const cm = await connect(main.webSocketDebuggerUrl);
  const ev = makeEv(cm);
  await ev(`window.__errs=[]; window.addEventListener('error',e=>window.__errs.push(String(e.message))); window.addEventListener('unhandledrejection',e=>window.__errs.push('rej:'+String(e.reason))); true`);
  await waitFor(ev, `!!window.__mpvq && !!window.__mpvq.player`);
  await sleep(1800); // 等 mpv ready

  // 打开视频并停在 0.5 秒处，保证有可用画面
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
  const loaded = await waitFor(ev, `window.__mpvq.player.mediaLoaded && window.__mpvq.player.state.duration > 0`, 10000);
  check('测试视频已加载', !!loaded);
  await ev(`window.mpvq.mpv('seek', [0.5, 'absolute', 'exact']).then(()=>window.mpvq.mpv('set_property',['pause',true])).then(()=>true)`);
  await sleep(600);

  // ---------- 1. 复制画面到剪贴板 ----------
  const cfRaw = await ev(`window.mpvq.copyFrame(false).then(r=>JSON.stringify(r))`);
  const cf = JSON.parse(cfRaw);
  check('复制画面到剪贴板成功且返回图片尺寸', cf && cf.ok === true && cf.width > 0 && cf.height > 0, cfRaw);
  const ctrlC = await ev(`(async()=>{ const p = window.__mpvq.player; const orig = p.copyFrame.bind(p); let calls=0; p.copyFrame = (s)=>{ calls++; return orig(s); }; window.dispatchEvent(new KeyboardEvent('keydown',{key:'c',ctrlKey:true,bubbles:true})); await new Promise(r=>setTimeout(r,900)); p.copyFrame = orig; return calls; })()`);
  check('Ctrl+C 触发复制画面到剪贴板', ctrlC === 1, 'calls=' + ctrlC);
  const menuCopy = JSON.parse(await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`));
  const copyItem = findItem(menuCopy, 'copy-frame');
  check('右键菜单「截图」包含复制画面且可用', !!copyItem && copyItem.enabled !== false, JSON.stringify(copyItem));

  // ---------- 2. 媒体信息面板 ----------
  await ev(`window.__mpvq.showMediaInfo(); true`);
  const miShown = await waitFor(ev, `!document.getElementById('mediainfo-panel').classList.contains('hidden') && document.getElementById('mediainfo-panel').textContent.includes('ffmpeg-test.mp4')`, 5000);
  const miProps = JSON.parse(await ev(`window.mpvq.getProps(['video-params','duration','audio-params']).then(p=>JSON.stringify(p))`));
  const vp = miProps['video-params'] || {};
  const miText = (await ev(`document.getElementById('mediainfo-panel').textContent`)) || '';
  check('媒体信息面板显示文件名、路径与分辨率', !!miShown && miText.includes('ffmpeg-test.mp4') && miText.includes('workbuddy') &&
    (!vp.w || miText.includes(`${vp.w} × ${vp.h}`)) && miText.includes('分辨率'), miText.replace(/\s+/g, ' ').slice(0, 180));
  check('媒体信息面板显示时长与容器信息', miText.includes('时长') && (miText.includes('容器格式') || miText.includes('视频编码')), miText.replace(/\s+/g, ' ').slice(0, 220));

  // ---------- 3. 快捷键面板 + 中英文翻译 ----------
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true })); true`);
  await sleep(350);
  const scOpen = JSON.parse(await ev(`JSON.stringify({open: !document.getElementById('shortcuts-panel').classList.contains('hidden'), text: document.getElementById('shortcuts-panel').textContent, side: document.body.classList.contains('side-panel-open')})`));
  check('F1 打开快捷键面板且视频区让位', scOpen.open === true && scOpen.side === true && scOpen.text.includes('Space') &&
    scOpen.text.includes('Ctrl+O') && scOpen.text.includes('Ctrl+C') && scOpen.text.includes('F1 / ?') && scOpen.text.includes('播放 / 暂停'));
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true })); true`);
  await sleep(250);
  const scClosed = await ev(`document.getElementById('shortcuts-panel').classList.contains('hidden')`);
  check('再次按 F1 关闭快捷键面板', scClosed === true);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true })); true`);
  await sleep(250);
  const scQ = await ev(`!document.getElementById('shortcuts-panel').classList.contains('hidden')`);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await sleep(250);
  const scEsc = await ev(`document.getElementById('shortcuts-panel').classList.contains('hidden') && !document.body.classList.contains('side-panel-open')`);
  check('? 打开快捷键面板，Esc 关闭', scQ === true && scEsc === true, JSON.stringify({ scQ, scEsc }));

  // 英文界面动态翻译（媒体信息 + 快捷键面板）
  await ev(`window.mpvq.previewLanguage('en-US'); true`);
  await sleep(500);
  await ev(`window.__mpvq.toggleShortcuts(); true`);
  await sleep(350);
  const enPanel = await ev(`document.getElementById('shortcuts-panel').textContent`);
  check('英文界面下快捷键面板被翻译', /Playback controls/.test(enPanel || '') && /Copy current frame to clipboard/.test(enPanel || ''), (enPanel || '').slice(0, 120));
  await ev(`window.__mpvq.toggleShortcuts(); window.__mpvq.showMediaInfo(); true`);
  await sleep(500);
  const enMi = await ev(`document.getElementById('mediainfo-panel').textContent`);
  check('英文界面下媒体信息面板被翻译', /Media information/.test(enMi || '') && /Resolution/.test(enMi || '') && /File size/.test(enMi || ''), (enMi || '').replace(/\s+/g, ' ').slice(0, 160));
  await ev(`window.mpvq.previewLanguage('zh-CN'); true`);
  await sleep(500);
  const zhMi = await ev(`document.getElementById('mediainfo-panel').textContent`);
  check('切回中文后媒体信息面板恢复中文', /媒体信息/.test(zhMi || '') && /分辨率/.test(zhMi || ''), (zhMi || '').replace(/\s+/g, ' ').slice(0, 100));
  await ev(`window.mpvq.overlayHide(); true`);
  await sleep(200);

  // ---------- 4. 睡眠定时 ----------
  await ev(`window.mpvq.mpv('set_property',['pause',false]); true`);
  await sleep(200);
  await ev(`window.__mpvq.contextMenu.run('sleep:15'); true`);
  await sleep(400);
  const sl1 = JSON.parse(await ev(`JSON.stringify({hidden: document.getElementById('status-sleep').classList.contains('hidden'), text: document.getElementById('status-sleep').textContent, rem: window.__mpvq.player.getSleepTimer()})`));
  check('设置 15 分钟睡眠定时后状态栏显示倒计时', sl1.hidden === false && /^⏱ 1[45]:\d\d$/.test(sl1.text) && sl1.rem > 0, JSON.stringify(sl1));
  const menuSleep = JSON.parse(await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`));
  const playSub = findSub(menuSleep, '播放');
  const sleepSub = playSub && findSub(playSub.items, '睡眠定时');
  const cancelItem = sleepSub && (sleepSub.items || []).find(i => i && i.id === 'sleep:0');
  check('睡眠定时子菜单提供 15~120 分钟与取消项', !!sleepSub && (sleepSub.items || []).filter(i => i && /^sleep:[1-9]/.test(i.id || '')).length === 6 &&
    !!cancelItem && /取消定时/.test(cancelItem.label || ''), sleepSub ? JSON.stringify(sleepSub.items.map(i => i.label || i.type)) : 'missing');
  await ev(`window.__mpvq.contextMenu.run('sleep:0'); true`);
  await sleep(350);
  const slCancel = JSON.parse(await ev(`JSON.stringify({hidden: document.getElementById('status-sleep').classList.contains('hidden'), rem: window.__mpvq.player.getSleepTimer()})`));
  check('取消睡眠定时后倒计时消失', slCancel.hidden === true && slCancel.rem === 0, JSON.stringify(slCancel));
  // 到点自动暂停（用 0.01 分钟 = 0.6 秒快速验证）
  // 先回到 0.5 秒处再播放，避免 2 秒测试视频在定时触发前刚好播到片尾 EOF，
  // 导致 mpv 在 EOF 状态下不保留 pause=true，造成与功能无关的偶发失败。
  await ev(`window.mpvq.mpv('seek', [0.5, 'absolute', 'exact']).then(()=>window.mpvq.mpv('set_property',['pause',false])).then(()=>{ window.__mpvq.player.setSleepTimer(0.01); }).then(()=>true)`);
  await sleep(1500);
  const slFire = JSON.parse(await ev(`window.mpvq.getProps(['pause']).then(p=>JSON.stringify({pause:p.pause, hidden: document.getElementById('status-sleep').classList.contains('hidden'), rem: window.__mpvq.player.getSleepTimer()}))`));
  check('睡眠定时到点自动暂停播放并清除倒计时', slFire.pause === true && slFire.hidden === true && slFire.rem === 0, JSON.stringify(slFire));

  // ---------- 5. 播放列表导出 M3U ----------
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}, ${JSON.stringify(MEDIA2)}], false); true`);
  const pl2 = await waitFor(ev, `window.__mpvq.player.state.playlist.length >= 2`, 8000);
  await sleep(600);
  const expRaw = await ev(`window.mpvq.exportPlaylist().then(r=>JSON.stringify(r))`);
  const exp = JSON.parse(expRaw);
  check('导出播放列表成功且数量正确', !!pl2 && exp.ok === true && exp.count >= 2 && exp.path === EXPORT_PATH, expRaw);
  const m3u = fs.existsSync(EXPORT_PATH) ? fs.readFileSync(EXPORT_PATH, 'utf8') : '';
  check('导出的 M3U 含 #EXTM3U / #EXTINF 与两项媒体路径', /^#EXTM3U\r?\n/.test(m3u) &&
    (m3u.match(/#EXTINF:-1,/g) || []).length >= 2 && /ffmpeg-test\.mp4/i.test(m3u) && /ffmpeg-test2\.mp4/i.test(m3u), m3u.slice(0, 260).replace(/\r?\n/g, ' | '));
  const menuExp = JSON.parse(await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`));
  const expItem = findItem(menuExp, 'playlist-export');
  const hasExpBtn = await ev(`!!document.getElementById('btn-pl-export')`);
  check('右键菜单与播放列表面板均提供导出入口', !!expItem && expItem.enabled !== false && hasExpBtn === true, JSON.stringify(expItem));
  const expCount = await ev(`document.querySelectorAll('#playlist-items li').length`);
  check('播放列表面板已渲染两个条目', expCount === 2, 'count=' + expCount);

  // ---------- 6. 打开文件所在文件夹 ----------
  const sh1 = await ev(`window.mpvq.showInFolder()`);
  const menuLoc = JSON.parse(await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`));
  const locItem = findItem(menuLoc, 'show-in-folder');
  check('本地文件可定位（右键菜单项可用）', sh1 === true && !!locItem && locItem.enabled !== false, JSON.stringify({ sh1, id: locItem && locItem.id }));
  await ev(`window.mpvq.clearPlaylist().then(()=>true)`);
  await sleep(700);
  const sh2 = await ev(`window.mpvq.showInFolder()`);
  check('清空播放后定位本地文件返回 false', sh2 === false);
  const expEmpty = JSON.parse(await ev(`window.mpvq.exportPlaylist().then(r=>JSON.stringify(r))`));
  check('空播放列表导出被拒绝并给出原因', expEmpty.ok === false && /播放列表为空/.test(expEmpty.error || ''), JSON.stringify(expEmpty));

  // ---------- 7. 页面无未捕获异常并正常退出 ----------
  const errs = await ev(`JSON.stringify(window.__errs || [])`);
  check('页面运行期间无未捕获异常', errs === '[]', errs);
  await ev(`window.mpvq.windowAction('close'); true`).catch(() => {});
  for (let i = 0; i < 40 && !exited; i++) await sleep(250);
  check('关闭窗口后应用正常退出', exited === true);

  const failed = results.filter(r => !r.ok);
  console.log(`\n==== ${results.length - failed.length}/${results.length} passed ====`);
  try { cm.ws.close(); } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('VERIFY CRASH', e);
  console.error('logs tail:', logs.slice(-1500));
  try { child.kill(); } catch (err) {}
  process.exit(2);
});