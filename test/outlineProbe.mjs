// 大纲解析纯逻辑探针（node，不启动 GUI）：对真实源码文件断言能提取顶层声明与 IIFE 成员赋值
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { createOutlineService } = require('D:/JOB/KsaIDE2/solo-studio/src/core/services/outlineService');

const fakeFileService = {
  read(file, cb) {
    return cb({ path: file, content: fs.readFileSync(file, 'utf8') });
  },
};
const service = createOutlineService({ fileService: fakeFileService });
const outline = (file) => service.outline(file, (value) => value);

const root = 'D:/JOB/KsaIDE2/solo-studio';
const cases = [
  [`${root}/src/renderer/ui/tabRow.js`, ['ui.createTabRow', 'animateFlip']],
  [`${root}/src/renderer/views/editorView.js`, ['languageByExt', 'views.createEditorView', 'themes', 'themeBg']],
  [`${root}/src/renderer/views/explorerPanel.js`, ['views.createExplorerPanel']],
  [`${root}/src/renderer/stores/appStore.js`, ['actions', 'selectors', 'store']],
  [`${root}/src/core/services/fileService/index.js`, ['createFileService', 'mediaTypes']],
  [`${root}/package.json`, ['name', 'scripts', 'dependencies']],
  [`${root}/src/renderer/styles/theme.css`, ['.solo-tab', '.solo-tab--active']],
];

let failed = 0;
for (const [file, expected] of cases) {
  const result = outline(file);
  const names = (result.items || []).map((item) => item.name);
  const ok = expected.every((name) => names.includes(name));
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${file.split('/').slice(-2).join('/')} items=${names.length} :: ${names.slice(0, 12).join(', ')}`);
  if (!ok) console.log('   expected:', expected.join(', '));
}
console.log(`\n==== outlineProbe fail=${failed} ====`);
process.exit(failed ? 1 : 0);
