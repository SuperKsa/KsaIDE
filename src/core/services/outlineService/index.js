// 大纲域服务：按扩展名分派自研词法解析器，产出带位置/签名/文档注释的符号列表
// 支持 js/ts/jsx/tsx/mjs/cjs + json + css + html + md + py；其余扩展名返回空 items
const fs = require('node:fs');
const path = require('node:path');
const { parseJs } = require('./jsParser');
const { parseJson } = require('./jsonParser');
const { parseCss } = require('./cssParser');
const { parseHtml } = require('./htmlParser');
const { parseMd } = require('./mdParser');
const { parsePy } = require('./pyParser');

const parsers = {
  '.js': parseJs, '.jsx': parseJs, '.mjs': parseJs, '.cjs': parseJs, '.ts': parseJs, '.tsx': parseJs,
  '.json': parseJson,
  '.css': parseCss,
  '.html': parseHtml,
  '.md': parseMd,
  '.py': parsePy,
};

function createOutlineService() {
  // 文件系统错误翻译成 HTTP 语义：缺失 404，其余 400（与 fileService 一致）
  const attempt = (run) => {
    try {
      return run();
    } catch (error) {
      error.status = error.code === 'ENOENT' ? 404 : 400;
      throw error;
    }
  };

  return {
    outline(file, cb) {
      return cb(
        attempt(() => {
          const parse = parsers[path.extname(file).toLowerCase()];
          if (!parse) {
            fs.statSync(file); // 不支持的类型也要校验文件存在（缺失 404）
            return { path: file, items: [] };
          }
          return { path: file, items: parse(fs.readFileSync(file, 'utf8')) };
        })
      );
    },
  };
}

module.exports = { createOutlineService };
