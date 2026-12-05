#!/usr/bin/env node
/**
 * 下载 mpv 官方 Windows 构建（x64 + i686）到 vendor/mpv/<arch>/
 * 使用官方 GitHub release 资源，保留 mpv 原生插件/脚本能力。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const VERSION = '0.42.0';
const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor', 'mpv');

const ASSETS = [
  {
    arch: 'x64',
    name: `mpv-v${VERSION}-x86_64-pc-windows-msvc.zip`,
    url: `https://github.com/mpv-player/mpv/releases/download/v${VERSION}/mpv-v${VERSION}-x86_64-pc-windows-msvc.zip`
  },
  {
    arch: 'ia32',
    name: `mpv-v${VERSION}-i686-w64-mingw32.zip`,
    url: `https://github.com/mpv-player/mpv/releases/download/v${VERSION}/mpv-v${VERSION}-i686-w64-mingw32.zip`
  }
];

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = (currentUrl, redirects = 0) => {
      if (redirects > 5) return reject(new Error('Too many redirects'));
      https.get(currentUrl, { headers: { 'User-Agent': 'mpc-q-builder' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return request(res.headers.location, redirects + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${currentUrl}`));
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let done = 0;
        let last = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', (chunk) => {
          done += chunk.length;
          const pct = total ? Math.floor((done / total) * 100) : 0;
          if (pct - last >= 10 || done === total) {
            last = pct;
            process.stdout.write(`\r  ${path.basename(dest)}: ${pct}%`);
          }
        });
        res.pipe(out);
        out.on('finish', () => { process.stdout.write('\n'); out.close(resolve); });
        out.on('error', reject);
      }).on('error', reject);
    };
    request(url);
  });
}

function unzip(zipPath, outDir) {
  // 用 Python 的 zipfile 完整解压：之前 tar/Expand-Archive 曾漏掉 ia32 的
  // libcurl.dll，导致 32 位 mpv 因缺 DLL 直接退出。
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync('python', ['-c',
    'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
    zipPath, outDir], { stdio: 'inherit' });
}

(async () => {
  fs.mkdirSync(VENDOR, { recursive: true });
  for (const asset of ASSETS) {
    const destDir = path.join(VENDOR, asset.arch);
    const exe = path.join(destDir, 'mpv.exe');
    if (fs.existsSync(exe)) {
      console.log(`[skip] ${asset.arch}: mpv.exe already exists`);
      continue;
    }
    fs.mkdirSync(destDir, { recursive: true });
    const zipPath = path.join(destDir, asset.name);
    console.log(`[download] ${asset.name}`);
    await download(asset.url, zipPath);
    console.log(`[extract] ${asset.name}`);
    unzip(zipPath, destDir);

    // 有些 zip 带一层顶层目录，把内容上提到 destDir。
    const entries = fs.readdirSync(destDir, { withFileTypes: true });
    const sub = entries.find(e => e.isDirectory() && /^mpv/i.test(e.name));
    if (sub && !fs.existsSync(exe)) {
      const inner = path.join(destDir, sub.name);
      for (const item of fs.readdirSync(inner)) {
        fs.renameSync(path.join(inner, item), path.join(destDir, item));
      }
      fs.rmdirSync(inner);
    }
    if (!fs.existsSync(exe)) {
      throw new Error(`mpv.exe not found after extracting ${asset.name}`);
    }
    console.log(`[ok] ${asset.arch}: ${exe}`);
  }
})().catch(e => { console.error(e); process.exit(1); });
