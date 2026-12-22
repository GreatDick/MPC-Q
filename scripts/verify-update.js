#!/usr/bin/env node
/**
 * 验收自动更新链路（不覆盖用户安装、不触发 helper 替换）：
 *  - 版本比较 / ZIP 完整性与解压（纯函数）
 *  - mock GitHub Releases：检测新版本、按架构选包、下载、校验大小、解压到暂存
 *  - 渲染层「关于」页能拿到更新状态、检查按钮可用
 *  - 下载大小不符时拒绝安装（防损坏包）
 *  - autoCheckUpdate 设置存在且默认开启
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const PORT = 9327;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const updater = require(path.join(ROOT, 'src/main/updater'));
const results = [];
let seq = 1;
function check(name, ok, detail) { results.push(ok); console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`); }

async function cdp(ws, id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + id)), 12000);
    const h = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id !== id) return; clearTimeout(timer); ws.removeEventListener('message', h); resolve(m.result && m.result.result !== undefined ? m.result.result.value : m.result); };
    ws.addEventListener('message', h); ws.send(JSON.stringify({ id, method, params }));
  });
}
const ev = (ws, expr) => cdp(ws, seq++, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
const jev = async (ws, e) => { const r = await ev(ws, e); try { return JSON.parse(r); } catch (_) { return r; } };
async function targetOf(timeout = 30000) { const end = Date.now() + timeout; while (Date.now() < end) { try { const list = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then(r => r.json()); const f = list.find(t => t.type === 'page' && t.url.includes('index.html')); if (f) return f; } catch (_) {} await sleep(250); } return null; }

let zipBuf = null;
let failChecks = false;
function makeZip() {
  const zipPath = path.join(os.tmpdir(), 'mpvq-verify-update.zip');
  // 用 Python zipfile 通过命令行生成（Windows 无内置 zip 命令）
  const { execFileSync } = require('child_process');
  const py = 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED); z.writestr("MPV-Q.exe",b"FAKE"); z.writestr("resources/app.asar",b"ASAR"); z.close()';
  execFileSync('python', ['-c', py, zipPath], { stdio: 'ignore' });
  zipBuf = fs.readFileSync(zipPath);
  try { fs.unlinkSync(zipPath); } catch (e) {}
}

function startMock() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/mismatch/') && req.url.includes('/releases/latest')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          tag_name: 'v9.9.9', name: 'MPV-Q 9.9.9', body: '版本与资产不匹配', published_at: '2026-12-08T00:00:00Z', html_url: 'https://github.com/GreatDick/MPV-Q/releases/tag/v9.9.9',
          assets: [
            { name: 'MPV-Q-9.9.8-win-x64.zip', browser_download_url: `http://127.0.0.1:${PORT}/dl/x64`, size: zipBuf.length },
            { name: 'MPV-Q-9.9.8-win-x86.zip', browser_download_url: `http://127.0.0.1:${PORT}/dl/x86`, size: zipBuf.length }
          ]
        }));
      } else if (req.url.startsWith('/relative/')) {
        res.writeHead(302, { Location: req.url.slice('/relative'.length) });
        res.end();
      } else if (req.url === '/releases/latest/download/update-manifest.json') {
        const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          version: '9.9.9', tag: 'v9.9.9', publishedAt: '2026-12-22T00:00:00Z', notes: '静态清单更新说明',
          assets: {
            x64: { name: 'MPV-Q-9.9.9-win-x64.zip', size: zipBuf.length, sha256: sha, url: `http://127.0.0.1:${PORT}/dl/x64` },
            x86: { name: 'MPV-Q-9.9.9-win-x86.zip', size: zipBuf.length, sha256: sha, url: `http://127.0.0.1:${PORT}/dl/x86` }
          }
        }));
      } else if (failChecks && req.url.includes('/releases/latest')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'simulated network failure' }));
      } else if (req.url.includes('/releases/latest')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          tag_name: 'v9.9.9', name: 'MPV-Q 9.9.9', body: '测试更新说明', published_at: '2026-12-08T00:00:00Z', html_url: 'https://github.com/GreatDick/MPV-Q/releases/tag/v9.9.9',
          assets: [
            { name: 'MPV-Q-9.9.9-win-x64.zip', browser_download_url: `http://127.0.0.1:${PORT}/dl/x64`, size: zipBuf.length },
            { name: 'MPV-Q-9.9.9-win-x86.zip', browser_download_url: `http://127.0.0.1:${PORT}/dl/x86`, size: zipBuf.length },
            { name: 'MPV-Q-9.9.9-checksums.txt', browser_download_url: `http://127.0.0.1:${PORT}/dl/txt`, size: 1 }
          ]
        }));
      } else if (req.url === '/rel-dl') {
        res.writeHead(302, { Location: '/dl/x64' });
        res.end();
      } else if (req.url === '/bad-proto') {
        res.writeHead(302, { Location: 'ftp://127.0.0.1/evil.zip' });
        res.end();
      } else if (req.url.startsWith('/dl/')) {
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zipBuf.length });
        res.end(zipBuf);
      } else { res.writeHead(404); res.end(); }
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  // 备份配置目录的更新历史，验收结束恢复，避免污染用户配置
  const historyBackup = fs.existsSync(updater.HISTORY_FILE) ? fs.readFileSync(updater.HISTORY_FILE, 'utf8') : null;
  makeZip();
  const server = await startMock();
  process.env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}`;
  // 纯函数：版本比较 / 架构选包
  check('版本比较正确', updater.compareVersions('v9.9.9', '1.7.3') > 0 && updater.compareVersions('1.7.3', '9.9.9') < 0,
    `${updater.compareVersions('9.9.9','1.7.3')} / ${updater.compareVersions('1.7.3','9.9.9')}`);
  check('架构包命名正确', updater.assetNameFor('x64', '9.9.9') === 'MPV-Q-9.9.9-win-x64.zip' && updater.assetNameFor('ia32', '9.9.9') === 'MPV-Q-9.9.9-win-x86.zip', '');

  // 持久化更新历史：路径必须在配置目录（APPDATA），不是临时目录
  const appdata = process.env.APPDATA || '';
  check('历史文件位于配置目录', updater.HISTORY_FILE.startsWith(path.join(appdata, 'MPV-Q')) &&
    !updater.HISTORY_FILE.startsWith(os.tmpdir()), updater.HISTORY_FILE);
  try {
    updater.appendHistory({ from: '1.7.1', to: '1.7.2', result: 'success', files: 88 });
    updater.appendHistory({ from: '1.7.2', to: '', result: 'failed', error: '测试回滚' });
    const records = updater.readHistory();
    check('历史记录可读写且最新在前',
      Array.isArray(records) && records.length >= 2 && records[0].result === 'failed' && records[1].result === 'success' &&
      records[1].to === '1.7.2' && records[1].from === '1.7.1', JSON.stringify(records.slice(0, 2)));
  } catch (e) { check('历史记录读写无异常', false, e.stack || e.message); }

  // checkUpdate 通过 mock server
  try {
    const info = await updater.checkUpdate('1.7.3', process.arch);
    check('检测到新版本', info.available && info.version === '9.9.9', JSON.stringify({ available: info.available, version: info.version }));
    check('按架构选中正确安装包', info.asset && info.asset.name === `MPV-Q-9.9.9-win-${process.arch === 'ia32' ? 'x86' : 'x64'}.zip`, JSON.stringify(info.asset));
  } catch (e) { check('检测新版本无异常', false, e.message); }

  // 不访问 api.github.com：仅通过 Releases 静态清单（release 下载域名）检查更新
  try {
    const savedApi = process.env.MPVQ_UPDATE_API_BASE;
    delete process.env.MPVQ_UPDATE_API_BASE;
    process.env.MPVQ_UPDATE_MANIFEST_URL = `http://127.0.0.1:${PORT}/releases/latest/download/update-manifest.json`;
    const viaManifest = await updater.checkUpdate('1.7.3', process.arch);
    const expectedName = `MPV-Q-9.9.9-win-${process.arch === 'ia32' ? 'x86' : 'x64'}.zip`;
    const expectedSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
    check('无 GitHub API 时可通过 Releases 静态清单检查更新',
      viaManifest && viaManifest.available === true && viaManifest.version === '9.9.9' && viaManifest.asset &&
      viaManifest.asset.name === expectedName && viaManifest.asset.digest === 'sha256:' + expectedSha,
      JSON.stringify({ available: viaManifest && viaManifest.available, version: viaManifest && viaManifest.version, asset: viaManifest && viaManifest.asset }));
  } catch (e) { check('Releases 静态清单检查更新无异常', false, e.stack || e.message); }
  finally {
    delete process.env.MPVQ_UPDATE_MANIFEST_URL;
    process.env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}`;
  }
  try {
    process.env.MPVQ_UPDATE_MANIFEST_URL = `http://127.0.0.1:${PORT}/missing-manifest.json`;
    const fallback = await updater.checkUpdate('1.7.3', process.arch);
    check('静态清单不可用时自动回退 GitHub API', fallback && fallback.available === true && fallback.version === '9.9.9', JSON.stringify({ available: fallback && fallback.available }));
  } catch (e) { check('静态清单回退 GitHub API 无异常', false, e.message); }
  finally { delete process.env.MPVQ_UPDATE_MANIFEST_URL; }

  // 资产版本必须与 release 版本精确一致，且支持相对地址重定向
  try {
    process.env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}/mismatch`;
    const mismatch = await updater.checkUpdate('1.7.3', process.arch);
    check('release 资产版本与 tag 不一致时不标记为可更新',
      mismatch && mismatch.version === '9.9.9' && mismatch.hasAsset === false && mismatch.available === false,
      JSON.stringify({ hasAsset: mismatch && mismatch.hasAsset, available: mismatch && mismatch.available }));
    process.env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}/relative`;
    const viaRelative = await updater.checkUpdate('1.7.3', process.arch);
    check('检查更新支持相对地址重定向',
      viaRelative && viaRelative.available === true && viaRelative.version === '9.9.9',
      JSON.stringify({ available: viaRelative && viaRelative.available, version: viaRelative && viaRelative.version }));
    process.env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}`;
    const relDl = path.join(updater.UPDATE_ROOT, 'relative-redirect.zip');
    fs.mkdirSync(updater.UPDATE_ROOT, { recursive: true });
    await updater.downloadFile(`http://127.0.0.1:${PORT}/rel-dl`, relDl, zipBuf.length, () => {});
    check('下载支持相对地址重定向', fs.existsSync(relDl) && fs.statSync(relDl).size === zipBuf.length);
    try { fs.unlinkSync(relDl); } catch (e) {}
    const badProto = path.join(updater.UPDATE_ROOT, 'bad-proto.zip');
    let badProtoErr = '';
    try { await updater.downloadFile(`http://127.0.0.1:${PORT}/bad-proto`, badProto, 1, () => {}); }
    catch (e) { badProtoErr = e.message || String(e); }
    check('下载重定向到非 http(s) 协议时安全拒绝并清理半成品',
      /http\/https/.test(badProtoErr) && !fs.existsSync(badProto + '.part'), badProtoErr);
  } catch (e) { check('更新重定向/资产匹配无异常', false, e.stack || e.message); }

  // 下载大小不符必须拒绝
  try {
    const bad = path.join(updater.UPDATE_ROOT, 'bad-size.zip');
    fs.mkdirSync(updater.UPDATE_ROOT, { recursive: true });
    let progress = null;
    await updater.downloadFile(`http://127.0.0.1:${PORT}/dl/x64`, bad, zipBuf.length + 100, p => progress = p);
    check('下载大小不符时拒绝', false, '不应成功');
  } catch (e) {
    check('下载大小不符时拒绝', /大小不符/.test(e.message), e.message);
  }

  // 真实下载 + 解压到暂存（prepare）
  const info = await updater.checkUpdate('1.7.3', process.arch);
  const archive = path.join(updater.UPDATE_ROOT, path.basename(info.asset.name));
  try { fs.unlinkSync(archive); } catch (e) {}
  try {
    const dir = await updater.prepare(info.version, info.asset, process.arch, () => {});
    check('更新包下载解压到暂存目录', fs.existsSync(path.join(dir, 'MPV-Q.exe')), dir);
    updater.writeStatus({ phase: 'staged', version: info.version });
    const st = updater.readStatus();
    check('暂存状态可读写', st && st.phase === 'staged' && st.version === '9.9.9', JSON.stringify(st));
  } catch (e) { check('下载解压无异常', false, e.stack || e.message); }

  // 暂存完整性标记：半成品暂存目录不能被当成可安装更新
  try {
    const dir = updater.stagingDir(info.version, process.arch);
    check('完整解压的暂存目录带完成标记', updater.isStagingReady(info.version, process.arch) && fs.existsSync(path.join(dir, updater.READY_MARKER)));
    const marker = path.join(dir, updater.READY_MARKER);
    const saved = fs.readFileSync(marker);
    fs.unlinkSync(marker);
    check('缺少完成标记的暂存目录不允许安装', !updater.isStagingReady(info.version, process.arch));
    fs.writeFileSync(marker, saved);
    check('恢复标记后重新判定为就绪', updater.isStagingReady(info.version, process.arch));
  } catch (e) { check('暂存完整性校验无异常', false, e.stack || e.message); }

  // SHA-256 校验工具
  try {
    const h = updater.parseSha256('sha256:' + 'AB'.repeat(32));
    check('解析 GitHub digest 为 sha256', h === 'ab'.repeat(32), h);
    check('无 digest 返回空串', updater.parseSha256('') === '' && updater.parseSha256(undefined) === '' && updater.parseSha256('md5:abc') === '');
    const tmpFile = path.join(updater.UPDATE_ROOT, 'sha-test.bin');
    fs.writeFileSync(tmpFile, 'abc');
    check('sha256File 计算结果正确', updater.sha256File(tmpFile) === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    try { fs.unlinkSync(tmpFile); } catch (e) {}
    check('更新模块提供 withNoAsar 包装', typeof updater.withNoAsar === 'function' && updater.withNoAsar(() => 42) === 42);
  } catch (e) { check('SHA-256 工具无异常', false, e.stack || e.message); }

  // 启动 app，验证渲染层能读取更新状态与设置项
  const settingsPath = path.join(process.env.APPDATA || '', 'MPV-Q', 'settings.json');
  const backup = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  env.MPVQ_UPDATE_API_BASE = `http://127.0.0.1:${PORT}`;
  env.MPVQ_TEST_NO_DIALOG = '1';
  const exe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const child = spawn(exe, ['.', `--remote-debugging-port=${PORT + 1}`, '--no-sandbox', '--in-process-gpu', '--use-angle=swiftshader'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  try {
    const t = await targetOf();
    check('应用可启动', !!t, t ? '' : logs.slice(-1200));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      for (let i = 0; i < 60; i++) { if (await ev(ws, `!!window.__mpvq && !!window.__mpvq.player`)) break; await sleep(300); }
      const st = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.updateState()))()`);
      check('渲染层可读取更新状态', st && st.current === require(path.join(ROOT, 'package.json')).version, JSON.stringify(st));
      const settings = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.getSettings()))()`);
      check('自动检查更新设置默认开启', settings && settings.general && settings.general.autoCheckUpdate === true, JSON.stringify(settings && settings.general && settings.general.autoCheckUpdate));
      const state2 = await jev(ws, `(async()=>JSON.stringify(await window.mpvq.updateState()))()`);
      check('渲染层能看到上次暂存状态', state2 && state2.lastResult && state2.lastResult.phase === 'staged', JSON.stringify(state2 && state2.lastResult));
      check('渲染层能读取持久化更新历史', state2 && Array.isArray(state2.history) &&
        state2.history.some(r => r.result === 'success' && r.to === '1.7.2' && r.files === 88),
        JSON.stringify(state2 && Array.isArray(state2.history) ? state2.history.slice(0, 2) : state2));

      // 检查更新失败时：设置窗口必须保持打开，只在关于页内联显示“检查失败”，不弹原生模态框抢焦点。
      failChecks = true;
      await ev(ws, `window.mpvq.settingsOpen('about')`);
      let stTarget = null;
      for (let i = 0; i < 80 && !stTarget; i++) {
        try {
          const list = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then(r => r.json());
          stTarget = list.find(x => x.type === 'page' && x.url.includes('settings.html'));
        } catch (_) {}
        if (!stTarget) await sleep(200);
      }
      check('设置窗口可打开', !!stTarget);
      if (stTarget) {
        const sws = new WebSocket(stTarget.webSocketDebuggerUrl);
        await new Promise((r, j) => { sws.onopen = r; sws.onerror = j; });
        const sev = (expr) => cdp(sws, seq++, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        for (let i = 0; i < 60; i++) {
          if (await sev(`!!document.querySelector('#btn-update-check')`)) break;
          await sleep(200);
        }
        await sev(`document.querySelector('#btn-update-check').click()`);
        let statusText = '';
        for (let i = 0; i < 60; i++) {
          statusText = await sev(`document.querySelector('#update-status') ? document.querySelector('#update-status').textContent : ''`);
          if (/检查失败/.test(String(statusText))) break;
          await sleep(200);
        }
        const btnDisabled = await sev(`document.querySelector('#btn-update-check') ? document.querySelector('#btn-update-check').disabled : null`);
        const listAfter = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then(r => r.json());
        const stillOpen = listAfter.some(x => x.type === 'page' && x.url.includes('settings.html'));
        check('检查更新失败后设置窗口保持打开', stillOpen, `open=${stillOpen}`);
        check('检查更新失败在关于页内联显示且按钮恢复可用', /检查失败/.test(String(statusText)) && btnDisabled === false, `status=${statusText} disabled=${btnDisabled}`);
        sws.close();
      }
      failChecks = false;
    }
  } catch (e) { check('应用验收无异常', false, e.stack || e.message); }
  finally {
    if (child.exitCode === null) await new Promise(r => { child.once('exit', r); setTimeout(() => { child.kill(); r(); }, 7000); });
    await sleep(300);
    if (backup === null) { try { fs.unlinkSync(settingsPath); } catch (e) {} } else fs.writeFileSync(settingsPath, backup, 'utf8');
    if (historyBackup === null) { try { fs.unlinkSync(updater.HISTORY_FILE); } catch (e) {} } else fs.writeFileSync(updater.HISTORY_FILE, historyBackup, 'utf8');
    // 清理临时更新产物，避免污染后续验收
    try { fs.rmSync(updater.UPDATE_ROOT, { recursive: true, force: true }); } catch (e) {}
  }

  server.close();
  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
