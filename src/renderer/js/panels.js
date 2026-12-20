'use strict';
/**
 * 主窗口内的侧边面板（mpv.net 风格）。
 * 所有面板都占据窗口右侧固定区域；打开时给 body 加 side-panel-open，
 * 视频区通过 CSS margin-right 主动让位，mpv 原生 HWND 不会盖住任何 UI。
 * 不再使用透明置顶窗口，也不会劫持系统焦点或鼠标。
 */
(function () {
  const api = window.mpcq;
  const trackMenu = document.getElementById('track-menu');
  const plPanel = document.getElementById('playlist-panel');
  const plItems = document.getElementById('playlist-items');
  const dropHint = document.getElementById('drop-hint');
  const osdToast = document.getElementById('osd-toast');
  const about = document.getElementById('about-overlay');
  const shortcutsPanel = document.getElementById('shortcuts-panel');
  const mediainfoPanel = document.getElementById('mediainfo-panel');
  const panels = { track: trackMenu, playlist: plPanel, about, shortcuts: shortcutsPanel, mediainfo: mediainfoPanel };
  let toastTimer = null;
  const tr = s => (window.t ? window.t(s) : s);

  const SHORTCUT_GROUPS = [
    ['播放控制', [
      ['Space', '播放 / 暂停'],
      ['← / →', '后退 / 前进 5 秒'],
      ['↑ / ↓', '后退 / 前进 60 秒'],
      ['9 / 0', '音量 -5 / +5'],
      ['m', '静音'],
      ['. / ,', '逐帧前进 / 后退'],
      ['L', 'A-B 循环（A 点 → B 点 → 清除）'],
      ['Enter / Backspace', '下一个 / 上一个'],
      ['N / P', '同目录下一个 / 上一个视频'],
      ['鼠标滚轮', '在画面上滚动调节音量'],
      ['Tab', '显示 / 隐藏 mpv 信息面板']
    ]],
    ['文件与网络', [
      ['Ctrl+O', '打开文件'],
      ['Ctrl+Shift+O', '添加文件到播放列表'],
      ['Ctrl+U', '打开网络地址'],
      ['Ctrl+Shift+U', '添加网络地址到播放列表'],
      ['拖放文件', '播放媒体 / 挂载字幕或 XML 弹幕']
    ]],
    ['画面与字幕', [
      ['F / F11', '切换全屏'],
      ['Esc', '退出全屏 / 关闭侧边面板'],
      ['s / S', '截图当前画面'],
      ['Ctrl+C', '复制当前画面到剪贴板'],
      ['Ctrl+D', '开关 B站 XML 弹幕']
    ]],
    ['窗口与其它', [
      ['Ctrl+,', '打开设置'],
      ['F1 / ?', '显示 / 隐藏快捷键面板'],
      ['Q / Ctrl+Q', '退出播放器'],
      ['Shift+I', '重新加载 input.conf']
    ]]
  ];

  function act(id, payload) {
    api.overlayAction(id, payload === undefined ? null : payload);
  }

  function hideAll() {
    Object.values(panels).forEach(el => el && el.classList.add('hidden'));
    if (dropHint) dropHint.classList.remove('show');
    document.body.classList.remove('side-panel-open');
  }

  /** 打开一个侧边面板（视频区自动让位）。若该面板已经打开，只原地刷新，不重建布局。 */
  function show(kind) {
    const el = panels[kind];
    if (!el) return;
    const already = !el.classList.contains('hidden') && document.body.classList.contains('side-panel-open');
    if (already) {
      // 确保其它面板处于隐藏态（正常情况只有一个面板可见）。
      Object.entries(panels).forEach(([k, p]) => { if (k !== kind && p) p.classList.add('hidden'); });
      return;
    }
    hideAll();
    el.classList.remove('hidden');
    document.body.classList.add('side-panel-open');
  }

  // ---------- 轨道选择 ----------
  function renderTracks(payload) {
    const kind = payload.kind;
    const tracks = (payload.tracks || []).filter(t => t.type === kind);
    const prop = kind === 'audio' ? 'aid' : 'sid';
    const current = payload.current;
    const labels = { audio: '音频轨道', sub: '字幕轨道' };
    const offValue = String(current) === 'no' || current === false || current === undefined || current === null;
    const rows = tracks.map(t => {
      const selected = String(t.id) === String(current);
      const title = t.title || t.lang || `${kind === 'audio' ? '音轨' : '字幕'} ${t.id}`;
      const tags = [];
      if (t.default) tags.push('默认');
      if (t.external) tags.push('外挂');
      return `<button data-id="${t.id}" class="${selected ? 'selected' : ''}" title="${escapeAttr(title)}">
        ${escapeHtml(title)}${tags.length ? ' · ' + tags.map(escapeHtml).join(' · ') : ''}
      </button>`;
    }).join('');
    const offLabel = kind === 'sub' ? '关闭字幕' : '禁用音频';
    // 写入中文原文，由 i18n 统一翻译并记录原文，保证切换语言时已打开的面板也能跟着切换。
    trackMenu.innerHTML = `<div class="panel-head"><h3>${labels[kind] || kind}</h3>
      <button class="icon-btn" data-close="1" title="关闭">✕</button></div>` +
      (rows || `<div class="panel-empty">无可用轨道</div>`) +
      `<button data-id="no" class="${offValue ? 'selected' : ''}">${offLabel}</button>`;
    if (window.i18n && window.i18n.applyNow) window.i18n.applyNow(trackMenu);
    trackMenu.querySelector('[data-close]').addEventListener('click', hideAll);
    trackMenu.querySelectorAll('button[data-id]').forEach(b => {
      b.addEventListener('click', () => {
        act('track-select', { prop, value: b.dataset.id === 'no' ? 'no' : Number(b.dataset.id) });
        hideAll();
      });
    });
    show('track');
  }

  // ---------- 播放列表 ----------
  function bindPlaylistRows(list) {
    plItems.querySelectorAll('li').forEach(li => {
      const index = Number(li.dataset.index);
      li.addEventListener('dblclick', () => { act('playlist-play', index); hideAll(); });
      li.addEventListener('contextmenu', e => { e.preventDefault(); act('playlist-remove', index); });
      const minus = li.querySelector('.minus');
      if (minus) minus.addEventListener('click', e => { e.stopPropagation(); act('playlist-remove', index); });
      const up = li.querySelector('.mv.up');
      if (up) up.addEventListener('click', e => {
        e.stopPropagation();
        if (index > 0) act('playlist-move', { from: index, to: index - 1 });
      });
      const down = li.querySelector('.mv.down');
      if (down) down.addEventListener('click', e => {
        e.stopPropagation();
        if (index < list.length - 1) act('playlist-move', { from: index, to: index + 1 });
      });
    });
  }

  /**
   * 渲染播放列表项。openPanel 为 true 时同时打开（或保持）侧栏面板。
   * 面板已经打开时只“原地刷新”内容，不触发 hideAll/show，避免视频区 HWND 二次缩放闪烁。
   */
  function updatePlaylist(list, openPanel) {
    const items = Array.isArray(list) ? list : [];
    plItems.innerHTML = items.map((item, i) => {
      const raw = String(item.filename || item.name || '');
      let base = raw.split(/[\\/]/).pop() || raw || `项目 ${i + 1}`;
      if (/^https?:\/\//i.test(raw)) {
        try { base = decodeURIComponent(base); } catch (e) { /* 保留原样 */ }
      }
      const name = item.title || base;
      const isCurrent = !!(item.playing || item.current);
      return `<li data-index="${i}" class="${isCurrent ? 'current' : ''}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="name" title="${escapeAttr(raw || name)}">${escapeHtml(name)}</span>
        <span class="mv up" data-up="${i}" title="在列表中上移">↑</span>
        <span class="mv down" data-down="${i}" title="在列表中下移">↓</span>
        <span class="minus" data-remove="${i}" title="从播放列表移除">✕</span>
      </li>`;
    }).join('');
    if (window.i18n && window.i18n.applyNow) window.i18n.applyNow(plItems);
    const countEl = document.getElementById('playlist-count');
    if (countEl) countEl.textContent = String(items.length);
    bindPlaylistRows(items);
    if (openPanel) show('playlist');
  }

  function renderPlaylist(list) { updatePlaylist(list, true); }

  document.getElementById('btn-playlist-close').addEventListener('click', hideAll);
  document.getElementById('btn-pl-add').addEventListener('click', () => act('playlist-add'));
  document.getElementById('btn-pl-add-url').addEventListener('click', () => act('playlist-add-url'));
  document.getElementById('btn-pl-clear').addEventListener('click', () => act('playlist-clear'));
  document.getElementById('btn-about-close').addEventListener('click', hideAll);
  const btnPlExport = document.getElementById('btn-pl-export');
  if (btnPlExport) btnPlExport.addEventListener('click', async () => {
    try {
      const r = await api.exportPlaylist();
      if (r && r.ok) act('toast', { text: tr('已导出播放列表') + ' (' + r.count + ')' });
      else if (!r || r.error !== 'cancelled') act('toast', { text: tr('导出失败:') + ' ' + ((r && r.error) || tr('未知错误')) });
    } catch (e) {
      act('toast', { text: tr('导出失败:') + ' ' + (e && e.message ? e.message : e) });
    }
  });

  // ---------- 快捷键帮助 ----------
  function renderShortcuts() {
    if (!shortcutsPanel) return;
    // 直接写入中文原文，交给 i18n 的 MutationObserver 翻译并记录原文，
    // 这样在英文界面打开后切回中文时面板也会跟着恢复（手动 tr() 会丢失原文）。
    const body = SHORTCUT_GROUPS.map(([title, rows]) =>
      `<div class="info-group-title">${escapeHtml(title)}</div>` +
      rows.map(([keys, desc]) =>
        `<div class="sc-row"><span class="sc-keys">${escapeHtml(keys)}</span><span class="sc-desc">${escapeHtml(desc)}</span></div>`
      ).join('')
    ).join('');
    shortcutsPanel.innerHTML = `<div class="panel-head"><h3>快捷键</h3>
      <button class="icon-btn" data-close="1" title="关闭">✕</button></div>
      <div class="info-body">${body}</div>`;
    const closeBtn = shortcutsPanel.querySelector('[data-close]');
    if (closeBtn) closeBtn.addEventListener('click', hideAll);
    if (window.i18n && window.i18n.applyNow) window.i18n.applyNow(shortcutsPanel);
    show('shortcuts');
  }

  // ---------- 媒体信息 ----------
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }
  function fmtBitrate(b) {
    if (!Number.isFinite(b) || b <= 0) return '';
    return b >= 1e6 ? `${(b / 1e6).toFixed(2)} Mbps` : `${Math.round(b / 1000)} kbps`;
  }
  function renderMediaInfo(payload) {
    if (!mediainfoPanel) return;
    const p = payload || {};
    const vp = p['video-params'] || {};
    const ap = p['audio-params'] || {};
    const meta = p.metadata || {};
    const pickMeta = names => {
      for (const key of Object.keys(meta)) {
        if (names.includes(key.toLowerCase())) {
          const v = meta[key];
          if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
        }
      }
      return '';
    };
    const rows = [];
    const add = (label, value) => {
      if (value === undefined || value === null) return;
      const str = String(value).trim();
      if (str) rows.push([label, str]);
    };
    const pathStr = p.path || p.filename || '';
    add('文件', pathStr ? String(pathStr).split(/[\\/]/).pop() : '');
    add('完整路径', pathStr);
    add('文件大小', fmtBytes(Number(p['file-size'])));
    add('时长', typeof p.duration === 'number' && p.duration > 0 ? formatTime(p.duration) : '');
    add('容器格式', p['file-format']);
    add('分辨率', vp.w && vp.h ? `${vp.w} × ${vp.h}` : '');
    add('帧率', typeof p['container-fps'] === 'number' && p['container-fps'] > 0 ? `${p['container-fps'].toFixed(3)} fps` : '');
    add('视频编码', p['video-codec']);
    add('视频码率', fmtBitrate(Number(p['video-bitrate'])));
    add('音频编码', p['audio-codec']);
    add('声道数', ap.channels ? String(ap.channels) : '');
    add('采样率', ap.samplerate ? `${Math.round(ap.samplerate)} Hz` : '');
    add('音频格式', ap.format);
    add('音频码率', fmtBitrate(Number(p['audio-bitrate'])));
    add('硬件解码', p['hwdec-current']);
    add('视频输出', p['current-vo']);
    add('音频输出', p['current-ao']);
    add('标题', pickMeta(['title']));
    add('艺术家', pickMeta(['artist', 'album_artist', 'performer']));
    add('专辑', pickMeta(['album']));
    // 与快捷键面板一致：写入中文原文由 i18n 统一翻译，保留原文以便切回中文。
    const html = rows.map(([k, v]) =>
      `<div class="mi-row"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`
    ).join('');
    mediainfoPanel.innerHTML = `<div class="panel-head"><h3>媒体信息</h3>
      <button class="icon-btn" data-close="1" title="关闭">✕</button></div>
      <div class="info-body">${html || '<div class="panel-empty">没有正在播放的媒体</div>'}</div>`;
    const closeBtn = mediainfoPanel.querySelector('[data-close]');
    if (closeBtn) closeBtn.addEventListener('click', hideAll);
    // 立即翻译一次，避免等 MutationObserver 微任务导致首帧闪现中文。
    if (window.i18n && window.i18n.applyNow) window.i18n.applyNow(mediainfoPanel);
    show('mediainfo');
  }

  // ---------- 来自主窗口/其它模块的显示指令 ----------
  api.onOverlayShow((kind, payload) => {
    if (kind === 'track') renderTracks(payload);
    else if (kind === 'playlist') renderPlaylist(payload);
    else if (kind === 'shortcuts') renderShortcuts();
    else if (kind === 'mediainfo') renderMediaInfo(payload);
    else if (kind === 'about') {
      const v = payload || {};
      const infoEl = document.getElementById('about-info');
      infoEl.innerHTML = `
        <span>应用版本</span><strong>v${escapeHtml(v.app || '—')}</strong>
        <span>Electron</span><strong>${escapeHtml(v.electron || '—')}</strong>
        <span>架构</span><strong>${v.arch === 'ia32' ? 'x86 (32 位)' : 'x64 (64 位)'}</strong>
        <span>内核</span><strong>${escapeHtml(v.mpvVersion || 'mpv')}</strong>`;
      if (window.i18n && window.i18n.applyNow) window.i18n.applyNow(infoEl);
      show('about');
    } else if (kind === 'drop-hint') {
      // 拖放时视频窗口已被临时隐藏，提示可以直接覆盖在视频区上；不影响已打开的侧栏面板。
      if (dropHint) dropHint.classList.add('show');
    } else if (kind === 'drop-hint-hide') {
      if (dropHint) dropHint.classList.remove('show');
    } else if (kind === 'toast') {
      if (!osdToast) return;
      osdToast.textContent = String(payload && payload.text ? payload.text : payload || '');
      osdToast.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => osdToast.classList.add('hidden'), Number(payload && payload.ms) || 2200);
    } else if (kind === 'hide') {
      hideAll();
    }
  });
  api.onOverlayHide(hideAll);

  // Esc 关闭侧边面板；捕获阶段处理并阻止冒泡，避免同一次 Esc 又触发“退出全屏”。
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('side-panel-open')) {
      e.preventDefault();
      e.stopPropagation();
      hideAll();
    }
  }, true);

  window.__mpcqPanels = { hideAll, show, updatePlaylist, renderPlaylist, renderShortcuts, renderMediaInfo };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }