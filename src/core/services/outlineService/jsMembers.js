// 类/接口/枚举成员大纲：方法、属性字段、接口签名、枚举成员
const {
  docBefore, matchPair, skipAngles, readSignature, readType, formatSig, analyzeInitializer,
} = require('./jsTokens');

const memberModifiers = new Set([
  'public', 'private', 'protected', 'static', 'async', 'readonly', 'abstract', 'override', 'declare', 'accessor',
]);
// 行尾仍表示表达式继续的 token（用于无分号字段的 ASI 边界判断）
const lineContinuers = new Set([
  '=', ',', '(', '[', '{', '+', '-', '*', '/', '.', '&&', '||', '??', '?', ':', '=>', '<', '>', '&', '|',
]);

function pushMember(items, doc, line, column, name, kind, endLine, detail) {
  items.push({ name, kind, line, column, endLine, detail, doc });
}

// 跳过装饰器 @a / @a.b(...)
function skipDecorators(tokens, index) {
  let m = index;
  while (tokens[m] && tokens[m].value === '@') {
    m += 1;
    if (tokens[m] && tokens[m].type === 'ident') {
      m += 1;
      while (tokens[m] && tokens[m].value === '.' && tokens[m + 1] && tokens[m + 1].type === 'ident') m += 2;
    }
    if (tokens[m] && tokens[m].value === '(') m = matchPair(tokens, m, '(', ')') + 1;
  }
  return m;
}

// 跳过字段剩余内容：顶层 ; / , 或换行后遇到新成员开头即止
function skipMemberRest(tokens, index, closeIndex) {
  let m = index;
  let depth = 0;
  while (m < closeIndex) {
    const token = tokens[m];
    if (token.type === 'comment') { m += 1; continue; }
    if (token.type === 'punct') {
      if (['(', '[', '{'].includes(token.value)) depth += 1;
      else if ([')', ']', '}'].includes(token.value)) {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && (token.value === ';' || token.value === ',')) break;
    }
    const next = tokens[m + 1];
    if (depth === 0 && next && next.line > token.line) {
      const continues = token.type === 'punct' && lineContinuers.has(token.value);
      const startsMember = next.type === 'ident' || next.type === 'string'
        || next.value === '@' || next.value === '*' || next.value === '[';
      if (!continues && startsMember) break;
    }
    m += 1;
  }
  return m;
}

// 解析类体/接口体 [openIndex, closeIndex] 之间的成员
function parseMembers(tokens, source, openIndex, closeIndex, items, context) {
  let m = openIndex + 1;
  while (m < closeIndex) {
    const token = tokens[m];
    if (!token || token.type === 'comment') { m += 1; continue; }
    if (token.value === ';' || token.value === ',') { m += 1; continue; }
    m = skipDecorators(tokens, m);
    if (m >= closeIndex) break;
    const memberStart = m;
    const doc = docBefore(tokens, memberStart);
    while (tokens[m] && tokens[m].type === 'ident' && memberModifiers.has(tokens[m].value)) m += 1;
    // get/set 访问器前缀
    if (tokens[m] && (tokens[m].value === 'get' || tokens[m].value === 'set')
      && tokens[m + 1] && tokens[m + 1].type === 'ident' && tokens[m + 2] && tokens[m + 2].value === '(') {
      m += 1;
    }
    if (tokens[m] && tokens[m].value === '*') m += 1;
    const nameToken = tokens[m];
    if (!nameToken || m >= closeIndex) break;
    if (nameToken.value === '[') { // 计算属性名/索引签名：整段跳过
      const bracketEnd = matchPair(tokens, m, '[', ']');
      const after = skipMemberRest(tokens, bracketEnd + 1, closeIndex);
      m = Math.max(after, memberStart + 1);
      continue;
    }
    if (nameToken.type !== 'ident' && nameToken.type !== 'string' && nameToken.type !== 'number') {
      m = memberStart + 1;
      continue;
    }
    const name = nameToken.type === 'string' ? nameToken.value.slice(1, -1) : nameToken.value;
    m += 1;
    if (tokens[m] && (tokens[m].value === '?' || tokens[m].value === '!')) m += 1;
    m = skipAngles(tokens, m);
    // 方法
    if (tokens[m] && tokens[m].value === '(') {
      const sig = readSignature(tokens, source, m);
      let after = sig.after;
      let endLine = tokens[after - 1] ? tokens[after - 1].line : nameToken.line;
      if (tokens[after] && tokens[after].value === '{') {
        const bodyClose = matchPair(tokens, after, '{', '}');
        endLine = tokens[bodyClose].line;
        after = bodyClose + 1;
      } else if (tokens[after] && tokens[after].value === ';') {
        after += 1;
      }
      pushMember(items, doc, tokens[memberStart].line, tokens[memberStart].col, name, 'method', endLine, formatSig(sig));
      m = after;
      continue;
    }
    // 属性/字段
    let typeText = '';
    if (tokens[m] && tokens[m].value === ':') {
      const typeRead = readType(tokens, source, m + 1, ['=', ';', ',']);
      typeText = typeRead.text;
      m = typeRead.end;
    }
    let kind = 'property';
    let detail = typeText;
    let endLine = nameToken.line;
    if (tokens[m] && tokens[m].value === '=') {
      const init = analyzeInitializer(tokens, source, m + 1, closeIndex);
      if (init && init.isFn) {
        kind = 'method';
        detail = init.detail;
        endLine = init.endLine;
        m = init.end;
      } else {
        m = skipMemberRest(tokens, m + 1, closeIndex);
        endLine = tokens[m - 1] ? tokens[m - 1].line : nameToken.line;
      }
    } else {
      m = skipMemberRest(tokens, m, closeIndex);
      endLine = tokens[m - 1] ? tokens[m - 1].line : nameToken.line;
    }
    while (tokens[m] && (tokens[m].value === ';' || tokens[m].value === ',')) m += 1;
    pushMember(items, doc, tokens[memberStart].line, tokens[memberStart].col, name, kind, endLine, detail);
    if (context === 'interface' && m <= memberStart) m = memberStart + 1; // 防死循环兜底
  }
}

// 枚举成员：A = 1, B = 'x'（kind: property）
function parseEnum(tokens, source, openIndex, closeIndex, items) {
  let m = openIndex + 1;
  while (m < closeIndex) {
    const token = tokens[m];
    if (token.type === 'comment' || token.value === ',' || token.value === ';') { m += 1; continue; }
    if (token.type !== 'ident' && token.type !== 'string') { m += 1; continue; }
    const name = token.type === 'string' ? token.value.slice(1, -1) : token.value;
    let endLine = token.line;
    let detail = '';
    m += 1;
    if (tokens[m] && tokens[m].value === '=') {
      const from = m + 1;
      let j = from;
      let depth = 0;
      while (j < closeIndex) {
        const t = tokens[j];
        if (t.type === 'punct') {
          if (['(', '[', '{'].includes(t.value)) depth += 1;
          else if ([')', ']', '}'].includes(t.value)) depth -= 1;
          else if (depth === 0 && (t.value === ',' || t.value === ';')) break;
        }
        if (depth === 0 && tokens[j + 1] && tokens[j + 1].line > t.line) break;
        j += 1;
      }
      const raw = source.slice(tokens[from] ? tokens[from].start : token.end, tokens[j - 1] ? tokens[j - 1].end : token.end);
      detail = raw ? `= ${raw.replace(/\s+/g, ' ').trim()}` : '';
      endLine = tokens[j - 1] ? tokens[j - 1].line : token.line;
      m = j;
    }
    while (tokens[m] && (tokens[m].value === ',' || tokens[m].value === ';')) m += 1;
    pushMember(items, '', token.line, token.col, name, 'property', endLine, detail);
  }
}

module.exports = { parseMembers, parseEnum };
