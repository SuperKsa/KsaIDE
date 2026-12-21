// 自研 JS/TS 词法扫描：产出带位置/偏移的 token（含注释、字符串、模板、正则），
// 大纲解析只消费 token，避免注释与字符串里的文本被误判成声明
const punctuators = [
  '>>>=', '...', '===', '!==', '>>>', '**=', '<<=', '>>=', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=',
  '%=', '&=', '|=', '^=', '<<', '>>', '**',
];

// 这些词后面的 `/` 更可能是正则字面量而非除号
const regexPreceding = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
  'case', 'do', 'else', 'yield', 'await', 'export', 'default', 'extends',
]);

// 引号字符串：处理转义；未闭合到行尾为止（不吞后续代码）
function scanQuoted(source, i) {
  const quote = source[i];
  let k = i + 1;
  while (k < source.length) {
    const ch = source[k];
    if (ch === '\\') { k += 2; continue; }
    if (ch === quote) return k + 1;
    if (ch === '\n') return k;
    k += 1;
  }
  return k;
}

// 模板字符串：跳过 ${ 表达式 }（可嵌套模板/引号字符串），返回闭合反引号之后的下标
function scanTemplateExpr(source, i) {
  let depth = 1;
  let k = i;
  while (k < source.length) {
    const ch = source[k];
    if (ch === '`') { k = scanTemplate(source, k); continue; }
    if (ch === '"' || ch === "'") { k = scanQuoted(source, k); continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (!depth) return k + 1;
    }
    k += 1;
  }
  return k;
}

function scanTemplate(source, i) {
  let k = i + 1;
  while (k < source.length) {
    const ch = source[k];
    if (ch === '\\') { k += 2; continue; }
    if (ch === '`') return k + 1;
    if (ch === '$' && source[k + 1] === '{') { k = scanTemplateExpr(source, k + 2); continue; }
    k += 1;
  }
  return k;
}

// 正则字面量：字符类内 `/` 不是结束；跨行判定非法返回 -1
function scanRegex(source, i) {
  let k = i + 1;
  let inClass = false;
  while (k < source.length) {
    const ch = source[k];
    if (ch === '\n') return -1;
    if (ch === '\\') { k += 2; continue; }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      k += 1;
      while (k < source.length && /[a-z]/i.test(source[k])) k += 1;
      return k;
    }
    k += 1;
  }
  return -1;
}

function regexAllowed(tokens) {
  for (let k = tokens.length - 1; k >= 0; k -= 1) {
    const token = tokens[k];
    if (token.type === 'comment') continue;
    if (token.type === 'punct') {
      return ![')', ']', '}', '++', '--'].includes(token.value);
    }
    if (token.type === 'ident') return regexPreceding.has(token.value);
    return false; // 字符串/数字/正则之后是除号
  }
  return true;
}

function tokenize(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const emit = (type, start, end, sLine, sCol) => {
    tokens.push({ type, value: source.slice(start, end), start, end, line: sLine, col: sCol });
    for (let k = start; k < end; k += 1) {
      if (source[k] === '\n') { line += 1; lineStart = k + 1; }
    }
    i = end;
  };
  while (i < len) {
    const ch = source[i];
    const start = i;
    const sLine = line;
    const sCol = i - lineStart + 1;
    if (ch === '\n') { line += 1; lineStart = i + 1; i += 1; continue; }
    if (/\s/.test(ch)) { i += 1; continue; }
    let end = i + 1;
    let type = 'punct';
    if (ch === '/' && source[i + 1] === '/') {
      end = i + 2;
      while (end < len && source[end] !== '\n') end += 1;
      type = 'comment';
    } else if (ch === '/' && source[i + 1] === '*') {
      end = source.indexOf('*/', i + 2);
      end = end < 0 ? len : end + 2;
      type = 'comment';
    } else if (ch === '"' || ch === "'") {
      end = scanQuoted(source, i);
      type = 'string';
    } else if (ch === '`') {
      end = scanTemplate(source, i);
      type = 'template';
    } else if (/[A-Za-z_$]/.test(ch)) {
      end = i + 1;
      while (end < len && /[\w$]/.test(source[end])) end += 1;
      type = 'ident';
    } else if (/[0-9]/.test(ch)) {
      end = i + 1;
      while (end < len && /[\w.]/.test(source[end])) end += 1;
      type = 'number';
    } else if (ch === '/' && regexAllowed(tokens)) {
      const regexEnd = scanRegex(source, i);
      if (regexEnd > 0) { end = regexEnd; type = 'regex'; }
    }
    if (type === 'punct') {
      const multi = punctuators.find((p) => source.startsWith(p, start));
      if (multi) end = start + multi.length;
    }
    emit(type, start, end, sLine, sCol);
  }
  return tokens;
}

module.exports = { tokenize };
