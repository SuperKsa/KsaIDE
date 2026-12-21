// CSS 选择器大纲：字符级扫描跳过注释/字符串，按 `{` 前的选择器文本产出规则项（@ 规则只作容器不产出）
function parseCss(source) {
  const items = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let buffer = '';
  let bufferStart = null;
  const blocks = []; // 与 { } 对齐的块栈：选择器项或 null（@规则/容器）

  const append = (text, startLine, startCol) => {
    if (!bufferStart) bufferStart = { line: startLine, col: startCol };
    buffer += text;
  };

  while (i < len) {
    const ch = source[i];
    if (ch === '\n') { line += 1; i += 1; lineStart = i; continue; }
    // 注释：跳过（不进入选择器文本）
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') { line += 1; lineStart = i + 1; }
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    // 字符串：整体进选择器文本，内部 { } ; 不打断
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const sLine = line;
      const sCol = i - lineStart + 1;
      let raw = ch;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') { raw += source[i] + (source[i + 1] || ''); i += 2; continue; }
        if (source[i] === '\n') { line += 1; lineStart = i + 1; }
        raw += source[i];
        i += 1;
      }
      if (i < len) { raw += source[i]; i += 1; }
      append(raw, sLine, sCol);
      continue;
    }
    if (ch === '{') {
      const selector = buffer.replace(/\s+/g, ' ').trim();
      const start = bufferStart;
      buffer = '';
      bufferStart = null;
      if (selector && !selector.startsWith('@') && start) {
        const item = {
          name: selector, kind: 'selector', line: start.line, column: start.col, endLine: start.line, detail: '', doc: '',
        };
        items.push(item);
        blocks.push(item);
      } else {
        blocks.push(null);
      }
      i += 1;
      continue;
    }
    if (ch === '}') {
      const item = blocks.pop();
      if (item) item.endLine = line;
      buffer = '';
      bufferStart = null;
      i += 1;
      continue;
    }
    if (ch === ';') {
      buffer = '';
      bufferStart = null;
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      if (buffer) buffer += ch;
      i += 1;
      continue;
    }
    append(ch, line, i - lineStart + 1);
    i += 1;
  }
  return items;
}

module.exports = { parseCss };
