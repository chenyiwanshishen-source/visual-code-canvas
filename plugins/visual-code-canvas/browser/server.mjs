import { watch } from "node:fs";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { access, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  BREAKPOINTS,
  hashSource,
  parseSourceModel,
  publicStyleDefinitions,
  renderPreviewDocument,
  updateStyleSource,
} from "./lib/source-model.mjs";
import {
  BUILD_ID,
  GIT_SHA,
  PLUGIN_VERSION,
} from "./lib/build-identity.mjs";

import {
  publicLiveRuntime,
  removeLiveSourceFile,
  startTechnologySelection,
  stopLiveProject,
  syncLiveSourceFile,
} from "./lib/project-runtime.mjs";
import { publicTechnologyAdapter } from "./lib/technology-adapters.mjs";
import {
  buildPropertyCoverageReport,
  createBoundaryDecision,
  createDirectBoundaryDecision,
  createEditContext,
  createReadOnlyReason,
  publicPropertyProtocol,
  readOnlyReasonForErrorCode,
} from "./lib/property-protocol.mjs";
import { targetKindForProperty } from "./public/selection-targets.js";

const CURRENT_LIVE_PHASE = "M3-A6.1-vanilla-web-runtime-complete";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(here, "public");
const iroVendorPath = resolve(here, "../node_modules/@jaames/iro/dist/iro.min.js");
const execFileAsync = promisify(execFile);

export const FIXTURE_RELATIVE_PATH = "fixtures/m0/Card.tsx";

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const LIVE_SOURCE_EXTENSIONS = new Set([".jsx", ".tsx"]);

function normalizeRelativePath(value) {
  return value.split(sep).join("/");
}

function errorWithStatus(message, statusCode = 400, code = "INVALID_REQUEST", details = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  Object.assign(error, details);
  return error;
}

function boundaryError(decision, overrides = {}) {
  const result = decision?.result || "UNSUPPORTED";
  const statusCode = overrides.statusCode || (result === "RETRYABLE_CONFLICT" ? 409 : 422);
  const code = overrides.code || (result === "MODE_REQUIRED"
    ? "BOUNDARY_MODE_REQUIRED"
    : result === "SAFETY_BLOCKED"
      ? "BOUNDARY_SAFETY_BLOCKED"
      : result === "RETRYABLE_CONFLICT"
        ? "SOURCE_CONFLICT"
        : "BOUNDARY_UNSUPPORTED");
  return errorWithStatus(
    decision?.summary || "当前属性没有完整的确定性写回证据。",
    statusCode,
    code,
    {
      boundaryDecision: decision || null,
      ...(overrides.details || {}),
    },
  );
}

function retryBoundaryError(reasonCode, message, code = "SOURCE_CONFLICT") {
  return boundaryError(createBoundaryDecision({
    reason: createReadOnlyReason(reasonCode, message),
  }), { statusCode: 409, code });
}

function normalizedSelectionText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

export function selectionTargetMismatchReasons(mappedElement, update) {
  const supplied = update?.selectionTarget;
  const expectedKind = targetKindForProperty(update.property);
  if (!supplied) return ["missing-selection-target"];
  const candidates = expectedKind === "text"
    ? mappedElement?.selectionTargets?.texts || []
    : [mappedElement?.selectionTargets?.element].filter(Boolean);
  const expected = candidates.find((target) => target.targetId === supplied.targetId) || null;
  const reasons = [];
  if (supplied.version !== 1) reasons.push("version");
  if (supplied.targetKind !== expectedKind) reasons.push("target-kind");
  if (!expected) reasons.push("target-id");
  if (supplied.ownerElementId !== mappedElement.id) reasons.push("owner-element");
  if (expected && supplied.ownerElementId !== expected.ownerElementId) reasons.push("published-owner");
  if (expected && supplied.presentationOwnerElementId !== expected.presentationOwnerElementId) {
    reasons.push("presentation-owner");
  }
  if (expected && supplied.elementFamily !== expected.family) reasons.push("element-family");
  if (
    expected
    && (
      (expected.sourceRange?.start ?? null) !== (supplied.sourceRange?.start ?? null)
      || (expected.sourceRange?.end ?? null) !== (supplied.sourceRange?.end ?? null)
    )
  ) {
    reasons.push("source-range");
  }
  if (expectedKind !== "text" || !expected) return reasons;
  if (expected.directTextIndex !== supplied.directTextIndex) reasons.push("direct-text-index");
  if (
    expected.text != null
    && normalizedSelectionText(supplied.sourceText) !== normalizedSelectionText(expected.text)
  ) {
    reasons.push("source-text");
  }
  const runtimeRange = supplied.runtimeTextRange;
  if (runtimeRange == null) return [...reasons, "runtime-range-missing"];
  if (runtimeRange.directTextIndex !== expected.directTextIndex) {
    reasons.push("runtime-direct-text-index");
  }
  if (!Number.isInteger(runtimeRange.textNodeIndex)) reasons.push("runtime-text-node-index");
  if (
    !Number.isInteger(runtimeRange.startOffset)
    || !Number.isInteger(runtimeRange.endOffset)
    || runtimeRange.startOffset < 0
    || runtimeRange.endOffset <= runtimeRange.startOffset
  ) {
    reasons.push("runtime-offsets");
  }
  if (typeof runtimeRange.runtimeTextId !== "string" || runtimeRange.runtimeTextId.length === 0) {
    reasons.push("runtime-text-id");
  }
  if (
    expected.text != null
    && normalizedSelectionText(runtimeRange.text) !== normalizedSelectionText(expected.text)
  ) {
    reasons.push("runtime-text");
  }
  return reasons;
}

export function verifySelectionTargetForUpdate(mappedElement, update) {
  const mismatchReasons = selectionTargetMismatchReasons(mappedElement, update);
  if (mismatchReasons.length > 0) {
    const missing = mismatchReasons.includes("missing-selection-target");
    throw boundaryError(createBoundaryDecision({
      reason: createReadOnlyReason(
        "AMBIGUOUS_SOURCE",
        missing
          ? `当前 ${update.property || "属性"} 缺少 SelectionTarget 证明，已停止写入。`
          : `当前 ${update.property || "属性"} 与 SelectionTarget 身份或 owner 不一致，已停止写入。`,
      ),
    }), {
      details: { selectionTargetMismatchReasons: mismatchReasons },
    });
  }
  const expectedKind = targetKindForProperty(update.property);
  const candidates = expectedKind === "text"
    ? mappedElement?.selectionTargets?.texts || []
    : [mappedElement?.selectionTargets?.element].filter(Boolean);
  const expected = candidates.find((target) => target.targetId === update.selectionTarget.targetId) || null;
  return expected;
}

function verifiedBoundaryDecision(mappedElement, update) {
  verifySelectionTargetForUpdate(mappedElement, update);
  const published = mappedElement?.propertyBoundaryDecisions?.[update.property]
    || createBoundaryDecision({
      reason: createReadOnlyReason(
        "UNSUPPORTED_ADAPTER",
        `当前元素的 ${update.property || "未知属性"} 没有已验证的确定性写入适配器。`,
      ),
    });
  if (published.result !== "DIRECT") throw boundaryError(published);
  const target = mappedElement.writeTargets?.[update.property];
  if (
    !target
    || target.property !== update.property
    || target.elementId !== mappedElement.id
    || target.sourceId !== mappedElement.sourceId
    || target.sourcePath !== mappedElement.sourcePath
    || target.sourceHash !== mappedElement.sourceHash
    || target.mappingRevision !== mappedElement.mappingRevision
    || target.locatorFingerprint !== mappedElement.locatorFingerprint
  ) {
    const decision = createBoundaryDecision({
      reason: createReadOnlyReason("STALE_MAPPING", "属性写入目标与当前源码映射不一致，请重新选择元素。"),
    });
    throw boundaryError(decision);
  }
  let instanceIdentity = null;
  const selectedRuntimeInstance = Array.isArray(update.runtimeInstancePath)
    ? update.runtimeInstancePath.findLast((entry) => entry.elementId === mappedElement.id)
    : null;
  if (
    !target.repeat
    && target.sourceAdapter === "tailwind-static-class"
    && Number.isInteger(selectedRuntimeInstance?.instanceCount)
    && selectedRuntimeInstance.instanceCount > 1
  ) {
    throw boundaryError(createBoundaryDecision({
      reason: createReadOnlyReason(
        "AMBIGUOUS_SOURCE",
        "当前作者节点对应多个运行实例，但没有已验证的当前实例覆盖目标，已停止共享模板写入。",
      ),
    }));
  }
  if (target.repeat) {
    const repeatInstance = Array.isArray(update.runtimeInstancePath)
      ? update.runtimeInstancePath.findLast((entry) => (
          entry.elementId === target.repeat.repeatRootElementId
        ))
      : null;
    if (
      !repeatInstance
      || !Number.isInteger(repeatInstance.instanceIndex)
      || repeatInstance.instanceIndex < 0
      || repeatInstance.instanceCount !== target.repeat.candidateCount
      || (target.repeat.stableKeyRequired && !repeatInstance.stableKey)
    ) {
      throw boundaryError(createBoundaryDecision({
        reason: createReadOnlyReason(
          "AMBIGUOUS_SOURCE",
          "当前重复列表实例路径不完整或数量不一致，已停止写入。",
        ),
      }));
    }
    const repeatBinding = update.property === "textContent"
      ? mappedElement.textDataBinding
      : mappedElement.repeatStyleBinding;
    const staticCandidate = repeatBinding?.candidates?.find((candidate) => (
      candidate.candidateIndex === repeatInstance.instanceIndex
    ));
    const verifyRuntimeValue = update.property === "textContent"
      || repeatBinding?.validatesRuntimeValue === true;
    if (
      !staticCandidate
      || (target.repeat.stableKeyRequired && staticCandidate.stableKey !== repeatInstance.stableKey)
      || (verifyRuntimeValue && (
        !normalizedRuntimeValue(update.runtimeValue)
        || normalizedRuntimeValue(update.runtimeValue) !== normalizedRuntimeValue(staticCandidate.value)
      ))
    ) {
      throw boundaryError(createBoundaryDecision({
        reason: createReadOnlyReason(
          "AMBIGUOUS_SOURCE",
          "当前重复列表的运行时值与静态候选项不一致，已停止写入。",
        ),
      }));
    }
    instanceIdentity = {
      repeatRootElementId: target.repeat.repeatRootElementId,
      instanceIndex: repeatInstance.instanceIndex,
      instanceCount: repeatInstance.instanceCount,
      stableKey: repeatInstance.stableKey,
    };
  }
  const breakpoint = update.breakpoint || "base";
  return createDirectBoundaryDecision({
    property: update.property,
    definitionId: target.definitionId,
    elementId: target.elementId,
    sourceId: target.sourceId,
    sourcePath: target.sourcePath,
    sourceKind: target.sourceAdapter,
    sourceAdapter: target.sourceAdapter,
    sourceHash: target.sourceHash,
    locatorFingerprint: target.locatorFingerprint,
    mappingRevision: target.mappingRevision,
    instanceIdentity,
    context: createEditContext({
      breakpoint,
      variants: breakpoint === "base" ? [] : [breakpoint],
      scope: "instance",
      supportedForWrite: true,
    }),
  });
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function normalizeLaunchSelection(input) {
  const value = typeof input === "string" ? { projectDir: input } : (input || {});
  const requestedPath = resolve(value.selectedPath || value.projectDir || "");
  let selectionKind = value.selectionKind || null;
  if (!selectionKind) {
    const requestedStats = await stat(requestedPath);
    selectionKind = requestedStats.isFile() ? "source-file" : "project-directory";
  }
  if (!["project-directory", "source-file"].includes(selectionKind)) {
    throw errorWithStatus(
      `Unsupported selectionKind: ${selectionKind}`,
      400,
      "UNSUPPORTED_SELECTION_KIND",
    );
  }
  // A standalone HTML document is mounted at "/". Keeping its exact parent as
  // the static root preserves normal "./asset.css" URL semantics and prevents
  // callers from silently widening the readable tree to an arbitrary ancestor.
  const projectRoot = selectionKind === "source-file"
    ? dirname(requestedPath)
    : resolve(value.projectRoot || value.projectDir || requestedPath);
  return {
    projectRoot,
    selectedPath: selectionKind === "source-file" ? requestedPath : projectRoot,
    selectionKind,
  };
}

async function writeAtomically(filePath, source, { expectedHash = null } = {}) {
  const temporaryPath = `${filePath}.vcc-${process.pid}-${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, source, "utf8");
    if (expectedHash) {
      const currentSource = await readFile(filePath, "utf8");
      if (hashSource(currentSource) !== expectedHash) {
        throw errorWithStatus(
          "源码已在事务提交前发生变化，服务器未覆盖外部内容。",
          409,
          "SOURCE_CONFLICT",
        );
      }
    }
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => {});
  }
}

function enqueueMutation(context, operation) {
  const queued = context.mutationQueue.then(
    () => operation(),
    () => operation(),
  );
  context.mutationQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

function queueExternalLiveReconciliation(context, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized) return;
  if (context.serverOwnedWritePaths.has(normalized)) {
    context.deferredServerOwnedWritePaths.add(normalized);
    return;
  }
  const expectedRuntime = context.projectRuntime;
  const expectedProjectDir = context.projectDir;
  enqueueMutation(context, async () => {
    if (
      context.mode !== "live"
      || context.projectRuntime !== expectedRuntime
      || context.projectDir !== expectedProjectDir
    ) {
      return;
    }
    await reconcileExternalLiveChange(context, normalized);
  }).catch((error) => {
    broadcast(context, {
      type: "source-error",
      sourcePath: normalized,
      mappingInvalidated: true,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

function transactionFiles(transaction, fixturePath = null) {
  if (Array.isArray(transaction?.files) && transaction.files.length > 0) return transaction.files;
  if (!transaction) return [];
  return [{
    filePath: transaction.filePath || fixturePath,
    sourcePath: transaction.sourcePath || null,
    beforeSource: transaction.beforeSource,
    afterSource: transaction.afterSource,
    beforeHash: transaction.beforeHash,
    afterHash: transaction.afterHash,
  }];
}

function aggregateTransactionHash(files, hashKey) {
  if (files.length === 1) return files[0][hashKey];
  return hashSource(files
    .map((file) => `${file.sourcePath || file.filePath}:${file[hashKey]}`)
    .sort()
    .join("\n"));
}

function beginServerOwnedLiveWrite(context, sourcePaths) {
  if (context.mode !== "live") return () => {};
  const paths = [...new Set(
    sourcePaths
      .map((sourcePath) => normalizeRelativePath(sourcePath))
      .filter(Boolean),
  )];
  for (const sourcePath of paths) {
    context.serverOwnedWritePaths.set(
      sourcePath,
      (context.serverOwnedWritePaths.get(sourcePath) || 0) + 1,
    );
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const deferredPaths = [];
    for (const sourcePath of paths) {
      const count = context.serverOwnedWritePaths.get(sourcePath) || 0;
      if (count <= 1) {
        context.serverOwnedWritePaths.delete(sourcePath);
        if (context.deferredServerOwnedWritePaths.delete(sourcePath)) {
          deferredPaths.push(sourcePath);
        }
      } else {
        context.serverOwnedWritePaths.set(sourcePath, count - 1);
      }
    }
    for (const sourcePath of deferredPaths) {
      queueExternalLiveReconciliation(context, sourcePath);
    }
  };
}

async function currentTransactionHash(transaction, fixturePath = null) {
  const files = transactionFiles(transaction, fixturePath);
  const current = [];
  for (const file of files) {
    const source = await readFile(file.filePath, "utf8");
    current.push({ ...file, currentHash: hashSource(source), currentSource: source });
  }
  return {
    files: current,
    hash: aggregateTransactionHash(current.map((file) => ({ ...file, aggregateHash: file.currentHash })), "aggregateHash"),
    source: current.map((file) => `// ${file.sourcePath || basename(file.filePath)}\n${file.currentSource}`).join("\n\n"),
  };
}

async function writeTransactionSnapshot(context, files, targetSourceKey, rollbackSourceKey) {
  const releaseServerOwnedWrite = beginServerOwnedLiveWrite(
    context,
    files.map((file) => file.sourcePath),
  );
  try {
    const written = [];
    try {
      for (const file of files) {
        await writeAtomically(file.filePath, file[targetSourceKey], {
          expectedHash: hashSource(file[rollbackSourceKey]),
        });
        written.push(file);
      }
    } catch (error) {
      for (const file of [...written].reverse()) {
        await writeAtomically(file.filePath, file[rollbackSourceKey], {
          expectedHash: hashSource(file[targetSourceKey]),
        }).catch(() => {});
      }
      throw error;
    }
    if (context.mode !== "live") return;
    try {
      for (const file of files) await syncLiveSourceFile(context.projectRuntime, file.sourcePath);
    } catch (error) {
      for (const file of [...files].reverse()) {
        await writeAtomically(file.filePath, file[rollbackSourceKey], {
          expectedHash: hashSource(file[targetSourceKey]),
        }).catch(() => {});
      }
      for (const file of files) {
        await syncLiveSourceFile(context.projectRuntime, file.sourcePath).catch(() => {});
      }
      throw error;
    }
    const verified = [];
    for (const file of files) {
      const currentSource = await readFile(file.filePath, "utf8");
      verified.push({
        ...file,
        currentHash: hashSource(currentSource),
        expectedHash: hashSource(file[targetSourceKey]),
      });
    }
    const conflicted = verified.filter((file) => file.currentHash !== file.expectedHash);
    if (conflicted.length > 0) {
      for (const file of verified.filter((candidate) => candidate.currentHash === candidate.expectedHash)) {
        const latestSource = await readFile(file.filePath, "utf8");
        if (hashSource(latestSource) === file.expectedHash) {
          await writeAtomically(file.filePath, file[rollbackSourceKey], {
            expectedHash: file.expectedHash,
          });
        }
      }
      for (const file of files) {
        await syncLiveSourceFile(context.projectRuntime, file.sourcePath).catch((error) => {
          broadcast(context, {
            type: "source-error",
            sourcePath: file.sourcePath,
            mappingInvalidated: true,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
      context.undoStack.length = 0;
      context.redoStack.length = 0;
      context.revision += 1;
      context.lastChangeOrigin = "external";
      broadcast(context, {
        type: "source-changed",
        origin: "external",
        sourcePaths: conflicted.map((file) => file.sourcePath),
        revision: context.revision,
        mappingRevision: context.projectRuntime.sourceWorkspace?.mappingRevision,
        mappingInvalidated: true,
        conflictDuringServerWrite: true,
      });
      throw errorWithStatus(
        "服务器写入期间检测到外部保存，事务已停止且未覆盖外部内容。",
        409,
        "SOURCE_CONFLICT",
        { sourcePaths: conflicted.map((file) => file.sourcePath) },
      );
    }
  } finally {
    releaseServerOwnedWrite();
  }
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw errorWithStatus("Request body is too large.", 413, "BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw errorWithStatus("Request body must be valid JSON.");
  }
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function sendHtml(response, html) {
  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
  });
  response.end(html);
}

async function sendFile(response, filePath) {
  const content = await readFile(filePath);
  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": MIME_TYPES[extname(filePath)] || "application/octet-stream",
  });
  response.end(content);
}

async function sendStatic(response, fileName) {
  await sendFile(response, resolve(publicDir, fileName));
}

function transactionSummary(transaction) {
  if (!transaction) return null;
  return {
    id: transaction.id,
    timestamp: transaction.timestamp,
    description: transaction.description,
    origin: transaction.origin,
    changes: transaction.changes,
    beforeHash: transaction.beforeHash,
    afterHash: transaction.afterHash,
    files: transactionFiles(transaction).map((file) => ({
      sourcePath: file.sourcePath,
      beforeHash: file.beforeHash,
      afterHash: file.afterHash,
    })),
  };
}

async function stateFor(context, { origin = context.lastChangeOrigin } = {}) {
  if (context.mode === "live") {
    const discoveredPages = await context.projectRuntime.adapter.discoverPages(
      context.projectRuntime.selection,
    );
    context.pages = discoveredPages.length
      ? discoveredPages
      : [{ id: "live-root", title: "Home", route: "/", routeKind: "runtime", navigable: true }];
    const workspace = context.projectRuntime.sourceWorkspace;
    const runtime = publicLiveRuntime(context.projectRuntime);
    const runtimeSelection = context.projectRuntime.selection;
    const projectIdentityPath = runtimeSelection.selectionKind === "source-file"
      ? runtimeSelection.selectedPath
      : context.projectDir;
    const adapterMetadata = publicTechnologyAdapter(context.projectRuntime.adapter);
    const latestUndo = context.undoStack.at(-1);
    const latestRedo = context.redoStack.at(-1);
    const referenceTransaction = latestUndo || latestRedo || null;
    const undoCurrent = latestUndo ? await currentTransactionHash(latestUndo) : null;
    const redoCurrent = latestRedo ? await currentTransactionHash(latestRedo) : null;
    let source = "";
    let sourceHash = null;
    if (referenceTransaction) {
      const current = await currentTransactionHash(referenceTransaction);
      source = current.source;
      sourceHash = current.hash;
    }
    return {
      ok: true,
      phase: (
        context.projectRuntime.adapter.id === "vanilla-web"
        || runtime.mapping.status === "ready"
      )
        ? CURRENT_LIVE_PHASE
        : "M1-B-live-preview",
      surface: "browser",
      ...adapterMetadata,
      project: {
        id: "current-project",
        name: basename(projectIdentityPath) || "当前项目",
        path: projectIdentityPath,
        selectedPath: runtimeSelection.selectedPath,
        selectionKind: runtimeSelection.selectionKind,
        mode: "live",
        ...adapterMetadata,
        framework: context.projectRuntime.framework,
        runtime,
        mapping: runtime.mapping,
      },
      pages: context.pages,
      fixturePath: null,
      fixtureRelativePath: null,
      revision: context.revision,
      sourceHash,
      changeOrigin: origin,
      canUndo: Boolean(latestUndo && latestUndo.afterHash === undoCurrent?.hash),
      canRedo: Boolean(latestRedo && latestRedo.beforeHash === redoCurrent?.hash),
      undoDepth: context.undoStack.length,
      redoDepth: context.redoStack.length,
      lastTransaction: transactionSummary(context.undoStack.at(-1)),
      breakpoints: BREAKPOINTS,
      styleDefinitions: publicStyleDefinitions(),
      propertyProtocol: publicPropertyProtocol(),
      coverage: workspace?.model?.coverage || buildPropertyCoverageReport({ mode: "live", elements: [], fileCount: 0 }),
      model: workspace?.model || { roots: [], elements: [] },
      source,
    };
  }
  const source = await readFile(context.fixturePath, "utf8");
  const sourceHash = hashSource(source);
  if (sourceHash !== context.lastHash) {
    context.revision += 1;
    context.lastHash = sourceHash;
    context.lastChangeOrigin = "external";
    origin = "external";
  }
  const model = parseSourceModel(source, { relativePath: context.fixtureRelativePath });
  const adapterMetadata = publicTechnologyAdapter(null);
  const coverage = buildPropertyCoverageReport({ mode: "fixture", elements: model.elements, fileCount: 1 });
  model.coverage = coverage;
  const latestUndo = context.undoStack.at(-1);
  const latestRedo = context.redoStack.at(-1);
  return {
    ok: true,
    phase: "M1-interaction",
    surface: "browser",
    ...adapterMetadata,
    project: {
      id: "current-project",
      name: basename(context.projectDir) || "当前项目",
      path: context.projectDir,
      selectedPath: context.projectDir,
      selectionKind: "project-directory",
      mode: "fixture",
      ...adapterMetadata,
      framework: null,
      runtime: null,
    },
    pages: [
      {
        id: "card-fixture",
        title: "Card Fixture",
        route: "/fixtures/m0/Card",
        sourcePath: context.fixtureRelativePath,
      },
    ],
    fixturePath: context.fixturePath,
    fixtureRelativePath: context.fixtureRelativePath,
    revision: context.revision,
    sourceHash,
    changeOrigin: origin,
    canUndo: Boolean(latestUndo && latestUndo.afterHash === sourceHash),
    canRedo: Boolean(latestRedo && latestRedo.beforeHash === sourceHash),
    undoDepth: context.undoStack.length,
    redoDepth: context.redoStack.length,
    lastTransaction: transactionSummary(context.undoStack.at(-1)),
    breakpoints: BREAKPOINTS,
    styleDefinitions: publicStyleDefinitions(),
    propertyProtocol: publicPropertyProtocol(),
    coverage,
    model,
    source,
  };
}

function broadcast(context, payload) {
  const serialized = `data: ${JSON.stringify(payload)}\n\n`;
  for (const client of context.eventClients) client.write(serialized);
}

async function reconcileExternalChange(context) {
  if (context.mode !== "fixture") return;
  try {
    const source = await readFile(context.fixturePath, "utf8");
    const sourceHash = hashSource(source);
    if (sourceHash === context.lastHash) return;
    context.revision += 1;
    context.lastHash = sourceHash;
    context.lastChangeOrigin = "external";
    broadcast(context, {
      type: "source-changed",
      origin: "external",
      sourceHash,
      revision: context.revision,
    });
  } catch (error) {
    broadcast(context, {
      type: "source-error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function watchFixture(context) {
  let timer = null;
  const watchedDirectory = dirname(context.fixturePath);
  const watchedName = context.fixturePath.slice(watchedDirectory.length + 1);
  const watcher = watch(watchedDirectory, { persistent: false }, (_eventType, fileName) => {
    if (fileName && String(fileName) !== watchedName) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      enqueueMutation(context, () => reconcileExternalChange(context)).catch((error) => {
        broadcast(context, {
          type: "source-error",
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, 60);
  });
  return {
    close() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}

async function reconcileExternalLiveChange(context, relativePath) {
  if (context.mode !== "live" || !context.projectRuntime?.sourceWorkspace) return;
  const normalized = normalizeRelativePath(relativePath);
  if (context.serverOwnedWritePaths.has(normalized)) {
    context.deferredServerOwnedWritePaths.add(normalized);
    return;
  }
  const currentEntry = context.projectRuntime.sourceWorkspace.files.get(normalized);
  try {
    const sourcePath = resolve(context.projectDir, normalized);
    const exists = await pathExists(sourcePath);
    if (!exists) {
      if (!currentEntry) return;
      await removeLiveSourceFile(context.projectRuntime, normalized);
      context.revision += 1;
      context.lastChangeOrigin = "external";
      context.undoStack.length = 0;
      context.redoStack.length = 0;
      broadcast(context, {
        type: "source-changed",
        origin: "external",
        sourcePath: normalized,
        sourceRemoved: true,
        revision: context.revision,
        mappingRevision: context.projectRuntime.sourceWorkspace.mappingRevision,
        mappingInvalidated: true,
      });
      return;
    }
    const source = await readFile(sourcePath, "utf8");
    const sourceHash = hashSource(source);
    if (sourceHash === currentEntry?.sourceHash) return;
    const entry = await syncLiveSourceFile(context.projectRuntime, normalized);
    context.revision += 1;
    context.lastChangeOrigin = "external";
    if (!currentEntry) context.undoStack.length = 0;
    context.redoStack.length = 0;
    broadcast(context, {
      type: "source-changed",
      origin: "external",
      sourcePath: normalized,
      sourceAdded: !currentEntry,
      sourceHash: entry.sourceHash,
      revision: context.revision,
      mappingRevision: context.projectRuntime.sourceWorkspace.mappingRevision,
      mappingInvalidated: true,
    });
  } catch (error) {
    broadcast(context, {
      type: "source-error",
      sourcePath: normalized,
      mappingInvalidated: true,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function watchLiveProject(context) {
  const workspace = context.projectRuntime?.sourceWorkspace;
  if (!workspace && context.projectRuntime?.adapter?.id === "vanilla-web") {
    const timers = new Map();
    const ignoredSegments = new Set([".git", "node_modules"]);
    const schedule = (relativePath) => {
      const normalized = normalizeRelativePath(relativePath);
      if (
        !normalized
        || normalized.split("/").some((segment) => (
          segment.startsWith(".") || ignoredSegments.has(segment)
        ))
      ) {
        return;
      }
      clearTimeout(timers.get(normalized));
      timers.set(normalized, setTimeout(async () => {
        timers.delete(normalized);
        if (context.mode !== "live" || context.projectRuntime?.adapter?.id !== "vanilla-web") {
          return;
        }
        try {
          if (extname(normalized).toLowerCase() === ".html") {
            const nextPages = await context.projectRuntime.adapter.discoverPages(
              context.projectRuntime.selection,
            );
            if (JSON.stringify(nextPages) !== JSON.stringify(context.pages)) {
              context.pages = nextPages;
              context.revision += 1;
              broadcast(context, {
                type: "pages-changed",
                origin: "external",
                revision: context.revision,
              });
            }
          }
          context.revision += 1;
          context.lastChangeOrigin = "external";
          broadcast(context, {
            type: "runtime-reload-required",
            origin: "external",
            sourcePath: normalized,
            revision: context.revision,
            mappingInvalidated: false,
          });
        } catch (error) {
          broadcast(context, {
            type: "source-error",
            sourcePath: normalized,
            mappingInvalidated: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }, 80));
    };
    let watcher;
    try {
      watcher = watch(
        context.projectRuntime.selection.projectRoot,
        { persistent: false, recursive: true },
        (_eventType, fileName) => {
          if (fileName) schedule(String(fileName));
        },
      );
    } catch {
      watcher = watch(
        context.projectRuntime.selection.projectRoot,
        { persistent: false },
        (_eventType, fileName) => {
          if (fileName) schedule(String(fileName));
        },
      );
    }
    watcher.on("error", (error) => broadcast(context, {
      type: "source-error",
      mappingInvalidated: false,
      error: error instanceof Error ? error.message : String(error),
    }));
    return {
      close() {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        watcher.close();
      },
    };
  }
  if (!workspace) return null;
  const watchers = [];
  const timers = new Map();
  const ignoredSegments = new Set([".git", ".next", ".vite", "dist", "node_modules"]);
  const refreshPages = async () => {
    const adapter = context.projectRuntime?.adapter;
    if (context.mode !== "live" || !adapter) return;
    const pages = await adapter.discoverPages(context.projectRuntime.selection);
    const nextPages = pages.length
      ? pages
      : [{ id: "live-root", title: "Home", route: "/", routeKind: "runtime", navigable: true }];
    if (JSON.stringify(nextPages) === JSON.stringify(context.pages)) return;
    context.pages = nextPages;
    context.revision += 1;
    broadcast(context, { type: "pages-changed", origin: "external", revision: context.revision });
  };
  const schedule = (relativePath) => {
    const normalized = normalizeRelativePath(relativePath);
    if (normalized.split("/").some((segment) => ignoredSegments.has(segment))) return;
    if (
      context.projectRuntime?.adapter?.pageFileAffectsDiscovery(normalized)
      && !LIVE_SOURCE_EXTENSIONS.has(extname(normalized))
    ) {
      const timerKey = `pages:${normalized}`;
      clearTimeout(timers.get(timerKey));
      timers.set(timerKey, setTimeout(() => {
        timers.delete(timerKey);
        refreshPages().catch((error) => broadcast(context, {
          type: "source-error",
          error: error instanceof Error ? error.message : String(error),
        }));
      }, 80));
      return;
    }
    if (!LIVE_SOURCE_EXTENSIONS.has(extname(normalized))) return;
    clearTimeout(timers.get(normalized));
    timers.set(normalized, setTimeout(() => {
      timers.delete(normalized);
      queueExternalLiveReconciliation(context, normalized);
    }, 80));
  };
  const registerWatcher = (directory, options, toRelativePath) => {
    const watcher = watch(directory, options, (_eventType, fileName) => {
      if (!fileName) return;
      schedule(toRelativePath(String(fileName)));
    });
    watcher.on("error", (error) => {
      broadcast(context, {
        type: "source-error",
        mappingInvalidated: true,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    watchers.push(watcher);
  };
  try {
    registerWatcher(
      context.projectDir,
      { persistent: false, recursive: true },
      (fileName) => normalizeRelativePath(fileName),
    );
  } catch {
    const directories = new Set([...workspace.files.keys()].map((relativePath) => (
      dirname(resolve(context.projectDir, relativePath))
    )));
    for (const directory of directories) {
      registerWatcher(
        directory,
        { persistent: false },
        (fileName) => normalizeRelativePath(relative(context.projectDir, resolve(directory, fileName))),
      );
    }
  }
  return {
    close() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const watcher of watchers) watcher.close();
    },
  };
}

async function switchFixtureProject(context, projectDir) {
  const resolvedProjectDir = resolve(projectDir);
  const fixturePath = resolve(resolvedProjectDir, FIXTURE_RELATIVE_PATH);
  try {
    await access(fixturePath);
  } catch {
    throw errorWithStatus(
      `目录中既没有 package.json，也没有受控 Fixture：${FIXTURE_RELATIVE_PATH}`,
      400,
      "UNSUPPORTED_PROJECT",
    );
  }
  const source = await readFile(fixturePath, "utf8");
  parseSourceModel(source, { relativePath: FIXTURE_RELATIVE_PATH });
  context.fileWatcher?.close();
  await stopLiveProject(context.projectRuntime);
  context.mode = "fixture";
  context.projectRuntime = null;
  context.projectDir = resolvedProjectDir;
  context.fixturePath = fixturePath;
  context.fixtureRelativePath = relative(resolvedProjectDir, fixturePath);
  context.undoStack.length = 0;
  context.redoStack.length = 0;
  context.serverOwnedWritePaths.clear();
  context.deferredServerOwnedWritePaths.clear();
  context.revision += 1;
  context.lastHash = hashSource(source);
  context.lastChangeOrigin = "project";
  context.fileWatcher = watchFixture(context);
  const state = await stateFor(context, { origin: "project" });
  broadcast(context, {
    type: "project-changed",
    origin: "project",
    projectDir: resolvedProjectDir,
    sourceHash: state.sourceHash,
    revision: state.revision,
  });
  return state;
}

async function switchLiveProject(context, selection) {
  const resolvedProjectDir = selection.projectRoot;
  if (
    context.mode === "live"
    && context.projectDir === resolvedProjectDir
    && context.projectRuntime?.status === "ready"
    && context.projectRuntime?.selection?.selectedPath === selection.selectedPath
    && context.projectRuntime?.selection?.selectionKind === selection.selectionKind
  ) {
    const state = await stateFor(context);
    broadcast(context, {
      type: "project-changed",
      origin: "project",
      projectDir: resolvedProjectDir,
      projectMode: "live",
      revision: state.revision,
      unchanged: true,
    });
    return state;
  }
  const nextRuntime = await startTechnologySelection(selection);
  context.fileWatcher?.close();
  context.fileWatcher = null;
  await stopLiveProject(context.projectRuntime);
  context.mode = "live";
  context.projectRuntime = nextRuntime;
  context.projectDir = nextRuntime.projectDir;
  context.fixturePath = null;
  context.fixtureRelativePath = null;
  context.pages = await nextRuntime.adapter.discoverPages(nextRuntime.selection);
  if (!context.pages.length) context.pages = [{ id: "live-root", title: "Home", route: "/", routeKind: "runtime", navigable: true }];
  context.undoStack.length = 0;
  context.redoStack.length = 0;
  context.serverOwnedWritePaths.clear();
  context.deferredServerOwnedWritePaths.clear();
  context.revision += 1;
  context.lastHash = null;
  context.lastChangeOrigin = "project";
  context.fileWatcher = watchLiveProject(context);
  const state = await stateFor(context, { origin: "project" });
  broadcast(context, {
    type: "project-changed",
    origin: "project",
    projectDir: resolvedProjectDir,
    projectMode: "live",
    revision: state.revision,
  });
  return state;
}

async function switchProject(context, input) {
  const selection = await normalizeLaunchSelection(input);
  const resolvedProjectDir = selection.projectRoot;
  broadcast(context, {
    type: "project-changing",
    projectDir: resolvedProjectDir,
  });
  try {
    const hasPackageJson = await pathExists(resolve(resolvedProjectDir, "package.json"));
    const hasFixture = selection.selectionKind === "project-directory"
      && await pathExists(resolve(resolvedProjectDir, FIXTURE_RELATIVE_PATH));
    return !hasPackageJson && hasFixture
      ? await switchFixtureProject(context, resolvedProjectDir)
      : await switchLiveProject(context, selection);
  } catch (error) {
    broadcast(context, {
      type: "project-change-error",
      projectDir: resolvedProjectDir,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function pickProjectDirectory() {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("osascript", [
        "-e",
        'POSIX path of (choose folder with prompt "选择要挂载到 Visual Code Canvas 的前端项目")',
      ]);
      return stdout.trim().replace(/\/$/, "");
    } catch (error) {
      throw errorWithStatus(
        error?.code === 1 ? "已取消选择本地项目。" : "无法打开 macOS 文件夹选择器。",
        400,
        error?.code === 1 ? "PICKER_CANCELLED" : "PICKER_UNAVAILABLE",
      );
    }
  }
  throw errorWithStatus(
    "当前系统尚未接入原生文件夹选择器，请粘贴项目绝对路径。",
    501,
    "PICKER_UNAVAILABLE",
  );
}

async function pickHtmlFile() {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("osascript", [
        "-e",
        'POSIX path of (choose file with prompt "选择要预览的 HTML 文件" of type {"public.html"})',
      ]);
      const selectedPath = stdout.trim();
      if (!selectedPath || extname(selectedPath).toLowerCase() !== ".html") {
        throw errorWithStatus(
          "选择结果不是 .html 文件，已停止挂载。",
          400,
          "PICKER_INVALID_HTML",
        );
      }
      return selectedPath;
    } catch (error) {
      if (error?.code === "PICKER_INVALID_HTML") throw error;
      throw errorWithStatus(
        error?.code === 1 ? "已取消选择 HTML 文件。" : "无法打开 macOS HTML 文件选择器。",
        400,
        error?.code === 1 ? "PICKER_CANCELLED" : "PICKER_UNAVAILABLE",
      );
    }
  }
  throw errorWithStatus(
    "当前系统尚未接入原生 HTML 文件选择器，请传入文件绝对路径。",
    501,
    "PICKER_UNAVAILABLE",
  );
}

async function applyFixtureChanges(context, body) {
  const updates = Array.isArray(body.updates) ? body.updates : [body];
  if (updates.length === 0 || updates.length > 12) {
    throw errorWithStatus("A source transaction must include 1 to 12 style updates.");
  }
  const beforeSource = await readFile(context.fixturePath, "utf8");
  const beforeHash = hashSource(beforeSource);
  if (body.expectedHash && body.expectedHash !== beforeHash) {
    throw retryBoundaryError(
      "SOURCE_HASH_CONFLICT",
      "源码已在外部发生变化。画布已停止旧事务，请基于最新代码重新修改。",
      "SOURCE_CONFLICT",
    );
  }
  const sourceModel = parseSourceModel(beforeSource, {
    relativePath: context.fixtureRelativePath,
  });

  let nextSource = beforeSource;
  const changes = [];
  for (const update of updates) {
    const mappedElement = sourceModel.elements.find((element) => element.id === update.elementId);
    if (!mappedElement) {
      throw boundaryError(createBoundaryDecision({
        reason: createReadOnlyReason("STALE_MAPPING", "当前元素标识已经过期，请重新选择元素。"),
      }));
    }
    const boundaryDecision = verifiedBoundaryDecision(mappedElement, update);
    let change;
    try {
      change = updateStyleSource(nextSource, {
        ...update,
        relativePath: context.fixtureRelativePath,
      });
    } catch (error) {
      if (error?.code === "BOUNDARY_UNSUPPORTED") {
        throw errorWithStatus(error.message, 422, "BOUNDARY_UNSUPPORTED");
      }
      throw error;
    }
    nextSource = change.source;
    changes.push({
      elementId: change.elementId,
      targetId: update.selectionTarget?.targetId || change.elementId,
      targetKind: update.selectionTarget?.targetKind || "element",
      property: change.property,
      breakpoint: change.breakpoint,
      value: change.value,
      beforeToken: change.beforeToken,
      afterToken: change.afterToken,
      changed: change.changed,
      boundaryDecision,
    });
  }

  if (nextSource === beforeSource) {
    return { state: await stateFor(context), changes };
  }

  const afterHash = hashSource(nextSource);
  await writeAtomically(context.fixturePath, nextSource, { expectedHash: beforeHash });
  context.lastHash = afterHash;
  context.lastChangeOrigin = "canvas";
  context.revision += 1;
  const transaction = {
    id: `tx-${Date.now()}-${context.transactionCounter += 1}`,
    timestamp: new Date().toISOString(),
    description: body.description || changes.map((change) => `${change.elementId}.${change.property}`).join(", "),
    origin: "canvas",
    changes,
    beforeHash,
    afterHash,
    beforeSource,
    afterSource: nextSource,
    filePath: context.fixturePath,
    sourcePath: context.fixtureRelativePath,
  };
  context.undoStack.push(transaction);
  if (context.undoStack.length > 50) context.undoStack.shift();
  context.redoStack.length = 0;
  broadcast(context, {
    type: "source-changed",
    origin: "canvas",
    sourceHash: afterHash,
    revision: context.revision,
    transaction: transactionSummary(transaction),
  });
  return { state: await stateFor(context), changes };
}

function normalizedRuntimeValue(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function callsiteMatchesRuntimeValue(usage, runtimeValue) {
  const expected = normalizedRuntimeValue(runtimeValue);
  if (!expected) return false;
  return [...(usage.childValues || []), ...(usage.propValues || []).map((entry) => entry.origin)]
    .some((origin) => normalizedRuntimeValue(origin?.valuePreview) === expected);
}

function componentCallsiteTarget(workspace, mappedElement, update) {
  const metadata = mappedElement.instanceCallsiteOverride;
  if (!metadata || mappedElement.writeTargets?.[update.property]?.sourceAdapter !== "component-callsite-class") {
    return null;
  }
  const definitionPaths = workspace.componentDefinitionIndex?.get(metadata.componentName) || new Set();
  if (definitionPaths.size !== 1 || !definitionPaths.has(mappedElement.sourcePath)) {
    throw errorWithStatus("当前组件定义不唯一，已停止实例修改。", 422, "BOUNDARY_UNSUPPORTED");
  }
  const usages = (workspace.componentIndex?.get(metadata.componentName) || [])
    .filter((usage) => workspace.files.has(usage.sourcePath));
  const runtimeValue = normalizedRuntimeValue(update.runtimeValue);
  const matches = runtimeValue
    ? usages.filter((usage) => callsiteMatchesRuntimeValue(usage, runtimeValue))
    : usages.length === 1 ? usages : [];
  if (matches.length !== 1) {
    throw errorWithStatus(
      matches.length > 1
        ? "当前可见实例对应多个组件调用位置，已停止自动写入。"
        : "当前可见实例无法对应到唯一组件调用位置，已停止自动写入。",
      422,
      "BOUNDARY_UNSUPPORTED",
    );
  }
  return { metadata, usage: matches[0] };
}

function projectFilePath(context, sourcePath) {
  const filePath = resolve(context.projectDir, sourcePath);
  if (relative(context.projectDir, filePath).startsWith("..")) {
    throw errorWithStatus("映射目标超出当前项目目录，已拒绝写入。", 403, "LIVE_MAPPING_OUTSIDE_PROJECT");
  }
  return filePath;
}

async function applyComponentCallsiteChanges(context, body, mappedUpdates) {
  const adapter = context.projectRuntime.adapter;
  const workspace = context.projectRuntime.sourceWorkspace;
  const targets = mappedUpdates.map(({ update, mappedElement, boundaryDecision }) => ({
    update,
    mappedElement,
    boundaryDecision,
    target: componentCallsiteTarget(workspace, mappedElement, update),
  }));
  if (!targets.some((entry) => entry.target)) return null;
  if (targets.some((entry) => !entry.target)) {
    throw errorWithStatus("一个事务不能混合组件调用位置覆盖与其他源码写入。", 422, "LIVE_TRANSACTION_SCOPE");
  }
  const elementIds = new Set(targets.map((entry) => entry.mappedElement.id));
  const callsiteIds = new Set(targets.map((entry) => entry.target.usage.sourceId));
  if (elementIds.size !== 1 || callsiteIds.size !== 1) {
    throw errorWithStatus("一个组件实例事务只能修改同一运行时调用位置。", 422, "LIVE_TRANSACTION_SCOPE");
  }

  const mappedElement = targets[0].mappedElement;
  const { metadata, usage } = targets[0].target;
  const definitionSourcePath = mappedElement.sourcePath;
  const callsiteSourcePath = usage.sourcePath;
  const definitionFilePath = projectFilePath(context, definitionSourcePath);
  const callsiteFilePath = projectFilePath(context, callsiteSourcePath);
  const definitionBeforeSource = await readFile(definitionFilePath, "utf8");
  const callsiteBeforeSource = callsiteFilePath === definitionFilePath
    ? definitionBeforeSource
    : await readFile(callsiteFilePath, "utf8");
  const definitionBeforeHash = hashSource(definitionBeforeSource);
  const callsiteBeforeHash = hashSource(callsiteBeforeSource);
  const expectedDefinitionHash = body.expectedHash || targets[0].update.expectedHash;
  if (
    !expectedDefinitionHash
    || expectedDefinitionHash !== mappedElement.sourceHash
    || expectedDefinitionHash !== definitionBeforeHash
    || usage.sourceHash !== callsiteBeforeHash
  ) {
    throw retryBoundaryError(
      "SOURCE_HASH_CONFLICT",
      "组件定义或调用文件已经变化。画布已停止旧事务，请重新选择元素。",
      "SOURCE_CONFLICT",
    );
  }

  const patchPlan = adapter.createSourcePatchPlan({
    kind: "component-callsite",
    projectRoot: context.projectDir,
    selectedPath: callsiteSourcePath,
    selectionKind: "source-file",
    sourcePaths: [definitionSourcePath, callsiteSourcePath],
    updates: targets.map(({ update }) => update),
  });
  let componentChange;
  try {
    componentChange = adapter.patchComponentCallsiteSources({
      definitionSource: definitionBeforeSource,
      callsiteSource: callsiteBeforeSource,
      componentName: metadata.componentName,
      definitionRootSourceStart: mappedElement.sourceStart,
      callsiteSourceStart: usage.sourceStart,
      definitionSourcePath,
      callsiteSourcePath,
      callsiteSourceId: usage.sourceId,
      elementId: mappedElement.id,
      updates: patchPlan.updates.map((update) => ({
        property: update.property,
        value: update.value,
        breakpoint: update.breakpoint || "base",
      })),
    });
  } catch (error) {
    if (error?.code === "BOUNDARY_UNSUPPORTED") {
      throw errorWithStatus(error.message, 422, "BOUNDARY_UNSUPPORTED");
    }
    throw error;
  }
  const definitionAfterSource = componentChange.definitionSource;
  const callsiteAfterSource = componentChange.callsiteSource;
  const changes = componentChange.changes.map((change, index) => ({
    ...change,
    targetId: targets[index].update.selectionTarget?.targetId || change.elementId,
    targetKind: targets[index].update.selectionTarget?.targetKind || "element",
    sourcePath: callsiteSourcePath,
    locatorFingerprint: mappedElement.locatorFingerprint,
    propertyOwner: mappedElement.propertyOwners?.[change.property] || null,
    repeatTarget: null,
    boundaryDecision: targets[index].boundaryDecision,
  }));

  const candidates = definitionFilePath === callsiteFilePath
    ? [{
        filePath: definitionFilePath,
        sourcePath: definitionSourcePath,
        beforeSource: definitionBeforeSource,
        afterSource: definitionAfterSource,
      }]
    : [
        {
          filePath: definitionFilePath,
          sourcePath: definitionSourcePath,
          beforeSource: definitionBeforeSource,
          afterSource: definitionAfterSource,
        },
        {
          filePath: callsiteFilePath,
          sourcePath: callsiteSourcePath,
          beforeSource: callsiteBeforeSource,
          afterSource: callsiteAfterSource,
        },
      ];
  const files = candidates
    .filter((file) => file.beforeSource !== file.afterSource)
    .map((file) => ({
      ...file,
      beforeHash: hashSource(file.beforeSource),
      afterHash: hashSource(file.afterSource),
    }));
  if (files.length === 0) return { state: await stateFor(context), changes };

  const beforeHash = aggregateTransactionHash(files, "beforeHash");
  const afterHash = aggregateTransactionHash(files, "afterHash");
  await writeTransactionSnapshot(context, files, "afterSource", "beforeSource");
  context.lastChangeOrigin = "canvas";
  context.revision += 1;
  const transaction = {
    id: `tx-${Date.now()}-${context.transactionCounter += 1}`,
    timestamp: new Date().toISOString(),
    description: body.description || changes.map((change) => `${change.elementId}.${change.property}`).join(", "),
    origin: "canvas",
    changes,
    files,
    beforeHash,
    afterHash,
    beforeSource: files.map((file) => file.beforeSource).join("\n\n"),
    afterSource: files.map((file) => file.afterSource).join("\n\n"),
    filePath: files.length === 1 ? files[0].filePath : null,
    sourcePath: callsiteSourcePath,
  };
  context.undoStack.push(transaction);
  if (context.undoStack.length > 50) context.undoStack.shift();
  context.redoStack.length = 0;
  broadcast(context, {
    type: "source-changed",
    origin: "canvas",
    sourceHash: afterHash,
    revision: context.revision,
    transaction: transactionSummary(transaction),
  });
  return { state: await stateFor(context), changes };
}

async function applyLiveChanges(context, body) {
  const workspace = context.projectRuntime?.sourceWorkspace;
  const adapter = context.projectRuntime?.adapter;
  if (!workspace) {
    throw errorWithStatus(
      context.projectRuntime?.mappingError?.message
        || "真实项目预览已连接，但当前项目尚未建立可靠的 DOM → 源码映射。",
      409,
      "LIVE_PREVIEW_READ_ONLY",
    );
  }
  const updates = Array.isArray(body.updates) ? body.updates : [body];
  if (updates.length === 0 || updates.length > 12) {
    throw errorWithStatus("真实源码事务必须包含 1 到 12 个同文件属性修改。", 422, "LIVE_TRANSACTION_SCOPE");
  }
  const mappedUpdates = updates.map((update) => {
    const mappedElement = workspace.elementIndex.get(update.elementId);
    if (!mappedElement) {
      throw retryBoundaryError(
        "STALE_MAPPING",
        "当前 DOM 标识已经过期，请等待 HMR 后重新选择元素。",
        "LIVE_MAPPING_STALE",
      );
    }
    const expectedMappingRevision = Number(body.mappingRevision ?? update.mappingRevision);
    const expectedLocatorFingerprint = body.locatorFingerprint || update.locatorFingerprint;
    if (
      !Number.isInteger(expectedMappingRevision)
      || expectedMappingRevision !== workspace.mappingRevision
      || expectedMappingRevision !== mappedElement.mappingRevision
      || !expectedLocatorFingerprint
      || expectedLocatorFingerprint !== mappedElement.locatorFingerprint
    ) {
      throw retryBoundaryError(
        "STALE_MAPPING",
        "源码定位版本已经变化。为避免写错元素，画布已清除旧选择，请重新点击目标。",
        "LIVE_MAPPING_STALE",
      );
    }
    const boundaryDecision = verifiedBoundaryDecision(mappedElement, update);
    return { update, mappedElement, boundaryDecision };
  });
  const componentCallsiteResult = await applyComponentCallsiteChanges(context, body, mappedUpdates);
  if (componentCallsiteResult) return componentCallsiteResult;
  const sourcePaths = new Set(mappedUpdates.map(({ mappedElement }) => mappedElement.sourcePath));
  if (sourcePaths.size !== 1) {
    throw errorWithStatus("当前暂不允许一个事务跨多个源码文件。", 422, "LIVE_TRANSACTION_SCOPE");
  }
  const sourcePath = mappedUpdates[0].mappedElement.sourcePath;
  const filePath = resolve(context.projectDir, sourcePath);
  const relativePath = relative(context.projectDir, filePath);
  if (relativePath.startsWith("..")) {
    throw errorWithStatus("映射目标超出当前项目目录，已拒绝写入。", 403, "LIVE_MAPPING_OUTSIDE_PROJECT");
  }
  const beforeSource = await readFile(filePath, "utf8");
  const beforeHash = hashSource(beforeSource);
  const hashesAreCurrent = mappedUpdates.every(({ update, mappedElement }) => {
    const expectedHash = body.expectedHash || update.expectedHash;
    return expectedHash && expectedHash === mappedElement.sourceHash && expectedHash === beforeHash;
  });
  if (!hashesAreCurrent) {
    throw retryBoundaryError(
      "SOURCE_HASH_CONFLICT",
      "源码映射或文件内容已经变化。画布已停止旧事务，请重新选择元素。",
      "SOURCE_CONFLICT",
    );
  }

  const patchPlan = adapter.createSourcePatchPlan({
    kind: "single-source",
    projectRoot: context.projectDir,
    selectedPath: sourcePath,
    selectionKind: "source-file",
    sourcePaths: [sourcePath],
    updates: mappedUpdates.map(({ update }) => update),
  });
  let afterSource = beforeSource;
  const changes = [];
  for (const [index, { mappedElement, boundaryDecision }] of mappedUpdates.entries()) {
    const update = patchPlan.updates[index];
    try {
      const change = adapter.patchSource(afterSource, {
        ...update,
        relativePath: mappedElement.sourcePath,
      });
      afterSource = change.source;
      changes.push({
        elementId: change.elementId,
        targetId: update.selectionTarget?.targetId || change.elementId,
        targetKind: update.selectionTarget?.targetKind || "element",
        property: change.property,
        breakpoint: change.breakpoint,
        value: change.value,
        beforeToken: change.beforeToken,
        afterToken: change.afterToken,
        changed: change.changed,
        sourcePath: mappedElement.sourcePath,
        locatorFingerprint: mappedElement.locatorFingerprint,
        propertyOwner: mappedElement.propertyOwners?.[change.property] || null,
        repeatTarget: change.repeatTarget || null,
        instanceOverride: change.instanceOverride || null,
        boundaryDecision,
      });
    } catch (error) {
      if (error?.code === "BOUNDARY_UNSUPPORTED") {
        throw errorWithStatus(error.message, 422, "BOUNDARY_UNSUPPORTED");
      }
      throw error;
    }
  }
  if (afterSource === beforeSource) {
    return { state: await stateFor(context), changes };
  }

  const afterHash = hashSource(afterSource);
  await writeTransactionSnapshot(context, [{
    filePath,
    sourcePath,
    beforeSource,
    afterSource,
    beforeHash,
    afterHash,
  }], "afterSource", "beforeSource");
  context.lastChangeOrigin = "canvas";
  context.revision += 1;
  const transaction = {
    id: `tx-${Date.now()}-${context.transactionCounter += 1}`,
    timestamp: new Date().toISOString(),
    description: body.description || changes.map((change) => `${change.elementId}.${change.property}`).join(", "),
    origin: "canvas",
    changes,
    beforeHash,
    afterHash,
    beforeSource,
    afterSource,
    filePath,
    sourcePath,
  };
  context.undoStack.push(transaction);
  if (context.undoStack.length > 50) context.undoStack.shift();
  context.redoStack.length = 0;
  broadcast(context, {
    type: "source-changed",
    origin: "canvas",
    sourceHash: afterHash,
    revision: context.revision,
    transaction: transactionSummary(transaction),
  });
  return { state: await stateFor(context), changes };
}

async function applyChanges(context, body) {
  return context.mode === "live"
    ? applyLiveChanges(context, body)
    : applyFixtureChanges(context, body);
}

async function undo(context) {
  const transaction = context.undoStack.at(-1);
  if (!transaction) throw errorWithStatus("没有可撤销的画布修改。", 409, "NOTHING_TO_UNDO");
  const files = transactionFiles(transaction, context.fixturePath);
  const current = await currentTransactionHash(transaction, context.fixturePath);
  if (files.length === 0 || current.hash !== transaction.afterHash) {
    throw errorWithStatus(
      "源码已被外部修改，不能用旧快照覆盖。请先查看最新 Diff。",
      409,
      "SOURCE_CONFLICT",
    );
  }
  await writeTransactionSnapshot(context, [...files].reverse(), "beforeSource", "afterSource");
  if (context.mode !== "live") context.lastHash = transaction.beforeHash;
  context.undoStack.pop();
  context.redoStack.push(transaction);
  context.lastChangeOrigin = "undo";
  context.revision += 1;
  broadcast(context, {
    type: "source-changed",
    origin: "undo",
    sourceHash: transaction.beforeHash,
    revision: context.revision,
  });
  return stateFor(context, { origin: "undo" });
}

async function redo(context) {
  const transaction = context.redoStack.at(-1);
  if (!transaction) throw errorWithStatus("没有可重做的画布修改。", 409, "NOTHING_TO_REDO");
  const files = transactionFiles(transaction, context.fixturePath);
  const current = await currentTransactionHash(transaction, context.fixturePath);
  if (files.length === 0 || current.hash !== transaction.beforeHash) {
    throw errorWithStatus(
      "源码已被外部修改，不能重放旧事务。",
      409,
      "SOURCE_CONFLICT",
    );
  }
  await writeTransactionSnapshot(context, files, "afterSource", "beforeSource");
  if (context.mode !== "live") context.lastHash = transaction.afterHash;
  context.redoStack.pop();
  context.undoStack.push(transaction);
  context.lastChangeOrigin = "redo";
  context.revision += 1;
  broadcast(context, {
    type: "source-changed",
    origin: "redo",
    sourceHash: transaction.afterHash,
    revision: context.revision,
  });
  return stateFor(context, { origin: "redo" });
}

async function prepareHandoff(context, body) {
  const state = await stateFor(context);
  const element = state.model.elements.find((candidate) => candidate.id === body.elementId) || null;
  const frame = body.frame || null;
  const handoff = {
    version: 1,
    type: "visual-code-canvas-codex-handoff",
    createdAt: new Date().toISOString(),
    request: String(body.annotation || "请分析当前选中元素并提出安全的源码修改方案。"),
    projectDir: context.projectDir,
    page: body.page || state.pages[0],
    frame,
    selection: element
      ? {
          id: element.id,
          sourceId: element.sourceId,
          tag: element.tag,
          parentId: element.parentId,
          layout: element.layout,
          className: element.className,
          properties: element.properties,
        }
      : null,
    sourceHash: element?.sourceHash || state.sourceHash,
    sourcePath: element?.sourcePath || context.fixtureRelativePath,
    instruction:
      "Read the latest source before editing. Preserve external changes, show a diff, and use deterministic edits when possible.",
  };
  return {
    ok: true,
    handoff,
    prompt: [
      "请处理 Visual Code Canvas 标注：",
      handoff.request,
      `项目：${handoff.projectDir}`,
      `页面：${handoff.page?.route || "unknown"}`,
      `Frame：${frame ? `${frame.width}×${frame.height}` : "unknown"}`,
      `元素：${element ? `${element.id} (${element.sourceId})` : "未选择"}`,
      `源码 Hash：${handoff.sourceHash}`,
      "请先读取最新源码，给出并验证安全 Diff。",
    ].join("\n"),
  };
}

function createRequestHandler(context) {
  return async (request, response) => {
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/api/health") {
        const adapterMetadata = publicTechnologyAdapter(context.projectRuntime?.adapter);
        sendJson(response, 200, {
          ok: true,
          phase: CURRENT_LIVE_PHASE,
          surface: "browser",
          buildId: BUILD_ID,
          pluginVersion: PLUGIN_VERSION,
          gitSha: GIT_SHA,
          projectDir: context.projectDir,
          fixturePath: context.fixturePath,
          projectMode: context.mode,
          ...adapterMetadata,
          runtime: publicLiveRuntime(context.projectRuntime),
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/state") {
        sendJson(response, 200, await stateFor(context));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/coverage") {
        const state = await stateFor(context);
        sendJson(response, 200, { ok: true, coverage: state.coverage });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/events") {
        response.writeHead(200, {
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Content-Type": "text/event-stream; charset=utf-8",
        });
        response.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
        context.eventClients.add(response);
        request.on("close", () => context.eventClients.delete(response));
        return;
      }

      if (request.method === "GET" && url.pathname === "/preview") {
        if (context.mode !== "fixture") {
          throw errorWithStatus("真实项目通过自己的 dev server 直接预览。", 409, "LIVE_PREVIEW_DIRECT");
        }
        const width = Math.max(280, Math.min(1920, Number(url.searchParams.get("width") || 960)));
        const frameId = url.searchParams.get("frameId") || "frame";
        const source = await readFile(context.fixturePath, "utf8");
        sendHtml(response, renderPreviewDocument(source, {
          relativePath: context.fixtureRelativePath,
          frameId,
          width,
          title: "Card Fixture",
        }));
        return;
      }

      if (request.method === "POST" && (url.pathname === "/api/style" || url.pathname === "/api/styles")) {
        const body = await readJsonBody(request);
        const result = await enqueueMutation(context, () => applyChanges(context, body));
        sendJson(response, 200, { ...result.state, changes: result.changes });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/project") {
        const body = await readJsonBody(request);
        if (typeof body.projectDir !== "string" || !body.projectDir.trim()) {
          throw errorWithStatus("projectDir is required.");
        }
        sendJson(response, 200, await enqueueMutation(context, () => switchProject(context, {
          projectDir: body.projectDir.trim(),
          projectRoot: typeof body.projectRoot === "string" ? body.projectRoot.trim() : undefined,
          selectedPath: typeof body.selectedPath === "string" ? body.selectedPath.trim() : undefined,
          selectionKind: typeof body.selectionKind === "string" ? body.selectionKind : undefined,
        })));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/project/pick") {
        sendJson(response, 200, await enqueueMutation(context, async () => {
          const projectDir = await pickProjectDirectory();
          return switchProject(context, projectDir);
        }));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/project/pick-html") {
        sendJson(response, 200, await enqueueMutation(context, async () => {
          const selectedPath = await pickHtmlFile();
          return switchProject(context, selectedPath);
        }));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/undo") {
        sendJson(response, 200, await enqueueMutation(context, () => undo(context)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/redo") {
        sendJson(response, 200, await enqueueMutation(context, () => redo(context)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/handoff") {
        sendJson(response, 200, await prepareHandoff(context, await readJsonBody(request)));
        return;
      }

      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        await sendStatic(response, "index.html");
        return;
      }
      if (request.method === "GET" && url.pathname === "/app.js") {
        await sendStatic(response, "app.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/color-utils.js") {
        await sendStatic(response, "color-utils.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/selection-targets.js") {
        await sendStatic(response, "selection-targets.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/design-layer-projection.js") {
        await sendStatic(response, "design-layer-projection.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/text-style-utilities.js") {
        await sendStatic(response, "text-style-utilities.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/url-utils.js") {
        await sendStatic(response, "url-utils.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/visual-freeze-lifecycle.js") {
        await sendStatic(response, "visual-freeze-lifecycle.js");
        return;
      }
      if (request.method === "GET" && url.pathname === "/styles.css") {
        await sendStatic(response, "styles.css");
        return;
      }
      if (request.method === "GET" && url.pathname === "/vendor/iro.min.js") {
        await sendFile(response, iroVendorPath);
        return;
      }
      if (request.method === "GET" && url.pathname === "/favicon.ico") {
        response.writeHead(204);
        response.end();
        return;
      }

      sendJson(response, 404, { ok: false, error: "Not found", code: "NOT_FOUND" });
    } catch (error) {
      const readOnlyReason = readOnlyReasonForErrorCode(error?.code);
      sendJson(response, error?.statusCode || 400, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        code: error?.code || "INVALID_REQUEST",
        readOnlyReason,
        boundaryDecision: error?.boundaryDecision || null,
        selectionTargetMismatchReasons: error?.selectionTargetMismatchReasons || [],
      });
    }
  };
}

export async function startVisualCodeCanvasBrowser({
  projectDir,
  projectRoot,
  selectedPath,
  selectionKind,
  host = "127.0.0.1",
  port = 0,
}) {
  const selection = await normalizeLaunchSelection({
    projectDir,
    projectRoot,
    selectedPath,
    selectionKind,
  });
  const resolvedProjectDir = selection.projectRoot;
  const hasPackageJson = await pathExists(resolve(resolvedProjectDir, "package.json"));
  const hasFixture = selection.selectionKind === "project-directory"
    && await pathExists(resolve(resolvedProjectDir, FIXTURE_RELATIVE_PATH));
  let mode = "fixture";
  let fixturePath = null;
  let fixtureRelativePath = null;
  let projectRuntime = null;
  let initialHash = null;
  let pages = [];
  if (hasPackageJson || !hasFixture) {
    mode = "live";
    projectRuntime = await startTechnologySelection(selection);
    pages = await projectRuntime.adapter.discoverPages(projectRuntime.selection);
    if (!pages.length) pages = [{ id: "live-root", title: "Home", route: "/" }];
  } else {
    fixturePath = resolve(resolvedProjectDir, FIXTURE_RELATIVE_PATH);
    await access(fixturePath);
    const initialSource = await readFile(fixturePath, "utf8");
    parseSourceModel(initialSource, { relativePath: FIXTURE_RELATIVE_PATH });
    fixtureRelativePath = relative(resolvedProjectDir, fixturePath);
    initialHash = hashSource(initialSource);
  }
  const context = {
    mode,
    projectDir: projectRuntime?.projectDir || resolvedProjectDir,
    fixturePath,
    fixtureRelativePath,
    projectRuntime,
    pages,
    undoStack: [],
    redoStack: [],
    revision: 0,
    transactionCounter: 0,
    mutationQueue: Promise.resolve(),
    serverOwnedWritePaths: new Map(),
    deferredServerOwnedWritePaths: new Set(),
    lastHash: initialHash,
    lastChangeOrigin: "initial",
    eventClients: new Set(),
  };
  context.fileWatcher = mode === "fixture" ? watchFixture(context) : watchLiveProject(context);

  const server = createServer((request, response) => {
    createRequestHandler(context)(request, response);
  });

  try {
    await new Promise((resolvePromise, rejectPromise) => {
      server.once("error", rejectPromise);
      server.listen(port, host, () => {
        server.off("error", rejectPromise);
        resolvePromise();
      });
    });
  } catch (error) {
    context.fileWatcher?.close();
    await stopLiveProject(context.projectRuntime);
    throw error;
  }

  const address = server.address();
  const resolvedPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${resolvedPort}/`;
  return {
    server,
    url,
    host,
    port: resolvedPort,
    buildId: BUILD_ID,
    pluginVersion: PLUGIN_VERSION,
    gitSha: GIT_SHA,
    get projectDir() {
      return context.projectDir;
    },
    get fixturePath() {
      return context.fixturePath;
    },
    get fixtureRelativePath() {
      return context.fixtureRelativePath;
    },
    get projectMode() {
      return context.mode;
    },
    get selectedPath() {
      return context.projectRuntime?.selection?.selectedPath || context.projectDir;
    },
    get selectionKind() {
      return context.projectRuntime?.selection?.selectionKind || "project-directory";
    },
    switchProject: async (nextSelection) => switchProject(context, nextSelection),
    close: async () => {
      context.fileWatcher?.close();
      await stopLiveProject(context.projectRuntime);
      for (const client of context.eventClients) client.end();
      await new Promise((resolvePromise, rejectPromise) => {
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
      });
    },
  };
}

function argumentValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectDir = argumentValue("--project-dir", process.cwd());
  const port = Number(argumentValue("--port", "41737"));
  const runtime = await startVisualCodeCanvasBrowser({ projectDir, port });
  process.stdout.write(`${JSON.stringify({
    ok: true,
    phase: CURRENT_LIVE_PHASE,
    surface: "browser",
    buildId: runtime.buildId,
    pluginVersion: runtime.pluginVersion,
    gitSha: runtime.gitSha,
    url: runtime.url,
    projectDir: runtime.projectDir,
    fixturePath: runtime.fixturePath,
    projectMode: runtime.projectMode,
  })}\n`);
}
