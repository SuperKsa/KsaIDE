// JS/TS 顶层声明大纲：function / class / interface / type / enum / const·let·var（含 export / default 前缀）
// 第 7 轮补充：识别成员链赋值（ui.createTabRow = (...) => {} / views.createX = function ...），修复 IIFE 包装文件大纲为空
const { tokenize } = require('./jsLexer');
const { docBefore, textBetween, matchPair, skipAngles, readSignature, formatSig, analyzeInitializer } = require('./jsTokens');
const { parseMembers, parseEnum } = require('./jsMembers');
const { readVariables } = require('./jsVariables');

// 成员链赋值：ident(.ident)+ = function/箭头/值；返回赋值表达式结束后的下标（非成员赋值返回 null）
function readMemberAssignment(tokens, source, index, items) {
  let k = index;
  const parts = [tokens[k].value];
  k += 1;
  while (tokens[k] && tokens[k].value === '.' && tokens[k + 1] && tokens[k + 1].type === 'ident') {
    parts.push(tokens[k + 1].value);
    k += 2;
  }
  if (parts.length < 2) return null;
  if (!tokens[k] || tokens[k].value !== '=') return null;
  const name = parts.join('.');
  const base = { line: tokens[index].line, column: tokens[index].col, doc: docBefore(tokens, index) };
  const initStart = k + 1;
  const init = analyzeInitializer(tokens, source, initStart, tokens.length);
  if (init) {
    pushItem(items, base, name, 'function', init.endLine, init.detail);
    return init.end;
  }
  // 非函数赋值：取等号右侧直到分号/括号配平/顶层换行
  let end = initStart;
  let depth = 0;
  while (end < tokens.length) {
    const token = tokens[end];
    if (token.type === 'punct') {
      if (['(', '[', '{'].includes(token.value)) depth += 1;
      else if ([')', ']', '}'].includes(token.value)) {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && token.value === ';') break;
    }
    const next = tokens[end + 1];
    if (depth === 0 && next && next.line > token.line) {
      const continues = token.type === 'punct' && ['=', '|', '&', '?', ':', '.', '+', '-', '*', '/'].includes(token.value);
      if (!continues) break;
    }
    end += 1;
  }
  const raw = textBetween(source, tokens, initStart, end);
  const detail = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
  pushItem(items, base, name, 'property', tokens[end - 1] ? tokens[end - 1].line : tokens[index].line, detail);
  return end > initStart ? end : initStart;
}

const modifierWords = ['export', 'default', 'declare', 'abstract', 'async'];
const declarationHeads = new Set(['function', 'class', 'interface', 'type', 'enum', 'const', 'let', 'var']);

function pushItem(items, base, name, kind, endLine, detail) {
  items.push({ name, kind, line: base.line, column: base.column, endLine, detail, doc: base.doc });
}

function parseJs(source) {
  const tokens = tokenize(source);
  const items = [];
  scanScope(tokens, source, 0, tokens.length, items);
  return items;
}

// 识别 IIFE 包装 `(function () {` / `(() => {`：返回函数体 `{` 的下标，非 IIFE 返回 -1
function iifeBodyOpen(tokens, i) {
  if (!tokens[i] || tokens[i].value !== '(') return -1;
  if (tokens[i + 1] && tokens[i + 1].value === 'function') {
    let m = i + 2;
    if (tokens[m] && tokens[m].type === 'ident') m += 1;
    m = skipAngles(tokens, m);
    if (!tokens[m] || tokens[m].value !== '(') return -1;
    const close = matchPair(tokens, m, '(', ')');
    return tokens[close + 1] && tokens[close + 1].value === '{' ? close + 1 : -1;
  }
  if (tokens[i + 1] && tokens[i + 1].value === '(') {
    const close = matchPair(tokens, i + 1, '(', ')');
    if (tokens[close + 1] && tokens[close + 1].value === '=>' && tokens[close + 2] && tokens[close + 2].value === '{') {
      return close + 2;
    }
  }
  return -1;
}

// 扫描一个顶层作用域（文件顶层或 IIFE 函数体）：深度 0 才产出声明
function scanScope(tokens, source, start, end, items) {
  let depth = 0;
  let i = start;
  while (i < end) {
    const token = tokens[i];
    if (token.type === 'comment') { i += 1; continue; }
    if (depth === 0 && token.type === 'punct' && token.value === '(') {
      const bodyOpen = iifeBodyOpen(tokens, i);
      if (bodyOpen >= 0) {
        const close = matchPair(tokens, bodyOpen, '{', '}');
        scanScope(tokens, source, bodyOpen + 1, close, items);
        i = close + 1;
        continue;
      }
    }
    if (token.type === 'punct' && token.value === '{') { depth += 1; i += 1; continue; }
    if (token.type === 'punct' && token.value === '}') { depth -= 1; i += 1; continue; }
    if (depth > 0) { i += 1; continue; }
    if (token.type === 'ident') {
      const memberNext = readMemberAssignment(tokens, source, i, items);
      if (memberNext !== null) { i = memberNext; continue; }
    }
    const next = readDeclaration(tokens, source, i, items);
    i = next === null ? i + 1 : next;
  }
}

function readDeclaration(tokens, source, index, items) {
  let k = index;
  while (tokens[k] && tokens[k].type === 'ident' && modifierWords.includes(tokens[k].value)) {
    const word = tokens[k].value;
    if (word === 'async' && !(tokens[k + 1] && tokens[k + 1].value === 'function')) break;
    if (word === 'default' && !(tokens[k - 1] && tokens[k - 1].value === 'export')) break;
    k += 1;
  }
  let head = tokens[k];
  if (!head || head.type !== 'ident') return null;
  let word = head.value;
  if (word === 'const' && tokens[k + 1] && tokens[k + 1].value === 'enum') {
    word = 'enum';
    k += 1;
  }
  if (!declarationHeads.has(word)) return null;
  const declToken = tokens[index];
  const base = { line: declToken.line, column: declToken.col, doc: docBefore(tokens, index) };
  if (word === 'function') return readFunction(tokens, source, k, base, items);
  if (word === 'class') return readClass(tokens, source, k, base, items);
  if (word === 'interface') return readInterface(tokens, source, k, base, items);
  if (word === 'type') return readTypeAlias(tokens, source, k, base, items);
  if (word === 'enum') return readEnum(tokens, source, k, base, items);
  return readVariables(tokens, source, k, word, base, items);
}

function readFunction(tokens, source, k, base, items) {
  let m = k + 1;
  if (tokens[m] && tokens[m].value === '*') m += 1;
  const nameToken = tokens[m];
  if (!nameToken || nameToken.type !== 'ident') return null;
  m += 1;
  m = skipAngles(tokens, m);
  if (!tokens[m] || tokens[m].value !== '(') return null;
  const sig = readSignature(tokens, source, m);
  let after = sig.after;
  let endLine = tokens[after - 1] ? tokens[after - 1].line : nameToken.line;
  if (tokens[after] && tokens[after].value === '{') {
    const close = matchPair(tokens, after, '{', '}');
    endLine = tokens[close].line;
    after = close + 1;
  } else if (tokens[after] && tokens[after].value === ';') {
    after += 1;
  }
  pushItem(items, base, nameToken.value, 'function', endLine, formatSig(sig));
  return after;
}

function readClass(tokens, source, k, base, items) {
  let m = k + 1;
  const nameToken = tokens[m];
  if (!nameToken || nameToken.type !== 'ident') return null;
  m = skipAngles(tokens, m + 1);
  let detail = '';
  if (tokens[m] && tokens[m].value === 'extends') {
    const from = m + 1;
    let j = from;
    while (tokens[j] && tokens[j].value !== '{' && tokens[j].value !== 'implements') j += 1;
    detail = `extends ${textBetween(source, tokens, from, j)}`;
    m = j;
  }
  while (tokens[m] && tokens[m].value !== '{') m += 1;
  if (!tokens[m]) return null;
  const close = matchPair(tokens, m, '{', '}');
  pushItem(items, base, nameToken.value, 'class', tokens[close].line, detail);
  parseMembers(tokens, source, m, close, items, 'class');
  return close + 1;
}

function readInterface(tokens, source, k, base, items) {
  let m = k + 1;
  const nameToken = tokens[m];
  if (!nameToken || nameToken.type !== 'ident') return null;
  m = skipAngles(tokens, m + 1);
  let detail = '';
  if (tokens[m] && tokens[m].value === 'extends') {
    const from = m + 1;
    let j = from;
    while (tokens[j] && tokens[j].value !== '{') j += 1;
    detail = `extends ${textBetween(source, tokens, from, j)}`;
    m = j;
  }
  while (tokens[m] && tokens[m].value !== '{') m += 1;
  if (!tokens[m]) return null;
  const close = matchPair(tokens, m, '{', '}');
  pushItem(items, base, nameToken.value, 'interface', tokens[close].line, detail);
  parseMembers(tokens, source, m, close, items, 'interface');
  return close + 1;
}

function readTypeAlias(tokens, source, k, base, items) {
  let m = k + 1;
  const nameToken = tokens[m];
  if (!nameToken || nameToken.type !== 'ident') return null;
  m = skipAngles(tokens, m + 1);
  if (!tokens[m] || tokens[m].value !== '=') return null;
  const from = m + 1;
  let j = from;
  let depth = 0;
  while (j < tokens.length) {
    const token = tokens[j];
    if (token.type === 'comment') { j += 1; continue; }
    if (token.type === 'punct') {
      if (['(', '[', '{', '<'].includes(token.value)) depth += 1;
      else if ([')', ']', '}', '>'].includes(token.value)) {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && token.value === ';') break;
    }
    const next = tokens[j + 1];
    if (depth === 0 && next && next.line > token.line) {
      const continues = token.type === 'punct' && ['=', '|', '&', ',', '<', '(', '=>', ':', '?', '[', '{'].includes(token.value);
      const nextContinues = next.type === 'punct' && ['|', '&'].includes(next.value);
      if (!continues && !nextContinues) break;
    }
    j += 1;
  }
  const raw = textBetween(source, tokens, from, j);
  const detail = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
  pushItem(items, base, nameToken.value, 'type', tokens[j - 1] ? tokens[j - 1].line : nameToken.line, detail);
  return tokens[j] && tokens[j].value === ';' ? j + 1 : j;
}

function readEnum(tokens, source, k, base, items) {
  let m = k + 1;
  const nameToken = tokens[m];
  if (!nameToken || nameToken.type !== 'ident') return null;
  m += 1;
  while (tokens[m] && tokens[m].value !== '{') m += 1;
  if (!tokens[m]) return null;
  const close = matchPair(tokens, m, '{', '}');
  pushItem(items, base, nameToken.value, 'enum', tokens[close].line, '');
  parseEnum(tokens, source, m, close, items);
  return close + 1;
}

module.exports = { parseJs };
