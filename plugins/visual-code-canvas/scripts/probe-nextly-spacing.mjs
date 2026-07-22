import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, "../../..");
const nextlyRoot = resolve(workspaceRoot, "test-projects/nextly-template");
const tempRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-nextly-spacing-"));
const excludedNames = new Set([".git", ".next", "node_modules"]);
const expectedTokens = ["pt-[11px]", "-ml-[7px]", "gap-y-[9px]", "gap-x-[13px]"];
let runtime = null;

async function requestJson(path, options, expectedStatus = 200) {
  const response = await fetch(new URL(path, runtime.url), {
    ...options,
    headers: { "Content-Type": "application/json" },
  });
  const payload = await response.json();
  if (response.status !== expectedStatus) {
    throw new Error(`Expected ${expectedStatus}, received ${response.status}: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function waitForHtml(url, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(url);
    const html = await response.text();
    if (response.ok && predicate(html)) return html;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  throw new Error("Timed out waiting for the Nextly HMR page to reflect the spacing transaction.");
}

function resolvedPropertyValue(state, element, property, width) {
  let value = null;
  for (const breakpoint of state.breakpoints || []) {
    if (breakpoint.minWidth > width) break;
    if (element?.properties?.[property]?.scopes?.[breakpoint.id]?.value != null) {
      value = element.properties[property].scopes[breakpoint.id].value;
    }
  }
  return value;
}

try {
  await cp(nextlyRoot, tempRoot, {
    recursive: true,
    filter(source) {
      if (source === nextlyRoot) return true;
      return !excludedNames.has(basename(source));
    },
  });
  await symlink(resolve(nextlyRoot, "node_modules"), resolve(tempRoot, "node_modules"), "dir");
  runtime = await startVisualCodeCanvasBrowser({ projectDir: tempRoot, port: 0 });
  const initial = await requestJson("/api/state");
  if (
    initial.phase !== "M3-A4.9-selected-instance-geometry"
    || initial.project.framework.id !== "next"
    || initial.project.framework.version !== "14.2.3"
    || initial.project.mapping.status !== "ready"
  ) {
    throw new Error(`Nextly did not start with an M3-A4.1-ready Next.js mapping: ${JSON.stringify(initial.project)}`);
  }

  const initialHtml = await waitForHtml(initial.project.runtime.baseUrl, () => true);
  const target = initial.model.elements.find((element) => (
    element.locatorStatus === "stable"
    && element.sourceId
    && typeof element.className === "string"
    && element.className.length > 0
    && initialHtml.includes(element.className)
    && ["paddingTop", "marginLeft", "rowGap", "columnGap"].every((property) => (
      element.editableProperties?.includes(property)
      && element.writeTargets?.[property]?.sourceAdapter === "tailwind-static-class"
    ))
  ));
  if (!target) {
    const candidates = initial.model.elements
      .filter((element) => element.className && initialHtml.includes(element.className))
      .slice(0, 12)
      .map((element) => ({
        sourcePath: element.sourcePath,
        sourceId: element.sourceId,
        className: element.className,
        editableProperties: element.editableProperties,
      }));
    throw new Error(`Nextly did not expose a rendered flex/grid target for four-side spacing and axis-gap writeback: ${JSON.stringify(candidates)}`);
  }

  const sourcePath = resolve(tempRoot, target.sourcePath);
  const originalSource = await readFile(sourcePath, "utf8");
  const conflict = await requestJson("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-nextly-spacing-hash",
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      description: "M3-A4.1 Nextly spacing conflict",
      updates: [
        { elementId: target.id, property: "paddingTop", value: 11, breakpoint: "base", codeScope: "instance" },
      ],
    }),
  }, 409);
  if (conflict.code !== "SOURCE_CONFLICT") {
    throw new Error("Nextly spacing transaction did not enforce source-hash conflict protection.");
  }

  const written = await requestJson("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      description: "M3-A4.1 Nextly four-side spacing and axis gap",
      updates: [
        { elementId: target.id, property: "paddingTop", value: 11, breakpoint: "base", codeScope: "instance" },
        { elementId: target.id, property: "marginLeft", value: -7, breakpoint: "base", codeScope: "instance" },
        { elementId: target.id, property: "rowGap", value: 9, breakpoint: "base", codeScope: "instance" },
        { elementId: target.id, property: "columnGap", value: 13, breakpoint: "lg", codeScope: "instance" },
      ],
    }),
  });
  const writtenSource = await readFile(sourcePath, "utf8");
  const responsiveColumnToken = "lg:gap-x-[13px]";
  if (
    written.changes.length !== 4
    || !expectedTokens.slice(0, 3).every((token) => writtenSource.includes(token))
    || !writtenSource.includes(responsiveColumnToken)
    || written.model.elements.find((element) => element.id === target.id)?.locatorFingerprint !== target.locatorFingerprint
  ) {
    throw new Error("Nextly spacing Commit, Diff, responsive write, or stable locator validation failed.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    expectedTokens.slice(0, 3).every((token) => html.includes(token))
    && html.includes(responsiveColumnToken)
  ));

  const undone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource || !undone.canRedo) {
    throw new Error("Nextly spacing Undo did not restore the exact original source.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => !html.includes("pt-[11px]"));

  const redone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(sourcePath, "utf8")).includes(responsiveColumnToken) || !redone.canUndo) {
    throw new Error("Nextly spacing Redo did not replay the complete source transaction.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(responsiveColumnToken));

  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("Nextly spacing cleanup Undo did not restore the temporary regression copy.");
  }

  const typographyState = await requestJson("/api/state");
  const typographyHtml = await waitForHtml(typographyState.project.runtime.baseUrl, () => true);
  const typographyTarget = typographyState.model.elements.find((element) => (
    element.locatorStatus === "stable"
    && element.sourceId
    && typeof element.className === "string"
    && element.className.length > 0
    && typographyHtml.includes(element.className)
    && ["fontWeight", "lineHeight", "letterSpacing"].every((property) => (
      element.editableProperties?.includes(property)
      && element.writeTargets?.[property]?.sourceAdapter === "tailwind-static-class"
    ))
  ));
  if (!typographyTarget) {
    throw new Error("Nextly did not expose a rendered text target for the typography writeback slice.");
  }
  const typographySourcePath = resolve(tempRoot, typographyTarget.sourcePath);
  const originalTypographySource = await readFile(typographySourcePath, "utf8");
  const typography = await requestJson("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: typographyTarget.sourceHash,
      mappingRevision: typographyTarget.mappingRevision,
      locatorFingerprint: typographyTarget.locatorFingerprint,
      description: "M3-A5.1 Nextly typography",
      updates: [
        { elementId: typographyTarget.id, property: "fontWeight", value: "700", breakpoint: "base", codeScope: "instance" },
        { elementId: typographyTarget.id, property: "lineHeight", value: 27.5, breakpoint: "base", codeScope: "instance" },
        { elementId: typographyTarget.id, property: "letterSpacing", value: -0.4, breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  const typographySource = await readFile(typographySourcePath, "utf8");
  const typographyTokens = ["font-bold", "leading-[27.5px]", "-tracking-[0.4px]"];
  if (
    typography.changes.length !== 3
    || !typographyTokens.every((token) => typographySource.includes(token))
    || typography.model.elements.find((element) => element.id === typographyTarget.id)?.locatorFingerprint !== typographyTarget.locatorFingerprint
  ) {
    throw new Error("Nextly typography Commit, Diff, or stable locator validation failed.");
  }
  await waitForHtml(typographyState.project.runtime.baseUrl, (html) => (
    typographyTokens.every((token) => html.includes(token))
  ));
  const typographyUndone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(typographySourcePath, "utf8") !== originalTypographySource || !typographyUndone.canRedo) {
    throw new Error("Nextly typography Undo did not restore the exact original source.");
  }
  await waitForHtml(typographyState.project.runtime.baseUrl, (html) => !html.includes("leading-[27.5px]"));

  const rangeState = await requestJson("/api/state");
  const rangeHtml = await waitForHtml(rangeState.project.runtime.baseUrl, () => true);
  const rangeTarget = rangeState.model.elements.find((element) => (
    element.locatorStatus === "stable"
    && element.editableProperties?.includes("fontSize")
    && element.writeTargets?.fontSize?.sourceAdapter === "tailwind-static-class"
    && !element.writeTargets?.fontSize?.repeat
    && element.className
    && rangeHtml.includes(element.className)
    && resolvedPropertyValue(rangeState, element, "fontSize", 1536) != null
  ));
  const restoreValue = resolvedPropertyValue(rangeState, rangeTarget, "fontSize", 1536);
  if (!rangeTarget || restoreValue == null || !rangeState.breakpoints.some((breakpoint) => breakpoint.id === "2xl")) {
    throw new Error("Nextly did not expose the 2xl boundary and a restorable font-size value.");
  }
  const rangeSourcePath = resolve(tempRoot, rangeTarget.sourcePath);
  const originalRangeSource = await readFile(rangeSourcePath, "utf8");
  const rangeValue = Number(restoreValue) === 21 ? 22 : 21;
  const rangeWrite = await requestJson("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: rangeTarget.sourceHash,
      mappingRevision: rangeTarget.mappingRevision,
      locatorFingerprint: rangeTarget.locatorFingerprint,
      description: "M3-A5.1 Nextly current viewport xl..<2xl",
      updates: [
        { elementId: rangeTarget.id, property: "fontSize", value: rangeValue, breakpoint: "xl", codeScope: "instance" },
        { elementId: rangeTarget.id, property: "fontSize", value: restoreValue, breakpoint: "2xl", codeScope: "instance" },
      ],
    }),
  });
  const rangeTokens = rangeWrite.changes.map((change) => change.afterToken);
  const rangeSource = await readFile(rangeSourcePath, "utf8");
  if (
    rangeWrite.changes.length !== 2
    || rangeWrite.lastTransaction?.changes?.length !== 2
    || !rangeTokens[0]?.startsWith("xl:")
    || !rangeTokens[1]?.startsWith("2xl:")
    || !rangeTokens.every((token) => rangeSource.includes(token))
  ) {
    throw new Error("Nextly current-viewport range did not write xl and 2xl restoration tokens atomically.");
  }
  await waitForHtml(rangeState.project.runtime.baseUrl, (html) => rangeTokens.every((token) => html.includes(token)));
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(rangeSourcePath, "utf8") !== originalRangeSource) {
    throw new Error("Nextly current-viewport range Undo did not restore the exact original source.");
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    phase: "M3-A4.9-selected-instance-geometry",
    project: "nextly-template",
    framework: initial.project.framework,
    target: {
      sourcePath: target.sourcePath,
      sourceId: target.sourceId,
      locatorFingerprint: target.locatorFingerprint,
    },
    checks: [
      "nextly-four-side-spacing-write-target",
      "nextly-negative-margin-writeback",
      "nextly-axis-gap-base-responsive-writeback",
      "nextly-spacing-source-hash-conflict",
      "nextly-spacing-atomic-commit-diff-hmr",
      "nextly-spacing-stable-locator",
      "nextly-spacing-undo-redo",
      "nextly-typography-computed-property-target",
      "nextly-font-weight-line-height-letter-spacing-commit-diff-hmr",
      "nextly-typography-stable-locator-undo",
      "nextly-current-viewport-xl-2xl-atomic-writeback",
      "nextly-current-viewport-range-undo",
    ],
  }, null, 2)}\n`);
} finally {
  if (runtime) await runtime.close();
  await rm(tempRoot, { recursive: true, force: true });
}
