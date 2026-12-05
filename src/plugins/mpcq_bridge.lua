-- MPC-Q 输入桥接脚本
-- 目的：让「播放区右键」走 mpv 自己的输入链路，而不是 Electron 跨进程钩子。
-- mpv 是独立进程，视频窗口属于 mpv，Electron 的 WH_MOUSE / WndProc subclass 收不到真实右键。
-- 这里用 forced key binding 捕获 MBTN_RIGHT，写入一个 user-data 属性；
-- Electron 通过 JSON IPC observe_property 监听该属性变化，再弹出原生菜单。
--
-- 坐标：mp.get_mouse_pos() 是相对视频窗口的逻辑坐标；Electron 收到通知后用
-- Win32 GetCursorPos 取真实屏幕坐标，因此这里只需写入一个单调递增的序号触发变化。

local seq = 0
local wheel_seq = 0

local function notify_host()
  seq = seq + 1
  -- user-data/* 属性允许脚本自由读写，且会出现在 IPC 的 property-change 事件里。
  mp.set_property('user-data/mpcq/ctxmenu', tostring(seq))
end

-- forced binding 保证即使用户自定义 input.conf 覆盖了 MBTN_RIGHT，右键菜单仍可用。
mp.add_forced_key_binding('MBTN_RIGHT', 'mpcq-context-menu', notify_host)

-- 同时支持在 input.conf 里写 script-binding mpcq/context-menu 主动调用。
mp.register_script_message('mpcq-context-menu', notify_host)

-- 播放区滚轮调音量。mpv 的默认 WHEEL_UP/DOWN 绑定可被 input.conf 覆盖，
-- 这里用 forced binding 保证外壳提供的交互始终可用；序号仅供端到端验收读取。
local function wheel_volume(delta)
  mp.commandv('add', 'volume', tostring(delta))
  wheel_seq = wheel_seq + 1
  mp.set_property('user-data/mpcq/wheel', wheel_seq .. ':' .. (delta > 0 and 'up' or 'down'))
end
mp.add_forced_key_binding('WHEEL_UP', 'mpcq-wheel-up', function() wheel_volume(5) end)
mp.add_forced_key_binding('WHEEL_DOWN', 'mpcq-wheel-down', function() wheel_volume(-5) end)

mp.msg.info('MPC-Q input bridge loaded')
