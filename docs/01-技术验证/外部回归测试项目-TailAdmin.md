# 外部回归测试项目：TailAdmin

## 目的

作为比 Nextly 更复杂的独立真实项目，验证 Visual Code Canvas 对 Next.js 16、React 19、Tailwind CSS 4、多页面仪表盘、复杂组件树和第三方可视化组件的兼容性。该项目用于人工与后续自动回归，不直接修改上游源码来掩盖兼容问题。

## 项目信息

- 上游仓库：<https://github.com/TailAdmin/free-nextjs-admin-dashboard>
- 本地目录：`test-projects/tailadmin-nextjs`
- 固定提交：`d3526b35fb7e579a4585129fe6eaa47f54ec9a0b`
- 上游版本：2.3.0
- 许可证：MIT
- 技术栈：Next.js 16.1.6、React 19.2、TypeScript 5.9、Tailwind CSS 4.1
- 安装方式：`npm ci`
- Visual Code Canvas 对 Next.js 16 的构建与运行方式：显式追加 `--webpack`

选择这个项目的原因：

- 不依赖数据库、登录服务或 API Key，安装后可以独立运行。
- 包含仪表盘、侧边栏、表格、表单、日历、图表、地图、弹窗、登录注册和暗色模式。
- 包含 18 个源码 `page.tsx` 页面；生产构建生成 21 个静态路由。
- 同时使用 Server Component、Client Component、第三方图表、复杂响应式 Tailwind 和 Tailwind CSS 4，能暴露 Nextly 无法覆盖的兼容问题。

## 当前上游基线

- `npm ci` 通过，安装 538 个包。
- 安装审计报告 12 个依赖漏洞：1 个 low、4 个 moderate、6 个 high、1 个 critical。当前不自动执行会改变依赖图的 `npm audit fix` 或 `--force`。
- `npm run lint` 在固定提交上有 5 个上游错误，涉及 `no-explicit-any`、React 19 purity、Effect 内同步 setState 和未转义字符。Visual Code Canvas 不修改这些源码来伪造绿色基线。
- 当前环境中的默认 Turbopack 生产构建长时间没有进入下一阶段后被人工停止；`./node_modules/.bin/next build --webpack` 在允许下载 Google Fonts 的网络环境下通过。
- Webpack 构建得到 `/`、`/alerts`、`/avatars`、`/badge`、`/bar-chart`、`/basic-tables`、`/blank`、`/buttons`、`/calendar`、`/error-404`、`/form-elements`、`/images`、`/line-chart`、`/modals`、`/profile`、`/signin`、`/signup`、`/videos` 和 `/_not-found` 等 21 个静态路由。
- 安装、构建和 Visual Code Canvas 挂载后 `git status --short` 保持为空，上游源码未被改动。

## Visual Code Canvas 基线

2026-07-20 在 M3-A4.4 工作区版本中的当前挂载结果：

- Project Runtime：ready。
- Framework：Next.js 16.1.6。
- Mapping：ready，revision 101。
- JSX/TSX 文件：101。
- 映射元素：951。
- 可编辑元素：706。
- 属性或来源级只读元素：245。
- 源码身份歧义元素：0。
- 静态组件索引：101。
- 可读属性实例：7,571。
- Live 可写属性实例：6,751。
- 只读属性实例：820。
- 组件调用位置：488。
- 带组件边界的映射元素：94。
- 嵌套组件输入：446。

五个默认响应式 Frame 均能渲染真实仪表盘。页面目录能发现 18 个公开 App Router 页面。`Monthly Sales` 标题能稳定定位到 `src/components/ecommerce/MonthlySalesChart.tsx:113:9`，Inspector 能展示静态文字、字号、四边间距和父级双轴 Gap 归属。

M3-A4.4 使用 `AuthorNodeIdentity/v2` 区分结构相同但源码位置不同的 JSX 节点，TailAdmin 的源码身份歧义从 190 降为 0；同一源码节点重复渲染时继续通过运行实例序号区分，不复制源码身份。M3-A4.3 的来源图保持有效：`src/components/ecommerce/EcommerceMetrics.tsx` 中的 `9.05%` 与 `11.01%` 能分别匹配到不同 `Badge` 调用位置；`src/components/ecommerce/MonthlyTarget.tsx` 中第三方 `ReactApexChart` 的 `series` 能追溯到本地数组 `[75.55]`，`options` 能追溯到本地对象，`height` 能识别为静态数值 Prop。来源已识别不等于可写：组件 `children`、组件 Prop、图表数据和本地对象仍未开放新的写入权限。

自动回归继续在临时副本中把 `Dashboard` 写为测试标记，验证真实 Next.js 16 HMR、Diff、稳定定位、Hash 冲突、Undo、Redo 后恢复原文；原固定提交保持不变，重复同值、导入数据和运行时数据仍保持只读。

当前发现一个 Visual Code Canvas 兼容问题：Next.js 16 开发模式在五个 Frame 中重复报告 hydration mismatch，差异来自 Runtime Bridge 在 `<html>` hydration 完成前写入 `data-vcc-interaction-mode="edit"`。该问题不阻止页面渲染、页面目录、元素选择或源码映射，但必须与上游仓库自身的 lint 问题分开记录，后续应调整交互模式标记的注入时机。

## 使用方式

在 Visual Code Canvas 左上角项目入口导入：

```text
<仓库根目录>/test-projects/tailadmin-nextjs
```

也可以将本机绝对路径进行 URL 编码后直接打开：

```text
http://127.0.0.1:41737/?project=<URL 编码后的绝对项目路径>
```

该仓库应优先用于多页面切换、复杂层级选择、Tailwind CSS 4 解析、响应式 Frame 和只读边界测试。任何正式写回回归必须先复制到临时目录，并在测试后验证原始固定提交保持干净。
