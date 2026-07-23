# Visual Code Canvas

Visual Code Canvas（可视化代码画布）是一个面向 React、Next.js 与 Tailwind CSS 项目的可视化源码编辑环境。它在 Codex 内置 Browser 中运行真实页面，将用户选中的 DOM 元素映射回 JSX、TSX 和 Tailwind 源码，并把安全、明确的属性修改确定性写回代码。

项目坚持“代码是唯一真实来源”：画布不维护独立于源码的正式样式数据，也不会为不同设备生成多份页面副本。

## 核心能力

- 运行真实 Vite React 与 Next.js App Router 项目。
- 在多个响应式 Frame 中渲染同一份页面源码。
- 建立 DOM 实例、组件调用位置与 JSX/TSX 源码之间的映射。
- 读取并编辑静态文字、链接、间距、圆角、背景、字体族、字号、字重、行高、字间距、文字颜色和对齐等明确属性。
- 将静态 Tailwind 修改作为局部文本变更写回原项目。
- 提供实时 Preview、HMR、Diff、Undo 与 Redo。
- 使用源码 Hash、AST Locator、`mappingRevision` 和实例身份阻止过期或歧义写入。
- 对动态表达式、第三方组件输出和无法确定所有者的属性保持只读。

## 工作方式

```text
选择前端项目
→ 启动真实开发服务器
→ 在响应式画布中渲染页面
→ 选择 DOM 元素并定位源码
→ 预览明确属性修改
→ 确定性写回 JSX、TSX 或 Tailwind
→ HMR 刷新并保留 Diff、Undo、Redo
```

普通数值、枚举、颜色和静态内容由确定性转换器处理。结构重构、组件拆分、业务条件或无法安全解析的动态表达式，才交由用户显式调用 Codex 处理。

## 支持范围

当前版本聚焦：

- React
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

## 设计原则

- 代码是唯一真实来源。
- 多个 Frame 始终共享同一份响应式源码。
- 可以确定性定位、修改和回滚时才允许写入。
- 普通属性写回失败不会自动转交模型。
- 第一版不扩展到 React、Next.js 和 Tailwind CSS 之外的框架。

更详细的架构原则见 [`ADR-001：代码是唯一真实来源`](docs/决策记录/ADR-001-代码是唯一真实来源.md)。
