# 开发验证修改器

## 产品定义

Visual Code Canvas 是一个以现有前端源码为唯一真实来源的可视化编辑环境。用户在 Codex 内置 Browser 中打开真实运行的 React / Next.js 页面，通过多个响应式 Frame 查看同一份代码，并把安全、明确的属性修改确定性写回 JSX、TSX 与 Tailwind 源码。

```text
选择项目目录
→ 启动真实开发服务器
→ 在画布中挂载真实页面
→ 建立 DOM、组件与源码映射
→ 修改明确属性
→ 局部写回原项目源码
→ HMR、Diff、Undo、Redo
```

## 核心原则

- 代码是唯一真实来源，不建立画布专属的页面或样式数据库。
- 普通数值、枚举、颜色和静态内容通过确定性转换器写回，不经过模型重新解释。
- 多个 Frame 只改变 viewport，始终渲染同一份响应式代码。
- 写入前必须确定唯一源码所有者；无法确定时停止写入并说明原因。
- 每次提交必须保留 AST 定位、局部文本修改、源码 Hash、`mappingRevision`、Diff、Undo、Redo 和 HMR 安全链路。
- Codex 是用户显式发起的独立能力，只处理用户主动委托的结构、逻辑和开放式修改；普通属性写回失败不得自动进入 Codex。

## 当前状态

当前支持受控 Vite React 与 Next.js App Router 项目的真实运行、影子工作区插桩、DOM → JSX/TSX 映射、多端 Frame、项目切换、源码文件新增/删除/移动监听和高置信度静态 Tailwind 写回。普通 Inspector 已改为“选中即改”：不显示 L1–L5、源码路线、应用范围、定位源码或 Codex 执行选择；选中文字、盒子和布局元素后直接展示内容、间距、圆角、背景、字号与对齐等现有 Live 控件，初始值来自当前选中 DOM 实例的真实计算样式。浏览器计算出的 `rgb()`、`rgba()`、透明色和 HEX 背景色会统一转换为可显示、可编辑的 HEX/HEX8。属性输入时实时 Preview，文字、数值和枚举控件在失焦时自动保存，Enter 可提前保存，Esc 取消未提交内容。活动 Frame 自动提供响应式上下文，运行中 Preview 只作用于当前运行时实例。Next.js App Router 项目的左侧 Navigator 已分为“页面 / 图层”，多个 Frame 始终渲染同一份响应式源码。源码服务断开后会停止写入并后台重连。参数系统中的权限、来源、影响范围和执行路线只供内部确定目标、冲突保护和开发诊断使用。

Fixture 与 Live 项目现共用同一套 Canvas Geometry 运行层。选中实例会显示边界框与 `宽 × 高`；聚焦 Padding、Margin、Gap 或 Radius 数值会显示对应范围和值。macOS `Option`、Windows `Alt` 加悬停可测量实例距离，深层目标使用 `Command + Option` 或 `Control + Alt`。测量只读取运行时几何，不产生 Preview、Diff 或源码事务。Grid 与换行 Flex 分别计算行列邻接，负 Margin 使用独立方向标识。

跨 Frame Preview 不复用 iframe 内临时 `runtimeId`，而是通过完整运行时祖先路径中的作者节点与实例序号重新匹配；实例数量不一致时不退化为 DOM 序号猜测。失焦提交绑定发起时的完整选择路径，旧请求返回后不能重绘或清理新选择的 Preview。

普通写回已统一使用 `DeterministicBoundaryDecision/v1`：服务端每次提交前都会从真实 `WriteTarget` 重新核对元素与实例身份、属性语义、值来源、项目所有权、Source Adapter、`EditContext`、源码 Hash、Locator 和 `mappingRevision`。七类证据完整才返回 `DIRECT` 并写入；其余情况明确分为 `RETRYABLE_CONFLICT`、`MODE_REQUIRED`、`UNSUPPORTED` 或 `SAFETY_BLOCKED`，不会自动转交 Codex。重复列表样式还会同时核对循环根、实例序号、实例数量和运行时可见值后才创建当前数据项覆盖。

真实项目 Live 写回开放 20 个属性：

- `textContent`
- `href`
- `target`
- `padding`
- `paddingTop`
- `paddingRight`
- `paddingBottom`
- `paddingLeft`
- `marginTop`
- `marginRight`
- `marginBottom`
- `marginLeft`
- `borderRadius`
- `gap`
- `rowGap`
- `columnGap`
- `backgroundColor`
- `fontSize`
- `alignItems`
- `justifyContent`

`textContent` 支持唯一、直接、静态的 JSX 文字节点或字符串表达式，以及同文件本地静态数组经简单 `.map()` 渲染、可由当前运行实例精确核对的字符串字段，且只属于 Base。静态 JSX 通过 `jsx-static-text` 写回；静态列表文字由 Frame 点击携带完整运行时实例路径，解析唯一数据项后通过 `jsx-static-data` 精确写回。组件或 Fragment 循环根的后代样式会为当前数据项生成局部 `WeakMap` 覆盖；循环数量、候选项、回调词法范围或源码插入点无法核对时停止写入。重复同值字段不再天然只读。无插值模板字符串形式的 `className` 按静态值解析。导入数据、接口数据、计算属性、过滤后数量无法核对、嵌套动态集合、多文字节点、条件表达式、国际化调用和混合嵌套内容保持只读，并返回结构化 `ReadOnlyReason`。

`href` 只支持原生 `<a>` 已有的静态字符串属性或字符串表达式，且只属于 Base。输入时五个 Frame 同步 Preview，编辑模式不会执行跳转；提交通过 `jsx-static-attribute` 写回源码。动态值、组件级 `<Link>`、缺失属性、无法脱离链接值独立定位的节点、协议相对地址、空白字符以及非 `http`、`https`、`mailto`、`tel` 的显式协议保持只读或在写入前拒绝。

`target` 只支持原生 `<a>` 已有的静态标准值 `_self`、`_blank`、`_parent`、`_top`，且只属于 Base。选择时五个 Frame 同步 Preview，Enter 或失焦后通过 `jsx-static-attribute` 写回；Esc 恢复已提交值。写入 `_blank` 前，同一源码锚点必须已经有静态 `rel`，且包含 `noopener` 或 `noreferrer`。当前不会创建或修改 `rel`；缺失、动态、命名浏览上下文、组件级 `<Link>` 和安全条件不足的目标保持只读或在写入前拒绝。

四边间距会从 `p/m`、`px/mx`、`py/my` 与单边 Tailwind Token 解析当前有效值；提交时只新增或替换目标单边 Token，不破坏其他方向。Margin 支持负值。`rowGap`、`columnGap` 会从 `gap-*` 与 `gap-y/x-*` 解析，并只对静态 Flex/Grid 所有者开放。十个新增属性支持 Base 与响应式断点、输入/拖动时五 Frame 临时 Preview、原子 Commit、HMR、Diff、Undo、Redo、Hash/映射冲突和稳定定位保护。

`paddingX`、`paddingY` 和绝对定位值目前只在受控 Fixture 或局部转换器中验证，不能声明为真实项目 Live 可写。

内部来源模型会从当前 DOM / SVG 继续追踪组件定义、组件调用位置、`children` / Prop、本地数组或对象声明，并区分静态值、组件输入、导入值、运行时表达式和第三方组件输出。运行时文字能唯一匹配共享组件调用位置时，普通样式修改会自动写入当前调用位置；必要的 `className` 类型、参数和根元素转发与调用位置修改组成一个跨文件原子事务。无法唯一匹配时停止写入。来源模型只负责自动选择写入路线、冲突保护和开发诊断，不进入普通用户的编辑流程。

组件 Prop、CVA Variant、CSS Variable、Tailwind Theme Token 和动态 `className` 可以识别部分归属，但保持只读。歧义节点、过期映射、源码 Hash 冲突、第三方源码和无法确定所有者的值禁止写入。

当前能力覆盖率见：[Fixture、Nextly 与 TailAdmin 属性覆盖率](plugins/visual-code-canvas/reports/property-coverage.json)。报告以每个可读属性的唯一边界决策为分母，并使用 `property × element-family × representation × instance-pattern × edit-context` 支持单元；每个非 `DIRECT` 缺口只归入一个 Capability Family。

复杂外部人工回归样本 TailAdmin 固定为 Next.js 16.1.6、React 19.2 与 Tailwind CSS 4.1 的 MIT 仪表盘仓库，包含 18 个源码页面和 101 个 JSX/TSX 文件。当前生成的覆盖率报告记录 951 个元素，其中 896 个至少具有一个可写属性、55 个完全只读、0 个源码身份歧义；11,667 个可读属性实例中有 10,873 个可写、794 个只读。Dashboard/Forms 等菜单实例通过循环根的 9 个真实 `<li>` 精确对应静态数据项；Dashboard 改字号时 Charts 等兄弟实例保持不变。共享 Badge 的 `9.05%` 与 `11.01%` 通过不同调用位置隔离，普通修改只写入当前调用位置，并通过跨文件原子写入、真实 HMR、Diff、刷新保持、Undo、Redo 与冲突保护回归。统计口径以同一命令生成的[属性覆盖率报告](plugins/visual-code-canvas/reports/property-coverage.json)为准。

## 当前任务：M3-A4.9 浏览器几何验收

SelectedInstance、组件与 Fragment 静态循环覆盖、跨 Frame 路径匹配、失焦选择快照、共享 Canvas Geometry 和 Figma 测距代码已经完成，并通过 Fixture、Nextly 与 TailAdmin 的确定性写回链路。TailAdmin `RecentOrders` 已真实验证 Apple Watch 单实例字号变化、MacBook 兄弟不变、Next.js HMR 生效和 Undo 精确恢复。

当前只完成浏览器行为级验收，不开始新增属性：

1. 在真实 iframe DOM 中核对边界框、尺寸标签、Padding、Margin、Grid/Flex Gap、Radius 和距离线坐标，误差不超过 1 CSS px。
2. 实测 macOS `Option`、`Command + Option` 与 Windows `Alt`、`Control + Alt` 的进入、切换和松开清理。
3. 实测滚动、画布缩放、平移、Frame 切换、响应式条件节点、字体加载与 HMR 后标注不漂移。
4. 为非文字重复后代增加稳定数据 Key 证据；只有实例序号和数量、没有稳定 Key 的复杂动态重复列表继续停止写入。
5. 上述验收通过后，将唯一当前任务切换到 `M3-A5.1 文字排版`。

本批不新增文字排版、尺寸布局、背景边框、资源或变换属性，不实现组件编辑或全局 Token 模式。

详细参数协议、能力范围和后续顺序见：[参数能力矩阵与实施路线](docs/03-产品计划/参数能力矩阵与实施路线.md)。

## 当前架构

```text
Codex Plugin
├── Codex 内置 Browser：画布、Frame、Navigator、Inspector
├── Project Runtime：识别 Next/Vite、启动 dev server、管理进程
├── Shadow Runtime：复制构建输入并注入 sourceId
├── Runtime Bridge：DOM 实例身份、运行时祖先路径、层级树和 iframe 通信
├── Source Model：Babel AST 定位与 MagicString 局部修改
├── Source Service：Hash、原子写入、事务、Undo、Redo
└── Codex：只处理用户显式委托的结构、逻辑和开放式任务
```

第一版继续限定为 React、Next.js 与 Tailwind CSS，不扩展到其他框架或复杂 CSS-in-JS。

## 有效文档入口

- [参数能力矩阵与实施路线](docs/03-产品计划/参数能力矩阵与实施路线.md)：当前任务的能力范围与后续顺序。
- [代码是唯一真实来源](docs/决策记录/ADR-001-代码是唯一真实来源.md)：持续有效的架构原则。
- [Nextly 回归项目](docs/01-技术验证/外部回归测试项目-Nextly.md)：当前真实项目回归样本。
- [TailAdmin 回归项目](docs/01-技术验证/外部回归测试项目-TailAdmin.md)：Next.js 16、Tailwind CSS 4 与复杂多页面仪表盘回归样本。

## 维护规则

- README 只保留当前事实和当前任务，不追加阶段流水账。
- 当前任务变化时直接替换对应内容，不保留旧阶段口径。
- 已结束且不再参与执行的过程文档直接删除，不迁移到归档目录。
- `AGENTS.md` 只保存长期工作规则，不复制当前阶段任务。
