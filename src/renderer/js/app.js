'use strict';
/** 应用入口：装配播放器、设置面板、播放列表、快捷键与拖放。 */
(function () {
  const api = window.mpcq;
  const player = new PlayerController(api);
  // 真实语言切换：读取配置里的界面语言，并接收设置窗口的即时预览通知。
  api.getSettings().then(s => window.i18n.setLanguage(s.general.language || 'zh-CN', false)).catch(() => {});
  api.onLanguageChanged(lang => window.i18n.setLanguage(lang, false));
  // 设置面板在独立浮层窗口中实例化；主窗口仅保留 api 入口。

  // 初始隐藏视频子窗口，显示欢迎提示；载入文件后自动显示。
  api.videoVisibility(false);

  // ---------- 播放区右键菜单的动作辅助 ----------
  function toast(text) { player.showToast(text); }
  function setStatusBar(visible) {
    api.setSettings({ interface: { showStatusBar: visible } });
    document.getElementById('statusbar').style.display = visible ? '' : 'none';
    reportVideoRect();
  }
  let playlistOpen = false;
  function togglePlaylist() {
    playlistOpen = !playlistOpen;
    if (playlistOpen) api.overlayShow('playlist', player.state.playlist);
    else api.overlayHide();
  }
  function clearPlaylist() {
    api.mpv('playlist-clear', []);
    api.overlayShow('playlist', []);
    document.getElementById('center-hint').classList.remove('dim');
  }
  const settingsProxy = { open: section => api.settingsOpen(section) };
  const openUrlDialog = append => api.openUrlDialog(!!append);
  const contextMenu = new ContextMenu(api, player, {
    openDialog, showAbout, settings: settingsProxy, setStatusBar, togglePlaylist, clearPlaylist,
    openUrlDialog, toast, player, stop: () => player.stop()
  });

  // ---------- 播放列表 ----------
  const plItems = document.getElementById('playlist-items');
  document.getElementById('btn-playlist').addEventListener('click', togglePlaylist);
  document.getElementById('btn-settings').addEventListener('click', () => api.settingsOpen());

  player.onPlaylistChange = (list) => {
    if (!Array.isArray(list)) return;
    document.getElementById('playlist-count').textContent = String(list.length);
    plItems.innerHTML = list.map((item, i) => {
      const name = item.filename || (item.name || '').split(/[\\/]/).pop() || `项目 ${i + 1}`;
      const isCurrent = item.playing || item.current;
      return `<li data-index="${i}" class="${isCurrent ? 'current' : ''}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="name" title="${escapeAttr(name)}">${escapeHtml(name)}</span>
        <span class="minus" data-remove="${i}">✕</span>
      </li>`;
    }).join('');
    if (playlistOpen) api.overlayShow('playlist', list);
  };

  // ---------- 轨道菜单（独立浮层窗口渲染，视频始终保持可见）----------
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

  // ---------- 关于（在独立浮层窗口显示）----------
  async function showAbout() {
    api.overlayShow('about', await api.version());
  }

  // ---------- 菜单动作 ----------
  api.onMenuAction(action => {
    if (action === 'open') openDialog();
    if (action === 'open-folder') openDialog(true);
    if (action === 'open-url') openUrlDialog(false);
    if (action === 'open-url-append') openUrlDialog(true);
    if (action === 'toggle-pause') player.togglePause();
    if (action === 'next') api.playlistStep(1);
    if (action === 'prev') api.playlistStep(-1);
    if (action === 'fullscreen') player.fullscreen();
    if (action === 'screenshot') player.screenshot();
    if (action === 'settings') api.settingsOpen();
    if (action === 'about') showAbout();
  });

  // ---------- 独立浮层窗口回传的操作 ----------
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
    if (id === 'playlist-add') { openDialog(true); return; }
    if (id === 'playlist-add-url') { openUrlDialog(true); return; }
    if (id === 'playlist-clear') { clearPlaylist(); return; }
  });

  // ---------- 键盘：常用键直接走 IPC 命令，其余按 mpv 原生 keypress 转发 ----------
  // 实测 mpv 0.42 通过 IPC 的 `keypress` 命令不会触发 input.conf 的绑定，
  // 导致空格等按键完全失效。这里对常用键直接发 mpv 原生命令；
  // 用户自定义的其它按键仍走 keypress，保留 input.conf 扩展能力。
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
    'Shift+,': ['frame-back-step'],
    'Shift+I': ['load-input-conf'],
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
    if (e.ctrlKey && e.key === 'q') { e.preventDefault(); api.windowAction('close'); return; }
    if (e.ctrlKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      api.mpv('script-message-to', ['danmaku_xml', 'toggle']);
      return;
    }
    if (e.key === 'Escape' && player.state.fullscreen) { e.preventDefault(); player.fullscreen(); return; }
    if (e.key === 'F' || e.key === 'f') { e.preventDefault(); player.fullscreen(); return; }
    if (e.key === 'F11') { e.preventDefault(); player.fullscreen(); return; }

    // Enter/N 下一项、Backspace/P 上一项，均走同目录感知的导航而不是裸 playlist-next。
    // 右键菜单标注了 P/N，必须真正绑定，否则就是假快捷键；带修饰键时让位给系统组合键。
    const plainKey = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.key === 'Enter' || (plainKey && (e.key === 'n' || e.key === 'N'))) { e.preventDefault(); api.playlistStep(1); return; }
    if (e.key === 'Backspace' || (plainKey && (e.key === 'p' || e.key === 'P'))) { e.preventDefault(); api.playlistStep(-1); return; }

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
  let dragDepth = 0;
  let lastDrop = 0;
  let videoHiddenForDrag = false;
  function hideVideoForDrag() {
    if (videoHiddenForDrag) return;
    videoHiddenForDrag = true;
    api.videoVisibility(false);
  }
  function restoreVideoAfterDrag() {
    if (!videoHiddenForDrag) return;
    videoHiddenForDrag = false;
    api.videoVisibility(!!player.state['media-title']);
  }
  window.addEventListener('dragenter', e => {
    e.preventDefault();
    dragDepth++;
    hideVideoForDrag();
    api.overlayShow('drop-hint');
  });
  window.addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', e => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) { api.overlayHide(); restoreVideoAfterDrag(); }
  });
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    api.overlayHide();
    const files = Array.from(e.dataTransfer.files || [])
      .map(f => f.path || api.getPathForFile(f))
      .filter(Boolean);
    restoreVideoAfterDrag();
    if (files.length && Date.now() - lastDrop > 300) {
      lastDrop = Date.now();
      api.openFiles(files, false);
      document.getElementById('center-hint').classList.add('dim');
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
        banner.classList.remove('hidden');
      }
    }).catch(() => {});
  })();

  // ---------- 初始化 ----------
  api.getSettings().then(s => {
    document.documentElement.style.setProperty('--accent', s.interface.accent || '#7c6cff');
    if (s.interface.showStatusBar) document.getElementById('statusbar').style.display = '';
    else document.getElementById('statusbar').style.display = 'none';
    player.state.autoplayNext = !!s.playback.autoplayNext;
  });
  api.getProps(['volume', 'pause', 'duration', 'time-pos', 'playlist', 'track-list',
    'speed', 'mute', 'media-title', 'aid', 'sid', 'fullscreen', 'hwdec-current',
    'loop-file', 'loop-playlist', 'video-aspect-override', 'video-rotate']).then(props => {
    Object.assign(player.state, props);
    player.render();
    if (Array.isArray(props.playlist)) player.onPlaylistChange(props.playlist);
  });

  window.__mpcq = { player, settings: settingsProxy, api, contextMenu };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }
