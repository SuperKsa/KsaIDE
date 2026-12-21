// JS token 级工具：文档注释提取、括号配对、泛型/签名/类型片段读取、初始化表达式分类（箭头/函数表达式）
function cleanDoc(raw) {
  if (raw.startsWith('/**')) {
    return raw
      .replace(/^\/\*\*/, '')
      .replace(/\*\/$/, '')
      .split('\n')
      .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
      .join('\n')
      .trim();
  }
  return raw.replace(/^\/\/\s?/, '').trim();
}

// 取声明前紧邻注释：/** … */ 块 或 连续 // 行
function docBefore(tokens, index) {
  const prev = tokens[index - 1];
  if (!prev || prev.type !== 'comment') return '';
  if (prev.value.startsWith('/**')) return cleanDoc(prev.value);
  if (!prev.value.startsWith('//')) return '';
  const lines = [];
  let k = index - 1;
  let expectLine = prev.line;
  while (k >= 0 && tokens[k].type === 'comment' && tokens[k].value.startsWith('//') && tokens[k].line === expectLine) {
    lines.unshift(cleanDoc(tokens[k].value));
    expectLine -= 1;
    k -= 1;
  }
  return lines.join('\n').trim();
}

// token 区间原文（压缩空白）
function textBetween(source, tokens, from, to) {
  if (to <= from || !tokens[from]) return '';
  return source.slice(tokens[from].start, tokens[to - 1].end).replace(/\s+/g, ' ').trim();
}

function matchPair(tokens, index, open, close) {
  let depth = 0;
  for (let k = index; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type !== 'punct') continue;
    if (token.value === open) depth += 1;
    else if (token.value === close) {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return tokens.length - 1;
}

// 跳过 TS 泛型参数 <...>；不像泛型时原样返回
function skipAngles(tokens, index) {
  if (!tokens[index] || tokens[index].value !== '<') return index;
  let depth = 0;
  for (let k = index; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type !== 'punct') continue;
    if (token.value === '<') depth += 1;
    else if (token.value === '>') { depth -= 1; if (!depth) return k + 1; }
    else if (token.value === '>>') { depth -= 2; if (depth <= 0) return k + 1; }
    else if (token.value === '>>>') { depth -= 3; if (depth <= 0) return k + 1; }
    else if ([';', '{', '}'].includes(token.value)) return index;
  }
  return index;
}

// 读类型片段：按括号深度走，到 stops / 顶层换行（ASI）停；返回 { text, end }
function readType(tokens, source, start, stops) {
  let depth = 0;
  let k = start;
  for (; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type === 'comment') continue;
    if (token.type === 'punct') {
      if (depth === 0 && stops.includes(token.value)) break;
      if (['(', '[', '{', '<'].includes(token.value)) depth += 1;
      else if ([')', ']', '}', '>'].includes(token.value)) {
        if (depth === 0) break;
        depth -= 1;
      }
    } else if (depth === 0 && token.type === 'ident' && stops.includes(token.value)) break;
    const next = tokens[k + 1];
    if (depth === 0 && next && next.line > token.line) {
      const continues = token.type === 'punct' && ['|', '&', '=>', ':', '?', '<', '(', '[', '{', '=', '.', ','].includes(token.value);
      const nextContinues = next.type === 'punct' && ['|', '&', '=>', ')', ']', '}', '>', ';', ','].includes(next.value);
      if (!continues && !nextContinues) break;
    }
  }
  return { text: textBetween(source, tokens, start, k), end: k };
}

// 函数/方法签名：参数原文 + 可选返回类型；after 指向签名后的首 token（{ / => / ; / , 等）
function readSignature(tokens, source, parenIndex) {
  const close = matchPair(tokens, parenIndex, '(', ')');
  const inner = source.slice(tokens[parenIndex].end, tokens[close].start).replace(/\s+/g, ' ').trim();
  let k = close + 1;
  let ret = '';
  if (tokens[k] && tokens[k].value === ':') {
    const typeRead = readType(tokens, source, k + 1, ['{', '=>', ';', ',']);
    ret = typeRead.text;
    k = typeRead.end;
  }
  return { inner, ret, after: k };
}

const formatSig = (sig) => `(${sig.inner})${sig.ret ? ` => ${sig.ret}` : ''}`;

// 判断初始化表达式是否为箭头函数/函数表达式，产出签名 detail 与结束行
function analyzeInitializer(tokens, source, start, limit) {
  let k = start;
  if (tokens[k] && tokens[k].value === 'async') {
    const next = tokens[k + 1];
    const isFnHead = next && (next.value === 'function' || next.value === '('
      || (next.type === 'ident' && tokens[k + 2] && tokens[k + 2].value === '=>'));
    if (isFnHead) k += 1;
  }
  if (tokens[k] && tokens[k].value === 'function') {
    let m = k + 1;
    if (tokens[m] && tokens[m].value === '*') m += 1;
    if (tokens[m] && tokens[m].type === 'ident') m += 1;
    m = skipAngles(tokens, m);
    if (!tokens[m] || tokens[m].value !== '(') return null;
    const sig = readSignature(tokens, source, m);
    let after = sig.after;
    let endLine = tokens[after - 1] ? tokens[after - 1].line : tokens[m].line;
    if (tokens[after] && tokens[after].value === '{') {
      const close = matchPair(tokens, after, '{', '}');
      endLine = tokens[close].line;
      after = close + 1;
    }
    return { isFn: true, detail: formatSig(sig), endLine, end: after };
  }
  let inner = '';
  let m = k;
  if (tokens[m] && tokens[m].value === '(') {
    const close = matchPair(tokens, m, '(', ')');
    inner = source.slice(tokens[m].end, tokens[close].start).replace(/\s+/g, ' ').trim();
    m = close + 1;
  } else if (tokens[m] && tokens[m].type === 'ident' && tokens[m + 1] && tokens[m + 1].value === '=>') {
    inner = tokens[m].value;
    m += 1;
  } else {
    return null;
  }
  let ret = '';
  if (tokens[m] && tokens[m].value === ':') {
    const typeRead = readType(tokens, source, m + 1, ['=>']);
    ret = typeRead.text;
    m = typeRead.end;
  }
  if (!tokens[m] || tokens[m].value !== '=>') return null;
  m += 1;
  let endLine;
  if (tokens[m] && tokens[m].value === '{') {
    const close = matchPair(tokens, m, '{', '}');
    endLine = tokens[close].line;
    m = close + 1;
  } else {
    let j = m;
    let depth = 0;
    while (j < limit) {
      const token = tokens[j];
      if (token.type === 'punct') {
        if (depth === 0 && (token.value === ',' || token.value === ';')) break;
        if (['(', '[', '{'].includes(token.value)) depth += 1;
        else if ([')', ']', '}'].includes(token.value)) {
          if (depth === 0) break;
          depth -= 1;
        }
      }
      j += 1;
    }
    endLine = tokens[j - 1] ? tokens[j - 1].line : tokens[m - 1].line;
    m = j;
  }
  return { isFn: true, detail: `(${inner})${ret ? ` => ${ret}` : ''}`, endLine, end: m };
}

module.exports = {
  docBefore, textBetween, matchPair, skipAngles, readType, readSignature, formatSig, analyzeInitializer,
};
