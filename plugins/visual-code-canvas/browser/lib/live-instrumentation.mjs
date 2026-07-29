import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, relative, resolve, sep } from "node:path";

import { instrumentLiveSource } from "./source-model.mjs";
import { canvasGeometryRuntimeSource } from "./canvas-geometry-runtime.mjs";
import {
  createStylePreviewSessionController,
  runtimeTextRangesFromChildNodes,
} from "./runtime-selection.mjs";
import { normalizeCssColorToHex } from "../public/color-utils.js";
import {
  PREVIEW_STYLE_PROPERTY_NAMES,
  targetKindForProperty,
} from "../public/selection-targets.js";
import { stripVccControlParams } from "../public/url-utils.js";
import {
  LIVE_EDITABLE_PROPERTIES,
  PROPERTY_REGISTRY,
  buildPropertyCoverageReport,
  createEditContext,
  createBoundaryDecision,
  createDirectBoundaryDecision,
  createReadOnlyReason,
  createResolvedProperty,
  createValueProvenance,
  createWriteTarget,
} from "./property-protocol.mjs";

const COPY_EXCLUDES = new Set([".git", ".next", ".vite", "dist", "node_modules"]);
const JSX_EXTENSIONS = new Set([".jsx", ".tsx"]);
const NEXT_LAYOUTS = new Set([
  "app/layout.jsx",
  "app/layout.tsx",
  "src/app/layout.jsx",
  "src/app/layout.tsx",
]);

export function runtimeInstancePathMatches(candidatePath, desiredPath) {
  return Array.isArray(candidatePath)
    && Array.isArray(desiredPath)
    && candidatePath.length === desiredPath.length
    && candidatePath.every((entry, index) => (
      entry?.elementId === desiredPath[index]?.elementId
      && entry?.instanceIndex === desiredPath[index]?.instanceIndex
      && (
        entry?.stableKey == null && desiredPath[index]?.stableKey == null
        || entry?.stableKey != null && entry.stableKey === desiredPath[index]?.stableKey
      )
    ));
}

export { runtimeTextRangesFromChildNodes };

function normalizeRelativePath(value) {
  return value.split(sep).join("/");
}

function copyFilter(sourcePath) {
  return !sourcePath.split(sep).some((segment) => COPY_EXCLUDES.has(segment));
}

async function collectJsxFiles(root, current = root, result = []) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (COPY_EXCLUDES.has(entry.name)) continue;
    const fullPath = resolve(current, entry.name);
    if (entry.isDirectory()) {
      await collectJsxFiles(root, fullPath, result);
      continue;
    }
    if (!entry.isFile() || !JSX_EXTENSIONS.has(extname(entry.name))) continue;
    result.push({
      fullPath,
      relativePath: normalizeRelativePath(relative(root, fullPath)),
    });
  }
  return result;
}

export function visualFreezeReleaseReady({
  now,
  startedAt,
  lastMutationAt,
  mutationSeen,
  requireMutation,
  releaseRequestedAt,
}) {
  if (releaseRequestedAt == null) return false;
  const minimumElapsed = now - startedAt >= 250;
  const mutationConfirmed = !requireMutation || mutationSeen;
  const mutationQuiet = !mutationSeen || now - lastMutationAt >= 220;
  return minimumElapsed && mutationConfirmed && mutationQuiet;
}

export function bridgeSource() {
  return `(() => {
  ${canvasGeometryRuntimeSource()}
  const runtimeInstancePathMatches = ${runtimeInstancePathMatches.toString()};
  const runtimeTextRangesFromChildNodes = ${runtimeTextRangesFromChildNodes.toString()};
  const createStylePreviewSessionController = ${createStylePreviewSessionController.toString()};
  const previewStyleProperties = new Set(${JSON.stringify(PREVIEW_STYLE_PROPERTY_NAMES)});
  const normalizeCssColorToHex = ${normalizeCssColorToHex.toString()};
  const stripVccControlParams = ${stripVccControlParams.toString()};
  const visualFreezeReleaseReady = ${visualFreezeReleaseReady.toString()};
  if (window.__VCC_LIVE_BRIDGE__) return;
  window.__VCC_LIVE_BRIDGE__ = true;
  let frameId = new URL(location.href).searchParams.get("__vcc_frame") || "live-frame";
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(platform);
  let depth = 0;
  let selectedId = null;
  let selectedInstanceIndex = null;
  let selectedRuntimeId = null;
  let selectedSelectionTarget = null;
  let runtimeIdCounter = 0;
  const runtimeIds = new WeakMap();
  let hoverId = null;
  let interactionMode = "edit";
  let spacePanPressed = false;
  let framePan = null;
  let frameTreeTimer = null;
  let frameTreeSignature = "";
  let runtimeRevision = null;
  let latestRuntimeConfirmationRevision = null;
  let visualFreeze = null;
  let navigationSignature = "";
  const previewSettlements = new Map();
  const stylePreviewSessions = createStylePreviewSessionController();

  const style = document.createElement("style");
  style.dataset.vccBridge = "true";
  style.textContent = [
    '[data-vcc-source-id]{transition:outline-color .12s ease,box-shadow .12s ease}',
    '[data-vcc-live-hover="true"]{outline:1px solid #60a5fa!important;outline-offset:2px}',
    '[data-vcc-visual-freeze]{position:fixed!important;inset:0!important;z-index:2147483646!important;overflow:hidden!important;pointer-events:none!important;contain:strict!important}',
    'html[data-vcc-space-pan="true"],html[data-vcc-space-pan="true"] *{cursor:grab!important}',
    'html[data-vcc-frame-panning="true"],html[data-vcc-frame-panning="true"] *{cursor:grabbing!important}',
  ].join("");
  const interactionStyle = document.createElement("style");
  interactionStyle.dataset.vccInteractionStyle = "true";
  interactionStyle.textContent = '::selection{background:transparent!important;color:inherit!important}';
  interactionStyle.disabled = interactionMode !== "edit";

  function mountBridgeStyle() {
    const target = document.head || document.documentElement;
    if (!target) return false;
    if (!style.isConnected) target.append(style);
    if (!interactionStyle.isConnected) target.append(interactionStyle);
    return true;
  }

  function setDocumentDataset(name, value) {
    const target = document.documentElement || document.body;
    if (!target) return false;
    if (value == null) delete target.dataset[name];
    else target.dataset[name] = value;
    return true;
  }

  function clearNativeTextSelection() {
    const selection = globalThis.getSelection?.();
    if (selection?.rangeCount) selection.removeAllRanges();
  }

  if (!mountBridgeStyle()) addEventListener("DOMContentLoaded", mountBridgeStyle, { once: true });

  function post(type, payload = {}) {
    parent.postMessage({ type, frameId, ...payload }, "*");
  }

  function removeVisualFreeze(current) {
    if (visualFreeze !== current) return;
    visualFreeze = null;
    clearTimeout(current.timeout);
    clearTimeout(current.releaseTimer);
    current.observer?.disconnect();
    current.overlay.remove();
    post("vcc:visual-freeze-ended", { freezeId: current.id });
  }

  function scheduleVisualFreezeRelease(current) {
    if (visualFreeze !== current || current.releaseTimer || current.releasePending) return;
    const check = () => {
      current.releaseTimer = null;
      if (visualFreeze !== current || current.releaseRequestedAt == null) return;
      const now = performance.now();
      if (visualFreezeReleaseReady({ now, ...current })) {
        current.releasePending = true;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          current.releasePending = false;
          if (visualFreeze !== current) return;
          const finalNow = performance.now();
          if (visualFreezeReleaseReady({ now: finalNow, ...current })) {
            removeVisualFreeze(current);
            return;
          }
          scheduleVisualFreezeRelease(current);
        }));
        return;
      }
      current.releaseTimer = setTimeout(check, 40);
    };
    current.releaseTimer = setTimeout(check, 40);
  }

  function endVisualFreeze(freezeId, {
    immediate = false,
    requireMutation = true,
  } = {}) {
    if (!visualFreeze || (freezeId && visualFreeze.id !== freezeId)) return;
    const current = visualFreeze;
    if (immediate) {
      removeVisualFreeze(current);
      return;
    }
    current.requireMutation = current.requireMutation || requireMutation;
    if (current.releaseRequestedAt == null) current.releaseRequestedAt = performance.now();
    scheduleVisualFreezeRelease(current);
  }

  function copyFrozenControlState(sourceRoot, cloneRoot) {
    const sourceControls = sourceRoot.querySelectorAll("input, textarea, select, canvas");
    const cloneControls = cloneRoot.querySelectorAll("input, textarea, select, canvas");
    for (let index = 0; index < Math.min(sourceControls.length, cloneControls.length); index += 1) {
      const source = sourceControls[index];
      const clone = cloneControls[index];
      if (source.tagName === "CANVAS" && clone.tagName === "CANVAS") {
        clone.width = source.width;
        clone.height = source.height;
        try {
          clone.getContext("2d")?.drawImage(source, 0, 0);
        } catch {
          // Cross-origin canvas content remains blank in the temporary visual freeze.
        }
        continue;
      }
      if ("value" in source && "value" in clone) clone.value = source.value;
      if ("checked" in source && "checked" in clone) clone.checked = source.checked;
      if ("selectedIndex" in source && "selectedIndex" in clone) clone.selectedIndex = source.selectedIndex;
    }
  }

  function beginVisualFreeze(message) {
    const freezeId = String(message.freezeId || "");
    if (!freezeId || !document.body) return;
    if (visualFreeze?.id === freezeId) {
      post("vcc:visual-freeze-ready", { freezeId });
      return;
    }
    endVisualFreeze(null, { immediate: true });
    const overlay = document.createElement("div");
    overlay.dataset.vccVisualFreeze = freezeId;
    overlay.setAttribute("aria-hidden", "true");
    const bodyClone = document.body.cloneNode(true);
    bodyClone.querySelectorAll("script,[data-vcc-visual-freeze]").forEach((node) => node.remove());
    bodyClone.dataset.vccVisualFreezeBody = "true";
    const bodyStyle = getComputedStyle(document.body);
    Object.assign(bodyClone.style, {
      position: "absolute",
      left: String(-globalThis.scrollX) + "px",
      top: String(-globalThis.scrollY) + "px",
      width: String(Math.max(document.documentElement.scrollWidth, document.documentElement.clientWidth)) + "px",
      minHeight: String(Math.max(document.documentElement.scrollHeight, document.documentElement.clientHeight)) + "px",
      margin: bodyStyle.margin,
      background: bodyStyle.background,
      pointerEvents: "none",
      overflow: "visible",
    });
    copyFrozenControlState(document.body, bodyClone);
    overlay.append(bodyClone);
    document.documentElement.append(overlay);
    const current = {
      id: freezeId,
      overlay,
      startedAt: performance.now(),
      lastMutationAt: performance.now(),
      mutationSeen: false,
      requireMutation: false,
      releaseRequestedAt: null,
      releaseTimer: null,
      releasePending: false,
      observer: null,
      timeout: null,
    };
    current.observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((mutation) => (
        mutation.type !== "attributes"
        || !String(mutation.attributeName || "").startsWith("data-vcc-")
      ));
      if (!relevant) return;
      current.mutationSeen = true;
      current.lastMutationAt = performance.now();
    });
    current.observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    current.timeout = setTimeout(() => {
      if (visualFreeze === current) removeVisualFreeze(current);
    }, 10_000);
    visualFreeze = current;
    post("vcc:visual-freeze-ready", { freezeId });
  }

  function navigationSnapshot(reason) {
    const url = stripVccControlParams(new URL(location.href));
    const route = url.pathname + url.search + url.hash || "/";
    const browserNavigation = globalThis.navigation;
    return {
      route,
      href: url.href,
      reason,
      canGoBack: browserNavigation ? Boolean(browserNavigation.canGoBack) : history.length > 1,
      canGoForward: browserNavigation ? Boolean(browserNavigation.canGoForward) : false,
    };
  }

  function postNavigation(reason = "location") {
    const snapshot = navigationSnapshot(reason);
    const signature = JSON.stringify([
      snapshot.route,
      snapshot.canGoBack,
      snapshot.canGoForward,
    ]);
    if (signature === navigationSignature && reason !== "load") return;
    navigationSignature = signature;
    post("vcc:navigation", snapshot);
  }

  function scheduleNavigation(reason) {
    setTimeout(() => postNavigation(reason), 0);
  }

  const originalPushState = history.pushState.bind(history);
  history.pushState = (...args) => {
    const result = originalPushState(...args);
    scheduleNavigation("pushState");
    return result;
  };
  const originalReplaceState = history.replaceState.bind(history);
  history.replaceState = (...args) => {
    const result = originalReplaceState(...args);
    scheduleNavigation("replaceState");
    return result;
  };
  addEventListener("popstate", () => scheduleNavigation("popstate"));
  addEventListener("hashchange", () => scheduleNavigation("hashchange"));
  addEventListener("pageshow", () => scheduleNavigation("pageshow"));
  globalThis.navigation?.addEventListener?.("currententrychange", () => scheduleNavigation("currententrychange"));

  function setSpacePan(pressed, notify = false) {
    spacePanPressed = Boolean(pressed);
    setDocumentDataset("vccSpacePan", spacePanPressed ? "true" : null);
    if (notify) post("vcc:space-pan-state", { pressed: spacePanPressed });
  }

  function pointerCoordinates(event) {
    return {
      screenX: Number.isFinite(event.screenX) ? event.screenX : event.clientX,
      screenY: Number.isFinite(event.screenY) ? event.screenY : event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
    };
  }

  function flushFramePanMove() {
    if (!framePan || !framePan.pendingCoordinates) return;
    const coordinates = framePan.pendingCoordinates;
    framePan.pendingCoordinates = null;
    framePan.moveFrame = null;
    post("vcc:canvas-pan-move", coordinates);
  }

  function scheduleFramePanMove(event) {
    if (!framePan) return;
    framePan.pendingCoordinates = pointerCoordinates(event);
    if (framePan.moveFrame == null) framePan.moveFrame = requestAnimationFrame(flushFramePanMove);
  }

  function finishFramePan(event) {
    if (!framePan || (event?.pointerId != null && event.pointerId !== framePan.pointerId)) return;
    if (framePan.moveFrame != null) cancelAnimationFrame(framePan.moveFrame);
    flushFramePanMove();
    if (framePan.target?.hasPointerCapture?.(framePan.pointerId)) {
      framePan.target.releasePointerCapture(framePan.pointerId);
    }
    framePan = null;
    setDocumentDataset("vccFramePanning", null);
    post("vcc:canvas-pan-end");
  }

  function sourcePath(target) {
    const path = [];
    let current = target?.closest?.("[data-vcc-source-id]") || null;
    while (current) {
      path.unshift(current.dataset.vccSourceId);
      current = current.parentElement?.closest?.("[data-vcc-source-id]") || null;
    }
    return path;
  }

  function runtimeText(element) {
    const explicit = element.getAttribute("aria-label")
      || element.getAttribute("alt")
      || element.getAttribute("title");
    const direct = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.nodeValue || "")
      .join(" ");
    return String(explicit || direct || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  }

  function runtimeTextRanges(element) {
    if (!element) return [];
    const ownerRuntimeId = runtimeId(element);
    return runtimeTextRangesFromChildNodes(element.childNodes).map((range) => ({
      ...range,
      runtimeTextId: ownerRuntimeId + ":text:" + range.directTextIndex,
    }));
  }

  function runtimeTextRangeAtPoint(element, clientX, clientY) {
    const ranges = runtimeTextRanges(element);
    if (!ranges.length) return null;
    const caretPosition = document.caretPositionFromPoint?.(clientX, clientY) || null;
    const caretRange = caretPosition ? null : document.caretRangeFromPoint?.(clientX, clientY) || null;
    const textNode = caretPosition?.offsetNode || caretRange?.startContainer || null;
    if (textNode?.parentNode === element && textNode.nodeType === 3) {
      const textNodeIndex = Array.from(element.childNodes).indexOf(textNode);
      const matched = ranges.find((range) => range.textNodeIndex === textNodeIndex);
      if (matched) return matched;
    }
    return ranges.length === 1 ? ranges[0] : null;
  }

  function sourceInstances(id) {
    if (!id) return [];
    return [...document.querySelectorAll('[data-vcc-source-id="' + CSS.escape(id) + '"]')];
  }

  function runtimeId(element) {
    if (!element) return null;
    let id = runtimeIds.get(element);
    if (!id) {
      runtimeIdCounter += 1;
      id = frameId + ":runtime:" + runtimeIdCounter;
      runtimeIds.set(element, id);
    }
    return id;
  }

  function runtimeProperties(element) {
    if (!element) return {};
    const computed = getComputedStyle(element);
    const pixel = (value) => {
      const number = Number.parseFloat(value);
      return Number.isFinite(number) ? number : 0;
    };
    const enumValue = (value) => ({
      "flex-start": "start",
      "flex-end": "end",
      "space-between": "between",
      "space-around": "around",
      "space-evenly": "evenly",
    })[value] || value;
    return {
      paddingTop: pixel(computed.paddingTop),
      paddingRight: pixel(computed.paddingRight),
      paddingBottom: pixel(computed.paddingBottom),
      paddingLeft: pixel(computed.paddingLeft),
      marginTop: pixel(computed.marginTop),
      marginRight: pixel(computed.marginRight),
      marginBottom: pixel(computed.marginBottom),
      marginLeft: pixel(computed.marginLeft),
      borderRadius: pixel(computed.borderTopLeftRadius),
      gap: pixel(computed.gap),
      rowGap: pixel(computed.rowGap),
      columnGap: pixel(computed.columnGap),
      backgroundColor: normalizeCssColorToHex(computed.backgroundColor),
      fontSize: pixel(computed.fontSize),
      fontFamily: computed.fontFamily,
      fontWeight: computed.fontWeight,
      lineHeight: pixel(computed.lineHeight),
      letterSpacing: computed.letterSpacing === "normal" ? 0 : pixel(computed.letterSpacing),
      color: normalizeCssColorToHex(computed.color),
      textAlign: computed.textAlign,
      textDecoration: computed.textDecorationLine,
      textTransform: computed.textTransform,
      whiteSpace: computed.whiteSpace,
      alignItems: enumValue(computed.alignItems),
      justifyContent: enumValue(computed.justifyContent),
    };
  }

  const typographySourceFields = [
    ["fontFamily", "font-family"],
    ["fontSize", "font-size"],
    ["fontWeight", "font-weight"],
    ["lineHeight", "line-height"],
    ["letterSpacing", "letter-spacing"],
    ["color", "color"],
    ["textAlign", "text-align"],
    ["textDecoration", "text-decoration-line", "textDecorationLine"],
    ["textTransform", "text-transform"],
    ["whiteSpace", "white-space"],
  ];

  function boundedRuntimeText(value, limit = 160) {
    return String(value || "").replace(/\\s+/g, " ").trim().slice(0, limit);
  }

  function declarationValue(style, property) {
    const direct = boundedRuntimeText(style?.getPropertyValue?.(property), 120);
    if (direct) return direct;
    if (property.startsWith("font-") || property === "line-height") {
      return boundedRuntimeText(style?.getPropertyValue?.("font"), 120);
    }
    if (property === "text-decoration-line") {
      return boundedRuntimeText(style?.getPropertyValue?.("text-decoration"), 120);
    }
    return "";
  }

  function declarationEvidence(style, property) {
    if (property === "text-decoration-line") {
      const line = boundedRuntimeText(style?.getPropertyValue?.(property), 120).toLowerCase();
      const shorthand = boundedRuntimeText(style?.getPropertyValue?.("text-decoration"), 120);
      const related = [
        "text-decoration-style",
        "text-decoration-color",
        "text-decoration-thickness",
      ].some((name) => Boolean(boundedRuntimeText(style?.getPropertyValue?.(name), 120)));
      const exactLine = ["none", "underline", "overline", "line-through"].includes(line);
      const allValue = boundedRuntimeText(style?.getPropertyValue?.("all"), 120);
      const reset = ["inherit", "initial", "revert", "revert-layer", "unset"];
      return {
        matched: exactLine && !shorthand && !related,
        uncertain: Boolean(allValue)
          || Boolean(shorthand)
          || related
          || (Boolean(line) && (!exactLine || reset.includes(line))),
        value: line,
      };
    }
    const value = declarationValue(style, property);
    const allValue = boundedRuntimeText(style?.getPropertyValue?.("all"), 120);
    return {
      matched: Boolean(value)
        && !["inherit", "initial", "revert", "revert-layer", "unset"].includes(value),
      uncertain: Boolean(allValue)
        || ["inherit", "initial", "revert", "revert-layer", "unset"].includes(value),
      value,
    };
  }

  function typographyEvidence(element) {
    const ancestors = [];
    let current = element;
    while (current instanceof Element) {
      ancestors.push(current);
      current = current.parentElement;
    }
    const evidence = new Map(ancestors.map((ancestor) => [
      ancestor,
      new Map(typographySourceFields.map(([, property]) => [
        property,
        declarationEvidence(ancestor.style, property),
      ])),
    ]));
    let globallyUncertain = typeof ShadowRoot !== "undefined"
      && element.getRootNode() instanceof ShadowRoot;
    const visitRules = (rules) => {
      for (const rule of Array.from(rules || [])) {
        const ruleName = rule?.constructor?.name || "";
        if (["CSSContainerRule", "CSSScopeRule", "CSSStartingStyleRule"].includes(ruleName)) {
          globallyUncertain = true;
          continue;
        }
        if (rule.media?.mediaText && !matchMedia(rule.media.mediaText).matches) continue;
        if (
          ruleName === "CSSSupportsRule"
          && rule.conditionText
          && globalThis.CSS?.supports
          && !CSS.supports(rule.conditionText)
        ) continue;
        if (rule.selectorText && rule.style) {
          const declarations = typographySourceFields.map(([, property]) => ({
            property,
            ...declarationEvidence(rule.style, property),
          })).filter((entry) => entry.matched || entry.uncertain);
          if (declarations.length) {
            for (const ancestor of ancestors) {
              try {
                if (!ancestor.matches(rule.selectorText)) continue;
                for (const declaration of declarations) {
                  const state = evidence.get(ancestor).get(declaration.property);
                  if (
                    state.matched
                    && declaration.matched
                    && state.value
                    && declaration.value
                    && state.value !== declaration.value
                  ) {
                    state.uncertain = true;
                  }
                  if (declaration.matched) {
                    state.matched = true;
                    state.value ||= declaration.value;
                  }
                  state.uncertain ||= declaration.uncertain;
                }
              } catch {
                globallyUncertain = true;
              }
            }
          }
        }
        if (rule.cssRules) visitRules(rule.cssRules);
      }
    };
    const styleSheets = new Set([
      ...Array.from(document.styleSheets || []),
      ...Array.from(document.adoptedStyleSheets || []),
    ]);
    for (const sheet of styleSheets) {
      try {
        visitRules(sheet.cssRules);
      } catch {
        // A cross-origin or otherwise opaque stylesheet can affect the cascade,
        // so absence of a local declaration is not enough to prove ownership.
        globallyUncertain = true;
      }
    }
    return { ancestors, evidence, globallyUncertain };
  }

  function typographySource(element, field, property, sourceEvidence, computedField = field) {
    const computedValue = boundedRuntimeText(getComputedStyle(element)[computedField], 120);
    if (sourceEvidence.globallyUncertain) {
      return {
        property: field,
        origin: "unproven",
        value: computedValue,
        ownerSourceId: null,
        ownerTag: null,
      };
    }
    if (field === "textDecoration") {
      let directEvidence = null;
      for (const current of sourceEvidence.ancestors) {
        const propertyEvidence = sourceEvidence.evidence.get(current)?.get(property);
        if (propertyEvidence?.uncertain) {
          return {
            property: field,
            origin: "unproven",
            value: computedValue,
            ownerSourceId: null,
            ownerTag: null,
          };
        }
        if (current === element && propertyEvidence?.matched) {
          directEvidence = propertyEvidence;
          continue;
        }
        if (
          current !== element
          && propertyEvidence?.matched
          && propertyEvidence.value !== "none"
        ) {
          return {
            property: field,
            origin: "propagated-from-ancestor",
            value: propertyEvidence.value,
            ownerSourceId: boundedRuntimeText(current.dataset?.vccSourceId, 120) || null,
            ownerTag: boundedRuntimeText(current.tagName?.toLowerCase(), 32) || null,
          };
        }
      }
      if (directEvidence) {
        return {
          property: field,
          origin: "direct",
          value: computedValue,
          ownerSourceId: boundedRuntimeText(element.dataset?.vccSourceId, 120) || null,
          ownerTag: boundedRuntimeText(element.tagName?.toLowerCase(), 32) || null,
        };
      }
      return {
        property: field,
        origin: "browser-default",
        value: computedValue,
        ownerSourceId: null,
        ownerTag: null,
      };
    }
    for (const current of sourceEvidence.ancestors) {
      const propertyEvidence = sourceEvidence.evidence.get(current)?.get(property);
      if (propertyEvidence?.uncertain) {
        return {
          property: field,
          origin: "unproven",
          value: computedValue,
          ownerSourceId: null,
          ownerTag: null,
        };
      }
      if (propertyEvidence?.matched) {
        return {
          property: field,
          origin: current === element ? "direct" : "inherited",
          value: computedValue,
          ownerSourceId: boundedRuntimeText(current.dataset?.vccSourceId, 120) || null,
          ownerTag: boundedRuntimeText(current.tagName?.toLowerCase(), 32) || null,
        };
      }
    }
    return {
      property: field,
      origin: "browser-default",
      value: computedValue,
      ownerSourceId: null,
      ownerTag: null,
    };
  }

  function accessibleNameSource(element) {
    const explicit = boundedRuntimeText(element.getAttribute("aria-label"), 160);
    if (explicit) return { value: explicit, source: "aria-label" };
    if (element.hasAttribute("aria-label")) return { value: "", source: "unproven" };
    const labelledBy = boundedRuntimeText(element.getAttribute("aria-labelledby"), 160);
    if (labelledBy) {
      const value = boundedRuntimeText(
        labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" "),
        160,
      );
      if (value) return { value, source: "aria-labelledby" };
      return { value: "", source: "unproven" };
    }
    const tag = element.tagName?.toUpperCase() || "";
    const inputType = tag === "INPUT"
      ? boundedRuntimeText(element.getAttribute("type"), 40).toLowerCase()
      : "";
    const altEligible = tag === "IMG" || tag === "AREA" || (tag === "INPUT" && inputType === "image");
    const alt = altEligible
      ? boundedRuntimeText(element.getAttribute("alt"), 160)
      : "";
    if (alt) return { value: alt, source: "alt" };
    if (altEligible && element.hasAttribute("alt")) return { value: "", source: "none" };
    const labels = Array.from(element.labels || []);
    const label = boundedRuntimeText(labels.map((entry) => entry.textContent || "").join(" "), 160);
    if (label) return { value: label, source: "label" };
    if (tag === "INPUT" && ["button", "submit", "reset"].includes(inputType)) {
      const value = boundedRuntimeText(element.getAttribute("value"), 160);
      if (value) return { value, source: "value" };
      return { value: "", source: "unproven" };
    }
    const title = boundedRuntimeText(element.getAttribute("title"), 160);
    if (title) return { value: title, source: "title" };
    const text = boundedRuntimeText(element.textContent, 160);
    const role = boundedRuntimeText(element.getAttribute("role"), 40).toLowerCase();
    const nameFromContentTags = new Set([
      "A", "BUTTON", "CAPTION", "H1", "H2", "H3", "H4", "H5", "H6",
      "LABEL", "LEGEND", "OPTION", "SUMMARY", "TD", "TH",
    ]);
    const nameFromContentRoles = new Set([
      "button", "cell", "checkbox", "columnheader", "gridcell", "heading",
      "link", "menuitem", "option", "radio", "rowheader", "switch", "tab", "treeitem",
    ]);
    if (text && (nameFromContentTags.has(tag) || nameFromContentRoles.has(role))) {
      return { value: text, source: "text-content" };
    }
    if (text) return { value: text, source: "unproven" };
    if (role || element.children.length > 0 || element.shadowRoot) {
      return { value: "", source: "unproven" };
    }
    return { value: "", source: "none" };
  }

  function runtimeReadOnlySources(element, targetKind) {
    if (!element) return null;
    const textTarget = targetKind === "text";
    const sourceEvidence = textTarget ? typographyEvidence(element) : null;
    return {
      version: 1,
      typography: textTarget
        ? typographySourceFields.map(([field, property, computedField]) => (
            typographySource(element, field, property, sourceEvidence, computedField)
          ))
        : [],
      accessibleName: textTarget ? null : accessibleNameSource(element),
    };
  }

  function sourceInstance(element) {
    const id = element?.dataset?.vccSourceId || null;
    if (!id) return {
      id: null,
      runtimeId: null,
      instanceIndex: null,
      instanceCount: 0,
      runtimeValue: "",
      runtimeTextRanges: [],
      stableKey: null,
    };
    const instances = sourceInstances(id);
    const instanceIndex = instances.indexOf(element);
    return {
      id,
      runtimeId: runtimeId(element),
      instanceIndex: instanceIndex >= 0 ? instanceIndex : null,
      instanceCount: instances.length,
      runtimeValue: runtimeText(element),
      runtimeTextRanges: runtimeTextRanges(element),
      runtimeProperties: runtimeProperties(element),
      stableKey: element.getAttribute("data-vcc-repeat-key") || null,
    };
  }

  function selectedRuntimeElement() {
    if (!selectedId) return null;
    const instances = sourceInstances(selectedId);
    if (selectedRuntimeId) {
      const matched = instances.find((element) => runtimeId(element) === selectedRuntimeId);
      if (matched) return matched;
    }
    return Number.isInteger(selectedInstanceIndex)
      ? instances[selectedInstanceIndex] || null
      : instances.length === 1 ? instances[0] : null;
  }

  function postSelectedReadOnlySources() {
    if (
      interactionMode !== "edit"
      || !["element", "text"].includes(selectedSelectionTarget?.targetKind)
      || !selectedSelectionTarget.targetId
    ) return;
    const element = selectedRuntimeElement();
    if (!element) return;
    post("vcc:selection-readonly-sources", {
      elementId: selectedId,
      runtimeId: runtimeId(element),
      targetId: selectedSelectionTarget.targetId,
      targetKind: selectedSelectionTarget.targetKind,
      sources: runtimeReadOnlySources(element, selectedSelectionTarget.targetKind),
    });
  }

  function messageTargets(message) {
    const instances = sourceInstances(message.elementId || null);
    const runtimeTarget = message.runtimeId
      ? instances.find((candidate) => runtimeId(candidate) === message.runtimeId)
      : null;
    if (runtimeTarget) return [runtimeTarget];
    const desiredPath = Array.isArray(message.runtimePath) ? message.runtimePath : [];
    if (desiredPath.length) {
      const pathTarget = instances.find((candidate) => {
        const candidatePath = runtimeInstancePath(candidate);
        return runtimeInstancePathMatches(candidatePath, desiredPath);
      });
      if (pathTarget) return [pathTarget];
      return [];
    }
    const instanceIndex = Number.isInteger(message.instanceIndex) ? message.instanceIndex : null;
    const instanceCount = Number.isInteger(message.instanceCount) ? message.instanceCount : null;
    return instanceIndex == null || instanceCount !== instances.length
      ? []
      : [instances[instanceIndex]].filter(Boolean);
  }

  function previewSettlementKey(message) {
    return String(message.previewSessionId || "");
  }

  function settleStylePreview(message) {
    const property = String(message.property || "");
    const expectedToken = String(message.expectedToken || "");
    const settlementId = String(message.settlementId || "");
    const previewSessionId = String(message.previewSessionId || "");
    if (!message.elementId || !property || !expectedToken || !settlementId || !previewSessionId) return;
    const key = previewSettlementKey(message);
    const startedAt = performance.now();
    let confirmedFrames = 0;
    previewSettlements.set(key, settlementId);

    const check = () => {
      if (previewSettlements.get(key) !== settlementId) return;
      const targets = messageTargets(message);
      if (
        targets.length === 0
        || !targets.every((element) => (
          stylePreviewSessions.owns(element, property, previewSessionId)
        ))
      ) {
        previewSettlements.delete(key);
        return;
      }
      const tokenApplied = targets.length > 0
        && targets.every((element) => element.classList.contains(expectedToken));
      const runtimeApplied = tokenApplied && targets.every((element) => {
        const styleProperty = property === "textDecoration" ? "textDecorationLine" : property;
        const previewValue = element.style[styleProperty];
        element.style[styleProperty] = "";
        const actualValue = runtimeProperties(element)[property];
        element.style[styleProperty] = previewValue;
        if (message.expectedValue == null) return true;
        if (actualValue == null) return false;
        const actualNumber = Number(actualValue);
        const expectedNumber = Number(message.expectedValue);
        if (Number.isFinite(actualNumber) && Number.isFinite(expectedNumber)) {
          return Math.abs(actualNumber - expectedNumber) < 0.05;
        }
        if (property === "fontFamily") {
          const actualFamily = String(actualValue).toLowerCase();
          const expectedFamily = String(message.expectedValue).toLowerCase();
          if (expectedFamily === "sans-serif") return actualFamily.includes("sans-serif");
          if (expectedFamily === "monospace") return actualFamily.includes("monospace");
          if (expectedFamily === "serif") {
            return actualFamily.includes("serif") && !actualFamily.includes("sans-serif");
          }
        }
        return String(actualValue).toLowerCase() === String(message.expectedValue).toLowerCase();
      });
      confirmedFrames = runtimeApplied ? confirmedFrames + 1 : 0;
      if (confirmedFrames >= 2) {
        for (const element of targets) {
          stylePreviewSessions.settle(element, property, previewSessionId);
        }
        previewSettlements.delete(key);
        geometry.refresh();
        if (property === "whiteSpace") scheduleFrameTree();
        post("vcc:style-preview-settled", {
          settlementId,
          elementId: message.elementId,
          property,
          expectedToken,
        });
        return;
      }
      if (performance.now() - startedAt >= 8_000) {
        previewSettlements.delete(key);
        post("vcc:style-preview-timeout", {
          settlementId,
          elementId: message.elementId,
          property,
          expectedToken,
        });
        return;
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }

  function runtimeExpectationMatches(element, expectation) {
    const property = String(expectation?.property || "");
    const expectedToken = String(expectation?.expectedToken || "");
    if (!property || !expectedToken || !element.classList.contains(expectedToken)) return false;
    const styleProperty = property === "textDecoration" ? "textDecorationLine" : property;
    const previewValue = element.style[styleProperty];
    element.style[styleProperty] = "";
    const actualValue = runtimeProperties(element)[property];
    element.style[styleProperty] = previewValue;
    if (expectation.expectedValue == null) return actualValue != null;
    if (actualValue == null) return false;
    const actualNumber = Number(actualValue);
    const expectedNumber = Number(expectation.expectedValue);
    if (Number.isFinite(actualNumber) && Number.isFinite(expectedNumber)) {
      return Math.abs(actualNumber - expectedNumber) < 0.05;
    }
    if (property === "fontFamily") {
      const actualFamily = String(actualValue).toLowerCase();
      const expectedFamily = String(expectation.expectedValue).toLowerCase();
      if (expectedFamily === "sans-serif") return actualFamily.includes("sans-serif");
      if (expectedFamily === "monospace") return actualFamily.includes("monospace");
      if (expectedFamily === "serif") {
        return actualFamily.includes("serif") && !actualFamily.includes("sans-serif");
      }
    }
    return String(actualValue).toLowerCase() === String(expectation.expectedValue).toLowerCase();
  }

  function confirmRuntimeRevision(message) {
    const revision = Number(message.revision);
    const expectations = Array.isArray(message.expectations) ? message.expectations : [];
    if (!Number.isInteger(revision) || !message.elementId || expectations.length === 0) return;
    if (
      latestRuntimeConfirmationRevision != null
      && revision < latestRuntimeConfirmationRevision
    ) return;
    latestRuntimeConfirmationRevision = revision;
    const confirmationId = String(message.confirmationId || "");
    if (!confirmationId) return;
    const key = "runtime-revision:" + confirmationId;
    const startedAt = performance.now();
    let confirmedFrames = 0;
    previewSettlements.set(key, confirmationId);

    const check = () => {
      if (previewSettlements.get(key) !== confirmationId) return;
      if (revision < latestRuntimeConfirmationRevision) {
        previewSettlements.delete(key);
        return;
      }
      const targets = messageTargets(message);
      const confirmed = targets.length > 0 && targets.every((element) => (
        expectations.every((expectation) => runtimeExpectationMatches(element, expectation))
      ));
      confirmedFrames = confirmed ? confirmedFrames + 1 : 0;
      if (confirmedFrames >= 2) {
        previewSettlements.delete(key);
        runtimeRevision = runtimeRevision == null
          ? revision
          : Math.max(runtimeRevision, revision);
        if (message.previewSessionId) {
          for (const element of targets) {
            for (const expectation of expectations) {
              if (stylePreviewSessions.owns(
                element,
                expectation.property,
                message.previewSessionId,
              )) {
                stylePreviewSessions.settle(
                  element,
                  expectation.property,
                  message.previewSessionId,
                );
              }
            }
          }
        }
        frameTreeSignature = "";
        scheduleFrameTree();
        endVisualFreeze(message.visualFreezeId);
        post("vcc:runtime-revision-settled", { confirmationId, revision });
        return;
      }
      if (performance.now() - startedAt >= 8_000) {
        previewSettlements.delete(key);
        endVisualFreeze(message.visualFreezeId);
        post("vcc:runtime-revision-timeout", { confirmationId, revision });
        return;
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }

  function runtimeInstancePath(element) {
    const result = [];
    let current = element || null;
    while (current) {
      if (current.dataset?.vccSourceId) {
        const instance = sourceInstance(current);
        result.unshift({
          elementId: instance.id,
          runtimeId: instance.runtimeId,
          instanceIndex: instance.instanceIndex,
          instanceCount: instance.instanceCount,
          runtimeValue: instance.runtimeValue,
          runtimeTextRanges: instance.runtimeTextRanges,
          runtimeProperties: instance.runtimeProperties,
          stableKey: instance.stableKey,
        });
      }
      current = current.parentElement?.closest?.("[data-vcc-source-id]") || null;
    }
    return result;
  }

  function collectFrameTree() {
    const nodesById = new Map();
    for (const element of document.querySelectorAll("[data-vcc-source-id]")) {
      const path = sourcePath(element);
      const id = path.at(-1);
      if (!id) continue;
      const rect = element.getBoundingClientRect();
      const computed = getComputedStyle(element);
      const visible = rect.width > 0 && rect.height > 0
        && computed.display !== "none"
        && computed.visibility !== "hidden";
      const existing = nodesById.get(id);
      const instance = sourceInstance(element);
      if (existing) {
        existing.instances.push({
          index: existing.instanceCount,
          runtimeId: instance.runtimeId,
          text: runtimeText(element),
          runtimeTextRanges: instance.runtimeTextRanges,
          runtimeProperties: instance.runtimeProperties,
          visible,
          runtimePath: runtimeInstancePath(element),
        });
        existing.instanceCount += 1;
        existing.visible ||= visible;
        continue;
      }
      nodesById.set(id, {
        id,
        parentId: path.at(-2) || null,
        path,
        depth: path.length - 1,
        tag: element.tagName.toLowerCase(),
        text: runtimeText(element),
        visible,
        instanceCount: 1,
        instances: [{
          index: 0,
          runtimeId: instance.runtimeId,
          text: runtimeText(element),
          runtimeTextRanges: instance.runtimeTextRanges,
          runtimeProperties: instance.runtimeProperties,
          visible,
          runtimePath: runtimeInstancePath(element),
        }],
      });
    }
    return [...nodesById.values()];
  }

  function postFrameTree() {
    frameTreeTimer = null;
    const nodes = collectFrameTree();
    const signature = JSON.stringify(nodes);
    if (signature === frameTreeSignature) {
      postSelectedReadOnlySources();
      return;
    }
    frameTreeSignature = signature;
    post("vcc:frame-tree", { nodes, runtimeRevision });
    postSelectedReadOnlySources();
  }

  function scheduleFrameTree() {
    clearTimeout(frameTreeTimer);
    frameTreeTimer = setTimeout(postFrameTree, 80);
  }

  function targetAtDepth(path) {
    if (path.length === 0) return null;
    return path.at(-1);
  }

  function clearAttribute(name) {
    document.querySelectorAll("[" + name + "]").forEach((element) => element.removeAttribute(name));
  }

  const geometry = createVccCanvasGeometry({
    selector: "[data-vcc-source-id]",
    interactionMode: () => interactionMode,
    resolveSelection: ({ id, instanceIndex, runtimeId: selectedRuntime }) => {
      const instances = sourceInstances(id);
      if (selectedRuntime) return instances.find((element) => runtimeId(element) === selectedRuntime) || null;
      return Number.isInteger(instanceIndex) ? instances[instanceIndex] || null : null;
    },
  });
  window.__VCC_GEOMETRY_DEBUG__ = () => geometry.debugSnapshot();

  let selectionMutationReady = document.readyState === "complete";
  let pendingSelectionMutation = null;

  function syncInteractionModeStyle() {
    interactionStyle.disabled = interactionMode !== "edit";
  }

  function markSelection(
    id,
    instanceIndex = null,
    selectedRuntime = null,
    selectionTarget = selectedSelectionTarget,
  ) {
    selectedId = id;
    selectedInstanceIndex = Number.isInteger(instanceIndex) ? instanceIndex : null;
    selectedRuntimeId = selectedRuntime || null;
    selectedSelectionTarget = selectionTarget;
    if (!selectionMutationReady) {
      pendingSelectionMutation = {
        id: selectedId,
        instanceIndex: selectedInstanceIndex,
        runtimeId: selectedRuntimeId,
        selectionTarget,
      };
      geometry.setSelection(null);
      return;
    }
    clearAttribute("data-vcc-live-selected");
    if (!id || interactionMode !== "edit") {
      geometry.setSelection(null);
      return;
    }
    geometry.setSelection({
      id,
      instanceIndex: selectedInstanceIndex,
      runtimeId: selectedRuntimeId,
      targetKind: selectionTarget?.targetKind || "element",
      directTextIndex: selectionTarget?.directTextIndex ?? null,
      runtimeTextRange: selectionTarget?.runtimeTextRange || null,
    });
    postSelectedReadOnlySources();
  }

  function enableSelectionMutation() {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      selectionMutationReady = true;
      const pending = pendingSelectionMutation;
      pendingSelectionMutation = null;
      if (pending) markSelection(pending.id, pending.instanceIndex, pending.runtimeId, pending.selectionTarget);
    }));
  }

  if (!selectionMutationReady) addEventListener("load", enableSelectionMutation, { once: true });

  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    setSpacePan(true, true);
  });

  document.addEventListener("keyup", (event) => {
    if (event.code === "Space") setSpacePan(false, true);
  });

  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !spacePanPressed) return;
    event.preventDefault();
    event.stopPropagation();
    framePan = {
      pointerId: event.pointerId,
      target: event.target,
      moveFrame: null,
      pendingCoordinates: null,
    };
    event.target.setPointerCapture?.(event.pointerId);
    setDocumentDataset("vccFramePanning", "true");
    post("vcc:canvas-pan-start", pointerCoordinates(event));
  }, { capture: true });

  addEventListener("pointermove", (event) => {
    if (!framePan || event.pointerId !== framePan.pointerId) return;
    event.preventDefault();
    scheduleFramePanMove(event);
  }, { capture: true });

  addEventListener("pointerup", finishFramePan, { capture: true });
  addEventListener("pointercancel", finishFramePan, { capture: true });

  addEventListener("blur", () => {
    finishFramePan();
    setSpacePan(false, true);
  });

  document.addEventListener("pointerover", (event) => {
    if (interactionMode !== "edit") {
      clearAttribute("data-vcc-live-hover");
      hoverId = null;
      return;
    }
    const path = sourcePath(event.target);
    const id = targetAtDepth(path);
    const element = id ? event.target.closest?.('[data-vcc-source-id="' + CSS.escape(id) + '"]') : null;
    const instance = sourceInstance(element);
    const hoverKey = id ? id + ":" + String(instance.runtimeId || instance.instanceIndex || "none") : null;
    if (hoverKey === hoverId) return;
    clearAttribute("data-vcc-live-hover");
    hoverId = hoverKey;
    if (element && id !== selectedId) element.dataset.vccLiveHover = "true";
    post("vcc:hover", { path, targetId: id, ...instance });
  });

  document.addEventListener("selectstart", (event) => {
    if (interactionMode !== "edit" || event.target.closest?.("input, textarea, [contenteditable]")) return;
    event.preventDefault();
  }, { capture: true });

  document.addEventListener("pointerdown", (event) => {
    if (interactionMode === "interact" && event.button === 0 && !spacePanPressed && !framePan) {
      post("vcc:frame-activate");
    }
    if (interactionMode !== "edit" || event.button !== 0 || spacePanPressed || framePan) return;
    clearNativeTextSelection();
    const path = sourcePath(event.target);
    if (path.length === 0) {
      post("vcc:clear-selection");
      return;
    }
    const id = targetAtDepth(path);
    const element = id ? event.target.closest?.('[data-vcc-source-id="' + CSS.escape(id) + '"]') : null;
    post("vcc:select", {
      path,
      depth,
      targetId: id,
      ...sourceInstance(element),
      runtimePath: runtimeInstancePath(element),
    });
  });

  document.addEventListener("click", (event) => {
    if (interactionMode === "edit") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const anchor = event.target.closest?.("a[href]");
    if (!anchor) return;
    const destination = new URL(anchor.href, location.href);
    const target = String(anchor.getAttribute("target") || "_self").toLowerCase();
    if (destination.origin === location.origin && target === "_self") return;
    event.preventDefault();
    event.stopPropagation();
    post("vcc:blocked-navigation", {
      href: destination.href,
      target,
      reason: destination.origin === location.origin ? "browsing-context" : "external-origin",
    });
  }, { capture: true });

  document.addEventListener("dblclick", (event) => {
    if (interactionMode !== "edit") return;
    const path = sourcePath(event.target);
    if (path.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    requestAnimationFrame(clearNativeTextSelection);
    const id = targetAtDepth(path);
    const element = id ? event.target.closest?.('[data-vcc-source-id="' + CSS.escape(id) + '"]') : null;
    post("vcc:double-click", {
      path,
      ...sourceInstance(element),
      runtimeTextRange: runtimeTextRangeAtPoint(element, event.clientX, event.clientY),
      runtimePath: runtimeInstancePath(element),
    });
  });

  addEventListener("wheel", (event) => {
    const zoomModifierPressed = isApplePlatform ? event.metaKey : event.altKey;
    if (!zoomModifierPressed) return;
    event.preventDefault();
    post("vcc:canvas-wheel", {
      zoomIntent: true,
      clientX: event.clientX,
      clientY: event.clientY,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
    });
  }, { passive: false });

  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    if (frameId === "live-frame" && event.data?.frameId) frameId = String(event.data.frameId);
    if (event.data?.frameId !== frameId) return;
    if (event.data?.type === "vcc:set-space-pan") {
      setSpacePan(Boolean(event.data.pressed));
      return;
    }
    if (event.data?.type === "vcc:set-selection") {
      depth = event.data.depth || 0;
      markSelection(
        event.data.elementId || null,
        event.data.instanceIndex,
        event.data.runtimeId,
        event.data.selectionTarget || null,
      );
      return;
    }
    if (event.data?.type === "vcc:set-initial-runtime-revision") {
      if (
        runtimeRevision == null
        && event.data.revision != null
        && event.data.revision !== ""
        && Number.isInteger(Number(event.data.revision))
      ) {
        runtimeRevision = Number(event.data.revision);
        frameTreeSignature = "";
        scheduleFrameTree();
      }
      return;
    }
    if (event.data?.type === "vcc:confirm-runtime-revision") {
      confirmRuntimeRevision(event.data);
      return;
    }
    if (event.data?.type === "vcc:begin-visual-freeze") {
      beginVisualFreeze(event.data);
      return;
    }
    if (event.data?.type === "vcc:end-visual-freeze") {
      endVisualFreeze(event.data.freezeId, {
        immediate: event.data.immediate === true,
        requireMutation: event.data.requireMutation !== false,
      });
      return;
    }
    if (event.data?.type === "vcc:set-interaction-mode") {
      interactionMode = event.data.mode === "interact" ? "interact" : "edit";
      syncInteractionModeStyle();
      clearAttribute("data-vcc-live-hover");
      hoverId = null;
      markSelection(selectedId, selectedInstanceIndex, selectedRuntimeId);
      return;
    }
    if (event.data?.type === "vcc:set-geometry-property") {
      geometry.setProperty(event.data.property || null);
      return;
    }
    if (event.data?.type === "vcc:navigate-history") {
      const delta = Number(event.data.delta);
      if (interactionMode === "interact" && (delta === -1 || delta === 1)) history.go(delta);
      return;
    }
    if (event.data?.type === "vcc:focus-selection") {
      const id = event.data.elementId || null;
      const instances = sourceInstances(id);
      const instanceIndex = Number.isInteger(event.data.instanceIndex) ? event.data.instanceIndex : null;
      const element = event.data.runtimeId
        ? instances.find((candidate) => runtimeId(candidate) === event.data.runtimeId)
        : instanceIndex == null ? null : instances[instanceIndex];
      if (!element) return;
      markSelection(id, instanceIndex, event.data.runtimeId);
      element.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      return;
    }
    if (event.data?.type === "vcc:preview-text") {
      const id = event.data.elementId || null;
      const target = event.data.selectionTarget || null;
      const range = target?.runtimeTextRange || null;
      if (
        !id
        || target?.targetKind !== "text"
        || !Number.isInteger(range?.directTextIndex)
      ) return;
      messageTargets(event.data).forEach((element) => {
        const runtimeRange = runtimeTextRanges(element).find((candidate) => (
          candidate.directTextIndex === range.directTextIndex
          && (
            !target.sourceText
            || candidate.text === target.sourceText
          )
        ));
        const textNode = runtimeRange
          ? element.childNodes[runtimeRange.textNodeIndex]
          : null;
        if (textNode) textNode.nodeValue = String(event.data.value ?? "");
      });
      return;
    }
    if (event.data?.type === "vcc:preview-href") {
      const id = event.data.elementId || null;
      if (!id) return;
      messageTargets(event.data).forEach((element) => {
        if (element.tagName === "A") element.setAttribute("href", String(event.data.value ?? ""));
      });
      return;
    }
    if (event.data?.type === "vcc:preview-target") {
      const id = event.data.elementId || null;
      if (!id) return;
      messageTargets(event.data).forEach((element) => {
        if (element.tagName === "A") element.setAttribute("target", String(event.data.value ?? ""));
      });
      return;
    }
    if (event.data?.type === "vcc:preview-style") {
      const id = event.data.elementId || null;
      const property = String(event.data.property || "");
      const previewSessionId = String(event.data.previewSessionId || "");
      if (!id || !previewStyleProperties.has(property) || !previewSessionId) return;
      messageTargets(event.data).forEach((element) => {
        const previousSessionId = stylePreviewSessions.begin(
          element,
          property,
          previewSessionId,
          event.data.value,
          property === "textDecoration" ? "textDecorationLine" : property,
        );
        if (previousSessionId && previousSessionId !== previewSessionId) {
          previewSettlements.delete(previousSessionId);
        }
      });
      geometry.refresh();
      if (property === "whiteSpace") scheduleFrameTree();
      return;
    }
    if (event.data?.type === "vcc:cancel-style-preview") {
      const id = event.data.elementId || null;
      const property = String(event.data.property || "");
      const previewSessionId = String(event.data.previewSessionId || "");
      if (!id || !previewStyleProperties.has(property) || !previewSessionId) return;
      messageTargets(event.data).forEach((element) => {
        stylePreviewSessions.cancel(element, property, previewSessionId);
      });
      previewSettlements.delete(previewSessionId);
      geometry.refresh();
      if (property === "whiteSpace") scheduleFrameTree();
      return;
    }
    if (event.data?.type === "vcc:commit-style-preview") {
      settleStylePreview(event.data);
    }
  });

  const startFrameTreeObserver = () => {
    const observationRoot = document.documentElement || document.body;
    if (!observationRoot) return;
    const observer = new MutationObserver(scheduleFrameTree);
    observer.observe(observationRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-vcc-source-id", "aria-label", "alt", "title", "href", "target", "hidden", "class", "style"],
    });
    scheduleFrameTree();
  };
  if (document.readyState === "loading") {
    addEventListener("DOMContentLoaded", startFrameTreeObserver, { once: true });
  } else startFrameTreeObserver();

  syncInteractionModeStyle();
  post("vcc:frame-ready", { mapping: "source-id" });
  postNavigation("load");
})();
`;
}

function rebuildPublicModel(workspace) {
  const sourceElements = [...workspace.files.values()].flatMap((entry) => entry.model.elements);
  const componentUsages = [...workspace.files.values()].flatMap((entry) => entry.model.componentUsages || []);
  const usageIndex = new Map();
  for (const usage of componentUsages) {
    const usages = usageIndex.get(usage.componentName) || [];
    usages.push(usage);
    usageIndex.set(usage.componentName, usages);
  }
  const definitionIndex = new Map();
  for (const element of sourceElements) {
    if (!element.componentName || element.componentName === "<module>") continue;
    const paths = definitionIndex.get(element.componentName) || new Set();
    paths.add(element.sourcePath);
    definitionIndex.set(element.componentName, paths);
  }
  const publicCallsite = (usage) => ({
    componentName: usage.componentName,
    ownerComponent: usage.ownerComponent,
    sourcePath: usage.sourcePath,
    sourceId: usage.sourceId,
    sourceSnippet: usage.sourceSnippet,
    parentElementId: usage.parentElementId || null,
    definitionStatus: definitionIndex.has(usage.componentName)
      ? "project-component"
      : "unresolved-or-third-party",
    childValues: usage.childValues || [],
    propValues: usage.propValues || [],
  });
  const impactCallsite = (usage) => ({
    componentName: usage.componentName,
    ownerComponent: usage.ownerComponent,
    sourcePath: usage.sourcePath,
    sourceId: usage.sourceId,
    sourceSnippet: usage.sourceSnippet,
    props: usage.props || [],
  });
  const nestedUsageIndex = new Map();
  for (const usage of componentUsages) {
    if (!usage.parentElementId) continue;
    const usages = nestedUsageIndex.get(usage.parentElementId) || [];
    usages.push(usage);
    nestedUsageIndex.set(usage.parentElementId, usages);
  }
  const elements = [...workspace.files.values()].flatMap((entry) => (
    entry.model.elements.map((element) => {
      const mappingRevision = workspace.mappingRevision;
      const boundaryUsages = usageIndex.get(element.componentName) || [];
      const boundaryCallSites = boundaryUsages.map(publicCallsite);
      const nestedComponents = (nestedUsageIndex.get(element.id) || []).map(publicCallsite);
      const renderedValue = element.renderedValueOrigin || null;
      const componentBoundary = element.componentName !== "<module>"
        && boundaryCallSites.length > 0
        && (element.parentId === null || renderedValue?.kind === "component-input")
        ? {
            componentName: element.componentName,
            definitionSourcePath: element.sourcePath,
            callSites: boundaryCallSites,
          }
        : null;
      const provenanceStatus = renderedValue?.static
        ? "resolved"
        : componentBoundary || nestedComponents.length > 0
          ? "candidate"
          : renderedValue
            ? "runtime"
            : "unavailable";
      const provenanceSummary = componentBoundary && renderedValue?.kind === "component-input"
        ? `当前可见值来自组件输入；发现 ${boundaryCallSites.length} 个调用位置候选。`
        : nestedComponents.length > 0
          ? `当前区域包含 ${nestedComponents.length} 个组件调用及其 Prop / children 来源。`
          : renderedValue?.static
            ? "当前可见值已定位到静态源码表达式。"
            : renderedValue
              ? "当前可见值来自运行时或混合表达式，已记录来源类型。"
              : "当前元素没有可独立识别的可见值来源。";
      const definitionPaths = definitionIndex.get(element.componentName) || new Set();
      const componentCallsiteOverride = componentBoundary
        && boundaryUsages.length > 1
        && definitionPaths.size === 1
        && definitionPaths.has(element.sourcePath)
        && !element.componentName.includes(".")
        ? {
            version: "InstanceOverrideTarget/v1",
            strategy: "component-callsite-class",
            componentName: element.componentName,
            definitionSourcePath: element.sourcePath,
            candidateCallSiteCount: boundaryUsages.length,
          }
        : null;
      const hasPublishedTextTarget = (element.selectionTargets?.texts?.length || 0) > 0;
      const componentStyleProperties = componentCallsiteOverride
        ? LIVE_EDITABLE_PROPERTIES.filter((property) => (
            !["textContent", "href", "target"].includes(property)
            && (
              targetKindForProperty(property) !== "text"
              || hasPublishedTextTarget
            )
          ))
        : [];
      const properties = { ...(element.properties || {}) };
      for (const property of componentStyleProperties) {
        properties[property] ||= createResolvedProperty(PROPERTY_REGISTRY[property], {});
      }
      const candidateEditableProperties = [...new Set([
        ...(element.editableProperties || []),
        ...componentStyleProperties,
      ])];
      const sharedDefinition = (usageIndex.get(element.componentName)?.length || 0) > 1;
      const isolationBlockedProperties = candidateEditableProperties.filter((property) => (
        sharedDefinition
        && !componentStyleProperties.includes(property)
      ));
      const editableProperties = candidateEditableProperties
        .filter((property) => !isolationBlockedProperties.includes(property));
      const isolationReason = createReadOnlyReason(
        "MISSING_COMPONENT_SCHEMA",
        "当前属性属于共享模板，尚无可验证的当前实例覆盖写入目标。",
      );
      const propertyReadOnlyReasons = {
        ...Object.fromEntries(Object.entries(element.propertyReadOnlyReasons || {})
          .filter(([property]) => !componentStyleProperties.includes(property))),
        ...Object.fromEntries(isolationBlockedProperties.map((property) => [property, isolationReason])),
      };
      const writeTargets = Object.fromEntries(editableProperties.map((property) => [
        property,
        createWriteTarget({
          definition: PROPERTY_REGISTRY[property],
          sourceAdapter: componentStyleProperties.includes(property)
            ? "component-callsite-class"
            : property === "textContent" && element.textSourceKind === "jsx-static-data"
              ? "jsx-static-data"
              : PROPERTY_REGISTRY[property].sourceAdapters[0],
          sourcePath: element.sourcePath,
          sourceId: element.sourceId,
          elementId: element.id,
          sourceHash: element.sourceHash,
          mappingRevision,
          locatorFingerprint: element.locatorFingerprint,
          context: createEditContext(),
          repeat: (() => {
            const binding = property === "textContent"
              ? element.textDataBinding
              : element.repeatStyleBinding;
            return binding?.repeatRootElementId
              ? {
                  strategy: "runtime-instance-path",
                  repeatRootElementId: binding.repeatRootElementId,
                  candidateCount: binding.candidateCount,
                  stableKeyRequired: property !== "textContent",
                  stableKeyProperty: binding.stableKeyEvidence?.propertyName || null,
                }
              : null;
          })(),
        }),
      ]));
      const propertyBoundaryDecisions = {
        ...(element.propertyBoundaryDecisions || {}),
        ...Object.fromEntries(isolationBlockedProperties.map((property) => [
          property,
          createBoundaryDecision({ reason: isolationReason }),
        ])),
        ...Object.fromEntries(editableProperties.map((property) => {
          const target = writeTargets[property];
          return [property, createDirectBoundaryDecision({
            property,
            definitionId: target.definitionId,
            elementId: target.elementId,
            sourceId: target.sourceId,
            sourcePath: target.sourcePath,
            sourceKind: target.sourceAdapter,
            sourceAdapter: target.sourceAdapter,
            sourceHash: target.sourceHash,
            locatorFingerprint: target.locatorFingerprint,
            mappingRevision: target.mappingRevision,
            context: target.context,
          })];
        })),
      };
      const firstDirectDecision = Object.values(propertyBoundaryDecisions)
        .find((decision) => decision.result === "DIRECT");
      return {
        ...element,
        properties,
        editable: editableProperties.length > 0,
        editableProperties,
        boundaryDecision: firstDirectDecision || element.boundaryDecision || createBoundaryDecision({
          reason: element.readOnlyReason,
        }),
        propertyReadOnlyReasons,
        propertyBoundaryDecisions,
        instanceCallsiteOverride: componentCallsiteOverride,
        mappingRevision,
        writeTargets,
        valueProvenance: createValueProvenance({
          version: 1,
          status: provenanceStatus,
          summary: provenanceSummary,
          renderedValue,
          componentBoundary,
          nestedComponents,
        }),
        componentImpact: {
        kind: (usageIndex.get(element.componentName)?.length || 0) > 1
          ? "shared-component-definition"
          : "component-definition",
        componentName: element.componentName,
        definitionSourcePath: element.sourcePath,
        callSiteCount: usageIndex.get(element.componentName)?.length || 0,
        callSites: (usageIndex.get(element.componentName) || []).slice(0, 20).map(impactCallsite),
        },
        propertyOwners: Object.fromEntries(Object.entries(element.propertyOwners || {}).map(([property, owner]) => [
          property,
          {
            ...owner,
            affectedCallSiteCount: usageIndex.get(element.componentName)?.length || 0,
          },
        ])),
      };
    })
  ));
  const roots = [...workspace.files.values()].flatMap((entry) => entry.model.roots);
  const coverage = buildPropertyCoverageReport({
    mode: "live",
    elements,
    fileCount: workspace.files.size,
  });
  const provenanceKinds = {};
  for (const element of elements) {
    const kind = element.valueProvenance?.renderedValue?.kind || "none";
    provenanceKinds[kind] = (provenanceKinds[kind] || 0) + 1;
  }
  const provenanceCoverage = {
    elementCount: elements.length,
    resolvedElementCount: elements.filter((element) => element.valueProvenance?.status === "resolved").length,
    candidateElementCount: elements.filter((element) => element.valueProvenance?.status === "candidate").length,
    runtimeElementCount: elements.filter((element) => element.valueProvenance?.status === "runtime").length,
    componentBoundaryElementCount: elements.filter((element) => element.valueProvenance?.componentBoundary).length,
    componentCallsiteCount: componentUsages.length,
    nestedComponentInputCount: elements.reduce((sum, element) => sum + (element.valueProvenance?.nestedComponents?.length || 0), 0),
    originKinds: provenanceKinds,
  };
  workspace.model = {
    mappingRevision: workspace.mappingRevision,
    elements,
    roots,
    coverage,
    provenanceCoverage,
    componentIndex: [...usageIndex.entries()].map(([componentName, usages]) => ({
      componentName,
      callSiteCount: usages.length,
      callSites: usages.slice(0, 20).map(impactCallsite),
    })),
  };
  workspace.componentIndex = usageIndex;
  workspace.componentDefinitionIndex = definitionIndex;
  workspace.elementIndex = new Map(elements.map((element) => [element.id, element]));
}

async function installBridge(workspace) {
  const bridgePath = resolve(workspace.runDir, "public/__vcc/bridge.js");
  await mkdir(dirname(bridgePath), { recursive: true });
  await writeFile(bridgePath, bridgeSource(), "utf8");

  if (workspace.framework.id === "vite") {
    const indexPath = resolve(workspace.runDir, "index.html");
    const indexHtml = await readFile(indexPath, "utf8");
    const script = '<script src="/__vcc/bridge.js"></script>';
    const instrumentedHtml = indexHtml.includes(script)
      ? indexHtml
      : indexHtml.includes("</body>")
        ? indexHtml.replace("</body>", `  ${script}\n  </body>`)
        : `${indexHtml}\n${script}\n`;
    await writeFile(indexPath, instrumentedHtml, "utf8");
    workspace.bridgeInjected = true;
  }
}

export async function syncInstrumentedFile(workspace, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const originalPath = resolve(workspace.projectDir, normalized);
  const runPath = resolve(workspace.runDir, normalized);
  const source = await readFile(originalPath, "utf8");
  const instrumented = instrumentLiveSource(source, {
    relativePath: normalized,
    injectBridge: workspace.framework.id === "next" && NEXT_LAYOUTS.has(normalized),
  });
  await mkdir(dirname(runPath), { recursive: true });
  await writeFile(runPath, instrumented.source, "utf8");
  workspace.mappingRevision += 1;
  workspace.files.set(normalized, {
    relativePath: normalized,
    originalPath,
    runPath,
    sourceHash: instrumented.model.sourceHash,
    model: instrumented.model,
  });
  if (instrumented.bridgeInjected) workspace.bridgeInjected = true;
  rebuildPublicModel(workspace);
  return workspace.files.get(normalized);
}

export async function removeInstrumentedFile(workspace, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const entry = workspace.files.get(normalized);
  if (!entry) return false;
  workspace.files.delete(normalized);
  await rm(entry.runPath, { force: true });
  workspace.mappingRevision += 1;
  rebuildPublicModel(workspace);
  return true;
}

export async function createInstrumentedWorkspace(projectDir, framework) {
  const resolvedProjectDir = resolve(projectDir);
  const runDir = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-live-"));
  const workspace = {
    projectDir: resolvedProjectDir,
    runDir,
    framework,
    files: new Map(),
    elementIndex: new Map(),
    mappingRevision: 0,
    model: { mappingRevision: 0, roots: [], elements: [] },
    componentIndex: new Map(),
    componentDefinitionIndex: new Map(),
    bridgeInjected: false,
  };
  try {
    await cp(resolvedProjectDir, runDir, {
      recursive: true,
      filter: copyFilter,
    });
    try {
      await symlink(resolve(resolvedProjectDir, "node_modules"), resolve(runDir, "node_modules"), "dir");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await installBridge(workspace);
    for (const file of await collectJsxFiles(resolvedProjectDir)) {
      await syncInstrumentedFile(workspace, file.relativePath);
    }
    if (!workspace.bridgeInjected) {
      const error = new Error(
        framework.id === "next"
          ? "Next.js M2-A 需要 App Router 的 app/layout.tsx 或 src/app/layout.tsx 才能注入运行时桥。"
          : "没有找到可以注入运行时桥的页面入口。",
      );
      error.code = "LIVE_BRIDGE_ENTRY_NOT_FOUND";
      throw error;
    }
    return workspace;
  } catch (error) {
    await rm(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw error;
  }
}

export async function destroyInstrumentedWorkspace(workspace) {
  if (!workspace?.runDir) return;
  await rm(workspace.runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function publicLiveMapping(workspace) {
  if (!workspace) return { status: "unavailable", strategy: "none", elementCount: 0, fileCount: 0 };
  return {
    status: workspace.bridgeInjected ? "ready" : "unavailable",
    strategy: "shadow-workspace-repeat-instance-v1",
    identityVersion: "AuthorNodeIdentity/v2",
    repeatIdentityVersion: "RepeatInstanceIdentity/v1",
    revision: workspace.mappingRevision,
    elementCount: workspace.model.elements.length,
    editableElementCount: workspace.model.elements.filter((element) => element.editable).length,
    ambiguousElementCount: workspace.model.elements.filter((element) => element.locatorStatus === "ambiguous").length,
    fileCount: workspace.files.size,
    componentCount: workspace.model.componentIndex?.length || 0,
    provenanceCoverage: workspace.model.provenanceCoverage,
    supportedProperties: LIVE_EDITABLE_PROPERTIES,
    coverage: workspace.model.coverage,
  };
}
