import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, "../../..");
const nextlyRoot = resolve(workspaceRoot, "test-projects/nextly-template");
const tempRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-nextly-href-"));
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
  throw new Error("Timed out waiting for the Nextly HMR page to reflect the href transaction.");
}

function elementSelectionTargetPayload(element) {
  const target = element.selectionTargets?.element || null;
  if (!target) throw new Error("Nextly href target is missing ElementTarget evidence.");
  return {
    version: 1,
    targetId: target.targetId,
    targetKind: target.kind,
    elementFamily: target.family,
    ownerElementId: target.ownerElementId,
    presentationOwnerElementId: target.presentationOwnerElementId,
    sourceRange: target.sourceRange,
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
  if (
    initial.phase !== "M3-A6.1-vanilla-web-runtime-complete"
    || initial.project.framework.id !== "next"
    || initial.project.framework.version !== "14.2.3"
    || initial.project.mapping.status !== "ready"
  ) {
    throw new Error(`Nextly did not start with an M3-A4.1-ready Next.js 14 mapping: ${JSON.stringify(initial.project)}`);
  }

  const initialHtml = await waitForHtml(initial.project.runtime.baseUrl, () => true);
  const target = initial.model.elements.find((element) => {
    const value = element.properties?.href?.scopes?.base?.value;
    return element.tag === "a"
      && element.editableProperties?.includes("href")
      && element.writeTargets?.href?.sourceAdapter === "jsx-static-attribute"
      && typeof value === "string"
      && /^https?:\/\//.test(value)
      && initialHtml.includes(value);
  });
  if (!target) throw new Error("Nextly did not expose a rendered native static href WriteTarget.");

  const originalSource = await readFile(resolve(tempRoot, target.sourcePath), "utf8");
  const originalHref = target.properties.href.scopes.base.value;
  const selectionTarget = elementSelectionTargetPayload(target);
  const marker = "https://example.com/vcc-m3-a2";
  const conflict = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-nextly-href-hash",
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "href",
      value: marker,
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget,
    }),
  }, 409);
  if (conflict.code !== "SOURCE_CONFLICT") {
    throw new Error("Nextly href WriteTarget did not enforce source-hash conflict protection.");
  }

  const written = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "href",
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
    || written.changes[0]?.beforeToken !== originalHref
    || written.changes[0]?.afterToken !== marker
    || writtenElement?.locatorFingerprint !== target.locatorFingerprint
  ) {
    throw new Error("Nextly href Commit, Diff, or stable locator validation failed.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  const undone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(resolve(tempRoot, target.sourcePath), "utf8") !== originalSource || !undone.canRedo) {
    throw new Error("Nextly href Undo did not restore the exact original source.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => !html.includes(marker));

  const redone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(resolve(tempRoot, target.sourcePath), "utf8")).includes(marker) || !redone.canUndo) {
    throw new Error("Nextly href Redo did not replay the source transaction.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(resolve(tempRoot, target.sourcePath), "utf8") !== originalSource) {
    throw new Error("Nextly href cleanup Undo did not restore the temporary regression copy.");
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
      beforeHref: originalHref,
      afterHref: marker,
    },
    checks: [
      "nextly-next14-real-runtime",
      "nextly-native-static-href-write-target",
      "nextly-href-source-hash-conflict",
      "nextly-href-commit-diff-hmr",
      "nextly-href-stable-locator",
      "nextly-href-undo-redo",
    ],
  }, null, 2)}\n`);
} finally {
  if (runtime) await runtime.close();
  await rm(tempRoot, { recursive: true, force: true });
}
