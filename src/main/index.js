'use strict';
/** MPV-Q 主进程。 */
const { app, BrowserWindow, ipcMain, dialog, screen, shell, Menu, clipboard, nativeImage } = require('electron');
const { spawn, execFileSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { MpvController, SUPPORTED_MEDIA, URL_RE, normalizeMediaSource } = require('./mpv-controller');
const { ConfigManager, DATA_DIR, mergeSettings, STATS_STYLE_CLI_OPTS } = require('./config');
const { VideoContainer, cursorScreenPos } = require('./win32');
const updater = require('./updater');
const nas = require('./nas');
const { parseExtraArgs } = require('./args');

const isDev = process.argv.includes('--dev');
let mainWindow = null;
let overlayWindow = null;
let settingsWindow = null;
let urlWindow = null; // 「打开网络地址」对话框
let nasWindow = null; // 「网络存储（NAS / WebDAV）」浏览窗口
let nasLastState = { id: '', path: '' }; // 本次运行期间最近浏览的存储与路径（重开窗口时恢复）
let videoContainer = null;
let mpv = null;
let config = null;
let initialFiles = [];
let currentFile = '';
let fileLoading = false; // mpv 正在加载新文件（start-file 到 file-loaded/file-ended 之间）
let videoRect = null; // 渲染进程上报的 #video-area 实际位置（CSS 像素）
let stoppedByUser = false; // 用户按「停止」后置位：下次双击播放最近一个视频
let lastDoubleClickAction = null; // 最近一次双击的分支，供端到端验收读取
let lastWheelAction = null; // 最近一次播放区滚轮动作，供端到端验收读取
let lastPlaylistStepAction = null; // 最近一次上一项/下一项的来源，供端到端验收读取
let lastNetworkAction = null; // 最近一次网络地址播放，供端到端验收读取
let updateInfo = null; // 最近一次检测到的更新信息
let updateBusy = false; // 更新下载/解压是否进行中
let updatePreparing = false; // 正在检查/准备更新（在 updateBusy 置位前防止并发双击重复准备）
let lastContextMenuAt = 0; // 右键菜单去重时间戳（mpv 脚本与 Win32 轮询可能同时上报）
let quitting = false;
let appliedSnapshot = null; // 上一次成功应用到 mpv 的设置快照，用于只应用发生变化的项
// 播放内核意外退出/渲染器不可用时的自动恢复状态
let lastPlaybackPos = 0; // 最近一次 time-pos，恢复播放时用于定位
let lastPlaybackPaused = false; // 最近一次 pause 状态
let pendingRestore = null; // {file,pos,paused}：mpv 重启后需要恢复的播放
let pendingSeekAfterLoad = null; // file-loaded 后延迟执行的恢复 seek/pause
let mpvRendererMode = 'configured'; // configured | safe | direct3d：当前尝试的启动渲染方案
let mpvCoreFallback = false; // 外置 mpv 内核启动失败后，本次运行临时回退到随包内置内核
let mpvRetryCount = 0; // 同一种渲染方案下连续自动重启次数（避免崩溃死循环）
let mpvEverReady = false; // 本次 mpv 进程是否已经 ready 过
let lastMpvStartAt = 0; // 本次 mpv 启动时间
let mpvActiveStartup = null; // 当前 mpv 实际使用的启动参数（含自动回退后的结果）
let mpvRestartTimer = null;
let mpvRestartQueue = Promise.resolve();
let pendingRestartToast = false;
let suppressResumeRewind = false; // 重启后按记录位置恢复时，跳过一次「片尾自动回到开头」兜底
let windowClosePreparing = false; // 关闭主窗口时先保存播放点，防止窗口销毁后 mpv 属性失效
let skipQuitSave = false; // 关闭窗口前已保存过播放点，before-quit 不再重复写入（避免覆盖成空记录）
// 「自动播放下一项」：单文件打开（播放列表只有一项）时，播完自动接同目录自然排序的下一集。
let autoNextPaths = new Set(); // 由自动连播追加进播放列表的文件（用于把连播链延续到第 3 集及以后）
let autoNextTriggered = false; // 当前文件已触发过 EOF 自动连播检查，避免 end-file 与 eof-reached 重复触发
let autoNextPending = false; // 正在执行追加/切换，防止并发重复追加
let autoNextToken = 0; // 每次载入新文件递增，延迟检查时用于判断是否已经切到下一个文件
let pendingAttach = null; // 随媒体一起拖入的字幕/弹幕：等首个文件加载完成后挂载，避免丢弃或抢跑
// 外部滤镜以带标签的独立滤镜追加到 mpv（而不是整体覆盖 vf/af 属性），
// 这样用户在 mpv.conf 里自定义的滤镜会保留；每次变更用新标签替换掉旧标签。
let managedFilterState = { gen: 0, vfLabels: [], afLabels: [], vfItems: [], vfKey: '', afKey: '' };
let filterApplyQueue = Promise.resolve(); // 串行化滤镜链同步，避免快速连续保存时标签交错
// AMD 插帧（AFMF / amf_frc）运行状态：不能只改配置就认为生效，必须区分等待视频/已生效/失败回退。
let amdFrcRuntime = { state: 'off', error: '', filter: '', upload: false };
let amdFrcSyncTimer = null;
let amdFrcLastFailureToast = '';
let amdFrcPendingNotice = false;
let lastVfFps = null; // mpv estimated-vf-fps：滤镜后的实际输出帧率（插帧生效时会明显高于源帧率）
let amdAdapterCache = null; // { at, hardware, adapters, reason }

// 字幕 / 弹幕文件的扩展名（拖入窗口或通过专用对话框加载）。
const SUBTITLE_EXT_RE = /\.(srt|ass|ssa|vtt|sub|idx|sup|smi)$/i;
const DANMAKU_EXT_RE = /\.xml$/i;

const TOP_BAR = 44;
const BOTTOM_BAR = 78;
const STATUS_BAR = 26;
const LOUDNORM_FILTER = 'lavfi=[loudnorm=I=-16:TP=-1.5:LRA=11]';
// 外部渲染器可选值：与随包分发的 mpv 0.42 实际支持的 --vo / --gpu-api / --gpu-context 对应。
const EXTERNAL_VO_VALUES = ['', 'gpu-next', 'gpu', 'direct3d'];
const EXTERNAL_GPU_API_VALUES = ['auto', 'd3d11', 'vulkan', 'opengl'];
const EXTERNAL_GPU_CONTEXT_VALUES = ['auto', 'd3d11', 'winvk', 'win', 'displayvk'];
// 合法的 (gpu-api, gpu-context) 组合；不匹配的组合会让 mpv 启动时无法创建视频输出。
const EXTERNAL_GPU_PAIRS = new Set([
  'auto|auto', 'd3d11|d3d11', 'vulkan|winvk', 'vulkan|displayvk', 'opengl|win'
]);
const EXTERNAL_DECODER_RE = /^[A-Za-z0-9_.+-]+(?:\s*,\s*[A-Za-z0-9_.+-]+)*$/;

// ---------- 单实例 ----------
// ConfigManager 在 app.whenReady() 才初始化，这里提前直接读 settings.json，
// 让「单实例运行」开关真正生效（默认开启）。关掉后允许多个实例并存。
function singleInstanceEnabled() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8'));
    return raw && raw.general ? raw.general.singleInstance !== false : true;
  } catch (e) {
    return true;
  }
}
const wantSingleInstance = singleInstanceEnabled();
const gotLock = wantSingleInstance ? app.requestSingleInstanceLock() : true;
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // argv[0] 是第二个实例的可执行文件本身（开发模式下还有 '.'），必须排除，
    // 否则会把 MPV-Q.exe 当作媒体文件塞进播放列表。
    const files = extractMediaArgs(argv, true);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      if (files.length) openFiles(files);
    } else if (files.length) {
      initialFiles = initialFiles.concat(files);
    }
  });
}

/** 从命令行参数中提取媒体路径/URL，跳过可执行文件、应用目录与 -- 开关。 */
function extractMediaArgs(argv, fromSecondInstance) {
  const list = Array.isArray(argv) ? argv.slice(1) : [];
  const appPath = path.resolve(app.getAppPath());
  return list
    .filter(a => typeof a === 'string' && !a.startsWith('--'))
    .filter(a => a !== '.' && path.resolve(a) !== appPath)
    .filter(a => !(fromSecondInstance && a === process.execPath))
    .map(normalizeMediaSource)
    .filter(Boolean);
}

function isMedia(arg) {
  return typeof arg === 'string' && !arg.startsWith('--') && !!normalizeMediaSource(arg);
}

function bundledMpv() {
  const arch = process.arch === 'ia32' ? 'ia32' : 'x64';
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'mpv')
    : path.join(__dirname, '..', '..', 'vendor', 'mpv', arch);
  return path.join(base, 'mpv.exe');
}

function configuredCorePath() {
  try {
    const p = config && config.get('external') && config.get('external').corePath;
    return typeof p === 'string' ? p.trim() : '';
  } catch (e) { return ''; }
}

function platformMpv() {
  // 仅供测试：允许显式指定 mpv 可执行文件（例如验证 32 位外壳时借用另一架构的 mpv）。
  if (process.env.MPVQ_MPV_EXE && fs.existsSync(process.env.MPVQ_MPV_EXE)) {
    return process.env.MPVQ_MPV_EXE;
  }
  const custom = configuredCorePath();
  if (!mpvCoreFallback && custom && fs.existsSync(custom) && /\.exe$/i.test(custom)) return custom;
  return bundledMpv();
}

function hwndToString(handle) {
  if (Buffer.isBuffer(handle)) {
    const value = process.arch === 'x64'
      ? handle.readBigUInt64LE(0)
      : BigInt(handle.readUInt32LE(0));
    return value.toString(10);
  }
  return BigInt(handle).toString(10);
}

function safeWindowBounds(b) {
  const fallback = { width: 1280, height: 760 };
  if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height) || b.width < 400 || b.height < 300) return fallback;
  const displays = screen.getAllDisplays();
  const fits = displays.some(d => {
    const wa = d.workArea;
    return b.x >= wa.x - 8 && b.y >= wa.y - 8 &&
      b.x + b.width <= wa.x + wa.width + 8 && b.y + b.height <= wa.y + wa.height + 8;
  });
  // 越界、负坐标或记录时处于最大化/全屏的尺寸一律丢弃，防止启动时铺满整块屏幕。
  return fits ? { x: b.x, y: b.y, width: b.width, height: b.height } : fallback;
}

function createWindow() {
  const initialGeneral = config.get('general');
  const initialInterface = config.get('interface');
  const bounds = safeWindowBounds(initialGeneral.windowBounds);
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 640,
    minHeight: 420,
    frame: false,
    backgroundColor: '#0E0E12',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  if (initialInterface.alwaysOnTop) mainWindow.setAlwaysOnTop(true);
  // 外链一律交给系统浏览器，禁止在应用内弹出新窗口。
  hardenNavigation(mainWindow);

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    // 「启动时全屏」必须真正作用到 Electron 顶层窗口；mpv 自己全屏会脱离 --wid。
    if (config.get('general').autoFullscreen) mainWindow.setFullScreen(true);
    layoutVideo();
  });

  // 窗口移动/缩放时合并布局更新，避免原生视频子窗口反复重排导致界面抖动。
  let layoutTimer = null;
  const scheduleLayout = () => {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => { layoutTimer = null; layoutVideo(); }, 32);
  };
  mainWindow.on('resize', scheduleLayout);
  mainWindow.on('move', scheduleLayout);
  mainWindow.on('enter-full-screen', () => { scheduleLayout(); notifyUI('fullscreen-changed', true); });
  mainWindow.on('leave-full-screen', () => { scheduleLayout(); notifyUI('fullscreen-changed', false); });
  mainWindow.on('close', event => {
    if (config.get('general').rememberWindow && !mainWindow.isFullScreen() && !mainWindow.isMaximized()) {
      try {
        config.save({ general: { windowBounds: safeWindowBounds(mainWindow.getBounds()) } });
      } catch (e) {
        // 配置只读/磁盘写满时保存窗口位置失败不能阻断关闭流程，否则用户无法退出程序。
        console.error('[window-bounds] save failed:', (e && e.message) || e || '');
      }
    }
    // 主窗口关闭时一并关闭子窗口（设置 / 网络地址）；否则它们会让应用残留在后台不退出。
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
    if (urlWindow && !urlWindow.isDestroyed()) urlWindow.close();
    if (nasWindow && !nasWindow.isDestroyed()) nasWindow.close();
    // 点击窗口关闭按钮时，等主窗口销毁后再保存播放点已经太晚：
    // --wid 子窗口被销毁后 mpv 的 duration/time-pos 会变成 null，
    // write-watch-later-config 只会写出 volume，导致续播位置丢失。
    // 这里在窗口仍然存活时先保存播放点，再真正关闭窗口。
    if (quitting || windowClosePreparing) return;
    if (!mpv || !mpv.connected || !mpv.proc || mpv.proc.exitCode !== null) return;
    if (config.get('playback').rememberPos === false) return;
    event.preventDefault();
    windowClosePreparing = true;
    const finishClose = () => {
      // 保持 windowClosePreparing=true：随后 mainWindow.close() 会再次进入 close 事件，
      // 必须直接放行，否则会一直重复保存而无法关闭窗口。
      skipQuitSave = true; // before-quit 里不再二次保存，避免窗口销毁后用空属性覆盖续播记录
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      else app.quit();
    };
    Promise.race([
      Promise.resolve().then(async () => { await saveNasResumePosition(); await mpv.savePosition(); }).catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 2500))
    ]).then(finishClose, finishClose);
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  initMpv();
  buildMenu();
}

/** 禁止渲染进程导航/弹窗：外部链接交给系统默认浏览器，页面跳转一律拦截。 */
function hardenNavigation(win) {
  if (!win || !win.webContents) return;
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    } catch (e) { /* 忽略打开失败 */ }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
}

function isAlive(win) { return !!(win && !win.isDestroyed()); }

/** 独立设置窗口：普通窗口（不置顶、不透明），原生下拉框/文件对话框与键盘输入完全可靠。 */
function openSettingsWindow(section) {
  if (isAlive(settingsWindow)) {
    settingsWindow.show();
    settingsWindow.focus();
    if (section) settingsWindow.webContents.send('settings:section', section);
    return true;
  }
  const parent = isAlive(mainWindow) ? mainWindow.getBounds() : null;
  // 跟随主窗口所在显示器居中；多显示器时不能固定使用主屏，否则设置窗会跑到另一块屏幕上。
  const work = (parent ? screen.getDisplayMatching(parent) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(900, work.width - 40);
  const height = Math.min(660, work.height - 40);
  const bx = parent ? Math.round(parent.x + (parent.width - width) / 2) : Math.round(work.x + (work.width - width) / 2);
  const by = parent ? Math.round(parent.y + (parent.height - height) / 2) : Math.round(work.y + (work.height - height) / 2);
  settingsWindow = new BrowserWindow({
    width,
    height,
    x: Math.min(Math.max(work.x, bx), work.x + work.width - width),
    y: Math.min(Math.max(work.y, by), work.y + work.height - height),
    minWidth: 720,
    minHeight: 520,
    title: '设置 — MPV-Q',
    backgroundColor: '#101015',
    show: false,
    // 与主窗口一致使用无边框窗口：只有设置页内一个 ✕，不再出现原生标题栏 × + 页面 × 两组按钮。
    frame: false,
    // 不显示原生白色菜单栏；设置窗口只保留自己的深色标题栏与设置内容。
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  hardenNavigation(settingsWindow);
  settingsWindow.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'));
  settingsWindow.once('ready-to-show', () => {
    if (!settingsWindow || settingsWindow.isDestroyed()) return;
    settingsWindow.setMenuBarVisibility(false);
    settingsWindow.show();
    settingsWindow.focus();
    if (section) settingsWindow.webContents.send('settings:section', section);
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  });
  return true;
}

function closeSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  return true;
}

/** 网络地址输入窗口：与设置窗口同为无边框深色普通窗口，不遮挡视频。 */
function openUrlWindow(append = false) {
  const query = append ? 'append=1' : '';
  const page = path.join(__dirname, '..', 'renderer', 'url.html');
  if (urlWindow && !urlWindow.isDestroyed()) {
    if (!urlWindow.webContents.getURL().endsWith(append ? '?append=1' : 'url.html')) {
      urlWindow.loadFile(page, { search: query });
    }
    urlWindow.focus();
    return true;
  }
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
  const work = (parent ? screen.getDisplayMatching(parent) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(660, work.width - 24);
  const height = Math.min(340, work.height - 24);
  const bx = parent ? Math.round(parent.x + (parent.width - width) / 2) : Math.round(work.x + (work.width - width) / 2);
  const by = parent ? Math.round(parent.y + (parent.height - height) / 2) : Math.round(work.y + (work.height - height) / 2);
  urlWindow = new BrowserWindow({
    width,
    height,
    x: Math.min(Math.max(work.x, bx), work.x + work.width - width),
    y: Math.min(Math.max(work.y, by), work.y + work.height - height),
    minWidth: 520,
    minHeight: 300,
    resizable: false,
    modal: true,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#121218',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  urlWindow.setMenuBarVisibility(false);
  hardenNavigation(urlWindow);
  urlWindow.loadFile(page, { search: query });
  urlWindow.once('ready-to-show', () => {
    if (!urlWindow || urlWindow.isDestroyed()) return;
    urlWindow.show();
    urlWindow.focus();
  });
  urlWindow.on('closed', () => {
    urlWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  });
  return true;
}

function closeUrlWindow() {
  if (urlWindow && !urlWindow.isDestroyed()) urlWindow.close();
  return true;
}

/** 网络存储（NAS / WebDAV）浏览窗口：独立深色无边框普通窗口，不遮挡主窗口视频。 */
function openNasWindow() {
  if (isAlive(nasWindow)) {
    nasWindow.show();
    nasWindow.focus();
    return true;
  }
  const parent = isAlive(mainWindow) ? mainWindow.getBounds() : null;
  const work = (parent ? screen.getDisplayMatching(parent) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(900, work.width - 40);
  const height = Math.min(640, work.height - 40);
  const bx = parent ? Math.round(parent.x + (parent.width - width) / 2) : Math.round(work.x + (work.width - width) / 2);
  const by = parent ? Math.round(parent.y + (parent.height - height) / 2) : Math.round(work.y + (work.height - height) / 2);
  nasWindow = new BrowserWindow({
    width,
    height,
    x: Math.min(Math.max(work.x, bx), work.x + work.width - width),
    y: Math.min(Math.max(work.y, by), work.y + work.height - height),
    minWidth: 720,
    minHeight: 500,
    title: '网络存储 — MPV-Q',
    backgroundColor: '#101015',
    show: false,
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  hardenNavigation(nasWindow);
  nasWindow.loadFile(path.join(__dirname, '..', 'renderer', 'nas.html'));
  nasWindow.once('ready-to-show', () => {
    if (!nasWindow || nasWindow.isDestroyed()) return;
    nasWindow.setMenuBarVisibility(false);
    nasWindow.show();
    nasWindow.focus();
  });
  nasWindow.on('closed', () => {
    nasWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  });
  return true;
}

function closeNasWindow() {
  if (isAlive(nasWindow)) nasWindow.close();
  return true;
}

/** 播放地址对应的显示标题：WebDAV 代理地址解码后的文件名，或本地/UNC 路径文件名。 */
function titleForPath(p) {
  if (!p) return 'MPV-Q';
  if (nas.isNasProxyUrl(p)) {
    try {
      const base = path.posix.basename(new URL(p).pathname);
      return decodeURIComponent(base) || 'MPV-Q';
    } catch (e) { return 'MPV-Q'; }
  }
  try {
    const base = path.basename(p);
    return base || 'MPV-Q';
  } catch (e) { return 'MPV-Q'; }
}

function recentUrls() {
  return config ? config.getRecentFiles().filter(v => URL_RE.test(v)) : [];
}

/** 网络存储播放地址 → 稳定的续播键；同一文件在 WebDAV 代理端口/令牌变化后仍能命中。 */
function nasResumeKey(filePath) {
  if (!filePath || !nas.isNasUrl(filePath)) return '';
  const source = nas.toRecentSource(filePath);
  return source ? String(source).toLowerCase() : '';
}

/** 把最近播放条目解析成当前可播放的地址（本地/URL 原样返回；NAS 自动恢复会话并重建地址）。 */
async function resolvePlayableRecent(entry) {
  if (!entry || typeof entry !== 'string') return '';
  const value = entry.trim();
  if (!value) return '';
  if (/^mpvq-nas:\/\//i.test(value) || /^\\\\/.test(value)) {
    try {
      const res = await nas.resolveRecent(value);
      return res && res.ok && res.url ? res.url : '';
    } catch (e) { return ''; }
  }
  if (URL_RE.test(value)) return value;
  try { return fs.existsSync(value) ? value : ''; } catch (e) { return ''; }
}

/** 保存网络存储文件的续播位置（稳定键，覆盖 WebDAV 临时代理地址变化和 SMB 凭据会话重启）。 */
async function saveNasResumePosition(filePath) {
  const target = filePath || currentFile;
  const key = nasResumeKey(target);
  if (!key || !mpv || !mpv.ready || !mpv.connected) return;
  if (config.get('playback').rememberPos === false) return;
  try {
    const [dur, pos] = await Promise.all([
      mpv.getProperty('duration').catch(() => null),
      mpv.getProperty('time-pos').catch(() => null)
    ]);
    const atEnd = typeof dur === 'number' && dur > 0 &&
      typeof pos === 'number' && pos >= dur - 0.35;
    // 播到片尾或回到开头附近：清除旧记录，避免下次打开又跳回旧位置。
    if (mpv.eofReached || atEnd || typeof pos !== 'number' || !Number.isFinite(pos) || pos <= 0.5) {
      config.clearResumePosition(key);
      return;
    }
    config.setResumePosition(key, pos, dur);
  } catch (e) { /* 读取属性失败时不做推测性写入 */ }
}

function scaleFactor() {
  if (!mainWindow) return 1;
  try {
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    return display ? display.scaleFactor : 1;
  } catch (e) { return 1; }
}

function layoutVideo() {
  if (!mainWindow || !videoContainer) return;
  const [w, h] = mainWindow.getContentSize();
  const s = scaleFactor();
  const full = mainWindow.isFullScreen();
  const top = full ? 0 : TOP_BAR;
  const bottom = full ? 0 : BOTTOM_BAR + (config.get('interface').showStatusBar ? STATUS_BAR : 0);

  // 优先使用渲染进程实测的视频区矩形：CSS 高度、状态栏开关、DPI 都不会出现偏差。
  let x = 0;
  let y = top;
  let vw = w;
  let vh = h - top - bottom;
  if (!full && videoRect && Number.isFinite(videoRect.width) && Number.isFinite(videoRect.height)) {
    x = videoRect.x;
    y = videoRect.y;
    vw = videoRect.width;
    vh = videoRect.height;
  }

  videoContainer.move({
    x: Math.round(x * s),
    y: Math.round(y * s),
    width: Math.max(1, Math.round(vw * s)),
    height: Math.max(1, Math.round(vh * s))
  });
}

function initMpv() {
  const exe = platformMpv();
  if (!fs.existsSync(exe)) {
    dialog.showErrorBox('MPV-Q', `找不到 mpv 可执行文件：\n${exe}\n\n请先运行 npm run download:mpv。`);
    return;
  }
  videoContainer = new VideoContainer(mainWindow.getNativeWindowHandle());
  // 原生视频子窗口的事件：右键交给 UI 弹菜单，拖放文件交给打开逻辑。
  // mpv 脚本桥接与 Win32 轮询可能对同一次右键各上报一次，这里统一去重，避免弹出两层菜单。
  videoContainer.onContextMenu = pos => notifyContextMenu(pos);
  // 点击视频区后把焦点交还 Electron 顶层窗口，保证空格等快捷键始终可用。
  // 这是局部行为（仅发生在点击播放器自己窗口时），不安装任何系统级钩子。
  videoContainer.onFocusMain = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  };
  // 双击播放区：mpv 以 --wid 嵌入时不可靠地收到合成鼠标消息，
  // 由 VideoContainer 轮询识别；播放中切换暂停，未选择视频时打开选择框，
  // 用户停止后重新播放上一个视频。
  videoContainer.onDoubleClick = () => handleVideoDoubleClick();
  videoContainer.onDropFiles = files => {
    if (files.length) {
      openFiles(files);
      notifyUI('drop-files', files);
    }
  };
  const [w, h] = mainWindow.getContentSize();
  const s = scaleFactor();
  videoContainer.create({
    x: 0, y: Math.round(TOP_BAR * s),
    width: Math.max(1, Math.round(w * s)),
    height: Math.max(1, Math.round((h - TOP_BAR - BOTTOM_BAR - STATUS_BAR) * s))
  });
  startMpvInstance();
}

/** 把配置里的渲染器字段归一化成启动参数；mode 用于自动回退（safe / direct3d）。 */
function buildStartupOptions(mode) {
  const settingsNow = config.get();
  const ext = settingsNow.external || {};
  // 兼容旧配置里的 vo=d3d11（当前 mpv 的实际驱动名是 direct3d）；
  // 配置文件被手动改坏时也退回默认值，避免用非法 --vo/--gpu-* 启动导致没有画面。
  const normalizeVo = v => (String(v || '') === 'd3d11' ? 'direct3d' : String(v || ''));
  const amdOn = amdFrcConfig(settingsNow.video).enabled;
  let vo, gpuApi = 'auto', gpuContext = 'auto', extraArgs = [];
  if (mode === 'safe') {
    // 回退方案一：gpu-next 自动选后端（Windows 上即 D3D11，兼容 Microsoft Basic Render Driver）。
    vo = 'gpu-next';
  } else if (mode === 'direct3d') {
    // 回退方案二：Direct3D 9，兼容极老的显卡/远程桌面环境。
    vo = 'direct3d';
  } else {
    const wantedVo = normalizeVo(ext.vo || (settingsNow.video && settingsNow.video.vo) || 'gpu-next');
    vo = ['gpu-next', 'gpu', 'direct3d'].includes(wantedVo) ? wantedVo : 'gpu-next';
    gpuApi = EXTERNAL_GPU_API_VALUES.includes(ext.gpuApi) ? ext.gpuApi : 'auto';
    gpuContext = EXTERNAL_GPU_CONTEXT_VALUES.includes(ext.gpuContext) ? ext.gpuContext : 'auto';
    if (!EXTERNAL_GPU_PAIRS.has(`${gpuApi}|${gpuContext}`)) { gpuApi = 'auto'; gpuContext = 'auto'; }
    extraArgs = parseExtraArgs(settingsNow.advanced && settingsNow.advanced.extraArgs);
    if (amdOn) {
      // amf_frc 只接受 D3D11 帧，必须让渲染管线走 D3D11 + D3D11VA 互操作；
      // 在 AMD 独显/核显混合的机器上显式指定 AMD 适配器，避免 mpv 默认选到另一块显卡。
      vo = 'gpu-next';
      gpuApi = 'd3d11';
      gpuContext = 'd3d11';
    }
  }
  const args = [`--vo=${vo}`];
  if (gpuApi !== 'auto') args.push(`--gpu-api=${gpuApi}`);
  if (gpuContext !== 'auto') args.push(`--gpu-context=${gpuContext}`);
  args.push(...extraArgs);
  // 强制 Tab 信息面板使用白色粗体标签 + 暖黄色数值 + 深色底框。
  // 命令行的 script-opts 优先级高于 stats.conf，因此即使旧版/自定义 stats.conf 残留也不会退回一片蓝色。
  args.push('--osd-border-style=opaque-box', STATS_STYLE_CLI_OPTS);
  if (amdOn) {
    // 仅在启用 AFMF 时记录 mpv 警告/错误日志，用于把 amf_frc 初始化失败的真实原因展示给用户。
    args.push(`--log-file=${amdFrcLogPath()}`, '--msg-level=all=warn');
    if (mode === 'configured') {
      // 追加在 extraArgs 之后，保证 AFMF 必需的 D3D11 参数不会被用户额外参数覆盖。
      args.push(`--vo=${vo}`, `--gpu-api=${gpuApi}`, `--gpu-context=${gpuContext}`, '--gpu-hwdec-interop=d3d11va');
      const amdInfo = getAmdSupportInfo();
      if (amdInfo.adapters.length) {
        // 适配器名称直接来自 mpv 的 DXGI 枚举，与 --d3d11-adapter 的匹配规则完全一致。
        args.push(`--d3d11-adapter=${amdInfo.adapters[0].name}`);
      }
    }
  }
  return { mode, vo, gpuApi, gpuContext, args };
}

/** 启动（或重启）mpv 进程。VideoContainer 只创建一次，重启时复用同一个原生父窗口。 */
function startMpvInstance() {
  const exe = platformMpv();
  if (!fs.existsSync(exe)) return;
  const startup = buildStartupOptions(mpvRendererMode);
  mpvActiveStartup = startup;
  mpvEverReady = false;
  lastMpvStartAt = Date.now();
  const controller = new MpvController();
  mpv = controller;
  autoNextPaths = new Set();
  autoNextTriggered = false;
  autoNextPending = false;
  autoNextToken++;
  fileLoading = false;
  managedFilterState = { gen: 0, vfLabels: [], afLabels: [], vfItems: [], vfKey: '', afKey: '' };
  filterApplyQueue = Promise.resolve();
  appliedSnapshot = null;
  if (amdFrcSyncTimer) { clearTimeout(amdFrcSyncTimer); amdFrcSyncTimer = null; }
  amdFrcRuntime = { state: 'off', error: '', filter: '', upload: false };
  amdFrcLastFailureToast = '';
  lastVfFps = null;
  if (amdFrcConfig(config.get().video).enabled) {
    // 清空上一次会话的日志，失败时只读取本次进程的报错。
    try { fs.rmSync(amdFrcLogPath(), { force: true }); } catch (e) {}
  }
  bindMpvEvents(controller);
  controller.start({
    mpvExe: exe,
    mpvDir: path.dirname(exe),
    wid: videoContainer.getWidArg(),
    configDir: config.getMpvConfigDir(),
    watchLaterDir: path.join(config.getMpvConfigDir(), 'watch_later'),
    screenshotDir: config.getScreenshotDir(),
    extraArgs: startup.args
  });
}

/** 供设置页与验收脚本读取的渲染器状态。 */
function getRenderStatus() {
  const configured = buildStartupOptions('configured');
  const bundled = bundledMpv();
  const activeCore = platformMpv();
  const customCore = configuredCorePath();
  const settingsNow = config.get();
  const amdCfg = amdFrcConfig(settingsNow.video);
  const amdInfo = getAmdSupportInfo();
  return {
    ready: !!(mpv && mpv.ready),
    pid: mpv && mpv.proc ? mpv.proc.pid : null,
    mode: mpvRendererMode,
    fallback: mpvRendererMode !== 'configured',
    core: {
      path: activeCore,
      bundled,
      custom: !!customCore && !mpvCoreFallback && activeCore === customCore,
      configuredPath: customCore,
      fallback: mpvCoreFallback
    },
    configured: { vo: configured.vo, gpuApi: configured.gpuApi, gpuContext: configured.gpuContext },
    active: mpvActiveStartup
      ? { vo: mpvActiveStartup.vo, gpuApi: mpvActiveStartup.gpuApi, gpuContext: mpvActiveStartup.gpuContext }
      : null,
    startupArgs: mpvActiveStartup && Array.isArray(mpvActiveStartup.args) ? mpvActiveStartup.args : [],
    retries: mpvRetryCount,
    amdFrc: {
      enabled: amdCfg.enabled,
      profile: amdCfg.profile,
      mvSearch: amdCfg.mvSearch,
      fallback: amdCfg.fallback,
      indicator: amdCfg.indicator,
      state: amdCfg.enabled ? amdFrcRuntime.state : 'off',
      error: amdFrcRuntime.error || '',
      filter: amdFrcRuntime.filter || '',
      upload: !!amdFrcRuntime.upload,
      vfFps: typeof lastVfFps === 'number' && Number.isFinite(lastVfFps) ? lastVfFps : null,
      hardwareDetected: amdInfo.hardware.length > 0,
      supported: amdInfo.adapters.length > 0,
      driverReady: amdInfo.adapters.length > 0,
      adapters: amdInfo.adapters.map(a => a.name),
      adapter: amdInfo.adapters.length ? amdInfo.adapters[0].name : '',
      detectedDisplayAdapters: (amdInfo.detected && amdInfo.detected.length)
        ? amdInfo.detected
        : amdInfo.hardware.map(a => a.name),
      filterAvailable: amdInfo.filterAvailable,
      reason: amdInfo.reason || ''
    }
  };
}

/** 记录当前播放位置与暂停状态，供 mpv 意外退出/切换渲染器后恢复。 */
function capturePlaybackSnapshot() {
  if (!currentFile) return pendingRestore;
  return {
    file: currentFile,
    pos: typeof lastPlaybackPos === 'number' && Number.isFinite(lastPlaybackPos) ? lastPlaybackPos : 0,
    paused: !!lastPlaybackPaused
  };
}

/** 串行重启 mpv：先正常结束旧进程（不写续播记录），再按指定渲染模式启动并恢复播放。 */
function queueMpvRestart(snapshot, mode) {
  if (mpvRestartTimer) { clearTimeout(mpvRestartTimer); mpvRestartTimer = null; }
  mpvRetryCount = 0;
  mpvRestartQueue = mpvRestartQueue.then(async () => {
    if (quitting) return;
    if (snapshot && snapshot.file && currentFile && sameSourcePath(snapshot.file, currentFile)) {
      pendingRestore = snapshot;
    }
    mpvRendererMode = mode || 'configured';
    const old = mpv;
    if (old && old.proc && old.proc.exitCode === null) {
      try { await old.quit(false); } catch (e) { /* 忽略退出超时 */ }
    }
    if (quitting) return;
    startMpvInstance();
  }).catch(() => {});
  return mpvRestartQueue;
}

/** 渲染器启动项修改后立即重启播放内核（保留当前文件与播放位置）。 */
function restartMpvForNewSettings(showToast) {
  if (!videoContainer) return Promise.resolve();
  pendingRestartToast = !!showToast;
  // 用户手动重新应用或修改了内核/渲染设置：重新尝试已配置的外置内核。
  mpvCoreFallback = false;
  return queueMpvRestart(capturePlaybackSnapshot(), 'configured');
}

/** mpv 意外退出：启动/渲染器失败自动降级；播放中崩溃则自动重启并恢复播放。 */
function handleUnexpectedMpvExit(controller) {
  if (quitting || controller !== mpv || !isAlive(mainWindow)) return;
  notifyUI('mpv-exited', null);
  const snapshot = capturePlaybackSnapshot();
  const quickFailure = !mpvEverReady || (Date.now() - lastMpvStartAt < 6000 && !currentFile);
  const scheduleStart = (delay) => {
    if (mpvRestartTimer) return;
    mpvRestartTimer = setTimeout(() => {
      mpvRestartTimer = null;
      if (quitting || controller !== mpv) return;
      // 等待自动重启期间用户若已停止播放或切到别的文件，不要恢复旧快照。
      pendingRestore = (snapshot && snapshot.file && currentFile && sameSourcePath(snapshot.file, currentFile))
        ? snapshot : null;
      startMpvInstance();
    }, delay);
  };
  if (quickFailure && mpvRendererMode === 'configured') {
    const from = mpvActiveStartup || buildStartupOptions('configured');
    mpvRendererMode = 'safe';
    mpvRetryCount = 0;
    pendingRestartToast = false;
    const to = buildStartupOptions('safe');
    notifyUI('renderer-fallback', {
      from: { vo: from.vo, gpuApi: from.gpuApi, gpuContext: from.gpuContext },
      to: { vo: to.vo, gpuApi: to.gpuApi, gpuContext: to.gpuContext }
    });
    notifyUI('toast', { text: `所选渲染器在此设备不可用，已自动回退为兼容模式（${to.vo} / 自动）`, ms: 4200 });
    scheduleStart(180);
    return;
  }
  if (quickFailure && mpvRendererMode === 'safe') {
    mpvRendererMode = 'direct3d';
    mpvRetryCount = 0;
    pendingRestartToast = false;
    notifyUI('renderer-fallback', {
      from: { vo: 'gpu-next', gpuApi: 'auto', gpuContext: 'auto' },
      to: { vo: 'direct3d', gpuApi: 'auto', gpuContext: 'auto' }
    });
    notifyUI('toast', { text: '兼容模式 GPU 初始化失败，已切换为 Direct3D 兼容渲染', ms: 4200 });
    scheduleStart(180);
    return;
  }
  if (quickFailure && mpvRendererMode === 'direct3d' && configuredCorePath() && !mpvCoreFallback) {
    // 三种渲染模式在外置内核上都起不来：回退到随包内置内核，避免彻底无画面。
    mpvCoreFallback = true;
    mpvRendererMode = 'configured';
    mpvRetryCount = 0;
    pendingRestartToast = false;
    notifyUI('toast', { text: '外置 mpv 内核启动失败，已临时回退为随包内置内核', ms: 4200 });
    scheduleStart(180);
    return;
  }
  mpvRetryCount++;
  if (mpvRetryCount <= 2) {
    scheduleStart(400 * mpvRetryCount);
    return;
  }
  notifyUI('toast', { text: '播放内核异常退出且自动重启失败，请检查「扩展」页渲染器设置或 mpv.conf', ms: 5200 });
}

function notifyContextMenu(pos) {
  const now = Date.now();
  if (now - lastContextMenuAt < 250) return;
  lastContextMenuAt = now;
  notifyUI('context-menu', pos);
}

/** 比较两个媒体来源（本地路径按绝对路径归一化，URL 原样比较）。 */
function pathKey(p) {
  const resolved = path.resolve(String(p));
  // Windows 路径不区分大小写：用户通过不同大小写路径打开同一文件时仍应视为同一来源。
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameSourcePath(a, b) {
  if (!a || !b) return false;
  try {
    const sa = String(a), sb = String(b);
    if (URL_RE.test(sa) || URL_RE.test(sb)) return sa === sb;
    return pathKey(sa) === pathKey(sb);
  } catch (e) { return String(a) === String(b); }
}

/** 自定义请求头：每行一个「Name: value」，忽略空行与注释。 */
function parseHeaderFields(text) {
  if (!text || typeof text !== 'string') return [];
  return text.split(/\r?\n/).map(s => s.trim())
    .filter(s => s && !/^#/.test(s) && /^[^:\s]+:\s*\S/.test(s));
}

function scheduleMpvIdleCheck(controller) {
  setTimeout(async () => {
    if (controller !== mpv || !controller.ready || !controller.connected) return;
    try {
      const [pos, idle, pl] = await Promise.all([
        controller.getProperty('playlist-pos').catch(() => null),
        controller.getProperty('core-idle').catch(() => null),
        controller.getProperty('playlist').catch(() => [])
      ]);
      if (controller !== mpv || !controller.ready) return;
      if (idle !== true || (typeof pos === 'number' && pos >= 0)) return;
      fileLoading = false;
      currentFile = '';
      lastPlaybackPos = 0;
      lastPlaybackPaused = false;
      lastVfFps = null;
      autoNextPaths = new Set();
      autoNextTriggered = false;
      autoNextToken++;
      pendingSeekAfterLoad = null;
      pendingAttach = null;
      // 移除正在播放的最后一项后，mpv 会停在空闲态，但列表前面的项仍可能存在。
      // 把真实剩余列表一起交给界面，避免面板被误清空、无法再点播剩余条目。
      notifyUI('playback-idle', Array.isArray(pl) ? pl : []);
    } catch (e) { /* mpv 又切到新文件或已退出时忽略 */ }
  }, 200);
}

function bindMpvEvents(controller) {
  controller.on('callback-error', err => {
    if (isDev) console.warn('[mpv callback]', err && err.message ? err.message : err);
  });
  const watched = [
    'time-pos', 'duration', 'pause', 'volume', 'mute', 'media-title', 'playlist',
    'eof-reached', 'playlist-pos', 'fullscreen', 'speed', 'track-list', 'metadata', 'playback-time',
    'video-params', 'audio-params', 'estimated-frame-number', 'vid', 'aid', 'sid',
    'sub-text', 'hwdec-current', 'core-idle', 'loop-file', 'loop-playlist',
    'video-aspect-override', 'video-rotate', 'hwdec', 'audio-delay', 'sub-delay',
    'secondary-sid',
    // 章节、A-B 循环、缓冲进度与帧率：供右键菜单、进度条与状态栏展示。
    'chapters', 'chapter', 'ab-loop-a', 'ab-loop-b', 'demuxer-cache-time', 'container-fps',
    // AMD 插帧（amf_frc）实时状态：estimated-vf-fps 在插帧成功时会明显高于源帧率。
    'estimated-vf-fps'
  ];
  controller.on('ready', () => {
    if (controller !== mpv) return;
    mpvEverReady = true;
    // 稳定运行 8 秒后清零重试计数，避免长时间运行后偶发崩溃很快耗尽重试次数。
    setTimeout(() => { if (controller === mpv && controller.ready) mpvRetryCount = 0; }, 8000);
    for (const prop of watched) {
      controller.observe(prop, value => {
        if (controller !== mpv) return;
        notifyUI('property', { name: prop, value });
        if (prop === 'time-pos' && typeof value === 'number' && Number.isFinite(value)) lastPlaybackPos = value;
        else if (prop === 'pause') lastPlaybackPaused = !!value;
        else if (prop === 'estimated-vf-fps') lastVfFps = (typeof value === 'number' && Number.isFinite(value)) ? value : null;
        else if (prop === 'hwdec-current') {
          // 同一文件在不同解码路径间切换（硬解→软件回退）时，amf_frc 的输入帧格式也要跟着换，
          // 否则可能因仍收到软件帧而滤镜失败；这里防抖后重同步一次。
          if (amdFrcConfig(config.get().video).enabled) scheduleAmdFrcSync(150, false);
        }
        // eof-reached 是 mpv 在 keep-open 下最可靠的「自然播完」信号；
        // 个别机器上 end-file 可能以 error 结束（例如无音频设备），因此两路都触发并去重。
        if (prop === 'eof-reached') {
          if (value === true) {
            const nasKey = nasResumeKey(currentFile);
            if (nasKey) config.clearResumePosition(nasKey);
            scheduleAutoNext();
          } else if (value === false) autoNextTriggered = false;
        }
      });
    }
    // 播放区右键：走 mpv 自己的输入链路（mpvq_bridge.lua 的 forced MBTN_RIGHT binding）。
    // Electron 进程收不到 mpv 视频窗口的真实鼠标消息，属性观察是唯一可靠的通道。
    controller.observe('user-data/mpvq/ctxmenu', value => {
      if (controller !== mpv) return;
      if (value === undefined || value === null || value === '') return;
      const pos = cursorScreenPos() || undefined;
      notifyContextMenu(pos);
    });
    // 播放区滚轮由桥接脚本经 mpv 原生输入处理，属性仅用于验收诊断。
    controller.observe('user-data/mpvq/wheel', value => {
      if (controller !== mpv) return;
      if (value !== undefined && value !== null && value !== '') lastWheelAction = String(value);
    });
    // mpv 自行全屏（旧 input.conf 的 f 绑定）会脱离 --wid 变成覆盖整个屏幕的顶层窗口，
    // 此时 Electron 的 UI 与容器布局全部失效。强制拉回窗口模式，全屏统一由 Electron 管。
    controller.observe('fullscreen', value => {
      if (controller !== mpv) return;
      if (value === true) {
        controller.setProperty('fullscreen', false).catch(() => {});
        notifyUI('mpv-fullscreen-blocked', null);
      }
    });
    applySettingsToMpv(null, true);
    // mpv 的视频输出子窗口在 ready 之后才创建，此时再挂接拖放/右键。
    setTimeout(() => { if (videoContainer) videoContainer.attachChildren(); }, 300);
    if (pendingRestartToast && mpvRendererMode === 'configured') {
      pendingRestartToast = false;
      notifyUI('toast', { text: '新的渲染器设置已生效', ms: 1800 });
    }
    const restore = pendingRestore;
    pendingRestore = null;
    if (restore && restore.file) {
      // 渲染器切换/异常重启后恢复上次文件与进度，不主动写回 watch_later（避免打乱续播点）。
      setTimeout(() => {
        if (controller !== mpv || quitting) return;
        pendingSeekAfterLoad = restore;
        try { openFiles([restore.file]); } catch (e) { /* 恢复打开失败时保持就绪空状态 */ }
      }, 120);
    } else if (initialFiles.length) {
      const pending = initialFiles; initialFiles = [];
      openFiles(pending);
    }
  });
  // 切换文件时先撤掉 amf_frc 再让新文件起播：带 amf_frc 进入新文件首帧初始化失败时
  // mpv 可能直接丢弃视频轨（黑屏）。等 file-loaded 确认视频轨与硬解就绪后再挂载唯一实例。
  controller.on('start-file', () => {
    if (controller !== mpv) return;
    fileLoading = true;
    if (!amdFrcConfig(config.get().video).enabled) return;
    const s = config.get();
    const run = filterApplyQueue.then(async () => {
      if (controller !== mpv || !mpv || !mpv.ready) return;
      try {
        await applyFiltersToMpv(s.external || {}, s.audio, s.video, null);
        amdFrcRuntime = { state: 'pending', error: '', filter: amdFrcFilterSpec(s.video), upload: false };
      } catch (e) { /* file-loaded 后的同步会再次校正视频链 */ }
    });
    filterApplyQueue = run.catch(() => {});
  });
  controller.on('file-loaded', () => {
    if (controller !== mpv) return;
    fileLoading = false;
    autoNextToken++;
    autoNextTriggered = false;
    lastPlaybackPos = 0;
    lastPlaybackPaused = false;
    if (videoContainer) videoContainer.attachChildren();
    controller.getProperty('path').then(p => {
      if (controller !== mpv) return;
      currentFile = p || '';
      stoppedByUser = false;
      // 最近播放：NAS 也写入稳定来源（SMB 保存 UNC，WebDAV 保存 mpvq-nas:// 连接引用），
      // 这样停止/重启后依然能重播上次文件；WebDAV 临时令牌/端口不会写进配置。
      if (currentFile) {
        const recentSource = nas.toRecentSource(currentFile);
        if (recentSource) config.addRecentFile(recentSource);
      }
      notifyUI('file-loaded', { path: currentFile });
      updateTitle();
      // 网络存储续播：用稳定键恢复位置（WebDAV 每次启动代理地址都会变，不能只依赖 mpv watch_later）。
      const nasKey = nasResumeKey(currentFile);
      const nasResume = nasKey && config.get('playback').rememberPos !== false
        ? config.getResumePosition(nasKey) : null;
      if (nasResume && !pendingSeekAfterLoad) {
        if (nasResume.duration > 0 && nasResume.pos >= nasResume.duration - 0.5) {
          config.clearResumePosition(nasKey);
        } else {
          const resumeTarget = nasResume.pos;
          setTimeout(async () => {
            if (controller !== mpv || !mpv.ready) return;
            try {
              const cur = await mpv.getProperty('path').catch(() => '');
              if (cur !== currentFile) return;
              await mpv.command('seek', resumeTarget, 'absolute', 'exact');
            } catch (e) { /* 恢复失败时从头播放 */ }
          }, 180);
        }
      }
      // 同时拖入的媒体 + 字幕/弹幕：媒体真正加载后再挂载，否则会被忽略或因文件未加载而失败。
      if (pendingAttach && (!pendingAttach.path || sameSourcePath(pendingAttach.path, currentFile))) {
        const pending = pendingAttach;
        pendingAttach = null;
        if (pending.subtitles.length) addSubtitles(pending.subtitles);
        if (pending.xmls.length) loadDanmakuFile(pending.xmls[0]);
      }
      // 渲染器重启后的恢复：先暂停，再精确跳到上次位置，最后还原原来的暂停/播放状态。
      const restore = pendingSeekAfterLoad;
      pendingSeekAfterLoad = null;
      if (restore && restore.file && sameSourcePath(restore.file, currentFile) &&
          (restore.pos > 0.05 || restore.paused)) {
        suppressResumeRewind = restore.pos > 0.2;
        setTimeout(async () => {
          if (controller !== mpv || !controller.ready) return;
          try {
            await controller.setProperty('pause', true);
            if (restore.pos > 0.2) await controller.command('seek', restore.pos, 'absolute', 'exact');
            if (!restore.paused) await controller.setProperty('pause', false);
          } catch (e) { /* 恢复失败时保留从头播放 */ }
        }, 140);
      }
      // 兜底：若 mpv 仍按片尾位置续播（例如退出时又写回了记录），
      // 回到开头后必须解除暂停，否则表现为「回到开头但不会自动播放」。
      const loadedPath = currentFile;
      setTimeout(() => {
        if (controller !== mpv || !controller.ready) return;
        if (suppressResumeRewind) { suppressResumeRewind = false; return; }
        Promise.all([
          controller.getProperty('path'), controller.getProperty('duration'),
          controller.getProperty('time-pos'), controller.getProperty('eof-reached')
        ]).then(([cur, dur, pos, eof]) => {
          if (controller !== mpv || cur !== loadedPath) return;
          if (typeof dur !== 'number' || dur <= 1 || typeof pos !== 'number') return;
          if (!eof && pos < dur - 0.35) return;
          controller.rewindAfterEof();
        }).catch(() => {});
      }, 300);
      // AMD 插帧必须在文件加载完成、视频轨/硬解方式确定后再动态追加 amf_frc；
      // 空闲时提前挂载会在首帧初始化失败时导致 mpv 丢弃视频轨（表现为播放无画面）。
      if (amdFrcConfig(config.get().video).enabled) scheduleAmdFrcSync(180, amdFrcPendingNotice);
    }).catch(() => {});
  });
  controller.on('file-ended', data => {
    if (controller !== mpv) return;
    if (data && data.reason !== 'redirect' && !data.next) fileLoading = false;
    notifyUI('file-ended', data);
    if (data && data.reason === 'eof') scheduleAutoNext();
    // 从播放列表移除当前项（尤其是最后一项）时，mpv 只发 end-file(停止) 而不会发 file-loaded/error；
    // 延迟确认确实处于「无播放项且核心空闲」后通知界面回待机并清掉残留 currentFile，
    // 避免界面停在旧标题/黑屏视频窗，以及关闭时用失效 currentFile 误清续播记录。
    if (data && (data.reason === 'stop' || data.reason === 'quit')) scheduleMpvIdleCheck(controller);
  });
  // playlist 事件只带事件本身，重新读取列表后把完整内容交给渲染层，避免界面拿到 null 或旧数据。
  controller.on('playlist', () => {
    if (controller !== mpv) return;
    controller.getProperty('playlist')
      .then(pl => notifyUI('playlist-changed', Array.isArray(pl) ? pl : []))
      .catch(() => {});
  });
  controller.on('log', text => { if (isDev) console.log('[mpv]', text); });
  // 启动失败（spawn error）会紧跟合成的 exit 进入自动回退/重试流程，这里只记录日志，
  // 不再弹同步模态错误框阻塞主进程（否则降级要等用户手动关掉弹窗才会发生）。
  controller.on('process-error', err => {
    if (controller === mpv) console.error('[mpv process-error]', (err && err.message) || err || '');
  });
  controller.on('exit', ({ expected }) => {
    if (controller !== mpv) return;
    if (!expected) handleUnexpectedMpvExit(controller);
  });
  controller.on('ipc-error', err => { if (isDev) console.error('[ipc]', err); });
}

function updateTitle() {
  if (!mainWindow) return;
  const title = titleForPath(currentFile);
  mainWindow.setTitle(`${title} — MPV-Q`);
}

function notifyUI(type, data) {
  if (isAlive(mainWindow) && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('mpv-event', type, data);
  }
}

/** 把视频配置里的 AMD 插帧字段归一化为稳定结构。 */
const AMD_FRC_PROFILES = ['auto', 'low', 'high', 'super'];
const AMD_FRC_MV_SEARCH = ['native', 'performance'];
function amdFrcConfig(video) {
  const a = (video && video.amdFrc) || {};
  return {
    enabled: !!a.enabled,
    profile: AMD_FRC_PROFILES.includes(a.profile) ? a.profile : 'auto',
    mvSearch: AMD_FRC_MV_SEARCH.includes(a.mvSearch) ? a.mvSearch : 'native',
    fallback: !!a.fallback,
    indicator: !!a.indicator
  };
}

/** 启用 AFMF 时 mpv 的日志路径，用于读取 amf_frc 初始化失败的真实错误。 */
function amdFrcLogPath() {
  return path.join(DATA_DIR, 'mpv-amdfrc.log');
}

/** 从本次 mpv 日志尾部提取与 amf_frc / D3D11 初始化相关的错误行。 */
function readAmdFrcLogError() {
  try {
    const file = amdFrcLogPath();
    if (!fs.existsSync(file)) return '';
    const st = fs.statSync(file);
    if (!st.size) return '';
    const size = Math.min(st.size, 128 * 1024);
    const buf = Buffer.alloc(size);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, size, st.size - size); } finally { fs.closeSync(fd); }
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    const relevant = [];
    for (let i = lines.length - 1; i >= 0 && relevant.length < 3; i--) {
      const s = lines[i].trim();
      if (!s) continue;
      if (/Configuration:|List of enabled features|Command line options|Setting option|Run command:|libavfilter\s+\d/i.test(s)) continue;
      if (!/\[(?:e|f)\]|amf|AMF|frc|FRC|d3d11|Failed|failed|Unsupported|unsupported|Unable|unable/i.test(s)) continue;
      const m = s.match(/^\[\s*[\d.]+\]\[([a-z])\]\[([^\]]+)\]\s*(.*)$/i);
      const msg = m ? `${m[2]}: ${m[3]}` : s;
      const clean = msg.replace(/\s+/g, ' ').trim();
      if (!clean || relevant.includes(clean)) continue;
      relevant.unshift(clean);
    }
    return relevant.join('；').slice(0, 320);
  } catch (e) {
    return '';
  }
}

/** 把 amf_frc 的底层错误翻译成用户能照着处理的提示。 */
function describeAmdFrcFailure(detail) {
  const d = String(detail || '');
  if (/Failed to load AMF library|amfrt|AMF library/i.test(d)) {
    return '未找到 AMD AMF 运行时（amfrt64.dll）。请安装完整版 AMD 驱动（Radeon Software / Adrenalin），不要使用 Windows 自动更新安装的基础驱动或“仅驱动”安装';
  }
  if (/unsupported|not supported|not compatible|Failed to create|hwdevice|d3d11va-zero-copy/i.test(d)) {
    return '当前 AMD 显卡/驱动未能完成 D3D11 硬件帧处理；请确认显卡支持 AFMF（Radeon RX 6000/7000/9000 等较新型号）、已安装完整 Adrenalin 驱动，并且没有被其他程序占用或禁用相关 AMD 功能';
  }
  return '需要支持 AFMF 的 AMD 显卡与完整驱动（Radeon Software / Adrenalin），并使用 AMD 显卡进行 D3D11 渲染';
}

/** 生成 amf_frc 滤镜参数（只写非默认项，避免配置噪音）。 */
function amdFrcFilterSpec(video) {
  const c = amdFrcConfig(video);
  const params = [];
  if (c.profile !== 'auto') params.push('profile=' + c.profile);
  if (c.mvSearch !== 'native') params.push('mv-search=' + c.mvSearch);
  if (c.fallback) params.push('fallback=yes');
  if (c.indicator) params.push('indicator=yes');
  return params.length ? `amf_frc=${params.join(':')}` : 'amf_frc';
}

/** 用户是否在外部视频滤镜链里手写了 amf_frc（与专用开关重复，且 idle 时挂载会在加载文件时黑屏）。 */
function hasAmfFrcSpec(chain) {
  return splitTopLevelFilters(chain).some(part => /^(?:@[^:]+:)?amf_frc(?:=|$)/i.test(String(part || '').trim()));
}

/** 检查指定 mpv.exe 是否带 amf_frc 滤镜（0.42+ 才有；外置旧内核可能没有）。 */
const mpvAmfSupportCache = new Map();
function mpvSupportsAmfFrc(exe) {
  try {
    if (!exe || !fs.existsSync(exe)) return false;
    const st = fs.statSync(exe);
    const key = `${exe}|${st.size}|${st.mtimeMs}`;
    if (mpvAmfSupportCache.has(key)) return mpvAmfSupportCache.get(key);
    const r = spawnSync(exe, ['--no-config', '--vf=help'], { timeout: 6000, windowsHide: true, encoding: 'utf8' });
    const text = `${(r && r.stdout) || ''}\n${(r && r.stderr) || ''}`;
    const ok = /^\s*amf_frc\s+AMD Frame Rate Conversion filter/m.test(text);
    mpvAmfSupportCache.set(key, ok);
    return ok;
  } catch (e) {
    return false;
  }
}

/** 列出 mpv（libplacebo / DXGI）实际能看到的 D3D11 适配器，返回 vendor 与精确 description。 */
function listDxgiAdapters(exe) {
  try {
    if (!exe || !fs.existsSync(exe)) return [];
    const r = spawnSync(exe, [
      '--no-config', '--vo=gpu-next', '--gpu-api=d3d11', '--d3d11-adapter=help', '--idle=yes', '--msg-level=all=info'
    ], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
    const text = `${(r && r.stdout) || ''}\n${(r && r.stderr) || ''}`;
    const out = [];
    const seen = new Set();
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/Adapter\s+\d+:\s*vendor:\s*(\d+),\s*description:\s*(.+?)\s*$/i);
      if (!m) continue;
      const vendor = Number(m[1]);
      const description = m[2].trim();
      const key = `${vendor}|${description}`;
      if (!description || seen.has(key)) continue;
      seen.add(key);
      out.push({ vendor, description });
    }
    return out;
  } catch (e) {
    return [];
  }
}

/** 多 AMD 显卡时优先选独显（RX / PRO 命名），避免默认选中不支持 AFMF 的老核显。 */
function amdAdapterRank(name) {
  const s = String(name || '');
  let score = 0;
  if (/\bRX\s*\d{3,4}\b/i.test(s) || /\bRadeon\s+PRO\b/i.test(s) || /\bFirePro\b/i.test(s)) score += 10;
  if (/\(TM\)\s*RX\s*\d/i.test(s)) score += 6;
  if (/\b(?:Graphics|Vega|R[579]\s|RX\s*(?:4|5)\d\d)\b/i.test(s) && !/\bRX\s*(?:6|7|8|9)\d\d/i.test(s)) score -= 4;
  return score;
}

/**
 * 检测本机 mpv 实际可用的 AMD 显卡：直接用 mpv 自己的 D3D11 DXGI 枚举
 * （`--d3d11-adapter=help`），拿到与 `--d3d11-adapter=<name>` 完全一致的 description 与 vendor。
 * 之前通过 PowerShell/WMI 取显卡名再拼 `--d3d11-adapter`，名称与 DXGI description 不一致
 * （或 PowerShell 被策略/编码影响）时，混合显卡机器会选错适配器或误判不可用。
 */
function getAmdSupportInfo(force, exeOverride) {
  const fakeName = process.env.MPVQ_TEST_FAKE_AMD;
  const exe = exeOverride || platformMpv();
  const filterAvailable = mpvSupportsAmfFrc(exe);
  if (fakeName) {
    const name = fakeName === '1' ? 'AMD Radeon RX 7900 XTX' : fakeName;
    return {
      at: Date.now(),
      exe,
      hardware: [{ name, pnp: 'PCI\\VEN_1002' }],
      adapters: [{ name, pnp: 'PCI\\VEN_1002' }],
      detected: [name],
      reason: '',
      filterAvailable,
      fake: true
    };
  }
  if (!force && amdAdapterCache && amdAdapterCache.exe === exe && Date.now() - amdAdapterCache.at < 30000) {
    // 每次刷新 filterAvailable（可能有缓存，开销极小），适配器列表用 30 秒缓存。
    return { ...amdAdapterCache, filterAvailable };
  }
  const info = { at: Date.now(), exe, hardware: [], adapters: [], detected: [], reason: '', filterAvailable };
  if (process.platform !== 'win32') {
    info.reason = 'AMD 插帧（AFMF）仅支持 Windows';
    amdAdapterCache = info;
    return info;
  }
  const dxgi = listDxgiAdapters(exe);
  info.detected = dxgi.map(a => a.description);
  const amd = dxgi
    .filter(a => a.vendor === 0x1002 && !/Microsoft|Basic Render|Remote Display/i.test(a.description))
    .map(a => ({ name: a.description, pnp: 'PCI\\VEN_1002', vendor: a.vendor }))
    .sort((a, b) => amdAdapterRank(b.name) - amdAdapterRank(a.name));
  info.adapters = amd;
  info.hardware = amd.slice();
  if (!dxgi.length) {
    info.reason = '无法读取 D3D11 显卡列表（mpv 内核未能枚举到任何 DXGI 适配器）。请检查显卡驱动是否正常，或改用随包 64 位 mpv 内核';
  } else if (!amd.length) {
    const shown = Array.from(new Set(info.detected)).join('、');
    info.reason = `当前 D3D11 未检测到 AMD 显卡驱动（mpv 可见的适配器：${shown}）。仅检测到非 AMD 适配器时通常是未安装完整 AMD 驱动（Radeon Software / Adrenalin），或系统正在使用 Microsoft 基本显示适配器`;
  }
  amdAdapterCache = info;
  return info;
}

/** 组合最终生效的音频滤镜链：外部音频滤镜在前，响度归一化在后。 */
function composeAudioFilterChain(external, audio) {
  const parts = [];
  const ext = String((external && external.audioFilters) || '').trim();
  if (ext) parts.push(ext);
  if (audio && audio.volumeNormalize) parts.push(LOUDNORM_FILTER);
  return parts.join(',');
}

/** 按顶层逗号拆分 mpv 滤镜链（忽略 [] 内与引号内的逗号）。 */
function splitTopLevelFilters(chain) {
  const text = String(chain || '').trim();
  if (!text) return [];
  const parts = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < text.length) { cur += text[++i]; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '[' || c === '(') { depth++; cur += c; continue; }
    if (c === ']' || c === ')') { if (depth > 0) depth--; cur += c; continue; }
    if (c === ',' && depth === 0) { if (cur.trim()) parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** 给滤镜链里的每个滤镜加上本播放器管理的唯一标签，便于之后精确移除且不影响用户的 mpv.conf 滤镜。 */
function labelFilterParts(parts, kind, gen) {
  const out = [];
  parts.forEach((raw, i) => {
    // 去掉用户自带的 @label: 前缀，统一换成管理标签（避免与 mpv.conf / 脚本标签冲突）。
    const spec = String(raw || '').trim().replace(/^@[^:]+:/, '').trim();
    if (spec) out.push({ label: `mpvq_${kind}_${gen}_${i}`, spec });
  });
  return out;
}

function isAmfFrcSpec(spec) { return /^amf_frc(?:=|$)/i.test(String(spec || '').trim()); }
function isD3d11FormatSpec(spec) { return /^format=d3d11$/i.test(String(spec || '').trim()); }

/** 读取 mpv 实际生效的 vf 列表；某些版本/时机读取失败时当作空列表，调用方只做保守处理。 */
async function readMpvVfEntries() {
  if (!mpv || !mpv.ready) return [];
  try {
    const list = await mpv.getProperty('vf');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function vfEntryName(entry) { return String((entry && (entry.name || entry.filter)) || '').toLowerCase(); }
function vfEntryIsAmf(entry) { return /^amf_frc(?::|=|$)/i.test(vfEntryName(entry)); }
function vfEntryIsFormat(entry) { return vfEntryName(entry) === 'format'; }
function isManagedVfLabel(label) { return /^mpvq_vf_/i.test(String(label || '')); }

/**
 * 移除一组受管视频滤镜标签。
 * 顺序很关键：必须先移除 amf_frc，再移除 format=d3d11，最后移除其它滤镜。
 * 若先移除 format=d3d11，链里剩下的 amf_frc 会突然收到软件帧并重初始化失败，
 * 可能导致整条滤镜链更新失败、旧 amf_frc 残留，后续再追加新实例就出现多层插帧叠加。
 */
async function removeManagedVfLabels(labels) {
  if (!mpv || !mpv.ready) return;
  const unique = Array.from(new Set((labels || []).filter(Boolean)));
  if (!unique.length) return;
  const actual = await readMpvVfEntries();
  const actualByLabel = new Map(actual.map(e => [String(e.label || ''), e]));
  const trackedByLabel = new Map(managedFilterState.vfItems.map(it => [it.label, it]));
  const rankOf = label => {
    const e = actualByLabel.get(label);
    const it = trackedByLabel.get(label);
    if ((e && vfEntryIsAmf(e)) || (it && isAmfFrcSpec(it.spec))) return 0;
    if ((e && vfEntryIsFormat(e)) || (it && isD3d11FormatSpec(it.spec))) return 1;
    return 2;
  };
  const ordered = unique.slice().sort((a, b) => rankOf(a) - rankOf(b));
  for (const label of ordered) {
    await mpv.command('vf', 'remove', '@' + label).catch(() => {});
  }
}

/** 轮询确认 mpv 实际链里已经没有旧的受管 vf 标签；给移除后的链重建留一点落定时间。 */
async function waitManagedVfCleared(keepLabels = []) {
  const keep = new Set(keepLabels);
  for (let pass = 0; pass < 5; pass++) {
    const actual = await readMpvVfEntries();
    const left = actual.filter(e => isManagedVfLabel(e.label) && !keep.has(String(e.label)));
    if (!left.length) return true;
    if (pass < 4) await new Promise(res => setTimeout(res, 60));
  }
  return false;
}

/** 判断“键相同、理论无需重建”的视频链是否与 mpv 实际链不一致（旧实例残留或重复）。 */
async function vfChainNeedsRepair(parts) {
  const actual = await readMpvVfEntries();
  const managed = actual.filter(e => isManagedVfLabel(e.label));
  const amfEntries = actual.filter(vfEntryIsAmf);
  const wantAmf = parts.some(isAmfFrcSpec);
  if (wantAmf) {
    if (amfEntries.length !== 1) return true;
    if (!isManagedVfLabel(amfEntries[0].label)) return true;
    const wantFormat = parts.some(isD3d11FormatSpec);
    const hasFormat = managed.some(vfEntryIsFormat);
    if (wantFormat !== hasFormat) return true;
    // 受管滤镜数量应与预期一致（允许用户手动加的未受管滤镜存在）。
    return managed.length !== parts.filter(p => !isAmfFrcSpec(p) && !isD3d11FormatSpec(p)).length + (wantFormat ? 1 : 0) + 1;
  }
  // 未启用 amf_frc 时，链里不应残留任何受管 amf_frc。
  if (amfEntries.some(e => isManagedVfLabel(e.label))) return true;
  return managed.length !== parts.length;
}

/** 原子替换某一类（vf/af）由播放器管理的滤镜链；失败回滚，绝不让 mpv 留下重复的 amf_frc。 */
async function applyManagedFilterChain(kind, parts) {
  if (!mpv || !mpv.ready) return;
  if (!Array.isArray(parts)) parts = splitTopLevelFilters(parts);
  const gen = ++managedFilterState.gen;
  const specs = labelFilterParts(parts, kind, gen);
  if (kind !== 'vf') {
    let oldLabels = managedFilterState.afLabels.slice();
    const added = [];
    try {
      for (const it of specs) {
        await mpv.command('af', 'add', `@${it.label}:${it.spec}`);
        added.push(it.label);
      }
    } catch (e) {
      for (const label of added) await mpv.command('af', 'remove', '@' + label).catch(() => {});
      throw e;
    }
    for (const label of oldLabels) await mpv.command('af', 'remove', '@' + label).catch(() => {});
    managedFilterState.afLabels = specs.map(s => s.label);
    return;
  }

  const actual = await readMpvVfEntries();
  const actualManagedLabels = actual.map(e => String(e.label || '')).filter(isManagedVfLabel);
  const trackedLabels = managedFilterState.vfLabels.slice();
  const newLabels = specs.map(s => s.label);
  const staleLabels = Array.from(new Set([...actualManagedLabels, ...trackedLabels]))
    .filter(label => !newLabels.includes(label));
  const newHasAmf = specs.some(it => isAmfFrcSpec(it.spec));

  if (newHasAmf) {
    // 用户自己写在 mpv.conf/脚本里的未受管 amf_frc 不能动，也不能在旁边再叠一个。
    const unmanagedAmf = actual.filter(e => vfEntryIsAmf(e) && !isManagedVfLabel(e.label));
    if (unmanagedAmf.length) {
      throw new Error('检测到未受播放器管理的 amf_frc 滤镜（请检查 mpv.conf 并移除），已取消重复挂载');
    }
    // 含 amf_frc 的链统一做干净重建：先彻底清掉所有旧受管滤镜并确认 mpv 实际链已清空，
    // 再按顺序追加 format=d3d11（如需）和唯一一个 amf_frc。
    if (staleLabels.length) {
      await removeManagedVfLabels(staleLabels);
      const cleared = await waitManagedVfCleared([]);
      if (!cleared) {
        const left = await readMpvVfEntries();
        const leftCount = left.filter(e => isManagedVfLabel(e.label) && vfEntryIsAmf(e)).length;
        throw new Error(`旧的 amf_frc 滤镜未能移除（残留 ${leftCount} 个），已拒绝重复挂载`);
      }
    }
    const beforeAdd = await readMpvVfEntries();
    const amfLeft = beforeAdd.filter(e => isManagedVfLabel(e.label) && vfEntryIsAmf(e));
    if (amfLeft.length) {
      throw new Error(`旧的 amf_frc 滤镜仍存在（${amfLeft.length} 个），已拒绝重复挂载`);
    }
    const added = [];
    try {
      for (const it of specs) {
        await mpv.command('vf', 'add', `@${it.label}:${it.spec}`);
        added.push(it.label);
      }
    } catch (e) {
      for (const label of added) await mpv.command('vf', 'remove', '@' + label).catch(() => {});
      throw e;
    }
    let amfCount = -1;
    for (let pass = 0; pass < 4; pass++) {
      const finalVf = await readMpvVfEntries();
      amfCount = finalVf.filter(vfEntryIsAmf).length;
      if (amfCount === 1) break;
      if (pass < 3) await new Promise(res => setTimeout(res, 50));
    }
    if (amfCount !== 1) {
      for (const label of added) await mpv.command('vf', 'remove', '@' + label).catch(() => {});
      throw new Error(`amf_frc 滤镜链数量异常（实际 ${amfCount} 个），已回滚本次挂载`);
    }
    managedFilterState.vfLabels = newLabels;
    managedFilterState.vfItems = specs.map(s => ({ label: s.label, spec: s.spec }));
    return;
  }

  // 普通视频链：先加新滤镜再移除旧标签，避免外部滤镜切换时画面短暂中断。
  // 旧标签取实际链与记录状态的并集，纠正之前可能出现的状态漂移。
  const added = [];
  try {
    for (const it of specs) {
      await mpv.command('vf', 'add', `@${it.label}:${it.spec}`);
      added.push(it.label);
    }
  } catch (e) {
    for (const label of added) await mpv.command('vf', 'remove', '@' + label).catch(() => {});
    throw e;
  }
  if (staleLabels.length) {
    await removeManagedVfLabels(staleLabels);
    const actualAfter = await readMpvVfEntries();
    const leftover = actualAfter
      .map(e => String(e.label || ''))
      .filter(label => isManagedVfLabel(label) && !newLabels.includes(label));
    if (leftover.length) await removeManagedVfLabels(leftover);
  }
  managedFilterState.vfLabels = newLabels;
  managedFilterState.vfItems = specs.map(s => ({ label: s.label, spec: s.spec }));
}

/** 临时挂载再移除滤镜，用于保存前校验；不改动当前正在使用的标签链。 */
async function testManagedFilterParts(kind, parts) {
  if (!mpv || !mpv.ready) return;
  const gen = ++managedFilterState.gen;
  const specs = labelFilterParts(parts, 'test_' + kind, gen);
  const added = [];
  try {
    for (const it of specs) {
      await mpv.command(kind, 'add', `@${it.label}:${it.spec}`);
      added.push(it.label);
    }
  } catch (e) {
    for (const label of added) await mpv.command(kind, 'remove', '@' + label).catch(() => {});
    throw e;
  }
  for (const label of added) await mpv.command(kind, 'remove', '@' + label).catch(() => {});
}

/** 把 external 滤镜 + AMD 插帧 + 响度归一化同步到 mpv；值没变化时跳过，保留 mpv.conf 里的基础滤镜。 */
async function applyFiltersToMpv(external, audio, video, amdOpts, options = {}) {
  if (!mpv || !mpv.ready) return;
  if (!options.skipVideo) {
    const vParts = splitTopLevelFilters(external && external.videoFilters);
    if (amdOpts && amdOpts.enabled && amdOpts.spec) {
      if (amdOpts.upload) vParts.push('format=d3d11');
      vParts.push(amdOpts.spec);
    }
    const vfKey = JSON.stringify(vParts);
    let needApply = vfKey !== managedFilterState.vfKey;
    if (!needApply) {
      // 键没变也要核对 mpv 实际链：之前失败清理遗留的受管标签（amf_frc/format=d3d11）或重复 amf_frc，
      // 即使当前配置已不再包含它们也必须发现并重建，避免旧标签长期残留。
      needApply = await vfChainNeedsRepair(vParts);
    }
    if (needApply) {
      await applyManagedFilterChain('vf', vParts);
      managedFilterState.vfKey = vfKey;
    }
  }
  const afChain = composeAudioFilterChain(external, audio);
  if (afChain !== managedFilterState.afKey) {
    await applyManagedFilterChain('af', splitTopLevelFilters(afChain));
    managedFilterState.afKey = afChain;
  }
}

function scheduleAmdFrcSync(delay, showToast) {
  if (amdFrcSyncTimer) { clearTimeout(amdFrcSyncTimer); amdFrcSyncTimer = null; }
  amdFrcSyncTimer = setTimeout(() => {
    amdFrcSyncTimer = null;
    queueAmdFrcSync(!!showToast).catch(() => {});
  }, Math.max(0, Number(delay) || 0));
}

function queueAmdFrcSync(showToast) {
  const run = filterApplyQueue.then(() => syncAmdFrcNow(!!showToast));
  filterApplyQueue = run.catch(() => {});
  return run;
}

/**
 * 同步 AMD AFMF 滤镜（amf_frc）。
 * 关键：只能在视频文件真正加载后动态追加；在 idle 时挂载 amf_frc 会延迟到首帧初始化，
 * 初始化失败会让 mpv 丢弃视频轨（黑屏无画面）。这里失败会立刻退回普通滤镜链并提示。
 */
async function syncAmdFrcNow(showToast) {
  if (!mpv || !mpv.ready) return;
  const s = config.get();
  const ext = s.external || {};
  const cfg = amdFrcConfig(s.video);
  if (!cfg.enabled) {
    await applyFiltersToMpv(ext, s.audio, s.video, null).catch(() => {});
    amdFrcRuntime = { state: 'off', error: '', filter: '', upload: false };
    amdFrcLastFailureToast = '';
    amdFrcPendingNotice = false;
    return;
  }
  const [loadedPath, tracks, hwcur] = await Promise.all([
    mpv.getProperty('path').catch(() => null),
    mpv.getProperty('track-list').catch(() => null),
    mpv.getProperty('hwdec-current').catch(() => null)
  ]);
  const hasVideo = Array.isArray(tracks) && tracks.some(t => t && t.type === 'video' && t.selected);
  const spec = amdFrcFilterSpec(s.video);
  if (fileLoading || !loadedPath || !hasVideo) {
    // 文件加载中或纯音频文件：保留已有滤镜链（尤其不要反复拆装正在工作的 amf_frc），
    // 只同步音频链；等文件真正加载完成后再由 file-loaded 的同步精确处理视频链。
    await applyFiltersToMpv(ext, s.audio, s.video, null, { skipVideo: true }).catch(() => {});
    amdFrcRuntime = { state: 'pending', error: '', filter: spec, upload: false };
    return;
  }
  const hw = String(hwcur || '').toLowerCase();
  // 只有确认当前确实在用 d3d11va 硬解直通时才不插入 format=d3d11；
  // hwdec-current 尚未确定、软解或回退到其它解码方式时一律走 D3D11 上传帧，
  // 之后若监听 hwdec-current 发现变成 d3d11va，会自动再切回直通路径。
  const upload = hw !== 'd3d11va';
  try {
    await applyFiltersToMpv(ext, s.audio, s.video, { enabled: true, upload, spec });
    amdFrcRuntime = { state: 'active', error: '', filter: spec, upload };
    const wasFailed = amdFrcLastFailureToast !== '';
    amdFrcLastFailureToast = '';
    if (showToast || amdFrcPendingNotice) {
      amdFrcPendingNotice = false;
      notifyUI('toast', { text: `AMD 插帧已生效（${spec}${upload ? '，D3D11 上传帧' : '，D3D11VA 直通'}）`, ms: 3000 });
    }
    if (wasFailed || showToast) notifyUI('amd-frc-status', getRenderStatus().amdFrc);
  } catch (e) {
    await new Promise(res => setTimeout(res, 80));
    let detail = readAmdFrcLogError();
    // mpv 的日志写入是异步的，失败后短暂重试几次，避免偶发读不到最后一行错误。
    for (let i = 0; i < 6 && !detail; i++) {
      await new Promise(res => setTimeout(res, 80));
      detail = readAmdFrcLogError();
    }
    let raw = String((e && e.message) || e || '').replace(/^error:\s*/i, '').trim();
    if (!raw || /^error running command:?$/i.test(raw)) raw = detail || 'amf_frc 滤镜初始化失败';
    else if (detail && !raw.includes(detail)) raw = `${raw}（${detail}）`;
    const errText = `${raw}。${describeAmdFrcFailure(detail || raw)}`;
    // 失败立刻退回只有外部滤镜的链路，绝不能留下 amf_frc 导致无画面。
    await applyFiltersToMpv(ext, s.audio, s.video, null).catch(() => {});
    amdFrcRuntime = { state: 'failed', error: errText, filter: spec, upload };
    const key = `${spec}|${upload}`;
    const shouldNotify = amdFrcPendingNotice || amdFrcLastFailureToast !== key;
    amdFrcPendingNotice = false;
    amdFrcLastFailureToast = key;
    if (shouldNotify) {
      const reasonShort = detail || describeAmdFrcFailure(detail || raw);
      notifyUI('toast', { text: `AMD 插帧初始化失败，已自动回退为普通播放。原因：${reasonShort}`, ms: 6200 });
      notifyUI('amd-frc-status', getRenderStatus().amdFrc);
    }
    if (isDev) console.warn('[mpv] AMD FRC failed:', errText);
  }
}

/**
 * 校验高级页里的自定义目录：保存前实际尝试创建，避免写入一个启动后无法使用甚至导致回退的路径。
 * prev 为已保存配置：只校验本次发生变化的目录，防止历史配置中的坏路径（移动盘弹出/网络盘断开）
 * 阻塞其它无关设置的保存。
 */
function validateAdvancedPaths(candidate, prev) {
  const adv = (candidate && candidate.advanced) || {};
  const prevAdv = (prev && prev.advanced) || {};
  const norm = v => (v === undefined || v === null ? '' : String(v).trim());
  const check = (raw, label, requiredDirs) => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') return `${label}必须是文本`;
    const value = raw.trim();
    if (!value) return null;
    if (/[\u0000-\u001f]/.test(value)) return `${label}包含非法控制字符`;
    if (value.length > 1000) return `${label}路径过长（最多 1000 个字符）`;
    try {
      fs.mkdirSync(value, { recursive: true });
      for (const dir of (Array.isArray(requiredDirs) ? requiredDirs : [requiredDirs])) {
        if (dir) fs.mkdirSync(path.join(value, dir), { recursive: true });
      }
      if (!fs.statSync(value).isDirectory()) return `${label}不是有效目录：${value}`;
    } catch (e) {
      return `${label}无效或无法创建：${value}`;
    }
    return null;
  };
  if (!prev || norm(adv.screenshotDir) !== norm(prevAdv.screenshotDir)) {
    const shotErr = check(adv.screenshotDir, '截图目录', []);
    if (shotErr) return shotErr;
  }
  const useCfg = !!adv.useSystemMpvConfig;
  const cfgChanged = !prev || useCfg !== !!prevAdv.useSystemMpvConfig || norm(adv.mpvConfigDir) !== norm(prevAdv.mpvConfigDir);
  if (useCfg && cfgChanged) {
    const confErr = check(adv.mpvConfigDir, 'mpv 配置目录', ['watch_later', 'scripts']);
    if (confErr) return confErr;
  }
  return null;
}

/**
 * 规整并校验 external 设置；返回错误文案，合法时返回 null。会就地清理首尾空白。
 * prev 为已保存配置：外部内核的可执行性只在路径变化时探测，AMD 硬件支持只在插帧配置/内核变化时探测，
 * 避免驱动临时不可用时连带阻塞音量、主题等无关设置的保存。
 */
function validateExternalSettings(candidate, prev) {
  const ext = candidate.external || (candidate.external = {});
  const prevExt = (prev && prev.external) || {};
  const normCore = v => String(v === undefined || v === null ? '' : v).replace(/^"|"$/g, '').trim();
  let corePath = ext.corePath === undefined || ext.corePath === null ? '' : ext.corePath;
  if (typeof corePath !== 'string') return '外部 mpv 内核路径必须是文本';
  corePath = normCore(corePath);
  const coreChanged = !prev || normCore(prevExt.corePath) !== corePath;
  if (coreChanged) {
    if (/[\u0000-\u001f]/.test(corePath)) return '外部 mpv 内核路径包含非法控制字符';
    if (corePath.length > 1000) return '外部 mpv 内核路径过长（最多 1000 个字符）';
    if (corePath) {
      if (!path.isAbsolute(corePath)) return '外部 mpv 内核路径必须是绝对路径';
      if (!/\.exe$/i.test(corePath)) return '外部 mpv 内核必须是 .exe 文件';
      let stat = null;
      try { stat = fs.statSync(corePath); } catch (e) { return '找不到外部 mpv 内核文件：' + corePath; }
      if (!stat.isFile()) return '外部 mpv 内核路径不是文件：' + corePath;
      try {
        const out = execFileSync(corePath, ['--no-config', '--version'], {
          timeout: 8000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
        });
        if (!/mpv\b/i.test(out || '')) return '所选程序不是有效的 mpv 内核';
      } catch (e) {
        const msg = String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 160);
        return '无法运行外部 mpv 内核：' + msg;
      }
    }
  }
  ext.corePath = corePath;
  for (const key of ['videoFilters', 'audioFilters']) {
    let v = ext[key] === undefined || ext[key] === null ? '' : ext[key];
    if (typeof v !== 'string') return (key === 'videoFilters' ? '外部视频滤镜' : '外部音频滤镜') + '必须是文本';
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) return '滤镜参数包含非法控制字符';
    v = v.replace(/[\r\n]+/g, ' ').trim();
    if (v.length > 2000) return '滤镜链过长（最多 2000 个字符）';
    ext[key] = v;
  }
  for (const key of ['videoDecoder', 'audioDecoder']) {
    let v = ext[key] === undefined || ext[key] === null ? '' : ext[key];
    if (typeof v !== 'string') return '外部解码器列表必须是文本';
    v = v.trim();
    if (v && !EXTERNAL_DECODER_RE.test(v)) return '解码器名称格式无效，应为逗号分隔的名称，例如 h264,hevc,av1';
    if (v.length > 500) return '解码器列表过长（最多 500 个字符）';
    ext[key] = v.split(',').map(x => x.trim()).filter(Boolean).join(',');
  }
  ext.vo = ext.vo === undefined || ext.vo === null ? '' : String(ext.vo);
  if (!EXTERNAL_VO_VALUES.includes(ext.vo)) {
    // 兼容旧配置中历史遗留的 d3d11 值。
    if (ext.vo === 'd3d11') ext.vo = 'direct3d';
    else return '不支持的视频渲染器：' + ext.vo;
  }
  ext.gpuApi = ext.gpuApi || 'auto';
  ext.gpuContext = ext.gpuContext || 'auto';
  if (!EXTERNAL_GPU_API_VALUES.includes(ext.gpuApi)) return '不支持的 GPU 接口：' + ext.gpuApi;
  if (!EXTERNAL_GPU_CONTEXT_VALUES.includes(ext.gpuContext)) return '不支持的 GPU 上下文：' + ext.gpuContext;
  if (!EXTERNAL_GPU_PAIRS.has(`${ext.gpuApi}|${ext.gpuContext}`)) {
    return `GPU 接口（${ext.gpuApi}）与上下文（${ext.gpuContext}）不匹配；可用组合：自动+自动、d3d11+d3d11、vulkan+winvk、opengl+win、vulkan+displayvk`;
  }
  // —— AMD 插帧（AFMF / amf_frc）配置规整与前置校验 ——
  const video = candidate.video || (candidate.video = {});
  const amd = video.amdFrc || (video.amdFrc = {});
  amd.enabled = !!amd.enabled;
  if (!AMD_FRC_PROFILES.includes(amd.profile)) amd.profile = 'auto';
  if (!AMD_FRC_MV_SEARCH.includes(amd.mvSearch)) amd.mvSearch = 'native';
  amd.fallback = !!amd.fallback;
  amd.indicator = !!amd.indicator;
  if (hasAmfFrcSpec(ext.videoFilters)) {
    return '「视频滤镜链」中不能手动填写 amf_frc（会与 AMD 插帧开关冲突，且在未加载视频时挂载可能让播放无画面）。请清空它，改用「画面 → AMD 显卡插帧（AFMF）」开关';
  }
  const amdChanged = !prev || coreChanged ||
    JSON.stringify(amdFrcConfig(prev && prev.video)) !== JSON.stringify(amdFrcConfig(candidate.video));
  if (amd.enabled && amdChanged) {
    const exeForAmf = corePath && fs.existsSync(corePath) ? corePath : platformMpv();
    // 强制刷新：用户可能刚切换了 mpv 内核，不能用旧内核的缓存结果。
    const info = getAmdSupportInfo(true, exeForAmf);
    if (!info.adapters.length) {
      return '无法启用 AMD 插帧（AFMF）：' + (info.reason || '未检测到可用的 AMD 显卡驱动') +
        '。请先安装支持 AFMF 的 AMD 显卡驱动（Radeon Software / Adrenalin）；当前不会保存一个不生效的开关';
    }
    if (!mpvSupportsAmfFrc(exeForAmf)) {
      return '当前 mpv 内核不支持 AMD 插帧滤镜 amf_frc；请使用随包 64 位内核或更新外置 mpv.exe（需 mpv 0.42 及以上）';
    }
  }
  return null;
}

/** 在保存前让 mpv 实际解析一次变更的外部滤镜，失败则回滚并返回错误；不打扰正在运行的基础链。 */
async function validateExternalFiltersInMpv(candidate) {
  if (!mpv || !mpv.ready) return null;
  const current = config.get();
  const run = filterApplyQueue.then(async () => {
    try {
      const candVf = String((candidate.external && candidate.external.videoFilters) || '').trim();
      const curVf = String((current.external && current.external.videoFilters) || '').trim();
      if (candVf !== curVf) await testManagedFilterParts('vf', splitTopLevelFilters(candVf));
      const candAf = composeAudioFilterChain(candidate.external, candidate.audio);
      const curAf = composeAudioFilterChain(current.external, current.audio);
      if (candAf !== curAf) await testManagedFilterParts('af', splitTopLevelFilters(candAf));
      return null;
    } catch (e) {
      const raw = String((e && e.message) || e || '').replace(/^error:\s*/i, '').trim();
      const detail = /error running command/i.test(raw) ? 'mpv 拒绝该滤镜（滤镜名或参数无效）'
        : (/unsupported format/i.test(raw) ? '滤镜格式无效' : raw);
      return '外部滤镜无效（请检查 mpv 滤镜语法）' + (detail ? '：' + detail : '');
    }
  });
  filterApplyQueue = run.catch(() => {});
  return run;
}

// ---------- 自动更新 ----------
function notifyUpdate(type, data) {
  const send = w => { if (w && !w.isDestroyed()) w.webContents.send('update-event', type, data); };
  send(mainWindow);
  send(settingsWindow);
}

/** 检测更新（可被自动检查与手动按钮共用）。silent 为真时不弹失败提示。 */
async function checkForUpdates(silent) {
  if (updateBusy) return updateInfo;
  try {
    const info = await updater.checkUpdate(app.getVersion(), process.arch);
    updateInfo = info;
    notifyUpdate('checked', info);
    if (info.available) notifyUpdate('available', info);
    return info;
  } catch (e) {
    const err = { error: e && e.message ? e.message : String(e) };
    notifyUpdate('error', err);
    if (!silent) dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '检查更新失败', message: '无法连接到更新服务器，请稍后重试。', detail: err.error, buttons: ['确定']
    }).catch(() => {});
    return { available: false, error: err.error };
  }
}

/** 供渲染层读取当前更新状态。 */
function updateState() {
  const last = updater.readStatus();
  return {
    current: app.getVersion(),
    arch: process.arch,
    busy: updateBusy || updatePreparing,
    info: updateInfo,
    lastResult: last && last.phase ? last : null,
    history: updater.readHistory()
  };
}

/** 下载并解压更新包到暂存目录，返回是否就绪。 */
async function prepareUpdate() {
  if (updateBusy || updatePreparing) return { ok: false, error: '更新正在进行中' };
  updatePreparing = true;
  try {
    const info = updateInfo || await checkForUpdates(true);
    if (!info) return { ok: false, error: '检查更新失败' };
    if (info.error) return { ok: false, error: info.error };
    if (!info.available || !info.asset) {
      return { ok: false, error: info.hasAsset === false ? '当前版本没有可用的安装包' : '当前已是最新版本' };
    }
    updateBusy = true;
    notifyUpdate('progress', { phase: 'prepare', percent: 0 });
    try {
      const dir = await updater.prepare(info.version, info.asset, process.arch, p => notifyUpdate('progress', p));
      updateBusy = false;
      updater.writeStatus({ phase: 'staged', version: info.version, staging: dir });
      notifyUpdate('ready', { version: info.version });
      return { ok: true, version: info.version };
    } catch (e) {
      updateBusy = false;
      const err = e && e.message ? e.message : String(e);
      // 失败后清理半成品暂存目录与旧状态，避免退出时误把不完整目录当成待安装更新。
      try { fs.rmSync(updater.stagingDir(info.version, process.arch), { recursive: true, force: true }); } catch (e2) {}
      updater.clearStatus();
      notifyUpdate('error', { error: err });
      return { ok: false, error: err };
    }
  } finally {
    updatePreparing = false;
  }
}

// Electron 以 ELECTRON_RUN_AS_NODE 运行 helper 时仍需读取这些运行时文件。
const HELPER_RUNTIME_FILES = ['icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak'];

/**
 * 在临时目录准备一份独立的运行时副本（exe + 必需的 pak/快照/DLL + helper 脚本）。
 * 关键：helper 绝不能直接从安装目录运行——Electron 运行时会映射并锁定安装目录里的
 * icudtl.dat 等文件，导致 helper 想用新版本覆盖它们时 EBUSY，整个 OTA 必然失败回滚。
 */
function prepareHelperRuntime(appDir, helperSrc) {
  const runtimeDir = path.join(updater.UPDATE_ROOT, `helper-runtime-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    const exeName = path.basename(process.execPath);
    fs.copyFileSync(process.execPath, path.join(runtimeDir, exeName));
    for (const f of HELPER_RUNTIME_FILES) {
      const src = path.join(appDir, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(runtimeDir, f));
    }
    // 根目录下的 DLL 一并复制，保证 Node 模式的依赖齐全（复制失败的单个 DLL 可忽略）。
    try {
      for (const f of fs.readdirSync(appDir)) {
        if (!/\.dll$/i.test(f)) continue;
        try { fs.copyFileSync(path.join(appDir, f), path.join(runtimeDir, f)); } catch (e) {}
      }
    } catch (e) {}
    const helper = path.join(runtimeDir, 'updater-helper.js');
    fs.copyFileSync(helperSrc, helper);
    return { runtimeDir, exe: path.join(runtimeDir, exeName), helper };
  } catch (e) {
    try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch (e2) {}
    return null;
  }
}

/** 清理历史 helper 运行时副本（helper 退出后才能删干净，删除失败的留待下次启动再清）。 */
function cleanupHelperRuntimes() {
  try {
    for (const name of fs.readdirSync(updater.UPDATE_ROOT)) {
      if (!/^helper-runtime-/.test(name)) continue;
      try { fs.rmSync(path.join(updater.UPDATE_ROOT, name), { recursive: true, force: true }); } catch (e) {}
    }
  } catch (e) {}
}

/** 退出前拉起 helper：等主进程退出后替换文件并重启。 */
function launchUpdateHelper() {
  try {
    // 只认「已完整暂存」的状态：准备失败/半成品暂存目录绝不能进入替换流程。
    const status = updater.readStatus();
    if (!status || status.phase !== 'staged') return false;
    const version = status.version || '';
    if (!version || !updater.isStagingReady(version, process.arch)) return false;
    const dir = updater.stagingDir(version, process.arch);
    const helperSrc = app.isPackaged
      ? path.join(process.resourcesPath, 'updater-helper.js')
      : path.join(__dirname, 'updater-helper.js');
    const appDir = path.dirname(app.getPath('exe'));
    const exeName = path.basename(app.getPath('exe'));
    const rt = prepareHelperRuntime(appDir, helperSrc);
    const args = [rt ? rt.helper : helperSrc, appDir, dir, updater.STATUS_FILE, String(process.pid), exeName, updater.HISTORY_FILE];
    // 运行时副本准备失败时退回安装目录内的 exe（可能因文件占用而失败，但比不尝试好）。
    const child = spawn(rt ? rt.exe : process.execPath, args, {
      cwd: rt ? rt.runtimeDir : appDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      stdio: 'ignore'
    });
    // spawn 失败（文件被拦截/缺失）会异步触发 error 事件；不监听会成为未捕获异常。
    child.on('error', () => {});
    // 只有真正拉起 helper 后才把状态改为 installing；spawn 同步抛错时保留 staged，避免误报“安装中断”。
    updater.writeStatus({ phase: 'installing', version, from: app.getVersion() });
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 把设置应用到 mpv。
 * prev 为上一次已应用的设置快照：只有发生变化的项才会写入，避免「保存了任意设置」
 * 就把用户当前手动调过的音量/倍速重置回默认值。prev 为 null（或 force）时全部应用。
 */
function applySettingsToMpv(prev, force) {
  if (!mpv || !mpv.ready) return;
  const s = config.get();
  const p = prev || null;
  const changed = (getter) => !p || force || getter(p) !== getter(s);
  const set = (k, v) => mpv.setProperty(k, v).catch(() => {});

  // 音量与倍速：仅启动或对应设置被修改时应用。
  if (changed(x => x.playback.defaultVolume)) set('volume', s.playback.defaultVolume);
  if (changed(x => x.playback.speed)) set('speed', s.playback.speed);
  if (changed(x => x.playback.maxVolume)) set('volume-max', s.playback.maxVolume || 150);

  // keep-open 语义：
  // - 关闭「自动播放下一项」→ always：播完停在本文件，不自动跳下一项；
  // - 开启「自动播放下一项」→ 保持画面用 yes（列表里还有下一项就接着播），否则 no（播完退出或继续下一项）。
  const keepOpen = !s.playback.autoplayNext ? 'always' : (s.playback.keepOpen ? 'yes' : 'no');
  set('keep-open', keepOpen);
  const loopMode = s.playback.loopMode || 'off';
  set('loop-file', loopMode === 'one' ? 'inf' : 'no');
  set('loop-playlist', loopMode === 'all' ? 'inf' : 'no');
  // 续播记录统一由播放器在「停止/退出」时显式写入；让 mpv 自动保存
  // 会在片尾竞态写回位置，导致播完重开偶发续播而不是从头播放。
  set('save-position-on-quit', 'no');
  // 关闭「记住播放位置」后，mpv 自身也不能再自动读取历史 watch_later 记录；
  // 否则旧的续播位置仍会在打开文件时被套用（旧版本只做到停止时不写新记录）。
  set('resume-playback', s.playback.rememberPos !== false);
  // 启用 AMD 插帧时必须用 D3D11VA 帧喂给 amf_frc；若用户明确选「关闭」硬解，则保持软件解码并走 format=d3d11 上传路径。
  const amdOn = amdFrcConfig(s.video).enabled;
  const effectiveHwdec = amdOn && s.video.hwdec !== 'no' ? 'd3d11va' : s.video.hwdec;
  if (changed(x => x.video.hwdec) || changed(x => amdFrcConfig(x.video).enabled) || force) {
    set('hwdec', effectiveHwdec);
  }
  // vo 只能在启动时通过命令行参数指定（见 initMpv），运行中修改无效。
  set('keepaspect', s.video.keepaspect ? 'yes' : 'no');
  set('deinterlace', s.video.deinterlace ? 'yes' : 'no');
  set('screenshot-format', s.video.screenshotFormat);
  set('screenshot-directory', config.getScreenshotDir());
  set('sub-auto', s.subtitle.autoLoad ? 'fuzzy' : 'no');
  set('sub-font-size', s.subtitle.fontSize);
  set('sub-color', s.subtitle.color);
  set('sub-border-color', s.subtitle.borderColor);
  set('slang', s.subtitle.preferredLangs);
  set('sub-codepage', s.subtitle.encoding);
  if (changed(x => x.interface.showOsc)) {
    const full = isAlive(mainWindow) && mainWindow.isFullScreen();
    set('osc', full || s.interface.showOsc ? 'yes' : 'no');
  }
  set('cursor-autohide', s.interface.cursorAutoHide ? 1000 : 'no');
  set('audio-device', s.audio.audioDevice || 'auto');
  const channels = { '2': 'stereo', '6': '5.1', '8': '7.1', auto: 'auto' };
  set('audio-channels', channels[String(s.audio.channels)] || s.audio.channels);
  // 外部滤镜 / 解码器：保存时已由 validateExternalSettings 与 validateExternalFiltersInMpv 校验，
  // 这里只在值变化时写入，避免每保存一次设置就重建滤镜链或打断当前解码。
  const ext = s.external || {};
  if (changed(x => (x.external && x.external.videoFilters) || '') ||
      changed(x => composeAudioFilterChain(x.external, x.audio)) ||
      changed(x => JSON.stringify(amdFrcConfig(x.video)))) {
    // AMD 插帧可能随文件/硬解状态切换 format=d3d11 上传路径，统一走完整的视频滤镜同步。
    scheduleAmdFrcSync(0, false);
  }
  if (changed(x => (x.external && x.external.videoDecoder) || '')) set('vd', ext.videoDecoder || '');
  if (changed(x => (x.external && x.external.audioDecoder) || '')) set('ad', ext.audioDecoder || '');
  // 网络流 / HLS：这些属性直接对应 mpv 原生选项，重新打开地址后生效。
  const n = s.network || {};
  set('user-agent', n.userAgent || 'libmpv');
  set('referrer', n.referer || '');
  set('http-header-fields', parseHeaderFields(n.headers));
  set('cache', n.cache || 'auto');
  set('cache-secs', Number(n.cacheSecs) > 0 ? Number(n.cacheSecs) : 60);
  set('network-timeout', Number(n.timeout) > 0 ? Number(n.timeout) : 60);
  set('tls-verify', n.tlsVerify !== false);
  // RTSP over TCP/UDP/HTTP：默认跟随 mpv 的 lavf 自动协商。
  set('rtsp-transport', n.rtspTransport || 'lavf');

  applyWindowSettings(s);
  appliedSnapshot = JSON.parse(JSON.stringify(s));
}

/** 应用只属于 Electron 外壳的窗口设置（置顶等）。 */
function applyWindowSettings(s) {
  if (!isAlive(mainWindow)) return;
  const onTop = !!(s.interface && s.interface.alwaysOnTop);
  if (mainWindow.isAlwaysOnTop() !== onTop) mainWindow.setAlwaysOnTop(onTop);
}

/** 打开文件选择框，返回用户选择的文件（双击空白处与菜单共用）。 */
async function pickMediaFiles() {
  // 端到端验收里禁止弹出原生对话框，避免阻塞自动化；正常启动不受影响。
  if (process.env.MPVQ_TEST_NO_DIALOG === '1') return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '打开媒体文件',
    filters: [
      { name: '媒体文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts', 'm2ts', 'rmvb', 'mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'wma', 'opus', 'm3u8', 'm3u', 'pls', 'asx'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile', 'multiSelections']
  });
  return res.canceled ? [] : res.filePaths;
}

/** 播放区双击：播放中暂停；空闲时重播最近文件，无历史才弹文件选择框。 */
function handleVideoDoubleClick() {
  if (!mpv || !mpv.ready) return;
  mpv.getProperty('path').then(p => {
    if (p && String(p).trim()) {
      if (mpv.eofReached) {
        // 停在片尾时双击：回到开头重新播放，而不是在 EOF 处空转暂停。
        lastDoubleClickAction = 'replay';
        stoppedByUser = false;
        mpv.rewindAfterEof();
        return;
      }
      lastDoubleClickAction = 'pause';
      stoppedByUser = false;
      mpv.command('cycle', 'pause').catch(() => {});
      return;
    }
    // 空闲包括「刚启动还没播任何文件」和「用户按过停止」。
    // 两者都优先重播最近一次文件，mpv 会自动按 watch_later 续播上次的播放点。
    const candidates = config.getRecentFiles();
    stoppedByUser = false;
    (async () => {
      for (const entry of candidates) {
        const resolved = await resolvePlayableRecent(entry);
        if (!resolved) continue;
        lastDoubleClickAction = 'replay';
        openFiles([resolved]);
        return;
      }
      lastDoubleClickAction = 'open';
      const files = await pickMediaFiles();
      if (files.length) openFiles(files);
    })().catch(() => {
      lastDoubleClickAction = 'open';
      pickMediaFiles().then(files => { if (files.length) openFiles(files); }).catch(() => {});
    });
  }).catch(() => {
    lastDoubleClickAction = 'open';
    pickMediaFiles().then(files => { if (files.length) openFiles(files); }).catch(() => {});
  });
}

/**
 * 把拖入/传入的文件分成三类：可播放媒体（归一化后）、字幕文件、B站 XML 弹幕文件。
 * 字幕与弹幕不走播放列表，而是挂到当前正在播放的文件上。
 */
function classifyInputs(files) {
  const media = [];
  const subtitles = [];
  const xmls = [];
  for (const raw of (Array.isArray(files) ? files : [])) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const value = raw.trim();
    if (DANMAKU_EXT_RE.test(value) && fs.existsSync(value)) { xmls.push(value); continue; }
    if (SUBTITLE_EXT_RE.test(value) && fs.existsSync(value)) { subtitles.push(value); continue; }
    const n = normalizeMediaSource(value);
    if (n && (URL_RE.test(n) || fs.existsSync(n))) media.push(n);
  }
  return { media, subtitles, xmls };
}

/** 给当前文件挂载外挂字幕（第一个直接选中显示，其余自动加载）。 */
function addSubtitles(files) {
  if (!mpv || !mpv.ready) return Promise.resolve(false);
  return mpv.getProperty('path').then(p => {
    if (!p || !String(p).trim()) {
      notifyUI('toast', { text: '当前没有正在播放的文件，无法加载字幕' });
      return false;
    }
    let chain = Promise.resolve();
    let added = 0;
    let lastName = '';
    let lastErr = '';
    files.forEach((file, i) => {
      chain = chain.then(() => mpv.command('sub-add', file, i === 0 ? 'select' : 'auto').then(() => {
        added++;
        lastName = path.basename(file);
      }).catch(err => { lastErr = err && err.message ? err.message : String(err || ''); }));
    });
    return chain.then(() => {
      if (!added) {
        notifyUI('toast', { text: '字幕加载失败' + (lastErr ? '（' + lastErr + '）' : '') });
        return false;
      }
      notifyUI('toast', { text: `已加载字幕: ${lastName}` });
      return true;
    });
  }).catch(err => {
    notifyUI('toast', { text: '字幕加载失败' + (err && err.message ? '（' + err.message + '）' : '') });
    return false;
  });
}

/** 让 danmaku_xml.lua 加载并显示 B站 XML 弹幕文件。 */
function loadDanmakuFile(file) {
  if (!mpv || !mpv.ready) return Promise.resolve(false);
  return mpv.getProperty('path').then(p => {
    if (!p || !String(p).trim()) {
      notifyUI('toast', { text: '当前没有正在播放的文件，无法加载弹幕' });
      return false;
    }
    return mpv.command('script-message-to', 'danmaku_xml', 'load', file)
      .then(() => { notifyUI('toast', { text: `已加载弹幕: ${path.basename(file)}` }); return true; })
      .catch(() => { notifyUI('toast', { text: '弹幕加载失败（未找到 danmaku_xml 脚本或文件无效）' }); return false; });
  }).catch(() => {
    notifyUI('toast', { text: '弹幕加载失败（播放器连接已断开）' });
    return false;
  });
}

function openFiles(files) {
  // 同一个归一化入口覆盖 URL、裸域名、本地 .m3u8 播放列表与命令行参数。
  const { media, subtitles, xmls } = classifyInputs(files);
  if (!mpv || !mpv.ready) {
    // mpv 尚未就绪：把媒体缓存为待打开列表（追加而不是覆盖，避免丢掉之前的参数）。
    initialFiles = initialFiles.concat(media);
    return;
  }
  if (!media.length) {
    // 只拖入了字幕 / 弹幕：挂到当前播放的文件上。
    if (subtitles.length) addSubtitles(subtitles);
    if (xmls.length) loadDanmakuFile(xmls[0]);
    return;
  }
  // 同时带入字幕/弹幕时，等新列表的首个文件加载完成后再挂载。
  pendingAttach = (subtitles.length || xmls.length) ? { path: media[0], subtitles, xmls } : null;
  // 打开新列表：清空上一轮的自动连播链记录。
  autoNextPaths = new Set();
  autoNextTriggered = false;
  autoNextToken++;
  mpv.loadPlaylist(media, 'replace').then(() => mpv.playlist()).then(pl => {
    notifyUI('playlist-changed', pl);
    // 实测 mpv 0.42：`loadfile <first> replace` 已经会清空旧列表并自动开始播放第一项。
    // 之前这里再发 playlist-play-index 0 会把第一项重新加载一次（end-file→start-file→file-loaded），
    // 造成重复提示、重复写最近列表和二次起播；现在只需要确保不处于暂停态即可。
    return mpv.setProperty('pause', false);
  }).catch(err => {
    dialog.showErrorBox('打开失败', err && err.message ? err.message : String(err));
  });
}

async function appendFiles(files) {
  const { media, subtitles, xmls } = classifyInputs(files);
  if (!mpv || !mpv.ready) {
    if (media.length) initialFiles = initialFiles.concat(media);
    return;
  }
  if (media.length) {
    try {
      // 空闲态（刚启动、已停止或当前末尾项被移除）执行 loadfile append 不会自动起播，
      // 会导致列表里多出条目但画面/进度仍是待机；此时追加后主动从头索引播放本次新增的第一项。
      const [plBefore, pathBefore, posBefore] = await Promise.all([
        mpv.getProperty('playlist'), mpv.getProperty('path'), mpv.getProperty('playlist-pos')
      ]);
      const oldLen = Array.isArray(plBefore) ? plBefore.length : 0;
      const wasIdle = !(pathBefore && String(pathBefore).trim()) &&
        !(typeof posBefore === 'number' && posBefore >= 0);
      await mpv.loadPlaylist(media, 'append');
      const pl = await mpv.playlist();
      notifyUI('playlist-changed', pl);
      if (wasIdle) {
        let startIdx = oldLen;
        if (Array.isArray(pl) && startIdx >= pl.length) startIdx = Math.max(0, pl.length - 1);
        await mpv.command('playlist-play-index', startIdx);
        await mpv.setProperty('pause', false);
      }
    } catch (e) {
      if (isDev) console.warn('[append]', e && e.message ? e.message : e);
      notifyUI('toast', { text: '添加到播放列表失败' });
    }
  }
  if (subtitles.length) addSubtitles(subtitles);
  if (xmls.length) loadDanmakuFile(xmls[0]);
}

function pickSubtitleFiles() {
  return dialog.showOpenDialog(isAlive(mainWindow) ? mainWindow : undefined, {
    title: '加载外部字幕',
    filters: [
      { name: '字幕文件', extensions: ['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup', 'smi'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile', 'multiSelections']
  }).then(r => (r.canceled ? [] : r.filePaths));
}

function pickDanmakuFile() {
  return dialog.showOpenDialog(isAlive(mainWindow) ? mainWindow : undefined, {
    title: '加载 B站 XML 弹幕',
    filters: [
      { name: 'B站弹幕 XML', extensions: ['xml'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  }).then(r => (r.canceled ? [] : r.filePaths));
}

const SIBLING_VIDEO = /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|mpg|mpeg|3gp|ts|m2ts|vob|rmvb|rm|mts|m2v|f4v|ogv|divx|asf)$/i;

/** 按自然数序取同目录视频，供单文件的上一项/下一项使用。 */
function siblingVideos(filePath) {
  if (!filePath || URL_RE.test(filePath)) return [];
  try {
    const dir = path.dirname(filePath);
    return fs.readdirSync(dir)
      .filter(name => SIBLING_VIDEO.test(path.extname(name)))
      .map(name => path.join(dir, name))
      .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  } catch (e) {
    return [];
  }
}

/** 播完当前文件时安排一次「自动播放下一集」检查（end-file 与 eof-reached 两路触发会去重）。 */
function scheduleAutoNext() {
  if (autoNextTriggered || autoNextPending) return;
  const s = config.get();
  if (!s || !s.playback || !s.playback.autoplayNext) return;
  const mode = s.playback.loopMode || 'off';
  if (mode === 'one' || mode === 'all') return;
  if (!currentFile || URL_RE.test(currentFile)) return;
  autoNextTriggered = true;
  const endedPath = currentFile;
  const token = autoNextToken;
  // 等一小会儿：多文件列表里 mpv 会立即自行切到下一项，届时 token/播放路径已变化，这里直接放弃。
  setTimeout(() => {
    if (token !== autoNextToken) return;
    runAutoNext(endedPath, token).catch(() => { autoNextPending = false; });
  }, 180);
}

/**
 * 自动播放下一集：
 * - 播放列表里还有下一项时由 mpv 自行连播，这里什么都不做；
 * - 只有单个文件（或当前项是之前自动连播追加的末尾项）时，按同目录自然数序找下一个视频，
 *   追加到播放列表并切过去，这样列表会保留已播集数，也支持手动上一项/下一项。
 */
async function runAutoNext(endedPath, token) {
  if (autoNextPending) return;
  if (!endedPath || URL_RE.test(endedPath)) return;
  autoNextPending = true;
  try {
    if (!mpv || !mpv.ready) return;
    const s = config.get();
    if (!s.playback.autoplayNext) return;
    if ((s.playback.loopMode || 'off') !== 'off') return;
    const [pl, cur] = await Promise.all([mpv.getProperty('playlist'), mpv.getProperty('path')]);
    if (token !== autoNextToken) return;
    const curStr = cur === null || cur === undefined ? '' : String(cur);
    // keep-open=no 时播完会进入 idle，path 变为空；只要没有切到别的文件（token 未变）仍按原文件继续找下一集。
    if (curStr && pathKey(curStr) !== pathKey(endedPath)) return;
    const list = Array.isArray(pl) ? pl : [];
    const norm = x => pathKey(String(x));
    const listPaths = list.map(e => (e && e.filename) ? String(e.filename) : '');
    let lastIdx = -1;
    for (let i = listPaths.length - 1; i >= 0; i--) {
      if (listPaths[i] && norm(listPaths[i]) === norm(endedPath)) { lastIdx = i; break; }
    }
    // 列表里还有后续项：交给 mpv 处理，避免重复追加。
    if (lastIdx >= 0 && lastIdx < list.length - 1) return;
    const isSingle = list.length <= 1;
    const isAutoChain = autoNextPaths.has(norm(endedPath));
    if (!isSingle && !isAutoChain) return;
    const siblings = siblingVideos(endedPath);
    const idx = siblings.findIndex(f => norm(f) === norm(endedPath));
    if (idx < 0) return;
    const existing = new Set(listPaths.filter(Boolean).map(norm));
    let next = '';
    for (let i = idx + 1; i < siblings.length; i++) {
      if (!existing.has(norm(siblings[i]))) { next = siblings[i]; break; }
    }
    if (!next) return; // 已是同目录最后一个视频：正常结束，不循环回第一集
    if (token !== autoNextToken) return;
    if (isSingle) autoNextPaths.clear();
    autoNextPaths.add(norm(next));
    await mpv.loadPlaylist([next], 'append');
    const pl2 = await mpv.playlist();
    const arr2 = Array.isArray(pl2) ? pl2 : [];
    let newIdx = -1;
    for (let i = arr2.length - 1; i >= 0; i--) {
      const fn = arr2[i] && arr2[i].filename ? String(arr2[i].filename) : '';
      if (fn && norm(fn) === norm(next)) { newIdx = i; break; }
    }
    if (newIdx < 0) newIdx = Math.max(0, arr2.length - 1);
    notifyUI('playlist-changed', arr2);
    await mpv.command('playlist-play-index', newIdx);
    await mpv.setProperty('pause', false);
  } catch (e) {
    if (isDev) console.error('[auto-next]', e);
  } finally {
    autoNextPending = false;
  }
}

/**
 * 上一项/下一项：
 * - 播放列表里有多项时，按列表顺序切换（到边界后循环）。
 * - 只有一个文件时，按当前文件所在目录的自然数序找到上一个/下一个视频。
 */
function stepPlaylist(direction) {
  const step = direction >= 0 ? 1 : -1;
  if (!mpv || !mpv.ready) return Promise.resolve('none');
  return Promise.all([
    mpv.getProperty('playlist'), mpv.getProperty('playlist-pos'), mpv.getProperty('path')
  ]).then(([pl, pos, currentPath]) => {
    const list = Array.isArray(pl) ? pl : [];
    if (list.length > 1) {
      const from = typeof pos === 'number' && pos >= 0 ? pos : 0;
      const target = (from + step + list.length) % list.length;
      lastPlaylistStepAction = 'playlist';
      return mpv.command('playlist-play-index', target)
        .then(() => mpv.setProperty('pause', false))
        .then(() => lastPlaylistStepAction);
    }
    const siblings = siblingVideos(currentPath);
    if (siblings.length <= 1) {
      lastPlaylistStepAction = 'none';
      return lastPlaylistStepAction;
    }
    const idx = siblings.findIndex(f => pathKey(f) === pathKey(currentPath || ''));
    if (idx < 0) {
      lastPlaylistStepAction = 'none';
      return lastPlaylistStepAction;
    }
    const target = siblings[(idx + step + siblings.length) % siblings.length];
    lastPlaylistStepAction = 'sibling';
    openFiles([target]);
    return lastPlaylistStepAction;
  }).catch(() => {
    lastPlaylistStepAction = 'none';
    return lastPlaylistStepAction;
  });
}

/** 用户显式停止 / 清空播放列表：先记住当前播放点，再卸载当前项并清空列表。 */
async function clearPlayback() {
  // write-watch-later-config 必须在卸载文件之前调用，否则位置丢失。
  stoppedByUser = true;
  autoNextPaths = new Set();
  autoNextTriggered = false;
  autoNextToken++;
  pendingAttach = null;
  pendingRestore = null;
  pendingSeekAfterLoad = null;
  lastPlaybackPos = 0;
  lastPlaybackPaused = false;
  suppressResumeRewind = false;
  const fileAtStop = currentFile;
  if (mpv && mpv.ready && config.get('playback').rememberPos !== false) {
    try { await mpv.savePosition(); } catch (e) { /* 无文件时忽略 */ }
    try { await saveNasResumePosition(fileAtStop); } catch (e) { /* 忽略 */ }
  }
  currentFile = '';
  updateTitle();
  if (mpv && mpv.ready) {
    // keep-open 下 playlist-clear 可能保留当前项，先显式移除当前项。
    try { await mpv.command('playlist-remove', 'current'); } catch (e) { /* 忽略 */ }
    try { await mpv.command('playlist-clear'); } catch (e) { /* 忽略 */ }
  }
  notifyUI('playlist-changed', []);
  return true;
}

/** 把当前画面截取到临时 PNG 并写入系统剪贴板（mpv 截图失败时退回到默认模式重试一次）。 */
async function copyFrameToClipboard(withSubtitles) {
  if (!mpv || !mpv.ready) return { ok: false, error: 'mpv 未就绪' };
  const cur = await mpv.getProperty('path');
  if (!cur || !String(cur).trim()) return { ok: false, error: '没有正在播放的画面' };
  let dir = '';
  let file = '';
  try {
    dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'mpvq-frame-'));
    file = path.join(dir, 'frame.png');
    let lastErr = null;
    const modes = withSubtitles ? ['subtitles', null] : ['video', null];
    for (const mode of modes) {
      try {
        try { fs.unlinkSync(file); } catch (e) { /* 首次不存在 */ }
        if (mode) await mpv.command('screenshot-to-file', file, mode);
        else await mpv.command('screenshot-to-file', file);
        if (fs.existsSync(file) && fs.statSync(file).size > 0) { lastErr = null; break; }
        lastErr = '截图未生成';
      } catch (e) {
        lastErr = e && e.message ? e.message : String(e);
      }
    }
    if (lastErr || !fs.existsSync(file)) return { ok: false, error: lastErr || '截图未生成' };
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return { ok: false, error: '截图读取失败' };
    clipboard.writeImage(img);
    if (clipboard.readImage().isEmpty()) return { ok: false, error: '写入剪贴板失败' };
    const size = img.getSize();
    return { ok: true, width: size.width, height: size.height };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 忽略清理失败 */ } }
  }
}

/** 把当前播放列表导出为标准 M3U/M3U8 文本文件（目标路径为空时弹出保存对话框）。 */
async function exportPlaylist(targetPath) {
  if (!mpv || !mpv.ready) return { ok: false, error: 'mpv 未就绪' };
  const pl = await mpv.getProperty('playlist');
  const items = (Array.isArray(pl) ? pl : [])
    .map(x => (x && typeof x === 'object' && x.filename) ? String(x.filename) : '')
    .filter(Boolean);
  if (!items.length) return { ok: false, error: '播放列表为空' };
  let dest = typeof targetPath === 'string' ? targetPath : '';
  if (!dest) {
    if (process.env.MPVQ_TEST_NO_DIALOG === '1') return { ok: false, error: 'cancelled' };
    const res = await dialog.showSaveDialog(isAlive(mainWindow) ? mainWindow : undefined, {
      title: '导出播放列表',
      defaultPath: 'playlist.m3u8',
      filters: [
        { name: 'M3U 播放列表', extensions: ['m3u8', 'm3u'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePath) return { ok: false, error: 'cancelled' };
    dest = res.filePath;
  }
  const lines = ['#EXTM3U'];
  for (const f of items) {
    const title = URL_RE.test(f) ? f : path.basename(f);
    lines.push(`#EXTINF:-1,${String(title).replace(/[\r\n]/g, ' ')}`);
    lines.push(f);
  }
  fs.writeFileSync(dest, lines.join('\r\n') + '\r\n', 'utf8');
  return { ok: true, path: dest, count: items.length };
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('app:get-settings', () => config.get());
  const applySaved = (prev) => {
    applySettingsToMpv(prev === undefined ? appliedSnapshot : prev);
    layoutVideo();
  };
  const rendererFieldsChanged = (oldS, newS) => {
    const oldExt = (oldS && oldS.external) || {};
    const newExt = (newS && newS.external) || {};
    const oldAmd = !!(oldS && oldS.video && oldS.video.amdFrc && oldS.video.amdFrc.enabled);
    const newAmd = !!(newS && newS.video && newS.video.amdFrc && newS.video.amdFrc.enabled);
    return ['corePath', 'vo', 'gpuApi', 'gpuContext'].some(k => String(oldExt[k] || '') !== String(newExt[k] || ''))
      || String((oldS && oldS.video && oldS.video.vo) || '') !== String((newS && newS.video && newS.video.vo) || '')
      || oldAmd !== newAmd; // 开关 AMD 插帧需要切换 D3D11 上下文/D3D11VA 硬解，必须重启 mpv 才彻底生效
  };
  ipcMain.handle('app:set-settings', async (_e, patch) => {
    // config.get() 返回内部对象引用，config.save() 会原地合并；先深拷贝，避免保存后无法比较变更前状态。
    const current = JSON.parse(JSON.stringify(config.get()));
    const prev = appliedSnapshot ? JSON.parse(JSON.stringify(appliedSnapshot)) : null;
    // 先在合并后的副本上校验外部滤镜/解码器/渲染器，校验不通过直接拒绝保存，不污染已保存配置和正在运行的 mpv。
    const candidate = mergeSettings(current, patch || {});
    const advErr = validateAdvancedPaths(candidate, current);
    if (advErr) throw new Error(advErr);
    const extErr = validateExternalSettings(candidate, current);
    if (extErr) throw new Error(extErr);
    const filterErr = await validateExternalFiltersInMpv(candidate);
    if (filterErr) throw new Error(filterErr);
    const oldAmdCfg = amdFrcConfig(current.video);
    const newAmdCfg = amdFrcConfig(candidate.video);
    if (oldAmdCfg.enabled !== newAmdCfg.enabled) {
      amdFrcPendingNotice = newAmdCfg.enabled;
      amdFrcRuntime = { state: 'off', error: '', filter: '', upload: false };
    }
    if (JSON.stringify(oldAmdCfg) !== JSON.stringify(newAmdCfg)) amdFrcLastFailureToast = '';
    const saved = config.save(candidate);
    applySaved(prev);
    notifyUI('settings-changed', saved);
    if (rendererFieldsChanged(current, saved)) {
      // 渲染器属于启动期参数：保存后立即热重启 mpv 内核，保留当前文件和播放点，无需重启整个应用。
      // 如果新配置在本机不可用，主进程的意外退出处理会自动回退并提示。
      notifyUI('toast', { text: '正在重启播放内核以应用渲染器设置…', ms: 1600 });
      restartMpvForNewSettings(true);
    }
    return saved;
  });
  ipcMain.handle('app:reset-settings', () => {
    const current = JSON.parse(JSON.stringify(config.get()));
    amdFrcPendingNotice = false;
    amdFrcLastFailureToast = '';
    amdFrcRuntime = { state: 'off', error: '', filter: '', upload: false };
    const saved = config.reset();
    applySaved();
    notifyUI('settings-changed', saved);
    if (rendererFieldsChanged(current, saved) || mpvRendererMode !== 'configured') {
      notifyUI('toast', { text: '正在重启播放内核以应用默认渲染器…', ms: 1600 });
      restartMpvForNewSettings(true);
    }
    return saved;
  });
  ipcMain.handle('app:render-status', () => getRenderStatus());
  ipcMain.handle('app:restart-mpv', async () => {
    notifyUI('toast', { text: '正在重新应用渲染器设置…', ms: 1600 });
    await restartMpvForNewSettings(true);
    return getRenderStatus();
  });
  ipcMain.handle('app:get-mpv-conf', () => config.readMpvConf());
  ipcMain.handle('app:set-mpv-conf', (_e, text) => { config.writeMpvConf(text); return true; });
  ipcMain.handle('app:get-input-conf', () => config.readInputConf());
  ipcMain.handle('app:set-input-conf', (_e, text) => { config.writeInputConf(text); return true; });
  ipcMain.handle('app:list-scripts', () => config.listScripts());
  ipcMain.handle('app:toggle-script', (_e, file) => config.toggleScript(file));
  ipcMain.handle('app:open-path', (_e, target) => {
    const map = {
      'config': config.getMpvConfigDir(),
      'scripts': path.join(config.getMpvConfigDir(), 'scripts'),
      'screenshots': config.getScreenshotDir(),
      'data': config.dataDir
    };
    // 只允许打开约定好的几个目录，不接受渲染进程传入任意路径。
    const p = map[target];
    if (p && fs.existsSync(p)) shell.openPath(p);
  });
  ipcMain.handle('app:open-file-dialog', () => pickMediaFiles());
  ipcMain.handle('app:pick-subtitle', () => pickSubtitleFiles());
  ipcMain.handle('app:pick-danmaku', () => pickDanmakuFile());
  ipcMain.handle('app:add-subtitles', (_e, files) => {
    const subs = (Array.isArray(files) ? files : []).filter(f => typeof f === 'string' && SUBTITLE_EXT_RE.test(f) && fs.existsSync(f));
    return subs.length ? addSubtitles(subs) : false;
  });
  ipcMain.handle('app:load-danmaku', (_e, file) => {
    return (typeof file === 'string' && DANMAKU_EXT_RE.test(file) && fs.existsSync(file)) ? loadDanmakuFile(file) : false;
  });
  ipcMain.handle('app:clear-playlist', () => clearPlayback());
  ipcMain.handle('app:copy-frame', (_e, withSubtitles) => copyFrameToClipboard(!!withSubtitles));
  ipcMain.handle('app:export-playlist', () => {
    const testPath = process.env.MPVQ_TEST_NO_DIALOG === '1' && process.env.MPVQ_TEST_EXPORT_PATH
      ? process.env.MPVQ_TEST_EXPORT_PATH : undefined;
    return exportPlaylist(testPath).catch(err => ({ ok: false, error: err && err.message ? err.message : String(err) }));
  });
  ipcMain.handle('app:show-in-folder', () => {
    const p = currentFile;
    if (!p || URL_RE.test(p)) return false;
    try {
      if (!fs.existsSync(p)) return false;
      if (process.env.MPVQ_TEST_NO_SHELL !== '1') shell.showItemInFolder(p);
      return true;
    } catch (e) { return false; }
  });
  ipcMain.handle('app:open-url-window', (_e, append) => openUrlWindow(!!append));
  ipcMain.handle('app:close-url-window', () => closeUrlWindow());
  ipcMain.handle('app:recent-urls', () => recentUrls());
  ipcMain.handle('app:open-url', (_e, raw, append) => {
    const url = normalizeMediaSource(raw);
    if (!url || !URL_RE.test(url)) {
      return { ok: false, error: '请输入有效的 http(s)、rtsp(s)、rtmp(s)/rtmpt(s) 地址或 .m3u8 播放列表；也可直接输入 192.168.1.2:554/live（自动识别为 rtsp）' };
    }
    lastNetworkAction = { url, append: !!append, time: Date.now() };
    if (append) appendFiles([url]); else openFiles([url]);
    return { ok: true, url };
  });
  ipcMain.handle('app:signal-stop', () => clearPlayback());
  ipcMain.handle('app:simulate-wheel', (_e, delta) => {
    if (!videoContainer) return false;
    return videoContainer.simulateWheel(Number(delta) || 120);
  });
  // --wid 嵌入时滚轮按键盘焦点路由，落到 Electron 顶层窗口而非 mpv 子窗口；
  // 渲染进程按视频区坐标识别后转到这里，再交给 mpv 原生音量命令。
  ipcMain.handle('app:video-wheel', (_e, delta) => {
    const step = Number(delta) >= 0 ? 5 : -5;
    lastWheelAction = `${Date.now()}:${step > 0 ? 'up' : 'down'}`;
    if (mpv && mpv.ready) mpv.command('add', 'volume', step).catch(() => {});
    return true;
  });
  ipcMain.handle('app:open-files', (_e, files, append) => {
    if (append) appendFiles(files); else openFiles(files);
  });
  ipcMain.handle('app:playlist-step', (_e, direction) => stepPlaylist(Number(direction) || 0));
  ipcMain.handle('app:choose-directory', async (_e, title) => {
    const res = await dialog.showOpenDialog(isAlive(mainWindow) ? mainWindow : undefined, {
      title: title || '选择目录', properties: ['openDirectory', 'createDirectory']
    });
    return res.canceled ? '' : res.filePaths[0];
  });
  ipcMain.handle('app:choose-file', async (_e, title, filters) => {
    const safeFilters = Array.isArray(filters)
      ? filters
        .filter(x => x && typeof x.name === 'string' && Array.isArray(x.extensions))
        .map(x => ({
          name: x.name.slice(0, 80),
          extensions: x.extensions
            .filter(v => typeof v === 'string' && /^(\*|[A-Za-z0-9]{1,16})$/.test(v))
            .slice(0, 10)
        }))
        .filter(x => x.extensions.length)
        .slice(0, 10)
      : [];
    const res = await dialog.showOpenDialog(isAlive(mainWindow) ? mainWindow : undefined, {
      title: typeof title === 'string' ? title.slice(0, 120) : '选择文件',
      properties: ['openFile'],
      filters: safeFilters.length ? safeFilters : undefined
    });
    return res.canceled ? '' : res.filePaths[0];
  });
  ipcMain.handle('app:mpv', async (_e, command, args) => {
    if (!mpv || !mpv.ready) return null;
    try {
      return await mpv.command(command, ...(args || []));
    } catch (err) {
      return { error: err.message };
    }
  });
  ipcMain.handle('app:get-props', async (_e, names) => {
    const out = {};
    if (!mpv || !mpv.ready || !Array.isArray(names)) return out;
    await Promise.all(names.map(async n => {
      try { out[n] = await mpv.getProperty(n); } catch (e) { out[n] = null; }
    }));
    return out;
  });
  ipcMain.handle('app:reload-config', async () => {
    if (mpv && mpv.ready) {
      try { await mpv.reloadConfig(); } catch (e) { /* 忽略 */ }
      // 用户手动改了 mpv.conf：重新写入一次目录与插件，再按当前设置强制重放全部运行时选项。
      try { config.ensureStructure(); } catch (e) { /* 忽略 */ }
      applySettingsToMpv(null, true);
      const s = config.get();
      // 强制同步一次完整设置给界面（界面可能还不知道目录/插件的变化）。
      notifyUI('settings-changed', s);
    }
    return true;
  });
  ipcMain.handle('app:window', (_e, action) => {
    if (!mainWindow) return;
    if (action === 'minimize') mainWindow.minimize();
    if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    if (action === 'close') mainWindow.close();
    if (action === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  ipcMain.handle('app:is-maximized', () => mainWindow ? mainWindow.isMaximized() : false);
  ipcMain.handle('app:video-visibility', (_e, visible) => {
    if (!videoContainer) return;
    if (visible) videoContainer.show(); else videoContainer.hide();
  });
  ipcMain.handle('app:show-context-menu', (_e, spec) => {
    if (!isAlive(mainWindow) || !spec || !Array.isArray(spec.items)) return false;
    const build = items => items.map(item => {
      if (item.type === 'separator') return { type: 'separator' };
      const click = () => { if (isAlive(mainWindow)) mainWindow.webContents.send('context-action', item.id); };
      if (item.type === 'submenu') {
        return { label: item.label, enabled: item.enabled !== false, submenu: build(item.items || []) };
      }
      if (item.type === 'radio' || item.type === 'checkbox') {
        return {
          label: item.label,
          type: item.type,
          checked: !!item.checked,
          enabled: item.enabled !== false,
          click
        };
      }
      return { label: item.label, enabled: item.enabled !== false, click };
    });
    const menu = Menu.buildFromTemplate(build(spec.items));
    // 不传 x/y，菜单出现在当前鼠标位置；这样不受窗口坐标与 DPI 换算影响。
    menu.popup({ window: mainWindow });
    return true;
  });
  ipcMain.handle('app:video-rect', (_e, rect) => {
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return false;
    videoRect = rect;
    layoutVideo();
    return true;
  });
  ipcMain.handle('app:debug-layout', () => ({
    // 系统级验收断言：播放器绝不能安装任何全局钩子。
    hooks: { mouse: false, keyboard: false },
    native: videoContainer ? videoContainer.rects() : null,
    parentHwnd: videoContainer ? videoContainer.parent.toString(10) : null,
    settingsHwnd: settingsWindow && !settingsWindow.isDestroyed()
      ? hwndToString(settingsWindow.getNativeWindowHandle()) : null,
    settingsMenuVisible: settingsWindow && !settingsWindow.isDestroyed()
      ? settingsWindow.isMenuBarVisible() : null,
    settingsFrameless: true,
    scaleFactor: scaleFactor(),
    lastDoubleClickAction,
    lastWheelAction,
    lastPlaylistStepAction,
    lastNetworkAction,
    urlWindowOpen: !!(urlWindow && !urlWindow.isDestroyed()),
    mainFullscreen: mainWindow ? mainWindow.isFullScreen() : null,
    stoppedByUser,
    eofReached: mpv ? mpv.eofReached : null,
    renderer: getRenderStatus(),
    lastPlaybackPos,
    lastPlaybackPaused,
    videoRect,
    videoVisible: videoContainer ? videoContainer.isVisible() : null,
    mainAlwaysOnTop: isAlive(mainWindow) ? mainWindow.isAlwaysOnTop() : null,
    currentFile,
    recentFiles: config.getRecentFiles()
  }));
  ipcMain.handle('app:get-parent-hwnd', () => videoContainer ? videoContainer.parent.toString(10) : null);
  ipcMain.handle('app:simulate-drop', (_e, paths) => {
    if (!videoContainer) return false;
    return videoContainer.simulateDrop(paths);
  });
  ipcMain.handle('app:simulate-right-click', () => {
    if (!videoContainer) return false;
    return videoContainer.simulateRightClick();
  });
  ipcMain.handle('app:simulate-real-right-click', () => {
    if (!videoContainer) return false;
    return videoContainer.simulateRealRightClick();
  });
  ipcMain.handle('app:simulate-hook-right-click', () => {
    if (!videoContainer) return false;
    return videoContainer.simulateHookRightClick();
  });
  ipcMain.handle('app:simulate-double-click', () => {
    if (!videoContainer) return false;
    return videoContainer.simulateRealDoubleClick();
  });
  ipcMain.handle('app:get-recent-files', () => config.getRecentFiles());
  ipcMain.handle('app:replay-recent', async (_e, index) => {
    const list = config.getRecentFiles();
    // 指定序号时只尝试对应条目；未指定（播放键/空格/右键「重新播放最近视频」）时逐个尝试，
    // 最新一条被移动或删除后仍能播放后面的有效历史，而不是直接提示没有可播放的视频。
    const targets = Number.isInteger(index) ? [list[index]].filter(Boolean) : list;
    for (const target of targets) {
      const resolved = await resolvePlayableRecent(target);
      if (!resolved) continue;
      openFiles([resolved]);
      return true;
    }
    return false;
  });
  // 重播当前（最近一次加载的）文件：用于 keep-open=no 播完后按播放键从头开始。
  ipcMain.handle('app:replay-current', () => {
    if (!currentFile) return false;
    if (!URL_RE.test(currentFile) && !fs.existsSync(currentFile)) return false;
    openFiles([currentFile]);
    return true;
  });
  ipcMain.handle('app:settings-open', (_e, section) => openSettingsWindow(section));
  ipcMain.handle('app:settings-close', () => closeSettingsWindow());
  ipcMain.handle('app:settings-toast', (_e, text) => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('settings:toast', text);
    return true;
  });
  // 设置窗口里切换语言时立即同步主窗口，并写入配置，避免“选了英文但界面没变”。
  ipcMain.handle('app:preview-language', (_e, lang) => {
    const value = lang === 'en-US' ? 'en-US' : 'zh-CN';
    if (config) config.save({ general: { language: value } });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('language:changed', value);
    }
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('language:changed', value);
    }
    if (nasWindow && !nasWindow.isDestroyed()) {
      nasWindow.webContents.send('language:changed', value);
    }
    return value;
  });

  // ---- 网络存储（NAS / WebDAV） ----
  ipcMain.handle('nas:open', () => openNasWindow());
  ipcMain.handle('nas:close', () => closeNasWindow());
  ipcMain.handle('nas:session', () => ({ id: nasLastState.id || '', path: nasLastState.path || '' }));
  ipcMain.handle('nas:list', () => nas.listConnections());
  ipcMain.handle('nas:save', (_e, input) => {
    try { return { ok: true, connection: nas.saveConnection(input) }; }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('nas:delete', (_e, id) => {
    try { nas.deleteConnection(String(id || '')); return { ok: true }; }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('nas:test', async (_e, input) => {
    try { return await nas.testConnection(input); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('nas:browse', async (_e, id, relPath) => {
    try {
      const result = await nas.browse(String(id || ''), relPath || '');
      nasLastState = { id: String(id || ''), path: result.path || '' };
      return result;
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('nas:play', async (_e, id, relPath, append) => {
    try {
      const target = await nas.resolvePlay(String(id || ''), relPath || '');
      if (append) appendFiles([target.url]);
      else {
        openFiles([target.url]);
        if (isAlive(mainWindow)) { mainWindow.show(); mainWindow.focus(); }
      }
      return { ok: true, title: target.title, type: target.type };
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('nas:play-folder', async (_e, id, relPath, append) => {
    try {
      const result = await nas.resolveFolder(String(id || ''), relPath || '');
      if (append) appendFiles(result.urls);
      else {
        openFiles(result.urls);
        if (isAlive(mainWindow)) { mainWindow.show(); mainWindow.focus(); }
      }
      return { ok: true, count: result.count };
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  // 面板全部改在主窗口内渲染，不再有置顶浮层窗口。
  ipcMain.handle('app:overlay-show', (_e, kind, payload) => {
    if (kind === 'settings') return openSettingsWindow(payload && payload.section);
    if (!isAlive(mainWindow)) return false;
    mainWindow.webContents.send('overlay:show', kind, payload);
    return true;
  });
  ipcMain.handle('app:overlay-hide', () => {
    if (!isAlive(mainWindow)) return false;
    mainWindow.webContents.send('overlay:hide');
    return true;
  });
  ipcMain.handle('app:overlay-action', (_e, id, payload) => {
    if (!isAlive(mainWindow)) return false;
    mainWindow.webContents.send('overlay-action', id, payload);
    return true;
  });
  ipcMain.handle('app:overlay-mouse', () => true);
  ipcMain.handle('app:focus-main', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    return true;
  });
  ipcMain.handle('app:version', () => ({
    app: app.getVersion(),
    electron: process.versions.electron,
    arch: process.arch
  }));

  // ---- 自动更新 ----
  ipcMain.handle('app:update-check', () => checkForUpdates(false));
  ipcMain.handle('app:update-state', () => updateState());
  ipcMain.handle('app:update-prepare', () => prepareUpdate());
  ipcMain.handle('app:update-clear-status', () => { updater.clearStatus(); return true; });
  ipcMain.handle('app:update-download-url', () => 'https://github.com/GreatDick/MPV-Q/releases/latest');
}

/**
 * 无边框窗口不显示菜单栏，这里只保留一个「仅菜单」模板用于 macOS 等场景。
 * 注意：不注册任何 accelerator —— Electron 的应用级菜单快捷键会作用到所有窗口
 * （包括设置窗口的输入框），与渲染层快捷键重复触发（如 Space / S / F / N / P / Ctrl+O）。
 * 所有快捷键统一由主窗口渲染层的 keydown 处理。
 */
function buildMenu() {
  const send = action => () => { if (isAlive(mainWindow)) mainWindow.webContents.send('menu-action', action); };
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开文件…', click: send('open') },
        { label: '打开网络地址…', click: send('open-url') },
        { label: '网络存储 (NAS)…', click: send('nas-open') },
        { label: '添加到播放列表…', click: send('open-folder') },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() }
      ]
    },
    {
      label: '播放',
      submenu: [
        { label: '播放/暂停', click: send('toggle-pause') },
        { label: '下一个', click: send('next') },
        { label: '上一个', click: send('prev') },
        { type: 'separator' },
        { label: '全屏', click: send('fullscreen') },
        { label: '截图', click: send('screenshot') }
      ]
    },
    {
      label: '设置',
      submenu: [
        { label: '偏好设置…', click: send('settings') },
        { label: '打开 mpv 配置目录', click: () => shell.openPath(config.getMpvConfigDir()) }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: 'mpv 官方文档', click: () => shell.openExternal('https://mpv.io/manual/master/') },
        { label: '关于 MPV-Q', click: send('about') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  config = new ConfigManager();
  initialFiles = extractMediaArgs(process.argv, false);
  registerIpc();
  createWindow();

  // 清理上次更新遗留的 helper 运行时副本（helper 进程退出后其 exe 才能删除）。
  setTimeout(cleanupHelperRuntimes, 1500);
  setTimeout(cleanupHelperRuntimes, 6000);

  // 更新完成后由 helper 重启：启动时提示结果并清理暂存目录。
  let lastStatus = updater.readStatus();
  // 暂存目录可能被系统清理临时文件/手动删除；此时不能继续把 staging 状态当成待安装更新，
  // 否则界面显示已就绪，但退出时 helper 直接跳过安装且没有任何提示。
  if (lastStatus && lastStatus.phase === 'staged') {
    const stagedVersion = lastStatus.version || '';
    if (!stagedVersion || !updater.isStagingReady(stagedVersion, process.arch)) {
      const error = '更新暂存文件已失效，请重新下载';
      try { updater.appendHistory({ from: lastStatus.from || '', to: stagedVersion, result: 'failed', error }); } catch (e) {}
      updater.writeStatus({ phase: 'failed', version: stagedVersion, from: lastStatus.from || '', error });
      lastStatus = updater.readStatus();
    }
  }
  const keepStaging = lastStatus && lastStatus.phase === 'staged' && lastStatus.version
    ? updater.stagingDir(lastStatus.version, process.arch) : '';
  const keepZip = lastStatus && lastStatus.phase === 'staged' && lastStatus.version
    ? updater.assetNameFor(process.arch, lastStatus.version) : '';
  updater.cleanupUpdateCache(keepStaging, keepZip);
  if (lastStatus && (lastStatus.phase === 'success' || lastStatus.phase === 'failed' || lastStatus.phase === 'installing')) {
    setTimeout(() => {
      // 'installing' 残留说明 helper 没能跑完（被中断/异常退出），按失败上报，避免界面永远停在“正在安装”。
      const interrupted = lastStatus.phase === 'installing';
      const phase = interrupted ? 'failed' : lastStatus.phase;
      const error = interrupted ? '更新进程未完成替换（可能被中断），请重试' : lastStatus.error;
      if (interrupted) {
        try { updater.appendHistory({ from: lastStatus.from || '', to: lastStatus.version || '', result: 'failed', error }); } catch (e) {}
      }
      notifyUpdate(phase, { version: lastStatus.version, error });
      try { fs.rmSync(updater.stagingDir(lastStatus.version || '', process.arch), { recursive: true, force: true }); } catch (e) {}
      // 更新成功后删除已用过的更新包缓存，避免临时目录长期残留约 150MB 的 zip。
      if (phase === 'success' && lastStatus.version) {
        const zipName = `MPV-Q-${lastStatus.version}-win-${process.arch === 'ia32' ? 'x86' : 'x64'}.zip`;
        try { fs.rmSync(path.join(updater.UPDATE_ROOT, zipName), { force: true }); } catch (e) {}
      }
      updater.clearStatus();
    }, 800);
  }

  // 自动检查更新：默认开启，延迟 6 秒避免阻塞启动；失败静默。
  const autoCheck = config.get('general').autoCheckUpdate !== false;
  if (autoCheck && app.isPackaged) {
    setTimeout(() => { checkForUpdates(true).catch(() => {}); }, 6000);
  }
});

app.on('window-all-closed', () => { app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
// 退出前先让 mpv 把播放位置写进 watch_later，再真正退出应用。
// 用 app.exit() 收尾避免再次触发 before-quit 形成循环。
app.on('before-quit', event => {
  // 第一次退出已进入异步收尾（等 mpv 写续播记录）时，期间再次触发的退出请求必须继续拦住，
  // 否则 Electron 会立刻硬退出，跳过续播保存、子进程回收和更新 helper 拉起。
  if (quitting) { event.preventDefault(); return; }
  const remember = !skipQuitSave && (config ? config.get('playback').rememberPos !== false : true);
  const mpvProcessAlive = !!(mpv && mpv.proc && mpv.proc.exitCode === null);
  if (!mpvProcessAlive) {
    if (videoContainer) videoContainer.destroy();
    nas.closeProxy();
    launchUpdateHelper();
    return;
  }
  event.preventDefault();
  quitting = true;
  // 即使 IPC 尚未连接成功（刚启动/连接重试中），只要 mpv 进程还活着也要走 quit() 将其回收，
  // 不能直接放行退出而留下孤儿进程（会占着窗口/文件，甚至阻塞更新 helper 替换文件）。
  const finishQuit = () => mpv.quit(remember).finally(() => {
    if (videoContainer) videoContainer.destroy();
    nas.closeProxy();
    // 有已暂存的更新时，拉起独立 helper 等进程退出后替换文件并重启。
    launchUpdateHelper();
    app.exit();
  });
  if (remember) {
    Promise.resolve().then(() => saveNasResumePosition()).catch(() => {}).finally(finishQuit);
  } else {
    finishQuit();
  }
});
