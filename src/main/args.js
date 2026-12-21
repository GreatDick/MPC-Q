'use strict';
/**
 * 解析「额外 mpv 启动参数」文本框。
 * 需要支持带空格的引号值，例如：
 *   --osd-font="Comic Sans MS" --title='My Video'
 * 否则简单按空白切分会把值拆成多个参数，甚至让后半段被 mpv 当成待播放文件。
 */
function parseExtraArgs(text) {
  if (!text || typeof text !== 'string') return [];
  const out = [];
  let cur = '';
  let quote = '';
  let tokenStarted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
        continue;
      }
      // 双引号内支持用反斜杠转义引号和反斜杠；Windows 路径里的普通反斜杠原样保留。
      if (quote === '"' && ch === '\\' && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === '\\')) {
        cur += text[++i];
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      tokenStarted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (tokenStarted || cur) {
        out.push(cur);
        cur = '';
        tokenStarted = false;
      }
      continue;
    }
    cur += ch;
    tokenStarted = true;
  }
  if (tokenStarted || cur) out.push(cur);
  return out;
}

module.exports = { parseExtraArgs };