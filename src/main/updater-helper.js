'use strict';
/**
 * OTA 替换 helper：由主进程在退出前以 Node 模式（ELECTRON_RUN_AS_NODE）拉起。
 * 等待主进程退出后，用暂存目录里的新文件覆盖安装目录，写回结果状态并重启播放器。
 * 每次覆盖前把被替换的旧文件移到备份目录，任一步失败就回滚，避免把安装搞坏。
 *
 * 用法：electron.exe --helper updater-helper.js <appDir> <stagingDir> <statusFile> <mainPid> <exeName> <historyFile>
 */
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
function move(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.renameSync(src, dst); }
  catch (e) {
    // 跨盘或目标占用时退化为复制 + 删除
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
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

  const files = walk(stagingDir, stagingDir).filter(f => !f.split(path.sep).includes('_backup') &&
    !/(^|\/)MPC-Q-\d+\.\d+\.\d+-win-(x64|x86)\.zip$/i.test(f));
  const moved = [];
  try {
    // 备份现有文件（只备份即将被覆盖的）
    for (const rel of files) {
      const target = path.join(appDir, rel);
      if (fs.existsSync(target)) {
        const bak = path.join(backupDir, rel);
        fs.mkdirSync(path.dirname(bak), { recursive: true });
        fs.renameSync(target, bak);
      }
      moved.push(rel);
    }
    // 写入新文件
    for (const rel of files) move(path.join(stagingDir, rel), path.join(appDir, rel));
    // 清理备份
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) {}
    writeStatus({ phase: 'success', files: files.length });
  } catch (e) {
    // 回滚：把已备份的文件移回，并清掉已写入的新文件
    for (const rel of moved) {
      const target = path.join(appDir, rel);
      const bak = path.join(backupDir, rel);
      try {
        if (fs.existsSync(bak)) {
          if (fs.existsSync(target)) fs.unlinkSync(target);
          fs.renameSync(bak, target);
        } else if (fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      } catch (_) {}
    }
    writeStatus({ phase: 'failed', error: '替换文件失败：' + (e && e.message ? e.message : String(e)) });
    return;
  }

  // 重启播放器
  const exe = path.join(appDir, exeName || 'MPC-Q.exe');
  if (fs.existsSync(exe)) {
    try {
      const child = spawn(exe, [], { cwd: appDir, detached: true, stdio: 'ignore', env: { ...process.env, MPCQ_UPDATE_LAUNCHED: '1' } });
      child.unref();
    } catch (e) { /* 重启失败由用户手动打开 */ }
  }
}

main().catch(e => writeStatus({ phase: 'failed', error: String(e && e.stack ? e.stack : e) }));
