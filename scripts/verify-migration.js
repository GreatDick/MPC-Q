'use strict';
/**
 * v1.16.x 更名迁移回归：
 * - MPC-Q / Aurora Player 数据目录 -> MPV-Q（含空 MPV-Q 目录预建时的合并复制）
 * - mpcq-nas:// -> mpvq-nas://（最近播放去重、续播记录新键优先）
 * - 旧默认截图目录 / 自定义 mpv 配置目录迁移，用户自定义路径保留
 * - 旧桥接脚本清理、旧配色迁移、用户自定义 stats.conf 保留
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CONFIG_JS = path.resolve(__dirname, '..', 'src', 'main', 'config.js');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mpvq-migration-test-'));
let total = 0;
let failed = 0;

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}
function read(file) { return fs.readFileSync(file, 'utf8'); }

function runApp(appdata) {
  const code = `const c = require(${JSON.stringify(CONFIG_JS)}); const m = new c.ConfigManager();` +
    `process.stdout.write(JSON.stringify({ dataDir: m.dataDir, mpvConfigDir: m.mpvConfigDir, activeMpvDir: m.getMpvConfigDir(), shotDir: m.getScreenshotDir(), settings: m.settings }));`;
  const r = spawnSync(process.execPath, ['-e', code], {
    env: Object.assign({}, process.env, { APPDATA: appdata }),
    encoding: 'utf8',
    windowsHide: true
  });
  if (r.status !== 0) throw new Error('子进程加载配置失败: ' + (r.stderr || r.stdout || r.error));
  return JSON.parse(r.stdout);
}

function check(name, fn) {
  total++;
  try {
    fn();
    console.log('[PASS] ' + name);
  } catch (e) {
    failed++;
    console.log('[FAIL] ' + name + ' -> ' + (e && e.message ? e.message : e));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: 期望 ${b}，实际 ${a}`);
}
function ok(cond, label) { if (!cond) throw new Error(label); }

const OLD_SHOT = path.join(os.homedir(), 'Pictures', 'MPC-Q');
const NEW_SHOT = path.join(os.homedir(), 'Pictures', 'MPV-Q');

try {
  // ---------- 场景 1：从 MPC-Q 首次升级（完整迁移 + 去重/优先级） ----------
  {
    const appdata = path.join(ROOT, 'case1');
    const legacy = path.join(appdata, 'MPC-Q');
    const mpvDir = path.join(legacy, 'mpv');
    const settings = {
      version: 1,
      video: { vo: 'gpu' },
      playback: {
        recentFiles: ['mpcq-nas://conn/a.mp4', 'mpvq-nas://conn/a.mp4', 'C:\\video.mp4'],
        resumePositions: {
          'mpcq-nas://conn/a.mp4': { pos: 10, duration: 100, updatedAt: 1 },
          'mpvq-nas://conn/a.mp4': { pos: 20, duration: 100, updatedAt: 2 },
          'mpvq-nas://conn/b.mp4': { pos: 30, duration: 100, updatedAt: 3 }
        }
      },
      advanced: { useSystemMpvConfig: true, screenshotDir: OLD_SHOT, mpvConfigDir: path.join(mpvDir) }
    };
    write(path.join(legacy, 'settings.json'), JSON.stringify(settings, null, 2));
    write(path.join(mpvDir, 'mpv.conf'), '# MPC-Q — mpv 配置\nvo=gpu-next\n# 自定义保留行\n');
    write(path.join(mpvDir, 'input.conf'), '# MPC-Q — 按键绑定\nq quit\nSPACE cycle pause\n');
    write(path.join(mpvDir, 'script-opts', 'stats.conf'),
      '# MPC-Q — Tab 信息面板配色\n# ASS 颜色格式 BBGGRR；白色粗体标签 + 亮青色数值 + 深色底框，亮暗画面都可读。\n' +
      'font_color=FFF3D8\nass_b1={\\b1\\1c&HFFFFFF&}\nass_b0={\\b0\\1c&HFFF3D8&}\nborder_color=000000\nborder_size=3\n' +
      'alpha=10\nplot_color=FFE77F\nplot_bg_color=201A14\nplot_bg_border_color=3A4650\n');
    write(path.join(mpvDir, 'scripts', 'mpcq_bridge.lua'), '-- old bridge\n');

    const out = runApp(appdata);
    const newDir = path.join(appdata, 'MPV-Q');
    check('首次升级：旧数据目录整体改名并保留设置与自定义 mpv 配置', () => {
      ok(fs.existsSync(newDir), '未生成 MPV-Q 目录');
      ok(!fs.existsSync(legacy), '旧 MPC-Q 目录仍存在（应已改名）');
      eq(out.dataDir, newDir, 'dataDir');
      eq(out.settings.video.vo, 'gpu', '自定义 video.vo');
      eq(out.settings.advanced.screenshotDir, NEW_SHOT, '旧默认截图目录应迁移');
      eq(out.settings.advanced.mpvConfigDir, path.join(newDir, 'mpv'), '旧 mpv 配置目录');
      const saved = JSON.parse(read(path.join(newDir, 'settings.json')));
      eq(saved.playback.recentFiles, ['mpvq-nas://conn/a.mp4', 'C:\\video.mp4'], '最近播放迁移并去重');
      eq(saved.playback.resumePositions['mpvq-nas://conn/a.mp4'].pos, 20, '续播同名记录新键优先');
      eq(saved.playback.resumePositions['mpvq-nas://conn/b.mp4'].pos, 30, '新 scheme 记录保留');
      ok(!('mpcq-nas://conn/a.mp4' in saved.playback.resumePositions), '旧续播键未清理');
    });
    check('首次升级：旧桥接脚本清理并安装新桥接，注释头与服务端配置更新', () => {
      const mpv = path.join(newDir, 'mpv');
      ok(!fs.existsSync(path.join(mpv, 'scripts', 'mpcq_bridge.lua')), '旧 mpcq_bridge.lua 未清理');
      ok(fs.existsSync(path.join(mpv, 'scripts', 'mpvq_bridge.lua')), '新 mpvq_bridge.lua 未安装');
      const conf = read(path.join(mpv, 'mpv.conf'));
      ok(conf.startsWith('# MPV-Q — mpv 配置'), 'mpv.conf 注释头未更名');
      ok(conf.includes('# 自定义保留行'), 'mpv.conf 用户内容丢失');
      const input = read(path.join(mpv, 'input.conf'));
      ok(input.startsWith('# MPV-Q — 按键绑定'), 'input.conf 注释头未更名');
      ok(/^# q quit\b/m.test(input), '旧 q quit 绑定未停用');
      const stats = read(path.join(mpv, 'script-opts', 'stats.conf'));
      ok(stats.startsWith('# MPV-Q — Tab 信息面板配色'), 'stats.conf 注释头未更名');
      ok(/^font_color=8AE0FF$/m.test(stats), '旧默认蓝色 stats.conf 未迁移为暖色');
    });
  }

  // ---------- 场景 2：MPV-Q 目录已被预建为空目录 / 只有缓存，仍合并旧数据 ----------
  {
    const appdata = path.join(ROOT, 'case2');
    const legacy = path.join(appdata, 'MPC-Q');
    const newDir = path.join(appdata, 'MPV-Q');
    write(path.join(legacy, 'settings.json'), JSON.stringify({
      playback: { recentFiles: ['mpcq-nas://c/x.mp4'], resumePositions: { 'mpcq-nas://c/x.mp4': { pos: 42, duration: 100 } } }
    }));
    write(path.join(legacy, 'mpv', 'mpv.conf'), '# MPC-Q — mpv 配置\nvo=gpu-next\nkeepaspect=yes\n');
    write(path.join(newDir, 'Local State'), 'chromium-cache');
    write(path.join(newDir, 'Cache', 'data.bin'), 'cache');

    const out = runApp(appdata);
    check('预建的空 MPV-Q 目录：合并旧设置、迁移 scheme 且不覆盖已有文件', () => {
      eq(out.settings.playback.recentFiles, ['mpvq-nas://c/x.mp4'], '最近播放');
      const saved = JSON.parse(read(path.join(newDir, 'settings.json')));
      eq(saved.playback.recentFiles, ['mpvq-nas://c/x.mp4'], '落盘最近播放');
      eq(saved.playback.resumePositions['mpvq-nas://c/x.mp4'].pos, 42, '落盘续播位置');
      eq(read(path.join(newDir, 'Local State')), 'chromium-cache', '已有文件被覆盖');
      ok(fs.existsSync(path.join(newDir, 'mpv', 'mpv.conf')), '旧 mpv 配置未合并');
      ok(fs.existsSync(path.join(newDir, 'mpv', 'scripts', 'mpvq_bridge.lua')), '新桥接脚本未安装');
    });
  }

  // ---------- 场景 3：已有新版设置时不拿旧目录覆盖 ----------
  {
    const appdata = path.join(ROOT, 'case3');
    const legacy = path.join(appdata, 'MPC-Q');
    const newDir = path.join(appdata, 'MPV-Q');
    write(path.join(legacy, 'settings.json'), JSON.stringify({
      video: { vo: 'gpu' }, playback: { recentFiles: ['C:\\old.mp4'] }
    }));
    write(path.join(newDir, 'settings.json'), JSON.stringify({
      video: { vo: 'vulkan' }, playback: { recentFiles: ['C:\\new.mp4'] }
    }));
    const out = runApp(appdata);
    check('已有新版 settings.json：保留新设置，不被旧目录覆盖', () => {
      eq(out.settings.video.vo, 'vulkan', '新设置被旧目录覆盖');
      eq(out.settings.playback.recentFiles, ['C:\\new.mp4'], '最近播放被旧目录覆盖');
    });
  }

  // ---------- 场景 4：更早的 Aurora Player 目录 + 旧桥接清理 ----------
  {
    const appdata = path.join(ROOT, 'case4');
    const legacy = path.join(appdata, 'Aurora Player');
    write(path.join(legacy, 'settings.json'), JSON.stringify({
      video: { vo: 'gpu' }, advanced: { screenshotDir: path.join(os.homedir(), 'Pictures', 'Aurora Player') }
    }));
    write(path.join(legacy, 'mpv', 'scripts', 'aurora_bridge.lua'), '-- Aurora Player 输入桥接脚本\n');
    write(path.join(legacy, 'mpv', 'scripts', 'aurora_bridge.lua.disabled'), '-- old\n');
    const out = runApp(appdata);
    check('Aurora Player 迁移：旧默认截图目录与旧桥接脚本处理', () => {
      const newDir = path.join(appdata, 'MPV-Q');
      ok(fs.existsSync(newDir), '未迁移 Aurora Player 目录');
      eq(out.settings.video.vo, 'gpu', '设置保留');
      eq(out.settings.advanced.screenshotDir, NEW_SHOT, 'Aurora 默认截图目录迁移');
      ok(!fs.existsSync(path.join(newDir, 'mpv', 'scripts', 'aurora_bridge.lua')), '旧 aurora_bridge.lua 未清理');
      ok(fs.existsSync(path.join(newDir, 'mpv', 'scripts', 'mpvq_bridge.lua')), '新桥接未安装');
    });
  }

  // ---------- 场景 5：用户自定义 stats.conf 不被默认配色覆盖，只更名注释头 ----------
  {
    const appdata = path.join(ROOT, 'case5');
    const mpvDir = path.join(appdata, 'MPV-Q', 'mpv');
    write(path.join(appdata, 'MPV-Q', 'settings.json'), JSON.stringify({ version: 1 }));
    write(path.join(mpvDir, 'script-opts', 'stats.conf'),
      '# MPC-Q — Tab 信息面板配色\nfont_color=123456\nborder_size=1\n');
    runApp(appdata);
    check('用户自定义 stats.conf：保留自定义配色，仅把旧品牌注释头改为 MPV-Q', () => {
      const stats = read(path.join(mpvDir, 'script-opts', 'stats.conf'));
      ok(stats.startsWith('# MPV-Q — Tab 信息面板配色'), '注释头未更新');
      ok(/^font_color=123456$/m.test(stats), '用户自定义 font_color 被覆盖');
      ok(/^border_size=1$/m.test(stats), '用户自定义 border_size 被覆盖');
    });
  }

  // ---------- 场景 6：旧统计目标（legacy 默认文件头为 MPC-Q）通过精确匹配迁移 ----------
  {
    const appdata = path.join(ROOT, 'case6');
    const mpvDir = path.join(appdata, 'MPV-Q', 'mpv');
    write(path.join(appdata, 'MPV-Q', 'settings.json'), JSON.stringify({ version: 1 }));
    write(path.join(mpvDir, 'script-opts', 'stats.conf'),
      '# MPC-Q — Tab 信息面板配色\n# ASS 颜色格式 BBGGRR；FFDC78 是浅青色，配黑色描边保证亮画面下可读。\n' +
      'font_color=FFDC78\nborder_color=000000\nborder_size=2.5\nalpha=00\nplot_color=FFDC78\nplot_bg_color=1A1A1A\n');
    runApp(appdata);
    check('旧版默认 stats.conf（MPC-Q 文件头）精确迁移为新配色', () => {
      const stats = read(path.join(mpvDir, 'script-opts', 'stats.conf'));
      ok(stats.startsWith('# MPV-Q — Tab 信息面板配色'), '注释头未更新');
      ok(/^font_color=8AE0FF$/m.test(stats), '旧默认配色未迁移');
      ok(/^ass_b1=/m.test(stats), '新配色缺少 ass_b1');
    });
  }

  // ---------- 场景 7：MPC-Q 只是空壳/缓存时，仍优先迁移 Aurora Player 的 settings.json ----------
  {
    const appdata = path.join(ROOT, 'case7');
    write(path.join(appdata, 'MPC-Q', 'Cache', 'data.bin'), 'cache');
    write(path.join(appdata, 'Aurora Player', 'settings.json'), JSON.stringify({
      video: { vo: 'gpu' }, playback: { recentFiles: ['C:\\aurora.mp4'] }
    }));
    const out = runApp(appdata);
    check('MPC-Q 目录无 settings 且 Aurora 有设置：优先迁移带设置的旧目录', () => {
      eq(out.settings.video.vo, 'gpu', 'Aurora 设置未迁移');
      eq(out.settings.playback.recentFiles, ['C:\\aurora.mp4'], 'Aurora 最近播放未迁移');
    });
  }

  // ---------- 场景 8：新版目录已预建时，合并多个旧品牌目录不因第一个无设置的目录提前结束 ----------
  {
    const appdata = path.join(ROOT, 'case8');
    write(path.join(appdata, 'MPC-Q', 'Cache', 'data.bin'), 'cache');
    write(path.join(appdata, 'Aurora Player', 'settings.json'), JSON.stringify({
      video: { vo: 'gpu' }, advanced: { screenshotDir: path.join(os.homedir(), 'Pictures', 'Aurora Player') }
    }));
    write(path.join(appdata, 'MPV-Q', 'Local State'), 'new-local-state');
    const out = runApp(appdata);
    check('预建 MPV-Q + 多个旧品牌目录：优先合并含 settings 的目录并保留新目录文件', () => {
      eq(out.settings.video.vo, 'gpu', '应合并 Aurora 的设置');
      eq(out.settings.advanced.screenshotDir, NEW_SHOT, 'Aurora 旧默认截图目录应迁移');
      eq(read(path.join(appdata, 'MPV-Q', 'Local State')), 'new-local-state', '新版已有文件被覆盖');
      ok(fs.existsSync(path.join(appdata, 'MPV-Q', 'Cache', 'data.bin')), '其它旧目录的缓存未合并');
    });
  }

  // ---------- 场景 9：损坏/手改的异常字段不能让配置加载崩溃，合法窗口位置需保留 ----------
  {
    const appdata = path.join(ROOT, 'case9');
    const bounds = { x: 100, y: 120, width: 1280, height: 760 };
    write(path.join(appdata, 'MPV-Q', 'settings.json'), JSON.stringify({
      general: { windowBounds: bounds },
      advanced: null,
      playback: { recentFiles: 'not-an-array', resumePositions: ['bad'], defaultVolume: '80' },
      video: { amdFrc: null, hwdec: 123 }
    }));
    const out = runApp(appdata);
    check('异常字段自动回落到默认值，不因 advanced=null 等情况启动崩溃', () => {
      ok(out.settings.advanced && typeof out.settings.advanced === 'object', 'advanced 未回落为对象');
      eq(out.settings.advanced.useSystemMpvConfig, false, 'advanced.useSystemMpvConfig 默认值');
      eq(out.settings.playback.recentFiles, [], 'recentFiles 非数组应回落为空数组');
      eq(out.settings.playback.resumePositions, {}, 'resumePositions 非对象应回落为空对象');
      eq(out.settings.playback.defaultVolume, 80, 'defaultVolume 非数字应回落默认值');
      ok(out.settings.video.amdFrc && out.settings.video.amdFrc.enabled === false, 'amdFrc 未回落为默认对象');
      eq(out.settings.video.hwdec, 'auto', 'hwdec 非字符串应回落默认值');
      eq(out.settings.general.windowBounds, bounds, '合法窗口位置应保留');
    });
  }
// ---------- 场景 10：截图目录 / 自定义 mpv 配置目录被手改成普通文件时不能崩溃，自动回落到可用目录 ----------
  {
    const appdata = path.join(ROOT, 'case10');
    const mpvDir = path.join(appdata, 'MPV-Q', 'mpv');
    const bad = path.join(mpvDir, 'not-a-directory.txt');
    write(bad, 'x');
    write(path.join(appdata, 'MPV-Q', 'settings.json'), JSON.stringify({
      advanced: { screenshotDir: bad, useSystemMpvConfig: true, mpvConfigDir: bad }
    }));
    const out = runApp(appdata);
    check('截图目录/自定义配置目录不可用时启动不崩溃并回落', () => {
      ok(out.shotDir && path.resolve(out.shotDir) !== path.resolve(bad), '截图目录未回落到可用目录');
      ok(out.activeMpvDir && path.resolve(out.activeMpvDir) !== path.resolve(bad), '自定义配置目录未回落');
      ok(fs.existsSync(out.shotDir), '回落后的截图目录不存在');
      ok(fs.existsSync(path.join(out.activeMpvDir, 'input.conf')), '回落后的 mpv 配置目录缺少 input.conf');
    });
  }
} finally {
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (e) {}
}

console.log('\nResult: ' + (total - failed) + '/' + total + ' passed');
process.exit(failed ? 1 : 0);