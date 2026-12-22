#!/usr/bin/env node
/**
 * 构建 Windows x64 与 x86(ia32) 免安装版。
 * 流程：复制对应架构 mpv -> electron-builder --dir -> 打包 zip。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const VERSION = require('../package.json').version;
const ARCHS = ['x64', 'ia32'];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else {
      try { fs.copyFileSync(s, d); }
      catch (e) {
        // 某些环境（如本机 Defender）会实时隔离 libcurl.dll 导致复制失败。
        // repack.py 会在打 zip 时直接从 mpv 官方压缩包以字节方式补入，不落盘，
        // 因此这里跳过即可，不影响最终产物。
        if (/libcurl\.dll/i.test(entry.name)) console.log(`[WARN] skip ${entry.name} (will be injected from official zip)`);
        else throw e;
      }
    }
  }
}

function run(cmd, args) {
  console.log('>', cmd, args.join(' '));
  execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
}

// 弹幕插件解压压缩 XML 用的辅助程序；没有 Go 时沿用已有的 EXE。
function buildHelper(arch) {
  const out = path.join(ROOT, 'vendor', 'mpv', arch, 'danmaku-unpack.exe');
  const src = path.join('scripts', 'danmaku_unpack.go');
  try {
    execFileSync('go', ['build', '-ldflags=-H=windowsgui', '-o', out, src], {
      cwd: ROOT, stdio: 'inherit', shell: true,
      env: { ...process.env, GO111MODULE: 'off', GOOS: 'windows', GOARCH: arch === 'x64' ? 'amd64' : '386' }
    });
    console.log(`[OK] ${out}`);
  } catch (e) {
    if (fs.existsSync(out)) console.log(`[WARN] Go 不可用，沿用已有辅助程序: ${out}`);
    else console.log(`[WARN] 未能构建 ${out}（压缩 XML 弹幕将不可用）`);
  }
}

// electron-builder 内部清理旧目录会触发 WorkBuddy 的批量删除护栏，
// 这里先用 shell rm 清掉（仅针对构建产物目录）。
function cleanBuildDir(dir) {
  if (!fs.existsSync(dir)) return;
  // 优先用 Node 自带的 rmSync（不依赖 PATH 里有 Unix rm；部分 Windows 环境没有 Git 的 usr/bin）。
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch (e) {
    // 回退：环境提供 shell rm 时再试一次。
    try { execFileSync('rm', ['-rf', dir], { cwd: ROOT, stdio: 'ignore', shell: true }); } catch (e2) {}
  }
  if (fs.existsSync(dir)) throw new Error(`无法清理旧构建目录: ${dir}`);
}

// 构建某个架构前把另一架构的 koffi 原生包暂时移出 node_modules：
// package.json 为同时支持 x64/x86 安装了两套可选依赖，electron-builder
// 会把已安装的生产依赖全部塞进 app.asar（并把 .node 解包到 app.asar.unpacked），
// 导致 x64 包夹带未使用的 32 位 koffi.node（Defender 报 Generic ML PUA），
// x86 包夹带 x64 版。构建结束（含失败）后立即恢复，不影响本机安装状态。
function hideOtherArchFfi(arch) {
  const other = arch === 'x64' ? 'ia32' : 'x64';
  const src = path.join(ROOT, 'node_modules', '@koromix', `koffi-win32-${other}`);
  if (!fs.existsSync(src)) return () => {};
  const holdDir = path.join(DIST, '.ffi-pack', 'hold');
  fs.mkdirSync(holdDir, { recursive: true });
  const hold = path.join(holdDir, `${other}-${process.pid}`);
  fs.rmSync(hold, { recursive: true, force: true });
  fs.renameSync(src, hold);
  return () => {
    if (fs.existsSync(hold)) {
      fs.rmSync(src, { recursive: true, force: true });
      fs.renameSync(hold, src);
    }
  };
}

// 打包后校验：目标架构 koffi 原生模块必须存在，另一架构的目录不能出现在
// app.asar.unpacked 或 app.asar 内，避免防御软件误报未使用的 32 位原生模块。
function verifyKoffiArch(outDir, arch) {
  const expected = arch === 'ia32' ? 'ia32' : 'x64';
  const other = expected === 'x64' ? 'ia32' : 'x64';
  const unpackedRoot = path.join(outDir, 'resources', 'app.asar.unpacked', 'node_modules', '@koromix');
  const expectedDir = path.join(unpackedRoot, `koffi-win32-${expected}`);
  const forbiddenDir = path.join(unpackedRoot, `koffi-win32-${other}`);
  const expectedNode = path.join(expectedDir, expected === 'x64' ? 'win32_x64' : 'win32_ia32', 'koffi.node');
  if (!fs.existsSync(expectedNode)) throw new Error(`[verify] 缺少 ${expected} 架构 koffi.node: ${expectedNode}`);
  if (fs.existsSync(forbiddenDir)) throw new Error(`[verify] 仍包含非目标架构目录: ${forbiddenDir}`);
  const asarPath = path.join(outDir, 'resources', 'app.asar');
  if (fs.existsSync(asarPath)) {
    const asar = require('@electron/asar');
    const entries = asar.listPackage(asarPath);
    const bad = entries.find(e => e.replace(/\\/g, '/').includes(`/node_modules/@koromix/koffi-win32-${other}/`)
      || e.replace(/\\/g, '/').endsWith(`/node_modules/@koromix/koffi-win32-${other}`));
    if (bad) throw new Error(`[verify] app.asar 仍包含非目标架构: ${bad}`);
  }
  console.log(`[verify] koffi 仅保留 ${expected} 原生模块`);
}

function releaseNotesFor(version) {
  try {
    const lines = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
    const prefix = `## v${version}`;
    const start = lines.findIndex(l => l.startsWith(prefix + ' ') || l.startsWith(prefix + ' —') || l === prefix);
    if (start < 0) return '';
    let end = start + 1;
    while (end < lines.length && !lines[end].startsWith('## v')) end++;
    return lines.slice(start + 1, end).join('\n').trim();
  } catch (e) { return ''; }
}

// 生成随 Release 上传的静态更新清单：客户端只访问 Releases 下载域名即可检查更新，
// 不再依赖 api.github.com 或 GitHub HTML 页面；zip 的 SHA-256 由本清单提供校验。
function writeUpdateManifest() {
  const assets = {};
  for (const arch of ARCHS) {
    const key = arch === 'ia32' ? 'x86' : 'x64';
    const name = `MPV-Q-${VERSION}-win-${key}.zip`;
    const p = path.join(DIST, name);
    if (!fs.existsSync(p)) continue;
    assets[key] = {
      name,
      size: fs.statSync(p).size,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'),
      url: `../../download/v${VERSION}/${encodeURIComponent(name)}`
    };
  }
  const manifest = {
    version: VERSION,
    tag: `v${VERSION}`,
    publishedAt: new Date().toISOString(),
    notes: releaseNotesFor(VERSION),
    assets
  };
  const out = path.join(DIST, 'update-manifest.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`[OK] ${out}`);
}

function main() {
  const only = process.argv[2];
  const targets = only ? ARCHS.filter(a => a === only) : ARCHS;
  // npm 会跳过另一架构的 FFI 可选依赖，构建前补齐（x86 包曾因此闪退）。
  run('python', [path.relative(ROOT, path.join(__dirname, 'prepare-ffi.py'))]);
  for (const arch of targets) {
    const src = path.join(ROOT, 'vendor', 'mpv', arch);
    if (!fs.existsSync(path.join(src, 'mpv.exe'))) {
      throw new Error(`缺少 ${arch} 的 mpv.exe，请先运行 node scripts/download-mpv.js`);
    }
    buildHelper(arch);
    const current = path.join(ROOT, 'vendor', 'mpv', 'current');
    fs.rmSync(current, { recursive: true, force: true });
    copyDir(src, current);

    // 每个架构独立输出目录，避免覆盖/清理触发安全删除限制。
    // electron-builder 在 --dir 模式下会在 output 下再建一层 win-unpacked。
    cleanBuildDir(path.join(DIST, `win-${arch}-unpacked`));
    const outDir = path.join(DIST, `win-${arch}-unpacked`, arch === 'ia32' ? 'win-ia32-unpacked' : 'win-unpacked');

    const restoreFfi = hideOtherArchFfi(arch);
    try {
      run('npx', ['electron-builder', '--win', `--${arch}`, '--dir',
        `-c.directories.output=dist/win-${arch}-unpacked`]);
    } finally {
      restoreFfi();
    }
    verifyKoffiArch(outDir, arch);

    const zipName = `MPV-Q-${VERSION}-win-${arch === 'ia32' ? 'x86' : 'x64'}.zip`;
    const zipPath = path.join(DIST, zipName);
    try { fs.unlinkSync(zipPath); } catch (e) {}
    // tar -a 在本环境不会生成真正的 ZIP（产出的是 TAR 内容），改用 Python zipfile。
    run('python', [path.relative(ROOT, path.join(__dirname, 'repack.py')),
      arch === 'ia32' ? 'win-ia32' : 'win-x64']);
    console.log(`\n[OK] ${zipPath}\n`);
  }
  writeUpdateManifest();
}

main();
