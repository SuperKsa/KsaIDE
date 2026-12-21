// Python 大纲：词法扫描（注释 / 单引号 / 三引号字符串），按缩进归属识别 def / class 与 docstring
function tokenizePy(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  while (i < len) {
    const ch = source[i];
    if (ch === '\n') { line += 1; i += 1; lineStart = i; continue; }
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '#') {
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    const start = i;
    const sLine = line;
    const sCol = i - lineStart + 1;
    const triple = source.startsWith('"""', i) || source.startsWith("'''", i);
    if (triple) {
      const quote = source.slice(i, i + 3);
      i += 3;
      while (i < len && !source.startsWith(quote, i)) {
        if (source[i] === '\\') i += 1;
        if (source[i] === '\n') { line += 1; lineStart = i + 1; }
        i += 1;
      }
      i = Math.min(len, i + 3);
      tokens.push({ type: 'string', value: source.slice(start, i), start, end: i, line: sLine, col: sCol });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\') i += 1;
        i += 1;
      }
      i = Math.min(len, i + 1);
      tokens.push({ type: 'string', value: source.slice(start, i), start, end: i, line: sLine, col: sCol });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      while (i < len && /\w/.test(source[i])) i += 1;
      tokens.push({ type: 'ident', value: source.slice(start, i), start, end: i, line: sLine, col: sCol });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      while (i < len && /[\w.]/.test(source[i])) i += 1;
      tokens.push({ type: 'number', value: source.slice(start, i), start, end: i, line: sLine, col: sCol });
      continue;
    }
    const twoChar = source.slice(i, i + 2);
    if (twoChar === '->' || twoChar === ':=') {
      i += 2;
      tokens.push({ type: 'punct', value: twoChar, start, end: i, line: sLine, col: sCol });
      continue;
    }
    i += 1;
    tokens.push({ type: 'punct', value: ch, start, end: i, line: sLine, col: sCol });
  }
  return tokens;
}

// 三引号/单引号字符串 token 去引号（docstring 文本）
function stripPyString(raw) {
  if (raw.startsWith('"""') || raw.startsWith("'''")) {
    return raw.slice(3, raw.length >= 6 ? -3 : raw.length).split('\n').map((text) => text.trim()).join('\n').trim();
  }
  if (raw.startsWith('"') || raw.startsWith("'")) return raw.slice(1, raw.length > 1 ? -1 : raw.length).trim();
  return raw.trim();
}

function parsePy(source) {
  const tokens = tokenizePy(source);
  // 按行归组 token：{ line, from, to, indent }
  const rows = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const last = rows[rows.length - 1];
    if (last && last.line === token.line) {
      last.to = index + 1;
    } else {
      rows.push({ line: token.line, from: index, to: index + 1, indent: token.col - 1 });
    }
  }
  const items = [];
  const classStack = []; // { indent }

  // 块结束行：后续缩进更深的最后一行
  const blockEnd = (rowIndex) => {
    const baseIndent = rows[rowIndex].indent;
    let endLine = rows[rowIndex].line;
    for (let k = rowIndex + 1; k < rows.length; k += 1) {
      if (rows[k].indent <= baseIndent) break;
      endLine = rows[k].line;
    }
    return endLine;
  };

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    while (classStack.length && row.indent <= classStack[classStack.length - 1].indent) classStack.pop();
    const lineTokens = tokens.slice(row.from, row.to);
    let k = 0;
    if (lineTokens[k] && lineTokens[k].value === 'async') k += 1;
    const head = lineTokens[k];
    if (!head || (head.value !== 'def' && head.value !== 'class')) continue;
    const nameToken = lineTokens[k + 1];
    if (!nameToken || nameToken.type !== 'ident') continue;
    const isClass = head.value === 'class';
    // 参数/基类列表：跨行按全局 token 配对圆括号
    const flatIndex = row.from + k + 2;
    let detail = '';
    if (tokens[flatIndex] && tokens[flatIndex].value === '(') {
      let depth = 0;
      let close = flatIndex;
      for (let j = flatIndex; j < tokens.length; j += 1) {
        if (tokens[j].value === '(') depth += 1;
        else if (tokens[j].value === ')') {
          depth -= 1;
          if (!depth) { close = j; break; }
        }
      }
      const inner = source.slice(tokens[flatIndex].end, tokens[close].start).replace(/\s+/g, ' ').trim();
      detail = `(${inner})`;
      // 返回注解 -> Type（同一行内）
      for (let j = close + 1; j < tokens.length && tokens[j].line === row.line; j += 1) {
        if (tokens[j].value === ':') break;
        if (tokens[j].value === '->') {
          let end = j + 1;
          while (end < tokens.length && tokens[end].line === row.line && tokens[end].value !== ':') end += 1;
          const ret = source.slice(tokens[j].end, tokens[end - 1] ? tokens[end - 1].end : tokens[j].end).trim();
          detail += ` -> ${ret}`;
          break;
        }
      }
    }
    const endLine = blockEnd(rowIndex);
    // docstring：紧随其后的更深缩进行若以字符串开头即视为文档
    let doc = '';
    const nextRow = rows[rowIndex + 1];
    if (nextRow && nextRow.indent > row.indent) {
      const nextToken = tokens[nextRow.from];
      if (nextToken && nextToken.type === 'string') doc = stripPyString(nextToken.value);
    }
    const inClass = classStack.length > 0 && row.indent > classStack[classStack.length - 1].indent;
    items.push({
      name: nameToken.value,
      kind: isClass ? 'class' : (inClass ? 'method' : 'function'),
      line: row.line,
      column: head.col,
      endLine,
      detail,
      doc,
    });
    if (isClass) classStack.push({ indent: row.indent });
  }
  return items;
}

module.exports = { parsePy };
