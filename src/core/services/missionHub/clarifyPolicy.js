// 需求澄清与岗位拆解策略（第 8 轮）：纯函数表驱动，无 LLM 依赖
// 职责：①识别用户意图（全新卡片 / 直接开会 / 需求领域）②生成分步澄清问题包（含可点选项）
//       ③按领域给出并行岗位与子任务模板（标题/详情/工作步骤）
// 说明：当前为规则化模拟内核，未来接真 LLM 时仅替换本文件的生成函数，missionHub 状态机与事件契约不变

// 需求类信号：命中才把首条消息当作正式需求（闲聊不创建主卡片，避免小事骚扰用户）
const needKeywords = ['需求', '希望', '想要', '要做', '想做', '做个', '做一个', '开发', '实现', '功能', '优化', '页面', '网页', '网站', '软件', '系统', '工具', '产品', '重构', '游戏', '小程序', 'app', 'APP', '应用', '平台', '插件'];

// 明确要求开会（保留第 7 轮 directorPolicy 的会议/难题语义）
const meetingKeywords = ['开会', '会议室', '开个会', '开个讨论会', '会议', '碰一下', '对齐一下', '卡住', '难题', '解决不了', '无法推进', '遇到问题', '推进不下去'];

// 全新任务/新卡片意图：命中后即使当前项目已有主卡片也并行开新卡
const newCardKeywords = ['新卡片', '新的卡片', '开新卡', '新任务', '新的任务', '全新任务', '全新需求', '另一个任务', '另外一个任务', '重新开一个', '新开一个', '单独开一个'];

// 领域识别表（顺序即优先级）
const domainRules = [
  { intent: 'game', words: ['游戏', '小游戏', '手游', '端游', 'Steam', 'steam', '玩法', '建模', '关卡', '战斗'] },
  { intent: 'app', words: ['小程序', '微信', '支付宝', '抖音', '快手', 'App', 'app', 'APP', '安卓', 'iOS', '苹果应用'] },
  { intent: 'web', words: ['网站', '网页', '官网', '后台', '管理系统', '管理平台', 'SaaS', 'saas', '电商', '落地页', 'H5', 'h5'] },
];

const includesAny = (text, words) => words.some((word) => text.includes(word));

const wantsNewCard = (text) => includesAny(text, newCardKeywords);
const wantsMeeting = (text) => includesAny(text, meetingKeywords) || text.toLowerCase().includes('meeting');
const isRequirement = (text) => includesAny(text, needKeywords);

const detectIntent = (text) => {
  const hit = domainRules.find((rule) => includesAny(text, rule.words));
  return hit ? hit.intent : 'generic';
};

// 标题提炼：取首句前 24 字（去掉开头的“我想/帮我/请”等口头语，保留用户语义）
const makeTitle = (text) => {
  const firstLine = String(text).split(/[\n。！!？?]/)[0] || text;
  const cleaned = firstLine.replace(/^(你好|您好|那个|那个啥|麻烦|请|帮我|帮忙|我想|我想要|我要|我们要|需要|打算|准备)+/, '').trim();
  return (cleaned || firstLine).slice(0, 24);
};

// —— 澄清问题包：每个问题 {id, q, hint, options:[{label, reply}]}；reply 为点选后写入的答案 ——
const questionPacks = {
  game: [
    {
      id: 'game-type',
      q: '是想做什么游戏呢？',
      hint: '你可以说像英雄联盟、王者荣耀那样的对战游戏',
      options: [
        { label: '3A大作：黑神话悟空、最终幻想、荒野大镖客', reply: '3A 大作方向：黑神话悟空、最终幻想、荒野大镖客' },
        { label: '休闲经营：大富翁、模拟城市、俄罗斯方块', reply: '休闲经营类游戏：大富翁、模拟城市、俄罗斯方块' },
        { label: '第一人称射击 如：CS、吃鸡、三角洲', reply: '第一人称射击游戏：CS、吃鸡、三角洲' },
      ],
    },
    {
      id: 'game-platform',
      q: '主要支持哪些平台呢？',
      hint: '',
      options: [
        { label: '推荐：电脑、APP、小程序、H5均可玩', reply: '电脑、APP、小程序、H5 全平台可玩' },
        { label: '仅小程序 微信、支付宝、抖音、快手、今日头条、小红书', reply: '仅小程序平台：微信、支付宝、抖音、快手、今日头条、小红书' },
        { label: '网页小游戏', reply: '网页小游戏（H5）' },
      ],
    },
    {
      id: 'game-art',
      q: '画风、场景有哪些要求呢？',
      hint: '你可以在下面选择，或回复我提供多个游戏或描述',
      options: [
        { label: '写实3A画质（黑神话/最终幻想方向）', reply: '写实 3A 画质，重视场景演出与细节' },
        { label: '休闲卡通（大富翁/俄罗斯方块方向）', reply: '休闲卡通画风，色彩明亮、轻松经营' },
        { label: '像素复古（独立小游戏方向）', reply: '像素复古画风，低成本快速上线' },
      ],
    },
  ],
  web: [
    {
      id: 'web-type',
      q: '想做哪一类 Web 产品呢？',
      hint: '不同产品形态决定技术选型与页面密度',
      options: [
        { label: '企业官网 / 产品落地页', reply: '企业官网 / 产品落地页，重品牌展示与转化' },
        { label: '管理后台 / 业务系统', reply: '管理后台 / 业务系统，重表格、表单与权限' },
        { label: 'SaaS 平台 / 电商等在线产品', reply: 'SaaS 平台 / 电商类在线产品，重账户与交易闭环' },
      ],
    },
    {
      id: 'web-users',
      q: '核心用户和主要使用场景是什么？',
      hint: '例如：内部运营人员每天处理订单；外部客户自助下单',
      options: [
        { label: '内部团队使用（效率工具）', reply: '主要给内部团队使用，核心是提升运营效率' },
        { label: '外部客户使用（对外产品）', reply: '主要给外部客户使用，核心是体验与转化' },
        { label: '内外都要（多角色权限）', reply: '内部运营 + 外部客户都要用，需要多角色权限' },
      ],
    },
    {
      id: 'web-style',
      q: '视觉风格倾向是？',
      hint: '',
      options: [
        { label: '高密度专业工具风（暗色/紧凑）', reply: '高密度专业工具风，暗色紧凑，信息优先' },
        { label: '简洁现代 SaaS 风（浅色/留白）', reply: '简洁现代 SaaS 风，浅色留白、克制配色' },
        { label: '品牌官网风（强视觉/动效）', reply: '品牌官网风，强视觉与动效表现' },
      ],
    },
  ],
  app: [
    {
      id: 'app-platform',
      q: '首先要覆盖哪个端？',
      hint: '可先单端验证，再扩展多端',
      options: [
        { label: '微信/抖音等小程序', reply: '优先小程序（微信/抖音等），即用即走' },
        { label: '移动 App（iOS + 安卓）', reply: '移动 App，iOS 与安卓双端' },
        { label: 'H5 / 内嵌网页', reply: 'H5 移动网页，便于分享传播' },
      ],
    },
    {
      id: 'app-feature',
      q: '第一版最核心的功能闭环是什么？',
      hint: '建议只保留一个最关键的用户流程',
      options: [
        { label: '内容浏览 + 互动（点赞/评论/关注）', reply: '内容浏览 + 互动闭环：点赞、评论、关注' },
        { label: '商品/服务展示 + 下单支付', reply: '商品/服务展示 + 下单支付闭环' },
        { label: '工具型核心操作（如记录/查询/生成）', reply: '工具型核心操作：记录、查询或生成' },
      ],
    },
    {
      id: 'app-style',
      q: '视觉与交互风格倾向？',
      hint: '',
      options: [
        { label: '年轻活泼（强色彩/插画）', reply: '年轻活泼风格，强色彩与插画' },
        { label: '专业高效（紧凑/信息密度高）', reply: '专业高效风格，紧凑高信息密度' },
        { label: '极简克制（大留白/少元素）', reply: '极简克制风格，大留白少元素' },
      ],
    },
  ],
  generic: [
    {
      id: 'goal-users',
      q: '这个需求最终服务谁、要解决什么问题？',
      hint: '描述目标用户和最痛的那个场景即可',
      options: [
        { label: '提升内部协作/管理效率', reply: '目标是提升内部协作与管理效率' },
        { label: '对外提供产品/服务', reply: '目标是对外提供可使用的产品或服务' },
        { label: '学习/研究/演示验证', reply: '目标是学习研究或演示验证想法' },
      ],
    },
    {
      id: 'scope',
      q: '第一期希望包含哪些范围？',
      hint: '范围越小越容易快速交付验证',
      options: [
        { label: '最小可用版本（核心一条流程）', reply: '第一期做最小可用版本，只保留核心流程' },
        { label: '完整功能（含周边管理能力）', reply: '第一期就要完整功能，包含周边管理能力' },
        { label: '先做原型/设计稿验证', reply: '先产出原型与设计稿，验证后再开发' },
      ],
    },
    {
      id: 'platform-style',
      q: '运行平台与风格有什么要求？',
      hint: '',
      options: [
        { label: '桌面 Web + 高密度专业界面', reply: '桌面 Web 平台，高密度专业界面' },
        { label: '移动端优先', reply: '移动端优先，触屏交互' },
        { label: '暂无明确要求，由你决定', reply: '暂无明确要求，由团队按最佳实践决定' },
      ],
    },
  ],
};

// —— 岗位拆解模板：badge 前缀对应原型“调研-1 / 设计-1 / 建模-1” ——
// 每个子任务自带 3 条模拟工作步骤（kind 与沟通区步骤图标体系一致：think/search/edit/command/verify）
const rolePlans = {
  game: [
    { role: 'research', roleLabel: '调研', badge: '调研-1', title: '同类游戏调研与玩法定位', detail: '调研主流休闲经营/目标类型游戏的玩法循环、商业化与美术表现，输出调研报告与差异化建议。',
      steps: [['search', '调研竞品', '梳理玩法循环、养成线与付费点'], ['think', '定位差异化', '确定核心乐趣与首版范围'], ['edit', '产出报告', '写入调研文档并给出选型结论']] },
    { role: 'design', roleLabel: '设计', badge: '设计-1', title: '游戏界面与场景标准化设计稿', detail: '覆盖主界面、核心玩法界面、弹窗与组件规范，输出标准化设计稿与视觉令牌。',
      steps: [['search', '界面摸底', '整理信息架构与页面清单'], ['edit', '绘制设计稿', '输出主界面与核心玩法界面'], ['verify', '规范走查', '统一色彩、字号、间距与状态']] },
    { role: 'modeling', roleLabel: '建模', badge: '建模-1', title: '人物、场景、道具与特效资产', detail: '按美术风格启动主角、关键场景、核心道具与特效的建模/出图工作。',
      steps: [['think', '资产清单', '拆分人物/场景/道具/特效批次'], ['edit', '制作资产', '产出首批关键视觉资产'], ['verify', '风格校验', '对照设计稿统一比例与风格']] },
    { role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '游戏前端框架与核心玩法开发', detail: '搭建游戏前端工程、场景管理与核心玩法循环，打通输入、渲染与音效。',
      steps: [['command', '初始化工程', '搭建渲染与场景管理骨架'], ['edit', '玩法开发', '实现核心循环与交互反馈'], ['verify', '真机自测', '验证帧率、触控与适配']] },
    { role: 'algorithm', roleLabel: '算法', badge: '算法-1', title: '数值模型与 AI/匹配策略', detail: '设计经济数值、关卡曲线与必要的 AI/匹配策略，提供可调参数表。',
      steps: [['think', '数值建模', '设计产出/消耗与成长曲线'], ['edit', '策略实现', '实现 AI 行为或匹配规则'], ['verify', '模拟验证', '批量模拟校准难度与平衡']] },
    { role: 'environment', roleLabel: '环境', badge: '环境-1', title: '小游戏/H5 构建与多端适配', detail: '配置小程序/H5 构建流水线、资源压缩、真机兼容与发布参数。',
      steps: [['command', '构建配置', '配置多端构建与资源压缩'], ['verify', '真机兼容', '覆盖微信/抖音/浏览器主流机型'], ['edit', '发布准备', '整理包体、权限与上架材料']] },
  ],
  web: [
    { role: 'research', roleLabel: '调研', badge: '调研-1', title: '需求调研与信息架构', detail: '调研同类产品与用户场景，输出信息架构、页面清单与验收标准。',
      steps: [['search', '竞品调研', '梳理同类产品结构与交互'], ['think', '范围拆分', '划分一期范围与优先级'], ['edit', '调研文档', '输出信息架构与页面清单']] },
    { role: 'design', roleLabel: '设计', badge: '设计-1', title: '界面与交互设计稿', detail: '输出高密度/指定风格的主要页面设计稿、组件与交互状态说明。',
      steps: [['edit', '线框设计', '完成关键流程线框'], ['edit', '视觉稿', '输出高保真页面与组件'], ['verify', '交互走查', '补齐空/载/错/禁用状态']] },
    { role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '前端页面与交互开发', detail: '按设计稿实现页面、路由、状态管理与接口联调，默认自适应布局。',
      steps: [['command', '工程骨架', '搭建路由与状态管理'], ['edit', '页面开发', '实现核心页面与组件'], ['verify', '联调自测', '对接接口并修复交互问题']] },
    { role: 'backend', roleLabel: '后端', badge: '后端-1', title: '数据模型与接口开发', detail: '设计数据模型，实现核心业务接口、校验与权限，输出接口契约。',
      steps: [['think', '模型设计', '确定实体关系与字段'], ['edit', '接口实现', '完成 CRUD 与业务规则'], ['verify', '接口自测', '覆盖正常/异常路径']] },
    { role: 'environment', roleLabel: '环境', badge: '环境-1', title: '构建部署与运行环境', detail: '配置本地开发、构建产物、局域网/服务器部署与基础监控。',
      steps: [['command', '环境配置', '统一开发与构建命令'], ['command', '部署验证', '完成一次干净环境部署'], ['verify', '健康检查', '验证服务、端口与日志']] },
  ],
  app: [
    { role: 'research', roleLabel: '调研', badge: '调研-1', title: '平台规则与竞品调研', detail: '梳理目标平台审核/能力边界与竞品核心流程，输出调研结论。',
      steps: [['search', '平台调研', '整理平台能力与审核规则'], ['think', '流程设计', '确定核心用户流程'], ['edit', '调研结论', '输出功能优先级建议']] },
    { role: 'design', roleLabel: '设计', badge: '设计-1', title: '移动端 UI/UX 设计', detail: '输出移动端页面、手势交互、适配规范与组件稿。',
      steps: [['edit', '流程线框', '完成核心流程线框'], ['edit', '高保真稿', '输出页面与组件状态'], ['verify', '适配走查', '覆盖主流尺寸与安全区']] },
    { role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '小程序/App 端开发', detail: '搭建端工程，实现页面、原生能力桥接与数据联调。',
      steps: [['command', '端工程初始化', '配置工程与调试通道'], ['edit', '页面与能力', '实现页面与原生能力'], ['verify', '真机验收', '真机走查核心流程']] },
    { role: 'backend', roleLabel: '后端', badge: '后端-1', title: '服务端接口与数据', detail: '提供账户、内容/订单等核心接口与管理端数据支持。',
      steps: [['think', '接口设计', '定义接口与数据结构'], ['edit', '服务开发', '实现业务接口'], ['verify', '联调验收', '与端上联调通过']] },
    { role: 'environment', roleLabel: '环境', badge: '环境-1', title: '真机调试与上架准备', detail: '配置证书/签名、体验版、性能与包体优化及上架材料。',
      steps: [['command', '签名与包体', '完成构建签名与瘦身'], ['verify', '真机兼容', '覆盖主流机型与系统版本'], ['edit', '上架材料', '整理截图、描述与隐私说明']] },
  ],
  generic: [
    { role: 'research', roleLabel: '调研', badge: '调研-1', title: '需求梳理与方案调研', detail: '把原始诉求拆成目标、用户、场景与功能清单，调研可行方案。',
      steps: [['think', '需求拆分', '拆解目标/用户/场景/功能'], ['search', '方案调研', '对比可行实现路径'], ['edit', '需求文档', '形成需求清单与验收标准']] },
    { role: 'design', roleLabel: '设计', badge: '设计-1', title: '原型与界面设计', detail: '产出信息架构、原型与关键界面设计稿。',
      steps: [['edit', '原型', '输出可点原型'], ['edit', '界面稿', '输出关键页面视觉'], ['verify', '评审修订', '按反馈收敛设计']] },
    { role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '前端实现', detail: '实现界面、交互与数据对接。',
      steps: [['command', '工程搭建', '搭建前端骨架'], ['edit', '功能开发', '完成核心界面与交互'], ['verify', '自测修复', '走查并修复问题']] },
    { role: 'backend', roleLabel: '后端', badge: '后端-1', title: '后端/脚本与数据处理', detail: '实现数据模型、接口或自动化脚本。',
      steps: [['think', '数据设计', '确定数据与流程'], ['edit', '逻辑实现', '完成服务/脚本开发'], ['verify', '运行验证', '用真实样本验证']] },
    { role: 'environment', roleLabel: '环境', badge: '环境-1', title: '运行环境与交付', detail: '整理依赖、启动方式与交付文档，完成一次干净环境验证。',
      steps: [['command', '环境整理', '固化启动与构建方式'], ['verify', '干净验证', '隔离环境完整跑通'], ['edit', '交付文档', '补充部署与使用说明']] },
  ],
};

const questionsFor = (intent) => questionPacks[intent] || questionPacks.generic;
const rolesFor = (intent) => rolePlans[intent] || rolePlans.generic;

// 澄清完成后的总监综述：把已收集答案串成“已收集了部分……继续/开始安排岗位”的叙述
const summarizeBrief = (mission) => {
  const answers = mission.clarify.questions.map((q) => q.answer).filter(Boolean);
  if (!answers.length) return `当前我们需要${mission.title}，现在需求还不明确，我正在与用户沟通需求，这决定了我如何带领团队完成任务。`;
  const collected = answers.slice(0, -1).join('，');
  const latest = answers[answers.length - 1];
  return `当前我们需要${mission.title}，现在需求已经收集了部分：${collected ? `${collected}；` : ''}本轮确认：${latest}。需求确认完成后我将安排对应岗位，先开会形成会议文档，再并行开发。`;
};

module.exports = {
  needKeywords, meetingKeywords, newCardKeywords,
  includesAny, wantsNewCard, wantsMeeting, isRequirement, detectIntent, makeTitle,
  questionsFor, rolesFor, summarizeBrief,
};
