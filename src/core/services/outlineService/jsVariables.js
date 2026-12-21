// JS/TS 变量声明大纲：const / let / var（含箭头函数/函数表达式识别、多声明项、ASI 无分号）
const { textBetween, readType, analyzeInitializer } = require('./jsTokens');

const statementHeads = new Set(['const', 'let', 'var', 'function', 'class', 'export', 'interface', 'type', 'enum']);
const lineContinuers = new Set([
  '=', ',', '(', '[', '{', '+', '-', '*', '/', '.', '&&', '||', '??', '?', ':', '=>', '<', '>', '&', '|',
]);

// 语句结束下标（分号或深度 0 的 ASI 换行+新语句头）；返回 ; 的下标或末尾
function findStatementEnd(tokens, start) {
  let depth = 0;
  for (let k = start; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type === 'comment') continue;
    if (token.type === 'punct') {
      if (['(', '[', '{'].includes(token.value)) depth += 1;
      else if ([')', ']', '}'].includes(token.value)) {
        if (depth === 0) return k;
        depth -= 1;
      } else if (depth === 0 && token.value === ';') return k;
    }
    const next = tokens[k + 1];
    if (depth === 0 && next && next.line > token.line) {
      const continues = token.type === 'punct' && lineContinuers.has(token.value);
      if (!continues && statementHeads.has(next.value)) return k + 1;
    }
  }
  return tokens.length;
}

// 按顶层逗号切分声明项：逗号后是「标识符 + =:/ 或结尾」才算下一项（避免泛型/对象字面量里的逗号误切）
function splitDeclarators(tokens, start, end) {
  const ranges = [];
  let depth = 0;
  let from = start;
  for (let k = start; k < end; k += 1) {
    const token = tokens[k];
    if (token.type !== 'punct') continue;
    if (['(', '[', '{'].includes(token.value)) depth += 1;
    else if ([')', ']', '}'].includes(token.value)) depth -= 1;
    else if (depth === 0 && token.value === ',') {
      const next = tokens[k + 1];
      const after = tokens[k + 2];
      const isNext = next && next.type === 'ident' && after && ['=', ':', ',', ';'].includes(after.value);
      if (isNext) {
        ranges.push([from, k]);
        from = k + 1;
      }
    }
  }
  if (from < end) ranges.push([from, end]);
  return ranges;
}

function readDeclarator(tokens, source, from, to, word, base) {
  const nameToken = tokens[from];
  if (!nameToken || nameToken.type !== 'ident') return null;
  let m = from + 1;
  if (tokens[m] && (tokens[m].value === '!' || tokens[m].value === '?')) m += 1;
  let typeText = '';
  if (tokens[m] && tokens[m].value === ':') {
    const typeRead = readType(tokens, source, m + 1, [',', ';', '=']);
    typeText = typeRead.text;
    m = typeRead.end;
  }
  let kind = word === 'const' ? 'const' : 'variable';
  let detail = typeText;
  let endLine = tokens[to - 1] ? tokens[to - 1].line : nameToken.line;
  if (tokens[m] && tokens[m].value === '=') {
    const init = analyzeInitializer(tokens, source, m + 1, to);
    if (init && init.isFn) {
      kind = 'function';
      detail = init.detail;
      endLine = init.endLine;
    } else if (!typeText) {
      const initText = textBetween(source, tokens, m + 1, to);
      detail = initText ? `= ${initText.length > 50 ? `${initText.slice(0, 50)}…` : initText}` : '';
    }
  }
  return { name: nameToken.value, kind, line: base.line, column: base.column, endLine, detail, doc: base.doc };
}

// 解析一条 const/let/var 语句的全部声明项；返回下一个待扫描下标（跳过 ;）
function readVariables(tokens, source, k, word, base, items) {
  const end = findStatementEnd(tokens, k + 1);
  const ranges = splitDeclarators(tokens, k + 1, end);
  ranges.forEach(([from, to], position) => {
    const itemBase = position === 0 ? base : {
      line: tokens[from].line, column: tokens[from].col, doc: '',
    };
    const item = readDeclarator(tokens, source, from, to, word, itemBase);
    if (item) items.push(item);
  });
  return tokens[end] && tokens[end].value === ';' ? end + 1 : end;
}

module.exports = { readVariables };
