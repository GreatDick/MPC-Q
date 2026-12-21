'use strict';
/**
 * 轻量界面翻译。
 * 主窗口与设置窗口共用：设置里的“界面语言”会真实切换所有已收录文案。
 * 采用 DOM 文本替换，动态生成的菜单/设置项也会由 MutationObserver 自动翻译。
 */
const EN = {
  // 通用
  '就绪': 'Ready', '播放中': 'Playing', '已暂停': 'Paused', '已播完': 'Ended', '载入中…': 'Loading…',
  '未打开文件': 'No file opened', '未知': 'Unknown', '关闭': 'Close',
  '设置': 'Settings', '常规': 'General', '播放': 'Playback', '画面': 'Video',
  '音频': 'Audio', '字幕': 'Subtitles', '界面': 'Interface', '关于': 'About',
  '文件': 'File', '媒体': 'Media', '输出': 'Output', '解码': 'Decoding',
  '启动': 'Startup', '外观': 'Appearance', '图像': 'Image', '样式': 'Style',
  '加载': 'Loading', '内核': 'Core', '架构': 'Architecture', '音频轨道': 'Audio track',
  '音轨': 'Audio track', '弹幕': 'Danmaku', '音量': 'Volume', '状态栏': 'Status bar',
  '播放列表': 'Playlist', '截图': 'Screenshot', '停止': 'Stop', '启用': 'Enable',
  '停用': 'Disable', '已启用': 'Enabled', '已停用': 'Disabled', '选择': 'Choose',
  '清空': 'Clear', '自动': 'Auto',
  '（默认）': '(default)', '· 默认': '· default', '大厅': 'Lobby',
  'x64 (64 位)': 'x64 (64-bit)', 'x86 (32 位)': 'x86 (32-bit)',

  // 标题栏 / 控制栏
  '最小化': 'Minimize', '最大化': 'Maximize', 'MPV-Q': 'MPV-Q',
  '重新播放最近视频': 'Replay recent video', '上一个 (P)': 'Previous (P)',
  '下一个 (N)': 'Next (N)', '静音 (M)': 'Mute (M)', '截图 (S)': 'Screenshot (S)',
  '设置 (Ctrl+,)': 'Settings (Ctrl+,)', '全屏 (F)': 'Fullscreen (F)',
  '播放/暂停 (空格)': 'Play/Pause (Space)',
  'Ctrl+O 打开 \u00a0·\u00a0 拖放文件到窗口 \u00a0·\u00a0 F 全屏':
    'Ctrl+O Open · Drop files to play · F Fullscreen',
  '打开文件开始播放 · 支持 mpv 全部插件与脚本':
    'Open a file to start · Full mpv plugin support',

  // 侧边面板 / 浮层
  '播放列表抽屉': 'Playlist drawer', '轨道选择菜单': 'Track menu',
  '设置面板': 'Settings panel',
  '轻量提示': 'Toast', '底部控制栏': 'Bottom control bar',
  '顶部标题栏': 'Title bar', '显示播放列表': 'Show playlist',
  '双击项目播放 · 右键移除': 'Double-click to play · Right-click to remove',
  '从播放列表移除': 'Remove from playlist', '关闭字幕': 'No subtitles',
  '禁用音频': 'No audio', '关闭弹幕': 'Danmaku off',
  'B站 XML 弹幕开关 (Ctrl+D)': 'Bilibili XML danmaku (Ctrl+D)',
  '弹幕开关已切换': 'Danmaku toggled', '弹幕插件未启用': 'Danmaku plugin not enabled',
  '已加载 XML 弹幕': 'XML danmaku loaded', '已加载字幕': 'Subtitle loaded',
  '已载入:': 'Loaded:', '截图已保存': 'Screenshot saved',
  '正在播放': 'Now playing', '播放进度': 'Playback progress',

  // 设置窗口
  '设置 - MPV-Q': 'Settings - MPV-Q',
  '保存并应用': 'Save & Apply', '恢复默认': 'Reset', '设置即时生效': 'Changes apply instantly',
  '界面语言': 'Interface language', '简体中文': 'Simplified Chinese', 'English': 'English',
  '记住窗口位置与大小': 'Remember window size and position',
  '下次启动时恢复上次的窗口布局': 'Restore the last window layout at startup',
  '启动时全屏': 'Start in fullscreen', '单实例运行': 'Single instance',
  '从文件管理器打开文件时复用已有窗口': 'Reuse the existing window when opening files from Explorer',
  '从文件管理器打开文件时复用已有窗口（重启后生效）': 'Reuse the existing window when opening files from Explorer (restart required)',
  '应用的启动行为与基础选项。所有 mpv 原生配置在「插件与配置」中单独管理。':
    'Startup behavior and basic options. All native mpv settings are managed under Plugins & Config.',
  '控制播放行为、音量与进度记忆。': 'Playback behavior, volume and resume settings.',
  '播放行为': 'Playback behavior', '自动播放下一项': 'Auto-play next item',
  '关闭后播放结束停在当前文件': 'When off, stay on the current file at the end',
  '开启后播完自动接下一项；单文件打开时自动按同目录自然排序播放下一集。关闭后播完停在当前文件':
    'Automatically continue to the next item; when a single file is opened, plays the next episode in the same folder in natural order. When off, stay on the current file at the end',
  '循环模式': 'Loop mode', '不循环': 'Off', '列表循环': 'Loop playlist',
  '单文件循环': 'Loop file', '与右键菜单中的循环模式同步': 'Synced with the loop mode in the right-click menu',
  '播放结束后保持画面': 'Keep window open after playback',
  '对应 mpv 的 keep-open': 'Maps to mpv keep-open',
  '记忆播放进度': 'Remember playback position', '下次打开同一文件自动从上次位置继续播放':
    'Resume automatically from the last position when reopening the same file',
  '音量与速度': 'Volume & speed', '默认音量': 'Default volume',
  '最大音量': 'Maximum volume', '默认播放速度': 'Default playback speed',
  '画面渲染与解码选项，直接对应 mpv 原生属性。':
    'Rendering and decoding options mapped directly to native mpv properties.',
  '硬件解码': 'Hardware decoding', '关闭': 'Off', '自动': 'Auto',
  '自动（安全）': 'Auto (safe)', '自动（拷贝回内存）': 'Auto (copy back to memory)',
  'D3D11VA': 'D3D11VA', 'D3D11VA（拷贝）': 'D3D11VA (copy)', 'DXVA2': 'DXVA2',
  'NVDEC': 'NVDEC', 'NVDEC（拷贝）': 'NVDEC (copy)', 'CUDA': 'CUDA',
  '当前实际': 'Current actual', '软件解码': 'software decoding',
  '已保存硬件解码设置：': 'Hardware decoding saved: ',
  '当前设备无可用硬件解码，实际仍为软件解码':
    'No hardware decoder is available on this device; playback still uses software decoding',
  '此处为设置值；实际生效值见「扩展」页的当前渲染状态。无可用硬件解码器时即使选自动，实际也会是 no（软件解码）':
    'This is the configured value; see the current render status on the Extensions page for the actual value. If no hardware decoder is available, even Auto reports no (software decoding).',
  '此处为设置值；实际生效值见「扩展」页的当前渲染状态。无可用硬件解码器时即使选自动，实际也会是 no（软件解码）。启用 AMD 插帧时若不是「关闭」，会自动使用 D3D11VA 硬解':
    'This is the configured value; see the current render status on the Extensions page for the actual value. If no hardware decoder is available, even Auto reports no (software decoding). When AMD interpolation is enabled, D3D11VA is used automatically unless this is Off.',
  'AMD 显卡插帧（AFMF）': 'AMD Frame Interpolation (AFMF)',
  'AMD 插帧（AFMF）状态': 'AMD interpolation (AFMF) status',
  '启用 AMD 插帧（AFMF）': 'Enable AMD interpolation (AFMF)',
  '插帧质量档位': 'Interpolation quality profile',
  '低（省性能）': 'Low (lighter load)', '高（≤1440p）': 'High (≤1440p)', '超高（≥1440p）': 'Ultra (≥1440p)',
  '运动搜索模式': 'Motion search mode', '原生（质量优先）': 'Native (quality first)', '性能优先': 'Performance first',
  '低置信度时帧混合': 'Frame blending at low confidence',
  '显示 AFMF 指示器': 'Show AFMF indicator',
  '刷新 AMD 插帧状态': 'Refresh AMD interpolation status',
  'AMD 显卡 / 驱动': 'AMD GPU / driver', '插帧滤镜': 'Interpolation filter',
  '当前状态': 'Current state', '滤镜后帧率': 'Post-filter frame rate',
  '滤镜后帧率：': 'Post-filter frame rate: ',
  '无法读取 AMD 插帧状态': 'Unable to read AMD interpolation status',
  '设置硬件解码失败：': 'Failed to set hardware decoding: ',
  'gpu-next（推荐）': 'gpu-next (recommended)',
  '视频输出': 'Video output', '保持宽高比': 'Keep aspect ratio',
  '开启反交错': 'Enable deinterlacing', '截图格式': 'Screenshot format',
  '音频输出与响度处理。': 'Audio output and loudness processing.',
  '音频设备': 'Audio device', 'auto 表示使用系统默认设备；也可填 mpv 设备名':
    'auto uses the system default device; mpv device names are also accepted',
  '声道数': 'Channels', '立体声': 'Stereo', '响度归一化': 'Volume normalization',
  '对音量较小的片源自动增益': 'Boost quiet sources automatically',
  '字幕自动加载规则与默认样式，可通过 mpv.conf 进一步定制。':
    'Subtitle auto-load rules and default styling; further customization is available in mpv.conf.',
  '自动加载外置字幕': 'Auto-load external subtitles', '优先语言': 'Preferred languages',
  '例如 zh,en,chi,eng': 'e.g. zh,en,chi,eng', '字幕编码': 'Subtitle encoding',
  '自动探测': 'Auto detect', '字幕字号': 'Subtitle font size',
  '字幕颜色': 'Subtitle color', '描边颜色': 'Outline color',
  '播放器外观与交互方式。': 'Player appearance and interaction.',
  // 网络播放
  '网络': 'Network', '网络地址': 'Network URL', '打开网络地址': 'Open network URL',
  '打开网络地址…': 'Open network URL…', '打开网络地址…\tCtrl+U': 'Open network URL…\tCtrl+U',
  '添加网络地址到列表…\tCtrl+Shift+U': 'Add network URL to playlist…\tCtrl+Shift+U',
  '添加网络地址': 'Add URL', '添加到播放列表': 'Add to playlist',
  '添加并播放': 'Add & play', '立即播放': 'Play', '视频地址': 'Video URL',
  '取消': 'Cancel', '请输入有效的网络地址': 'Enter a valid network URL',
  '支持 HLS（.m3u8）、HTTP(S) 视频、DASH、rtsp / rtmp 等 mpv 可识别的流；未写协议时按 https:// 处理。带鉴权的地址可在「设置 → 网络」里配置请求头。':
    'Supports HLS (.m3u8), HTTP(S) video, DASH, rtsp / rtmp and other mpv streams. URLs without a scheme are treated as https://. Configure auth headers under Settings → Network.',
  '支持 HTTP(S)、HLS（.m3u8）、RTSP/RTSPS、RTMP/RTMPS/RTMPT 与 DASH 等 mpv 流。裸地址按端口推断：554→rtsp、1935→rtmp，其余按 http(s)。鉴权信息可直接写在地址里，或在「设置 → 网络」配置请求头。':
    'Supports HTTP(S), HLS (.m3u8), RTSP/RTSPS, RTMP/RTMPS/RTMPT and DASH streams. Bare addresses are inferred by port: 554 → rtsp, 1935 → rtmp, otherwise http(s). Credentials can be embedded in the URL or configured under Settings → Network.',
  '协议': 'Protocol',
  'HLS（.m3u8）、HTTP(S) 视频与直播流的请求和缓存设置。修改后重新打开网络地址生效。':
    'Request and caching options for HLS (.m3u8), HTTP(S) video and live streams. Reopen the URL after changing.',
  'HLS（.m3u8）、HTTP(S) 视频、RTSP/RTMP 等直播流的请求、缓存与传输设置。修改后重新打开网络地址生效。':
    'Request, caching and transport options for HLS (.m3u8), HTTP(S) video, RTSP/RTMP and other live streams. Reopen the URL after changing.',
  'RTSP 传输方式': 'RTSP transport',
  'TCP（交错）': 'TCP (interleaved)',
  'HTTP 隧道': 'HTTP tunnel',
  'UDP 组播': 'UDP multicast',
  '摄像头连不上或花屏时可切换 TCP/UDP；重新打开地址后生效':
    'If a camera fails to connect or shows artifacts, try TCP/UDP. Reopen the URL after changing.',
  '留空使用 mpv 默认值': 'Leave empty to use the mpv default',
  '部分站点需要来源页地址': 'Some sites require a referring page',
  '自定义请求头': 'Custom headers', '每行一个 Name: value': 'One Name: value per line',
  '网络缓存': 'Network cache', '开启': 'On', '缓存时长（秒）': 'Cache duration (s)',
  '连接超时（秒）': 'Connection timeout (s)', '校验 TLS 证书': 'Verify TLS certificate',
  '关闭后可使用自签名证书的流地址': 'Disable to allow streams with self-signed certificates',
  '主题强调色': 'Accent color', '窗口模式显示 mpv 原生 OSC': 'Show native mpv OSC in windowed mode',
  '关闭时使用播放器自带控制栏；全屏时始终启用原生 OSC':
    'When off, the built-in control bar is used; native OSC is always enabled in fullscreen',
  '播放时自动隐藏鼠标': 'Hide cursor while playing', '显示底部状态栏': 'Show status bar',
  '扩展': 'Extensions',
  '外部滤镜、解码器与渲染器（mpv 原生能力）。注意：mpv 的解码器和渲染器是内核内置驱动/解码器名称，不是可单独选择的 .dll/.exe 路径，也不能加载 madVR、LAV 这类外部 DirectShow 组件；如需其它解码器或渲染器，请在下方选择自带它们的外置 mpv.exe 内核。滤镜与解码器保存后立即生效；渲染器与外置内核保存后会自动重启播放内核生效，不可用时自动回退。':
    'External filters, decoders and renderers (native mpv features). Note: mpv decoders and renderers are built-in driver/decoder names, not selectable .dll/.exe paths, and mpv cannot load DirectShow components such as madVR or LAV. To use other decoders or renderers, choose an external mpv.exe core that includes them below. Filters and decoders apply immediately after saving; renderer and core changes restart mpv automatically and fall back when unavailable.',
  '外部播放内核（可选）': 'External playback core (optional)',
  '外置 mpv.exe 路径': 'External mpv.exe path',
  '留空使用随包内置 mpv': 'Leave empty to use the bundled mpv',
  '可选择现成的 mpv.exe 作为播放内核；保存前会运行 --version 校验，生效后热重启内核并保留当前文件与进度；外置内核启动失败会自动临时回退内置内核':
    'Choose an existing mpv.exe as the playback core. It is checked with --version before saving, then mpv restarts hot while keeping the current file and position. If the external core fails to start, MPV-Q falls back to the bundled core.',
  '选择…': 'Browse…',
  '外部滤镜': 'External filters', '视频滤镜链': 'Video filter chain',
  'mpv vf 语法，多个滤镜用逗号分隔；留空关闭外部视频滤镜':
    'mpv vf syntax; separate multiple filters with commas; leave empty to disable',
  'mpv vf 语法，多个滤镜用逗号分隔；留空关闭外部视频滤镜。不要在这里手写 amf_frc（请用「画面 → AMD 显卡插帧」开关，播放器会自动处理 D3D11 帧与失败回退）':
    'mpv vf syntax; separate multiple filters with commas; leave empty to disable. Do not enter amf_frc manually here; use Video → AMD Frame Interpolation instead so D3D11 frames and fallback are handled safely.',
  '音频滤镜链': 'Audio filter chain',
  'mpv af 语法；与「响度归一化」自动组合，保存后立即生效':
    'mpv af syntax; combined automatically with Volume normalization and applied on save',
  '解码器优先级（mpv 内置）': 'Decoder priority (built into mpv)',
  '外部解码器': 'External decoders', '视频解码器优先级': 'Video decoder priority',
  '音频解码器优先级': 'Audio decoder priority',
  '例如 h264,hevc,av1（留空自动）': 'e.g. h264,hevc,av1 (empty = auto)',
  '例如 aac,opus,flac（留空自动）': 'e.g. aac,opus,flac (empty = auto)',
  '对应 mpv 的 --vd，填写 mpv 内置解码器名称（逗号分隔），不是 DLL/EXE 路径；如需外置解码器请选择自带它的 mpv 内核':
    'Maps to mpv --vd; comma-separated built-in decoder names, not DLL/EXE paths. For external decoders, choose an mpv core that includes them.',
  '对应 mpv 的 --ad，填写 mpv 内置解码器名称（逗号分隔），不是 DLL/EXE 路径；对之后打开的文件生效':
    'Maps to mpv --ad; comma-separated built-in decoder names, not DLL/EXE paths; applies to files opened afterwards.',
  '渲染器驱动（mpv 内置，保存后自动应用）': 'Renderer driver (built into mpv, applied automatically)',
  '外部渲染器（保存后自动应用）': 'External renderer (applied automatically)',
  '视频输出驱动': 'Video output driver', '跟随「画面」页设置': 'Follow the Video page setting',
  'gpu-next（libplacebo，推荐）': 'gpu-next (libplacebo, recommended)',
  'gpu（着色器渲染）': 'gpu (shader renderer)', 'direct3d（Direct3D）': 'direct3d (Direct3D)',
  '对应 mpv 的 --vo，由 mpv 内核内置实现，不能选择 madVR 等外部渲染器文件路径':
    'Maps to mpv --vo, built into the mpv core; external renderer file paths such as madVR cannot be selected',
  '对应 mpv 的 --vo': 'Maps to mpv --vo', 'GPU 接口': 'GPU API',
  '对应 mpv 的 --gpu-api；切换接口会自动匹配可用的 GPU 上下文；若所选后端在当前显卡不可用请改回自动':
    'Maps to mpv --gpu-api; switching it selects a matching GPU context automatically. If the selected backend is unavailable on this GPU, switch back to Auto',
  'GPU 上下文': 'GPU context',
  '对应 mpv 的 --gpu-context：Direct3D 11 配 d3d11，Vulkan 配 winvk，OpenGL 配 win':
    'Maps to mpv --gpu-context: d3d11 for Direct3D 11, winvk for Vulkan, win for OpenGL',
  '插件与配置': 'Plugins & Config',
  '这里直接读写 mpv 原生配置文件。把别人做的 .lua / .js 插件放进配置目录的 scripts/ 文件夹后重启播放器即可生效；启用/停用也需要重启。修改配置后点击「保存并应用」，播放时按 ':
    'Edit native mpv config files directly. Drop third-party .lua / .js plugins into the scripts folder and restart. Enable/disable also requires a restart. Click Save & Apply after editing; during playback press ',
  'mpv 配置目录': 'mpv config directory', '打开配置目录': 'Open config folder',
  '存放 mpv.conf、input.conf、scripts/、script-opts/':
    'Contains mpv.conf, input.conf, scripts/, script-opts/',
  '截图目录': 'Screenshot folder', 'mpv 截图保存位置': 'Where mpv saves screenshots',
  '打开截图目录': 'Open screenshot folder', '选择截图目录': 'Choose screenshot folder',
  '附加 mpv 启动参数': 'Extra mpv launch arguments', '空格分隔，重启播放器后生效':
    'Space separated; takes effect after restart',
  '脚本插件': 'Script plugins', '重新载入': 'Reload',
  '暂无脚本。把 .lua / .js 文件放入配置目录的 scripts/ 文件夹即可。':
    'No scripts. Put .lua / .js files into the config scripts folder.',
  'mpv.conf': 'mpv.conf', 'input.conf（快捷键绑定）': 'input.conf (key bindings)',
  '可重新载入 input.conf。': 'can reload input.conf.',
  '关于 MPV-Q': 'About MPV-Q', '基于 mpv 的现代播放器': 'A modern mpv-based player',
  '应用版本': 'Application version', 'mpv 版本': 'mpv version',
  // 自动更新
  '自动检查更新': 'Check for updates automatically', '启动时自动检查是否有新版本': 'Check for a new version on startup',
  '自动更新': 'Auto update', '当前版本': 'Current version', '尚未检查更新': 'No update check yet',
  '检查更新': 'Check for updates', '下载并安装': 'Download & install', '查看发布页': 'View releases',
  '正在检查更新…': 'Checking for updates…', '检查失败': 'Check failed',
  '新版本已就绪，点击下载并安装': 'A new version is ready. Click Download & install',
  '新版本尚无当前架构的安装包，请稍后再试': 'No package for your architecture yet, please try later',
  '当前已是最新版本': 'You are up to date', '发现新版本': 'New version available',
  '正在准备更新…': 'Preparing update…', '更新失败': 'Update failed',
  '更新包已就绪，将退出播放器并在后台完成替换，随后自动重启。':
    'Update is ready. The player will exit, finish replacing files in the background, then restart.',
  '更新包已就绪，退出播放器后将自动完成安装。': 'Update is ready. It will install when the player exits.',
  '正在下载更新…': 'Downloading update…', '正在解压更新…': 'Extracting update…',
  '已更新到': 'Updated to', '上次更新失败': 'Last update failed',
  '更新历史': 'Update history', '暂无更新记录': 'No update records yet',
  '成功': 'Success', '失败': 'Failed', '个文件': 'files',
  '记录保存在配置目录，不会因重启或清理临时文件而丢失': 'Records are stored in the config directory and survive restarts and temp cleanup',
  '更新包从 GitHub Releases 下载，校验通过后会在退出时自动替换并重启。配置文件与播放记录不受影响。':
    'Updates are downloaded from GitHub Releases and installed on exit after verification. Settings and playback history are preserved.',
  '查看': 'View',
  '保留 mpv 原生脚本、着色器、input.conf 与全部播放能力。':
    'Native mpv scripts, shaders, input.conf and all playback capabilities are preserved.',
  '界面与 mpv 内核通过 JSON IPC 通信，插件无需任何适配。':
    'The UI talks to the mpv core over JSON IPC; plugins need no adaptation.',
  '设置已保存': 'Settings saved', '已恢复默认设置': 'Settings reset to defaults',
  '确定恢复所有设置为默认值？': 'Reset all settings to defaults?',
  '已请求 mpv 重新载入配置': 'Requested mpv reload its config',

  // 右键菜单
  '打开文件…\tCtrl+O': 'Open file…\tCtrl+O',
  '添加文件到播放列表…\tCtrl+Shift+O': 'Add files to playlist…\tCtrl+Shift+O',
  '打开 mpv 配置目录': 'Open mpv config folder',
  '退出\tCtrl+Q': 'Quit\tCtrl+Q',
  '播放\tSpace': 'Play\tSpace', '暂停\tSpace': 'Pause\tSpace',
  '上一个\tP': 'Previous\tP', '下一个\tN': 'Next\tN',
  '全屏\tF': 'Fullscreen\tF', '静音\tM': 'Mute\tM',
  '音量 +5': 'Volume +5', '音量 -5': 'Volume -5',
  '前进 10 秒': 'Forward 10s', '后退 10 秒': 'Back 10s',
  '前进 60 秒': 'Forward 60s', '后退 60 秒': 'Back 60s',
  '逐帧前进': 'Frame step', '逐帧后退': 'Frame back step',
  '画面比例': 'Aspect ratio', '旋转画面': 'Rotate video',
  '亮度 +5': 'Brightness +5', '亮度 -5': 'Brightness -5',
  '对比度 +5': 'Contrast +5', '对比度 -5': 'Contrast -5',
  '饱和度 +5': 'Saturation +5', '饱和度 -5': 'Saturation -5',
  '截图（含字幕）\tS': 'Screenshot (with subtitles)\tS',
  '截图（不含字幕）': 'Screenshot (video only)',
  '字幕轨道': 'Subtitle track', '加载外部字幕…': 'Load external subtitle…',
  '字幕延迟 +0.1 秒': 'Subtitle delay +0.1s', '字幕延迟 -0.1 秒': 'Subtitle delay -0.1s',
  '音频延迟 +0.1 秒': 'Audio delay +0.1s', '音频延迟 -0.1 秒': 'Audio delay -0.1s',
  '开/关弹幕\tCtrl+D': 'Toggle danmaku\tCtrl+D',
  '加载 XML 弹幕文件…': 'Load XML danmaku file…',
  '开启弹幕 (Ctrl+D)': 'Turn danmaku on (Ctrl+D)',
  '关闭弹幕 (Ctrl+D)': 'Turn danmaku off (Ctrl+D)',
  '偏好设置…\tCtrl+,': 'Preferences…\tCtrl+,',
  '重新加载 mpv 配置': 'Reload mpv config',
  '重新载入快捷键与设置': 'Reload shortcuts & settings',
  '已重新载入快捷键与播放设置': 'Shortcuts and playback settings reloaded',
  '已重新载入 input.conf 与播放设置': 'input.conf and playback settings reloaded',
  '新的渲染器设置已生效': 'New renderer settings applied',
  '正在重启播放内核以应用渲染器设置…': 'Restarting mpv core to apply renderer settings…',
  '正在重启播放内核以应用默认渲染器…': 'Restarting mpv core to apply the default renderer…',
  '正在重新应用渲染器设置…': 'Reapplying renderer settings…',
  '当前渲染状态': 'Current renderer status',
  '正在读取…': 'Reading…',
  '播放内核': 'Playback core', '随包 mpv': 'Bundled mpv', '内置': 'Built-in',
  '内核状态': 'Core status', '渲染模式': 'Renderer mode', '硬件解码': 'Hardware decoding',
  '重新应用渲染器': 'Reapply renderer',
  '内核状态': 'mpv core', '已就绪': 'Ready', '重启中/未就绪': 'Restarting / not ready',
  '渲染模式': 'Render mode', '硬件解码': 'Hardware decoding',
  '无法读取当前渲染状态': 'Unable to read current renderer status',
  '重载按键': 'Reload keys',
  '修改后重启播放器生效': 'Restart the player after editing',
  '这里直接读写 mpv 原生配置文件。把别人做的 .lua / .js 插件放进配置目录的 scripts/ 文件夹后重启播放器即可生效；启用/停用也需要重启。修改 mpv.conf 后需重启播放器生效；input.conf 可点击编辑器里的「重载按键」或按 Shift+I 立即重新载入。': 'Edit the native mpv configuration files here. Put third-party .lua/.js plugins into scripts/ and restart the player to load them; enabling/disabling also needs a restart. Changes to mpv.conf take effect after restarting; input.conf can be reloaded immediately with "Reload keys" or Shift+I.',
  'mpv 配置已重新加载': 'mpv config reloaded',
  '已重新打开最近播放的视频': 'Reopened the recent video',
  '没有可重新播放的最近视频': 'No recent video to replay',
  '添加文件': 'Add files', '显示状态栏': 'Show status bar',
  '播放区右键菜单：文件、播放、画面、音频、字幕、设置等全部功能集中于此。':
    'Right-click the video for file, playback, video, audio, subtitle and settings commands.',
  '文件、播放、画面、音频、字幕、设置等全部功能都可在画面上右键调用。':
    'All file, playback, video, audio, subtitle and settings commands are available from the video context menu.',
  // 新增：右键菜单 / 状态栏 / 音频视图 / 设置项
  '播放速度': 'Playback speed', '画面调节': 'Picture adjustments',
  '截图（不含字幕）\tS': 'Screenshot (video only)\tS',
  'B站 XML 弹幕': 'Bilibili XML danmaku',
  '窗口置顶': 'Always on top', '总是显示在其他窗口之上': 'Keep the player above other windows',
  '最近播放': 'Recent', '暂无最近播放': 'No recent items',
  '章节': 'Chapters', '暂无章节': 'No chapters',
  'A-B 循环': 'A-B loop', '设为 A 点': 'Set A point', '设为 B 点': 'Set B point',
  '清除 A-B 循环': 'Clear A-B loop', '已设置 A 点': 'A point set', '已设置 B 点': 'B point set',
  '已清除 A-B 循环': 'A-B loop cleared', 'A-B 循环：': 'A-B loop: ',
  '音频文件': 'Audio file', '正在播放音频': 'Now playing audio',
  '上移': 'Move up', '下移': 'Move down', '在列表中上移': 'Move up in playlist', '在列表中下移': 'Move down in playlist',
  '自定义 mpv 配置目录': 'Custom mpv config folder',
  '使用自定义 mpv 配置目录（重启播放器后生效）': 'Use a custom mpv config folder (takes effect after restart)',
  '留空使用默认目录；切换后重启播放器生效。插件与配置的编辑始终针对当前生效的目录。':
    'Leave empty to use the default folder. A different folder takes effect after restart; plugin and config editing always targets the active folder.',
  '选择目录': 'Choose folder',
  '刷新': 'Refresh', '安装': 'Install', '已安装': 'Installed', '未安装': 'Not installed',
  '当前没有正在播放的文件，无法加载字幕': 'Nothing is playing; cannot load subtitles',
  '当前没有正在播放的文件，无法加载弹幕': 'Nothing is playing; cannot load danmaku',
  '已加载弹幕': 'Danmaku loaded', '弹幕加载失败（未找到 danmaku_xml 脚本或文件无效）':
    'Failed to load danmaku (danmaku_xml script missing or file invalid)',
  '无法播放该文件': 'Failed to play this file', '播放失败': 'Playback failed',
  '已重新加载 mpv 配置与快捷键': 'mpv config and key bindings reloaded',
  '播放列表已清空': 'Playlist cleared',
  // 快捷键说明
  '快捷键': 'Shortcuts',
  '默认': 'Default', '外挂': 'External', '无可用轨道': 'No tracks available',
  '窗口置顶: 开启': 'Always on top: On', '窗口置顶: 关闭': 'Always on top: Off',
  '截图失败:': 'Screenshot failed:',
  '已切换脚本开关，重启播放器后生效': 'Script toggled; takes effect after restart',
  '实时渲染测试画面': 'Live rendered test pattern',
  // v1.10.0 新增功能：睡眠定时 / 快捷键面板 / 复制画面 / 媒体信息 / 导出播放列表
  '分钟': 'min', '睡眠定时': 'Sleep timer', '取消定时': 'Cancel timer', '剩余': 'Remaining',
  '睡眠定时: ': 'Sleep timer: ', '睡眠定时已到，已暂停播放': 'Sleep timer reached; playback paused',
  '已取消睡眠定时': 'Sleep timer cancelled',
  '媒体信息…': 'Media information…', '媒体信息': 'Media information',
  '打开文件所在文件夹': 'Show in folder', '已在资源管理器中定位文件': 'Revealed in Explorer',
  '当前播放的不是本地文件': 'The current media is not a local file',
  '没有正在播放的媒体': 'No media is playing', '读取媒体信息失败': 'Failed to read media info',
  '导出播放列表 (M3U)…': 'Export playlist (M3U)…', '导出 M3U': 'Export M3U',
  '已导出播放列表': 'Playlist exported', '导出失败:': 'Export failed:', '播放列表为空': 'Playlist is empty',
  '复制画面到剪贴板\tCtrl+C': 'Copy frame to clipboard\tCtrl+C',
  '已复制画面到剪贴板': 'Frame copied to clipboard', '没有正在播放的画面': 'No video frame is available',
  '复制画面失败:': 'Copy frame failed:',
  '完整路径': 'Full path', '文件大小': 'File size', '时长': 'Duration', '容器格式': 'Container',
  '分辨率': 'Resolution', '帧率': 'Frame rate', '视频编码': 'Video codec', '视频码率': 'Video bitrate',
  '音频参数': 'Audio parameters', '音频编码': 'Audio codec', '音频码率': 'Audio bitrate', '声道数': 'Channels', '采样率': 'Sample rate',
  '音频格式': 'Audio format',
  '音频输出': 'Audio output', '标题': 'Title', '艺术家': 'Artist', '专辑': 'Album', '声道': 'ch',
  '播放控制': 'Playback controls', '播放 / 暂停': 'Play / Pause',
  '后退 / 前进 5 秒': 'Seek back / forward 5 s', '后退 / 前进 60 秒': 'Seek back / forward 60 s',
  '音量 -5 / +5': 'Volume -5 / +5', '静音': 'Mute', '逐帧前进 / 后退': 'Frame forward / back',
  'A-B 循环（A 点 → B 点 → 清除）': 'A-B loop (set A → set B → clear)',
  '下一个 / 上一个': 'Next / Previous', '同目录下一个 / 上一个视频': 'Next / previous video in the same folder',
  '鼠标滚轮': 'Mouse wheel', '在画面上滚动调节音量': 'Scroll over the video to adjust volume',
  '显示 / 隐藏 mpv 信息面板': 'Show / hide the mpv stats panel',
  '文件与网络': 'File & network', '打开文件': 'Open file', '添加文件到播放列表': 'Add files to playlist',
  '添加网络地址到播放列表': 'Add network URL to playlist', '拖放文件': 'Drag & drop files',
  '播放媒体 / 挂载字幕或 XML 弹幕': 'Play media / attach subtitles or XML danmaku',
  '画面与字幕': 'Video & subtitles', '切换全屏': 'Toggle fullscreen',
  '退出全屏 / 关闭侧边面板': 'Exit fullscreen / close side panel', '截图当前画面': 'Take a screenshot',
  '复制当前画面到剪贴板': 'Copy current frame to clipboard', '开关 B站 XML 弹幕': 'Toggle Bilibili XML danmaku',
  '窗口与其它': 'Window & others', '打开设置': 'Open settings',
  '显示 / 隐藏快捷键面板': 'Show / hide shortcuts', '退出播放器': 'Quit player',
  '重新加载 input.conf': 'Reload input.conf',
  // v1.11.0 网络存储（NAS / WebDAV）
  '网络存储 (NAS)': 'Network storage (NAS)',
  '网络存储 (NAS)…': 'Network storage (NAS)…',
  '网络存储': 'Network storage',
  '已保存的存储': 'Saved storage',
  '添加存储': 'Add storage',
  '添加 WebDAV': 'Add WebDAV',
  '添加 SMB': 'Add SMB',
  '没有保存的存储': 'No saved storage',
  '点击左侧「添加」保存 NAS 地址，即可浏览并播放视频、音频': 'Click "Add" to save a NAS address, then browse and play videos and audio',
  '支持 SMB（Windows 共享）与 WebDAV（含 HTTPS）': 'Supports SMB (Windows shares) and WebDAV (including HTTPS)',
  '密码使用系统 DPAPI 加密保存 · 仅本机可解密': 'Passwords are encrypted with system DPAPI · decryptable only on this device',
  '名称': 'Name',
  '类型': 'Type',
  '服务器地址': 'Server URL',
  '服务器': 'Server',
  '共享名': 'Share name',
  '起始目录（可选）': 'Start folder (optional)',
  '用户名（可选）': 'Username (optional)',
  '密码（可选）': 'Password (optional)',
  '留空表示不修改已保存的密码': 'Leave blank to keep the saved password',
  '留空表示不需要密码': 'Leave blank if no password is required',
  '清除已保存的密码': 'Clear saved password',
  '允许自签名 HTTPS 证书': 'Allow self-signed HTTPS certificate',
  '名称（可选）': 'Name (optional)',
  '例如：家里的 NAS': 'e.g. Home NAS',
  '例如：https://nas.example.com:5006 或 http://192.168.1.10:5005/dav': 'e.g. https://nas.example.com:5006 or http://192.168.1.10:5005/dav',
  '服务器 IP 或主机名，例如 192.168.1.10': 'Server IP or hostname, e.g. 192.168.1.10',
  '共享名，例如 video、homes、homes/电影': 'Share name, e.g. video, homes',
  '例如：Movies 或 电影/动画（留空为共享根目录）': 'e.g. Movies (leave blank for share root)',
  '编辑存储': 'Edit storage',
  '新建存储': 'New storage',
  '测试连接': 'Test connection',
  '测试中…': 'Testing…',
  '保存': 'Save',
  '保存中…': 'Saving…',
  '取消': 'Cancel',
  '删除': 'Delete',
  '确认删除？': 'Confirm delete?',
  '返回': 'Back',
  '上级': 'Up',
  '刷新': 'Refresh',
  '播放全部': 'Play all',
  '全部加入列表': 'Add all to playlist',
  '返回上级目录': 'Go to parent folder',
  '播放此文件夹': 'Play this folder',
  '把此文件夹全部加入播放列表': 'Add all files in this folder to playlist',
  '加载中…': 'Loading…',
  '正在加载目录…': 'Loading folder…',
  '此文件夹为空': 'This folder is empty',
  '没有可显示的视频或音频文件（仅隐藏不支持的文件）': 'No supported video or audio files here (unsupported files are hidden)',
  '点击文件夹进入，点击媒体文件直接播放': 'Click a folder to open, click a media file to play',
  '重试': 'Retry',
  '连接成功': 'Connection successful',
  '连接成功，根目录发现': 'Connected. Root folder has',
  '个项目': 'items',
  '已保存存储': 'Storage saved',
  '已删除存储': 'Storage deleted',
  '正在测试连接…': 'Testing connection…',
  '正在保存…': 'Saving…',
  '正在删除…': 'Deleting…',
  '开始播放': 'Playing',
  '已加入播放列表': 'Added to playlist',
  '已添加': 'Added',
  '项到播放列表': 'items to playlist',
  '正在播放': 'Now playing',
  '文件夹为空': 'Folder is empty',
  '此文件夹没有可播放的音视频文件': 'No playable media in this folder',
  '保存失败': 'Save failed',
  '删除失败': 'Delete failed',
  '播放失败': 'Playback failed',
  '加载失败': 'Load failed',
  'SMB': 'SMB',
  'WebDAV': 'WebDAV',
  '文件夹': 'Folder',
  '视频': 'Video',
  '音频': 'Audio',
  '添加到此文件夹的播放列表': 'Add to playlist',
  '播放此文件夹（替换当前列表）': 'Play this folder (replace playlist)',
  '将此文件夹加入播放列表': 'Add this folder to playlist',
  '加入播放列表': 'Add to playlist',
  '未知错误': 'Unknown error',
  '例如：video、homes': 'e.g. video, homes',
  '留空表示不修改': 'Leave blank to keep current',
  '网络存储 - MPV-Q': 'Network storage - MPV-Q',
  'SMB 服务器': 'SMB server',
  'WebDAV 地址': 'WebDAV URL',
  '添加': 'Add',
  '播放文件': 'Play',
  '连接失败': 'Connection failed',
  '没有可显示的视频或音频文件': 'No video or audio files to show',
  '支持 SMB（Windows 共享）与 WebDAV（含 HTTPS）。保存固定地址后，可像手机播放器一样浏览目录并直接播放视频、音频文件。':
    'Supports SMB (Windows shares) and WebDAV (including HTTPS). Save an address once, then browse folders and play videos or audio just like a mobile player.',
  '填写 WebDAV 根地址，可包含路径（如 /dav）；地址中若带有 user:pass@ 会自动拆分保存为用户名和密码':
    'WebDAV root URL, may include a path (e.g. /dav); user:pass@ in the URL is split into username and password automatically',
  // 主进程返回的网络存储错误提示
  '请填写 WebDAV 服务器地址': 'Enter the WebDAV server URL',
  'WebDAV 地址格式不正确': 'Invalid WebDAV URL',
  'WebDAV 地址只支持 http:// 或 https://': 'WebDAV URL must start with http:// or https://',
  '请填写 SMB 共享名（例如 video、homes，不含斜杠）': 'Enter the SMB share name (e.g. video, homes; no slashes)',
  'SMB 服务器只填写主机名或 IP（例如 192.168.1.10 或 nas.local）': 'Enter only the SMB host name or IP (e.g. 192.168.1.10 or nas.local)',
  '该网络存储已被删除，请重新选择': 'This storage was deleted; please choose another',
  '不是支持的音视频文件': 'Not a supported audio/video file',
  '当前文件夹没有可播放的音视频文件': 'No playable audio/video files in this folder',
  '路径无效': 'Invalid path',
  '请选择要播放的文件': 'Choose a file to play',
  'HTTPS 证书校验失败（自签名证书请在编辑存储时勾选“允许自签名证书”）': 'HTTPS certificate check failed (tick "Allow self-signed HTTPS certificate" when editing this storage)',
  '无法解析 WebDAV 服务器地址，请检查地址是否正确': 'Cannot resolve the WebDAV server; check the URL',
  'WebDAV 服务器拒绝连接，请检查地址、端口与服务是否开启': 'WebDAV server refused the connection; check the URL, port and service',
  '连接超时': 'Connection timed out',
  'WebDAV 认证失败（用户名或密码错误，或该账号没有访问权限）': 'WebDAV authentication failed (wrong username/password or no permission)',
  'WebDAV 路径不存在或已被移动': 'WebDAV path does not exist or was moved',
  '该地址不支持 WebDAV 目录浏览（PROPFIND 被拒绝），请确认填写的是 WebDAV 根地址': 'This URL does not allow WebDAV browsing (PROPFIND rejected); check that it is the WebDAV root',
  'WebDAV 连接被服务器重置，请稍后重试': 'WebDAV connection was reset by the server; try again later',
  '无法访问 WebDAV 服务器，请检查网络连接': 'Cannot reach the WebDAV server; check the network',
  '连接 WebDAV 服务器超时，请检查地址与网络': 'Connecting to the WebDAV server timed out; check the URL and network',
  '访问 SMB 共享超时，请检查网络连接': 'Accessing the SMB share timed out; check the network',
  '路径不存在，或 SMB 共享无法访问（请检查共享名是否正确）': 'Path not found, or SMB share unavailable (check the share name)',
  '无权访问该 SMB 共享（请检查用户名、密码或共享权限）': 'No permission to access this SMB share (check username, password and share permissions)',
  'SMB 用户名或密码错误，或该账号没有访问权限': 'Wrong SMB username/password, or the account has no access',
  '找不到 SMB 服务器或共享名（请检查地址、共享名与网络）': 'SMB server or share not found (check address, share name and network)',
  'SMB 服务器不允许来宾访问，请填写用户名和密码': 'The SMB server does not allow guest access; enter a username and password',
  'SMB 服务器正忙，请稍后重试': 'SMB server is busy; try again later',
  '无法连接到 SMB 服务器（请检查服务器地址、共享名与网络连接）': 'Cannot connect to the SMB server (check address, share name and network)',
  'SMB 连接被中断或网络不可达，请检查网络': 'SMB connection interrupted or network unreachable; check the network',
  '连接 SMB 服务器超时，请检查地址与网络': 'Connecting to the SMB server timed out; check the address and network'
};

const PREFIX_KEYS = Object.keys(EN).filter(k => /[:：（(]$/.test(k)).sort((a, b) => b.length - a.length);

let current = 'zh-CN';
try { current = localStorage.getItem('mpvq.language') || 'zh-CN'; } catch (e) { /* ignore */ }

function translateString(value) {
  if (current === 'zh-CN' || typeof value !== 'string' || !value) return value;
  if (EN[value] !== undefined) return EN[value];
  const trimmed = value.trim();
  if (EN[trimmed] !== undefined) {
    const at = value.indexOf(trimmed);
    return value.slice(0, at) + EN[trimmed] + value.slice(at + trimmed.length);
  }
  for (const key of PREFIX_KEYS) {
    if (trimmed.startsWith(key)) return value.replace(key, EN[key]);
  }
  return value;
}

let observer = null;

/** 执行翻译并丢弃本次翻译自身引起的 DOM 变更记录，避免“译文被当成新原文”。 */
function runApply(root) {
  applyI18n(root);
  if (observer) { try { observer.takeRecords(); } catch (e) { /* ignore */ } }
}

function applyI18n(root) {
  if (!root || !document.createTreeWalker) return;
  // 文本节点作为根时（动态设值）直接处理它自己；元素作为根时遍历其子树。
  const walkerRoot = root.nodeType === 3 ? (root.parentElement || root) : root;
  const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const tag = node.parentElement && node.parentElement.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE') return NodeFilter.FILTER_REJECT;
      if (root.nodeType === 3 && node !== root) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.__i18nOriginal === undefined) node.__i18nOriginal = node.nodeValue;
    const next = translateString(node.__i18nOriginal);
    if (next !== node.nodeValue) node.nodeValue = next;
  }
  if (walkerRoot.querySelectorAll) {
    // 根节点可能是 document（nodeType 9）或 Element（1），两种都要遍历到所有元素，否则属性翻译会整体失效。
    const els = walkerRoot.nodeType === 1 ? [walkerRoot, ...walkerRoot.querySelectorAll('*')] : [...walkerRoot.querySelectorAll('*')];
    for (const el of els) {
      if (!el.__i18nAttrs) el.__i18nAttrs = {};
      for (const attr of ['title', 'placeholder', 'aria-label']) {
        const original = el.__i18nAttrs[attr] === undefined ? el.getAttribute(attr) : el.__i18nAttrs[attr];
        if (original === null || original === undefined) continue;
        el.__i18nAttrs[attr] = original;
        const next = translateString(original);
        // 必须和当前 DOM 属性比较；切回中文时 next 与原文相同，但当前仍是英文。
        if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
      }
    }
  }
}

function setLanguage(lang, persist) {
  current = lang === 'en-US' ? 'en-US' : 'zh-CN';
  if (persist !== false) {
    try { localStorage.setItem('mpvq.language', current); } catch (e) { /* ignore */ }
  }
  document.documentElement.lang = current;
  runApply(document);
  window.dispatchEvent(new CustomEvent('mpvq:languagechange', { detail: { language: current } }));
}

window.i18n = {
  get language() { return current; },
  setLanguage,
  apply: applyI18n,
  // 动态插入一批 DOM 后立即翻译，并丢弃本次翻译产生的 mutation 记录，
  // 避免 MutationObserver 把刚翻译好的英文误记为“新的原文”（导致切回中文失效）。
  applyNow: runApply,
  t: key => translateString(key)
};
window.t = key => translateString(key);

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => applyI18n(document));
} else {
  applyI18n(document);
}

observer = new MutationObserver(mutations => {
  // 队列里有外部改动时，批量收集受影响的节点后统一重译一次，避免高频 setText 引起重复遍历。
  const roots = new Set();
  for (const m of mutations) {
    if (m.type === 'childList') {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1) roots.add(node);
        else if (node.nodeType === 3 && node.parentElement) {
          // JS 重新设置了文本（如状态栏）：把它当作新的原文，再翻译成当前语言。
          node.__i18nOriginal = node.nodeValue;
          roots.add(node.parentElement);
        }
      }
    } else if (m.type === 'characterData' && m.target.nodeType === 3 && m.target.parentElement) {
      m.target.__i18nOriginal = m.target.nodeValue;
      roots.add(m.target.parentElement);
    }
  }
  for (const root of roots) {
    if (root && root.isConnected !== false) runApply(root);
  }
});
observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

/**
 * 应用主题强调色（写入 --accent 及由它派生的柔和/光晕变量）。
 * 主窗口与设置窗口共用，保证改色后两处同步生效。
 */
window.applyAccentColor = function applyAccentColor(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const style = document.documentElement.style;
  style.setProperty('--accent', '#' + m[1]);
  style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
  style.setProperty('--accent-glow', `rgba(${r}, ${g}, ${b}, 0.55)`);
};
