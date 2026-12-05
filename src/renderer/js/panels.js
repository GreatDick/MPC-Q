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
  const resumeToast = document.getElementById('resume-toast');
  const osdToast = document.getElementById('osd-toast');
  const about = document.getElementById('about-overlay');
  const panels = [trackMenu, plPanel, about, resumeToast];
  let toastTimer = null;

  function act(id, payload) {
    api.overlayAction(id, payload === undefined ? null : payload);
  }

  function hideAll() {
    panels.forEach(el => el.classList.add('hidden'));
    dropHint.classList.remove('show');
    document.body.classList.remove('side-panel-open');
  }

  /** 打开一个侧边面板（视频区自动让位）。 */
  function show(kind) {
    hideAll();
    const el = { track: trackMenu, playlist: plPanel, about, resume: resumeToast }[kind];
    if (!el) return;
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
    trackMenu.innerHTML = `<div class="panel-head"><h3>${labels[kind] || kind}</h3>
      <button class="icon-btn" data-close="1">✕</button></div>` +
      tracks.map(t => `<button data-id="${t.id}" class="${String(t.id) === String(current) ? 'selected' : ''}">
        ${escapeHtml(t.title || t.lang || `${kind} ${t.id}`)}${t.default ? ' · 默认' : ''}
      </button>`).join('') +
      (kind === 'sub' ? `<button data-id="no" class="${current === 'no' || current === false ? 'selected' : ''}">关闭字幕</button>` : '');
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
      li.addEventListener('dblclick', () => { act('playlist-play', Number(li.dataset.index)); hideAll(); });
      li.addEventListener('contextmenu', e => { e.preventDefault(); act('playlist-remove', Number(li.dataset.index)); });
      li.querySelector('.minus').addEventListener('click', e => {
        e.stopPropagation();
        act('playlist-remove', Number(e.target.dataset.remove));
      });
    });
    show('playlist');
  }

  document.getElementById('btn-playlist-close').addEventListener('click', hideAll);
  document.getElementById('btn-pl-add').addEventListener('click', () => act('playlist-add'));
  document.getElementById('btn-pl-clear').addEventListener('click', () => act('playlist-clear'));
  document.getElementById('resume-yes').addEventListener('click', () => { act('resume-yes'); hideAll(); });
  document.getElementById('resume-no').addEventListener('click', () => { act('resume-no'); hideAll(); });
  document.getElementById('btn-about-close').addEventListener('click', hideAll);

  // ---------- 来自主窗口/其它模块的显示指令 ----------
  api.onOverlayShow((kind, payload) => {
    if (kind === 'track') renderTracks(payload);
    else if (kind === 'playlist') renderPlaylist(payload);
    else if (kind === 'about') {
      const v = payload || {};
      document.getElementById('about-info').innerHTML = `
        <span>应用版本</span><strong>v${v.app || '—'}</strong>
        <span>Electron</span><strong>${v.electron || '—'}</strong>
        <span>架构</span><strong>${v.arch === 'ia32' ? 'x86 (32 位)' : 'x64 (64 位)'}</strong>
        <span>内核</span><strong>mpv 0.42.0</strong>`;
      show('about');
    } else if (kind === 'resume') {
      document.getElementById('resume-text').textContent =
        `继续上次播放位置（${payload && payload.text ? payload.text : ''}）？`;
      show('resume');
    } else if (kind === 'drop-hint') {
      // 拖放时视频窗口已被临时隐藏，提示可以直接覆盖在视频区上。
      dropHint.classList.add('show');
    } else if (kind === 'toast') {
      osdToast.textContent = String(payload && payload.text ? payload.text : payload || '');
      osdToast.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => osdToast.classList.add('hidden'), Number(payload && payload.ms) || 2200);
    } else if (kind === 'hide') {
      hideAll();
    }
  });
  api.onOverlayHide(hideAll);

  // Esc 关闭侧边面板；只在没有原生菜单/设置窗口时生效。
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('side-panel-open')) {
      e.preventDefault();
      hideAll();
    }
  }, true);

  window.__mpcqPanels = { hideAll, show };
})();

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str).replace(/`/g, '&#96;'); }
