'use strict';
/** 应用配置与 mpv 配置目录管理。 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_NAME = 'MPV-Q';
const APPDATA_BASE = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const DATA_DIR = path.join(APPDATA_BASE, APP_NAME);
// 从旧品牌 MPC-Q / Aurora Player 升级时保留用户配置、NAS 连接、续播记录与 mpv 配置目录。
const LEGACY_DATA_DIRS = [
  path.join(APPDATA_BASE, 'MPC-Q'),
  path.join(APPDATA_BASE, 'Aurora Player')
];
function dirHasEntries(dir) {
  try { return fs.existsSync(dir) && fs.readdirSync(dir).length > 0; } catch (e) { return false; }
}
function legacyDirHasSettings(dir) {
  try { return fs.existsSync(path.join(dir, 'settings.json')); } catch (e) { return false; }
}

// 迁移旧品牌数据时优先选择真正带 settings.json 的目录；若新旧目录都只残留空壳/缓存，
// 后续再合并其它旧目录时也不能因为第一个目录复制成功就提前停下，避免漏掉另一个旧品牌里的设置。
if (!fs.existsSync(DATA_DIR)) {
  const candidates = LEGACY_DATA_DIRS.filter(d => fs.existsSync(d))
    .sort((a, b) => Number(legacyDirHasSettings(b)) - Number(legacyDirHasSettings(a)) ||
      Number(dirHasEntries(b)) - Number(dirHasEntries(a)));
  if (candidates.length) {
    try {
      fs.renameSync(candidates[0], DATA_DIR);
    } catch (e) {
      // 跨卷或旧目录被占用时退化为递归复制，保证设置不丢。
      try { fs.cpSync(candidates[0], DATA_DIR, { recursive: true, errorOnExist: false, force: false }); } catch (e2) {}
    }
  }
}
if (fs.existsSync(DATA_DIR) && !fs.existsSync(path.join(DATA_DIR, 'settings.json'))) {
  // 新版目录已被提前创建但还没有设置文件（例如 Electron 首次启动预建 userData 或上次迁移中断），
  // 此时仍应把旧目录里缺失的文件合并进来；带 settings.json 的目录优先，force:false 保证不覆盖新目录已有内容。
  const candidates = LEGACY_DATA_DIRS.filter(dirHasEntries)
    .sort((a, b) => Number(legacyDirHasSettings(b)) - Number(legacyDirHasSettings(a)));
  for (const legacyDir of candidates) {
    if (!fs.existsSync(legacyDir)) continue;
    try {
      fs.cpSync(legacyDir, DATA_DIR, { recursive: true, errorOnExist: false, force: false });
    } catch (e) { /* 只读目录时跳过，继续尝试其余旧目录 */ }
  }
}
const MPV_CONFIG_DIR = path.join(DATA_DIR, 'mpv');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULT_SCREENSHOT_DIR = path.join(os.homedir(), 'Pictures', APP_NAME);
// 随播放器分发的 mpv 脚本，首次运行时复制到配置目录的 scripts/。
const BUNDLED_PLUGINS = [
  { name: 'mpvq_bridge.lua', source: path.join(__dirname, '..', 'plugins', 'mpvq_bridge.lua') },
  { name: 'danmaku_xml.lua', source: path.join(__dirname, '..', 'plugins', 'danmaku_xml.lua') }
];

const DEFAULT_SETTINGS = {
  version: 1,
  general: {
    language: 'zh-CN',
    rememberWindow: true,
    autoFullscreen: false,
    singleInstance: true,
    autoCheckUpdate: true
  },
  playback: {
    autoplayNext: true,
    loopMode: 'off',       // off | all | one
    defaultVolume: 80,
    maxVolume: 150,
    rememberPos: true,
    speed: 1,
    keepOpen: true,
    recentFiles: [],      // 最近播放的文件路径（最新在前，最多 20 条）
    // 网络存储（SMB/WebDAV）稳定续播位置：key 为稳定来源（UNC 或 mpvq-nas://...），避免 WebDAV 临时代理地址变化后丢进度。
    resumePositions: {}
  },
  video: {
    hwdec: 'auto',         // no | auto | auto-safe | d3d11va | nvdec | cuda
    vo: 'gpu-next',
    keepaspect: true,
    deinterlace: false,
    screenshotFormat: 'png',
    // AMD Fluid Motion Frames（AFMF）：通过 mpv 内置 amf_frc 滤镜在 AMD 显卡上补帧。
    // 仅在支持 AFMF 的 AMD 显卡 + 驱动环境生效；应用时自动切到 D3D11 渲染并使用 D3D11 帧。
    amdFrc: {
      enabled: false,
      profile: 'auto',       // auto | low | high | super
      mvSearch: 'native',    // native | performance
      fallback: false,       // 低置信度时改用相邻帧混合
      indicator: false       // 左上角显示 AFMF 工作指示方块
    }
  },
  audio: {
    audioDevice: 'auto',
    channels: 'auto',
    volumeNormalize: false
  },
  subtitle: {
    autoLoad: true,
    fontSize: 48,
    color: '#FFFFFF',
    borderColor: '#000000',
    preferredLangs: 'zh,en,chi,eng',
    encoding: 'UTF-8'
  },
  interface: {
    accent: '#7C6CFF',
    showOsc: false,
    cursorAutoHide: true,
    showStatusBar: true,
    alwaysOnTop: false
  },
  network: {
    userAgent: '',        // 留空使用 mpv 默认 libmpv
    referer: '',
    headers: '',          // 每行一个「Name: value」，用于鉴权或防盗链
    cache: 'auto',        // no | auto | yes
    cacheSecs: 60,
    timeout: 60,
    tlsVerify: true,
    rtspTransport: 'lavf'   // lavf(自动) | udp | tcp | http | udp_multicast
  },
  external: {
    corePath: '',         // 可选：外置 mpv.exe 路径，留空使用随包内置内核
    videoFilters: '',     // 外部视频滤镜链（mpv vf 语法），如 lavfi=[hqdn3d=...]
    audioFilters: '',     // 外部音频滤镜链（mpv af 语法），与响度归一化自动组合
    videoDecoder: '',     // 自定义视频解码器优先级（mpv vd），如 h264,hevc,av1
    audioDecoder: '',     // 自定义音频解码器优先级（mpv ad），如 aac,opus,flac
    vo: '',               // 自定义视频输出驱动（mpv vo）；留空跟随 video.vo；重启生效
    gpuApi: 'auto',       // auto | d3d11 | vulkan | opengl；重启生效
    gpuContext: 'auto'    // auto | d3d11 | winvk | win | displayvk；重启生效
  },
  advanced: {
    mpvConfigDir: MPV_CONFIG_DIR,
    screenshotDir: DEFAULT_SCREENSHOT_DIR,
    extraArgs: '',
    useSystemMpvConfig: false
  }
};

const DEFAULT_MPV_CONF = `# MPV-Q — mpv 配置
# 这里的内容会被 mpv 原生读取，可自由修改。
# 详细说明见 https://mpv.io/manual/master/

# 画质与解码
hwdec=auto
vo=gpu-next
gpu-api=d3d11
keepaspect=yes

# 播放行为
keep-open=yes
input-default-bindings=yes
# 续播记录由播放器显式写入（停止/退出），避免片尾竞态写回位置
save-position-on-quit=no

# 截图
screenshot-format=png

# 字幕
sub-auto=fuzzy
sub-font-size=48
slang=zh,en,chi,eng

# OSD（Tab 信息面板 / 屏幕提示）
# 使用深色底框，避免浅色画面下文字难以辨认。
osd-border-style=opaque-box
`;

const DEFAULT_INPUT_CONF = `# MPV-Q — 按键绑定
# 语法与 mpv 原生 input.conf 完全一致。
# 支持 Lua/JS 脚本通过 script-binding 调用。

# 基础播放
SPACE cycle pause
RIGHT seek 5
LEFT seek -5
UP seek 60
DOWN seek -60
# 退出播放器请用 Q / Ctrl+Q 或关闭窗口（由播放器外壳统一保存进度后退出）；
# 不要在这里绑定 quit，否则 mpv 单独退出会让播放器失去画面与声音。
m cycle mute

# A-B 循环：第一次设为 A 点，第二次设为 B 点，第三次清除
l ab-loop

# 音量
9 add volume -5
0 add volume 5

# 截图
s screenshot
S screenshot video

# 播放列表
ENTER playlist-next
BS playlist-prev

# 帧步进
. frame-step
, frame-back-step

# 视频信息与解码器信息（mpv 原生 stats）
TAB script-binding stats/display-stats-toggle

# 重新载入 input.conf（修改按键绑定后无需重启）
Shift+I load-input-conf
`;

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
function tryEnsureDir(dir) {
  if (!dir) return false;
  try { fs.mkdirSync(dir, { recursive: true }); return true; } catch (e) { return false; }
}

// mpv stats 信息面板配色：ASS 颜色按 BBGGRR 顺序书写（不是 RGB）。
// 标签白色粗体、数值暖黄色（#FFE08A），配合深色半透明底框，避免蓝色系同色且亮画面看不清。
// ass_b1 / ass_b0 会覆盖 stats.lua 中 bold() 的前景色：标签白色，标签结束后恢复数值暖黄色。
const STATS_OPTS_CONTENT = `# MPV-Q — Tab 信息面板配色
# ASS 颜色格式 BBGGRR；白色粗体标签 + 暖黄色数值 + 深色底框，亮暗画面都可读。
font_color=8AE0FF
ass_b1={\\b1\\1c&HFFFFFF&}
ass_b0={\\b0\\1c&H8AE0FF&}
border_color=000000
border_size=3
alpha=10
plot_color=B0FF8C
plot_bg_color=201A14
plot_bg_border_color=3A4650
`;

// v1.13.0 的旧默认配色（全屏同色、无底框）。只迁移“完全未改动”的旧默认文件，
// 用户自行改过 stats.conf 时保持原样。
const LEGACY_STATS_OPTS_CONTENT = `# MPC-Q — Tab 信息面板配色
# ASS 颜色格式 BBGGRR；FFDC78 是浅青色，配黑色描边保证亮画面下可读。
font_color=FFDC78
border_color=000000
border_size=2.5
alpha=00
plot_color=FFDC78
plot_bg_color=1A1A1A
`;

// v1.15.4 的默认配色：当时误把 RGB 写成 BBGGRR（FFF3D8 实际显示为浅蓝），一并迁移修正。
const V154_STATS_OPTS_CONTENT = `# MPC-Q — Tab 信息面板配色
# ASS 颜色格式 BBGGRR；白色粗体标签 + 亮青色数值 + 深色底框，亮暗画面都可读。
font_color=FFF3D8
ass_b1={\\b1\\1c&HFFFFFF&}
ass_b0={\\b0\\1c&HFFF3D8&}
border_color=000000
border_size=3
alpha=10
plot_color=FFE77F
plot_bg_color=201A14
plot_bg_border_color=3A4650
`;

// 启动 mpv 时也会通过命令行强制覆盖这些配色（命令行优先级高于 stats.conf），
// 避免旧版本或用户遗留的旧默认 stats.conf 让面板继续显示成一片蓝色。
const STATS_STYLE_CLI_OPTS = '--script-opts=stats-font_color=8AE0FF,stats-ass_b1={\\\\b1\\\\1c&HFFFFFF&},stats-ass_b0={\\\\b0\\\\1c&H8AE0FF&},stats-plot_color=B0FF8C,stats-plot_bg_color=201A14,stats-plot_bg_border_color=3A4650,stats-border_color=000000,stats-border_size=3,stats-alpha=10';

/** 写入/升级默认配色；用户自行修改过 stats.conf 时尽量保留，但旧版默认蓝色配色必定迁移。 */
function ensureStatsStyle(dir) {
  try {
    const optsDir = path.join(dir, 'script-opts');
    ensureDir(optsDir);
    const file = path.join(optsDir, 'stats.conf');
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, STATS_OPTS_CONTENT, 'utf8');
      return;
    }
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const cur = raw.replace(/\r\n/g, '\n').trim();
    if (cur === STATS_OPTS_CONTENT.trim()) return;
    const isLegacyDefault = cur === LEGACY_STATS_OPTS_CONTENT.trim() || cur === V154_STATS_OPTS_CONTENT.trim();
    const hasOldBlue = /^\s*font_color\s*=\s*(FFDC78|FFF3D8)\s*$/im.test(cur);
    if (isLegacyDefault || hasOldBlue) {
      fs.writeFileSync(file, STATS_OPTS_CONTENT, 'utf8');
    }
  } catch (e) { /* 只读配置目录时跳过 */ }
}

/** 老版本升级：为 OSD 提示与 Tab 信息面板启用深色底框，不覆盖用户已设置的边框样式。 */
function ensureOsdBorderStyleConfig(dir) {
  try {
    const conf = path.join(dir, 'mpv.conf');
    if (!fs.existsSync(conf)) {
      fs.writeFileSync(conf, DEFAULT_MPV_CONF, 'utf8');
      return;
    }
    const text = fs.readFileSync(conf, 'utf8');
    if (/^\s*osd-border-style\s*=/m.test(text)) return;
    fs.appendFileSync(conf,
      '\n# Tab 信息面板使用深色底框，提升亮画面可读性\nosd-border-style=opaque-box\n', 'utf8');
  } catch (e) { /* 只读配置目录时跳过 */ }
}

/** 老版本升级：强制让 mpv 不要自行写续播记录（由播放器在停止/退出时显式写入）。 */
function ensureSavePositionConfig(dir) {
  try {
    const conf = path.join(dir, 'mpv.conf');
    if (!fs.existsSync(conf)) {
      fs.writeFileSync(conf, DEFAULT_MPV_CONF, 'utf8');
      return;
    }
    let text = fs.readFileSync(conf, 'utf8');
    if (!/^\s*save-position-on-quit\s*=/m.test(text)) {
      fs.appendFileSync(conf,
        '\n# 续播记录由播放器显式写入（停止/退出），避免片尾竞态写回位置\nsave-position-on-quit=no\n', 'utf8');
      return;
    }
    // 旧版本默认在 mpv.conf 写了 save-position-on-quit=yes。它会在 mpv 退出时
    // 再次写一遍 watch_later，且此时 start 字段丢失，把播放器刚保存的续播点覆盖成
    // 只剩 volume 的记录。这里统一纠正为 no，保证退出后续播记录由外壳完整写入。
    if (/^\s*save-position-on-quit\s*=\s*yes\b/im.test(text)) {
      text = text.replace(/^(\s*)save-position-on-quit\s*=\s*yes\b.*$/gim,
        '$1# 续播记录由播放器显式写入（停止/退出），避免 mpv 退出时覆盖续播位置\n$1save-position-on-quit=no');
      fs.writeFileSync(conf, text, 'utf8');
    }
  } catch (e) { /* 只读配置目录时跳过 */ }
}

/** 老版本升级：补齐 Tab 信息面板、重载快捷键与双击暂停绑定，不覆盖用户自定义按键。 */
function ensureInputBindings(dir) {
  try {
    const input = path.join(dir, 'input.conf');
    // mpv 0.42 的 load-input-conf 必须带明确文件路径（无参数会报 invalid parameter），
    // 因此内置重载快捷键始终写入当前配置目录 input.conf 的绝对路径，避免随包升级后失效。
    const reloadBinding = `Shift+I load-input-conf "${input.replace(/\\/g, '/')}"`;
    if (!fs.existsSync(input)) {
      fs.writeFileSync(input, DEFAULT_INPUT_CONF, 'utf8');
    }
    let text = fs.readFileSync(input, 'utf8');
    let changed = false;
    // 旧版默认把 q quit / f cycle fullscreen 写进 input.conf，但退出与全屏现在由
    // Electron 外壳接管：mpv 单独退出会让播放器失去画面与声音，单独全屏会脱离嵌入窗口。
    // 只处理真正的活动绑定行（行首 q/f），注释行保持不变。
    if (/^\s*q\s+quit\b/im.test(text)) {
      text = text.replace(/^(\s*)q\s+quit\b.*$/gim,
        '$1# q quit  # MPV-Q：退出由外壳保存进度后统一处理，避免 mpv 单独退出导致没有画面');
      changed = true;
    }
    if (/^\s*f\s+cycle\s+fullscreen\b/im.test(text)) {
      text = text.replace(/^(\s*)f\s+cycle\s+fullscreen\b.*$/gim,
        '$1# f cycle fullscreen  # MPV-Q：全屏由外壳接管，避免 mpv 脱离嵌入窗口');
      changed = true;
    }
    const additions = [];
    if (!/^\s*TAB\s+/m.test(text)) {
      additions.push('\n# 视频信息与解码器信息（mpv 原生 stats）\nTAB script-binding stats/display-stats-toggle\n');
    }
    if (/^\s*Shift\+I\s+load-input-conf\b/im.test(text)) {
      const next = text.replace(/^(\s*)Shift\+I\s+load-input-conf\b.*$/gim, `$1${reloadBinding}`);
      if (next !== text) { text = next; changed = true; }
    } else if (!/^\s*Shift\+I\s+/m.test(text)) {
      additions.push(`\n# 重新载入 input.conf（修改按键绑定后无需重启）\n${reloadBinding}\n`);
    }
    if (additions.length) { text += additions.join(''); changed = true; }
    if (changed) fs.writeFileSync(input, text, 'utf8');
  } catch (e) { /* 只读配置目录时跳过 */ }
}

/** 清理旧品牌遗留的桥接脚本，避免与新的 mpvq_bridge.lua 重复绑定右键/滚轮。 */
function removeLegacyBridge(dir) {
  try {
    // MPC-Q 时代的内置桥接脚本：名字与 user-data 命名空间都已更换，残留会导致重复绑定。
    const previous = path.join(dir, 'scripts', 'mpcq_bridge.lua');
    if (fs.existsSync(previous)) fs.unlinkSync(previous);
    const legacy = path.join(dir, 'scripts', 'aurora_bridge.lua');
    if (fs.existsSync(legacy)) {
      const text = fs.readFileSync(legacy, 'utf8');
      if (text.includes('Aurora Player 输入桥接脚本')) fs.unlinkSync(legacy);
    }
  } catch (e) { /* 只读或无权限时忽略 */ }
}

/** 将旧品牌写入的 WebDAV 稳定引用 mpcq-nas:// 统一迁移为 mpvq-nas://，并修正旧品牌默认路径。 */
function migrateLegacyBranding(settings) {
  const oldScheme = /^mpcq-nas:\/\//i;
  const fix = v => (typeof v === 'string' ? v.replace(oldScheme, 'mpvq-nas://') : v);
  const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' &&
    path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  try {
    const pb = settings && settings.playback;
    if (pb) {
      if (Array.isArray(pb.recentFiles)) {
        // 新旧 scheme 同时存在时去重，避免最近播放出现两条指向同一网络文件的记录。
        const seen = new Set();
        const recent = [];
        for (const f of pb.recentFiles) {
          const nf = fix(f);
          const key = (typeof nf === 'string' && /^mpvq-nas:\/\//i.test(nf)) ? nf.toLowerCase() : nf;
          if (seen.has(key)) continue;
          seen.add(key);
          recent.push(nf);
        }
        pb.recentFiles = recent;
      }
      if (pb.resumePositions && typeof pb.resumePositions === 'object' && !Array.isArray(pb.resumePositions)) {
        const migrated = {};
        const legacyEntries = [];
        // 先保留已经是新 scheme 的记录，再补入旧记录，确保同名时新记录优先、不被旧记录覆盖。
        for (const [k, v] of Object.entries(pb.resumePositions)) {
          if (oldScheme.test(k)) legacyEntries.push([k, v]);
          else migrated[k] = v;
        }
        for (const [k, v] of legacyEntries) {
          const nk = fix(k);
          if (!(nk in migrated)) migrated[nk] = v;
        }
        pb.resumePositions = migrated;
      }
    }
    const adv = settings && settings.advanced;
    if (adv && typeof adv === 'object') {
      // 旧品牌默认截图目录/配置目录迁移到新品牌目录，用户自定义的其它路径保持不变。
      const legacyShots = ['MPC-Q', 'Aurora Player'].map(n => path.join(os.homedir(), 'Pictures', n));
      if (legacyShots.some(d => samePath(d, adv.screenshotDir))) adv.screenshotDir = DEFAULT_SCREENSHOT_DIR;
      const legacyMpvDirs = LEGACY_DATA_DIRS.map(d => path.join(d, 'mpv'));
      if (legacyMpvDirs.some(d => samePath(d, adv.mpvConfigDir))) adv.mpvConfigDir = MPV_CONFIG_DIR;
    }
  } catch (e) { /* 个别异常字段不影响加载 */ }
  return settings;
}

/** 更新旧配置文件中由旧品牌写入的注释头（仅替换标准注释前缀，不改动用户内容）。 */
function migrateBrandComments(dir) {
  for (const rel of ['mpv.conf', 'input.conf', path.join('script-opts', 'stats.conf')]) {
    try {
      const file = path.join(dir, rel);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const next = text
        .replace(/# MPC-Q(?=[ —-])/g, '# MPV-Q')
        .replace(/# MPC-Q：/g, '# MPV-Q：');
      if (next !== text) fs.writeFileSync(file, next, 'utf8');
    } catch (e) { /* 只读或无权限时忽略 */ }
  }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

/**
 * 按默认设置的结构清理外部配置文件。
 * 手改/损坏的 settings.json（如 "advanced": null、"recentFiles": "x"）不能把整份配置
 * 变成错误类型，否则启动阶段访问 settings.advanced.screenshotDir 会直接崩溃。
 */
function sanitizeValue(value, fallback) {
  if (Array.isArray(fallback)) {
    return Array.isArray(value)
      ? value.filter(v => typeof v === 'string' && v).slice(0, 20)
      : cloneJson(fallback);
  }
  if (isPlainObject(fallback)) {
    const keys = Object.keys(fallback);
    if (!keys.length) {
      // 动态映射（目前是 playback.resumePositions）：只保留形如进度记录的对象。
      const out = {};
      if (isPlainObject(value)) {
        for (const [k, v] of Object.entries(value)) {
          if (!isPlainObject(v)) continue;
          const rec = {};
          if (typeof v.pos === 'number' && Number.isFinite(v.pos)) rec.pos = v.pos;
          if (typeof v.duration === 'number' && Number.isFinite(v.duration)) rec.duration = v.duration;
          if (typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt)) rec.updatedAt = v.updatedAt;
          out[k] = rec;
        }
      }
      return out;
    }
    const src = isPlainObject(value) ? value : {};
    const out = {};
    for (const k of keys) out[k] = sanitizeValue(src[k], fallback[k]);
    return out;
  }
  if (typeof fallback === 'number') {
    return (typeof value === 'number' && Number.isFinite(value)) ? value : fallback;
  }
  if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
  if (typeof fallback === 'string') return typeof value === 'string' ? value : fallback;
  return value === undefined ? fallback : value;
}

function sanitizeSettings(raw) {
  const out = sanitizeValue(raw, DEFAULT_SETTINGS);
  // windowBounds 是可选动态字段（不在默认设置里），合法时单独保留供窗口恢复位置使用。
  const wb = isPlainObject(raw) && isPlainObject(raw.general) ? raw.general.windowBounds : null;
  if (isPlainObject(wb) && ['x', 'y', 'width', 'height'].every(k => typeof wb[k] === 'number' && Number.isFinite(wb[k]))) {
    out.general.windowBounds = { x: wb.x, y: wb.y, width: wb.width, height: wb.height };
  }
  return out;
}

function deepMerge(target, source) {
  if (!isPlainObject(target) || !isPlainObject(source)) return target;
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (isPlainObject(value)) {
      if (!isPlainObject(target[key])) target[key] = {};
      deepMerge(target[key], value);
    } else if (Array.isArray(value)) {
      target[key] = value.slice();
    } else {
      // 用户修改必须覆盖旧值；原实现只在 undefined 时赋值，导致任何设置都保存不了。
      target[key] = value;
    }
  }
  return target;
}

class ConfigManager {
  constructor() {
    this.dataDir = DATA_DIR;
    this.mpvConfigDir = MPV_CONFIG_DIR;
    this.settingsPath = SETTINGS_FILE;
    this._resolvedScreenshotDir = '';
    this._customConfigFailed = false;
    this.settings = this.load();
    this.ensureStructure();
  }

  ensureStructure() {
    ensureDir(DATA_DIR);
    ensureDir(MPV_CONFIG_DIR);
    ensureDir(path.join(MPV_CONFIG_DIR, 'scripts'));
    ensureDir(path.join(MPV_CONFIG_DIR, 'script-opts'));
    // mpv 把续播记录写进 watch_later 子目录，预先建好避免只读环境下创建失败。
    ensureDir(path.join(MPV_CONFIG_DIR, 'watch_later'));
    // 截图目录来自用户配置：手动改坏 settings.json、目录被删除或指向普通文件时不能拖垮启动，
    // 失败时依次回落到默认图片目录与数据目录下的 screenshots。
    const requestedShot = this.settings.advanced.screenshotDir || DEFAULT_SCREENSHOT_DIR;
    if (tryEnsureDir(requestedShot)) {
      this._resolvedScreenshotDir = requestedShot;
    } else if (tryEnsureDir(DEFAULT_SCREENSHOT_DIR)) {
      this._resolvedScreenshotDir = DEFAULT_SCREENSHOT_DIR;
    } else {
      const dataShot = path.join(DATA_DIR, 'screenshots');
      tryEnsureDir(dataShot);
      this._resolvedScreenshotDir = dataShot;
    }
    const conf = path.join(MPV_CONFIG_DIR, 'mpv.conf');
    const input = path.join(MPV_CONFIG_DIR, 'input.conf');
    if (!fs.existsSync(conf)) fs.writeFileSync(conf, DEFAULT_MPV_CONF, 'utf8');
    if (!fs.existsSync(input)) fs.writeFileSync(input, DEFAULT_INPUT_CONF, 'utf8');
    ensureSavePositionConfig(MPV_CONFIG_DIR);
    ensureOsdBorderStyleConfig(MPV_CONFIG_DIR);
    ensureInputBindings(MPV_CONFIG_DIR);
    ensureStatsStyle(MPV_CONFIG_DIR);
    migrateBrandComments(MPV_CONFIG_DIR);
    this.installBundledPlugins(MPV_CONFIG_DIR);
    removeLegacyBridge(MPV_CONFIG_DIR);
    const custom = this.settings.advanced.useSystemMpvConfig && this.settings.advanced.mpvConfigDir
      ? this.settings.advanced.mpvConfigDir : '';
    this._customConfigFailed = false;
    if (custom && path.resolve(custom) !== path.resolve(MPV_CONFIG_DIR)) {
      // 自定义配置目录可能位于已断开的移动硬盘/网络盘，初始化任何一步失败都回落到默认目录。
      try {
        if (!tryEnsureDir(custom) || !tryEnsureDir(path.join(custom, 'watch_later')) ||
            !tryEnsureDir(path.join(custom, 'scripts')) || !tryEnsureDir(path.join(custom, 'script-opts'))) {
          throw new Error('custom config dir unavailable');
        }
        ensureSavePositionConfig(custom);
        ensureOsdBorderStyleConfig(custom);
        ensureInputBindings(custom);
        ensureStatsStyle(custom);
        migrateBrandComments(custom);
        this.installBundledPlugins(custom);
        removeLegacyBridge(custom);
      } catch (e) {
        this._customConfigFailed = true;
      }
    }
  }

  installBundledPlugins(configDir) {
    const scripts = path.join(configDir, 'scripts');
    ensureDir(scripts);
    for (const plugin of BUNDLED_PLUGINS) {
      if (!fs.existsSync(plugin.source)) continue;
      const target = path.join(scripts, plugin.name);
      // 内置插件（输入桥接与弹幕）属于播放器实现的一部分，升级时必须同步覆盖，
      // 否则修复过的 Lua 逻辑在老用户机器上仍然是旧版本。用户自己的第三方脚本不在该列表中，不受影响。
      try { fs.copyFileSync(plugin.source, target); } catch (e) { /* 只读目录则跳过 */ }
    }
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      const merged = sanitizeSettings(deepMerge(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), raw));
      const before = JSON.stringify(merged);
      const migrated = migrateLegacyBranding(merged);
      // 需要比较整份设置（不仅 playback）：截图目录、自定义 mpv 配置目录也会被迁移并写回。
      if (JSON.stringify(migrated) !== before) {
        try {
          fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
          fs.writeFileSync(SETTINGS_FILE, JSON.stringify(migrated, null, 2), 'utf8');
        } catch (e) { /* 只读目录时仅在内存中迁移 */ }
      }
      return migrated;
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  _persist(next) {
    ensureDir(DATA_DIR);
    // 先落盘成功再替换内存状态：写文件失败（只读/磁盘满）时内存不能提前变成未保存的新配置。
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
    this.settings = next;
    this.ensureStructure();
    return this.settings;
  }

  save(settings) {
    // 在副本上合并，避免 deepMerge 先改掉 this.settings，导致写盘失败时内存配置已被污染。
    const next = settings ? sanitizeSettings(deepMerge(cloneJson(this.settings), settings)) : this.settings;
    return this._persist(next);
  }

  reset() {
    return this._persist(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
  }

  get(key) { return key ? this.settings[key] : this.settings; }

  getMpvConfigDir() {
    if (this._customConfigFailed) return MPV_CONFIG_DIR;
    return this.settings.advanced.useSystemMpvConfig && this.settings.advanced.mpvConfigDir
      ? this.settings.advanced.mpvConfigDir
      : MPV_CONFIG_DIR;
  }

  getScreenshotDir() {
    return this._resolvedScreenshotDir ||
      this.settings.advanced.screenshotDir || DEFAULT_SCREENSHOT_DIR;
  }

  readMpvConf() {
    const p = path.join(this.getMpvConfigDir(), 'mpv.conf');
    try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; }
  }

  writeMpvConf(text) {
    ensureDir(this.getMpvConfigDir());
    fs.writeFileSync(path.join(this.getMpvConfigDir(), 'mpv.conf'), text, 'utf8');
  }

  readInputConf() {
    const p = path.join(this.getMpvConfigDir(), 'input.conf');
    try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; }
  }

  writeInputConf(text) {
    ensureDir(this.getMpvConfigDir());
    fs.writeFileSync(path.join(this.getMpvConfigDir(), 'input.conf'), text, 'utf8');
  }

  listScripts() {
    const dir = path.join(this.getMpvConfigDir(), 'scripts');
    ensureDir(dir);
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(lua|js)(\.disabled)?$/i.test(e.name))
      .map(e => {
        const enabled = !/\.disabled$/i.test(e.name);
        return {
          name: e.name.replace(/\.disabled$/i, ''),
          file: e.name,
          enabled,
          path: path.join(dir, e.name)
        };
      });
  }

  toggleScript(file) {
    const dir = path.join(this.getMpvConfigDir(), 'scripts');
    // 只允许操作 scripts/ 目录下的 .lua/.js（含 .disabled）文件，不接受路径分隔符或其它文件名。
    const name = path.basename(String(file || ''));
    if (!/^[^\\/]+\.(lua|js)(\.disabled)?$/i.test(name)) return this.listScripts();
    const current = path.join(dir, name);
    const disabled = /\.disabled$/i.test(name);
    const target = path.join(dir, disabled ? name.replace(/\.disabled$/i, '') : name + '.disabled');
    if (fs.existsSync(current)) fs.renameSync(current, target);
    return this.listScripts();
  }

  /** 记录最近播放的文件（最新在前，去重，最多 20 条）。 */
  addRecentFile(filePath) {
    if (!filePath || typeof filePath !== 'string' || /^(av|lavfi):\/\//i.test(filePath)) return;
    const list = (this.settings.playback.recentFiles || []).filter(p => p !== filePath);
    list.unshift(filePath);
    this.settings.playback.recentFiles = list.slice(0, 20);
    try {
      ensureDir(DATA_DIR);
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch (e) { /* 设置写失败不影响播放 */ }
  }

  getRecentFiles() { return (this.settings.playback.recentFiles || []).slice(); }

  /** 读取某个稳定来源保存的续播位置；没有有效记录时返回 null。 */
  getResumePosition(key) {
    if (!key) return null;
    const map = this.settings.playback.resumePositions || {};
    const rec = map[key];
    if (!rec || typeof rec !== 'object') return null;
    if (typeof rec.pos !== 'number' || !Number.isFinite(rec.pos) || rec.pos <= 0.05) return null;
    return rec;
  }

  /** 保存续播位置（最多保留 100 条，按更新时间淘汰最旧记录）。 */
  setResumePosition(key, pos, duration) {
    if (!key || typeof pos !== 'number' || !Number.isFinite(pos) || pos <= 0.05) return;
    if (!this.settings.playback.resumePositions || typeof this.settings.playback.resumePositions !== 'object') {
      this.settings.playback.resumePositions = {};
    }
    const map = this.settings.playback.resumePositions;
    map[key] = {
      pos: Math.round(pos * 1000) / 1000,
      duration: (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) ? duration : 0,
      updatedAt: Date.now()
    };
    const keys = Object.keys(map);
    if (keys.length > 100) {
      keys.sort((a, b) => (Number(map[a] && map[a].updatedAt) || 0) - (Number(map[b] && map[b].updatedAt) || 0));
      for (const oldKey of keys.slice(0, keys.length - 100)) delete map[oldKey];
    }
    try {
      ensureDir(DATA_DIR);
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch (e) { /* 设置写失败不影响播放 */ }
  }

  /** 清除某个来源的续播位置（例如播到片尾或用户关闭记忆后）。 */
  clearResumePosition(key) {
    if (!key) return;
    const map = this.settings.playback.resumePositions;
    if (!map || typeof map !== 'object' || !(key in map)) return;
    delete map[key];
    try {
      ensureDir(DATA_DIR);
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch (e) { /* 忽略 */ }
  }

  openConfigDir() { return this.getMpvConfigDir(); }
}

/** 生成「默认值 + 补丁」合并后的设置副本，不修改原对象。 */
function mergeSettings(base, patch) {
  const merged = cloneJson(isPlainObject(base) ? base : DEFAULT_SETTINGS);
  deepMerge(merged, patch);
  return sanitizeSettings(merged);
}

module.exports = {
  ConfigManager, DEFAULT_SETTINGS, DEFAULT_MPV_CONF, DEFAULT_INPUT_CONF, mergeSettings, STATS_STYLE_CLI_OPTS,
  DATA_DIR, MPV_CONFIG_DIR, DEFAULT_SCREENSHOT_DIR
};
