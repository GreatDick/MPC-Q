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
  const panels = { track: trackMenu, playlist: plPanel, about };
  let toastTimer = null;
  const tr = s => (window.t ? window.t(s) : s);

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
      if (t.default) tags.push(tr('默认'));
      if (t.external) tags.push(tr('外挂'));
      return `<button data-id="${t.id}" class="${selected ? 'selected' : ''}" title="${escapeAttr(title)}">
        ${escapeHtml(title)}${tags.length ? ' · ' + tags.map(escapeHtml).join(' · ') : ''}
      </button>`;
    }).join('');
    const offLabel = kind === 'sub' ? '关闭字幕' : '禁用音频';
    trackMenu.innerHTML = `<div class="panel-head"><h3>${tr(labels[kind] || kind)}</h3>
      <button class="icon-btn" data-close="1" title="${escapeAttr(tr('关闭'))}">✕</button></div>` +
      (rows || `<div class="panel-empty">${tr('无可用轨道')}</div>`) +
      `<button data-id="no" class="${offValue ? 'selected' : ''}">${tr(offLabel)}</button>`;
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
      const base = raw.split(/[\\/]/).pop() || raw || `项目 ${i + 1}`;
      const name = item.title || base;
      const isCurrent = !!(item.playing || item.current);
      return `<li data-index="${i}" class="${isCurrent ? 'current' : ''}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="name" title="${escapeAttr(raw || name)}">${escapeHtml(name)}</span>
        <span class="mv up" data-up="${i}" title="${escapeAttr(tr('在列表中上移'))}">↑</span>
        <span class="mv down" data-down="${i}" title="${escapeAttr(tr('在列表中下移'))}">↓</span>
        <span class="minus" data-remove="${i}" title="${escapeAttr(tr('从播放列表移除'))}">✕</span>
      </li>`;
    }).join('');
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

  // ---------- 来自主窗口/其它模块的显示指令 ----------
  api.onOverlayShow((kind, payload) => {
    if (kind === 'track') renderTracks(payload);
    else if (kind === 'playlist') renderPlaylist(payload);
    else if (kind === 'about') {
      const v = payload || {};
      document.getElementById('about-info').innerHTML = `
        <span>${escapeHtml(tr('应用版本'))}</span><strong>v${escapeHtml(v.app || '—')}</strong>
        <span>Electron</span><strong>${escapeHtml(v.electron || '—')}</strong>
        <span>${escapeHtml(tr('架构'))}</span><strong>${v.arch === 'ia32' ? 'x86 (32 位)' : 'x64 (64 位)'}</strong>
        <span>${escapeHtml(tr('内核'))}</span><strong>${escapeHtml(v.mpvVersion || 'mpv')}</strong>`;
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

  window.__mpcqPanels = { hideAll, show, updatePlaylist, renderPlaylist };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }