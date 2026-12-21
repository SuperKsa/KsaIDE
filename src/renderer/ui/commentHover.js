// hover 注释解析：同一行右侧单行注释优先；否则自声明行向上跳过空行取最近注释（遇到非空内容即停止）
(function () {
  const ui = window.soloUi;

  const stripLineComment = (text) => text.replace(/^\s*\/\/\s?/, '').trimEnd();

  // 在一行里找真正的 // 注释起点（跳过字符串字面量内部的 //）
  const findLineComment = (text) => {
    let quote = null;
    for (let i = 0; i < text.length - 1; i += 1) {
      const char = text[i];
      if (quote) {
        if (char === '\\') { i += 1; continue; }
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'" || char === '`') { quote = char; continue; }
      if (char === '/' && text[i + 1] === '/') return i;
    }
    return -1;
  };

  // lines：文件行数组（0 基）；lineNumber：1 基声明行号
  const resolve = (lines, lineNumber) => {
    const lineText = lines[lineNumber - 1] || '';
    if (!lineText.trim()) return '';
    // 1) 同一行右侧注释（仅注释本身的行跳过）
    if (!lineText.trimStart().startsWith('//')) {
      const idx = findLineComment(lineText);
      if (idx > 0 && lineText.slice(0, idx).trim()) return stripLineComment(lineText.slice(idx)).trim();
    }
    // 2) 向上跳过空行，首条非空行必须是注释（否则视为没有注释）
    let i = lineNumber - 2;
    while (i >= 0 && !lines[i].trim()) i -= 1;
    if (i < 0) return '';
    const candidate = lines[i];
    const trimmed = candidate.trim();
    if (trimmed.startsWith('//')) {
      const collected = [stripLineComment(candidate)];
      let j = i - 1;
      while (j >= 0 && lines[j].trim().startsWith('//')) {
        collected.unshift(stripLineComment(lines[j]));
        j -= 1;
      }
      return collected.join('\n').trim();
    }
    if (trimmed.endsWith('*/')) {
      const collected = [];
      let j = i;
      while (j >= 0) {
        collected.unshift(lines[j]);
        if (lines[j].includes('/*')) break;
        j -= 1;
      }
      const block = collected.join('\n');
      const open = block.indexOf('/*');
      if (open < 0) return '';
      return block
        .slice(open + 2, block.lastIndexOf('*/'))
        .split('\n')
        .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
        .join('\n')
        .trim();
    }
    return '';
  };

  ui.commentHover = { resolve };
})();
