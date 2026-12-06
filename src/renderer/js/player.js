'use strict';
/** 播放器状态与 mpv 交互封装。 */
class PlayerController {
  constructor(api) {
    this.api = api;
    this.state = {
      'time-pos': 0, duration: 0, pause: true, volume: 80, mute: false,
      'media-title': '', playlist: [], 'playlist-pos': -1, fullscreen: false,
      speed: 1, 'track-list': [], 'video-params': {}, 'audio-params': {},
      'hwdec-current': 'no', 'core-idle': true
    };
    this.seeking = false;
    // keep-open=yes 下 EOF 后 time-pos 可能停在倒数第二帧，进度条会差一点点。
    // 该标记让进度在播放结束时明确钉在 100%，直到真正从头/其它位置开始播放。
    this.ended = false;
    this.onStateChange = null;
    this.onPlaylistChange = null;
    this.onFileLoaded = null;
    this.onEnded = null;

    this.el = {
      play: document.getElementById('btn-play'),
      playIcon: document.querySelector('#btn-play .i-play'),
      pauseIcon: document.querySelector('#btn-play .i-pause'),
      muteIcon: document.querySelector('#btn-mute .i-vol'),
      mutedIcon: document.querySelector('#btn-mute .i-muted'),
      seek: document.getElementById('seekbar'),
      volume: document.getElementById('volume'),
      timeCurrent: document.getElementById('time-current'),
      timeTotal: document.getElementById('time-total'),
      mediaTitle: document.getElementById('media-title'),
      windowTitle: document.getElementById('window-title'),
      glow: document.getElementById('progress-glow'),
      buffered: document.getElementById('buffered'),
      statusState: document.getElementById('status-state'),
      statusRes: document.getElementById('status-resolution'),
      statusFps: document.getElementById('status-fps'),
      statusTime: document.getElementById('status-time'),
      centerHint: document.getElementById('center-hint'),
      toast: document.getElementById('osd-toast')
    };
    this.bindEvents();
  }

  bindEvents() {
    this.api.onMpvEvent((type, data) => this.handleEvent(type, data));

    this.el.play.addEventListener('click', () => this.togglePause());
    document.getElementById('btn-replay').addEventListener('click', async () => {
      const ok = await this.api.replayRecent();
      if (ok) {
        this.showToast('已重新打开最近播放的视频');
        this.el.centerHint.classList.add('dim');
      } else {
        this.showToast('没有可重新播放的最近视频');
      }
    });
    document.getElementById('btn-prev').addEventListener('click', () => this.api.playlistStep(-1));
    document.getElementById('btn-next').addEventListener('click', () => this.api.playlistStep(1));
    document.getElementById('btn-stop').addEventListener('click', () => this.stop());
    document.getElementById('btn-mute').addEventListener('click', () => this.toggleMute());
    document.getElementById('btn-danmaku').addEventListener('click', () => {
      this.api.mpv('script-message-to', ['danmaku_xml', 'toggle'])
        .then(() => this.showToast('弹幕开关已切换'))
        .catch(() => this.showToast('弹幕插件未启用'));
    });

    this.el.seek.addEventListener('input', () => {
      this.seeking = true;
      const pct = Number(this.el.seek.value) / 1000;
      const t = pct * (this.state.duration || 0);
      this.updateTime(t, this.state.duration);
      this.el.glow.style.width = `${pct * 100}%`;
    });
    this.el.seek.addEventListener('change', () => {
      const pct = Number(this.el.seek.value) / 1000;
      this.api.mpv('seek', [pct * (this.state.duration || 0), 'absolute', 'exact']);
      this.seeking = false;
    });

    this.el.volume.addEventListener('input', () => {
      const v = Number(this.el.volume.value);
      this.state.volume = v;
      this.api.mpv('set_property', ['volume', v]);
    });

    // 播放区滚轮调音量：mpv 以 --wid 嵌入时，滚轮按键盘焦点路由到 Electron
    // 顶层窗口而不是 mpv 子窗口，因此在这里按视频区坐标识别并转发给 mpv。
    // 设置窗口是独立窗口，它的滚轮不会进入这里；控制栏/侧栏坐标也不在视频区内。
    let lastWheelAt = 0;
    window.addEventListener('wheel', e => {
      const area = document.getElementById('video-area');
      if (!area) return;
      const r = area.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelAt < 45) return; // 触控板高密度事件节流，避免音量瞬间拉满
      lastWheelAt = now;
      this.api.videoWheel(e.deltaY < 0 ? 5 : -5);
    }, { passive: false });

  }

  handleEvent(type, data) {
    if (type === 'settings-changed') {
      // 设置窗口点「保存并应用」后，状态栏与右键菜单状态必须立即跟着变。
      if (data && data.interface) {
        const bar = document.getElementById('statusbar');
        if (bar) bar.style.display = data.interface.showStatusBar ? '' : 'none';
      }
      if (data && data.playback) this.state.autoplayNext = !!data.playback.autoplayNext;
      window.dispatchEvent(new Event('resize'));
      return;
    }
    if (type === 'property') {
      const { name, value } = data;
      this.state[name] = value;
      if (name === 'eof-reached') {
        this.ended = !!value;
      } else if (name === 'time-pos' && this.ended && typeof value === 'number' &&
                 typeof this.state.duration === 'number' && value < this.state.duration - 0.5) {
        // seek 回开头或拖动进度条后，解除「已播完」显示状态。
        this.ended = false;
      }
      this.render();
      if (name === 'secondary-sid' || name === 'track-list') this.updateDanmakuState();
      if (name === 'playlist') this.onPlaylistChange && this.onPlaylistChange(value);
      if (name === 'playlist-pos') this.onPlaylistChange && this.onPlaylistChange(this.state.playlist);
    } else if (type === 'file-loaded') {
      this.ended = false;
      this.onFileLoaded && this.onFileLoaded(data);
      this.el.centerHint.classList.add('dim');
      this.api.videoVisibility(true);
      this.render();
      this.showToast('已载入: ' + (data.path ? data.path.split(/[\\/]/).pop() : '媒体'));
    } else if (type === 'file-ended') {
      this.ended = true;
      this.onEnded && this.onEnded(data);
      this.el.centerHint.classList.remove('dim');
      this.api.videoVisibility(false);
      this.render();
    } else if (type === 'fullscreen-changed') {
      this.state.fullscreen = data;
      document.body.classList.toggle('fullscreen', data);
      // 全屏时启用 mpv 原生 OSC，窗口模式使用本播放器控制栏。
      this.api.mpv('set_property', ['osc', data ? 'yes' : 'no']);
      // 隐藏/显示控制栏由 CSS 处理，但原生视频容器需要重新布局。
      this.api.mpv('set_property', ['keepaspect', 'yes']);
      setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
    } else if (type === 'playlist-changed') {
      if (Array.isArray(data)) this.state.playlist = data;
      this.onPlaylistChange && this.onPlaylistChange(this.state.playlist);
    } else if (type === 'mpv-exited') {
      this.showToast('mpv 进程已退出');
    }
  }

  render() {
    const s = this.state;
    const dur = typeof s.duration === 'number' && s.duration > 0 ? s.duration : 0;
    const rawPos = typeof s['time-pos'] === 'number' ? s['time-pos'] : 0;
    const atEnd = this.ended && dur > 0;
    const pos = atEnd ? dur : rawPos;
    if (!this.seeking) {
      const pct = dur ? (atEnd ? 1 : Math.max(0, Math.min(1, pos / dur))) : 0;
      this.el.seek.value = String(Math.round(pct * 1000));
      this.el.glow.style.width = `${pct * 100}%`;
    }
    this.updateTime(pos, dur);
    this.el.statusTime.textContent = `${formatTime(pos)} / ${formatTime(dur)}`;

    const isPaused = !!s.pause;
    this.el.playIcon.classList.toggle('hidden', !isPaused);
    this.el.pauseIcon.classList.toggle('hidden', isPaused);
    this.el.statusState.textContent = atEnd ? '已播完' : (isPaused ? (dur ? '已暂停' : '就绪') : '播放中');
    this.el.statusState.style.color = isPaused ? '' : 'var(--accent)';

    this.el.volume.value = String(Math.round(s.volume || 0));
    const muted = !!s.mute;
    this.el.muteIcon.classList.toggle('hidden', muted);
    this.el.mutedIcon.classList.toggle('hidden', !muted);

    const title = s['media-title'] || (dur ? '正在播放' : 'MPC-Q');
    this.el.mediaTitle.textContent = title;
    this.el.windowTitle.textContent = title;

    const vp = s['video-params'] || {};
    if (vp.w && vp.h) {
      this.el.statusRes.textContent = `${vp.w}×${vp.h}`;
      this.el.statusFps.textContent = vp['aspect'] ? `sar ${vp.aspect}` : '';
    }
  }

  updateTime(pos, dur) {
    this.el.timeCurrent.textContent = formatTime(pos);
    this.el.timeTotal.textContent = formatTime(dur);
  }

  showToast(text, ms = 2200) {
    // 提示显示在独立浮层窗口，避免被 mpv 原生视频窗口遮挡。
    this.api.overlayShow('toast', { text, ms });
  }

  togglePause() { this.api.mpv('cycle', ['pause']); }
  toggleMute() { this.api.mpv('cycle', ['mute']); }
  stop() {
    this.api.signalStop();
    this.api.mpv('playlist-remove', ['current']).then(() => {
      this.state.playlist = [];
      this.onPlaylistChange && this.onPlaylistChange([]);
      this.state['media-title'] = '';
      this.state.duration = 0;
      this.state['time-pos'] = 0;
      this.render();
      this.el.centerHint.classList.remove('dim');
      this.api.videoVisibility(false);
    });
  }
  updateDanmakuState() {
    const btn = document.getElementById('btn-danmaku');
    if (!btn) return;
    const tracks = this.state['track-list'] || [];
    const sid = this.state['secondary-sid'];
    const active = tracks.some(t => t.type === 'sub' && /弹幕|danmaku/i.test(t.title || '') && String(t.id) === String(sid));
    btn.classList.toggle('active', active);
    btn.title = active ? '关闭弹幕 (Ctrl+D)' : '开启弹幕 (Ctrl+D)';
  }

  fullscreen() { window.mpcq.windowAction('fullscreen'); }
  screenshot() {
    this.api.mpv('screenshot', ['video']).then(() => this.showToast('截图已保存'));
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = n => String(n).padStart(2, '0');
  return h > 0 ? `${p(h)}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

window.PlayerController = PlayerController;
window.formatTime = formatTime;
