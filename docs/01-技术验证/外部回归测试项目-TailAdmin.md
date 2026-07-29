# 外部回归测试项目：TailAdmin

类型：**固定真实项目回归合同**

本文只记录固定样本、运行约束和跨版本回归要求。当前版本的统计、缺陷和通过证据进入对应版本文档与生成的覆盖率报告。

## 项目信息

- 上游仓库：<https://github.com/TailAdmin/free-nextjs-admin-dashboard>
- 本地目录：`test-projects/tailadmin-nextjs`
- 固定提交：`d3526b35fb7e579a4585129fe6eaa47f54ec9a0b`
- 上游版本：2.3.0
- 许可证：MIT
- 技术栈：Next.js 16.1.6、React 19.2、TypeScript 5.9、Tailwind CSS 4.1
- 安装：`npm ci`
- Visual Code Canvas 开发与构建：显式使用 Webpack

## 样本职责

TailAdmin 用于验证：

- Next.js 16、React 19 和 Tailwind CSS 4。
- 多页面仪表盘、复杂组件树、重复列表和共享组件调用位置。
- Server / Client Component 与第三方图表输出边界。
- 页面目录、多端 Frame、复杂层级选择和响应式属性。
- 当前实例隔离、静态数据项定位和组件调用位置隔离。
- Commit、HMR、视觉冻结、Diff、Undo、Redo、Hash 与 `mappingRevision`。

## 上游约束

- 固定提交包含已知上游 lint 与依赖审计问题。Visual Code Canvas 不修改上游源码来伪造绿色基线。
- 网络受限环境可能影响 Google Fonts 下载；构建结论必须记录实际命令和环境。
- 第三方图表的内部绘制对象不是普通 DOM 写回目标。来源可识别不等于可写。

## 永久回归合同

1. 正式写回回归必须在临时副本中执行，原固定样本不得残留测试标记。
2. 共享组件、重复列表和相同文案必须由实例身份、稳定数据 Key 或唯一调用位置隔离，不能按 DOM 序号猜测。
3. 图表页面必须验证 HMR 期间 iframe identity、`src` 和 load count；视觉冻结只遮蔽重建过程，不能替代真实 DOM settlement。
4. 页面切换、Navigator、Inspector、选中恢复和 History 不得把内部参数写入业务 URL。
5. 可写与只读由当前协议和证据决定，不为 TailAdmin 增加路径、页面、文案或属性组合特判。
6. 覆盖率统计以 `plugins/visual-code-canvas/reports/property-coverage.json` 为准，不在本文保存易过期的元素与属性数量。

## 初始化与运行

```bash
git submodule update --init --recursive
cd test-projects/tailadmin-nextjs
npm ci
```

在 Visual Code Canvas 中导入：

```text
<仓库根目录>/test-projects/tailadmin-nextjs
```

本地子模块可能包含用户用于回归的未提交组件修改。任何 Agent 必须先记录真实 `git status`，不得清理、覆盖、暂存或把当前 dirty 状态误写成固定基线已恢复。

可移植基线始终是上述固定上游 Commit 的干净源码。本机通过 Visual Code Canvas 产生的文字、枚举或响应式 class 试验只作为用户工作区证据保留；除非另有带验收编号的公开补丁，否则自动验收不得依赖这些值。

## 版本证据归属

- 当前交付范围与结果：[版本路线](../03-产品计划/版本路线.md)
- 长期属性和协议：[参数与协议能力矩阵](../03-产品计划/参数与协议能力矩阵.md)
- 可量化覆盖率：`plugins/visual-code-canvas/reports/property-coverage.json`
