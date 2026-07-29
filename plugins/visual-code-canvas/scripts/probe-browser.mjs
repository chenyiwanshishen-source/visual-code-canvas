import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  FIXTURE_RELATIVE_PATH,
  startVisualCodeCanvasBrowser,
} from "../browser/server.mjs";
import { buildDevCommand } from "../browser/lib/project-runtime.mjs";
import { nextReactAdapter } from "../browser/lib/technology-adapters.mjs";
import {
  bridgeSource,
  runtimeInstancePathMatches,
  runtimeTextRangesFromChildNodes,
  visualFreezeReleaseReady,
} from "../browser/lib/live-instrumentation.mjs";
import { createStylePreviewSessionController } from "../browser/lib/runtime-selection.mjs";
import {
  geometryGapPairs,
  geometryModifierState,
  geometryRectDelta,
} from "../browser/lib/canvas-geometry-runtime.mjs";
import { discoverNextAppPages } from "../browser/lib/route-discovery.mjs";
import { normalizeCssColorToHex } from "../browser/public/color-utils.js";
import {
  PREVIEW_STYLE_PROPERTY_NAMES,
  rebaseTextSelectionTarget,
  runtimePropertiesForRevision,
  runtimeSnapshotMatchesRevision,
  sameRuntimeProperties,
  targetKindForProperty,
} from "../browser/public/selection-targets.js";
import { stripVccControlParams } from "../browser/public/url-utils.js";
import { createVisualFreezeMutex } from "../browser/public/visual-freeze-lifecycle.js";
import {
  instrumentLiveSource,
  parseLiveSourceModel,
  updateComponentCallsiteStyleSources,
  updateLiveStyleSource,
} from "../browser/lib/source-model.mjs";
import {
  LIVE_EDITABLE_PROPERTIES,
  PROPERTY_PROTOCOL_VERSION,
  parseTailwindEditContext,
  publicPropertyProtocol,
} from "../browser/lib/property-protocol.mjs";

const freezeMutexProbe = createVisualFreezeMutex();
const releaseInitialFreeze = await freezeMutexProbe.acquire();
let secondFreezeAcquired = false;
let thirdFreezeAcquired = false;
const acquireSecondFreeze = freezeMutexProbe.acquire().then((release) => {
  secondFreezeAcquired = true;
  return release;
});
const acquireThirdFreeze = freezeMutexProbe.acquire().then((release) => {
  thirdFreezeAcquired = true;
  return release;
});
await Promise.resolve();
if (secondFreezeAcquired || thirdFreezeAcquired) {
  throw new Error("Visual freeze mutex did not block queued writers behind the active transaction.");
}
releaseInitialFreeze();
const releaseSecondFreeze = await acquireSecondFreeze;
await Promise.resolve();
if (!secondFreezeAcquired || thirdFreezeAcquired) {
  throw new Error("Visual freeze lifecycle allowed multiple queued writers to acquire concurrently.");
}
releaseSecondFreeze();
const releaseThirdFreeze = await acquireThirdFreeze;
if (!thirdFreezeAcquired) {
  throw new Error("Visual freeze lifecycle did not preserve queued writer serialization.");
}
releaseThirdFreeze();

const root = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-m1-"));
const fixturePath = resolve(root, FIXTURE_RELATIVE_PATH);
let liveRoot = null;
let directLiveRuntime = null;
await mkdir(dirname(fixturePath), { recursive: true });

const cssColorCases = new Map([
  ["#abc", "#aabbcc"],
  ["#abcd", "#aabbccdd"],
  ["rgb(255, 255, 255)", "#ffffff"],
  ["rgba(255, 51, 102, 0.5)", "#ff336680"],
  ["rgb(70 95 255 / 25%)", "#465fff40"],
  ["rgb(100% 0% 50%)", "#ff0080"],
  ["transparent", "#00000000"],
]);
for (const [input, expected] of cssColorCases) {
  if (normalizeCssColorToHex(input) !== expected) {
    throw new Error(`CSS color normalization failed for ${input}.`);
  }
}
if (normalizeCssColorToHex("currentColor") !== null) {
  throw new Error("Unsupported CSS colors must remain outside deterministic editing.");
}
const sanitizedLiveUrl = stripVccControlParams(
  "http://127.0.0.1:4173/details?item=42&__vcc_frame=frame-1&__vcc_reload=revision-2&__vcc_future=reserved#summary",
);
if (
  sanitizedLiveUrl.pathname !== "/details"
  || sanitizedLiveUrl.search !== "?item=42"
  || sanitizedLiveUrl.hash !== "#summary"
) {
  throw new Error("Live preview URLs must preserve application state while removing every reserved __vcc_* control parameter.");
}
const freshRuntimeSelection = {
  elementId: "card",
  runtimePropertiesRevision: 7,
  runtimeProperties: { alignItems: "center", gap: 16 },
};
if (
  runtimePropertiesForRevision(freshRuntimeSelection, "card", 7).gap !== 16
  || Object.keys(runtimePropertiesForRevision(freshRuntimeSelection, "card", 8)).length !== 0
  || Object.keys(runtimePropertiesForRevision(freshRuntimeSelection, "other", 7)).length !== 0
  || !runtimeSnapshotMatchesRevision(7, 7)
  || runtimeSnapshotMatchesRevision(6, 7)
  || runtimeSnapshotMatchesRevision(null, 0)
  || !sameRuntimeProperties({ gap: 16 }, { gap: 16 })
  || sameRuntimeProperties({ gap: 16 }, { gap: 24 })
) {
  throw new Error("Inspector runtime properties must be accepted only for the matching element and source revision.");
}
const generatedBridgeSource = bridgeSource();
if (
  visualFreezeReleaseReady({
    now: 5_000,
    startedAt: 0,
    lastMutationAt: 0,
    mutationSeen: false,
    requireMutation: true,
    releaseRequestedAt: null,
  })
  || visualFreezeReleaseReady({
    now: 5_000,
    startedAt: 0,
    lastMutationAt: 0,
    mutationSeen: false,
    requireMutation: true,
    releaseRequestedAt: 100,
  })
  || visualFreezeReleaseReady({
    now: 1_100,
    startedAt: 0,
    lastMutationAt: 1_000,
    mutationSeen: true,
    requireMutation: true,
    releaseRequestedAt: 100,
  })
  || !visualFreezeReleaseReady({
    now: 1_220,
    startedAt: 0,
    lastMutationAt: 1_000,
    mutationSeen: true,
    requireMutation: true,
    releaseRequestedAt: 100,
  })
  || !visualFreezeReleaseReady({
    now: 300,
    startedAt: 0,
    lastMutationAt: 0,
    mutationSeen: false,
    requireMutation: false,
    releaseRequestedAt: 100,
  })
) {
  throw new Error("Visual freeze release must wait for a required HMR mutation and a quiet window.");
}
if (
  !generatedBridgeSource.includes("function normalizeCssColorToHex")
  || !generatedBridgeSource.includes("function stripVccControlParams")
  || !generatedBridgeSource.includes("stripVccControlParams(new URL(location.href))")
  || !generatedBridgeSource.includes('post("vcc:frame-tree", { nodes, runtimeRevision })')
  || !generatedBridgeSource.includes("function confirmRuntimeRevision(message)")
  || !generatedBridgeSource.includes("latestRuntimeConfirmationRevision")
  || !generatedBridgeSource.includes("Math.max(runtimeRevision, revision)")
  || !generatedBridgeSource.includes('property === "fontFamily"')
  || !generatedBridgeSource.includes("function beginVisualFreeze(message)")
  || !generatedBridgeSource.includes("function endVisualFreeze(freezeId")
  || !generatedBridgeSource.includes("function scheduleVisualFreezeRelease(current)")
  || !generatedBridgeSource.includes("current.observer = new MutationObserver")
  || !generatedBridgeSource.includes("visualFreezeReleaseReady({ now, ...current })")
  || !generatedBridgeSource.includes("const finalNow = performance.now()")
  || !generatedBridgeSource.includes("visualFreezeReleaseReady({ now: finalNow, ...current })")
  || !generatedBridgeSource.includes('post("vcc:visual-freeze-ended"')
  || !generatedBridgeSource.includes('post("vcc:visual-freeze-ready"')
  || !generatedBridgeSource.includes('event.data?.type === "vcc:begin-visual-freeze"')
  || !generatedBridgeSource.includes("bodyClone.querySelectorAll")
  || !generatedBridgeSource.includes('event.data?.type === "vcc:confirm-runtime-revision"')
  || !generatedBridgeSource.includes('event.data?.type === "vcc:set-initial-runtime-revision"')
  || !generatedBridgeSource.includes("function syncInteractionModeStyle()")
  || !generatedBridgeSource.includes('interactionStyle.textContent = \'::selection{background:transparent!important;color:inherit!important}\';')
  || !generatedBridgeSource.includes('interactionStyle.disabled = interactionMode !== "edit";')
  || !generatedBridgeSource.includes('interactionMode = event.data.mode === "interact" ? "interact" : "edit";\n      syncInteractionModeStyle();')
  || generatedBridgeSource.includes("setDocumentDataset(\"vccInteractionMode\"")
  || generatedBridgeSource.includes("data-vcc-interaction-mode")
  || generatedBridgeSource.includes("match(/[d.]+/g)")
  || !generatedBridgeSource.includes("backgroundColor: normalizeCssColorToHex(computed.backgroundColor)")
  || !generatedBridgeSource.includes("color: normalizeCssColorToHex(computed.color)")
  || !generatedBridgeSource.includes('event.data?.type === "vcc:commit-style-preview"')
  || !generatedBridgeSource.includes('event.data?.type === "vcc:cancel-style-preview"')
  || !generatedBridgeSource.includes("createStylePreviewSessionController")
  || !generatedBridgeSource.includes("stylePreviewSessions.owns")
  || !generatedBridgeSource.includes("stylePreviewSessions.settle")
  || !generatedBridgeSource.includes("stylePreviewSessions.cancel")
  || !generatedBridgeSource.includes("previewSessionId")
  || !generatedBridgeSource.includes("element.classList.contains(expectedToken)")
  || !generatedBridgeSource.includes("runtimeProperties(element)[property]")
  || !generatedBridgeSource.includes('post("vcc:style-preview-settled"')
  || !generatedBridgeSource.includes("function runtimeTextRanges(element)")
  || !generatedBridgeSource.includes("function runtimeTextRangeAtPoint(element, clientX, clientY)")
  || !generatedBridgeSource.includes("runtimeTextRanges: instance.runtimeTextRanges")
  || !generatedBridgeSource.includes("runtimeTextRange: runtimeTextRangeAtPoint")
  || !generatedBridgeSource.includes("function runtimeReadOnlySources(element, targetKind)")
  || !generatedBridgeSource.includes("typography: textTarget")
  || !generatedBridgeSource.includes("accessibleName: textTarget ? null : accessibleNameSource(element)")
  || !generatedBridgeSource.includes("function typographyEvidence(element)")
  || !generatedBridgeSource.includes("function typographySource(element, field, property, sourceEvidence, computedField = field)")
  || !generatedBridgeSource.includes('property.startsWith("font-") || property === "line-height"')
  || !generatedBridgeSource.includes("textDecoration: computed.textDecorationLine")
  || !generatedBridgeSource.includes("textTransform: computed.textTransform")
  || !generatedBridgeSource.includes("whiteSpace: computed.whiteSpace")
  || !generatedBridgeSource.includes('"propagated-from-ancestor"')
  || !generatedBridgeSource.includes('property === "textDecoration" ? "textDecorationLine" : property')
  || !generatedBridgeSource.includes("if (actualValue == null) return false")
  || !generatedBridgeSource.includes("function accessibleNameSource(element)")
  || !generatedBridgeSource.includes('post("vcc:selection-readonly-sources"')
  || !generatedBridgeSource.includes('["element", "text"].includes(selectedSelectionTarget?.targetKind)')
  || !generatedBridgeSource.includes("function textRangeRect(element, identity)")
  || !generatedBridgeSource.includes('targetKind: selectionTarget?.targetKind || "element"')
  || !generatedBridgeSource.includes("vccGeometryHandle")
  || !generatedBridgeSource.includes('document.addEventListener("selectstart"')
  || !generatedBridgeSource.includes("function clearNativeTextSelection()")
  || generatedBridgeSource.includes("'[data-vcc-live-selected")
  || generatedBridgeSource.includes("element.dataset.vccLiveSelected")
) {
  throw new Error("The generated live Bridge must preserve CSS color normalization, runtime TextTarget ranges and HMR-confirmed Preview settlement.");
}
const readOnlySourcePayload = generatedBridgeSource.match(
  /post\("vcc:selection-readonly-sources", \{[\s\S]*?sources: runtimeReadOnlySources\(element, selectedSelectionTarget\.targetKind\),[\s\S]*?\}\);/,
)?.[0] || "";
if (
  !readOnlySourcePayload
  || !readOnlySourcePayload.includes("elementId: selectedId")
  || !readOnlySourcePayload.includes("runtimeId: runtimeId(element)")
  || !readOnlySourcePayload.includes("targetId: selectedSelectionTarget.targetId")
  || !readOnlySourcePayload.includes("targetKind: selectedSelectionTarget.targetKind")
  || /selectorText|styleSheets|outerHTML|innerHTML|className|textContent/.test(readOnlySourcePayload)
) {
  throw new Error("TextTarget read-only source payload must stay lazy, serializable, selection-scoped, and free of DOM/style source snapshots.");
}
if (
  !generatedBridgeSource.includes("function startGeometryObservers()")
  || !generatedBridgeSource.includes("document.documentElement || document.body")
  || generatedBridgeSource.includes(".observe(document.documentElement")
) {
  throw new Error("The generated live Bridge must defer DOM observers until a document root exists.");
}

const selectedRuntimePath = [
  { elementId: "row", instanceIndex: 1, instanceCount: 3, runtimeId: "desktop:17", stableKey: "row-2" },
  { elementId: "label", instanceIndex: 1, instanceCount: 3, runtimeId: "desktop:18", stableKey: "row-2" },
];
if (
  !runtimeInstancePathMatches([
    { elementId: "row", instanceIndex: 1, instanceCount: 3, runtimeId: "mobile:4", stableKey: "row-2" },
    { elementId: "label", instanceIndex: 1, instanceCount: 3, runtimeId: "mobile:5", stableKey: "row-2" },
  ], selectedRuntimePath)
  || runtimeInstancePathMatches([
    { elementId: "row", instanceIndex: 1, instanceCount: 3, runtimeId: "mobile:7", stableKey: "row-3" },
    { elementId: "label", instanceIndex: 1, instanceCount: 3, runtimeId: "mobile:8", stableKey: "row-3" },
  ], selectedRuntimePath)
) {
  throw new Error("Cross-frame runtime-path matching must ignore frame-local runtime IDs and preserve stable data keys.");
}
const runtimeTextRanges = runtimeTextRangesFromChildNodes([
  { nodeType: 3, nodeValue: "   " },
  { nodeType: 1, nodeValue: null },
  { nodeType: 3, nodeValue: " Before " },
  { nodeType: 3, nodeValue: "After" },
]);
if (
  runtimeTextRanges.length !== 2
  || runtimeTextRanges[0].directTextIndex !== 0
  || runtimeTextRanges[0].textNodeIndex !== 2
  || runtimeTextRanges[0].startOffset !== 1
  || runtimeTextRanges[0].endOffset !== 7
  || runtimeTextRanges[0].text !== "Before"
  || runtimeTextRanges[1].directTextIndex !== 1
) {
  throw new Error(`Runtime text ranges must preserve direct text identity and raw DOM offsets: ${JSON.stringify(runtimeTextRanges)}`);
}

const stylePreviewSessions = createStylePreviewSessionController();
const previewInstances = [
  {
    runtimeId: "frame:old-target",
    runtimePath: [{ elementId: "row", instanceIndex: 0, instanceCount: 2 }],
    style: { paddingTop: "" },
  },
  {
    runtimeId: "frame:sibling",
    runtimePath: [{ elementId: "row", instanceIndex: 1, instanceCount: 2 }],
    style: { paddingTop: "12px" },
  },
  {
    runtimeId: "frame:new-target",
    runtimePath: [{ elementId: "other", instanceIndex: 0, instanceCount: 1 }],
    style: { paddingTop: "20px" },
  },
];
const previewMessageTargets = (message) => previewInstances.filter((instance) => (
  instance.runtimeId === message.runtimeId
  || runtimeInstancePathMatches(instance.runtimePath, message.runtimePath)
));
const dispatchStylePreviewMessage = (message, { hmrConfirmed = false } = {}) => {
  const targets = previewMessageTargets(message);
  if (message.type === "vcc:preview-style") {
    targets.forEach((element) => stylePreviewSessions.begin(
      element,
      message.property,
      message.previewSessionId,
      message.value,
    ));
  }
  if (message.type === "vcc:cancel-style-preview" || (
    message.type === "vcc:commit-style-preview" && hmrConfirmed
  )) {
    targets.forEach((element) => (
      message.type === "vcc:cancel-style-preview"
        ? stylePreviewSessions.cancel(element, message.property, message.previewSessionId)
        : stylePreviewSessions.settle(element, message.property, message.previewSessionId)
    ));
  }
};
const frozenOldPreview = {
  elementId: "row",
  runtimeId: "frame:old-target",
  runtimePath: previewInstances[0].runtimePath,
  property: "paddingTop",
  previewSessionId: "preview-old-success",
};
dispatchStylePreviewMessage({
  ...frozenOldPreview,
  type: "vcc:preview-style",
  value: "32px",
});
dispatchStylePreviewMessage({
  ...frozenOldPreview,
  type: "vcc:commit-style-preview",
}, { hmrConfirmed: true });
if (
  previewInstances[0].style.paddingTop !== ""
  || previewInstances[1].style.paddingTop !== "12px"
  || previewInstances[2].style.paddingTop !== "20px"
) {
  throw new Error("A frozen successful Preview settlement must clear only the original runtime instance after selection changes.");
}
const frozenFailedPreview = {
  ...frozenOldPreview,
  previewSessionId: "preview-old-failure",
};
dispatchStylePreviewMessage({
  ...frozenFailedPreview,
  type: "vcc:preview-style",
  value: "40px",
});
dispatchStylePreviewMessage({
  type: "vcc:preview-style",
  elementId: "other",
  runtimeId: "frame:new-target",
  runtimePath: previewInstances[2].runtimePath,
  property: "paddingTop",
  previewSessionId: "preview-new-target",
  value: "56px",
});
dispatchStylePreviewMessage({
  ...frozenFailedPreview,
  type: "vcc:cancel-style-preview",
});
if (
  previewInstances[0].style.paddingTop !== ""
  || previewInstances[1].style.paddingTop !== "12px"
  || previewInstances[2].style.paddingTop !== "56px"
) {
  throw new Error("A frozen failed Preview cancel must clear only the original runtime instance and preserve the new target and sibling.");
}
const requiredPreviewStyleProperties = [
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "borderRadius",
  "gap",
  "rowGap",
  "columnGap",
  "backgroundColor",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "color",
  "textAlign",
  "textDecoration",
  "textTransform",
  "whiteSpace",
  "alignItems",
  "justifyContent",
];
if (
  PREVIEW_STYLE_PROPERTY_NAMES.length !== requiredPreviewStyleProperties.length
  || requiredPreviewStyleProperties.some((property) => (
    !PREVIEW_STYLE_PROPERTY_NAMES.includes(property)
  ))
) {
  throw new Error(`Fixture and Live Preview must share the complete property contract: ${JSON.stringify(PREVIEW_STYLE_PROPERTY_NAMES)}`);
}
const fixturePreviewSessions = createStylePreviewSessionController();
const fixtureCard = { style: { borderRadius: "8px" } };
const fixtureSibling = { style: { borderRadius: "6px" } };
fixturePreviewSessions.begin(fixtureCard, "borderRadius", "fixture-session-a", "12px");
if (
  fixtureCard.style.borderRadius !== "12px"
  || fixtureSibling.style.borderRadius !== "6px"
) {
  throw new Error("Fixture borderRadius Preview must visibly change only the selected instance inline style.");
}
if (!fixturePreviewSessions.adopt(
  fixtureCard,
  "borderRadius",
  "fixture-session-a",
  "12px",
)) {
  throw new Error("Fixture source synchronization must adopt the committed Preview session.");
}
fixturePreviewSessions.begin(fixtureCard, "borderRadius", "fixture-session-b", "16px");
fixturePreviewSessions.cancel(fixtureCard, "borderRadius", "fixture-session-b");
if (
  fixtureCard.style.borderRadius !== "12px"
  || fixtureSibling.style.borderRadius !== "6px"
) {
  throw new Error("Fixture Commit 8→12, Preview 16, then cancel must restore 12 without changing the sibling.");
}
const decoratedText = {
  style: {
    textDecoration: "underline wavy rgb(255, 0, 0) 2px",
    textDecorationLine: "underline",
  },
};
fixturePreviewSessions.begin(
  decoratedText,
  "textDecoration",
  "fixture-decoration-line",
  "line-through",
  "textDecorationLine",
);
if (
  decoratedText.style.textDecorationLine !== "line-through"
  || decoratedText.style.textDecoration !== "underline wavy rgb(255, 0, 0) 2px"
) {
  throw new Error("Text-decoration Preview must update only textDecorationLine without resetting style, color, or thickness.");
}
fixturePreviewSessions.cancel(
  decoratedText,
  "textDecoration",
  "fixture-decoration-line",
);
if (
  decoratedText.style.textDecorationLine !== "underline"
  || decoratedText.style.textDecoration !== "underline wavy rgb(255, 0, 0) 2px"
) {
  throw new Error("Text-decoration cancel must restore only the line baseline.");
}
if (
  geometryRectDelta(
    { left: 10, top: 20, right: 110, bottom: 70, width: 100, height: 50 },
    { left: 10.5, top: 19.5, right: 110.5, bottom: 70.5, width: 100, height: 51 },
  ) > 1
  || geometryModifierState({ altKey: true, metaKey: false, ctrlKey: false }).nestedMeasurePressed
  || !geometryModifierState({ altKey: true, metaKey: true, ctrlKey: false }).nestedMeasurePressed
  || !geometryModifierState({ altKey: true, metaKey: false, ctrlKey: true }).nestedMeasurePressed
  || geometryModifierState({ altKey: false, metaKey: true, ctrlKey: true }).measurePressed
) {
  throw new Error("Canvas Geometry precision or macOS/Windows measurement modifier semantics regressed.");
}
const gridRects = [
  { left: 0, right: 40, top: 0, bottom: 30 },
  { left: 52, right: 92, top: 0, bottom: 30 },
  { left: 0, right: 40, top: 38, bottom: 68 },
  { left: 52, right: 92, top: 38, bottom: 68 },
];
if (
  JSON.stringify(geometryGapPairs(gridRects, false)) !== JSON.stringify([[0, 1], [2, 3]])
  || JSON.stringify(geometryGapPairs(gridRects, true)) !== JSON.stringify([[0, 2], [1, 3]])
) {
  throw new Error("Canvas Geometry must distinguish grid row and column gaps.");
}

function fixtureSource(label = "Test") {
  return `export function Card() {
  return (
    <article data-vcc-id="card" className="relative p-4 rounded-lg border border-slate-200 bg-white shadow-sm">
      <span data-vcc-id="badge" className="absolute right-4 top-4 rounded-full bg-emerald-600">Live</span>
      <div data-vcc-id="content" className="flex flex-col gap-4">
        <h2 data-vcc-id="title" className="text-xl font-semibold text-slate-900">${label}</h2>
        <div data-vcc-id="actions" className="flex items-center gap-3">
          <button data-vcc-id="primaryAction" className="px-4 py-2 rounded-lg bg-emerald-600 text-white">Save</button>
          <a data-vcc-id="docsLink" href="/docs" target="_self" rel="noopener" className="px-4 py-2 rounded-lg text-slate-700">Docs</a>
        </div>
      </div>
    </article>
  );
}
`;
}

await writeFile(fixturePath, fixtureSource(), "utf8");
const runtime = await startVisualCodeCanvasBrowser({ projectDir: root, port: 0 });
const selectionTargetModuleResponse = await fetch(new URL("/selection-targets.js", runtime.url));
const selectionTargetModuleSource = await selectionTargetModuleResponse.text();
if (
  !selectionTargetModuleResponse.ok
  || !selectionTargetModuleSource.includes("export function propertyAppliesToSelectionTarget")
  || !selectionTargetModuleSource.includes("export function runtimePropertiesForRevision")
) {
  throw new Error("The browser server must serve the SelectionTarget module imported by app.js.");
}
const designLayerProjectionResponse = await fetch(new URL("/design-layer-projection.js", runtime.url));
const designLayerProjectionSource = await designLayerProjectionResponse.text();
if (
  !designLayerProjectionResponse.ok
  || !designLayerProjectionSource.includes("export function projectDesignLayers")
  || !designLayerProjectionSource.includes("merged-text-container")
) {
  throw new Error("The browser server must serve DesignLayerProjection/v1.");
}
const urlUtilsModuleResponse = await fetch(new URL("/url-utils.js", runtime.url));
const urlUtilsModuleSource = await urlUtilsModuleResponse.text();
if (
  !urlUtilsModuleResponse.ok
  || !urlUtilsModuleSource.includes("export function stripVccControlParams")
) {
  throw new Error("The browser server must serve the reserved control-parameter sanitizer imported by app.js.");
}
const visualFreezeLifecycleResponse = await fetch(new URL("/visual-freeze-lifecycle.js", runtime.url));
const visualFreezeLifecycleSource = await visualFreezeLifecycleResponse.text();
if (
  !visualFreezeLifecycleResponse.ok
  || !visualFreezeLifecycleSource.includes("export function createVisualFreezeMutex")
) {
  throw new Error("The browser server must serve the visual freeze lifecycle imported by app.js.");
}
const textStyleUtilityResponse = await fetch(new URL("/text-style-utilities.js", runtime.url));
const textStyleUtilitySource = await textStyleUtilityResponse.text();
if (
  !textStyleUtilityResponse.ok
  || !textStyleUtilitySource.includes("TEXT_ENUM_TAILWIND_TOKENS")
  || !textStyleUtilitySource.includes("staticClosedRangeTextStyleRestore")
) {
  throw new Error("The browser server must serve the shared exact text-style utility contract.");
}

const routeDiscoveryRoot = resolve(root, "route-discovery");
await Promise.all([
  resolve(routeDiscoveryRoot, "app"),
  resolve(routeDiscoveryRoot, "app/(marketing)/about"),
  resolve(routeDiscoveryRoot, "app/blog/[slug]"),
  resolve(routeDiscoveryRoot, "app/@modal/settings"),
].map((directory) => mkdir(directory, { recursive: true })));
await Promise.all([
  "app/page.tsx",
  "app/(marketing)/about/page.tsx",
  "app/blog/[slug]/page.tsx",
  "app/@modal/settings/page.tsx",
].map((sourcePath) => writeFile(resolve(routeDiscoveryRoot, sourcePath), "export default function Page() { return null; }\n", "utf8")));
const discoveredRoutes = await discoverNextAppPages(routeDiscoveryRoot);
if (
  JSON.stringify(discoveredRoutes.map((page) => page.route)) !== JSON.stringify(["/", "/about", "/settings", "/blog/[slug]"])
  || discoveredRoutes.find((page) => page.route === "/about")?.sourcePath !== "app/(marketing)/about/page.tsx"
  || discoveredRoutes.find((page) => page.route === "/blog/[slug]")?.navigable !== false
  || discoveredRoutes.find((page) => page.route === "/settings")?.navigable !== true
) {
  throw new Error(`Next.js App Router page discovery is invalid: ${JSON.stringify(discoveredRoutes)}`);
}

const instrumentedNextCommand = buildDevCommand(
  { id: "npm", command: "npm" },
  { id: "next", label: "Next.js", version: "^16.2.9" },
  3000,
  { instrumented: true, adapter: nextReactAdapter },
);
if (!instrumentedNextCommand.args.includes("--webpack")) {
  throw new Error("Instrumented Next.js 16 runtime must opt out of Turbopack for the shadow workspace.");
}

const instrumentedNext14Command = buildDevCommand(
  { id: "yarn", command: "yarn" },
  { id: "next", label: "Next.js", version: "14.2.3" },
  3001,
  { instrumented: true, adapter: nextReactAdapter },
);
if (instrumentedNext14Command.args.includes("--webpack")) {
  throw new Error("Next.js 14 already uses Webpack and must not receive the unsupported --webpack flag.");
}

async function json(path, options, expectedStatus = 200) {
  let requestOptions = options;
  if (
    options?.body
    && (path === "/api/style" || path === "/api/styles")
  ) {
    const requestBody = JSON.parse(options.body);
    const stateResponse = await fetch(new URL("/api/state", runtime.url));
    const state = await stateResponse.json();
    const withSelectionTarget = (update) => {
      if (update.selectionTarget) return update;
      const element = state.model?.elements?.find((candidate) => candidate.id === update.elementId);
      const targetKind = targetKindForProperty(update.property);
      const target = targetKind === "text"
        ? element?.selectionTargets?.texts?.[0] || element?.selectionTargets?.text || null
        : element?.selectionTargets?.element || null;
      if (!target) return update;
      const runtimeText = target.text ?? "runtime-probe";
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
              endOffset: Math.max(1, runtimeText.length),
              text: runtimeText,
            },
          } : {}),
        },
      };
    };
    if (Array.isArray(requestBody.updates)) {
      requestBody.updates = requestBody.updates.map(withSelectionTarget);
    } else {
      Object.assign(requestBody, withSelectionTarget(requestBody));
    }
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

async function rawJson(path, options) {
  const response = await fetch(new URL(path, runtime.url), {
    ...options,
    headers: { "Content-Type": "application/json" },
  });
  return {
    status: response.status,
    payload: await response.json(),
  };
}

async function waitForState(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await json("/api/state");
    if (predicate(state)) return state;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 60));
  }
  throw new Error("Timed out waiting for the live source mapping to rebuild.");
}

const duplicateSource = `export function Duplicate() {
  return <><main className="p-4">Same</main><main className="p-4">Same</main></>;
}`;

const componentDefinitionSource = `interface BadgeProps {
  children: React.ReactNode;
}

export const Badge = ({ children }: BadgeProps) => (
  <span className={\`inline-flex rounded-full\`}>{children}</span>
);
`;
const componentCallsiteSource = `export function Metrics() {
  return <><Badge color="error">9.05%</Badge><Badge color="success">11.01%</Badge></>;
}
`;
const componentCallsiteOverride = updateComponentCallsiteStyleSources({
  definitionSource: componentDefinitionSource,
  callsiteSource: componentCallsiteSource,
  componentName: "Badge",
  definitionRootSourceStart: componentDefinitionSource.indexOf("<span"),
  callsiteSourceStart: componentCallsiteSource.indexOf("<Badge"),
  definitionSourcePath: "src/Badge.tsx",
  callsiteSourcePath: "src/Metrics.tsx",
  callsiteSourceId: "src/Metrics.tsx:1:10",
  elementId: "badge-root",
  property: "fontSize",
  value: 20,
});
if (
  !componentCallsiteOverride.definitionSource.includes("className?: string;")
  || !componentCallsiteOverride.definitionSource.includes("{ children, className }")
  || !componentCallsiteOverride.definitionSource.includes('${className ?? ""}')
  || !componentCallsiteOverride.callsiteSource.includes('<Badge className="text-xl" color="error">9.05%</Badge>')
  || componentCallsiteOverride.callsiteSource.includes('<Badge className="text-xl" color="success">11.01%</Badge>')
  || componentCallsiteOverride.instanceOverride?.strategy !== "component-callsite-class"
) {
  throw new Error(`Component callsite instance override is invalid: ${JSON.stringify(componentCallsiteOverride)}`);
}
const componentResponsiveRangeOverride = updateComponentCallsiteStyleSources({
  definitionSource: componentDefinitionSource,
  callsiteSource: componentCallsiteSource,
  componentName: "Badge",
  definitionRootSourceStart: componentDefinitionSource.indexOf("<span"),
  callsiteSourceStart: componentCallsiteSource.indexOf("<Badge"),
  definitionSourcePath: "src/Badge.tsx",
  callsiteSourcePath: "src/Metrics.tsx",
  callsiteSourceId: "src/Metrics.tsx:1:10",
  elementId: "badge-root",
  updates: [
    { property: "fontSize", value: 20, breakpoint: "xl" },
    { property: "fontSize", value: 16, breakpoint: "2xl" },
  ],
});
if (
  !componentResponsiveRangeOverride.callsiteSource.includes('className="xl:text-xl 2xl:text-base"')
  || componentResponsiveRangeOverride.changes?.length !== 2
  || componentResponsiveRangeOverride.changes[0]?.afterToken !== "xl:text-xl"
  || componentResponsiveRangeOverride.changes[1]?.afterToken !== "2xl:text-base"
) {
  throw new Error("Component callsite closed responsive-range transaction is invalid.");
}
const sameFileComponentSource = `${componentDefinitionSource}\n${componentCallsiteSource}`;
const sameFileResponsiveRangeOverride = updateComponentCallsiteStyleSources({
  definitionSource: sameFileComponentSource,
  callsiteSource: sameFileComponentSource,
  componentName: "Badge",
  definitionRootSourceStart: sameFileComponentSource.indexOf("<span"),
  callsiteSourceStart: sameFileComponentSource.indexOf("<Badge"),
  definitionSourcePath: "src/Metrics.tsx",
  callsiteSourcePath: "src/Metrics.tsx",
  callsiteSourceId: "src/Metrics.tsx:8:10",
  elementId: "badge-root",
  updates: [
    { property: "fontSize", value: 20, breakpoint: "xl" },
    { property: "fontSize", value: 16, breakpoint: "2xl" },
  ],
});
if (
  sameFileResponsiveRangeOverride.definitionSource !== sameFileResponsiveRangeOverride.callsiteSource
  || !sameFileResponsiveRangeOverride.callsiteSource.includes('className="xl:text-xl 2xl:text-base"')
  || !sameFileResponsiveRangeOverride.callsiteSource.includes("className?: string;")
) {
  throw new Error("Same-file component callsite closed responsive-range transaction is invalid.");
}
const duplicateLiveModel = parseLiveSourceModel(duplicateSource, { relativePath: "src/Duplicate.tsx" });
if (
  duplicateLiveModel.elements.length !== 2
  || new Set(duplicateLiveModel.elements.map((element) => element.authorNodeId)).size !== 2
  || duplicateLiveModel.elements.some((element) => (
    element.identityVersion !== "AuthorNodeIdentity/v2"
    || element.locatorStatus !== "stable"
    || !element.editable
    || element.semanticMatchCount !== 2
  ))
) {
  throw new Error("AuthorNodeIdentity v2 must distinguish structurally identical authored JSX nodes.");
}
const firstDuplicate = duplicateLiveModel.elements[0];
const duplicateWrite = updateLiveStyleSource(duplicateSource, {
  elementId: firstDuplicate.id,
  property: "paddingTop",
  value: 5,
  relativePath: "src/Duplicate.tsx",
});
const duplicateAfterWrite = parseLiveSourceModel(duplicateWrite.source, { relativePath: "src/Duplicate.tsx" });
if (
  !duplicateWrite.changed
  || !duplicateWrite.source.includes('<main className="p-4 pt-[5px]">Same</main><main className="p-4">Same</main>')
  || duplicateAfterWrite.elements[0]?.id !== firstDuplicate.id
  || duplicateAfterWrite.elements[0]?.authorNodeId !== firstDuplicate.authorNodeId
  || duplicateAfterWrite.elements.some((element) => element.locatorStatus !== "stable")
) {
  throw new Error("AuthorNodeIdentity v2 must survive a local deterministic source write without crossing into its sibling.");
}

const textBoundarySource = `export function TextBoundaries({ name, active, t }) {
  return <>
    <h1 aria-label="Static text">Static headline</h1>
    <p aria-label="String expression">{"Static expression"}</p>
    <p aria-label="Multiple text">First{"Second"}</p>
    <p aria-label="Interpolation">Hello {name}</p>
    <p aria-label="Conditional">{active ? "Enabled" : "Disabled"}</p>
    <p aria-label="I18n call">{t("headline")}</p>
    <p aria-label="Runtime data">{name}</p>
    <p aria-label="Nested text"><strong>Nested</strong></p>
  </>;
}`;
const textBoundaryModel = parseLiveSourceModel(textBoundarySource, { relativePath: "src/TextBoundaries.tsx" });
const textBoundaryElement = (label) => textBoundaryModel.elements.find((element) => element.sourceSnippet.includes(`aria-label="${label}"`));
const staticTextElement = textBoundaryElement("Static text");
const stringExpressionElement = textBoundaryElement("String expression");
const multipleTextElement = textBoundaryElement("Multiple text");
const interpolationElement = textBoundaryElement("Interpolation");
const conditionalTextElement = textBoundaryElement("Conditional");
const i18nTextElement = textBoundaryElement("I18n call");
const runtimeTextElement = textBoundaryElement("Runtime data");
const nestedTextElement = textBoundaryElement("Nested text");
if (
  !staticTextElement?.editableProperties.includes("textContent")
  || staticTextElement.className !== null
  || staticTextElement.propertyOwners?.textContent?.tokenSource !== "jsx-static-text"
  || !stringExpressionElement?.editableProperties.includes("textContent")
  || multipleTextElement?.propertyReadOnlyReasons?.textContent?.code !== "UNSUPPORTED_ADAPTER"
  || interpolationElement?.propertyReadOnlyReasons?.textContent?.code !== "DYNAMIC_EXPRESSION"
  || conditionalTextElement?.propertyReadOnlyReasons?.textContent?.code !== "DYNAMIC_EXPRESSION"
  || i18nTextElement?.propertyReadOnlyReasons?.textContent?.code !== "DYNAMIC_EXPRESSION"
  || runtimeTextElement?.propertyReadOnlyReasons?.textContent?.code !== "DYNAMIC_EXPRESSION"
  || nestedTextElement?.propertyReadOnlyReasons?.textContent?.code !== "UNSUPPORTED_ADAPTER"
) {
  throw new Error("M3-A1 static text eligibility or structured read-only boundaries are incomplete.");
}
const staticTextUpdate = updateLiveStyleSource(textBoundarySource, {
  elementId: staticTextElement.id,
  property: "textContent",
  value: "Updated <headline>",
  relativePath: "src/TextBoundaries.tsx",
});
const staticTextUpdatedModel = parseLiveSourceModel(staticTextUpdate.source, { relativePath: "src/TextBoundaries.tsx" });
const staticTextUpdatedElement = staticTextUpdatedModel.elements.find((element) => element.sourceSnippet.includes('aria-label="Static text"'));
if (
  !staticTextUpdate.source.includes("Updated &lt;headline&gt;")
  || staticTextUpdatedElement?.id !== staticTextElement.id
  || staticTextUpdatedElement?.locatorFingerprint !== staticTextElement.locatorFingerprint
) {
  throw new Error("A direct JSX text write must preserve the stable locator while escaping JSX syntax.");
}
const stringExpressionUpdate = updateLiveStyleSource(textBoundarySource, {
  elementId: stringExpressionElement.id,
  property: "textContent",
  value: 'Updated "expression"',
  relativePath: "src/TextBoundaries.tsx",
});
if (!stringExpressionUpdate.source.includes('{"Updated \\"expression\\""}')) {
  throw new Error("A JSX string expression write must preserve the expression container.");
}
let responsiveTextError = null;
try {
  updateLiveStyleSource(textBoundarySource, {
    elementId: staticTextElement.id,
    property: "textContent",
    value: "Responsive copy",
    breakpoint: "lg",
    relativePath: "src/TextBoundaries.tsx",
  });
} catch (error) {
  responsiveTextError = error;
}
if (!responsiveTextError?.message.includes("只属于 Base")) {
  throw new Error("M3-A1 text writes must reject responsive copies.");
}

const provenanceSource = `const series = [75.55];
const options = { type: "radialBar", color: "blue" };
function Badge({ children }) { return <span>{children}</span>; }
function Chart() { return <svg><text>runtime</text></svg>; }
export function ProvenanceProbe() {
  return <main>
    <Badge color="error">9.05%</Badge>
    <div><Chart series={series} options={options} height={330} /></div>
  </main>;
}`;
const provenanceModel = parseLiveSourceModel(provenanceSource, { relativePath: "src/ProvenanceProbe.tsx" });
const badgeUsage = provenanceModel.componentUsages.find((usage) => usage.componentName === "Badge");
const chartUsage = provenanceModel.componentUsages.find((usage) => usage.componentName === "Chart");
const badgeDefinitionElement = provenanceModel.elements.find((element) => element.componentName === "Badge");
const chartSeriesOrigin = chartUsage?.propValues.find((entry) => entry.name === "series")?.origin;
const chartOptionsOrigin = chartUsage?.propValues.find((entry) => entry.name === "options")?.origin;
if (
  badgeUsage?.childValues[0]?.kind !== "jsx-static-text"
  || badgeUsage.childValues[0].valuePreview !== "9.05%"
  || badgeUsage.propValues.find((entry) => entry.name === "color")?.origin.kind !== "jsx-static-prop"
  || badgeDefinitionElement?.renderedValueOrigin?.kind !== "component-input"
  || badgeDefinitionElement.renderedValueOrigin.via !== "children"
  || chartSeriesOrigin?.kind !== "local-array"
  || chartSeriesOrigin.valuePreview !== "[75.55]"
  || !chartSeriesOrigin.chain.some((step) => step.kind === "local-declaration")
  || chartOptionsOrigin?.kind !== "local-object"
  || chartUsage.propValues.find((entry) => entry.name === "height")?.origin.valuePreview !== "330"
) {
  throw new Error(`Value provenance classification is incomplete: ${JSON.stringify({ badgeUsage, badgeDefinitionElement, chartUsage })}`);
}

const staticListTextSource = `const primaryItems = [
  { id: "dashboard", name: "Dashboard" },
  { id: "forms", name: "Forms" },
];
const secondaryItems = [{ id: "charts", name: "Charts" }];
export function StaticListText() {
  const renderItems = (items) => (
    <ul>{items.map((item) => <li key={item.id} className={\`menu-item-text p-4\`}>{item.name}</li>)}</ul>
  );
  return <>{renderItems(primaryItems)}{renderItems(secondaryItems)}</>;
}`;
const staticListTextModel = parseLiveSourceModel(staticListTextSource, { relativePath: "src/StaticListText.tsx" });
const instrumentedStaticListText = instrumentLiveSource(staticListTextSource, { relativePath: "src/StaticListText.tsx" });
const staticListTextElement = staticListTextModel.elements.find((element) => element.tag === "li");
if (
  staticListTextElement?.locatorStatus !== "stable"
  || staticListTextElement.className !== "menu-item-text p-4"
  || staticListTextElement.textSourceKind !== "jsx-static-data"
  || staticListTextElement.textDataBinding?.candidateCount !== 3
  || staticListTextElement.repeatStyleBinding?.stableKeyEvidence?.propertyName !== "id"
  || staticListTextElement.repeatStyleBinding.candidates[0]?.stableKey !== "dashboard"
  || !instrumentedStaticListText.source.includes("data-vcc-repeat-key={String(item.id)}")
  || staticListTextElement.propertyOwners?.textContent?.tokenSource !== "jsx-static-data"
  || !staticListTextElement.editableProperties.includes("textContent")
  || !staticListTextElement.editableProperties.includes("paddingTop")
) {
  throw new Error("Static local list text or expression-free template className was not recognized safely.");
}
const staticListTextUpdate = updateLiveStyleSource(staticListTextSource, {
  elementId: staticListTextElement.id,
  property: "textContent",
  runtimeValue: "Dashboard",
  runtimeInstancePath: [{
    elementId: staticListTextElement.textDataBinding.repeatRootElementId,
    instanceIndex: 0,
    instanceCount: 3,
    runtimeValue: "Dashboard",
  }],
  value: "Overview",
  relativePath: "src/StaticListText.tsx",
});
if (
  !staticListTextUpdate.source.includes('name: "Overview"')
  || staticListTextUpdate.beforeToken !== "Dashboard"
  || staticListTextUpdate.afterToken !== "Overview"
) {
  throw new Error("Static local list text did not update the unique array string field.");
}
let missingRuntimeTextError = null;
try {
  updateLiveStyleSource(staticListTextSource, {
    elementId: staticListTextElement.id,
    property: "textContent",
    value: "Overview",
    relativePath: "src/StaticListText.tsx",
  });
} catch (error) {
  missingRuntimeTextError = error;
}
const duplicateListTextSource = staticListTextSource.replace('name: "Charts"', 'name: "Dashboard"');
const duplicateListTextModel = parseLiveSourceModel(duplicateListTextSource, { relativePath: "src/StaticListText.tsx" });
const duplicateListTextElement = duplicateListTextModel.elements.find((element) => element.tag === "li");
const duplicateListTextUpdate = updateLiveStyleSource(duplicateListTextSource, {
  elementId: duplicateListTextElement.id,
  property: "textContent",
  runtimeValue: "Dashboard",
  runtimeInstancePath: [{
    elementId: duplicateListTextElement.textDataBinding.repeatRootElementId,
    instanceIndex: 2,
    instanceCount: 3,
    runtimeValue: "Dashboard",
  }],
  value: "Secondary Overview",
  relativePath: "src/StaticListText.tsx",
});
let staleRuntimePathError = null;
try {
  updateLiveStyleSource(duplicateListTextSource, {
    elementId: duplicateListTextElement.id,
    property: "textContent",
    runtimeValue: "Dashboard",
    runtimeInstancePath: [{
      elementId: duplicateListTextElement.textDataBinding.repeatRootElementId,
      instanceIndex: 1,
      instanceCount: 3,
      runtimeValue: "Dashboard",
    }],
    value: "Wrong Target",
    relativePath: "src/StaticListText.tsx",
  });
} catch (error) {
  staleRuntimePathError = error;
}
if (
  missingRuntimeTextError?.code !== "BOUNDARY_UNSUPPORTED"
  || staleRuntimePathError?.code !== "BOUNDARY_UNSUPPORTED"
  || !duplicateListTextUpdate.source.includes('name: "Secondary Overview"')
  || duplicateListTextUpdate.repeatTarget?.candidateIndex !== 2
) {
  throw new Error("Static list text must use the repeat-root instance path, support duplicate values, and reject stale instance paths.");
}

for (const [label, repeatMarkup] of [
  ["component", "<Row key={item.id}><p>{item.name}</p><button className=\"px-2\">Open</button></Row>"],
  ["fragment", "<React.Fragment key={item.id}><p>{item.name}</p><button className=\"px-2\">Open</button></React.Fragment>"],
]) {
  const source = `const items = [{ id: "one", name: "One" }, { id: "two", name: "Two" }];
export function RepeatProbe() {
  return <section>{items.map((item) => (${repeatMarkup}))}</section>;
}`;
  const model = parseLiveSourceModel(source, { relativePath: `src/Repeat-${label}.tsx` });
  const button = model.elements.find((element) => element.tag === "button");
  if (
    button?.repeatStyleBinding?.candidateCount !== 2
    || button.repeatStyleBinding.repeatRootElementId !== button.id
    || button.repeatStyleBinding.stableKeyEvidence?.protocol !== "StableRepeatKeyEvidence/v1"
    || button.repeatStyleBinding.candidates[1]?.stableKey !== "two"
  ) {
    throw new Error(`${label} repeat roots did not propagate a current-instance style identity to descendants.`);
  }
  const update = updateLiveStyleSource(source, {
    elementId: button.id,
    property: "fontSize",
    runtimeInstancePath: [{
      elementId: button.repeatStyleBinding.repeatRootElementId,
      instanceIndex: 1,
      instanceCount: 2,
      runtimeValue: "Open",
      stableKey: "two",
    }],
    value: 20,
    relativePath: `src/Repeat-${label}.tsx`,
  });
  const reparsed = parseLiveSourceModel(update.source, { relativePath: `src/Repeat-${label}.tsx` });
  const reparsedButton = reparsed.elements.find((element) => element.tag === "button");
  if (
    !update.instanceOverride
    || !update.source.includes("new WeakMap<object, string>")
    || !update.source.includes("items[1]")
    || !update.source.includes(".get(item)")
    || reparsedButton?.instanceOverrideName !== update.source.match(/const\s+(__vccInstanceStyles_[A-Za-z0-9_]+)/)?.[1]
  ) {
    throw new Error(`${label} repeat-root styles did not create a parseable current-data-item override.`);
  }
}

const unkeyedRepeatSource = `const items = [{ name: "One" }, { name: "Two" }];
export function UnkeyedRepeatProbe() {
  return <section>{items.map((item) => <div><p>{item.name}</p><button className="px-2">Open</button></div>)}</section>;
}`;
const unkeyedRepeatModel = parseLiveSourceModel(unkeyedRepeatSource, { relativePath: "src/UnkeyedRepeat.tsx" });
const unkeyedRepeatButton = unkeyedRepeatModel.elements.find((element) => element.tag === "button");
if (
  unkeyedRepeatButton?.repeatStyleBinding?.stableKeyEvidence !== null
  || unkeyedRepeatButton?.editableProperties.includes("fontSize")
  || unkeyedRepeatButton?.propertyBoundaryDecisions?.fontSize?.result !== "SAFETY_BLOCKED"
) {
  throw new Error("Unkeyed repeated descendants must remain SAFETY_BLOCKED for instance style writes.");
}

const hrefBoundarySource = `export function HrefBoundaries({ path }) {
  return <>
    <a aria-label="Static href" href="/docs">Docs</a>
    <a aria-label="String href" href={"/about"}>About</a>
    <a aria-label="Dynamic href" href={path}>Dynamic</a>
    <a aria-label="Template href" href={\`/docs/\${path}\`}>Template</a>
    <a aria-label="Missing href">Missing</a>
    <Link href="/component-link">Component Link</Link>
  </>;
}`;
const hrefBoundaryModel = parseLiveSourceModel(hrefBoundarySource, { relativePath: "src/HrefBoundaries.tsx" });
const hrefBoundaryElement = (label) => hrefBoundaryModel.elements.find((element) => element.sourceSnippet.includes(`aria-label="${label}"`));
const staticHrefElement = hrefBoundaryElement("Static href");
const stringHrefElement = hrefBoundaryElement("String href");
const dynamicHrefElement = hrefBoundaryElement("Dynamic href");
const templateHrefElement = hrefBoundaryElement("Template href");
const missingHrefElement = hrefBoundaryElement("Missing href");
if (
  !staticHrefElement?.editableProperties.includes("href")
  || staticHrefElement.propertyOwners?.href?.tokenSource !== "jsx-static-attribute"
  || staticHrefElement.writeTargets?.href
  || !stringHrefElement?.editableProperties.includes("href")
  || dynamicHrefElement?.propertyReadOnlyReasons?.href?.code !== "DYNAMIC_EXPRESSION"
  || templateHrefElement?.propertyReadOnlyReasons?.href?.code !== "DYNAMIC_EXPRESSION"
  || missingHrefElement?.properties.href
  || hrefBoundaryModel.elements.some((element) => element.tag === "Link")
) {
  throw new Error("M3-A2 static href eligibility or structured read-only boundaries are incomplete.");
}
const staticHrefUpdate = updateLiveStyleSource(hrefBoundarySource, {
  elementId: staticHrefElement.id,
  property: "href",
  value: "/guides?tab=canvas&mode=edit",
  relativePath: "src/HrefBoundaries.tsx",
});
const staticHrefUpdatedModel = parseLiveSourceModel(staticHrefUpdate.source, { relativePath: "src/HrefBoundaries.tsx" });
const staticHrefUpdatedElement = staticHrefUpdatedModel.elements.find((element) => element.sourceSnippet.includes('aria-label="Static href"'));
if (
  !staticHrefUpdate.source.includes('href="/guides?tab=canvas&amp;mode=edit"')
  || staticHrefUpdatedElement?.id !== staticHrefElement.id
  || staticHrefUpdatedElement?.locatorFingerprint !== staticHrefElement.locatorFingerprint
) {
  throw new Error("A static href write must preserve the stable locator while escaping JSX attribute syntax.");
}
const stringHrefUpdate = updateLiveStyleSource(hrefBoundarySource, {
  elementId: stringHrefElement.id,
  property: "href",
  value: "https://example.com/docs",
  relativePath: "src/HrefBoundaries.tsx",
});
if (!stringHrefUpdate.source.includes('href={"https://example.com/docs"}')) {
  throw new Error("A JSX href string expression write must preserve the expression container.");
}
for (const unsafeHref of ["javascript:alert(1)", "data:text/html,unsafe", "//example.com/path", "/bad path"]) {
  let unsafeHrefError = null;
  try {
    updateLiveStyleSource(hrefBoundarySource, {
      elementId: staticHrefElement.id,
      property: "href",
      value: unsafeHref,
      relativePath: "src/HrefBoundaries.tsx",
    });
  } catch (error) {
    unsafeHrefError = error;
  }
  if (!unsafeHrefError) throw new Error(`Unsafe href was not rejected: ${unsafeHref}`);
}
let responsiveHrefError = null;
try {
  updateLiveStyleSource(hrefBoundarySource, {
    elementId: staticHrefElement.id,
    property: "href",
    value: "/responsive-link",
    breakpoint: "lg",
    relativePath: "src/HrefBoundaries.tsx",
  });
} catch (error) {
  responsiveHrefError = error;
}
if (!responsiveHrefError?.message.includes("只属于 Base")) {
  throw new Error("M3-A2 href writes must reject responsive copies.");
}

const targetBoundarySource = `export function TargetBoundaries({ target }) {
  return <>
    <a aria-label="Static target" href="/docs" target="_self" rel="noopener">Docs</a>
    <a aria-label="String target" href="/about" target={"_top"} rel={"noreferrer"}>About</a>
    <a aria-label="Dynamic target" href="/dynamic" target={target}>Dynamic</a>
    <a aria-label="Named target" href="/named" target="preview">Named</a>
    <a aria-label="Unsafe rel" href="/unsafe" target="_self" rel="external">Unsafe</a>
    <a aria-label="Missing target" href="/missing">Missing</a>
  </>;
}`;
const targetBoundaryModel = parseLiveSourceModel(targetBoundarySource, { relativePath: "src/TargetBoundaries.tsx" });
const targetBoundaryElement = (label) => targetBoundaryModel.elements.find((element) => element.sourceSnippet.includes(`aria-label="${label}"`));
const staticTargetElement = targetBoundaryElement("Static target");
const stringTargetElement = targetBoundaryElement("String target");
const dynamicTargetElement = targetBoundaryElement("Dynamic target");
const namedTargetElement = targetBoundaryElement("Named target");
const unsafeRelTargetElement = targetBoundaryElement("Unsafe rel");
const missingTargetElement = targetBoundaryElement("Missing target");
if (
  !staticTargetElement?.editableProperties.includes("target")
  || staticTargetElement.propertyOwners?.target?.tokenSource !== "jsx-static-attribute"
  || !stringTargetElement?.editableProperties.includes("target")
  || dynamicTargetElement?.propertyReadOnlyReasons?.target?.code !== "DYNAMIC_EXPRESSION"
  || namedTargetElement?.propertyReadOnlyReasons?.target?.code !== "UNSUPPORTED_ADAPTER"
  || !unsafeRelTargetElement?.editableProperties.includes("target")
  || missingTargetElement?.properties.target
) {
  throw new Error("M3-A3 static target eligibility or structured read-only boundaries are incomplete.");
}
const staticTargetUpdate = updateLiveStyleSource(targetBoundarySource, {
  elementId: staticTargetElement.id,
  property: "target",
  value: "_blank",
  relativePath: "src/TargetBoundaries.tsx",
});
const staticTargetUpdatedModel = parseLiveSourceModel(staticTargetUpdate.source, { relativePath: "src/TargetBoundaries.tsx" });
const staticTargetUpdatedElement = staticTargetUpdatedModel.elements.find((element) => element.sourceSnippet.includes('aria-label="Static target"'));
if (
  !staticTargetUpdate.source.includes('target="_blank" rel="noopener"')
  || staticTargetUpdatedElement?.id !== staticTargetElement.id
  || staticTargetUpdatedElement?.locatorFingerprint !== staticTargetElement.locatorFingerprint
) {
  throw new Error("A static target write must preserve the stable locator and safe rel.");
}
const stringTargetUpdate = updateLiveStyleSource(targetBoundarySource, {
  elementId: stringTargetElement.id,
  property: "target",
  value: "_parent",
  relativePath: "src/TargetBoundaries.tsx",
});
if (!stringTargetUpdate.source.includes('target={"_parent"}')) {
  throw new Error("A JSX target string expression write must preserve the expression container.");
}
let unsafeBlankTargetError = null;
try {
  updateLiveStyleSource(targetBoundarySource, {
    elementId: unsafeRelTargetElement.id,
    property: "target",
    value: "_blank",
    relativePath: "src/TargetBoundaries.tsx",
  });
} catch (error) {
  unsafeBlankTargetError = error;
}
if (!unsafeBlankTargetError?.message.includes("noopener")) {
  throw new Error("M3-A3 must reject _blank when the source lacks a static safe rel token.");
}
let unsupportedTargetError = null;
try {
  updateLiveStyleSource(targetBoundarySource, {
    elementId: staticTargetElement.id,
    property: "target",
    value: "preview-window",
    relativePath: "src/TargetBoundaries.tsx",
  });
} catch (error) {
  unsupportedTargetError = error;
}
if (!unsupportedTargetError?.message.includes("只支持")) {
  throw new Error("M3-A3 must reject named browsing-context targets.");
}
let responsiveTargetError = null;
try {
  updateLiveStyleSource(targetBoundarySource, {
    elementId: staticTargetElement.id,
    property: "target",
    value: "_top",
    breakpoint: "lg",
    relativePath: "src/TargetBoundaries.tsx",
  });
} catch (error) {
  responsiveTargetError = error;
}
if (!responsiveTargetError?.message.includes("只属于 Base")) {
  throw new Error("M3-A3 target writes must reject responsive copies.");
}

const ownershipModel = parseLiveSourceModel(`export function Ownership({ className, variant }) {
  return <>
    <button aria-label="Prop style" className={className}>Prop</button>
    <button aria-label="Variant style" className={buttonVariants({ variant })}>Variant</button>
    <div aria-label="Token style" className="bg-[var(--brand-surface)]">Token</div>
  </>;
}`, { relativePath: "src/Ownership.tsx" });
const propOwned = ownershipModel.elements.find((element) => element.text === "Prop");
const variantOwned = ownershipModel.elements.find((element) => element.text === "Variant");
const tokenOwned = ownershipModel.elements.find((element) => element.text === "Token");
if (
  propOwned?.dynamicStyleOwner?.kind !== "component-prop"
  || variantOwned?.dynamicStyleOwner?.kind !== "cva-variant"
  || tokenOwned?.propertyOwners?.backgroundColor?.tokenSource !== "css-variable"
  || tokenOwned.editableProperties.includes("backgroundColor")
  || !propOwned?.editableProperties.includes("textContent")
  || !variantOwned?.editableProperties.includes("textContent")
  || tokenOwned?.propertyReadOnlyReasons?.backgroundColor?.code !== "HIGH_IMPACT_CONFIRMATION_REQUIRED"
  || tokenOwned?.propertyBoundaryDecisions?.backgroundColor?.result !== "MODE_REQUIRED"
  || tokenOwned?.propertyBoundaryDecisions?.backgroundColor?.gapFamily !== "cascade-context"
  || propOwned?.supplementalBoundaryDecisions?.[0]?.decision?.result !== "UNSUPPORTED"
  || propOwned?.supplementalBoundaryDecisions?.[0]?.decision?.gapFamily !== "instance-isolation"
  || variantOwned?.supplementalBoundaryDecisions?.[0]?.decision?.result !== "MODE_REQUIRED"
) {
  throw new Error("The property protocol did not classify or route component Prop, CVA Variant, and global CSS Variable ownership safely.");
}

const simpleResponsiveContext = parseTailwindEditContext("lg:text-6xl");
const stackedResponsiveContext = parseTailwindEditContext("dark:lg:hover:text-6xl");
const propertyProtocol = publicPropertyProtocol();
if (
  PROPERTY_PROTOCOL_VERSION !== 5
  || JSON.stringify(LIVE_EDITABLE_PROPERTIES) !== JSON.stringify([
    "textContent",
    "href",
    "target",
    "padding",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "marginTop",
    "marginRight",
    "marginBottom",
    "marginLeft",
    "borderRadius",
    "gap",
    "rowGap",
    "columnGap",
    "backgroundColor",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "color",
    "textAlign",
    "textDecoration",
    "textTransform",
    "whiteSpace",
    "alignItems",
    "justifyContent",
  ])
  || propertyProtocol.definitions.padding.id !== "spacing.padding"
  || propertyProtocol.definitions.target.id !== "content.target"
  || propertyProtocol.sourceAdapters[0]?.id !== "tailwind-static-class"
  || propertyProtocol.sourceAdapters[1]?.id !== "jsx-static-text"
  || propertyProtocol.sourceAdapters[2]?.id !== "jsx-static-attribute"
  || propertyProtocol.sourceAdapters[3]?.id !== "jsx-static-data"
  || propertyProtocol.schemas.ValueOrigin !== "ValueOrigin/v1"
  || propertyProtocol.schemas.ValueProvenance !== "ValueProvenance/v1"
  || propertyProtocol.schemas.DeterministicBoundaryDecision !== "DeterministicBoundaryDecision/v1"
  || propertyProtocol.schemas.BoundaryEvidence !== "BoundaryEvidence/v1"
  || propertyProtocol.schemas.CapabilityFamilyRegistry !== "CapabilityFamilyRegistry/v1"
  || propertyProtocol.schemas.SelectionTarget !== "SelectionTarget/v1"
  || propertyProtocol.schemas.InspectorPropertyBoundary !== "InspectorPropertyBoundary/v1"
  || JSON.stringify(propertyProtocol.definitions.textContent.allowedTargetKinds) !== JSON.stringify(["text"])
  || JSON.stringify(propertyProtocol.definitions.href.allowedTargetKinds) !== JSON.stringify(["element"])
  || JSON.stringify(propertyProtocol.definitions.backgroundColor.allowedTargetKinds) !== JSON.stringify(["element"])
  || JSON.stringify(propertyProtocol.definitions.fontSize.allowedTargetKinds) !== JSON.stringify(["text"])
  || propertyProtocol.capabilityFamilies?.length !== 10
  || propertyProtocol.boundaryResults?.length !== 5
  || simpleResponsiveContext.context.breakpoint !== "lg"
  || !simpleResponsiveContext.supportedForWrite
  || stackedResponsiveContext.context.breakpoint !== "lg"
  || stackedResponsiveContext.context.pseudoState !== "hover"
  || stackedResponsiveContext.context.theme !== "dark"
  || stackedResponsiveContext.supportedForWrite
) {
  throw new Error("PropertyDefinition, SourceAdapter, or structured EditContext protocol is incomplete.");
}

const extendedFontModel = parseLiveSourceModel(`export function Display() {
  return <h1 className="text-6xl xl:text-9xl">Display</h1>;
}`, { relativePath: "src/Display.tsx" });
const extendedFontElement = extendedFontModel.elements[0];
if (
  extendedFontElement?.properties?.fontSize?.scopes?.base?.value !== 60
  || extendedFontElement?.properties?.fontSize?.scopes?.xl?.value !== 128
) {
  throw new Error("The standard Tailwind 5xl-9xl font scale was not parsed into real pixel values.");
}

const typographyModel = parseLiveSourceModel(`export function Typography() {
  return <p className="font-sans font-medium leading-tight tracking-wide text-center underline uppercase whitespace-pre-wrap md:line-through md:lowercase md:whitespace-nowrap">Typography</p>;
}`, { relativePath: "src/Typography.tsx" });
const typographyElement = typographyModel.elements[0];
if (
  typographyElement?.properties?.fontFamily?.scopes?.base?.value !== "sans-serif"
  || typographyElement?.properties?.fontWeight?.scopes?.base?.value !== "500"
  || typographyElement?.properties?.lineHeight?.scopes?.base?.rawToken !== "leading-tight"
  || typographyElement?.properties?.letterSpacing?.scopes?.base?.rawToken !== "tracking-wide"
  || typographyElement?.properties?.textAlign?.scopes?.base?.value !== "center"
  || typographyElement?.properties?.textDecoration?.scopes?.base?.value !== "underline"
  || typographyElement?.properties?.textDecoration?.scopes?.md?.value !== "line-through"
  || typographyElement?.properties?.textTransform?.scopes?.base?.value !== "uppercase"
  || typographyElement?.properties?.whiteSpace?.scopes?.base?.value !== "pre-wrap"
  || !["fontFamily", "fontWeight", "lineHeight", "letterSpacing", "textAlign", "textDecoration", "textTransform", "whiteSpace"].every((property) => typographyElement?.editableProperties?.includes(property))
) {
  throw new Error("Typography and exact text enum tokens were not exposed safely.");
}

const unresolvedForegroundModel = parseLiveSourceModel(`export function CurrentColorIcon() {
  return <span className="text-[currentColor]">Current</span>;
}`, { relativePath: "src/CurrentColorIcon.tsx" });
const unresolvedForegroundElement = unresolvedForegroundModel.elements[0];
if (
  unresolvedForegroundElement?.editableProperties?.includes("color")
  || unresolvedForegroundElement?.propertyReadOnlyReasons?.color?.code !== "UNSUPPORTED_ADAPTER"
  || unresolvedForegroundElement?.propertyBoundaryDecisions?.color?.result !== "UNSUPPORTED"
) {
  throw new Error("currentColor must remain outside deterministic foreground-color writeback.");
}

const unsupportedTypographyModel = parseLiveSourceModel(`export function UnsupportedTypography() {
  return <p className="font-[var(--weight)] leading-[var(--leading)] tracking-[0.02em]">Unsupported</p>;
}`, { relativePath: "src/UnsupportedTypography.tsx" });
const unsupportedTypographyElement = unsupportedTypographyModel.elements[0];
if (!["fontFamily", "fontWeight", "lineHeight", "letterSpacing"].every((property) => (
  !unsupportedTypographyElement?.editableProperties?.includes(property)
  && unsupportedTypographyElement?.propertyReadOnlyReasons?.[property]?.code === "UNSUPPORTED_ADAPTER"
  && unsupportedTypographyElement?.propertyBoundaryDecisions?.[property]?.result === "UNSUPPORTED"
))) {
  throw new Error("Unsupported typography units and CSS variables must remain outside deterministic writeback.");
}

const textEnumConflictSource = `export function TextEnumConflict() {
  return <p className="underline overline [text-transform:uppercase] whitespace-normal whitespace-nowrap">Conflict</p>;
}`;
const textEnumConflictElement = parseLiveSourceModel(textEnumConflictSource, {
  relativePath: "src/TextEnumConflict.tsx",
}).elements[0];
let textEnumConflictRejected = false;
try {
  updateLiveStyleSource(textEnumConflictSource, {
    elementId: textEnumConflictElement.id,
    property: "textDecoration",
    value: "line-through",
    relativePath: "src/TextEnumConflict.tsx",
  });
} catch (error) {
  textEnumConflictRejected = error?.code === "BOUNDARY_UNSUPPORTED";
}
if (
  !textEnumConflictRejected
  || !["textDecoration", "textTransform", "whiteSpace"].every((property) => (
    !textEnumConflictElement.editableProperties.includes(property)
    && textEnumConflictElement.propertyBoundaryDecisions[property]?.result === "UNSUPPORTED"
  ))
) {
  throw new Error("Conflicting exact and arbitrary text enum utilities must reject deterministic writeback.");
}

const spacingBoundarySource = `export function SpacingBoundary() {
  return <section aria-label="Spacing target" className="p-4 px-6 pt-2 m-3 mx-5 -mb-2 flex gap-4 gap-x-6">Spacing</section>;
}`;
const spacingBoundaryModel = parseLiveSourceModel(spacingBoundarySource, { relativePath: "src/SpacingBoundary.tsx" });
const spacingBoundaryElement = spacingBoundaryModel.elements[0];
if (
  spacingBoundaryElement?.properties.paddingTop?.scopes.base?.value !== 8
  || spacingBoundaryElement?.properties.paddingRight?.scopes.base?.value !== 24
  || spacingBoundaryElement?.properties.paddingBottom?.scopes.base?.value !== 16
  || spacingBoundaryElement?.properties.paddingLeft?.scopes.base?.value !== 24
  || spacingBoundaryElement?.properties.marginTop?.scopes.base?.value !== 12
  || spacingBoundaryElement?.properties.marginRight?.scopes.base?.value !== 20
  || spacingBoundaryElement?.properties.marginBottom?.scopes.base?.value !== -8
  || spacingBoundaryElement?.properties.marginLeft?.scopes.base?.value !== 20
  || spacingBoundaryElement?.properties.rowGap?.scopes.base?.value !== 16
  || spacingBoundaryElement?.properties.columnGap?.scopes.base?.value !== 24
  || !["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight", "marginBottom", "marginLeft", "rowGap", "columnGap"]
    .every((property) => spacingBoundaryElement.editableProperties.includes(property))
) {
  throw new Error("M3-A4.1 spacing inheritance or Live eligibility is incomplete.");
}
let spacingWritten = updateLiveStyleSource(spacingBoundarySource, {
  elementId: spacingBoundaryElement.id,
  property: "paddingBottom",
  value: 13,
  relativePath: "src/SpacingBoundary.tsx",
});
spacingWritten = updateLiveStyleSource(spacingWritten.source, {
  elementId: spacingBoundaryElement.id,
  property: "marginLeft",
  value: -7,
  relativePath: "src/SpacingBoundary.tsx",
});
spacingWritten = updateLiveStyleSource(spacingWritten.source, {
  elementId: spacingBoundaryElement.id,
  property: "rowGap",
  value: 9,
  relativePath: "src/SpacingBoundary.tsx",
});
spacingWritten = updateLiveStyleSource(spacingWritten.source, {
  elementId: spacingBoundaryElement.id,
  property: "paddingRight",
  value: 21,
  breakpoint: "lg",
  relativePath: "src/SpacingBoundary.tsx",
});
if (
  !spacingWritten.source.includes("p-4 px-6 pt-2 m-3 mx-5 -mb-2 flex gap-4 gap-x-6")
  || !spacingWritten.source.includes("pb-[13px]")
  || !spacingWritten.source.includes("-ml-[7px]")
  || !spacingWritten.source.includes("gap-y-[9px]")
  || !spacingWritten.source.includes("lg:pr-[21px]")
) {
  throw new Error("M3-A4.1 side spacing, negative margin, axis gap, or responsive writeback failed.");
}

try {
  const page = await fetch(runtime.url);
  const pageHtml = await page.text();
  if (!page.ok || !pageHtml.includes('data-testid="infinite-canvas"')) {
    throw new Error("Fullscreen browser canvas HTML did not load.");
  }
  if (!pageHtml.includes('/vendor/iro.min.js') || pageHtml.includes('type="color"')) {
    throw new Error("The in-DOM color picker did not replace the native color input.");
  }
  if (!pageHtml.includes('id="projectRuntimeStatus"')) {
    throw new Error("The project runtime status surface was not bundled.");
  }
  const canvasStylesResponse = await fetch(new URL("/styles.css", runtime.url));
  const canvasStyles = await canvasStylesResponse.text();
  if (
    !canvasStylesResponse.ok
    || !canvasStyles.includes("box-sizing: content-box")
    || !canvasStyles.includes("var(--frame-breakpoint-buffer, 0px)")
  ) {
    throw new Error("Responsive Frame dimensions must describe the iframe viewport instead of including its border.");
  }
  if (
    !canvasStyles.includes("overflow-x: hidden")
    || !canvasStyles.includes("grid-template-columns: minmax(0, 1fr);")
    || !canvasStyles.includes("grid-template-columns: repeat(2, minmax(0, 1fr))")
  ) {
    throw new Error("Inspector controls must stay inside the panel width at narrow layouts.");
  }
  if (
    !pageHtml.includes('id="layerPanel"')
    || !pageHtml.includes('id="navigatorPagesTab"')
    || !pageHtml.includes('id="navigatorDesignLayersTab"')
    || !pageHtml.includes('id="navigatorSourceLayersTab"')
    || !pageHtml.includes('id="navigatorPageList"')
    || !pageHtml.includes('id="designLayerTree"')
    || !pageHtml.includes('id="layerTree"')
    || !pageHtml.includes('id="localHierarchy"')
    || !pageHtml.includes('data-interaction-mode="interact"')
    || !pageHtml.includes('data-interaction-mode="edit"')
    || !pageHtml.includes('id="routeBackButton"')
    || !pageHtml.includes('id="routeForwardButton"')
    || !pageHtml.includes('id="readOnlySourceSection"')
    || !pageHtml.includes('data-testid="selection-readonly-sources"')
    || !pageHtml.includes('id="readOnlySourceTitle"')
    || !pageHtml.includes('id="readOnlySourceList"')
    || !pageHtml.includes("不会写入代码")
  ) {
    throw new Error("Interaction/edit mode or the page/design/source navigation surfaces were not bundled.");
  }
  if (
    pageHtml.includes("影响对象")
    || pageHtml.includes("只改这个元素")
    || pageHtml.includes("标注并交给 Codex")
    || !pageHtml.includes("生效范围")
    || !pageHtml.includes('data-testid="responsive-scope-control"')
    || !pageHtml.includes('id="scopeHint"')
  ) {
    throw new Error("Ordinary editing must expose responsive scope without restoring source-routing or Codex choices.");
  }
  const appScript = await fetch(new URL("/app.js", runtime.url));
  const appSource = await appScript.text();
  const colorUtilsScript = await fetch(new URL("/color-utils.js", runtime.url));
  const colorUtilsSource = await colorUtilsScript.text();
  const restoreLayoutSource = appSource.match(/function restoreLayout[\s\S]*?function updateHistoryButtons/)?.[0] || "";
  const readOnlySourceRenderer = appSource.match(
    /function renderReadOnlySources\(\) \{[\s\S]*?\n\}\n\nfunction renderInspector/,
  )?.[0] || "";
  const propertyCommitContextSource = appSource.match(
    /function cloneSelectionForCommit\(selection\) \{[\s\S]*?\n\}\n\nfunction selectionLayerNodes/,
  )?.[0] || "";
  const applyPropertySource = appSource.match(
    /async function applyProperty\(property, value,[\s\S]*?\n\}\n\nasync function applyAlignment/,
  )?.[0] || "";
  const undoRedoSource = appSource.match(
    /async function undo\(\) \{[\s\S]*?\n\}\n\nfunction handleActionError/,
  )?.[0] || "";
  const loadServerStateSource = appSource.match(
    /async function loadServerState\([\s\S]*?\n\}\n\nfunction bindCanvasPanAndZoom/,
  )?.[0] || "";
  const handleFrameMessageSource = appSource.match(
    /function handleFrameMessage\(event\) \{[\s\S]*?\n\}\n\nfunction elementForSelection/,
  )?.[0] || "";
  const previewUrlSource = appSource.match(
    /function previewUrl\(group, frame\) \{[\s\S]*?\n\}\n\nfunction frameBreakpointBuffer/,
  )?.[0] || "";
  const elementReadOnlySourceBranch = readOnlySourceRenderer.match(
    /if \(!textSelected\) \{[\s\S]*?\n    return;\n  \}/,
  )?.[0] || "";
  const textReadOnlySourceBranch = elementReadOnlySourceBranch
    ? readOnlySourceRenderer.slice(readOnlySourceRenderer.indexOf(elementReadOnlySourceBranch) + elementReadOnlySourceBranch.length)
    : "";
  const propertyBlurCommitBindings = appSource.match(/input\.addEventListener\("blur", commit\);/g) || [];
  if (
    !appScript.ok
    || !colorUtilsScript.ok
    || !colorUtilsSource.includes("export function normalizeCssColorToHex(value)")
    || !appSource.includes("resetInteractionState")
    || !appSource.includes('addEventListener("pointercancel"')
    || !appSource.includes("clearSelection()")
    || !appSource.includes("bindNumericScrub")
    || !appSource.includes('input.dataset.scrubbing = "true"')
    || !appSource.includes('input.dispatchEvent(new Event("change"')
    || !appSource.includes('type: "vcc:preview-style"')
    || !appSource.includes('"rowGap", "columnGap"')
    || appSource.includes("setTimeout(commit, 220)")
    || !appSource.includes('if (event.key !== "Enter") return;')
    || propertyBlurCommitBindings.length !== 3
    || !appSource.includes('project.mode === "live"')
    || !appSource.includes("真实页面已经运行")
    || !appSource.includes("FRAME_PRESETS.desktop1024")
    || !appSource.includes("FRAME_PRESETS.wide")
    || !appSource.includes("data-frame-close")
    || !appSource.includes("function closeFrame(frameId)")
    || !appSource.includes("data.zoomIntent !== true")
    || !appSource.includes("function frameCanvasPoint(frameId, data)")
    || !appSource.includes("Number.isFinite(data.screenX)")
    || !appSource.includes("beginCanvasPan(point.x, point.y, { suspendFrames: false })")
    || !appSource.includes("function selectionObject(element)")
    || !appSource.includes("mappingRevision: element.mappingRevision")
    || !appSource.includes("locatorFingerprint: element.locatorFingerprint")
    || !appSource.includes("payload.mappingInvalidated")
    || !appSource.includes('payload.type === "project-changed"')
    || !appSource.includes('payload.type === "project-changing"')
    || !appSource.includes('input.dataset.property === "borderRadius" && scrub.startValue >= 9999')
    || appSource.includes("activateFrame(data.frameId);")
    || !appSource.includes('data.type === "vcc:canvas-pan-start"')
    || !appSource.includes('data.type === "vcc:space-pan-state"')
    || !appSource.includes('data.type === "vcc:frame-tree"')
    || !appSource.includes('type: "vcc:set-interaction-mode"')
    || !appSource.includes('data.type === "vcc:navigation"')
    || !appSource.includes("function renderNavigatorPages()")
    || !appSource.includes("function navigateToDiscoveredPage(page)")
    || !appSource.includes("function buildNavigatorPageTree(pages)")
    || !appSource.includes("function renderNavigatorPageNode(node, depth, currentRoute)")
    || !appSource.includes('data-page-toggle=')
    || !appSource.includes('expandedPageRouteContext: ""')
    || !appSource.includes("route !== canvas.expandedPageRouteContext")
    || !appSource.includes("dynamic route templates") && !appSource.includes("动态路由模板")
    || !appSource.includes("function lockActiveInteractionRoute()")
    || !appSource.includes("function sameFrameRoute(left, right)")
    || !appSource.includes("runtimePropertiesForRevision(")
    || !appSource.includes("runtimeSnapshotMatchesRevision(")
    || !appSource.includes("runtimePropertiesRevision")
    || !appSource.includes("frameTreeRevisions: new Map()")
    || !appSource.includes('type: "vcc:confirm-runtime-revision"')
    || !appSource.includes('type: "vcc:set-initial-runtime-revision"')
    || !appSource.includes("async function beginVisualFreezeInFrames()")
    || !appSource.includes("function endVisualFreezeInFrames(freezeId, {")
    || !appSource.includes('data.type === "vcc:visual-freeze-ready"')
    || !appSource.includes('data.type === "vcc:visual-freeze-ended"')
    || !appSource.includes("const releaseMutex = await canvas.visualFreezeMutex.acquire()")
    || !appSource.includes("visualFreezeLifecycle: null")
    || !appSource.includes("visualFreezeMutex: createVisualFreezeMutex()")
    || !appSource.includes('import { createVisualFreezeMutex } from "./visual-freeze-lifecycle.js";')
    || !appSource.includes("immediate: true")
    || !applyPropertySource.includes("await beginVisualFreezeInFrames()")
    || !applyPropertySource.includes("endVisualFreezeInFrames(visualFreezeId)")
    || !appSource.includes('const visualFreezeId = await beginVisualFreezeInFrames();\n    let next;\n    try {\n      next = await requestJson("/api/undo"')
    || !appSource.includes('const visualFreezeId = await beginVisualFreezeInFrames();\n    let next;\n    try {\n      next = await requestJson("/api/redo"')
    || !appSource.includes("async function applyAbsoluteMove(data)")
    || !appSource.includes("async function applyGapDrag(data)")
    || !handleFrameMessageSource.includes("canvas.selection.runtimeProperties = nextRuntimeProperties")
    || !handleFrameMessageSource.includes("canvas.selection.runtimePropertiesRevision = runtimeRevision")
    || !previewUrlSource.includes("stripVccControlParams(")
    || previewUrlSource.includes('searchParams.set("__vcc_')
    || !appSource.includes("function frameEntryForMessage(event)")
    || !appSource.includes('type: "vcc:navigate-history"')
    || !appSource.includes("frame.browsingRoute")
    || !appSource.includes('type: "vcc:focus-selection"')
    || !appSource.includes("function renderLayerNavigator()")
    || !appSource.includes('import { projectDesignLayers } from "./design-layer-projection.js";')
    || !appSource.includes("function designLayerNodes(sourceLayerNodes = selectionLayerNodes())")
    || !appSource.includes("function renderLayerTree({ treeElement, frameLabelElement, nodes, view })")
    || !appSource.includes('setNavigatorTab("design")')
    || !appSource.includes('setNavigatorTab("source")')
    || !appSource.includes("function preferredLayerInstance(ownerNode)")
    || !appSource.includes('canvas.expandedLayers.add(`design:${id}`)')
    || !appSource.includes("function sourceProjectionAvailable(server = canvas.server)")
    || !appSource.includes("elements.navigatorDesignLayersTab.disabled = !projectionAvailable")
    || !appSource.includes("elements.navigatorSourceLayersTab.disabled = !projectionAvailable")
    || !appSource.includes('elements.writeStatus.textContent = "等待修改"')
    || !appSource.includes("lastChange.targetId === canvas.selection.targetId")
    || !appSource.includes("lastChange.targetKind === canvas.selection.targetKind")
    || !appSource.includes("function renderLocalHierarchy()")
    || !appSource.includes("function requireEditMode()")
    || !appSource.includes("function requireSourceServiceOnline()")
    || !appSource.includes("SOURCE_SERVICE_OFFLINE_MESSAGE")
    || !appSource.includes("function scheduleSourceReconnect()")
    || !appSource.includes("function reconnectSourceService(")
    || !appSource.includes("restoreRequestedProject: true")
    || !appSource.includes('url.searchParams.set("project", projectPath)')
    || !appSource.includes("function propertyFrameEffectMessage(element, property, breakpoint, scopeValue, sourceFrame)")
    || !appSource.includes("function activeFrameBreakpointWarning(element, breakpoint)")
    || !appSource.includes("function effectivePropertyResolution(element, property, width)")
    || !appSource.includes("function breakpointPreviewWidth(breakpointId)")
    || !appSource.includes('const AUTO_BREAKPOINT_SCOPE = "auto"')
    || !appSource.includes("function selectedBreakpointForProperty(")
    || !appSource.includes("function responsiveScopeRange(")
    || !appSource.includes("function responsivePropertyUpdates(")
    || !appSource.includes("function responsiveScopeAffectsFrame(")
    || !appSource.includes("const frameValue = cssValue && responsiveScopeAffectsFrame")
    || !appSource.includes("在 ${range.end.label} 恢复原值")
    || !appSource.includes("updates: plan.updates.map")
    || !appSource.includes("const frozenScopeValue = context.scopeValue || AUTO_BREAKPOINT_SCOPE")
    || !appSource.includes("const propertyWidth = breakpointPreviewWidth(elements.breakpointScope.value)")
    || !appSource.includes("renderInspector({ resetBreakpoint: frameChanged && Boolean(canvas.selection) })")
    || !appSource.includes("function frameBreakpointBuffer(width)")
    || !appSource.includes("selectFromPath(data.frameId, data.path, data.path.length - 1, {")
    || !appSource.includes("function resolveRuntimeSelection(frameId, path, depth, explicit = {})")
    || !appSource.includes("runtimeInstancePath: selection?.runtimePath")
    || !appSource.includes("function normalizeRuntimeTextRange(value)")
    || !appSource.includes("function runtimePathIdentityMatches(candidatePath, desiredPath)")
    || !appSource.includes("function restoreSelectionToFrame(frameId)")
    || !appSource.includes("runtimeTextRange: selection?.targetKind === \"text\"")
    || !appSource.includes('data.type === "vcc:selection-readonly-sources"')
    || !appSource.includes("readonlySourceMessageMatchesSelection(selection, data)")
    || !appSource.includes("selection.runtimeReadOnlySources = normalizeReadOnlySources(data.sources)")
    || !appSource.includes("commitContext: renderedCommitContext")
    || !appSource.includes("data-frame-activate")
    || !appSource.includes("data-runtime-text-index")
    || appSource.includes("refreshFrames([entry.frame.id]);")
    || !appSource.includes("function reconcileCanvasLayout()")
    || !appSource.includes("function syncFramePreviews(")
    || !appSource.includes("stylePreviewAdoptions")
    || !appSource.includes("previewSessionId: context.previewSessionId")
    || !appSource.includes("function previewTextInFrames(elementId, value, commitContext = null)")
    || !appSource.includes("function previewRuntimeIdentity(elementId, commitContext = null)")
    || !appSource.includes("instanceIndex: identity.instanceIndex")
    || !appSource.includes("runtimeValue: selection?.runtimeValue")
    || !appSource.includes("function sameSelectionIdentity(left, right = canvas.selection)")
    || !appSource.includes("selectionStillCurrent")
    || !appSource.includes("function previewHrefInFrames(elementId, value, commitContext = null)")
    || !appSource.includes("function previewTargetInFrames(elementId, value, commitContext = null)")
    || !appSource.includes('type: "vcc:preview-text"')
    || !appSource.includes('type: "vcc:preview-href"')
    || !appSource.includes('type: "vcc:preview-target"')
    || !appSource.includes("compactLayerText(canvas.selection.runtimeValue)")
    || !appSource.includes('input.addEventListener("input", () => previewPropertyInFrames(')
    || !appSource.includes("function setGeometryPropertyInSelection(property)")
    || !appSource.includes('import { normalizeCssColorToHex } from "./color-utils.js";')
    || !appSource.includes("function normalizeColorInput(value)")
    || !appSource.includes("normalizeCssColorToHex(value) || normalizeHexInput(value)")
    || !appSource.includes("const colorValue = normalizeColorInput(value) || value")
    || !appSource.includes("const PREVIEW_STYLE_PROPERTIES = new Set(PREVIEW_STYLE_PROPERTY_NAMES)")
    || !appSource.includes('fontFamily: value("fontFamily") || ""')
    || !appSource.includes('textAlign: value("textAlign") || ""')
    || !appSource.includes('textDecorationLine: value("textDecoration") || ""')
    || !appSource.includes('textTransform: value("textTransform") || ""')
    || !appSource.includes('whiteSpace: value("whiteSpace") || ""')
    || !appSource.includes("runtimeTextStyleSourceBlocksWrite(")
    || !appSource.includes("readonlySourceMessageMatchesSelection(selection, data)")
    || !appSource.includes("refreshRuntimeGuardedPropertyInputs()")
    || !appSource.includes('runtimeSource?.origin === "browser-default"')
    || !appSource.includes("staticClosedRangeTextStyleRestore({")
    || !appSource.includes("function cancelPropertyPreviewInFrames(")
    || !appSource.includes('type: "vcc:cancel-style-preview"')
    || !appSource.includes("previewSessionId: identity.previewSessionId")
    || !appSource.includes('color: value("color") || ""')
    || !appSource.includes('type: "vcc:commit-style-preview"')
    || !appSource.includes("effectivePropertyResolution(element, property, frame.width)?.value")
    || !appSource.includes("result.change.afterToken")
    || appSource.includes("result?.selectionStillCurrent && PREVIEW_STYLE_PROPERTIES.has")
    || !appSource.includes("renderedCommitContext,")
    || appSource.includes("}, 180);")
    || !appSource.includes('type: "vcc:set-geometry-property"')
    || !appSource.includes("selectionTarget: canvas.selection?.frameId === frame.id ? selectionTarget : null")
    || !appSource.includes('input.addEventListener("focus", () => {')
    || !appSource.includes("updateScopeHint(input.dataset.property)")
    || !appSource.includes('if (event.key === "Escape")')
    || !appSource.includes('event.key === "Enter" && event.shiftKey && canvas.selection')
    || !appSource.includes("refreshFrames([canvas.activeFrameId])")
    || appSource.includes("当前页面的全部视窗已刷新")
    || restoreLayoutSource.includes("renderCanvas()")
  ) {
    throw new Error("Canvas interaction recovery, default frames, close behavior, or live-project UI was not bundled.");
  }
  const vanillaFrameMessageGuard = handleFrameMessageSource.indexOf(
    "if (isVanillaWebProject()) return;",
  );
  const frameMessagePayloadRead = handleFrameMessageSource.indexOf("const payload = event.data;");
  if (
    !handleFrameMessageSource
    || vanillaFrameMessageGuard < 0
    || frameMessagePayloadRead < 0
    || vanillaFrameMessageGuard > frameMessagePayloadRead
    || !handleFrameMessageSource.includes('data.type === "vcc:navigation"')
    || !handleFrameMessageSource.includes('data.type === "vcc:style-preview-timeout"')
    || !handleFrameMessageSource.includes('data.type === "vcc:canvas-wheel"')
    || !handleFrameMessageSource.includes('data.type === "vcc:select"')
  ) {
    throw new Error(
      "Vanilla Web must reject every iframe Bridge message before reading or dispatching vcc:select, navigation, canvas-wheel, or style-timeout payloads.",
    );
  }
  if (
    !readOnlySourceRenderer
    || !readOnlySourceRenderer.includes("elements.readOnlySourceSection.hidden = !targetSelected")
    || !readOnlySourceRenderer.includes("data-readonly-source-field=")
    || !elementReadOnlySourceBranch.includes('data-readonly-source-field="accessibleName"')
    || !elementReadOnlySourceBranch.includes("Accessible Name")
    || !elementReadOnlySourceBranch.includes("ElementTarget 只读")
    || !elementReadOnlySourceBranch.includes("当前无法证明可访问名称")
    || !textReadOnlySourceBranch.includes("TextTarget 呈现 owner")
    || textReadOnlySourceBranch.includes('data-readonly-source-field="accessibleName"')
    || textReadOnlySourceBranch.includes("Accessible Name")
    || /data-property=|property-input|applyProperty|previewPropertyInFrames|commit\(/.test(readOnlySourceRenderer)
    || !appSource.includes('elements.propertyList.querySelectorAll(".property-input")')
    || appSource.includes('elements.inspectorPanel.querySelectorAll(".property-input")')
  ) {
    throw new Error("TextTarget read-only sources must render in an isolated DOM region without property controls, Preview, or Commit bindings.");
  }
  if (
    !propertyCommitContextSource
    || !propertyCommitContextSource.includes("runtimeTextRange: normalizeRuntimeTextRange(selection.runtimeTextRange)")
    || !propertyCommitContextSource.includes("runtimePath: normalizedRuntimePath(selection.runtimePath)")
    || !propertyCommitContextSource.includes("cloneSelectionTargetForCommit")
    || !propertyCommitContextSource.includes("selectionTargetPayload(frozenSelection)")
    || !propertyCommitContextSource.includes('selectionTarget.targetKind === "text" && !selectionTarget.runtimeTextRange')
    || !propertyCommitContextSource.includes("selectionIdentity: selectionIdentity(frozenSelection)")
    || !propertyCommitContextSource.includes("previewSessionId:")
    || !propertyCommitContextSource.includes("function sameSelectionExecutionIdentity(left, right)")
    || !propertyCommitContextSource.includes("sameSelectionIdentity(selectionSnapshot)")
    || !propertyCommitContextSource.includes("sameSelectionExecutionIdentity(selectionSnapshot, canvas.selection)")
    || !propertyCommitContextSource.includes("a.runtimeId === b.runtimeId")
    || !propertyCommitContextSource.includes("a.instanceIndex === b.instanceIndex")
    || !propertyCommitContextSource.includes("a.instanceCount === b.instanceCount")
    || !propertyCommitContextSource.includes("a.runtimePathKey === b.runtimePathKey")
    || !propertyCommitContextSource.includes("leftRange?.runtimeTextId")
    || !propertyCommitContextSource.includes("leftRange?.directTextIndex")
    || !propertyCommitContextSource.includes("leftRange?.textNodeIndex")
    || !propertyCommitContextSource.includes("leftRange?.startOffset")
    || !propertyCommitContextSource.includes("leftRange?.endOffset")
    || !propertyCommitContextSource.includes("rebaseTextSelectionTarget(canvas.selection, nextElement)")
    || !propertyCommitContextSource.includes("function replaceCanvasServerState(nextServer")
    || !applyPropertySource
    || !applyPropertySource.includes("selectionTarget: context.selectionTarget")
    || !applyPropertySource.includes("runtimeInstancePath: context.runtimeInstancePath")
    || !applyPropertySource.includes("const serverReplacement = replaceCanvasServerState(next")
    || !applyPropertySource.includes("const selectionStillCurrent = serverReplacement.selectionStillCurrent")
    || !applyPropertySource.includes("stylePreviewAdoptions:")
    || !applyPropertySource.includes("previewSessionId: context.previewSessionId")
    || !undoRedoSource.includes("const selectionSnapshot = cloneSelectionForCommit(canvas.selection)")
    || (undoRedoSource.match(/replaceCanvasServerState\(next, \{/g) || []).length !== 2
    || !loadServerStateSource.includes("const selectionSnapshot = preserveLayout")
    || !loadServerStateSource.includes("preserveSelection: preserveLayout")
    || (appSource.match(/canvas\.server =/g) || []).length !== 1
    || applyPropertySource.includes("selectionTarget: selectionTargetPayload(selection)")
    || appSource.includes("__vccCommitContext")
  ) {
    throw new Error("Property controls must freeze SelectionTarget, owner, runtime text range, instance identity, and preview synchronization across blur selection races.");
  }
  const colorPickerVendor = await fetch(new URL("/vendor/iro.min.js", runtime.url));
  const colorPickerVendorSource = await colorPickerVendor.text();
  if (!colorPickerVendor.ok || !colorPickerVendorSource.includes("ColorPicker")) {
    throw new Error("The bundled iro.js color picker did not load.");
  }

  const initial = await json("/api/state");
  const fixtureHealth = await json("/api/health");
  if (
    initial.phase !== "M1-interaction"
    || initial.model.elements.length !== 7
    || initial.adapterId !== null
    || initial.adapterVersion !== null
    || initial.runtimeKind !== null
    || Object.keys(initial.capabilities || {}).length !== 0
    || fixtureHealth.adapterId !== null
    || fixtureHealth.runtimeKind !== null
    || Object.keys(fixtureHealth.capabilities || {}).length !== 0
  ) {
    throw new Error("AST source model did not expose the editable element tree.");
  }
  const fixtureCoverage = await json("/api/coverage");
  if (
    initial.propertyProtocol?.version !== PROPERTY_PROTOCOL_VERSION
    || initial.coverage?.mode !== "fixture"
    || initial.model.coverage?.mode !== "fixture"
    || fixtureCoverage.coverage?.totals?.elementCount !== 7
    || initial.coverage.properties.textContent.maturity !== "live"
  ) {
    throw new Error("Fixture state did not expose the unified property protocol and coverage report.");
  }
  if (!initial.model.elements.some((element) => element.id === "content" && element.parentId === "card")) {
    throw new Error("Nested DOM-to-source hierarchy is invalid.");
  }
  const contentElement = initial.model.elements.find((element) => element.id === "content");
  if (!contentElement?.properties.alignItems || !contentElement?.properties.justifyContent) {
    throw new Error("Flex alignment properties were not exposed for deterministic editing.");
  }
  const titleElement = initial.model.elements.find((element) => element.id === "title");
  if (
    !titleElement?.properties.textContent
    || !titleElement?.properties.fontFamily
    || !titleElement?.properties.fontSize
    || titleElement?.properties.fontWeight?.scopes?.base?.value !== "600"
    || !titleElement?.properties.lineHeight
    || !titleElement?.properties.letterSpacing
    || titleElement?.properties.color?.scopes?.base?.value !== "#0f172a"
    || !titleElement?.properties.textAlign
    || !titleElement?.properties.textDecoration
    || !titleElement?.properties.textTransform
    || !titleElement?.properties.whiteSpace
  ) {
    throw new Error("Static JSX text and typography properties were not exposed.");
  }
  const buttonElement = initial.model.elements.find((element) => element.id === "primaryAction");
  if (!buttonElement?.properties.paddingX || !buttonElement?.properties.paddingY) {
    throw new Error("Button horizontal and vertical sizing properties were not exposed.");
  }
  const cardElement = initial.model.elements.find((element) => element.id === "card");
  if (!cardElement?.properties.backgroundColor) {
    throw new Error("The editable background-color property was not exposed.");
  }
  const docsLinkElement = initial.model.elements.find((element) => element.id === "docsLink");
  if (
    !docsLinkElement?.properties.href
    || docsLinkElement.properties.href.scopes.base.value !== "/docs"
    || docsLinkElement.properties.target?.scopes?.base?.value !== "_self"
  ) {
    throw new Error("The Fixture did not expose its static href and target properties.");
  }

  const preview = await fetch(new URL("/preview?frameId=desktop&width=1440", runtime.url));
  const previewHtml = await preview.text();
  if (
    !preview.ok
    || !previewHtml.includes('data-vcc-id="card"')
    || !previewHtml.includes("vcc:double-click")
    || !previewHtml.includes("vcc:select")
    || !previewHtml.includes("vcc:clear-selection")
    || !previewHtml.includes("vcc:gap-drag")
    || !previewHtml.includes("vcc:canvas-wheel")
    || !previewHtml.includes("const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(platform);")
    || !previewHtml.includes("const zoomModifierPressed = isApplePlatform ? event.metaKey : event.altKey;")
    || !previewHtml.includes("if (!zoomModifierPressed) return;")
    || !previewHtml.includes("zoomIntent: true")
    || !previewHtml.includes('post("vcc:space-pan-state"')
    || !previewHtml.includes('post("vcc:canvas-pan-start"')
    || !previewHtml.includes('post("vcc:canvas-pan-move"')
    || !previewHtml.includes('post("vcc:canvas-pan-end"')
    || !previewHtml.includes("function scheduleFramePanMove(event)")
    || !previewHtml.includes("requestAnimationFrame(flushFramePanMove)")
    || !previewHtml.includes("screenX: Number.isFinite(event.screenX)")
    || !previewHtml.includes('event.code !== "Space"')
    || !previewHtml.includes("vcc:update-preview")
    || !previewHtml.includes("vcc:frame-tree")
    || !previewHtml.includes("function fixtureRuntimeTextRanges(element)")
    || !previewHtml.includes("runtimeTextRangesFromChildNodes(element.childNodes)")
    || !previewHtml.includes("function fixtureRuntimePath(element)")
    || !previewHtml.includes("runtimeTextRanges: textRanges")
    || !previewHtml.includes("runtimePath: fixtureRuntimePath(element)")
    || !previewHtml.includes("runtimeId: fixtureRuntimeId(element)")
    || !previewHtml.includes("createStylePreviewSessionController")
    || !previewHtml.includes("const fixturePreviewStyleProperties = new Set(")
    || !previewHtml.includes('event.data.type === "vcc:cancel-style-preview"')
    || !previewHtml.includes("stylePreviewSessions.cancel")
    || !previewHtml.includes("stylePreviewSessions.adopt(")
    || !previewHtml.includes("stylePreviewSessions.activeSessionId")
    || !previewHtml.includes("stylePreviewAdoptions")
    || !previewHtml.includes("function fixtureReadOnlySources(element, targetKind)")
    || !previewHtml.includes("function fixtureAccessibleNameSource(element)")
    || !previewHtml.includes("function fixtureTypographySource(element, field, property, computedField = field)")
    || !previewHtml.includes('property === "textDecoration" ? "textDecorationLine" : property')
    || !previewHtml.includes('"propagated-from-ancestor"')
    || !previewHtml.includes('if (property === "whiteSpace") scheduleFrameTree()')
    || !previewHtml.includes('post("vcc:selection-readonly-sources"')
    || !previewHtml.includes("sources: fixtureReadOnlySources(element, selectedSelectionTarget.targetKind)")
    || !previewHtml.includes("vcc:set-interaction-mode")
    || !previewHtml.includes("vcc:navigation")
    || !previewHtml.includes("vcc:navigate-history")
    || !previewHtml.includes("history.pushState =")
    || !previewHtml.includes('addEventListener("popstate"')
    || !previewHtml.includes('addEventListener("hashchange"')
    || !previewHtml.includes("vcc:blocked-navigation")
    || !previewHtml.includes("vcc:focus-selection")
    || !previewHtml.includes("vccGeometryRoot")
    || !previewHtml.includes('event.key !== "Alt"')
    || !previewHtml.includes("nestedMeasurePressed")
    || !previewHtml.includes("showMeasurement")
    || !previewHtml.includes("showSpacing")
    || !previewHtml.includes("showGap")
    || !previewHtml.includes("showRadius")
    || !previewHtml.includes("function textRangeRect(element, identity)")
    || !previewHtml.includes('targetKind: selectionTarget?.targetKind || "element"')
    || !previewHtml.includes("vccGeometryHandle")
    || !previewHtml.includes('document.addEventListener("selectstart"')
    || !previewHtml.includes("function clearNativeTextSelection()")
    || previewHtml.includes('[data-vcc-selected="true"] { outline')
    || previewHtml.includes("element.dataset.vccSelected")
    || !previewHtml.includes("vcc:set-geometry-property")
    || !previewHtml.includes("__VCC_GEOMETRY_DEBUG__")
    || !previewHtml.includes('document.fonts?.addEventListener?.("loadingdone", schedule)')
    || !previewHtml.includes('interactionMode !== "edit"')
  ) {
    throw new Error("Responsive preview frame did not include selection instrumentation.");
  }

  const padding = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: initial.sourceHash,
      elementId: "card",
      property: "padding",
      value: 24,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (
    !padding.source.includes('className="relative p-6 rounded-lg')
    || padding.changes[0]?.boundaryDecision?.result !== "DIRECT"
    || Object.entries(padding.changes[0]?.boundaryDecision?.evidence || {})
      .filter(([key]) => key !== "version")
      .some(([, entry]) => entry.status !== "proven")
  ) {
    throw new Error("Base padding writeback failed.");
  }

  const responsive = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: padding.sourceHash,
      updates: [
        { elementId: "card", property: "padding", value: 40, breakpoint: "xl", codeScope: "instance" },
        { elementId: "card", property: "padding", value: 24, breakpoint: "2xl", codeScope: "instance" },
      ],
      description: "card.padding @ xl..<2xl",
    }),
  });
  if (
    !responsive.source.includes("xl:p-10")
    || !responsive.source.includes("2xl:p-6")
    || responsive.changes.length !== 2
    || responsive.lastTransaction?.changes?.length !== 2
  ) {
    throw new Error("Closed responsive-range writeback was not committed atomically.");
  }

  const text = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: responsive.sourceHash,
      elementId: "title",
      property: "textContent",
      value: "Updated <title>",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!text.source.includes("Updated &lt;title&gt;")) {
    throw new Error("Static JSX text writeback failed or was not escaped safely.");
  }

  const blurRaceOwner = text.model.elements.find((element) => element.id === "docsLink");
  const frozenTextTarget = blurRaceOwner?.selectionTargets?.texts?.[0]
    || blurRaceOwner?.selectionTargets?.text
    || null;
  const switchedElementTarget = blurRaceOwner?.selectionTargets?.element || null;
  if (
    !frozenTextTarget
    || !switchedElementTarget
    || frozenTextTarget.targetId === switchedElementTarget.targetId
    || frozenTextTarget.ownerElementId !== switchedElementTarget.ownerElementId
  ) {
    throw new Error("Fixture docsLink must expose distinct TextTarget and ElementTarget identities for the blur selection race.");
  }
  const frozenBlurSelectionTarget = {
    version: 1,
    targetId: frozenTextTarget.targetId,
    targetKind: frozenTextTarget.kind,
    elementFamily: frozenTextTarget.family,
    ownerElementId: frozenTextTarget.ownerElementId,
    presentationOwnerElementId: frozenTextTarget.presentationOwnerElementId,
    sourceRange: { ...frozenTextTarget.sourceRange },
    directTextIndex: frozenTextTarget.directTextIndex,
    sourceText: frozenTextTarget.text,
    runtimeTextRange: {
      ...runtimeTextRangesFromChildNodes([
        { nodeType: 3, nodeValue: frozenTextTarget.text },
      ])[frozenTextTarget.directTextIndex],
      runtimeTextId: `desktop:${blurRaceOwner.id}:text:${frozenTextTarget.directTextIndex}`,
    },
  };
  if (
    frozenBlurSelectionTarget.runtimeTextRange?.directTextIndex !== frozenTextTarget.directTextIndex
    || frozenBlurSelectionTarget.runtimeTextRange?.text !== frozenTextTarget.text
    || !previewHtml.includes("runtimeTextId: ownerRuntimeId + \":text:\" + range.directTextIndex")
  ) {
    throw new Error("Fixture blur probe must derive TextTarget runtime evidence from the same DOM child-node algorithm used by the running Preview.");
  }
  const blurRaceText = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: text.sourceHash,
      updates: [{
        expectedHash: text.sourceHash,
        elementId: blurRaceOwner.id,
        property: "textContent",
        value: "查看文档 QA",
        breakpoint: "base",
        codeScope: "instance",
        selectionTarget: frozenBlurSelectionTarget,
      }],
      description: "docsLink.textContent frozen blur context after ElementTarget switch",
    }),
  });
  const blurRacePreview = await fetch(new URL("/preview?frameId=desktop&width=1440", runtime.url));
  const blurRacePreviewHtml = await blurRacePreview.text();
  if (
    blurRaceText.revision !== text.revision + 1
    || blurRaceText.changes?.[0]?.beforeToken !== "Docs"
    || blurRaceText.changes?.[0]?.afterToken !== "查看文档 QA"
    || blurRaceText.lastTransaction?.changes?.[0]?.targetId !== frozenTextTarget.targetId
    || blurRaceText.lastTransaction?.changes?.[0]?.targetKind !== "text"
    || !blurRaceText.source.includes(">查看文档 QA</a>")
    || !blurRacePreview.ok
    || !blurRacePreviewHtml.includes(">查看文档 QA</a>")
  ) {
    throw new Error("Frozen TextTarget blur commit did not preserve revision, source Diff, or running Fixture preview after an ElementTarget switch.");
  }
  const blurRaceUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const blurRaceUndoPreview = await fetch(new URL("/preview?frameId=desktop&width=1440", runtime.url));
  const blurRaceUndoPreviewHtml = await blurRaceUndoPreview.text();
  if (
    !blurRaceUndo.source.includes(">Docs</a>")
    || blurRaceUndo.source.includes(">查看文档 QA</a>")
    || !blurRaceUndo.canRedo
    || !blurRaceUndoPreview.ok
    || !blurRaceUndoPreviewHtml.includes(">Docs</a>")
  ) {
    throw new Error("Frozen TextTarget blur transaction Undo did not restore the exact source and Fixture preview.");
  }

  const href = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: blurRaceUndo.sourceHash,
      elementId: "docsLink",
      property: "href",
      value: "/guides?tab=fixture&mode=edit",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!href.source.includes('href="/guides?tab=fixture&amp;mode=edit"')) {
    throw new Error("Static JSX href writeback failed or was not escaped safely.");
  }

  const target = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: href.sourceHash,
      elementId: "docsLink",
      property: "target",
      value: "_blank",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!target.source.includes('target="_blank" rel="noopener"')) {
    throw new Error("Static JSX target writeback failed or did not preserve the safe rel.");
  }

  const fontSize = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: target.sourceHash,
      elementId: "title",
      property: "fontSize",
      value: 24,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!fontSize.source.includes("text-2xl")) {
    throw new Error("Font-size Tailwind writeback failed.");
  }

  const buttonSize = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: fontSize.sourceHash,
      description: "Resize button",
      updates: [
        { elementId: "primaryAction", property: "paddingX", value: 17, breakpoint: "base", codeScope: "instance" },
        { elementId: "primaryAction", property: "paddingY", value: 11, breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  if (!buttonSize.source.includes("px-[17px] py-[11px]")) {
    throw new Error("One-pixel arbitrary Tailwind button sizing failed.");
  }

  const gap = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: buttonSize.sourceHash,
      elementId: "content",
      property: "gap",
      value: 23,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!gap.source.includes("flex flex-col gap-[23px]")) {
    throw new Error("One-pixel parent-owned gap writeback failed.");
  }

  const alignment = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: gap.sourceHash,
      description: "Align content bottom right",
      updates: [
        { elementId: "content", property: "alignItems", value: "end", breakpoint: "base", codeScope: "instance" },
        { elementId: "content", property: "justifyContent", value: "center", breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  if (!alignment.source.includes("gap-[23px] items-end justify-center")) {
    throw new Error("Figma-style two-axis alignment writeback failed.");
  }

  const color = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: alignment.sourceHash,
      elementId: "card",
      property: "backgroundColor",
      value: "#ff336680",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!color.source.includes("bg-[#ff336680]")) {
    throw new Error("Arbitrary HEX color writeback with alpha failed.");
  }
  const reparsedCard = color.model.elements.find((element) => element.id === "card");
  if (reparsedCard?.properties.backgroundColor?.scopes.base?.value !== "#ff336680") {
    throw new Error("Arbitrary HEX color did not round-trip through the source model.");
  }

  const fontWeight = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: color.sourceHash,
      elementId: "title",
      property: "fontWeight",
      value: "700",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!fontWeight.source.includes("text-2xl font-bold text-slate-900")) {
    throw new Error("Font-weight writeback failed.");
  }

  const lineHeight = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: fontWeight.sourceHash,
      elementId: "title",
      property: "lineHeight",
      value: 27.5,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!lineHeight.source.includes("leading-[27.5px]")) {
    throw new Error("Fractional line-height writeback failed.");
  }

  const letterSpacing = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: lineHeight.sourceHash,
      elementId: "title",
      property: "letterSpacing",
      value: -0.4,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  if (!letterSpacing.source.includes("-tracking-[0.4px]")) {
    throw new Error("Negative fractional letter-spacing writeback failed.");
  }

  const textEnumClosedRange = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: letterSpacing.sourceHash,
      description: "Set closed responsive text enum ranges from browser defaults",
      updates: [
        { elementId: "primaryAction", property: "textDecoration", value: "underline", breakpoint: "md", codeScope: "instance" },
        { elementId: "primaryAction", property: "textDecoration", value: "none", breakpoint: "lg", codeScope: "instance" },
        { elementId: "primaryAction", property: "textTransform", value: "uppercase", breakpoint: "md", codeScope: "instance" },
        { elementId: "primaryAction", property: "textTransform", value: "none", breakpoint: "lg", codeScope: "instance" },
        { elementId: "primaryAction", property: "whiteSpace", value: "nowrap", breakpoint: "md", codeScope: "instance" },
        { elementId: "primaryAction", property: "whiteSpace", value: "normal", breakpoint: "lg", codeScope: "instance" },
      ],
    }),
  });
  const closedRangeTokens = [
    "md:underline",
    "lg:no-underline",
    "md:uppercase",
    "lg:normal-case",
    "md:whitespace-nowrap",
    "lg:whitespace-normal",
  ];
  if (
    textEnumClosedRange.changes.length !== 6
    || !closedRangeTokens.every((token) => textEnumClosedRange.source.includes(token))
  ) {
    throw new Error("No-token text enum closed-range writeback did not create start and proven restore tokens.");
  }

  const fontFamilyAndTextAlign = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: textEnumClosedRange.sourceHash,
      description: "Set title font family and text alignment",
      updates: [
        { elementId: "title", property: "fontFamily", value: "serif", breakpoint: "base", codeScope: "instance" },
        { elementId: "title", property: "textAlign", value: "center", breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  if (
    fontFamilyAndTextAlign.changes.length !== 2
    || !fontFamilyAndTextAlign.source.includes("font-serif text-center")
  ) {
    throw new Error("Font-family and text-align atomic writeback failed.");
  }
  const titleBeforeTextEnumCommit = fontFamilyAndTextAlign.model.elements.find((element) => (
    element.id === "title"
  ));
  const titleTargetBeforeTextEnumCommit = titleBeforeTextEnumCommit?.selectionTargets?.texts?.[0]
    || titleBeforeTextEnumCommit?.selectionTargets?.text
    || null;
  if (!titleTargetBeforeTextEnumCommit) {
    throw new Error("TextTarget HMR recovery probe requires the title text target.");
  }
  const titleSelectionBeforeTextEnumCommit = {
    frameId: "fixture-desktop",
    path: ["app", "title"],
    targetPath: ["app", "title", titleTargetBeforeTextEnumCommit.targetId],
    depth: 2,
    elementDepth: 1,
    targetId: titleTargetBeforeTextEnumCommit.targetId,
    targetKind: "text",
    elementFamily: titleTargetBeforeTextEnumCommit.family,
    parentTargetId: titleTargetBeforeTextEnumCommit.parentTargetId,
    ownerElementId: titleTargetBeforeTextEnumCommit.ownerElementId,
    presentationOwnerElementId: titleTargetBeforeTextEnumCommit.presentationOwnerElementId,
    elementId: "title",
    runtimeId: "fixture:title:0",
    runtimeTextRange: {
      runtimeTextId: "fixture:title:text:0",
      directTextIndex: titleTargetBeforeTextEnumCommit.directTextIndex,
      textNodeIndex: titleTargetBeforeTextEnumCommit.directTextIndex,
      startOffset: 0,
      endOffset: Math.max(1, String(titleTargetBeforeTextEnumCommit.text || "").length),
      text: titleTargetBeforeTextEnumCommit.text,
      targetId: titleTargetBeforeTextEnumCommit.targetId,
    },
    runtimeTextRanges: [],
    runtimeProperties: {},
    runtimePath: [],
  };

  const textEnumStyles = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: fontFamilyAndTextAlign.sourceHash,
      description: "Set title text decoration, transform, and white space",
      updates: [
        { elementId: "title", property: "textDecoration", value: "line-through", breakpoint: "base", codeScope: "instance" },
        { elementId: "title", property: "textTransform", value: "capitalize", breakpoint: "base", codeScope: "instance" },
        { elementId: "title", property: "whiteSpace", value: "pre-wrap", breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  if (
    textEnumStyles.changes.length !== 3
    || !["line-through", "capitalize", "whitespace-pre-wrap"].every((token) => (
      textEnumStyles.source.includes(token)
    ))
  ) {
    throw new Error("Text decoration-line, transform, and white-space atomic writeback failed.");
  }
  const titleAfterTextEnumCommit = textEnumStyles.model.elements.find((element) => (
    element.id === "title"
  ));
  const rebasedTitleSelection = rebaseTextSelectionTarget(
    titleSelectionBeforeTextEnumCommit,
    titleAfterTextEnumCommit,
  );
  const rebasedTitleTarget = titleAfterTextEnumCommit?.selectionTargets?.texts?.find((target) => (
    target.targetId === rebasedTitleSelection?.targetId
  )) || null;
  if (
    !rebasedTitleSelection
    || !rebasedTitleTarget
    || rebasedTitleSelection.targetId === titleSelectionBeforeTextEnumCommit.targetId
    || titleAfterTextEnumCommit.selectionTargets.texts.some((target) => (
      target.targetId === titleSelectionBeforeTextEnumCommit.targetId
    ))
  ) {
    throw new Error("A successful TextTarget Commit must safely rebase the current selection after source ranges move.");
  }
  const noReselectPreviewElement = { style: { whiteSpace: "" } };
  const noReselectPreviewSessionId = "fixture-text-target-hmr-followup";
  stylePreviewSessions.begin(
    noReselectPreviewElement,
    "whiteSpace",
    noReselectPreviewSessionId,
    "nowrap",
  );
  if (noReselectPreviewElement.style.whiteSpace !== "nowrap") {
    throw new Error("The rebased TextTarget must remain available for a second property Preview without reselecting.");
  }
  const textEnumFollowup = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: textEnumStyles.sourceHash,
      elementId: "title",
      property: "whiteSpace",
      value: "nowrap",
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget: {
        version: 1,
        targetId: rebasedTitleTarget.targetId,
        targetKind: rebasedTitleTarget.kind,
        elementFamily: rebasedTitleTarget.family,
        ownerElementId: rebasedTitleTarget.ownerElementId,
        presentationOwnerElementId: rebasedTitleTarget.presentationOwnerElementId,
        sourceRange: rebasedTitleTarget.sourceRange,
        directTextIndex: rebasedTitleTarget.directTextIndex,
        sourceText: rebasedTitleTarget.text,
        runtimeTextRange: rebasedTitleSelection.runtimeTextRange,
      },
    }),
  });
  stylePreviewSessions.settle(
    noReselectPreviewElement,
    "whiteSpace",
    noReselectPreviewSessionId,
  );
  if (
    !textEnumFollowup.source.includes("whitespace-nowrap")
    || textEnumFollowup.source.includes("whitespace-pre-wrap")
    || noReselectPreviewElement.style.whiteSpace !== ""
  ) {
    throw new Error("Commit → HMR → second-property Preview/Commit must work without reselecting the TextTarget.");
  }
  const titleAfterSecondCommit = textEnumFollowup.model.elements.find((element) => (
    element.id === "title"
  ));
  const selectionAfterSecondCommit = rebaseTextSelectionTarget(
    rebasedTitleSelection,
    titleAfterSecondCommit,
  );
  const selectionTargetForProbe = (selection, modelElement) => {
    const target = modelElement?.selectionTargets?.texts?.find((candidate) => (
      candidate.targetId === selection?.targetId
    )) || null;
    if (!selection || !target) return null;
    return {
      version: 1,
      targetId: target.targetId,
      targetKind: target.kind,
      elementFamily: target.family,
      ownerElementId: target.ownerElementId,
      presentationOwnerElementId: target.presentationOwnerElementId,
      sourceRange: target.sourceRange,
      directTextIndex: target.directTextIndex,
      sourceText: target.text,
      runtimeTextRange: selection.runtimeTextRange,
    };
  };
  if (!selectionTargetForProbe(selectionAfterSecondCommit, titleAfterSecondCommit)) {
    throw new Error("The second TextTarget Commit must leave a valid selection for Undo recovery.");
  }
  const textEnumFollowupUndo = await json("/api/undo", {
    method: "POST",
    body: "{}",
  });
  const titleAfterFollowupUndo = textEnumFollowupUndo.model.elements.find((element) => (
    element.id === "title"
  ));
  const selectionAfterFollowupUndo = rebaseTextSelectionTarget(
    selectionAfterSecondCommit,
    titleAfterFollowupUndo,
  );
  const selectionTargetAfterFollowupUndo = selectionTargetForProbe(
    selectionAfterFollowupUndo,
    titleAfterFollowupUndo,
  );
  if (
    !selectionTargetAfterFollowupUndo
    || titleAfterFollowupUndo?.properties?.whiteSpace?.scopes?.base?.value !== "pre-wrap"
  ) {
    throw new Error(`Undo must rebase the current TextTarget selection without requiring a Navigator reselect: ${JSON.stringify({
      beforeTargetId: selectionAfterSecondCommit?.targetId,
      afterTargetIds: titleAfterFollowupUndo?.selectionTargets?.texts?.map((target) => target.targetId),
      runtimeTextRange: selectionAfterSecondCommit?.runtimeTextRange,
      whiteSpace: titleAfterFollowupUndo?.properties?.whiteSpace?.scopes?.base?.value,
    })}`);
  }
  const noReselectAfterUndoCommit = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: textEnumFollowupUndo.sourceHash,
      elementId: "title",
      property: "whiteSpace",
      value: "pre-wrap",
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget: selectionTargetAfterFollowupUndo,
    }),
  });
  if (
    noReselectAfterUndoCommit.changes[0]?.changed !== false
    || noReselectAfterUndoCommit.sourceHash !== textEnumFollowupUndo.sourceHash
  ) {
    throw new Error("The Undo-rebased TextTarget must accept a follow-up submission without clearing Redo.");
  }
  const textEnumFollowupRedo = await json("/api/redo", {
    method: "POST",
    body: "{}",
  });
  const titleAfterFollowupRedo = textEnumFollowupRedo.model.elements.find((element) => (
    element.id === "title"
  ));
  const selectionAfterFollowupRedo = rebaseTextSelectionTarget(
    selectionAfterFollowupUndo,
    titleAfterFollowupRedo,
  );
  const selectionTargetAfterFollowupRedo = selectionTargetForProbe(
    selectionAfterFollowupRedo,
    titleAfterFollowupRedo,
  );
  if (
    !selectionTargetAfterFollowupRedo
    || titleAfterFollowupRedo?.properties?.whiteSpace?.scopes?.base?.value !== "nowrap"
  ) {
    throw new Error("Redo must rebase the TextTarget and keep the Inspector edit context available.");
  }

  const foregroundColor = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: textEnumFollowupRedo.sourceHash,
      elementId: "title",
      property: "color",
      value: "#ff3366",
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget: selectionTargetAfterFollowupRedo,
    }),
  });
  if (
    !foregroundColor.source.includes("text-2xl font-bold text-[#ff3366] leading-[27.5px] -tracking-[0.4px] font-serif text-center line-through capitalize whitespace-nowrap")
    || foregroundColor.source.includes("text-slate-900")
  ) {
    throw new Error("Foreground text color writeback failed.");
  }
  const reparsedTitle = foregroundColor.model.elements.find((element) => element.id === "title");
  if (reparsedTitle?.properties.color?.scopes.base?.value !== "#ff3366") {
    throw new Error("Foreground text color did not round-trip through the source model.");
  }
  if (
    reparsedTitle?.properties.fontWeight?.scopes.base?.value !== "700"
    || reparsedTitle?.properties.fontFamily?.scopes.base?.value !== "serif"
    || reparsedTitle?.properties.lineHeight?.scopes.base?.value !== 27.5
    || reparsedTitle?.properties.letterSpacing?.scopes.base?.value !== -0.4
    || reparsedTitle?.properties.textAlign?.scopes.base?.value !== "center"
    || reparsedTitle?.properties.textDecoration?.scopes.base?.value !== "line-through"
    || reparsedTitle?.properties.textTransform?.scopes.base?.value !== "capitalize"
    || reparsedTitle?.properties.whiteSpace?.scopes.base?.value !== "nowrap"
  ) {
    throw new Error("Typography properties did not round-trip through the source model.");
  }

  const moved = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: foregroundColor.sourceHash,
      description: "Move absolute badge",
      updates: [
        { elementId: "badge", property: "right", value: 8, breakpoint: "base", codeScope: "instance" },
        { elementId: "badge", property: "top", value: 12, breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  if (!moved.source.includes("absolute right-2 top-3")) {
    throw new Error("Absolute-position batch writeback failed.");
  }

  const undone = await json("/api/undo", { method: "POST", body: "{}" });
  if (!undone.source.includes("absolute right-4 top-4") || !undone.source.includes("gap-[23px]") || undone.canRedo !== true) {
    throw new Error("Undo did not restore the previous AST transaction.");
  }
  const redone = await json("/api/redo", { method: "POST", body: "{}" });
  if (!redone.source.includes("absolute right-2 top-3") || !redone.source.includes("gap-[23px]") || redone.canUndo !== true) {
    throw new Error("Redo did not replay the AST transaction.");
  }

  const handoff = await json("/api/handoff", {
    method: "POST",
    body: JSON.stringify({
      annotation: "把按钮组在手机端改为纵向排列",
      elementId: "content",
      frame: { width: 375, height: 812 },
    }),
  });
  if (handoff.handoff.selection.id !== "content" || !handoff.prompt.includes("375×812")) {
    throw new Error("Codex structured handoff did not include selection and frame context.");
  }

  const staleHash = redone.sourceHash;
  await writeFile(fixturePath, redone.source.replace("shadow-sm", "shadow-sm ring-1"), "utf8");
  const conflict = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: staleHash,
      elementId: "card",
      property: "borderRadius",
      value: 16,
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (conflict.code !== "SOURCE_CONFLICT") {
    throw new Error("External source conflict was not blocked.");
  }

  const secondRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-project-"));
  const secondFixture = resolve(secondRoot, FIXTURE_RELATIVE_PATH);
  await mkdir(dirname(secondFixture), { recursive: true });
  await writeFile(secondFixture, fixtureSource("Second project"), "utf8");
  const switched = await json("/api/project", {
    method: "POST",
    body: JSON.stringify({ projectDir: secondRoot }),
  });
  if (switched.project.path !== secondRoot || !switched.source.includes("Second project")) {
    throw new Error("Project path import failed.");
  }
  if (runtime.projectDir !== secondRoot || runtime.projectMode !== "fixture") {
    throw new Error("The long-lived browser runtime did not expose its switched project state.");
  }
  await rm(secondRoot, { recursive: true, force: true });

  liveRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-live-"));
  await writeFile(resolve(liveRoot, "package.json"), JSON.stringify({
    name: "live-project-probe",
    private: true,
    scripts: { dev: "node dev-server.mjs" },
    dependencies: {
      react: "^19.0.0",
      "react-dom": "^19.0.0",
    },
    devDependencies: {
      vite: "^7.0.0",
      "@vitejs/plugin-react": "^5.0.0",
    },
  }, null, 2), "utf8");
  await mkdir(resolve(liveRoot, "src"), { recursive: true });
  await writeFile(resolve(liveRoot, "index.html"), '<!doctype html><html><body><div id="root"></div></body></html>', "utf8");
  await writeFile(resolve(liveRoot, "src/Card.tsx"), `export function Card({ active = false }) {
  return (
    <>
      <main className="probe flex p-4 gap-4 items-start justify-start rounded-lg bg-white text-base">
        <p className={active ? "p-2" : "p-3"}>{active ? "Active" : "Inactive"}</p>
      </main>
      <h1 aria-label="Live title">Live project title</h1>
      <a aria-label="Live docs" href="/docs" target="_self" rel="noopener">Docs</a>
    </>
  );
}
`, "utf8");
  await writeFile(resolve(liveRoot, "src/App.tsx"), `import { Card } from "./Card";
export function App() { return <Card />; }
`, "utf8");
  await writeFile(resolve(liveRoot, "dev-server.mjs"), `import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
const portIndex = process.argv.indexOf("--port");
const port = Number(portIndex >= 0 ? process.argv[portIndex + 1] : process.env.PORT);
const server = createServer(async (request, response) => {
  if (request.url === "/__vcc/bridge.js") {
    response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    response.end(await readFile(resolve("public/__vcc/bridge.js"), "utf8"));
    return;
  }
  const source = await readFile(resolve("src/Card.tsx"), "utf8");
  const targetTag = [...source.matchAll(/<main[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes('className="probe ')) || "";
  const id = targetTag.match(/data-vcc-source-id="([^"]+)"/)?.[1] || "missing";
  const titleMatch = source.match(/<h1[^>]*aria-label="Live title"[^>]*>([^<]*)<\\/h1>/);
  const titleTag = titleMatch?.[0]?.match(/^<h1[^>]*>/)?.[0] || "";
  const titleId = titleTag.match(/data-vcc-source-id="([^"]+)"/)?.[1] || "missing-title";
  const titleText = titleMatch?.[1] || "missing title";
  const linkTag = source.match(/<a[^>]*aria-label="Live docs"[^>]*>/)?.[0] || "";
  const linkId = linkTag.match(/data-vcc-source-id="([^"]+)"/)?.[1] || "missing-link";
  const linkHref = linkTag.match(/href="([^"]+)"/)?.[1] || "#missing-link";
  const linkTarget = linkTag.match(/target="([^"]+)"/)?.[1] || "_self";
  const className = targetTag.match(/className="([^"]+)"/)?.[1] || "";
  const padding = className.includes("p-6") ? 24 : 16;
  const paddingTop = className.includes("pt-[11px]") ? 11 : padding;
  const marginLeft = className.includes("-ml-[7px]") ? -7 : 0;
  const radius = className.includes("rounded-2xl") ? 16 : className.includes("rounded-lg") ? 8 : 0;
  const gap = className.includes("gap-5") ? 20 : 16;
  const rowGap = className.includes("gap-y-[9px]") ? 9 : gap;
  const columnGap = className.includes("gap-x-[13px]") ? 13 : gap;
  const background = className.includes("bg-[#ff3366]") ? "#ff3366" : "#ffffff";
  const fontSize = className.includes("text-xl") ? 20 : 16;
  const alignItems = className.includes("items-end") ? "flex-end" : "flex-start";
  const justifyContent = className.includes("justify-center") ? "center" : "flex-start";
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end('<!doctype html><meta name="viewport" content="width=device-width"><script src="/__vcc/bridge.js"></script><style>body{margin:0;font-family:system-ui}.probe{display:flex;padding:' + padding + 'px;padding-top:' + paddingTop + 'px;margin-left:' + marginLeft + 'px;border-radius:' + radius + 'px;gap:' + gap + 'px;row-gap:' + rowGap + 'px;column-gap:' + columnGap + 'px;background:' + background + ';font-size:' + fontSize + 'px;align-items:' + alignItems + ';justify-content:' + justifyContent + '}@media(max-width:640px){.probe{outline:1px solid #dbeafe}}</style><h1 aria-label="Live title" data-vcc-source-id="' + titleId + '" data-live-title>' + titleText + '</h1><a aria-label="Live docs" href="' + linkHref + '" target="' + linkTarget + '" data-vcc-source-id="' + linkId + '" data-live-link>Docs</a><a href="/details?item=42#summary" data-live-route>Details</a><button type="button" onclick="history.pushState({}, &quot;&quot;, &quot;/checkout?step=2&quot;)" data-live-push>Checkout</button><a href="https://example.com" target="_blank" data-live-external>External</a><main class="probe" data-vcc-source-id="' + id + '" data-live-probe>Live project probe</main>');
});
server.listen(port, "127.0.0.1");
`, "utf8");

  const live = await json("/api/project", {
    method: "POST",
    body: JSON.stringify({ projectDir: liveRoot }),
  });
  const canonicalLiveRoot = await realpath(liveRoot);
  const liveHealth = await json("/api/health");
  if (
    live.phase !== "M3-A6.1-vanilla-web-runtime-complete"
    || live.project.mode !== "live"
    || live.project.framework.id !== "vite"
    || live.adapterId !== "vite-react"
    || live.adapterVersion !== "1.0.0"
    || live.runtimeKind !== "framework-dev-server"
    || live.capabilities.sourcePatchPlan !== "SourcePatchPlan/v1"
    || JSON.stringify(live.capabilities.selectionKinds) !== JSON.stringify(["project-directory"])
    || live.project.adapterId !== "vite-react"
    || live.project.runtime.adapterId !== "vite-react"
    || live.project.runtime.selection.selectionKind !== "project-directory"
    || live.project.runtime.selection.projectRoot !== canonicalLiveRoot
    || liveHealth.adapterId !== "vite-react"
    || liveHealth.adapterVersion !== "1.0.0"
    || liveHealth.runtimeKind !== "framework-dev-server"
    || liveHealth.capabilities.sourceInstrumentation !== "react-jsx-shadow-workspace"
    || live.project.runtime.status !== "ready"
    || live.project.mapping.status !== "ready"
    || live.project.mapping.strategy !== "shadow-workspace-repeat-instance-v1"
    || live.project.mapping.repeatIdentityVersion !== "RepeatInstanceIdentity/v1"
    || live.project.mapping.identityVersion !== "AuthorNodeIdentity/v2"
    || live.pages[0]?.route !== "/"
    || live.model.elements.length !== 4
    || live.model.elements.filter((element) => element.editable).length !== 3
  ) {
    throw new Error(`Live project state is invalid: ${JSON.stringify(live.project)}`);
  }
  const livePreview = await fetch(live.project.runtime.baseUrl);
  const livePreviewHtml = await livePreview.text();
  if (!livePreview.ok || !livePreviewHtml.includes("data-live-probe")) {
    throw new Error("The detected live project did not start its real dev server.");
  }
  const liveBridgeResponse = await fetch(new URL("/__vcc/bridge.js", live.project.runtime.baseUrl));
  const liveBridgeSource = await liveBridgeResponse.text();
  if (
    !liveBridgeResponse.ok
    || !liveBridgeSource.includes("const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(platform);")
    || !liveBridgeSource.includes("const zoomModifierPressed = isApplePlatform ? event.metaKey : event.altKey;")
    || !liveBridgeSource.includes("if (!zoomModifierPressed) return;")
    || !liveBridgeSource.includes("zoomIntent: true")
    || !liveBridgeSource.includes('post("vcc:space-pan-state"')
    || !liveBridgeSource.includes('event.data?.type === "vcc:preview-text"')
    || !liveBridgeSource.includes('event.data?.type === "vcc:preview-href"')
    || !liveBridgeSource.includes('event.data?.type === "vcc:preview-target"')
    || !liveBridgeSource.includes('event.data?.type === "vcc:preview-style"')
    || !liveBridgeSource.includes('post("vcc:canvas-pan-start"')
    || !liveBridgeSource.includes('post("vcc:canvas-pan-move"')
    || !liveBridgeSource.includes('post("vcc:canvas-pan-end"')
    || !liveBridgeSource.includes("function scheduleFramePanMove(event)")
    || !liveBridgeSource.includes("requestAnimationFrame(flushFramePanMove)")
    || !liveBridgeSource.includes("screenX: Number.isFinite(event.screenX)")
    || !liveBridgeSource.includes("vcc:frame-tree")
    || !liveBridgeSource.includes("vcc:set-interaction-mode")
    || !liveBridgeSource.includes("vcc:navigation")
    || !liveBridgeSource.includes("vcc:navigate-history")
    || !liveBridgeSource.includes("history.pushState =")
    || !liveBridgeSource.includes('addEventListener("popstate"')
    || !liveBridgeSource.includes('addEventListener("hashchange"')
    || !liveBridgeSource.includes("vcc:blocked-navigation")
    || !liveBridgeSource.includes('frameId === "live-frame" && event.data?.frameId')
    || !liveBridgeSource.includes("vcc:focus-selection")
    || !liveBridgeSource.includes("vccGeometryRoot")
    || !liveBridgeSource.includes('event.key !== "Alt"')
    || !liveBridgeSource.includes("nestedMeasurePressed")
    || !liveBridgeSource.includes("showMeasurement")
    || !liveBridgeSource.includes("showSpacing")
    || !liveBridgeSource.includes("showGap")
    || !liveBridgeSource.includes("showRadius")
    || !liveBridgeSource.includes("vcc:set-geometry-property")
    || !liveBridgeSource.includes("__VCC_GEOMETRY_DEBUG__")
    || !liveBridgeSource.includes('document.fonts?.addEventListener?.("loadingdone", schedule)')
    || !liveBridgeSource.includes('let selectionMutationReady = document.readyState === "complete"')
    || !liveBridgeSource.includes("function syncInteractionModeStyle()")
    || !liveBridgeSource.includes('interactionStyle.disabled = interactionMode !== "edit";')
    || liveBridgeSource.includes("setDocumentDataset(\"vccInteractionMode\"")
    || liveBridgeSource.includes("data-vcc-interaction-mode")
    || !liveBridgeSource.includes('pendingSelectionMutation = {')
    || !liveBridgeSource.includes('addEventListener("load", enableSelectionMutation, { once: true })')
    || !liveBridgeSource.includes('interactionMode !== "edit"')
  ) {
    throw new Error("Live iframe wheel or Space-drag handling is incomplete.");
  }
  let liveElement = live.model.elements.find((element) => element.className?.includes("probe"));
  const dynamicElement = live.model.elements.find((element) => element.dynamicStyleOwner);
  const liveTextElement = live.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live title"'));
  const liveHrefElement = live.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live docs"'));
  if (
    liveElement.locatorStatus !== "stable"
    || liveElement.identityVersion !== "AuthorNodeIdentity/v2"
    || !liveElement.authorNodeId
    || !liveElement.authorNodePath
    || !liveElement.locatorFingerprint
    || liveElement.mappingRevision !== live.project.mapping.revision
    || !liveElement.editableProperties.includes("borderRadius")
    || !liveElement.editableProperties.includes("gap")
    || !liveElement.editableProperties.includes("backgroundColor")
    || !liveElement.editableProperties.includes("fontSize")
    || !liveElement.editableProperties.includes("alignItems")
    || !liveElement.editableProperties.includes("justifyContent")
    || liveElement.propertyOwners.borderRadius?.kind !== "component-definition"
    || liveElement.propertyOwners.borderRadius?.tokenSource !== "tailwind-theme"
    || liveElement.componentImpact?.callSiteCount !== 1
    || dynamicElement.layoutPropertyOwners?.gap?.kind !== "parent-layout"
    || liveElement.writeTargets?.padding?.definitionId !== "spacing.padding"
    || liveElement.writeTargets?.padding?.sourceAdapter !== "tailwind-static-class"
    || liveElement.writeTargets?.padding?.mappingRevision !== live.project.mapping.revision
    || liveTextElement?.writeTargets?.textContent?.definitionId !== "content.text"
    || liveTextElement?.writeTargets?.textContent?.sourceAdapter !== "jsx-static-text"
    || liveTextElement?.writeTargets?.textContent?.context?.breakpoint !== "base"
    || liveHrefElement?.writeTargets?.href?.definitionId !== "content.href"
    || liveHrefElement?.writeTargets?.href?.sourceAdapter !== "jsx-static-attribute"
    || liveHrefElement?.writeTargets?.href?.context?.breakpoint !== "base"
    || liveHrefElement?.writeTargets?.target?.definitionId !== "content.target"
    || liveHrefElement?.writeTargets?.target?.sourceAdapter !== "jsx-static-attribute"
    || liveHrefElement?.writeTargets?.target?.context?.breakpoint !== "base"
    || live.coverage?.mode !== "live"
    || live.model.coverage?.mode !== "live"
    || live.coverage?.boundary?.protocol !== "DeterministicBoundaryDecision/v1"
    || live.coverage?.boundary?.evidenceProtocol !== "BoundaryEvidence/v1"
    || liveElement?.boundaryDecision?.result !== "DIRECT"
    || Object.values(liveElement?.boundaryDecision?.evidence || {}).filter((entry) => entry?.status === "proven").length !== 7
    || dynamicElement?.supplementalBoundaryDecisions?.[0]?.decision?.result !== "UNSUPPORTED"
  ) {
    throw new Error("Property ownership, WriteTarget, coverage, editability routes, component impact, parent layout, or static property capability is missing.");
  }
  const concurrentElementTarget = liveElement.selectionTargets.element;
  const concurrentStyleBody = {
    expectedHash: liveElement.sourceHash,
    mappingRevision: liveElement.mappingRevision,
    locatorFingerprint: liveElement.locatorFingerprint,
    elementId: liveElement.id,
    property: "padding",
    breakpoint: "base",
    codeScope: "instance",
    selectionTarget: {
      version: 1,
      targetId: concurrentElementTarget.targetId,
      targetKind: concurrentElementTarget.kind,
      elementFamily: concurrentElementTarget.family,
      ownerElementId: concurrentElementTarget.ownerElementId,
      presentationOwnerElementId: concurrentElementTarget.presentationOwnerElementId,
      sourceRange: concurrentElementTarget.sourceRange,
    },
  };
  const concurrentStyles = await Promise.all([20, 24].map((value) => rawJson("/api/style", {
    method: "POST",
    body: JSON.stringify({ ...concurrentStyleBody, value }),
  })));
  const concurrentStyleSuccesses = concurrentStyles.filter((result) => result.status === 200);
  const concurrentStyleConflicts = concurrentStyles.filter((result) => (
    result.status === 409
    && ["SOURCE_CONFLICT", "LIVE_MAPPING_STALE"].includes(result.payload.code)
  ));
  if (concurrentStyleSuccesses.length !== 1 || concurrentStyleConflicts.length !== 1) {
    throw new Error(`Concurrent live writes were not serialized against one baseline: ${JSON.stringify(concurrentStyles)}`);
  }
  const concurrentWrittenSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (
    !concurrentWrittenSource.includes("className=\"probe flex")
    || Number(concurrentWrittenSource.includes(" p-5 ")) + Number(concurrentWrittenSource.includes(" p-6 ")) !== 1
  ) {
    throw new Error("The serialized concurrent write did not produce exactly one source result.");
  }
  const concurrentUndos = await Promise.all([
    rawJson("/api/undo", { method: "POST", body: "{}" }),
    rawJson("/api/undo", { method: "POST", body: "{}" }),
  ]);
  if (
    concurrentUndos.filter((result) => result.status === 200).length !== 1
    || concurrentUndos.filter((result) => result.status === 409 && result.payload.code === "NOTHING_TO_UNDO").length !== 1
  ) {
    throw new Error(`Concurrent Undo requests did not consume exactly one transaction: ${JSON.stringify(concurrentUndos)}`);
  }
  const concurrentRedos = await Promise.all([
    rawJson("/api/redo", { method: "POST", body: "{}" }),
    rawJson("/api/redo", { method: "POST", body: "{}" }),
  ]);
  if (
    concurrentRedos.filter((result) => result.status === 200).length !== 1
    || concurrentRedos.filter((result) => result.status === 409 && result.payload.code === "NOTHING_TO_REDO").length !== 1
  ) {
    throw new Error(`Concurrent Redo requests did not replay exactly one transaction: ${JSON.stringify(concurrentRedos)}`);
  }
  await json("/api/undo", { method: "POST", body: "{}" });
  const concurrentCleanupSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const temporaryWriteResidue = (await readdir(resolve(liveRoot, "src")))
    .filter((name) => name.includes(".vcc-") && name.endsWith(".tmp"));
  if (
    !concurrentCleanupSource.includes('className="probe flex p-4 gap-4 items-start justify-start rounded-lg bg-white text-base"')
    || temporaryWriteResidue.length > 0
  ) {
    throw new Error(`Concurrent transaction cleanup was incomplete: ${JSON.stringify({ temporaryWriteResidue })}`);
  }
  const stateAfterConcurrentCleanup = await json("/api/state");
  liveElement = stateAfterConcurrentCleanup.model.elements.find((element) => element.className?.includes("probe"));
  const liveWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: liveElement.sourceHash,
      mappingRevision: liveElement.mappingRevision,
      locatorFingerprint: liveElement.locatorFingerprint,
      elementId: liveElement.id,
      property: "padding",
      value: 24,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const liveWrittenSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (
    !liveWrittenSource.includes('className="probe flex p-6 gap-4 items-start justify-start rounded-lg bg-white text-base"')
    || liveWrite.changes[0]?.afterToken !== "p-6"
    || liveWrite.changes[0]?.boundaryDecision?.result !== "DIRECT"
    || Object.entries(liveWrite.changes[0]?.boundaryDecision?.evidence || {})
      .filter(([key]) => key !== "version")
      .some(([, entry]) => entry.status !== "proven")
  ) {
    throw new Error("Mapped live Tailwind padding did not write to the original source file.");
  }
  const updatedPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (!updatedPreviewHtml.includes("padding:24px")) {
    throw new Error("The instrumented runtime did not receive the mapped source update.");
  }
  const dynamicWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: dynamicElement.sourceHash,
      mappingRevision: dynamicElement.mappingRevision,
      locatorFingerprint: dynamicElement.locatorFingerprint,
      elementId: dynamicElement.id,
      property: "padding",
      value: 24,
    }),
  }, 409);
  if (
    dynamicWrite.code !== "LIVE_MAPPING_STALE"
    || dynamicWrite.boundaryDecision?.result !== "RETRYABLE_CONFLICT"
  ) {
    throw new Error("A stale dynamic mapping was not blocked after the live source changed.");
  }
  const liveElementAfterPadding = liveWrite.model.elements.find((element) => element.className?.includes("probe"));
  const atomicStyles = await json("/api/styles", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: liveElementAfterPadding.sourceHash,
      mappingRevision: liveElementAfterPadding.mappingRevision,
      locatorFingerprint: liveElementAfterPadding.locatorFingerprint,
      description: "Atomic visual properties",
      updates: [
        { elementId: liveElementAfterPadding.id, property: "paddingTop", value: 11, breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "marginLeft", value: -7, breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "gap", value: 20, breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "rowGap", value: 9, breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "columnGap", value: 13, breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "backgroundColor", value: "#ff3366", breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "alignItems", value: "end", breakpoint: "base", codeScope: "instance" },
        { elementId: liveElementAfterPadding.id, property: "justifyContent", value: "center", breakpoint: "base", codeScope: "instance" },
      ],
    }),
  });
  const atomicSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (
    atomicStyles.changes.length !== 8
    || !atomicSource.includes("gap-5 items-end justify-center rounded-lg bg-[#ff3366] text-base")
    || !atomicSource.includes("pt-[11px] -ml-[7px]")
    || !atomicSource.includes("gap-y-[9px] gap-x-[13px]")
  ) {
    throw new Error("Live multi-property transaction did not write all static properties atomically.");
  }
  const atomicPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (
    !atomicPreviewHtml.includes("gap:20px")
    || !atomicPreviewHtml.includes("padding-top:11px")
    || !atomicPreviewHtml.includes("margin-left:-7px")
    || !atomicPreviewHtml.includes("row-gap:9px")
    || !atomicPreviewHtml.includes("column-gap:13px")
    || !atomicPreviewHtml.includes("background:#ff3366")
    || !atomicPreviewHtml.includes("align-items:flex-end")
    || !atomicPreviewHtml.includes("justify-content:center")
  ) {
    throw new Error("Live multi-property transaction did not reach the running preview.");
  }
  const atomicUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const atomicUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (
    !atomicUndoneSource.includes("p-6 gap-4 items-start justify-start rounded-lg bg-white text-base")
    || atomicUndoneSource.includes("bg-[#ff3366]")
    || !atomicUndo.canUndo
  ) {
    throw new Error("Atomic Undo did not roll back the complete property set.");
  }
  const liveUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const liveUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (!liveUndoneSource.includes('className="probe flex p-4 gap-4 items-start justify-start rounded-lg bg-white text-base"') || !liveUndo.canRedo) {
    throw new Error("Mapped live source Undo did not restore the original file.");
  }
  const currentDynamicElement = liveUndo.model.elements.find((element) => !element.editable);
  const unsafeDynamicWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: currentDynamicElement.sourceHash,
      mappingRevision: currentDynamicElement.mappingRevision,
      locatorFingerprint: currentDynamicElement.locatorFingerprint,
      elementId: currentDynamicElement.id,
      property: "padding",
      value: 24,
    }),
  }, 422);
  if (
    unsafeDynamicWrite.code !== "BOUNDARY_UNSUPPORTED"
    || unsafeDynamicWrite.boundaryDecision?.result !== "UNSUPPORTED"
    || !unsafeDynamicWrite.boundaryDecision?.gapFamily
  ) {
    throw new Error(`Dynamic className did not remain behind the deterministic capability boundary: ${JSON.stringify(unsafeDynamicWrite)}`);
  }

  const targetBeforeExternalSave = liveUndo.model.elements.find((element) => element.className?.includes("probe"));
  const externalSource = liveUndoneSource.replace(
    '    <>\n      <main className="probe',
    '    <>\n      <main className="inserted p-2 rounded-sm">Inserted sibling</main>\n      <main className="probe',
  );
  await writeFile(resolve(liveRoot, "src/Card.tsx"), externalSource, "utf8");
  const rebuilt = await waitForState((state) => (
    state.project.mapping.revision > targetBeforeExternalSave.mappingRevision
    && state.model.elements.length === 5
  ));
  const targetAfterExternalSave = rebuilt.model.elements.find((element) => element.className?.includes("probe"));
  if (
    !targetAfterExternalSave
    || targetAfterExternalSave.id !== targetBeforeExternalSave.id
    || targetAfterExternalSave.locatorFingerprint !== targetBeforeExternalSave.locatorFingerprint
    || targetAfterExternalSave.mappingRevision === targetBeforeExternalSave.mappingRevision
  ) {
    throw new Error("A distinct same-tag sibling insertion did not preserve the target's stable locator.");
  }
  const staleLocatorWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: targetBeforeExternalSave.sourceHash,
      mappingRevision: targetBeforeExternalSave.mappingRevision,
      locatorFingerprint: targetBeforeExternalSave.locatorFingerprint,
      elementId: targetBeforeExternalSave.id,
      property: "borderRadius",
      value: 16,
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (staleLocatorWrite.code !== "LIVE_MAPPING_STALE") {
    throw new Error("An old mapping revision was not blocked after an external sibling insertion.");
  }
  const radiusWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: targetAfterExternalSave.sourceHash,
      mappingRevision: targetAfterExternalSave.mappingRevision,
      locatorFingerprint: targetAfterExternalSave.locatorFingerprint,
      elementId: targetAfterExternalSave.id,
      property: "borderRadius",
      value: 16,
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const radiusSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (
    !radiusSource.includes('className="inserted p-2 rounded-sm"')
    || !radiusSource.includes('className="probe flex p-4 gap-4 items-start justify-start rounded-2xl bg-white text-base"')
    || radiusWrite.changes[0]?.afterToken !== "rounded-2xl"
  ) {
    throw new Error("Stable locator radius writeback changed the wrong same-tag sibling.");
  }
  const radiusPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (!radiusPreviewHtml.includes("border-radius:16px")) {
    throw new Error("Radius source write succeeded but the running preview did not apply the computed radius.");
  }
  const radiusUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const radiusUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (!radiusUndoneSource.includes('className="probe flex p-4 gap-4 items-start justify-start rounded-lg bg-white text-base"') || !radiusUndo.source.includes("Inserted sibling")) {
    throw new Error("Radius Undo did not restore the externally rebuilt source safely.");
  }
  const textTarget = radiusUndo.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live title"'));
  const textHashConflict = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-text-hash",
      mappingRevision: textTarget.mappingRevision,
      locatorFingerprint: textTarget.locatorFingerprint,
      elementId: textTarget.id,
      property: "textContent",
      value: "Must not write",
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (textHashConflict.code !== "SOURCE_CONFLICT") {
    throw new Error("M3-A1 text write did not enforce source-hash conflict protection.");
  }
  const textWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: textTarget.sourceHash,
      mappingRevision: textTarget.mappingRevision,
      locatorFingerprint: textTarget.locatorFingerprint,
      elementId: textTarget.id,
      property: "textContent",
      value: "Updated <live> title",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const textWrittenSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const textWrittenElement = textWrite.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live title"'));
  const textWrittenPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (
    !textWrittenSource.includes("Updated &lt;live&gt; title")
    || textWrite.changes[0]?.beforeToken !== "Live project title"
    || textWrite.changes[0]?.afterToken !== "Updated <live> title"
    || textWrittenElement?.id !== textTarget.id
    || textWrittenElement?.locatorFingerprint !== textTarget.locatorFingerprint
    || !textWrittenPreviewHtml.includes("Updated &lt;live&gt; title")
  ) {
    throw new Error("M3-A1 text Commit, Diff, stable mapping, or running preview update failed.");
  }
  const textUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const textUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const textUndoPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (!textUndoneSource.includes("Live project title") || !textUndoPreviewHtml.includes("Live project title") || !textUndo.canRedo) {
    throw new Error("M3-A1 text Undo did not restore source and running preview.");
  }
  const textRedo = await json("/api/redo", { method: "POST", body: "{}" });
  const textRedoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  if (!textRedoneSource.includes("Updated &lt;live&gt; title") || !textRedo.canUndo) {
    throw new Error("M3-A1 text Redo did not restore the committed text transaction.");
  }
  const textFinalUndo = await json("/api/undo", { method: "POST", body: "{}" });
  if (!textFinalUndo.source.includes("Live project title")) {
    throw new Error("M3-A1 text cleanup Undo did not restore the live regression project.");
  }
  const hrefTarget = textFinalUndo.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live docs"'));
  const hrefHashConflict = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-href-hash",
      mappingRevision: hrefTarget.mappingRevision,
      locatorFingerprint: hrefTarget.locatorFingerprint,
      elementId: hrefTarget.id,
      property: "href",
      value: "/must-not-write",
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (hrefHashConflict.code !== "SOURCE_CONFLICT") {
    throw new Error("M3-A2 href write did not enforce source-hash conflict protection.");
  }
  const hrefWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: hrefTarget.sourceHash,
      mappingRevision: hrefTarget.mappingRevision,
      locatorFingerprint: hrefTarget.locatorFingerprint,
      elementId: hrefTarget.id,
      property: "href",
      value: "/guides?tab=canvas&mode=edit",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const hrefWrittenSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const hrefWrittenElement = hrefWrite.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live docs"'));
  const hrefWrittenPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (
    !hrefWrittenSource.includes('href="/guides?tab=canvas&amp;mode=edit"')
    || hrefWrite.changes[0]?.beforeToken !== "/docs"
    || hrefWrite.changes[0]?.afterToken !== "/guides?tab=canvas&mode=edit"
    || hrefWrittenElement?.id !== hrefTarget.id
    || hrefWrittenElement?.locatorFingerprint !== hrefTarget.locatorFingerprint
    || !hrefWrittenPreviewHtml.includes('href="/guides?tab=canvas&amp;mode=edit"')
  ) {
    throw new Error("M3-A2 href Commit, Diff, stable mapping, or running preview update failed.");
  }
  const hrefUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const hrefUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const hrefUndoPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (!hrefUndoneSource.includes('href="/docs"') || !hrefUndoPreviewHtml.includes('href="/docs"') || !hrefUndo.canRedo) {
    throw new Error("M3-A2 href Undo did not restore source and running preview.");
  }
  const hrefRedo = await json("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8")).includes('href="/guides?tab=canvas&amp;mode=edit"') || !hrefRedo.canUndo) {
    throw new Error("M3-A2 href Redo did not restore the committed href transaction.");
  }
  const hrefFinalUndo = await json("/api/undo", { method: "POST", body: "{}" });
  if (!hrefFinalUndo.source.includes('href="/docs"')) {
    throw new Error("M3-A2 href cleanup Undo did not restore the live regression project.");
  }
  const targetTarget = hrefFinalUndo.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live docs"'));
  const targetHashConflict = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: "stale-target-hash",
      mappingRevision: targetTarget.mappingRevision,
      locatorFingerprint: targetTarget.locatorFingerprint,
      elementId: targetTarget.id,
      property: "target",
      value: "_blank",
      breakpoint: "base",
      codeScope: "instance",
    }),
  }, 409);
  if (targetHashConflict.code !== "SOURCE_CONFLICT") {
    throw new Error("M3-A3 target write did not enforce source-hash conflict protection.");
  }
  const targetWrite = await json("/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: targetTarget.sourceHash,
      mappingRevision: targetTarget.mappingRevision,
      locatorFingerprint: targetTarget.locatorFingerprint,
      elementId: targetTarget.id,
      property: "target",
      value: "_blank",
      breakpoint: "base",
      codeScope: "instance",
    }),
  });
  const targetWrittenSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const targetWrittenElement = targetWrite.model.elements.find((element) => element.sourceSnippet.includes('aria-label="Live docs"'));
  const targetWrittenPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (
    !targetWrittenSource.includes('target="_blank" rel="noopener"')
    || targetWrite.changes[0]?.beforeToken !== "_self"
    || targetWrite.changes[0]?.afterToken !== "_blank"
    || targetWrittenElement?.id !== targetTarget.id
    || targetWrittenElement?.locatorFingerprint !== targetTarget.locatorFingerprint
    || !targetWrittenPreviewHtml.includes('target="_blank"')
  ) {
    throw new Error("M3-A3 target Commit, Diff, stable mapping, safe rel, or running preview update failed.");
  }
  const targetUndo = await json("/api/undo", { method: "POST", body: "{}" });
  const targetUndoneSource = await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8");
  const targetUndoPreviewHtml = await (await fetch(live.project.runtime.baseUrl)).text();
  if (!targetUndoneSource.includes('target="_self"') || !targetUndoPreviewHtml.includes('target="_self"') || !targetUndo.canRedo) {
    throw new Error("M3-A3 target Undo did not restore source and running preview.");
  }
  const targetRedo = await json("/api/redo", { method: "POST", body: "{}" });
  if (!(await readFile(resolve(liveRoot, "src/Card.tsx"), "utf8")).includes('target="_blank"') || !targetRedo.canUndo) {
    throw new Error("M3-A3 target Redo did not restore the committed target transaction.");
  }
  const targetFinalUndo = await json("/api/undo", { method: "POST", body: "{}" });
  if (!targetFinalUndo.source.includes('target="_self"')) {
    throw new Error("M3-A3 target cleanup Undo did not restore the live regression project.");
  }
  const addedPath = resolve(liveRoot, "src/Added.tsx");
  const movedPath = resolve(liveRoot, "src/Moved.tsx");
  await writeFile(addedPath, 'export function Added() { return <aside className="p-2 rounded-sm">Added file</aside>; }\n', "utf8");
  const addedState = await waitForState((state) => state.model.elements.some((element) => element.sourcePath === "src/Added.tsx"));
  if (!addedState.project.mapping.fileCount || !addedState.model.elements.some((element) => element.text === "Added file")) {
    throw new Error("A newly created JSX file was not added to the live source index.");
  }
  await rename(addedPath, movedPath);
  const movedState = await waitForState((state) => (
    state.model.elements.some((element) => element.sourcePath === "src/Moved.tsx")
    && !state.model.elements.some((element) => element.sourcePath === "src/Added.tsx")
  ));
  if (!movedState.model.elements.some((element) => element.text === "Added file")) {
    throw new Error("A moved JSX file did not retain its indexed source element.");
  }
  await rm(movedPath, { force: true });
  await waitForState((state) => !state.model.elements.some((element) => element.sourcePath === "src/Moved.tsx"));
  directLiveRuntime = await startVisualCodeCanvasBrowser({ projectDir: liveRoot, port: 0 });
  const directLiveStateResponse = await fetch(new URL("/api/state", directLiveRuntime.url));
  const directLiveState = await directLiveStateResponse.json();
  if (
    !directLiveStateResponse.ok
    || directLiveRuntime.projectMode !== "live"
    || directLiveRuntime.fixturePath !== null
    || directLiveState.project.mode !== "live"
  ) {
    throw new Error("Starting Visual Code Canvas directly from a live project failed.");
  }
  await directLiveRuntime.close();
  directLiveRuntime = null;

  process.stdout.write(`${JSON.stringify({
    ok: true,
    phase: "M1-interaction",
    surface: "browser",
    checks: [
      "fullscreen-infinite-canvas-shell",
      "ast-source-model",
      "nested-selection-instrumentation",
      "interaction-edit-mode-switch",
      "interaction-route-capture-bridge",
      "interaction-route-lock-on-edit",
      "live-route-control-param-sanitization",
      "live-runtime-property-revision-guard",
      "interaction-history-navigation-controls",
      "interaction-external-navigation-guard",
      "next-app-route-discovery",
      "navigator-pages-design-source-tabs",
      "navigator-parent-child-route-tree",
      "navigator-route-tree-expand-collapse",
      "static-page-five-frame-switch",
      "dynamic-route-template-read-only",
      "active-frame-source-layer-tree",
      "design-layer-projection-v1",
      "design-source-shared-selection-target",
      "layer-tree-exact-text-target-range-selection",
      "element-target-readonly-accessible-name-source",
      "text-target-readonly-typography-source",
      "selection-readonly-source-no-preview-commit",
      "fixture-selection-readonly-source-runtime",
      "inspector-parent-child-neighborhood",
      "deepest-mapped-single-click",
      "layer-tree-selection-focus",
      "exact-responsive-frame-viewport",
      "tailwind-extended-font-scale",
      "breakpoint-effect-feedback",
      "pointerdown-selection-and-blank-clear",
      "visual-gap-handle-instrumentation",
      "shared-fixture-live-canvas-geometry-overlay",
      "figma-four-corner-selection-handles",
      "single-geometry-selection-renderer",
      "edit-mode-native-text-selection-suppression",
      "figma-alt-option-distance-measurement",
      "geometry-property-range-focus",
      "iframe-wheel-zoom-bridge",
      "iframe-native-scroll-modifier-zoom",
      "iframe-space-drag-canvas-pan",
      "selected-element-direct-controls",
      "property-input-blur-commit",
      "live-preview-frozen-success-settlement",
      "live-preview-frozen-failure-cancel",
      "fixture-preview-complete-property-contract",
      "fixture-preview-commit-adopt-cancel-baseline",
      "text-target-blur-selection-switch-frozen-commit-undo",
      "five-default-responsive-frames",
      "resize-without-iframe-reload",
      "elastic-frame-close",
      "layout-undo-preserves-sibling-iframes",
      "fixture-preview-in-place-sync",
      "active-frame-only-manual-refresh",
      "base-writeback",
      "breakpoint-writeback",
      "closed-responsive-range-writeback",
      "text-enum-browser-default-closed-range-writeback",
      "static-jsx-text-writeback",
      "static-jsx-href-writeback",
      "static-jsx-target-writeback",
      "font-size-writeback",
      "one-pixel-arbitrary-tailwind-writeback",
      "parent-gap-writeback",
      "two-axis-flex-alignment-writeback",
      "in-dom-iro-color-picker",
      "arbitrary-hex-alpha-writeback",
      "foreground-color-writeback-currentcolor-safety",
      "font-weight-line-height-letter-spacing-writeback",
      "font-family-text-align-atomic-writeback",
      "text-enum-base-atomic-writeback",
      "text-target-hmr-rebase-followup-preview-commit",
      "text-target-commit-undo-redo-editability",
      "text-enum-conflict-writeback-rejection",
      "text-decoration-line-only-preview-cancel-baseline",
      "text-enum-runtime-source-fail-closed",
      "hmr-confirmed-preview-settlement",
      "absolute-position-writeback",
      "undo-redo",
      "external-conflict-protection",
      "project-path-import",
      "long-lived-runtime-project-switch",
      "next-vite-project-detection",
      "next-shadow-workspace-webpack-runtime",
      "next-14-shadow-workspace-default-webpack-runtime",
      "real-dev-server-startup",
      "direct-live-project-launch",
      "live-responsive-preview-state",
      "live-shadow-source-id-mapping",
      "live-stable-locator-fingerprint",
      "live-author-node-v2-distinct-source-identity",
      "live-external-save-mapping-rebuild",
      "live-stale-mapping-revision-block",
      "live-static-padding-writeback",
      "live-four-side-spacing-preview-writeback",
      "live-axis-gap-preview-writeback",
      "live-static-jsx-text-preview-commit",
      "live-static-jsx-string-expression-writeback",
      "live-static-jsx-text-base-only-context",
      "live-static-jsx-text-hmr-diff-undo-redo",
      "live-static-jsx-text-conflict-protection",
      "live-dynamic-text-read-only-boundaries",
      "live-static-local-list-text-writeback",
      "live-repeated-instance-runtime-identity",
      "live-component-fragment-repeat-style-isolation",
      "live-expression-free-template-classname",
      "live-value-provenance-static-component-children",
      "live-value-provenance-component-props",
      "live-value-provenance-local-array-object",
      "live-static-jsx-href-preview-commit",
      "live-static-jsx-href-base-only-context",
      "live-static-jsx-href-hmr-diff-undo-redo",
      "live-static-jsx-href-conflict-protection",
      "live-dynamic-href-read-only-boundaries",
      "live-unsafe-href-protocol-rejection",
      "live-static-jsx-target-preview-commit",
      "live-static-jsx-target-base-only-context",
      "live-static-jsx-target-hmr-diff-undo-redo",
      "live-static-jsx-target-conflict-protection",
      "live-dynamic-named-target-read-only-boundaries",
      "live-blank-target-safe-rel-gate",
      "live-static-radius-writeback",
      "live-radius-running-preview-style",
      "live-static-gap-color-font-alignment-writeback",
      "live-multi-property-atomic-writeback",
      "live-concurrent-write-serialization",
      "live-concurrent-undo-redo-serialization",
      "live-unique-atomic-temporary-files",
      "live-component-impact-index",
      "live-parent-layout-ownership",
      "live-prop-cva-token-ownership-classification",
      "property-definition-source-adapter-protocol",
      "structured-edit-context",
      "resolved-property-write-target",
      "unified-read-only-reasons",
      "instance-override-target-v1",
      "component-callsite-instance-override",
      "fixture-live-coverage-report",
      "live-source-add-move-remove-index",
      "live-same-tag-sibling-write-safety",
      "live-mapping-conflict-safety",
      "live-dynamic-class-safety",
      "live-source-undo",
      "deterministic-boundary-no-automatic-model-routing",
    ],
  }, null, 2)}\n`);
} finally {
  if (directLiveRuntime) await directLiveRuntime.close();
  await runtime.close();
  await rm(root, { recursive: true, force: true });
  if (liveRoot) await rm(liveRoot, { recursive: true, force: true });
}
