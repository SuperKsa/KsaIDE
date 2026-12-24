// 大纲域服务：按扩展名分派自研词法解析器，产出带位置/签名/文档注释的符号列表
// 支持 js/ts/jsx/tsx/mjs/cjs + json + css + html + md + py；其余扩展名返回空 items
// 文件内容经注入的 readFile（fileService.read）获取：本地同步、远程返回 Promise，本服务透明转交
const path = require('node:path');
const { parseJs } = require('./jsParser');
const { parseJson } = require('./jsonParser');
const { parseCss } = require('./cssParser');
const { parseHtml } = require('./htmlParser');
const { parseMd } = require('./mdParser');
const { parsePy } = require('./pyParser');

// Vue 单文件组件：提取 <script> / <script setup> 块用 JS 解析器提取符号
const parseVue = (source) => {
  const match = String(source || '').match(/<script[^>]*>([\s\S]*?)<\/script>/i);
  return match ? parseJs(match[1]) : [];
};

const parsers = {
  '.js': parseJs, '.jsx': parseJs, '.mjs': parseJs, '.cjs': parseJs, '.ts': parseJs, '.tsx': parseJs,
  '.vue': parseVue,
  '.json': parseJson,
  '.css': parseCss,
  '.html': parseHtml,
  '.md': parseMd,
  '.py': parsePy,
};

function createOutlineService({ fileService } = {}) {
  return {
    outline(file, cb) {
      const parse = parsers[path.extname(file).toLowerCase()];
      if (!parse) return cb({ path: file, items: [] });
      const source = fileService.read(file, (value) => value);
      if (source && typeof source.then === 'function') {
        return cb(source.then((data) => ({ path: file, items: parse(data.content) })));
      }
      return cb({ path: file, items: parse(source.content) });
    },
  };
}

module.exports = { createOutlineService };
