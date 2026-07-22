# 外部回归项目

`nextly-template` 与 `tailadmin-nextjs` 是固定到已验证上游提交的 Git 子模块，不在本仓库重复保存第三方历史、依赖目录或构建缓存。

首次克隆本仓库后执行：

```bash
git submodule update --init --recursive
git -C test-projects/nextly-template apply ../nextly-regression.patch
```

Nextly 补丁增加多页面导航回归样本并固定 Yarn 版本。TailAdmin 保持固定上游提交的干净基线；所有正式写回探针都会先复制到临时目录，不应直接修改子模块基线。

两个项目的固定提交、安装方式和回归要求分别见：

- `docs/01-技术验证/外部回归测试项目-Nextly.md`
- `docs/01-技术验证/外部回归测试项目-TailAdmin.md`
