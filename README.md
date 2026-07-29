# Visual Code Canvas

Visual Code Canvas（可视化代码画布）是在 Codex 内置 Browser 中运行的本地前端预览与可视化源码编辑环境。它通过技术栈 Adapter 识别 Next.js React、Vite React 与 Vanilla Web：React 页面可将选中的 DOM 元素映射回 JSX、TSX 和 Tailwind 源码，单个 HTML 文件或无 `package.json` 的静态目录则以明确只读方式预览。

项目坚持“代码是唯一真实来源”：画布不维护独立于源码的正式样式数据，也不会为不同设备生成多份页面副本。

## 核心能力

- 运行真实 Vite React 与 Next.js App Router 项目。
- 打开单个 HTML 文件或无 `package.json` 的静态 HTML 目录，并加载本地 CSS、JavaScript、图片、字体与媒体资源。
- 在独立的本机静态 Runtime 中预览 Vanilla Web，多页面由 Navigator 统一切换；当前不开放 HTML/CSS/JS 写回。
- 在多个响应式 Frame 中渲染同一份页面源码。
- 建立 DOM 实例、组件调用位置与 JSX/TSX 源码之间的映射。
- 在具备源码映射的 React 项目中提供“设计图层 / 源码结构”双视图；两种视图共用同一个 `SelectionTarget` 和 Inspector，不复制源码事实。
- 将单一直接文字容器确定性投影为设计 Text，同时在源码结构中保留原始元素与文字目标。
- 读取并编辑静态文字、链接、间距、圆角、背景、字体族、字号、字重、行高、字间距、文字颜色和对齐等明确属性。
- 将静态 Tailwind 修改作为局部文本变更写回原项目。
- 提供实时 Preview、HMR、Diff、Undo 与 Redo。
- 使用源码 Hash、AST Locator、`mappingRevision` 和实例身份阻止过期或歧义写入。
- 对动态表达式、第三方组件输出和无法确定所有者的属性保持只读。

## 工作方式

```text
选择项目目录或 HTML 文件
→ 由 Adapter 启动开发服务器或独立静态 Runtime
→ 在响应式画布中渲染页面
→ Vanilla Web 保持只读预览
→ 或在受支持的 React 项目中选择 DOM 元素并定位源码
→ 在设计图层与源码结构之间切换，不重载业务 Frame
→ 确定性写回 JSX、TSX 或 Tailwind，并保留 HMR、Diff、Undo、Redo
```

普通数值、枚举、颜色和静态内容由确定性转换器处理。结构重构、组件拆分、业务条件或无法安全解析的动态表达式，才交由用户显式调用 Codex 处理。

## 支持范围

当前版本聚焦：

- 单文件与多页面 Vanilla HTML / CSS / JavaScript 只读预览
- React
- Vite React
- Next.js App Router
- Tailwind CSS
- 静态 JSX / TSX 与高置信度组件调用位置

项目目前是 Alpha 阶段的工程验证版本，不把无法唯一定位或无法安全回滚的修改声明为可写能力。

## 本地运行

```bash
git clone --recurse-submodules https://github.com/chenyiwanshishen-source/visual-code-canvas.git
cd visual-code-canvas
git -C test-projects/nextly-template apply ../nextly-regression.patch
cd plugins/visual-code-canvas
npm ci
npm run check
npm run dev:browser
```

## 项目结构

```text
plugins/visual-code-canvas/
├── browser/    # 画布 UI、项目运行时、源码映射与写回服务
├── mcp/        # Codex MCP 服务与 Widget 资源
├── scripts/    # 自动探针与覆盖率报告
├── skills/     # Codex Skill 入口
└── reports/    # 属性能力覆盖率

fixtures/       # 最小受控回归样本
test-projects/  # 固定版本的外部真实项目子模块与补丁
docs/           # 架构决策、技术验证与能力路线
```

## 文档入口

- [版本路线](docs/03-产品计划/版本路线.md)：产品版本顺序、当前规划和统一交付流程。
- [参数与协议能力矩阵](docs/03-产品计划/参数与协议能力矩阵.md)：跨版本持续有效的目标身份、属性边界和安全合同。
- [Nextly 回归合同](docs/01-技术验证/外部回归测试项目-Nextly.md)：Next.js 14 / React 18 真实项目回归。
- [TailAdmin 回归合同](docs/01-技术验证/外部回归测试项目-TailAdmin.md)：Next.js 16 / React 19 / Tailwind CSS 4 复杂项目回归。

## 设计原则

- 代码是唯一真实来源。
- 多个 Frame 始终共享同一份响应式源码。
- 可以确定性定位、修改和回滚时才允许写入。
- 普通属性写回失败不会自动转交模型。
- Vanilla Web 当前只预览不写回；Vue、Svelte、Angular、Astro 与其他技术栈需要独立 Adapter 后再开放。

更详细的架构原则见 [`ADR-001：代码是唯一真实来源`](docs/决策记录/ADR-001-代码是唯一真实来源.md)。
