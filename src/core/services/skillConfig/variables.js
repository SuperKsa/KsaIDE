// Skill / 提示词变量替换：读取 Skill Markdown 后先把动态占位符替换为真实值再送入模型（见 问题沟通 §8.2）。
// 通用变量：date/time/week/day/month/year/hour/minute/second；模块变量由调用方通过 extra 传入（workspace、taskTitle 等）。
const weekNames = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const pad = (value) => String(value).padStart(2, '0');

function buildVariables(extra = {}) {
  const now = new Date();
  return {
    year: String(now.getFullYear()),
    month: pad(now.getMonth() + 1),
    day: pad(now.getDate()),
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    hour: pad(now.getHours()),
    minute: pad(now.getMinutes()),
    second: pad(now.getSeconds()),
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
    week: weekNames[now.getDay()],
    ...extra,
  };
}

// 只替换已提供的变量；未知占位符原样保留，避免把提示词里的示例误删
function renderVariables(text, variables) {
  const vars = variables || buildVariables();
  return String(text || '').replace(/\$\{([a-zA-Z_][\w]*)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== undefined && vars[key] !== null
      ? String(vars[key])
      : match
  ));
}

module.exports = { buildVariables, renderVariables };
