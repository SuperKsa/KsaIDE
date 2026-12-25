// 思考提示标题：从流式思考/回答内容中提取一条随内容更新的短标题，替代“xxx正在思考/发言”这类占位文案。
const PROTOCOL_TITLES = new Set(['回复', '开场', '判断', '标题', '理解', '发言', '总结', '会议结论', '复核结论', '工作安排', '概述']);
const clip = (text, max = 26) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
};
const cleanInline = (text) => String(text || '')
  .replace(/^[*_`~>\s]+|[*_`~]+$/g, '')
  .replace(/\*\*|__|`/g, '')
  .replace(/\s+/g, ' ')
  .trim();
const headingText = (line) => {
  const match = /^#{1,6}\s+(.+)$/.exec(line);
  return match ? cleanInline(match[1]) : '';
};

export function thinkingTitle(text, fallback = '正在分析') {
  const raw = String(text || '').replace(/\r/g, '').trim();
  if (!raw) return fallback;
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const title = headingText(line);
    if (title && !PROTOCOL_TITLES.has(title)) return clip(title);
  }
  for (const line of lines) {
    const title = headingText(line);
    if (title && PROTOCOL_TITLES.has(title)) continue;
    const bold = /^\*\*([^*]{2,40})\*\*/.exec(line);
    if (bold) {
      const clean = clip(cleanInline(bold[1]));
      if (clean) return clean;
    }
    const first = cleanInline(line.replace(/^[-*•>]\s*/, '').replace(/^\d+[.、)]\s*/, ''));
    if (!first) continue;
    return clip(first.split(/[。！？!?；;]/)[0].trim() || first) || fallback;
  }
  return fallback;
}
