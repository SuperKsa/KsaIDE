// JSON 对象键大纲：字符级词法扫描，用容器栈判定「对象内期待键」位置，仅把后随冒号的字符串当 key
function parseJson(source) {
  const items = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const stack = []; // 容器栈：{ type: '{' | '[' , expectKey }
  let pendingKey = null;

  while (i < len) {
    const ch = source[i];
    if (ch === '\n') { line += 1; i += 1; lineStart = i; continue; }
    if (/\s/.test(ch)) { i += 1; continue; }
    const top = stack[stack.length - 1];
    if (ch === '"') {
      const start = i;
      const sLine = line;
      const sCol = i - lineStart + 1;
      i += 1;
      while (i < len) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '"') { i += 1; break; }
        if (source[i] === '\n') { line += 1; lineStart = i + 1; }
        i += 1;
      }
      if (top && top.type === '{' && top.expectKey) {
        const raw = source.slice(start, i);
        let name = raw.slice(1, -1);
        try { name = JSON.parse(raw); } catch { /* 非法转义按原样取内文 */ }
        pendingKey = { name, line: sLine, column: sCol };
      } else {
        pendingKey = null;
      }
      continue;
    }
    if (ch === '{') { stack.push({ type: '{', expectKey: true }); pendingKey = null; i += 1; continue; }
    if (ch === '[') { stack.push({ type: '[', expectKey: false }); pendingKey = null; i += 1; continue; }
    if (ch === '}' || ch === ']') { stack.pop(); pendingKey = null; i += 1; continue; }
    if (ch === ',') {
      if (top && top.type === '{') top.expectKey = true;
      pendingKey = null;
      i += 1;
      continue;
    }
    if (ch === ':') {
      if (pendingKey) {
        items.push({ name: pendingKey.name, kind: 'key', line: pendingKey.line, column: pendingKey.column, detail: '', doc: '' });
        pendingKey = null;
      }
      if (top && top.type === '{') top.expectKey = false;
      i += 1;
      continue;
    }
    // 其他字面量/数字/非法字符：整段跳过
    pendingKey = null;
    if (top && top.type === '{') top.expectKey = false;
    const start = i;
    while (i < len && !/[\s,:{}[\]"]/.test(source[i])) i += 1;
    if (i === start) i += 1;
  }
  return items;
}

module.exports = { parseJson };
