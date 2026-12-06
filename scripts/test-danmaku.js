#!/usr/bin/env node
/** 端到端验证 B 站 XML 弹幕插件：普通 XML + 压缩 XML。 */
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const MPV = path.join(ROOT, 'vendor', 'mpv', 'x64', 'mpv.exe');
const SCRIPT = path.join(ROOT, 'src', 'plugins', 'danmaku_xml.lua');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mpcq-dm-'));
for (const f of fs.readdirSync(os.tmpdir())) {
  if (/^mpcq-danmaku-\d+-\d+\.(ass|txt)$/.test(f)) {
    try { fs.unlinkSync(path.join(os.tmpdir(), f)); } catch (e) {}
  }
}
const PIPE = `\\\\.\\pipe\\mpcq-dm-${crypto.randomBytes(5).toString('hex')}`;

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<i>
  <chatserver>chat.bilibili.com</chatserver>
  <d p="1.000,1,25,16777215,1700000000,0,abc123,1">测试滚动弹幕</d>
  <d p="2.500,5,30,16711680,1700000000,0,abc124,2">顶部弹幕 &amp; 特殊字符 &lt;ok&gt;</d>
  <d p="3.000,4,25,65535,1700000000,0,abc125,3">底部弹幕</d>
  <d p="4.000,6,25,255,1700000000,0,abc126,4">Hello&#32;danmaku</d>
</i>`;
const plainXml = path.join(TMP, 'danmaku.xml');
const rawXml = path.join(TMP, 'danmaku.deflate.xml');
fs.writeFileSync(plainXml, xml, 'utf8');
fs.writeFileSync(rawXml, zlib.deflateRawSync(Buffer.from(xml, 'utf8')));

let id = 0;
const pending = new Map();
let buffer = '';
let socket;

function cmd(...args) {
  const rid = ++id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(rid); reject(new Error('timeout: ' + args.join(' '))); }, 8000);
    pending.set(rid, v => { clearTimeout(timer); resolve(v); });
    socket.write(JSON.stringify({ command: args, request_id: rid }) + '\n');
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function connect(n = 40) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(PIPE);
    s.setEncoding('utf8');
    s.once('error', () => {
      s.destroy();
      if (n <= 1) return reject(new Error('mpv IPC connect failed'));
      setTimeout(() => connect(n - 1).then(resolve, reject), 150);
    });
    s.once('connect', () => {
      s.on('data', chunk => {
        buffer += chunk;
        let i;
        while ((i = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch (e) { continue; }
          if (msg.request_id && pending.has(msg.request_id)) {
            pending.get(msg.request_id)(msg.data);
            pending.delete(msg.request_id);
          }
        }
      });
      socket = s;
      resolve();
    });
  });
}

(async () => {
  const env = { ...process.env, MPCQ_MPV_DIR: path.dirname(MPV) };
  const child = spawn(MPV, [
    `--input-ipc-server=${PIPE}`, '--idle=yes', '--no-config', '--vo=null', '--ao=null',
    `--script=${SCRIPT}`, '--image-display-duration=inf', '--msg-level=all=warn'
  ], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push(ok);
    console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail ? ' -> ' + detail : ''}`);
  };
  const findAss = () => {
    const files = fs.readdirSync(os.tmpdir()).filter(f => /^mpcq-danmaku-\d+-\d+\.ass$/.test(f));
    return files.length ? fs.readFileSync(path.join(os.tmpdir(), files[0]), 'utf8') : '';
  };
  try {
    await connect();
    await sleep(400);
    await cmd('loadfile', 'av://lavfi:testsrc2', 'replace');
    await sleep(900);
    const originalOverride = await cmd('get_property', 'secondary-sub-ass-override');

    await cmd('script-message-to', 'danmaku_xml', 'load', plainXml);
    await sleep(700);
    let tracks = await cmd('get_property', 'track-list') || [];
    let dm = tracks.find(t => t.type === 'sub' && String(t.title || '').includes('B站弹幕'));
    check('普通 XML 弹幕轨道已加载', !!dm, dm ? JSON.stringify(dm.title) : JSON.stringify(tracks.map(t => t.title)));
    const overrideWhileOn = await cmd('get_property', 'secondary-sub-ass-override');
    // mpv 把选项值 no 读回为布尔 false（而不是字符串 'no'）。
    check('弹幕激活时关闭副字幕 ASS 覆盖以保留滚动',
      overrideWhileOn === false || overrideWhileOn === 'no', String(overrideWhileOn));
    const ass = findAss();
    const moveTag = ass.match(/\\move\(1920,[^,]+,(-?\d+),/);
    check('滚动弹幕使用从右向左的 move 标签', !!moveTag && Number(moveTag[1]) < 0,
      moveTag ? moveTag[0] : 'no move tag');

    await cmd('script-message-to', 'danmaku_xml', 'off');
    await sleep(400);
    tracks = await cmd('get_property', 'track-list') || [];
    check('弹幕可关闭', !tracks.some(t => String(t.title || '').includes('B站弹幕')));
    const overrideAfterOff = await cmd('get_property', 'secondary-sub-ass-override');
    check('关闭弹幕后还原副字幕 ASS 覆盖', overrideAfterOff === originalOverride,
      `${originalOverride} -> ${overrideAfterOff}`);

    await cmd('script-message-to', 'danmaku_xml', 'load', rawXml);
    await sleep(900);
    tracks = await cmd('get_property', 'track-list') || [];
    dm = tracks.find(t => t.type === 'sub' && String(t.title || '').includes('B站弹幕'));
    check('压缩 XML 自动解压并加载', !!dm, dm ? JSON.stringify(dm.title) : 'no danmaku track');

    await cmd('script-message-to', 'danmaku_xml', 'off');
    await sleep(500);

    // 同名文件自动加载：用一张 1x1 PNG 当作视频，旁边放同名 XML。
    const crc32 = buf => {
      let c = ~0;
      for (const b of buf) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
      }
      return (~c) >>> 0;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const t = Buffer.from(type, 'ascii');
      const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
      return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
      chunk('IEND', Buffer.alloc(0))
    ]);
    const media = path.join(TMP, 'sample.png');
    fs.writeFileSync(media, png);
    fs.writeFileSync(path.join(TMP, 'sample.xml'), xml, 'utf8');
    await cmd('loadfile', media, 'replace');
    await sleep(1000);
    tracks = await cmd('get_property', 'track-list') || [];
    const auto = tracks.some(t => t.type === 'sub' && String(t.title || '').includes('B站弹幕'));
    await cmd('script-message-to', 'danmaku_xml', 'reload');
    await sleep(600);
    tracks = await cmd('get_property', 'track-list') || [];
    const manual = tracks.some(t => t.type === 'sub' && String(t.title || '').includes('B站弹幕'));
    check('同名 XML 随视频自动加载', auto, `auto=${auto} reload=${manual} path=${JSON.stringify(await cmd('get_property', 'path'))}`);
    await cmd('script-message-to', 'danmaku_xml', 'off');
    await sleep(500);

    const assFiles = fs.readdirSync(os.tmpdir()).filter(f => /^mpcq-danmaku-\d+-\d+\.ass$/.test(f));
    check('临时 ASS 文件已清理', assFiles.length === 0, `剩余 ${assFiles.length}`);
    if (stderr.trim()) console.log('mpv stderr:', stderr.slice(-1200));
  } catch (e) {
    console.error('ERROR', e.message, stderr.slice(-1200));
    checks.push(false);
  } finally {
    try { await cmd('quit'); } catch (e) {}
    socket && socket.destroy();
    child.kill();
    console.log(`\n${checks.filter(Boolean).length}/${checks.length} checks passed`);
    process.exit(checks.every(Boolean) ? 0 : 1);
  }
})();
