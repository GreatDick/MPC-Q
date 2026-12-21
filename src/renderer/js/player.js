'use strict';
/** 播放器状态与 mpv 交互封装。 */
class PlayerController {
  constructor(api) {
    this.api = api;
    this.state = {
      'time-pos': 0, duration: 0, pause: true, volume: 80, mute: false,
      'media-title': '', playlist: [], 'playlist-pos': -1, fullscreen: false,
      speed: 1, 'track-list': [], 'video-params': {}, 'audio-params': {},
      'hwdec-current': 'no', 'core-idle': true,
      chapters: [], chapter: -1, 'ab-loop-a': 'no', 'ab-loop-b': 'no',
      'demuxer-cache-time': 0, 'container-fps': 0, metadata: {}
    };
    this.seeking = false;
    // keep-open=yes 下 EOF 后 time-pos 可能停在倒数第二帧，进度条会差一点点。
    // 该标记让进度在播放结束时明确钉在 100%，直到真正从头/其它位置开始播放。
    this.ended = false;
    // 当前是否有已加载的媒体；原生视频窗口是否显示由它、是否纯音频、是否正在拖放共同决定。
    this.mediaLoaded = false;
    this.audioOnly = false;
    this.dragHidden = false;
    this._endTimer = null;
    this._sleepEndAt = 0;
    this._sleepInterval = null;
    this.showOsc = false;
    // 与主进程 keep-open 语义一致：关闭自动连播，或开启「播放结束后保持画面」时，
    // 播完应保留最后一帧，不能 350ms 后把原生视频窗口隐藏成待机画面。
    this.keepFrameOnEnd = true;
    this.onStateChange = null;
    this.onPlaylistChange = null;
    this.onFileLoaded = null;
    this.onEnded = null;

    this.el = {
      videoArea: document.getElementById('video-area'),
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
      abA: document.getElementById('ab-marker-a'),
      abB: document.getElementById('ab-marker-b'),
      statusState: document.getElementById('status-state'),
      statusRes: document.getElementById('status-resolution'),
      statusFps: document.getElementById('status-fps'),
      statusChapter: document.getElementById('status-chapter'),
      statusChapterSep: document.getElementById('status-chapter-sep'),
      statusSleep: document.getElementById('status-sleep'),
      statusSleepSep: document.getElementById('status-sleep-sep'),
      statusTime: document.getElementById('status-time'),
      centerHint: document.getElementById('center-hint'),
      audioView: document.getElementById('audio-view'),
      audioTitle: document.getElementById('audio-title'),
      audioMeta: document.getElementById('audio-meta'),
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
        .then(res => this.showToast(res && res.error ? '弹幕插件未启用' : '弹幕开关已切换'))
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

  /** 把设置对象同步到界面相关状态（主题色、状态栏、音量上限、OSC 等）。 */
  applySettings(s) {
    if (!s) return;
    const iface = s.interface || {};
    const playback = s.playback || {};
    this.showOsc = !!iface.showOsc;
    this.state.showOsc = this.showOsc;
    this.state.alwaysOnTop = !!iface.alwaysOnTop;
    this.state.autoplayNext = !!playback.autoplayNext;
    // 「硬件解码」菜单必须显示用户保存的设置值；实际生效值可能因硬件不可用而为 no，单独保存在 hwdec-current。
    this.state.hwdecSetting = String((s.video && s.video.hwdec) || 'auto');
    this.keepFrameOnEnd = !playback.autoplayNext || !!playback.keepOpen;
    const bar = document.getElementById('statusbar');
    if (bar) bar.style.display = iface.showStatusBar ? '' : 'none';
    const maxVol = Math.max(1, Number(playback.maxVolume) || 150);
    if (this.el.volume) {
      this.el.volume.max = String(maxVol);
      const cur = Math.round(Number(this.state.volume) || 0);
      this.el.volume.value = String(Math.min(maxVol, Math.max(0, cur)));
    }
    if (window.applyAccentColor) window.applyAccentColor(iface.accent);
  }

  handleEvent(type, data) {
    if (type === 'settings-changed') {
      // 设置窗口点「保存并应用」后，状态栏、主题色与右键菜单状态必须立即跟着变。
      this.applySettings(data);
      window.dispatchEvent(new Event('resize'));
      return;
    }
    if (type === 'toast') {
      this.showToast((data && data.text) || '', (data && data.ms) || 2200);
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
      if (name === 'track-list') {
        // 轨列表在新文件加载时最先更新：据此判断是否纯音频（无视频轨）。
        this.audioOnly = this.computeAudioOnly();
        this.applyVisibility();
      }
      this.render();
      if (name === 'secondary-sid' || name === 'track-list') this.updateDanmakuState();
      if (name === 'playlist') this.onPlaylistChange && this.onPlaylistChange(Array.isArray(value) ? value : []);
      if (name === 'playlist-pos') this.refreshPlaylist();
    } else if (type === 'file-loaded') {
      this.cancelEndTimer();
      this.ended = false;
      this.mediaLoaded = true;
      this.audioOnly = this.computeAudioOnly();
      this.el.centerHint.classList.add('dim');
      this.applyVisibility();
      this.onFileLoaded && this.onFileLoaded(data);
      this.render();
      this.showToast('已载入: ' + (data && data.path ? String(data.path).split(/[\\/]/).pop() : '媒体'));
    } else if (type === 'file-ended') {
      const reason = data && data.reason;
      // 正常播完：少数环境（如音频输出初始化失败）mpv 会把自然结束的 end-file 报成 error，
      // 此时 eof-reached 已为 true，应按正常结束处理，不能误报「无法播放该文件」。
      const st = this.state;
      const nearEnd = typeof st.duration === 'number' && st.duration > 0 &&
        typeof st['time-pos'] === 'number' && st['time-pos'] >= st.duration - 0.5;
      const endedNormally = reason === 'eof' || (reason === 'error' && (this.ended || st['eof-reached'] === true || nearEnd));
      if (endedNormally) {
        this.ended = true;
        this.onEnded && this.onEnded(data);
        this.render();
        // 列表里还有下一项时，mpv 会在极短时间内接着加载下一个文件；
        // 延迟一小会儿再隐藏画面，避免自动连播时闪现“空白待机画面”。
        this.cancelEndTimer();
        this._endTimer = setTimeout(() => {
          this._endTimer = null;
          if (!this.ended) return;
          if (this.keepFrameOnEnd) {
            // mpv keep-open 保留最后一帧：保持原生视频窗口可见，仅更新状态文字。
            this.render();
            return;
          }
          this.mediaLoaded = false;
          this.audioOnly = false;
          this.el.centerHint.classList.remove('dim');
          this.applyVisibility();
          this.render();
        }, 350);
      } else if (reason === 'error') {
        // 文件无法解码/不是媒体：回到待机界面并提示，而不是停留在“已播完”。
        this.cancelEndTimer();
        this.ended = false;
        this.mediaLoaded = false;
        this.audioOnly = false;
        this.el.centerHint.classList.remove('dim');
        this.applyVisibility();
        this.render();
        const detail = data && data.error ? ` (${data.error})` : '';
        this.showToast('无法播放该文件' + detail, 3200);
      }
      // reason 为 stop / quit / redirect 时属于切换文件或主动停止，由后续 file-loaded 或 stop() 接管界面状态。
    } else if (type === 'fullscreen-changed') {
      this.state.fullscreen = !!data;
      document.body.classList.toggle('fullscreen', !!data);
      // 全屏时启用 mpv 原生 OSC；退出全屏恢复用户的 OSC 设置（不能无条件关掉）。
      this.api.mpv('set_property', ['osc', (data || this.showOsc) ? 'yes' : 'no']);
      // 全屏下 mpv 原生窗口会盖住主窗口里的侧栏，进入全屏时先收起侧栏并同步面板状态。
      if (data && window.__mpvqPanels) window.__mpvqPanels.hideAll();
      setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
    } else if (type === 'playlist-changed') {
      if (Array.isArray(data)) this.state.playlist = data;
      this.onPlaylistChange && this.onPlaylistChange(this.state.playlist);
    } else if (type === 'playback-idle') {
      // 播放列表里的当前项（最后一项）被移除后 mpv 进入空闲；这里与主动停止一样回到待机界面，
      // 但保留 mpv 里仍然存在的其它播放列表项，避免面板被误清空。
      this.enterIdleState(Array.isArray(data) ? data : []);
    } else if (type === 'mpv-exited') {
      this.mediaLoaded = false;
      this.audioOnly = false;
      this.applyVisibility();
      this.showToast('mpv 进程已退出', 3200);
    }
  }

  computeAudioOnly() {
    const tracks = Array.isArray(this.state['track-list']) ? this.state['track-list'] : [];
    const hasVideo = tracks.some(t => t.type === 'video');
    const hasAudio = tracks.some(t => t.type === 'audio');
    return hasAudio && !hasVideo;
  }

  /**
   * 统一决定原生视频子窗口与 HTML 层的可见性：
   * - 有视频（或封面图）且已加载且未在拖放：显示原生视频窗口，隐藏音频视图；
   * - 纯音频：隐藏原生黑窗，显示音频信息视图（否则用户只能看到一块黑屏）。
   */
  applyVisibility() {
    const showVideo = this.mediaLoaded && !this.audioOnly && !this.dragHidden;
    this.api.videoVisibility(showVideo);
    const audioMode = this.mediaLoaded && this.audioOnly;
    if (this.el.videoArea) this.el.videoArea.classList.toggle('audio-mode', audioMode);
    if (this.el.audioView) this.el.audioView.classList.toggle('hidden', !audioMode);
  }

  /** 拖放文件经过窗口时临时隐藏原生视频窗口，让 HTML 的拖放提示可见。 */
  setDragHidden(hidden) {
    const next = !!hidden;
    if (this.dragHidden === next) return;
    this.dragHidden = next;
    this.applyVisibility();
  }

  cancelEndTimer() {
    if (this._endTimer) { clearTimeout(this._endTimer); this._endTimer = null; }
  }

  refreshPlaylist() {
    this.api.mpv('get_property', ['playlist']).then(pl => {
      if (Array.isArray(pl)) {
        this.state.playlist = pl;
        this.onPlaylistChange && this.onPlaylistChange(pl);
      }
    }).catch(() => {});
  }

  render() {
    const s = this.state;
    const dur = typeof s.duration === 'number' && s.duration > 0 ? s.duration : 0;
    const rawPos = typeof s['time-pos'] === 'number' ? s['time-pos'] : 0;
    const atEnd = this.ended && dur > 0;
    const pos = atEnd ? dur : rawPos;
    const pct = dur ? (atEnd ? 1 : Math.max(0, Math.min(1, pos / dur))) : 0;
    if (!this.seeking) {
      this.el.seek.value = String(Math.round(pct * 1000));
      this.el.glow.style.width = `${pct * 100}%`;
    }
    this.updateTime(pos, dur);
    this.el.statusTime.textContent = `${formatTime(pos)} / ${formatTime(dur)}`;

    // 缓冲进度：demuxer-cache-time 是已缓存到的绝对时间点（本地文件通常略超前于播放点）。
    if (this.el.buffered) {
      const cached = typeof s['demuxer-cache-time'] === 'number' ? s['demuxer-cache-time'] : 0;
      const bufPct = dur && cached > 0 ? Math.max(pct, Math.min(1, cached / dur)) : 0;
      this.el.buffered.style.width = `${bufPct * 100}%`;
    }
    this.renderAbMarkers(dur);

    const isPaused = !!s.pause;
    // mpv 的 core-idle 在「已暂停」时同样为 true，不能直接当作「没有媒体」；
    // 已加载且暂停应显示「已暂停」，否则此前暂停时状态栏总是误显示「就绪」。
    const idle = !this.mediaLoaded || (!!s['core-idle'] && !isPaused);
    const showPlayIcon = isPaused || idle;
    const stateText = atEnd ? '已播完' : (idle ? '就绪' : (isPaused ? '已暂停' : '播放中'));
    this.el.playIcon.classList.toggle('hidden', !showPlayIcon);
    this.el.pauseIcon.classList.toggle('hidden', showPlayIcon);
    // 用 dataset.raw 记录原文：英文界面下 textContent 已被翻译成英文，直接与中文原文比较会每次都重写 DOM。
    if (this.el.statusState.dataset.raw !== stateText) {
      this.el.statusState.dataset.raw = stateText;
      this.el.statusState.textContent = stateText;
    }
    this.el.statusState.style.color = (!isPaused && !idle && !atEnd) ? 'var(--accent)' : '';

    // 音量滑块始终跟随 mpv 的真实音量（滚轮/快捷键/右键菜单改音量时也要同步，不能因焦点仍在滑块上就跳过）。
    const maxVol = Number(this.el.volume.max) || 150;
    const volValue = String(Math.max(0, Math.min(maxVol, Math.round(s.volume || 0))));
    if (this.el.volume.value !== volValue) this.el.volume.value = volValue;
    const muted = !!s.mute;
    this.el.muteIcon.classList.toggle('hidden', muted);
    this.el.mutedIcon.classList.toggle('hidden', !muted);

    const title = s['media-title'] || (this.mediaLoaded ? '正在播放' : 'MPV-Q');
    if (this.el.mediaTitle.dataset.raw !== title) {
      this.el.mediaTitle.dataset.raw = title;
      this.el.mediaTitle.textContent = title;
    }
    if (this.el.windowTitle.dataset.raw !== title) {
      this.el.windowTitle.dataset.raw = title;
      this.el.windowTitle.textContent = title;
    }

    // 分辨率 / 帧率 / 章节
    const vp = s['video-params'] || {};
    let resText = '';
    if (this.audioOnly && this.mediaLoaded) resText = '音频';
    else if (vp.w && vp.h) resText = `${vp.w}×${vp.h}`;
    if (this.el.statusRes.dataset.raw !== resText) {
      this.el.statusRes.dataset.raw = resText;
      this.el.statusRes.textContent = resText;
    }
    const fps = typeof s['container-fps'] === 'number' && s['container-fps'] > 0 ? `${s['container-fps'].toFixed(2)} fps` : '';
    const fpsText = this.audioOnly ? '' : fps;
    if (this.el.statusFps.textContent !== fpsText) this.el.statusFps.textContent = fpsText;

    const chapters = Array.isArray(s.chapters) ? s.chapters : [];
    const chIdx = typeof s.chapter === 'number' ? s.chapter : -1;
    const ch = chIdx >= 0 && chapters[chIdx] ? chapters[chIdx] : null;
    if (this.el.statusChapter) {
      const chText = ch ? (ch.title || formatTime(ch.time || 0)) : '';
      if (this.el.statusChapter.textContent !== chText) this.el.statusChapter.textContent = chText;
      this.el.statusChapter.classList.toggle('hidden', !chText);
      if (this.el.statusChapterSep) this.el.statusChapterSep.classList.toggle('hidden', !chText);
    }

    if (this.audioOnly && this.mediaLoaded) this.renderAudioView(title);
  }

  renderAbMarkers(dur) {
    const set = (el, v) => {
      if (!el) return;
      const on = typeof v === 'number' && dur > 0 && v >= 0 && v <= dur + 0.05;
      el.classList.toggle('hidden', !on);
      if (on) el.style.left = `${Math.max(0, Math.min(1, v / dur)) * 100}%`;
    };
    set(this.el.abA, this.state['ab-loop-a']);
    set(this.el.abB, this.state['ab-loop-b']);
  }

  renderAudioView(title) {
    if (this.el.audioTitle && this.el.audioTitle.textContent !== title) this.el.audioTitle.textContent = title;
    if (!this.el.audioMeta) return;
    const meta = this.state.metadata || {};
    const pick = names => {
      for (const key of Object.keys(meta)) {
        if (names.includes(key.toLowerCase())) {
          const v = meta[key];
          if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
        }
      }
      return '';
    };
    const parts = [];
    const artist = pick(['artist', 'album_artist', 'performer']);
    const album = pick(['album']);
    if (artist) parts.push(artist);
    if (album) parts.push(album);
    const ap = this.state['audio-params'] || {};
    const tech = [];
    if (ap.channels) tech.push(`${ap.channels} 声道`.replace(' 声道', 'ch'));
    if (ap.samplerate) tech.push(`${Math.round(ap.samplerate / 1000)} kHz`);
    if (ap.format) tech.push(String(ap.format));
    const text = parts.join('  ·  ') + (parts.length && tech.length ? '   |   ' : '') + tech.join(' · ');
    if (this.el.audioMeta.textContent !== text) this.el.audioMeta.textContent = text;
  }

  updateTime(pos, dur) {
    const cur = formatTime(pos);
    const total = formatTime(dur);
    if (this.el.timeCurrent.textContent !== cur) this.el.timeCurrent.textContent = cur;
    if (this.el.timeTotal.textContent !== total) this.el.timeTotal.textContent = total;
  }

  /**
   * 提示消息：原生视频窗口可见时用 mpv 的 OSD（HTML 元素会被原生窗口盖住，全屏时尤其如此）；
   * 待机 / 纯音频 / 拖放时用主窗口里的 HTML toast。
   */
  showToast(text, ms = 2200) {
    const raw = String(text || '');
    if (!raw) return;
    const msg = window.t ? window.t(raw) : raw;
    const nativeVisible = this.mediaLoaded && !this.audioOnly && !this.dragHidden;
    if (nativeVisible) {
      this.api.mpv('show-text', [msg, ms]).then(res => {
        if (res && res.error) this.api.overlayShow('toast', { text: raw, ms });
      }).catch(() => this.api.overlayShow('toast', { text: raw, ms }));
      return;
    }
    this.api.overlayShow('toast', { text: raw, ms });
  }

  /** 待机（还没播任何文件）时按播放键/空格：优先重播最近视频，没有则弹出打开文件对话框。 */
  openWhenIdle() {
    this.api.getRecentFiles().then(list => {
      const hasRecent = Array.isArray(list) && list.length > 0;
      const openDialog = () => this.api.openFileDialog().then(files => {
        if (Array.isArray(files) && files.length) this.api.openFiles(files, false);
      }).catch(() => {});
      if (hasRecent) {
        // 不传序号：主进程会依次尝试最近记录，最新一条已移动/删除时仍能打开后面的有效历史。
        this.api.replayRecent().then(ok => { if (!ok) openDialog(); }).catch(openDialog);
      } else {
        openDialog();
      }
    }).catch(() => {
      this.api.openFileDialog().then(files => {
        if (Array.isArray(files) && files.length) this.api.openFiles(files, false);
      }).catch(() => {});
    });
  }

  togglePause() {
    if (this.ended && typeof this.state.duration === 'number' && this.state.duration > 0) {
      // 已播完时按播放：keep-open 仍在位就从片尾回到开头；如果文件已被 mpv 卸载
      // （keep-open=no），重新打开当前文件，避免对 idle 状态 seek 导致按键毫无反应。
      this.ended = false;
      if (this.mediaLoaded) {
        this.api.mpv('seek', [0, 'absolute', 'exact'])
          .then(() => this.api.mpv('set_property', ['pause', false])).catch(() => {});
        return;
      }
      const replay = this.api.replayCurrent ? this.api.replayCurrent() : Promise.resolve(false);
      replay.then(ok => { if (!ok) this.openWhenIdle(); }).catch(() => this.openWhenIdle());
      return;
    }
    if (!this.mediaLoaded && (this.state['core-idle'] || !this.state['media-title'])) {
      this.openWhenIdle();
      return;
    }
    this.api.mpv('cycle', ['pause']);
  }

  toggleMute() { this.api.mpv('cycle', ['mute']); }

  /** 回到「未加载媒体」的待机状态；playlist 传入 mpv 当前剩余播放列表（默认清空）。 */
  enterIdleState(playlist) {
    this.cancelEndTimer();
    this.ended = false;
    this.mediaLoaded = false;
    this.audioOnly = false;
    const list = Array.isArray(playlist) ? playlist : [];
    this.state.playlist = list;
    this.state['playlist-pos'] = -1;
    this.onPlaylistChange && this.onPlaylistChange(list);
    this.state['media-title'] = '';
    this.state.pause = false;
    this.state['eof-reached'] = false;
    this.state.duration = 0;
    this.state['time-pos'] = 0;
    this.state['demuxer-cache-time'] = 0;
    this.state['ab-loop-a'] = 'no';
    this.state['ab-loop-b'] = 'no';
    this.state.chapters = [];
    this.state.chapter = -1;
    this.state['track-list'] = [];
    this.state['video-params'] = {};
    this.state['audio-params'] = {};
    this.state['container-fps'] = 0;
    this.el.centerHint.classList.remove('dim');
    this.applyVisibility();
    this.updateDanmakuState();
    this.render();
  }

  stop() {
    this.cancelEndTimer();
    this.ended = false;
    this.mediaLoaded = false;
    this.audioOnly = false;
    this.state.playlist = [];
    this.state['media-title'] = '';
    // 停止后进入待机状态，应立即显示播放三角；此前设为 true 会短暂显示暂停图标直到 playback-idle 到达。
    this.state.pause = false;
    this.state['eof-reached'] = false;
    this.state.duration = 0;
    this.state['time-pos'] = 0;
    this.state['demuxer-cache-time'] = 0;
    this.state['ab-loop-a'] = 'no';
    this.state['ab-loop-b'] = 'no';
    this.state.chapters = [];
    this.state.chapter = -1;
    this.state['track-list'] = [];
    this.state['video-params'] = {};
    this.state['audio-params'] = {};
    this.state['container-fps'] = 0;
    this.el.centerHint.classList.remove('dim');
    this.applyVisibility();
    this.updateDanmakuState();
    this.onPlaylistChange && this.onPlaylistChange([]);
    this.render();
    // 主进程的 signal-stop 会先写续播位置，再卸载当前项并清空播放列表；
    // 这里不再重复发送 playlist-remove，避免与主进程操作竞态。
    return this.api.signalStop();
  }

  clearPlaylist() {
    return this.stop().then(() => this.showToast('播放列表已清空'));
  }

  updateDanmakuState() {
    const btn = document.getElementById('btn-danmaku');
    if (!btn) return;
    const tracks = this.state['track-list'] || [];
    const sid = this.state['secondary-sid'];
    const active = tracks.some(t => t.type === 'sub' && /弹幕|danmaku/i.test(t.title || '') && String(t.id) === String(sid));
    btn.classList.toggle('active', active);
    const title = active ? '关闭弹幕 (Ctrl+D)' : '开启弹幕 (Ctrl+D)';
    btn.title = window.t ? window.t(title) : title;
  }

  fullscreen() { window.mpvq.windowAction('fullscreen'); }
  screenshot() {
    this.api.mpv('screenshot', ['video']).then(res => {
      if (res && res.error) this.showToast('截图失败: ' + res.error, 3000);
      else this.showToast('截图已保存');
    }).catch(err => this.showToast('截图失败: ' + (err && err.message ? err.message : err), 3000));
  }

  /** 把当前画面复制到剪贴板（主进程用 mpv 截图到临时 PNG 后写入 Electron clipboard）。 */
  async copyFrame(withSubtitles = false) {
    if (!this.mediaLoaded) {
      this.showToast('没有正在播放的画面', 2600);
      return { ok: false, error: '没有正在播放的画面' };
    }
    try {
      const res = await this.api.copyFrame(!!withSubtitles);
      if (res && res.ok) this.showToast('已复制画面到剪贴板');
      else this.showToast('复制画面失败: ' + ((res && res.error) || '未知错误'), 3200);
      return res;
    } catch (e) {
      const err = e && e.message ? e.message : String(e);
      this.showToast('复制画面失败: ' + err, 3200);
      return { ok: false, error: err };
    }
  }

  // ---------- 睡眠定时 ----------
  getSleepTimer() { return this._sleepEndAt ? Math.max(0, this._sleepEndAt - Date.now()) : 0; }

  /** 设置睡眠定时（分钟），到点自动暂停播放；传入 0 或非法值等于取消。 */
  setSleepTimer(minutes) {
    this.cancelSleepTimer();
    const m = Number(minutes);
    if (!Number.isFinite(m) || m <= 0) return 0;
    this._sleepEndAt = Date.now() + m * 60000;
    if (!this._sleepInterval) this._sleepInterval = setInterval(() => this.tickSleepTimer(), 500);
    this.renderSleepTimer();
    return m;
  }

  cancelSleepTimer(render = true) {
    if (this._sleepInterval) { clearInterval(this._sleepInterval); this._sleepInterval = null; }
    this._sleepEndAt = 0;
    if (render) this.renderSleepTimer();
  }

  tickSleepTimer() {
    if (!this._sleepEndAt) return;
    if (Date.now() >= this._sleepEndAt) {
      this.cancelSleepTimer();
      this.api.mpv('set_property', ['pause', true]).catch(() => {});
      this.showToast('睡眠定时已到，已暂停播放', 4000);
      return;
    }
    this.renderSleepTimer();
  }

  renderSleepTimer() {
    const el = this.el.statusSleep;
    const sep = this.el.statusSleepSep;
    if (!el) return;
    const remMs = this.getSleepTimer();
    const on = remMs > 0;
    el.classList.toggle('hidden', !on);
    if (sep) sep.classList.toggle('hidden', !on);
    if (on) {
      const text = '⏱ ' + formatTime(Math.ceil(remMs / 1000));
      if (el.textContent !== text) el.textContent = text;
    }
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