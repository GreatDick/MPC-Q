--[[
MPC-Q / mpv plugin: Bilibili XML danmaku
------------------------------------------------
把 B 站 XML 弹幕转换成 ASS 字幕轨道，由 mpv/libass 原生渲染。

特性：
  * 自动寻找与视频同名的 .xml（也支持 danmaku/ 子目录）
  * 滚动(1/6/高级)、顶部(5)、底部(4) 三种模式，颜色/字号按 XML 还原
  * 同名 XML 为 raw deflate/zlib/gzip 压缩时，调用随播放器分发的
    danmaku-unpack.exe 解压（MPC-Q 自动设置 MPCQ_MPV_DIR）
  * Ctrl+D 开关；script-message danmaku_xml <toggle|load|off|reload>

选项（mpv.conf 中 script-opts=danmaku_xml-key=value,...）：
  auto_load=yes  scale=1.5  speed=200  lane_height=44  duration=8
  font=Microsoft YaHei  debug=no  helper=<exe path>
]]

local mp = require 'mp'
local utils = require 'mp.utils'
local msg = require 'mp.msg'
local options = require 'mp.options'

local opts = {
  auto_load = true,
  scale = 1.5,
  speed = 200,
  lane_height = 44,
  top_margin = 16,
  duration = 8,
  font = 'Microsoft YaHei',
  helper = '',
  debug = false
}
options.read_options(opts, 'danmaku_xml')

local PLUGIN = 'danmaku_xml'
local active = nil -- { sid = number, ass = path }
local counter = 0
local saved_secondary = nil -- 加载弹幕前的 secondary-sid，卸载时恢复
local saved_sub_override = nil -- 加载弹幕前的副字幕 ASS 覆盖模式，卸载时恢复

local function log(...)
  if opts.debug then msg.info('[danmaku_xml]', ...) end
end

local function file_info(path)
  if not path or path == '' then return nil end
  local ok, info = pcall(utils.file_info, path)
  if ok then return info end
  return nil
end

local function exists(path)
  local info = file_info(path)
  return info and info.is_file
end

local function utf8_char(cp)
  if cp < 0x80 then return string.char(cp)
  elseif cp < 0x800 then
    return string.char(0xC0 + math.floor(cp / 0x40), 0x80 + cp % 0x40)
  elseif cp < 0x10000 then
    return string.char(0xE0 + math.floor(cp / 0x1000),
      0x80 + math.floor(cp / 0x40) % 0x40, 0x80 + cp % 0x40)
  end
  return string.char(0xF0 + math.floor(cp / 0x40000),
    0x80 + math.floor(cp / 0x1000) % 0x40,
    0x80 + math.floor(cp / 0x40) % 0x40, 0x80 + cp % 0x40)
end

local function unescape(s)
  s = s:gsub('&lt;', '<'):gsub('&gt;', '>'):gsub('&quot;', '"')
       :gsub('&apos;', "'"):gsub('&amp;', '&')
  s = s:gsub('&#x([%x]+);', function(h) return utf8_char(tonumber(h, 16) or 32) end)
  s = s:gsub('&#(%d+);', function(d) return utf8_char(tonumber(d) or 32) end)
  return s
end

local function ass_time(t)
  if t < 0 then t = 0 end
  local h = math.floor(t / 3600)
  t = t - h * 3600
  local m = math.floor(t / 60)
  t = t - m * 60
  local sec = math.floor(t)
  local cs = math.floor((t - sec) * 100 + 0.5)
  if cs >= 100 then cs = 99 end
  return string.format('%d:%02d:%02d.%02d', h, m, sec, cs)
end

-- B站颜色是十进制 RGB；ASS 用 &HBBGGRR&
local function ass_color(dec)
  dec = tonumber(dec) or 16777215
  if dec < 0 or dec > 16777215 then dec = 16777215 end
  local r = dec % 256
  local g = math.floor(dec / 256) % 256
  local b = math.floor(dec / 65536) % 256
  return string.format('%02X%02X%02X', b, g, r)
end

-- 按 UTF-8 字符估算文本宽度（ASS PlayResX = 1920）
local function text_width(s, fs)
  local ascii, non_ascii = 0, 0
  for c in s:gmatch('[\1-\127\194-\244][\128-\191]*') do
    if #c == 1 then ascii = ascii + 1 else non_ascii = non_ascii + 1 end
  end
  return math.floor(ascii * fs * 0.55 + non_ascii * fs * 1.0)
end

local function temp_dir()
  return os.getenv('TEMP') or os.getenv('TMP') or '/tmp'
end

local function helper_path()
  if opts.helper and opts.helper ~= '' then return opts.helper end
  local dir = os.getenv('MPCQ_MPV_DIR')
  if dir and dir ~= '' then return utils.join_path(dir, 'danmaku-unpack.exe') end
  local configured = mp.command_native({ 'expand-path', '~~/danmaku-unpack.exe' })
  if configured and exists(configured) then return configured end
  return nil
end

-- 返回可读的 XML 内容；压缩文件先解压到临时文件再读。
local function read_xml(xml_path)
  local f = io.open(xml_path, 'rb')
  if not f then return nil, '无法读取 XML' end
  local head = f:read(2)
  f:close()
  local leading = head or ''
  local compressed = false
  if leading:sub(1, 1) == '\239' then -- UTF-8 BOM
    local f2 = io.open(xml_path, 'rb')
    if f2 then leading = f2:read(5) or ''; f2:close() end
  end
  if not leading:match('^%s*<') and leading:sub(1, 1) ~= '\239' then compressed = true end
  if leading:sub(1, 2) == '\31\139' then compressed = true end
  if leading:sub(1, 1) == '\120' then compressed = true end -- zlib 0x78

  local target = xml_path
  if compressed then
    local helper = helper_path()
    if not helper or not exists(helper) then
      return nil, 'XML 为压缩格式，但未找到 danmaku-unpack.exe'
    end
    counter = counter + 1
    target = utils.join_path(temp_dir(), string.format('mpcq-danmaku-%d-%d.txt',
      os.time(), counter))
    local res = utils.subprocess({ args = { helper, xml_path, target }, cancellable = false })
    if not res or res.status ~= 0 or not exists(target) then
      return nil, '压缩 XML 解压失败'
    end
  end

  local input = io.open(target, 'rb')
  if not input then return nil, '无法读取解压后的 XML' end
  local content = input:read('*a')
  input:close()
  if compressed then os.remove(target) end
  if not content or not content:find('<d%s+p=', 1) then return nil, 'XML 中没有弹幕条目' end
  return content
end

local function find_xml(video)
  local dir, base = utils.split_path(video)
  local stem = base:match('^(.*)%.[^%.]+$') or base
  local candidates = {
    utils.join_path(dir, stem .. '.xml'),
    utils.join_path(dir, stem .. '.XML'),
    utils.join_path(utils.join_path(dir, 'danmaku'), stem .. '.xml'),
    utils.join_path(utils.join_path(dir, '弹幕'), stem .. '.xml'),
    utils.join_path(dir, stem .. '.danmaku.xml')
  }
  for _, p in ipairs(candidates) do
    if exists(p) then return p end
  end
  -- 再在同目录里找名字包含视频文件名的 xml
  local ok, list = pcall(utils.readdir, dir, 'files')
  if ok and list then
    local needle = stem:lower()
    for _, name in ipairs(list) do
      if name:lower():match('%.xml$') and name:lower():find(needle, 1, true) then
        return utils.join_path(dir, name)
      end
    end
  end
  return nil
end

local function generate_ass(xml, out_path)
  local items = {}
  for p, raw in xml:gmatch('<d%s+p="([^"]*)"[^>]*>(.-)</d>') do
    local time, mode, size, color = p:match('^(%d+%.?%d*),(%d+),(%d+),(%d+)')
    if time then
      local text = unescape(raw)
      text = text:gsub('[\r\n\t]+', ' '):gsub('[{}]', '')
      if text ~= '' then
        items[#items + 1] = {
          time = tonumber(time), mode = tonumber(mode) or 1,
          size = tonumber(size) or 25, color = ass_color(color), text = text
        }
      end
    end
  end
  if #items == 0 then return 0 end
  table.sort(items, function(a, b) return a.time < b.time end)

  local f = io.open(out_path, 'wb')
  if not f then return 0 end
  f:write(string.format([[
[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Danmaku,%s,36,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,1,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
]], opts.font))

  local free = {}
  for _, it in ipairs(items) do
    local fs = math.max(8, math.floor(it.size * opts.scale + 0.5))
    local w = text_width(it.text, fs)
    if it.mode == 4 or it.mode == 5 then
      local dur = opts.duration
      local align, y = (it.mode == 5) and 8 or 2, (it.mode == 5) and opts.top_margin or (1080 - opts.top_margin)
      f:write(string.format('Dialogue: 0,%s,%s,Danmaku,,0,0,0,,{\\an%d\\pos(960,%d)\\fs%d\\c&H%s&\\bord1\\shad0}%s\n',
        ass_time(it.time), ass_time(it.time + dur), align, y, fs, it.color, it.text))
    else
      local dur = math.max(5, math.min(20, (1920 + w) / math.max(20, opts.speed)))
      local lane = 1
      while free[lane] and free[lane] > it.time do lane = lane + 1 end
      if lane > 24 then lane = ((lane - 1) % 24) + 1 end
      free[lane] = it.time + dur
      local y = opts.top_margin + (lane - 1) * opts.lane_height
      if y > 1040 then y = 1040 end
      f:write(string.format('Dialogue: 0,%s,%s,Danmaku,,0,0,0,,{\\an7\\move(1920,%d,%d,%d)\\fs%d\\c&H%s&\\bord1\\shad0}%s\n',
        ass_time(it.time), ass_time(it.time + dur), y, -w, y, fs, it.color, it.text))
    end
  end
  f:close()
  return #items
end

local function find_danmaku_sid()
  local tracks = mp.get_property_native('track-list') or {}
  for _, t in ipairs(tracks) do
    if t.type == 'sub' and t.title == 'B站弹幕 (XML)' then return t.id end
  end
  return nil
end

local function unload()
  if active then
    local sid = active.sid or find_danmaku_sid()
    -- 弹幕挂在 secondary-sid 上，卸载时恢复用户原有的副字幕选择。
    pcall(mp.set_property, 'secondary-sid', saved_secondary or 'no')
    saved_secondary = nil
    if sid then pcall(mp.commandv, 'sub-remove', sid) end
    if active.ass then os.remove(active.ass) end
    active = nil
  end
  -- mpv 副字幕默认 secondary-sub-ass-override=strip，会剥掉 ASS 的 \move，
  -- 弹幕就会被钉在顶部不动。只在弹幕激活期间临时关闭该覆盖，退出时还原。
  if saved_sub_override ~= nil then
    pcall(mp.set_property, 'secondary-sub-ass-override', saved_sub_override)
    saved_sub_override = nil
  end
end

local function load(xml_path, manual)
  if not xml_path or not exists(xml_path) then
    if manual then mp.osd_message('弹幕 XML 不存在: ' .. tostring(xml_path), 2) end
    return false
  end
  local xml, err = read_xml(xml_path)
  if not xml then
    if manual then mp.osd_message('弹幕读取失败: ' .. tostring(err), 2) end
    log('read failed:', err)
    return false
  end
  counter = counter + 1
  local ass = utils.join_path(temp_dir(), string.format('mpcq-danmaku-%d-%d.ass', os.time(), counter))
  local n = generate_ass(xml, ass)
  if n == 0 then
    os.remove(ass)
    if manual then mp.osd_message('XML 中没有可显示的弹幕', 2) end
    return false
  end
  unload()
  -- 副字幕默认 strip 掉 ASS 覆盖，\move 会失效；弹幕激活期间恢复原样。
  -- 注意要在 sub-add / secondary-sid 之后再设，否则会被字幕轨切换重置。
  saved_sub_override = mp.get_property('secondary-sub-ass-override') or 'strip'
  -- 关键：弹幕必须挂在 secondary-sid（副字幕轨），不能占用主字幕 sid。
  -- `auto` 只按 mpv 默认规则选中，这里随后显式把主字幕 sid 恢复回去，
  -- 再把弹幕轨设为 secondary-sid，实现「弹幕 + 外置字幕同时显示」。
  local main_sid = mp.get_property('sid')
  -- `auto`：若已有主字幕则不会抢占 sid；若当前无主字幕则恢复原状态。
  -- mpv 的 sub-add 只接受 select/auto/cached，没有 no-auto。
  mp.commandv('sub-add', ass, 'auto', 'B站弹幕 (XML)')
  local danmaku_sid = find_danmaku_sid()
  if main_sid ~= nil then pcall(mp.set_property, 'sid', main_sid) end
  if danmaku_sid then
    saved_secondary = mp.get_property('secondary-sid')
    mp.set_property('secondary-sid', danmaku_sid)
    mp.set_property('secondary-sub-ass-override', 'no')
  else
    saved_sub_override = nil
  end
  active = { sid = danmaku_sid, ass = ass }
  mp.osd_message(string.format('B站弹幕已加载：%d 条（与主字幕并存）', n), 2)
  log('loaded', n, 'items from', xml_path)
  return true
end

local function auto_load()
  unload()
  if not opts.auto_load then return end
  local video = mp.get_property('path')
  if not video or video == '' then return end
  local ext = video:match('%.([^%.]+)$')
  if ext and ext:lower() == 'xml' then return end
  local xml = find_xml(video)
  if xml then load(xml, false) end
end

local function toggle()
  if active then
    unload()
    mp.osd_message('B站弹幕已关闭', 2)
  else
    local video = mp.get_property('path')
    local xml = video and find_xml(video)
    if xml then load(xml, true)
    else mp.osd_message('未找到同名 XML 弹幕文件', 2) end
  end
end

mp.register_event('file-loaded', auto_load)
mp.register_event('end-file', function() unload() end)
mp.add_key_binding('Ctrl+d', 'danmaku-toggle', toggle)
mp.register_script_message('toggle', toggle)
mp.register_script_message('off', function() unload() end)
mp.register_script_message('reload', function() auto_load() end)
mp.register_script_message('load', function(path) load(path, true) end)

log('loaded, helper=', tostring(helper_path()))
