// hover 注释解析纯逻辑探针（node 读取 commentHover.js 源码，剥离 ESM import 后在 vm 里执行，用用户原话示例做断言）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 仓库根按本文件位置推导，换机器/换目录都能直接跑
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 第 9 轮：渲染层迁为 Vue + ESM，纯逻辑模块位于 src/renderer/lib/commentHover.js（剥离 export 后在 vm 执行）
const raw = fs.readFileSync(path.join(root, 'src/renderer/lib/commentHover.js'), 'utf8');
const code = `${raw.replace(/^\s*export\s+/gm, '')}\n;resolve;`;
const resolve = vm.runInNewContext(code, {});

const sample = `//函数注释
function aa(){ //函数注释

}

//变量注释 就算空了一行也是bb的注释，除非中间有非空白内容

const bb = 1; //变量注释

const cc = {
//c1的注释
c1:1, //c1的注释
}`.split('\n');

const cases = [
  ['函数头同行注释 aa', resolve(sample, 2), '函数注释'],
  ['变量同行右侧注释 bb', resolve(sample, 8), '变量注释'],
  ['变量上行跨空行注释（无同行注释时）', resolve(['// 变量注释 就算空了一行也是bb的注释，除非中间有非空白内容', '', 'const bb = 1;'], 3), '变量注释 就算空了一行也是bb的注释，除非中间有非空白内容'],
  ['对象属性 c1 上行注释', resolve(sample, 12), 'c1的注释'],
  ['空行无注释', resolve(sample, 4), ''],
  ['中间有非空内容阻止挂接', resolve(['// 旧注释', 'const x = 1;', '', 'const y = 2;'], 4), ''],
  ['同行 URL 字符串不误判', resolve([`const url = "http://a.b"; // 真注释`], 1), '真注释'],
  ['块注释支持', resolve(['/**', ' * 块注释说明', ' */', 'function z(){}'], 4), '块注释说明'],
  ['函数无注释时不串行', resolve(['function a(){}', '', 'function b(){}'], 3), ''],
];

let failed = 0;
for (const [name, actual, expected] of cases) {
  const ok = actual === expected;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(actual)}${ok ? '' : ` != ${JSON.stringify(expected)}`}`);
}
console.log(`\n==== commentProbe fail=${failed} ====`);
process.exit(failed ? 1 : 0);
