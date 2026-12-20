'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('mpcq', {
  // 设置与配置
  getSettings: () => ipcRenderer.invoke('app:get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('app:set-settings', patch),
  resetSettings: () => ipcRenderer.invoke('app:reset-settings'),
  getMpvConf: () => ipcRenderer.invoke('app:get-mpv-conf'),
  setMpvConf: (text) => ipcRenderer.invoke('app:set-mpv-conf', text),
  getInputConf: () => ipcRenderer.invoke('app:get-input-conf'),
  setInputConf: (text) => ipcRenderer.invoke('app:set-input-conf', text),
  listScripts: () => ipcRenderer.invoke('app:list-scripts'),
  toggleScript: (file) => ipcRenderer.invoke('app:toggle-script', file),
  openPath: (target) => ipcRenderer.invoke('app:open-path', target),
  reloadConfig: () => ipcRenderer.invoke('app:reload-config'),
  restartMpv: () => ipcRenderer.invoke('app:restart-mpv'),
  renderStatus: () => ipcRenderer.invoke('app:render-status'),

  // 文件
  openFileDialog: () => ipcRenderer.invoke('app:open-file-dialog'),
  openSubtitleDialog: () => ipcRenderer.invoke('app:pick-subtitle'),
  openDanmakuDialog: () => ipcRenderer.invoke('app:pick-danmaku'),
  addSubtitles: files => ipcRenderer.invoke('app:add-subtitles', files),
  loadDanmaku: file => ipcRenderer.invoke('app:load-danmaku', file),
  clearPlaylist: () => ipcRenderer.invoke('app:clear-playlist'),
  copyFrame: (withSubtitles) => ipcRenderer.invoke('app:copy-frame', !!withSubtitles),
  exportPlaylist: () => ipcRenderer.invoke('app:export-playlist'),
  showInFolder: () => ipcRenderer.invoke('app:show-in-folder'),
  chooseDirectory: (title) => ipcRenderer.invoke('app:choose-directory', title),
  chooseFile: (title, filters) => ipcRenderer.invoke('app:choose-file', title, filters),
  openFiles: (files, append) => ipcRenderer.invoke('app:open-files', files, append),
  openUrlDialog: (append) => ipcRenderer.invoke('app:open-url-window', append),
  closeUrlDialog: () => ipcRenderer.invoke('app:close-url-window'),
  openUrl: (url, append) => ipcRenderer.invoke('app:open-url', url, append),
  recentUrls: () => ipcRenderer.invoke('app:recent-urls'),
  onUrlInit: (cb) => ipcRenderer.on('url:init', (_e, payload) => cb(payload || {})),

  // mpv 控制
  mpv: (command, args) => ipcRenderer.invoke('app:mpv', command, args || []),
  getProps: (names) => ipcRenderer.invoke('app:get-props', names),
  playlistStep: (direction) => ipcRenderer.invoke('app:playlist-step', direction),

  // 窗口
  windowAction: (action) => ipcRenderer.invoke('app:window', action),
  isMaximized: () => ipcRenderer.invoke('app:is-maximized'),
  videoVisibility: (visible) => ipcRenderer.invoke('app:video-visibility', visible),
  focusMain: () => ipcRenderer.invoke('app:focus-main'),
  version: () => ipcRenderer.invoke('app:version'),
  // 自动更新
  updateCheck: () => ipcRenderer.invoke('app:update-check'),
  updateState: () => ipcRenderer.invoke('app:update-state'),
  updatePrepare: () => ipcRenderer.invoke('app:update-prepare'),
  updateClearStatus: () => ipcRenderer.invoke('app:update-clear-status'),
  updateDownloadUrl: () => ipcRenderer.invoke('app:update-download-url'),
  onUpdateEvent: (cb) => ipcRenderer.on('update-event', (_e, type, data) => cb(type, data)),
  getRecentFiles: () => ipcRenderer.invoke('app:get-recent-files'),
  replayRecent: (index) => ipcRenderer.invoke('app:replay-recent', index),
  replayCurrent: () => ipcRenderer.invoke('app:replay-current'),

  // 播放区右键菜单与原生布局对齐
  showContextMenu: (spec) => ipcRenderer.invoke('app:show-context-menu', spec),
  reportVideoRect: (rect) => ipcRenderer.invoke('app:video-rect', rect),
  debugLayout: () => ipcRenderer.invoke('app:debug-layout'),
  getParentHwnd: () => ipcRenderer.invoke('app:get-parent-hwnd'),
  simulateDrop: (paths) => ipcRenderer.invoke('app:simulate-drop', paths),
  simulateRightClick: () => ipcRenderer.invoke('app:simulate-right-click'),
  simulateRealRightClick: () => ipcRenderer.invoke('app:simulate-real-right-click'),
  simulateHookRightClick: () => ipcRenderer.invoke('app:simulate-hook-right-click'),
  simulateDoubleClick: () => ipcRenderer.invoke('app:simulate-double-click'),
  simulateWheel: (delta) => ipcRenderer.invoke('app:simulate-wheel', delta),
  videoWheel: (delta) => ipcRenderer.invoke('app:video-wheel', delta),
  signalStop: () => ipcRenderer.invoke('app:signal-stop'),

  // 拖放文件路径：Electron 32+ 推荐 webUtils.getPathForFile（f.path 在新版已被移除）。
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (e) { return file && file.path; }
  },

  // 独立浮层窗口（视频始终可见，浮层不再被原生窗口遮挡）
  overlayShow: (kind, payload) => ipcRenderer.invoke('app:overlay-show', kind, payload),
  overlayHide: () => ipcRenderer.invoke('app:overlay-hide'),
  overlayAction: (id, payload) => ipcRenderer.invoke('app:overlay-action', id, payload),
  overlayMouse: (enabled) => ipcRenderer.invoke('app:overlay-mouse', enabled),
  onOverlayShow: (cb) => ipcRenderer.on('overlay:show', (_e, kind, payload) => cb(kind, payload)),
  onOverlayHide: (cb) => ipcRenderer.on('overlay:hide', () => cb()),

  // 独立设置窗口（普通窗口，不置顶、不透明）
  settingsOpen: (section) => ipcRenderer.invoke('app:settings-open', section),
  settingsClose: () => ipcRenderer.invoke('app:settings-close'),
  settingsToast: (text) => ipcRenderer.invoke('app:settings-toast', text),
  previewLanguage: (lang) => ipcRenderer.invoke('app:preview-language', lang),
  onSettingsSection: (cb) => ipcRenderer.on('settings:section', (_e, section) => cb(section)),
  onSettingsToast: (cb) => ipcRenderer.on('settings:toast', (_e, text) => cb(text)),
  onLanguageChanged: (cb) => ipcRenderer.on('language:changed', (_e, lang) => cb(lang)),

  // 网络存储（NAS / WebDAV）
  nasOpen: () => ipcRenderer.invoke('nas:open'),
  nasClose: () => ipcRenderer.invoke('nas:close'),
  nasSession: () => ipcRenderer.invoke('nas:session'),
  nasList: () => ipcRenderer.invoke('nas:list'),
  nasSave: (entry) => ipcRenderer.invoke('nas:save', entry),
  nasDelete: (id) => ipcRenderer.invoke('nas:delete', id),
  nasTest: (entry) => ipcRenderer.invoke('nas:test', entry),
  nasBrowse: (id, p) => ipcRenderer.invoke('nas:browse', id, p || ''),
  nasPlay: (id, p, append) => ipcRenderer.invoke('nas:play', id, p || '', !!append),
  nasPlayFolder: (id, p, append) => ipcRenderer.invoke('nas:play-folder', id, p || '', !!append),

  // 事件
  onMpvEvent: (cb) => ipcRenderer.on('mpv-event', (_e, type, data) => cb(type, data)),
  onContextMenu: (cb) => ipcRenderer.on('mpv-event', (_e, type, data) => {
    if (type === 'context-menu') cb(data);
  }),
  onMenuAction: (cb) => ipcRenderer.on('menu-action', (_e, action) => cb(action)),
  onOverlayAction: (cb) => ipcRenderer.on('overlay-action', (_e, id, payload) => cb(id, payload)),
  onContextAction: (cb) => ipcRenderer.on('context-action', (_e, id) => cb(id))
});
