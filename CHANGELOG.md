# 更新日志（CHANGELOG）

本文件记录 MPV-Q 各版本的功能与修复，详细代码变更可通过 `git log` 与 GitHub Releases 查看。
更新历史也会在播放器「设置 → 关于 → 更新历史」中展示（自动更新时记录）。

## v1.17.1 — 更新请求改用 Electron 系统网络栈，修复自签名证书链与系统代理不生效

### 修复

- **检查更新报 `self signed certificate in certificate chain`**：更新模块此前使用 Node.js `https.request`，它不读取 Windows 系统根证书，也不跟随系统代理/PAC；在校园网、公司网络或代理软件对 HTTPS 做中间证书注入时，浏览器和 Release 下载正常但检查更新会因自签名证书链失败。现在 Electron 主进程内的检查更新与下载全部改用 Chromium `net.fetch`（系统证书库 + 系统代理/PAC），纯 Node 测试环境仍保留原 `https` 实现。
- **下载链路支持系统网络栈**：更新包下载同样改走 `net.fetch` 流式写入磁盘，带 30 秒无数据空闲超时（有数据到达即重置，不会误杀大文件慢速下载）与大小/重定向校验。

### 验证

- `verify-update` 30/30 通过。
- Electron 主进程实测生产 `update-manifest.json` 地址检查更新成功（解析到 v1.17.0 清单），并实测 `net.fetch` 重定向下载 30KB 文件校验通过。

## v1.17.0 — 更新检查改走 Release 下载域名静态清单（无需访问 GitHub API/页面）

### 新特性与修复

- **国内网络无法访问 GitHub API/页面时仍可检测更新**：此前检查更新依赖 `api.github.com/repos/.../releases/latest`，页面和 API 不通就会直接失败，即使 Release 附件下载域名实际可连通。现在每个 Release 会附带同名静态文件 `update-manifest.json`，客户端请求 `https://github.com/GreatDick/MPV-Q/releases/latest/download/update-manifest.json`（由 GitHub 重定向到最新正式版附件），从清单读取版本、各架构 zip 的大小、SHA-256 与下载地址；下载地址使用相对路径解析，只走 Release 下载链路，不访问 API 和 HTML 页面。清单不可用时自动回退原 GitHub API 链路。
- **构建自动生成更新清单**：`scripts/build.js` 在打包完成后生成 `dist/update-manifest.json`，包含版本、发布日期、更新说明、x64/x86 包大小与 SHA-256，发布时随 Release 一并上传，后续版本无需手工维护。
- **首次升级说明**：v1.16.9 及更早版本仍使用旧的 API 检查逻辑，需要手动下载一次 `MPV-Q-1.17.0-win-x64.zip` 覆盖升级（或从 Release 页面下载）；升级到 v1.17.0 后，后续检查更新不再依赖 GitHub API。

### 验证

- `verify-update` 新增「无 GitHub API 时通过 Releases 静态清单检查更新」及「清单不可用时自动回退 API」用例，并继续覆盖检查更新失败时设置窗口保持打开。

## v1.16.9 — 修复检查更新失败时弹窗抢焦点导致设置窗口像被自动关闭

### 修复

- **检查更新失败会自动关闭/遮挡设置菜单**：设置页「检查更新」失败时，主进程此前会以主窗口为父窗口弹出阻塞式原生警告框，抢走焦点并把独立的设置窗口压到后面，看起来像设置窗口被自动关闭；同时还会广播通用的 `error` 事件，被关于页误当成下载/安装失败。现在检查失败不再弹出原生模态框，也不再广播下载/安装失败事件，而是由设置页在「关于」页内联显示「检查失败: 原因」，设置窗口保持打开与焦点。
- **重复点击检查更新**：检查进行中禁用「检查更新」按钮，完成后恢复可用，避免并发重复请求。

### 验证

- 新增 `verify-update` 回归：模拟更新接口 500，确认设置窗口保持打开、关于页内联显示「检查失败」且按钮恢复可用；`verify-update` 28/28 通过。

## v1.16.8 — 系统性审计修复（更新替换残留清理、临时缓存、子进程异常与未处理 Promise）

### 修复

- **软件内升级不会清理旧版遗留文件**：`updater-helper` 原先只覆盖新包中存在的文件，不处理旧版本遗留文件，导致从 v1.16.5/v1.16.6 升级到 v1.16.7 后旧的 `resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-ia32` 仍留在硬盘上，Defender/Sophos 可能继续报警。现在替换成功后会清理 `resources/app.asar.unpacked` 下新包已不包含的文件并删除被清空的目录树，同时保留安装目录根部用户自定义文件；清理失败按单个文件忽略，不影响更新本身与回滚。
- **更新暂存状态失效后静默不安装**：启动时若状态为 `staged` 但暂存目录/完成标记已丢失或版本为空，界面此前仍显示已就绪，退出时 helper 却直接跳过安装。现在启动时校验暂存有效性，失效则记录失败历史并提示重新下载。
- **临时更新目录长期残留**：新增启动时更新缓存清理，只保留当前有效 `staged` 对应的暂存目录与 zip，清除旧版本暂存目录、历史版本 zip、`.part` 半截下载，不误删 helper 运行时等其它文件。
- **子进程 `spawn` 失败缺少 `error` 监听**：更新 helper 拉起（主进程退出阶段）、helper 自清理 PowerShell、NAS 删除 SMB 会话三处未监听子进程异步 `error` 事件，文件被拦截/缺失时可能变成主进程未捕获异常。现已全部监听并忽略错误；`launchUpdateHelper` 也改为 spawn 成功后才写入 `installing` 状态，避免同步失败误报“更新中断”。
- **加载字幕/弹幕的外层 `getProperty` 拒绝未捕获**：mpv 恰好在挂载字幕或 XML 弹幕时断连会产生未处理 Promise 拒绝，现在统一捕获并提示失败。

### 验证

- 新增 `verify-update-helper`：20/20 通过，覆盖替换成功后清理 `app.asar.unpacked` 遗留文件与空目录、保留用户根目录文件、失败回滚、状态/历史保留版本号、更新缓存清理。
- 修复 `verify-optimization` 两个受 2 秒测试片片尾 EOF 影响的偶发失败：A-B 循环测试前先回到开头附近，字幕/弹幕测试前暂停并回到开头；单独复跑 43/43 通过。
- 全量回归通过：`verify-update-helper` 20/20、`verify-migration` 11/11、`verify-settings` 31/31、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 16/16、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 8/8、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`verify-resume` 19/19、`test-plugin-loading`、`test-danmaku` 8/8、`verify-play-interactions` 7/7。

## v1.16.7 — 发布包按架构裁剪 koffi 原生模块（规避 Defender 误报）

### 修复

- **x64 发布包夹带未使用的 32 位 koffi 原生模块**：为同时支持 x64/x86 两种安装包，`package.json` 的两个可选依赖都会安装在开发机 `node_modules` 中，而 electron-builder 会把所有已安装的生产依赖一并写入 `app.asar` 并将 `.node` 解包到 `app.asar.unpacked`，导致 x64 包同时带有 `@koromix/koffi-win32-ia32/win32_ia32/koffi.node`（Microsoft Defender 将其报为 `Generic ML PUA`），x86 包也反向夹带 x64 版。现在构建脚本在打包每个架构前会临时移出另一架构的 koffi 目录、打包结束后无条件恢复，因此 x64 包只包含 `koffi-win32-x64`，x86 包只包含 `koffi-win32-ia32`；同时在构建与打包阶段校验目标架构 `koffi.node` 存在且另一架构目录未进入 `app.asar`/`app.asar.unpacked`，异常时直接终止构建。

### 验证

- x64 与 x86 构建均通过 `[verify] koffi 仅保留 x64/ia32 原生模块` 校验；解压检查 x64 ZIP，`koffi` 相关文件仅剩 `koffi-win32-x64` 的 4 个文件，`koffi-win32-ia32` 不再出现在 `app.asar` 与 `app.asar.unpacked` 中；`require('koffi')` 加载正常。
- 全量回归通过：`verify-migration` 11/11、`verify-settings` 31/31、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 16/16、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 8/8、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`verify-resume` 19/19、`test-plugin-loading`、`test-danmaku` 8/8、`verify-play-interactions` 7/7。另修复 `verify-features` 睡眠定时用例偶发失败：播放 2 秒测试片累计等待后恰好到片尾 EOF，现触发定时前先回到 0.5 秒处再播放。

## v1.16.6 — 第六轮深度审计修复（spawn 失败回退、退出收尾、设置页竞态与保存原子性）

### 修复

- **mpv 可执行文件 spawn 失败时无法自动降级/重启**：当 mpv.exe 不存在、损坏或被拦截（`ENOENT`/`EACCES`/`ENOEXEC`），Node 只保证触发 `error` 而不一定触发 `exit`，此前不会进入渲染器降级与内核回退，界面永久停在未就绪并弹出阻塞错误框。现在 `MpvController` 会把启动错误统一收尾为一次退出事件（`error`/`exit` 双触发时去重），主进程不再用同步模态框阻塞回退流程，可正常自动降级、回退内置内核并重试。
- **退出流程竞态与孤儿 mpv 进程**：`before-quit` 在异步收尾期间再次触发时未阻止默认退出，可能跳过续播保存、子进程回收与更新 helper 启动；另外 IPC 尚未连接成功但 mpv 进程仍存活时直接放行退出，会遗留 mpv 子进程占用文件。现在收尾期间重复退出会被拦住直到 `app.exit()`，只要 mpv 进程还活着就统一走 `mpv.quit()` 回收。
- **关闭主窗口时保存窗口位置失败会阻断退出**：设置文件只读或磁盘写满时 `config.save()` 抛异常发生在 `close` 事件最前面，导致窗口无法关闭；现已捕获并继续关闭流程。
- **配置保存失败时内存配置被提前污染**：`ConfigManager.save()` 原先先原地合并修改 `this.settings` 再写文件，写盘失败后 IPC 虽报错但内存里已是未保存的新值；现在在副本上合并、写盘成功后才替换内存状态，`reset()` 同样遵循。保存窗口关不掉的场景因此也恢复可靠。
- **设置页异步渲染竞态**：进入「插件与配置」或「关于」页时需等待 IPC/`mpv-version` 查询（最坏可达 10 秒），若期间用户切回其它设置页，旧响应返回后仍会覆盖当前页 DOM 与草稿状态。现在每次渲染带序号，过期响应一律丢弃；读取失败时在当前页显示错误而不是未处理的 Promise 拒绝。
- **更新提示条按钮无法恢复**：上次更新成功/失败会隐藏「查看更新」按钮，之后再次检查发现新版本时只显示文字未恢复按钮，导致提示条没有可点击入口；现已在展示可用更新时恢复按钮。
- **WebDAV 本机代理连接 ID 未编码**：旧配置/手工配置中若连接 ID 含特殊字符会破坏代理 URL 解析与最近记录还原，现已对代理 URL 中的连接 ID 做 URL 编解码。
- **更新包重定向后旧请求错误误杀新下载**：下载遇到 3xx 重定向时旧请求仍保留 30 秒超时和 error 监听，下载较大文件时可能被旧请求的迟到错误中断；现在重定向时解除旧请求的监听与超时。
- **关于页信息转义**：版本号、mpv 版本与更新历史详情写入 `innerHTML` 前统一 HTML 转义，避免异常字符破坏页面结构。
- **停止播放时播放键短暂仍显示暂停图标**：停止瞬间不再把 `state.pause` 置为 `true`，点击停止后立即显示播放三角。

### 验证

- `verify-migration` 11/11、`verify-settings` 31/31、`verify-optimization` 43/43（批量运行时“窗口置顶开启生效”受桌面焦点时序影响失败一次，单独复跑通过）、`verify-features` 25/25、`verify-ui-polish` 16/16、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 8/8、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`verify-resume` 19/19、`test-plugin-loading`、`test-danmaku` 8/8、`verify-play-interactions` 7/7 全部通过。
- 新增回归覆盖：mpv 可执行文件 spawn 失败（无效 PE 文件）时触发渲染器降级并重试、报告为 `direct3d` 且重试达到上限；设置文件只读时保存报错且内存配置保持原值；设置页「插件与配置 / 关于」异步加载期间快速切回常规页，不会被过期响应覆盖 DOM 或产生草稿。

## v1.16.5 — 第五轮深度审计修复（播放键回退、失效路径保存校验）

### 修复

- **空闲时按播放键/空格仍只尝试最近播放第一条**：v1.16.4 修复了主进程无序号重播回退，但播放器 `openWhenIdle()` 仍在调用时固定传入序号 `0`，导致最新记录被移动/删除后，按空格或播放键直接弹出文件选择框，而不会尝试后面的有效历史。现在改为不传序号，与右键重播共用完整回退逻辑；读取最近记录失败时也会兜底打开文件选择框。
- **历史配置中的失效路径阻塞所有设置保存**：设置保存前的校验会对整个合并结果重新探测截图目录、自定义 mpv 配置目录、外置内核可执行性与 AMD 硬件，如果之前保存的移动盘路径已断开、外置 mpv.exe 被删除或换到无 AMD 显卡的机器，连音量、主题等无关设置都会保存失败。现在仅校验本次实际发生变化的目录/内核/AMD 配置，无关设置可正常保存；修改为新无效路径时仍会拒绝。
- **自定义 mpv 配置目录保存校验补全**：除 `watch_later` 外同时验证 `scripts` 子目录可创建，避免保存后启动阶段才发现目录不可用而回退。

### 验证

- `verify-migration` 11/11、`verify-settings` 30/30、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 15/15、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 7/7、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`test-plugin-loading`、`test-danmaku` 8/8 全部通过。新增回归覆盖：空闲时播放键/空格回退打开后续有效最近记录、历史配置中失效截图目录/外置内核存在时无关设置仍可保存、改为新的无效截图目录仍被拒绝。
- `verify-resume` 18/19：唯一失败项仍为需要窗口置前接收真实双击的用例，受当前无前台窗口远程会话限制。

## v1.16.4 — 第四轮深度审计修复（启动健壮性、空闲追加、片尾播放与最近记录回退）

### 修复

- **截图目录或自定义 mpv 配置目录不可用导致启动崩溃**：当 `settings.json` 中保存的截图目录/自定义 mpv 配置目录指向普通文件或已断开的移动盘/网络盘时，原 `ensureStructure()` 直接创建目录会抛异常导致 `ConfigManager` 启动失败。现在创建失败会安全回落：截图目录依次回落到 `图片\MPV-Q` 与数据目录下 `screenshots`，自定义 mpv 配置目录回落到默认配置目录；保存设置前也会实际校验并拒绝不可用的目录，避免写入坏配置。
- **设置页「重载按键」按钮不生效**：在设置页编辑 `input.conf` 后直接点「重载按键」原先只通知 mpv 重载，未先把编辑内容写入磁盘。现在会先保存 `input.conf` 草稿再重载，新按键立即生效。
- **空闲状态追加到播放列表不会起播**：mpv 在空闲时执行 `loadfile append` 只会把文件放入列表而不会自动播放。现在会在追加前记录空闲状态，追加后自动切到新增的第一项并开始播放，刚启动或停止后「添加到播放列表」立即可见可看。
- **播完后右键菜单「播放」无效**：mpv 在片尾（`keep-open=yes`）处于 `eof-reached=true` 的暂停态，直接 `cycle pause` 只会停在末帧。现在统一复用播放器的恢复播放逻辑（回退到开头并取消暂停）。
- **最近播放最新记录失效时直接失败**：未指定序号的重播（播放键/空格/右键重播）原只尝试最近列表第一条，文件被移动或删除后便提示没有可播放视频。现在会按顺序遍历最近记录，打开第一条仍然有效的文件。
- **播放列表事件异常兜底**：读取 `playlist` 属性失败时不再产生未处理的 Promise 拒绝。

### 验证

- `verify-migration` 11/11、`verify-settings` 27/27、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 15/15、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 7/7、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`test-plugin-loading`、`test-danmaku` 8/8 全部通过；新增回归覆盖异常截图目录启动回落与保存拒绝、自定义 mpv 配置目录损坏回落、设置页重载按键写盘生效、空闲追加自动起播、最近播放首条失效回退。`verify-optimization` 与 `verify-regressions` 在连续批量运行时各出现过一次 CDP 评估超时，单独复跑均全部通过。
- `verify-resume` 18/19：唯一失败项仍为需要窗口置前接收真实双击的「关闭重开后首次双击播放上次文件并从记录位置续播」，受当前无前台窗口远程会话限制；关闭记忆后续播与不写记录等其余 18 项通过。

## v1.16.3 — 第三轮深度审计修复（配置健壮性、续播、播放列表与快捷键重载）

### 修复

- **异常 settings.json 导致启动崩溃**：读取/保存/合并设置时按默认结构清洗字段；`advanced: null`、非法数组或错误类型的数值/布尔值会自动回落默认值，不再在 `ensureStructure()` 访问空对象时崩溃。
- **关闭「记住播放位置」后仍沿用旧续播记录**：运行时同步设置 mpv `resume-playback=false`，关闭记忆后重播旧文件从头开始，不再跳到历史位置。
- **额外 mpv 启动参数不支持带空格引号值**：新增引号感知的参数解析模块 `src/main/args.js`，支持单/双引号、转义引号与 Windows 路径反斜杠，`--osd-font="Comic Sans MS"` 等选项按单个值生效。
- **同一本地文件大小写不同被误判为不同来源**：Windows 下统一路径比较键，修复自动连播下一项/同目录切集在盘符或目录大小写不一致时不触发的问题。
- **移除播放列表末尾当前项后剩余列表被清空**：mpv 进入空闲态时主进程会同步真实 `playlist`，渲染层保留剩余条目且面板仍可点击继续播放；`playlist-pos` 为 `null` 时不再被误判为 0。
- **多显示器下设置/网络地址窗口跑到主屏**：设置窗口与网络地址窗口改为参考主窗口所在显示器的可用工作区并做边界约束。
- **空截图目录覆盖启动参数**：运行时统一使用 `config.getScreenshotDir()` 解析后的目录，与启动参数及「打开截图目录」一致。
- **更新准备失败提示不准确**：检查更新失败或无当前版本安装包时返回真实原因，不再误报「已是最新版本」。
- **字幕加载假成功提示**：批量加载字幕统计成功数量与最后错误；全部失败时提示失败原因，部分成功时显示最后成功加载的文件名。
- **停止/待机后状态残留**：停止时同步清空轨道、视频参数、音频参数与容器帧率缓存，并刷新弹幕按钮状态，避免待机后短暂保留旧按钮状态。
- **Shift+I / 右键「重新载入快捷键与设置」实际不生效**：mpv 0.42 的 `load-input-conf` 必须传入明确文件路径（无参数会报 `invalid parameter`）；`MpvController.reloadConfig()`、主进程重载、内置 `Shift+I` 绑定与 input.conf 默认项均改为显式写入当前配置目录 `input.conf` 的绝对路径（兼容带空格路径），重载后修改的按键立即生效。
- **属性读取容错**：`app:get-props` 对单个属性读取失败回落到 `null`，避免一个可选属性不可用导致整个媒体信息面板或初始化状态读取失败。

### 验证

- `verify-migration` 10/10、`verify-settings` 24/24、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 15/15、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 7/7、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`verify-network` 31/31、`verify-update` 25/25、`test-plugin-loading`、`test-danmaku` 8/8 全部通过；另有控制器与 Electron CDP 探针实测输入配置重载、移除末尾播放项保留列表、续播禁用与设置迁移。
- 受当前无前台窗口远程会话与测试等待时序影响：`verify-resume` 15/19（新增的关闭记忆后续播与不写记录检查通过；双击前台与两处片尾固定等待超时）、`verify-nas` 非 SMB 用例通过（SMB 连接测试项受环境限制未通过）、真实鼠标注入类用例仍无法在此环境把窗口置前。

## v1.16.2 — 第二轮深度审计修复（播放状态、更新器、网络与迁移边界）

### 修复

- **移除当前播放项后状态卡死**：mpv 在播放列表移除当前项时会发出 `end-file reason=stop` 并进入空闲态，旧代码只处理 eof/error，导致视频窗残留、旧标题不消失、播放键无效。现在空闲检查会清空当前文件并通知渲染层回到待机状态，再次点击播放可正常重开。
- **暂停时状态栏误显示「就绪」**：mpv 暂停时 `core-idle` 仍可能为 true；状态判断改为仅未加载或非暂停空闲时才显示「就绪」，暂停时正确显示「已暂停」。
- **自动更新资产版本不匹配**：检查更新时严格匹配当前版本对应的安装包名，避免误挂旧版本 zip 造成反复误报更新。
- **更新请求重定向健壮性**：支持相对 `Location` 重定向并限制 http/https；下载失败时等待写流关闭后清理 `.part` 临时文件。
- **更新准备并发竞态**：增加准备阶段的互斥锁，避免重复触发检查/下载/准备更新。
- **OTA 更新助手失败兜底**：校验子进程启动后是否立即退出；更新成功后清理更早的旧品牌主程序；预期外异常也会写入失败状态并重新拉起现有播放器，避免更新失败后应用不再启动。
- **相对本地路径被误判为 URL**：`video.mp4`、`..\a.mp4` 等已存在的相对路径会先解析为绝对路径，不再被拼成 `https://...` 或返回空串。
- **mpv 属性回调异常防护**：属性回调与事件 emit 中的异常会被捕获并记录，避免单个回调异常中断 IPC 消息处理。
- **旧数据目录迁移优先级**：`MPC-Q` 只剩缓存、`Aurora Player` 才有 `settings.json` 时优先迁移有设置的目录；预建新目录时也会按优先级合并全部旧目录且不覆盖新版文件。
- **WebDAV 重定向后目录解析失败**：解析 `multistatus` 时优先使用实际请求 URL 的路径作为基准，兼容服务端重定向到不同前缀。
- **AMD 滤镜链自愈覆盖不全**：即使滤镜链键未变，也会检查并清理残留的受管 `amf_frc` / `format=d3d11`，避免关闭或切换档位后残留旧滤镜。
- **零散修复**：清空播放时记住播放位置判断统一；删除 NAS 文件失败时提示「删除失败」并补充英文翻译。

### 验证

- `verify-migration` 9/9、`verify-network` 31/31、`verify-update` 25/25、`verify-settings` 22/22、`verify-optimization` 43/43、`verify-features` 25/25、`verify-ui-polish` 15/15、`verify-regressions` 19/19、`verify-external` 39/39、`verify-core-path` 7/7、`verify-hwdec` 6/6、`verify-recovery` 8/8、`verify-amd-frc` 16/16、`verify-nas-recent` 7/7、`verify-nas-webdav` 6/6、`test-plugin-loading`、`test-danmaku` 8/8 全部通过。
- 真实鼠标注入类用例（`verify-play-interactions` 的 4 项、`verify-resume` 的 1 项）仍受当前无前台窗口的远程会话限制，不能把窗口置前；其余断言均通过。

## v1.16.1 — 更名迁移边界修复与回归补强

### 修复

- **预建空目录导致旧数据不迁移**：若 `%APPDATA%\MPV-Q` 在配置加载前已被提前创建（Electron 预建 userData 或上次迁移中断）且还没有 `settings.json`，v1.16.0 会因“新目录已存在”跳过迁移。现在会检测该情况，并把 `%APPDATA%\MPC-Q`（或更早的 `Aurora Player`）中缺失的文件合并复制过来；`force:false` 保证不覆盖新目录已有文件，已有新版 `settings.json` 时也不会拿旧设置覆盖。
- **最近播放 / 续播记录新旧键冲突**：迁移 `mpcq-nas://` 时改为先保留新 scheme 记录、再补入旧记录，同名时新记录优先；`recentFiles` 迁移后去重，避免同一条网络播放出现两次。
- **旧品牌默认路径迁移**：`advanced.screenshotDir` 为旧默认 `Pictures\MPC-Q` / `Pictures\Aurora Player` 时迁移到 `Pictures\MPV-Q`；`advanced.mpvConfigDir` 为旧配置目录时迁移到新的 `%APPDATA%\MPV-Q\mpv`；用户自定义的其它路径保持不变。设置写回判断改为比较整份设置，确保这些迁移会落盘。
- **旧配色迁移常量恢复旧文件头**：`LEGACY_STATS_OPTS_CONTENT` 与 `V154_STATS_OPTS_CONTENT` 的精确匹配头恢复为 `# MPC-Q`（此前更名时被一并改成了 `# MPV-Q`，导致旧默认 `stats.conf` 的精确匹配失效，只靠 `hasOldBlue` 兜底）。现在精确匹配和兜底都正常。
- **新增迁移专项回归**：`scripts/verify-migration.js` 覆盖首次升级、预建空目录合并、已有新设置不被覆盖、Aurora 目录迁移、自定义 `stats.conf` 保留、旧默认配色迁移共 7 项断言。

### 验证

- `verify-migration` 7/7；`verify-settings`、`verify-optimization`、`verify-features`、`verify-external`、`verify-core-path`、`verify-hwdec`、`verify-recovery`、`verify-amd-frc`、`verify-nas-recent`、`verify-nas-webdav`、`verify-network` 等回归全部通过。
- 真实鼠标注入类用例（`verify-play-interactions` 的 4 项、`verify-resume` 的 1 项）在当前无前台窗口的远程会话中无法把窗口置前，属于测试环境限制，并非代码逻辑失败；其余断言均通过。

## v1.16.0 — 项目更名 MPV-Q（MPC-Q → MPV-Q）

### 更名范围

- 应用显示名、窗口标题、关于面板、右键菜单、设置页文案：`MPC-Q` → `MPV-Q`。
- 安装包/免安装包/主程序名：`MPV-Q-<版本>-win-x64.zip` / `win-x86.zip`、`MPV-Q.exe`。
- 包名与构建标识：`mpv-q`、`appId: com.mpvq.player`、`productName: MPV-Q`、更新包/暂存目录/菜单文案同步改名。
- 内置桥接脚本：`mpcq_bridge.lua` → `mpvq_bridge.lua`，user-data 命名空间与 mpv 管道前缀改为 `mpvq`。
- WebDAV 最近播放稳定引用：`mpcq-nas://` → `mpvq-nas://`。
- 自动更新仓库地址：`GreatDick/MPV-Q`（GitHub 仓库同步更名）。

### 兼容与迁移

- **配置目录迁移**：首次启动自动把 `%APPDATA%\MPC-Q`（不存在时再找更早的 `%APPDATA%\Aurora Player`）迁移到 `%APPDATA%\MPV-Q`；同卷优先重命名，失败时递归复制，保留设置、NAS 连接、最近播放、更新历史与 `watch_later` 续播记录。
- **旧 NAS 引用迁移**：读取设置时自动把 `recentFiles` 与 `resumePositions` 中的 `mpcq-nas://...` 转成 `mpvq-nas://...`，旧的 WebDAV 最近播放和续播点仍可命中。
- **旧桥接脚本清理**：启动时删除配置目录 `scripts\mpcq_bridge.lua`（与旧 `aurora_bridge.lua`），避免旧脚本与新脚本重复绑定右键/滚轮。
- **更新兼容**：新版自动更新已指向 `GreatDick/MPV-Q` 和 `MPV-Q-*` 资产名；由于 exe 名从 `MPC-Q.exe` 变为 `MPV-Q.exe`，v1.15.6 及更早版本无法自动跨名称更新，需要手动下载一次 v1.16.0 免安装包覆盖，之后恢复自动更新。
- **顺带修复**：前台窗口为空时（如锁屏/远程会话断开）Win32 鼠标轮询把空 `HWND` 转成 `BigInt` 会抛异常，导致进程内点击/滚轮检测停摆；现在安全返回 `0n` 并记录轮询错误供诊断。

## v1.15.6 — Tab 信息面板配色改为启动参数强制覆盖（彻底避免残留旧配置仍全蓝）

### 修复

- **不再只依赖 `stats.conf` 文件迁移**：v1.15.4 / v1.15.5 依赖精确匹配旧默认文件来升级 `%APPDATA%\MPV-Q\mpv\script-opts\stats.conf`，一旦旧文件被修改/带 BOM/来自其他配置目录或迁移未命中，Tab 信息面板就会继续读取旧的蓝色配色。v1.15.6 起，在启动 mpv 时直接追加：
  - `--osd-border-style=opaque-box`
  - `--script-opts=stats-font_color=8AE0FF,...`（白色粗体标签 + 暖黄色数值 + 浅绿色图表 + 半透明深色底框）
  mpv 命令行 `script-opts` 优先级高于 `stats.conf`，因此无论旧配置是否迁移成功，Tab 面板都会强制使用新配色。
- **旧配色的文件迁移也更宽松**：忽略 UTF-8 BOM，并迁移任何 `font_color` 仍为旧默认蓝色（`FFDC78` / `FFF3D8`）的 `stats.conf`，即使注释或其它字段被改动过。
- **启动参数可观测**：`getRenderStatus()` 返回实际 `startupArgs`，回归脚本会校验强制配色参数确实传入 mpv。

### 验证

- 隔离 APPDATA 写入残留蓝色 `stats.conf`（且故意使用不会被迁移的自定义蓝色）后启动真实应用并截图，确认 Tab 面板仍显示白色标签 + 暖黄色数值 + 深色底框，证明命令行强制覆盖生效。
- `scripts/verify-ui-polish.js`：15/15 通过（新增校验 `startupArgs` 中包含强制配色参数）。

## v1.15.5 — 修正 Tab 信息面板数值颜色（修正误用 RGB 导致的浅蓝色）

### 修复

- **修正 v1.15.4 的 ASS 颜色通道顺序错误**：mpv stats 信息面板的 `font_color` / `plot_color` 使用 ASS 的 **BBGGRR** 顺序，v1.15.4 误按 RGB 填写，`FFF3D8` 实际渲染成了浅蓝色（用户反馈“升级后还是蓝色”）。现在改为：
  - 标签：白色粗体（`#FFFFFF`）；
  - 数值：暖黄色 `#FFE08A`（`8AE0FF`）；
  - 图表：浅绿色 `#8CFFB0`（`B0FF8C`）；
  - 保留深色半透明底框与黑色描边。
- **迁移 v1.15.4 默认配置**：仍为 v1.15.4 默认 `stats.conf` 的用户会自动升级到修正配色；更早的 v1.13 默认配色与用户自定义配色仍按原规则处理（自定义不覆盖）。

### 验证

- 使用隔离 APPDATA 拷贝 v1.15.4 默认配置启动真实应用，确认 `stats.conf` 自动从 `FFF3D8` 迁移到 `8AE0FF`，并截图确认实际渲染为白色标签 + 暖黄色数值 + 深色底框。
- `scripts/verify-ui-polish.js`：15/15 通过（更新断言为修正后的颜色值）。

## v1.15.4 — 提升 Tab 信息面板可读性（标签/数值分色 + 深色底框）

### 改进

- **Tab 信息面板不再整屏同色**：此前所有文字统一使用浅黄色，只靠黑色描边区分，亮画面上很难看清标签与数值。现在通过 `stats.conf` 的 `ass_b1` / `ass_b0` 覆盖粗体样式：**标签用白色粗体、数值用亮青色**，图表改用独立青色与深色底，并配合 mpv `osd-border-style=opaque-box` 的半透明深色底框，在亮/暗画面上都能快速扫读。
- **自动升级旧默认配置**：检测到仍是旧版完全默认的 `stats.conf` 时自动迁移到新配色；用户自行修改过的 `stats.conf` 保持不动。`mpv.conf` 若未设置 `osd-border-style` 则自动追加 `opaque-box`，不会覆盖已有自定义值。

### 验证

- `scripts/verify-ui-polish.js`：15/15 通过（更新断言：白色粗体标签、亮青数值、深色底框与 `osd-border-style=opaque-box`）。
- 使用隔离 APPDATA 拷贝旧默认配置启动真实应用，确认 `stats.conf` 与 `mpv.conf` 自动升级并实际渲染新配色。

## v1.15.3 — 修复停止播放后播放键仍显示暂停图标

### 修复

- **停止播放后播放键恢复为播放三角图标**：此前控制栏播放键直接按 `mpv.pause` 值切换图标，播放中点击「停止」时 `pause` 仍为 `false`，界面虽然回到「就绪」待机状态，按钮却仍显示暂停双竖线。现在待机/无媒体状态（`core-idle` 或未加载媒体）统一显示播放三角，并在 `stop()` 中把暂停状态复位为已暂停，确保点击「停止」后图标立即变回播放键。

### 验证

- `scripts/verify-play-interactions.js` 扩充为 7 项并全部通过：新增“播放中点击停止后，播放键显示播放三角且暂停图标隐藏、状态栏回到就绪”断言。

## v1.15.2 — 修复 AMD 插帧重复叠加（多层 amf_frc）与 NAS 最近播放/续播丢失

### 修复

- **修复 AMD 插帧出现多个 `amf_frc` 导致 4 倍/16 倍叠加**：此前切换文件、硬解状态变化或档位变化重建视频滤镜链时，移除旧 `amf_frc` 的命令错误会被吞掉、状态仍被视为已清空；同时移除顺序把 `format=d3d11` 放在 `amf_frc` 之前，可能使剩余 `amf_frc` 突然收到软件帧而重初始化失败、旧实例残留，之后每轮同步继续追加新实例（用户实测曾叠到 4 个 `amf_frc`，24fps 视频 estimated-vf-fps 达到约 383fps）。现在：
  - 移除受管视频滤镜时严格按 `amf_frc` → `format=d3d11` → 其它滤镜的顺序，并轮询确认 mpv 实际 `vf` 链已清空后才追加新实例；残留时拒绝挂载并在状态卡片报错，绝不再叠加第二个 `amf_frc`；
  - 每次同步都会核对 mpv 实际 `vf` 列表与预期链是否一致（数量/格式/残留检测），发现旧版本遗留的重复实例会在下一次同步自动清理重建；
  - 切换文件（`start-file`）时先撤掉 `amf_frc`，等 `file-loaded` 确认视频轨与硬解方式就绪后再挂载唯一实例，既保留“失败不黑屏”的安全回退，也避免文件切换中途反复拆装造成状态漂移；
  - 增加“未受播放器管理的 `amf_frc`（如手写在 mpv.conf 中）”冲突检测，拒绝在其旁边再叠实例。
- **修复停止/重新打开后无法记忆上次播放的视频与位置（NAS / SMB / WebDAV）**：此前 `file-loaded` 特意把 SMB UNC 与 WebDAV 代理地址全部排除出「最近播放」，导致 NAS 视频停止或重启后最近列表为空，自然也无法一键重播与续播；WebDAV 每次启动的本机代理端口/令牌都会变化，单靠 mpv `watch_later` 也无法跨重启恢复位置。现在：
  - SMB UNC 路径写入最近播放；WebDAV 保存 `mpvq-nas://<连接ID>/<相对路径>` 稳定引用（不保存临时端口/随机令牌），重播时自动通过已保存连接重建有效地址，右键「最近播放」显示解码后的文件名；
  - 重播最近播放（按钮、右键菜单、空闲双击、空格播放）支持解析 NAS 条目，SMB 会自动恢复 `net use` 凭据会话，WebDAV 会重新生成代理地址并校验文件是否存在；
  - 新增网络存储稳定续播位置记录（`settings.json` 的 `playback.resumePositions`，最多 100 条）：停止、关闭窗口、退出以及播到片尾都会正确保存/清除；重启后重播 NAS 文件即使代理地址变化也能回到上次停止位置；
  - 设置窗口保存不再覆盖/清除主进程维护的 `recentFiles` 与 `resumePositions`。

### 验证

- 新增 `scripts/verify-nas-recent.js`（7/7）：在隔离 APPDATA、真实 Electron + mpv 下用本机 UNC 路径验证 NAS 写入最近播放、停止保留、停止后重播续播、关闭重启后仍记得文件并回到上次位置。
- 新增 `scripts/verify-nas-webdav.js`（6/6）：内置最小 WebDAV 服务，验证只保存 `mpvq-nas://` 稳定引用、不泄露临时代理地址、停止写稳定续播位置、关闭重启后重建代理地址并恢复进度。
- `scripts/verify-amd-frc.js` 扩充为 16 项并全部通过：新增“重复加载/切换文件后最多一个 amf_frc 实例”“更改档位后仍只有一个 amf_frc 实例”断言。
- 回归：`verify-external` 39/39、`verify-settings` 22/22、`verify-hwdec` 6/6、`verify-regressions` 19/19、`verify-ui-polish` 15/15、`verify-recovery` 8/8、`verify-resume` 17/17。
- 说明：开发机仍无真实 AMD 驱动，重复 `amf_frc` 的“生效中”路径需在 RX 9070 机器上用最新版本确认；测试已断言重复加载/切档位后实际 `vf` 中最多只出现一个 `amf_frc`，成功状态下必须恰好为 1 个。

## v1.15.1 — 修复 AMD AFMF 在混合显卡机器上选错适配器 / 错误被吞的问题

### 修复

- **改用 mpv 自己的 DXGI 枚举选择 AMD 适配器**：此前通过 PowerShell/WMI 读取 `Win32_VideoController.Name` 再拼 `--d3d11-adapter=<名称>`；WMI 名称常与 DXGI description 不完全一致（如 `AMD Radeon(TM) RX ...` 的显示名差异），或 PowerShell 受编码/策略影响时，混合显卡机器（AMD 核显 + 其他独显）会选错适配器、启动参数无效或被误判为没有 AMD 驱动。现在直接调用 `mpv --d3d11-adapter=help` 读取 mpv 实际能用的 DXGI 适配器（按 vendor `0x1002` 识别 AMD），用与 `--d3d11-adapter` 完全一致的 description；多块 AMD 显卡时优先选 RX / Radeon PRO 独显。
- **展示 amf_frc 初始化失败的真实原因**：启用 AFMF 时让 mpv 把警告/错误写入 `%APPDATA%\MPV-Q\mpv-amdfrc.log`，失败回退时读取日志中的真实错误（例如 `amf_frc: Failed to load AMF library`、`Creating filter 'amf_frc' failed`），状态卡片和 toast 不再只有通用提示，并给出对应处理建议：缺少 `amfrt64.dll` 需安装完整 Radeon Software / Adrenalin；驱动/显卡不支持或 D3D11 初始化失败需检查显卡型号与驱动。
- **状态卡片展示 mpv 实际可见的适配器列表**：未检测到 AMD 驱动时直接列出 mpv D3D11 能看到的适配器（如 `Microsoft Basic Render Driver`），并说明 AFMF 需要 Windows 10/11、支持 AFMF 的较新 AMD 显卡（RX 6000/7000/9000 等）与完整 AMD 驱动；检测到 RX 400/500/5000、Vega 等老型号时给出非阻塞提示。
- **修复首次添加 amf_frc 时误判帧格式的竞态**：此前在 `hwdec-current` 尚未确定时默认按硬件直通处理，若实际仍是软件帧会因缺少 `format=d3d11` 而报 `autoconvert: Failed to create HW uploader`。现在只有确认 `hwdec-current=d3d11va` 才走直通，其余情况一律先用 `format=d3d11` 上传；`hwdec-current` 之后变为 `d3d11va` 时会自动重同步切回直通。
- **切换外部 mpv 内核后强制重新检测显卡**：保存设置校验 AMD 插帧时按候选内核路径重新枚举 DXGI，避免沿用旧内核缓存结果。

### 验证

- `scripts/verify-amd-frc.js` 更新为 14 项并全部通过：新增「mpv DXGI 枚举拿到真实适配器列表」「失败原因包含 mpv 日志中的真实底层错误」断言；模拟 AMD 环境仍验证 D3D11 启动参数、失败自动回退有画面且不残留 `amf_frc`、配置持久化。
- 回归：`verify-external` 39/39、`verify-settings` 22/22、`verify-hwdec` 6/6、`verify-regressions` 19/19、`verify-ui-polish` 15/15。
- 说明：本机仍只有 Microsoft 基本显示适配器（无真实 AMD 驱动），真实 AMD 显卡上的 AFMF 成功路径需要用户在 AMD 机器上实测确认；如仍失败，状态卡片现在会直接显示 mpv 报出的底层原因。

## v1.15.0 — 新增 AMD 显卡插帧（AFMF / amf_frc），拒绝“设置了没用”的假开关

### 新增功能

- **设置 → 画面 → AMD 显卡插帧（AFMF）**：接入 mpv 0.42 内置的 `amf_frc` 滤镜调用 AMD Fluid Motion Frames 生成中间帧。提供启用开关、质量档位（`auto` / `low` / `high` / `super`）、运动搜索模式（`native` / `performance`）、低置信度帧混合（`fallback`）与左上角 AFMF 指示器（`indicator`），配置持久化到 `settings.json` 并在启动时生成 `mpv.conf` 对应项。
- **自动搭建 AFMF 所需的 D3D11 管线**：启用后自动切到 `vo=gpu-next` + `gpu-api=d3d11` + `gpu-context=d3d11` + `gpu-hwdec-interop=d3d11va`，驱动硬解使用 `hwdec=d3d11va`；如果用户把「硬件解码」设为「关闭」，则自动改走 `format=d3d11, amf_frc` 的软件帧上传路径。混合显卡机器会通过 `--d3d11-adapter` 指定检测到的 AMD 显卡。保存后自动热重启 mpv，保留当前文件与播放进度。
- **“画面”页新增 AMD 插帧状态卡片**：分别显示「AMD 显卡 / 驱动」「插帧滤镜」「当前状态」「滤镜后帧率」。可直接看到是否检测到真实 AMD 驱动、mpv 是否带 `amf_frc`、插帧是否已生效或失败原因；过滤后的 `estimated-vf-fps` 高于源帧率即说明补帧生效，也可开启指示器观察左上角闪烁方块。

### 修复与稳健性

- **不再出现“改了没用”的假开关**：启用前检测真实 AMD 显卡驱动与内核 `amf_frc` 支持。若当前系统只有 Microsoft 基本显示适配器（如 Windows Server / 虚拟机 / 远程桌面，或未安装 Radeon Software / Adrenalin），保存会被拒绝并明确说明原因，不会写入一个不生效的 `enabled=true`。注意：AMD AFMF 还需要支持的 AMD GPU（如 RDNA2 及以上的 RX 6000/7000/9000 系列等），老 GCN 显卡或 Windows Server 环境无法使用；它不同于旧版 DirectShow 的 Bluesky 插帧。
- **修复手写 `amf_frc` 导致播放无画面的隐患**：空闲时把 `amf_frc` 挂在滤镜链上，初始化要推迟到首帧；若本机无 AMF 驱动接口，mpv 会直接丢弃视频轨（表现为有进度但无画面）。现在会拒绝在外部「视频滤镜链」里手动填写 `amf_frc`，并引导使用专用开关。
- **运行时安全回退**：`amf_frc` 只在视频文件加载完成、视频轨和硬解状态确定后再动态追加；初始化失败会立即回滚到只有外部滤镜的正常链路并提示，不会黑屏。重建包含 `amf_frc` 的滤镜链时先移除旧的 `amf_frc` / `format=d3d11` 再追加，避免瞬时双实例导致帧率叠倍或初始化失败；硬解状态变化（例如回退软解）会自动重建为正确的帧格式路径。
- **外部滤镜校验不再打扰当前播放链**：保存前校验改为临时挂载并移除测试标签，校验失败不会影响正在运行的滤镜链；顺带保留用户 `mpv.conf` 中的基础滤镜。

### 验证

- 新增 `scripts/verify-amd-frc.js`（12 项全部通过，隔离 APPDATA，真实启动 Electron + mpv，同时覆盖普通环境与 `MPVQ_TEST_FAKE_AMD` 模拟 AMD 环境）：渲染状态字段与随包 mpv 的 `amf_frc` 检测；无 AMD 驱动时拒绝启用并说明原因；拒绝手写 `amf_frc`；设置页开关/档位/状态卡片；模拟环境保存完整设置；启动参数强制 `gpu-next + d3d11 + d3d11va`；`amf_frc` 初始化失败自动回退后视频有画面、不残留滤镜；滤镜参数正确拼接；关闭后恢复默认渲染配置；重启后配置持久化。
- 回归：`verify-external` 39/39、`verify-settings` 22/22、`verify-regressions` 19/19、`verify-hwdec` 6/6。

## v1.14.1 — 修复右键「硬件解码」菜单显示与实际设置不一致

### 修复的 Bug

- **右键「画面 → 硬件解码」不再显示假勾选**：此前菜单用 mpv 的实时属性 `hwdec-current` 决定单选勾选；当本机没有可用硬件解码器（例如只有 Microsoft 基础显示适配器）时，`hwdec-current` 恒为 `no`，即使配置里保存的是 `auto`、`d3d11va` 等，菜单也永远勾在「关闭」，让用户误以为设置无效。现在勾选值改为配置中已保存的 `hwdec`，菜单顶部另列一行只读的「当前实际：no（软件解码）」 / 实际硬件解码器，把「已保存设置」和「当前生效值」分开显示。
- **右键切换硬件解码会真正持久化并重建播放属性**：此前菜单只对 mpv 发 `set_property hwdec`，不写设置文件，重启后回退旧值，也不刷新设置窗口/渲染状态。现在统一调用配置保存接口 `setSettings({ video: { hwdec } })`，同步更新播放器状态、写入 `settings.json` 与 `mpv.conf`、应用到 mpv，并刷新「当前渲染状态」；重启后菜单勾选与配置保持一致。选项补齐为与设置页一致的 10 项（`no` / `auto` / `auto-safe` / `auto-copy` / `d3d11va` / `d3d11va-copy` / `dxva2` / `nvdec` / `nvdec-copy` / `cuda`）。
- **区分「设置未生效」与「硬件解码不可用」**：本机无可用硬件解码器时，选择 `auto` 等选项会提示已保存设置、但当前设备仍使用软件解码，避免继续误判为假设置；设置页的下拉说明也补充了「实际值可能因显卡/驱动支持而不同」。切换解码器过程中保持当前视频与画面输出，不会中断播放或隐藏视频窗口。

### 验证

- 新增 `scripts/verify-hwdec.js`（6 项全部通过，隔离 APPDATA，真实启动 Electron + mpv）：保存值 `auto` 时菜单只勾选「自动」而非「关闭」；菜单显示实际状态行与 10 个选项；右键切到 `d3d11va` 同时写入配置与 mpv 且菜单勾选更新；切换后视频窗口仍可见且 `vo-configured=true`；连续切到 `auto-safe` 只勾选该项；重启后仍保持 `auto-safe` 且菜单与配置一致。
- 回归：`verify-settings` 22/22、`verify-ui-polish` 15/15。

## v1.14.0 — 外部播放内核路径选择，明确解码器 / 渲染器能力边界

### 新增与改进

- **可浏览选择外置 mpv.exe 播放内核**：设置 → 扩展新增「外部播放内核（可选）」分组，提供「外置 mpv.exe 路径」输入框与「选择…」系统文件选择按钮（仅筛选 `.exe`）。留空使用随包内置 mpv；保存前会检查该文件存在、为绝对路径的 `.exe`，并实际执行 `mpv --no-config --version` 校验其有效性；无效或非 mpv 程序会被拒绝保存且不污染配置。保存合法路径后自动热重启 mpv 内核并保留当前文件、播放进度与暂停状态，无需退出整个播放器。
- **外置内核启动失败自动回退内置内核**：如果外置 mpv.exe 能通过 `--version` 校验但实际无法创建视频输出（或在本机三种渲染模式均启动失败），主进程会自动临时回退到随包内置 mpv，恢复当前播放并提示；点击「重新应用渲染器」或修改内核/渲染器设置后会再次尝试所配置的外置内核。
- **渲染状态卡片增加「播放内核」**：显示当前实际运行的是内置内核还是外置内核路径，以及是否处于外置失败回退状态。
- **澄清解码器 / 渲染器不能直接选路径的原因**：界面文案与分组标题将「外部解码器」「外部渲染器」改为「解码器优先级（mpv 内置）」「渲染器驱动（mpv 内置）」并明确说明：mpv 的解码器和渲染器是内核内置的解码器/视频输出驱动名称，不是可选择的 `.dll`/`.exe` 路径，也不能加载 madVR、LAV 等 DirectShow 组件；如需使用其他解码器或渲染器，请选择包含它们的 mpv.exe 内核（或自行编译的 mpv 构建），而不是让播放器加载独立 DLL/EXE。
- 设置页与主进程新增安全文件选择接口 `app:choose-file`（校验标题长度与扩展名过滤器白名单），preload 暴露 `chooseFile(title, filters)`。

### 验证

- 新增 `scripts/verify-core-path.js`（7 项全部通过，隔离 APPDATA，真实启动 Electron + mpv）：扩展页存在路径输入与唯一浏览按钮且 `chooseFile` 可用、页面明确说明 DLL/EXE 限制、不存在路径与非 mpv 程序被拒绝、独立目录中的合法外置 mpv.exe 热切换成功并保持播放进度、清空路径恢复内置内核、伪造「只响应 --version」的坏外置内核启动失败后自动回退内置内核并恢复播放。
- 回归：`verify-external` 39/39、`verify-regressions` 19/19、`verify-ui-polish` 15/15。

## v1.13.0 — 渲染器容错与显示修复、续播点保存、稳定性回归

### 修复的 Bug

- **设置 GPU 渲染器后黑屏无画面**：此前所选 `--gpu-api` / `--gpu-context`（如 Vulkan/winvk）在当前显卡或驱动不可用时，mpv 会直接退出，界面只剩空视频区且没有提示。现在主进程记录当前渲染模式（`configured / safe / direct3d`），启动阶段如 mpv 快速失败会自动按 `gpu-next + 自动` → `direct3d` 顺序回退到可用后端并恢复播放，同时弹出提示；用户保存渲染器设置时会自动热重启 mpv 内核并保留当前文件与进度，不再需要退出整个应用。
- **播放中 mpv 内核异常退出后无法恢复**：现在监听 mpv 意外退出，有限次数内（最多 2 次，退避）自动重启并恢复当前文件、播放进度与暂停状态；内核稳定运行 8 秒后清零重试计数。用户主动停止或切换文件后不会再用旧快照恢复旧文件；同时修复了自动重启等待期间停止/切文件仍可能重新打开旧文件的竞态。
- **退出重开丢失上次播放记录点**：真正原因是点击窗口关闭按钮时主窗口先销毁、mpv 的 `--wid` 子窗口随之失效，等到 `before-quit` 才保存时 mpv 返回的 `time-pos`/`duration` 为空，`write-watch-later-config` 写出缺少 `start=` 的记录并覆盖原有记录。现在主窗口 `close` 时先等待 mpv 保存续播点（带超时）再真正关闭，并在退出流程中避免二次写入覆盖；旧版 `mpv.conf` 里的 `save-position-on-quit=yes` 会自动迁移为 `no`，旧版 `input.conf` 中与内置逻辑冲突的 `q` / `f` 绑定会被停用并补上 `Shift+I` 重载快捷键，遗留的 `aurora_bridge.lua` 会被清理。经过旧配置隔离实测，关闭重开后可从上次退出位置继续播放。
- **右键「关于 MPV-Q」只左移不显示内容**：侧栏面板样式的定位缺陷导致关于面板被推出可视区域，现修正为在右侧正确显示；面板动态内容与中英文切换也一并修复，切换语言后不再退回中文原文。
- **设置保存覆盖运行时数据**：此前设置页保存会把整个设置快照写回，旧快照中过期的最近播放、窗口布局、循环模式、渲染器等字段会覆盖主进程正在运行的值。现在只提交真正发生变化的字段，并在主进程侧先深拷贝当前配置再比较，避免 `config.get()` 返回内部引用导致差异判断失效。
- **播完最后一帧被清空 / 空格无法重播**：自然播放结束后默认保持最后一帧画面，按空格可在当前文件从头重新播放（`keep-open=no` 场景也正确进入已结束状态）。
- **同时拖入视频与字幕只加载视频**：主进程记录待挂载字幕后，在首个匹配的 `file-loaded` 时机挂载字幕/弹幕，不再因加载顺序丢失。
- **当前渲染状态不透明**：设置 → 扩展新增「当前渲染状态」卡片，展示 mpv 内核是否就绪、当前实际渲染模式/回退状态、实际硬件解码值与配置值；当实际 `hwdec` 为 `no` 时提示当前在软件解码（CPU），并说明在只有 Microsoft Basic Render Driver（WARP 软件适配器）的环境下即使选 `gpu-next`/`gpu` 也会由 CPU 渲染。附「重新应用渲染器」按钮，可在调整显卡/驱动后手动重试。

### 新增与改进

- **渲染器热切换 IPC**：新增 `app:render-status`、`app:restart-mpv`，preload 暴露 `renderStatus()` / `restartMpv()`；设置页保存渲染相关字段（`video.vo`、`external.vo`、`gpuApi`、`gpuContext`）后自动热重启内核。
- **旧配置自动迁移**：除 `save-position-on-quit` 与快捷键绑定外，启动时清理旧品牌遗留桥接脚本；默认配置目录与自定义 mpv 配置目录都会执行迁移。
- **新回归脚本**：`scripts/verify-recovery.js`（8 项）与 `scripts/verify-regressions.js`（19 项），均使用隔离 APPDATA 与真实 Electron + mpv 进程；更新 `verify-external.js`、`verify-ui-polish.js` 适配渲染器热重启与菜单项变化。

### 验证

- 本轮全部通过：`verify-recovery` 8/8、`verify-regressions` 19/19、`verify-external` 39/39、`verify-resume` 17/17、`verify-settings` 22/22、`verify-features` 25/25、`verify-usability` 13/13、`verify-ui-polish` 15/15、`verify-play-interactions` 6/6、`verify-key-focus`、`verify-optimization` 43/43、`verify-update` 21/21、`verify-system` 6/6、`verify-network` 30/30、`verify-critical` 18/18。
- 本机环境只有 `Microsoft 基本显示适配器` 与远程显示适配器，mpv D3D11 日志显示使用 `Microsoft Basic Render Driver`（软件适配器），因此硬件解码实际值为 `no`；状态卡片会如实显示并解释由 CPU 渲染的原因。在带真实 GPU 驱动的机器上选择自动硬解/GPU 渲染器后，卡片会显示实际值供核对。

## v1.12.0 — 自动连播下一集与外部滤镜 / 解码器 / 渲染器

### 修复的 Bug

- **自动播放下一集无效**：此前只依赖 mpv 播放列表自带下一项，单文件打开（最常见的「一集一个文件」场景）时列表只有 1 项，播完直接停住，不会接着播同目录下一集。现在主进程同时监听 `end-file(eof)` 与 `eof-reached` 两个信号（去重、防并发），当播放列表只有当前文件、或当前项是自动连播追加的末尾项时，按同目录自然数序找到下一集视频，追加进播放列表并自动切换播放；连续播放到同目录最后一集才停止（不回头循环）。
- 修复少数环境（如音频输出初始化失败）中 mpv 把自然结束的 `end-file` 报为 `error` 时，界面误弹「无法播放该文件」并把画面切回待机界面的问题：`eof-reached` 已为真或进度已到片尾时按正常播完处理。
- 自动连播与「自动播放下一项」开关、「播放结束后保持画面」开关、循环模式正确联动：关闭自动播放下一项后播完停在当前文件；`keep-open=no` 播完进入空闲时也能继续自动找下一集；单文件循环 / 列表循环、或显式打开的多文件播放列表不额外追加同目录文件；按「停止」或打开新文件会清空上一轮连播链记录。

### 新增功能

- **设置 → 扩展（外部组件）**：新增独立设置页与配置段 `external`，补齐三项 mpv 原生外部能力并全部提供中英文界面与持久化：
  - **外部滤镜**：视频滤镜链（`vf`）与音频滤镜链（`af`），支持 `lavfi=[...]`、VapourSynth 等 mpv 滤镜语法与多滤镜逗号链（自动识别 `[]` / 引号内的逗号，支持 `@label:` 前缀）。保存后立即作用于正在播放的文件；采用带唯一标签的追加式管理，**不覆盖用户在 mpv.conf 里自定义的滤镜**。外部音频滤镜与「响度归一化」自动组合；保存前由 mpv 实际解析校验，无效滤镜会被拒绝保存，当前配置与运行中的滤镜链保持不变，设置窗口提示失败原因并保留用户输入。
  - **外部解码器**：视频解码器优先级（`--vd`）与音频解码器优先级（`--ad`），逗号分隔（如 `h264,hevc,av1` / `aac,opus,flac`），校验名称字符与列表格式；保存后写入 mpv，对之后打开的文件生效，留空恢复 mpv 默认；硬件解码下拉补充自动（拷贝）、D3D11VA（拷贝）、DXVA2、NVDEC（拷贝）等选项。
  - **外部渲染器**：可切换 mpv 视频输出驱动（`--vo`：gpu-next / gpu / direct3d）、GPU 接口（`--gpu-api`：自动 / Direct3D 11 / Vulkan / OpenGL）与 GPU 上下文（`--gpu-context`：自动 / d3d11 / winvk / win / displayvk）。界面在切换 GPU 接口时自动联动匹配的上下文，主进程同时校验接口与上下文组合、驱动白名单，配置损坏时启动自动回退默认值，避免非法启动参数导致无画面。渲染器参数在启动时通过命令行传入，保存后会提示重启播放器生效（设置页内已明确标注；mpv 不支持加载 madVR 等 DirectShow 外部渲染器，此页提供的是 mpv 自身的渲染驱动与 GPU 后端切换）。

### 验证

- 新增 `scripts/verify-external.js`（39 项全部通过，隔离 APPDATA）：真实启动 Electron + mpv，覆盖单文件三集自然连播、播完最后一集不循环、关闭自动播放下一项、`keep-open=no` 连播、单文件循环、显式多文件列表不追加；外部 `vf` / `af` 写入与响度归一化组合、保留 mpv.conf 式基础滤镜、清理只移除管理滤镜、无效滤镜拒绝、`vd` / `ad` 写入并实际解码 h264/aac、非法解码器与渲染器组合拒绝、设置窗口扩展页导航/回显/GPU 接口联动/保存失败提示与保留窗口/保存成功生效并关闭、重启后自定义 `--vo` / `--gpu-api` / `--gpu-context` 真正生效且正常播放。
- 回归：`verify-settings` 22/22、`verify-resume` 17/17（播完片尾场景显式关闭自动连播以验证续播语义）、`verify-features` 25/25、`verify-usability` 13/13、`verify-ui-polish` 15/15、`verify-play-interactions` 6/6、`verify-optimization` 43/43、`verify-update` 21/21、`verify-network` 30/30、`verify-system` 6/6。

## v1.11.0 — 网络存储（NAS / SMB / WebDAV）

### 新增功能

- **网络存储窗口**：新增独立深色无边框窗口（标题栏 `NAS` 按钮 / 右键「文件 → 网络存储 (NAS)…」/ 文件菜单打开），可保存多个固定 NAS 地址、测试连接、编辑与二次确认删除，重新打开时恢复上次浏览的连接与目录；支持中英文界面与 `Esc` 关闭。
- **SMB（Windows 共享）**：填写服务器、共享名与可选起始目录，通过系统 `net.exe use` 建立会话（密码经标准输入传入，不出现在命令行），浏览走 Windows 原生 UNC 路径，mpv 直接播放 `\\服务器\共享\...` 下的视频/音频；将 1219 / 1326 / 53 / 67 / 1272 等系统错误码与网络异常映射为友好中文提示。
- **WebDAV（含 HTTPS）**：主进程实现 PROPFIND 目录浏览（Depth 1、Basic Auth、自动跟随最多 5 次重定向，跨域时丢弃 Authorization，支持自签名证书选项与超时/响应大小限制）；播放时通过 `127.0.0.1` 随机端口、随机令牌的本机 HTTP 代理流式转发，自动附加认证并透传 Range / If-Range / 206 / Content-Range / Content-Length / ETag，mpv 只接触无凭据的本地临时 URL，不写入最近播放，退出时自动关闭代理。
- **类手机播放器的浏览体验**：左侧已保存存储列表（图标区分 SMB / WebDAV、支持编辑）、右侧面包屑 + 返回上级 + 刷新 + 文件夹行与媒体行（类型图标、大小、修改时间、空状态、加载中、错误重试）；点击文件夹进入，点击音视频文件立即在主窗口播放并关闭 NAS 窗口；文件行可单独「加入播放列表」，文件夹行 / 工具栏可「播放全部」或「全部加入列表」；列表按文件夹优先 + 自然数序排序，只显示文件夹与支持的音视频文件并隐藏点文件。
- **固定地址与密码保存**：配置存于 `%APPDATA%\MPV-Q\nas-connections.json`，密码使用 Electron `safeStorage`（Windows DPAPI）加密并带 `e:` 前缀（不可用时回退 `p:` 编码），列表接口绝不回传密码，只返回 `hasPassword`；编辑时密码留空沿用旧密码，可勾选清除；WebDAV 地址内嵌的 `user:pass@` 自动拆分保存并从地址中剥离，地址缺少协议时自动补 `http://`。
- 主窗口所有音视频显示路径兼容 NAS：播放列表展示名解码 WebDAV 代理 URL 的文件名、窗口标题显示解码后的文件名；新增约 150 条 NAS 相关中英文词条与主进程错误提示翻译。

### 验证与修复

- 新增 `scripts/verify-nas.js`（47 项全部通过）：使用本地模拟 WebDAV 服务器（PROPFIND / Basic Auth / Range 206 / 跨域重定向探针）与本机临时 SMB 共享 `mpvqtest`，覆盖保存/加密/列表脱敏、中文与空格路径、空目录、视频与音频代理播放、文件夹播放与追加、SMB 浏览与 UNC 播放、会话恢复、编辑保留/清除密码、删除确认、错误映射、路径穿越拒绝与中英文切换。
- 验证中发现并修复 WebDAV 嵌套目录解析问题：`parseDavMultistatus` 原先按连接根目录计算相对路径，进入子目录后直接子项因路径中含 `/` 被全部过滤；现改为以「连接根路径 + 当前浏览路径」为基准提取直接子项，根路径为 `/`、`/dav` 等子路径与任意目录层级均可正常浏览。
- 修复 WebDAV 重定向时跨域仍会重新附加 Authorization 的问题（改为跨域跳转显式跳过认证头，并保留 307/308 的请求体），补充响应提前中断/超大响应保护与 XML 数字实体范围校验。
- 全量回归通过：`verify-optimization` 43/43、`verify-update` 21/21、`verify-features` 25/25、`verify-usability` 13/13、`verify-play-interactions` 6/6、`verify-settings` 22/22、`verify-ui-polish` 15/15、`verify-resume` 17/17。

## v1.10.0 — 实用功能补齐

### 新增功能

- **睡眠定时**：右键「播放 → 睡眠定时」可选 15 / 30 / 45 / 60 / 90 / 120 分钟，状态栏实时显示「⏱ 倒计时」，到点自动暂停播放并提示；可随时通过菜单中的「取消定时（剩余 mm:ss）」取消。定时基于系统时间计算，切换文件或暂停不影响倒计时准确性。
- **快捷键帮助面板**：按 `F1` 或 `?` 打开右侧快捷键面板（视频区自动让位，`Esc` / 再按一次关闭），分「播放控制 / 文件与网络 / 画面与字幕 / 窗口与其它」列出全部界面快捷键与默认 mpv 按键。
- **复制当前画面到剪贴板**：右键「画面 → 截图 → 复制画面到剪贴板」或按 `Ctrl+C`，通过 mpv 截取当前视频帧并写入系统剪贴板，可直接粘贴到聊天工具、文档或画图软件；硬件解码截图失败时自动回退到默认截图模式重试。
- **媒体信息面板**：右键「文件 → 媒体信息…」在右侧面板展示当前媒体的文件名、完整路径、文件大小、时长、容器格式、分辨率、帧率、视频编码/码率、音频编码、声道数、采样率、音频格式/码率、硬件解码、视频/音频输出以及标题/艺术家/专辑等元数据。
- **播放列表导出 M3U**：右键「文件 → 导出播放列表 (M3U)…」或播放列表面板的「导出 M3U」按钮，把当前播放列表保存为标准 `#EXTM3U` / `#EXTINF` 文本文件（`.m3u8` / `.m3u`），可直接重新打开或交给其它播放器。
- **打开文件所在文件夹**：右键「文件 → 打开文件所在文件夹」，在资源管理器中定位当前播放的本地文件。

### 改进

- 快捷键面板与媒体信息面板的动态内容改为写入中文原文、由 i18n 统一翻译并保留原文：英文界面下即时生效，切回中文也能正确恢复；新增 `i18n.applyNow()` 供动态面板安全地立即翻译。
- 睡眠定时、复制画面、导出播放列表等新增菜单项、提示与面板文案均提供中英文词条。
- 新增回归脚本 `scripts/verify-features.js`（25 项）：覆盖上述 6 项功能的真实应用操作路径与中英文切换。

## v1.9.1 — 自动更新专项修复

- 修复自动更新提示 `invalid package`：解压更新包写入 `resources/app.asar` 时临时关闭 Electron 主进程的 asar 补丁（`process.noAsar`），按普通二进制文件落盘。
- 修复替换阶段必然 `EBUSY`：OTA helper 改从临时目录里的独立运行时副本启动，全程关闭 asar 支持，对文件占用类错误带退避重试，rename 失败退化为复制 + 删除。
- 修复更新成功后新版未自动重启：helper 启动新版本前清除继承的 `ELECTRON_RUN_AS_NODE=1` 与 `NODE_OPTIONS`。
- 修复半成品暂存目录被误安装：完整解压成功后写入 `.mpvq-ready` 完成标记；准备失败立即清理暂存目录与损坏缓存；替换只接受 `staged` 状态且必须带完成标记。
- 下载缓存同时核对文件大小与 GitHub 提供的 SHA-256（`digest`）。
- 替换失败逐文件回滚并重新拉起旧版本显示错误；启动时把残留 `installing` 状态按失败上报。
- 更新成功后清理暂存目录、状态文件、已用过的更新包缓存 zip；helper 退出后自动删除自身临时运行时副本。

## v1.9.0 — 全盘代码优化

对全盘代码通读后统一做了一轮 bug 修复与功能补齐（回归脚本 `scripts/verify-optimization.js` 43 项通过）。

### 修复的 Bug

- 打开文件被加载两次（`file-loaded` 重复派发 + 多余的 `playlist-play-index 0`）；`playlist-move` 参数顺序修正。
- 保存设置会重置当前音量/倍速：改为按配置快照做差分下发。
- 拖入字幕 / B站 XML 弹幕被当作媒体加入播放列表；现按扩展名分类挂载到当前文件。
- 默认按键 `q quit` 会直接杀掉 mpv：从默认 `input.conf` 移除，改由界面接管退出应用；新增 `l ab-loop`、`,` 帧后退。
- 第二实例把可执行文件路径塞进播放列表。
- 窗口置顶/显示隐藏子窗口抢焦点、向已销毁 webContents 发送事件。
- 右键菜单 250ms 去重、画面比例浮点比较、A-B/置顶状态同步。
- 播放列表不实时刷新、事件数据为空、面板刷新丢滚动位置；新增上移/下移与空列表提示。
- 界面语言切换只翻译静态文案：动态状态文本记录原文并支持中英文往返，补齐约 60 条英文词条与 `title`/`placeholder`/`aria-label` 属性翻译。
- 设置窗口细节：Esc 先收起下拉、点击空白收起、高级页编辑草稿保存、非法设置对象不落盘、窗口置顶、自定义 mpv 配置目录。
- 健壮性：mpv stdout 改为忽略防管道阻塞、退出时拒绝未完成 IPC 请求、`watch_later` 目录自动创建、打开路径/脚本开关白名单、退出关闭 mpv 超时兜底。

### 新增功能

- 窗口置顶、A-B 循环、章节列表、最近播放。
- 纯音频视图、缓冲进度条、状态栏容器帧率。
- 外部字幕 / XML 弹幕文件选择（右键菜单）。
- 自定义 mpv 配置目录与「重新加载 mpv 配置」。
- 强调色即时同步并派生柔和/光晕色。

## v1.8.x 系列

- **v1.8.0**：自动检测更新与 OTA 升级（GitHub Releases 按架构选择 x64/x86 包，退出时独立进程替换并自动重启）。
- 更新历史持久化到配置目录 `%APPDATA%\MPV-Q\update-history.json`，修复版本号显示。
- 设置窗口改为独立无边框窗口并铺满面板，去掉多余外边框。
- 新增网络地址播放（`Ctrl+U`）：HTTP(S)、HLS（`.m3u8`）、RTSP/RTSPS、RTMP/RTMPS/RTMPT，裸地址按端口推断协议；新增「设置 → 网络」请求头/缓存/超时/TLS/RTSP 传输方式配置与最近网络地址。
- x86 版处理 Microsoft Defender 对官方 `libcurl.dll` 的误报问题。

## v1.6.4 – v1.7.3 系列

- **v1.6.4**：由 Aurora Player 更名为 MPV-Q，界面修复与双击播放。
- **v1.6.5**：播放区滚轮调音量、按上下文的双击行为、焦点修复。
- **v1.6.6 – v1.6.9**：记住播放位置、停止后重播与退出重开自动续播；改为静默续播并移除续播询问；空闲双击重播上次视频并从记录位置续播；修复打开新文件时重播上一个视频。
- **v1.7.0 – v1.7.1**：播完视频再次打开立即从头重播；进度条明确停在终点；恢复弹幕水平滚动。
- **v1.7.2**：播放设置真实生效；单文件时按同目录自然序导航上一项/下一项。
- **v1.7.3**：修复右键循环模式未作用于 mpv、单实例开关无效、P/N 快捷键未绑定。