#!/usr/bin/env node
/**
 * 优化项回归验证（隔离 APPDATA，不影响本机真实配置）：
 *  - 单次加载（修复打开文件被重复 loadfile 的 bug）
 *  - 保存设置不重置当前音量/倍速
 *  - 窗口置顶、A-B 循环、章节/最近播放菜单、缓冲条、帧率、音频视图
 *  - 拖入字幕 / XML 弹幕 / 无效媒体
 *  - 播放列表面板开关状态、上移下移、拖放提示不关闭面板
 *  - 设置窗口 about/advanced 直达、Esc 关闭下拉、高级页草稿保存
 *  - 英文界面动态状态翻译
 *  - 第二实例打开文件不会把 electron.exe 塞进播放列表
 *  - 普通 q 键退出整个应用
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const PORT = 9266;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-verify-'));
const APPDATA = path.join(TMP, 'appdata');
fs.mkdirSync(APPDATA, { recursive: true });
const ORIG = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/';
const MEDIA = ORIG + 'ffmpeg-test.mp4';
const MEDIA2 = ORIG + 'live-manual.mp4';
const MEDIA3 = ORIG + 'live-prog.mp4';

// 生成测试素材：纯音频 WAV（1 秒正弦波）、字幕、B站 XML 弹幕、伪媒体
function makeWav(file) {
  const rate = 8000, secs = 20, n = rate * secs;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / rate * Math.PI * 2 * 440) * 8000), 44 + i * 2);
  fs.writeFileSync(file, buf);
}
const WAV = path.join(TMP, 'tone.wav');
const SRT = path.join(TMP, 'test.srt');
const XML = path.join(TMP, 'danmaku.xml');
const BAD = path.join(TMP, 'broken.mp4');
makeWav(WAV);
fs.writeFileSync(SRT, '1\n00:00:00,000 --> 00:00:05,000\n你好，字幕\n');
fs.writeFileSync(XML, '<?xml version="1.0" encoding="UTF-8"?><i><chatserver>chat.bilibili.com</chatserver><chatid>1</chatid><d p="0.5,1,25,16777215,1700000000,0,abc,1">测试弹幕</d><d p="1.0,5,25,16711680,1700000001,0,def,2">顶部弹幕</d></i>');
fs.writeFileSync(BAD, Buffer.from('this is not a media file'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

const env = { ...process.env, APPDATA };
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
          pending.set(mid, msg => { clearTimeout(timer); if (msg.error) rej(new Error(JSON.stringify(msg.error))); else rej && res(msg.result); });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      }
    }));
    ws.addEventListener('message', ev => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) { const fn = pending.get(msg.id); pending.delete(msg.id); fn(msg); }
    });
    ws.addEventListener('error', e => reject(new Error('ws error')));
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

  // ---------- 1. 设置/配置 ----------
  const inputConf = await ev(`window.mpvq.getInputConf()`);
  check('input.conf 不再包含 q quit 且包含 l ab-loop', !/^\s*q\s+quit\s*$/m.test(inputConf) && /l\s+ab-loop/.test(inputConf));

  // ---------- 2. 打开文件只加载一次 ----------
  await ev(`window.__loads=[]; window.__ends=[]; window.mpvq.onMpvEvent((t,d)=>{ if(t==='file-loaded') window.__loads.push(d && d.path); if(t==='file-ended') window.__ends.push(d && d.reason); }); true`);
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
  const loaded = await waitFor(ev, `(window.__loads || []).length > 0`, 8000);
  await sleep(1500);
  const loadInfo = await ev(`JSON.stringify({loads: window.__loads, ends: window.__ends, path: window.__mpvq.player.state['media-title'], dur: window.__mpvq.player.state.duration, pause: window.__mpvq.player.state.pause})`);
  const li = JSON.parse(loadInfo);
  check('打开文件只加载一次（无重复 file-loaded）', loaded && li.loads.length === 1, loadInfo);

  // ---------- 3. 播放状态 / 缓冲 / 帧率 / 状态栏动态翻译 ----------
  const st1 = await ev(`JSON.stringify({state: document.getElementById('status-state').dataset.raw, st: document.getElementById('status-state').textContent, fps: document.getElementById('status-fps').textContent, buffered: document.getElementById('buffered').style.width, videoVisible: null})`);
  check('播放中状态文本=播放中', JSON.parse(st1).state === '播放中', st1);
  check('状态栏显示帧率', /fps/.test(JSON.parse(st1).fps), JSON.parse(st1).fps);
  const bufPct = parseFloat(JSON.parse(st1).buffered) || 0;
  check('缓冲进度条有宽度', bufPct > 0, JSON.parse(st1).buffered);
  await sleep(300);
  const dbg1 = await ev(`window.mpvq.debugLayout()`);
  check('播放视频时原生视频窗口可见', dbg1 && dbg1.videoVisible === true, JSON.stringify({ v: dbg1 && dbg1.videoVisible }));
  const norm = p => String(p || '').replace(/\\/g, '/').toLowerCase();
  check('最近播放已记录', Array.isArray(dbg1.recentFiles) && dbg1.recentFiles.some(p => norm(p) === norm(MEDIA)), JSON.stringify(dbg1.recentFiles.slice(0, 3)));

  // ---------- 4. 保存设置不重置当前音量 ----------
  await ev(`window.mpvq.mpv('set_property', ['volume', 123])`);
  await sleep(300);
  await ev(`window.mpvq.setSettings({ interface: { showStatusBar: false } })`);
  await sleep(500);
  const volAfter = await ev(`window.mpvq.getProps(['volume']).then(p => p.volume)`);
  const barHidden = await ev(`document.getElementById('statusbar').style.display === 'none'`);
  check('保存其它设置不会重置当前音量', volAfter === 123, 'volume=' + volAfter);
  check('状态栏开关即时生效', barHidden === true);
  await ev(`window.mpvq.setSettings({ interface: { showStatusBar: true } })`);

  // ---------- 5. 窗口置顶 ----------
  await ev(`window.mpvq.setSettings({ interface: { alwaysOnTop: true } })`);
  await sleep(400);
  const onTop1 = await ev(`window.mpvq.debugLayout().then(d => d.mainAlwaysOnTop)`);
  check('窗口置顶开启生效', onTop1 === true, String(onTop1));
  const menuSpec = await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`);
  const spec = JSON.parse(menuSpec);
  const flat = arr => arr.flatMap(x => x.type === 'submenu' ? [x, ...flat(x.items || [])] : [x]);
  const allItems = flat(spec);
  const topItem = allItems.find(x => x.id === 'always-on-top');
  check('右键菜单窗口置顶为勾选状态', !!topItem && topItem.checked === true);
  await ev(`window.__mpvq.contextMenu.run('always-on-top')`);
  await sleep(500);
  const onTop2 = await ev(`window.mpvq.debugLayout().then(d => d.mainAlwaysOnTop)`);
  check('右键菜单切换窗口置顶关闭生效', onTop2 === false, String(onTop2));

  // ---------- 6. A-B 循环 ----------
  // 2 秒测试片在打开和前面步骤后已接近片尾；先回到开头附近，避免等待到 EOF 后无法再设置 B 点。
  await ev(`window.mpvq.mpv('seek', [0.05, 'absolute', 'exact'])`);
  await sleep(150);
  await ev(`window.__mpvq.contextMenu.run('ab-loop')`);
  await sleep(400);
  const ab1 = await ev(`window.mpvq.getProps(['ab-loop-a','ab-loop-b']).then(p => JSON.stringify(p))`);
  const ab1o = JSON.parse(ab1);
  check('A-B 循环第一次调用设置 A 点', typeof ab1o['ab-loop-a'] === 'number' && ab1o['ab-loop-b'] === 'no', ab1);
  const markerA = await ev(`!document.getElementById('ab-marker-a').classList.contains('hidden')`);
  check('进度条显示 A 点标记', markerA === true);
  const specAb = JSON.parse(await ev(`JSON.stringify(window.__mpvq.contextMenu.build())`));
  const abItem = flat(specAb).find(x => x.id === 'ab-loop');
  check('菜单文案随状态变为“设为 B 点”', !!abItem && /B 点/.test(abItem.label), abItem && abItem.label);
  await sleep(1200);
  await ev(`window.__mpvq.contextMenu.run('ab-loop')`);
  await sleep(400);
  const ab2o = JSON.parse(await ev(`window.mpvq.getProps(['ab-loop-a','ab-loop-b']).then(p => JSON.stringify(p))`));
  check('A-B 循环第二次调用设置 B 点', typeof ab2o['ab-loop-b'] === 'number', JSON.stringify(ab2o));
  const markerB = await ev(`!document.getElementById('ab-marker-b').classList.contains('hidden')`);
  check('进度条显示 B 点标记', markerB === true);
  await ev(`window.__mpvq.contextMenu.run('ab-clear')`);
  await sleep(400);
  const ab3o = JSON.parse(await ev(`window.mpvq.getProps(['ab-loop-a','ab-loop-b']).then(p => JSON.stringify(p))`));
  check('清除 A-B 循环生效', ab3o['ab-loop-a'] === 'no' && ab3o['ab-loop-b'] === 'no' && await ev(`document.getElementById('ab-marker-a').classList.contains('hidden')`), JSON.stringify(ab3o));

  // ---------- 7. 菜单：章节 / 最近播放 ----------
  const chapSub = flat(specAb).find(x => x.label === '章节');
  check('右键菜单包含章节子菜单', !!chapSub && Array.isArray(chapSub.items), chapSub && JSON.stringify(chapSub.items).slice(0, 80));
  const recentSub = allItems.find(x => x.label === '最近播放');
  check('右键菜单包含最近播放子菜单且列出当前视频', !!recentSub && recentSub.items.some(it => /ffmpeg-test\.mp4/.test(it.label)), recentSub && JSON.stringify(recentSub.items.slice(0, 2)));
  const aspectOk = await ev(`window.mpvq.mpv('set_property',['video-aspect-override',1.333333]).then(()=>new Promise(r=>setTimeout(()=>r(true),250))).then(()=>JSON.stringify(window.__mpvq.contextMenu.build()))`);
  const aspItems = flat(JSON.parse(aspectOk)).filter(x => /^aspect:/.test(x.id || ''));
  check('画面比例 4:3 浮点比较正确勾选', aspItems.some(x => x.id === 'aspect:1.333333' && x.checked === true), JSON.stringify(aspItems.map(x => [x.id, x.checked])));
  await ev(`window.mpvq.mpv('set_property',['video-aspect-override','no'])`);

  // ---------- 8. 拖入字幕 ----------
  // 2 秒测试片此时已播到片尾；先暂停并回到开头，避免 EOF 状态影响外挂字幕/弹幕挂载造成偶发失败。
  await ev(`window.mpvq.mpv('set_property',['pause',true]).then(()=>window.mpvq.mpv('seek',[0,'absolute','exact']))`);
  await sleep(150);
  await ev(`window.mpvq.openFiles([${JSON.stringify(SRT)}], false); true`);
  await sleep(1200);
  const subTracks = await ev(`window.mpvq.getProps(['track-list']).then(p => JSON.stringify(p['track-list'].filter(t => t.type === 'sub')))`);
  check('拖入 .srt 加载为外挂字幕', /test\.srt|你好，字幕|外挂|srt/i.test(subTracks), subTracks.slice(0, 200));

  // ---------- 9. 加载 XML 弹幕 ----------
  await ev(`window.mpvq.loadDanmaku(${JSON.stringify(XML)})`);
  await sleep(1800);
  const dm = await ev(`window.mpvq.getProps(['track-list','secondary-sid']).then(p => JSON.stringify({subs: p['track-list'].filter(t => t.type === 'sub').map(t => t.title), sec: p['secondary-sid']}))`);
  const dmo = JSON.parse(dm);
  check('XML 弹幕加载为副字幕并自动开启', dmo.subs.some(t => /弹幕|danmaku|xml/i.test(t || '')) && dmo.sec !== 'no' && dmo.sec !== undefined, dm.slice(0, 240));

  // ---------- 10. 无效媒体提示 ----------
  await ev(`window.mpvq.openFiles([${JSON.stringify(BAD)}], false); true`);
  await sleep(1800);
  const afterBad = await ev(`JSON.stringify({state: window.__mpvq.player.state['core-idle'], loaded: window.__mpvq.player.mediaLoaded, title: document.getElementById('media-title').textContent})`);
  const abo = JSON.parse(afterBad);
  check('打开无效媒体后回到待机而非“已播完”', abo.loaded === false, afterBad);

  // ---------- 11. 纯音频视图 ----------
  // 无声卡环境（CI/云主机）mpv 会报 audio output initialization failed；仅测试期间使用 null 音频输出。
  await ev(`window.mpvq.mpv('set_property', ['ao', 'null']); true`);
  await ev(`window.mpvq.openFiles([${JSON.stringify(WAV)}], false); true`);
  await sleep(2000);
  const aud = await ev(`JSON.stringify({audioOnly: window.__mpvq.player.audioOnly, viewHidden: document.getElementById('audio-view').classList.contains('hidden'), audioMode: document.getElementById('video-area').classList.contains('audio-mode'), res: document.getElementById('status-resolution').textContent, nativeVisible: null})`);
  const audo = JSON.parse(aud);
  const dbgA = await ev(`window.mpvq.debugLayout()`);
  check('纯音频：显示音频视图且隐藏原生黑窗', audo.audioOnly === true && audo.viewHidden === false && audo.audioMode === true && dbgA.videoVisible === false, aud + ' native=' + dbgA.videoVisible);
  check('纯音频状态栏显示“音频”', audo.res === '音频', audo.res);
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
  await sleep(1500);
  const backVideo = await ev(`JSON.stringify({audioOnly: window.__mpvq.player.audioOnly, viewHidden: document.getElementById('audio-view').classList.contains('hidden')})`);
  const dbgV = await ev(`window.mpvq.debugLayout()`);
  check('从纯音频切回视频：恢复视频窗口', JSON.parse(backVideo).audioOnly === false && JSON.parse(backVideo).viewHidden === true && dbgV.videoVisible === true, backVideo + ' native=' + dbgV.videoVisible);
  await ev(`window.mpvq.mpv('set_property', ['ao', 'auto']); true`);

  // ---------- 12. 播放列表面板开关状态 / 拖放提示 / 排序 ----------
  await ev(`document.getElementById('btn-playlist').click(); true`);
  await sleep(400);
  const plOpen1 = await ev(`!document.getElementById('playlist-panel').classList.contains('hidden') && document.body.classList.contains('side-panel-open')`);
  check('点击播放列表按钮打开面板', plOpen1 === true);
  await ev(`window.mpvq.overlayShow('drop-hint'); true`);
  await sleep(300);
  const plStill = await ev(`!document.getElementById('playlist-panel').classList.contains('hidden') && document.getElementById('drop-hint').classList.contains('show')`);
  check('拖放提示显示时不关闭播放列表面板', plStill === true);
  await ev(`window.mpvq.overlayShow('drop-hint-hide'); true`);
  await sleep(200);
  await ev(`document.getElementById('btn-playlist-close').click(); true`);
  await sleep(300);
  await ev(`document.getElementById('btn-playlist').click(); true`);
  await sleep(400);
  const plOpen2 = await ev(`!document.getElementById('playlist-panel').classList.contains('hidden')`);
  check('面板用 ✕ 关闭后，再点一次按钮即可重新打开', plOpen2 === true);
  // 列表两项并移动
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}, ${JSON.stringify(MEDIA2)}], false); true`);
  await sleep(2200);
  const plNames = async () => ev(`window.mpvq.mpv('get_property', ['playlist']).then(pl => JSON.stringify((pl || []).map(x => (x.filename || '').split(/[\\\\/]/).pop())))`);
  const beforeMove = JSON.parse(await plNames());
  await ev(`window.mpvq.overlayAction('playlist-move', { from: 1, to: 0 }); true`);
  await sleep(900);
  const afterMove = JSON.parse(await plNames());
  check('播放列表上移/下移（playlist-move）生效', beforeMove.length === 2 && afterMove[0] === beforeMove[1] && afterMove[1] === beforeMove[0], JSON.stringify({ beforeMove, afterMove }));
  const rowsCount = await ev(`document.querySelectorAll('#playlist-items li').length`);
  check('播放列表面板实时渲染列表项', rowsCount === 2, 'rows=' + rowsCount);
  await ev(`document.getElementById('btn-playlist-close').click(); true`);

  // ---------- 13. 主题色即时同步 ----------
  await ev(`window.mpvq.setSettings({ interface: { accent: '#22CC88' } })`);
  await sleep(400);
  const accent = await ev(`JSON.stringify({a: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), s: getComputedStyle(document.documentElement).getPropertyValue('--accent-soft').trim()})`);
  check('修改强调色后主窗口即时生效', /#22CC88/i.test(JSON.parse(accent).a) && /34,\s*204,\s*136/.test(JSON.parse(accent).s), accent);
  await ev(`window.mpvq.setSettings({ interface: { accent: '#7C6CFF' } })`);

  // ---------- 14. 英文界面动态状态翻译 ----------
  // 先重新打开短视频并立即切换语言，确保断言时处于“播放中”而非“已播完”。
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
  await sleep(700);
  await ev(`window.mpvq.previewLanguage('en-US'); true`);
  await sleep(600);
  const enState = await ev(`JSON.stringify({st: document.getElementById('status-state').textContent, raw: document.getElementById('status-state').dataset.raw})`);
  check('英文界面下动态状态文本被翻译（Playing）', /Playing/i.test(JSON.parse(enState).st), enState);
  await ev(`window.mpvq.openFiles([${JSON.stringify(MEDIA)}], false); true`);
  await sleep(700);
  await ev(`window.mpvq.previewLanguage('zh-CN'); true`);
  await sleep(600);
  const zhState = await ev(`document.getElementById('status-state').textContent`);
  check('切回中文后状态文本恢复', zhState === '播放中', zhState);

  // ---------- 15. 设置窗口 ----------
  await ev(`window.mpvq.settingsOpen('about'); true`);
  let setT = null;
  for (let i = 0; i < 40; i++) {
    const ts = await targets();
    setT = ts.find(t => t.type === 'page' && t.url.includes('settings.html'));
    if (setT) break;
    await sleep(250);
  }
  if (setT) {
    const cs = await connect(setT.webSocketDebuggerUrl);
    const sev = makeEv(cs);
    await waitFor(sev, `!!window.__mpvqSettings && document.getElementById('settings-title').textContent.length > 0`, 6000);
    await sleep(500);
    const aboutTitle = await sev(`document.getElementById('settings-title').textContent`);
    const hasUpdate = await sev(`!!document.getElementById('update-card')`);
    check('settingsOpen("about") 直达关于页', hasUpdate === true, 'title=' + aboutTitle);
    // 导航到插件与配置
    await sev(`document.querySelector('#settings-nav .nav-item[data-section="advanced"]').click(); true`);
    await sleep(800);
    const adv = await sev(`JSON.stringify({title: document.getElementById('settings-title').textContent, customDir: !!document.getElementById('use-custom-config-dir'), conf: (document.getElementById('mpv-conf')||{}).value || '', rows: document.querySelectorAll('.dd').length})`);
    const advo = JSON.parse(adv);
    check('高级页包含自定义 mpv 配置目录选项', advo.customDir === true && /插件与配置/.test(advo.title), advo.title);
    // 下拉 Esc + 点击空白收起
    await sev(`document.querySelector('#settings-nav .nav-item[data-section="general"]').click(); true`);
    await sleep(600);
    await sev(`document.querySelector('.dd-value').click(); true`);
    await sleep(200);
    const ddOpen = await sev(`!document.querySelector('.dd-list').classList.contains('hidden')`);
    await sev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    await sleep(200);
    const ddClosed = await sev(`document.querySelector('.dd-list').classList.contains('hidden') && !!document.getElementById('settings-overlay') && !window.__closed`);
    check('设置窗口 Esc 先收起下拉列表而不是无反应', ddOpen === true && ddClosed === true, JSON.stringify({ ddOpen, ddClosed }));
    // 草稿：去高级页改 mpv.conf → 切回常规 → 保存
    await sev(`document.querySelector('#settings-nav .nav-item[data-section="advanced"]').click(); true`);
    await sleep(700);
    await sev(`(() => { const t = document.getElementById('mpv-conf'); t.value += '\\n# verify-draft-marker\\n'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#settings-nav .nav-item[data-section="general"]').click(); return true; })()`);
    await sleep(700);
    await sev(`document.getElementById('btn-settings-save').click(); true`);
    await sleep(1000);
    const mpvConf = await ev(`window.mpvq.getMpvConf()`);
    check('高级页编辑在切换页面后保存仍会落盘', /# verify-draft-marker/.test(mpvConf), 'len=' + mpvConf.length);
    // 保存后设置窗口应已关闭
    const ts2 = await targets();
    check('保存后设置窗口关闭', !ts2.some(t => t.type === 'page' && t.url.includes('settings.html')));
  } else {
    check('设置窗口能打开', false);
  }

  // ---------- 16. 第二实例 ----------
  try {
    const second = spawn(exe, ['.', MEDIA3], { cwd: ROOT, env, stdio: 'ignore' });
    await new Promise(r => { second.on('exit', r); setTimeout(() => { try { second.kill(); } catch (e) {} r(); }, 8000); });
    let got = null;
    for (let i = 0; i < 30; i++) {
      const pl = JSON.parse(await plNames());
      if (pl.some(n => n === 'live-prog.mp4')) { got = pl; break; }
      await sleep(300);
    }
    check('第二实例打开文件：加入 playlist 且不含 electron.exe', !!got && !got.some(n => /electron\.exe/i.test(n || '')), JSON.stringify(got));
  } catch (e) {
    check('第二实例打开文件', false, String(e));
  }

  // ---------- 17. q 键退出整个应用 ----------
  await sleep(800);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })); true`).catch(() => {});
  for (let i = 0; i < 40 && !exited; i++) await sleep(250);
  check('按 q 键正常退出应用（主进程与 mpv 均退出）', exited === true);

  const errs = logs.includes('Error:') || logs.includes('Uncaught') ? logs.slice(-600) : '';
  check('运行期间无主进程未捕获错误痕迹', !errs, errs);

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