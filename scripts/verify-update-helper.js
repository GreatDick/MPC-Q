#!/usr/bin/env node
/**
 * 验收更新替换 helper（纯 Node，不启动 Electron、不覆盖真实安装）：
 *  - 替换成功后清理旧版本遗留在 resources/app.asar.unpacked 中、新包已不包含的文件
 *    （如 x64 新版移除的 koffi-win32-ia32），并删除被清空的旧目录；
 *  - 用户放在安装目录根部的自定义文件不被误删；
 *  - 替换中途失败时回滚旧文件，并记录失败状态/历史；
 *  - 临时更新目录清理只保留当前有效暂存与对应 zip。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const HELPER = path.join(ROOT, 'src', 'main', 'updater-helper.js');
const updater = require(path.join(ROOT, 'src', 'main', 'updater.js'));

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' -> ' + detail : ''}`);
}
function mkTmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function read(file) { try { return fs.readFileSync(file, 'utf8'); } catch (e) { return null; } }
function runHelper(appDir, stagingDir, statusFile, historyFile) {
  const r = spawnSync(process.execPath, [HELPER, appDir, stagingDir, statusFile, '0', 'MPV-Q.exe', historyFile], {
    env: { ...process.env, MPVQ_TEST_NO_LAUNCH: '1' },
    encoding: 'utf8',
    timeout: 30000
  });
  return r;
}

const base = mkTmp('mpvq-helper-test-');
try {
  // ---------- 1. 成功替换 + 清理 asar.unpacked 遗留文件 ----------
  const appDir = path.join(base, 'app-success');
  const stagingDir = path.join(base, 'staging-success');
  const statusFile = path.join(base, 'status-success.json');
  const historyFile = path.join(base, 'history-success.json');
  write(path.join(appDir, 'MPV-Q.exe'), 'OLD-EXE');
  write(path.join(appDir, 'resources/app.asar'), 'OLD-ASAR');
  write(path.join(appDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-ia32/win32_ia32/koffi.node'), 'OLD-X86-KOFFI');
  write(path.join(appDir, 'resources/app.asar.unpacked/old-only.dll'), 'OLD-DLL');
  write(path.join(appDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'), 'OLD-X64-KOFFI');
  write(path.join(appDir, 'user-notes.txt'), 'KEEP-ME');
  write(path.join(stagingDir, 'MPV-Q.exe'), 'NEW-EXE');
  write(path.join(stagingDir, 'resources/app.asar'), 'NEW-ASAR');
  write(path.join(stagingDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'), 'NEW-X64-KOFFI');
  write(path.join(stagingDir, updater.READY_MARKER), '1.99.0');
  write(statusFile, JSON.stringify({ phase: 'staged', version: '1.99.0', from: '1.98.0', staging: stagingDir }));

  const r1 = runHelper(appDir, stagingDir, statusFile, historyFile);
  check('成功场景 helper 退出码为 0', r1.status === 0, r1.stderr || r1.status);
  check('主程序与 asar 已替换为新版', read(path.join(appDir, 'MPV-Q.exe')) === 'NEW-EXE' && read(path.join(appDir, 'resources/app.asar')) === 'NEW-ASAR');
  check('新版 x64 koffi 已就位', read(path.join(appDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node')) === 'NEW-X64-KOFFI');
  check('旧版 ia32 koffi 遗留文件已清理', !fs.existsSync(path.join(appDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-ia32/win32_ia32/koffi.node')));
  check('被清空的旧目录树已删除', !fs.existsSync(path.join(appDir, 'resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-ia32')));
  check('asar.unpacked 中其它旧文件已清理', !fs.existsSync(path.join(appDir, 'resources/app.asar.unpacked/old-only.dll')));
  check('安装目录根部用户自定义文件未误删', read(path.join(appDir, 'user-notes.txt')) === 'KEEP-ME');
  check('备份目录已清理', !fs.existsSync(path.join(stagingDir, '_backup')));
  const st1 = JSON.parse(read(statusFile) || '{}');
  check('成功状态保留 from/version', st1.phase === 'success' && st1.version === '1.99.0' && st1.from === '1.98.0', JSON.stringify(st1));
  const h1 = JSON.parse(read(historyFile) || '{}');
  check('更新历史记录成功与版本号', Array.isArray(h1.records) && h1.records[0] && h1.records[0].result === 'success' && h1.records[0].from === '1.98.0' && h1.records[0].to === '1.99.0');

  // ---------- 2. 替换失败回滚 ----------
  const appDir2 = path.join(base, 'app-rollback');
  const stagingDir2 = path.join(base, 'staging-rollback');
  const statusFile2 = path.join(base, 'status-rollback.json');
  const historyFile2 = path.join(base, 'history-rollback.json');
  write(path.join(appDir2, 'MPV-Q.exe'), 'OLD-EXE-2');
  // resources 是普通文件，导致移动 resources/app.asar 时父目录创建失败
  write(path.join(appDir2, 'resources'), 'BLOCKER-FILE');
  write(path.join(stagingDir2, 'MPV-Q.exe'), 'NEW-EXE-2');
  write(path.join(stagingDir2, 'resources/app.asar'), 'NEW-ASAR-2');
  write(path.join(stagingDir2, updater.READY_MARKER), '1.99.1');
  write(statusFile2, JSON.stringify({ phase: 'staged', version: '1.99.1', from: '1.98.0', staging: stagingDir2 }));

  const r2 = runHelper(appDir2, stagingDir2, statusFile2, historyFile2);
  check('失败场景 helper 正常退出（不崩溃）', r2.status === 0, r2.stderr || r2.status);
  check('失败后旧主程序已回滚', read(path.join(appDir2, 'MPV-Q.exe')) === 'OLD-EXE-2');
  check('失败后未残留新 asar', !fs.existsSync(path.join(appDir2, 'resources/app.asar')));
  const st2 = JSON.parse(read(statusFile2) || '{}');
  check('失败状态保留原因与版本号', st2.phase === 'failed' && /替换文件失败/.test(st2.error || '') && st2.version === '1.99.1', JSON.stringify(st2));
  const h2 = JSON.parse(read(historyFile2) || '{}');
  check('更新历史记录失败', Array.isArray(h2.records) && h2.records[0] && h2.records[0].result === 'failed' && h2.records[0].to === '1.99.1');

  // ---------- 3. 更新缓存清理 ----------
  const cacheRoot = path.join(base, 'cache');
  const keepDir = path.join(cacheRoot, 'staging-1.99.0-x64');
  const oldDir = path.join(cacheRoot, 'staging-1.98.0-x64');
  write(path.join(keepDir, 'MPV-Q.exe'), 'NEW');
  write(path.join(oldDir, 'MPV-Q.exe'), 'OLD');
  write(path.join(cacheRoot, 'MPV-Q-1.99.0-win-x64.zip'), 'KEEP-ZIP');
  write(path.join(cacheRoot, 'MPV-Q-1.98.0-win-x64.zip'), 'OLD-ZIP');
  write(path.join(cacheRoot, 'MPV-Q-1.99.0-win-x64.zip.part'), 'PART');
  write(path.join(cacheRoot, 'helper-runtime-keep'), 'OTHER');
  updater.cleanupUpdateCache(keepDir, 'MPV-Q-1.99.0-win-x64.zip', cacheRoot);
  check('保留当前暂存目录', fs.existsSync(keepDir));
  check('清理旧暂存目录', !fs.existsSync(oldDir));
  check('保留当前版本 zip', fs.existsSync(path.join(cacheRoot, 'MPV-Q-1.99.0-win-x64.zip')));
  check('清理旧版本 zip 与 .part', !fs.existsSync(path.join(cacheRoot, 'MPV-Q-1.98.0-win-x64.zip')) && !fs.existsSync(path.join(cacheRoot, 'MPV-Q-1.99.0-win-x64.zip.part')));
  check('不误删 helper-runtime 等其它目录', fs.existsSync(path.join(cacheRoot, 'helper-runtime-keep')));
} finally {
  try { fs.rmSync(base, { recursive: true, force: true }); } catch (e) {}
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);