'use strict';
/**
 * 浮层窗口：所有会盖在视频上的 UI 都在独立的透明置顶窗口里渲染。
 * 这样 mpv 原生视频窗口始终可见，浮层也不会被它遮挡。
 * 浮层中的操作通过 mpcq.overlayAction 回传给主窗口执行。
 */
(function () {
  const api = window.mpcq;
  const settings = new SettingsPanel(api, { showToast: text => api.overlayAction('toast', text) });
  const trackMenu = document.getElementById('track-menu');
  const plPanel = document.getElementById('playlist-panel');
  const plItems = document.getElementById('playlist-items');
  const dropHint = document.getElementById('drop-hint');
  const resumeToast = document.getElementById('resume-toast');
  const osdToast = document.getElementById('osd-toast');
  const about = document.getElementById('about-overlay');
  let toastTimer = null;

  function act(id, payload) { api.overlayAction(id, payload === undefined ? null : payload); }
  function hideAll() {
    trackMenu.classList.add('hidden');
    plPanel.classList.add('hidden');
    dropHint.classList.remove('show');
    resumeToast.classList.add('hidden');
    osdToast.classList.add('hidden');
    settings.overlay.classList.add('hidden');
    about.classList.add('hidden');
    api.overlayMouse(false); // 全透明，鼠标穿透
  }
  function openLayer(el, mouse) {
    hideAll();
    el.classList.remove('hidden');
    api.overlayMouse(mouse !== false);
  }

  // ---------- 轨道菜单 ----------
  function renderTracks(payload) {
    const kind = payload.kind;
    const tracks = (payload.tracks || []).filter(t => t.type === kind);
    const prop = kind === 'audio' ? 'aid' : 'sid';
    const current = payload.current;
    const labels = { audio: '音频轨道', sub: '字幕轨道' };
    trackMenu.innerHTML = `<div class="menu-title">${labels[kind] || kind}</div>` +
      tracks.map(t => `<button data-id="${t.id}" class="${String(t.id) === String(current) ? 'selected' : ''}">
        ${escapeHtml(t.title || t.lang || `${kind} ${t.id}`)}${t.default ? ' · 默认' : ''}
      </button>`).join('') +
      (kind === 'sub' ? `<button data-id="no" class="${current === 'no' || current === false ? 'selected' : ''}">关闭字幕</button>` : '');
    if (payload.anchor) {
      trackMenu.style.right = `${Math.max(8, window.innerWidth - payload.anchor.right)}px`;
      trackMenu.style.bottom = `${Math.max(8, window.innerHeight - payload.anchor.top + 8)}px`;
    }
    trackMenu.querySelectorAll('button').forEach(b => {
      b.addEventListener('click', () => {
        act('track-select', { prop, value: b.dataset.id === 'no' ? 'no' : Number(b.dataset.id) });
        api.overlayHide();
      });
    });
    openLayer(trackMenu, true);
  }

  // ---------- 播放列表 ----------
  function renderPlaylist(list) {
    plItems.innerHTML = (Array.isArray(list) ? list : []).map((item, i) => {
      const name = item.filename || (item.name || '').split(/[\\/]/).pop() || `项目 ${i + 1}`;
      const isCurrent = item.playing || item.current;
      return `<li data-index="${i}" class="${isCurrent ? 'current' : ''}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="name" title="${escapeAttr(name)}">${escapeHtml(name)}</span>
        <span class="minus" data-remove="${i}">✕</span>
      </li>`;
    }).join('');
    document.getElementById('playlist-count').textContent = String(Array.isArray(list) ? list.length : 0);
    plItems.querySelectorAll('li').forEach(li => {
      li.addEventListener('dblclick', () => { act('playlist-play', Number(li.dataset.index)); api.overlayHide(); });
      li.addEventListener('contextmenu', e => { e.preventDefault(); act('playlist-remove', Number(li.dataset.index)); });
      li.querySelector('.minus').addEventListener('click', e => {
        e.stopPropagation();
        act('playlist-remove', Number(e.target.dataset.remove));
      });
    });
    openLayer(plPanel, true);
  }

  document.getElementById('btn-playlist-close').addEventListener('click', () => api.overlayHide());
  document.getElementById('btn-pl-add').addEventListener('click', () => act('playlist-add'));
  document.getElementById('btn-pl-clear').addEventListener('click', () => act('playlist-clear'));

  // ---------- 其它浮层 ----------
  document.getElementById('resume-yes').addEventListener('click', () => { act('resume-yes'); api.overlayHide(); });
  document.getElementById('resume-no').addEventListener('click', () => { act('resume-no'); api.overlayHide(); });
  document.getElementById('btn-about-close').addEventListener('click', () => api.overlayHide());
  about.addEventListener('click', e => { if (e.target === about) api.overlayHide(); });
  settings.overlay.addEventListener('click', e => { if (e.target === settings.overlay) api.overlayHide(); });

  // ---------- 来自主窗口的指令 ----------
  api.onOverlayShow((kind, payload) => {
    if (kind === 'track') renderTracks(payload);
    else if (kind === 'playlist') renderPlaylist(payload);
    else if (kind === 'settings') {
      openLayer(settings.overlay, true);
      settings.open(payload && payload.section);
    } else if (kind === 'about') {
      const v = payload || {};
      document.getElementById('about-info').innerHTML = `
        <span>应用版本</span><strong>v${v.app || '—'}</strong>
        <span>Electron</span><strong>${v.electron || '—'}</strong>
        <span>架构</span><strong>${v.arch === 'ia32' ? 'x86 (32 位)' : 'x64 (64 位)'}</strong>
        <span>内核</span><strong>mpv 0.42.0</strong>`;
      openLayer(about, true);
    } else if (kind === 'drop-hint') {
      openLayer(dropHint, false);
    } else if (kind === 'resume') {
      document.getElementById('resume-text').textContent = `继续上次播放位置（${payload && payload.text ? payload.text : ''}）？`;
      openLayer(resumeToast, true);
    } else if (kind === 'toast') {
      osdToast.textContent = String(payload && payload.text ? payload.text : payload || '');
      osdToast.classList.remove('hidden');
      api.overlayMouse(false);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => osdToast.classList.add('hidden'), 2200);
    } else if (kind === 'hide') {
      hideAll();
    }
  });
  api.onOverlayHide(() => hideAll());

  // 点空白区域关闭非设置类浮层
  document.addEventListener('mousedown', e => {
    if (e.target === document.body || e.target.id === 'app') {
      if (!settings.overlay.contains(e.target) && !about.contains(e.target)) api.overlayHide();
    }
  });

  hideAll();
  window.__mpcqOverlay = { settings };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }
