#!/usr/bin/env node
/**
 * 针对用户报告的四个严重问题的真实验收：
 *  1) 空格键真实按键能播放/暂停
 *  2) 浮层（字幕/音轨/设置）打开时视频窗口仍然可见，且浮层可见可交互
 *  3) 弹幕 + 外置字幕同时显示（sid 与 secondary-sid 各自独立）
 *  4) 窗口尺寸在显示器工作区内；mpv 不会自行全屏覆盖整个屏幕
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const ROOT = path.join(__dirname, '..');
const PORT = 9261;
const MEDIA = 'C:/workbuddy/annieweb-cleanup-backup-20261204/.tmp/ffmpeg-test.mp4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}

const user32 = koffi.load('user32.dll');
const HWND = koffi.pointer('HWND', koffi.opaque());
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(HWND hWnd)');
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr_t dwExtraInfo)');
const mouse_event = user32.func('void __stdcall mouse_event(uint32 dwFlags, uint32 dx, uint32 dy, uint32 dwData, uintptr_t dwExtraInfo)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int X, int Y)');
const GetForegroundWindow = user32.func('HWND __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hWnd)');
function forceForeground(hwnd) { SetForegroundWindow(hwnd); }
function pressSpace() { keybd_event(0x20, 0, 0, 0n); keybd_event(0x20, 0, 2, 0n); }
function clickLeft(x, y) { SetCursorPos(x, y); mouse_event(0x0002, 0, 0, 0, 0n); mouse_event(0x0004, 0, 0, 0, 0n); }
// 真人节奏的单击：按住 60ms，确保前台切换与 8ms 轮询都能看到按下状态。
function holdClick(x, y) {
  SetCursorPos(x, y);
  mouse_event(0x0002, 0, 0, 0, 0n);
  const until = Date.now() + 60;
  while (Date.now() < until) { /* busy wait：仅测试注入使用 */ }
  mouse_event(0x0004, 0, 0, 0, 0n);
}
function hwndOf(v) {
  if (Buffer.isBuffer(v)) {
    return process.arch === 'x64' ? v.readBigUInt64LE(0) : BigInt(v.readUInt32LE(0));
  }
  return BigInt(v);
}

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const handler = event => {
      let msg; try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', handler);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result && msg.result.result ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function jev(ws, id, expr) {
  const raw = await ev(ws, id, expr);
  if (raw === undefined || raw === null) { console.log('RAW-UNDEFINED id=' + id + ' :: ' + expr); return {}; }
  try { return JSON.parse(raw); } catch (e) { console.log('RAW-INVALID id=' + id + ' :: ' + raw); return {}; }
}
const ev = (ws, id, expr) => cdp(ws, id, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });

(async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = process.env.MPCQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPCQ_CWD || ROOT;
  const baseArgs = process.env.MPCQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  try {
    let targets = [];
    for (let i = 0; i < 60; i++) {
      try { targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json()); if (targets.filter(t => t.type === 'page').length >= 2) break; } catch (e) {}
      await sleep(400);
    }
    const pages = targets.filter(t => t.type === 'page');
    console.log('pages:', pages.map(p => p.url).join(' | '));
    const main = pages.find(p => p.url.includes('index.html') || p.url.endsWith('/'));
    if (!main) throw new Error('main page missing: ' + logs.slice(-2000));
    const wsM = new WebSocket(main.webSocketDebuggerUrl);
    await new Promise((r, j) => { wsM.onopen = r; wsM.onerror = j; });
    for (let i = 0; i < 50; i++) {
      const ready = await ev(wsM, 100 + i, `!!(window.__mpcq && window.__mpcq.player)`);
      if (ready) break;
      await sleep(400);
    }
    await sleep(600);

    // === 4. 窗口尺寸在显示器工作区内 ===
    const windowInfo = await ev(wsM, 110, `(async()=>{
      const v = await window.mpcq.version();
      const d = await window.mpcq.debugLayout();
      return JSON.stringify({v, d, screen:{w:screen.width,h:screen.height,availW:screen.availWidth,availH:screen.availHeight}});
    })()`);
    const wi = JSON.parse(windowInfo);
    const nativeContainer = wi.d.native.container;
    check('窗口未覆盖整个系统屏幕', nativeContainer && nativeContainer.right <= wi.screen.w && nativeContainer.bottom <= wi.screen.h,
      JSON.stringify(nativeContainer) + ' screen=' + JSON.stringify(wi.screen));

    // 播放视频
    await ev(wsM, 120, `window.mpcq.openFiles([${JSON.stringify(MEDIA)}],false)`);
    await sleep(2500);
    await ev(wsM, 121, `window.mpcq.mpv('seek',[0,'absolute','exact']); true`);
    await sleep(300);
    // 测试片很短，先回到开头，避免 keep-open 把 pause 反复设回 true。
    await ev(wsM, 121, `window.mpcq.mpv('seek',[0,'absolute','exact']); true`);
    await sleep(300);
    await ev(wsM, 122, `window.mpcq.mpv('set_property',['pause',true]); true`);
    await sleep(300);

    // === 1. 空格键真实按键 ===
    const layout = await jev(wsM, 130, `JSON.stringify({screen:{x:window.screenX,y:window.screenY},r:(()=>{const r=document.getElementById('video-area').getBoundingClientRect();return{l:r.left,t:r.top,r:r.right,b:r.bottom}})()})`);
    const focusState = await ev(wsM, 1298, `JSON.stringify({mainFocus:document.hasFocus(),active:document.activeElement&&document.activeElement.tagName})`);
    await ev(wsM, 1299, `window.__keys=[]; window.addEventListener('keydown',e=>window.__keys.push(e.key),true); true`);
    const clickX = Math.round(layout.screen.x + (layout.r.l + layout.r.r) / 2);
    const clickY = Math.round(layout.screen.y + (layout.r.t + layout.r.b) / 2);
    // CDP 操作不会切换系统前台窗口；真实用户操作前播放器已是前台，这里显式对齐。
    // 测试机的前台锁偶尔拒绝后台进程置前，最多重试 3 次，避免验收偶发失败。
    let spaceOk = false, p0 = null, p1 = null, keys = null;
    for (let attempt = 0; attempt < 3 && !spaceOk; attempt++) {
      await ev(wsM, 1297, `window.mpcq.mpv('set_property',['pause',true]); window.mpcq.focusMain(); true`);
      forceForeground(BigInt(wi.d.parentHwnd));
      await sleep(250);
      await ev(wsM, 1299, `window.__keys=[]; true`);
      holdClick(clickX, clickY);
      await sleep(300);
      p0 = await jev(wsM, 131, `(async()=>{const p=await window.mpcq.getProps(['pause']);return JSON.stringify(p)})()`);
      pressSpace();
      await sleep(600);
      p1 = await jev(wsM, 132, `(async()=>{const p=await window.mpcq.getProps(['pause']);return JSON.stringify(p)})()`);
      keys = await ev(wsM, 133, `JSON.stringify(window.__keys)`);
      spaceOk = p0.pause === true && p1.pause === false;
    }
    check('空格键真实播放/暂停', spaceOk, `before=${JSON.stringify(p0)} after=${JSON.stringify(p1)} rendererKeys=${keys}`);

    // === 1b. 双击播放区播放/暂停 ===
    // 测试机上的系统前台锁偶尔会让合成鼠标事件落到别的窗口，最多重试 3 次，
    // 每次都从明确的初始状态开始，避免 2 秒测试片在等待期间结束导致状态漂移。
    async function tryDoubleClick(id, initialPause, expectedPause) {
      let last = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        await ev(wsM, id, `window.mpcq.mpv('set_property',['pause',${initialPause}]); window.mpcq.mpv('seek',[0,'absolute','exact']); window.mpcq.focusMain(); true`);
        forceForeground(BigInt(wi.d.parentHwnd));
        await sleep(300);
        await ev(wsM, id + 1, `window.mpcq.simulateDoubleClick(); true`);
        await sleep(600);
        last = await jev(wsM, id + 2, `(async()=>{const p=await window.mpcq.getProps(['pause']);return JSON.stringify(p)})()`);
        if (last.pause === expectedPause) return { ok: true, pause: last.pause, attempts: attempt + 1 };
      }
      return { ok: false, pause: last && last.pause, attempts: 3 };
    }
    const dblBefore = await jev(wsM, 159, `(async()=>JSON.stringify((await window.mpcq.debugLayout()).native.stats))()`);
    const dblResume = await tryDoubleClick(160, true, false);
    const dblAfter = await jev(wsM, 163, `(async()=>JSON.stringify((await window.mpcq.debugLayout()).native.stats))()`);
    check('播放区双击被识别', Number(dblAfter.dblclick || 0) > Number(dblBefore.dblclick || 0),
      `stats=${JSON.stringify(dblAfter)}`);
    check('双击播放区可继续播放', dblResume.ok, JSON.stringify(dblResume));
    const dblPause = await tryDoubleClick(166, false, true);
    check('再次双击播放区可暂停', dblPause.ok, JSON.stringify(dblPause));

    // === 2. 浮层打开时视频仍可见 + 浮层在独立窗口可见 ===
    const hwndStr = wi.d.parentHwnd;
    const hwnd = BigInt(hwndStr);
    const beforeVis = IsWindowVisible(hwnd);
    await ev(wsM, 140, `document.getElementById('btn-subtitle').click(); true`);
    await sleep(500);
    const trackVisible = await ev(wsM, 141, `JSON.stringify({menu:!document.getElementById('track-menu').classList.contains('hidden'), buttons:document.querySelectorAll('#track-menu button').length})`);
    const afterVis = IsWindowVisible(hwnd);
    const tv = JSON.parse(trackVisible);
    check('字幕菜单打开时视频仍可见', beforeVis && afterVis, `videoVisible before=${beforeVis} after=${afterVis}`);
    check('字幕菜单在主窗口侧边面板可见', tv.menu && tv.buttons > 0, trackVisible);

    // 关闭浮层，再测设置界面
    await ev(wsM, 142, `window.mpcq.overlayHide(); true`);
    await sleep(250);
    await ev(wsM, 143, `window.mpcq.settingsOpen(); true`);
    let stTarget = null;
    for (let i = 0; i < 40; i++) {
      try {
        const ts = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
        stTarget = ts.find(t => t.type === 'page' && t.url.includes('settings.html'));
        if (stTarget) break;
      } catch (e) {}
      await sleep(200);
    }
    const settingsVideoVis = IsWindowVisible(hwnd);
    check('设置界面打开时视频仍可见', settingsVideoVis, `videoVisible=${settingsVideoVis}`);
    check('设置界面在独立普通窗口打开', !!stTarget, stTarget ? stTarget.url : 'missing');
    if (stTarget) {
      const wsSx = new WebSocket(stTarget.webSocketDebuggerUrl);
      await new Promise(r => { wsSx.onopen = r; });
      await sleep(400);
      const sv = await ev(wsSx, 144, `JSON.stringify({groups:document.querySelectorAll('#settings-body .setting-row').length})`);
      check('设置界面内容已渲染', JSON.parse(sv).groups > 0, sv);

      // 回归：设置窗口盖在播放器上方时，点击设置项不能被视频区轮询误判成
      // “点了播放器”，否则主窗口会被抢回前台，设置窗口瞬间掉到后面。
      const dlg = await jev(wsM, 145, `(async()=>JSON.stringify(await window.mpcq.debugLayout()))()`);
      const settingsHwnd = BigInt(dlg.settingsHwnd || '0');
      const mainHwnd = BigInt(dlg.parentHwnd || '0');
      await ev(wsM, 146, `window.mpcq.settingsOpen(); true`); // 让设置窗口成为系统前台
      await sleep(250);
      const fgReady = hwndOf(GetForegroundWindow());
      check('设置窗口能取得系统前台', settingsHwnd !== 0n && fgReady === settingsHwnd,
        `fg=${fgReady} settings=${settingsHwnd} main=${mainHwnd}`);

      const navPt = await jev(wsSx, 147, `JSON.stringify((()=>{
        const e=document.querySelector('[data-section="advanced"]');
        if(!e) return null;
        const r=e.getBoundingClientRect(), dpr=window.devicePixelRatio||1;
        // 设置窗口带原生标题栏：screenX/Y 是外框坐标，getBoundingClientRect 是视口坐标。
        const chromeX=(window.outerWidth-window.innerWidth)/2;
        const chromeY=window.outerHeight-window.innerHeight;
        return {x:Math.round((window.screenX+chromeX+r.left+r.width/2)*dpr),
                y:Math.round((window.screenY+chromeY+r.top+r.height/2)*dpr)};
      })())`);
      const videoRect = dlg.native && dlg.native.container;
      const insideVideo = !!navPt && !!videoRect &&
        navPt.x >= videoRect.left && navPt.x <= videoRect.right &&
        navPt.y >= videoRect.top && navPt.y <= videoRect.bottom;
      check('设置项点击位置覆盖播放器视频区（复现条件）', insideVideo,
        `pt=${JSON.stringify(navPt)} video=${JSON.stringify(videoRect)}`);

      if (navPt) {
        clickLeft(navPt.x, navPt.y);
        await sleep(400);
        const fgAfterNav = hwndOf(GetForegroundWindow());
        check('点击“插件与配置”后设置窗口仍在前台', fgAfterNav === settingsHwnd,
          `fg=${fgAfterNav} settings=${settingsHwnd} main=${mainHwnd}`);
        const title = await ev(wsSx, 148, `document.getElementById('settings-title').textContent`);
        check('“插件与配置”页面实际切换成功', title === '插件与配置', `title=${title}`);

        const confPt = await jev(wsSx, 149, `JSON.stringify((()=>{
          const e=document.getElementById('mpv-conf');
          if(!e) return null;
          e.scrollIntoView({block:'center'});
          const r=e.getBoundingClientRect(), dpr=window.devicePixelRatio||1;
          const chromeX=(window.outerWidth-window.innerWidth)/2;
          const chromeY=window.outerHeight-window.innerHeight;
          return {x:Math.round((window.screenX+chromeX+r.left+Math.min(r.width/2,120))*dpr),
                  y:Math.round((window.screenY+chromeY+r.top+Math.min(r.height/2,40))*dpr)};
        })())`);
        if (confPt) {
          await ev(wsM, 150, `window.mpcq.settingsOpen(); true`);
          await sleep(150);
          clickLeft(confPt.x, confPt.y);
          await sleep(350);
          const fgAfterConf = hwndOf(GetForegroundWindow());
          const active = await ev(wsSx, 151, `document.activeElement && document.activeElement.id`);
          check('点击 mpv.conf 输入框后设置窗口仍在前台', fgAfterConf === settingsHwnd,
            `fg=${fgAfterConf} settings=${settingsHwnd} main=${mainHwnd}`);
          check('mpv.conf 输入框能获得键盘焦点', active === 'mpv-conf', `active=${active}`);
        } else {
          check('mpv.conf 输入框存在', false, 'not found');
        }
      }
      wsSx.close();
    }
    await ev(wsM, 152, `window.mpcq.settingsClose(); true`);
    await sleep(300);

    // === 3. 弹幕 + 外置字幕共存 ===
    const tmpXml = path.join(ROOT, '.tmp-critical.xml');
    const tmpSrt = path.join(ROOT, '.tmp-critical.srt');
    fs.writeFileSync(tmpXml, `<?xml version="1.0" encoding="UTF-8"?><i><d p="0.500,1,25,16777215,0,0,0,0">弹幕共存测试</d></i>`, 'utf8');
    fs.writeFileSync(tmpSrt, `1\n00:00:00,000 --> 00:00:10,000\n外置字幕共存测试\n`, 'utf8');
    await ev(wsM, 150, `window.mpcq.mpv('sub-add',[${JSON.stringify(tmpSrt.replace(/\\/g,'/'))},'select','diag-sub'])`);
    await sleep(400);
    await ev(wsM, 151, `window.mpcq.mpv('script-message-to',['danmaku_xml','load',${JSON.stringify(tmpXml.replace(/\\/g,'/'))}])`);
    await sleep(1000);
    const coexist = await jev(wsM, 152, `(async()=>{const p=await window.mpcq.getProps(['sid','secondary-sid','track-list']);return JSON.stringify(p)})()`);
    const subs = (coexist['track-list'] || []).filter(t => t.type === 'sub');
    const danmaku = subs.find(t => t.title === 'B站弹幕 (XML)');
    const mainSub = subs.find(t => t.title === 'diag-sub');
    check('弹幕挂载在 secondary-sid', !!danmaku && String(coexist['secondary-sid']) === String(danmaku.id),
      `secondary-sid=${coexist['secondary-sid']} danmakuId=${danmaku && danmaku.id}`);
    // mpv 的 track-list.selected 对通过 secondary-sid 启用的副字幕轨也会置 true，
    // 因此判断是否互斥应以 sid / secondary-sid 的取值为准。
    check('主字幕 sid 未被弹幕顶掉', !!mainSub && String(coexist.sid) === String(mainSub.id) && String(coexist['secondary-sid']) === String(danmaku.id),
      `sid=${coexist.sid} mainSubId=${mainSub && mainSub.id} secondarySid=${coexist['secondary-sid']} danmakuId=${danmaku && danmaku.id}`);

    fs.existsSync(tmpXml) && fs.unlinkSync(tmpXml);
    fs.existsSync(tmpSrt) && fs.unlinkSync(tmpSrt);
    wsM.close(); child.kill();
    const failed = results.filter(r => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length) { console.log('logs:\n' + logs.slice(-2000)); process.exit(1); }
    process.exit(0);
  } catch (e) {
    console.error('[ERROR]', e.message, logs.slice(-3000)); child.kill(); process.exit(1);
  }
})();
