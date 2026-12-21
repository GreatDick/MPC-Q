'use strict';
/**
 * 网络存储（NAS / WebDAV）浏览窗口渲染层。
 * 模板直接写入中文原文，由 i18n.applyNow 统一翻译并记录原文，语言切换后重新渲染即可保持一致。
 */
(function () {
  const api = window.mpvq;
  if (!api) return;
  const $ = id => document.getElementById(id);
  const tr = s => (window.t ? window.t(s) : s);

  const state = {
    connections: [],
    view: 'empty', // empty | browse | form
    activeId: '',
    browse: { id: '', path: '', parent: null, entries: [], loading: false, error: '', token: 0 },
    form: null,
    deleteArmed: false,
    busyPlay: false
  };

  // ---------- 工具 ----------
  function escapeHtml(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  const escapeAttr = escapeHtml;

  function fmtSize(n) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function fmtDate(ms) {
    if (!ms || !Number.isFinite(ms)) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const p = x => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  let toastTimer = null;
  function showToast(text, duration = 2200) {
    const el = $('nas-toast');
    if (!el) return;
    el.textContent = String(text || '');
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function translateRoot(el) {
    if (el && window.i18n && window.i18n.applyNow) window.i18n.applyNow(el);
  }

  // ---------- 图标 ----------
  const SVG = {
    drive: '<svg viewBox="0 0 24 24"><path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-4l-1.5 3h-5L9 17H6a2 2 0 0 1-2-2V6Zm3 3a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm10 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" fill="currentColor"/></svg>',
    cloud: '<svg viewBox="0 0 24 24"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A5.5 5.5 0 0 1 17.2 8.4 4 4 0 0 1 18 16.3V18H7Zm6-8.5a.8.8 0 0 0-1.2-.7l-3.2 2a.8.8 0 0 0 0 1.4l3.2 2a.8.8 0 0 0 1.2-.7v-4Z" fill="currentColor"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M3.5 6.5A2.5 2.5 0 0 1 6 4h4.2c.7 0 1.3.3 1.8.8L13.4 6H18a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-10Z" fill="currentColor"/></svg>',
    video: '<svg viewBox="0 0 24 24"><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3h9A2.5 2.5 0 0 1 19 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18.5v-13ZM10 8.2v7.6l6-3.8-6-3.8Z" fill="currentColor"/></svg>',
    audio: '<svg viewBox="0 0 24 24"><path d="M9.5 18a2.5 2.5 0 1 1-1.6-2.33V6.4l10-2.1v11.2a2.5 2.5 0 1 1-1.6-2.33V7.2l-6.8 1.43V18Z" fill="currentColor"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4.2l9.6-9.6-4.2-4.2L4 15.8V20Zm14.7-13.3a1 1 0 0 0 0-1.4l-2-2a1 1 0 0 0-1.4 0l-1.6 1.6 4.2 4.2 1.6-1.6-0.8-0.8Z" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5-10-6.5Z" fill="currentColor"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" fill="currentColor"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="M12 5l7 7-1.4 1.4-4.6-4.6V19h-2V8.8L6.4 13.4 5 12l7-7Z" fill="currentColor"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M12 5a7 7 0 0 1 6.3 4H16v2h5V6h-2v1.7A9 9 0 1 0 21 12h-2a7 7 0 1 1-7-7Z" fill="currentColor"/></svg>'
  };

  function connectionById(id) {
    return state.connections.find(c => c.id === id) || null;
  }

  // ---------- 侧边栏 ----------
  async function loadConnections() {
    try { state.connections = (await api.nasList()) || []; }
    catch (e) { state.connections = []; }
  }

  function renderSidebar() {
    const list = $('nas-conn-list');
    if (!list) return;
    if (!state.connections.length) {
      list.innerHTML = '<div class="nas-conn-empty">没有保存的存储<br>点击上方「添加」保存 NAS 地址，即可浏览并播放视频、音频</div>';
      translateRoot(list);
      return;
    }
    list.innerHTML = state.connections.map(c => {
      const sub = c.protocol === 'webdav'
        ? (c.url || '')
        : `\\\\${c.host}\\${c.share}${c.basePath ? '\\' + c.basePath.replace(/\//g, '\\') : ''}`;
      const active = state.view !== 'form' && c.id === state.activeId;
      return `<div class="nas-conn ${active ? 'active' : ''}" data-conn-id="${escapeAttr(c.id)}">
        <span class="nas-conn-ico">${c.protocol === 'webdav' ? SVG.cloud : SVG.drive}</span>
        <span class="nas-conn-text">
          <div class="nas-conn-name">${escapeHtml(c.name || c.host || c.url || '')}</div>
          <div class="nas-conn-sub">${escapeHtml(c.protocol.toUpperCase())} · ${escapeHtml(sub)}</div>
        </span>
        <button class="nas-conn-edit" data-edit-id="${escapeAttr(c.id)}" title="编辑存储">${SVG.edit}</button>
      </div>`;
    }).join('');
    translateRoot(list);
  }

  // ---------- 主内容渲染 ----------
  function render() {
    renderSidebar();
    const content = $('nas-content');
    if (!content) return;
    if (state.view === 'form') renderForm(content);
    else if (state.view === 'browse') renderBrowse(content);
    else renderEmpty(content);
  }

  function renderEmpty(content) {
    content.innerHTML = `<div class="nas-state">
      <svg viewBox="0 0 24 24"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h4.2c.7 0 1.3.3 1.8.8L13.4 6H18a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-10Z" fill="currentColor"/></svg>
      <div class="nas-state-title">没有保存的存储</div>
      <div class="nas-state-text">支持 SMB（Windows 共享）与 WebDAV（含 HTTPS）。保存固定地址后，可像手机播放器一样浏览目录并直接播放视频、音频文件。</div>
      <button class="nas-btn primary" data-action="add"><span>＋</span><span>添加存储</span></button>
    </div>`;
    translateRoot(content);
  }

  function renderBrowse(content) {
    const b = state.browse;
    const conn = connectionById(state.activeId);
    if (!conn) { renderEmpty(content); return; }
    const segs = b.path ? b.path.split('/').filter(Boolean) : [];
    const crumbs = [`<button class="nas-crumb ${segs.length ? '' : 'current'}" data-crumb="">${escapeHtml(conn.name)}</button>`];
    segs.forEach((seg, i) => {
      const prefix = segs.slice(0, i + 1).join('/');
      crumbs.push('<span class="nas-crumb-sep">/</span>');
      crumbs.push(`<button class="nas-crumb ${i === segs.length - 1 ? 'current' : ''}" data-crumb="${escapeAttr(prefix)}">${escapeHtml(seg)}</button>`);
    });
    const mediaEntries = (b.entries || []).filter(e => e.type === 'video' || e.type === 'audio');
    const canPlay = !b.loading && !b.error && mediaEntries.length > 0;
    const toolbar = `<div class="nas-toolbar">
      <button class="nas-btn icon-only" data-action="up" title="返回上级目录" ${b.parent === null || b.loading ? 'disabled' : ''}>${SVG.up}</button>
      <button class="nas-btn icon-only" data-action="refresh" title="刷新" ${b.loading ? 'disabled' : ''}>${SVG.refresh}</button>
      <div class="nas-crumbs">${crumbs.join('')}</div>
      <button class="nas-btn" data-action="folder-play" title="播放此文件夹" ${canPlay ? '' : 'disabled'}>${SVG.play}<span>播放全部</span></button>
      <button class="nas-btn" data-action="folder-append" title="把此文件夹全部加入播放列表" ${canPlay ? '' : 'disabled'}>${SVG.plus}<span>全部加入列表</span></button>
    </div>`;

    let body = '';
    if (b.loading) {
      body = '<div class="nas-state"><div class="nas-spinner"></div><div class="nas-state-text">正在加载目录…</div></div>';
    } else if (b.error) {
      body = `<div class="nas-error-box"><div>${escapeHtml(b.error)}</div><button class="nas-btn" data-action="retry">重试</button></div>`;
    } else if (!b.entries.length) {
      body = '<div class="nas-state"><svg viewBox="0 0 24 24"><path d="M3.5 6.5A2.5 2.5 0 0 1 6 4h4.2c.7 0 1.3.3 1.8.8L13.4 6H18a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-10Z" fill="currentColor"/></svg>'
        + '<div class="nas-state-title">此文件夹为空</div><div class="nas-state-text">没有可显示的视频或音频文件</div></div>';
    } else {
      body = `<div class="nas-list">${b.entries.map((e, i) => {
        const isDir = e.type === 'dir';
        const ico = isDir ? SVG.folder : (e.type === 'video' ? SVG.video : SVG.audio);
        const typeText = isDir ? '文件夹' : (e.type === 'video' ? '视频' : '音频');
        const metaParts = [typeText];
        const dt = fmtDate(e.mtime);
        if (dt) metaParts.push(dt);
        const sizeText = isDir ? '' : fmtSize(e.size);
        const actions = isDir
          ? `<button class="nas-row-act" data-row-action="folder-play" title="播放此文件夹">${SVG.play}</button>
             <button class="nas-row-act" data-row-action="folder-append" title="将此文件夹加入播放列表">${SVG.plus}</button>`
          : `<button class="nas-row-act" data-row-action="file-play" title="播放文件">${SVG.play}</button>
             <button class="nas-row-act" data-row-action="file-append" title="加入播放列表">${SVG.plus}</button>`;
        return `<div class="nas-row ${e.type}" data-index="${i}">
          <span class="nas-row-ico">${ico}</span>
          <span class="nas-row-text"><div class="nas-row-name">${escapeHtml(e.name)}</div><div class="nas-row-meta">${escapeHtml(metaParts.join(' · '))}</div></span>
          <span class="nas-row-size">${escapeHtml(sizeText)}</span>
          <span class="nas-row-actions">${actions}</span>
        </div>`;
      }).join('')}</div>`;
    }
    const tip = `<div class="nas-tip">${escapeHtml(conn.protocol.toUpperCase())} · ${escapeHtml(tr('点击文件夹进入，点击媒体文件直接播放'))}</div>`;
    content.innerHTML = toolbar + body + tip;
    translateRoot(content);
  }

  // ---------- 表单 ----------
  function buildPayload(f) {
    const payload = {
      id: f.mode === 'edit' ? f.id : undefined,
      name: f.name || '',
      protocol: f.protocol,
      username: f.username || '',
      password: f.password || '',
      clearPassword: !!f.clearPassword,
      allowSelfSigned: !!f.allowSelfSigned
    };
    if (f.protocol === 'webdav') payload.url = f.url || '';
    else { payload.host = f.host || ''; payload.share = f.share || ''; payload.basePath = f.basePath || ''; }
    return payload;
  }

  function openAddForm() {
    state.view = 'form';
    state.deleteArmed = false;
    state.form = {
      mode: 'add', id: '', name: '', protocol: 'smb', url: '', host: '', share: '', basePath: '',
      username: '', password: '', clearPassword: false, allowSelfSigned: false, hasPassword: false,
      busy: '', msg: '', msgType: ''
    };
    render();
    const first = document.querySelector('#nas-content .nas-input');
    if (first) { try { first.focus(); } catch (e) { /* ignore */ } }
  }

  function openEditForm(id) {
    const c = connectionById(id);
    if (!c) return;
    state.view = 'form';
    state.deleteArmed = false;
    state.form = {
      mode: 'edit', id: c.id, name: c.name || '', protocol: c.protocol,
      url: c.url || '', host: c.host || '', share: c.share || '', basePath: c.basePath || '',
      username: c.username || '', password: '', clearPassword: false,
      allowSelfSigned: !!c.allowSelfSigned, hasPassword: !!c.hasPassword,
      busy: '', msg: '', msgType: ''
    };
    render();
  }

  function cancelForm() {
    state.form = null;
    state.deleteArmed = false;
    if (state.activeId && connectionById(state.activeId)) {
      state.view = 'browse';
      render();
      // 若之前没有加载过内容则重新拉取
      if (!state.browse.entries.length && !state.browse.loading) loadBrowse(state.activeId, state.browse.path || '');
    } else if (state.connections.length) {
      state.view = 'browse';
      selectConnection(state.connections[0].id, '');
    } else {
      state.view = 'empty';
      render();
    }
  }

  function renderForm(content) {
    const f = state.form;
    if (!f) { renderEmpty(content); return; }
    const isDav = f.protocol === 'webdav';
    const busy = f.busy;
    const protocolFields = isDav
      ? `<div class="nas-field">
          <label>服务器地址</label>
          <input class="nas-input" id="nas-f-url" data-field="url" type="text" spellcheck="false" autocomplete="off"
            placeholder="例如：https://nas.example.com:5006 或 http://192.168.1.10:5005/dav" value="${escapeAttr(f.url)}">
          <div class="nas-hint">填写 WebDAV 根地址，可包含路径（如 /dav）；地址中若带有 user:pass@ 会自动拆分保存为用户名和密码</div>
        </div>
        <label class="nas-check"><input type="checkbox" data-field="allowSelfSigned" ${f.allowSelfSigned ? 'checked' : ''}> 允许自签名 HTTPS 证书</label>`
      : `<div class="nas-row2">
          <div class="nas-field"><label>服务器</label>
            <input class="nas-input" id="nas-f-host" data-field="host" type="text" spellcheck="false" autocomplete="off"
              placeholder="服务器 IP 或主机名，例如 192.168.1.10" value="${escapeAttr(f.host)}">
          </div>
          <div class="nas-field"><label>共享名</label>
            <input class="nas-input" id="nas-f-share" data-field="share" type="text" spellcheck="false" autocomplete="off"
              placeholder="例如：video、homes" value="${escapeAttr(f.share)}">
          </div>
        </div>
        <div class="nas-field"><label>起始目录（可选）</label>
          <input class="nas-input" id="nas-f-base" data-field="basePath" type="text" spellcheck="false" autocomplete="off"
            placeholder="例如：Movies 或 电影/动画（留空为共享根目录）" value="${escapeAttr(f.basePath)}">
        </div>`;
    const msgHtml = f.msg ? `<div class="nas-form-msg ${f.msgType || 'info'}" id="nas-form-msg">${escapeHtml(f.msg)}</div>` : '';
    content.innerHTML = `<div class="nas-form-wrap"><div class="nas-form">
      <div class="nas-form-title"><span>${f.mode === 'edit' ? '编辑存储' : '新建存储'}</span><span class="nas-badge">${isDav ? 'WebDAV' : 'SMB'}</span></div>
      <div class="nas-field"><label>类型</label>
        <div class="nas-seg">
          <button data-action="set-proto" data-proto="smb" class="${!isDav ? 'active' : ''}">SMB</button>
          <button data-action="set-proto" data-proto="webdav" class="${isDav ? 'active' : ''}">WebDAV</button>
        </div>
      </div>
      ${protocolFields}
      <div class="nas-row2">
        <div class="nas-field"><label>名称（可选）</label>
          <input class="nas-input" data-field="name" type="text" autocomplete="off" placeholder="例如：家里的 NAS" value="${escapeAttr(f.name)}">
        </div>
        <div class="nas-field"><label>用户名（可选）</label>
          <input class="nas-input" data-field="username" type="text" spellcheck="false" autocomplete="off" value="${escapeAttr(f.username)}">
        </div>
      </div>
      <div class="nas-field"><label>密码（可选）</label>
        <input class="nas-input" data-field="password" type="password" autocomplete="new-password"
          placeholder="${f.hasPassword ? '留空表示不修改已保存的密码' : '留空表示不需要密码'}" value="${escapeAttr(f.password)}">
      </div>
      ${f.mode === 'edit' && f.hasPassword ? `<label class="nas-check"><input type="checkbox" data-field="clearPassword" ${f.clearPassword ? 'checked' : ''}> 清除已保存的密码</label>` : ''}
      ${msgHtml}
      <div class="nas-form-actions">
        <button class="nas-btn" data-action="test" ${busy ? 'disabled' : ''}>${busy === 'test' ? '测试中…' : '测试连接'}</button>
        <span class="spacer"></span>
        ${f.mode === 'edit' ? `<button class="nas-btn danger" data-action="delete" ${busy ? 'disabled' : ''}>${state.deleteArmed ? '确认删除？' : '删除'}</button>` : ''}
        <button class="nas-btn" data-action="cancel" ${busy ? 'disabled' : ''}>取消</button>
        <button class="nas-btn primary" data-action="save" ${busy ? 'disabled' : ''}>${busy === 'save' ? '保存中…' : '保存'}</button>
      </div>
    </div></div>`;
    translateRoot(content);
  }

  // ---------- 浏览与播放 ----------
  function loadBrowse(id, relPath) {
    const b = state.browse;
    b.id = id;
    b.path = typeof relPath === 'string' ? relPath : '';
    b.entries = [];
    b.parent = null;
    b.error = '';
    b.loading = true;
    const token = ++b.token;
    render();
    api.nasBrowse(id, b.path).then(res => {
      if (token !== b.token || state.view !== 'browse' || state.activeId !== id) return;
      b.loading = false;
      if (res && res.ok) {
        b.path = res.path || '';
        b.parent = res.parent === undefined ? null : res.parent;
        b.entries = Array.isArray(res.entries) ? res.entries : [];
        b.error = '';
      } else {
        b.error = (res && res.error) || '加载失败';
        b.entries = [];
        b.parent = null;
      }
      render();
    }).catch(err => {
      if (token !== b.token || state.view !== 'browse' || state.activeId !== id) return;
      b.loading = false;
      b.error = (err && err.message) ? err.message : String(err);
      render();
    });
  }

  function selectConnection(id, relPath) {
    if (!connectionById(id)) {
      state.view = state.connections.length ? 'browse' : 'empty';
      render();
      return;
    }
    state.activeId = id;
    state.view = 'browse';
    loadBrowse(id, relPath || '');
  }

  async function playEntry(entry, append) {
    if (!entry || state.busyPlay) return;
    state.busyPlay = true;
    try {
      const r = await api.nasPlay(state.activeId, entry.path, append);
      if (r && r.ok) {
        if (append) showToast(tr('已加入播放列表') + '：' + entry.name);
        else api.nasClose();
      } else {
        showToast((r && r.error) || tr('播放失败'), 3200);
      }
    } catch (e) {
      showToast(tr('播放失败') + '：' + (e && e.message ? e.message : e), 3200);
    } finally {
      state.busyPlay = false;
    }
  }

  async function playFolder(append) {
    if (state.busyPlay) return;
    state.busyPlay = true;
    try {
      const r = await api.nasPlayFolder(state.activeId, state.browse.path || '', append);
      if (r && r.ok) {
        if (append) showToast(tr('已添加') + ' ' + r.count + ' ' + tr('项到播放列表'));
        else api.nasClose();
      } else {
        showToast((r && r.error) || tr('播放失败'), 3200);
      }
    } catch (e) {
      showToast(tr('播放失败') + '：' + (e && e.message ? e.message : e), 3200);
    } finally {
      state.busyPlay = false;
    }
  }

  // ---------- 表单动作 ----------
  async function doTest() {
    const f = state.form;
    if (!f || f.busy) return;
    f.busy = 'test';
    f.msg = '';
    f.msgType = '';
    render();
    let r;
    try { r = await api.nasTest(buildPayload(f)); }
    catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (state.view !== 'form' || state.form !== f) return;
    f.busy = '';
    if (r && r.ok) { f.msg = tr('连接成功，根目录发现') + ' ' + r.count + ' ' + tr('个项目'); f.msgType = 'ok'; }
    else { f.msg = tr((r && r.error) || '连接失败'); f.msgType = 'err'; }
    render();
  }

  async function doSave() {
    const f = state.form;
    if (!f || f.busy) return;
    f.busy = 'save';
    f.msg = '';
    f.msgType = '';
    render();
    let r;
    try { r = await api.nasSave(buildPayload(f)); }
    catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (state.view !== 'form' || state.form !== f) return;
    f.busy = '';
    if (r && r.ok) {
      await loadConnections();
      state.form = null;
      state.deleteArmed = false;
      showToast(tr('已保存存储'));
      selectConnection(r.connection.id, '');
    } else {
      f.msg = tr((r && r.error) || '保存失败');
      f.msgType = 'err';
      render();
    }
  }

  async function doDelete() {
    const f = state.form;
    if (!f || f.mode !== 'edit' || f.busy) return;
    if (!state.deleteArmed) {
      state.deleteArmed = true;
      render();
      return;
    }
    f.busy = 'delete';
    render();
    let r;
    try { r = await api.nasDelete(f.id); }
    catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (state.view !== 'form' || state.form !== f) return;
    f.busy = '';
    if (r && r.ok) {
      await loadConnections();
      state.form = null;
      state.deleteArmed = false;
      showToast(tr('已删除存储'));
      if (state.activeId === f.id) state.activeId = '';
      if (state.connections.length) {
        const next = connectionById(state.activeId) ? state.activeId : state.connections[0].id;
        selectConnection(next, '');
      } else {
        state.view = 'empty';
        render();
      }
    } else {
      f.msg = tr((r && r.error) || '保存失败');
      f.msgType = 'err';
      render();
    }
  }

  // ---------- 事件 ----------
  $('nas-close').addEventListener('click', () => api.nasClose());
  $('nas-add-btn').addEventListener('click', openAddForm);

  $('nas-conn-list').addEventListener('click', e => {
    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) {
      e.stopPropagation();
      openEditForm(editBtn.getAttribute('data-edit-id'));
      return;
    }
    const row = e.target.closest('[data-conn-id]');
    if (!row) return;
    const id = row.getAttribute('data-conn-id');
    if (id) selectConnection(id, '');
  });

  $('nas-content').addEventListener('click', e => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.getAttribute('data-action');
      if (action === 'add') { openAddForm(); return; }
      if (action === 'up') {
        if (state.browse.parent !== null && !state.browse.loading) loadBrowse(state.activeId, state.browse.parent);
        return;
      }
      if (action === 'refresh' || action === 'retry') {
        if (!state.browse.loading) loadBrowse(state.activeId, state.browse.path);
        return;
      }
      if (action === 'folder-play') { playFolder(false); return; }
      if (action === 'folder-append') { playFolder(true); return; }
      if (action === 'set-proto') {
        const p = actionEl.getAttribute('data-proto') === 'webdav' ? 'webdav' : 'smb';
        if (state.form && state.form.protocol !== p) {
          state.form.protocol = p;
          state.form.msg = '';
          state.form.msgType = '';
          render();
        }
        return;
      }
      if (action === 'test') { doTest(); return; }
      if (action === 'save') { doSave(); return; }
      if (action === 'cancel') { cancelForm(); return; }
      if (action === 'delete') { doDelete(); return; }
      return;
    }
    const crumb = e.target.closest('[data-crumb]');
    if (crumb) {
      const prefix = crumb.getAttribute('data-crumb') || '';
      if (!state.browse.loading) loadBrowse(state.activeId, prefix);
      return;
    }
    const rowActionEl = e.target.closest('[data-row-action]');
    if (rowActionEl) {
      const row = rowActionEl.closest('.nas-row');
      const idx = row ? Number(row.getAttribute('data-index')) : -1;
      const entry = state.browse.entries[idx];
      if (!entry) return;
      const ra = rowActionEl.getAttribute('data-row-action');
      if (ra === 'folder-play' || ra === 'folder-append') {
        e.stopPropagation();
        const id = state.activeId;
        const childPath = entry.path;
        if (state.busyPlay) return;
        state.busyPlay = true;
        api.nasPlayFolder(id, childPath, ra === 'folder-append').then(r => {
          state.busyPlay = false;
          if (r && r.ok) {
            if (ra === 'folder-append') showToast(tr('已添加') + ' ' + r.count + ' ' + tr('项到播放列表'));
            else api.nasClose();
          } else showToast((r && r.error) || tr('播放失败'), 3200);
        }).catch(err => { state.busyPlay = false; showToast(tr('播放失败') + '：' + (err && err.message ? err.message : err), 3200); });
        return;
      }
      if (ra === 'file-play') { playEntry(entry, false); return; }
      if (ra === 'file-append') { playEntry(entry, true); return; }
      return;
    }
    const row = e.target.closest('.nas-row');
    if (row) {
      const idx = Number(row.getAttribute('data-index'));
      const entry = state.browse.entries[idx];
      if (!entry) return;
      if (entry.type === 'dir') loadBrowse(state.activeId, entry.path);
      else playEntry(entry, false);
    }
  });

  $('nas-content').addEventListener('input', e => {
    const el = e.target;
    if (!el || !state.form) return;
    const field = el.getAttribute && el.getAttribute('data-field');
    if (!field) return;
    if (el.type === 'checkbox') state.form[field] = !!el.checked;
    else state.form[field] = el.value;
    const msg = $('nas-form-msg');
    if (msg && state.form.msg) { state.form.msg = ''; state.form.msgType = ''; msg.remove(); }
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (state.view === 'form') {
      e.preventDefault();
      cancelForm();
    } else {
      api.nasClose();
    }
  });

  // ---------- 启动 ----------
  window.__mpvqNas = {
    state, loadConnections, render, selectConnection, openAddForm, openEditForm, playEntry, playFolder
  };

  (async () => {
    try {
      const s = await api.getSettings();
      window.i18n.setLanguage((s && s.general && s.general.language) || 'zh-CN', false);
    } catch (e) { /* 默认中文 */ }
    api.onLanguageChanged(lang => {
      try { window.i18n.setLanguage(lang, false); } catch (e) { /* ignore */ }
      render();
    });
    await loadConnections();
    if (state.connections.length) {
      let session = { id: '', path: '' };
      try { session = (await api.nasSession()) || session; } catch (e) { /* ignore */ }
      const hit = session && session.id && connectionById(session.id) ? session : null;
      const target = hit || state.connections[0];
      selectConnection(target.id, hit ? (session.path || '') : '');
    } else {
      state.view = 'empty';
      render();
    }
  })();
})();