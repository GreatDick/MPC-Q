'use strict';
/** 「打开网络地址」对话框：普通 DOM 输入，提交后交给主进程统一归一化并交给 mpv。 */
(function () {
  const api = window.mpcq;
  if (!api) return;
  const input = document.getElementById('url-input');
  const errorEl = document.getElementById('url-error');
  const appendBox = document.getElementById('url-append');
  const playBtn = document.getElementById('url-play');
  const recentBox = document.getElementById('url-recent');

  api.getSettings().then(s => window.i18n.setLanguage((s.general && s.general.language) || 'zh-CN', false)).catch(() => {});
  api.onLanguageChanged(lang => window.i18n.setLanguage(lang, false));

  const append = new URLSearchParams(location.search).get('append') === '1';
  appendBox.checked = append;
  playBtn.textContent = window.t(append ? '添加并播放' : '立即播放');

  function showError(message) {
    errorEl.textContent = String(message || window.t('请输入有效的网络地址'));
    errorEl.classList.remove('hidden');
  }
  function clearError() { errorEl.classList.add('hidden'); errorEl.textContent = ''; }

  function renderRecent(urls) {
    const list = Array.isArray(urls) ? urls.filter(Boolean).slice(0, 6) : [];
    if (!list.length) return;
    recentBox.innerHTML = '';
    list.forEach(url => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = url;
      btn.title = url;
      btn.addEventListener('click', () => { input.value = url; clearError(); input.focus(); });
      recentBox.appendChild(btn);
    });
    recentBox.classList.remove('hidden');
  }
  api.recentUrls().then(renderRecent).catch(() => {});

  // 协议快捷按钮：替换已有 scheme 或直接补在空输入框前，减少手输出错。
  document.querySelectorAll('.url-presets button[data-prefix]').forEach(btn => {
    btn.addEventListener('click', () => {
      const prefix = btn.dataset.prefix;
      const current = input.value.trim();
      input.value = current.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '') ? prefix + current.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '') : prefix;
      clearError();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  });

  async function submit() {
    const value = input.value.trim();
    if (!value) { showError(window.t('请输入有效的网络地址')); input.focus(); return; }
    let res;
    try { res = await api.openUrl(value, appendBox.checked); }
    catch (e) { showError(e && e.message ? e.message : String(e)); return; }
    if (!res || !res.ok) { showError(res && res.error); return; }
    api.closeUrlDialog();
  }

  playBtn.addEventListener('click', submit);
  document.getElementById('url-cancel').addEventListener('click', () => api.closeUrlDialog());
  document.getElementById('url-close').addEventListener('click', () => api.closeUrlDialog());
  input.addEventListener('input', clearError);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') api.closeUrlDialog();
  });
  setTimeout(() => input.focus(), 60);

  window.__mpcqUrlDialog = { input, appendBox, submit };
})();
