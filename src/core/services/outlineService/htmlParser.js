// HTML id 大纲：词法级扫描标签与属性（跳过注释、引号内文本、script/style 内容），提取 id 属性
function parseHtml(source) {
  const items = [];
  const len = source.length;
  const lower = source.toLowerCase();
  let i = 0;
  let line = 1;
  let lineStart = 0;

  const countLines = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (source[k] === '\n') { line += 1; lineStart = k + 1; }
    }
  };

  while (i < len) {
    const ch = source[i];
    if (ch === '\n') { line += 1; i += 1; lineStart = i; continue; }
    if (ch !== '<') { i += 1; continue; }
    // 注释整段跳过
    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      const stop = end < 0 ? len : end + 3;
      countLines(i, stop);
      i = stop;
      continue;
    }
    if (!source[i + 1] || !/[A-Za-z]/.test(source[i + 1])) { i += 1; continue; }
    const tagLine = line;
    const tagCol = i - lineStart + 1;
    let k = i + 1;
    let tagName = '';
    while (k < len && /[A-Za-z0-9:-]/.test(source[k])) { tagName += source[k]; k += 1; }
    let selfClosed = false;
    // 属性扫描：引号内允许 > 与换行
    while (k < len) {
      const c = source[k];
      if (c === '\n') { line += 1; lineStart = k + 1; k += 1; continue; }
      if (/\s/.test(c)) { k += 1; continue; }
      if (c === '>') { k += 1; break; }
      if (c === '/' && source[k + 1] === '>') { selfClosed = true; k += 2; break; }
      if (c === '/') { k += 1; continue; }
      const nameStart = k;
      while (k < len && !/[\s=/>]/.test(source[k])) k += 1;
      const attrName = source.slice(nameStart, k);
      while (k < len && /\s/.test(source[k])) {
        if (source[k] === '\n') { line += 1; lineStart = k + 1; }
        k += 1;
      }
      let value = null;
      if (source[k] === '=') {
        k += 1;
        while (k < len && /\s/.test(source[k])) {
          if (source[k] === '\n') { line += 1; lineStart = k + 1; }
          k += 1;
        }
        if (source[k] === '"' || source[k] === "'") {
          const quote = source[k];
          k += 1;
          const valueStart = k;
          while (k < len && source[k] !== quote) {
            if (source[k] === '\n') { line += 1; lineStart = k + 1; }
            k += 1;
          }
          value = source.slice(valueStart, k);
          k += 1;
        } else {
          const valueStart = k;
          while (k < len && !/[\s>]/.test(source[k])) k += 1;
          value = source.slice(valueStart, k);
        }
      }
      if (attrName.toLowerCase() === 'id' && value) {
        items.push({
          name: value, kind: 'id', line: tagLine, column: tagCol, detail: tagName, doc: '',
        });
      }
    }
    i = k;
    // script/style 内容不是标签：跳到闭合标签前
    if (!selfClosed && (tagName.toLowerCase() === 'script' || tagName.toLowerCase() === 'style')) {
      const closeAt = lower.indexOf(`</${tagName.toLowerCase()}`, i);
      const stop = closeAt < 0 ? len : closeAt;
      countLines(i, stop);
      i = stop;
    }
  }
  return items;
}

module.exports = { parseHtml };
