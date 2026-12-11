/* 用 V8 模块解析器逐个检查原型 JS，定位浏览器无法加载的语法错误。 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const root = 'E:/抖音流水线/.worktrees/T1-5/prototypes/workbench-20261209/js';
function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : (name.endsWith('.js') ? [path] : []);
  });
}
let failed = 0;
for (const path of walk(root)) {
  const source = readFileSync(path, 'utf8');
  try {
    new vm.SourceTextModule(source, { identifier: path });
    console.log('OK  ', path.replace(root + '/', ''));
  } catch (error) {
    failed++;
    console.log('FAIL', path.replace(root + '/', ''), '-', error.message, '\n', error.stack);
  }
}
process.exitCode = failed ? 1 : 0;
