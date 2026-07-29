import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  buildPropertyCoverageReport,
  PROPERTY_PROTOCOL_VERSION,
} from "../browser/lib/property-protocol.mjs";
import { parseLiveSourceModel, parseSourceModel } from "../browser/lib/source-model.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..");
const workspaceRoot = process.env.VCC_COVERAGE_WORKSPACE_ROOT
  ? resolve(process.env.VCC_COVERAGE_WORKSPACE_ROOT)
  : resolve(pluginRoot, "../..");
const fixturePath = resolve(workspaceRoot, "fixtures/m0/Card.tsx");
const nextlyRoot = resolve(workspaceRoot, "test-projects/nextly-template");
const tailadminRoot = resolve(workspaceRoot, "test-projects/tailadmin-nextjs");
const verificationOnly = process.argv.includes("--verify");
const outputPath = process.env.VCC_COVERAGE_OUTPUT_PATH
  ? resolve(process.env.VCC_COVERAGE_OUTPUT_PATH)
  : verificationOnly
    ? resolve(tmpdir(), `visual-code-canvas-property-coverage-${process.pid}.json`)
  : resolve(pluginRoot, "reports/property-coverage.json");
const readmePath = resolve(workspaceRoot, "README.local.md");
const excludedDirectories = new Set([".git", ".next", ".vite", "dist", "node_modules"]);
const jsxExtensions = new Set([".jsx", ".tsx"]);
const execFileAsync = promisify(execFile);

function normalizePath(value) {
  return value.split(sep).join("/");
}

async function collectJsxFiles(root, current = root, result = []) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (excludedDirectories.has(entry.name)) continue;
    const fullPath = resolve(current, entry.name);
    if (entry.isDirectory()) {
      await collectJsxFiles(root, fullPath, result);
      continue;
    }
    if (!entry.isFile() || !jsxExtensions.has(extname(entry.name))) continue;
    result.push({
      fullPath,
      relativePath: normalizePath(relative(root, fullPath)),
    });
  }
  return result;
}

async function projectCommit(root) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", root, "rev-parse", "HEAD"]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function syncReadmeCoverageSummary(tailadminCoverage) {
  let source;
  try {
    source = await readFile(readmePath, "utf8");
  } catch {
    return false;
  }
  const totals = tailadminCoverage.totals;
  const next = source.replace(
    /当前生成的覆盖率报告记录 [\d,]+ 个元素，其中 [\d,]+ 个至少具有一个可写属性、[\d,]+ 个完全只读、[\d,]+ 个源码身份歧义；[\d,]+ 个可读属性实例中有 [\d,]+ 个可写、[\d,]+ 个只读。/,
    `当前生成的覆盖率报告记录 ${totals.elementCount.toLocaleString("en-US")} 个元素，其中 ${totals.editableElementCount.toLocaleString("en-US")} 个至少具有一个可写属性、${totals.readOnlyElementCount.toLocaleString("en-US")} 个完全只读、${totals.ambiguousElementCount.toLocaleString("en-US")} 个源码身份歧义；${totals.readablePropertyCount.toLocaleString("en-US")} 个可读属性实例中有 ${totals.writablePropertyCount.toLocaleString("en-US")} 个可写、${totals.readOnlyPropertyCount.toLocaleString("en-US")} 个只读。`,
  );
  if (next === source) return false;
  await writeFile(readmePath, next, "utf8");
  return true;
}

const fixtureSource = await readFile(fixturePath, "utf8");
const fixtureModel = parseSourceModel(fixtureSource, {
  relativePath: normalizePath(relative(workspaceRoot, fixturePath)),
});

async function liveProjectCoverage(projectRoot) {
  const files = await collectJsxFiles(projectRoot);
  const elements = [];
  let componentCallCount = 0;
  for (const file of files) {
    const source = await readFile(file.fullPath, "utf8");
    const model = parseLiveSourceModel(source, { relativePath: file.relativePath });
    elements.push(...model.elements);
    componentCallCount += model.componentUsages.length;
  }
  return {
    files,
    elements,
    componentCallCount,
    coverage: buildPropertyCoverageReport({
      mode: "live",
      elements,
      fileCount: files.length,
    }),
  };
}

const nextly = await liveProjectCoverage(nextlyRoot);
const tailadmin = await liveProjectCoverage(tailadminRoot);

const report = {
  schema: "BoundaryCoverageReport/v2",
  protocol: `PropertyProtocol/v${PROPERTY_PROTOCOL_VERSION}`,
  generatedAt: new Date().toISOString(),
  generationCommand: "npm run report:coverage",
  denominators: {
    elementCount: "每个解析到的项目拥有 JSX intrinsic element 计一次。",
    readablePropertyCount: "每个元素上已解析的 Property Registry 属性计一次，不按响应式 scope 重复。",
    writablePropertyCount: "每个 readable property 具有 DIRECT 决策并开放对应模式写回时计一次。",
    propertyResults: "与 readablePropertyCount 一对一；补充元素级缺口另列 supplementalGaps，不重复进入属性分母。",
    familyCounts: "每个非 DIRECT 属性决策只归入一个 Capability Family；gapCount 之和等于非 DIRECT propertyResults 之和。",
    retryableConflict: "事务暂态，不进入能力支持单元的分母。",
    inspectorIntegrity: "按 SelectionTarget、属性所有者、Preview 目标与 DIRECT 实例作用域逐字段计数；任一错误计数非零即门禁失败。",
  },
  fixture: {
    projectPath: normalizePath(relative(workspaceRoot, dirname(fixturePath))),
    projectCommit: null,
    coverage: buildPropertyCoverageReport({
      mode: "fixture",
      elements: fixtureModel.elements,
      fileCount: 1,
    }),
  },
  nextly: {
    projectPath: normalizePath(relative(workspaceRoot, nextlyRoot)),
    projectCommit: await projectCommit(nextlyRoot),
    componentCallCount: nextly.componentCallCount,
    coverage: nextly.coverage,
  },
  tailadmin: {
    projectPath: normalizePath(relative(workspaceRoot, tailadminRoot)),
    projectCommit: await projectCommit(tailadminRoot),
    componentCallCount: tailadmin.componentCallCount,
    coverage: tailadmin.coverage,
  },
};

if (
  report.fixture.coverage.properties.textContent.maturity !== "live"
  || report.fixture.coverage.properties.textContent.writableElementCount < 1
  || report.nextly.coverage.properties.textContent.maturity !== "live"
  || report.nextly.coverage.properties.textContent.writableElementCount < 1
  || report.nextly.coverage.fixtureOnlyProperties.includes("textContent")
) {
  throw new Error("M3-A1 textContent coverage regressed in the Fixture or Nextly report.");
}
if (
  report.fixture.coverage.properties.href.maturity !== "live"
  || report.fixture.coverage.properties.href.writableElementCount < 1
  || report.nextly.coverage.properties.href.maturity !== "live"
  || report.nextly.coverage.properties.href.writableElementCount < 1
  || report.nextly.coverage.fixtureOnlyProperties.includes("href")
) {
  throw new Error("M3-A2 href coverage regressed in the Fixture or Nextly report.");
}
if (
  report.fixture.coverage.properties.target.maturity !== "live"
  || report.fixture.coverage.properties.target.writableElementCount < 1
  || report.nextly.coverage.properties.target.maturity !== "live"
  || report.nextly.coverage.properties.target.writableElementCount < 1
  || report.nextly.coverage.fixtureOnlyProperties.includes("target")
) {
  throw new Error("M3-A3 target coverage regressed in the Fixture or Nextly report.");
}
if (
  report.nextly.coverage.totals.ambiguousElementCount !== 0
  || report.tailadmin.coverage.totals.ambiguousElementCount !== 0
) {
  throw new Error("M3-A5.1-P0 must preserve AuthorNodeIdentity v2 and keep distinct authored JSX nodes unambiguous.");
}
for (const [name, project] of Object.entries({ fixture: report.fixture, nextly: report.nextly, tailadmin: report.tailadmin })) {
  const integrity = project.coverage.inspectorIntegrity;
  if (
    integrity?.protocol !== "InspectorIntegrity/v1"
    || !integrity.gatePassed
    || Object.values(integrity.counters || {}).some((count) => count !== 0)
  ) {
    throw new Error(`${name} failed inspector integrity counters: ${JSON.stringify(integrity)}.`);
  }
  for (const property of [
    "fontFamily",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "textAlign",
    "textDecoration",
    "textTransform",
    "whiteSpace",
  ]) {
    const coverage = project.coverage.properties[property];
    if (coverage?.maturity !== "live" || coverage.writableElementCount < 1) {
      throw new Error(`${name} did not expose writable ${property} coverage for M3-A5.1.`);
    }
  }
}
for (const [name, project] of Object.entries({ nextly, tailadmin })) {
  const resultTotal = Object.values(project.coverage.boundary?.elementResults || {})
    .reduce((sum, count) => sum + count, 0);
  const propertyResultTotal = Object.values(project.coverage.boundary?.propertyResults || {})
    .reduce((sum, count) => sum + count, 0);
  const familyGapTotal = Object.values(project.coverage.boundary?.familyCounts || {})
    .reduce((sum, family) => sum + Number(family.gapCount || 0), 0);
  const nonDirectPropertyTotal = Object.entries(project.coverage.boundary?.propertyResults || {})
    .filter(([result]) => result !== "DIRECT")
    .reduce((sum, [, count]) => sum + count, 0);
  if (
    project.coverage.boundary?.protocol !== "DeterministicBoundaryDecision/v1"
    || project.coverage.boundary?.evidenceProtocol !== "BoundaryEvidence/v1"
    || resultTotal !== project.coverage.totals.elementCount
    || propertyResultTotal !== project.coverage.totals.readablePropertyCount
    || familyGapTotal !== nonDirectPropertyTotal
    || Object.keys(project.coverage.boundary?.familyCounts || {}).length !== 10
    || !Array.isArray(project.coverage.boundary?.supportUnits)
  ) {
    throw new Error(`${name} coverage did not expose complete deterministic boundary evidence and family units.`);
  }
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
const readmeUpdated = verificationOnly || process.env.VCC_COVERAGE_SKIP_README === "1"
  ? false
  : await syncReadmeCoverageSummary(report.tailadmin.coverage);
process.stdout.write(`${JSON.stringify({
  ok: true,
  outputPath,
  fixture: report.fixture.coverage.totals,
  nextly: report.nextly.coverage.totals,
  tailadmin: report.tailadmin.coverage.totals,
  textContent: {
    fixture: report.fixture.coverage.properties.textContent,
    nextly: report.nextly.coverage.properties.textContent,
  },
  href: {
    fixture: report.fixture.coverage.properties.href,
    nextly: report.nextly.coverage.properties.href,
  },
  target: {
    fixture: report.fixture.coverage.properties.target,
    nextly: report.nextly.coverage.properties.target,
  },
  nextlyComponentCallCount: report.nextly.componentCallCount,
  tailadminComponentCallCount: report.tailadmin.componentCallCount,
  readmeUpdated,
}, null, 2)}\n`);
