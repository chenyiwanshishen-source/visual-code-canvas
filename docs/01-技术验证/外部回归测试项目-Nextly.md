# 外部回归测试项目：Nextly

类型：**固定真实项目回归合同**

本文只记录固定样本、运行方式和跨版本回归要求。当前版本的统计、缺陷和通过证据进入对应版本文档与生成的覆盖率报告。

## 项目信息

- 上游仓库：<https://github.com/web3templates/nextly-template>
- 本地目录：`test-projects/nextly-template`
- 固定提交：`97b3fe2b2bf0a40cf3ca2350752f9aec42748867`
- 许可证：仓库根 `LICENSE` 与 GitHub 标识为 MIT；`package.json` 元数据为 ISC，不擅自改写上游差异
- 技术栈：Next.js 14.2.3、React 18、TypeScript、Tailwind CSS 3.4.1
- 安装：`yarn install --frozen-lockfile`
- 构建：`yarn build`

## 样本职责

Nextly 用于验证：

- Next.js 14 与 React 18 项目启动。
- 长页面、响应式 Tailwind、暗色模式和组件拆分。
- 静态 JSX、组件 Props、模板字符串及可写/只读边界。
- 五个响应式 Frame 渲染同一份源码。
- 页面目录、静态路由和动态路由模板处理。
- DOM → 源码映射、实例身份、属性 owner 和稳定定位。
- Commit、HMR、Diff、Undo、Redo、Hash 与 `mappingRevision` 冲突保护。

## 永久回归合同

1. Next.js 14/15 使用默认 Webpack，不追加 `--webpack`；Next.js 16 及以上的插桩预览显式追加 `--webpack`。
2. 所有正式写回回归在临时副本中执行，不直接修改固定样本。
3. 可写与只读必须由当前 Property Registry、Source Adapter 和边界证据决定，不按页面、文案、DOM 序号或样本路径特判。
4. 动态表达式、组件 Prop、导入值或无法确定唯一源码所有者的目标保持只读。
5. 版本验收至少覆盖读取、Preview、Commit、HMR、Diff、Undo、Redo、冲突拒绝和最终源码恢复。
6. 覆盖率统计以 `plugins/visual-code-canvas/reports/property-coverage.json` 为准，不在本文手抄会漂移的数量。

## 初始化与运行

```bash
git submodule update --init --recursive
git -C test-projects/nextly-template apply ../nextly-regression.patch
```

在 Visual Code Canvas 中导入：

```text
<仓库根目录>/test-projects/nextly-template
```

本地子模块可能包含用户用于回归的未提交页面和组件修改。任何 Agent 必须先记录真实 `git status`，不得清理、覆盖、暂存或把当前 dirty 状态误写成固定基线已恢复。

可移植基线只包含固定上游 Commit 与 `test-projects/nextly-regression.patch`。本机在补丁之外产生的响应式 class 或其他试验修改不进入换机安装合同，自动验收不得依赖它们。

## 版本证据归属

- 当前交付范围与结果：[版本路线](../03-产品计划/版本路线.md)
- 长期属性和协议：[参数与协议能力矩阵](../03-产品计划/参数与协议能力矩阵.md)
- 可量化覆盖率：`plugins/visual-code-canvas/reports/property-coverage.json`
