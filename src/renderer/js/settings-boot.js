'use strict';
/** 独立设置窗口的启动脚本：实例化设置面板，并把关闭动作绑定到窗口本身。 */
(function () {
  const api = window.mpcq;
  if (!api) return;
  window.__mpcqSettingsHost = true;
  api.getSettings().then(s => window.i18n.setLanguage(s.general.language || 'zh-CN', false)).catch(() => {});
  api.onLanguageChanged(lang => window.i18n.setLanguage(lang, false));
  const toastEl = document.getElementById('settings-toast');
  let toastTimer = null;
  const panel = new SettingsPanel(api, {
    showToast(text) {
      toastEl.textContent = String(text);
      toastEl.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1800);
    }
  });

  function closeWindow() {
    try { api.settingsClose(); } catch (e) { /* ignore */ }
  }
  // 面板内部的 close()（保存、重置后调用）也必须真正关闭这个普通窗口，
  // 不能像旧浮层那样只隐藏 div 却留下窗口继续捕获鼠标。
  const panelClose = panel.close.bind(panel);
  panel.close = function () { panelClose(); closeWindow(); };
  document.getElementById('btn-settings-close').addEventListener('click', closeWindow);
  // 无边框窗口没有系统标题栏的 ×，用页面内唯一的 ✕ 或 Esc 关闭。
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.dd-list:not(.hidden)')) return; // 让下拉先自己收起
    closeWindow();
  });
  api.onSettingsToast((text) => {
    toastEl.textContent = String(text || '');
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1800);
  });
  api.onSettingsSection((section) => {
    if (!section) return;
    const btn = document.querySelector(`#settings-nav .nav-item[data-section="${section}"]`);
    if (!btn) return;
    document.querySelectorAll('#settings-nav .nav-item').forEach(b => b.classList.toggle('active', b === btn));
    panel.current = section;
    panel.renderSection(section);
  });

  panel.open().catch(() => {});
  window.__mpcqSettings = panel;
})();
