import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDir, "../../..");
const ignoredDirectories = new Set([
  ".git",
  ".next",
  "coverage",
  "dist",
  "node_modules",
  "test-projects",
]);

async function collectMarkdownFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (ignoredDirectories.has(entry.name)) continue;
      files.push(...await collectMarkdownFiles(path.join(directory, entry.name)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(path.join(directory, entry.name));
    }
  }
  return files;
}

function lineNumberAt(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

function localLinkTarget(rawTarget) {
  const trimmed = rawTarget.trim().replace(/^<|>$/g, "");
  if (
    !trimmed
    || trimmed.startsWith("#")
    || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
  ) {
    return null;
  }
  const withoutAnchor = trimmed.split("#", 1)[0];
  return decodeURIComponent(withoutAnchor);
}

const markdownFiles = await collectMarkdownFiles(repositoryRoot);
const failures = [];

for (const filePath of markdownFiles) {
  const source = await readFile(filePath, "utf8");
  const relativePath = path.relative(repositoryRoot, filePath);

  if (source.includes("参数能力矩阵与实施路线.md")) {
    failures.push(`${relativePath}: references the retired capability-matrix filename`);
  }

  const linkPattern = /\[[^\]]+\]\(([^)\n]+)\)/g;
  for (const match of source.matchAll(linkPattern)) {
    const target = localLinkTarget(match[1]);
    if (!target) continue;
    const resolved = path.resolve(path.dirname(filePath), target);
    try {
      await readFile(resolved);
    } catch {
      failures.push(
        `${relativePath}:${lineNumberAt(source, match.index)} broken link -> ${match[1]}`,
      );
    }
  }
}

const versionsDirectory = path.join(
  repositoryRoot,
  "docs/03-产品计划/版本",
);
const versionEntries = await readdir(versionsDirectory, { withFileTypes: true });
const activeVersions = [];
const documentedVersions = new Map();
const allowedStatuses = new Set([
  "草案",
  "已确认",
  "进行中",
  "版本质检",
  "已发布",
  "阻塞",
  "取消",
]);
const requiredVersionSections = [
  "## 1. 一句话目标",
  "## 2. 现场基线",
  "## 3. 用户问题",
  "## 4. 版本需求",
  "## 5. 明确不做",
  "## 6. 兼容性与功能保护",
  "## 7. 实施顺序",
  "## 8. 验收矩阵",
  "## 9. 版本质检",
  "## 10. 发布证据",
  "## 11. 决策变更",
];
for (const entry of versionEntries) {
  if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "版本文档模板.md") {
    continue;
  }
  const source = await readFile(path.join(versionsDirectory, entry.name), "utf8");
  const version = source.match(/^# (v\d+\.\d+\.\d+)：/m)?.[1];
  const status = source.match(/^状态：\*\*(.+)\*\*$/m)?.[1];
  if (!version) {
    failures.push(`docs/03-产品计划/版本/${entry.name}: missing semantic version heading`);
  }
  if (!status) {
    failures.push(`docs/03-产品计划/版本/${entry.name}: missing version status`);
    continue;
  }
  if (!allowedStatuses.has(status)) {
    failures.push(`docs/03-产品计划/版本/${entry.name}: unsupported status ${status}`);
  }
  for (const section of requiredVersionSections) {
    if (!source.includes(section)) {
      failures.push(`docs/03-产品计划/版本/${entry.name}: missing section ${section}`);
    }
  }
  if (version) documentedVersions.set(version, { entry: entry.name, status });
  if (status === "进行中" || status === "版本质检") activeVersions.push(entry.name);
}
if (activeVersions.length > 1) {
  failures.push(`multiple active versions: ${activeVersions.join(", ")}`);
}

const packageJsonPath = path.join(
  repositoryRoot,
  "plugins/visual-code-canvas/package.json",
);
const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
const roadmap = await readFile(
  path.join(repositoryRoot, "docs/03-产品计划/版本路线.md"),
  "utf8",
);
if (!roadmap.includes(`\`v${packageJson.version}\``)) {
  failures.push(`version roadmap does not name current package v${packageJson.version}`);
}
for (const [version, details] of documentedVersions) {
  const escapedVersion = version.replaceAll(".", "\\.");
  const roadmapEntry = roadmap.match(
    new RegExp(`^\\| \`${escapedVersion}\` \\|[^\\n]+\\| ([^|]+) \\|[^\\n]*${details.entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) \\|$`, "m"),
  );
  if (!roadmapEntry) {
    failures.push(`version roadmap is missing linked entry for ${version}`);
    continue;
  }
  const roadmapStatus = roadmapEntry[1].trim();
  if (roadmapStatus !== details.status) {
    failures.push(
      `${version} status mismatch: roadmap=${roadmapStatus}, document=${details.status}`,
    );
  }
}

if (failures.length > 0) {
  console.error("Documentation checks failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(
  `Documentation checks passed (${markdownFiles.length} Markdown files, ${activeVersions.length} active version).`,
);
