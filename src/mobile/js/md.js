// 自研安全 Markdown → DOM：先分词再建节点，永不注入 HTML（文本一律 textContent）
(function () {
  const M = window.soloMobile;
  const { h } = M;

  const inlinePatterns = [
    { re: /`([^`\n]+)`/, make: (m) => h('code', { text: m[1] }) },
    { re: /\*\*([^*]+)\*\*/, make: (m) => h('strong', { text: m[1] }) },
    { re: /~~([^~]+)~~/, make: (m) => h('del', { text: m[1] }) },
    { re: /\*([^*\n]+)\*/, make: (m) => h('em', { text: m[1] }) },
    {
      re: /\[([^\]]+)\]\(([^)\s]+)\)/,
      make: (m) => (/^https?:\/\//i.test(m[2])
        ? h('a', { href: m[2], target: '_blank', rel: 'noreferrer', text: m[1] })
        : h('span', { text: m[0] })),
    },
  ];

  // 行内：反复取「最靠前的命中」切成 文本 / 元素 序列，避免正则互相吞并
  function inlineNodes(text, out) {
    const nodes = out || [];
    let rest = String(text);
    while (rest) {
      let best = null;
      for (const pattern of inlinePatterns) {
        const match = pattern.re.exec(rest);
        if (match && (best === null || match.index < best.match.index)) best = { pattern, match };
      }
      if (!best) break;
      if (best.match.index > 0) nodes.push(document.createTextNode(rest.slice(0, best.match.index)));
      nodes.push(best.pattern.make(best.match));
      rest = rest.slice(best.match.index + best.match[0].length);
    }
    if (rest) nodes.push(document.createTextNode(rest));
    return nodes;
  }

  const isBlockStart = (line) => /^(\s*([-*+]|\d+\.)\s+|#{1,6}\s+|>\s?|```)/.test(line);

  function render(text) {
    const frag = document.createDocumentFragment();
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }

      const fence = line.match(/^```(\S*)\s*$/);
      if (fence) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
        i += 1;
        frag.append(h('pre', {}, h('code', { text: codeLines.join('\n') })));
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const level = Math.min(heading[1].length, 3);
        frag.append(h(`h${level}`, {}, ...inlineNodes(heading[2].trim())));
        i += 1;
        continue;
      }

      if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
        frag.append(h('hr'));
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^>\s?/, '')); i += 1; }
        frag.append(h('blockquote', {}, ...inlineNodes(quote.join('\n'))));
        continue;
      }

      const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
      if (listMatch) {
        const ordered = /\d/.test(listMatch[2]);
        const list = h(ordered ? 'ol' : 'ul');
        while (i < lines.length) {
          const item = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
          if (!item) break;
          const body = item[3].replace(/^\[( |x|X)\]\s*/, (whole, mark) => (mark === ' ' ? '☐ ' : '☑ '));
          list.append(h('li', {}, ...inlineNodes(body)));
          i += 1;
        }
        frag.append(list);
        continue;
      }

      const paragraph = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { paragraph.push(lines[i]); i += 1; }
      frag.append(h('p', {}, ...inlineNodes(paragraph.join('\n'))));
    }
    return frag;
  }

  M.md = { render, inlineNodes };
})();
