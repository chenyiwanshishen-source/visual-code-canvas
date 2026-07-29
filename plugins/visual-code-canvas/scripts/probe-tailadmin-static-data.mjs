import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";
import { targetKindForProperty } from "../browser/public/selection-targets.js";

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, "../../..");
const tailAdminRoot = resolve(workspaceRoot, "test-projects/tailadmin-nextjs");
const tempRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-tailadmin-static-data-"));
const excludedNames = new Set([".git", ".next", "node_modules"]);
let runtime = null;

async function requestJson(path, options, expectedStatus = 200) {
  let requestOptions = options;
  if (options?.body && (path === "/api/style" || path === "/api/styles")) {
    const requestBody = JSON.parse(options.body);
    const state = await (await fetch(new URL("/api/state", runtime.url))).json();
    const withSelectionTarget = (update) => {
      if (update.selectionTarget) return update;
      const element = state.model?.elements?.find((candidate) => candidate.id === update.elementId);
      const targetKind = targetKindForProperty(update.property);
      const target = targetKind === "text"
        ? element?.selectionTargets?.texts?.[0] || element?.selectionTargets?.text || null
        : element?.selectionTargets?.element || null;
      if (!target) return update;
      const text = target.text ?? "runtime-probe";
      return {
        ...update,
        selectionTarget: {
          version: 1,
          targetId: target.targetId,
          targetKind: target.kind,
          elementFamily: target.family,
          ownerElementId: target.ownerElementId,
          presentationOwnerElementId: target.presentationOwnerElementId,
          sourceRange: target.sourceRange,
          ...(targetKind === "text" ? {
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
          } : {}),
        },
      };
    };
    if (Array.isArray(requestBody.updates)) requestBody.updates = requestBody.updates.map(withSelectionTarget);
    else Object.assign(requestBody, withSelectionTarget(requestBody));
    requestOptions = { ...options, body: JSON.stringify(requestBody) };
  }
  const response = await fetch(new URL(path, runtime.url), {
    ...requestOptions,
    headers: { "Content-Type": "application/json" },
  });
  const payload = await response.json();
  if (response.status !== expectedStatus) {
    throw new Error(`Expected ${expectedStatus}, received ${response.status}: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function rawRequestJson(path, options) {
  const response = await fetch(new URL(path, runtime.url), {
    ...options,
    headers: { "Content-Type": "application/json" },
  });
  return {
    status: response.status,
    payload: await response.json(),
  };
}

async function waitForFileSource(filePath, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const source = await readFile(filePath, "utf8");
    if (predicate(source)) return source;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2));
  }
  throw new Error(`Timed out waiting for a protected transaction write: ${filePath}`);
}

async function waitForState(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await requestJson("/api/state");
    if (predicate(state)) return state;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error("Timed out waiting for TailAdmin source state to reconcile.");
}

async function observeServerEvent(predicate, timeoutMs = 10_000) {
  const controller = new AbortController();
  const response = await fetch(new URL("/api/events", runtime.url), {
    signal: controller.signal,
  });
  if (!response.ok || !response.body) {
    controller.abort();
    throw new Error(`Unable to observe server events: ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let settled = false;
  let timeout = null;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      rejectPromise(new Error("Timed out waiting for the external source event."));
    }, timeoutMs);
    const readNext = async () => {
      try {
        while (!settled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const event = JSON.parse(line.slice(6));
            if (!predicate(event)) continue;
            settled = true;
            clearTimeout(timeout);
            resolvePromise(event);
            return;
          }
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          rejectPromise(new Error("The server event stream closed before the expected event."));
        }
      } catch (error) {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          rejectPromise(error);
        }
      }
    };
    readNext();
  });
  return {
    promise,
    close() {
      settled = true;
      clearTimeout(timeout);
      controller.abort();
      reader.cancel().catch(() => {});
    },
  };
}

async function waitForHtml(url, predicate, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(url);
    const html = await response.text();
    if (response.ok && predicate(html)) return html;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  throw new Error("Timed out waiting for TailAdmin HMR to reflect the static data text transaction.");
}

try {
  await cp(tailAdminRoot, tempRoot, {
    recursive: true,
    filter(source) {
      if (source === tailAdminRoot) return true;
      return !excludedNames.has(basename(source));
    },
  });
  await symlink(resolve(tailAdminRoot, "node_modules"), resolve(tempRoot, "node_modules"), "dir");
  runtime = await startVisualCodeCanvasBrowser({ projectDir: tempRoot, port: 0 });
  const initial = await requestJson("/api/state");
  if (
    initial.project.framework.id !== "next"
    || String(initial.project.framework.version).replace(/^\^/, "") !== "16.1.6"
    || initial.project.mapping.status !== "ready"
    || initial.phase !== "M3-A6.1-vanilla-web-runtime-complete"
  ) {
    throw new Error(`TailAdmin did not start with the M3-A5.1-P0 SelectionTarget-ready Next.js 16 mapping: ${JSON.stringify({ phase: initial.phase, project: initial.project })}`);
  }

  let target = initial.model.elements.find((element) => (
    element.sourcePath === "src/layout/AppSidebar.tsx"
    && element.sourceId.startsWith("src/layout/AppSidebar.tsx:131:")
  ));
  if (
    target?.locatorStatus !== "stable"
    || target.textSourceKind !== "jsx-static-data"
    || target.className !== "menu-item-text"
    || !target.editableProperties?.includes("textContent")
    || !target.editableProperties?.includes("fontFamily")
    || !target.editableProperties?.includes("fontSize")
    || !target.editableProperties?.includes("textAlign")
    || !target.editableProperties?.includes("textDecoration")
    || !target.editableProperties?.includes("textTransform")
    || !target.editableProperties?.includes("whiteSpace")
    || target.writeTargets?.textContent?.sourceAdapter !== "jsx-static-data"
    || target.writeTargets?.textContent?.repeat?.strategy !== "runtime-instance-path"
    || target.writeTargets?.fontSize?.repeat?.strategy !== "runtime-instance-path"
    || target.writeTargets?.fontSize?.repeat?.stableKeyRequired !== true
    || target.writeTargets?.fontSize?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.fontFamily?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.textAlign?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.textDecoration?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.textTransform?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.whiteSpace?.repeat?.stableKeyProperty !== "name"
    || target.writeTargets?.textContent?.repeat?.repeatRootElementId !== target.textDataBinding?.repeatRootElementId
    || target.textDataBinding?.candidateCount !== 9
    || target.repeatStyleBinding?.candidates?.[0]?.stableKey !== "Dashboard"
    || !target.textDataBinding?.repeatRootElementId
  ) {
    throw new Error(`TailAdmin Dashboard did not expose a stable static-data WriteTarget: ${JSON.stringify(target)}`);
  }

  let badgeDefinition = initial.model.elements.find((element) => (
    element.sourcePath === "src/components/ui/badge/Badge.tsx"
    && element.sourceId.startsWith("src/components/ui/badge/Badge.tsx:71:")
  ));
  const badgeCallSites = badgeDefinition?.valueProvenance?.componentBoundary?.callSites || [];
  const orderRateCall = badgeCallSites.find((callsite) => (
    callsite.sourcePath === "src/components/ecommerce/EcommerceMetrics.tsx"
    && callsite.childValues.some((origin) => origin.valuePreview === "9.05%")
  ));
  const customerRateCall = badgeCallSites.find((callsite) => (
    callsite.sourcePath === "src/components/ecommerce/EcommerceMetrics.tsx"
    && callsite.childValues.some((origin) => origin.valuePreview === "11.01%")
  ));
  const chartOwner = initial.model.elements.find((element) => (
    element.sourcePath === "src/components/ecommerce/MonthlyTarget.tsx"
    && element.sourceId.startsWith("src/components/ecommerce/MonthlyTarget.tsx:114:")
  ));
  const chartCall = chartOwner?.valueProvenance?.nestedComponents?.find((callsite) => (
    callsite.componentName === "ReactApexChart"
  ));
  const chartSeries = chartCall?.propValues.find((entry) => entry.name === "series")?.origin;
  const chartOptions = chartCall?.propValues.find((entry) => entry.name === "options")?.origin;
  if (
    badgeDefinition?.valueProvenance?.status !== "candidate"
    || badgeDefinition.selectionTargets?.texts?.length !== 0
    || badgeDefinition.editableProperties?.includes("fontSize")
    || badgeDefinition.writeTargets?.fontSize
    || !badgeDefinition.editableProperties?.includes("borderRadius")
    || badgeDefinition.writeTargets?.borderRadius?.sourceAdapter !== "component-callsite-class"
    || badgeDefinition.instanceCallsiteOverride?.strategy !== "component-callsite-class"
    || !orderRateCall
    || !customerRateCall
    || orderRateCall.sourceId === customerRateCall.sourceId
    || chartCall?.definitionStatus !== "unresolved-or-third-party"
    || chartSeries?.kind !== "local-array"
    || chartSeries.valuePreview !== "[75.55]"
    || !chartSeries.chain.some((step) => step.kind === "local-declaration")
    || chartOptions?.kind !== "local-object"
    || initial.model.provenanceCoverage?.componentCallsiteCount < 450
    || initial.model.provenanceCoverage?.componentBoundaryElementCount < 90
  ) {
    throw new Error(`TailAdmin value provenance graph is incomplete: ${JSON.stringify({
      badgeStatus: badgeDefinition?.valueProvenance?.status,
      badgeCallSiteCount: badgeCallSites.length,
      orderRateCall: orderRateCall?.sourceId || null,
      customerRateCall: customerRateCall?.sourceId || null,
      chartComponent: chartCall?.componentName || null,
      chartDefinitionStatus: chartCall?.definitionStatus || null,
      chartSeries: chartSeries ? { kind: chartSeries.kind, valuePreview: chartSeries.valuePreview, sourceId: chartSeries.sourceId } : null,
      chartOptions: chartOptions ? { kind: chartOptions.kind, valuePreview: chartOptions.valuePreview, sourceId: chartOptions.sourceId } : null,
      provenanceCoverage: initial.model.provenanceCoverage,
    })}`);
  }

  const badgeDefinitionPath = resolve(tempRoot, badgeDefinition.sourcePath);
  const badgeCallsitePath = resolve(tempRoot, orderRateCall.sourcePath);
  const originalBadgeDefinitionSource = await readFile(badgeDefinitionPath, "utf8");
  const originalBadgeCallsiteSource = await readFile(badgeCallsitePath, "utf8");
  const componentStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: badgeDefinition.sourceHash,
      mappingRevision: badgeDefinition.mappingRevision,
      locatorFingerprint: badgeDefinition.locatorFingerprint,
      elementId: badgeDefinition.id,
      property: "borderRadius",
      runtimeValue: "9.05%",
      value: 20,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const componentDefinitionWritten = await readFile(badgeDefinitionPath, "utf8");
  const componentCallsiteWritten = await readFile(badgeCallsitePath, "utf8");
  if (
    !componentDefinitionWritten.includes("className?: string;")
    || !componentDefinitionWritten.includes('${className ?? ""}')
    || !componentCallsiteWritten.includes('<Badge className="rounded-[20px]" color="error">')
    || componentCallsiteWritten.includes('<Badge className="rounded-[20px]" color="success">')
    || componentStyle.changes[0]?.instanceOverride?.strategy !== "component-callsite-class"
    || componentStyle.lastTransaction?.files?.length !== 2
    || !componentStyle.canUndo
  ) {
    throw new Error(`TailAdmin component callsite instance override was not written atomically: ${JSON.stringify({
      change: componentStyle.changes[0],
      transaction: componentStyle.lastTransaction,
    })}`);
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /<span class="[^"]*rounded-\[20px\][^"]*"[^>]*>[\s\S]{0,500}9\.05%/.test(html)
    && !/<span class="[^"]*rounded-\[20px\][^"]*"[^>]*>[\s\S]{0,500}11\.01%/.test(html)
  ));
  const componentUndone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  const componentUndoSettled = await requestJson("/api/state");
  const componentDefinitionAfterUndo = await readFile(badgeDefinitionPath, "utf8");
  const componentCallsiteAfterUndo = await readFile(badgeCallsitePath, "utf8");
  if (
    componentDefinitionAfterUndo !== originalBadgeDefinitionSource
    || componentCallsiteAfterUndo !== originalBadgeCallsiteSource
    || !componentUndone.canRedo
    || !componentUndoSettled.canRedo
  ) {
    throw new Error(`TailAdmin component callsite Undo did not restore both exact source files: ${JSON.stringify({
      definitionRestored: componentDefinitionAfterUndo === originalBadgeDefinitionSource,
      callsiteRestored: componentCallsiteAfterUndo === originalBadgeCallsiteSource,
      canRedo: componentUndone.canRedo,
      canRedoAfterWatcherSettlement: componentUndoSettled.canRedo,
    })}`);
  }
  const componentRedone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (
    await readFile(badgeDefinitionPath, "utf8") !== componentDefinitionWritten
    || await readFile(badgeCallsitePath, "utf8") !== componentCallsiteWritten
    || !componentRedone.canUndo
  ) {
    throw new Error("TailAdmin component callsite Redo did not replay both source files.");
  }
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (
    await readFile(badgeDefinitionPath, "utf8") !== originalBadgeDefinitionSource
    || await readFile(badgeCallsitePath, "utf8") !== originalBadgeCallsiteSource
  ) {
    throw new Error("TailAdmin component callsite cleanup did not restore the regression copy.");
  }
  const refreshedAfterComponentStyle = await requestJson("/api/state");
  badgeDefinition = refreshedAfterComponentStyle.model.elements.find((element) => (
    element.sourcePath === "src/components/ui/badge/Badge.tsx"
    && element.sourceId.startsWith("src/components/ui/badge/Badge.tsx:71:")
  ));
  target = refreshedAfterComponentStyle.model.elements.find((element) => element.id === target.id);
  if (!badgeDefinition || !target) {
    throw new Error("TailAdmin component callsite cleanup lost a stable source identity.");
  }
  const raceComponentStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: badgeDefinition.sourceHash,
      mappingRevision: badgeDefinition.mappingRevision,
      locatorFingerprint: badgeDefinition.locatorFingerprint,
      elementId: badgeDefinition.id,
      property: "borderRadius",
      runtimeValue: "9.05%",
      value: 20,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (
    !raceComponentStyle.canUndo
    || await readFile(badgeDefinitionPath, "utf8") !== componentDefinitionWritten
    || await readFile(badgeCallsitePath, "utf8") !== componentCallsiteWritten
  ) {
    throw new Error("TailAdmin external-save race setup did not create the expected multi-file transaction.");
  }
  const externalCallsiteSource = originalBadgeCallsiteSource.replace("9.05%", "9.06%");
  if (externalCallsiteSource === originalBadgeCallsiteSource) {
    throw new Error("TailAdmin external-save race could not create a distinct valid source.");
  }
  const externalEvent = await observeServerEvent((event) => (
    event.type === "source-changed"
    && event.origin === "external"
    && event.conflictDuringServerWrite === true
  ));
  let raceUndoSettled = false;
  const raceUndoPromise = rawRequestJson("/api/undo", { method: "POST", body: "{}" })
    .finally(() => {
      raceUndoSettled = true;
    });
  await waitForFileSource(
    badgeCallsitePath,
    (source) => source === originalBadgeCallsiteSource,
  );
  if (raceUndoSettled) {
    externalEvent.close();
    throw new Error("TailAdmin external-save injection missed the protected server-write window.");
  }
  await writeFile(badgeCallsitePath, externalCallsiteSource, "utf8");
  const raceUndo = await raceUndoPromise;
  const observedExternalEvent = await externalEvent.promise;
  externalEvent.close();
  const raceSettledState = await waitForState((state) => (
    state.changeOrigin === "external"
    && !state.canUndo
    && !state.canRedo
    && JSON.stringify(state.model).includes("9.06%")
  ));
  if (
    raceUndo.status !== 409
    || raceUndo.payload.code !== "SOURCE_CONFLICT"
    || await readFile(badgeCallsitePath, "utf8") !== externalCallsiteSource
    || await readFile(badgeDefinitionPath, "utf8") !== componentDefinitionWritten
    || !observedExternalEvent.sourcePaths?.includes(orderRateCall.sourcePath)
    || raceSettledState.undoDepth !== 0
    || raceSettledState.redoDepth !== 0
  ) {
    throw new Error(`TailAdmin protected external save was not reconciled safely: ${JSON.stringify({
      raceUndo,
      observedExternalEvent,
      callsitePreserved: await readFile(badgeCallsitePath, "utf8") === externalCallsiteSource,
      definitionRolledBack: await readFile(badgeDefinitionPath, "utf8") === componentDefinitionWritten,
      changeOrigin: raceSettledState.changeOrigin,
      undoDepth: raceSettledState.undoDepth,
      redoDepth: raceSettledState.redoDepth,
    })}`);
  }
  await writeFile(badgeDefinitionPath, originalBadgeDefinitionSource, "utf8");
  await writeFile(badgeCallsitePath, originalBadgeCallsiteSource, "utf8");
  const restoredAfterExternalRace = await waitForState((state) => (
    state.changeOrigin === "external"
    && !JSON.stringify(state.model).includes("9.06%")
    && state.model.elements.some((element) => (
      element.sourcePath === "src/components/ui/badge/Badge.tsx"
      && element.sourceId.startsWith("src/components/ui/badge/Badge.tsx:71:")
    ))
  ));
  badgeDefinition = restoredAfterExternalRace.model.elements.find((element) => (
    element.sourcePath === "src/components/ui/badge/Badge.tsx"
    && element.sourceId.startsWith("src/components/ui/badge/Badge.tsx:71:")
  ));
  target = restoredAfterExternalRace.model.elements.find((element) => element.id === target.id);
  if (
    !badgeDefinition
    || !target
    || await readFile(badgeDefinitionPath, "utf8") !== originalBadgeDefinitionSource
    || await readFile(badgeCallsitePath, "utf8") !== originalBadgeCallsiteSource
  ) {
    throw new Error("TailAdmin external-save race cleanup did not restore the regression copy.");
  }

  const sourcePath = resolve(tempRoot, target.sourcePath);
  const originalSource = await readFile(sourcePath, "utf8");
  const originalHtml = await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes("Dashboard"));
  if (!originalHtml.includes("Forms") || !originalHtml.includes("Tables")) {
    throw new Error("TailAdmin sidebar did not render the expected static list labels.");
  }

  const mismatchedInstance = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "fontSize",
      runtimeValue: "Forms",
      runtimeInstancePath: [{
        elementId: target.textDataBinding.repeatRootElementId,
        instanceIndex: 0,
        instanceCount: 9,
        runtimeValue: "Forms",
        stableKey: "Dashboard",
      }],
      value: 20,
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 422);
  if (
    mismatchedInstance.boundaryDecision?.result !== "SAFETY_BLOCKED"
    || await readFile(sourcePath, "utf8") !== originalSource
  ) {
    throw new Error("TailAdmin repeat style write did not block a runtime value that disagreed with its static candidate.");
  }

  const instanceStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "fontSize",
      runtimeValue: "Dashboard",
      runtimeInstancePath: [{
        elementId: target.textDataBinding.repeatRootElementId,
        instanceIndex: 0,
        instanceCount: 9,
        runtimeValue: "Dashboard",
        stableKey: "Dashboard",
      }],
      value: 20,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const instanceStyleSource = await readFile(sourcePath, "utf8");
  const instanceStyleTarget = instanceStyle.model.elements.find((element) => element.id === target.id);
  if (
    !instanceStyleSource.includes("new WeakMap<object, string>([[navItems[0], \"text-xl\"]])")
    || !instanceStyleSource.includes(".get(nav) ?? \"\"")
    || instanceStyle.changes[0]?.instanceOverride?.version !== "InstanceOverrideTarget/v1"
    || instanceStyle.changes[0]?.instanceOverride?.candidateIndex !== 0
    || instanceStyle.changes[0]?.boundaryDecision?.result !== "DIRECT"
    || instanceStyle.changes[0]?.boundaryDecision?.evidence?.identityEvidence?.details?.instanceIndex !== 0
    || instanceStyle.changes[0]?.boundaryDecision?.evidence?.identityEvidence?.details?.instanceCount !== 9
    || instanceStyleTarget?.locatorFingerprint !== target.locatorFingerprint
    || !instanceStyleTarget?.instanceOverrideName
  ) {
    throw new Error(`TailAdmin selected list item did not create a stable InstanceOverrideTarget/v1 source write: ${JSON.stringify({
      sourceHasMap: instanceStyleSource.includes("new WeakMap<object, string>([[navItems[0], \"text-xl\"]])"),
      sourceHasLookup: instanceStyleSource.includes(".get(nav) ?? \"\""),
      change: instanceStyle.changes[0],
      target: instanceStyleTarget && {
        id: instanceStyleTarget.id,
        locatorFingerprint: instanceStyleTarget.locatorFingerprint,
        instanceOverrideName: instanceStyleTarget.instanceOverrideName,
      },
    })}`);
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /class="menu-item-text text-xl"[^>]*>Dashboard/.test(html)
    && /class="menu-item-text\s*"[^>]*>Charts/.test(html)
  ));
  const instanceStyleUndone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource || !instanceStyleUndone.canRedo) {
    throw new Error("TailAdmin instance style Undo did not restore the exact source.");
  }
  const instanceStyleRedone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(sourcePath, "utf8")).includes("new WeakMap<object, string>") || !instanceStyleRedone.canUndo) {
    throw new Error("TailAdmin instance style Redo did not replay the exact override.");
  }
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("TailAdmin instance style cleanup did not restore the regression copy.");
  }
  const refreshedAfterInstanceStyle = await requestJson("/api/state");
  target = refreshedAfterInstanceStyle.model.elements.find((element) => element.id === target.id);
  if (!target) throw new Error("TailAdmin instance style cleanup lost the stable target identity.");

  const dashboardRuntimePath = [{
    elementId: target.repeatStyleBinding.repeatRootElementId,
    instanceIndex: 0,
    instanceCount: 9,
    runtimeValue: "Dashboard",
    stableKey: "Dashboard",
  }];
  const fontFamilyStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "fontFamily",
      runtimeValue: "Dashboard",
      runtimeInstancePath: dashboardRuntimePath,
      value: "serif",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (
    !(await readFile(sourcePath, "utf8")).includes('new WeakMap<object, string>([[navItems[0], "font-serif"]])')
    || fontFamilyStyle.changes[0]?.instanceOverride?.candidateIndex !== 0
  ) {
    throw new Error("TailAdmin selected list item font family did not preserve instance isolation.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /class="menu-item-text font-serif"[^>]*>Dashboard/.test(html)
    && !/class="menu-item-text font-serif"[^>]*>Charts/.test(html)
  ));
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("TailAdmin font-family instance Undo did not restore the exact source.");
  }

  const afterFontFamilyUndo = await requestJson("/api/state");
  target = afterFontFamilyUndo.model.elements.find((element) => element.id === target.id);
  if (!target) throw new Error("TailAdmin font-family cleanup lost the stable target identity.");
  const textAlignStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "textAlign",
      runtimeValue: "Dashboard",
      runtimeInstancePath: dashboardRuntimePath,
      value: "center",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (
    !(await readFile(sourcePath, "utf8")).includes('new WeakMap<object, string>([[navItems[0], "text-center"]])')
    || textAlignStyle.changes[0]?.instanceOverride?.candidateIndex !== 0
  ) {
    throw new Error("TailAdmin selected list item text alignment did not preserve instance isolation.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /class="menu-item-text text-center"[^>]*>Dashboard/.test(html)
    && !/class="menu-item-text text-center"[^>]*>Charts/.test(html)
  ));
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("TailAdmin text-align instance Undo did not restore the exact source.");
  }
  const afterTextAlignUndo = await requestJson("/api/state");
  target = afterTextAlignUndo.model.elements.find((element) => element.id === target.id);
  if (!target) throw new Error("TailAdmin text-align cleanup lost the stable target identity.");

  const textEnumInstanceStyle = await requestJson("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      description: "M3-A5.1 text enum instance isolation",
      updates: [
        {
          elementId: target.id,
          property: "textDecoration",
          runtimeValue: "Dashboard",
          runtimeInstancePath: dashboardRuntimePath,
          value: "line-through",
          breakpoint: "base",
          codeScope: "instance",
        },
        {
          elementId: target.id,
          property: "textTransform",
          runtimeValue: "Dashboard",
          runtimeInstancePath: dashboardRuntimePath,
          value: "capitalize",
          breakpoint: "base",
          codeScope: "instance",
        },
        {
          elementId: target.id,
          property: "whiteSpace",
          runtimeValue: "Dashboard",
          runtimeInstancePath: dashboardRuntimePath,
          value: "pre-wrap",
          breakpoint: "base",
          codeScope: "instance",
        },
      ],
    }),
  });
  const textEnumInstanceSource = await readFile(sourcePath, "utf8");
  if (
    textEnumInstanceStyle.changes.length !== 3
    || !textEnumInstanceSource.includes(
      'new WeakMap<object, string>([[navItems[0], "line-through capitalize whitespace-pre-wrap"]])',
    )
    || textEnumInstanceStyle.changes.some((change) => (
      change.instanceOverride?.candidateIndex !== 0
    ))
  ) {
    throw new Error("TailAdmin text enum atomic instance override did not preserve the selected stable-key candidate.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /class="menu-item-text line-through capitalize whitespace-pre-wrap"[^>]*>Dashboard/.test(html)
    && !/class="menu-item-text line-through capitalize whitespace-pre-wrap"[^>]*>Charts/.test(html)
  ));
  const textEnumInstanceUndone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource || !textEnumInstanceUndone.canRedo) {
    throw new Error("TailAdmin text enum instance Undo did not restore the exact source.");
  }
  const textEnumInstanceRedone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (
    !(await readFile(sourcePath, "utf8")).includes(
      'new WeakMap<object, string>([[navItems[0], "line-through capitalize whitespace-pre-wrap"]])',
    )
    || !textEnumInstanceRedone.canUndo
  ) {
    throw new Error("TailAdmin text enum instance Redo did not replay the exact override.");
  }
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("TailAdmin text enum instance cleanup did not restore the regression copy.");
  }
  const afterTextEnumUndo = await requestJson("/api/state");

  const recentOrderName = afterTextEnumUndo.model.elements.find((element) => (
    element.sourcePath.endsWith("/RecentOrders.tsx")
    && element.tag === "p"
    && element.textDataBinding?.propertyName === "name"
  ));
  if (
    !recentOrderName?.repeatStyleBinding
    || recentOrderName.repeatStyleBinding.repeatRootElementId !== recentOrderName.id
    || recentOrderName.repeatStyleBinding.candidateCount !== 5
    || recentOrderName.repeatStyleBinding.stableKeyEvidence?.propertyName !== "id"
    || recentOrderName.repeatStyleBinding.candidates[1]?.stableKey !== "2"
  ) {
    throw new Error("TailAdmin component repeat root did not expose the product-name instance style target.");
  }
  const recentOrderSourcePath = resolve(tempRoot, recentOrderName.sourcePath);
  const recentOrderOriginalSource = await readFile(recentOrderSourcePath, "utf8");
  const recentOrderStyle = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: recentOrderName.sourceHash,
      mappingRevision: recentOrderName.mappingRevision,
      locatorFingerprint: recentOrderName.locatorFingerprint,
      elementId: recentOrderName.id,
      property: "fontSize",
      runtimeValue: "Apple Watch Ultra",
      runtimeInstancePath: [{
        elementId: recentOrderName.repeatStyleBinding.repeatRootElementId,
        instanceIndex: 1,
        instanceCount: 5,
        runtimeValue: "Apple Watch Ultra",
        stableKey: "2",
      }],
      value: 18,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const recentOrderWrittenSource = await readFile(recentOrderSourcePath, "utf8");
  if (
    !recentOrderWrittenSource.includes('new WeakMap<object, string>([[tableData[1], "text-lg"]])')
    || !recentOrderWrittenSource.includes('.get(product) ?? ""')
    || recentOrderStyle.changes[0]?.instanceOverride?.candidateIndex !== 1
  ) {
    throw new Error("TailAdmin component repeat root did not generate the Apple Watch-only source override.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    /class="[^"]*text-lg[^"]*"[^>]*>Apple Watch Ultra<\/p>/.test(html)
    && !/class="[^"]*text-lg[^"]*"[^>]*>MacBook Pro 13/.test(html)
  ));
  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(recentOrderSourcePath, "utf8") !== recentOrderOriginalSource) {
    throw new Error("TailAdmin component repeat-root Undo did not restore the exact source.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => (
    !/class="[^"]*text-lg[^"]*"[^>]*>Apple Watch Ultra<\/p>/.test(html)
  ));
  const refreshedAfterRecentOrderStyle = await requestJson("/api/state");
  target = refreshedAfterRecentOrderStyle.model.elements.find((element) => element.id === target.id);
  if (!target) throw new Error("TailAdmin RecentOrders cleanup lost the sidebar target identity.");

  const marker = "Dashboard VCC Test";
  const conflict = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-tailadmin-static-data-hash",
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "textContent",
      runtimeValue: "Dashboard",
      runtimeInstancePath: [{
        elementId: target.textDataBinding.repeatRootElementId,
        instanceIndex: 0,
        instanceCount: 9,
        runtimeValue: "Dashboard",
      }],
      value: marker,
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (
    conflict.code !== "SOURCE_CONFLICT"
    || conflict.boundaryDecision?.result !== "RETRYABLE_CONFLICT"
    || conflict.boundaryDecision?.gapFamily !== "transaction-safety"
  ) {
    throw new Error("TailAdmin static data WriteTarget did not enforce source-hash conflict protection.");
  }

  const written = await requestJson("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      mappingRevision: target.mappingRevision,
      locatorFingerprint: target.locatorFingerprint,
      elementId: target.id,
      property: "textContent",
      runtimeValue: "Dashboard",
      runtimeInstancePath: [{
        elementId: target.textDataBinding.repeatRootElementId,
        instanceIndex: 0,
        instanceCount: 9,
        runtimeValue: "Dashboard",
      }],
      value: marker,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const writtenSource = await readFile(sourcePath, "utf8");
  const writtenTarget = written.model.elements.find((element) => element.sourceId.startsWith("src/layout/AppSidebar.tsx:131:"));
  if (
    !writtenSource.includes(`name: "${marker}"`)
    || written.changes[0]?.beforeToken !== "Dashboard"
    || written.changes[0]?.afterToken !== marker
    || written.changes[0]?.repeatTarget?.candidateIndex !== 0
    || writtenTarget?.locatorFingerprint !== target.locatorFingerprint
  ) {
    throw new Error("TailAdmin static data Commit, Diff, or stable locator validation failed.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  const undone = await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource || !undone.canRedo) {
    throw new Error("TailAdmin static data Undo did not restore the exact source.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => !html.includes(marker));

  const redone = await requestJson("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(sourcePath, "utf8")).includes(marker) || !redone.canUndo) {
    throw new Error("TailAdmin static data Redo did not replay the source transaction.");
  }
  await waitForHtml(initial.project.runtime.baseUrl, (html) => html.includes(marker));

  await requestJson("/api/undo", { method: "POST", body: "{}" });
  if (await readFile(sourcePath, "utf8") !== originalSource) {
    throw new Error("TailAdmin cleanup Undo did not restore the temporary regression copy.");
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    project: "tailadmin-nextjs",
    framework: initial.project.framework,
    target: {
      sourcePath: target.sourcePath,
      sourceId: target.sourceId,
      locatorFingerprint: target.locatorFingerprint,
      sourceAdapter: target.writeTargets.textContent.sourceAdapter,
      beforeText: "Dashboard",
      afterText: marker,
    },
    checks: [
      "tailadmin-next16-real-runtime",
      "tailadmin-expression-free-template-classname",
      "tailadmin-repeated-instance-runtime-value",
      "tailadmin-repeat-root-instance-path",
      "tailadmin-stable-data-key-evidence",
      "tailadmin-component-children-callsite-provenance",
      "tailadmin-component-callsite-instance-override",
      "tailadmin-component-forwarding-atomic-transaction",
      "tailadmin-component-sibling-unchanged",
      "tailadmin-component-instance-undo-redo",
      "tailadmin-protected-external-save-preservation",
      "tailadmin-server-write-conflict-reconciliation",
      "tailadmin-external-conflict-event",
      "tailadmin-chart-series-local-array-provenance",
      "tailadmin-chart-options-local-object-provenance",
      "tailadmin-static-array-field-writeback",
      "tailadmin-selected-instance-style-override",
      "tailadmin-font-family-selected-instance-writeback",
      "tailadmin-text-align-selected-instance-writeback",
      "tailadmin-text-enum-atomic-instance-isolation",
      "tailadmin-text-enum-instance-undo-redo",
      "tailadmin-sibling-instance-unchanged",
      "tailadmin-component-repeat-root-instance-style-hmr",
      "tailadmin-recent-orders-sibling-unchanged",
      "tailadmin-instance-style-refresh-persistence",
      "tailadmin-instance-style-undo-redo",
      "tailadmin-source-hash-conflict",
      "tailadmin-commit-diff-hmr",
      "tailadmin-stable-locator",
      "tailadmin-undo-redo",
    ],
  }, null, 2)}\n`);
} finally {
  if (runtime) await runtime.close();
  await rm(tempRoot, { recursive: true, force: true });
}
