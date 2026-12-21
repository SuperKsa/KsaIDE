// M1 验收探针：以真实 preload 加载渲染层，白盒断言控件实例化 + 驱动控件回调验证交互
// 运行：npx electron test/m1Probe.js（不拉起 core-host，退出码 0=全部通过）
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

// 探针脚本在渲染层内执行：逐项 check 并返回 [{name, ok}]
const probeScript = `(async () => {
  const results = [];
  const check = (name, ok) => results.push({ name, ok: !!ok });
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // 1) 控件类实例化断言（九件套）
  check('button 实例', qa('.solo-btn').length > 0);
  check('iconButton 实例', qa('.solo-icon-btn').length >= 4);
  check('tabRow 实例 >=3', qa('.solo-tabrow').length >= 3);
  check('panel 实例 >=3', qa('.solo-panel').length >= 3);
  check('list 实例', qa('.solo-list').length === 1);
  check('tree 实例', qa('.solo-tree').length === 1);
  check('statusBar 实例 >=2', qa('.solo-statusbar').length >= 2);
  check('tooltip 工厂', typeof window.soloUi.attachTooltip === 'function');
  const modal = window.soloUi.createModal({ title: '探针', content: 'modal 内容', actions: [{ id: 'ok', label: '确定' }] });
  modal.open();
  check('modal 打开', q('.solo-modal') !== null);
  modal.close();
  check('modal 关闭', q('.solo-modal') === null);

  // 2) tooltip：悬停 400ms 后浮现
  const tipTarget = document.createElement('button');
  document.body.appendChild(tipTarget);
  window.soloUi.attachTooltip(tipTarget, '探针提示');
  tipTarget.dispatchEvent(new MouseEvent('mouseenter'));
  await sleep(500);
  const tip = q('.solo-tooltip');
  check('tooltip 浮现', tip !== null && tip.style.display === 'block' && tip.textContent === '探针提示');
  tipTarget.dispatchEvent(new MouseEvent('mouseleave'));
  tipTarget.remove();

  // 3) 发送按钮形态（M2 起按真实会话状态切换；无 core 时恒为发送态，会话驱动由 m2Probe 断言）
  const sendBtn = qa('.send-footer .solo-btn')[0];
  check('发送初始态', sendBtn.textContent.includes('发送') && q('.send-state').textContent === '就绪');
  sendBtn.click();
  check('无会话点击仍为发送态', sendBtn.textContent.includes('发送') && q('.send-state').textContent === '就绪');
  sendBtn.click();
  check('连续点击不破坏按钮态', sendBtn.textContent.includes('发送'));

  // 4) 任务状态行上弹面板：点分段上弹、再点收起（分段在每次 store 更新后会重建，需重查）
  const segOf = (index) => qa('.task-status-row .solo-statusbar-seg')[index];
  segOf(0).click();
  check('上弹面板打开', q('.task-popup').classList.contains('task-popup--visible'));
  check('上弹分组面板激活', q('.task-popup-panel--active') !== null);
  check('分段高亮', segOf(0).classList.contains('solo-statusbar-seg--active'));
  segOf(0).click();
  check('再点收起', !q('.task-popup').classList.contains('task-popup--visible'));

  // 5) 项目 TAB 点击切换整窗 mock
  qa('.titlebar-projects .solo-tab')[1].click();
  check('项目 TAB 切换激活', qa('.titlebar-projects .solo-tab')[1].classList.contains('solo-tab--active'));
  check('整窗内容随项目切换', q('.discussion-tabs .solo-tab-title').textContent.includes('官网改版'));
  qa('.titlebar-projects .solo-tab')[0].click();
  check('切回原项目', q('.discussion-tabs .solo-tab-title').textContent.includes('主讨论'));

  // 6) 讨论 TAB：新建 / 关闭 / 拖动换位
  const discRow = q('.discussion-tabs');
  const countBefore = discRow.querySelectorAll('.solo-tab').length;
  discRow.querySelector('.solo-tab-create').click();
  check('讨论新建', discRow.querySelectorAll('.solo-tab').length === countBefore + 1);
  const closeButtons = Array.from(discRow.querySelectorAll('.solo-tab-close'));
  closeButtons[closeButtons.length - 1].click();
  check('讨论关闭', discRow.querySelectorAll('.solo-tab').length === countBefore);
  const firstTab = discRow.querySelectorAll('.solo-tab')[0];
  const firstTitle = firstTab.querySelector('.solo-tab-title').textContent;
  firstTab.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientX: 60, pointerId: 1 }));
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 180, pointerId: 1 }));
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 180, pointerId: 1 }));
  const titlesAfter = Array.from(discRow.querySelectorAll('.solo-tab-title')).map((node) => node.textContent);
  check('讨论拖动换位到第二位', titlesAfter[1] === firstTitle);
  check('拖动后成为当前讨论', discRow.querySelectorAll('.solo-tab')[1].classList.contains('solo-tab--active'));

  // 7) 消息卡片图标收起/展开
  const card = q('.solo-card');
  card.querySelector('.solo-card-toggle').click();
  check('卡片收起', q('.solo-card').classList.contains('solo-card--collapsed'));
  q('.solo-card .solo-card-toggle').click();
  check('卡片展开', !q('.solo-card').classList.contains('solo-card--collapsed'));

  // 8) 文件树：单击选中高亮 + 打开未在 TAB 的文件 + 右键菜单（点击后树会重建，需重查行）
  const findPkgRow = () => qa('.solo-tree-row').find((row) => row.textContent.includes('package.json'));
  findPkgRow().click();
  check('树单击选中高亮', qa('.solo-tree-row--selected').length === 1);
  check('树点击补开文件 TAB', qa('.file-tabs .solo-tab').some((tab) => tab.textContent.includes('package.json')));
  findPkgRow().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }));
  check('右键菜单弹出', qa('.solo-menu .solo-menu-item').length === 4);
  document.body.click();
  check('点击他处关闭菜单', q('.solo-menu') === null);

  // 9) 终端垂直 TAB：切换 + 关闭（切换后 TAB 列重建，需重查）
  qa('.vtab')[1].click();
  check('终端 TAB 切换', qa('.vtab')[1].classList.contains('vtab--active'));
  qa('.vtab')[1].querySelector('.vtab-close').click();
  check('终端关闭后剩2', qa('.vtab').length === 2);

  return results;
})()`;

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false, // 探针不需要展示窗口
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      win.webContents
        .executeJavaScript(probeScript)
        .then((results) => {
          results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}`));
          const failed = results.filter((item) => !item.ok);
          console.log(`探针完成：${results.length - failed.length}/${results.length} 通过`);
          app.exit(failed.length ? 1 : 0);
        })
        .catch((error) => {
          console.error('探针执行异常：', error);
          app.exit(1);
        });
    }, 600);
  });
});
