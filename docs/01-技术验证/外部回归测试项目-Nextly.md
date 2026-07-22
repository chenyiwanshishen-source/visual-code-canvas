# 外部回归测试项目：Nextly

## 目的

作为来源独立、许可证明确、无需业务后端的真实项目，持续验证 Visual Code Canvas 对 Next.js、组件拆分、响应式 Tailwind 和混合 `className` 形态的兼容性。

## 项目信息

- 上游仓库：<https://github.com/web3templates/nextly-template>
- 本地目录：`test-projects/nextly-template`
- 固定提交：`97b3fe2b2bf0a40cf3ca2350752f9aec42748867`
- 许可证：仓库根 `LICENSE` 与 GitHub 标识为 MIT；`package.json` 元数据为 ISC，当前不擅自改写上游差异
- 技术栈：Next.js 14.2.3、React 18、TypeScript、Tailwind CSS 3.4.1
- 路由：Next.js App Router 根路由 `/`
- 安装方式：`yarn install --frozen-lockfile`
- 构建方式：`yarn build`

选择这个项目的原因：

- 不依赖数据库、登录服务、API Key 或环境变量。
- 页面包含 Hero、Navbar、Benefits、FAQ、Testimonials、CTA、Footer 等多个真实组件。
- 同时包含大量静态 Tailwind `className`、响应式断点、暗色模式、组件 Props 和少量模板字符串，可同时覆盖可写与只读安全边界。
- 页面具有足够长的滚动内容和多端布局差异，适合验证五个响应式 Frame。

## 运行要求

上游 `yarn.lock` 保持不变。`package.json` 中的 `packageManager` 将 Yarn 固定为 1.22.22；除此之外不修改上游页面源码。

运行时按 `package.json` 中的 Next.js 主版本生成命令：

- Next.js 16 及以上的插桩预览：追加 `--webpack`。
- Next.js 14/15：使用默认 Webpack，不追加参数。
- Vite：保持原有 `--host`、`--port` 和 `--strictPort` 启动策略。

自动探针必须同时覆盖 Next.js 14 与 Next.js 16 命令生成。

## 当前回归要求

- `yarn install --frozen-lockfile` 和 `yarn build` 必须通过。
- Next.js 14 dev server 必须使用 `yarn dev --hostname 127.0.0.1 --port <port>`，不能追加 `--webpack`。
- DOM → 源码映射、项目切换、静态属性读取和只读原因分类必须通过。
- 属性覆盖率报告必须包含该项目，并分别统计属性读取、Live 写入、Fixture-only 和只读原因。
- M3-A1 必须在临时副本中完成真实 Next.js 14 静态文字 Commit、HMR、Diff、Undo、Redo、Hash 冲突和稳定定位回归，不直接修改基线项目源码。
- M3-A2 必须在临时副本中完成真实 Next.js 14 原生静态 `href` Commit、HMR、Diff、Undo、Redo、Hash 冲突、危险协议拒绝和稳定定位回归，不直接修改基线项目源码。
- M3-A3 必须在临时副本中完成真实 Next.js 14 原生静态标准 `target` Commit、HMR、Diff、Undo、Redo、Hash 冲突、稳定定位和 `rel` 原样保留回归，不直接修改基线项目源码。
- M3-A3.1 必须验证源码服务断开时停止写入，同端口恢复后重新载入 Nextly，并再次完成数值 Commit 与精确 Undo。
- M3-A4.1 必须在临时副本中完成四边 Padding、负 Margin、Base/响应式双轴 Gap 的原子 Commit、HMR、Diff、Undo、Redo、Hash 冲突和稳定定位回归，不直接修改基线项目源码。
- 当前基线为 22 个 JSX/TSX 文件、235 个源码节点、161 个可编辑节点、74 个属性或来源级只读节点、0 个源码身份歧义、48 个 Live 可写 `textContent`、12 个可读且 Live 可写的 `href`、12 个可读且 Live 可写的 `target` 和 84 个静态组件调用索引；Product、Features、Pricing、Company、Blog、`/blog/article-demo` 六个最小静态 App Router 页面与 `/blog/[slug]` 动态模板只用于页面路由树和多页面导航回归。M3-A4.4 使用 `AuthorNodeIdentity/v2` 区分结构相同但源码位置不同的 JSX 节点，因此解除原有假歧义；动态表达式、组件 Prop 和无法确定写入所有者的值仍保持只读。

## 使用方式

初始化子模块并应用仓库内的回归补丁：

```bash
git submodule update --init --recursive
git -C test-projects/nextly-template apply ../nextly-regression.patch
```

然后在 Visual Code Canvas 左上角项目入口粘贴本机的实际路径：

```text
<仓库根目录>/test-projects/nextly-template
```

点击“导入”即可把当前画布切换到 Nextly。唯一直接静态 JSX 文字、可独立稳定定位的原生静态 `href`、已有静态标准 `target` 和静态 `className` 属性（含四边内外间距与双轴 Gap）按当前 Live 白名单处理；动态文字、动态或组件级链接、缺失或动态 `target`、模板字符串、组件 Prop 或定位歧义的属性必须保持只读。
