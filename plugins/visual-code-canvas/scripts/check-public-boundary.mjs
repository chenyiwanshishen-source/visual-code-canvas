import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..");
const explicitWorkspaceRoot = process.env.VCC_WORKSPACE_ROOT || process.env.VCC_COVERAGE_WORKSPACE_ROOT;
const workspaceRoot = explicitWorkspaceRoot
  ? resolve(explicitWorkspaceRoot)
  : resolve(pluginRoot, "../..");
const execFileAsync = promisify(execFile);

async function optionalText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const publicReadmePath = resolve(workspaceRoot, "README.md");
const fixturePath = resolve(workspaceRoot, "fixtures/m0/Card.tsx");
const [publicReadme, fixtureSource] = await Promise.all([
  optionalText(publicReadmePath),
  optionalText(fixturePath),
]);

if (publicReadme == null || fixtureSource == null) {
  if (explicitWorkspaceRoot) {
    throw new Error(`VCC workspace markers are missing under ${workspaceRoot}.`);
  }
  process.stdout.write(`${JSON.stringify({
    ok: true,
    skipped: "source-workspace-not-present",
    workspaceRoot,
  }, null, 2)}\n`);
  process.exit(0);
}

const forbiddenPublicMarkers = [
  "# 开发验证修改器（本地开发进度）",
  "## 当前状态",
  "## 当前任务",
  "LOCAL ONLY",
  "DO NOT COMMIT",
];
const leakedMarker = forbiddenPublicMarkers.find((marker) => publicReadme.includes(marker));
if (leakedMarker) {
  throw new Error(`Public README contains the local-only marker: ${leakedMarker}`);
}
if (/\bM\d+-A\d+(?:\.\d+)?\b/.test(publicReadme)) {
  throw new Error("Public README contains an internal milestone identifier.");
}

let trackedLocalFiles = [];
try {
  const { stdout } = await execFileAsync("git", [
    "-C",
    workspaceRoot,
    "ls-files",
    "--",
    "AGENTS.md",
    "README.local.md",
  ]);
  trackedLocalFiles = stdout.split("\n").map((value) => value.trim()).filter(Boolean);
} catch {
  // A packaged plugin may be checked outside a Git checkout.
}
if (trackedLocalFiles.length > 0) {
  throw new Error(`Local-only files are tracked by Git: ${trackedLocalFiles.join(", ")}`);
}

const [agents, localReadme] = await Promise.all([
  optionalText(resolve(workspaceRoot, "AGENTS.md")),
  optionalText(resolve(workspaceRoot, "README.local.md")),
]);
if (agents != null && (!agents.includes("LOCAL ONLY") || !agents.includes("README.local.md"))) {
  throw new Error("AGENTS.md must identify itself as LOCAL ONLY and point future contexts to README.local.md.");
}
if (localReadme != null && (!localReadme.includes("LOCAL ONLY") || !localReadme.includes("## 当前任务"))) {
  throw new Error("README.local.md must identify itself as LOCAL ONLY and retain a single current-task section.");
}

process.stdout.write(`${JSON.stringify({
  ok: true,
  workspaceRoot,
  publicReadme: "project introduction only",
  localFilesTracked: false,
  localContextPresent: agents != null && localReadme != null,
}, null, 2)}\n`);
