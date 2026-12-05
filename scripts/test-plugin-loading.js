#!/usr/bin/env node
/** 验证第三方 mpv 插件放入 scripts/ 后能被自动加载，.disabled 则不加载。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MPV = path.join(ROOT, 'vendor', 'mpv', 'x64', 'mpv.exe');
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'mpcq-cfg-'));
const scripts = path.join(cfg, 'scripts');
fs.mkdirSync(scripts, { recursive: true });
const marker = path.join(cfg, 'loaded.marker');
const disabledMarker = path.join(cfg, 'disabled.marker');

fs.writeFileSync(path.join(scripts, 'third_party.lua'),
  `local f = io.open([[${marker}]], "w"); if f then f:write("ok"); f:close() end\n`);
fs.writeFileSync(path.join(scripts, 'bad_plugin.lua.disabled'),
  `local f = io.open([[${disabledMarker}]], "w"); if f then f:write("bad"); f:close() end\n`);

const child = spawn(MPV, ['--config-dir=' + cfg, '--idle=yes', '--no-terminal',
  '--vo=null', '--ao=null'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
child.stderr.on('data', d => { stderr += d.toString(); });
setTimeout(() => {
  const ok1 = fs.existsSync(marker);
  const ok2 = !fs.existsSync(disabledMarker);
  console.log(`${ok1 ? '[PASS]' : '[FAIL]'} 第三方 .lua 插件被 mpv 自动加载`);
  console.log(`${ok2 ? '[PASS]' : '[FAIL]'} .disabled 插件不会被加载`);
  if (stderr.trim()) console.log('mpv stderr:', stderr.slice(-600));
  child.kill();
  process.exit(ok1 && ok2 ? 0 : 1);
}, 1800);
