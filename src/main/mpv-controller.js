'use strict';
/**
 * mpv 进程 + JSON IPC 控制器。
 * 通过命名管道与 mpv 通信，保留 mpv 原生配置、脚本插件、input.conf 等全部特性。
 */
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const SUPPORTED_MEDIA = /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|mpg|mpeg|3gp|ts|m2ts|vob|rmvb|rm|mts|m2v|f4v|ogv|divx|asf|mp3|flac|wav|aac|ogg|m4a|wma|ape|opus|alac|aiff?|mid|midi|m3u8|m3u|pls|asx)$/i;
// rtsps / rtmps / rtmpt / rtmpts 都是 mpv(librtmp + libavformat) 支持的变体。
const URL_RE = /^(https?|ftps?|mmsh?|rtsps?|rtmps?|rtmpts?|srt|udp|tcp|file|av|lavfi):\/\//i;
// 裸地址按端口推断协议：摄像头常见 554/8554/322，直播推流常见 1935/1936。
const RTSP_PORTS = new Set([322, 554, 8553, 8554]);
const RTMP_PORTS = new Set([1935, 1936]);
const BARE_SOURCE_RE = /^(?:(.*)@)?(\[[0-9a-fA-F:]+\]|[\w-]+(?:\.[\w-]+)*)(?::(\d{1,5}))?(.*)$/;

/** 给没写协议的地址补上合适 scheme；返回空串表示不是可播放的地址。 */
function normalizeBareSource(value) {
  const m = BARE_SOURCE_RE.exec(value);
  if (!m) return '';
  const auth = m[1] ? m[1] + '@' : '';
  const host = m[2];
  const port = m[3] ? Number(m[3]) : 0;
  const rest = m[4] || '';
  let scheme = 'https';
  if (RTSP_PORTS.has(port)) scheme = port === 322 || port === 8553 ? 'rtsps' : 'rtsp';
  else if (RTMP_PORTS.has(port)) scheme = 'rtmp';
  else if (port) scheme = port === 443 || port === 8443 ? 'https' : 'http';
  if (!port && !host.includes('.') && !host.startsWith('[')) return '';
  return `${scheme}://${auth}${host}${port ? ':' + port : ''}${rest}`;
}

/**
 * 把用户输入的媒体地址归一化成 mpv 可直接 loadfile 的形式。
 * 支持 http(s) 的 MP4 / HLS(.m3u8) / DASH、rtsp(s)/rtmp(s)/rtmpt(s) 等流，
 * 以及本地播放列表文件。没写协议时按域名/端口推断（554→rtsp、1935→rtmp，其余按 http(s)）。
 */
function normalizeMediaSource(raw) {
  let value = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!value) return '';
  if (/^<.*>$/.test(value)) value = value.slice(1, -1).trim();
  // Windows 绝对路径 / UNC 路径原样保留，避免被当成协议。
  if (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value)) return value;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    // 相对本地路径（如命令行传入 `videos/a.mp4` 或 `a.mp4`）按当前目录解析，
    // 否则会被当成裸域名补成 https://a.mp4 或直接判为无效地址。
    try {
      if (fs.existsSync(value) && fs.statSync(value).isFile()) {
        const local = path.resolve(value);
        if (SUPPORTED_MEDIA.test(path.extname(local))) return local;
      }
    } catch (e) { /* 不存在或无权限时继续按网络地址推断 */ }
    value = normalizeBareSource(value);
    if (!value) return '';
  }
  if (!URL_RE.test(value) && !SUPPORTED_MEDIA.test(path.extname(value.split(/[?#]/)[0]))) return '';
  return value;
}

function isNetworkSource(value) {
  return typeof value === 'string' && URL_RE.test(value) && !/^file:\/\//i.test(value);
}

class MpvController extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.socket = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.observed = new Map(); // property -> Set<callback>
    this.observationIds = new Map(); // property -> mpv observe_property id（必须唯一，否则互相覆盖）
    this.nextObserveId = 1;
    this.ready = false;
    this.connected = false;
    this.mpvExe = '';
    this.ipcPath = '';
    this._closing = false;
    this._exitEmitted = false;
    // keep-open=yes 下播完文件不会自动清掉 watch_later，必须自己跟踪 EOF，
    // 否则退出时 quit-watch-later 会把片尾位置写回，重开就播不了从头。
    this.eofReached = false;
    this._eofWatchCleared = false;
    this.observe('eof-reached', value => {
      this.eofReached = !!value;
      if (this.eofReached) {
        if (!this._eofWatchCleared) {
          this._eofWatchCleared = true;
          this.clearWatchLater();
        }
      } else {
        // 用户从片尾往回 seek 后可再次正常记忆。
        this._eofWatchCleared = false;
      }
    });
  }

  /** 启动 mpv。options: { mpvExe, mpvDir, wid, configDir, watchLaterDir, screenshotDir, extraArgs } */
  start(options) {
    if (this.proc) return;
    this._closing = false;
    this._exitEmitted = false;
    this.mpvExe = options.mpvExe;
    this.configDir = options.configDir || '';
    // 自定义配置目录时这些子目录可能还不存在，先确保创建，避免 mpv 写续播记录/截图失败。
    for (const dir of [options.configDir, options.watchLaterDir, options.screenshotDir]) {
      if (!dir) continue;
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* 忽略 */ }
    }
    this.ipcPath = `\\\\.\\pipe\\mpvq-mpv-${crypto.randomBytes(6).toString('hex')}`;
    const args = [
      `--wid=${options.wid}`,
      `--input-ipc-server=${this.ipcPath}`,
      `--config-dir=${options.configDir}`,
      // 续播记录固定到播放器自己的配置目录，便于停止时精确清除。
      `--watch-later-dir=${options.watchLaterDir || path.join(options.configDir, 'watch_later')}`,
      `--screenshot-directory=${options.screenshotDir}`,
      '--force-window=immediate',
      '--idle=yes',
      '--keep-open=yes',
      // 续播记录必须由播放器显式写入：mpv 自带的 save-position-on-quit
      // 在片尾/EOF 附近会竞态写回片尾位置，导致「从头播放」偶发失效。
      '--save-position-on-quit=no',
      '--no-terminal',
      '--input-default-bindings=yes',
      // 拖放统一由 Electron 顶层窗口接收（HDROP 需在同一进程内解析）。
      // mpv 视频窗口是视频子窗口，跨进程 HDROP 无法被 Electron 读取；
      // 禁用 mpv 自带拖放后，WM_DROPFILES 会沿父窗口链交给 Electron 顶层窗口。
      '--drag-and-drop=no',
      ...(options.extraArgs || [])
    ];
    // 让随 mpv 分发的脚本能定位到同目录的辅助程序（如 danmaku-unpack.exe）。
    const env = { ...process.env };
    if (options.mpvDir) env.MPVQ_MPV_DIR = options.mpvDir;
    // stdout 不使用：若保留管道而不读取，mpv 输出较多时可能填满缓冲区被阻塞。
    let proc;
    try {
      proc = spawn(this.mpvExe, args, {
        windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env
      });
    } catch (err) {
      // spawn 参数非法或立即抛错时，也必须按「进程启动失败」收尾，否则上层永远等不到回退。
      this.proc = null;
      setImmediate(() => {
        this.emit('process-error', err);
        this._finalizeExit(-1, null);
      });
      return;
    }
    this.proc = proc;
    if (proc.stderr) {
      proc.stderr.on('data', d => {
        const text = d.toString().trim();
        if (text) this.emit('log', text);
      });
    }
    proc.on('error', err => {
      this.emit('process-error', err);
      // 可执行文件不存在/不是有效程序（ENOENT/EACCES/ENOEXEC）时 Node 只保证触发 error，
      // 不一定再发 exit；若不主动收尾，上层不会触发渲染器/内核自动回退。
      if (!proc.pid) this._finalizeExit(-1, null);
    });
    proc.on('exit', (code, signal) => this._finalizeExit(code, signal));
    this._connectWithRetry(60, 100);
  }

  /** 统一收尾退出状态，保证 error 与 exit 双事件下只向上层通知一次。 */
  _finalizeExit(code, signal) {
    if (this._exitEmitted) return;
    this._exitEmitted = true;
    this.ready = false;
    this.connected = false;
    this.socket = null;
    this.proc = null;
    this._rejectPending(new Error('mpv 进程已退出'));
    this.emit('exit', { code, signal, expected: this._closing });
  }

  /** 连接断开/进程退出时立即让所有等待中的 IPC 请求失败，避免调用方白等 10 秒超时。 */
  _rejectPending(err) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  _connectWithRetry(tries, delay) {
    if (this._closing || !this.proc) return;
    const client = net.createConnection(this.ipcPath);
    client.setEncoding('utf8');
    client.once('error', () => {
      client.destroy();
      if (tries > 1) setTimeout(() => this._connectWithRetry(tries - 1, delay), delay);
      else this.emit('ipc-error', new Error('Cannot connect to mpv IPC'));
    });
    client.once('connect', () => {
      this.socket = client;
      this.connected = true;
      client.on('data', chunk => this._onData(chunk));
      client.on('close', () => {
        if (this.socket === client) {
          this.connected = false;
          this.ready = false;
          this.socket = null;
        }
        this._rejectPending(new Error('mpv IPC 连接已关闭'));
      });
      client.on('error', err => this.emit('ipc-error', err));
      this.ready = true;
      this.emit('ready');
      this._setupObservations();
    });
  }

  _onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      this._handleMessage(msg);
    }
  }

  _handleMessage(msg) {
    if (msg.request_id !== undefined && this.pending.has(msg.request_id)) {
      const { resolve, reject, timer } = this.pending.get(msg.request_id);
      clearTimeout(timer);
      this.pending.delete(msg.request_id);
      if (msg.error === 'success') resolve(msg.data);
      else reject(new Error(`${msg.error}: ${msg.message || ''}`));
      return;
    }
    if (msg.event === 'property-change') {
      const cbs = this.observed.get(msg.name);
      if (cbs) {
        for (const cb of cbs) {
          try { cb(msg.data); } catch (err) { this.emit('callback-error', err); }
        }
      }
      try { this.emit('property:' + msg.name, msg.data); } catch (err) { this.emit('callback-error', err); }
      return;
    }
    if (msg.event === 'start-file') {
      this.eofReached = false;
      this._eofWatchCleared = false;
    }
    if (msg.event) {
      try {
        this.emit(msg.event, msg);
        if (msg.event === 'end-file') this.emit('file-ended', msg);
      } catch (err) { this.emit('callback-error', err); }
    }
  }

  /** 发送 IPC 命令，返回 Promise<data> */
  command(...args) {
    if (!this.connected || !this.socket) return Promise.reject(new Error('mpv IPC not connected'));
    const id = this.nextId++;
    const payload = JSON.stringify({ command: args, request_id: id }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('mpv command timeout: ' + args.join(' ')));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(payload, err => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  getProperty(name) { return this.command('get_property', name).catch(() => null); }
  setProperty(name, value) { return this.command('set_property', name, value); }

  /** 重置本进程对 EOF 的跟踪（新文件加载前调用）。 */
  resetEofState() {
    this.eofReached = false;
    this._eofWatchCleared = false;
  }

  /**
   * 文件已播完却仍按续播位置打开时，清掉片尾记录并回到开头自动播放。
   * seek 之后必须再次解除暂停：keep-open=yes 在 EOF 会把 pause 置为 true，
   * 只 seek 不解除暂停会让用户误以为「从头播放失效，还要再点播放」。
   */
  rewindAfterEof() {
    this.eofReached = false;
    this._eofWatchCleared = true;
    return this.clearWatchLater()
      .then(() => this.seek(0))
      .then(() => this.setProperty('pause', false))
      .catch(() => {});
  }

  observe(name, cb) {
    if (!this.observed.has(name)) {
      this.observed.set(name, new Set());
      const id = this.nextObserveId++;
      this.observationIds.set(name, id);
      if (this.connected) this.command('observe_property', id, name).catch(() => {});
    }
    this.observed.get(name).add(cb);
    return () => this.unobserve(name, cb);
  }

  unobserve(name, cb) {
    const set = this.observed.get(name);
    if (!set) return;
    set.delete(cb);
    if (set.size === 0) {
      const id = this.observationIds.get(name);
      this.observed.delete(name);
      this.observationIds.delete(name);
      if (this.connected && id !== undefined) this.command('unobserve_property', id).catch(() => {});
    }
  }

  _setupObservations() {
    for (const [name, id] of this.observationIds) {
      this.command('observe_property', id, name).catch(() => {});
    }
  }

  // ---- 常用操作 ----
  openFile(filePath, options = {}) {
    this.resetEofState();
    const args = ['loadfile', filePath, options.mode || 'replace'];
    return this.command(...args);
  }

  play() { return this.setProperty('pause', false); }
  pause() { return this.setProperty('pause', true); }
  togglePause() { return this.command('cycle', 'pause'); }
  stop() { return this.command('playlist-remove', 'current'); }
  seek(seconds, absolute = true) {
    return this.command('seek', seconds, absolute ? 'absolute' : 'relative', 'exact');
  }
  setVolume(v) { return this.setProperty('volume', Math.max(0, Math.min(150, v))); }
  setMute(m) { return this.setProperty('mute', !!m); }
  setRate(r) { return this.setProperty('speed', r); }
  setFullscreen(f) { return this.setProperty('fullscreen', !!f); }
  screenshot() { return this.command('screenshot', 'video'); }

  /** 不退出，仅把当前文件播放位置写入 watch_later（用于「停止」「退出」时记忆播放点）。 */
  async savePosition() {
    // 已经播放到结尾的文件不再记忆片尾位置，否则再次打开无法从头播放。
    // eof-reached 有可能在 keep-open 下抖动，再用 time-pos/duration 兜底。
    const [dur, pos] = await Promise.all([
      this.getProperty('duration'), this.getProperty('time-pos')
    ]);
    const atEnd = typeof dur === 'number' && dur > 0 &&
      typeof pos === 'number' && pos >= dur - 0.35;
    if (this.eofReached || atEnd) return this.clearWatchLater();
    return this.command('write-watch-later-config');
  }

  /** 删除当前文件的续播记录，让下次打开从头播放。 */
  clearWatchLater() { return this.command('delete-watch-later-config').catch(() => {}); }

  playlist() { return this.getProperty('playlist'); }
  loadPlaylist(files, mode = 'replace') {
    if (mode === 'replace') {
      this.resetEofState();
      if (!files.length) return this.command('playlist-clear').catch(() => {});
      // keep-open=yes 下 playlist-clear 清不掉当前项，再 append + play-index 0
      // 会播回旧视频。用 mpv 原生 loadfile ... replace 原子替换当前项，
      // 避免 remove/clear/append 多步操作打乱视频子窗口与键盘焦点。
      const [first, ...rest] = files;
      return this.command('loadfile', first, 'replace')
        .then(() => rest.reduce((p, f) => p.then(() => this.command('loadfile', f, 'append')), Promise.resolve()));
    }
    return this._appendMany(files);
  }
  _appendMany(files) {
    return files.reduce((p, f) => p.then(() => this.command('loadfile', f, 'append')), Promise.resolve());
  }
  playlistNext() { return this.command('playlist-next', 'force'); }
  playlistPrev() { return this.command('playlist-prev', 'force'); }
  playlistRemove(index) { return this.command('playlist-remove', index); }
  // mpv 语法：playlist-move <old_index> <new_index>（先旧位置再新位置）。
  playlistMove(from, to) { return this.command('playlist-move', from, to); }
  /** 在视频画面上显示 mpv 原生 OSD 文本（全屏/原生窗口可见时替代 HTML toast）。 */
  showText(text, ms = 2200) { return this.command('show-text', String(text), Math.max(300, Number(ms) || 2200)); }

  getTrackList() { return this.getProperty('track-list'); }
  getMetadata() { return this.getProperty('media-title'); }
  getConfig() { return this.getProperty('config-dir'); }

  /** 让 mpv 重新读取 input.conf（修改按键绑定后调用；mpv.conf 只能在启动时读取）。
   *  mpv 0.42 的 load-input-conf 必须带明确文件路径，无参数调用会返回 invalid parameter，因此这里显式补全配置目录下 input.conf。 */
  reloadConfig(file) {
    const target = file || (this.configDir ? path.join(this.configDir, 'input.conf') : '');
    if (!target) return Promise.resolve();
    return this.command('load-input-conf', target).catch(() => {});
  }

  /**
   * 退出 mpv。savePosition 为真时先显式把当前播放位置写进 watch_later；
   * 文件已播完则清除记录。启动时已关闭 mpv 自带的 save-position-on-quit，
   * 避免 quit/quit-watch-later 在 EOF 竞态写回片尾位置。
   * 必须等进程自行退出后再回收，否则立刻 kill 会导致记录来不及落盘。
   * 超时兜底避免卡住应用退出。
   */
  quit(savePosition = true) {
    if (this._closing) return Promise.resolve();
    this._closing = true;
    return new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.removeListener('exit', finish);
        if (this.socket) { try { this.socket.destroy(); } catch (e) {} }
        if (this.proc && this.proc.exitCode === null) {
          try { this.proc.kill(); } catch (e) {}
        }
        resolve();
      };
      const timer = setTimeout(finish, 4000);
      if (!this.connected || !this.proc || this.proc.exitCode !== null) {
        finish();
        return;
      }
      this.once('exit', finish);
      // 不依赖 mpv 的 quit-watch-later：它会在 EOF 附近竞态写回片尾位置。
      // 启动时已用 --save-position-on-quit=no 关掉自动保存，这里按需显式写入。
      const shutdown = async () => {
        if (savePosition) {
          try { await this.savePosition(); } catch (e) { /* 无文件时忽略 */ }
        }
        await this.command('quit');
      };
      shutdown().catch(finish);
    });
  }
}

module.exports = { MpvController, SUPPORTED_MEDIA, URL_RE, normalizeMediaSource, isNetworkSource };
