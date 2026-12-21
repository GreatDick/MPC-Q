'use strict';
/** 应用入口：装配播放器、设置面板、播放列表、快捷键与拖放。 */
(function () {
  const api = window.mpvq;
  const player = new PlayerController(api);
  // 真实语言切换：读取配置里的界面语言，并接收设置窗口的即时预览通知。
  api.getSettings().then(s => window.i18n.setLanguage(s.general.language || 'zh-CN', false)).catch(() => {});
  api.onLanguageChanged(lang => window.i18n.setLanguage(lang, false));

  // 初始隐藏视频子窗口，显示欢迎提示；载入文件后自动显示。
  api.videoVisibility(false);

  // 最近播放列表（供右键菜单「最近播放」子菜单使用）。
  let recentFiles = [];
  function refreshRecent() {
    api.getRecentFiles().then(list => { recentFiles = Array.isArray(list) ? list : []; }).catch(() => {});
  }
  refreshRecent();

  // ---------- 播放区右键菜单的动作辅助 ----------
  function toast(text) { player.showToast(text); }
  function setStatusBar(visible) {
    api.setSettings({ interface: { showStatusBar: visible } });
    document.getElementById('statusbar').style.display = visible ? '' : 'none';
    reportVideoRect();
  }
  // 面板开关状态以 DOM 为准：面板上的 ✕ 按钮或 Esc 关闭后，这里立即保持一致。
  function isPlaylistOpen() {
    const panel = document.getElementById('playlist-panel');
    return !!(panel && !panel.classList.contains('hidden') && document.body.classList.contains('side-panel-open'));
  }
  function togglePlaylist() {
    if (isPlaylistOpen()) api.overlayHide();
    else api.overlayShow('playlist', player.state.playlist);
  }
  function clearPlaylist() { player.clearPlaylist(); }
  const settingsProxy = { open: section => api.settingsOpen(section) };
  const openUrlDialog = append => api.openUrlDialog(!!append);
  async function showMediaInfo() {
    if (!player.mediaLoaded) { toast('没有正在播放的媒体'); return; }
    try {
      const props = await api.getProps(['path', 'filename', 'file-size', 'duration', 'video-params', 'audio-params',
        'video-codec', 'audio-codec', 'container-fps', 'video-bitrate', 'audio-bitrate', 'hwdec-current',
        'file-format', 'current-vo', 'current-ao', 'metadata']);
      api.overlayShow('mediainfo', props || {});
    } catch (e) { toast('读取媒体信息失败'); }
  }
  function isShortcutsOpen() {
    const panel = document.getElementById('shortcuts-panel');
    return !!(panel && !panel.classList.contains('hidden') && document.body.classList.contains('side-panel-open'));
  }
  function toggleShortcuts() {
    if (isShortcutsOpen()) api.overlayHide();
    else api.overlayShow('shortcuts');
  }
  const contextMenu = new ContextMenu(api, player, {
    openDialog, showAbout, showMediaInfo, settings: settingsProxy, setStatusBar, togglePlaylist, clearPlaylist,
    openUrlDialog, toast, player, stop: () => player.stop(), getRecent: () => recentFiles
  });

  // ---------- 播放列表 ----------
  document.getElementById('btn-playlist').addEventListener('click', togglePlaylist);
  document.getElementById('btn-settings').addEventListener('click', () => api.settingsOpen());
  const btnNas = document.getElementById('btn-nas');
  if (btnNas) btnNas.addEventListener('click', () => api.nasOpen());

  // 列表项的渲染与交互统一由 panels.js 负责（面板打开时），这里只更新数量并在面板打开时转发新列表。
  player.onPlaylistChange = (list) => {
    if (!Array.isArray(list)) return;
    document.getElementById('playlist-count').textContent = String(list.length);
    // 统一由 panels.js 渲染列表项：面板已打开时原地刷新（不闪烁、不改变布局），未打开时只更新隐藏的列表内容。
    if (window.__mpvqPanels) window.__mpvqPanels.updatePlaylist(list);
  };
  player.onFileLoaded = () => { refreshRecent(); };

  // ---------- 轨道菜单（主窗口右侧面板渲染）----------
  function showTrackMenu(kind, anchorBtn) {
    const r = anchorBtn.getBoundingClientRect();
    api.overlayShow('track', {
      kind,
      tracks: player.state['track-list'] || [],
      current: player.state[kind === 'audio' ? 'aid' : 'sid'],
      anchor: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    });
  }
  document.getElementById('btn-audio').addEventListener('click', e => showTrackMenu('audio', e.currentTarget));
  document.getElementById('btn-subtitle').addEventListener('click', e => showTrackMenu('sub', e.currentTarget));

  // ---------- 文件与窗口 ----------
  async function openDialog(append = false) {
    const files = await api.openFileDialog();
    if (files.length) {
      api.openFiles(files, append);
      document.getElementById('center-hint').classList.add('dim');
    }
  }
  document.getElementById('titlebar').addEventListener('dblclick', e => {
    if (e.target.closest('.window-controls')) return;
    api.windowAction('maximize');
  });
  document.getElementById('btn-min').addEventListener('click', () => api.windowAction('minimize'));
  document.getElementById('btn-max').addEventListener('click', () => api.windowAction('maximize'));
  document.getElementById('btn-close').addEventListener('click', () => api.windowAction('close'));
  document.getElementById('btn-fullscreen').addEventListener('click', () => player.fullscreen());
  document.getElementById('btn-screenshot').addEventListener('click', () => player.screenshot());

  // ---------- 关于 ----------
  async function showAbout() {
    const v = await api.version();
    let mpvVersion = '';
    try {
      const props = await api.getProps(['mpv-version']);
      mpvVersion = typeof props['mpv-version'] === 'string' ? props['mpv-version'] : '';
    } catch (e) { /* 忽略 */ }
    api.overlayShow('about', { ...v, mpvVersion });
  }

  // ---------- 菜单动作 ----------
  api.onMenuAction(action => {
    if (action === 'open') openDialog();
    if (action === 'open-folder') openDialog(true);
    if (action === 'open-url') openUrlDialog(false);
    if (action === 'open-url-append') openUrlDialog(true);
    if (action === 'nas-open') api.nasOpen();
    if (action === 'toggle-pause') player.togglePause();
    if (action === 'next') api.playlistStep(1);
    if (action === 'prev') api.playlistStep(-1);
    if (action === 'fullscreen') player.fullscreen();
    if (action === 'screenshot') player.screenshot();
    if (action === 'settings') api.settingsOpen();
    if (action === 'about') showAbout();
  });

  // ---------- 面板 / 浮层回传的操作 ----------
  api.onOverlayAction((id, payload) => {
    if (id === 'toast') { player.showToast(payload && payload.text ? payload.text : payload); return; }
    if (id === 'track-select' && payload) {
      api.mpv('set_property', [payload.prop, payload.value]);
      return;
    }
    if (id === 'playlist-play') {
      api.mpv('playlist-play-index', [payload]).then(() => api.mpv('set_property', ['pause', false]));
      return;
    }
    if (id === 'playlist-remove') { api.mpv('playlist-remove', [payload]); return; }
    if (id === 'playlist-move' && payload) {
      api.mpv('playlist-move', [payload.from, payload.to]).then(() => player.refreshPlaylist());
      return;
    }
    if (id === 'playlist-add') { openDialog(true); return; }
    if (id === 'playlist-add-url') { openUrlDialog(true); return; }
    if (id === 'playlist-clear') { clearPlaylist(); return; }
  });

  // ---------- 键盘：常用键直接走 IPC 命令，其余按 mpv 原生 keypress 转发 ----------
  // 实测 mpv 0.42 通过 IPC 的 `keypress` 命令会正常触发 input.conf 绑定与内置默认绑定；
  // 常用键直接发 mpv 原生命令，避免受用户 input.conf 改动影响；其余按键走 keypress，保留 mpv 扩展能力。
  const DIRECT_KEYS = {
    'SPACE': ['cycle', 'pause'],
    'RIGHT': ['seek', '5', 'relative', 'exact'],
    'LEFT': ['seek', '-5', 'relative', 'exact'],
    'UP': ['seek', '60', 'relative', 'exact'],
    'DOWN': ['seek', '-60', 'relative', 'exact'],
    'ESC': ['set_property', 'fullscreen', false],
    'm': ['cycle', 'mute'],
    'M': ['cycle', 'mute'],
    '9': ['add', 'volume', -5],
    '0': ['add', 'volume', 5],
    's': ['screenshot', 'video'],
    'S': ['screenshot', 'video'],
    '.': ['frame-step'],
    // 兼容不同键盘布局：`,` 与 Shift+, 产生的 `<` 都映射为逐帧后退（原 'Shift+,' 在多数布局下永远匹配不到）。
    ',': ['frame-back-step'],
    '<': ['frame-back-step'],
    // Tab 显示 mpv 原生 stats（视频信息、解码器、帧率等），不再使用默认焦点切换。
    'TAB': ['script-binding', 'stats/display-stats-toggle']
  };
  function mpvKey(e) {
    let key = e.key;
    const map = {
      ' ': 'SPACE', 'ArrowRight': 'RIGHT', 'ArrowLeft': 'LEFT', 'ArrowUp': 'UP', 'ArrowDown': 'DOWN',
      'Enter': 'ENTER', 'Backspace': 'BS', 'Escape': 'ESC', 'Tab': 'TAB', 'PageUp': 'PGUP',
      'PageDown': 'PGDWN', 'Home': 'HOME', 'End': 'END', 'Delete': 'DEL', 'Insert': 'INS'
    };
    if (map[key]) key = map[key];
    if (e.ctrlKey) key = 'Ctrl+' + key;
    if (e.altKey) key = 'Alt+' + key;
    if (e.shiftKey && key.length > 1) key = 'Shift+' + key;
    return key;
  }
  window.addEventListener('keydown', e => {
    // 只有真正的文本输入控件才吞掉快捷键；控制栏的 range/checkbox/button
    // 不能让空格失效（用户点过音量或进度条后焦点会留在这些元素上）。
    const tag = (e.target.tagName || '').toLowerCase();
    const type = String(e.target.type || '').toLowerCase();
    const textInput = tag === 'textarea' || tag === 'select' || e.target.isContentEditable ||
      (tag === 'input' && ['text', 'search', 'url', 'email', 'password', 'number', 'tel'].includes(type));
    if (textInput) return;

    if (e.ctrlKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); openDialog(); return; }
    if (e.ctrlKey && e.shiftKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); openDialog(true); return; }
    if (e.ctrlKey && !e.shiftKey && (e.key === 'u' || e.key === 'U')) { e.preventDefault(); openUrlDialog(false); return; }
    if (e.ctrlKey && e.shiftKey && (e.key === 'u' || e.key === 'U')) { e.preventDefault(); openUrlDialog(true); return; }
    if (e.ctrlKey && e.key === ',') { e.preventDefault(); api.settingsOpen(); return; }
    if (e.ctrlKey && (e.key === 'q' || e.key === 'Q')) { e.preventDefault(); api.windowAction('close'); return; }
    if (e.key === 'F1' || (e.shiftKey && e.key === '?')) { e.preventDefault(); toggleShortcuts(); return; }
    if (e.ctrlKey && !e.shiftKey && (e.key === 'c' || e.key === 'C') && player.mediaLoaded) {
      e.preventDefault();
      player.copyFrame(false);
      return;
    }
    if (e.ctrlKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      api.mpv('script-message-to', ['danmaku_xml', 'toggle']);
      return;
    }
    if (e.key === 'Escape' && player.state.fullscreen) { e.preventDefault(); player.fullscreen(); return; }
    if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); player.fullscreen(); return; }
    if (e.key === 'F11') { e.preventDefault(); player.fullscreen(); return; }

    // 普通 Q：退出整个播放器（先保存进度）。
    // 不能转发给 mpv / 命中 input.conf 的 quit：那会让 mpv 单独退出，界面失去画面与声音。
    const plainKey = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (plainKey && (e.key === 'q' || e.key === 'Q')) { e.preventDefault(); api.windowAction('close'); return; }

    // Enter/N 下一项、Backspace/P 上一项，均走同目录感知的导航而不是裸 playlist-next。
    // 右键菜单标注了 P/N，必须真正绑定，否则就是假快捷键；带修饰键时让位给系统组合键。
    const navKey = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.key === 'Enter' ? navKey : (navKey && (e.key === 'n' || e.key === 'N'))) { e.preventDefault(); api.playlistStep(1); return; }
    if (e.key === 'Backspace' ? navKey : (navKey && (e.key === 'p' || e.key === 'P'))) { e.preventDefault(); api.playlistStep(-1); return; }
    // 空格走播放器统一入口：播放中切换暂停；待机时重播最近文件/打开文件；播完后从头重播。
    if (e.key === ' ' && navKey) { e.preventDefault(); player.togglePause(); return; }
    // Shift+I 重新载入 input.conf 与运行时设置（主进程显式传入 input.conf 路径，兼容 mpv 0.42）。
    if (navKey && e.shiftKey && e.key && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      api.reloadConfig().then(() => player.showToast('已重新载入快捷键与设置')).catch(() => {});
      return;
    }

    const key = mpvKey(e);
    // Tab 必须阻止浏览器默认焦点遍历，否则按下后会跳到下一个控件并打断信息面板。
    if (key === 'TAB') e.preventDefault();
    const cmd = DIRECT_KEYS[key];
    if (cmd) {
      e.preventDefault();
      api.mpv(cmd[0], cmd.slice(1));
    } else {
      api.mpv('keypress', [key]);
    }
  });

  // ---------- 让原生视频子窗口严格贴合 DOM 视频区，避免压住控制栏 ----------
  const videoArea = document.getElementById('video-area');
  function reportVideoRect() {
    const r = videoArea.getBoundingClientRect();
    api.reportVideoRect({ x: r.left, y: r.top, width: r.width, height: r.height });
  }
  if (window.ResizeObserver) new ResizeObserver(reportVideoRect).observe(videoArea);
  window.addEventListener('resize', reportVideoRect);
  reportVideoRect();

  // ---------- 点击视频区后夺回键盘焦点 ----------
  // mpv 是独立进程，点击它的原生视频子窗口会把 Windows 键盘焦点交给 mpv 线程，
  // 之后渲染进程收不到空格等按键。这里在捕获阶段记录点击，稍后主动把焦点交还主窗口。
  document.getElementById('video-area').addEventListener('pointerdown', () => {
    setTimeout(() => api.focusMain(), 0);
  }, true);
  window.addEventListener('pointerdown', e => {
    if (!e.target.closest('#video-area')) return;
    setTimeout(() => api.focusMain(), 0);
  }, true);

  // ---------- 拖放播放 ----------
  // mpv 是独立进程，它的视频子窗口会盖住 video-area，HTML 收不到 drop。
  // 关键：拖拽进入窗口时先隐藏 mpv 视频窗口，让 HTML 层暴露出来接收文件；
  // 放下/离开后再恢复。这样从资源管理器拖来的文件由 Chromium 的 drop 事件拿到真实路径。
  // 提示层使用专用的 drop-hint / drop-hint-hide 事件，不会像旧的 overlayHide 那样顺带关掉播放列表/轨道面板。
  let dragDepth = 0;
  let lastDrop = 0;
  window.addEventListener('dragenter', e => {
    e.preventDefault();
    dragDepth++;
    player.setDragHidden(true);
    api.overlayShow('drop-hint');
  });
  window.addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', e => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) { api.overlayShow('drop-hint-hide'); player.setDragHidden(false); }
  });
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    api.overlayShow('drop-hint-hide');
    const files = Array.from(e.dataTransfer.files || [])
      .map(f => f.path || api.getPathForFile(f))
      .filter(Boolean);
    player.setDragHidden(false);
    if (files.length && Date.now() - lastDrop > 300) {
      lastDrop = Date.now();
      // 主进程会区分媒体 / 字幕 / XML 弹幕：只有媒体才进入播放列表，其余挂到当前文件上。
      api.openFiles(files, false);
    }
  });

  // ---------- 更新提示条 ----------
  (function bindUpdateBanner() {
    const banner = document.getElementById('update-banner');
    const textEl = document.getElementById('update-banner-text');
    const btn = document.getElementById('update-banner-btn');
    const close = document.getElementById('update-banner-close');
    if (!banner || !textEl || !btn) return;
    let latest = null;
    btn.addEventListener('click', () => api.settingsOpen('about'));
    close.addEventListener('click', () => banner.classList.add('hidden'));
    api.onUpdateEvent((type, data) => {
      if (type === 'available' && data && data.available) {
        latest = data;
        textEl.textContent = (window.t ? window.t('发现新版本') : '发现新版本') + ' v' + data.version;
        // 上次更新成功/失败的提示会把按钮隐藏；之后再次检查发现新版本时必须恢复按钮，
        // 否则提示条只显示文字却没有可点击的入口。
        btn.classList.remove('hidden');
        banner.classList.remove('hidden');
      } else if (type === 'success') {
        textEl.textContent = window.t ? window.t('已更新到') + ' v' + (data && data.version || '') : '更新完成';
        btn.classList.add('hidden');
        banner.classList.remove('hidden');
      } else if (type === 'failed' && data && data.error) {
        textEl.textContent = window.t ? window.t('更新失败') : '更新失败';
        btn.classList.add('hidden');
        banner.classList.remove('hidden');
      }
    });
    // 恢复上次检测结果（自动检查可能已完成）
    api.updateState().then(state => {
      if (state && state.info && state.info.available) {
        latest = state.info;
        textEl.textContent = (window.t ? window.t('发现新版本') : '发现新版本') + ' v' + state.info.version;
        btn.classList.remove('hidden');
        banner.classList.remove('hidden');
      }
    }).catch(() => {});
  })();

  // ---------- 初始化 ----------
  api.getSettings().then(s => {
    player.applySettings(s);
  }).catch(() => {});
  api.getProps(['volume', 'pause', 'duration', 'time-pos', 'playlist', 'track-list',
    'speed', 'mute', 'media-title', 'aid', 'sid', 'fullscreen', 'hwdec-current',
    'loop-file', 'loop-playlist', 'video-aspect-override', 'video-rotate',
    'chapters', 'chapter', 'ab-loop-a', 'ab-loop-b', 'demuxer-cache-time', 'container-fps',
    'metadata', 'volume-max', 'secondary-sid']).then(props => {
    Object.assign(player.state, props);
    if (typeof props.pause === 'boolean') player.state.pause = props.pause;
    player.render();
    if (Array.isArray(props.playlist)) player.onPlaylistChange(props.playlist);
  });

  window.__mpvq = { player, settings: settingsProxy, api, contextMenu, showMediaInfo, toggleShortcuts };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }