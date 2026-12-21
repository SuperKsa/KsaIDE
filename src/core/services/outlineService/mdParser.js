// Markdown 标题大纲：跳过围栏代码块（``` / ~~~），提取 ATX 标题（# ~ ######）
function parseMd(source) {
  const items = [];
  const lines = source.split('\n');
  let fenced = false;
  let fenceChar = '';

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const trimmed = raw.trimStart();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const mark = fence[1][0];
      if (!fenced) {
        fenced = true;
        fenceChar = mark;
      } else if (mark === fenceChar) {
        fenced = false;
      }
      continue;
    }
    if (fenced) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (!heading) continue;
    const name = heading[2].replace(/\s+#+\s*$/, '').trim();
    if (!name) continue;
    const column = raw.indexOf('#') + 1;
    items.push({
      name, kind: 'heading', line: index + 1, column, endLine: index + 1, detail: '', doc: '',
    });
  }
  return items;
}

module.exports = { parseMd };
