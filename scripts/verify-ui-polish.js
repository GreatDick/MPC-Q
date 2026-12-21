#!/usr/bin/env node
/**
 * 验收本轮 UI 打磨：
 *  1) 设置里的“界面语言”真实切换中英文（主窗口 + 设置窗口 + 配置）
 *  2) 解码方式下拉足够宽，选项文字完整显示
 *  3) 设置窗口没有原生白色菜单栏
 *  4) Tab 绑定 mpv stats 信息面板，且信息面板不是白色文字
 *  5) 右键菜单只有一个设置入口
 *  6) 设置窗口只有一个关闭按钮（无原生标题栏 × + 页面 × 两组）
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9291;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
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
      else resolve(msg.result && msg.result.result !== undefined ? msg.result.result.value : msg.result);
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, id, expr) => cdp(ws, id, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
const jev = async (ws, id, expr) => { const raw = await ev(ws, id, expr); try { return JSON.parse(raw); } catch (e) { return {}; } };
async function openWs(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  return ws;
}
async function cdpClickSelector(ws, id, selector) {
  const pos = JSON.parse(await ev(ws, id, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return JSON.stringify(null);const r=e.getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2})})()`));
  if (!pos) throw new Error('selector not found: ' + selector);
  await cdp(ws, id + 1, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await cdp(ws, id + 2, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
}
async function targetOf(predicate, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json());
      const found = list.find(predicate);
      if (found) return found;
    } catch (e) { /* retry */ }
    await sleep(250);
  }
  return null;
}

(async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const exe = process.env.MPVQ_EXE || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const cwd = process.env.MPVQ_CWD || ROOT;
  const baseArgs = process.env.MPVQ_EXE ? [] : ['.'];
  const child = spawn(exe, [...baseArgs, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  let wsM, wsS;
  try {
    const mainTarget = await targetOf(t => t.type === 'page' && t.url.includes('index.html'), 30000);
    if (!mainTarget) throw new Error('main page missing: ' + logs.slice(-2000));
    wsM = await openWs(mainTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i++) {
      if (await ev(wsM, 100 + i, `!!window.__mpvq`)) break;
      await sleep(300);
    }

    // 确保起始语言是中文，避免上一次验收残留影响断言。
    await ev(wsM, 120, `window.i18n.setLanguage('zh-CN'); true`);
    await ev(wsM, 121, `window.mpvq.settingsOpen(); true`);
    const stTarget = await targetOf(t => t.type === 'page' && t.url.includes('settings.html'), 15000);
    if (!stTarget) throw new Error('settings page missing');
    wsS = await openWs(stTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i++) {
      if (await ev(wsS, 130 + i, `!!window.__mpvqSettings`)) break;
      await sleep(250);
    }
    await sleep(400);

    // 1. 原生白色菜单栏必须隐藏
    const layout = await jev(wsM, 200, `(async()=>JSON.stringify(await window.mpvq.debugLayout()))()`);
    check('设置窗口没有原生白色菜单栏', layout.settingsMenuVisible === false,
      `settingsMenuVisible=${layout.settingsMenuVisible}`);

    // 1b. 只有一个关闭按钮：无边框窗口 + 页面内唯一 ✕。
    const closeState = await jev(wsS, 195, `JSON.stringify((()=>{
      const buttons=[...document.querySelectorAll('.settings-head .icon-btn')]
        .filter(e=>(e.textContent||'').includes('✕'));
      return {count:buttons.length,
              chrome:window.outerWidth!==window.innerWidth||window.outerHeight!==window.innerHeight};
    })())`);
    check('设置窗口只有一个关闭按钮',
      layout.settingsFrameless === true && closeState.count === 1 && closeState.chrome === false,
      `frameless=${layout.settingsFrameless} ${JSON.stringify(closeState)}`);

    // 1c. 按钮聚焦后不应出现系统/主题色的焦点方框。
    const focusOutline = await ev(wsM, 196, `(()=>{
      const b=document.getElementById('btn-settings')||document.querySelector('button');
      b.focus(); const s=getComputedStyle(b);
      return JSON.stringify({style:s.outlineStyle,width:s.outlineWidth});
    })()`);
    const fo = JSON.parse(focusOutline);
    check('按钮聚焦后没有橙色焦点方框', fo.style === 'none' || fo.width === '0px', focusOutline);

    // 2. 下拉宽度与选项完整性（中文文案）
    await cdpClickSelector(wsS, 210, '#settings-nav .nav-item[data-section="video"]');
    await sleep(300);
    await cdpClickSelector(wsS, 211, '.dd[data-key="video.hwdec"] .dd-value');
    await sleep(150);
    const dd = await jev(wsS, 212, `JSON.stringify((()=>{
      const root=document.querySelector('.dd[data-key="video.hwdec"]');
      if(!root) return null;
      const btn=root.querySelector('.dd-value');
      const opts=[...root.querySelectorAll('.dd-list button')];
      const o=opts.find(x=>x.dataset.value==='auto-safe');
      return {w:root.getBoundingClientRect().width, btnW:btn.getBoundingClientRect().width,
              optW:o&&o.getBoundingClientRect().width, optScroll:o&&o.scrollWidth,
              text:o&&o.textContent};
    })())`);
    check('解码方式下拉足够宽', dd && dd.w >= 220, JSON.stringify(dd));
    check('“自动（安全）”选项文字完整显示', dd && dd.text === '自动（安全）' && dd.optScroll <= dd.optW + 1,
      JSON.stringify(dd));

    // 3. 右键菜单只有一个设置入口（中文）
    const zhMenu = await ev(wsM, 220, `JSON.stringify(window.__mpvq.contextMenu.build({x:1,y:1}).map(i=>i.label))`);
    const zhLabels = JSON.parse(zhMenu).filter(Boolean);
    check('右键菜单只有一个设置入口',
      zhLabels.filter(x => x.startsWith('偏好设置')).length === 1 &&
      zhLabels.filter(x => x.includes('重新载入快捷键')).length === 1 &&
      !zhLabels.some(x => x.includes('插件与 mpv 配置')),
      JSON.stringify(zhLabels.filter(x => x.includes('设置') || x.includes('重新载入') || x.includes('插件'))));

    // 4. Tab 绑定 mpv stats
    const inputConf = await ev(wsM, 230, `window.mpvq.getInputConf()`);
    const tabLines = String(inputConf).split(/\r?\n/).filter(l => /^TAB\s+/i.test(l.trim()));
    check('Tab 只绑定一次 mpv 信息面板',
      tabLines.length === 1 && /script-binding\s+stats\/display-stats-toggle/i.test(tabLines[0]),
      JSON.stringify(tabLines));
    const tabCmd = await ev(wsM, 231, `(async()=>{try{await window.mpvq.mpv('script-binding',['stats/display-stats-toggle']);return 'ok'}catch(e){return String(e&&e.message||e)}})()`);
    check('mpv stats 信息命令可执行', tabCmd === 'ok', String(tabCmd));
    const statsConfPath = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'MPV-Q', 'mpv', 'script-opts', 'stats.conf');
    const mpvConfPath = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'MPV-Q', 'mpv', 'mpv.conf');
    let statsConf = '';
    try { statsConf = fs.readFileSync(statsConfPath, 'utf8'); } catch (e) { statsConf = ''; }
    let mpvConf = '';
    try { mpvConf = fs.readFileSync(mpvConfPath, 'utf8'); } catch (e) { mpvConf = ''; }
    const statsArgs = await jev(wsM, 232, `(async()=>JSON.stringify((await window.mpvq.renderStatus()).startupArgs || []))()`);
    const hasForcedStatsStyle = Array.isArray(statsArgs) &&
      statsArgs.includes('--osd-border-style=opaque-box') &&
      statsArgs.some(a => /^--script-opts=.*stats-font_color=8AE0FF/.test(a) &&
        a.includes('stats-ass_b1={\\\\b1\\\\1c&HFFFFFF&}') &&
        a.includes('stats-ass_b0={\\\\b0\\\\1c&H8AE0FF&}'));
    check('Tab 信息面板区分标签/数值颜色并启用深色底框',
      /font_color\s*=\s*8AE0FF/i.test(statsConf) &&
      /ass_b1\s*=\s*\{\\b1\\1c&HFFFFFF&\}/i.test(statsConf) &&
      /ass_b0\s*=\s*\{\\b0\\1c&H8AE0FF&\}/i.test(statsConf) &&
      /plot_color\s*=\s*B0FF8C/i.test(statsConf) &&
      /border_color\s*=\s*000000/i.test(statsConf) &&
      !/font_color\s*=\s*(FFDC78|FFF3D8|FFFFFF)/i.test(statsConf) &&
      /^\s*osd-border-style\s*=\s*opaque-box\b/im.test(mpvConf) &&
      hasForcedStatsStyle,
      statsConf.replace(/\s+/g, ' ').trim().slice(0, 180) + ' | forced=' + hasForcedStatsStyle);

    // 5. 语言真实切换：回“常规”页，点语言下拉选 English
    await cdpClickSelector(wsS, 240, '#settings-nav .nav-item[data-section="general"]');
    await sleep(250);
    await cdpClickSelector(wsS, 241, '.dd[data-key="general.language"] .dd-value');
    await sleep(150);
    await cdpClickSelector(wsS, 242, '.dd[data-key="general.language"] .dd-list button[data-value="en-US"]');
    await sleep(500);

    const mainText = await ev(wsM, 250, `JSON.stringify({
      title:document.getElementById('btn-settings').title,
      hint:document.getElementById('center-hint').textContent,
      status:document.getElementById('status-state').textContent
    })`);
    const m = JSON.parse(mainText);
    check('主窗口文案切换为英文', m.title === 'Settings (Ctrl+,)' && /Open a file/i.test(m.hint),
      mainText);
    const stText = await ev(wsS, 251, `JSON.stringify({
      title:document.getElementById('settings-title').textContent,
      nav:document.querySelector('#settings-nav .nav-item[data-section="general"]').textContent,
      save:document.getElementById('btn-settings-save').textContent
    })`);
    const st = JSON.parse(stText);
    check('设置窗口文案切换为英文', st.title === 'General' && st.nav === 'General' && /Save/i.test(st.save), stText);
    const savedLang = await ev(wsM, 252, `(async()=>{const s=await window.mpvq.getSettings();return s.general.language})()`);
    check('语言选择已写入配置', savedLang === 'en-US', String(savedLang));
    const enMenu = await ev(wsM, 253, `JSON.stringify(window.__mpvq.contextMenu.build({x:1,y:1}).map(i=>i.label))`);
    check('英文右键菜单同样只有一个设置入口',
      !JSON.parse(enMenu).some(x => /Plugins.*mpv.*config/i.test(x || '')), enMenu);

    // 切回中文，验证可逆
    await cdpClickSelector(wsS, 260, '.dd[data-key="general.language"] .dd-value');
    await sleep(150);
    await cdpClickSelector(wsS, 261, '.dd[data-key="general.language"] .dd-list button[data-value="zh-CN"]');
    await sleep(400);
    const backState = await jev(wsM, 262, `(async()=>{const s=await window.mpvq.getSettings();return JSON.stringify({lang:s.general.language,title:document.getElementById('btn-settings').title})})()`);
    const ddValue = await ev(wsS, 263, `document.querySelector('.dd[data-key="general.language"] .dd-value').dataset.value`);
    check('切回中文后配置还原', backState.lang === 'zh-CN', JSON.stringify(backState) + ' dd=' + ddValue);
    check('切回中文后界面还原', backState.title === '设置 (Ctrl+,)', JSON.stringify(backState) + ' dd=' + ddValue);

    // 5b. 异步页面（插件与配置 / 关于）加载较慢时，用户快速切回常规页，旧响应不能覆盖当前页面
    const race = await jev(wsS, 280, `(async()=>{
      const p = window.__mpvqSettings;
      const origRead = p.api.getMpvConf;
      const origVersion = p.api.version;
      try {
        p.api.getMpvConf = () => new Promise(r => setTimeout(() => r('STALE_MPV_CONF'), 260));
        p.api.version = () => new Promise(r => setTimeout(() => r({app:'9.9.9', electron:'x', arch:'x64'}), 260));
        p.current = 'advanced'; p.renderSection('advanced');
        p.current = 'about'; p.renderSection('about');
        p.current = 'general'; p.renderSection('general');
        await new Promise(r => setTimeout(r, 450));
        return JSON.stringify({
          title: document.getElementById('settings-title').textContent,
          current: p.current,
          hasGeneral: !!document.querySelector('[data-key="general.autoCheckUpdate"]'),
          hasAdvanced: !!document.querySelector('#mpv-conf'),
          hasAbout: !!document.querySelector('.about-info'),
          advDraft: p.advDraft
        });
      } finally { p.api.getMpvConf = origRead; p.api.version = origVersion; }
    })()`);
    check('异步设置页加载期间切回常规页不会被旧响应覆盖',
      race.current === 'general' && race.title === '常规' && race.hasGeneral === true &&
      race.hasAdvanced === false && race.hasAbout === false && race.advDraft === null,
      JSON.stringify(race));

    await ev(wsM, 270, `window.mpvq.settingsClose(); true`);
    await sleep(300);
    const passed = results.filter(r => r.ok).length;
    console.log(`\n${passed}/${results.length} checks passed`);
    if (passed !== results.length) { console.log('logs:\n' + logs.slice(-2500)); process.exitCode = 1; }
  } catch (e) {
    console.error('FATAL', e.stack || e);
    console.error('LOGS:', logs.slice(-3000));
    process.exitCode = 1;
  } finally {
    try { wsM && wsM.close(); } catch (e) {}
    try { wsS && wsS.close(); } catch (e) {}
    child.kill();
  }
})();
