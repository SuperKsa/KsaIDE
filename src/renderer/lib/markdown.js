// 自研安全 Markdown 解析：零依赖、不解析原始 HTML（所有文本先转义）
// 输出块列表供 MarkdownBody.vue 渲染：{ type:'code', lang, code } 或 { type:'html', html }
export const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// 行内语法：先抽出行内代码占位，避免内部被强调/链接规则误伤
export const inline = (text) => {
  const codes = [];
  let html = escapeHtml(text).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label, href) => {
    const decoded = href.replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(decoded) && !/^mailto:/i.test(decoded)) return whole;
    return `<a class="md-link" href="#" data-href="${href}">${label}</a>`;
  });
  html = html
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
  return html.replace(/\u0000(\d+)\u0000/g, (_, idx) => `<code class="md-inline-code">${codes[Number(idx)]}</code>`);
};

export const parseBlocks = (lines) => {
  const out = [];
  let i = 0;
  const horizontalRule = /^\s*([-*_])\s*(\1\s*){2,}$/;
  const listLine = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // 跳过收尾围栏
      out.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push({ type: 'html', html: `<h${level} class="md-heading md-h${level}">${inline(heading[2].trim())}</h${level}>` });
      i += 1;
      continue;
    }
    if (horizontalRule.test(line)) {
      out.push({ type: 'html', html: '<hr class="md-hr"/>' });
      i += 1;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push({ type: 'html', html: `<blockquote class="md-quote">${quoteLines.map((q) => `<div class="md-quote-line">${inline(q)}</div>`).join('')}</blockquote>` });
      continue;
    }
    // 表格：当前行含 | 且下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((row) => `<tr>${headers.map((_, idx) => `<td>${inline(row[idx] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push({ type: 'html', html: `<table class="md-table">${thead}${tbody}</table>` });
      continue;
    }
    const listMatch = line.match(listLine);
    if (listMatch) {
      const baseIndent = listMatch[1].length;
      let ordered = /\d+\./.test(listMatch[2]);
      const items = [];
      while (i < lines.length) {
        const match = lines[i].match(listLine);
        if (!match || match[1].length < baseIndent) break;
        if (match[1].length > baseIndent) {
          if (items.length) items[items.length - 1].sub.push(lines[i].trim().replace(/^([-*+]|\d+\.)\s+/, '· '));
          i += 1;
          continue;
        }
        if (/\d+\./.test(match[2])) ordered = true;
        items.push({ text: match[3], sub: [] });
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      const listHtml = items.map((item) => {
        let text = item.text;
        let prefix = '';
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          const done = !!task[1].trim();
          prefix = `<span class="md-task${done ? ' md-task--done' : ''}">${done ? '☑' : '☐'}</span>`;
          text = task[2];
        }
        const subs = item.sub.length ? `<div class="md-list-sub">${item.sub.map((s) => inline(s)).join('<br>')}</div>` : '';
        return `<li>${prefix}${inline(text)}${subs}</li>`;
      }).join('');
      out.push({ type: 'html', html: `<${tag} class="md-list">${listHtml}</${tag}>` });
      continue;
    }
    // 普通段落：连续非块级行合并，行间保留换行
    const paraLines = [];
    while (i < lines.length) {
      const current = lines[i];
      if (!current.trim()) break;
      if (/^```/.test(current) || /^(#{1,6})\s+/.test(current) || /^\s*>\s?/.test(current)
        || listLine.test(current) || horizontalRule.test(current)) break;
      if (current.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) break;
      paraLines.push(current);
      i += 1;
    }
    out.push({ type: 'html', html: `<p class="md-p">${paraLines.map((p) => inline(p)).join('<br>')}</p>` });
  }
  return out;
};

// 去掉 Windows 常见的 UTF-8 BOM（否则首行标题/列表无法匹配语法，被当作普通段落）
export const renderBlocks = (text) => parseBlocks(String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n'));
