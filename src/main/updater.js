'use strict';
/**
 * MPV-Q 更新模块：检测 / 下载 / 校验 / 解压 / 准备安装。
 * 适配免安装 zip 分发：下载后解压到暂存目录，由独立 helper 在退出后替换文件。
 * 所有网络请求都在主进程完成，渲染层只通过 IPC 拿到状态。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');

// 在 Electron 主进程里优先走 Chromium 网络栈（net.fetch）：
//  - 使用 Windows 系统信任的根证书（可正确处理公司/校园网/代理注入的证书链），
//    避免 Node https 报 self signed certificate in certificate chain；
//  - 自动跟随 Windows 系统代理 / PAC。
// 纯 Node 环境（单元测试脚本）下保持原 https.request 实现。
let electronNet = null;
try {
  const electron = require('electron');
  if (electron && typeof electron === 'object' && electron.net && typeof electron.net.fetch === 'function') {
    electronNet = electron.net;
  }
} catch (e) {}

const REPO = 'GreatDick/MPV-Q';
const DEFAULT_API_BASE = 'https://api.github.com';
// 不经过 api.github.com：直接走 GitHub Releases 的下载域名（国内常被墙的是页面/API，
// 而 release 下载链接通常仍可直连）。每个 Release 附带同名静态清单 update-manifest.json，
// /releases/latest/download/ 由 GitHub 重定向到最新正式版，无需访问 HTML 页面或 API。
const DEFAULT_MANIFEST_URL = `https://github.com/${REPO}/releases/latest/download/update-manifest.json`;
const UPDATE_ROOT = path.join(os.tmpdir(), 'mpvq-update');
const STATUS_FILE = path.join(UPDATE_ROOT, 'status.json');
const MAX_REDIRECTS = 5;

function parseVersion(v) {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a 比 b 新返回正数，相同 0，a 更旧返回负数；无法解析返回 0。 */
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function apiBase() {
  return process.env.MPVQ_UPDATE_API_BASE || DEFAULT_API_BASE;
}

/** 把重定向 Location（可能是相对地址）解析成绝对 http(s) 地址。 */
function resolveHttpUrl(location, baseUrl) {
  let next;
  try { next = new URL(String(location), baseUrl); } catch (e) { throw new Error('重定向地址无效'); }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new Error('仅支持 http/https 地址');
  return next.toString();
}

async function electronRequest(url, opts = {}) {
  let parsed;
  try { parsed = new URL(url); } catch (e) { throw new Error('无效的更新地址'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('无效的更新地址');
  const headers = Object.assign({ 'User-Agent': 'MPV-Q-Updater', 'Accept': 'application/vnd.github+json' }, opts.headers || {});
  let res;
  try {
    res = await electronNet.fetch(parsed.toString(), {
      method: opts.method || 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeout || 20000)
    });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (/abort|timeout/i.test(msg)) throw new Error('更新请求超时');
    throw new Error('更新请求失败：' + msg);
  }
  const code = res.status || 0;
  if (code < 200 || code >= 300) {
    try { res.body && res.body.cancel && res.body.cancel(); } catch (e) {}
    throw new Error(`更新请求失败 HTTP ${code}`);
  }
  return res;
}

function request(url, opts = {}, redirects = 0) {
  if (electronNet) return electronRequest(url, opts);
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { return reject(new Error('无效的更新地址')); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return reject(new Error('无效的更新地址'));
    const mod = parsed.protocol === 'https:' ? https : http;
    let req;
    try {
      req = mod.request(parsed, {
        method: opts.method || 'GET',
        headers: Object.assign({ 'User-Agent': 'MPV-Q-Updater', 'Accept': 'application/vnd.github+json' }, opts.headers || {})
      }, res => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) return reject(new Error('更新地址重定向次数过多'));
          let next;
          try { next = resolveHttpUrl(res.headers.location, parsed); } catch (e) { return reject(e); }
          return resolve(request(next, opts, redirects + 1));
        }
        if (code < 200 || code >= 300) {
          res.resume();
          return reject(new Error(`更新请求失败 HTTP ${code}`));
        }
        resolve(res);
      });
    } catch (e) { return reject(e); }
    req.setTimeout(opts.timeout || 20000, () => req.destroy(new Error('更新请求超时')));
    req.on('error', reject);
    req.end();
  });
}

async function readJson(res, limit = 2 * 1024 * 1024) {
  // Electron net.fetch 返回 Fetch Response（Web ReadableStream body）。
  if (res && typeof res.status === 'number' && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value ? value.byteLength : 0;
        if (bytes > limit) {
          try { await reader.cancel(); } catch (e) {}
          throw new Error('更新信息过大');
        }
        if (value) chunks.push(Buffer.from(value));
      }
    } catch (e) {
      if (e && e.message === '更新信息过大') throw e;
      const msg = e && e.message ? e.message : String(e);
      throw new Error(/abort|timeout/i.test(msg) ? '更新请求超时' : '更新信息读取失败：' + msg);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch (e) { throw new Error('更新信息格式错误'); }
  }
  return new Promise((resolve, reject) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', d => {
      text += d;
      if (text.length > limit) { reject(new Error('更新信息过大')); res.destroy(); }
    });
    res.on('end', () => {
      try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('更新信息格式错误')); }
    });
    res.on('error', reject);
  });
}

/** asset 名必须形如 MPV-Q-<版本>-win-x64.zip / win-x86.zip，防止被引导下载任意文件。 */
function assetNameFor(arch, version) {
  const suffix = arch === 'ia32' ? 'win-x86.zip' : 'win-x64.zip';
  return `MPV-Q-${version}-${suffix}`;
}

function manifestUrl() {
  return process.env.MPVQ_UPDATE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
}

/** 从 Release 静态清单检查更新：不访问 api.github.com / HTML 页面，仅使用 Releases 下载链路。 */
async function checkUpdateViaManifest(currentVersion, arch) {
  const mUrl = manifestUrl();
  const data = await readJson(await request(mUrl, { timeout: 12000 }), 512 * 1024);
  const parsed = parseVersion(data.version || data.tag || '');
  if (!parsed) throw new Error('更新清单版本格式错误');
  const version = parsed.join('.');
  const tag = String(data.tag || ('v' + version)).trim();
  const expectedAsset = assetNameFor(arch, version).toLowerCase();
  const archKey = arch === 'ia32' ? 'x86' : 'x64';
  const rawAsset = data.assets && typeof data.assets === 'object'
    ? (data.assets[archKey] || (Array.isArray(data.assets) ? data.assets.find(a => String(a && a.name || '').toLowerCase() === expectedAsset) : null))
    : null;
  let asset = null;
  if (rawAsset && String(rawAsset.name || '').toLowerCase() === expectedAsset) {
    const name = String(rawAsset.name);
    let assetUrl = '';
    try {
      const rawUrl = rawAsset.url || `../../download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
      assetUrl = new URL(String(rawUrl), mUrl).toString();
    } catch (e) { assetUrl = ''; }
    if (/^https?:\/\//i.test(assetUrl)) {
      const hex = String(rawAsset.sha256 || '').trim().toLowerCase();
      const digest = /^[0-9a-f]{64}$/.test(hex) ? `sha256:${hex}` : '';
      asset = { name, url: assetUrl, size: Number(rawAsset.size) || 0, digest };
    }
  }
  const newer = compareVersions(version, currentVersion) > 0;
  let htmlUrl = typeof data.htmlUrl === 'string' ? data.htmlUrl : '';
  if (!htmlUrl) {
    try { htmlUrl = new URL(`../../tag/${encodeURIComponent(tag)}`, mUrl).toString(); } catch (e) { htmlUrl = ''; }
  }
  return {
    version,
    newer,
    available: newer && !!asset,
    hasAsset: !!asset,
    notes: typeof data.notes === 'string' ? data.notes.slice(0, 4000) : (typeof data.body === 'string' ? data.body.slice(0, 4000) : ''),
    publishedAt: data.publishedAt || data.published_at || '',
    htmlUrl,
    asset
  };
}

async function checkUpdateViaApi(currentVersion, arch) {
  const url = `${apiBase()}/repos/${REPO}/releases/latest`;
  const data = await readJson(await request(url));
  const rawVersion = String(data.tag_name || data.name || '').trim();
  const parsed = parseVersion(rawVersion);
  if (!parsed) throw new Error('更新版本格式错误');
  // 统一用纯数字版本（去掉 v 前缀），UI 自己拼 v，helper 目录名也保持一致。
  const version = parsed.join('.');
  // 必须精确匹配当前 release 版本对应的资产名；否则仓库里误挂旧版本 zip 时，
  // 会把旧包当作新版本下载并反复提示更新。
  const expectedAsset = assetNameFor(arch, version).toLowerCase();
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const asset = assets.find(a => {
    const n = String(a.name || '');
    return n.toLowerCase() === expectedAsset && a.browser_download_url;
  });
  const newer = compareVersions(version, currentVersion) > 0;
  return {
    version,
    newer,
    available: newer && !!asset,
    hasAsset: !!asset,
    notes: typeof data.body === 'string' ? data.body.slice(0, 4000) : '',
    publishedAt: data.published_at || '',
    htmlUrl: data.html_url || '',
    // GitHub Releases 会为每个资产提供 sha256 digest（形如 "sha256:<hex>"），用于校验下载完整性。
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: Number(asset.size) || 0, digest: typeof asset.digest === 'string' ? asset.digest : '' } : null
  };
}

/**
 * 检查更新：优先用 Release 静态清单（只依赖 release 下载域名），失败再回退 GitHub API。
 * 设置 MPVQ_UPDATE_API_BASE 且未显式指定 MPVQ_UPDATE_MANIFEST_URL 时保持旧行为（测试/自建 API）。
 */
async function checkUpdate(currentVersion, arch) {
  let manifestErr = null;
  if (process.env.MPVQ_UPDATE_MANIFEST_URL || !process.env.MPVQ_UPDATE_API_BASE) {
    try { return await checkUpdateViaManifest(currentVersion, arch); }
    catch (e) { manifestErr = e; }
  }
  try { return await checkUpdateViaApi(currentVersion, arch); }
  catch (e) {
    if (manifestErr) throw new Error(`更新检查失败：${manifestErr.message}；备用 API：${e.message}`);
    throw e;
  }
}

/** 提取 GitHub 资产 digest 中的 sha256 十六进制值；没有或格式不符返回空串。 */
function parseSha256(digest) {
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(digest || '').trim());
  return m ? m[1].toLowerCase() : '';
}

function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (e) { return ''; }
}

function downloadFile(url, dest, expectedSize, onProgress) {
  return new Promise((resolve, reject) => {
    const tmp = dest + '.part';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(tmp);
    let received = 0;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      let finished = false;
      const cleanupAndReject = () => {
        try { fs.unlinkSync(tmp); } catch (e) {}
        if (finished) return;
        finished = true;
        reject(err);
      };
      try { out.destroy(); } catch (e) {}
      if (out.closed) cleanupAndReject();
      else {
        out.once('close', cleanupAndReject);
        setTimeout(cleanupAndReject, 250);
      }
    };
    const pumpElectron = async (targetUrl, redirects = 0) => {
      if (settled) return;
      const ctrl = new AbortController();
      let idleTimer = setTimeout(() => ctrl.abort(), 30000);
      const touch = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => ctrl.abort(), 30000);
      };
      const stopTimer = () => { try { clearTimeout(idleTimer); } catch (e) {} };
      try {
        const res = await electronNet.fetch(targetUrl.toString(), {
          headers: { 'User-Agent': 'MPV-Q-Updater' },
          redirect: 'follow',
          signal: ctrl.signal
        });
        touch();
        if (settled) { try { res.body && res.body.cancel && res.body.cancel(); } catch (e) {} stopTimer(); return; }
        const code = res.status || 0;
        if (code < 200 || code >= 300) {
          try { res.body && res.body.cancel && res.body.cancel(); } catch (e) {}
          stopTimer();
          return fail(new Error(`下载失败 HTTP ${code}`));
        }
        const total = Number(res.headers.get('content-length')) || expectedSize || 0;
        if (!res.body || typeof res.body.getReader !== 'function') { stopTimer(); return fail(new Error('下载响应为空')); }
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          touch();
          if (settled) { try { await reader.cancel(); } catch (e) {} stopTimer(); return; }
          if (done) break;
          const chunk = Buffer.from(value);
          received += chunk.length;
          if (onProgress) onProgress({ received, total, percent: total ? Math.min(100, Math.round(received / total * 100)) : 0 });
          // 逐块写入并等待 drain 回调，避免 150MB 更新包在内存里无限堆积。
          await new Promise(r => out.write(chunk, () => r()));
          if (settled) { stopTimer(); return; }
        }
        stopTimer();
        out.end();
      } catch (e) {
        stopTimer();
        if (settled) return;
        const msg = e && e.message ? e.message : String(e);
        fail(new Error(/abort|timeout/i.test(msg) ? '下载超时' : '下载失败：' + msg));
      }
    };
    const pump = (target, redirects = 0) => {
      if (settled) return;
      let targetUrl;
      try { targetUrl = new URL(target); } catch (e) { return fail(new Error('下载地址无效')); }
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') return fail(new Error('下载地址仅支持 http/https'));
      if (electronNet) { pumpElectron(targetUrl, redirects); return; }
      const mod = targetUrl.protocol === 'https:' ? https : http;
      let req;
      try {
        req = mod.get(targetUrl, { headers: { 'User-Agent': 'MPV-Q-Updater' } }, res => {
          if (settled) { res.resume(); return; }
          const code = res.statusCode || 0;
          if (code >= 300 && code < 400 && res.headers.location) {
            // 旧请求在 30s 后可能仍有超时/错误回调；不解除会让已重定向的新下载被旧请求的 error 误杀。
            try { req.setTimeout(0); } catch (e) {}
            req.removeListener('error', fail);
            res.resume();
            if (redirects >= MAX_REDIRECTS) return fail(new Error('下载地址重定向次数过多'));
            let next;
            try { next = resolveHttpUrl(res.headers.location, targetUrl); } catch (e) { return fail(e); }
            return pump(next, redirects + 1);
          }
          if (code < 200 || code >= 300) { res.resume(); return fail(new Error(`下载失败 HTTP ${code}`)); }
          const total = Number(res.headers['content-length']) || expectedSize || 0;
          res.on('data', chunk => {
            received += chunk.length;
            if (onProgress) onProgress({ received, total, percent: total ? Math.min(100, Math.round(received / total * 100)) : 0 });
          });
          res.on('error', fail);
          res.pipe(out);
        });
      } catch (e) { return fail(e); }
      req.setTimeout(30000, () => req.destroy(new Error('下载超时')));
      req.on('error', fail);
    };
    out.on('error', fail);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      if (expectedSize && received !== expectedSize) {
        try { fs.unlinkSync(tmp); } catch (e) {}
        return reject(new Error(`下载大小不符：期望 ${expectedSize}，实际 ${received}`));
      }
      try { fs.renameSync(tmp, dest); } catch (e) { return reject(e); }
      resolve(dest);
    });
    pump(url);
  });
}

function findEocd(buf) {
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 65557; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/** 读取 ZIP 中央目录，返回条目列表；同时用于完整性校验。 */
function listZip(zipPath) {
  const fd = fs.openSync(zipPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 22) throw new Error('更新包过小');
    // 中央目录可能较大，这里读取整包（release zip 约 150MB，Node 可承受）。
    const buf = Buffer.alloc(stat.size);
    fs.readSync(fd, buf, 0, stat.size, 0);
    const eocd = findEocd(buf);
    if (eocd < 0) throw new Error('更新包不是有效的 ZIP');
    const count = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    const entries = [];
    for (let i = 0; i < count; i++) {
      if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('更新包目录损坏');
      const method = buf.readUInt16LE(off + 10);
      const compSize = buf.readUInt32LE(off + 20);
      const uncompSize = buf.readUInt32LE(off + 24);
      const nameLen = buf.readUInt16LE(off + 28);
      const extraLen = buf.readUInt16LE(off + 30);
      const commentLen = buf.readUInt16LE(off + 32);
      const localOff = buf.readUInt32LE(off + 42);
      const nameBuf = buf.slice(off + 46, off + 46 + nameLen);
      const flags = buf.readUInt16LE(off + 8);
      const name = (flags & 0x800) ? nameBuf.toString('utf8') : nameBuf.toString('latin1');
      entries.push({ name, method, compSize, uncompSize, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return { buf, entries };
  } finally {
    fs.closeSync(fd);
  }
}

/** 暂存目录完整解压后的标记文件名；没有它的暂存目录视为半成品，绝不能被安装。 */
const READY_MARKER = '.mpvq-ready';

/**
 * 临时关闭 Electron 的 asar 支持再执行同步文件操作。
 * Electron 主进程的 fs 补丁会把 `resources/app.asar` 当成 asar 归档来“写”，
 * 直接 writeFileSync 会抛 `Invalid package <path>`；关闭后按普通二进制文件读写。
 * 包内所有模块与窗口都在启动时已加载，且回调为同步函数，不会影响应用自身的 asar 读取。
 */
function withNoAsar(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try { return fn(); } finally { process.noAsar = prev; }
}

/** 纯 Node 解压 ZIP（支持 store / deflate），带 zip-slip 防护。 */
function extractZip(zipPath, destDir, onProgress) {
  const { buf, entries } = listZip(zipPath);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  let done = 0;
  for (const e of entries) {
    const rel = e.name.replace(/\\/g, '/');
    if (rel.endsWith('/')) { done++; continue; }
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error('更新包包含非法路径');
    if (e.localOff + 30 > buf.length || buf.readUInt32LE(e.localOff) !== 0x04034b50) throw new Error('更新包内容损坏');
    const nameLen = buf.readUInt16LE(e.localOff + 26);
    const extraLen = buf.readUInt16LE(e.localOff + 28);
    const start = e.localOff + 30 + nameLen + extraLen;
    const raw = buf.slice(start, start + e.compSize);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`不支持的压缩方式 ${e.method}`);
    if (data.length !== e.uncompSize) throw new Error('更新包解压大小不符');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // 仅对写入动作关闭 asar 补丁（resources/app.asar 需要按普通二进制文件落盘）。
    withNoAsar(() => fs.writeFileSync(target, data));
    done++;
    if (onProgress) onProgress({ done, total: entries.length, percent: Math.round(done / entries.length * 100) });
  }
  return entries.map(e => e.name);
}

function stagingDir(version, arch) {
  return path.join(UPDATE_ROOT, `staging-${version}-${arch}`);
}

function isStagingReady(version, arch) {
  const dir = stagingDir(version, arch);
  // 必须同时存在主程序与“解压完成”标记，半成品（例如解压中途失败留下的目录）不能被安装。
  return fs.existsSync(path.join(dir, 'MPV-Q.exe')) && fs.existsSync(path.join(dir, READY_MARKER));
}

/** 下载 + 校验 + 解压到暂存目录；成功后返回暂存目录。 */
async function prepare(version, asset, arch, onProgress) {
  if (!asset || !asset.url) throw new Error('没有可用的更新包');
  fs.mkdirSync(UPDATE_ROOT, { recursive: true });
  const dir = stagingDir(version, arch);
  if (isStagingReady(version, arch)) return dir;
  const zipPath = path.join(UPDATE_ROOT, path.basename(asset.name || 'update.zip'));
  const expectedHash = parseSha256(asset.digest);
  const zipValid = () => {
    try {
      if (!fs.existsSync(zipPath)) return false;
      if (asset.size && fs.statSync(zipPath).size !== asset.size) return false;
      if (expectedHash && sha256File(zipPath) !== expectedHash) return false;
      return true;
    } catch (e) { return false; }
  };
  // 本地已有同名缓存时也要核对大小与 SHA-256：缓存损坏（半截文件、被其它版本覆盖）不能直接拿去解压。
  if (!zipValid()) {
    try { fs.rmSync(zipPath, { force: true }); } catch (e) {}
    await downloadFile(asset.url, zipPath, asset.size, p => onProgress && onProgress({ phase: 'download', ...p }));
    if (!zipValid()) {
      try { fs.rmSync(zipPath, { force: true }); } catch (e) {}
      const got = fs.existsSync(zipPath) ? sha256File(zipPath) : '';
      throw new Error(expectedHash
        ? `更新包校验失败（SHA-256 不匹配，期望 ${expectedHash.slice(0, 12)}…，实际 ${String(got).slice(0, 12) || '空'}…）`
        : '更新包校验失败（文件大小与发布信息不一致）');
    }
  }
  const entries = listZip(zipPath);
  if (!entries.entries.some(e => /(^|\/)MPV-Q\.exe$/i.test(e.name))) throw new Error('更新包缺少主程序');
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    extractZip(zipPath, dir, p => onProgress && onProgress({ phase: 'extract', ...p }));
    if (!fs.existsSync(path.join(dir, 'MPV-Q.exe'))) throw new Error('更新包解压后缺少主程序');
    fs.writeFileSync(path.join(dir, READY_MARKER), String(version || ''));
  } catch (e) {
    // 失败时清掉半成品暂存目录与可能损坏的缓存 zip，避免后续再拿它去安装或反复失败。
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) {}
    try { fs.rmSync(zipPath, { force: true }); } catch (e2) {}
    throw e;
  }
  return dir;
}

/** 清理临时更新目录里已经失效的旧暂存目录、半截下载与历史版本 zip，避免长期占用上百 MB。 */
function cleanupUpdateCache(keepStagingDir, keepZipName, rootDir = UPDATE_ROOT) {
  const keepDir = keepStagingDir ? path.resolve(keepStagingDir) : '';
  const keepZip = String(keepZipName || '').toLowerCase();
  try {
    for (const name of fs.readdirSync(rootDir)) {
      const full = path.resolve(path.join(rootDir, name));
      if (/^staging-/i.test(name)) {
        if (keepDir && full === keepDir) continue;
        try { fs.rmSync(full, { recursive: true, force: true }); } catch (e) {}
      } else if (/\.part$/i.test(name)) {
        try { fs.rmSync(full, { force: true }); } catch (e) {}
      } else if (/^MPV-Q-.*-win-(x64|x86)\.zip$/i.test(name)) {
        if (keepZip && name.toLowerCase() === keepZip) continue;
        try { fs.rmSync(full, { force: true }); } catch (e) {}
      }
    }
  } catch (e) { /* 清理失败不影响启动 */ }
}

function writeStatus(status) {
  fs.mkdirSync(UPDATE_ROOT, { recursive: true });
  fs.writeFileSync(STATUS_FILE, JSON.stringify(Object.assign({ time: Date.now() }, status), null, 2), 'utf8');
}
function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch (e) { return null; }
}
function clearStatus() { try { fs.unlinkSync(STATUS_FILE); } catch (e) {} }

// ---------- 持久化更新历史（写入配置目录，不受临时目录清理影响） ----------
// 由独立 helper 在替换完成后直接落盘，记录 from→to、结果与时间；最多保留 20 条。
const HISTORY_FILE = path.join(require('./config').DATA_DIR, 'update-history.json');
const HISTORY_LIMIT = 20;

function readHistory() {
  try {
    const data = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(data.records) ? data.records : [];
  } catch (e) { return []; }
}

/** 追加一条更新结果记录；to 为空时表示回滚/取消，仅保留最近的 HISTORY_LIMIT 条。 */
function appendHistory(record) {
  try {
    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    const records = readHistory();
    records.unshift(Object.assign({ time: Date.now() }, record));
    fs.writeFileSync(HISTORY_FILE, JSON.stringify({ records: records.slice(0, HISTORY_LIMIT) }, null, 2), 'utf8');
    return records.slice(0, HISTORY_LIMIT);
  } catch (e) { return []; }
}

module.exports = {
  parseVersion, compareVersions, apiBase, assetNameFor, checkUpdate, downloadFile,
  listZip, extractZip, stagingDir, isStagingReady, prepare, cleanupUpdateCache, writeStatus, readStatus, clearStatus,
  readHistory, appendHistory, parseSha256, sha256File, withNoAsar, READY_MARKER,
  UPDATE_ROOT, STATUS_FILE, HISTORY_FILE
};
