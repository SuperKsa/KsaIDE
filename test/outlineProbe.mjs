// 大纲解析纯逻辑探针（node，不启动 GUI）：对真实源码文件断言能提取顶层声明与 IIFE 成员赋值
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// 仓库根按本文件位置推导，换机器/换目录都能直接跑
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createOutlineService } = require(path.join(root, 'src/core/services/outlineService'));

const fakeFileService = {
  read(file, cb) {
    return cb({ path: file, content: fs.readFileSync(file, 'utf8') });
  },
};
const service = createOutlineService({ fileService: fakeFileService });
const outline = (file) => service.outline(file, (value) => value);

const cases = [
  [path.join(root, 'src/renderer/components/common/SoloTabRow.vue'), ['animateFlip', 'displayTabs', 'rootClasses']],
  [path.join(root, 'src/renderer/views/EditorPane.vue'), ['languageByExt', 'themes', 'themeBg', 'hoverLanguages']],
  [path.join(root, 'src/renderer/views/ExplorerPanel.vue'), ['onToggleExpand', 'toggleTitle', 'menuActions']],
  [path.join(root, 'src/renderer/stores/appStore.js'), ['useAppStore', 'readRememberedDiscussions']],
  [path.join(root, 'src/core/services/fileService/index.js'), ['createFileService', 'mediaTypes']],
  [path.join(root, 'package.json'), ['name', 'scripts', 'dependencies']],
  [path.join(root, 'src/renderer/styles/theme.css'), ['.solo-tab', '.solo-tab--active']],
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
