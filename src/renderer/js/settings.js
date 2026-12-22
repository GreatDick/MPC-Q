'use strict';
/** 设置面板渲染与配置读写。 */
const SECTIONS = {
  general: {
    title: '常规',
    desc: '应用的启动行为与基础选项。所有 mpv 原生配置在「插件与配置」中单独管理。',
    groups: [
      {
        title: '启动',
        rows: [
          { key: 'general.language', label: '界面语言', type: 'select', options: [['zh-CN', '简体中文'], ['en-US', 'English']] },
          { key: 'general.rememberWindow', label: '记住窗口位置与大小', type: 'toggle', desc: '下次启动时恢复上次的窗口布局' },
          { key: 'general.autoFullscreen', label: '启动时全屏', type: 'toggle' },
          { key: 'general.singleInstance', label: '单实例运行', type: 'toggle', desc: '从文件管理器打开文件时复用已有窗口（重启后生效）' },
          { key: 'general.autoCheckUpdate', label: '自动检查更新', type: 'toggle', desc: '启动时自动检查是否有新版本' }
        ]
      }
    ]
  },
  playback: {
    title: '播放',
    desc: '控制播放行为、音量与进度记忆。',
    groups: [
      {
        title: '播放行为',
        rows: [
          { key: 'playback.autoplayNext', label: '自动播放下一项', type: 'toggle', desc: '开启后播完自动接下一项；单文件打开时自动按同目录自然排序播放下一集。关闭后播完停在当前文件' },
          { key: 'playback.loopMode', label: '循环模式', type: 'select', options: [['off', '不循环'], ['all', '列表循环'], ['one', '单文件循环']], desc: '与右键菜单中的循环模式同步' },
          { key: 'playback.keepOpen', label: '播放结束后保持画面', type: 'toggle', desc: '对应 mpv 的 keep-open' },
          { key: 'playback.rememberPos', label: '记忆播放进度', type: 'toggle', desc: '下次打开同一文件自动从上次位置继续播放' }
        ]
      },
      {
        title: '音量与速度',
        rows: [
          { key: 'playback.defaultVolume', label: '默认音量', type: 'range', min: 0, max: 150, step: 1 },
          { key: 'playback.maxVolume', label: '最大音量', type: 'range', min: 100, max: 300, step: 5 },
          { key: 'playback.speed', label: '默认播放速度', type: 'range', min: 0.25, max: 4, step: 0.25, decimals: 2 }
        ]
      }
    ]
  },
  video: {
    title: '画面',
    desc: '画面渲染与解码选项，直接对应 mpv 原生属性。',
    groups: [
      {
        title: '解码',
        rows: [
          { key: 'video.hwdec', label: '硬件解码', type: 'select', desc: '此处为设置值；实际生效值见「扩展」页的当前渲染状态。无可用硬件解码器时即使选自动，实际也会是 no（软件解码）。启用 AMD 插帧时若不是「关闭」，会自动使用 D3D11VA 硬解', options: [['no', '关闭'], ['auto', '自动'], ['auto-safe', '自动（安全）'], ['auto-copy', '自动（拷贝回内存）'], ['d3d11va', 'D3D11VA'], ['d3d11va-copy', 'D3D11VA（拷贝）'], ['dxva2', 'DXVA2'], ['nvdec', 'NVDEC'], ['nvdec-copy', 'NVDEC（拷贝）'], ['cuda', 'CUDA']] },
          { key: 'video.vo', label: '视频输出', type: 'select', options: [['gpu-next', 'gpu-next（推荐）'], ['gpu', 'gpu'], ['direct3d', 'direct3d']], desc: '修改后保存即自动重启播放内核生效；更多后端与 GPU 选项见「扩展」页' },
          { key: 'video.keepaspect', label: '保持宽高比', type: 'toggle' }
        ]
      },
      {
        title: '图像',
        rows: [
          { key: 'video.deinterlace', label: '开启反交错', type: 'toggle' },
          { key: 'video.screenshotFormat', label: '截图格式', type: 'select', options: [['png', 'PNG'], ['jpg', 'JPEG'], ['webp', 'WebP']] }
        ]
      },
      {
        title: 'AMD 显卡插帧（AFMF）',
        rows: [
          { key: 'video.amdFrc.enabled', label: '启用 AMD 插帧（AFMF）', type: 'toggle', desc: '通过 mpv 内置 amf_frc 滤镜调用 AMD Fluid Motion Frames 生成中间帧（需要 x64 Windows、支持 AFMF 的 AMD 显卡与已安装的 AMD 驱动/Radeon Software）。启用后会自动使用 D3D11 渲染和 D3D11VA 硬解（若「硬件解码」选「关闭」则用 format=d3d11 上传帧），并在混合显卡机器上指定 AMD 适配器。它不等同于旧版 DirectShow 的 Bluesky 插帧；初始化失败会自动回退为普通播放并提示，不会黑屏。保存后会自动重启播放内核生效，状态见页面底部' },
          { key: 'video.amdFrc.profile', label: '插帧质量档位', type: 'select', desc: 'auto 由驱动按分辨率自动选择；low 适合极低分辨率或性能较弱的核显，high 适合 1440p 及以下，super 适合 1440p 以上（更吃 GPU）', options: [['auto', '自动'], ['low', '低（省性能）'], ['high', '高（≤1440p）'], ['super', '超高（≥1440p）']] },
          { key: 'video.amdFrc.mvSearch', label: '运动搜索模式', type: 'select', desc: 'native 使用驱动默认精度；performance 降低运动搜索精度以减轻 GPU 负担（核显或高分辨率卡顿时选）', options: [['native', '原生（质量优先）'], ['performance', '性能优先']] },
          { key: 'video.amdFrc.fallback', label: '低置信度时帧混合', type: 'toggle', desc: '运动估计置信度不足时，用相邻帧混合代替重复上一帧，减轻快速运动场景的卡顿感' },
          { key: 'video.amdFrc.indicator', label: '显示 AFMF 指示器', type: 'toggle', desc: '在视频左上角显示闪烁方块，用于直观确认 amf_frc 真的在插帧；确认生效后可关闭' }
        ]
      }
    ]
  },
  audio: {
    title: '音频',
    desc: '音频输出与响度处理。',
    groups: [
      {
        title: '输出',
        rows: [
          { key: 'audio.audioDevice', label: '音频设备', type: 'text', desc: 'auto 表示使用系统默认设备；也可填 mpv 设备名' },
          { key: 'audio.channels', label: '声道数', type: 'select', options: [['auto', '自动'], ['2', '立体声'], ['6', '5.1'], ['8', '7.1']] },
          { key: 'audio.volumeNormalize', label: '响度归一化', type: 'toggle', desc: '对音量较小的片源自动增益' }
        ]
      }
    ]
  },
  subtitle: {
    title: '字幕',
    desc: '字幕自动加载规则与默认样式，可通过 mpv.conf 进一步定制。',
    groups: [
      {
        title: '加载',
        rows: [
          { key: 'subtitle.autoLoad', label: '自动加载外置字幕', type: 'toggle' },
          { key: 'subtitle.preferredLangs', label: '优先语言', type: 'text', desc: '例如 zh,en,chi,eng' },
          { key: 'subtitle.encoding', label: '字幕编码', type: 'select', options: [['UTF-8', 'UTF-8'], ['GB18030', 'GB18030'], ['BIG5', 'BIG5'], ['auto', '自动探测']] }
        ]
      },
      {
        title: '样式',
        rows: [
          { key: 'subtitle.fontSize', label: '字幕字号', type: 'range', min: 12, max: 96, step: 1 },
          { key: 'subtitle.color', label: '字幕颜色', type: 'color' },
          { key: 'subtitle.borderColor', label: '描边颜色', type: 'color' }
        ]
      }
    ]
  },
  external: {
    title: '扩展',
    desc: '外部滤镜、解码器与渲染器（mpv 原生能力）。注意：mpv 的解码器和渲染器是内核内置驱动/解码器名称，不是可单独选择的 .dll/.exe 路径，也不能加载 madVR、LAV 这类外部 DirectShow 组件；如需其它解码器或渲染器，请在下方选择自带它们的外置 mpv.exe 内核。滤镜与解码器保存后立即生效；渲染器与外置内核保存后会自动重启播放内核生效，不可用时自动回退。',
    groups: [
      {
        title: '外部播放内核（可选）',
        rows: [
          { key: 'external.corePath', label: '外置 mpv.exe 路径', type: 'path', filters: [{ name: 'mpv 可执行文件', extensions: ['exe'] }], placeholder: '留空使用随包内置 mpv', desc: '可选择现成的 mpv.exe 作为播放内核；保存前会运行 --version 校验，生效后热重启内核并保留当前文件与进度；外置内核启动失败会自动临时回退内置内核' }
        ]
      },
      {
        title: '外部滤镜',
        rows: [
          { key: 'external.videoFilters', label: '视频滤镜链', type: 'textarea', placeholder: '例如 lavfi=[hqdn3d=1.5:1.5:6:6] 或 @deband:lavfi=[gradfun=1.2]', desc: 'mpv vf 语法，多个滤镜用逗号分隔；留空关闭外部视频滤镜。不要在这里手写 amf_frc（请用「画面 → AMD 显卡插帧」开关，播放器会自动处理 D3D11 帧与失败回退）' },
          { key: 'external.audioFilters', label: '音频滤镜链', type: 'textarea', placeholder: '例如 lavfi=[equalizer=f=100:t=h:width=200:g=-6]', desc: 'mpv af 语法；与「响度归一化」自动组合，保存后立即生效' }
        ]
      },
      {
        title: '解码器优先级（mpv 内置）',
        rows: [
          { key: 'external.videoDecoder', label: '视频解码器优先级', type: 'text', placeholder: '例如 h264,hevc,av1（留空自动）', desc: '对应 mpv 的 --vd，填写 mpv 内置解码器名称（逗号分隔），不是 DLL/EXE 路径；如需外置解码器请选择自带它的 mpv 内核' },
          { key: 'external.audioDecoder', label: '音频解码器优先级', type: 'text', placeholder: '例如 aac,opus,flac（留空自动）', desc: '对应 mpv 的 --ad，填写 mpv 内置解码器名称（逗号分隔），不是 DLL/EXE 路径；对之后打开的文件生效' }
        ]
      },
      {
        title: '渲染器驱动（mpv 内置，保存后自动应用）',
        rows: [
          { key: 'external.vo', label: '视频输出驱动', type: 'select', options: [['', '跟随「画面」页设置'], ['gpu-next', 'gpu-next（libplacebo，推荐）'], ['gpu', 'gpu（着色器渲染）'], ['direct3d', 'direct3d（Direct3D）']], desc: '对应 mpv 的 --vo，由 mpv 内核内置实现，不能选择 madVR 等外部渲染器文件路径' },
          { key: 'external.gpuApi', label: 'GPU 接口', type: 'select', options: [['auto', '自动'], ['d3d11', 'Direct3D 11'], ['vulkan', 'Vulkan'], ['opengl', 'OpenGL']], desc: '对应 mpv 的 --gpu-api；切换接口会自动匹配可用的 GPU 上下文；若所选后端在当前显卡不可用请改回自动' },
          { key: 'external.gpuContext', label: 'GPU 上下文', type: 'select', options: [['auto', '自动'], ['d3d11', 'Direct3D 11'], ['winvk', 'Win32 Vulkan'], ['win', 'Win32 WGL'], ['displayvk', 'Vulkan Display']], desc: '对应 mpv 的 --gpu-context：Direct3D 11 配 d3d11，Vulkan 配 winvk，OpenGL 配 win' }
        ]
      }
    ]
  },
  interface: {
    title: '界面',
    desc: '播放器外观与交互方式。',
    groups: [
      {
        title: '外观',
        rows: [
          { key: 'interface.accent', label: '主题强调色', type: 'color' },
          { key: 'interface.showOsc', label: '窗口模式显示 mpv 原生 OSC', type: 'toggle', desc: '关闭时使用播放器自带控制栏；全屏时始终启用原生 OSC' },
          { key: 'interface.alwaysOnTop', label: '窗口置顶', type: 'toggle', desc: '总是显示在其他窗口之上' },
          { key: 'interface.cursorAutoHide', label: '播放时自动隐藏鼠标', type: 'toggle' },
          { key: 'interface.showStatusBar', label: '显示底部状态栏', type: 'toggle' }
        ]
      }
    ]
  },
  network: {
    title: '网络',
    desc: 'HLS（.m3u8）、HTTP(S) 视频、RTSP/RTMP 等直播流的请求、缓存与传输设置。修改后重新打开网络地址生效。',
    groups: [
      {
        title: '请求',
        rows: [
          { key: 'network.userAgent', label: 'User-Agent', type: 'text', desc: '留空使用 mpv 默认值' },
          { key: 'network.referer', label: 'Referer', type: 'text', desc: '部分站点需要来源页地址' },
          { key: 'network.headers', label: '自定义请求头', type: 'textarea', desc: '每行一个 Name: value' }
        ]
      },
      {
        title: '缓存与超时',
        rows: [
          { key: 'network.cache', label: '网络缓存', type: 'select', options: [['auto', '自动'], ['yes', '开启'], ['no', '关闭']] },
          { key: 'network.cacheSecs', label: '缓存时长（秒）', type: 'range', min: 5, max: 300, step: 5 },
          { key: 'network.timeout', label: '连接超时（秒）', type: 'range', min: 5, max: 180, step: 5 },
          { key: 'network.rtspTransport', label: 'RTSP 传输方式', type: 'select', options: [['lavf', '自动'], ['tcp', 'TCP（交错）'], ['udp', 'UDP'], ['http', 'HTTP 隧道'], ['udp_multicast', 'UDP 组播']], desc: '摄像头连不上或花屏时可切换 TCP/UDP；重新打开地址后生效' },
          { key: 'network.tlsVerify', label: '校验 TLS 证书', type: 'toggle', desc: '关闭后可使用自签名证书的流地址' }
        ]
      }
    ]
  }
};

// 「插件与配置」「关于」不在 SECTIONS 的通用行渲染里，但同样是合法页面。
const EXTRA_SECTIONS = ['advanced', 'about'];
function isValidSection(name) { return !!name && (Object.prototype.hasOwnProperty.call(SECTIONS, name) || EXTRA_SECTIONS.includes(name)); }

class SettingsPanel {
  constructor(api, player) {
    this.api = api;
    this.player = player;
    this.settings = null;
    this.current = 'general';
    // 高级页的未保存草稿：切到其它页或触发部分重渲染时也不丢编辑内容，点保存时统一落盘。
    this.advDraft = null;
    this.overlay = document.getElementById('settings-overlay');
    this.body = document.getElementById('settings-body');
    this.bind();
  }

  bind() {
    document.getElementById('btn-settings').addEventListener('click', () => this.open());
    document.getElementById('btn-settings-close').addEventListener('click', () => this.close());
    // 独立设置窗口里点击内容区空白处不能关闭窗口，否则用户会以为"选项点不中"。
    document.getElementById('btn-settings-save').addEventListener('click', () => this.save());
    document.getElementById('btn-reset').addEventListener('click', async () => {
      if (!confirm('确定恢复所有设置为默认值？')) return;
      this.settings = await this.api.resetSettings();
      this.advDraft = null;
      this.applyAccent();
      // 恢复默认会把界面语言重置为简体中文，需要立刻同步主窗口与本窗口。
      if (this.api.previewLanguage) this.api.previewLanguage((this.settings.general && this.settings.general.language) || 'zh-CN');
      this.syncNav();
      this.renderSection(this.current);
      this.player.showToast('已恢复默认设置');
    });
    document.querySelectorAll('#settings-nav .nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        // 离开高级页前先把当前 DOM 里的编辑内容存进草稿。
        if (this.current === 'advanced') this.captureAdvancedDraft();
        this.current = btn.dataset.section;
        this.syncNav();
        this.renderSection(this.current);
      });
    });
  }

  syncNav() {
    document.querySelectorAll('#settings-nav .nav-item').forEach(b => b.classList.toggle('active', b.dataset.section === this.current));
  }

  async open(section) {
    this.settings = await this.api.getSettings();
    // 记录打开窗口时的快照：保存时只提交用户在本窗口实际改动的字段，
    // 避免用旧快照覆盖主窗口期间发生的变更（最近播放、循环模式、渲染器等）。
    this.baseSettings = JSON.parse(JSON.stringify(this.settings));
    this.advDraft = null;
    if (isValidSection(section)) this.current = section;
    this.overlay.classList.remove('hidden');
    // 独立设置窗口无需隐藏视频；只有主窗口内嵌模式才需要避让原生窗口。
    if (!window.__mpvqOverlay && !window.__mpvqSettingsHost) this.api.videoVisibility(false);
    this.applyAccent();
    this.syncNav();
    this.renderSection(this.current);
  }

  close() {
    this.overlay.classList.add('hidden');
    if (!window.__mpvqOverlay && !window.__mpvqSettingsHost) {
      this.api.videoVisibility(!!(this.player && this.player.state && this.player.state['media-title']));
    }
  }

  get(obj, key) {
    return key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj);
  }

  set(obj, key, value) {
    const parts = key.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  renderSection(name) {
    // 每次切换/重渲染递增序号；异步页面（插件与配置、关于）加载完成时若序号已变化，
    // 说明用户已切到别的页面，必须丢弃旧结果，不能用它覆盖当前页面的 DOM。
    const seq = (this._renderSeq = (this._renderSeq || 0) + 1);
    if (name === 'advanced') return this.renderAdvanced(seq);
    if (name === 'about') return this.renderAbout(seq);
    const sec = SECTIONS[name];
    if (!sec) return;
    document.getElementById('settings-title').textContent = sec.title;
    let html = `<p class="section-desc">${sec.desc}</p>`;
    if (name === 'external') {
      html += `<div class="setting-group" id="renderer-status-group">
        <div class="group-title">当前渲染状态</div>
        <div id="renderer-status" class="renderer-status">正在读取…</div>
        <div class="renderer-status-actions"><button type="button" class="mini-btn" id="btn-reapply-renderer">重新应用渲染器</button></div>
      </div>`;
    }
    for (const group of sec.groups) {
      html += `<div class="setting-group"><div class="group-title">${group.title}</div>`;
      for (const row of group.rows) {
        html += this.renderRow(row);
      }
      html += '</div>';
    }
    if (name === 'video') {
      html += `<div class="setting-group" id="amd-frc-status-group">
        <div class="group-title">AMD 插帧（AFMF）状态</div>
        <div id="amd-frc-status" class="renderer-status">正在读取…</div>
        <div class="renderer-status-actions"><button type="button" class="mini-btn" id="btn-refresh-amd-frc">刷新 AMD 插帧状态</button></div>
      </div>`;
    }
    this.body.innerHTML = html;
    this.bindRows(sec.groups);
    if (name === 'video') {
      this.renderAmdFrcStatus();
      const amdBtn = this.body.querySelector('#btn-refresh-amd-frc');
      if (amdBtn) amdBtn.addEventListener('click', () => this.renderAmdFrcStatus());
    }
    if (name === 'external') {
      this.renderRendererStatus();
      const btn = this.body.querySelector('#btn-reapply-renderer');
      if (btn) {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await this.api.restartMpv();
            this.player.showToast('正在重新应用渲染器设置…');
            for (let i = 0; i < 20; i++) {
              await new Promise(r => setTimeout(r, 350));
              const st = await this.api.renderStatus();
              if (st && st.ready) break;
            }
          } catch (e) { /* 忽略 */ }
          btn.disabled = false;
          this.renderRendererStatus();
        });
      }
    }
  }

  /** 读取 mpv 当前实际生效的渲染器与硬解状态（而非仅显示配置值）。 */
  async renderRendererStatus() {
    const host = this.body.querySelector('#renderer-status');
    if (!host) return;
    try {
      const st = await this.api.renderStatus();
      const props = await this.api.getProps(['current-vo', 'gpu-api', 'hwdec-current', 'hwdec']);
      const activeVo = (props && props['current-vo']) || (st.active && st.active.vo) || '未知';
      const activeApi = (props && props['gpu-api']) || (st.active && st.active.gpuApi) || 'auto';
      const activeHw = (props && props['hwdec-current']) || (props && props.hwdec) || '未知';
      const configured = st && st.configured ? st.configured : {};
      const configuredText = `${configured.vo || 'gpu-next'} / ${configured.gpuApi || 'auto'}`;
      const activeText = `${activeVo} / ${activeApi || 'auto'}`;
      const modeText = st && st.fallback
        ? `已自动回退为兼容模式（原配置：${configuredText}；当前：${activeText}）`
        : `按配置运行（${activeText}）`;
      const hwSet = (this.settings && this.settings.video && this.settings.video.hwdec) || 'auto';
      const hwText = `实际：${activeHw}（设置：${hwSet}）`;
      let warn = '';
      if (String(activeHw).toLowerCase() === 'no') {
        warn = '<div class="renderer-warning">当前实际在软件解码（CPU）。若已把「硬件解码」设为自动仍显示 no，通常是当前显卡/驱动不支持该视频格式，或设备处于无独立 GPU 的远程桌面/虚拟机环境；若系统只提供 Microsoft Basic Render Driver（WARP 软件适配器），即使选择 gpu-next/gpu，画面也仍由 CPU 软件渲染。</div>';
      }
      const core = st && st.core ? st.core : null;
      const coreText = core
        ? (core.custom
          ? `外置：${core.path}`
          : (core.fallback ? `内置（配置的外置内核启动失败，已临时回退）` : `内置：${core.path || '随包 mpv'}`))
        : '内置';
      host.innerHTML = `
        <div class="renderer-status-row"><span class="renderer-status-label">内核状态</span><span class="renderer-status-value">${st && st.ready ? '已就绪' : '重启中/未就绪'}</span></div>
        <div class="renderer-status-row"><span class="renderer-status-label">播放内核</span><span class="renderer-status-value">${escHtml(coreText)}</span></div>
        <div class="renderer-status-row"><span class="renderer-status-label">渲染模式</span><span class="renderer-status-value">${escHtml(modeText)}</span></div>
        <div class="renderer-status-row"><span class="renderer-status-label">硬件解码</span><span class="renderer-status-value">${escHtml(hwText)}</span></div>
        ${(() => {
          const a = (st && st.amdFrc) || {};
          const t = !a.enabled ? '未启用'
            : (a.state === 'active' ? `已生效（${a.filter || 'amf_frc'}${a.upload ? '，format=d3d11 上传' : '，D3D11VA 直通'}）`
              : (a.state === 'failed' ? `初始化失败，已回退普通播放：${a.error || '未知错误'}`
                : (a.state === 'pending' ? '已启用，等待视频加载' : '启用中…')));
          const r = !a.driverReady && a.enabled ? `（${a.reason || '未检测到可用的 AMD 显卡驱动'}）` : '';
          return `<div class="renderer-status-row"><span class="renderer-status-label">AMD 插帧</span><span class="renderer-status-value">${escHtml(t + r)}</span></div>`;
        })()}
        ${warn}`;
    } catch (e) {
      host.textContent = '无法读取当前渲染状态';
    }
  }

  /** 读取 AMD AFMF（amf_frc）硬件/驱动/运行状态，把“设置了没用”的原因直接展示出来。 */
  async renderAmdFrcStatus() {
    const host = this.body.querySelector('#amd-frc-status');
    if (!host) return;
    try {
      const st = await this.api.renderStatus();
      const a = (st && st.amdFrc) || {};
      const adapted = Array.isArray(a.adapters) ? a.adapters : [];
      let driverText;
      let warn = '';
      if (a.supported) {
        driverText = `已就绪：${a.adapter || adapted.join('、') || 'AMD 显卡'}`;
        const nm = String(a.adapter || adapted.join(' '));
        if (/\bRX\s*(?:4\d\d|5\d{2,3})\b/i.test(nm) || /\b(?:Radeon\s+R[579]|Radeon\s+VII|Vega|HD\s+\d{3,4})\b/i.test(nm) && !/\bRX\s*(?:6|7|8|9)\d{3}\b/i.test(nm)) {
          warn = `<div class="renderer-warning">检测到较老的 AMD 显卡「${escHtml(nm)}」：AMD AFMF 通常要求 Radeon RX 6000（RDNA2）及以上或较新的 Radeon 核显。此类显卡可能无法初始化 amf_frc，若失败请查看「当前状态」里的真实错误。</div>`;
        }
      } else {
        const shown = (a.detectedDisplayAdapters && a.detectedDisplayAdapters.length)
          ? Array.from(new Set(a.detectedDisplayAdapters)).join('、') : '未知显示适配器';
        driverText = `不可用：${a.reason || '未检测到 AMD 显卡驱动'}`;
        warn = `<div class="renderer-warning">未检测到可用的 AMD 显卡：mpv 的 D3D11 当前只能看到「${escHtml(shown)}」。AMD 插帧（AFMF）需要 Windows 10/11、支持 AFMF 的较新 AMD 显卡（如 Radeon RX 6000/7000/9000 系列）以及完整安装的 AMD 驱动（Radeon Software / Adrenalin）。Windows Server、虚拟机、远程桌面或只有 Microsoft Basic Render Driver 时无法使用；GCN 等老 AMD 显卡也不支持 AFMF。</div>`;
      }
      let stateText = '未启用';
      if (a.enabled) {
        if (a.state === 'active') {
          stateText = `已生效：${a.filter || 'amf_frc'}${a.upload ? '（format=d3d11 上传帧）' : '（D3D11VA 直通）'}`;
        } else if (a.state === 'pending') {
          stateText = '已启用，等待视频加载…（打开视频后会自动追加 amf_frc 滤镜）';
        } else if (a.state === 'failed') {
          stateText = `初始化失败，已自动回退为普通播放：${a.error || '未知错误'}`;
        } else {
          stateText = '启用中…';
        }
      }
      const filterText = a.filterAvailable
        ? '当前 mpv 内核包含 amf_frc 滤镜'
        : '当前 mpv 内核不含 amf_frc（需要随包 x64 内核或 mpv 0.42+）';
      const fpsText = a.state === 'active'
        ? `<div class="renderer-status-row"><span class="renderer-status-label">滤镜后帧率</span><span class="renderer-status-value">${a.vfFps != null ? `${Number(a.vfFps).toFixed(1)} fps（高于源帧率即插帧生效）` : '等待视频帧率数据…'}</span></div>`
        : '';
      host.innerHTML = `
        <div class="renderer-status-row"><span class="renderer-status-label">AMD 显卡 / 驱动</span><span class="renderer-status-value">${escHtml(driverText)}</span></div>
        <div class="renderer-status-row"><span class="renderer-status-label">插帧滤镜</span><span class="renderer-status-value">${escHtml(filterText)}</span></div>
        <div class="renderer-status-row"><span class="renderer-status-label">当前状态</span><span class="renderer-status-value">${escHtml(stateText)}</span></div>
        ${fpsText}${warn}
        <div class="renderer-warning">生效方式：确认「AMD 显卡 / 驱动」为已就绪 → 开启「启用 AMD 插帧（AFMF）」并保存（会自动重启播放内核）→ 打开视频。生效后「滤镜后帧率」会明显高于源帧率，也可开启「显示 AFMF 指示器」看左上角闪烁方块。此功能通过 mpv 的 amf_frc 滤镜调用 AMD AFMF，不是旧版 DirectShow Bluesky 插帧；如果初始化失败，「当前状态」会显示 mpv 返回的真实错误（例如缺少 AMF 运行时、显卡/驱动不支持或 D3D11 初始化失败）。</div>`;
    } catch (e) {
      host.textContent = '无法读取 AMD 插帧状态';
    }
  }

  renderRow(row) {
    const value = this.get(this.settings, row.key);
    let control = '';
    switch (row.type) {
      case 'toggle':
        control = `<label class="switch"><input type="checkbox" data-key="${row.key}" ${value ? 'checked' : ''}><span class="slider"></span></label>`;
        break;
      case 'select': {
        // 自绘下拉：Electron 的原生 <select> 在无边框窗口里弹层不稳定，
        // 用户反馈"选项点不中"。自绘下拉完全走 DOM 事件，可可靠点选。
        const currentLabel = (row.options.find(([v]) => String(v) === String(value)) || ['', value])[1];
        control = `<div class="dd" data-key="${row.key}">
          <button type="button" class="dd-value" data-value="${escAttr(String(value))}">${escHtml(currentLabel)}<span class="dd-arrow">▾</span></button>
          <div class="dd-list hidden">${row.options.map(([v, label]) =>
            `<button type="button" data-value="${escAttr(String(v))}" class="${String(value) === String(v) ? 'selected' : ''}">${escHtml(label)}</button>`).join('')}</div>
        </div>`;
        break;
      }
      case 'range':
        control = `<input type="range" data-key="${row.key}" min="${row.min}" max="${row.max}" step="${row.step}" value="${value}"><span class="range-value" data-for="${row.key}">${Number(value).toFixed(row.decimals || 0)}</span>`;
        break;
      case 'color':
        control = `<input type="text" data-key="${row.key}" value="${value || ''}" placeholder="#RRGGBB">`;
        break;
      case 'textarea':
        control = `<textarea data-key="${row.key}" rows="2" spellcheck="false" placeholder="${escAttr(row.placeholder || 'Referer: https://example.com/\nX-Token: abc')}">${escHtml(value || '')}</textarea>`;
        break;
      case 'path':
        control = `<div class="path-field"><input type="text" data-key="${row.key}" value="${escAttr(value || '')}" placeholder="${escAttr(row.placeholder || '')}" spellcheck="false"><button type="button" class="mini-btn path-browse-btn" data-browse="${row.key}">选择…</button></div>`;
        break;
      default:
        control = `<input type="text" data-key="${row.key}" value="${escAttr(value !== undefined && value !== null ? value : '')}"${row.placeholder ? ` placeholder="${escAttr(row.placeholder)}"` : ''}>`;
    }
    return `<div class="setting-row"><div class="setting-label"><span class="name">${row.label}</span>${row.desc ? `<span class="desc">${row.desc}</span>` : ''}</div><div class="setting-control">${control}</div></div>`;
  }

  bindRows(groups) {
    const rows = groups.flatMap(g => g.rows);
    this.body.querySelectorAll('.path-browse-btn').forEach(btn => {
      const row = rows.find(r => r.key === btn.dataset.browse);
      if (!row || !this.api.chooseFile) return;
      btn.addEventListener('click', async e => {
        e.preventDefault();
        const picked = await this.api.chooseFile(row.label, row.filters || []);
        if (!picked) return;
        const input = this.body.querySelector(`input[data-key="${row.key}"]`);
        if (!input) return;
        input.value = picked;
        this.set(this.settings, row.key, picked);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });
    this.body.querySelectorAll('[data-key]').forEach(el => {
      const row = rows.find(r => r.key === el.dataset.key);
      if (!row) return;
      if (row.type === 'select') {
        const list = el.querySelector('.dd-list');
        const valueBtn = el.querySelector('.dd-value');
        valueBtn.addEventListener('click', e => {
          e.stopPropagation();
          document.querySelectorAll('.dd-list').forEach(l => { if (l !== list) l.classList.add('hidden'); });
          list.classList.toggle('hidden');
        });
        list.querySelectorAll('button[data-value]').forEach(b => {
          b.addEventListener('click', e => {
            e.stopPropagation();
            const v = b.dataset.value;
            list.classList.add('hidden');
            list.querySelectorAll('button').forEach(x => x.classList.toggle('selected', x === b));
            valueBtn.innerHTML = `${escHtml(b.textContent)}<span class="dd-arrow">▾</span>`;
            valueBtn.dataset.value = v;
            this.set(this.settings, row.key, v);
            // 语言选项必须真正生效：立即预览并写入配置，不能只是个假选项。
            if (row.key === 'general.language' && this.api.previewLanguage) {
              this.api.previewLanguage(v);
            }
            // GPU 接口与上下文必须匹配，否则 mpv 启动时无法创建视频输出：这里自动切到对应上下文。
            if (row.key === 'external.gpuApi') {
              const ctxMap = { auto: 'auto', d3d11: 'd3d11', vulkan: 'winvk', opengl: 'win' };
              const ctxVal = ctxMap[v] || 'auto';
              this.set(this.settings, 'external.gpuContext', ctxVal);
              const ctxDd = this.body.querySelector('.dd[data-key="external.gpuContext"]');
              if (ctxDd) {
                const ctxBtn = ctxDd.querySelector('.dd-value');
                const ctxOpt = Array.from(ctxDd.querySelectorAll('.dd-list button[data-value]')).find(b => b.dataset.value === ctxVal);
                if (ctxBtn && ctxOpt) {
                  ctxBtn.innerHTML = `${escHtml(ctxOpt.textContent)}<span class="dd-arrow">▾</span>`;
                  ctxBtn.dataset.value = ctxVal;
                }
                ctxDd.querySelectorAll('.dd-list button').forEach(b => b.classList.toggle('selected', b.dataset.value === ctxVal));
              }
            }
            this.applyAccent();
          });
        });
        return;
      }
      const handler = () => {
        let value;
        if (row.type === 'toggle') value = el.checked;
        else if (row.type === 'range') value = Number(el.value);
        else value = el.value;
        this.set(this.settings, row.key, value);
        if (row.type === 'range') {
          const out = this.body.querySelector(`.range-value[data-for="${row.key}"]`);
          if (out) out.textContent = Number(value).toFixed(row.decimals || 0);
        }
        this.applyAccent();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    });
  }

  /** 从当前高级页 DOM 收集编辑内容到草稿（页面尚未渲染高级页时保留已有草稿）。 */
  captureAdvancedDraft() {
    if (!this.advDraft) this.advDraft = this.makeAdvancedDraft();
    const q = id => this.body.querySelector(id);
    const mpvConf = q('#mpv-conf'); if (mpvConf) this.advDraft.mpvConf = mpvConf.value;
    const inputConf = q('#input-conf'); if (inputConf) this.advDraft.inputConf = inputConf.value;
    const shot = q('#screenshot-dir'); if (shot) this.advDraft.screenshotDir = shot.value;
    const extra = q('#extra-args'); if (extra) this.advDraft.extraArgs = extra.value;
    const dir = q('#mpv-config-dir'); if (dir) this.advDraft.mpvConfigDir = dir.value;
    const use = q('#use-custom-config-dir'); if (use) this.advDraft.useSystemMpvConfig = !!use.checked;
  }

  makeAdvancedDraft() {
    const adv = (this.settings && this.settings.advanced) || {};
    return {
      mpvConf: '', inputConf: '', screenshotDir: adv.screenshotDir || '', extraArgs: adv.extraArgs || '',
      mpvConfigDir: adv.mpvConfigDir || '', useSystemMpvConfig: !!adv.useSystemMpvConfig
    };
  }

  async renderAdvanced(seq) {
    document.getElementById('settings-title').textContent = '插件与配置';
    // 已有草稿时先按草稿回填，避免修改脚本开关/目录后重新渲染把正在编辑的文本冲掉。
    const prevDraft = this.advDraft;
    let mpvConf, inputConf, scripts;
    try {
      [mpvConf, inputConf, scripts] = await Promise.all([
        this.api.getMpvConf(), this.api.getInputConf(), this.api.listScripts()
      ]);
    } catch (e) {
      if (seq !== this._renderSeq) return;
      this.body.innerHTML = `<p class="section-desc">读取 mpv 配置失败：${escHtml((e && e.message) || e)}</p>`;
      return;
    }
    if (seq !== this._renderSeq) return;
    const draft = prevDraft || Object.assign(this.makeAdvancedDraft(), { mpvConf, inputConf });
    draft.mpvConf = prevDraft ? prevDraft.mpvConf : mpvConf;
    draft.inputConf = prevDraft ? prevDraft.inputConf : inputConf;
    this.advDraft = draft;
    const customOn = !!draft.useSystemMpvConfig;
    this.body.innerHTML = `
      <p class="section-desc">这里直接读写 mpv 原生配置文件。把别人做的 .lua / .js 插件放进配置目录的 scripts/ 文件夹后重启播放器即可生效；启用/停用也需要重启。修改 mpv.conf 后需重启播放器生效；input.conf 可点击编辑器里的「重载按键」或按 Shift+I 立即重新载入。</p>
      <div class="setting-group">
        <div class="group-title">mpv 配置目录</div>
        <div class="setting-row">
          <div class="setting-label"><span class="name">使用自定义 mpv 配置目录（重启播放器后生效）</span><span class="desc">开启后可指定自己的 mpv 配置目录；关闭时使用默认目录</span></div>
          <div class="setting-control"><label class="switch"><input type="checkbox" id="use-custom-config-dir" ${customOn ? 'checked' : ''}><span class="slider"></span></label></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><span class="name">自定义 mpv 配置目录</span><span class="desc">留空使用默认目录；切换后重启播放器生效。插件与配置的编辑始终针对当前生效的目录。</span></div>
          <div class="setting-control"><input type="text" id="mpv-config-dir" value="${escAttr(draft.mpvConfigDir)}" placeholder="例如 D:\\mpv-config"><button class="mini-btn" id="pick-config-dir">选择</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><span class="name">打开配置目录</span><span class="desc">存放 mpv.conf、input.conf、scripts/、script-opts/</span></div>
          <div class="setting-control"><button class="mini-btn" id="open-config">打开目录</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><span class="name">截图目录</span><span class="desc">mpv 截图保存位置</span></div>
          <div class="setting-control"><input type="text" id="screenshot-dir" value="${escAttr(draft.screenshotDir)}"><button class="mini-btn" id="pick-screenshot">选择</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><span class="name">附加 mpv 启动参数</span><span class="desc">空格分隔，重启播放器后生效</span></div>
          <div class="setting-control"><input type="text" id="extra-args" value="${escAttr(draft.extraArgs)}"></div>
        </div>
      </div>
      <div class="setting-group">
        <div class="group-title">脚本插件</div>
        <div id="script-list" class="script-list">${scripts.length ? scripts.map(s => `
          <div class="script-item ${s.enabled ? '' : 'disabled'}">
            <span class="script-name">${escHtml(s.name)}</span>
            <span class="script-state">${s.enabled ? '已启用' : '已停用'}</span>
            <button class="mini-btn" data-script="${escAttr(s.file)}">${s.enabled ? '停用' : '启用'}</button>
          </div>`).join('') : '<div class="script-empty">暂无脚本。把 .lua / .js 文件放入配置目录的 scripts/ 文件夹即可。</div>'}</div>
      </div>
      <div class="editor-block">
        <div class="editor-head"><h4>mpv.conf</h4><span class="hint-text">修改后重启播放器生效</span></div>
        <textarea id="mpv-conf" spellcheck="false">${escapeHtml(draft.mpvConf)}</textarea>
      </div>
      <div class="editor-block">
        <div class="editor-head"><h4>input.conf（快捷键绑定）</h4><button class="mini-btn" id="reload-config">重载按键</button></div>
        <textarea id="input-conf" spellcheck="false">${escapeHtml(draft.inputConf)}</textarea>
      </div>`;

    this.body.querySelector('#open-config').addEventListener('click', () => this.api.openPath('config'));
    this.body.querySelector('#pick-screenshot').addEventListener('click', async () => {
      const dir = await this.api.chooseDirectory('选择截图目录');
      if (dir) { this.body.querySelector('#screenshot-dir').value = dir; draft.screenshotDir = dir; }
    });
    this.body.querySelector('#pick-config-dir').addEventListener('click', async () => {
      const dir = await this.api.chooseDirectory('选择 mpv 配置目录');
      if (dir) { this.body.querySelector('#mpv-config-dir').value = dir; draft.mpvConfigDir = dir; }
    });
    this.body.querySelector('#use-custom-config-dir').addEventListener('change', e => { draft.useSystemMpvConfig = !!e.target.checked; });
    this.body.querySelectorAll('[data-script]').forEach(btn => {
      btn.addEventListener('click', async () => {
        this.captureAdvancedDraft();
        await this.api.toggleScript(btn.dataset.script);
        if (this.current === 'advanced') this.renderSection('advanced');
        this.player.showToast('已切换脚本开关，重启播放器后生效');
      });
    });
    this.body.querySelector('#reload-config').addEventListener('click', async () => {
      // 先把编辑框里的内容落盘再让 mpv 重载，否则「重载按键」只会重读旧文件，未保存的修改不会生效。
      this.captureAdvancedDraft();
      try {
        await this.api.setInputConf(this.advDraft.inputConf);
        await this.api.reloadConfig();
        this.player.showToast('已重新载入 input.conf 与播放设置');
      } catch (e) {
        this.player.showToast('重载配置失败: ' + String((e && e.message) || e), 3600);
      }
    });
    const bindDraft = (sel, key) => {
      const el = this.body.querySelector(sel);
      if (!el) return;
      const handler = () => { draft[key] = el.value; };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    };
    bindDraft('#mpv-conf', 'mpvConf');
    bindDraft('#input-conf', 'inputConf');
    bindDraft('#screenshot-dir', 'screenshotDir');
    bindDraft('#extra-args', 'extraArgs');
    bindDraft('#mpv-config-dir', 'mpvConfigDir');
  }

  async renderAbout(seq) {
    document.getElementById('settings-title').textContent = window.t('关于');
    let v;
    try { v = await this.api.version(); }
    catch (e) {
      if (seq !== this._renderSeq) return;
      this.body.innerHTML = `<p class="section-desc">读取版本信息失败：${escHtml((e && e.message) || e)}</p>`;
      return;
    }
    let mpvVersion = '未知';
    try { mpvVersion = await this.api.mpv('get_property', ['mpv-version']) || '未知'; } catch (e) {}
    let state = { info: null, lastResult: null, history: [] };
    try { state = await this.api.updateState(); } catch (e) {}
    // mpv 状态查询最长可能等待 10 秒；期间用户若已切到其它设置页，这里必须放弃写入，避免覆盖当前页。
    if (seq !== this._renderSeq) return;
    const history = Array.isArray(state.history) ? state.history : [];
    const historyHtml = history.length
      ? history.slice(0, 8).map(h => {
          const ok = h.result === 'success';
          const when = h.time ? new Date(h.time).toLocaleString() : '';
          const from = h.from ? 'v' + h.from : '—';
          const to = h.to ? 'v' + h.to : '—';
          const detail = ok
            ? window.t('已更新到') + ' ' + to + (h.files ? ' · ' + h.files + ' ' + window.t('个文件') : '')
            : window.t('更新失败') + (h.error ? ' · ' + h.error : '');
          return `<div class="update-hist-row"><span class="hist-badge ${ok ? 'ok' : 'bad'}">${ok ? window.t('成功') : window.t('失败')}</span><span class="hist-versions">${escHtml(from)} → ${escHtml(to)}</span><span class="hist-detail">${escHtml(detail)}</span><time>${escHtml(when)}</time></div>`;
        }).join('')
      : `<div class="update-hist-empty">${window.t('暂无更新记录')}</div>`;
    this.body.innerHTML = `
      <div class="about-dialog" style="box-shadow:none;border:none;background:transparent;margin:auto;width:100%">
        <h2>MPV-Q</h2>
        <p class="about-sub">基于 mpv 的现代播放器</p>
        <div class="about-info">
          <span>${window.t('应用版本')}</span><strong>v${escHtml(v && v.app)}</strong>
          <span>${window.t('mpv 版本')}</span><strong>${escHtml(typeof mpvVersion === 'string' ? mpvVersion : 'mpv 0.42.0')}</strong>
          <span>Electron</span><strong>${escHtml(v && v.electron)}</strong>
          <span>${window.t('架构')}</span><strong>${v && v.arch === 'ia32' ? 'x86 (32 位)' : 'x64 (64 位)'}</strong>
        </div>
        <div class="update-card" id="update-card">
          <div class="update-head">
            <span>${window.t('自动更新')}</span>
            <strong id="update-version">${window.t('当前版本')} v${escHtml(v && v.app)}</strong>
          </div>
          <div class="update-status" id="update-status">${window.t('尚未检查更新')}</div>
          <div class="update-progress hidden" id="update-progress"><div class="update-progress-bar" id="update-progress-bar"></div></div>
          <div class="update-actions">
            <button class="mini-btn" id="btn-update-check">${window.t('检查更新')}</button>
            <button class="mini-btn hidden" id="btn-update-install">${window.t('下载并安装')}</button>
            <a class="mini-btn" id="btn-update-release" href="https://github.com/GreatDick/MPV-Q/releases" target="_blank" rel="noopener noreferrer">${window.t('查看发布页')}</a>
          </div>
          <p class="update-note">${window.t('更新包从 GitHub Releases 下载，校验通过后会在退出时自动替换并重启。配置文件与播放记录不受影响。')}</p>
        </div>
        <div class="update-history">
          <div class="update-history-title">${window.t('更新历史')} <small>${window.t('记录保存在配置目录，不会因重启或清理临时文件而丢失')}</small></div>
          <div class="update-history-list">${historyHtml}</div>
        </div>
        <p>保留 mpv 原生脚本、着色器、input.conf 与全部播放能力。<br>界面与 mpv 内核通过 JSON IPC 通信，插件无需任何适配。</p>
      </div>`;

    const body = this.body;
    const statusEl = body.querySelector('#update-status');
    const versionEl = body.querySelector('#update-version');
    const progressEl = body.querySelector('#update-progress');
    const progressBar = body.querySelector('#update-progress-bar');
    const installBtn = body.querySelector('#btn-update-install');
    const setStatus = text => { if (statusEl) statusEl.textContent = text; };
    const showProgress = pct => { progressEl.classList.remove('hidden'); progressBar.style.width = (pct || 0) + '%'; };
    const hideProgress = () => progressEl.classList.add('hidden');

    const renderInfo = info => {
      if (!info) return;
      if (info.error) { setStatus(window.t('检查失败') + ': ' + info.error); return; }
      if (info.available) {
        versionEl.textContent = window.t('发现新版本') + ' v' + info.version;
        setStatus(window.t('新版本已就绪，点击下载并安装'));
        installBtn.classList.remove('hidden');
      } else if (info.newer && !info.hasAsset) {
        setStatus(window.t('新版本尚无当前架构的安装包，请稍后再试'));
      } else {
        setStatus(window.t('当前已是最新版本'));
        installBtn.classList.add('hidden');
      }
    };

    // 恢复上次检测结果（例如启动时自动检查已发现新版本）
    if (state.info) renderInfo(state.info);
    if (state.lastResult && state.lastResult.phase === 'failed') {
      setStatus(window.t('上次更新失败') + ': ' + (state.lastResult.error || ''));
    }
    const checkBtn = body.querySelector('#btn-update-check');
    checkBtn.addEventListener('click', async () => {
      checkBtn.disabled = true;
      setStatus(window.t('正在检查更新…'));
      try {
        const info = await this.api.updateCheck();
        renderInfo(info);
      } catch (e) { setStatus(window.t('检查失败') + ': ' + (e.message || e)); }
      finally { checkBtn.disabled = false; }
    });
    installBtn.addEventListener('click', async () => {
      installBtn.disabled = true;
      setStatus(window.t('正在准备更新…'));
      showProgress(0);
      try {
        const res = await this.api.updatePrepare();
        hideProgress();
        installBtn.disabled = false;
        if (!res.ok) { setStatus(res.error || window.t('更新失败')); return; }
        setStatus(window.t('更新包已就绪，将退出播放器并在后台完成替换，随后自动重启。'));
        // 关闭设置窗口 → 关闭主窗口 → 触发 helper 替换
        try { this.api.settingsClose(); } catch (e) {}
        try { this.api.windowAction('close'); } catch (e) {}
      } catch (e) {
        hideProgress(); installBtn.disabled = false;
        setStatus(window.t('更新失败') + ': ' + (e.message || e));
      }
    });
    if (!this._updateListenerBound) {
      this._updateListenerBound = true;
      this.api.onUpdateEvent((type, data) => {
        const status = document.getElementById('update-status');
        const bar = document.getElementById('update-progress-bar');
        const prog = document.getElementById('update-progress');
        const btn = document.getElementById('btn-update-install');
        if (!status) return;
        if (type === 'progress') {
          if (data && typeof data.percent === 'number') {
            prog.classList.remove('hidden'); bar.style.width = data.percent + '%';
            status.textContent = (data.phase === 'extract' ? window.t('正在解压更新…') : window.t('正在下载更新…')) + ' ' + data.percent + '%';
          }
        } else if (type === 'ready') {
          prog.classList.add('hidden'); btn.classList.remove('hidden');
          status.textContent = window.t('更新包已就绪，退出播放器后将自动完成安装。');
        } else if (type === 'error') {
          prog.classList.add('hidden'); status.textContent = window.t('更新失败') + ': ' + (data && data.error ? data.error : '');
        }
      });
    }
  }

  applyAccent() {
    const color = this.get(this.settings, 'interface.accent');
    if (!color) return;
    if (window.applyAccentColor) window.applyAccentColor(color);
    else document.documentElement.style.setProperty('--accent', color);
  }

  async save() {
    // 高级页（mpv.conf / input.conf / 目录等）的编辑无论当前停留在哪一页，保存时都要落盘。
    if (this.current === 'advanced') this.captureAdvancedDraft();
    try {
      const draft = this.advDraft;
      if (draft) {
        const adv = this.settings.advanced || (this.settings.advanced = {});
        adv.screenshotDir = String(draft.screenshotDir || '').trim();
        adv.extraArgs = String(draft.extraArgs || '').trim();
        adv.mpvConfigDir = String(draft.mpvConfigDir || '').trim();
        adv.useSystemMpvConfig = !!draft.useSystemMpvConfig;
      }
      // 设置窗口只提交相对打开时快照真正发生变化的字段（深比较）。
      // 这样不会用旧快照覆盖主窗口独立维护的最近播放/窗口位置，也不会把主窗口刚改过的渲染器/循环模式写回旧值。
      const payload = diffSettings(this.baseSettings || {}, this.settings || {}) || {};
      if (payload.playback) {
        delete payload.playback.recentFiles;
        delete payload.playback.resumePositions;
      }
      if (payload.general) delete payload.general.windowBounds;
      // 主进程会校验外部滤镜/解码器/渲染器；无效时抛出错误，此时保留设置窗口与用户输入，方便修改。
      this.settings = await this.api.setSettings(payload);
      this.baseSettings = JSON.parse(JSON.stringify(this.settings));
      // 高级页配置文件要在设置校验通过、且新配置目录生效之后才写入，
      // 避免校验失败却已经落盘，或切换配置目录时把内容写进旧目录。
      if (draft) {
        await this.api.setMpvConf(draft.mpvConf);
        await this.api.setInputConf(draft.inputConf);
      }
    } catch (e) {
      const msg = String((e && e.message) || e || '')
        .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
        .trim();
      this.player.showToast('保存失败: ' + msg, 4200);
      return;
    }
    this.advDraft = null;
    this.applyAccent();
    if (this.api.previewLanguage) this.api.previewLanguage((this.settings.general && this.settings.general.language) || 'zh-CN');
    this.player.showToast('设置已保存');
    this.close();
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

window.SettingsPanel = SettingsPanel;


function diffSettings(base, cur) {
  if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) {
    return JSON.stringify(base) === JSON.stringify(cur) ? undefined : cur;
  }
  const out = {};
  let any = false;
  for (const k of Object.keys(cur)) {
    const bv = base && typeof base === 'object' && !Array.isArray(base) ? base[k] : undefined;
    const dv = diffSettings(bv, cur[k]);
    if (dv !== undefined) { out[k] = dv; any = true; }
  }
  return any ? out : undefined;
}

function escHtml(str) {
  return String(str === undefined || str === null ? '' : str).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escAttr(str) { return escHtml(str).replace(/`/g, '&#96;'); }
