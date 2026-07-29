# 外部回归项目

`nextly-template` 与 `tailadmin-nextjs` 是固定到已验证上游提交的 Git 子模块，不在本仓库重复保存第三方历史、依赖目录或构建缓存。

首次克隆本仓库后执行：

```bash
git submodule update --init --recursive
git -C test-projects/nextly-template apply ../nextly-regression.patch
```

Nextly 补丁增加多页面导航回归样本并固定 Yarn 版本。补丁之外的本机 Nextly 修改不属于可移植基线。TailAdmin 保持固定上游提交的干净基线；所有正式写回探针都会先复制到临时目录，不应直接修改子模块基线。用户当前可能保留的 TailAdmin 文字或响应式样式试验也不属于换机安装合同。

运行以下命令可以在不改动两个本机子模块的情况下，用临时 clone 验证固定 Commit、Nextly 补丁和 TailAdmin 干净基线：

```bash
npm --prefix plugins/visual-code-canvas run probe:regression-fixtures
```

两个项目的固定提交、安装方式和回归要求分别见：

- `docs/01-技术验证/外部回归测试项目-Nextly.md`
- `docs/01-技术验证/外部回归测试项目-TailAdmin.md`
