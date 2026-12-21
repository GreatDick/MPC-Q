#!/usr/bin/env node
/**
 * 验收偏好设置真实生效与同目录上一项/下一项：
 *  - 循环模式、自动播放下一项、最大音量、反交错、声道、响度归一化都写入 mpv
 *  - 状态栏开关立即生效
 *  - 右键菜单循环模式与偏好设置共用同一份配置
 *  - 单文件播放时上一项/下一项按所在目录的自然数序切换
 *  - 启动时全屏真正作用于 Electron 顶层窗口
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const { parseExtraArgs } = require('../src/main/args.js');
const PORT = 9299;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const SIBLING = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test2.mp4';
const LONG_MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/live-fixcopy.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
let idSeq = 300;
const nextId = () => idSeq++;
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
      else if (msg.result && msg.result.exceptionDetails) reject(new Error(JSON.stringify(msg.result.exceptionDetails) + ' EXPR=' + params.expression));
      else resolve(msg.result && msg.result.result !== undefined ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, expr) => cdp(ws, nextId(), 'Runtime.evaluate',
  { expression: expr, awaitPromise: true, returnByValue: true });
const jev = async (ws, expr) => { const raw = await ev(ws, expr); try { return JSON.parse(raw); } catch (e) { return {}; } };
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
  for (let i = 0; i < 60; i++) { if (await ev(ws, `!!window.__mpvq && !!window.__mpvq.player`)) break; await sleep(300); }
  await sleep(600);
  return { child, ws };
}
async function closeApp(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(r => { child.once('exit', r); setTimeout(() => { child.kill(); r(); }, 8000); });
}
function settingsPath() { return path.join(process.env.APPDATA || '', 'MPV-Q', 'settings.json'); }
function readSettingsFile() {
  const p = settingsPath();
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}
function writeSettingsFile(text) {
  const p = settingsPath();
  if (text === null) {
    try { fs.unlinkSync(p); } catch (e) { /* 原本就没有设置文件 */ }
    return;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}
const set = async (ws, patch) => { await ev(ws, `window.mpvq.setSettings(${JSON.stringify(patch)}); true`); await sleep(350); };
const props = async (ws, names) => jev(ws,
  `(async()=>JSON.stringify(await window.mpvq.getProps(${JSON.stringify(names)})))()`);

(async () => {
  let app = null;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const backup = readSettingsFile();
  try {
    const parsedArgs = parseExtraArgs('--osd-font="Comic Sans MS" --title=\'My Video\' --flag --screenshot-directory="C:\\Users\\My Name\\Pics"');
    check('额外启动参数按引号完整保留带空格的值',
      JSON.stringify(parsedArgs) === JSON.stringify([
        '--osd-font=Comic Sans MS', '--title=My Video', '--flag', '--screenshot-directory=C:\\Users\\My Name\\Pics'
      ]), JSON.stringify(parsedArgs));
    app = await launch(env);
    const ws = app.ws;
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1300);

    // 1. 循环模式真实写入 mpv
    await set(ws, { playback: { loopMode: 'one' } });
    let p = await props(ws, ['loop-file', 'loop-playlist']);
    check('单文件循环写入 mpv', p['loop-file'] === 'inf' && !p['loop-playlist'], JSON.stringify(p));
    await set(ws, { playback: { loopMode: 'all' } });
    p = await props(ws, ['loop-file', 'loop-playlist']);
    check('列表循环写入 mpv', p['loop-playlist'] === 'inf' && !p['loop-file'], JSON.stringify(p));
    await set(ws, { playback: { loopMode: 'off' } });
    p = await props(ws, ['loop-file', 'loop-playlist']);
    check('关闭循环写入 mpv', !p['loop-file'] && !p['loop-playlist'], JSON.stringify(p));

    // 2. 自动播放下一项：关闭时 mpv 必须停在最后一个文件
    await set(ws, { playback: { keepOpen: true, autoplayNext: false } });
    p = await props(ws, ['keep-open']);
    check('关闭自动播放下一项后 keep-open=always', p['keep-open'] === 'always', JSON.stringify(p));
    await set(ws, { playback: { autoplayNext: true } });
    p = await props(ws, ['keep-open']);
    check('开启自动播放下一项后 keep-open=yes', p['keep-open'] === true || p['keep-open'] === 'yes', JSON.stringify(p));

    // 3. 其余设置项
    await set(ws, { playback: { maxVolume: 177 } });
    p = await props(ws, ['volume-max']);
    check('最大音量写入 mpv', Math.abs(Number(p['volume-max']) - 177) < 0.1, JSON.stringify(p));
    await set(ws, { video: { deinterlace: true } });
    p = await props(ws, ['deinterlace']);
    check('反交错写入 mpv', p.deinterlace === 'yes' || p.deinterlace === true, JSON.stringify(p));
    await set(ws, { audio: { channels: '6', volumeNormalize: true } });
    p = await props(ws, ['audio-channels', 'af']);
    check('声道数写入 mpv', p['audio-channels'] === '5.1', JSON.stringify(p['audio-channels']));
    check('响度归一化挂载 mpv 滤镜', JSON.stringify(p.af).includes('loudnorm'), JSON.stringify(p.af));

    // 4. 状态栏立即生效
    await set(ws, { interface: { showStatusBar: false } });
    let ui = await jev(ws, `JSON.stringify({display:document.getElementById('statusbar').style.display})`);
    check('隐藏状态栏立即生效', ui.display === 'none', JSON.stringify(ui));
    await set(ws, { interface: { showStatusBar: true } });
    ui = await jev(ws, `JSON.stringify({display:document.getElementById('statusbar').style.display})`);
    check('显示状态栏立即生效', ui.display === '', JSON.stringify(ui));

    // 4b. 高级目录校验：截图目录指向普通文件时必须拒绝保存，避免写入坏配置
    const badShotRes = await ev(ws, `window.mpvq.setSettings({advanced:{screenshotDir:${JSON.stringify(MEDIA)}}}).then(()=>'ok').catch(e=>String((e&&e.message)||e))`);
    check('截图目录指向普通文件时保存被拒绝', badShotRes !== 'ok' && /截图目录/.test(badShotRes), String(badShotRes));

    // 5. 同目录上一项/下一项
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1200);
    await ev(ws, `window.mpvq.playlistStep(1); true`);
    await sleep(1400);
    p = await props(ws, ['path']);
    let layout = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    check('下一项自动定位同目录下一个视频',
      String(p.path || '').replace(/\\/g, '/').toLowerCase() === SIBLING.replace(/\\/g, '/').toLowerCase() &&
      layout.lastPlaylistStepAction === 'sibling',
      `path=${p.path} action=${layout.lastPlaylistStepAction}`);
    await ev(ws, `window.mpvq.playlistStep(-1); true`);
    await sleep(1400);
    p = await props(ws, ['path']);
    check('上一项自动定位同目录上一个视频',
      String(p.path || '').replace(/\\/g, '/').toLowerCase() === MEDIA.replace(/\\/g, '/').toLowerCase(),
      JSON.stringify(p));

    // 6. 右键菜单循环模式与偏好设置同步（用菜单里真实存在的 id，不用虚构的 loop:one）
    await ev(ws, `window.__mpvq.contextMenu.run('loop:file'); true`);
    await sleep(500);
    let settings = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
    check('右键单文件循环写回偏好设置 one', settings.playback && settings.playback.loopMode === 'one',
      JSON.stringify(settings.playback && settings.playback.loopMode));
    let lp = await props(ws, ['loop-file', 'loop-playlist']);
    check('右键单文件循环真正作用到 mpv', lp['loop-file'] === 'inf' && !lp['loop-playlist'], JSON.stringify(lp));

    await ev(ws, `window.__mpvq.contextMenu.run('loop:playlist'); true`);
    await sleep(500);
    settings = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
    check('右键列表循环写回偏好设置 all', settings.playback && settings.playback.loopMode === 'all',
      JSON.stringify(settings.playback && settings.playback.loopMode));
    lp = await props(ws, ['loop-file', 'loop-playlist']);
    check('右键列表循环真正作用到 mpv', lp['loop-playlist'] === 'inf' && !lp['loop-file'], JSON.stringify(lp));

    await ev(ws, `window.__mpvq.contextMenu.run('loop:off'); true`);
    await sleep(500);
    settings = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
    check('右键关闭循环写回偏好设置 off', settings.playback && settings.playback.loopMode === 'off',
      JSON.stringify(settings.playback && settings.playback.loopMode));
    lp = await props(ws, ['loop-file', 'loop-playlist']);
    check('右键关闭循环真正作用到 mpv', !lp['loop-file'] && !lp['loop-playlist'], JSON.stringify(lp));

    // 7. 键盘 P/N 快捷键（右键菜单标注了这两个键）
    // 前面的循环模式切换可能让短测试视频走到 EOF，先确保有一个稳定加载的文件再测按键。
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
    await sleep(1200);
    const beforeNav = await props(ws, ['path']);
    await ev(ws, `window.dispatchEvent(new KeyboardEvent('keydown',{key:'n',bubbles:true})); true`);
    await sleep(1300);
    const afterNav = await props(ws, ['path']);
    check('按 N 键切到同目录下一个视频',
      String(afterNav.path || '').replace(/\\/g, '/').toLowerCase() === SIBLING.replace(/\\/g, '/').toLowerCase(),
      `${beforeNav.path} -> ${afterNav.path}`);
    await ev(ws, `window.dispatchEvent(new KeyboardEvent('keydown',{key:'p',bubbles:true})); true`);
    await sleep(1300);
    const afterPrev = await props(ws, ['path']);
    check('按 P 键切回同目录上一个视频',
      String(afterPrev.path || '').replace(/\\/g, '/').toLowerCase() === MEDIA.replace(/\\/g, '/').toLowerCase(),
      JSON.stringify(afterPrev));
    await set(ws, { playback: { autoplayNext: false, loopMode: 'off' } });

    // 7b. 空闲状态追加列表：loadfile append 本身不会起播，必须主动切到新增项
    await ev(ws, `window.mpvq.clearPlaylist().then(()=>true)`);
    await sleep(500);
    await ev(ws, `window.mpvq.openFiles([${JSON.stringify(LONG_MEDIA)}], true).then(()=>true)`);
    await sleep(1200);
    const appended = await props(ws, ['path', 'pause', 'playlist', 'core-idle']);
    check('空闲时追加到播放列表会自动开始播放',
      String(appended.path || '').replace(/\\/g, '/').toLowerCase() === LONG_MEDIA.replace(/\\/g, '/').toLowerCase() &&
      appended.pause === false && Array.isArray(appended.playlist) && appended.playlist.length === 1 &&
      appended['core-idle'] === false,
      JSON.stringify({ path: appended.path, pause: appended.pause, n: appended.playlist && appended.playlist.length, idle: appended['core-idle'] }));

    // 7c. 最近播放第一条失效时，无参数重播应继续尝试后面的有效记录
    await set(ws, { playback: { recentFiles: ['C:/__mpvq_missing_recent__.mp4', LONG_MEDIA] } });
    await ev(ws, `window.mpvq.clearPlaylist().then(()=>true)`);
    await sleep(400);
    const replayOk = await ev(ws, `window.mpvq.replayRecent().then(v=>String(v))`);
    await sleep(1100);
    const replayed = await props(ws, ['path']);
    check('最近播放第一条已失效时自动打开下一条有效记录',
      replayOk === 'true' && String(replayed.path || '').replace(/\\/g, '/').toLowerCase() === LONG_MEDIA.replace(/\\/g, '/').toLowerCase(),
      `ok=${replayOk} path=${replayed.path}`);

    // 7d. 空闲时按空格/播放键也应回退到后续有效最近记录，而不是只尝试第 0 条
    await set(ws, { playback: { recentFiles: ['C:/__mpvq_missing_recent__.mp4', LONG_MEDIA] } });
    await ev(ws, `window.mpvq.clearPlaylist().then(()=>true)`);
    await sleep(400);
    await ev(ws, `window.__mpvq.player.openWhenIdle(); true`);
    await sleep(1200);
    const idlePlay = await props(ws, ['path', 'pause']);
    check('空闲时点击播放/空格也会回退打开后续有效最近记录',
      String(idlePlay.path || '').replace(/\\/g, '/').toLowerCase() === LONG_MEDIA.replace(/\\/g, '/').toLowerCase() && idlePlay.pause === false,
      JSON.stringify(idlePlay));

    // 8. 启动时全屏 + 带空格引号的额外启动参数（重启内核后才读取）
    await set(ws, { general: { autoFullscreen: true }, advanced: { extraArgs: '--osd-font="Comic Sans MS"' } });
    await closeApp(app.child);
    app = null;
    app = await launch(env);
    layout = await jev(app.ws, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    check('启动时全屏真正生效', layout.mainFullscreen === true, JSON.stringify({ mainFullscreen: layout.mainFullscreen }));
    const extra = await props(app.ws, ['options/osd-font']);
    check('重启后带空格的 mpv 额外参数按单个选项值生效',
      extra['options/osd-font'] === 'Comic Sans MS', JSON.stringify(extra));

    // 9. 历史配置中的失效路径（移动盘弹出/外置内核被删）不应阻塞其它无关设置的保存
    await closeApp(app.child);
    app = null;
    const stale = JSON.parse(readSettingsFile());
    stale.advanced = Object.assign({}, stale.advanced, { screenshotDir: MEDIA, useSystemMpvConfig: false });
    stale.external = Object.assign({}, stale.external, { corePath: path.join(ROOT, '__mpvq_missing_core__.exe') });
    writeSettingsFile(JSON.stringify(stale, null, 2));
    app = await launch(env);
    const unrelated = await ev(app.ws,
      `window.mpvq.setSettings({playback:{defaultVolume:41}}).then(s=>JSON.stringify({ok:true,v:s.playback.defaultVolume})).catch(e=>JSON.stringify({ok:false,e:String((e&&e.message)||e)}))`);
    const unrelatedParsed = JSON.parse(unrelated);
    check('历史设置中的失效截图目录/外置内核不阻塞无关设置保存',
      unrelatedParsed.ok === true && unrelatedParsed.v === 41, unrelated);
    const rejectChanged = await ev(app.ws,
      `window.mpvq.setSettings({advanced:{screenshotDir:${JSON.stringify(SIBLING)}}}).then(()=>JSON.stringify({ok:true})).catch(e=>JSON.stringify({ok:false,e:String((e&&e.message)||e)}))`);
    const rejectParsed = JSON.parse(rejectChanged);
    check('修改为新的无效截图目录仍会被拒绝',
      rejectParsed.ok === false && /截图目录/.test(rejectParsed.e || ''), rejectChanged);

    // 10. 配置文件只读/写入失败时：保存必须报错，且内存配置不能提前变成未落盘的新值
    const stFile = settingsPath();
    fs.chmodSync(stFile, 0o444);
    let failSave = '', memAfterFail = '';
    try {
      failSave = await ev(app.ws,
        `window.mpvq.setSettings({playback:{defaultVolume:47}}).then(s=>JSON.stringify({ok:true,v:s.playback.defaultVolume})).catch(e=>JSON.stringify({ok:false}))`);
      memAfterFail = await ev(app.ws, `window.mpvq.getSettings().then(s=>JSON.stringify({ok:true,v:s.playback.defaultVolume}))`);
    } finally {
      try { fs.chmodSync(stFile, 0o666); } catch (e) { /* 恢复可写，供后续清理/恢复备份 */ }
    }
    const failParsed = JSON.parse(failSave || '{}');
    const memParsed = JSON.parse(memAfterFail || '{}');
    check('设置文件写入失败时保存报错且内存配置不被污染',
      failParsed.ok === false && memParsed.ok === true && memParsed.v === 41,
      `save=${failSave} mem=${memAfterFail}`);

    await closeApp(app.child);
    app = null;
  } catch (e) {
    check('验收过程无异常', false, e && e.stack ? e.stack : String(e));
  } finally {
    if (app && app.child) await closeApp(app.child);
    // 测试改动写回前先备份，结束后恢复用户原设置。
    await sleep(400);
    writeSettingsFile(backup);
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
