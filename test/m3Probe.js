// M3 验收探针：fork 真实 core → 以真实 preload 起渲染层 → 接通 coreReady →
// 白盒断言（文件树 / Monaco / git 面板 / 终端 SSE 回显 / 监控数值 / 渲染层 console 错误）→ 截图取证
// 第 6 轮精修适配：git 面板迁入右侧栏 .sidebar-tab[data-sidebar-tab="scm"] → .source-control-view（文件 TAB 栏不再有 git 按钮）
// 运行：npx electron test/m3Probe.js（退出码 0=全部通过；产出 docs/screenshots/m3-*.png）
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { ipcChannels } = require('../src/main/ipcChannels');

const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
const consoleIssues = [];
let coreHost = null;
let shotPoller = null;

// 探针在渲染层内执行：until 轮询 + 真实交互 + 断言；截图经 window.__pendingShot 交主进程代拍
const probeScript = `(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (fn, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = await fn(); // 支持异步探针（如回读磁盘内容）
      if (value) return value;
      await sleep(150);
    }
    return fn();
  };
  const shoot = async (name) => {
    window.__pendingShot = name;
    await until(() => window.__pendingShot === null, 4000);
  };

  // 1) 文件树：真实数据来自 fileService（默认打开 package.json）
  const rows = await until(() => {
    const list = qa('.solo-tree-row');
    return list.length ? list : null;
  });
  check('文件树真实数据', rows && rows.some((r) => r.textContent.includes('package.json')),
    rows ? '行数=' + rows.length : '超时');

  // 2) Monaco 实例与自动打开的文件
  const monacoReady = await until(() => q('.monaco-editor') && q('.monaco-editor .view-lines'));
  check('Monaco 实例挂载', monacoReady);
  const editorText = await until(() => {
    const el = q('.monaco-editor .view-lines');
    return el && el.textContent.includes('solo-studio') ? el.textContent : null;
  });
  check('Monaco 打开本项目 package.json', editorText, (editorText || '超时').slice(0, 40));
  const activeId = window.soloStores.rightStore.store.get().activeFileId;
  check('编辑 TAB 激活', !!activeId, activeId || '');

  // 2b) 编辑 + Ctrl+S：package.json 追加换行 → 脏点 → 保存 → 磁盘回读 → 再还原
  const storeApi = window.soloStores.rightStore;
  const model = window.monaco.editor.getModels().find((m) => m.uri.path.endsWith('package.json'));
  const original = model.getValue();
  const diskRead = async () => {
    const res = await fetch(storeApi.store.get().lan + '/api/file?path=' + encodeURIComponent(activeId));
    return (await res.json()).content;
  };
  const pressSave = () => {
    const area = q('.monaco-editor .inputarea') || q('.monaco-editor textarea');
    if (area) area.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', keyCode: 83, ctrlKey: true, bubbles: true, cancelable: true }));
    return !!area;
  };
  check('monaco 输入区可定位', !!(q('.monaco-editor .inputarea') || q('.monaco-editor textarea')));
  model.setValue(original + '\\n');
  const dirtyTab = await until(() => {
    const tab = q('.file-tabs .solo-tab--active .solo-tab-title');
    return tab && tab.textContent.includes('●') ? tab.textContent : null;
  });
  check('编辑脏态标记', dirtyTab, dirtyTab || '超时');
  pressSave();
  const savedOnce = await until(async () => (await diskRead()) === original + '\\n', 6000);
  check('Ctrl+S 保存到磁盘', !!savedOnce);
  const cleanTab = await until(() => {
    const tab = q('.file-tabs .solo-tab--active .solo-tab-title');
    return tab && !tab.textContent.includes('●') ? tab.textContent : null;
  }, 6000);
  check('保存后脏点清除', !!cleanTab, cleanTab || '超时');
  model.setValue(original); // 还原，保持项目文件不变
  pressSave();
  const restored = await until(async () => (await diskRead()) === original, 6000);
  check('保存后还原 package.json', !!restored);

  // 2c) 树单击打开文件 → 补开 TAB → 关闭 TAB（回到 package.json）
  const mdRow = await until(() => qa('.solo-tree-row').find((r) => r.textContent.includes('工作交接-M1.md')) || null);
  if (mdRow) mdRow.click();
  const twoTabs = await until(() => qa('.file-tabs .solo-tab').length === 2);
  check('树单击打开文件 TAB', !!twoTabs);
  qa('.file-tabs .solo-tab')[1].querySelector('.solo-tab-close').click();
  await until(() => qa('.file-tabs .solo-tab').length === 1);
  check('文件 TAB 关闭', qa('.file-tabs .solo-tab').length === 1);

  // 2d) 右键菜单：6 项 → 新建文件（模态收名）→ 复制路径（剪贴板）→ 删除（确认模态）
  const dataRow = await until(() => qa('.solo-tree-row').find((r) => r.textContent.trim() === 'data') || null);
  check('树 data 行可定位', !!dataRow, dataRow ? '' : qa('.solo-tree-row').slice(0, 5).map((r) => r.textContent).join('|'));
  const openMenu = async (row) => {
    if (!row) return null;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 520, clientY: 300 }));
    return until(() => {
      const items = qa('.solo-menu .solo-menu-item');
      return items.length === 6 ? items : null;
    });
  };
  const menuItems = await openMenu(dataRow);
  check('右键菜单 6 项', !!menuItems, menuItems ? menuItems.map((i) => i.textContent).join('/') : '超时');

  let promptInput = null;
  if (menuItems) {
    menuItems.find((i) => i.textContent === '新建文件').click();
    promptInput = await until(() => q('.menu-prompt-input'));
  }
  check('新建文件模态弹出', !!promptInput);
  if (promptInput) {
    promptInput.value = 'm3-probe-tmp.txt';
    qa('.solo-modal-footer .solo-btn').find((b) => b.textContent === '确定').click();
  }
  const newRow = await until(() => qa('.solo-tree-row').find((r) => r.textContent.includes('m3-probe-tmp.txt')) || null, 6000);
  check('右键新建文件', !!newRow);

  if (newRow) {
    // 剪贴板 API 要求文档持有焦点（窗口被别的应用抢焦时 writeText/readText 抛 NotAllowedError），
    // 每轮先抢回焦点再重新执行复制，仍失败才记失败
    let clipText = '';
    for (let attempt = 0; attempt < 5 && !clipText.includes('m3-probe-tmp.txt'); attempt += 1) {
      window.focus();
      const menuItems = await openMenu(newRow);
      if (menuItems) menuItems.find((i) => i.textContent === '复制路径').click();
      await sleep(300);
      try {
        clipText = await navigator.clipboard.readText();
      } catch (error) {
        clipText = 'ERR:' + error.message;
      }
      if (!clipText.includes('m3-probe-tmp.txt')) await sleep(400);
    }
    check('复制路径进剪贴板', clipText.includes('m3-probe-tmp.txt'), clipText.slice(0, 70));

    const items3 = await openMenu(newRow);
    if (items3) items3.find((i) => i.textContent === '删除').click();
    const confirmBtn = await until(() => qa('.solo-modal-footer .solo-btn').find((b) => b.textContent === '删除') || null);
    if (confirmBtn) confirmBtn.click();
    const removed = await until(() => !qa('.solo-tree-row').some((r) => r.textContent.includes('m3-probe-tmp.txt')), 6000);
    check('右键删除文件', !!removed);
  } else {
    check('复制路径进剪贴板', false, '新建文件失败，跳过');
    check('右键删除文件', false, '新建文件失败，跳过');
  }

  // 3) git 面板（精修后迁入右侧栏「源代码管理」TAB）：点侧栏 TAB → 分支 + status 列表
  const scmTab = q('.sidebar-tab[data-sidebar-tab="scm"]');
  const explorerTab = q('.sidebar-tab[data-sidebar-tab="explorer"]');
  scmTab.click();
  const gitOpen = await until(() => {
    const view = q('.source-control-view');
    return view && getComputedStyle(view).display !== 'none' && getComputedStyle(q('.explorer-view')).display === 'none';
  });
  check('git 面板打开（侧栏源代码管理 TAB）', gitOpen);
  const branchText = await until(() => {
    const el = q('.git-branch');
    return el && el.textContent.includes('分支') ? el.textContent : null;
  });
  check('git 分支显示', branchText, branchText || '超时');
  const gitStatusText = q('.git-status') ? q('.git-status').textContent : '';
  check('git status 列表渲染', gitStatusText.length > 0, gitStatusText.slice(0, 60));
  // 点第一个变更文件 → diff 区渲染（源码管理保留旧 .git-diff；旧 .git-panel--open 类已并入 .source-control-view）
  const firstStatusRow = q('.git-status-row');
  if (firstStatusRow) firstStatusRow.click();
  const diffShown = await until(() => {
    const el = q('.git-diff');
    return el && el.textContent && el.textContent !== '选择变更文件查看差异' ? el.textContent : null;
  });
  check('git diff 查看', diffShown, (diffShown || '超时').slice(0, 50));

  // 4) 终端：垂直 TAB + xterm 挂载 + SSE 回放提示符
  const vtabs = await until(() => {
    const list = qa('.vtab');
    return list.length ? list : null;
  });
  check('终端垂直 TAB 创建', vtabs.length >= 1, vtabs.map((t) => t.textContent).join(','));
  const xtermReady = await until(() => q('.terminal-xterm .xterm-rows'));
  check('xterm 挂载', xtermReady);
  const promptShown = await until(() => {
    const el = q('.terminal-xterm .xterm-rows');
    return el && el.textContent.includes('PS ') ? el.textContent : null;
  });
  check('SSE 回放终端提示符', promptShown, (promptShown || '超时').slice(0, 60));

  // 5) 粘贴输入 echo hello → pty 执行 → SSE 推回 → xterm 渲染
  const textarea = q('.terminal-xterm .xterm-helper-textarea');
  textarea.focus();
  const dt = new DataTransfer();
  dt.setData('text/plain', 'echo hello\\r');
  textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  const echoed = await until(() => {
    const el = q('.terminal-xterm .xterm-rows');
    return el && /hello/.test(el.textContent) ? el.textContent : null;
  }, 12000);
  check('终端 echo hello 回显', echoed, (echoed || '超时').slice(-90));

  // 5b) 终端 TAB：新建（+）→ 切换 → 关闭（×）
  q('.vtab-add').click();
  const twoVtabs = await until(() => qa('.vtab').length === 2, 8000);
  check('新建终端 TAB', !!twoVtabs);
  if (twoVtabs) {
    qa('.vtab')[1].click();
    check('终端 TAB 切换', qa('.vtab')[1].classList.contains('vtab--active'));
    qa('.vtab')[1].querySelector('.vtab-close').click();
    const backToOne = await until(() => qa('.vtab').length === 1, 8000);
    check('终端 TAB 关闭', !!backToOne);
  } else {
    check('终端 TAB 切换', false, '新建失败，跳过');
    check('终端 TAB 关闭', false, '新建失败，跳过');
  }

  // 6) 系统监控标题栏：CPU / 内存真实数值
  const monitorText = await until(() => {
    const bar = qa('.terminal-title .solo-statusbar-right')[0];
    if (!bar) return null;
    return /CPU \\d+%/.test(bar.textContent) && /内存 \\d+GB\\/\\d+GB/.test(bar.textContent) ? bar.textContent : null;
  }, 6000);
  check('标题栏系统监控数值', monitorText, monitorText || '超时');

  // 7) 截图取证：编辑器默认态（文件树+Monaco）/ 源代码管理 TAB / 终端回显
  explorerTab.click(); // 步骤3 切到源代码管理，先切回资源管理器拍默认态
  await until(() => getComputedStyle(q('.explorer-view')).display !== 'none', 3000);
  await sleep(250);
  await shoot('m3-editor');
  scmTab.click(); // 切到源代码管理 TAB 拍 git 面板
  await until(() => getComputedStyle(q('.source-control-view')).display !== 'none', 3000);
  await sleep(300);
  if (q('.git-status-row')) q('.git-status-row').click(); // 切回后 diff 已清空，点回第一条
  await sleep(300);
  await shoot('m3-git');
  explorerTab.click(); // 切回资源管理器，让终端区完整露出（侧栏仍可切回 SCM）
  await until(() => getComputedStyle(q('.explorer-view')).display !== 'none', 3000);
  await sleep(250);
  await shoot('m3-terminal');

  return results;
})()`;

function finish(code) {
  if (shotPoller) clearInterval(shotPoller);
  if (coreHost) coreHost.kill();
  app.exit(code);
}

app.whenReady().then(() => {
  fs.mkdirSync(shotDir, { recursive: true });

  // 与 main 相同方式拉起真实 core；消息缓存后补发（消除 renderer 就绪前的竞态）
  const delivered = new Map();
  let win = null;
  coreHost = fork(path.join(__dirname, '..', 'src', 'core', 'index.js'), {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  coreHost.on('message', (message) => {
    delivered.set(message.channel, message.payload);
    if (win && !win.isDestroyed()) win.webContents.send(ipcChannels[message.channel], message.payload);
  });
  ipcMain.on(ipcChannels.rendererReady, () => {
    for (const [channel, payload] of delivered) win.webContents.send(ipcChannels[channel], payload);
  });

  win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  // 截图取证：置顶聚焦，避免被遮挡时 Chromium 跳过绘制（M1 已踩过的坑）
  win.setAlwaysOnTop(true);
  win.focus();
  // 剪贴板断言要求文档持续持有焦点：运行期系统焦点被抢会让 writeText/readText 抛 NotAllowedError，
  // 探针期间每 400ms 抢回一次（仅测试进程内的保焦定时器）
  const focusKeeper = setInterval(() => { if (win && !win.isDestroyed()) win.focus(); }, 400);
  app.on('before-quit', () => clearInterval(focusKeeper));
  win.webContents.on('console-message', (_event, level, message) => {
    const isError = typeof level === 'string' ? level === 'error' : level >= 3;
    if (isError) consoleIssues.push(message);
  });

  // 页面侧只写 window.__pendingShot，主进程轮询代拍（contextIsolation 下页面没有 ipc 通道）
  shotPoller = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    win.webContents
      .executeJavaScript('window.__pendingShot || null')
      .then((name) => {
        if (!name) return;
        win.webContents.executeJavaScript('window.__pendingShot = null; true');
        return win.webContents.capturePage().then((image) => {
          const png = image.toPNG();
          const file = path.join(shotDir, `${name}.png`);
          fs.writeFileSync(file, png);
          console.log(`[m3] 截图已保存 ${file} 字节=${png.length}`);
        });
      })
      .catch(() => {});
  }, 200);

  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      win.webContents
        .executeJavaScript(probeScript)
        .then((results) => {
          results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}  ${item.detail}`));
          const failed = results.filter((item) => !item.ok);
          console.log(`渲染层 console 错误 ${consoleIssues.length} 条`);
          consoleIssues.slice(0, 10).forEach((message) => console.log(`[console.error] ${message}`));
          console.log(`M3 探针完成：${results.length - failed.length}/${results.length} 通过${consoleIssues.length ? '，但存在渲染层 console 错误' : ''}`);
          // 渲染层 console 错误同样判失败（与“日志无 ERROR”验收一致）
          const code = failed.length || consoleIssues.length ? 1 : 0;
          // 截图落盘有 200ms 轮询延迟，留一拍再退出
          setTimeout(() => finish(code), 600);
        })
        .catch((error) => {
          console.error('探针执行异常：', error && error.stack ? error.stack : error);
          setTimeout(() => finish(1), 600);
        });
    }, 1500);
  });

  win.on('closed', () => finish(0));
});
