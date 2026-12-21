'use strict';
/**
 * OTA 替换 helper：由主进程在退出前以 Node 模式（ELECTRON_RUN_AS_NODE）拉起。
 * 注意：helper 必须运行在安装目录之外的临时运行时副本里（见 index.js prepareHelperRuntime），
 * 否则 Electron 运行时自身会锁定安装目录里的 icudtl.dat 等文件，导致替换时报 EBUSY。
 *
 * 等待主进程退出后，用暂存目录里的新文件覆盖安装目录，写回结果状态并重启播放器。
 * 每次覆盖前把被替换的旧文件移到备份目录，任一步失败就回滚，避免把安装搞坏；
 * 失败回滚后同样会重新拉起旧版本播放器，让用户看到失败提示。
 *
 * 用法：MPV-Q.exe --helper updater-helper.js <appDir> <stagingDir> <statusFile> <mainPid> <exeName> <historyFile>
 */
// Electron 的 fs 补丁会把 *.asar 当归档处理：只是 statSync/existsSync 一下 app.asar，
// 就会打开该文件并持续占用句柄，导致随后 rename 备份 resources/app.asar 时 EBUSY。
// helper 只做原始文件搬运，关闭 asar 支持（必须在任何 fs 调用之前设置）。
process.noAsar = true;
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const [appDir, stagingDir, statusFile, pidArg, exeName, historyFile] = process.argv.slice(2);
const mainPid = Number(pidArg) || 0;
const backupDir = path.join(stagingDir, '_backup');

function readStatus() {
  try { return JSON.parse(fs.readFileSync(statusFile, 'utf8')) || {}; } catch (e) { return {}; }
}
// 初始 status 由主进程写入，带 version/to 与 from；后续状态沿用这些字段，避免 banner 显示空版本号。
const initial = readStatus();
const updateVersion = initial.version || '';
const fromVersion = initial.from || '';

function writeStatus(status) {
  try {
    fs.mkdirSync(path.dirname(statusFile), { recursive: true });
    const merged = Object.assign({ version: updateVersion, from: fromVersion }, status, { time: Date.now() });
    fs.writeFileSync(statusFile, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) { /* 状态写失败不影响替换本身 */ }
  // 所有终态（成功/失败/取消）都同步到配置目录的持久化历史。
  if (status && status.phase === 'success') appendHistory({ result: 'success', files: status.files || 0 });
  else if (status && status.phase === 'failed') appendHistory({ result: 'failed', error: status.error || '' });
}

/** 把更新结果写进配置目录的持久化历史（与临时 status 分开，重启后仍可查）。 */
function appendHistory(record) {
  if (!historyFile) return;
  try {
    fs.mkdirSync(path.dirname(historyFile), { recursive: true });
    let records = [];
    try {
      const data = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      if (Array.isArray(data.records)) records = data.records;
    } catch (e) {}
    records.unshift(Object.assign({ time: Date.now(), from: fromVersion, to: updateVersion }, record));
    fs.writeFileSync(historyFile, JSON.stringify({ records: records.slice(0, 20) }, null, 2), 'utf8');
  } catch (e) { /* 历史写失败不影响替换本身 */ }
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}
function walk(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full);
    if (e.isDirectory()) out.push(...walk(full, base));
    else out.push(rel);
  }
  return out;
}

/** 递归删除空目录；用于清理旧版 asar 解包目录被清空后的残留目录树。 */
function pruneEmptyDirs(dir) {
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      pruneEmptyDirs(full);
      try { if (fs.readdirSync(full).length === 0) fs.rmdirSync(full); } catch (e) { /* 忽略 */ }
    }
  } catch (e) { /* 忽略 */ }
}

// Windows 上刚退出的进程、杀毒/索引扫描常会短暂占用文件（EBUSY/EPERM/EACCES），
// 之前一次失败就直接放弃并回滚，导致更新几乎必败。这里对可重试错误做退避重试。
const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'EAGAIN']);
async function retry(fn, attempts = 25, delay = 200) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try { return fn(); } catch (e) {
      lastErr = e;
      if (!RETRYABLE.has(e && e.code)) throw e;
      await sleep(delay);
    }
  }
  throw lastErr;
}

/** 移动文件：优先 rename，失败（跨盘/占用）时退化为复制 + 删除，均带重试。 */
async function move(src, dst) {
  await retry(() => fs.mkdirSync(path.dirname(dst), { recursive: true }));
  try {
    await retry(() => fs.renameSync(src, dst));
    return;
  } catch (e) { /* 退化为复制 + 删除 */ }
  await retry(() => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  });
  await retry(() => fs.unlinkSync(src));
}

/** 拉起播放器（带重试，避免杀毒软件短暂拦截新 exe 导致无法重启）。 */
async function launch(exe, cwd) {
  if (!fs.existsSync(exe)) return false;
  // 关键：helper 自身以 ELECTRON_RUN_AS_NODE=1 运行，若把该环境变量原样传给新进程，
  // 新启动的播放器会再次进入 Node 模式并立刻退出（表现为更新后没有自动重启）。
  const env = { ...process.env, MPVQ_UPDATE_LAUNCHED: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  for (let i = 0; i < 12; i++) {
    let failed = false;
    let exited = false;
    try {
      const child = spawn(exe, [], { cwd, detached: true, stdio: 'ignore', env });
      child.on('error', () => { failed = true; });
      child.once('exit', () => { exited = true; });
      child.unref();
    } catch (e) { failed = true; }
    await sleep(350);
    if (!failed && !exited) return true;
  }
  return false;
}

/** 测试钩子：设置 MPVQ_TEST_NO_LAUNCH=1 时跳过拉起播放器，仅验证替换/回滚逻辑。 */
async function relaunch(exe, cwd) {
  if (process.env.MPVQ_TEST_NO_LAUNCH === '1') return true;
  return launch(exe, cwd);
}

/** 退出后延迟删除 helper 自己的临时运行时目录（避免每次更新残留约 200MB 临时文件）。 */
function scheduleSelfCleanup() {
  try {
    const dir = __dirname;
    if (!/^helper-runtime-/i.test(path.basename(dir))) return;
    // 用 -EncodedCommand 传递脚本，避免路径中含空格/引号时 cmd 拼接出错。
    const script = `Start-Sleep -Milliseconds 2500; Remove-Item -LiteralPath '${dir.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      detached: true, stdio: 'ignore', windowsHide: true, env: process.env
    });
    child.on('error', () => {});
    child.unref();
  } catch (e) { /* 清理失败不影响更新结果，新版启动时还会再清理一次 */ }
}

async function main() {
  if (!appDir || !stagingDir || !statusFile) {
    writeStatus({ phase: 'failed', error: '参数不完整' });
    return;
  }
  // 等主进程（及其 mpv 子进程）真正退出，Windows 上 exe 被占用时无法覆盖。
  for (let i = 0; i < 200 && alive(mainPid); i++) await sleep(150);
  if (alive(mainPid)) {
    writeStatus({ phase: 'failed', error: '主进程未能退出，已取消更新' });
    return;
  }

  const exe = path.join(appDir, exeName || 'MPV-Q.exe');
  const files = walk(stagingDir, stagingDir).filter(f => !f.split(path.sep).includes('_backup') &&
    path.basename(f) !== '.mpvq-ready' &&
    !/^MPV-Q-\d+\.\d+\.\d+-win-(x64|x86)\.zip$/i.test(path.basename(f)));
  if (!files.includes(exeName || 'MPV-Q.exe')) {
    writeStatus({ phase: 'failed', error: '更新包不完整：缺少主程序' });
    await relaunch(exe, appDir);
    return;
  }
  const moved = [];
  let failure = null;
  try {
    // 1) 备份现有文件（只备份即将被覆盖的），被占用的文件重试几次
    for (const rel of files) {
      const target = path.join(appDir, rel);
      if (fs.existsSync(target)) {
        await move(target, path.join(backupDir, rel));
      }
      moved.push(rel);
    }
    // 2) 写入新文件
    for (const rel of files) {
      await move(path.join(stagingDir, rel), path.join(appDir, rel));
    }
    // 3) 确认关键文件确已就位
    if (!fs.existsSync(exe)) throw new Error('替换后缺少主程序');
    // 4) 清理旧版本遗留在 app.asar.unpacked 中、但新包已不再包含的文件
    //（例如 x64 新版移除的 koffi-win32-ia32 目录）。只清理 asar 解包目录，
    // 不碰用户可能放在安装目录里的其它自定义文件；清理失败不影响更新本身。
    const unpackedRoot = path.join(appDir, 'resources', 'app.asar.unpacked');
    const unpackedPrefix = unpackedRoot + path.sep;
    if (fs.existsSync(unpackedRoot)) {
      const fileSet = new Set(files.map(rel => path.resolve(appDir, rel)));
      let existing = [];
      try { existing = walk(appDir, appDir); } catch (e) { existing = []; }
      for (const rel of existing) {
        const full = path.resolve(appDir, rel);
        if (!full.startsWith(unpackedPrefix) || fileSet.has(full)) continue;
        try { await move(full, path.join(backupDir, 'stale', rel)); } catch (e) { /* 单个旧文件清理失败不影响更新 */ }
      }
      pruneEmptyDirs(unpackedRoot);
    }
    try { await retry(() => fs.rmSync(backupDir, { recursive: true, force: true }), 5, 200); } catch (e) {}
  } catch (e) {
    failure = e;
    // 回滚：把已备份的文件移回，并清掉已写入的新文件（同样带重试，失败也继续处理其余文件）
    for (const rel of moved) {
      const target = path.join(appDir, rel);
      const bak = path.join(backupDir, rel);
      try {
        if (fs.existsSync(bak)) {
          if (fs.existsSync(target)) {
            try { await retry(() => fs.unlinkSync(target), 8, 200); } catch (_) {}
          }
          await move(bak, target);
        } else if (fs.existsSync(target)) {
          try { await retry(() => fs.unlinkSync(target), 8, 200); } catch (_) {}
        }
      } catch (_) { /* 单个文件回滚失败不阻断其余文件 */ }
    }
    const msg = '替换文件失败：' + (e && e.message ? e.message : String(e));
    writeStatus({ phase: 'failed', error: msg });
  }
  if (!failure) {
    writeStatus({ phase: 'success', files: files.length });
    // 从旧品牌（MPC-Q / Aurora Player）手动覆盖升级时，安装目录里可能残留旧主程序；
    // 删除它们，避免旧快捷方式仍启动旧版本。失败不影响更新结果。
    const currentExeName = String(exeName || 'MPV-Q.exe').toLowerCase();
    for (const legacyName of ['MPC-Q.exe', 'Aurora Player.exe', 'aurora-player.exe']) {
      if (legacyName.toLowerCase() === currentExeName) continue;
      const legacyExe = path.join(appDir, legacyName);
      try {
        if (fs.existsSync(legacyExe)) await retry(() => fs.unlinkSync(legacyExe), 6, 200);
      } catch (e) { /* 旧主程序清理失败不影响新版本启动 */ }
    }
  }
  // 无论成功还是失败回滚，都重新拉起播放器：成功进入新版本，失败回到旧版本并显示错误提示。
  await relaunch(exe, appDir);
}

async function failSafe(e) {
  writeStatus({ phase: 'failed', error: String(e && e.stack ? e.stack : e) });
  // 即使替换流程在预期分支之外抛错（例如暂存目录被删导致 walk 失败），也必须把旧版本重新拉起来。
  if (appDir) {
    try { await relaunch(path.join(appDir, exeName || 'MPV-Q.exe'), appDir); } catch (_) { /* ignore */ }
  }
}

main().catch(failSafe).finally(scheduleSelfCleanup);