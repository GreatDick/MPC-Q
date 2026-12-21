'use strict';
/**
 * Win32 封装：在 Electron 窗口内创建原生子窗口作为 mpv 视频容器。
 * 同时负责：
 *  - 把 mpv 子窗口约束在容器内（避免遮挡控制栏）
 *  - 拦截播放区右键，交给 Electron 原生菜单
 *  - 接收 Explorer 拖放的文件路径
 * koffi 使用 __stdcall，兼容 x64 与 ia32（32 位 Windows）。
 */
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const shell32 = koffi.load('shell32.dll');

const HWND = koffi.pointer('HWND', koffi.opaque());
const HINSTANCE = koffi.pointer('HINSTANCE', koffi.opaque());
const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const POINT = koffi.struct('POINT', { x: 'long', y: 'long' });

const CreateWindowExW = user32.func('HWND __stdcall CreateWindowExW(' +
  'uint32 dwExStyle, const char16_t *lpClassName, const char16_t *lpWindowName,' +
  'uint32 dwStyle, int X, int Y, int nWidth, int nHeight,' +
  'HWND hWndParent, void *hMenu, HINSTANCE hInstance, void *lpParam)');
const DestroyWindow = user32.func('bool __stdcall DestroyWindow(HWND hWnd)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(HWND hWnd, HWND hWndInsertAfter,' +
  'int X, int Y, int cx, int cy, uint32 uFlags)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(HWND hWnd, int nCmdShow)');
const GetClientRect = user32.func('bool __stdcall GetClientRect(HWND hWnd, RECT *lpRect)');
const SetFocus = user32.func('HWND __stdcall SetFocus(HWND hWnd)');
const GetFocus = user32.func('HWND __stdcall GetFocus()');
const AttachThreadInput = user32.func('bool __stdcall AttachThreadInput(uint32 idAttach, uint32 idAttachTo, bool fAttach)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(HWND hWnd, uint32 *lpdwProcessId)');
const GetForegroundWindow = user32.func('HWND __stdcall GetForegroundWindow()');
const WindowFromPoint = user32.func('HWND __stdcall WindowFromPoint(POINT pt)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(HWND hWnd, _Out_ RECT *lpRect)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');
const IsWindow = user32.func('bool __stdcall IsWindow(HWND hWnd)');
const IsChild = user32.func('bool __stdcall IsChild(HWND hWndParent, HWND hWnd)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(HWND hWnd, void *lpClassName, int nMaxCount)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int X, int Y)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hWnd)');
const mouse_event = user32.func('void __stdcall mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, uintptr_t dwExtraInfo)');
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint dwFlags, uintptr_t dwExtraInfo)');
const SetWindowsHookExW = user32.func('void * __stdcall SetWindowsHookExW(int idHook, void *lpfn, HINSTANCE hMod, uint32 dwThreadId)');
const CallNextHookEx = user32.func('intptr_t __stdcall CallNextHookEx(void *hhk, int nCode, uintptr_t wParam, void *lParam)');
const UnhookWindowsHookEx = user32.func('bool __stdcall UnhookWindowsHookEx(void *hhk)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *lpPoint)');
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vKey)');
const EnumChildWindows = user32.func('bool __stdcall EnumChildWindows(HWND hWndParent, void *lpEnumFunc, void *lParam)');
// 32 位 Windows 没有导出 *Ptr 版本（它们在头文件里是宏），需退回 LONG 版本。
const is64Bit = process.arch === 'x64';
const SetWindowLongPtrW = user32.func('void * __stdcall ' +
  (is64Bit ? 'SetWindowLongPtrW' : 'SetWindowLongW') + '(HWND hWnd, int nIndex, void *dwNewLong)');
const GetWindowLongPtrW = user32.func('void * __stdcall ' +
  (is64Bit ? 'GetWindowLongPtrW' : 'GetWindowLongW') + '(HWND hWnd, int nIndex)');
const CallWindowProcW = user32.func('intptr_t __stdcall CallWindowProcW(void *lpPrevWndFunc, HWND hWnd, uint32 Msg, void *wParam, void *lParam)');
const DefWindowProcW = user32.func('intptr_t __stdcall DefWindowProcW(HWND hWnd, uint32 Msg, void *wParam, void *lParam)');
const PostMessageW = user32.func('bool __stdcall PostMessageW(HWND hWnd, uint32 Msg, void *wParam, void *lParam)');

const GetModuleHandleW = kernel32.func('HINSTANCE __stdcall GetModuleHandleW(const char16_t *lpModuleName)');
const GetCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');
const GlobalAlloc = kernel32.func('void * __stdcall GlobalAlloc(uint uFlags, uintptr_t dwBytes)');
const GlobalLock = kernel32.func('void * __stdcall GlobalLock(void *hMem)');
const GlobalUnlock = kernel32.func('bool __stdcall GlobalUnlock(void *hMem)');
const GlobalFree = kernel32.func('void * __stdcall GlobalFree(void *hMem)');
const RtlMoveMemory = kernel32.func('void __stdcall RtlMoveMemory(void *Destination, void *Source, uintptr_t Length)');

const DragAcceptFiles = shell32.func('void __stdcall DragAcceptFiles(HWND hWnd, bool fAccept)');
const DragQueryFileW = shell32.func('uint32 __stdcall DragQueryFileW(HWND hDrop, uint32 iFile, char16_t *lpszFile, uint32 cch)');
const DragFinish = shell32.func('void __stdcall DragFinish(HWND hDrop)');

const WndProc = koffi.proto('__stdcall', 'MPV-QWndProc', 'intptr_t', ['HWND', 'uint32', 'void *', 'void *']);
const EnumProc = koffi.proto('__stdcall', 'MPV-QEnumProc', 'bool', ['HWND', 'void *']);
const MouseProc = koffi.proto('__stdcall', 'MPV-QMouseProc', 'intptr_t', ['int', 'uintptr_t', 'void *']);
const KeyboardProc = koffi.proto('__stdcall', 'MPV-QKeyboardProc', 'intptr_t', ['int', 'uintptr_t', 'void *']);
const MOUSEHOOKSTRUCT = koffi.struct('MOUSEHOOKSTRUCT', {
  pt: POINT, hwnd: HWND, wHitTestCode: 'uint32', dwExtraInfo: 'uintptr_t'
});
// WH_MOUSE_LL 的 lParam 结构：没有 hwnd，需用坐标判断命中窗口。
const MSLLHOOKSTRUCT = koffi.struct('MSLLHOOKSTRUCT', {
  pt: POINT, mouseData: 'uint32', flags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t'
});
const KBDLLHOOKSTRUCT = koffi.struct('KBDLLHOOKSTRUCT', {
  vkCode: 'uint32', scanCode: 'uint32', flags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t'
});

// Win32 常量
const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;
const WS_CLIPSIBLINGS = 0x04000000;
const WS_CLIPCHILDREN = 0x02000000;
const SW_SHOW = 5;
const SW_HIDE = 0;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const GWLP_WNDPROC = -4;
const GWL_EXSTYLE = -20;
const WS_EX_NOACTIVATE = 0x08000000;
const WM_SIZE = 0x0005;
const WM_CREATE = 0x0001;
const WM_PARENTNOTIFY = 0x0210;
const WM_DROPFILES = 0x0233;
const WM_RBUTTONDOWN = 0x0204;
const WM_RBUTTONUP = 0x0205;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_MOUSEACTIVATE = 0x0021;
const MA_ACTIVATEANDEAT = 2;
const WM_DESTROY = 0x0002;
const WH_MOUSE = 7;
// 低级鼠标钩子：全局捕获所有进程的鼠标事件（包括 mpv 独立进程创建的视频窗口）。
// WH_MOUSE(7) 是线程级，mpv 窗口的消息走 mpv 自己的线程，Electron 收不到。
const WH_MOUSE_LL = 14;
const WH_KEYBOARD_LL = 13;
const WM_KEYDOWN = 0x0100;
const WM_SYSKEYDOWN = 0x0104;

function handleToBigInt(buffer) {
  if (buffer == null) return 0n;
  if (Buffer.isBuffer(buffer)) {
    return process.arch === 'x64' ? buffer.readBigUInt64LE(0) : BigInt(buffer.readUInt32LE(0));
  }
  try { return BigInt(buffer); } catch (e) { return 0n; }
}

/** 判断候选窗口是否为父窗口本身或其子窗口。 */
function isWindowOrChild(parent, candidate) {
  if (!parent || !candidate || parent === 0n || candidate === 0n) return false;
  try {
    return candidate === parent || !!IsChild(parent, candidate);
  } catch (e) {
    return false;
  }
}

class VideoContainer {
  constructor(parentHwndBuffer) {
    this.parent = handleToBigInt(parentHwndBuffer);
    this.hwnd = null;
    this.children = new Set();
    this.subclasses = new Map(); // hwnd(BigInt) -> { jsFn, cb, old }
    this.rect = { x: 0, y: 0, width: 1, height: 1 };
    this.onDropFiles = null;
    this.onContextMenu = null;
    this.rightDown = false;
    this.leftDown = false;
    this.pendingLeftFocus = false;
    this.pendingLeftPos = null;
    this.lastLeftClick = null;
    this.onFocusMain = null;
    this.onDoubleClick = null;
    this.pollTimer = null;
    this.stats = { calls: 0, drop: 0, rbutton: 0, hook: 0, hookCalls: 0, lastWParams: [] };
  }

  /** 创建视频容器子窗口。rect 为相对父窗口客户区的物理像素坐标。 */
  create(rect) {
    if (this.hwnd) return this.hwnd;
    this.rect = { ...rect };
    const hInstance = GetModuleHandleW(null);
    this.hwnd = CreateWindowExW(
      0,
      'Static',
      '',
      WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
      rect.x, rect.y, rect.width, rect.height,
      this.parent,
      null,
      hInstance,
      null
    );
    if (!this.hwnd || this.hwnd === 0n) throw new Error('Failed to create video container window');
    ShowWindow(this.hwnd, SW_SHOW);
    this.attach(this.hwnd);
    // 不安装任何全局钩子。视频区右键用进程内轮询鼠标按键状态实现，
    // 只读取自己的窗口矩形和按键状态，不吞事件、不夺焦点、不影响其它程序。
    this.pollTimer = setInterval(() => this.pollInput(), 8);
    this.pollTimer.unref && this.pollTimer.unref();
    return this.hwnd;
  }

  /**
   * 进程内轮询右键：mpv 以 --wid 嵌入时不处理鼠标右键，
   * 而跨进程 subclass 又会破坏 mpv 自己的输入。这里只读取按键状态和窗口矩形，
   * 在右键释放时通知 UI 弹原生菜单。不安装钩子，不拦截任何系统输入。
   */
  pollInput() {
    try {
      // 关键：鼠标坐标落在视频区矩形内，并不代表用户点的是播放器。
      // 设置窗口覆盖在播放器上方时，点设置项也会命中这个矩形；如果只看坐标，
      // 就会把主窗口抢回前台，设置窗口瞬间掉到播放器后面，导致无法操作。
      // 因此必须同时确认当前前台窗口属于播放器（主窗口或其原生子窗口）。
      const ours = this._foregroundIsOurs();
      const down = (GetAsyncKeyState(0x0002) & 0x8000) !== 0; // VK_RBUTTON
      this.stats.polls = (this.stats.polls || 0) + 1;
      if (down) this.stats.downSeen = (this.stats.downSeen || 0) + 1;
      if (down && !this.rightDown) {
        const pt = {};
        if (ours && GetCursorPos(pt) && this._pointInContainer(Number(pt.x), Number(pt.y))) {
          this.pendingRight = { x: Number(pt.x), y: Number(pt.y) };
        }
      }
      if (!down && this.rightDown) {
        const pos = this.pendingRight;
        this.pendingRight = null;
        if (pos && ours && this.onContextMenu) {
          this.stats.rbutton++;
          this.onContextMenu(pos);
        }
      }
      this.rightDown = down;

      // 左键点击视频区后，mpv 子进程会拿走 Windows 键盘焦点，导致空格等
      // 快捷键到不了 Electron。只在自己窗口内点击时把焦点交还顶层窗口，
      // 不使用全局钩子，也不会影响其它程序或覆盖在上面的设置窗口。
      const left = (GetAsyncKeyState(0x0001) & 0x8000) !== 0; // VK_LBUTTON
      if (left && !this.leftDown) this.stats.leftDownSeen = (this.stats.leftDownSeen || 0) + 1;
      if (!left && this.leftDown) this.stats.leftUpSeen = (this.stats.leftUpSeen || 0) + 1;
      if (left && !this.leftDown) {
        const pt = {};
        const got = GetCursorPos(pt);
        const inRect = got && this._pointInContainer(Number(pt.x), Number(pt.y));
        if (!ours || !inRect) {
          this.stats.leftDownSkipped = (this.stats.leftDownSkipped || 0) + 1;
          this.stats.lastSkip = { ours, inRect, t: Date.now() };
        }
        if (ours && inRect) {
          this.pendingLeftFocus = true;
          this.pendingLeftPos = { x: Number(pt.x), y: Number(pt.y) };
        }
      }
      if (!left && this.leftDown && !this.pendingLeftFocus) {
        this.stats.leftUpSkipped = (this.stats.leftUpSkipped || 0) + 1;
      }
      if (!left && this.leftDown && this.pendingLeftFocus) {
        this.pendingLeftFocus = false;
        if (!this._foregroundIsOurs()) this.stats.upNoForeground = (this.stats.upNoForeground || 0) + 1;
        if (this._foregroundIsOurs()) {
          if (this.onFocusMain) setImmediate(() => this.onFocusMain());
          // 双击识别：两次完整点击间隔 <=500ms 且位移 <=8px。mpv 以 --wid 嵌入时
          // 收不到真实鼠标消息，必须在 Electron 侧识别，再经 IPC 让 mpv 切换暂停。
          const now = Date.now();
          const pos = this.pendingLeftPos || { x: 0, y: 0 };
          const prev = this.lastLeftClick;
          if (prev && now - prev.t <= 500 &&
              Math.abs(pos.x - prev.x) <= 8 && Math.abs(pos.y - prev.y) <= 8) {
            this.lastLeftClick = null;
            this.stats.dblclick = (this.stats.dblclick || 0) + 1;
            if (this.onDoubleClick) setImmediate(() => this.onDoubleClick());
          } else {
            this.lastLeftClick = { t: now, x: pos.x, y: pos.y };
          }
        }
        this.pendingLeftPos = null;
      }
      this.leftDown = left;
    } catch (e) {
      // 轮询失败不应影响播放；保留最近错误便于端到端诊断。
      this.stats.lastError = String((e && e.stack) || e || '');
    }
  }

  /** 返回传给 mpv --wid 的十进制字符串。 */
  getWidArg() {
    if (!this.hwnd) throw new Error('Video container not created');
    return this.hwnd.toString(10);
  }

  move(rect) {
    if (!this.hwnd) return;
    this.rect = { ...rect };
    SetWindowPos(this.hwnd, 0n, rect.x, rect.y, rect.width, rect.height, SWP_NOZORDER | SWP_NOACTIVATE);
    // 同步约束已有子窗口，避免 mpv 的画面窗口越出容器压住控制栏。
    this._resizeChildren(rect.width, rect.height);
  }

  // SW_SHOWNA(8)：以不激活方式显示，显示/恢复视频窗口时不会抢走键盘焦点。
  show() { if (this.hwnd) { ShowWindow(this.hwnd, 8); this.visible = true; } }
  hide() { if (this.hwnd) { ShowWindow(this.hwnd, SW_HIDE); this.visible = false; } }
  isVisible() { return !!this.visible; }
  focus() { if (this.hwnd) SetFocus(this.hwnd); }

  /**
   * mpv 启动后调用：同步子窗口尺寸。
   * 绝不对 mpv 的子窗口做跨进程 subclass：mpv 窗口属于另一个进程，
   * SetWindowLongPtrW 替换它的 WndProc 会破坏 mpv 自身的输入处理（右键等），
   * 而且 CallWindowProcW 调用的是 mpv 进程地址，在 Electron 进程里无效。
   * 右键改由 mpv 的 mpvq_bridge.lua 通过 IPC 属性通知；拖放走 HTML DragEvent。
   */
  attachChildren() {
    if (!this.hwnd) return;
    // 清掉已经销毁的子窗口。
    for (const h of Array.from(this.children)) {
      if (!IsWindow(h)) this.children.delete(h);
    }
    const enumCb = koffi.register(hwnd => {
      if (hwnd && hwnd !== this.hwnd) {
        this.children.add(BigInt(hwnd));
        // mpv 的视频子窗口默认会抢走键盘焦点，导致 Electron 收不到空格等按键。
        // 只给它自己设置 NOACTIVATE：鼠标仍可用，但键盘焦点始终留在播放器窗口。
        try {
          const ex = Number(handleToBigInt(GetWindowLongPtrW(hwnd, GWL_EXSTYLE) || 0n));
          if (!(ex & WS_EX_NOACTIVATE)) {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, BigInt(ex | WS_EX_NOACTIVATE));
          }
        } catch (e) { /* 样式设置失败时仍有轮询焦点修正兜底 */ }
      }
      return true;
    }, koffi.pointer(EnumProc));
    try {
      EnumChildWindows(this.hwnd, enumCb, 0n);
    } finally {
      koffi.unregister(enumCb);
    }
    const { width, height } = this.rect;
    this._resizeChildren(width, height);
  }

  /** 当前前台窗口是否属于播放器主窗口（含 mpv 原生视频子窗口）。 */
  _foregroundIsOurs() {
    if (!this.hwnd || !this.parent) return false;
    return isWindowOrChild(this.parent, handleToBigInt(GetForegroundWindow()));
  }

  /** 屏幕坐标是否落在视频容器窗口内（含 mpv 视频子窗口）。 */
  _pointInContainer(x, y) {
    if (!this.hwnd) return false;
    const r = {};
    try {
      if (!GetWindowRect(this.hwnd, r)) return false;
      return x >= Number(r.left) && x <= Number(r.right) && y >= Number(r.top) && y <= Number(r.bottom);
    } catch (e) { return false; }
  }

  attach(hwnd) {
    if (!hwnd || this.subclasses.has(hwnd)) return;
    try {
      DragAcceptFiles(hwnd, true);
      const jsFn = (h, msg, wp, lp) => this._wndProc(h, msg, wp, lp);
      const cb = koffi.register(jsFn, koffi.pointer(WndProc));
      const old = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, cb);
      this.subclasses.set(hwnd, { jsFn, cb, old });
    } catch (e) {
      // 单个子窗口挂接失败不应影响播放；容器本身已在 create 时挂接。
      if (hwnd === this.hwnd) console.error('[win32] attach failed:', e.message);
    }
  }

  _wndProc(hwnd, msg, wParam, lParam) {
    this.stats.calls++;
    const entry = this.subclasses.get(hwnd);
    const prev = entry && entry.old;
    const callPrev = () => prev
      ? CallWindowProcW(prev, hwnd, msg, wParam, lParam)
      : DefWindowProcW(hwnd, msg, wParam, lParam);

    if (msg === WM_DROPFILES) {
      this.stats.drop++;
      let files = [];
      try { files = readDropFiles(lParam); } catch (e) { console.error('[win32] drop:', e.message); }
      if (files.length && this.onDropFiles) this.onDropFiles(files);
      return 0;
    }

    // 不拦截左键、不夺取焦点、不吞掉任何系统消息。
    // 视频区右键由 mpv 的 mpvq_bridge.lua 通过 user-data/mpvq/ctxmenu 属性通知主进程。


    if (msg === WM_PARENTNOTIFY && hwnd === this.hwnd) {
      this.stats.parentNotify = this.stats.parentNotify || [];
      const sub = Number(BigInt(wParam) & 0xffffn);
      this.stats.parentNotify.push(sub);
      if (this.stats.parentNotify.length > 20) this.stats.parentNotify.shift();
      if (sub === 0x0201 || sub === 0x0202) {
        setImmediate(() => { if (this.onFocusMain) this.onFocusMain(); });
      }
    }

    if (msg === WM_SIZE && hwnd === this.hwnd) {
      const w = Number(lParam & 0xffffn);
      const h = Number((lParam >> 16n) & 0xffffn);
      this.rect.width = w;
      this.rect.height = h;
      this._resizeChildren(w, h);
    }

    return callPrev();
  }

  _resizeChildren(width, height) {
    if (width < 1 || height < 1) return;
    for (const child of this.children) {
      try {
        if (IsWindow(child)) SetWindowPos(child, 0n, 0, 0, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
      } catch (e) { /* 子窗口可能刚被销毁 */ }
    }
  }

  /** 供端到端测试使用：构造一个真实的 HDROP 并投递 WM_DROPFILES。 */
  simulateDrop(paths) {
    if (!this.hwnd || !Array.isArray(paths) || !paths.length) return false;
    const parts = paths.map(p => Buffer.from(p + '\0', 'utf16le'));
    const total = 20 + parts.reduce((n, b) => n + b.length, 0) + 2;
    const drop = Buffer.alloc(total);
    drop.writeUInt32LE(20, 0);      // DROPFILES.pFiles
    drop.writeUInt32LE(1, 16);      // DROPFILES.fWide = TRUE
    let off = 20;
    for (const b of parts) { b.copy(drop, off); off += b.length; }
    drop.writeUInt16LE(0, off);     // 双 NUL 结尾
    const h = GlobalAlloc(0x0002, BigInt(total)); // GMEM_MOVEABLE
    const ptr = GlobalLock(h);
    RtlMoveMemory(ptr, drop, BigInt(total));
    GlobalUnlock(h);
    return !!PostMessageW(this.hwnd, WM_DROPFILES, 0n, h);
  }

  /** 供端到端测试使用：投递一次右键释放消息。 */
  simulateRightClick() {
    if (!this.hwnd) return false;
    return !!PostMessageW(this.hwnd, WM_RBUTTONUP, 0n, 0n);
  }

  /** 供端到端测试使用：模拟播放区右键（经由 mpv 脚本的 IPC 通道之外的本地路径）。 */
  simulateHookRightClick() {
    if (!this.hwnd) return false;
    if (this.onContextMenu) this.onContextMenu(cursorScreenPos() || undefined);
    return true;
  }

  /** 供端到端测试使用：在播放区中心注入真实双击（由 Electron 侧轮询识别）。 */
  simulateRealDoubleClick() {
    if (!this.hwnd) return false;
    // 两次点击都重新读取容器中心：窗口在焦点切换时可能移动，缓存坐标会落到容器外。
    const center = () => {
      const r = {};
      if (!GetWindowRect(this.hwnd, r)) return null;
      return {
        x: Math.round((Number(r.left) + Number(r.right)) / 2),
        y: Math.round((Number(r.top) + Number(r.bottom)) / 2)
      };
    };
    SetForegroundWindow(this.parent);
    // 先关掉此前测试可能遗留下来的原生菜单，否则输入会被菜单窗口截走。
    keybd_event(0x1b, 0, 0, 0n); // VK_ESCAPE down
    keybd_event(0x1b, 0, 2, 0n); // key up
    const first = center();
    if (!first || !SetCursorPos(first.x, first.y)) return false;
    const down = () => mouse_event(0x0002, 0, 0, 0, 0n); // LEFTDOWN
    const up = () => mouse_event(0x0004, 0, 0, 0, 0n);   // LEFTUP
    // 模拟真人点击：按住 70ms 再松开，间隔 30ms 后按第二下。
    // 注入的“瞬发”点击短于 8ms 轮询周期，轮询器根本看不到按下状态。
    down();
    setTimeout(() => {
      try {
        up();
        setTimeout(() => {
          try {
            const second = center();
            if (second) SetCursorPos(second.x, second.y);
            down();
            setTimeout(() => { try { up(); } catch (e) { /* ignore */ } }, 70);
          } catch (e) { /* ignore */ }
        }, 30);
      } catch (e) { /* ignore */ }
    }, 70);
    return true;
  }

  /** 供端到端测试使用：在播放区中心注入一格真实滚轮（正=上，负=下）。 */
  simulateWheel(delta) {
    if (!this.hwnd) return false;
    const r = {};
    if (!GetWindowRect(this.hwnd, r)) return false;
    const x = Math.round((Number(r.left) + Number(r.right)) / 2);
    const y = Math.round((Number(r.top) + Number(r.bottom)) / 2);
    SetForegroundWindow(this.parent);
    keybd_event(0x1b, 0, 0, 0n); // 关掉可能残留的原生菜单
    keybd_event(0x1b, 0, 2, 0n);
    if (!SetCursorPos(x, y)) return false;
    const data = Number(delta) < 0 ? 0xFFFFFF88 : 120; // -120 的 32 位补码
    mouse_event(0x0800, 0, 0, data, 0n); // MOUSEEVENTF_WHEEL
    return true;
  }

  /** 供端到端测试使用：注入一次真实的鼠标右键（会经过 WH_MOUSE 钩子）。 */
  simulateRealRightClick() {
    if (!this.hwnd) return false;
    const r = {};
    if (!GetWindowRect(this.hwnd, r)) return false;
    const x = Math.round((Number(r.left) + Number(r.right)) / 2);
    const y = Math.round((Number(r.top) + Number(r.bottom)) / 2);
    SetForegroundWindow(this.parent);
    // 先关掉此前测试可能遗留下来的原生菜单，否则输入会被菜单窗口截走。
    keybd_event(0x1b, 0, 0, 0n); // VK_ESCAPE down
    keybd_event(0x1b, 0, 2, 0n); // key up
    if (!SetCursorPos(x, y)) return false;
    mouse_event(0x0008, 0, 0, 0, 0n); // RIGHTDOWN
    mouse_event(0x0010, 0, 0, 0, 0n); // RIGHTUP
    return true;
  }

  /** 调试：返回容器与子窗口的屏幕矩形。 */
  rects() {
    const read = h => {
      try {
        const r = {};
        if (GetWindowRect(h, r)) {
          return {
            left: Number(r.left), top: Number(r.top),
            right: Number(r.right), bottom: Number(r.bottom)
          };
        }
      } catch (e) { /* ignore */ }
      return null;
    };
    const className = h => {
      try {
        const buf = Buffer.alloc(256);
        const n = GetClassNameW(h, buf, 128);
        return n ? buf.toString('utf16le', 0, n) : '';
      } catch (e) { return ''; }
    };
    return {
      container: Object.assign(read(this.hwnd) || {}, { cls: className(this.hwnd) }),
      children: Array.from(this.children).map(h => {
        const r = read(h);
        return r ? Object.assign(r, { cls: className(h) }) : null;
      }).filter(Boolean),
      stats: { ...this.stats },
      subclasses: this.subclasses.size,
      procs: Array.from(this.subclasses).map(([h, e]) => ({
        hwnd: h.toString(16),
        installed: String(e.cb),
        current: String(GetWindowLongPtrW(h, GWLP_WNDPROC))
      }))
    };
  }

  destroy() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    // 没有任何全局钩子需要卸载。
    for (const [hwnd, entry] of this.subclasses) {
      try {
        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, entry.old);
        koffi.unregister(entry.cb);
      } catch (e) { /* 退出阶段忽略 */ }
    }
    this.subclasses.clear();
    this.children.clear();
    if (this.hwnd) {
      try { DestroyWindow(this.hwnd); } catch (e) { /* ignore */ }
      this.hwnd = null;
    }
  }
}

function readDropFiles(hDrop) {
  const count = DragQueryFileW(hDrop, 0xffffffff, null, 0);
  const files = [];
  for (let i = 0; i < count; i++) {
    const len = DragQueryFileW(hDrop, i, null, 0);
    if (!len) continue;
    const buf = Buffer.alloc((len + 1) * 2);
    DragQueryFileW(hDrop, i, buf, len + 1);
    const value = buf.toString('utf16le').split('\0')[0];
    if (value) files.push(value);
  }
  DragFinish(hDrop);
  return files;
}

/** 返回当前鼠标的屏幕坐标（真实右键时光标就在点击位置）。 */
function cursorScreenPos() {
  try {
    const p = {};
    if (!GetCursorPos(p)) return null;
    return { x: Number(p.x), y: Number(p.y) };
  } catch (e) { return null; }
}

module.exports = { VideoContainer, handleToBigInt, user32, koffi, HWND, cursorScreenPos };
