'use strict';
/**
 * 网络存储（NAS）模块：SMB / WebDAV 的保存管理、目录浏览与播放地址解析。
 *
 * - 配置保存在 %APPDATA%\MPV-Q\nas-connections.json，密码使用 Electron safeStorage（Windows DPAPI）加密。
 * - SMB 走 Windows 原生 UNC 路径（\\host\share\...），需要凭据时通过 `net use` 建立会话（密码经 stdin 传入，不出现在命令行）。
 * - WebDAV 在主进程完成 PROPFIND 目录浏览；播放时通过本机 127.0.0.1 随机端口、带随机令牌的 HTTP 反向代理流式转发，
 *   由代理附加 Authorization 并透传 Range/206，mpv 只接触无凭据的本地临时地址，最近播放与标题里不会泄漏密码。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { safeStorage } = require('electron');
const config = require('./config');

const STORE_FILE = path.join(config.DATA_DIR, 'nas-connections.json');

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|mpg|mpeg|3gp|ts|m2ts|vob|rmvb|rm|mts|m2v|f4v|ogv|divx|asf)$/i;
const AUDIO_EXT_RE = /\.(mp3|flac|wav|aac|ogg|m4a|wma|ape|opus|alac|aiff?|mid|midi|mka)$/i;
const TLS_CERT_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED'
]);

const PROXY_TOKEN = crypto.randomBytes(16).toString('hex');
let proxyServer = null;
let proxyPort = 0;
let proxyStarting = null;
const smbSessions = new Set(); // 已通过 net use 建立会话的 shareKey（按 share|user|password 记忆）

// ---------- 通用工具 ----------
function mediaType(name) {
  const s = String(name || '');
  if (VIDEO_EXT_RE.test(s)) return 'video';
  if (AUDIO_EXT_RE.test(s)) return 'audio';
  return '';
}

function errText(e) {
  return e && e.message ? e.message : String(e);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** 统一校验并归一化相对路径（段之间统一用 '/'，拒绝 .. 与空段）。 */
function normalizeRelPath(rel) {
  const raw = String(rel === undefined || rel === null ? '' : rel).replace(/\\/g, '/');
  const parts = raw.split('/').filter(s => s !== '' && s !== '.');
  if (parts.some(s => s === '..' || s.includes('\0'))) throw new Error('路径无效');
  return parts.join('/');
}

function splitRel(rel) {
  const norm = normalizeRelPath(rel);
  return norm ? norm.split('/') : [];
}

function decodePathname(p) {
  return String(p || '').split('/').map(seg => {
    try { return decodeURIComponent(seg); } catch (e) { return seg; }
  }).join('/');
}

function compareEntries(a, b) {
  if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
  try { return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }); }
  catch (e) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; }
}

// ---------- 密码加密与存储 ----------
function encryptSecret(plain) {
  if (!plain) return '';
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return 'e:' + safeStorage.encryptString(plain).toString('base64');
    }
  } catch (e) { /* 回退到可逆编码 */ }
  return 'p:' + Buffer.from(String(plain), 'utf8').toString('base64');
}

function decryptSecret(stored) {
  const v = String(stored || '');
  if (!v) return '';
  try {
    if (v.startsWith('e:')) {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(v.slice(2), 'base64'));
      }
      return '';
    }
    if (v.startsWith('p:')) return Buffer.from(v.slice(2), 'base64').toString('utf8');
  } catch (e) { return ''; }
  return v; // 兼容潜在的历史明文
}

function loadRaw() {
  try {
    if (!fs.existsSync(STORE_FILE)) return [];
    const data = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.connections) ? data.connections : []);
    return list.filter(c => c && typeof c === 'object' && c.id && (c.protocol === 'smb' || c.protocol === 'webdav'));
  } catch (e) {
    return [];
  }
}

function saveRaw(list) {
  try {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    const tmp = STORE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, connections: list }, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_FILE);
  } catch (e) {
    throw new Error('保存网络存储配置失败：' + errText(e));
  }
}

function sanitizeStored(c) {
  const out = {
    id: c.id,
    name: c.name || '',
    protocol: c.protocol,
    username: c.username || '',
    hasPassword: !!c.password,
    allowSelfSigned: !!c.allowSelfSigned,
    updatedAt: c.updatedAt || 0
  };
  if (c.protocol === 'webdav') out.url = c.url || '';
  else { out.host = c.host || ''; out.share = c.share || ''; out.basePath = c.basePath || ''; }
  return out;
}

function toRuntime(raw) {
  return {
    id: raw.id,
    name: raw.name || '',
    protocol: raw.protocol,
    username: raw.username || '',
    password: decryptSecret(raw.password),
    allowSelfSigned: !!raw.allowSelfSigned,
    url: raw.url || '',
    host: raw.host || '',
    share: raw.share || '',
    basePath: raw.basePath || '',
    updatedAt: raw.updatedAt || 0
  };
}

function listConnections() {
  return loadRaw().map(sanitizeStored);
}

function getRuntimeConnection(id) {
  const raw = loadRaw().find(c => c.id === id);
  return raw ? toRuntime(raw) : null;
}

// ---------- 输入校验与归一化 ----------
function normalizeWebdavUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('请填写 WebDAV 服务器地址');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try { u = new URL(s); } catch (e) { throw new Error('WebDAV 地址格式不正确'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('WebDAV 地址只支持 http:// 或 https://');
  const cred = {
    username: u.username ? decodeURIComponent(u.username) : '',
    password: u.password ? decodeURIComponent(u.password) : ''
  };
  u.username = '';
  u.password = '';
  u.hash = '';
  u.search = '';
  let url = u.toString();
  url = url.replace(/\/+$/, '');
  if (!url) throw new Error('WebDAV 地址格式不正确');
  return { url, cred };
}

function parseSmbHint(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^smb:\/\//i, '').replace(/^\\+/, '').replace(/\//g, '\\');
  const parts = s.split('\\').map(p => p.trim()).filter(Boolean);
  const host = parts[0] || '';
  const share = parts[1] || '';
  const base = parts.slice(2).join('/');
  if (!host || /\s/.test(host) || /[\\/:*?"<>|]/.test(host)) {
    throw new Error('SMB 服务器只填写主机名或 IP（例如 192.168.1.10 或 nas.local）');
  }
  return { host, share, base };
}

function mergeInput(input, existing) {
  if (!input || typeof input !== 'object') throw new Error('参数无效');
  const protocol = input.protocol === 'webdav' ? 'webdav' : 'smb';
  const out = {
    id: existing ? existing.id : (typeof input.id === 'string' && input.id ? input.id : crypto.randomUUID()),
    protocol,
    name: String(input.name || '').trim().slice(0, 60),
    username: String(input.username || '').trim().slice(0, 120),
    allowSelfSigned: !!input.allowSelfSigned,
    updatedAt: Date.now()
  };
  if (protocol === 'webdav') {
    const { url, cred } = normalizeWebdavUrl(input.url);
    out.url = url;
    if (!out.username && cred.username) out.username = cred.username;
    if ((typeof input.password !== 'string' || input.password === '') && cred.password) {
      input = { ...input, password: cred.password };
    }
    if (!out.name) {
      try { const u = new URL(url); out.name = u.host + (u.pathname && u.pathname !== '/' ? u.pathname : ''); }
      catch (e) { out.name = url; }
    }
  } else {
    const hint = parseSmbHint(input.host);
    const host = hint.host;
    const share = String(input.share || hint.share || '').trim().replace(/^[\\/]+|[\\/]+$/g, '');
    if (!share || /[\\/]/.test(share)) throw new Error('请填写 SMB 共享名（例如 video、homes，不含斜杠）');
    const baseRaw = String(input.basePath || hint.base || '').trim().replace(/\\/g, '/');
    const basePath = normalizeRelPath(baseRaw);
    out.host = host;
    out.share = share;
    out.basePath = basePath;
    if (!out.name) out.name = `${host}/${share}`;
  }
  // 密码：clearPassword 清空；填写了新密码则替换；留空则沿用旧密码（编辑时）
  let pw;
  if (input.clearPassword) pw = '';
  else if (typeof input.password === 'string' && input.password !== '') pw = input.password;
  else pw = existing ? existing.password : '';
  out.password = String(pw || '');
  return out;
}

function saveConnection(input) {
  const list = loadRaw();
  const idx = input && typeof input.id === 'string' ? list.findIndex(c => c.id === input.id) : -1;
  const existing = idx >= 0 ? toRuntime(list[idx]) : null;
  const merged = mergeInput(input, existing);
  const stored = {
    id: merged.id, name: merged.name, protocol: merged.protocol, username: merged.username,
    password: encryptSecret(merged.password), allowSelfSigned: merged.allowSelfSigned, updatedAt: merged.updatedAt
  };
  if (merged.protocol === 'webdav') stored.url = merged.url;
  else { stored.host = merged.host; stored.share = merged.share; stored.basePath = merged.basePath; }
  if (idx >= 0) list[idx] = stored; else list.push(stored);
  saveRaw(list);
  return sanitizeStored(stored);
}

function deleteConnection(id) {
  const list = loadRaw();
  const raw = list.find(c => c.id === id);
  if (!raw) return false;
  saveRaw(list.filter(c => c.id !== id));
  // 顺手清理由本模块建立且没有其它连接共用的 SMB 会话（尽力而为，失败不影响删除）。
  if (raw.protocol === 'smb') {
    const shareRoot = `\\\\${raw.host}\\${raw.share}`;
    const stillUsed = list.some(c => c.id !== id && c.protocol === 'smb' && c.host === raw.host && c.share === raw.share);
    if (!stillUsed) {
      for (const key of Array.from(smbSessions)) {
        if (key.startsWith(shareRoot + '|')) {
          smbSessions.delete(key);
          try {
      const child = spawn('net.exe', ['use', shareRoot, '/delete', '/y'], { windowsHide: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch (e) { /* 忽略 */ }
        }
      }
    }
  }
  return true;
}

// ---------- SMB ----------
function buildSmbUnc(conn, relPath) {
  const segs = [...splitRel(conn.basePath), ...splitRel(relPath)];
  return `\\\\${conn.host}\\${conn.share}${segs.length ? '\\' + segs.join('\\') : ''}`;
}

function decodeNetOutput(buf) {
  try { return new TextDecoder('gbk').decode(buf); } catch (e) { return buf.toString('utf8'); }
}

function mapNetError(output, code) {
  const text = String(output || '');
  const m = /(?:System error|系统发生|错误)[^\d]{0,6}(\d{2,5})/i.exec(text) || /\b(1219|1326|1272|86|53|67|5)\b/.exec(text);
  const num = m ? Number(m[1]) : 0;
  if (num === 1219 || /1219/.test(text)) return '该服务器已存在其它凭据的 SMB 连接（错误 1219），请先在命令行执行 net use \\\\服务器\\共享 /delete 后再试';
  if (num === 86 || num === 1326 || num === 5 || /password|密码|logon failure|登录失败/i.test(text)) return 'SMB 用户名或密码错误，或该账号没有访问权限';
  if (num === 53 || num === 67) return '找不到 SMB 服务器或共享名（请检查地址、共享名与网络）';
  if (num === 1272) return 'SMB 服务器不允许来宾访问，请填写用户名和密码';
  if (num === 1203 || num === 64 || num === 59) return 'SMB 连接被中断或网络不可达，请检查网络';
  const firstLine = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || text.trim();
  return `SMB 连接失败${firstLine ? '：' + firstLine.slice(0, 120) : '（错误码 ' + code + '）'}`;
}

function runNetUse(shareRoot, username, password) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('net.exe', ['use', shareRoot, '*', `/user:${username}`, '/persistent:no'], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (e) { reject(new Error('无法调用系统 net.exe：' + errText(e))); return; }
    let output = '';
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) { /* ignore */ }
      finish(new Error('连接 SMB 服务器超时，请检查地址与网络'));
    }, 20000);
    child.stdout.on('data', d => { output += decodeNetOutput(d); });
    child.stderr.on('data', d => { output += decodeNetOutput(d); });
    child.on('error', err => finish(new Error('无法调用系统 net.exe：' + errText(err))));
    child.on('close', code => {
      if (code === 0 || /successfully|成功完成/.test(output)) finish(null);
      else finish(new Error(mapNetError(output, code)));
    });
    try {
      child.stdin.write((password || '') + '\r\n');
      child.stdin.end();
    } catch (e) { /* 忽略 stdin 写入失败 */ }
  });
}

async function ensureSmbSession(conn) {
  if (!conn.username) return;
  const shareRoot = `\\\\${conn.host}\\${conn.share}`;
  const key = `${shareRoot}|${conn.username}|${conn.password || ''}`;
  if (smbSessions.has(key)) return;
  await runNetUse(shareRoot, conn.username, conn.password);
  smbSessions.add(key);
}

function mapSmbFsError(err) {
  const code = err && err.code;
  const msg = errText(err);
  if (code === 'ENOENT' || code === 'ENOTDIR') return '路径不存在，或 SMB 共享无法访问（请检查共享名是否正确）';
  if (code === 'EACCES' || code === 'EPERM') return '无权访问该 SMB 共享（请检查用户名、密码或共享权限）';
  if (code === 'EBUSY' || code === 'EAGAIN' || code === 'EMFILE') return 'SMB 服务器正忙，请稍后重试';
  if (code === 'UNKNOWN' || code === 'ENXIO' || code === 'ENODEV' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH') {
    return '无法连接到 SMB 服务器（请检查服务器地址、共享名与网络连接）';
  }
  if (/timeout|timed out/i.test(msg)) return '访问 SMB 共享超时，请检查网络连接';
  return '访问 SMB 失败：' + msg;
}

async function smbList(conn, relPath) {
  await ensureSmbSession(conn);
  const unc = buildSmbUnc(conn, relPath);
  let dirents;
  try {
    dirents = await withTimeout(fs.promises.readdir(unc, { withFileTypes: true }), 20000, '访问 SMB 共享超时，请检查网络连接');
  } catch (err) {
    if (err && /超时/.test(err.message || '')) throw err;
    throw new Error(mapSmbFsError(err));
  }
  const candidates = [];
  for (const d of dirents) {
    const name = d && d.name;
    if (!name || name === '.' || name === '..' || name.startsWith('.')) continue;
    let type = '';
    let isDir = false;
    try { isDir = d.isDirectory(); } catch (e) { isDir = false; }
    if (!isDir) {
      type = mediaType(name);
      if (!type) continue;
    }
    candidates.push({ name, isDir, type });
  }
  const entries = await Promise.all(candidates.map(async c => {
    let size = null;
    let mtime = null;
    try {
      const st = await withTimeout(fs.promises.stat(path.win32.join(unc, c.name)), 10000, 'stat 超时');
      if (!c.isDir) size = typeof st.size === 'number' ? st.size : null;
      mtime = st.mtimeMs ? Math.round(st.mtimeMs) : null;
    } catch (e) { /* 单项取不到元数据不影响浏览 */ }
    return {
      name: c.name,
      path: relPath ? `${relPath}/${c.name}` : c.name,
      type: c.isDir ? 'dir' : c.type,
      size,
      mtime
    };
  }));
  return entries;
}

// ---------- WebDAV ----------
function davBaseInfo(conn) {
  const u = new URL(conn.url);
  let basePath = u.pathname || '/';
  if (!basePath.startsWith('/')) basePath = '/' + basePath;
  basePath = basePath.replace(/\/+$/, ''); // 根路径归一化成 ''，/dav/ → '/dav'
  return { origin: u.origin, basePath, decodedBase: decodePathname(basePath).replace(/\/+$/, '') };
}

function joinDavUrl(conn, relPath, trailingSlash = false) {
  const info = davBaseInfo(conn);
  const segs = splitRel(relPath).map(encodeURIComponent);
  let url = info.origin + info.basePath + '/' + segs.join('/');
  if (segs.length && trailingSlash) url += '/';
  if (!segs.length && trailingSlash) url += '';
  return url;
}

function davAuthHeader(conn) {
  if (!conn.username && !conn.password) return '';
  return 'Basic ' + Buffer.from(`${conn.username || ''}:${conn.password || ''}`, 'utf8').toString('base64');
}

/** 发起一次 WebDAV HTTP(S) 请求并自动跟随重定向（跨域时去掉 Authorization 防泄漏）。 */
function davRequest(conn, targetUrl, opts = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(targetUrl); } catch (e) { reject(new Error('WebDAV 地址无效')); return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { reject(new Error('WebDAV 地址只支持 http/https')); return; }
    const headers = Object.assign({}, opts.headers || {});
    const auth = opts.skipAuth ? '' : davAuthHeader(conn);
    if (auth) headers.Authorization = auth;
    headers['User-Agent'] = 'MPV-Q';
    headers['Accept-Encoding'] = 'identity';
    const isHttps = u.protocol === 'https:';
    const transport = isHttps ? https : http;
    const reqOpts = { method: opts.method || 'GET', headers };
    if (isHttps) reqOpts.rejectUnauthorized = !conn.allowSelfSigned;
    let req;
    try { req = transport.request(u, reqOpts, res => { handleResponse(req, res); }); }
    catch (e) { reject(e); return; }

    const handleResponse = (reqObj, res) => {
      const status = res.statusCode || 0;
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && loc && redirects < 5) {
        res.resume();
        let next;
        try { next = new URL(loc, u); } catch (e) { reject(new Error('WebDAV 重定向地址无效')); return; }
        const crossOrigin = next.origin !== u.origin;
        const nextHeaders = Object.assign({}, headers);
        if (crossOrigin) delete nextHeaders.Authorization;
        const method = (status === 303 && (opts.method || 'GET') !== 'HEAD') ? 'GET' : (opts.method || 'GET');
        const nextOpts = { method, headers: nextHeaders, timeout: opts.timeout, skipAuth: !!(opts.skipAuth || crossOrigin) };
        if (method !== 'GET' && method !== 'HEAD' && status !== 303 && opts.body !== undefined) nextOpts.body = opts.body;
        davRequest(conn, next.toString(), nextOpts, redirects + 1).then(resolve, reject);
        return;
      }
      try { reqObj.setTimeout(0); } catch (e) { /* ignore */ }
      resolve({ res, req: reqObj, url: u.toString() });
    };

    const timeoutMs = Number(opts.timeout) > 0 ? Number(opts.timeout) : 15000;
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('连接超时')); });
    req.on('error', err => reject(err));
    if (opts.body !== undefined && opts.body !== null) req.write(opts.body);
    req.end();
  });
}

function readBodyLimited(res, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(value);
    };
    res.on('data', c => {
      total += c.length;
      if (total > limit) {
        res.destroy();
        done(new Error('WebDAV 服务器响应过大'));
      } else chunks.push(c);
    });
    res.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')));
    res.on('error', err => done(err));
    res.on('aborted', () => done(new Error('WebDAV 响应被中断')));
    res.on('close', () => { if (!res.complete) done(new Error('WebDAV 响应被中断')); });
  });
}

function xmlDecode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, g) => {
    const k = g.toLowerCase();
    if (k === 'amp') return '&';
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    if (k.startsWith('#x')) { const n = parseInt(k.slice(2), 16); return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    if (k.startsWith('#')) { const n = parseInt(k.slice(1), 10); return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    return m;
  });
}

/** 解析 PROPFIND 的 multistatus XML（兼容任意命名空间前缀），返回当前目录的直接子项。 */
function parseDavMultistatus(xml, conn, reqUrl, relPath) {
  const baseInfo = davBaseInfo(conn);
  const relNorm = String(relPath || '').replace(/^\/+|\/+$/g, '');
  // 以 PROPFIND 实际到达的 URL 路径为准（可能经过重定向到不同前缀），
  // 否则重定向后服务器返回的 href 会被误判为越出当前目录而全部丢弃。
  let currentFull = baseInfo.decodedBase + (relNorm ? '/' + relNorm : '');
  try {
    if (reqUrl) currentFull = decodePathname(new URL(reqUrl).pathname).replace(/\/+$/, '');
  } catch (e) { /* 非法 reqUrl 时退回按配置地址计算 */ }
  const responses = [];
  const respRe = /<(?:[\w.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?response>/gi;
  let m;
  while ((m = respRe.exec(String(xml || ''))) !== null) responses.push(m[1]);
  const entries = [];
  const seen = new Set();
  for (const block of responses) {
    const hrefMatch = /<(?:[\w.-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?href>/i.exec(block);
    if (!hrefMatch) continue;
    const hrefRaw = xmlDecode(hrefMatch[1]).trim();
    if (!hrefRaw) continue;
    let resolved;
    try { resolved = new URL(hrefRaw, reqUrl); } catch (e) { continue; }
    const decoded = decodePathname(resolved.pathname);
    const noSlash = decoded.replace(/\/+$/, ''); // 根路径 '/' 归一化为 ''
    let name = '';
    if (currentFull === '') {
      if (noSlash === '') continue; // 当前目录自身
      if (!noSlash.startsWith('/')) continue;
      name = noSlash.slice(1);
    } else {
      if (noSlash === currentFull) continue; // 当前目录自身
      if (!noSlash.startsWith(currentFull + '/')) continue; // 越出当前目录（例如服务器返回了父目录）
      name = noSlash.slice(currentFull.length + 1);
    }
    if (!name || name.includes('/')) continue; // 只保留直接子项
    if (name.startsWith('.')) continue;
    const rel = relNorm ? `${relNorm}/${name}` : name;
    const rtMatch = /<(?:[\w.-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?resourcetype>/i.exec(block);
    const isDir = (rtMatch && /<(?:[\w.-]+:)?collection\b/i.test(rtMatch[1])) || /\/\s*$/.test(hrefRaw);
    let type = 'dir';
    if (!isDir) {
      type = mediaType(name);
      if (!type) continue;
    }
    if (seen.has(rel)) continue;
    seen.add(rel);
    let size = null;
    const sizeMatch = /<(?:[\w.-]+:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?getcontentlength>/i.exec(block);
    if (sizeMatch) {
      const n = Number(xmlDecode(sizeMatch[1]).trim());
      if (Number.isFinite(n) && n >= 0) size = n;
    }
    let mtime = null;
    const modMatch = /<(?:[\w.-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?getlastmodified>/i.exec(block);
    if (modMatch) {
      const t = Date.parse(xmlDecode(modMatch[1]).trim());
      if (Number.isFinite(t)) mtime = t;
    }
    entries.push({
      name,
      path: rel,
      type,
      size: isDir ? null : size,
      mtime
    });
  }
  return entries;
}

function mapDavError(err) {
  if (!err) return 'WebDAV 请求失败';
  const code = err.code || '';
  if (TLS_CERT_ERRORS.has(code)) return 'HTTPS 证书校验失败（自签名证书请在编辑存储时勾选“允许自签名证书”）';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析 WebDAV 服务器地址，请检查地址是否正确';
  if (code === 'ECONNREFUSED') return 'WebDAV 服务器拒绝连接，请检查地址、端口与服务是否开启';
  if (code === 'ECONNRESET') return 'WebDAV 连接被服务器重置，请稍后重试';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '无法访问 WebDAV 服务器，请检查网络连接';
  if (err.message === '连接超时' || code === 'ETIMEDOUT') return '连接 WebDAV 服务器超时，请检查地址与网络';
  if (/^(WebDAV |连接|读取|不支持|路径)/.test(String(err.message || ''))) return err.message;
  return 'WebDAV 请求失败：' + errText(err);
}

async function webdavList(conn, relPath) {
  const target = joinDavUrl(conn, relPath, true);
  const body = '<?xml version="1.0" encoding="utf-8"?>'
    + '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/>'
    + '<d:getlastmodified/><d:getcontenttype/></d:prop></d:propfind>';
  let result;
  try {
    result = await davRequest(conn, target, {
      method: 'PROPFIND',
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      },
      body,
      timeout: 15000
    });
  } catch (err) {
    throw new Error(mapDavError(err));
  }
  const res = result.res;
  const status = res.statusCode || 0;
  if (status === 401 || status === 403) {
    res.resume();
    throw new Error('WebDAV 认证失败（用户名或密码错误，或该账号没有访问权限）');
  }
  if (status === 404) {
    res.resume();
    throw new Error('WebDAV 路径不存在或已被移动');
  }
  if (status === 405 || status === 501) {
    res.resume();
    throw new Error('该地址不支持 WebDAV 目录浏览（PROPFIND 被拒绝），请确认填写的是 WebDAV 根地址');
  }
  if (status !== 207 && status !== 200) {
    res.resume();
    throw new Error(`WebDAV 服务器返回错误（HTTP ${status}），请确认该地址支持 WebDAV 浏览`);
  }
  let xml;
  try {
    xml = await withTimeout(readBodyLimited(res, 8 * 1024 * 1024), 15000, '读取 WebDAV 目录超时');
  } catch (err) {
    throw new Error(mapDavError(err));
  }
  return parseDavMultistatus(xml, conn, result.url, relPath);
}

// ---------- WebDAV 本机流式代理 ----------
async function ensureProxy() {
  if (proxyServer && proxyPort) return proxyPort;
  if (proxyStarting) return proxyStarting;
  proxyStarting = new Promise((resolve, reject) => {
    let srv;
    try { srv = http.createServer((req, res) => { handleProxyRequest(req, res); }); }
    catch (e) { proxyStarting = null; reject(e); return; }
    srv.on('error', err => { proxyStarting = null; reject(new Error('启动本地 WebDAV 代理失败：' + errText(err))); });
    srv.listen(0, '127.0.0.1', () => {
      proxyServer = srv;
      proxyPort = srv.address().port;
      proxyStarting = null;
      resolve(proxyPort);
    });
  });
  return proxyStarting;
}

function closeProxy() {
  if (proxyServer) {
    try { proxyServer.close(); } catch (e) { /* ignore */ }
    try { proxyServer.closeAllConnections && proxyServer.closeAllConnections(); } catch (e) { /* ignore */ }
    proxyServer = null;
    proxyPort = 0;
  }
}

async function proxyUrlFor(conn, relPath) {
  const port = await ensureProxy();
  const segs = splitRel(relPath).map(encodeURIComponent);
  // 连接 ID 可能来自旧配置/手工配置，含特殊字符时必须编码，否则代理路径解析与最近记录都会错位。
  return `http://127.0.0.1:${port}/dav/${PROXY_TOKEN}/${encodeURIComponent(conn.id)}/${segs.join('/')}`;
}

function isNasProxyUrl(value) {
  const v = String(value || '');
  if (!proxyPort) return false;
  return v.startsWith(`http://127.0.0.1:${proxyPort}/dav/${PROXY_TOKEN}/`);
}

function isNasUrl(value) {
  return /^\\\\/.test(String(value || '')) || isNasProxyUrl(value);
}

function proxyHeaderAllowed(name) {
  return ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].includes(name);
}

async function handleProxyRequest(req, res) {
  const fail = (code, msg) => {
    try { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(msg); } catch (e) { /* ignore */ }
  };
  try {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') return fail(405, 'Method Not Allowed');
    let u;
    try { u = new URL(req.url, 'http://127.0.0.1'); } catch (e) { return fail(400, 'Bad Request'); }
    const parts = u.pathname.split('/');
    if (parts[1] !== 'dav' || parts[2] !== PROXY_TOKEN) return fail(403, 'Forbidden');
    const connIdRaw = parts[3] || '';
    let connId;
    try { connId = decodeURIComponent(connIdRaw); } catch (e) { return fail(400, 'Bad Path'); }
    const segs = [];
    for (const raw of parts.slice(4)) {
      if (!raw) continue;
      let s;
      try { s = decodeURIComponent(raw); } catch (e) { return fail(400, 'Bad Path'); }
      if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0')) return fail(400, 'Bad Path');
      segs.push(s);
    }
    if (!segs.length) return fail(404, 'Not Found');
    const conn = getRuntimeConnection(connId);
    if (!conn || conn.protocol !== 'webdav') return fail(404, 'Not Found');
    const target = joinDavUrl(conn, segs.join('/'), false);
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    if (req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];
    let upstream;
    try {
      upstream = await davRequest(conn, target, { method, headers, timeout: 30000 });
    } catch (err) {
      return fail(502, mapDavError(err));
    }
    const upRes = upstream.res;
    const upReq = upstream.req;
    const out = {};
    for (const [k, v] of Object.entries(upRes.headers || {})) {
      if (v === undefined) continue;
      if (proxyHeaderAllowed(k)) out[k] = v;
    }
    if (!out['accept-ranges'] && out['content-range']) out['accept-ranges'] = 'bytes';
    res.writeHead(upRes.statusCode || 502, out);
    if (method === 'HEAD') {
      upRes.resume();
      try { res.end(); } catch (e) { /* ignore */ }
      return;
    }
    const cleanup = () => {
      try { upReq.destroy(); } catch (e) { /* ignore */ }
      try { upRes.destroy(); } catch (e) { /* ignore */ }
    };
    res.on('close', cleanup);
    upRes.on('error', () => { try { res.destroy(); } catch (e) { /* ignore */ } });
    upReq.on('error', () => { try { res.destroy(); } catch (e) { /* ignore */ } });
    upRes.pipe(res);
  } catch (err) {
    fail(502, errText(err));
  }
}

// ---------- 对外业务接口 ----------
async function testConnection(input) {
  const list = loadRaw();
  const existing = input && typeof input.id === 'string' ? (list.find(c => c.id === input.id) ? toRuntime(list.find(c => c.id === input.id)) : null) : null;
  const conn = mergeInput(input, existing);
  // 测试连接时保留当前是否处于编辑状态不变，直接尝试列根目录
  let entries;
  if (conn.protocol === 'webdav') entries = await webdavList(conn, '');
  else entries = await smbList(conn, '');
  return { ok: true, count: entries.length };
}

async function browse(id, relPath) {
  const conn = getRuntimeConnection(id);
  if (!conn) throw new Error('该网络存储已被删除，请重新选择');
  const rel = normalizeRelPath(relPath);
  const entries = conn.protocol === 'webdav' ? await webdavList(conn, rel) : await smbList(conn, rel);
  entries.sort(compareEntries);
  const segs = rel ? rel.split('/') : [];
  return { ok: true, path: rel, parent: segs.length ? segs.slice(0, -1).join('/') : null, entries };
}

async function resolvePlay(id, relPath) {
  const conn = getRuntimeConnection(id);
  if (!conn) throw new Error('该网络存储已被删除，请重新选择');
  const rel = normalizeRelPath(relPath);
  if (!rel) throw new Error('请选择要播放的文件');
  const name = rel.split('/').pop();
  const type = mediaType(name);
  if (!type) throw new Error('不是支持的音视频文件');
  let url;
  if (conn.protocol === 'webdav') {
    url = await proxyUrlFor(conn, rel);
  } else {
    await ensureSmbSession(conn);
    url = buildSmbUnc(conn, rel);
  }
  return { ok: true, url, title: name, type, protocol: conn.protocol };
}

async function resolveFolder(id, relPath) {
  const conn = getRuntimeConnection(id);
  if (!conn) throw new Error('该网络存储已被删除，请重新选择');
  const rel = normalizeRelPath(relPath);
  const entries = conn.protocol === 'webdav' ? await webdavList(conn, rel) : await smbList(conn, rel);
  entries.sort(compareEntries);
  const files = entries.filter(e => e.type === 'video' || e.type === 'audio');
  if (!files.length) throw new Error('当前文件夹没有可播放的音视频文件');
  if (conn.protocol === 'smb') await ensureSmbSession(conn);
  else await ensureProxy();
  const urls = [];
  for (const f of files) {
    if (conn.protocol === 'webdav') urls.push(await proxyUrlFor(conn, f.path));
    else urls.push(buildSmbUnc(conn, f.path));
  }
  return { ok: true, urls, count: urls.length, titles: files.map(f => f.name) };
}

// ---------- 最近播放 / 续播：稳定来源 ----------
const NAS_RECENT_SCHEME = 'mpvq-nas://';

/**
 * 把当前正在播放的地址转换成可长期保存的“最近播放”条目：
 * - SMB UNC 路径本身稳定，直接保存；
 * - WebDAV 本机代理地址包含每次启动都会变化的端口和令牌，转换成 mpvq-nas://<连接ID>/<相对路径>，
 *   重放时再通过已保存的连接重新生成有效代理地址。
 */
function toRecentSource(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  if (/^\\\\/.test(v)) return v;
  if (isNasProxyUrl(v)) {
    try {
      const u = new URL(v);
      const parts = u.pathname.split('/').filter(Boolean); // dav / token / connId / ...segs
      if (parts[0] === 'dav' && parts[1] === PROXY_TOKEN && parts[2]) {
        const connId = decodeURIComponent(parts[2]);
        const segs = parts.slice(3).map(seg => encodeURIComponent(decodeURIComponent(seg)));
        return `${NAS_RECENT_SCHEME}${encodeURIComponent(connId)}${segs.length ? '/' + segs.join('/') : ''}`;
      }
    } catch (e) { /* 非法或非代理地址，按原值返回 */ }
  }
  return v;
}

function parseRecentNasRef(value) {
  const s = String(value || '');
  if (!s.startsWith(NAS_RECENT_SCHEME)) return null;
  const rest = s.slice(NAS_RECENT_SCHEME.length);
  const slash = rest.indexOf('/');
  const idPart = slash >= 0 ? rest.slice(0, slash) : rest;
  const relPart = slash >= 0 ? rest.slice(slash + 1) : '';
  try {
    const id = decodeURIComponent(idPart);
    if (!id) return null;
    const segs = relPart.split('/').filter(Boolean).map(seg => decodeURIComponent(seg));
    const relPath = segs.join('/');
    if (!relPath) return null;
    return { id, relPath };
  } catch (e) { return null; }
}

function parseSmbUnc(value) {
  const m = /^\\\\([^\\/]+)\\([^\\/]+)(?:\\(.*))?$/.exec(String(value || ''));
  if (!m) return null;
  return { host: m[1], share: m[2], rest: m[3] || '' };
}

/**
 * 解析最近播放条目：
 * - mpvq-nas://...：按连接找到当前协议/凭据，重新生成可播放地址；
 * - SMB UNC：若保存过对应连接则先恢复 SMB 会话（凭据会话重启后需要重新 net use）；
 * - 其它本地路径/URL 不在这里处理（返回 ok:false 交给调用方按普通条目判断）。
 */
async function resolveRecent(ref) {
  const v = String(ref || '').trim();
  if (!v) return { ok: false, error: '最近播放地址为空' };
  if (v.startsWith(NAS_RECENT_SCHEME)) {
    const parsed = parseRecentNasRef(v);
    if (!parsed) return { ok: false, error: '最近播放的网络存储地址无效' };
    const conn = getRuntimeConnection(parsed.id);
    if (!conn) return { ok: false, error: '对应的网络存储连接已被删除' };
    let rel;
    try { rel = normalizeRelPath(parsed.relPath); } catch (e) { rel = ''; }
    if (!rel) return { ok: false, error: '最近播放的文件路径无效' };
    const name = rel.split('/').pop();
    if (!mediaType(name)) return { ok: false, error: '最近播放的文件类型不受支持' };
    try {
      let url;
      if (conn.protocol === 'webdav') {
        url = await proxyUrlFor(conn, rel);
      } else {
        await ensureSmbSession(conn);
        url = buildSmbUnc(conn, rel);
        if (!fs.existsSync(url)) return { ok: false, error: '文件已不存在或无法访问：' + name };
      }
      return { ok: true, url, title: name, protocol: conn.protocol };
    } catch (e) {
      return { ok: false, error: (e && e.message) ? e.message : String(e) };
    }
  }
  if (/^\\\\/.test(v)) {
    const unc = parseSmbUnc(v);
    if (!unc) return { ok: false, error: 'SMB 路径格式无效' };
    const matches = loadRaw().map(toRuntime).filter(c => c.protocol === 'smb' &&
      String(c.host || '').toLowerCase() === unc.host.toLowerCase() &&
      String(c.share || '').toLowerCase() === unc.share.toLowerCase());
    if (matches.length) {
      let lastErr = null;
      for (const conn of matches) {
        try { await ensureSmbSession(conn); lastErr = null; break; } catch (e) { lastErr = e; }
      }
      if (lastErr) return { ok: false, error: (lastErr && lastErr.message) ? lastErr.message : String(lastErr) };
    }
    if (!fs.existsSync(v)) return { ok: false, error: '文件已不存在或无法访问：' + path.win32.basename(v) };
    return { ok: true, url: v, title: path.win32.basename(v), protocol: 'smb' };
  }
  return { ok: false, error: '不是网络存储条目' };
}

module.exports = {
  listConnections,
  saveConnection,
  deleteConnection,
  testConnection,
  browse,
  resolvePlay,
  resolveFolder,
  isNasUrl,
  isNasProxyUrl,
  toRecentSource,
  resolveRecent,
  parseRecentNasRef,
  closeProxy,
  // 便于单元测试/诊断
  _internal: { mediaType, normalizeRelPath, parseDavMultistatus, xmlDecode, mergeInput, proxyUrlFor }
};