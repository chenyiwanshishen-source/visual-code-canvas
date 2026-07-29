import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, "../../..");
const nextlyRoot = resolve(workspaceRoot, "test-projects/nextly-template");
const tempRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-nextly-text-"));
const excludedNames = new Set([".git", ".next", "node_modules"]);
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

async function waitForHtml(url, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(url);
    const html = await response.text();
    if (response.ok && predicate(html)) return html;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
  }
  throw new Error("Timed out waiting for the Nextly HMR page to reflect the text transaction.");
}

function textSelectionTargetPayload(element, textValue) {
  const target = element.selectionTargets?.texts?.find((candidate) => (
    String(candidate.text || "").replace(/\s+/g, " ").trim()
      === String(textValue || "").replace(/\s+/g, " ").trim()
  )) || element.selectionTargets?.texts?.[0] || element.selectionTargets?.text || null;
  if (!target) throw new Error("Nextly text target is missing SelectionTarget evidence.");
  const text = target.text ?? textValue;
  return {
    version: 1,
    targetId: target.targetId,
    targetKind: target.kind,
    elementFamily: target.family,
    ownerElementId: target.ownerElementId,
    presentationOwnerElementId: target.presentationOwnerElementId,
    sourceRange: target.sourceRange,
    directTextIndex: target.directTextIndex,
    sourceText: target.text ?? null,
    runtimeTextRange: {
      runtimeTextId: `probe:${target.targetId}`,
      directTextIndex: target.directTextIndex,
      textNodeIndex: target.directTextIndex,
      startOffset: 0,
      endOffset: Math.max(1, text.length),
      text,
    },
  };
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
  const discoveredRoutes = initial.pages.map((page) => page.route);
  if (
    initial.phase !== "M3-A6.1-vanilla-web-runtime-complete"
    || initial.project.framework.id !== "next"
    || initial.project.framework.version !== "14.2.3"
    || initial.project.mapping.status !== "ready"
    || JSON.stringify(discoveredRoutes) !== JSON.stringify(["/", "/blog", "/blog/article-demo", "/company", "/features", "/pricing", "/product", "/blog/[slug]"])
    || initial.pages[0]?.route !== "/"
    || initial.pages[0]?.sourcePath !== "src/app/page.tsx"
    || initial.pages.filter((page) => page.route !== "/blog/[slug]").some((page) => page.navigable !== true)
    || initial.pages.find((page) => page.route === "/blog/[slug]")?.navigable !== false
  ) {
    throw new Error(`Nextly did not start with an M3-A4.1-ready Next.js 14 mapping and route tree: ${JSON.stringify(initial.project)}`);
  }

  const initialHtml = await waitForHtml(initial.project.runtime.baseUrl, () => true);
  const target = initial.model.elements.find((element) => {
    const value = element.properties?.textContent?.scopes?.base?.value;
    return element.editableProperties?.includes("textContent")
      && element.writeTargets?.textContent?.sourceAdapter === "jsx-static-text"
      && typeof value === "string"
      && value.length >= 4
      && value.length <= 80
      && /^[\w .,+&'!?-]+$/.test(value)
      && initialHtml.includes(value);
  });
  if (!target) throw new Error("Nextly did not expose a rendered static JSX text WriteTarget.");

  const originalSource = await readFile(resolve(tempRoot, target.sourcePath), "utf8");
  const originalText = target.properties.textContent.scopes.base.value;
  const selectionTarget = textSelectionTargetPayload(target, originalText);
  const marker = "M3-A1 Nextly Live Text";
  const conflict = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-nextly-text-hash",
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "textContent",
      value: marker,
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget,
    }),
  }, 409);
  if (conflict.code !== "SOURCE_CONFLICT") {
    throw new Error("Nextly text WriteTarget did not enforce source-hash conflict protection.");
  }

  const written = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "textContent",
      value: marker,
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget,
    }),
  });
  const writtenElement = written.model.elements.find((element) => element.sourcePath === target.sourcePath && element.id === target.id);
  const writtenSource = await readFile(resolve(tempRoot, target.sourcePath), "utf8");
  if (
    !writtenSource.includes(marker)
    || written.changes[0]?.beforeToken !== originalText
    || written.changes[0]?.afterToken !== marker
    || writtenElement?.locatorFingerprint !== target.locatorFingerprint
  ) {
    throw new Error("Nextly text Commit, Diff, or stable locator validation failed.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  const undone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  const undoneSource = await readFile(resolve(tempRoot, target.sourcePath), "utf8");
  if (undoneSource !== originalSource || !undone.canRedo) {
    throw new Error("Nextly text Undo did not restore the exact original source.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => !html.includes(marker));

  const redone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(resolve(tempRoot, target.sourcePath), "utf8")).includes(marker) || !redone.canUndo) {
    throw new Error("Nextly text Redo did not replay the source transaction.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(resolve(tempRoot, target.sourcePath), "utf8") !== originalSource) {
    throw new Error("Nextly text cleanup Undo did not restore the temporary regression copy.");
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    phase: "M3-A6.1-vanilla-web-runtime-complete",
    project: "nextly-template",
    framework: initial.project.framework,
    target: {
      sourcePath: target.sourcePath,
      sourceId: target.sourceId,
      locatorFingerprint: target.locatorFingerprint,
      beforeText: originalText,
      afterText: marker,
    },
    checks: [
      "nextly-next14-real-runtime",
      "nextly-app-page-discovery",
      "nextly-static-text-write-target",
      "nextly-text-source-hash-conflict",
      "nextly-text-commit-diff-hmr",
      "nextly-text-stable-locator",
      "nextly-text-undo-redo",
    ],
  }, null, 2)}\n`);
} finally {
  if (runtime) await runtime.close();
  await rm(tempRoot, { recursive: true, force: true });
}
