'use strict';
/** 播放区右键菜单：文件、播放、画面、音频、字幕、设置等全部功能集中于此。 */
class ContextMenu {
  constructor(api, player, helpers) {
    this.api = api;
    this.player = player;
    this.h = helpers;
    api.onContextMenu(pos => this.open(pos));
    api.onContextAction(id => this.run(id));
  }

  get s() { return this.player.state || {}; }
  sep() { return { type: 'separator' }; }
  // 原生菜单不走 DOM，必须在构造时翻译文案。
  item(label, id, enabled = true) { return { label: window.t(label), id, enabled }; }
  check(label, id, checked, enabled = true) { return { label: window.t(label), id, type: 'checkbox', checked, enabled }; }
  radio(label, id, checked, enabled = true) { return { label: window.t(label), id, type: 'radio', checked, enabled }; }
  sub(label, items, enabled = true) { return { label: window.t(label), type: 'submenu', items, enabled }; }

  open(pos) {
    if (window.__mpvqNoPopup) return; // 端到端测试用：只验证事件与菜单内容，不真的弹菜单
    this.api.showContextMenu({ items: this.build(pos), x: pos && pos.x, y: pos && pos.y });
  }

  build(pos) {
    const s = this.s;
    const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
    const hasMedia = !!s['media-title'];
    const tracks = Array.isArray(s['track-list']) ? s['track-list'] : [];

    const audioTracks = tracks.filter(t => t.type === 'audio').map(t =>
      this.radio(`${t.id}. ${t.title || t.lang || window.t('音轨') + ' ' + t.id}${t.default ? window.t('（默认）') : ''}`,
        `aid:${t.id}`, String(s.aid) === String(t.id)));
    audioTracks.push(this.radio('禁用音频', 'aid:no', s.aid === 'no' || s.aid === false));
    const subTracks = tracks.filter(t => t.type === 'sub').map(t =>
      this.radio(`${t.id}. ${t.title || t.lang || window.t('字幕') + ' ' + t.id}${t.default ? window.t('（默认）') : ''}`,
        `sid:${t.id}`, String(s.sid) === String(t.id)));
    subTracks.push(this.radio('关闭字幕', 'sid:no', s.sid === 'no' || s.sid === false));

    const speed = num(s.speed, 1);
    const loopFile = s['loop-file'];
    const loopPlaylist = s['loop-playlist'];
    const loopMode = (loopFile === 'inf' || loopFile === true) ? 'file'
      : (loopPlaylist === 'inf' || loopPlaylist === true) ? 'playlist' : 'off';
    const aspectOverride = s['video-aspect-override'];
    const rotate = num(s['video-rotate'], 0);
    // 勾选状态必须跟随「设置值」，不能用 hwdec-current（硬件不可用时它永远是 no，会误显示为关闭）。
    const hwdecSetting = String(s.hwdecSetting || 'auto');
    const hwdecActualRaw = s['hwdec-current'] || (Array.isArray(s.hwdec) ? s.hwdec[0] : s.hwdec) || '未知';
    const hwdecActual = String(hwdecActualRaw).toLowerCase() === 'no' ? `${hwdecActualRaw}（${window.t('软件解码')}）` : String(hwdecActualRaw);
    const hwdecOptions = [
      ['no', '关闭'], ['auto', '自动'], ['auto-safe', '自动（安全）'], ['auto-copy', '自动（拷贝回内存）'],
      ['d3d11va', 'D3D11VA'], ['d3d11va-copy', 'D3D11VA（拷贝）'], ['dxva2', 'DXVA2'],
      ['nvdec', 'NVDEC'], ['nvdec-copy', 'NVDEC（拷贝）'], ['cuda', 'CUDA']
    ];
    const playing = hasMedia;
    // mpv 返回的比例是浮点数（如 1.33333333333333），不能用字符串全等比较。
    const aspectAuto = aspectOverride === undefined || aspectOverride === null || aspectOverride === -1 ||
      aspectOverride === 'auto' || (typeof aspectOverride === 'string' && !Number.isFinite(Number(aspectOverride)));
    const aspectIs = target => !aspectAuto && typeof aspectOverride === 'number' && Math.abs(aspectOverride - target) < 0.002;

    // 章节
    const chapters = Array.isArray(s.chapters) ? s.chapters : [];
    const curChapter = typeof s.chapter === 'number' ? s.chapter : -1;
    const chapterItems = chapters.length
      ? chapters.map((c, i) => this.radio(`${i + 1}. ${c.title || formatTime(c.time || 0)}`, `chapter:${i}`, curChapter === i, playing))
      : [this.item('暂无章节', 'noop', false)];
    // A-B 循环（mpv 原生 ab-loop-a / ab-loop-b 属性）
    const abA = s['ab-loop-a'];
    const abB = s['ab-loop-b'];
    const aSet = typeof abA === 'number';
    const bSet = typeof abB === 'number';
    const abLabel = !aSet ? '设为 A 点' : (!bSet ? '设为 B 点' : '清除 A-B 循环');
    // 最近播放
    const recent = (this.h.getRecent && this.h.getRecent()) || [];
    const recentItems = recent.length
      ? recent.slice(0, 10).map((f, i) => {
        let label;
        if (/^mpvq-nas:\/\//i.test(f)) {
          try { label = decodeURIComponent(String(f).split('/').pop() || f); }
          catch (e) { label = String(f); }
        } else {
          label = /^[a-z][a-z0-9+.-]*:\/\//i.test(f) ? f : (String(f).split(/[\\/]/).pop() || f);
        }
        return this.item(label.length > 56 ? label.slice(0, 26) + '…' + label.slice(-27) : label, `recent:${i}`);
      })
      : [this.item('暂无最近播放', 'noop', false)];
    // 睡眠定时（到点自动暂停播放）
    const sleepRem = (this.h.player && typeof this.h.player.getSleepTimer === 'function')
      ? this.h.player.getSleepTimer() : 0;
    const sleepItems = [15, 30, 45, 60, 90, 120].map(m =>
      this.item(`${m} ${window.t('分钟')}`, `sleep:${m}`));
    if (sleepRem > 0) {
      const remText = formatTime(Math.ceil(sleepRem / 1000));
      sleepItems.push(this.sep());
      sleepItems.push(this.item(`${window.t('取消定时')} (${window.t('剩余')} ${remText})`, 'sleep:0'));
    }
    const playlistCount = Array.isArray(s.playlist) ? s.playlist.length : 0;

    const items = [
      this.sub('文件', [
        this.item('打开文件…\tCtrl+O', 'open'),
        this.item('打开网络地址…\tCtrl+U', 'open-url'),
        this.item('网络存储 (NAS)…', 'nas-open'),
        this.item('添加网络地址到列表…\tCtrl+Shift+U', 'open-url-append'),
        this.item('添加文件到播放列表…\tCtrl+Shift+O', 'open-folder'),
        this.item('重新播放最近视频', 'replay-recent'),
        this.sub('最近播放', recentItems, recent.length > 0),
        this.item('媒体信息…', 'media-info', playing),
        this.item('打开文件所在文件夹', 'show-in-folder', playing),
        this.item('导出播放列表 (M3U)…', 'playlist-export', playlistCount > 0),
        this.sep(),
        this.check('显示播放列表', 'playlist-toggle', !document.getElementById('playlist-panel').classList.contains('hidden')),
        this.item('打开 mpv 配置目录', 'config-dir'),
        this.item('打开截图目录', 'screenshot-dir'),
        this.sep(),
        this.item('退出\tCtrl+Q', 'quit')
      ]),

      this.sub('播放', [
        this.item(s.pause ? '播放\tSpace' : '暂停\tSpace', 'toggle-pause', playing),
        this.item('停止', 'stop', playing),
        this.item('上一个\tP', 'prev', playing),
        this.item('下一个\tN', 'next', playing),
        this.sep(),
        this.item('后退 60 秒', 'seek:-60', playing),
        this.item('后退 10 秒', 'seek:-10', playing),
        this.item('前进 10 秒', 'seek:10', playing),
        this.item('前进 60 秒', 'seek:60', playing),
        this.sep(),
        this.sub('播放速度', [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4].map(v =>
          this.radio(`${v}×`, `speed:${v}`, Math.abs(speed - v) < 0.01), playing)),
        this.check('自动播放下一项', 'autoplay-next', !!s.autoplayNext),
        this.sub('循环模式', [
          this.radio('不循环', 'loop:off', loopMode === 'off'),
          this.radio('单文件循环', 'loop:file', loopMode === 'file'),
          this.radio('列表循环', 'loop:playlist', loopMode === 'playlist')
        ]),
        this.sep(),
        this.item('逐帧前进', 'frame-step', playing),
        this.item('逐帧后退', 'frame-back-step', playing),
        this.sep(),
        this.sub('A-B 循环', [
          this.item(abLabel, 'ab-loop', playing),
          this.item('清除 A-B 循环', 'ab-clear', playing && aSet)
        ], playing),
        this.sub('章节', chapterItems, playing && chapters.length > 0),
        this.sub('睡眠定时', sleepItems)
      ]),

      this.sub('画面', [
        this.check('全屏\tF', 'fullscreen', !!s.fullscreen),
        this.check('窗口置顶', 'always-on-top', !!s.alwaysOnTop),
        this.sep(),
        this.sub('截图', [
          this.item('截图（不含字幕）\tS', 'screenshot:video', playing),
          this.item('截图（含字幕）', 'screenshot:subtitles', playing),
          this.item('复制画面到剪贴板\tCtrl+C', 'copy-frame', playing)
        ]),
        this.item('打开截图目录', 'screenshot-dir'),
        this.sep(),
        this.sub('画面比例', [
          this.radio('自动', 'aspect:-1', aspectAuto),
          this.radio('4:3', 'aspect:1.333333', aspectIs(4 / 3)),
          this.radio('16:9', 'aspect:1.777778', aspectIs(16 / 9)),
          this.radio('16:10', 'aspect:1.6', aspectIs(1.6)),
          this.radio('1:1', 'aspect:1', aspectIs(1)),
          this.radio('2.35:1', 'aspect:2.35', aspectIs(2.35))
        ], playing),
        this.sub('旋转画面', [0, 90, 180, 270].map(v => this.radio(`${v}°`, `rotate:${v}`, rotate === v)), playing),
        this.sub('硬件解码', [
          this.item(`${window.t('当前实际')}：${hwdecActual}`, 'noop', false),
          this.sep(),
          ...hwdecOptions.map(([v, label]) => this.radio(label, `hwdec:${v}`, hwdecSetting === v))
        ]),
        this.sep(),
        this.sub('画面调节', [
          this.item('亮度 +5', 'adjust:brightness:5', playing),
          this.item('亮度 -5', 'adjust:brightness:-5', playing),
          this.item('对比度 +5', 'adjust:contrast:5', playing),
          this.item('对比度 -5', 'adjust:contrast:-5', playing),
          this.item('饱和度 +5', 'adjust:saturation:5', playing),
          this.item('饱和度 -5', 'adjust:saturation:-5', playing)
        ])
      ]),

      this.sub('音频', [
        this.sub('音频轨道', audioTracks, playing),
        this.sep(),
        this.item('音量 +5', 'volume:5'),
        this.item('音量 -5', 'volume:-5'),
        this.check('静音\tM', 'mute', !!s.mute),
        this.sep(),
        this.item('音频延迟 +0.1 秒', 'audio-delay:0.1', playing),
        this.item('音频延迟 -0.1 秒', 'audio-delay:-0.1', playing)
      ]),

      this.sub('字幕', [
        this.sub('字幕轨道', subTracks, playing),
        this.item('加载外部字幕…', 'sub-add', playing),
        this.sep(),
        this.sub('B站 XML 弹幕', [
          this.item('开/关弹幕\tCtrl+D', 'danmaku:toggle', playing),
          this.item('加载 XML 弹幕文件…', 'danmaku:load', playing),
          this.item('关闭弹幕', 'danmaku:off', playing)
        ], playing),
        this.sep(),
        this.item('字幕延迟 +0.1 秒', 'sub-delay:0.1', playing),
        this.item('字幕延迟 -0.1 秒', 'sub-delay:-0.1', playing)
      ]),

      this.sep(),
      // 偏好设置与“插件与 mpv 配置”原本打开的是同一个设置窗口，只保留一个入口。
      this.item('偏好设置…\tCtrl+,', 'settings'),
      this.item('重新载入快捷键与设置', 'reload-config'),
      this.check('显示状态栏', 'statusbar', document.getElementById('statusbar').style.display !== 'none'),
      this.sep(),
      this.item('关于 MPV-Q', 'about')
    ];

    return items;
  }

  async run(id) {
    if (!id) return;
    const api = this.api;
    const mpv = (cmd, args) => api.mpv(cmd, args || []);

    if (id === 'replay-recent') {
      const ok = await api.replayRecent();
      return this.h.toast(ok ? '已重新打开最近播放的视频' : '没有可重新播放的最近视频');
    }
    if (id === 'open') return this.h.openDialog(false);
    if (id === 'open-folder') return this.h.openDialog(true);
    if (id === 'open-url') return this.h.openUrlDialog(false);
    if (id === 'open-url-append') return this.h.openUrlDialog(true);
    if (id === 'nas-open') return api.nasOpen();
    if (id === 'playlist-toggle') return this.h.togglePlaylist();
    if (id === 'media-info') { if (this.h.showMediaInfo) return this.h.showMediaInfo(); return; }
    if (id === 'show-in-folder') {
      const ok = await api.showInFolder();
      return this.h.toast(ok ? '已在资源管理器中定位文件' : '当前播放的不是本地文件');
    }
    if (id === 'playlist-export') {
      const r = await api.exportPlaylist();
      if (r && r.ok) return this.h.toast(window.t('已导出播放列表') + ' (' + r.count + ')');
      if (!r || r.error !== 'cancelled') return this.h.toast(window.t('导出失败:') + ' ' + ((r && r.error) || window.t('未知错误')));
      return;
    }
    if (id === 'copy-frame') return this.h.player.copyFrame(false);
    if (id.startsWith('sleep:')) {
      const minutes = Number(id.slice(6));
      if (!Number.isFinite(minutes) || minutes <= 0) {
        this.h.player.cancelSleepTimer();
        return this.h.toast('已取消睡眠定时');
      }
      this.h.player.setSleepTimer(minutes);
      return this.h.toast(window.t('睡眠定时: ') + minutes + ' ' + window.t('分钟'));
    }
    if (id === 'config-dir') return api.openPath('config');
    if (id === 'screenshot-dir') return api.openPath('screenshots');
    if (id === 'quit') return api.windowAction('close');
    if (id === 'about') return this.h.showAbout();
    if (id === 'settings') return this.h.settings.open();
    if (id === 'settings:advanced') return this.h.settings.open('advanced');
    if (id === 'statusbar') return this.h.setStatusBar(document.getElementById('statusbar').style.display === 'none');
    if (id === 'reload-config') {
      await api.reloadConfig();
      return this.h.toast('已重新载入快捷键与播放设置');
    }
    if (id === 'always-on-top') {
      const cur = await api.getSettings();
      const next = !(cur && cur.interface && cur.interface.alwaysOnTop);
      await api.setSettings({ interface: { alwaysOnTop: next } });
      return this.h.toast(next ? '窗口置顶: 开启' : '窗口置顶: 关闭');
    }
    if (id === 'noop') return;
    if (id.startsWith('recent:')) {
      const idx = Number(id.slice(7));
      const ok = await api.replayRecent(idx);
      return this.h.toast(ok ? '已重新打开最近播放的视频' : '没有可重新播放的最近视频');
    }
    if (id.startsWith('chapter:')) {
      return mpv('set_property', ['chapter', Number(id.slice(8))]);
    }
    if (id === 'ab-loop') {
      await mpv('ab-loop');
      const p = await api.getProps(['ab-loop-a', 'ab-loop-b']);
      const a = p && p['ab-loop-a'];
      const b = p && p['ab-loop-b'];
      if (typeof a !== 'number') return this.h.toast('已清除 A-B 循环');
      if (typeof b !== 'number') return this.h.toast(`${window.t('已设置 A 点')} ${formatTime(a)}`);
      return this.h.toast(`${window.t('A-B 循环：')}${formatTime(a)} - ${formatTime(b)}`);
    }
    if (id === 'ab-clear') {
      await mpv('set_property', ['ab-loop-a', 'no']);
      await mpv('set_property', ['ab-loop-b', 'no']);
      return this.h.toast('已清除 A-B 循环');
    }

    if (id === 'toggle-pause') {
      // keep-open 停在片尾时 mpv 的 cycle pause 无法解除 EOF 暂停；统一走播放器入口，避免「播放」点了没反应。
      if (this.h.player && this.h.player.togglePause) return this.h.player.togglePause();
      return mpv('cycle', ['pause']);
    }
    if (id === 'stop') return this.h.stop();
    if (id === 'prev') return api.playlistStep(-1);
    if (id === 'next') return api.playlistStep(1);
    if (id === 'playlist-clear') return this.h.clearPlaylist();
    if (id === 'fullscreen') return this.h.player.fullscreen();
    if (id === 'mute') return mpv('cycle', ['mute']);
    if (id === 'frame-step') return mpv('frame-step');
    if (id === 'frame-back-step') return mpv('frame-back-step');

    if (id.startsWith('seek:')) return mpv('seek', [Number(id.slice(5)), 'relative', 'exact']);
    if (id.startsWith('speed:')) return mpv('set_property', ['speed', Number(id.slice(6))]);
    if (id.startsWith('loop:')) {
      // 菜单 id 用 file/playlist（与 mpv 属性语义一致），偏好设置与控制器用 one/all。
      // 必须在此映射，否则右键选「单文件循环/列表循环」只是存了无效值，mpv 不会真的循环。
      const uiMode = id.slice(5);
      const mode = uiMode === 'file' ? 'one' : uiMode === 'playlist' ? 'all' : 'off';
      // 右键菜单与偏好设置共享同一份配置，否则菜单改了、设置页又改回去。
      return api.setSettings({ playback: { loopMode: mode } });
    }
    if (id === 'autoplay-next') {
      const current = await api.getSettings();
      return api.setSettings({ playback: { autoplayNext: !current.playback.autoplayNext } });
    }
    if (id.startsWith('screenshot:')) return mpv('screenshot', [id.slice(11)]);
    if (id.startsWith('aspect:')) return mpv('set_property', ['video-aspect-override', Number(id.slice(7))]);
    if (id.startsWith('rotate:')) return mpv('set_property', ['video-rotate', Number(id.slice(7))]);
    if (id.startsWith('hwdec:')) {
      const value = id.slice(6);
      try {
        const saved = await api.setSettings({ video: { hwdec: value } });
        if (this.player) {
          this.player.state.hwdecSetting = value;
          if (this.player.applySettings && saved) this.player.applySettings(saved);
        }
        if (value !== 'no') {
          const p = await api.getProps(['hwdec-current']).catch(() => ({}));
          if (String((p && p['hwdec-current']) || '').toLowerCase() === 'no') {
            this.h.toast(window.t('已保存硬件解码设置：') + value + '；' + window.t('当前设备无可用硬件解码，实际仍为软件解码'));
          }
        }
        return saved;
      } catch (e) {
        this.h.toast(window.t('设置硬件解码失败：') + String((e && e.message) || e));
      }
      return;
    }
    if (id.startsWith('volume:')) return mpv('add', ['volume', Number(id.slice(7))]);
    if (id.startsWith('adjust:')) {
      const [, prop, delta] = id.split(':');
      return mpv('add', [prop, Number(delta)]);
    }
    if (id.startsWith('audio-delay:')) return mpv('add', ['audio-delay', Number(id.slice(12))]);
    if (id.startsWith('sub-delay:')) return mpv('add', ['sub-delay', Number(id.slice(10))]);
    if (id.startsWith('aid:')) return mpv('set_property', ['aid', id.slice(4) === 'no' ? 'no' : Number(id.slice(4))]);
    if (id.startsWith('sid:')) return mpv('set_property', ['sid', id.slice(4) === 'no' ? 'no' : Number(id.slice(4))]);
    if (id === 'sub-add') {
      const files = await api.openSubtitleDialog();
      if (files && files.length) await api.addSubtitles(files);
      return;
    }
    if (id === 'danmaku:toggle') {
      const res = await api.mpv('script-message-to', ['danmaku_xml', 'toggle']);
      return this.h.toast(res && res.error ? '弹幕插件未启用' : '弹幕开关已切换');
    }
    if (id === 'danmaku:off') return mpv('script-message-to', ['danmaku_xml', 'off']);
    if (id === 'danmaku:load') {
      const files = await api.openDanmakuDialog();
      if (files && files.length) await api.loadDanmaku(files[0]);
      return;
    }
  }
}

window.ContextMenu = ContextMenu;
