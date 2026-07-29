import { normalizeCssColorToHex } from "./color-utils.js";
import {
  hasTextSelectionTarget,
  PREVIEW_STYLE_PROPERTY_NAMES,
  propertyAppliesToSelectionTarget,
  rebaseTextSelectionTarget,
  readonlySourceMessageMatchesSelection,
  runtimePropertiesForRevision,
  runtimeSnapshotMatchesRevision,
  sameRuntimeProperties,
} from "./selection-targets.js";
import {
  runtimeTextStyleSourceBlocksWrite,
  staticClosedRangeTextStyleRestore,
  textEnumTailwindTokenBelongsTo,
} from "./text-style-utilities.js";
import { stripVccControlParams } from "./url-utils.js";
import { createVisualFreezeMutex } from "./visual-freeze-lifecycle.js";
import { projectDesignLayers } from "./design-layer-projection.js";

const AUTO_BREAKPOINT_SCOPE = "auto";
const BASE_ONLY_PROPERTIES = new Set(["textContent", "href", "target"]);

const elements = {
  canvasViewport: document.getElementById("canvasViewport"),
  canvasWorld: document.getElementById("canvasWorld"),
  projectButton: document.getElementById("projectButton"),
  projectName: document.getElementById("projectName"),
  activeRoute: document.getElementById("activeRoute"),
  routeBackButton: document.getElementById("routeBackButton"),
  routeForwardButton: document.getElementById("routeForwardButton"),
  projectPopover: document.getElementById("projectPopover"),
  projectPopoverName: document.getElementById("projectPopoverName"),
  projectPath: document.getElementById("projectPath"),
  projectRuntimeStatus: document.getElementById("projectRuntimeStatus"),
  pageList: document.getElementById("pageList"),
  projectPathInput: document.getElementById("projectPathInput"),
  importProjectButton: document.getElementById("importProjectButton"),
  pickProjectButton: document.getElementById("pickProjectButton"),
  pickHtmlButton: document.getElementById("pickHtmlButton"),
  connectionStatus: document.getElementById("connectionStatus"),
  reconnectSourceButton: document.getElementById("reconnectSourceButton"),
  layerPanel: document.getElementById("layerPanel"),
  collapseLayerPanelButton: document.getElementById("collapseLayerPanelButton"),
  navigatorPagesTab: document.getElementById("navigatorPagesTab"),
  navigatorDesignLayersTab: document.getElementById("navigatorDesignLayersTab"),
  navigatorSourceLayersTab: document.getElementById("navigatorSourceLayersTab"),
  navigatorPagesPanel: document.getElementById("navigatorPagesPanel"),
  navigatorDesignLayersPanel: document.getElementById("navigatorDesignLayersPanel"),
  navigatorSourceLayersPanel: document.getElementById("navigatorSourceLayersPanel"),
  navigatorPageList: document.getElementById("navigatorPageList"),
  designLayerFrameLabel: document.getElementById("designLayerFrameLabel"),
  designLayerTree: document.getElementById("designLayerTree"),
  layerFrameLabel: document.getElementById("layerFrameLabel"),
  layerTree: document.getElementById("layerTree"),
  inspectorPanel: document.getElementById("inspectorPanel"),
  inspectorDragHandle: document.getElementById("inspectorDragHandle"),
  collapseInspectorButton: document.getElementById("collapseInspectorButton"),
  selectionTitle: document.getElementById("selectionTitle"),
  selectionBreadcrumbs: document.getElementById("selectionBreadcrumbs"),
  localHierarchySection: document.getElementById("localHierarchySection"),
  localHierarchy: document.getElementById("localHierarchy"),
  activeFrameLabel: document.getElementById("activeFrameLabel"),
  sourceLocation: document.getElementById("sourceLocation"),
  layoutMode: document.getElementById("layoutMode"),
  breakpointScope: document.getElementById("breakpointScope"),
  codeScope: document.getElementById("codeScope"),
  impactLabel: document.getElementById("impactLabel"),
  scopeHint: document.getElementById("scopeHint"),
  selectionDepth: document.getElementById("selectionDepth"),
  propertyList: document.getElementById("propertyList"),
  readOnlySourceSection: document.getElementById("readOnlySourceSection"),
  readOnlySourceTitle: document.getElementById("readOnlySourceTitle"),
  readOnlySourceList: document.getElementById("readOnlySourceList"),
  writeStatus: document.getElementById("writeStatus"),
  changeDiff: document.getElementById("changeDiff"),
  revisionLabel: document.getElementById("revisionLabel"),
  sourceCode: document.getElementById("sourceCode"),
  addPageButton: document.getElementById("addPageButton"),
  addFrameButton: document.getElementById("addFrameButton"),
  refreshButton: document.getElementById("refreshButton"),
  undoButton: document.getElementById("undoButton"),
  redoButton: document.getElementById("redoButton"),
  zoomOutButton: document.getElementById("zoomOutButton"),
  zoomLabel: document.getElementById("zoomLabel"),
  zoomInButton: document.getElementById("zoomInButton"),
  fitButton: document.getElementById("fitButton"),
  annotationButton: document.getElementById("annotationButton"),
  addFramePopover: document.getElementById("addFramePopover"),
  customFrameWidth: document.getElementById("customFrameWidth"),
  customFrameHeight: document.getElementById("customFrameHeight"),
  addCustomFrameButton: document.getElementById("addCustomFrameButton"),
  addPagePopover: document.getElementById("addPagePopover"),
  pageRouteInput: document.getElementById("pageRouteInput"),
  duplicatePageButton: document.getElementById("duplicatePageButton"),
  createPageButton: document.getElementById("createPageButton"),
  openHandoffButton: document.getElementById("openHandoffButton"),
  handoffDialog: document.getElementById("handoffDialog"),
  handoffAnnotation: document.getElementById("handoffAnnotation"),
  handoffPreview: document.getElementById("handoffPreview"),
  prepareHandoffButton: document.getElementById("prepareHandoffButton"),
  colorPickerPopover: document.getElementById("colorPickerPopover"),
  colorPickerCloseButton: document.getElementById("colorPickerCloseButton"),
  colorPickerCurrentSwatch: document.getElementById("colorPickerCurrentSwatch"),
  colorPickerValue: document.getElementById("colorPickerValue"),
  iroColorPicker: document.getElementById("iroColorPicker"),
  colorFormat: document.getElementById("colorFormat"),
  colorHue: document.getElementById("colorHue"),
  colorSaturation: document.getElementById("colorSaturation"),
  colorBrightness: document.getElementById("colorBrightness"),
  colorAlpha: document.getElementById("colorAlpha"),
  colorHexInput: document.getElementById("colorHexInput"),
  colorApplyButton: document.getElementById("colorApplyButton"),
  colorSwatches: document.getElementById("colorSwatches"),
  toast: document.getElementById("toast"),
};

const canvas = {
  server: null,
  transform: { x: 80, y: 110, scale: 0.5 },
  activeTool: "select",
  interactionMode: "edit",
  pageGroups: [],
  activePageGroupId: null,
  activeFrameId: null,
  selection: null,
  frameCounter: 0,
  pageCounter: 0,
  panning: null,
  spacePressed: false,
  eventSource: null,
  serverEventQueue: Promise.resolve(),
  runtimeReloadRevision: null,
  connection: {
    status: "connecting",
    retryTimer: null,
    retrying: false,
  },
  transformFrame: null,
  interactionCount: 0,
  frameTrees: new Map(),
  frameTreeRevisions: new Map(),
  visualFreezeWaiters: new Map(),
  visualFreezeLifecycle: null,
  visualFreezeMutex: createVisualFreezeMutex(),
  expandedLayers: new Set(),
  expandedPageRoutes: new Set(["/"]),
  expandedPageRouteContext: "",
  layerPanelCollapsed: false,
  navigatorTab: "pages",
  history: { undo: [], redo: [] },
  colorPicker: {
    instance: null,
    trigger: null,
    elementId: null,
    property: null,
    committedValue: null,
    previewValue: null,
    scopeValue: AUTO_BREAKPOINT_SCOPE,
    commitContext: null,
    committing: false,
  },
};

const FRAME_PRESETS = {
  mobile: { label: "Mobile", width: 375, height: 812 },
  tablet: { label: "Tablet", width: 768, height: 1024 },
  desktop1024: { label: "Desktop 1024", width: 1024, height: 768 },
  desktop: { label: "Desktop 1440", width: 1440, height: 900 },
  wide: { label: "Wide 1920", width: 1920, height: 1080 },
};

const FRAME_RESIZE_STEP = 1;
const SOURCE_RECONNECT_DELAY_MS = 1_200;
const SOURCE_SERVICE_OFFLINE_MESSAGE = "源码服务已断开，已停止写入并正在重连";
const PREVIEW_STYLE_PROPERTIES = new Set(PREVIEW_STYLE_PROPERTY_NAMES);
const BOUNDARY_RESULT_LABELS = {
  DIRECT: "可编辑",
  RETRYABLE_CONFLICT: "请重试",
  MODE_REQUIRED: "需要明确模式",
  UNSUPPORTED: "暂未支持",
  SAFETY_BLOCKED: "禁止写入",
};

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function clampNumericInputValue(input, value) {
  const minimum = input.min === "" ? Number.NEGATIVE_INFINITY : Number(input.min);
  const maximum = input.max === "" ? Number.POSITIVE_INFINITY : Number(input.max);
  return Math.max(minimum, Math.min(maximum, value));
}

function numericInputStep(input) {
  const step = Number(input.step);
  return Number.isFinite(step) && step > 0 ? step : 1;
}

function formatNumericInputValue(value, step) {
  const stepText = String(step);
  const decimals = stepText.includes(".") ? stepText.split(".")[1].length : 0;
  return decimals > 0 ? value.toFixed(Math.min(decimals, 6)) : String(Math.round(value));
}

function bindNumericScrub(input, extraSurfaces = []) {
  if (!input || input.dataset.scrubBound === "true") return;
  input.dataset.scrubBound = "true";
  input.classList.add("scrubbable-number");
  input.title ||= "按住左右拖动调整；单击后可直接输入";

  let scrub = null;
  let suppressClick = false;
  const surfaces = [...new Set([input, ...extraSurfaces.filter(Boolean)])]
    .filter((surface) => surface === input || !surface.contains(input));

  const clearGlobalListeners = () => {
    removeEventListener("pointermove", onPointerMove);
    removeEventListener("pointerup", onPointerUp);
    removeEventListener("pointercancel", onPointerCancel);
    removeEventListener("blur", onWindowBlur);
  };

  const finishScrub = (event, cancelled = false) => {
    if (!scrub) return;
    const { surface, pointerId, startValue, dragged } = scrub;
    if (event?.pointerId != null && event.pointerId !== pointerId) return;

    if (cancelled && dragged) {
      input.value = formatNumericInputValue(startValue, numericInputStep(input));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (surface.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId);
    clearGlobalListeners();
    scrub = null;
    delete input.dataset.scrubbing;
    delete document.body.dataset.scrubbing;
    setGeometryPropertyInSelection(null);

    if (dragged && !cancelled) {
      suppressClick = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (!dragged && !cancelled) {
      input.dataset.textEditing = "true";
      input.focus();
      if (surface !== input) input.select();
    }
  };

  function onPointerMove(event) {
    if (!scrub || event.pointerId !== scrub.pointerId) return;
    const delta = event.clientX - scrub.startX;
    if (!scrub.dragged && Math.abs(delta) < 3) return;
    if (!scrub.dragged) {
      scrub.dragged = true;
      input.dataset.scrubbing = "true";
      document.body.dataset.scrubbing = "true";
      delete input.dataset.textEditing;
    }
    event.preventDefault();
    const step = numericInputStep(input);
    const multiplier = event.shiftKey ? 10 : 1;
    let originValue = scrub.startValue;
    let dragDistance = Math.round(delta);
    if (input.dataset.property === "borderRadius" && scrub.startValue >= 9999 && delta < 0) {
      originValue = 25;
      dragDistance = -Math.max(1, Math.round(Math.abs(delta)) - 2);
    }
    const nextValue = clampNumericInputValue(
      input,
      originValue + dragDistance * step * multiplier,
    );
    input.value = formatNumericInputValue(nextValue, step);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function onPointerUp(event) {
    finishScrub(event, false);
  }

  function onPointerCancel(event) {
    finishScrub(event, true);
  }

  function onWindowBlur() {
    finishScrub(null, true);
  }

  const startScrub = (surface, event) => {
    if (event.button !== 0 || event.isPrimary === false || input.disabled || scrub) return;
    const startValue = Number(input.value);
    if (!Number.isFinite(startValue)) return;
    setGeometryPropertyInSelection(input.dataset.property || null);
    scrub = {
      surface,
      pointerId: event.pointerId,
      startX: event.clientX,
      startValue,
      dragged: false,
    };
    surface.setPointerCapture?.(event.pointerId);
    addEventListener("pointermove", onPointerMove, { passive: false });
    addEventListener("pointerup", onPointerUp);
    addEventListener("pointercancel", onPointerCancel);
    addEventListener("blur", onWindowBlur);
    if (surface !== input) event.preventDefault();
  };

  for (const surface of surfaces) {
    surface.classList.add("numeric-scrub-surface");
    surface.title ||= input.title;
    surface.addEventListener("pointerdown", (event) => startScrub(surface, event));
    surface.addEventListener("click", (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  input.addEventListener("keydown", (event) => {
    input.dataset.textEditing = "true";
    if (input.dataset.property === "borderRadius" && Number(input.value) >= 9999 && event.key === "ArrowDown") {
      event.preventDefault();
      input.value = "24";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  input.addEventListener("blur", () => {
    delete input.dataset.textEditing;
  });
}

function normalizeHexInput(value) {
  const input = String(value ?? "").trim();
  return normalizeCssColorToHex(input.startsWith("#") ? input : `#${input}`);
}

function normalizeColorInput(value) {
  return normalizeCssColorToHex(value) || normalizeHexInput(value);
}

function colorValueFromIro(color) {
  return color.alpha < 0.999 ? color.hex8String.toLowerCase() : color.hexString.toLowerCase();
}

function syncColorPickerFields(color) {
  const value = colorValueFromIro(color);
  const hsv = color.hsv;
  canvas.colorPicker.previewValue = value;
  elements.colorPickerValue.textContent = value.toUpperCase();
  elements.colorPickerCurrentSwatch.style.setProperty("--swatch-color", value);
  elements.colorHexInput.value = value.slice(1).toUpperCase();
  elements.colorHue.value = String(Math.round(hsv.h));
  elements.colorSaturation.value = String(Math.round(hsv.s));
  elements.colorBrightness.value = String(Math.round(hsv.v));
  elements.colorAlpha.value = String(Math.round(color.alpha * 100));
  if (canvas.colorPicker.trigger) {
    canvas.colorPicker.trigger.dataset.colorValue = value;
    canvas.colorPicker.trigger.querySelector(".color-trigger-swatch")?.style.setProperty("--swatch-color", value);
    const code = canvas.colorPicker.trigger.querySelector("code");
    if (code) code.textContent = value;
  }
}

function setIroColor(value) {
  const normalized = normalizeColorInput(value);
  if (!normalized) throw new Error("请输入有效的 CSS 或 HEX 颜色。");
  if (normalized.length === 9) canvas.colorPicker.instance.color.hex8String = normalized;
  else canvas.colorPicker.instance.color.hexString = normalized;
  syncColorPickerFields(canvas.colorPicker.instance.color);
  return colorValueFromIro(canvas.colorPicker.instance.color);
}

function positionColorPicker() {
  const trigger = canvas.colorPicker.trigger;
  if (!trigger || elements.colorPickerPopover.hidden) return;
  const rect = trigger.getBoundingClientRect();
  const pickerWidth = elements.colorPickerPopover.offsetWidth;
  const pickerHeight = elements.colorPickerPopover.offsetHeight;
  const leftCandidate = rect.left - pickerWidth - 10;
  const rightCandidate = rect.right + 10;
  const left = leftCandidate >= 10
    ? leftCandidate
    : Math.min(innerWidth - pickerWidth - 10, rightCandidate);
  const top = Math.max(10, Math.min(innerHeight - pickerHeight - 10, rect.top - 10));
  elements.colorPickerPopover.style.left = `${Math.round(left)}px`;
  elements.colorPickerPopover.style.top = `${Math.round(top)}px`;
}

function closeColorPicker() {
  elements.colorPickerPopover.hidden = true;
  canvas.colorPicker.trigger = null;
  canvas.colorPicker.elementId = null;
  canvas.colorPicker.property = null;
  canvas.colorPicker.committedValue = null;
  canvas.colorPicker.previewValue = null;
  canvas.colorPicker.scopeValue = AUTO_BREAKPOINT_SCOPE;
  canvas.colorPicker.commitContext = null;
}

async function commitColorValue(value = canvas.colorPicker.previewValue) {
  const state = canvas.colorPicker;
  if (!state.elementId || !state.property || state.committing) return;
  const normalized = normalizeColorInput(value);
  if (!normalized) throw new Error("请输入有效的 CSS 或 HEX 颜色。");
  const finalValue = setIroColor(normalized);
  if (finalValue === state.committedValue) return;
  state.committing = true;
  try {
    const result = await applyProperty(state.property, finalValue, {
      keepColorPicker: true,
      commitContext: state.commitContext,
    });
    state.committedValue = finalValue;
    if (result.selectionStillCurrent && state.elementId && state.property) {
      state.commitContext = createPropertyCommitContext(
        result.element,
        canvas.selection,
        state.scopeValue,
      );
    }
  } finally {
    state.committing = false;
  }
}

function ensureColorPicker() {
  if (canvas.colorPicker.instance) return canvas.colorPicker.instance;
  if (!window.iro?.ColorPicker) throw new Error("颜色编辑器内核没有加载，请刷新页面后重试。");
  const instance = new window.iro.ColorPicker(elements.iroColorPicker, {
    width: 228,
    color: "#ffffff",
    padding: 0,
    margin: 8,
    sliderSize: 14,
    handleRadius: 6,
    borderWidth: 1,
    borderColor: "#f7f7f7",
    layout: [
      { component: window.iro.ui.Box, options: { boxHeight: 156 } },
      { component: window.iro.ui.Slider, options: { sliderType: "hue" } },
      { component: window.iro.ui.Slider, options: { sliderType: "alpha" } },
    ],
  });
  instance.on("color:change", (color) => syncColorPickerFields(color));
  instance.on("input:end", (color) => {
    commitColorValue(colorValueFromIro(color)).catch(handleActionError);
  });
  canvas.colorPicker.instance = instance;
  return instance;
}

function renderColorSwatches() {
  const colors = canvas.server?.styleDefinitions?.backgroundColor?.allowedValues || [];
  elements.colorSwatches.innerHTML = colors.map((color) => `
    <button class="color-swatch-button" type="button" data-color-swatch="${escapeHtml(color)}" style="--swatch-color:${escapeHtml(color)}" aria-label="使用颜色 ${escapeHtml(color)}"></button>
  `).join("");
  for (const button of elements.colorSwatches.querySelectorAll("[data-color-swatch]")) {
    button.addEventListener("click", () => {
      const value = setIroColor(button.dataset.colorSwatch);
      commitColorValue(value).catch(handleActionError);
    });
  }
}

function openColorPicker(trigger) {
  const element = elementForSelection();
  if (!element || elements.codeScope.value !== "instance") return;
  ensureColorPicker();
  canvas.colorPicker.trigger = trigger;
  canvas.colorPicker.elementId = element.id;
  canvas.colorPicker.property = trigger.dataset.colorProperty;
  canvas.colorPicker.scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  canvas.colorPicker.commitContext = createPropertyCommitContext(
    element,
    canvas.selection,
    canvas.colorPicker.scopeValue,
  );
  const normalized = normalizeColorInput(trigger.dataset.colorValue);
  if (!normalized) throw new Error("当前颜色无法转换为可编辑格式。");
  canvas.colorPicker.committedValue = normalized;
  setIroColor(normalized);
  renderColorSwatches();
  elements.colorPickerPopover.hidden = false;
  requestAnimationFrame(positionColorPicker);
}

function previewColorChannels() {
  const instance = ensureColorPicker();
  const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, Number(value)));
  instance.color.hsva = {
    h: clamp(elements.colorHue.value, 0, 360),
    s: clamp(elements.colorSaturation.value, 0, 100),
    v: clamp(elements.colorBrightness.value, 0, 100),
    a: clamp(elements.colorAlpha.value, 0, 100) / 100,
  };
  return colorValueFromIro(instance.color);
}

function commitColorChannels() {
  commitColorValue(previewColorChannels()).catch(handleActionError);
}

async function requestJson(path, options) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers || {}),
      },
    });
  } catch (cause) {
    const error = new Error(SOURCE_SERVICE_OFFLINE_MESSAGE);
    error.code = "SOURCE_SERVICE_OFFLINE";
    error.cause = cause;
    markSourceServiceOffline();
    throw error;
  }
  let payload;
  try {
    payload = await response.json();
  } catch (cause) {
    const error = new Error("源码服务返回了无法识别的响应，已停止写入并正在重连");
    error.code = "SOURCE_SERVICE_OFFLINE";
    error.cause = cause;
    markSourceServiceOffline();
    throw error;
  }
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || `请求失败：${response.status}`);
    error.code = payload.code;
    error.status = response.status;
    throw error;
  }
  markSourceServiceOnline();
  return payload;
}

function sourceServiceOnline() {
  return canvas.connection.status === "online";
}

function updateSourceServiceControls() {
  const online = sourceServiceOnline();
  elements.reconnectSourceButton.hidden = online;
  elements.reconnectSourceButton.disabled = canvas.connection.retrying;
  elements.importProjectButton.disabled = !online;
  elements.pickProjectButton.disabled = !online;
  elements.pickHtmlButton.disabled = !online;
  if (canvas.server) {
    renderInspector();
    updateHistoryButtons();
  }
}

function setSourceServiceStatus(status) {
  const previous = canvas.connection.status;
  canvas.connection.status = status;
  document.body.dataset.sourceService = status;
  if (status === "online") {
    clearTimeout(canvas.connection.retryTimer);
    canvas.connection.retryTimer = null;
    if (previous !== "online") elements.connectionStatus.textContent = "源码服务已恢复";
  } else if (status === "offline") {
    elements.connectionStatus.textContent = SOURCE_SERVICE_OFFLINE_MESSAGE;
    elements.writeStatus.textContent = "源码写入已暂停；恢复连接前不会提交任何修改";
  } else {
    elements.connectionStatus.textContent = "正在连接源码服务";
  }
  if (previous !== status) updateSourceServiceControls();
}

function markSourceServiceOnline() {
  setSourceServiceStatus("online");
}

function markSourceServiceOffline() {
  setSourceServiceStatus("offline");
  scheduleSourceReconnect();
}

function scheduleSourceReconnect() {
  if (canvas.connection.retryTimer || canvas.connection.retrying || sourceServiceOnline()) return;
  canvas.connection.retryTimer = setTimeout(() => {
    canvas.connection.retryTimer = null;
    reconnectSourceService().catch(() => {});
  }, SOURCE_RECONNECT_DELAY_MS);
}

function requestedProjectPath() {
  return new URL(location.href).searchParams.get("project")?.trim() || "";
}

function rememberProjectInUrl(projectPath) {
  if (!projectPath) return;
  const url = new URL(location.href);
  if (url.searchParams.get("project") === projectPath) return;
  url.searchParams.set("project", projectPath);
  history.replaceState(null, "", url);
}

function activeAdapterId(server = canvas.server) {
  return server?.project?.adapterId
    || server?.project?.runtime?.adapterId
    || server?.adapterId
    || server?.project?.framework?.adapterId
    || server?.project?.framework?.id
    || null;
}

function projectSelectionIdentity(server = canvas.server) {
  const project = server?.project || {};
  const selection = project.selection || project.runtime?.selection || server?.selection || {};
  return {
    selectedPath: project.selectedPath || selection.selectedPath || project.path || "",
    selectionKind: project.selectionKind || selection.selectionKind || "project-directory",
  };
}

function projectIdentityPath(server = canvas.server) {
  return projectSelectionIdentity(server).selectedPath;
}

function projectDisplayName(server = canvas.server) {
  const identity = projectSelectionIdentity(server);
  if (identity.selectionKind === "source-file" && identity.selectedPath) {
    return identity.selectedPath.split(/[\\/]/).filter(Boolean).at(-1) || server?.project?.name || "HTML 文件";
  }
  return server?.project?.name || "当前项目";
}

function isVanillaWebProject(server = canvas.server) {
  return activeAdapterId(server) === "vanilla-web";
}

function sourceProjectionAvailable(server = canvas.server) {
  if (!server || isVanillaWebProject(server)) return false;
  if (server.project?.mode === "fixture") return true;
  return server.project?.mode === "live"
    && server.project?.mapping?.status === "ready";
}

async function reconnectSourceService({ manual = false } = {}) {
  if (canvas.connection.retrying) return false;
  canvas.connection.retrying = true;
  elements.reconnectSourceButton.disabled = true;
  elements.connectionStatus.textContent = manual ? "正在重新连接源码服务…" : "源码服务已断开，正在重连…";
  try {
    await loadServerState({ preserveLayout: true, restoreRequestedProject: true });
    markSourceServiceOnline();
    elements.connectionStatus.textContent = isVanillaWebProject()
      ? "Vanilla Web · 仅预览/只读"
      : canvas.server.project.mode === "live"
        ? "真实项目已恢复 · 源码映射就绪"
        : "源码服务已恢复";
    elements.writeStatus.textContent = isVanillaWebProject()
      ? "Vanilla Web · 仅预览/只读"
      : "源码服务已恢复，可以继续写入";
    toast("源码服务已恢复");
    return true;
  } catch {
    markSourceServiceOffline();
    return false;
  } finally {
    canvas.connection.retrying = false;
    elements.reconnectSourceButton.disabled = false;
    if (!sourceServiceOnline()) scheduleSourceReconnect();
  }
}

function toast(message) {
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    elements.toast.hidden = true;
  }, 2200);
}

function currentGroup() {
  return canvas.pageGroups.find((group) => group.id === canvas.activePageGroupId) || canvas.pageGroups[0] || null;
}

function allFrames() {
  return canvas.pageGroups.flatMap((group) => group.frames.map((frame) => ({ group, frame })));
}

function currentFrameEntry() {
  return allFrames().find(({ frame }) => frame.id === canvas.activeFrameId) || allFrames()[0] || null;
}

function displayedFrameRoute(entry = currentFrameEntry()) {
  if (!entry) return canvas.server?.pages?.[0]?.route || "—";
  return entry.frame.browsingRoute || entry.group.route;
}

function normalizeFrameRoute(value) {
  if (canvas.server?.project?.mode !== "live" || !value) return null;
  try {
    const baseUrl = new URL(canvas.server.project.runtime.baseUrl);
    const url = stripVccControlParams(value, baseUrl);
    if (url.origin !== baseUrl.origin) return null;
    return `${url.pathname}${url.search}${url.hash}` || "/";
  } catch {
    return null;
  }
}

function sameFrameRoute(left, right) {
  const normalizedLeft = normalizeFrameRoute(left);
  const normalizedRight = normalizeFrameRoute(right);
  return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
}

function routeDocumentKey(route) {
  const normalized = normalizeFrameRoute(route);
  if (!normalized) return null;
  const url = new URL(normalized, canvas.server.project.runtime.baseUrl);
  return `${url.pathname}${url.search}`;
}

function renderRouteNavigation() {
  const entry = currentFrameEntry();
  const liveInteraction = canvas.server?.project?.mode === "live" && canvas.interactionMode === "interact";
  elements.activeRoute.textContent = displayedFrameRoute(entry);
  elements.routeBackButton.disabled = !liveInteraction || !entry?.frame.canGoBack;
  elements.routeForwardButton.disabled = !liveInteraction || !entry?.frame.canGoForward;
  renderNavigatorPages();
}

function setNavigatorTab(tab) {
  const normalized = tab === "design" || tab === "source" ? tab : "pages";
  canvas.navigatorTab = normalized;
  const pagesActive = canvas.navigatorTab === "pages";
  const designActive = canvas.navigatorTab === "design";
  const sourceActive = canvas.navigatorTab === "source";
  elements.navigatorPagesTab.setAttribute("aria-selected", String(pagesActive));
  elements.navigatorDesignLayersTab.setAttribute("aria-selected", String(designActive));
  elements.navigatorSourceLayersTab.setAttribute("aria-selected", String(sourceActive));
  elements.navigatorPagesPanel.hidden = !pagesActive;
  elements.navigatorDesignLayersPanel.hidden = !designActive;
  elements.navigatorSourceLayersPanel.hidden = !sourceActive;
  if (!pagesActive) renderLayerNavigator();
  writeStoredPreference("navigator-tab", canvas.navigatorTab);
}

function pageMatchesRoute(page, route) {
  if (!page || !route) return false;
  if (canvas.server?.project?.mode !== "live") return page.route === route;
  try {
    const baseUrl = canvas.server.project.runtime.baseUrl;
    return new URL(page.route, baseUrl).pathname === new URL(route, baseUrl).pathname;
  } catch {
    return false;
  }
}

function navigateToDiscoveredPage(page) {
  if (!page?.navigable) {
    toast("动态路由需要先在交互模式访问具体地址");
    return;
  }
  const group = currentGroup();
  if (!group) return;
  closeColorPicker();
  canvas.selection = null;
  canvas.expandedLayers.clear();
  group.pageId = page.id;
  group.title = page.title;
  group.route = page.route;
  for (const frame of group.frames) {
    frame.browsingRoute = page.route;
    frame.canGoBack = false;
    frame.canGoForward = false;
    canvas.frameTrees.delete(frame.id);
    canvas.frameTreeRevisions.delete(frame.id);
  }
  reconcileCanvasLayout();
  refreshFrames(group.frames.map((frame) => frame.id));
  renderRouteNavigation();
  renderLayerNavigator();
  renderInspector();
  toast(`已切换到 ${page.route}`);
}

function buildNavigatorPageTree(pages) {
  const rootPage = pages.find((page) => page.route === "/") || null;
  const root = { route: "/", segment: "/", page: rootPage, children: [] };
  const nodes = new Map([["/", root]]);
  for (const page of pages) {
    if (page.route === "/") continue;
    const segments = page.route.split("/").filter(Boolean);
    let parent = root;
    let route = "";
    for (const segment of segments) {
      route += `/${segment}`;
      let node = nodes.get(route);
      if (!node) {
        node = { route, segment, page: null, children: [] };
        nodes.set(route, node);
        parent.children.push(node);
      }
      parent = node;
    }
    parent.page = page;
  }
  const sortNodes = (nodesToSort) => {
    nodesToSort.sort((left, right) => {
      const leftDynamic = left.page?.navigable === false || left.segment.includes("[");
      const rightDynamic = right.page?.navigable === false || right.segment.includes("[");
      if (leftDynamic !== rightDynamic) return leftDynamic ? 1 : -1;
      return left.segment.localeCompare(right.segment);
    });
    for (const node of nodesToSort) sortNodes(node.children);
  };
  sortNodes(root.children);
  return root;
}

function expandCurrentPageAncestors(route) {
  if (!route || canvas.server?.project?.mode !== "live") return;
  try {
    const pathname = new URL(route, canvas.server.project.runtime.baseUrl).pathname;
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length > 0) canvas.expandedPageRoutes.add("/");
    let parentRoute = "";
    for (const segment of segments.slice(0, -1)) {
      parentRoute += `/${segment}`;
      canvas.expandedPageRoutes.add(parentRoute);
    }
  } catch {
    // Keep the user's current expansion state when the route cannot be parsed.
  }
}

function renderNavigatorPageNode(node, depth, currentRoute) {
  const page = node.page;
  const hasChildren = node.children.length > 0;
  const expanded = hasChildren && canvas.expandedPageRoutes.has(node.route);
  const navigable = Boolean(page) && page.navigable !== false;
  const current = pageMatchesRoute(page, currentRoute);
  const label = page?.title || (node.route === "/" ? "项目页面" : node.segment);
  const kind = !page ? "group" : navigable ? "static" : "dynamic";
  const kindLabel = !page ? "分组" : navigable ? "页面" : "动态";
  return `
    <div class="navigator-page-node" role="treeitem" aria-level="${depth + 1}"${hasChildren ? ` aria-expanded="${expanded}"` : ""}>
      <div class="navigator-page-item" data-current="${current}" data-kind="${kind}" style="--page-depth:${depth}">
        <button class="navigator-page-toggle" type="button" data-page-toggle="${escapeHtml(node.route)}" aria-label="${expanded ? "折叠" : "展开"}${escapeHtml(label)}" ${hasChildren ? "" : "disabled"}>${hasChildren ? (expanded ? "⌄" : "›") : "·"}</button>
        <button class="navigator-page-select" type="button" ${page ? `data-navigator-page-id="${escapeHtml(page.id)}"` : ""} ${navigable ? "" : "disabled"} title="${navigable ? `切换到 ${escapeHtml(page.route)}` : page ? "动态路由模板，需要先访问具体地址" : "路由分组"}">
          <span class="navigator-page-icon">${node.route === "/" ? "⌂" : hasChildren ? "▾" : "▤"}</span>
          <span class="navigator-page-copy"><strong>${escapeHtml(label)}</strong><code>${escapeHtml(node.route)}</code></span>
        </button>
        <span class="navigator-page-kind" data-kind="${kind}">${kindLabel}</span>
      </div>
      ${expanded ? `<div class="navigator-page-children" role="group">${node.children.map((child) => renderNavigatorPageNode(child, depth + 1, currentRoute)).join("")}</div>` : ""}
    </div>`;
}

function renderNavigatorPages() {
  if (!elements.navigatorPageList || !canvas.server) return;
  const route = displayedFrameRoute();
  const pages = canvas.server.pages || [];
  if (route !== canvas.expandedPageRouteContext) {
    expandCurrentPageAncestors(route);
    canvas.expandedPageRouteContext = route;
  }
  elements.navigatorPageList.innerHTML = pages.length
    ? renderNavigatorPageNode(buildNavigatorPageTree(pages), 0, route)
    : '<div class="layer-empty-state">当前项目没有发现可展示的页面。</div>';
  for (const button of elements.navigatorPageList.querySelectorAll("[data-page-toggle]")) {
    button.addEventListener("click", () => {
      const pageRoute = button.dataset.pageToggle;
      if (canvas.expandedPageRoutes.has(pageRoute)) canvas.expandedPageRoutes.delete(pageRoute);
      else canvas.expandedPageRoutes.add(pageRoute);
      renderNavigatorPages();
    });
  }
  for (const button of elements.navigatorPageList.querySelectorAll("[data-navigator-page-id]")) {
    button.addEventListener("click", () => {
      const page = pages.find((candidate) => candidate.id === button.dataset.navigatorPageId);
      navigateToDiscoveredPage(page);
    });
  }
}

function lockFrameRoute(entry, route) {
  const normalized = normalizeFrameRoute(route);
  if (!entry || !normalized) return null;
  const previousRoute = normalizeFrameRoute(entry.group.route) || entry.group.route;
  entry.frame.browsingRoute = normalized;
  if (sameFrameRoute(normalized, previousRoute)) {
    entry.group.route = normalized;
    renderRouteNavigation();
    return null;
  }

  const invalidateSelection = routeDocumentKey(previousRoute) !== routeDocumentKey(normalized);
  closeColorPicker();
  if (invalidateSelection) {
    canvas.selection = null;
    canvas.expandedLayers.clear();
  }
  entry.group.route = normalized;
  for (const frame of entry.group.frames) {
    frame.browsingRoute = normalized;
    if (frame.id === entry.frame.id) continue;
    frame.canGoBack = false;
    frame.canGoForward = false;
    canvas.frameTrees.delete(frame.id);
    canvas.frameTreeRevisions.delete(frame.id);
  }
  reconcileCanvasLayout();
  refreshFrames(entry.group.frames.filter((frame) => frame.id !== entry.frame.id).map((frame) => frame.id));
  renderRouteNavigation();
  return normalized;
}

function lockActiveInteractionRoute() {
  const entry = currentFrameEntry();
  return lockFrameRoute(entry, entry?.frame.browsingRoute || entry?.group.route);
}

function navigateActiveFrameHistory(delta) {
  if (canvas.interactionMode !== "interact" || canvas.server?.project?.mode !== "live") return;
  const entry = currentFrameEntry();
  const iframe = entry && elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(entry.frame.id)}"]`);
  if (!entry || !iframe || ![-1, 1].includes(delta)) return;
  iframe.contentWindow?.postMessage({
    type: "vcc:navigate-history",
    frameId: entry.frame.id,
    delta,
  }, "*");
}

function projectPreferenceKey(name) {
  const projectPath = projectIdentityPath() || "default";
  return `vcc:${name}:${projectPath}`;
}

function readStoredPreference(name) {
  try {
    return localStorage.getItem(projectPreferenceKey(name));
  } catch {
    return null;
  }
}

function writeStoredPreference(name, value) {
  try {
    localStorage.setItem(projectPreferenceKey(name), String(value));
  } catch {
    // Canvas preferences are optional when storage is unavailable.
  }
}

function restoreProjectPreferences() {
  const storedMode = readStoredPreference("interaction-mode");
  canvas.interactionMode = isVanillaWebProject() || storedMode === "interact"
    ? "interact"
    : "edit";
  const storedNavigatorTab = readStoredPreference("navigator-tab");
  setNavigatorTab(
    storedNavigatorTab === "layers"
      ? "source"
      : storedNavigatorTab === "design" || storedNavigatorTab === "source"
        ? storedNavigatorTab
        : "pages",
  );
  canvas.layerPanelCollapsed = readStoredPreference("layer-panel-collapsed") === "true";
  elements.layerPanel.classList.toggle("is-collapsed", canvas.layerPanelCollapsed);
  elements.collapseLayerPanelButton.textContent = canvas.layerPanelCollapsed ? ">" : "−";
  elements.collapseLayerPanelButton.setAttribute(
    "aria-label",
    canvas.layerPanelCollapsed ? "展开导航器" : "折叠导航器",
  );
  syncInteractionMode();
}

function syncInteractionMode() {
  const vanillaReadOnly = isVanillaWebProject();
  if (vanillaReadOnly) canvas.interactionMode = "interact";
  document.body.dataset.interactionMode = canvas.interactionMode;
  for (const button of document.querySelectorAll("[data-interaction-mode]")) {
    const editButton = button.dataset.interactionMode === "edit";
    const active = button.dataset.interactionMode === canvas.interactionMode;
    button.disabled = vanillaReadOnly && editButton;
    if (editButton) {
      button.title = vanillaReadOnly
        ? "Vanilla Web 当前仅预览/只读，源码编辑尚未开放"
        : "编辑模式：选择并修改元素 (D)";
    }
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:set-interaction-mode",
      frameId: frame.id,
      mode: canvas.interactionMode,
    }, "*");
  }
}

function setInteractionMode(mode, { announce = true, persist = true } = {}) {
  const nextMode = mode === "interact" ? "interact" : "edit";
  if (isVanillaWebProject() && nextMode === "edit") {
    if (announce) toast("Vanilla Web 当前仅预览/只读，编辑模式尚未开放");
    return;
  }
  if (canvas.interactionMode === nextMode && document.body.dataset.interactionMode === nextMode) return;
  const lockedRoute = nextMode === "edit" ? lockActiveInteractionRoute() : null;
  canvas.interactionMode = nextMode;
  if (nextMode === "interact") closeColorPicker();
  if (persist) writeStoredPreference("interaction-mode", nextMode);
  syncInteractionMode();
  renderInspector();
  renderLayerNavigator();
  renderRouteNavigation();
  elements.writeStatus.textContent = nextMode === "interact"
    ? "交互模式：页面可正常操作，源码写入关闭"
    : "编辑模式：单击元素即可选择并检查源码";
  if (announce) {
    toast(nextMode === "interact"
      ? "已切换到交互模式"
      : lockedRoute ? `已锁定 ${lockedRoute} 并切换到编辑模式` : "已切换到编辑模式");
  }
}

function requireEditMode() {
  if (canvas.interactionMode !== "edit") {
    throw new Error("当前为交互模式，请先切换到编辑模式。");
  }
}

function requireSourceServiceOnline() {
  if (sourceServiceOnline()) return;
  markSourceServiceOffline();
  const error = new Error(SOURCE_SERVICE_OFFLINE_MESSAGE);
  error.code = "SOURCE_SERVICE_OFFLINE";
  throw error;
}

function setInteracting(active) {
  canvas.interactionCount = Math.max(0, canvas.interactionCount + (active ? 1 : -1));
  if (canvas.interactionCount > 0) document.body.dataset.interacting = "true";
  else delete document.body.dataset.interacting;
}

function resetInteractionState() {
  canvas.interactionCount = 0;
  canvas.panning = null;
  setSpacePanPressed(false);
  delete elements.canvasViewport.dataset.panning;
  delete document.body.dataset.interacting;
}

function clearSelection() {
  closeColorPicker();
  canvas.selection = null;
  renderInspector();
  renderLayerNavigator();
  syncFrameSelection();
}

function scheduleTransform() {
  if (canvas.transformFrame != null) return;
  canvas.transformFrame = requestAnimationFrame(() => {
    canvas.transformFrame = null;
    applyTransform();
  });
}

function setSpacePanPressed(pressed) {
  canvas.spacePressed = Boolean(pressed);
  if (canvas.spacePressed) elements.canvasViewport.dataset.spacePan = "true";
  else delete elements.canvasViewport.dataset.spacePan;
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:set-space-pan",
      frameId: frame.id,
      pressed: canvas.spacePressed,
    }, "*");
  }
}

function beginCanvasPan(pointerX, pointerY, { suspendFrames = true } = {}) {
  if (canvas.panning) return;
  canvas.panning = {
    startX: pointerX,
    startY: pointerY,
    originX: canvas.transform.x,
    originY: canvas.transform.y,
    suspendedFrames: suspendFrames,
  };
  elements.canvasViewport.dataset.panning = "true";
  if (suspendFrames) setInteracting(true);
}

function updateCanvasPan(pointerX, pointerY) {
  if (!canvas.panning) return;
  canvas.transform.x = canvas.panning.originX + pointerX - canvas.panning.startX;
  canvas.transform.y = canvas.panning.originY + pointerY - canvas.panning.startY;
  scheduleTransform();
}

function endCanvasPan() {
  if (!canvas.panning) return;
  const suspendedFrames = canvas.panning.suspendedFrames;
  canvas.panning = null;
  delete elements.canvasViewport.dataset.panning;
  if (suspendedFrames) setInteracting(false);
}

function pointerScreenPoint(event) {
  return {
    x: Number.isFinite(event.screenX) ? event.screenX : event.clientX,
    y: Number.isFinite(event.screenY) ? event.screenY : event.clientY,
  };
}

function frameCanvasPoint(frameId, data) {
  if (Number.isFinite(data.screenX) && Number.isFinite(data.screenY)) {
    return { x: data.screenX, y: data.screenY };
  }
  const entry = allFrames().find(({ frame }) => frame.id === frameId);
  const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
  if (!entry || !iframe) return null;
  const rect = iframe.getBoundingClientRect();
  return {
    x: rect.left + (Number(data.clientX) || 0) * (rect.width / entry.frame.width),
    y: rect.top + (Number(data.clientY) || 0) * (rect.height / entry.frame.height),
  };
}

function layoutSnapshot() {
  return JSON.parse(JSON.stringify({
    pageGroups: canvas.pageGroups,
    activePageGroupId: canvas.activePageGroupId,
    activeFrameId: canvas.activeFrameId,
    frameCounter: canvas.frameCounter,
    pageCounter: canvas.pageCounter,
  }));
}

function restoreLayout(snapshot) {
  canvas.pageGroups = snapshot.pageGroups;
  canvas.activePageGroupId = snapshot.activePageGroupId;
  canvas.activeFrameId = snapshot.activeFrameId;
  canvas.frameCounter = snapshot.frameCounter;
  canvas.pageCounter = snapshot.pageCounter;
  if (!currentFrameEntry()) {
    canvas.activePageGroupId = canvas.pageGroups[0]?.id || null;
    canvas.activeFrameId = canvas.pageGroups[0]?.frames[0]?.id || null;
  }
  reconcileCanvasLayout();
  renderInspector();
  renderLayerNavigator();
  renderRouteNavigation();
}

function updateHistoryButtons() {
  if (!canvas.server) return;
  const offline = !sourceServiceOnline();
  const vanillaReadOnly = isVanillaWebProject();
  elements.undoButton.disabled = vanillaReadOnly
    || offline
    || (canvas.history.undo.length === 0 && !canvas.server.canUndo);
  elements.redoButton.disabled = vanillaReadOnly
    || offline
    || (canvas.history.redo.length === 0 && !canvas.server.canRedo);
  elements.undoButton.title = vanillaReadOnly ? "Vanilla Web 仅预览/只读，不提供撤销写回" : "撤销";
  elements.redoButton.title = vanillaReadOnly ? "Vanilla Web 仅预览/只读，不提供重做写回" : "重做";
}

function recordOperation(operation) {
  canvas.history.undo.push(operation);
  if (canvas.history.undo.length > 100) canvas.history.undo.shift();
  canvas.history.redo.length = 0;
  updateHistoryButtons();
}

function recordLayoutOperation(before, description) {
  const after = layoutSnapshot();
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  recordOperation({ kind: "layout", before, after, description });
}

function recordSourceOperation(state, description) {
  if (!state.changes?.some((change) => change.changed)) return;
  const transactionId = state.lastTransaction?.id;
  if (!transactionId) return;
  recordOperation({ kind: "source", transactionId, description });
}

function resetOperationHistory() {
  canvas.history.undo.length = 0;
  canvas.history.redo.length = 0;
  updateHistoryButtons();
}

function discardSourceOperations() {
  canvas.history.undo = canvas.history.undo.filter((operation) => operation.kind !== "source");
  canvas.history.redo = canvas.history.redo.filter((operation) => operation.kind !== "source");
  updateHistoryButtons();
}

function activeBreakpoint(width) {
  let result = canvas.server?.breakpoints?.[0] || { id: "base", label: "Base", minWidth: 0 };
  for (const breakpoint of canvas.server?.breakpoints || []) {
    if (breakpoint.minWidth <= width) result = breakpoint;
  }
  return result;
}

function breakpointPreviewWidth(breakpointId) {
  const breakpoint = canvas.server?.breakpoints?.find((item) => item.id === breakpointId);
  return breakpoint?.minWidth ?? currentFrameEntry()?.frame.width ?? 0;
}

function selectedBreakpointForProperty(
  element,
  property,
  frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
) {
  if (BASE_ONLY_PROPERTIES.has(property)) return "base";
  if (scopeValue !== AUTO_BREAKPOINT_SCOPE
    && canvas.server?.breakpoints?.some((breakpoint) => breakpoint.id === scopeValue)) {
    return scopeValue;
  }
  return activeBreakpoint(frame.width).id;
}

function responsiveScopeRange(
  element,
  property,
  frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
) {
  const breakpoints = canvas.server?.breakpoints || [];
  const breakpoint = selectedBreakpointForProperty(element, property, frame, scopeValue);
  const startIndex = breakpoints.findIndex((candidate) => candidate.id === breakpoint);
  const closed = scopeValue === AUTO_BREAKPOINT_SCOPE && !BASE_ONLY_PROPERTIES.has(property);
  return {
    breakpoint,
    start: startIndex >= 0 ? breakpoints[startIndex] : null,
    end: closed && startIndex >= 0 ? breakpoints[startIndex + 1] || null : null,
    closed,
  };
}

function responsivePropertyUpdates(
  element,
  property,
  value,
  frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
) {
  const range = responsiveScopeRange(element, property, frame, scopeValue);
  const updates = [{ property, value, breakpoint: range.breakpoint }];
  if (range.end) {
    const restore = effectivePropertyResolution(element, property, range.end.minWidth);
    const runtimeSource = runtimeTypographySourceEntry(property);
    const staticRestore = RUNTIME_SOURCE_GUARDED_PROPERTIES.has(property)
      && runtimeSource?.origin === "browser-default"
      ? staticClosedRangeTextStyleRestore({
          property,
          element,
          elementById: sourceElement,
          width: range.end.minWidth,
          breakpoints: canvas.server?.breakpoints,
          defaultValue: canvas.server?.styleDefinitions?.[property]?.defaultValue,
        })
      : { proven: false, value: null };
    const restoreValue = restore?.value ?? (staticRestore.proven ? staticRestore.value : null);
    if (restoreValue == null) {
      throw new Error(`无法确定 ${range.end.label} 档位的原值，已停止当前视窗范围写入。`);
    }
    updates.push({ property, value: restoreValue, breakpoint: range.end.id });
  }
  return { ...range, updates };
}

function breakpointAffectsFrame(element, property, breakpointId, width) {
  const breakpoints = canvas.server?.breakpoints || [];
  const selectedIndex = breakpoints.findIndex((breakpoint) => breakpoint.id === breakpointId);
  if (selectedIndex < 0 || breakpoints[selectedIndex].minWidth > width) return false;
  const resolved = effectivePropertyResolution(element, property, width);
  const resolvedIndex = breakpoints.findIndex((breakpoint) => breakpoint.id === resolved?.breakpoint);
  return resolvedIndex <= selectedIndex;
}

function responsiveScopeAffectsFrame(
  element,
  property,
  breakpointId,
  width,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  sourceFrame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop,
) {
  if (scopeValue !== AUTO_BREAKPOINT_SCOPE || BASE_ONLY_PROPERTIES.has(property)) {
    return breakpointAffectsFrame(element, property, breakpointId, width);
  }
  const range = responsiveScopeRange(element, property, sourceFrame, scopeValue);
  if (!range.start || width < range.start.minWidth) return false;
  return !range.end || width < range.end.minWidth;
}

function resolvedProperty(element, property, width) {
  const definition = element?.properties?.[property];
  if (!definition) return null;
  let result = null;
  for (const breakpoint of canvas.server.breakpoints) {
    if (breakpoint.minWidth > width) break;
    if (definition.scopes[breakpoint.id]) {
      result = { breakpoint: breakpoint.id, ...definition.scopes[breakpoint.id] };
    }
  }
  return result;
}

const PROPERTY_TAILWIND_PATTERNS = {
  padding: /^p-(?:\d+|\[.+\])$/,
  borderRadius: /^rounded(?:$|-.+)/,
  gap: /^gap-(?:\d+|\[.+\])$/,
  backgroundColor: /^bg-.+/,
  fontFamily: /^font-(?:sans|serif|mono)$/,
  fontSize: /^text-(?:xs|sm|base|lg|[2-9]?xl|\[.+\])$/,
  fontWeight: /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/,
  lineHeight: /^leading-(?:none|tight|snug|normal|relaxed|loose|\d+|\[.+\])$/,
  letterSpacing: /^-?tracking-(?:tighter|tight|normal|wide|wider|widest|\[.+\])$/,
  color: /^text-(?:black|white|transparent|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|\[#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\])$/,
  textAlign: /^text-(?:left|center|right|justify|start|end)$/,
  alignItems: /^items-.+/,
  justifyContent: /^justify-.+/,
};

function authoredResponsiveResolution(element, property, width) {
  const pattern = PROPERTY_TAILWIND_PATTERNS[property];
  const exactTextEnum = ["textDecoration", "textTransform", "whiteSpace"].includes(property);
  if (!pattern && !exactTextEnum) return null;
  let result = null;
  for (const breakpoint of canvas.server?.breakpoints || []) {
    if (breakpoint.id === "base" || breakpoint.minWidth > width) continue;
    const prefix = `${breakpoint.id}:`;
    const token = (element.classes || []).find((className) => (
      className.startsWith(prefix)
      && (
        exactTextEnum
          ? textEnumTailwindTokenBelongsTo(property, className.slice(prefix.length))
          : pattern.test(className.slice(prefix.length))
      )
    ));
    if (token) result = { breakpoint: breakpoint.id, token, rawToken: token.slice(prefix.length), value: null };
  }
  return result;
}

function effectivePropertyResolution(element, property, width) {
  const resolved = resolvedProperty(element, property, width);
  const authored = authoredResponsiveResolution(element, property, width);
  if (!authored) return resolved;
  const order = new Map((canvas.server?.breakpoints || []).map((item, index) => [item.id, index]));
  return (order.get(authored.breakpoint) ?? 0) > (order.get(resolved?.breakpoint) ?? -1)
    ? authored
    : resolved;
}

function propertyFrameEffectSummary(
  element,
  property,
  breakpoint,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  sourceFrame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop,
) {
  const frames = currentGroup()?.frames || [];
  const affectedFrames = frames.filter((frame) => (
    responsiveScopeAffectsFrame(element, property, breakpoint, frame.width, scopeValue, sourceFrame)
  ));
  const activeEntry = currentFrameEntry();
  const activeResolved = activeEntry
    ? effectivePropertyResolution(element, property, activeEntry.frame.width)
    : null;
  return {
    affectedFrames,
    activeFrame: activeEntry?.frame || null,
    activeResolved,
    activeAffected: Boolean(activeEntry && affectedFrames.some((frame) => frame.id === activeEntry.frame.id)),
  };
}

function propertyFrameEffectMessage(element, property, breakpoint, scopeValue, sourceFrame) {
  const effect = propertyFrameEffectSummary(element, property, breakpoint, scopeValue, sourceFrame);
  const affectedLabel = effect.affectedFrames.length
    ? `生效：${effect.affectedFrames.map((frame) => `${frame.label} ${frame.width}`).join("、")}`
    : "当前画布没有展示这个断点实际生效的视窗";
  if (effect.activeAffected || !effect.activeFrame || !effect.activeResolved) return ` · ${affectedLabel}`;
  return ` · ${affectedLabel}；当前 ${effect.activeFrame.label} 由 ${effect.activeResolved.breakpoint} 样式覆盖`;
}

function activeFrameBreakpointWarning(element, breakpoint) {
  const entry = currentFrameEntry();
  if (!entry || !element) return "";
  const breakpointOrder = new Map((canvas.server?.breakpoints || []).map((item, index) => [item.id, index]));
  const selectedOrder = breakpointOrder.get(breakpoint) ?? 0;
  const editableProperties = canvas.server?.project?.mode === "live"
    ? element.editableProperties || []
    : Object.keys(element.properties || {});
  const overrides = editableProperties.flatMap((property) => {
    const resolved = effectivePropertyResolution(element, property, entry.frame.width);
    if (!resolved || (breakpointOrder.get(resolved.breakpoint) ?? 0) <= selectedOrder) return [];
    return [{
      label: canvas.server?.styleDefinitions?.[property]?.label || property,
      breakpoint: resolved.breakpoint,
    }];
  });
  if (!overrides.length) return "";
  const labels = [...new Set(overrides.map((item) => item.label))].join("、");
  const overrideBreakpoints = [...new Set(overrides.map((item) => item.breakpoint))].join(" / ");
  return `当前 ${entry.frame.label} 的${labels}由 ${overrideBreakpoints} 样式覆盖，修改 ${breakpoint} 不会在这个 Frame 显示。`;
}

function createFrame(preset, x) {
  canvas.frameCounter += 1;
  return {
    id: `frame-${canvas.frameCounter}`,
    label: preset.label || `Custom ${preset.width}`,
    width: Number(preset.width),
    height: Number(preset.height),
    x,
    y: 72,
    refreshKey: Date.now(),
    browsingRoute: null,
    canGoBack: false,
    canGoForward: false,
  };
}

function createDefaultGroup(page, y = 120) {
  canvas.pageCounter += 1;
  let frameX = 0;
  const groupRefreshKey = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const frames = [
    FRAME_PRESETS.mobile,
    FRAME_PRESETS.tablet,
    FRAME_PRESETS.desktop1024,
    FRAME_PRESETS.desktop,
    FRAME_PRESETS.wide,
  ].map((preset) => {
    const frame = createFrame(preset, frameX);
    frame.refreshKey = groupRefreshKey;
    frame.browsingRoute = page.route;
    frameX += frame.width + 80;
    return frame;
  });
  return {
    id: `page-group-${canvas.pageCounter}`,
    pageId: page.id,
    title: page.title,
    route: page.route,
    x: 120,
    y,
    frames,
  };
}

function initializePageGroups() {
  const page = canvas.server.pages[0];
  canvas.expandedPageRoutes = new Set(["/"]);
  canvas.expandedPageRouteContext = "";
  canvas.pageGroups = [createDefaultGroup(page)];
  canvas.activePageGroupId = canvas.pageGroups[0].id;
  canvas.activeFrameId = canvas.pageGroups[0].frames.at(-1).id;
}

function previewUrl(group, frame) {
  if (canvas.server.project.mode === "live") {
    return stripVccControlParams(
      group.route,
      canvas.server.project.runtime.baseUrl,
    ).toString();
  }
  const params = new URLSearchParams({
    route: group.route,
    frameId: frame.id,
    width: String(frame.width),
    v: `${canvas.server.revision}-${frame.refreshKey}`,
  });
  return `/preview?${params}`;
}

function frameBreakpointBuffer(width) {
  return (canvas.server?.breakpoints || []).some((breakpoint) => (
    breakpoint.minWidth > 0 && breakpoint.minWidth === Number(width)
  )) ? 0.5 : 0;
}

function frameMarkup(group, frame) {
  return `
    <section class="responsive-frame" data-frame-id="${escapeHtml(frame.id)}" data-active="${frame.id === canvas.activeFrameId}" style="left:${frame.x}px;top:${frame.y}px;width:${frame.width}px;height:${frame.height}px;--frame-breakpoint-buffer:${frameBreakpointBuffer(frame.width)}px">
      <button class="frame-label" data-frame-activate="${escapeHtml(frame.id)}" type="button" aria-label="激活 ${escapeHtml(frame.label)} 视窗">
        <strong>${escapeHtml(frame.label)}</strong>
        <span>${frame.width} × ${frame.height}</span>
      </button>
      <button class="frame-close-button" data-frame-close="${escapeHtml(frame.id)}" type="button" aria-label="关闭 ${escapeHtml(frame.label)} 视窗" title="关闭视窗">×</button>
      <iframe class="frame-viewport" data-frame-iframe="${escapeHtml(frame.id)}" title="${escapeHtml(`${group.title} ${frame.label}`)}" src="${escapeHtml(previewUrl(group, frame))}"></iframe>
      <button class="frame-resizer-edge frame-resizer-right" data-frame-resizer="${escapeHtml(frame.id)}" data-resize-axis="width" type="button" aria-label="调整 ${escapeHtml(frame.label)} 宽度"></button>
      <button class="frame-resizer-edge frame-resizer-bottom" data-frame-resizer="${escapeHtml(frame.id)}" data-resize-axis="height" type="button" aria-label="调整 ${escapeHtml(frame.label)} 高度"></button>
      <button class="frame-resizer frame-resizer-corner" data-frame-resizer="${escapeHtml(frame.id)}" data-resize-axis="both" type="button" aria-label="同时调整 ${escapeHtml(frame.label)} 宽度和高度"></button>
    </section>
  `;
}

function pageGroupMarkup(group) {
  return `
    <section class="page-group" data-page-group-id="${escapeHtml(group.id)}" style="left:${group.x}px;top:${group.y}px">
      <header class="page-group-header">
        <strong>${escapeHtml(group.title)}</strong>
        <code>${escapeHtml(group.route)}</code>
        <button type="button" data-add-frame-for="${escapeHtml(group.id)}" title="添加渲染尺寸">＋</button>
      </header>
      ${group.frames.map((frame) => frameMarkup(group, frame)).join("")}
    </section>
  `;
}

function elementFromMarkup(markup) {
  const template = document.createElement("template");
  template.innerHTML = markup.trim();
  return template.content.firstElementChild;
}

function updateFrameElement(frameElement, group, frame) {
  frameElement.dataset.active = String(frame.id === canvas.activeFrameId);
  frameElement.style.left = `${frame.x}px`;
  frameElement.style.top = `${frame.y}px`;
  frameElement.style.width = `${frame.width}px`;
  frameElement.style.height = `${frame.height}px`;
  frameElement.style.setProperty("--frame-breakpoint-buffer", `${frameBreakpointBuffer(frame.width)}px`);
  delete frameElement.dataset.closing;
  frameElement.querySelector(".frame-label strong").textContent = frame.label;
  frameElement.querySelector(".frame-label span").textContent = `${frame.width} × ${frame.height}`;
  const activateButton = frameElement.querySelector("[data-frame-activate]");
  activateButton.dataset.frameActivate = frame.id;
  activateButton.setAttribute("aria-label", `激活 ${frame.label} 视窗`);
  const closeButton = frameElement.querySelector("[data-frame-close]");
  closeButton.disabled = false;
  closeButton.dataset.frameClose = frame.id;
  closeButton.setAttribute("aria-label", `关闭 ${frame.label} 视窗`);
  const iframe = frameElement.querySelector("[data-frame-iframe]");
  iframe.dataset.frameIframe = frame.id;
  iframe.title = `${group.title} ${frame.label}`;
  for (const handle of frameElement.querySelectorAll("[data-frame-resizer]")) {
    handle.dataset.frameResizer = frame.id;
    const axis = handle.dataset.resizeAxis;
    const action = axis === "width" ? `调整 ${frame.label} 宽度`
      : axis === "height" ? `调整 ${frame.label} 高度`
        : `同时调整 ${frame.label} 宽度和高度`;
    handle.setAttribute("aria-label", action);
  }
}

function bindFrameElement(frameElement) {
  if (frameElement.dataset.bound === "true") return;
  frameElement.dataset.bound = "true";
  frameElement.dataset.instanceId = `frame-dom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const iframe = frameElement.querySelector("[data-frame-iframe]");
  iframe.dataset.loadCount ||= "0";
  iframe.addEventListener("load", () => {
    iframe.dataset.loadCount = String(Number(iframe.dataset.loadCount || 0) + 1);
  });
  frameElement.addEventListener("pointerdown", () => {
    if (canvas.interactionCount > 0 && !canvas.panning) resetInteractionState();
    activateFrame(frameElement.dataset.frameId);
  });
  const activateButton = frameElement.querySelector("[data-frame-activate]");
  activateButton.addEventListener("pointerdown", (event) => event.stopPropagation());
  activateButton.addEventListener("click", (event) => {
    event.stopPropagation();
    activateFrame(activateButton.dataset.frameActivate);
  });
  for (const handle of frameElement.querySelectorAll("[data-frame-resizer]")) {
    handle.addEventListener("pointerdown", beginFrameResize);
  }
  const closeButton = frameElement.querySelector("[data-frame-close]");
  closeButton.addEventListener("pointerdown", (event) => event.stopPropagation());
  closeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    closeFrame(closeButton.dataset.frameClose);
  });
}

function bindPageGroupElement(groupElement) {
  for (const frameElement of groupElement.querySelectorAll("[data-frame-id]")) {
    bindFrameElement(frameElement);
  }
  const button = groupElement.querySelector("[data-add-frame-for]");
  if (!button || button.dataset.bound === "true") return;
  button.dataset.bound = "true";
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    canvas.activePageGroupId = button.dataset.addFrameFor;
    togglePopover(elements.addFramePopover, true);
  });
}

function renderCanvas() {
  elements.canvasWorld.innerHTML = canvas.pageGroups.map(pageGroupMarkup).join("");
  for (const groupElement of elements.canvasWorld.querySelectorAll("[data-page-group-id]")) {
    bindPageGroupElement(groupElement);
  }
  applyTransform();
  syncFrameSelection();
}

function reconcileCanvasLayout() {
  const desiredGroupIds = new Set(canvas.pageGroups.map((group) => group.id));
  for (const group of canvas.pageGroups) {
    let groupElement = elements.canvasWorld.querySelector(`[data-page-group-id="${CSS.escape(group.id)}"]`);
    if (!groupElement) {
      groupElement = elementFromMarkup(pageGroupMarkup(group));
      elements.canvasWorld.append(groupElement);
      bindPageGroupElement(groupElement);
      continue;
    }
    groupElement.style.left = `${group.x}px`;
    groupElement.style.top = `${group.y}px`;
    const header = groupElement.querySelector(".page-group-header");
    header.querySelector("strong").textContent = group.title;
    header.querySelector("code").textContent = group.route;
    header.querySelector("[data-add-frame-for]").dataset.addFrameFor = group.id;

    const desiredFrameIds = new Set(group.frames.map((frame) => frame.id));
    for (const frame of group.frames) {
      let frameElement = groupElement.querySelector(`[data-frame-id="${CSS.escape(frame.id)}"]`);
      if (!frameElement) {
        frameElement = elementFromMarkup(frameMarkup(group, frame));
        groupElement.append(frameElement);
        bindFrameElement(frameElement);
      }
      updateFrameElement(frameElement, group, frame);
    }
    for (const frameElement of groupElement.querySelectorAll("[data-frame-id]")) {
      if (!desiredFrameIds.has(frameElement.dataset.frameId)) frameElement.remove();
    }
  }
  for (const groupElement of elements.canvasWorld.querySelectorAll("[data-page-group-id]")) {
    if (!desiredGroupIds.has(groupElement.dataset.pageGroupId)) groupElement.remove();
  }
  applyTransform();
  syncFrameSelection();
}

function applyTransform() {
  elements.canvasWorld.style.transform = `translate3d(${canvas.transform.x}px, ${canvas.transform.y}px, 0) scale(${canvas.transform.scale})`;
  elements.zoomLabel.textContent = `${Math.round(canvas.transform.scale * 100)}%`;
}

function setScale(nextScale, anchorX = innerWidth / 2, anchorY = innerHeight / 2) {
  const clamped = Math.min(1.5, Math.max(0.12, nextScale));
  const worldX = (anchorX - canvas.transform.x) / canvas.transform.scale;
  const worldY = (anchorY - canvas.transform.y) / canvas.transform.scale;
  canvas.transform.x = anchorX - worldX * clamped;
  canvas.transform.y = anchorY - worldY * clamped;
  canvas.transform.scale = clamped;
  scheduleTransform();
}

function zoomFromWheel(deltaY, anchorX, anchorY, deltaMode = 0) {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? innerHeight : 1;
  const multiplier = Math.exp(-deltaY * unit * 0.0012);
  setScale(canvas.transform.scale * multiplier, anchorX, anchorY);
}

function resizePixel(value, minimum, maximum) {
  const clamped = Math.max(minimum, Math.min(maximum, value));
  return Math.round(clamped / FRAME_RESIZE_STEP) * FRAME_RESIZE_STEP;
}

function fitCanvas() {
  if (canvas.pageGroups.length === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const group of canvas.pageGroups) {
    for (const frame of group.frames) {
      minX = Math.min(minX, group.x + frame.x);
      minY = Math.min(minY, group.y + frame.y - 60);
      maxX = Math.max(maxX, group.x + frame.x + frame.width);
      maxY = Math.max(maxY, group.y + frame.y + frame.height);
    }
  }
  const availableWidth = Math.max(520, innerWidth - 110);
  const availableHeight = Math.max(360, innerHeight - 130);
  const scale = Math.min(0.72, availableWidth / (maxX - minX), availableHeight / (maxY - minY));
  canvas.transform.scale = Math.max(0.12, scale);
  canvas.transform.x = 44 - minX * canvas.transform.scale;
  canvas.transform.y = 66 - minY * canvas.transform.scale;
  applyTransform();
}

function beginFrameResize(event) {
  event.stopPropagation();
  event.preventDefault();
  const frameId = event.currentTarget.dataset.frameResizer;
  const resizeAxis = event.currentTarget.dataset.resizeAxis || "both";
  const entry = allFrames().find(({ frame }) => frame.id === frameId);
  if (!entry) return;
  activateFrame(frameId);
  const before = layoutSnapshot();
  const start = {
    x: event.clientX,
    y: event.clientY,
    width: entry.frame.width,
    height: entry.frame.height,
  };
  const frameElement = elements.canvasWorld.querySelector(`[data-frame-id="${CSS.escape(frameId)}"]`);
  let pendingSize = null;
  let resizeFrame = null;
  setInteracting(true);
  const flushSize = () => {
    resizeFrame = null;
    if (!pendingSize) return;
    const { width, height } = pendingSize;
    entry.frame.width = width;
    entry.frame.height = height;
    frameElement.style.width = `${width}px`;
    frameElement.style.height = `${height}px`;
    frameElement.style.setProperty("--frame-breakpoint-buffer", `${frameBreakpointBuffer(width)}px`);
    frameElement.querySelector(".frame-label span").textContent = `${width} × ${height}`;
  };
  const move = (moveEvent) => {
    const width = resizeAxis === "height"
      ? start.width
      : resizePixel(start.width + (moveEvent.clientX - start.x) / canvas.transform.scale, 280, 1920);
    const height = resizeAxis === "width"
      ? start.height
      : resizePixel(start.height + (moveEvent.clientY - start.y) / canvas.transform.scale, 320, 1600);
    pendingSize = { width, height };
    if (resizeFrame == null) resizeFrame = requestAnimationFrame(flushSize);
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", up);
    if (resizeFrame != null) cancelAnimationFrame(resizeFrame);
    flushSize();
    setInteracting(false);
    entry.frame.label = labelForWidth(entry.frame.width);
    frameElement.querySelector(".frame-label strong").textContent = entry.frame.label;
    frameElement.querySelector("[data-frame-activate]")?.setAttribute("aria-label", `激活 ${entry.frame.label} 视窗`);
    frameElement.querySelector("[data-frame-close]")?.setAttribute("aria-label", `关闭 ${entry.frame.label} 视窗`);
    const dimensionLabel = resizeAxis === "width" ? "宽度" : resizeAxis === "height" ? "高度" : "尺寸";
    recordLayoutOperation(before, `调整 ${entry.frame.label} 视窗${dimensionLabel}`);
    renderInspector();
    toast(`视窗已调整为 ${entry.frame.width} × ${entry.frame.height}`);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up, { once: true });
  addEventListener("pointercancel", up, { once: true });
}

function labelForWidth(width) {
  if (width < 640) return "Mobile";
  if (width < 1024) return "Tablet";
  if (width < 1280) return "Desktop compact";
  return "Desktop";
}

function restoreSelectionToFrame(frameId) {
  const selection = cloneSelectionForCommit(canvas.selection);
  if (!selection || selection.frameId === frameId) return Boolean(selection);
  const node = frameTreeNode(selection.elementId, frameId);
  if (!node) return false;
  const candidates = node.instances || [];
  const selectedInstance = candidates.find((instance) => (
    runtimePathIdentityMatches(instance.runtimePath, selection.runtimePath)
  )) || (
    normalizedRuntimePath(selection.runtimePath).every((entry) => entry.instanceCount <= 1)
    && candidates.length === 1
      ? candidates[0]
      : null
  );
  if (!selectedInstance) return false;
  const element = sourceElement(selection.elementId);
  const target = selectionTargetForElement(element, selection.targetKind, selection.targetId);
  if (!target) return false;
  const runtimeTextRange = selection.targetKind === "text"
    ? runtimeRangeForTextTarget(target, selectedInstance.runtimeTextRanges)
    : null;
  const runtimePath = normalizedRuntimePath(selectedInstance.runtimePath);
  const resolvedPath = runtimePath.length
    ? runtimePath.map((entry) => entry.elementId)
    : node.path;
  const elementDepth = Math.max(0, resolvedPath.lastIndexOf(selection.elementId));
  canvas.selection = {
    ...selection,
    frameId,
    path: resolvedPath,
    targetPath: selection.targetKind === "text"
      ? [...resolvedPath, target.targetId]
      : resolvedPath,
    depth: selection.targetKind === "text" ? elementDepth + 1 : elementDepth,
    elementDepth,
    instanceIndex: selectedInstance.index,
    instanceCount: node.instanceCount || 0,
    runtimeId: selectedInstance.runtimeId || null,
    runtimeValue: runtimeTextRange?.text ?? selectedInstance.text ?? "",
    runtimeTextRange,
    runtimeTextRanges: normalizeRuntimeTextRanges(selectedInstance.runtimeTextRanges),
    runtimeProperties: selectedInstance.runtimeProperties || {},
    runtimePropertiesRevision: canvas.frameTreeRevisions.get(frameId) ?? null,
    runtimeReadOnlySources: null,
    runtimePath,
  };
  return true;
}

function activateFrame(frameId) {
  const frameChanged = canvas.activeFrameId !== frameId;
  canvas.activeFrameId = frameId;
  if (frameChanged) restoreSelectionToFrame(frameId);
  const entry = currentFrameEntry();
  if (entry) canvas.activePageGroupId = entry.group.id;
  if (entry) renderRouteNavigation();
  for (const frameElement of elements.canvasWorld.querySelectorAll("[data-frame-id]")) {
    frameElement.dataset.active = String(frameElement.dataset.frameId === frameId);
  }
  renderInspector({ resetBreakpoint: frameChanged && Boolean(canvas.selection) });
  renderLayerNavigator();
  syncFrameSelection();
}

function refreshFrames(
  frameIds = currentGroup()?.frames.map((frame) => frame.id) || [],
  { refreshKey = `${Date.now()}-${Math.random().toString(36).slice(2)}` } = {},
) {
  for (const frameId of frameIds) {
    const entry = allFrames().find(({ frame }) => frame.id === frameId);
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
    if (!entry || !iframe) continue;
    canvas.frameTrees.delete(frameId);
    canvas.frameTreeRevisions.delete(frameId);
    entry.frame.refreshKey = refreshKey;
    iframe.src = previewUrl(entry.group, entry.frame);
  }
  renderLayerNavigator();
}

function closeFrame(frameId) {
  const entry = allFrames().find(({ frame }) => frame.id === frameId);
  const frameElement = elements.canvasWorld.querySelector(`[data-frame-id="${CSS.escape(frameId)}"]`);
  if (!entry || !frameElement || frameElement.dataset.closing === "true") return;
  if (entry.group.frames.length <= 1) {
    toast("每个页面至少保留一个视窗");
    return;
  }

  const before = layoutSnapshot();
  const frameIndex = entry.group.frames.findIndex((frame) => frame.id === frameId);
  const fallbackFrame = entry.group.frames[frameIndex + 1] || entry.group.frames[frameIndex - 1];
  const closedActiveFrame = canvas.activeFrameId === frameId;
  entry.group.frames.splice(frameIndex, 1);
  canvas.frameTrees.delete(frameId);
  canvas.frameTreeRevisions.delete(frameId);

  if (canvas.selection?.frameId === frameId) {
    closeColorPicker();
    canvas.selection = null;
  }
  if (closedActiveFrame && fallbackFrame) {
    canvas.activePageGroupId = entry.group.id;
    canvas.activeFrameId = fallbackFrame.id;
    renderRouteNavigation();
  }

  recordLayoutOperation(before, `关闭 ${entry.frame.label} 视窗`);
  frameElement.dataset.closing = "true";
  frameElement.querySelector("[data-frame-close]")?.setAttribute("disabled", "");
  for (const candidate of elements.canvasWorld.querySelectorAll("[data-frame-id]")) {
    candidate.dataset.active = String(candidate.dataset.frameId === canvas.activeFrameId);
  }

  let finalized = false;
  const finishClose = () => {
    if (finalized) return;
    finalized = true;
    if (allFrames().some(({ frame }) => frame.id === frameId)) {
      delete frameElement.dataset.closing;
      frameElement.querySelector("[data-frame-close]")?.removeAttribute("disabled");
      return;
    }
    frameElement.remove();
    renderInspector();
    syncFrameSelection();
  };
  frameElement.addEventListener("animationend", finishClose, { once: true });
  setTimeout(finishClose, 260);
  toast(`已关闭 ${entry.frame.label} 视窗`);
}

function syncFrameSelection() {
  const selectionTarget = selectionTargetPayload(canvas.selection);
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:set-interaction-mode",
      frameId: frame.id,
      mode: canvas.interactionMode,
    }, "*");
    iframe?.contentWindow?.postMessage({
      type: "vcc:set-selection",
      frameId: frame.id,
      elementId: canvas.selection?.frameId === frame.id ? canvas.selection.elementId : null,
      depth: canvas.selection?.frameId === frame.id ? canvas.selection.elementDepth : 0,
      instanceIndex: canvas.selection?.frameId === frame.id ? canvas.selection.instanceIndex : null,
      runtimeId: canvas.selection?.frameId === frame.id ? canvas.selection.runtimeId : null,
      selectionTarget: canvas.selection?.frameId === frame.id ? selectionTarget : null,
    }, "*");
    iframe?.contentWindow?.postMessage({
      type: "vcc:set-initial-runtime-revision",
      frameId: frame.id,
      revision: canvas.server?.revision ?? null,
    }, "*");
  }
}

async function beginVisualFreezeInFrames() {
  if (canvas.server?.project?.mode !== "live") return null;
  const releaseMutex = await canvas.visualFreezeMutex.acquire();
  const frameIds = allFrames().map(({ frame }) => frame.id);
  if (!frameIds.length) {
    releaseMutex();
    return null;
  }
  const freezeId = `visual-freeze-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let resolveLifecycle;
  const done = new Promise((resolve) => {
    resolveLifecycle = resolve;
  });
  const lifecycle = {
    id: freezeId,
    pending: new Set(frameIds),
    done,
    resolve: resolveLifecycle,
    releaseMutex,
    timeout: null,
  };
  lifecycle.timeout = setTimeout(() => {
    if (canvas.visualFreezeLifecycle !== lifecycle) return;
    canvas.visualFreezeLifecycle = null;
    lifecycle.releaseMutex();
    lifecycle.resolve();
  }, 10_500);
  canvas.visualFreezeLifecycle = lifecycle;
  const ready = new Promise((resolve) => {
    const timer = setTimeout(resolve, 400);
    canvas.visualFreezeWaiters.set(freezeId, {
      pending: new Set(frameIds),
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
    });
  });
  for (const frameId of frameIds) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:begin-visual-freeze",
      frameId,
      freezeId,
    }, "*");
  }
  await ready;
  canvas.visualFreezeWaiters.delete(freezeId);
  return freezeId;
}

function endVisualFreezeInFrames(freezeId, {
  immediate = false,
  requireMutation = true,
} = {}) {
  if (!freezeId) return;
  const waiter = canvas.visualFreezeWaiters.get(freezeId);
  if (waiter) {
    canvas.visualFreezeWaiters.delete(freezeId);
    waiter.resolve();
  }
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:end-visual-freeze",
      frameId: frame.id,
      freezeId,
      immediate,
      requireMutation,
    }, "*");
  }
}

function activeFrameTree() {
  return canvas.frameTrees.get(canvas.activeFrameId) || [];
}

function frameTreeNode(elementId, frameId = canvas.activeFrameId) {
  return (canvas.frameTrees.get(frameId) || []).find((node) => node.id === elementId) || null;
}

function sourceElement(elementId) {
  return canvas.server?.model?.elements?.find((element) => element.id === elementId) || null;
}

function selectionTextTargets(element) {
  if (Array.isArray(element?.selectionTargets?.texts)) return element.selectionTargets.texts;
  return element?.selectionTargets?.text ? [element.selectionTargets.text] : [];
}

function normalizedTextIdentity(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function textTargetForRuntimeRange(element, runtimeTextRange) {
  const targets = selectionTextTargets(element);
  const range = normalizeRuntimeTextRange(runtimeTextRange);
  if (!range) return targets.length === 1 ? targets[0] : null;
  const matched = targets.find((target) => (
    target.directTextIndex === range.directTextIndex
  )) || null;
  if (
    matched?.text
    && normalizedTextIdentity(matched.text) !== normalizedTextIdentity(range.text)
  ) return null;
  return matched;
}

function runtimeRangeForTextTarget(target, runtimeTextRanges) {
  if (!target) return null;
  const ranges = normalizeRuntimeTextRanges(runtimeTextRanges);
  const matched = ranges.find((range) => (
    range.directTextIndex === target.directTextIndex
  )) || null;
  if (
    matched
    && target.text
    && normalizedTextIdentity(matched.text) !== normalizedTextIdentity(target.text)
  ) return null;
  return matched ? { ...matched, targetId: target.targetId } : null;
}

function selectionTargetForElement(element, targetKind = "element", targetId = null) {
  if (!element) return null;
  if (targetKind === "text" && hasTextSelectionTarget(element)) {
    const textTargets = selectionTextTargets(element);
    if (targetId) return textTargets.find((target) => target.targetId === targetId) || null;
    return textTargets.length === 1 ? textTargets[0] : null;
  }
  return element.selectionTargets?.element || {
    targetId: element.id,
    kind: "element",
    family: element.elementFamily || "container",
    parentTargetId: element.parentId || null,
    ownerElementId: element.id,
    presentationOwnerElementId: element.id,
  };
}

function selectionTargetPayload(selection = canvas.selection) {
  const element = elementForSelection(selection);
  const target = selectionTargetForElement(
    element,
    selection?.targetKind || "element",
    selection?.targetId || null,
  );
  if (!element || !target) return null;
  return {
    version: 1,
    targetId: target.targetId,
    targetKind: target.kind,
    elementFamily: target.family,
    ownerElementId: target.ownerElementId,
    presentationOwnerElementId: target.presentationOwnerElementId,
    sourceRange: target.sourceRange || null,
    directTextIndex: Number.isInteger(target.directTextIndex) ? target.directTextIndex : null,
    sourceText: target.kind === "text" ? target.text ?? null : null,
    runtimeTextRange: selection?.targetKind === "text"
      ? normalizeRuntimeTextRange(selection.runtimeTextRange)
      : null,
  };
}

function cloneSelectionForCommit(selection) {
  if (!selection) return null;
  return {
    ...selection,
    runtimeTextRange: normalizeRuntimeTextRange(selection.runtimeTextRange),
    runtimeTextRanges: normalizeRuntimeTextRanges(selection.runtimeTextRanges),
    runtimeProperties: { ...(selection.runtimeProperties || {}) },
    runtimePath: normalizedRuntimePath(selection.runtimePath),
  };
}

function cloneSelectionTargetForCommit(target) {
  if (!target) return null;
  return {
    ...target,
    sourceRange: target.sourceRange ? { ...target.sourceRange } : null,
    runtimeTextRange: normalizeRuntimeTextRange(target.runtimeTextRange),
  };
}

function sameSelectionExecutionIdentity(left, right) {
  const a = selectionIdentity(left);
  const b = selectionIdentity(right);
  const leftRange = normalizeRuntimeTextRange(left?.runtimeTextRange);
  const rightRange = normalizeRuntimeTextRange(right?.runtimeTextRange);
  return Boolean(a && b
    && a.frameId === b.frameId
    && a.targetKind === b.targetKind
    && a.elementId === b.elementId
    && a.runtimeId === b.runtimeId
    && a.instanceIndex === b.instanceIndex
    && a.instanceCount === b.instanceCount
    && a.runtimePathKey === b.runtimePathKey
    && (left?.ownerElementId || left?.elementId) === (right?.ownerElementId || right?.elementId)
    && (left?.presentationOwnerElementId || left?.elementId) === (
      right?.presentationOwnerElementId || right?.elementId
    )
    && (leftRange?.runtimeTextId || null) === (rightRange?.runtimeTextId || null)
    && (leftRange?.directTextIndex ?? null) === (rightRange?.directTextIndex ?? null)
    && (leftRange?.textNodeIndex ?? null) === (rightRange?.textNodeIndex ?? null)
    && (leftRange?.startOffset ?? null) === (rightRange?.startOffset ?? null)
    && (leftRange?.endOffset ?? null) === (rightRange?.endOffset ?? null)
    && normalizedTextIdentity(leftRange?.text) === normalizedTextIdentity(rightRange?.text));
}

function selectionForServerModel(selectionSnapshot, nextServer) {
  if (
    !selectionSnapshot
    || !sameSelectionIdentity(selectionSnapshot)
    || !sameSelectionExecutionIdentity(selectionSnapshot, canvas.selection)
  ) return { selectionStillCurrent: false, selection: null };
  const nextElement = nextServer?.model?.elements?.find((candidate) => (
    candidate.id === selectionSnapshot.elementId
  )) || null;
  if (!nextElement) return { selectionStillCurrent: true, selection: null };
  if (selectionSnapshot.targetKind !== "text") {
    const target = selectionTargetForElement(
      nextElement,
      selectionSnapshot.targetKind || "element",
      selectionSnapshot.targetId || null,
    );
    return {
      selectionStillCurrent: true,
      selection: target?.targetId === selectionSnapshot.targetId ? canvas.selection : null,
    };
  }
  const rebasedSelection = rebaseTextSelectionTarget(canvas.selection, nextElement);
  return {
    selectionStillCurrent: true,
    selection: rebasedSelection
      && sameSelectionExecutionIdentity(selectionSnapshot, rebasedSelection)
      ? rebasedSelection
      : null,
  };
}

function replaceCanvasServerState(nextServer, {
  selectionSnapshot = null,
  preserveSelection = false,
} = {}) {
  const resolution = preserveSelection
    ? selectionForServerModel(selectionSnapshot, nextServer)
    : { selectionStillCurrent: false, selection: null };
  const currentSelection = projectSelectionIdentity(canvas.server);
  const nextSelection = projectSelectionIdentity(nextServer);
  const projectChanged = currentSelection.selectedPath !== nextSelection.selectedPath
    || currentSelection.selectionKind !== nextSelection.selectionKind
    || activeAdapterId(canvas.server) !== activeAdapterId(nextServer);
  canvas.server = nextServer;
  if (projectChanged) canvas.runtimeReloadRevision = null;
  const previousTargetId = canvas.selection?.targetId || null;
  if (resolution.selection) canvas.selection = resolution.selection;
  const selectionRebased = Boolean(
    resolution.selection
    && resolution.selection.targetId !== previousTargetId
  );
  if (selectionRebased && nextServer?.project?.mode !== "fixture") {
    syncFrameSelection();
  }
  return {
    selectionStillCurrent: resolution.selectionStillCurrent,
    selectionValid: Boolean(resolution.selection),
    selectionRebased,
  };
}

function createPropertyCommitContext(
  element,
  selection = canvas.selection,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
) {
  if (!element || !selection || selection.elementId !== element.id) return null;
  const frozenSelection = cloneSelectionForCommit(selection);
  const selectionTarget = cloneSelectionTargetForCommit(
    selectionTargetPayload(frozenSelection),
  );
  if (!selectionTarget) return null;
  if (selectionTarget.targetKind === "text" && !selectionTarget.runtimeTextRange) return null;
  const frame = allFrames().find(({ frame: candidate }) => (
    candidate.id === frozenSelection.frameId
  ))?.frame || currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
  return {
    version: 1,
    elementId: element.id,
    selection: frozenSelection,
    selectionIdentity: selectionIdentity(frozenSelection),
    selectionTarget,
    expectedHash: element.sourceHash || canvas.server?.sourceHash || null,
    mappingRevision: element.mappingRevision ?? null,
    locatorFingerprint: element.locatorFingerprint || null,
    runtimeValue: frozenSelection.runtimeValue || null,
    runtimeInstancePath: normalizedRuntimePath(frozenSelection.runtimePath),
    frame: { ...frame },
    scopeValue,
    previewSessionId: `preview-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
}

function selectionLayerNodes() {
  const nodes = activeFrameTree();
  return nodes.flatMap((node) => {
    const element = sourceElement(node.id);
    const elementTarget = selectionTargetForElement(element, "element");
    const elementNode = {
      ...node,
      targetKind: "element",
      targetId: elementTarget?.targetId || node.id,
      ownerElementId: node.id,
    };
    const textTargets = selectionTextTargets(element);
    if (!textTargets.length) return [elementNode];
    return [
      elementNode,
      ...textTargets.map((textTarget) => ({
        id: textTarget.targetId,
        targetId: textTarget.targetId,
        targetKind: "text",
        ownerElementId: node.id,
        parentId: node.id,
        path: node.path,
        depth: Number(node.depth || 0) + 1,
        tag: "#text",
        text: textTarget.text || "",
        directTextIndex: textTarget.directTextIndex,
        sourceOrder: textTarget.sourceRange?.start ?? Number.MAX_SAFE_INTEGER,
        visible: node.visible,
        instanceCount: node.instanceCount,
        instances: node.instances || [],
      })),
    ];
  });
}

function selectionLayerNode(targetId) {
  return selectionLayerNodes().find((node) => node.targetId === targetId || node.id === targetId) || null;
}

function designLayerNodes(sourceLayerNodes = selectionLayerNodes()) {
  return projectDesignLayers({
    sourceLayerNodes,
    sourceElements: canvas.server?.model?.elements || [],
  });
}

function preferredLayerInstance(ownerNode) {
  const instances = ownerNode?.instances || [];
  if (!instances.length) return null;
  const selected = canvas.selection;
  if (selected?.elementId === ownerNode.id) {
    const exactRuntime = instances.find((instance) => (
      selected.runtimeId && instance.runtimeId === selected.runtimeId
    ));
    if (exactRuntime) return exactRuntime;
    const selectedPathKey = JSON.stringify(normalizedRuntimePath(selected.runtimePath));
    const exactPath = instances.find((instance) => (
      selectedPathKey !== "[]"
      && JSON.stringify(normalizedRuntimePath(instance.runtimePath)) === selectedPathKey
    ));
    if (exactPath) return exactPath;
    const exactIndex = instances.find((instance) => (
      Number.isInteger(selected.instanceIndex) && instance.index === selected.instanceIndex
    ));
    if (exactIndex) return exactIndex;
  }
  return instances.find((instance) => instance.visible !== false) || instances[0] || null;
}

function selectLayerNode(node, { focus = false } = {}) {
  if (!node) return;
  const ownerId = node.ownerElementId || node.id;
  const ownerNode = frameTreeNode(ownerId);
  if (!ownerNode) return;
  const instance = preferredLayerInstance(ownerNode);
  const source = sourceElement(ownerId);
  const target = node.targetKind === "text"
    ? selectionTargetForElement(source, "text", node.targetId)
    : null;
  const runtimeTextRange = runtimeRangeForTextTarget(target, instance?.runtimeTextRanges);
  selectFromPath(canvas.activeFrameId, ownerNode.path, ownerNode.path.length - 1, {
    focus,
    targetKind: node.targetKind || "element",
    targetId: node.targetId || ownerId,
    instanceIndex: instance?.index ?? null,
    instanceCount: ownerNode.instanceCount || 0,
    runtimeId: instance?.runtimeId || null,
    runtimeValue: runtimeTextRange?.text ?? instance?.text ?? ownerNode.text,
    runtimeTextRange,
    runtimePath: instance?.runtimePath || [],
  });
}

function seedExpandedLayers(nodes) {
  for (const node of nodes) {
    if (Number(node.depth || 0) < 2) {
      canvas.expandedLayers.add(node.id);
      canvas.expandedLayers.add(`design:${node.id}`);
    }
  }
  for (const id of canvas.selection?.path?.slice(0, -1) || []) {
    canvas.expandedLayers.add(id);
    canvas.expandedLayers.add(`design:${id}`);
  }
}

function compactLayerText(value, limit = 44) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function layerNodeLabel(node, view = "source") {
  const element = sourceElement(node.ownerElementId || node.id);
  const selectedRuntimeText = canvas.selection?.targetId === (node.targetId || node.id)
    ? compactLayerText(canvas.selection.runtimeValue)
    : "";
  const runtimeText = selectedRuntimeText || compactLayerText(node.text);
  if (view === "design" && node.designLabel) {
    return node.designKind === "text" && runtimeText ? runtimeText : node.designLabel;
  }
  if (node.targetKind === "text") return runtimeText || "文字";
  if (element?.tag) return `<${element.tag}>`;
  if (runtimeText) return runtimeText;
  if (element?.componentName && element.componentName !== "<module>") return element.componentName;
  return element?.tag || node.tag || node.id;
}

function layerNodeMeta(node, view = "source") {
  if (view === "design" && node.designMeta) return node.designMeta;
  if (node.targetKind === "text") return "文字";
  const tag = node.tag ? `<${node.tag}>` : "元素";
  return tag;
}

function layerStatusInfo(node) {
  const element = sourceElement(node.ownerElementId || node.id);
  if (node.targetKind === "text") {
    return element?.editableProperties?.includes("textContent")
      ? { key: "editable", label: "可编辑" }
      : { key: "readonly", label: "只读" };
  }
  if (element?.locatorStatus === "ambiguous") return { key: "ambiguous", label: "歧义" };
  if (element?.boundaryDecision) {
    return {
      key: element.boundaryDecision.result.toLowerCase(),
      label: BOUNDARY_RESULT_LABELS[element.boundaryDecision.result] || "只读",
    };
  }
  const editable = canvas.server?.project?.mode === "fixture"
    ? Boolean(element && Object.keys(element.properties || {}).length)
    : Boolean(element?.editable || element?.editableProperties?.length);
  if (editable) return { key: "editable", label: "可编辑" };
  return { key: "readonly", label: element ? "只读" : "运行时" };
}

function focusSelectionInFrame(frameId, elementId, instanceIndex = null, runtimeId = null) {
  const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
  iframe?.contentWindow?.postMessage({
    type: "vcc:focus-selection",
    frameId,
    elementId,
    instanceIndex,
    runtimeId,
  }, "*");
}

function renderLayerNode(node, childrenByParent, view, stack = new Set()) {
  if (stack.has(node.id)) return "";
  const children = childrenByParent.get(node.id) || [];
  const expanded = children.length > 0 && canvas.expandedLayers.has(node.id);
  const selected = canvas.selection?.frameId === canvas.activeFrameId
    && canvas.selection.targetId === (node.targetId || node.id);
  const instanceLabel = Number(node.instanceCount || 1) > 1 ? ` · ${node.instanceCount} 实例` : "";
  const nextStack = new Set(stack).add(node.id);
  const label = layerNodeLabel(node, view);
  return `
    <div class="layer-node" role="treeitem" aria-level="${Number(node.depth || 0) + 1}"${children.length ? ` aria-expanded="${expanded}"` : ""} data-layer-id="${escapeHtml(node.id)}">
      <div class="layer-node-row" style="--layer-depth:${Number(node.depth || 0)}" data-selected="${selected}"${node.designKind ? ` data-design-kind="${escapeHtml(node.designKind)}"` : ""}>
        <button class="layer-toggle" data-layer-toggle="${escapeHtml(node.id)}" type="button" aria-label="${expanded ? "折叠" : "展开"}${escapeHtml(label)}" ${children.length ? "" : "disabled"}>${children.length ? (expanded ? "⌄" : "›") : "·"}</button>
        <button class="layer-select" data-layer-select="${escapeHtml(node.id)}" type="button" title="定位并选择 ${escapeHtml(label)}">
          <strong>${escapeHtml(label)}</strong>
          <span>${escapeHtml(layerNodeMeta(node, view))}${escapeHtml(instanceLabel)}</span>
        </button>
        ${node.visible === false ? '<span class="layer-status" data-hidden="true">隐藏</span>' : ""}
      </div>
      ${expanded ? `<div role="group">${children.map((child) => renderLayerNode(child, childrenByParent, view, nextStack)).join("")}</div>` : ""}
    </div>
  `;
}

function renderLayerTree({ treeElement, frameLabelElement, nodes, view }) {
  if (!treeElement || !frameLabelElement) return;
  const entry = currentFrameEntry();
  const frame = entry?.frame;
  frameLabelElement.textContent = frame ? `${frame.label} · ${frame.width}` : "没有活动视窗";
  if (!nodes.length) {
    treeElement.innerHTML = `<div class="layer-empty-state">${canvas.server?.project?.mapping?.status === "ready" || canvas.server?.project?.mode === "fixture" ? "等待当前视窗上报页面层级…" : "当前项目没有可用的源码映射层级。"}</div>`;
    return;
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  const childrenByParent = new Map();
  const roots = [];
  for (const node of nodes) {
    if (!node.parentId || !nodeIds.has(node.parentId) || node.parentId === node.id) {
      roots.push(node);
      continue;
    }
    const children = childrenByParent.get(node.parentId) || [];
    children.push(node);
    childrenByParent.set(node.parentId, children);
  }
  treeElement.innerHTML = roots.map((node) => renderLayerNode(node, childrenByParent, view)).join("")
    || '<div class="layer-empty-state">当前视窗没有可展示的映射节点。</div>';
  for (const button of treeElement.querySelectorAll("[data-layer-toggle]")) {
    button.addEventListener("click", () => {
      const id = button.dataset.layerToggle;
      if (canvas.expandedLayers.has(id)) canvas.expandedLayers.delete(id);
      else canvas.expandedLayers.add(id);
      renderLayerNavigator();
    });
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  for (const button of treeElement.querySelectorAll("[data-layer-select]")) {
    button.addEventListener("click", () => {
      selectLayerNode(nodeById.get(button.dataset.layerSelect), { focus: true });
    });
  }
  requestAnimationFrame(() => {
    treeElement.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });
}

function renderLayerNavigator() {
  const sourceNodes = selectionLayerNodes();
  renderLayerTree({
    treeElement: elements.layerTree,
    frameLabelElement: elements.layerFrameLabel,
    nodes: sourceNodes,
    view: "source",
  });
  renderLayerTree({
    treeElement: elements.designLayerTree,
    frameLabelElement: elements.designLayerFrameLabel,
    nodes: designLayerNodes(sourceNodes),
    view: "design",
  });
}

function renderLocalHierarchy() {
  if (!elements.localHierarchySection) return;
  if (!canvas.selection) {
    elements.localHierarchySection.hidden = true;
    elements.localHierarchy.innerHTML = "";
    return;
  }
  const nodes = activeFrameTree();
  const currentElement = nodes.find((node) => node.id === canvas.selection.elementId);
  if (!currentElement) {
    elements.localHierarchySection.hidden = true;
    elements.localHierarchy.innerHTML = "";
    return;
  }
  const related = [];
  const selectedPath = normalizedRuntimePath(canvas.selection.runtimePath);
  const currentRuntimeDepth = selectedPath.findIndex((entry) => entry.runtimeId === canvas.selection.runtimeId);
  const parentRuntime = currentRuntimeDepth > 0 ? selectedPath[currentRuntimeDepth - 1] : null;
  const parentNode = parentRuntime ? nodes.find((node) => node.id === parentRuntime.elementId) : null;
  const currentRuntime = selectedPath[currentRuntimeDepth] || null;
  if (canvas.selection.targetKind === "text") {
    related.push({
      relation: "父级",
      node: {
        ...currentElement,
        targetId: currentElement.id,
        targetKind: "element",
        ownerElementId: currentElement.id,
      },
      runtime: currentRuntime,
    });
    related.push({
      relation: "当前",
      node: selectionLayerNode(canvas.selection.targetId),
      current: true,
      runtime: currentRuntime,
    });
  } else {
    if (parentNode) {
      related.push({
        relation: "父级",
        node: {
          ...parentNode,
          targetId: parentNode.id,
          targetKind: "element",
          ownerElementId: parentNode.id,
        },
        runtime: parentRuntime,
      });
    }
    related.push({
      relation: "当前",
      node: {
        ...currentElement,
        targetId: currentElement.id,
        targetKind: "element",
        ownerElementId: currentElement.id,
      },
      current: true,
      runtime: currentRuntime,
    });
    const textChildren = selectionTextTargets(sourceElement(currentElement.id))
      .map((target) => selectionLayerNode(target.targetId))
      .filter(Boolean);
    for (const textChild of textChildren.slice(0, 7)) {
      related.push({ relation: "子级", node: textChild, runtime: currentRuntime });
    }
    const childNodes = nodes.filter((node) => (
      node.parentId === currentElement.id
      && node.instances?.some((instance) => normalizedRuntimePath(instance.runtimePath)
        .some((entry) => entry.runtimeId === canvas.selection.runtimeId))
    ));
    for (const child of childNodes.slice(0, Math.max(0, 8 - textChildren.length))) {
      const runtime = resolveRuntimeSelection(canvas.activeFrameId, child.path, child.path.length - 1);
      related.push({
        relation: "子级",
        node: {
          ...child,
          targetId: child.id,
          targetKind: "element",
          ownerElementId: child.id,
        },
        runtime,
      });
    }
  }
  elements.localHierarchySection.hidden = false;
  elements.localHierarchy.innerHTML = related.map(({ relation, node, current: isCurrent, runtime }) => {
    const source = sourceElement(node?.ownerElementId || node?.id);
    const label = node?.targetKind === "text"
      ? compactLayerText(runtime?.runtimeValue) || "文字"
      : source?.tag
        ? `<${source.tag}>`
        : "元素";
    return `<button class="local-layer-button" data-local-layer-id="${escapeHtml(node?.targetId || node?.id)}" data-current="${Boolean(isCurrent)}" type="button"><span>${relation}</span><strong>${escapeHtml(label)}</strong></button>`;
  }).join("");
  for (const button of elements.localHierarchy.querySelectorAll("[data-local-layer-id]")) {
    button.addEventListener("click", () => {
      selectLayerNode(selectionLayerNode(button.dataset.localLayerId), { focus: true });
    });
  }
}

function previewPixel(value) {
  return value == null ? "" : `${value}px`;
}

function previewFlexValue(value) {
  if (value === "start") return "flex-start";
  if (value === "end") return "flex-end";
  if (value === "between") return "space-between";
  if (value === "around") return "space-around";
  if (value === "evenly") return "space-evenly";
  return value || "";
}

function previewElementsForFrame(frame) {
  return (canvas.server?.model?.elements || []).map((element) => {
    const value = (property) => resolvedProperty(element, property, frame.width)?.value ?? null;
    const padding = value("padding");
    const paddingX = value("paddingX");
    const paddingY = value("paddingY");
    return {
      id: element.id,
      text: element.properties?.textContent ? element.text ?? "" : null,
      href: element.properties?.href?.scopes?.base?.value ?? null,
      target: element.properties?.target?.scopes?.base?.value ?? null,
      styles: {
        padding: "",
        gap: previewPixel(value("gap")),
        rowGap: previewPixel(value("rowGap")),
        columnGap: previewPixel(value("columnGap")),
        borderRadius: previewPixel(value("borderRadius")),
        background: value("backgroundColor") || "",
        fontFamily: value("fontFamily") || "",
        fontSize: previewPixel(value("fontSize")),
        fontWeight: value("fontWeight") || "",
        lineHeight: previewPixel(value("lineHeight")),
        letterSpacing: previewPixel(value("letterSpacing")),
        color: value("color") || "",
        textAlign: value("textAlign") || "",
        textDecorationLine: value("textDecoration") || "",
        textTransform: value("textTransform") || "",
        whiteSpace: value("whiteSpace") || "",
        left: previewPixel(value("left")),
        right: previewPixel(value("right")),
        top: previewPixel(value("top")),
        bottom: previewPixel(value("bottom")),
        paddingLeft: previewPixel(value("paddingLeft") ?? paddingX ?? padding),
        paddingRight: previewPixel(value("paddingRight") ?? paddingX ?? padding),
        paddingTop: previewPixel(value("paddingTop") ?? paddingY ?? padding),
        paddingBottom: previewPixel(value("paddingBottom") ?? paddingY ?? padding),
        marginTop: previewPixel(value("marginTop")),
        marginRight: previewPixel(value("marginRight")),
        marginBottom: previewPixel(value("marginBottom")),
        marginLeft: previewPixel(value("marginLeft")),
        alignItems: previewFlexValue(value("alignItems")),
        justifyContent: previewFlexValue(value("justifyContent")),
      },
    };
  });
}

function syncFramePreviews(
  frameIds = allFrames().map(({ frame }) => frame.id),
  { stylePreviewAdoptions = [] } = {},
) {
  if (canvas.server?.project?.mode !== "fixture") return;
  for (const frameId of frameIds) {
    const entry = allFrames().find(({ frame }) => frame.id === frameId);
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
    if (!entry || !iframe) continue;
    const previewElements = previewElementsForFrame(entry.frame);
    iframe.contentWindow?.postMessage({
      type: "vcc:update-preview",
      frameId,
      elements: previewElements,
      stylePreviewAdoptions,
    }, "*");
  }
  syncFrameSelection();
}

function previewRuntimeIdentity(elementId, commitContext = null) {
  const selection = commitContext?.selection || canvas.selection;
  const matches = selection?.elementId === elementId;
  return {
    selection,
    selectionTarget: commitContext?.selectionTarget || selectionTargetPayload(selection),
    instanceIndex: matches ? selection.instanceIndex : null,
    instanceCount: matches ? selection.instanceCount : 0,
    runtimeId: matches ? selection.runtimeId : null,
    runtimePath: matches ? selection.runtimePath : null,
    previewSessionId: commitContext?.previewSessionId
      || `preview-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
}

function previewTextInFrames(elementId, value, commitContext = null) {
  const identity = previewRuntimeIdentity(elementId, commitContext);
  const selectionTarget = identity.selectionTarget;
  if (!selectionTarget?.runtimeTextRange) return;
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:preview-text",
      frameId: frame.id,
      elementId,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      selectionTarget,
      value: String(value),
    }, "*");
  }
}

function previewHrefInFrames(elementId, value, commitContext = null) {
  const identity = previewRuntimeIdentity(elementId, commitContext);
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:preview-href",
      frameId: frame.id,
      elementId,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      value: String(value),
    }, "*");
  }
}

function previewTargetInFrames(elementId, value, commitContext = null) {
  const identity = previewRuntimeIdentity(elementId, commitContext);
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    iframe?.contentWindow?.postMessage({
      type: "vcc:preview-target",
      frameId: frame.id,
      elementId,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      value: String(value),
    }, "*");
  }
}

function previewStyleInFrames(
  elementId,
  property,
  value,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  commitContext = null,
) {
  if (!PREVIEW_STYLE_PROPERTIES.has(property)) return;
  const identity = previewRuntimeIdentity(elementId, commitContext);
  const element = canvas.server?.model?.elements?.find((candidate) => candidate.id === elementId)
    || elementForSelection(identity.selection);
  if (!element) return;
  const sourceFrame = commitContext?.frame || currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
  const frozenScopeValue = commitContext?.scopeValue || scopeValue;
  const breakpoint = selectedBreakpointForProperty(element, property, sourceFrame, frozenScopeValue);
  const numericProperties = new Set([
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "marginTop", "marginRight", "marginBottom", "marginLeft", "borderRadius",
    "gap", "rowGap", "columnGap", "fontSize", "lineHeight", "letterSpacing",
  ]);
  const numeric = Number(value);
  const cssValue = numericProperties.has(property)
    ? value === "" || !Number.isFinite(numeric) ? "" : `${numeric}px`
    : String(value ?? "");
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    const frameValue = cssValue && responsiveScopeAffectsFrame(
      element,
      property,
      breakpoint,
      frame.width,
      frozenScopeValue,
      sourceFrame,
    )
      ? cssValue
      : "";
    iframe?.contentWindow?.postMessage({
      type: "vcc:preview-style",
      frameId: frame.id,
      elementId,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      property,
      value: frameValue,
      previewSessionId: identity.previewSessionId,
    }, "*");
  }
}

function settleStylePreviewInFrames(element, property, expectedToken, commitContext) {
  if (!PREVIEW_STYLE_PROPERTIES.has(property) || !expectedToken) return null;
  const identity = previewRuntimeIdentity(element.id, commitContext);
  const settlementId = `preview-settlement-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    const expectedValue = effectivePropertyResolution(element, property, frame.width)?.value ?? null;
    iframe?.contentWindow?.postMessage({
      type: "vcc:commit-style-preview",
      frameId: frame.id,
      settlementId,
      elementId: element.id,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      property,
      expectedToken,
      expectedValue,
      previewSessionId: identity.previewSessionId,
    }, "*");
  }
  return settlementId;
}

function confirmRuntimeRevisionInFrames(
  element,
  changes,
  commitContext = null,
  visualFreezeId = null,
) {
  if (canvas.server?.project?.mode !== "live" || !element) return false;
  const revision = canvas.server?.revision;
  if (!Number.isInteger(revision)) return false;
  const confirmations = (Array.isArray(changes) ? changes : [])
    .filter((change) => (
      change?.changed
      && change.afterToken
      && PREVIEW_STYLE_PROPERTIES.has(change.property)
    ));
  if (!confirmations.length) return false;
  const identity = previewRuntimeIdentity(element.id, commitContext);
  const confirmationId = `runtime-revision-${revision}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (const { frame } of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
    const expectations = confirmations.map((change) => ({
      property: change.property,
      expectedToken: change.afterToken,
      expectedValue: effectivePropertyResolution(element, change.property, frame.width)?.value ?? null,
    }));
    iframe?.contentWindow?.postMessage({
      type: "vcc:confirm-runtime-revision",
      frameId: frame.id,
      confirmationId,
      revision,
      elementId: element.id,
      instanceIndex: identity.instanceIndex,
      instanceCount: identity.instanceCount,
      runtimeId: identity.runtimeId,
      runtimePath: identity.runtimePath,
      previewSessionId: identity.previewSessionId,
      visualFreezeId,
      expectations,
    }, "*");
  }
  return true;
}

function previewPropertyInFrames(
  elementId,
  property,
  value,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  commitContext = null,
) {
  if (property === "textContent") previewTextInFrames(elementId, value, commitContext);
  if (property === "href") previewHrefInFrames(elementId, value, commitContext);
  if (property === "target") previewTargetInFrames(elementId, value, commitContext);
  if (PREVIEW_STYLE_PROPERTIES.has(property)) {
    previewStyleInFrames(elementId, property, value, scopeValue, commitContext);
  }
}

function cancelPropertyPreviewInFrames(
  elementId,
  property,
  committedValue,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  commitContext = null,
) {
  if (PREVIEW_STYLE_PROPERTIES.has(property) && commitContext?.previewSessionId) {
    const identity = previewRuntimeIdentity(elementId, commitContext);
    for (const { frame } of allFrames()) {
      const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frame.id)}"]`);
      iframe?.contentWindow?.postMessage({
        type: "vcc:cancel-style-preview",
        frameId: frame.id,
        elementId,
        instanceIndex: identity.instanceIndex,
        instanceCount: identity.instanceCount,
        runtimeId: identity.runtimeId,
        runtimePath: identity.runtimePath,
        property,
        previewSessionId: identity.previewSessionId,
      }, "*");
    }
    return;
  }
  previewPropertyInFrames(
    elementId,
    property,
    committedValue,
    scopeValue,
    commitContext,
  );
}

function setGeometryPropertyInSelection(property) {
  const frameId = canvas.selection?.frameId;
  if (!frameId) return;
  const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(frameId)}"]`);
  iframe?.contentWindow?.postMessage({
    type: "vcc:set-geometry-property",
    frameId,
    property: property || null,
  }, "*");
}

function normalizedRuntimePath(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => entry?.elementId).map((entry) => ({
    elementId: String(entry.elementId),
    runtimeId: entry.runtimeId ? String(entry.runtimeId) : null,
    instanceIndex: Number.isInteger(entry.instanceIndex) ? entry.instanceIndex : null,
    instanceCount: Number.isInteger(entry.instanceCount) ? entry.instanceCount : 0,
    runtimeValue: String(entry.runtimeValue || ""),
    runtimeTextRanges: normalizeRuntimeTextRanges(entry.runtimeTextRanges),
    runtimeProperties: entry.runtimeProperties && typeof entry.runtimeProperties === "object"
      ? entry.runtimeProperties
      : {},
    stableKey: entry.stableKey == null ? null : String(entry.stableKey),
  }));
}

function normalizeRuntimeTextRange(value) {
  if (!value || !Number.isInteger(value.directTextIndex)) return null;
  return {
    runtimeTextId: value.runtimeTextId ? String(value.runtimeTextId) : null,
    directTextIndex: value.directTextIndex,
    textNodeIndex: Number.isInteger(value.textNodeIndex) ? value.textNodeIndex : null,
    startOffset: Number.isInteger(value.startOffset) ? value.startOffset : 0,
    endOffset: Number.isInteger(value.endOffset) ? value.endOffset : 0,
    text: String(value.text || ""),
  };
}

function normalizeRuntimeTextRanges(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeRuntimeTextRange).filter(Boolean);
}

const READONLY_TYPOGRAPHY_FIELDS = new Set([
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
]);
const READONLY_SOURCE_ORIGINS = new Set([
  "direct",
  "inherited",
  "propagated-from-ancestor",
  "browser-default",
  "unproven",
]);
const ACCESSIBLE_NAME_SOURCES = new Set([
  "aria-label",
  "aria-labelledby",
  "alt",
  "label",
  "value",
  "title",
  "text-content",
  "none",
  "unproven",
]);

function boundedRuntimeString(value, limit = 160) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
}

function normalizeReadOnlySources(value) {
  if (!value || value.version !== 1) return null;
  const typography = Array.isArray(value.typography)
    ? value.typography.flatMap((entry) => {
        const property = String(entry?.property || "");
        const origin = String(entry?.origin || "");
        if (!READONLY_TYPOGRAPHY_FIELDS.has(property) || !READONLY_SOURCE_ORIGINS.has(origin)) return [];
        return [{
          property,
          origin,
          value: boundedRuntimeString(entry.value, 120),
          ownerSourceId: boundedRuntimeString(entry.ownerSourceId, 120) || null,
          ownerTag: boundedRuntimeString(entry.ownerTag, 32) || null,
        }];
      })
    : [];
  const accessibleSource = String(value.accessibleName?.source || "unproven");
  const accessibleName = {
    value: boundedRuntimeString(value.accessibleName?.value, 160),
    source: ACCESSIBLE_NAME_SOURCES.has(accessibleSource) ? accessibleSource : "unproven",
  };
  return { version: 1, typography, accessibleName };
}

function runtimePathIdentityMatches(candidatePath, desiredPath) {
  const candidate = normalizedRuntimePath(candidatePath);
  const desired = normalizedRuntimePath(desiredPath);
  return candidate.length === desired.length && candidate.every((entry, index) => {
    const expected = desired[index];
    if (entry.elementId !== expected.elementId) return false;
    if (entry.stableKey != null || expected.stableKey != null) {
      return entry.stableKey != null && entry.stableKey === expected.stableKey;
    }
    return entry.instanceIndex === expected.instanceIndex
      && entry.instanceCount === expected.instanceCount;
  });
}

function resolveRuntimeSelection(frameId, path, depth, explicit = {}) {
  const targetId = path[depth];
  const explicitPath = normalizedRuntimePath(explicit.runtimePath);
  const explicitEntry = explicitPath[depth]?.elementId === targetId
    ? explicitPath[depth]
    : explicitPath.findLast((entry) => entry.elementId === targetId);
  if (explicitEntry) return { ...explicitEntry, runtimePath: explicitPath };

  const currentPath = canvas.selection?.frameId === frameId
    ? normalizedRuntimePath(canvas.selection.runtimePath)
    : [];
  const currentEntry = currentPath[depth]?.elementId === targetId
    ? currentPath[depth]
    : currentPath.findLast((entry) => entry.elementId === targetId);
  if (currentEntry) return { ...currentEntry, runtimePath: currentPath };

  const node = frameTreeNode(targetId, frameId);
  const candidates = node?.instances || [];
  let chosen = null;
  if (currentPath.length) {
    const currentRuntimeIds = new Set(currentPath.map((entry) => entry.runtimeId).filter(Boolean));
    const ranked = candidates.map((candidate) => ({
      candidate,
      score: normalizedRuntimePath(candidate.runtimePath)
        .filter((entry) => currentRuntimeIds.has(entry.runtimeId)).length,
    })).sort((left, right) => right.score - left.score);
    if (ranked[0]?.score > 0) chosen = ranked[0].candidate;
  }
  chosen ||= candidates.find((candidate) => candidate.runtimeId === explicit.runtimeId)
    || candidates.find((candidate) => candidate.index === explicit.instanceIndex)
    || candidates.find((candidate) => candidate.visible !== false)
    || candidates[0]
    || null;
  const chosenPath = normalizedRuntimePath(chosen?.runtimePath);
  const chosenEntry = chosenPath[depth]?.elementId === targetId
    ? chosenPath[depth]
    : chosenPath.findLast((entry) => entry.elementId === targetId);
  if (chosenEntry) return { ...chosenEntry, runtimePath: chosenPath };
  return {
    runtimeId: explicit.runtimeId || chosen?.runtimeId || null,
    instanceIndex: Number.isInteger(explicit.instanceIndex) ? explicit.instanceIndex : chosen?.index ?? null,
    instanceCount: Number.isInteger(explicit.instanceCount) ? explicit.instanceCount : node?.instanceCount || 0,
    runtimeValue: String(explicit.runtimeValue || chosen?.text || node?.text || ""),
    runtimeTextRanges: normalizeRuntimeTextRanges(
      explicit.runtimeTextRanges || chosen?.runtimeTextRanges,
    ),
    runtimeProperties: explicit.runtimeProperties || chosen?.runtimeProperties || {},
    runtimeReadOnlySources: null,
    runtimePath: explicitPath,
  };
}

function selectFromPath(frameId, path, depth, {
  focus = false,
  targetKind = "element",
  targetId = null,
  instanceIndex = null,
  instanceCount = 0,
  runtimeId = null,
  runtimeValue = "",
  runtimeTextRange = null,
  runtimePath = null,
} = {}) {
  if (!path?.length) return;
  const previousSelection = canvas.selection
    ? cloneSelectionForCommit(canvas.selection)
    : null;
  closeColorPicker();
  elements.codeScope.value = "instance";
  const boundedDepth = Math.max(0, Math.min(depth, path.length - 1));
  const runtimeSelection = resolveRuntimeSelection(frameId, path, boundedDepth, {
    instanceIndex,
    instanceCount,
    runtimeId,
    runtimeValue,
    runtimePath,
  });
  const resolvedPath = runtimeSelection.runtimePath.length
    ? runtimeSelection.runtimePath.map((entry) => entry.elementId)
    : path;
  const runtimeDepth = runtimeSelection.runtimeId
    ? runtimeSelection.runtimePath.findIndex((entry) => entry.runtimeId === runtimeSelection.runtimeId)
    : -1;
  const resolvedDepth = runtimeDepth >= 0
    ? runtimeDepth
    : Math.max(0, resolvedPath.lastIndexOf(path[boundedDepth]));
  const ownerElementId = path[boundedDepth];
  const element = sourceElement(ownerElementId);
  const resolvedTarget = selectionTargetForElement(element, targetKind, targetId);
  const resolvedTargetKind = resolvedTarget?.kind || "element";
  const resolvedTargetId = targetId && resolvedTargetKind === targetKind
    ? targetId
    : resolvedTarget?.targetId || ownerElementId;
  const targetPath = resolvedTargetKind === "text"
    ? [...resolvedPath, resolvedTargetId]
    : resolvedPath;
  const resolvedRuntimeTextRange = resolvedTargetKind === "text"
    ? normalizeRuntimeTextRange(runtimeTextRange)
      || runtimeRangeForTextTarget(resolvedTarget, runtimeSelection.runtimeTextRanges)
    : null;
  const resolvedRuntimeValue = resolvedTargetKind === "text"
    ? resolvedRuntimeTextRange?.text ?? resolvedTarget?.text ?? runtimeSelection.runtimeValue
    : runtimeSelection.runtimeValue;
  canvas.selection = {
    frameId,
    path: resolvedPath,
    targetPath,
    depth: resolvedTargetKind === "text" ? resolvedDepth + 1 : resolvedDepth,
    elementDepth: resolvedDepth,
    targetId: resolvedTargetId,
    targetKind: resolvedTargetKind,
    elementFamily: resolvedTarget?.family || element?.elementFamily || "container",
    parentTargetId: resolvedTarget?.parentTargetId || null,
    ownerElementId,
    presentationOwnerElementId: resolvedTarget?.presentationOwnerElementId || ownerElementId,
    elementId: ownerElementId,
    instanceIndex: runtimeSelection.instanceIndex,
    instanceCount: runtimeSelection.instanceCount,
    runtimeId: runtimeSelection.runtimeId,
    runtimeValue: resolvedRuntimeValue,
    runtimeTextRange: resolvedRuntimeTextRange,
    runtimeTextRanges: normalizeRuntimeTextRanges(runtimeSelection.runtimeTextRanges),
    runtimeProperties: runtimeSelection.runtimeProperties || {},
    runtimePropertiesRevision: canvas.frameTreeRevisions.get(frameId) ?? null,
    runtimeReadOnlySources: null,
    runtimePath: runtimeSelection.runtimePath,
  };
  if (!previousSelection || !sameSelectionIdentity(previousSelection, canvas.selection)) {
    elements.writeStatus.textContent = "等待修改";
  }
  for (const id of resolvedPath.slice(0, resolvedDepth + (resolvedTargetKind === "text" ? 1 : 0))) {
    canvas.expandedLayers.add(id);
    canvas.expandedLayers.add(`design:${id}`);
  }
  activateFrame(frameId);
  renderInspector({ resetBreakpoint: true });
  renderLayerNavigator();
  syncFrameSelection();
  if (focus) focusSelectionInFrame(
    frameId,
    canvas.selection.elementId,
    canvas.selection.instanceIndex,
    canvas.selection.runtimeId,
  );
}

function frameEntryForMessage(event) {
  for (const entry of allFrames()) {
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(entry.frame.id)}"]`);
    if (iframe?.contentWindow === event.source) return entry;
  }
  return null;
}

function handleFrameMessage(event) {
  if (isVanillaWebProject()) return;
  const payload = event.data;
  if (!payload?.type?.startsWith?.("vcc:")) return;
  const sourceEntry = frameEntryForMessage(event);
  if (!sourceEntry) return;
  const data = { ...payload, frameId: sourceEntry.frame.id };

  if (data.type === "vcc:visual-freeze-ready") {
    const waiter = canvas.visualFreezeWaiters.get(String(data.freezeId || ""));
    if (!waiter) return;
    waiter.pending.delete(sourceEntry.frame.id);
    if (waiter.pending.size === 0) waiter.resolve();
    return;
  }
  if (data.type === "vcc:visual-freeze-ended") {
    const lifecycle = canvas.visualFreezeLifecycle;
    if (!lifecycle || lifecycle.id !== String(data.freezeId || "")) return;
    lifecycle.pending.delete(sourceEntry.frame.id);
    if (lifecycle.pending.size === 0) {
      clearTimeout(lifecycle.timeout);
      canvas.visualFreezeLifecycle = null;
      lifecycle.releaseMutex();
      lifecycle.resolve();
    }
    return;
  }
  if (data.type === "vcc:frame-ready") {
    syncFrameSelection();
    setSpacePanPressed(canvas.spacePressed);
    return;
  }
  if (data.type === "vcc:style-preview-settled") return;
  if (data.type === "vcc:runtime-revision-settled") return;
  if (data.type === "vcc:runtime-revision-timeout") {
    elements.writeStatus.textContent = "源码已写入，但当前 Frame 尚未确认最新运行时属性；Inspector 暂时使用源码值";
    return;
  }
  if (data.type === "vcc:style-preview-timeout") {
    elements.writeStatus.textContent = "源码已写入，但当前 Frame 尚未确认 HMR；Preview 已保留以避免闪回旧样式";
    toast("页面更新确认超时，请检查项目编译状态");
    return;
  }
  if (data.type === "vcc:frame-activate") {
    activateFrame(sourceEntry.frame.id);
    return;
  }
  if (data.type === "vcc:navigation") {
    const route = normalizeFrameRoute(data.href || data.route);
    if (!route) return;
    sourceEntry.frame.browsingRoute = route;
    sourceEntry.frame.canGoBack = Boolean(data.canGoBack);
    sourceEntry.frame.canGoForward = Boolean(data.canGoForward);
    if (sourceEntry.frame.id === canvas.activeFrameId) {
      if (canvas.interactionMode === "edit" && !sameFrameRoute(route, sourceEntry.group.route)) {
        lockFrameRoute(sourceEntry, route);
      } else renderRouteNavigation();
    }
    return;
  }
  if (data.type === "vcc:blocked-navigation") {
    activateFrame(sourceEntry.frame.id);
    toast(data.reason === "external-origin"
      ? "外部链接不会覆盖画布，请在独立 Browser 标签中打开"
      : "新窗口或父级跳转已被画布安全拦截");
    return;
  }
  if (data.type === "vcc:selection-readonly-sources") {
    const selection = canvas.selection;
    if (!readonlySourceMessageMatchesSelection(selection, data)) return;
    selection.runtimeReadOnlySources = normalizeReadOnlySources(data.sources);
    renderReadOnlySources();
    refreshRuntimeGuardedPropertyInputs();
    return;
  }
  if (data.type === "vcc:frame-tree") {
    canvas.frameTrees.set(data.frameId, Array.isArray(data.nodes) ? data.nodes : []);
    const runtimeRevision = data.runtimeRevision != null
      && data.runtimeRevision !== ""
      && Number.isInteger(Number(data.runtimeRevision))
      ? Number(data.runtimeRevision)
      : null;
    canvas.frameTreeRevisions.set(data.frameId, runtimeRevision);
    if (data.frameId === canvas.activeFrameId) {
      restoreSelectionToFrame(data.frameId);
      const selectedNode = (data.nodes || []).find((node) => node.id === canvas.selection?.elementId);
      const selectedInstance = selectedNode?.instances?.find((instance) => (
        instance.runtimeId === canvas.selection?.runtimeId
      )) || selectedNode?.instances?.find((instance) => (
        runtimePathIdentityMatches(instance.runtimePath, canvas.selection?.runtimePath)
      )) || (Number.isInteger(canvas.selection?.instanceIndex)
        && selectedNode?.instanceCount === canvas.selection?.instanceCount
        ? selectedNode?.instances?.find((instance) => instance.index === canvas.selection.instanceIndex)
        : null);
      const runtimeSnapshotCurrent = runtimeSnapshotMatchesRevision(
        runtimeRevision,
        canvas.server?.revision,
      );
      let runtimePropertiesChanged = false;
      if (selectedInstance) {
        const nextRuntimeProperties = selectedInstance.runtimeProperties || {};
        runtimePropertiesChanged = runtimeSnapshotCurrent && (
          canvas.selection.runtimePropertiesRevision !== canvas.server?.revision
          || !sameRuntimeProperties(canvas.selection.runtimeProperties, nextRuntimeProperties)
        );
        canvas.selection.instanceIndex = selectedInstance.index;
        canvas.selection.instanceCount = selectedNode.instanceCount || 0;
        canvas.selection.runtimeId = selectedInstance.runtimeId || null;
        canvas.selection.runtimePath = normalizedRuntimePath(selectedInstance.runtimePath);
        canvas.selection.runtimeTextRanges = normalizeRuntimeTextRanges(selectedInstance.runtimeTextRanges);
        if (runtimeSnapshotCurrent) {
          canvas.selection.runtimeProperties = nextRuntimeProperties;
          canvas.selection.runtimePropertiesRevision = runtimeRevision;
        }
        if (canvas.selection.targetKind === "text") {
          const target = selectionTargetForElement(
            sourceElement(canvas.selection.elementId),
            "text",
            canvas.selection.targetId,
          );
          canvas.selection.runtimeTextRange = runtimeRangeForTextTarget(
            target,
            selectedInstance.runtimeTextRanges,
          );
        }
      }
      const nextRuntimeValue = canvas.selection?.targetKind === "text"
        ? canvas.selection.runtimeTextRange?.text ?? ""
        : selectedInstance?.text ?? "";
      const runtimeValueChanged = Boolean(
        runtimeSnapshotCurrent
        && selectedInstance
        && nextRuntimeValue !== canvas.selection.runtimeValue
      );
      if (runtimeValueChanged) {
        canvas.selection.runtimeValue = nextRuntimeValue;
      }
      if (
        selectedInstance
        && (runtimePropertiesChanged || runtimeValueChanged)
        && !elements.propertyList.contains(document.activeElement)
      ) renderInspector();
      seedExpandedLayers(data.nodes || []);
      renderLayerNavigator();
      renderLocalHierarchy();
    }
    return;
  }
  if (data.type === "vcc:space-pan-state") {
    setSpacePanPressed(Boolean(data.pressed));
    return;
  }
  if (data.type === "vcc:canvas-pan-start" || data.type === "vcc:canvas-pan-move") {
    const point = frameCanvasPoint(data.frameId, data);
    if (!point) return;
    if (data.type === "vcc:canvas-pan-start") {
      beginCanvasPan(point.x, point.y, { suspendFrames: false });
    } else updateCanvasPan(point.x, point.y);
    return;
  }
  if (data.type === "vcc:canvas-pan-end") {
    endCanvasPan();
    return;
  }
  if (data.type === "vcc:canvas-wheel") {
    if (data.zoomIntent !== true) return;
    const entry = allFrames().find(({ frame }) => frame.id === data.frameId);
    const iframe = elements.canvasWorld.querySelector(`[data-frame-iframe="${CSS.escape(data.frameId)}"]`);
    if (!entry || !iframe) return;
    const rect = iframe.getBoundingClientRect();
    const scaleX = rect.width / entry.frame.width;
    const scaleY = rect.height / entry.frame.height;
    zoomFromWheel(
      Number(data.deltaY) || 0,
      rect.left + (Number(data.clientX) || 0) * scaleX,
      rect.top + (Number(data.clientY) || 0) * scaleY,
      Number(data.deltaMode) || 0,
    );
    return;
  }
  if (data.type === "vcc:clear-selection") {
    clearSelection();
    return;
  }
  if (data.type === "vcc:select" || data.type === "vcc:click") {
    selectFromPath(data.frameId, data.path, data.path.length - 1, {
      targetKind: "element",
      instanceIndex: Number.isInteger(data.instanceIndex) ? data.instanceIndex : null,
      instanceCount: Number.isInteger(data.instanceCount) ? data.instanceCount : 0,
      runtimeId: data.runtimeId,
      runtimeValue: data.runtimeValue,
      runtimePath: data.runtimePath,
    });
    return;
  }
  if (data.type === "vcc:double-click") {
    const targetElement = sourceElement(data.id || data.targetId || data.path.at(-1));
    const runtimeTextRange = normalizeRuntimeTextRange(data.runtimeTextRange);
    const textTarget = textTargetForRuntimeRange(targetElement, runtimeTextRange);
    selectFromPath(data.frameId, data.path, data.path.length - 1, {
      targetKind: textTarget ? "text" : "element",
      targetId: textTarget?.targetId || null,
      instanceIndex: Number.isInteger(data.instanceIndex) ? data.instanceIndex : null,
      instanceCount: Number.isInteger(data.instanceCount) ? data.instanceCount : 0,
      runtimeId: data.runtimeId,
      runtimeValue: data.runtimeValue,
      runtimeTextRange,
      runtimePath: data.runtimePath,
    });
    return;
  }
  if (data.type === "vcc:absolute-move") {
    applyAbsoluteMove(data).catch(handleActionError);
    return;
  }
  if (data.type === "vcc:gap-drag") {
    applyGapDrag(data).catch(handleActionError);
  }
}

function elementForSelection(selection = canvas.selection) {
  return canvas.server?.model?.elements?.find((element) => element.id === selection?.elementId) || null;
}

function selectionIdentity(selection = canvas.selection) {
  if (!selection) return null;
  const runtimePathKey = JSON.stringify(normalizedRuntimePath(selection.runtimePath).map((entry) => [
    entry.elementId,
    entry.instanceIndex,
    entry.instanceCount,
    entry.stableKey,
  ]));
  return {
    frameId: selection.frameId,
    targetId: selection.targetId || selection.elementId,
    targetKind: selection.targetKind || "element",
    elementId: selection.elementId,
    runtimeId: selection.runtimeId || null,
    instanceIndex: Number.isInteger(selection.instanceIndex) ? selection.instanceIndex : null,
    instanceCount: Number.isInteger(selection.instanceCount) ? selection.instanceCount : 0,
    runtimePathKey,
  };
}

function sameSelectionIdentity(left, right = canvas.selection) {
  const a = selectionIdentity(left);
  const b = selectionIdentity(right);
  return Boolean(a && b
    && a.frameId === b.frameId
    && a.targetId === b.targetId
    && a.targetKind === b.targetKind
    && a.elementId === b.elementId
    && a.runtimeId === b.runtimeId
    && a.instanceIndex === b.instanceIndex
    && a.instanceCount === b.instanceCount
    && a.runtimePathKey === b.runtimePathKey);
}

function renderBreadcrumbs() {
  if (!canvas.selection) {
    elements.selectionBreadcrumbs.innerHTML = "<span>单击页面中的元素开始</span>";
    return;
  }
  const targetPath = canvas.selection.targetPath || canvas.selection.path;
  elements.selectionBreadcrumbs.innerHTML = targetPath.map((id, index) => {
    const separator = index === 0 ? "" : '<span class="breadcrumb-separator">›</span>';
    const source = sourceElement(id);
    const textTarget = id === canvas.selection.targetId && canvas.selection.targetKind === "text";
    const label = textTarget
      ? compactLayerText(canvas.selection.runtimeValue) || "文字"
      : source?.tag
        ? `<${source.tag}>`
        : "元素";
    return `${separator}<button type="button" data-breadcrumb-depth="${index}" data-active="${index === canvas.selection.depth}">${escapeHtml(label)}</button>`;
  }).join("");
  for (const button of elements.selectionBreadcrumbs.querySelectorAll("[data-breadcrumb-depth]")) {
    button.addEventListener("click", () => {
      const requestedDepth = Number(button.dataset.breadcrumbDepth);
      const textDepth = canvas.selection.targetKind === "text" ? targetPath.length - 1 : -1;
      if (requestedDepth === textDepth) {
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth,
          { targetKind: "text" },
        );
        return;
      }
      selectFromPath(canvas.selection.frameId, canvas.selection.path, requestedDepth, { targetKind: "element" });
    });
  }
}

function renderBreakpointOptions() {
  if (!canvas.server) return;
  const currentValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  const friendlyNames = {
    sm: "小屏及以上",
    md: "平板及以上",
    lg: "桌面及以上",
    xl: "大屏及以上",
    "2xl": "超大屏及以上",
  };
  elements.breakpointScope.innerHTML = `
    <option value="${AUTO_BREAKPOINT_SCOPE}">当前视窗档位</option>
  ` + canvas.server.breakpoints.map((breakpoint) => `
    <option value="${breakpoint.id}">${breakpoint.minWidth
      ? `${friendlyNames[breakpoint.id] || breakpoint.label} · ≥${breakpoint.minWidth}px`
      : "全部尺寸 · 基础样式"}</option>
  `).join("");
  if (currentValue === AUTO_BREAKPOINT_SCOPE
    || canvas.server.breakpoints.some((breakpoint) => breakpoint.id === currentValue)) {
    elements.breakpointScope.value = currentValue;
  } else {
    elements.breakpointScope.value = AUTO_BREAKPOINT_SCOPE;
  }
}

function selectionObject(element) {
  if (canvas.selection?.targetKind === "text") {
    return { current: "这段文字", plural: "文字" };
  }
  const labels = {
    article: { current: "这个卡片", plural: "卡片" },
    button: { current: "这个按钮", plural: "按钮" },
    a: { current: "这个链接", plural: "链接" },
    img: { current: "这张图片", plural: "图片" },
    input: { current: "这个输入框", plural: "输入框" },
    textarea: { current: "这个输入框", plural: "输入框" },
    select: { current: "这个选择框", plural: "选择框" },
    p: { current: "这段文字", plural: "文字" },
    h1: { current: "这段标题", plural: "标题" },
    h2: { current: "这段标题", plural: "标题" },
    h3: { current: "这段标题", plural: "标题" },
    h4: { current: "这段标题", plural: "标题" },
    h5: { current: "这段标题", plural: "标题" },
    h6: { current: "这段标题", plural: "标题" },
    span: { current: "这个标签", plural: "标签" },
    section: { current: "这个区块", plural: "区块" },
    main: { current: "这个页面区域", plural: "页面区域" },
    nav: { current: "这个导航", plural: "导航" },
    form: { current: "这个表单", plural: "表单" },
    div: { current: "这个容器", plural: "容器" },
  };
  return labels[element?.tag?.toLowerCase?.()] || { current: "这个元素", plural: "元素" };
}

function codeScopeLabels(element) {
  return { instance: `只改${selectionObject(element).current}` };
}

function renderCodeScopeOptions(element) {
  elements.codeScope.innerHTML = `<option value="instance">${escapeHtml(codeScopeLabels(element).instance)}</option>`;
  elements.codeScope.value = "instance";
}

function alignmentState(element, width) {
  const runtime = runtimePropertiesForRevision(
    canvas.selection,
    element.id,
    canvas.server?.revision,
  );
  const alignItems = runtime.alignItems ?? resolvedProperty(element, "alignItems", width)?.value
    ?? canvas.server.styleDefinitions.alignItems.defaultValue;
  const justifyContent = runtime.justifyContent ?? resolvedProperty(element, "justifyContent", width)?.value
    ?? canvas.server.styleDefinitions.justifyContent.defaultValue;
  const column = element.classes.includes("flex-col");
  return {
    column,
    horizontal: column ? alignItems : justifyContent,
    vertical: column ? justifyContent : alignItems,
  };
}

function alignmentControl(element, width) {
  const state = alignmentState(element, width);
  const horizontalOptions = [
    ["start", "左"],
    ["center", "水平居中"],
    ["end", "右"],
  ];
  const verticalOptions = [
    ["start", "上"],
    ["center", "垂直居中"],
    ["end", "下"],
  ];
  const choices = verticalOptions.flatMap(([vertical, verticalLabel]) => (
    horizontalOptions.map(([horizontal, horizontalLabel]) => {
      const checked = state.horizontal === horizontal && state.vertical === vertical;
      return `
        <label class="alignment-cell" title="${horizontalLabel} · ${verticalLabel}">
          <input class="alignment-choice" type="radio" name="alignment-${escapeHtml(element.id)}" data-horizontal="${horizontal}" data-vertical="${vertical}" aria-label="${horizontalLabel}，${verticalLabel}" ${checked ? "checked" : ""} />
        </label>
      `;
    })
  )).join("");
  const gapDefinition = element.properties.gap;
  const gapResolved = gapDefinition ? resolvedProperty(element, "gap", width) : null;
  const runtime = runtimePropertiesForRevision(
    canvas.selection,
    element.id,
    canvas.server?.revision,
  );
  const gapValue = canvas.selection?.elementId === element.id
    ? runtime.gap ?? gapResolved?.value ?? canvas.server.styleDefinitions.gap.defaultValue
    : gapResolved?.value ?? canvas.server.styleDefinitions.gap.defaultValue;
  return `
    <div class="layout-control-row" data-layout-control>
      <div class="alignment-field">
        <div class="layout-field-heading"><strong>布局对齐</strong><span>${state.column ? "纵向" : "横向"} Flex</span></div>
        <div class="alignment-grid" role="radiogroup" aria-label="布局对齐方式">${choices}</div>
      </div>
      ${gapDefinition ? `
        <div class="layout-gap-field">
          <div class="layout-field-heading" data-scrub-label><strong>元素间距</strong><span>当前值</span></div>
          <div class="property-control">
            <input class="property-input" data-property="gap" type="number" value="${escapeHtml(gapValue)}" min="0" max="9999" step="1" />
            <span class="property-unit">px</span>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

function propertyOwnerLabel(element, property) {
  const owner = element.propertyOwners?.[property];
  if (!owner) return "";
  const ownerLabels = {
    "component-definition": `组件定义 ${owner.componentName || ""}`.trim(),
    "jsx-element": "当前 JSX",
  };
  const tokenLabels = {
    "tailwind-theme": "Tailwind Token",
    literal: "局部字面量",
    "css-variable": "CSS Variable",
    "jsx-static-text": "静态 JSX 文字",
    "jsx-static-data": "本地静态数据",
    "jsx-static-attribute": "静态 JSX 属性",
    "runtime-expression": "运行时表达式",
  };
  return [ownerLabels[owner.kind] || owner.kind, tokenLabels[owner.tokenSource] || owner.tokenSource]
    .filter(Boolean)
    .join(" · ");
}

function propertyControl(element, property, definition, width) {
  const resolved = resolvedProperty(element, property, width);
  const runtimeSource = runtimeTypographySourceEntry(property);
  const runtimeValueProven = !runtimeSource
    || ["direct", "inherited"].includes(runtimeSource.origin);
  const runtimeProperties = runtimePropertiesForRevision(
    canvas.selection,
    element.id,
    canvas.server?.revision,
  );
  const runtimeValue = canvas.selection?.elementId === element.id && runtimeValueProven
    ? property === "textContent"
      ? canvas.selection.runtimeValue
      : runtimeProperties[property] ?? null
    : null;
  const value = runtimeValue ?? resolved?.value ?? definition.defaultValue ?? definition.allowedValues[0] ?? "";
  const source = runtimeValue != null ? "当前值" : resolved ? "已设置" : "使用默认值";
  if (definition.kind === "text") {
    return `
      <div class="property-row property-row-text" data-property-row="${property}">
        <div class="property-meta"><strong>${escapeHtml(definition.label)}</strong><span>${escapeHtml(source)}</span></div>
        <textarea class="property-input property-text" data-property="${property}" data-kind="text" rows="2">${escapeHtml(value)}</textarea>
      </div>
    `;
  }
  if (definition.kind === "color") {
    const colorValue = normalizeColorInput(value) || value;
    return `
      <div class="property-row" data-property-row="${property}">
        <div class="property-meta"><strong>${escapeHtml(definition.label)}</strong><span>${escapeHtml(source)}</span></div>
        <div class="color-control">
          <button class="color-trigger" data-color-property="${property}" data-color-value="${escapeHtml(colorValue)}" type="button" aria-label="编辑${escapeHtml(definition.label)}">
            <span class="color-trigger-swatch" style="--swatch-color:${escapeHtml(colorValue)}" aria-hidden="true"></span>
            <code>${escapeHtml(colorValue)}</code>
          </button>
        </div>
      </div>
    `;
  }
  if (definition.kind === "enum") {
    const optionLabels = {
      fontFamily: {
        "sans-serif": "无衬线 · Sans",
        serif: "衬线 · Serif",
        monospace: "等宽 · Mono",
      },
      textAlign: {
        start: "起始",
        left: "左对齐",
        center: "居中",
        right: "右对齐",
        end: "结束",
        justify: "两端对齐",
      },
      textDecoration: {
        none: "无",
        underline: "下划线",
        overline: "上划线",
        "line-through": "删除线",
      },
      textTransform: {
        none: "保持原样",
        uppercase: "全部大写",
        lowercase: "全部小写",
        capitalize: "首字母大写",
      },
      whiteSpace: {
        normal: "正常换行",
        nowrap: "不换行",
        pre: "保留空白",
        "pre-line": "保留换行",
        "pre-wrap": "保留空白并换行",
        "break-spaces": "保留并断开空格",
      },
    };
    const knownValue = definition.allowedValues.some((option) => option === value);
    const currentOption = knownValue ? "" : (
      `<option value="${escapeHtml(value)}" selected disabled>当前 · ${escapeHtml(value)}</option>`
    );
    const options = definition.allowedValues.map((option) => (
      `<option value="${escapeHtml(option)}"${option === value ? " selected" : ""}>${escapeHtml(optionLabels[property]?.[option] || option)}</option>`
    )).join("");
    return `
      <div class="property-row" data-property-row="${property}">
        <div class="property-meta"><strong>${escapeHtml(definition.label)}</strong><span>${escapeHtml(source)}</span></div>
        <select class="property-input" data-property="${property}" data-kind="enum">${currentOption}${options}</select>
      </div>
    `;
  }
  return `
    <div class="property-row" data-property-row="${property}">
      <div class="property-meta" data-scrub-label><strong>${escapeHtml(definition.label)}</strong><span>${escapeHtml(source)}</span></div>
      <div class="property-control">
        <input class="property-input" data-property="${property}" type="number" value="${escapeHtml(value)}" min="${escapeHtml(definition.min ?? 0)}" max="${escapeHtml(definition.max ?? 9999)}" step="${escapeHtml(definition.step ?? 1)}" />
        <span class="property-unit">${escapeHtml(definition.unit)}</span>
      </div>
    </div>
  `;
}

const SPACING_PROPERTY_GROUPS = [
  {
    label: "内边距",
    hint: "上 · 右 · 下 · 左",
    properties: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  },
  {
    label: "外边距",
    hint: "上 · 右 · 下 · 左",
    properties: ["marginTop", "marginRight", "marginBottom", "marginLeft"],
  },
  {
    label: "双轴间距",
    hint: "行 · 列",
    properties: ["rowGap", "columnGap"],
  },
];

const COMPACT_SPACING_PROPERTIES = new Set(
  SPACING_PROPERTY_GROUPS.flatMap((group) => group.properties),
);

function spacingPropertyControls(element, width, livePreview) {
  return SPACING_PROPERTY_GROUPS.map((group) => {
    const properties = group.properties.filter((property) => (
      element.properties[property]
      && (!livePreview || element.editableProperties?.includes(property))
    ));
    if (!properties.length) return "";
    return `
      <section class="spacing-property-group" data-spacing-group="${escapeHtml(group.label)}">
        <div class="spacing-property-heading"><strong>${escapeHtml(group.label)}</strong><span>${escapeHtml(group.hint)}</span></div>
        <div class="spacing-property-grid" data-count="${properties.length}">
          ${properties.map((property) => propertyControl(
            element,
            property,
            canvas.server.styleDefinitions[property],
            width,
          )).join("")}
        </div>
      </section>
    `;
  }).filter(Boolean);
}

function normalizedVisibleValue(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function provenanceOriginLabel(origin) {
  const labels = {
    "jsx-static-text": "静态 JSX 文字",
    "jsx-static-prop": "静态组件 Prop",
    "component-input": "组件输入",
    "local-literal": "本地静态值",
    "local-array": "本地数组",
    "local-object": "本地对象",
    "imported-value": "导入值",
    "runtime-expression": "运行时表达式",
    "nested-component": "嵌套组件输出",
  };
  return labels[origin?.kind] || origin?.kind || "未知来源";
}

function matchedComponentCallsite(element) {
  const callSites = element.valueProvenance?.componentBoundary?.callSites || [];
  const runtimeValue = normalizedVisibleValue(
    canvas.selection?.elementId === element.id ? canvas.selection.runtimeValue : "",
  );
  if (!runtimeValue) return { runtimeValue, matches: [], callsite: null, origin: null };
  const matches = callSites.flatMap((callsite) => (
    callsite.childValues
      .filter((origin) => origin.static && normalizedVisibleValue(origin.valuePreview) === runtimeValue)
      .map((origin) => ({ callsite, origin }))
  ));
  return {
    runtimeValue,
    matches,
    callsite: matches.length === 1 ? matches[0].callsite : null,
    origin: matches.length === 1 ? matches[0].origin : null,
  };
}

function provenanceOriginSummary(origin) {
  if (!origin) return "没有可独立识别的直接值";
  return [
    provenanceOriginLabel(origin),
    origin.via ? `经 ${origin.via}` : "",
    origin.valuePreview ? `值 ${origin.valuePreview}` : "",
    origin.expressionType && !origin.static ? origin.expressionType : "",
  ].filter(Boolean).join(" · ");
}

function renderValueProvenance(element) {
  const provenance = element.valueProvenance;
  if (!provenance) return "";
  const matched = matchedComponentCallsite(element);
  const boundary = provenance.componentBoundary;
  const nested = provenance.nestedComponents || [];
  const notes = [];
  if (provenance.renderedValue) {
    notes.push(`
      <div class="provenance-node" data-provenance-origin="${escapeHtml(provenance.renderedValue.kind)}">
        <strong>当前 DOM / SVG 输出</strong>
        <span>${escapeHtml(provenanceOriginSummary(provenance.renderedValue))}</span>
        ${provenance.renderedValue.sourceId ? `<code>${escapeHtml(provenance.renderedValue.sourceId)}</code>` : ""}
      </div>
    `);
  }
  if (matched.callsite) {
    notes.push(`
      <div class="provenance-node provenance-node-current" data-provenance-callsite="current">
        <strong>当前实例已匹配唯一调用位置</strong>
        <span>${escapeHtml(`${matched.callsite.componentName} ${matched.origin.via} · ${matched.runtimeValue}`)}</span>
        <code>${escapeHtml(matched.callsite.sourceId)}</code>
      </div>
    `);
  } else if (boundary) {
    const description = matched.runtimeValue
      ? `运行时值“${matched.runtimeValue}”匹配 ${matched.matches.length} 个候选；组件共有 ${boundary.callSites.length} 个调用位置。`
      : `组件共有 ${boundary.callSites.length} 个调用位置；选择实例后使用运行时值继续核对。`;
    notes.push(`
      <div class="provenance-node" data-provenance-callsite="candidate">
        <strong>组件调用位置候选</strong>
        <span>${escapeHtml(description)}</span>
        <code>${escapeHtml(boundary.definitionSourcePath)}</code>
      </div>
    `);
  }
  for (const callsite of nested.slice(0, 6)) {
    const values = [
      ...callsite.childValues.map((origin) => `children: ${provenanceOriginSummary(origin)}`),
      ...callsite.propValues
        .filter((entry) => !["className", "key"].includes(entry.name))
        .slice(0, 6)
        .map((entry) => `${entry.name}: ${provenanceOriginSummary(entry.origin)}`),
    ];
    notes.push(`
      <div class="provenance-node" data-provenance-component="${escapeHtml(callsite.componentName)}">
        <strong>${escapeHtml(callsite.componentName)} · ${callsite.definitionStatus === "project-component" ? "项目组件" : "未解析或第三方组件"}</strong>
        <span>${escapeHtml(values.join("；") || "当前调用没有可独立识别的值输入")}</span>
        <code>${escapeHtml(callsite.sourceId)}</code>
      </div>
    `);
  }
  return `
    <section class="value-provenance-panel" data-value-provenance="${escapeHtml(provenance.status)}">
      <div class="value-provenance-heading">
        <strong>可见值来源</strong>
        <span>${escapeHtml(provenance.status === "resolved" ? "已定位" : provenance.status === "candidate" ? "候选" : provenance.status === "runtime" ? "运行时" : "无独立值")}</span>
      </div>
      <p>${escapeHtml(provenance.summary)}</p>
      <div class="value-provenance-chain">${notes.join("")}</div>
    </section>
  `;
}

const READONLY_TYPOGRAPHY_LABELS = {
  fontFamily: "字体",
  fontSize: "字号",
  fontWeight: "字重",
  lineHeight: "行高",
  letterSpacing: "字间距",
  color: "文字颜色",
  textAlign: "对齐",
  textDecoration: "文字装饰线",
  textTransform: "大小写",
  whiteSpace: "空白与换行",
};
const READONLY_SOURCE_LABELS = {
  direct: "当前元素直接声明",
  inherited: "继承",
  "propagated-from-ancestor": "祖先文字装饰传播",
  "browser-default": "浏览器默认",
  unproven: "当前无法证明",
};

const RUNTIME_SOURCE_GUARDED_PROPERTIES = new Set([
  "textDecoration",
  "textTransform",
  "whiteSpace",
]);

function runtimeTypographySourceEntry(property) {
  return (canvas.selection?.runtimeReadOnlySources?.typography || [])
    .find((entry) => entry.property === property) || null;
}

function runtimeSourceBlocksPropertyWrite(property) {
  return runtimeTextStyleSourceBlocksWrite(
    canvas.server?.project?.mode,
    property,
    runtimeTypographySourceEntry(property),
  );
}

function refreshRuntimeGuardedPropertyInputs() {
  for (const input of elements.propertyList.querySelectorAll(".property-input")) {
    if (!RUNTIME_SOURCE_GUARDED_PROPERTIES.has(input.dataset.property)) continue;
    input.disabled = input.dataset.baseDisabled === "true"
      || runtimeSourceBlocksPropertyWrite(input.dataset.property);
  }
}
const ACCESSIBLE_NAME_SOURCE_LABELS = {
  "aria-label": "aria-label",
  "aria-labelledby": "aria-labelledby",
  alt: "alt",
  label: "关联 label",
  value: "value",
  title: "title",
  "text-content": "可访问文字内容",
  none: "未发现",
  unproven: "当前无法证明",
};

function renderReadOnlySources() {
  const targetKind = canvas.selection?.targetKind;
  const targetSelected = targetKind === "element" || targetKind === "text";
  elements.readOnlySourceSection.hidden = !targetSelected;
  if (!targetSelected) {
    elements.readOnlySourceList.replaceChildren();
    return;
  }
  const textSelected = targetKind === "text";
  elements.readOnlySourceTitle.textContent = textSelected ? "排版来源" : "语义来源";
  const sources = normalizeReadOnlySources(canvas.selection.runtimeReadOnlySources);
  if (!sources) {
    elements.readOnlySourceList.innerHTML = `
      <div class="readonly-source-empty" data-readonly-source-state="pending">
        正在读取当前${textSelected ? "文字" : "元素"}实例的来源…
      </div>
    `;
    return;
  }
  if (!textSelected) {
    const accessibleName = sources.accessibleName;
    const accessibleValue = accessibleName.value || (
      accessibleName.source === "unproven"
        ? "当前无法证明可访问名称"
        : "未发现可访问名称"
    );
    elements.readOnlySourceList.innerHTML = `
      <div
        class="readonly-source-row readonly-source-row-accessible"
        data-readonly-source-field="accessibleName"
        data-readonly-source-origin="${escapeHtml(accessibleName.source)}"
      >
        <span>Accessible Name</span>
        <div>
          <strong>${escapeHtml(accessibleValue)}</strong>
          <small>${escapeHtml(ACCESSIBLE_NAME_SOURCE_LABELS[accessibleName.source])} · ElementTarget 只读</small>
        </div>
      </div>
    `;
    return;
  }
  const presentationOwner = elementForSelection();
  const presentationOwnerLabel = presentationOwner?.sourceId
    || (presentationOwner?.tag ? `<${presentationOwner.tag}>` : "当前元素");
  const typographyRows = sources.typography.map((entry) => {
    const owner = ["inherited", "propagated-from-ancestor"].includes(entry.origin)
      ? entry.ownerSourceId || (entry.ownerTag ? `<${entry.ownerTag}>` : "未映射祖先")
      : "";
    const origin = owner
      ? `${READONLY_SOURCE_LABELS[entry.origin]} · ${owner}`
      : READONLY_SOURCE_LABELS[entry.origin];
    return `
      <div
        class="readonly-source-row"
        data-readonly-source-field="${escapeHtml(entry.property)}"
        data-readonly-source-origin="${escapeHtml(entry.origin)}"
      >
        <span>${escapeHtml(READONLY_TYPOGRAPHY_LABELS[entry.property] || entry.property)}</span>
        <div>
          <strong>${escapeHtml(entry.value || "—")}</strong>
          <small>${escapeHtml(origin)}</small>
        </div>
      </div>
    `;
  }).join("");
  elements.readOnlySourceList.innerHTML = `
    <div class="readonly-source-subheading">TextTarget 呈现 owner · ${escapeHtml(presentationOwnerLabel)}</div>
    ${typographyRows || '<div class="readonly-source-empty" data-readonly-source-state="unproven">当前无法证明排版来源。</div>'}
  `;
}

function renderInspector({ resetBreakpoint = false } = {}) {
  if (!canvas.server) return;
  const vanillaReadOnly = isVanillaWebProject();
  const editEnabled = !vanillaReadOnly
    && canvas.interactionMode === "edit"
    && sourceServiceOnline();
  const livePreview = canvas.server.project.mode === "live";
  const liveMapped = livePreview && canvas.server.project.mapping?.status === "ready";
  const entry = currentFrameEntry();
  const frame = entry?.frame || FRAME_PRESETS.desktop;
  const element = elementForSelection();
  elements.activeFrameLabel.textContent = `${frame.label} · ${frame.width}`;
  elements.sourceCode.textContent = vanillaReadOnly
    ? "Vanilla Web 静态页面预览已连接。当前阶段只读取并运行本地 HTML、CSS、JavaScript 与资源，不提供 DOM → 源码映射或文件写回。"
    : livePreview
      ? liveMapped
      ? element?.sourceSnippet || "映射已就绪。点击真实页面中的元素查看对应 JSX/TSX 开始标签。"
      : "真实项目预览已连接，但当前项目没有可用的 DOM → JSX/TSX 映射入口。"
      : canvas.server.source;
  elements.revisionLabel.textContent = vanillaReadOnly
    ? "Vanilla Web · 只读"
    : liveMapped
    ? `已连接 · Revision ${canvas.server.revision}`
    : livePreview
      ? "Live Preview"
      : `Revision ${canvas.server.revision}`;
  elements.breakpointScope.disabled = vanillaReadOnly
    || !editEnabled
    || (livePreview && !liveMapped);
  elements.codeScope.disabled = vanillaReadOnly || (livePreview && !liveMapped);
  renderBreakpointOptions();
  renderCodeScopeOptions(element, liveMapped);
  renderLocalHierarchy();
  renderReadOnlySources();
  if (!livePreview || liveMapped) {
    updateScopeHint();
    if (elements.writeStatus.textContent.startsWith("真实项目预览")) elements.writeStatus.textContent = "等待修改";
  }
  updateHistoryButtons();
  const lastChange = canvas.server.lastTransaction?.changes?.at(-1);
  const lastChangeMatchesSelection = Boolean(
    lastChange
    && canvas.selection
    && lastChange.elementId === canvas.selection.elementId
    && lastChange.targetId === canvas.selection.targetId
    && lastChange.targetKind === canvas.selection.targetKind
  );
  elements.changeDiff.textContent = vanillaReadOnly
    ? "预览不会修改本地文件"
    : livePreview
    ? liveMapped
      ? lastChangeMatchesSelection
        ? `${lastChange.beforeToken || "∅"} → ${lastChange.afterToken}`
        : canvas.selection ? "当前目标暂无修改" : "映射已就绪，暂无画布修改"
      : "源码映射不可用"
    : lastChangeMatchesSelection
      ? `${lastChange.beforeToken || "∅"} → ${lastChange.afterToken}`
      : canvas.selection ? "当前目标暂无修改" : "暂无画布修改";
  if (vanillaReadOnly) {
    elements.impactLabel.textContent = "仅预览";
    elements.scopeHint.textContent = "Vanilla Web 当前不建立源码属性归属，Inspector 不会写入 HTML、CSS 或 JavaScript。";
    elements.writeStatus.textContent = "Vanilla Web · 仅预览/只读";
  } else if (livePreview && !liveMapped) {
    elements.impactLabel.textContent = "预览模式";
    elements.scopeHint.textContent = "当前项目未建立可靠源码定位，因此不会写入项目文件。";
    elements.writeStatus.textContent = "真实项目预览已连接，源码写入保持关闭";
  }
  if (!sourceServiceOnline()) {
    elements.impactLabel.textContent = "写入暂停";
    elements.scopeHint.textContent = "源码服务已断开；当前值仅保留在页面中，不会提交到项目源码。";
    elements.writeStatus.textContent = "源码写入已暂停；恢复连接前不会提交任何修改";
  }

  if (!element || !canvas.selection) {
    closeColorPicker();
    elements.selectionTitle.textContent = vanillaReadOnly
      ? "Vanilla Web · 仅预览"
      : !editEnabled
        ? sourceServiceOnline() ? "交互模式" : "源码服务已断开"
      : liveMapped
      ? "选择真实页面元素"
      : livePreview
        ? "真实项目预览"
        : "尚未选择元素";
    elements.sourceLocation.textContent = vanillaReadOnly
      ? "HTML/CSS/JS 写回尚未开放"
      : liveMapped
      ? "DOM → JSX/TSX 映射已就绪"
      : livePreview
        ? "当前项目无法建立源码映射"
        : "—";
    elements.layoutMode.textContent = vanillaReadOnly
      ? "Preview only"
      : livePreview ? "Live page" : "—";
    elements.selectionDepth.textContent = "层级 0";
    elements.propertyList.innerHTML = vanillaReadOnly
      ? `<div class="empty-state live-preview-state vanilla-readonly-state"><strong>Vanilla Web · 仅预览/只读</strong><span>五个 Frame 使用服务端发现的同一页面与同一静态运行时。Inspector 编辑、Undo/Redo 和源码写回均保持关闭。</span></div>`
      : livePreview
      ? liveMapped
        ? `<div class="empty-state live-preview-state"><strong>源码定位与属性归属已经运行</strong><span>点击页面元素。静态 JSX 文字、原生静态 href/target，以及四边内外间距、双轴 Gap 等静态 Tailwind 属性可直接写回。</span></div>`
        : `<div class="empty-state live-preview-state"><strong>真实页面已经运行</strong><span>当前项目缺少可用的插桩入口，继续保持只读。</span></div>`
      : `<div class="empty-state"><strong>选择一个页面元素</strong><span>单击选择外层盒子，双击逐层下钻，Esc 返回父级。</span></div>`;
    if (!livePreview) {
      elements.propertyList.innerHTML = `<div class="empty-state"><strong>${editEnabled ? "选择一个页面元素" : "页面交互已开启"}</strong><span>${editEnabled ? "单击会直达最深可映射元素；也可从左侧层级树精确选择，Esc 返回父级。" : "链接、按钮、输入和页面滚动保持原本行为；切换到编辑模式后再选择元素。"}</span></div>`;
    } else if (!editEnabled && !vanillaReadOnly) {
      elements.propertyList.innerHTML = sourceServiceOnline()
        ? '<div class="empty-state live-preview-state"><strong>页面交互已开启</strong><span>链接、按钮、输入和页面滚动保持原本行为；当前不会拦截点击或写入源码。</span></div>'
        : '<div class="empty-state live-preview-state"><strong>源码服务已断开</strong><span>画布正在后台重连；连接恢复前所有源码写入保持关闭。</span></div>';
    }
    renderBreadcrumbs();
    if (livePreview) {
      elements.selectionBreadcrumbs.innerHTML = vanillaReadOnly
        ? "<span>Vanilla Web · 仅预览/只读</span>"
        : liveMapped
        ? "<span>选择页面中的内容开始修改</span>"
        : "<span>Live Preview · 只读</span>";
    }
    return;
  }

  const selectedTargetKind = canvas.selection.targetKind || "element";
  const selectedElementFamily = canvas.selection.elementFamily || element.elementFamily || "container";
  elements.selectionTitle.textContent = selectedTargetKind === "text"
    ? canvas.selection.runtimeValue || element.text || "文字"
    : `<${element.tag}>`;
  elements.sourceLocation.textContent = selectedTargetKind === "text"
    ? `文字 · <${element.tag}>`
    : `<${element.tag}>`;
  elements.layoutMode.textContent = selectedTargetKind === "text" ? "文字" : element.layout;
  elements.selectionDepth.textContent = `层级 ${canvas.selection.depth}`;
  if (resetBreakpoint) {
    elements.codeScope.value = "instance";
    elements.breakpointScope.value = AUTO_BREAKPOINT_SCOPE;
  }
  updateScopeHint();
  renderBreadcrumbs();

  const propertyWidth = breakpointPreviewWidth(elements.breakpointScope.value);

  const hasAlignmentControl = selectedTargetKind === "element" && element.layout === "flex" && (
    !livePreview
    || ["alignItems", "justifyContent"].every((property) => element.editableProperties?.includes(property))
  );
  const propertyEntries = Object.entries(element.properties).filter(([property]) => (
    propertyAppliesToSelectionTarget(
      canvas.server.styleDefinitions[property],
      selectedTargetKind,
      selectedElementFamily,
    )
    && !["alignItems", "justifyContent"].includes(property)
    && !(hasAlignmentControl && property === "gap")
    && !COMPACT_SPACING_PROPERTIES.has(property)
  ));
  const propertyControls = [
    hasAlignmentControl ? alignmentControl(element, propertyWidth) : "",
    ...(selectedTargetKind === "element"
      ? spacingPropertyControls(element, propertyWidth, livePreview)
      : []),
    ...propertyEntries.map(([property]) => propertyControl(
        element,
        property,
        canvas.server.styleDefinitions[property],
        propertyWidth,
      )),
  ].filter(Boolean);
  const runtimeTextContext = selectedTargetKind === "text"
    ? normalizeRuntimeTextRange(canvas.selection?.runtimeTextRange)
    : null;
  const runtimeTextContextAttributes = runtimeTextContext
    ? ` data-runtime-text-id="${escapeHtml(runtimeTextContext.runtimeTextId || "")}" data-runtime-text-index="${runtimeTextContext.directTextIndex}" data-runtime-text-start="${runtimeTextContext.startOffset}" data-runtime-text-end="${runtimeTextContext.endOffset}"`
    : "";
  const contextNotes = selectedTargetKind === "element"
    ? Object.entries(element.layoutPropertyOwners || {}).map(([property, owner]) => (
        `<div class="property-owner-note"><strong>${property === "gap" ? "元素间距" : escapeHtml(property)}来自父级布局</strong><span>${escapeHtml(owner.sourceId || owner.ownerElementId)}</span></div>`
      ))
    : [
        `<div class="property-owner-note"${runtimeTextContextAttributes}><strong>文字呈现所有者</strong><span>${escapeHtml(element.sourceId || element.id)} · &lt;${escapeHtml(element.tag)}&gt;</span></div>`,
      ];
  elements.propertyList.innerHTML = propertyControls.length || contextNotes.length
    ? [...propertyControls, ...contextNotes].filter(Boolean).join("")
    : '<div class="empty-state"><strong>暂时不能修改这个元素</strong><span>系统无法安全保存这个位置的修改，请选择相邻层级重试。</span></div>';
  const renderedScope = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  const renderedCommitContext = createPropertyCommitContext(
    element,
    canvas.selection,
    renderedScope,
  );

  for (const input of elements.propertyList.querySelectorAll(".property-input")) {
    const baseDisabled = !editEnabled
      || !renderedCommitContext
      || (livePreview && !element.editableProperties?.includes(input.dataset.property));
    input.dataset.baseDisabled = String(baseDisabled);
    input.disabled = baseDisabled || runtimeSourceBlocksPropertyWrite(input.dataset.property);
    input.addEventListener("focus", () => {
      setGeometryPropertyInSelection(input.dataset.property);
      updateScopeHint(input.dataset.property);
    });
    input.addEventListener("blur", () => {
      setGeometryPropertyInSelection(null);
      updateScopeHint();
    });
    let committedValue = input.value;
    let committing = false;
    const commit = () => {
      if (input.value === committedValue || committing) return;
      const nextValue = input.value;
      committing = true;
      applyProperty(input.dataset.property, nextValue, { commitContext: renderedCommitContext })
        .then((result) => {
          committedValue = nextValue;
          if (PREVIEW_STYLE_PROPERTIES.has(input.dataset.property)) {
            if (result.change?.changed && result.change.afterToken) {
              settleStylePreviewInFrames(
                result.element,
                input.dataset.property,
                result.change.afterToken,
                renderedCommitContext,
              );
            } else {
              cancelPropertyPreviewInFrames(
                element.id,
                input.dataset.property,
                committedValue,
                renderedScope,
                renderedCommitContext,
              );
            }
          }
        })
        .catch((error) => {
          input.value = committedValue;
          if (["text", "enum"].includes(input.dataset.kind) || input.type === "number") {
            cancelPropertyPreviewInFrames(
              element.id,
              input.dataset.property,
              committedValue,
              renderedScope,
              renderedCommitContext,
            );
          }
          handleActionError(error);
        })
        .finally(() => {
          committing = false;
        });
    };
    if (input.dataset.kind === "text") {
      input.addEventListener("input", () => previewPropertyInFrames(
        element.id,
        input.dataset.property,
        input.value,
        renderedScope,
        renderedCommitContext,
      ));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          input.value = committedValue;
          cancelPropertyPreviewInFrames(
            element.id,
            input.dataset.property,
            committedValue,
            renderedScope,
            renderedCommitContext,
          );
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") commit();
      });
      input.addEventListener("blur", commit);
    } else if (input.dataset.kind === "enum") {
      input.addEventListener("change", () => previewPropertyInFrames(
        element.id,
        input.dataset.property,
        input.value,
        renderedScope,
        renderedCommitContext,
      ));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          input.value = committedValue;
          cancelPropertyPreviewInFrames(
            element.id,
            input.dataset.property,
            committedValue,
            renderedScope,
            renderedCommitContext,
          );
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      });
      input.addEventListener("blur", commit);
    } else {
      if (input.type === "number") {
        input.addEventListener("input", () => previewPropertyInFrames(
          element.id,
          input.dataset.property,
          input.value,
          renderedScope,
          renderedCommitContext,
        ));
      }
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          input.value = committedValue;
          cancelPropertyPreviewInFrames(
            element.id,
            input.dataset.property,
            committedValue,
            renderedScope,
            renderedCommitContext,
          );
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        commit();
      });
      input.addEventListener("blur", commit);
    }
    if (input.dataset.kind !== "enum") input.addEventListener("change", commit);
    if (input.type === "number") {
      bindNumericScrub(input, [input.closest("[data-property-row], [data-layout-control]")?.querySelector("[data-scrub-label]")]);
    }
  }

  for (const trigger of elements.propertyList.querySelectorAll("[data-color-property]")) {
    trigger.disabled = !editEnabled
      || !renderedCommitContext
      || (livePreview && !element.editableProperties?.includes(trigger.dataset.colorProperty));
    trigger.addEventListener("focus", () => {
      setGeometryPropertyInSelection(trigger.dataset.colorProperty);
      updateScopeHint(trigger.dataset.colorProperty);
    });
    trigger.addEventListener("blur", () => {
      setGeometryPropertyInSelection(null);
      updateScopeHint();
    });
    trigger.addEventListener("click", () => openColorPicker(trigger));
  }
  for (const input of elements.propertyList.querySelectorAll(".alignment-choice")) {
    input.disabled = !editEnabled || (livePreview && !["alignItems", "justifyContent"].every((property) => element.editableProperties?.includes(property)));
    input.addEventListener("change", () => {
      if (!input.checked) return;
      applyAlignment(input.dataset.horizontal, input.dataset.vertical).catch(handleActionError);
    });
  }
  if (!elements.colorPickerPopover.hidden) {
    if (
      canvas.colorPicker.elementId !== element.id
      || !element.properties[canvas.colorPicker.property]
    ) {
      closeColorPicker();
    } else {
      canvas.colorPicker.trigger = elements.propertyList.querySelector(
        `[data-color-property="${CSS.escape(canvas.colorPicker.property)}"]`,
      );
      requestAnimationFrame(positionColorPicker);
    }
  }
}

function updateScopeHint(property = null) {
  const scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  const element = elementForSelection();
  const object = selectionObject(element);
  const codeLabels = codeScopeLabels(element);
  if (canvas.interactionMode !== "edit") {
    elements.impactLabel.textContent = "交互模式";
    elements.scopeHint.textContent = element && canvas.selection
      ? "当前保留选中上下文，但页面点击会执行原本交互，Inspector 源码写入已关闭。"
      : "当前页面可正常点击、输入和滚动；切换到编辑模式后再选择并修改元素。";
    return;
  }
  if (!element || !canvas.selection) {
    elements.impactLabel.textContent = "等待选择";
    elements.scopeHint.textContent = "选择元素后，这里会说明修改会影响哪些内容和屏幕。";
    return;
  }
  if (scopeValue === AUTO_BREAKPOINT_SCOPE && !property) {
    const frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
    const range = responsiveScopeRange(element, "fontSize", frame, scopeValue);
    const interval = range.end
      ? `${range.start?.minWidth || 0}–${range.end.minWidth - 1}px`
      : `≥${range.start?.minWidth || 0}px`;
    elements.impactLabel.textContent = `当前档位 · ${range.breakpoint}`;
    elements.scopeHint.textContent = `修改${object.current}时，只影响当前 ${interval} 响应式区间；聚焦属性可预览具体影响视窗。`;
    return;
  }
  const frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
  const breakpoint = property
    ? selectedBreakpointForProperty(element, property, frame, scopeValue)
    : scopeValue;
  const breakpointDefinition = canvas.server?.breakpoints?.find((item) => item.id === breakpoint);
  const screenDescription = breakpoint === "base"
    ? "基础样式层级"
    : `${breakpointDefinition?.label || breakpoint} · ≥${breakpointDefinition?.minWidth || 0}px`;
  const activeFrameWarning = activeFrameBreakpointWarning(element, breakpoint);
  const effect = property ? propertyFrameEffectSummary(element, property, breakpoint, scopeValue, frame) : null;
  const effectMessage = effect
    ? effect.affectedFrames.length
      ? `预计影响：${effect.affectedFrames.map((candidate) => `${candidate.label} ${candidate.width}`).join("、")}。`
      : "当前画布没有展示这个范围实际生效的视窗。"
    : "聚焦一个属性后会显示预计影响的视窗。";
  const range = property ? responsiveScopeRange(element, property, frame, scopeValue) : null;
  elements.impactLabel.textContent = scopeValue === AUTO_BREAKPOINT_SCOPE
    ? `当前档位 · ${breakpoint}`
    : screenDescription;
  const rangeDescription = range?.end
    ? `${range.start?.minWidth || 0}–${range.end.minWidth - 1}px 区间，并在 ${range.end.label} 恢复原值`
    : range?.closed ? `≥${range.start?.minWidth || 0}px 的最后档位` : screenDescription;
  const scopeMessage = `将只修改${object.current}，写入${rangeDescription}。${effectMessage} 写入前会验证实例隔离。`;
  elements.scopeHint.textContent = [scopeMessage, activeFrameWarning].filter(Boolean).join(" ");
}

async function applyProperty(property, value, {
  keepColorPicker = false,
  selection = canvas.selection,
  scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE,
  commitContext = null,
} = {}) {
  requireEditMode();
  requireSourceServiceOnline();
  if (runtimeSourceBlocksPropertyWrite(property)) {
    throw new Error("当前 TextTarget 的运行时来源尚未证明，已停止属性写入。");
  }
  const initialElement = commitContext
    ? canvas.server?.model?.elements?.find((candidate) => candidate.id === commitContext.elementId) || null
    : elementForSelection(selection);
  const context = commitContext || createPropertyCommitContext(
    initialElement,
    selection,
    scopeValue,
  );
  if (!context?.selectionTarget || !context.selectionIdentity) {
    throw new Error("编辑目标上下文不完整，请重新选择后再修改。");
  }
  const element = canvas.server?.model?.elements?.find((candidate) => (
    candidate.id === context.elementId
  )) || null;
  if (!element) throw new Error("原编辑目标已经不存在，已安全取消写入。");
  if (
    context.expectedHash
    && element.sourceHash
    && context.expectedHash !== element.sourceHash
  ) {
    throw new Error("编辑期间源码已经变化，旧控件写入已安全取消。");
  }
  elements.writeStatus.textContent = "正在保存修改…";
  const frame = context.frame || FRAME_PRESETS.desktop;
  const frozenScopeValue = context.scopeValue || AUTO_BREAKPOINT_SCOPE;
  const plan = responsivePropertyUpdates(element, property, value, frame, frozenScopeValue);
  const common = {
    elementId: element.id,
    selectionTarget: context.selectionTarget,
    expectedHash: context.expectedHash,
    mappingRevision: context.mappingRevision,
    locatorFingerprint: context.locatorFingerprint,
    runtimeValue: context.runtimeValue,
    runtimeInstancePath: context.runtimeInstancePath,
    codeScope: "instance",
  };
  const visualFreezeId = await beginVisualFreezeInFrames();
  let next;
  try {
    next = await requestJson("/api/styles", {
      method: "POST",
      body: JSON.stringify({
        expectedHash: common.expectedHash,
        mappingRevision: context.mappingRevision,
        locatorFingerprint: context.locatorFingerprint,
        updates: plan.updates.map((update) => ({ ...common, ...update })),
        description: `${element.id}.${property} @ ${plan.breakpoint}${plan.end ? `..<${plan.end.id}` : ""}`,
      }),
    });
  } catch (error) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
    throw error;
  }
  recordSourceOperation(next, `${element.id}.${property}`);
  const serverReplacement = replaceCanvasServerState(next, {
    selectionSnapshot: context.selection,
    preserveSelection: true,
  });
  const change = next.changes?.find((candidate) => (
    candidate.property === property && candidate.breakpoint === plan.breakpoint
  )) || next.changes?.[0];
  const selectionStillCurrent = serverReplacement.selectionStillCurrent;
  if (change?.changed && property === "textContent" && selectionStillCurrent) {
    canvas.selection.runtimeValue = String(value);
  }
  const nextElement = next.model?.elements?.find((candidate) => candidate.id === element.id) || element;
  const sourceChanged = next.changes?.some((candidate) => candidate.changed);
  if (!sourceChanged) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
  } else if (!confirmRuntimeRevisionInFrames(nextElement, next.changes, context, visualFreezeId)) {
    endVisualFreezeInFrames(visualFreezeId);
  }
  const frameEffect = ["textContent", "href", "target"].includes(property)
    ? ""
    : propertyFrameEffectMessage(nextElement, property, plan.breakpoint, frozenScopeValue, frame);
  elements.writeStatus.textContent = change?.changed
    ? `已写入 ${change.beforeToken || "新建"} → ${change.afterToken}${frameEffect}`
    : `${change?.afterToken || property} 已是当前值`;
  if (change?.changed) {
    syncFramePreviews(undefined, {
      stylePreviewAdoptions: (
        PREVIEW_STYLE_PROPERTIES.has(property)
        && context.previewSessionId
      )
        ? [{
            elementId: element.id,
            property,
            previewSessionId: context.previewSessionId,
          }]
        : [],
    });
  }
  if (selectionStillCurrent || !elements.propertyList.contains(document.activeElement)) {
    renderInspector();
  }
  if (selectionStillCurrent) {
    if (!keepColorPicker) closeColorPicker();
    toast(elements.writeStatus.textContent);
  }
  return {
    selectionStillCurrent,
    selection: context.selectionIdentity,
    change,
    element: nextElement,
  };
}

async function applyAlignment(horizontal, vertical) {
  requireEditMode();
  requireSourceServiceOnline();
  const element = elementForSelection();
  if (!element || element.layout !== "flex") throw new Error("请先选择一个 Flex 容器。");
  if (elements.codeScope.value !== "instance") return;
  const frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
  const scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  const column = element.classes.includes("flex-col");
  const propertyUpdates = column
    ? [
        { property: "alignItems", value: horizontal },
        { property: "justifyContent", value: vertical },
      ]
    : [
        { property: "justifyContent", value: horizontal },
        { property: "alignItems", value: vertical },
      ];
  const plans = propertyUpdates.map((update) => responsivePropertyUpdates(
    element,
    update.property,
    update.value,
    frame,
    scopeValue,
  ));
  const updates = plans.flatMap((plan) => plan.updates);
  const selection = canvas.selection;
  const commitContext = createPropertyCommitContext(element, selection, scopeValue);
  for (const update of propertyUpdates) {
    previewStyleInFrames(
      element.id,
      update.property,
      update.value,
      scopeValue,
      commitContext,
    );
  }
  const visualFreezeId = await beginVisualFreezeInFrames();
  elements.writeStatus.textContent = "正在写入布局对齐…";
  let next;
  try {
    next = await requestJson("/api/styles", {
      method: "POST",
      body: JSON.stringify({
        expectedHash: element.sourceHash || canvas.server.sourceHash,
        mappingRevision: element.mappingRevision,
        locatorFingerprint: element.locatorFingerprint,
        updates: updates.map((update) => ({
          elementId: element.id,
          selectionTarget: selectionTargetPayload(selection),
          expectedHash: element.sourceHash,
          mappingRevision: element.mappingRevision,
          locatorFingerprint: element.locatorFingerprint,
          runtimeValue: selection?.runtimeValue || null,
          runtimeInstancePath: selection?.runtimePath || null,
          ...update,
          codeScope: "instance",
        })),
        description: `${element.id}.alignment @ ${plans[0].breakpoint}${plans[0].end ? `..<${plans[0].end.id}` : ""}`,
      }),
    });
  } catch (error) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
    for (const update of propertyUpdates) {
      cancelPropertyPreviewInFrames(
        element.id,
        update.property,
        "",
        scopeValue,
        commitContext,
      );
    }
    throw error;
  }
  recordSourceOperation(next, `${element.id}.alignment`);
  replaceCanvasServerState(next, {
    selectionSnapshot: selection,
    preserveSelection: true,
  });
  const nextElement = next.model?.elements?.find((candidate) => candidate.id === element.id) || element;
  const sourceChanged = next.changes?.some((candidate) => candidate.changed);
  if (!sourceChanged) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
  } else if (!confirmRuntimeRevisionInFrames(
    nextElement,
    next.changes,
    commitContext,
    visualFreezeId,
  )) {
    endVisualFreezeInFrames(visualFreezeId);
  }
  const horizontalLabels = { start: "左对齐", center: "水平居中", end: "右对齐" };
  const verticalLabels = { start: "上对齐", center: "垂直居中", end: "下对齐" };
  elements.writeStatus.textContent = `已设置 ${horizontalLabels[horizontal]}、${verticalLabels[vertical]}`;
  renderInspector();
  syncFramePreviews();
  toast(elements.writeStatus.textContent);
}

function normalizePixelValue(property, value) {
  const definition = canvas.server.styleDefinitions[property] || {};
  const minimum = Number(definition.min ?? 0);
  const maximum = Number(definition.max ?? 9999);
  const numeric = Number(value);
  return Math.round(Math.max(minimum, Math.min(maximum, Number.isFinite(numeric) ? numeric : minimum)));
}

async function applyAbsoluteMove(data) {
  requireEditMode();
  requireSourceServiceOnline();
  const selectionSnapshot = cloneSelectionForCommit(canvas.selection);
  const element = canvas.server.model.elements.find((candidate) => candidate.id === data.targetId);
  const entry = currentFrameEntry();
  if (!element || !entry || element.layout !== "absolute") return;
  const updates = [];
  for (const [positiveProperty, negativeProperty, delta] of [
    ["left", "right", data.dx],
    ["top", "bottom", data.dy],
  ]) {
    const property = element.properties[positiveProperty] ? positiveProperty : element.properties[negativeProperty] ? negativeProperty : null;
    if (!property) continue;
    const current = resolvedProperty(element, property, entry.frame.width)?.value || 0;
    const direction = property === negativeProperty ? -1 : 1;
    const value = normalizePixelValue(property, Math.max(0, current + delta * direction));
    updates.push(...responsivePropertyUpdates(element, property, value, entry.frame).updates.map((update) => ({
      elementId: element.id,
      selectionTarget: selectionTargetPayload(canvas.selection),
      mappingRevision: element.mappingRevision,
      locatorFingerprint: element.locatorFingerprint,
      runtimeValue: canvas.selection?.runtimeValue || null,
      runtimeInstancePath: canvas.selection?.runtimePath || null,
      ...update,
      codeScope: "instance",
    })));
  }
  if (!updates.length) return;
  const visualFreezeId = await beginVisualFreezeInFrames();
  let next;
  try {
    next = await requestJson("/api/styles", {
      method: "POST",
      body: JSON.stringify({
        expectedHash: canvas.server.sourceHash,
        updates,
        description: `拖动绝对定位元素 ${element.id}`,
      }),
    });
  } catch (error) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
    throw error;
  }
  recordSourceOperation(next, `拖动绝对定位元素 ${element.id}`);
  replaceCanvasServerState(next, {
    selectionSnapshot,
    preserveSelection: true,
  });
  const nextElement = next.model?.elements?.find((candidate) => candidate.id === element.id) || element;
  const sourceChanged = next.changes?.some((candidate) => candidate.changed);
  if (!sourceChanged) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
  } else if (!confirmRuntimeRevisionInFrames(
    nextElement,
    next.changes,
    { selection: selectionSnapshot },
    visualFreezeId,
  )) {
    endVisualFreezeInFrames(visualFreezeId);
  }
  elements.writeStatus.textContent = "绝对定位已写回源码";
  renderInspector();
  syncFramePreviews();
  toast("位置已按 1px 精度写回源码");
}

async function applyGapDrag(data) {
  requireEditMode();
  requireSourceServiceOnline();
  const selectionSnapshot = cloneSelectionForCommit(canvas.selection);
  const element = canvas.server.model.elements.find((candidate) => candidate.id === data.targetId);
  if (!element?.properties?.gap) return;
  elements.codeScope.value = "instance";
  const value = normalizePixelValue("gap", data.value);
  const frame = currentFrameEntry()?.frame || FRAME_PRESETS.desktop;
  const scopeValue = elements.breakpointScope.value || AUTO_BREAKPOINT_SCOPE;
  const plan = responsivePropertyUpdates(
    element,
    "gap",
    value,
    frame,
    scopeValue,
  );
  const visualFreezeId = await beginVisualFreezeInFrames();
  let next;
  try {
    next = await requestJson("/api/styles", {
      method: "POST",
      body: JSON.stringify({
        expectedHash: element.sourceHash || canvas.server.sourceHash,
        mappingRevision: element.mappingRevision,
        locatorFingerprint: element.locatorFingerprint,
        updates: plan.updates.map((update) => ({
          elementId: element.id,
          selectionTarget: selectionTargetPayload(canvas.selection),
          expectedHash: element.sourceHash || canvas.server.sourceHash,
          mappingRevision: element.mappingRevision,
          locatorFingerprint: element.locatorFingerprint,
          runtimeValue: canvas.selection?.runtimeValue || null,
          runtimeInstancePath: canvas.selection?.runtimePath || null,
          ...update,
          codeScope: "instance",
        })),
        description: `拖动 ${element.id} 子元素间距 @ ${plan.breakpoint}${plan.end ? `..<${plan.end.id}` : ""}`,
      }),
    });
  } catch (error) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
    throw error;
  }
  recordSourceOperation(next, `拖动 ${element.id} 子元素间距`);
  replaceCanvasServerState(next, {
    selectionSnapshot,
    preserveSelection: true,
  });
  const nextElement = next.model?.elements?.find((candidate) => candidate.id === element.id) || element;
  const sourceChanged = next.changes?.some((candidate) => candidate.changed);
  if (!sourceChanged) {
    endVisualFreezeInFrames(visualFreezeId, { immediate: true });
  } else if (!confirmRuntimeRevisionInFrames(
    nextElement,
    next.changes,
    { selection: selectionSnapshot },
    visualFreezeId,
  )) {
    endVisualFreezeInFrames(visualFreezeId);
  }
  elements.writeStatus.textContent = `Gap 已写回 ${value}px`;
  renderInspector();
  syncFramePreviews();
  toast(`Gap 已写回 ${value}px`);
}

async function undo() {
  if (isVanillaWebProject()) {
    throw new Error("Vanilla Web 当前仅预览/只读，没有可撤销的源码写回。");
  }
  const operation = canvas.history.undo.at(-1);
  if (operation?.kind === "layout") {
    restoreLayout(operation.before);
    canvas.history.undo.pop();
    canvas.history.redo.push(operation);
    elements.writeStatus.textContent = `已撤销：${operation.description}`;
    updateHistoryButtons();
  } else {
    requireSourceServiceOnline();
    const selectionSnapshot = cloneSelectionForCommit(canvas.selection);
    const visualFreezeId = await beginVisualFreezeInFrames();
    let next;
    try {
      next = await requestJson("/api/undo", { method: "POST", body: "{}" });
    } catch (error) {
      endVisualFreezeInFrames(visualFreezeId, { immediate: true });
      throw error;
    }
    replaceCanvasServerState(next, {
      selectionSnapshot,
      preserveSelection: true,
    });
    if (operation?.kind === "source") {
      canvas.history.undo.pop();
      canvas.history.redo.push(operation);
    }
    elements.writeStatus.textContent = "已撤销上一次源码修改";
    renderInspector();
    syncFramePreviews();
    endVisualFreezeInFrames(visualFreezeId);
  }
  toast("已撤销");
}

async function redo() {
  if (isVanillaWebProject()) {
    throw new Error("Vanilla Web 当前仅预览/只读，没有可重做的源码写回。");
  }
  const operation = canvas.history.redo.at(-1);
  if (operation?.kind === "layout") {
    restoreLayout(operation.after);
    canvas.history.redo.pop();
    canvas.history.undo.push(operation);
    elements.writeStatus.textContent = `已重做：${operation.description}`;
    updateHistoryButtons();
  } else {
    requireSourceServiceOnline();
    const selectionSnapshot = cloneSelectionForCommit(canvas.selection);
    const visualFreezeId = await beginVisualFreezeInFrames();
    let next;
    try {
      next = await requestJson("/api/redo", { method: "POST", body: "{}" });
    } catch (error) {
      endVisualFreezeInFrames(visualFreezeId, { immediate: true });
      throw error;
    }
    replaceCanvasServerState(next, {
      selectionSnapshot,
      preserveSelection: true,
    });
    if (operation?.kind === "source") {
      canvas.history.redo.pop();
      canvas.history.undo.push(operation);
    }
    elements.writeStatus.textContent = "已重做源码事务";
    renderInspector();
    syncFramePreviews();
    endVisualFreezeInFrames(visualFreezeId);
  }
  toast("已重做");
}

function handleActionError(error) {
  elements.writeStatus.textContent = error.message;
  if (error.code === "SOURCE_SERVICE_OFFLINE") {
    markSourceServiceOffline();
    elements.writeStatus.textContent = "源码写入已暂停；恢复连接前不会提交任何修改";
  }
  if (error.code === "SOURCE_CONFLICT" || error.code === "LIVE_MAPPING_STALE") {
    if (error.code === "LIVE_MAPPING_STALE") clearSelection();
    loadServerState({ preserveLayout: true, message: "检测到外部修改，已读取最新源码" }).catch(() => {});
  }
  toast(error.message);
}

function togglePopover(popover, force) {
  for (const candidate of [elements.projectPopover, elements.addFramePopover, elements.addPagePopover]) {
    if (candidate !== popover) candidate.hidden = true;
  }
  popover.hidden = force == null ? !popover.hidden : !force;
  if (popover === elements.projectPopover) {
    elements.projectButton.setAttribute("aria-expanded", String(!popover.hidden));
  }
}

function addFrame(preset) {
  const group = currentGroup();
  if (!group) return;
  const before = layoutSnapshot();
  const right = group.frames.reduce((maximum, frame) => Math.max(maximum, frame.x + frame.width), 0);
  const frame = createFrame(preset, right + 80);
  frame.browsingRoute = group.route;
  group.frames.push(frame);
  canvas.activeFrameId = frame.id;
  togglePopover(elements.addFramePopover, false);
  renderCanvas();
  recordLayoutOperation(before, `添加 ${frame.label} 视窗`);
  renderInspector();
  toast(`已添加 ${frame.label} · ${frame.width} × ${frame.height}`);
}

function duplicateCurrentPage() {
  const group = currentGroup();
  if (!group) return;
  const before = layoutSnapshot();
  const maxY = canvas.pageGroups.reduce((maximum, candidate) => {
    const height = candidate.frames.reduce((frameMax, frame) => Math.max(frameMax, frame.y + frame.height), 0);
    return Math.max(maximum, candidate.y + height);
  }, 0);
  canvas.pageCounter += 1;
  const clone = {
    ...group,
    id: `page-group-${canvas.pageCounter}`,
    title: `${group.title} Copy`,
    y: maxY + 190,
    frames: group.frames.map((frame) => createFrame({
      label: frame.label,
      width: frame.width,
      height: frame.height,
    }, frame.x)),
  };
  canvas.pageGroups.push(clone);
  canvas.activePageGroupId = clone.id;
  canvas.activeFrameId = clone.frames[0].id;
  togglePopover(elements.addPagePopover, false);
  renderCanvas();
  recordLayoutOperation(before, "复制当前页面组");
  fitCanvas();
  renderInspector();
  toast("已复制当前页面组");
}

function addPageFromRoute() {
  const route = elements.pageRouteInput.value.trim();
  if (!route.startsWith("/") || route.startsWith("//") || route.includes("://")) {
    toast("请输入当前项目内以 / 开头的页面路径");
    return;
  }
  let page = canvas.server.pages.find((candidate) => candidate.route === route);
  if (!page && canvas.server.project.mode === "live") {
    page = { id: `live-route-${route}`, title: route === "/" ? "Home" : route, route };
    canvas.server.pages.push(page);
    renderProject();
  }
  if (!page) {
    toast("当前项目尚未发现这个路由");
    return;
  }
  const before = layoutSnapshot();
  const maxY = canvas.pageGroups.reduce((maximum, candidate) => {
    const height = candidate.frames.reduce((frameMax, frame) => Math.max(frameMax, frame.y + frame.height), 0);
    return Math.max(maximum, candidate.y + height);
  }, 0);
  const group = createDefaultGroup(page, maxY + 190);
  canvas.pageGroups.push(group);
  canvas.activePageGroupId = group.id;
  canvas.activeFrameId = group.frames.at(-1).id;
  togglePopover(elements.addPagePopover, false);
  renderProject();
  renderCanvas();
  recordLayoutOperation(before, `添加页面 ${route}`);
  fitCanvas();
  renderInspector();
}

function renderProject() {
  const selectionIdentity = projectSelectionIdentity();
  const displayName = projectDisplayName();
  elements.projectName.textContent = displayName;
  elements.projectPopoverName.textContent = displayName;
  elements.projectPath.textContent = selectionIdentity.selectedPath;
  elements.projectPathInput.value = selectionIdentity.selectedPath;
  elements.projectPathInput.dataset.selectionKind = selectionIdentity.selectionKind;
  rememberProjectInUrl(selectionIdentity.selectedPath);
  const runtime = canvas.server.project.runtime;
  const vanillaReadOnly = isVanillaWebProject();
  const projectionAvailable = sourceProjectionAvailable();
  const runtimeLabel = runtime?.framework?.label
    || canvas.server.project.framework?.label
    || "真实项目";
  elements.projectRuntimeStatus.textContent = vanillaReadOnly
    ? `Vanilla Web · 仅预览/只读 · ${selectionIdentity.selectionKind === "source-file" ? `HTML 文件 ${displayName} · ` : ""}${runtime.baseUrl}`
    : canvas.server.project.mode === "live"
      ? `${runtimeLabel} · ${runtime.packageManager} · ${runtime.mapping?.status === "ready" ? `源码映射 ${runtime.mapping.editableElementCount}/${runtime.mapping.elementCount}` : "只读预览"} · ${runtime.baseUrl}`
      : "Fixture 验证模式 · 确定性源码写回";
  elements.projectRuntimeStatus.dataset.mode = canvas.server.project.mode;
  elements.projectRuntimeStatus.dataset.adapter = activeAdapterId() || "";
  elements.projectRuntimeStatus.dataset.selectionKind = selectionIdentity.selectionKind;
  document.body.dataset.adapter = activeAdapterId() || "fixture";
  elements.connectionStatus.textContent = vanillaReadOnly
    ? "Vanilla Web · 仅预览/只读"
    : canvas.server.project.mode === "live"
      ? runtime.mapping?.status === "ready"
      ? `真实项目已连接 · 源码映射就绪`
      : `真实项目已连接 · ${runtimeLabel} · 只读`
      : "源码服务已连接";
  elements.addPageButton.disabled = vanillaReadOnly;
  elements.addPageButton.title = vanillaReadOnly
    ? "Vanilla Web 页面由服务端静态目录发现"
    : "添加页面";
  elements.navigatorDesignLayersTab.disabled = !projectionAvailable;
  elements.navigatorSourceLayersTab.disabled = !projectionAvailable;
  elements.navigatorDesignLayersTab.title = projectionAvailable
    ? ""
    : vanillaReadOnly
      ? "Vanilla Web 当前只提供页面预览，不生成设计图层"
      : "当前项目没有可靠源码映射，设计图层保持关闭";
  elements.navigatorSourceLayersTab.title = projectionAvailable
    ? ""
    : vanillaReadOnly
      ? "Vanilla Web 当前没有 DOM → 源码映射"
      : "当前项目没有可靠 DOM → 源码映射";
  if (!projectionAvailable && canvas.navigatorTab !== "pages") setNavigatorTab("pages");
  syncInteractionMode();
  renderRouteNavigation();
  elements.pageList.innerHTML = canvas.server.pages.map((page) => `
    <button type="button" data-page-route="${escapeHtml(page.route)}">
      <span>${escapeHtml(page.title)}</span>
      <code>${escapeHtml(page.route)}</code>
    </button>
  `).join("");
  for (const button of elements.pageList.querySelectorAll("[data-page-route]")) {
    button.addEventListener("click", () => {
      if (vanillaReadOnly) {
        const page = canvas.server.pages.find((candidate) => candidate.route === button.dataset.pageRoute);
        navigateToDiscoveredPage(page);
        togglePopover(elements.projectPopover, false);
        return;
      }
      elements.pageRouteInput.value = button.dataset.pageRoute;
      togglePopover(elements.projectPopover, false);
      togglePopover(elements.addPagePopover, true);
    });
  }
}

async function importProject() {
  const projectDir = elements.projectPathInput.value.trim();
  if (!projectDir) throw new Error("请输入 HTML 文件或项目目录的绝对路径。");
  const originalText = elements.importProjectButton.textContent;
  elements.importProjectButton.disabled = true;
  elements.importProjectButton.textContent = "启动中…";
  try {
    const next = await requestJson("/api/project", {
      method: "POST",
      body: JSON.stringify({ projectDir }),
    });
    replaceCanvasServerState(next);
    canvas.selection = null;
    canvas.frameTrees.clear();
    canvas.frameTreeRevisions.clear();
    canvas.expandedLayers.clear();
    restoreProjectPreferences();
    initializePageGroups();
    resetOperationHistory();
    renderProject();
    renderCanvas();
    fitCanvas();
    renderInspector();
    renderLayerNavigator();
    togglePopover(elements.projectPopover, false);
    toast(canvas.server.project.mode === "live" ? "真实项目已启动并挂载" : "Fixture 项目已挂载到画布");
  } finally {
    elements.importProjectButton.disabled = false;
    elements.importProjectButton.textContent = originalText;
  }
}

async function pickProject() {
  elements.pickProjectButton.disabled = true;
  elements.pickProjectButton.textContent = "启动中…";
  try {
    const next = await requestJson("/api/project/pick", {
      method: "POST",
      body: "{}",
    });
    replaceCanvasServerState(next);
    canvas.selection = null;
    canvas.frameTrees.clear();
    canvas.frameTreeRevisions.clear();
    canvas.expandedLayers.clear();
    restoreProjectPreferences();
    initializePageGroups();
    resetOperationHistory();
    renderProject();
    renderCanvas();
    fitCanvas();
    renderInspector();
    renderLayerNavigator();
    togglePopover(elements.projectPopover, false);
    toast(canvas.server.project.mode === "live" ? "真实项目已启动并挂载" : "Fixture 项目已挂载到画布");
  } finally {
    elements.pickProjectButton.disabled = false;
    elements.pickProjectButton.textContent = "选择项目文件夹";
  }
}

async function pickHtmlProject() {
  const originalText = elements.pickHtmlButton.textContent;
  elements.pickHtmlButton.disabled = true;
  elements.pickHtmlButton.textContent = "启动中…";
  try {
    const next = await requestJson("/api/project/pick-html", {
      method: "POST",
      body: "{}",
    });
    replaceCanvasServerState(next);
    canvas.selection = null;
    canvas.frameTrees.clear();
    canvas.frameTreeRevisions.clear();
    canvas.expandedLayers.clear();
    restoreProjectPreferences();
    initializePageGroups();
    resetOperationHistory();
    renderProject();
    renderCanvas();
    fitCanvas();
    renderInspector();
    renderLayerNavigator();
    togglePopover(elements.projectPopover, false);
    toast("Vanilla Web HTML 已挂载为仅预览/只读");
  } finally {
    elements.pickHtmlButton.disabled = false;
    elements.pickHtmlButton.textContent = originalText;
  }
}

function openHandoff() {
  if (!elements.handoffDialog.open) elements.handoffDialog.showModal();
}

async function prepareHandoff() {
  const entry = currentFrameEntry();
  const result = await requestJson("/api/handoff", {
    method: "POST",
    body: JSON.stringify({
      annotation: elements.handoffAnnotation.value,
      elementId: canvas.selection?.elementId,
      page: currentGroup() ? { title: currentGroup().title, route: currentGroup().route } : null,
      frame: entry ? {
        id: entry.frame.id,
        label: entry.frame.label,
        width: entry.frame.width,
        height: entry.frame.height,
        breakpoint: activeBreakpoint(entry.frame.width).id,
      } : null,
    }),
  });
  elements.handoffPreview.textContent = result.prompt;
  try {
    await navigator.clipboard.writeText(`${result.prompt}\n\n${JSON.stringify(result.handoff, null, 2)}`);
    toast("Codex 交接内容已复制");
  } catch {
    toast("交接内容已生成，请从窗口中复制");
  }
}

function projectEventLabel(payload) {
  const projectPath = payload?.selectedPath || payload?.projectPath || payload?.projectDir || "";
  return String(projectPath).split(/[\\/]/).filter(Boolean).at(-1) || "所选项目";
}

function clearRuntimeInspectionState() {
  closeColorPicker();
  canvas.selection = null;
  canvas.frameTrees.clear();
  canvas.frameTreeRevisions.clear();
  canvas.expandedLayers.clear();
}

function reconcileVanillaPageGroups() {
  if (!isVanillaWebProject()) return;
  const pages = Array.isArray(canvas.server?.pages) ? canvas.server.pages : [];
  if (!pages.length) return;
  for (const group of canvas.pageGroups) {
    const page = pages.find((candidate) => candidate.id === group.pageId)
      || pages.find((candidate) => pageMatchesRoute(candidate, group.route))
      || pages[0];
    group.pageId = page.id;
    group.title = page.title;
    group.route = page.route;
    for (const frame of group.frames) {
      frame.browsingRoute = page.route;
      frame.canGoBack = false;
      frame.canGoForward = false;
    }
  }
}

function reloadAllVanillaFrames() {
  if (!isVanillaWebProject()) return;
  if (
    canvas.server?.revision != null
    && canvas.runtimeReloadRevision === canvas.server.revision
  ) return;
  canvas.runtimeReloadRevision = canvas.server?.revision ?? null;
  clearRuntimeInspectionState();
  reconcileVanillaPageGroups();
  reconcileCanvasLayout();
  const frameIds = allFrames().map(({ frame }) => frame.id);
  refreshFrames(frameIds, {
    refreshKey: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  renderRouteNavigation();
  renderLayerNavigator();
  renderInspector();
}

function connectSourceEvents() {
  canvas.eventSource?.close();
  const eventSource = new EventSource("/api/events");
  canvas.eventSource = eventSource;
  eventSource.onmessage = (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    canvas.serverEventQueue = canvas.serverEventQueue
      .catch(() => {})
      .then(async () => {
    if (payload.type === "connected") {
      if (!sourceServiceOnline()) await reconnectSourceService();
      return;
    }
    if (payload.type === "project-changing") {
      elements.connectionStatus.textContent = `正在切换到 ${projectEventLabel(payload)}…`;
      elements.importProjectButton.disabled = true;
      elements.pickProjectButton.disabled = true;
      elements.pickHtmlButton.disabled = true;
      return;
    }
    if (payload.type === "project-change-error") {
      elements.connectionStatus.textContent = "项目切换失败，继续保留当前项目";
      updateSourceServiceControls();
      toast(payload.error || "项目切换失败");
      return;
    }
    if (payload.type === "project-changed") {
      clearRuntimeInspectionState();
      resetOperationHistory();
      await loadServerState({ preserveLayout: false });
      updateSourceServiceControls();
      toast(`已切换到 ${projectEventLabel(payload)}`);
      return;
    }
    if (payload.type === "source-error") {
      elements.connectionStatus.textContent = "源码映射更新失败";
      toast(payload.error || "源码映射更新失败");
      return;
    }
    if (payload.type === "pages-changed") {
      if (isVanillaWebProject()) clearRuntimeInspectionState();
      await loadServerState({ preserveLayout: true });
      if (isVanillaWebProject()) reloadAllVanillaFrames();
      toast("页面目录已根据源码更新");
      return;
    }
    if (
      payload.type === "runtime-reload-required"
      || payload.runtimeReloadRequired === true
    ) {
      clearRuntimeInspectionState();
      await loadServerState({ preserveLayout: true });
      if (isVanillaWebProject()) reloadAllVanillaFrames();
      return;
    }
    if (payload.type !== "source-changed") return;
    if (canvas.server?.sourceHash === payload.sourceHash) return;
    if (payload.origin === "external") {
      discardSourceOperations();
      if (payload.mappingInvalidated) {
        closeColorPicker();
        canvas.selection = null;
        canvas.frameTrees.clear();
        canvas.frameTreeRevisions.clear();
        canvas.expandedLayers.clear();
      }
    }
    await loadServerState({ preserveLayout: true });
    if (payload.origin === "external") {
      toast(payload.mappingInvalidated
        ? "检测到外部保存，源码定位已重建，请重新选择元素"
        : "检测到外部保存，画布已实时更新");
    }
      })
      .catch((error) => {
        handleActionError(error);
      });
  };
  eventSource.onerror = () => {
    markSourceServiceOffline();
  };
}

async function loadServerState({ preserveLayout = false, restoreRequestedProject = false, message } = {}) {
  const selectionSnapshot = preserveLayout
    ? cloneSelectionForCommit(canvas.selection)
    : null;
  let state = await requestJson("/api/state");
  const projectPath = restoreRequestedProject ? requestedProjectPath() : "";
  if (projectPath && projectIdentityPath(state) !== projectPath) {
    state = await requestJson("/api/project", {
      method: "POST",
      body: JSON.stringify({ projectDir: projectPath }),
    });
  }
  replaceCanvasServerState(state, {
    selectionSnapshot,
    preserveSelection: preserveLayout,
  });
  if (!preserveLayout) {
    canvas.frameTrees.clear();
    canvas.frameTreeRevisions.clear();
    canvas.expandedLayers.clear();
    restoreProjectPreferences();
  }
  if (!preserveLayout || canvas.pageGroups.length === 0) initializePageGroups();
  renderProject();
  if (preserveLayout) reconcileCanvasLayout();
  else renderCanvas();
  renderInspector();
  renderLayerNavigator();
  if (preserveLayout) syncFramePreviews();
  document.body.dataset.ready = "true";
  markSourceServiceOnline();
  elements.connectionStatus.textContent = isVanillaWebProject(state)
    ? "Vanilla Web · 仅预览/只读"
    : state.project.mode === "live"
      ? state.project.mapping?.status === "ready"
      ? "真实项目已连接 · 源码映射就绪"
      : `真实项目已连接 · ${state.project.runtime.framework.label} · 只读`
      : "源码服务已连接";
  if (message) {
    elements.writeStatus.textContent = message;
    toast(message);
  }
  return state;
}

function bindCanvasPanAndZoom() {
  elements.canvasViewport.dataset.tool = canvas.activeTool;
  elements.canvasViewport.addEventListener("pointerdown", (event) => {
    if (canvas.interactionCount > 0 && !canvas.panning) resetInteractionState();
    const shouldPan = event.button === 1 || canvas.activeTool === "hand" || canvas.spacePressed;
    if (!shouldPan) {
      const blankTarget = event.target === elements.canvasViewport
        || event.target === elements.canvasWorld
        || event.target.classList?.contains("page-group");
      if (event.button === 0 && canvas.activeTool === "select" && blankTarget) clearSelection();
      return;
    }
    event.preventDefault();
    const point = pointerScreenPoint(event);
    beginCanvasPan(point.x, point.y);
  });
  addEventListener("pointermove", (event) => {
    const point = pointerScreenPoint(event);
    updateCanvasPan(point.x, point.y);
  });
  addEventListener("pointerup", endCanvasPan);
  addEventListener("pointercancel", endCanvasPan);
  elements.canvasViewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomFromWheel(event.deltaY, event.clientX, event.clientY, event.deltaMode);
  }, { passive: false });
}

function bindInspectorDrag() {
  let drag = null;
  let dragFrame = null;
  let pendingPosition = null;
  const flushPosition = () => {
    dragFrame = null;
    if (!pendingPosition) return;
    elements.inspectorPanel.style.left = `${pendingPosition.left}px`;
    elements.inspectorPanel.style.top = `${pendingPosition.top}px`;
  };
  elements.inspectorDragHandle.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    const rect = elements.inspectorPanel.getBoundingClientRect();
    elements.inspectorPanel.style.left = `${rect.left}px`;
    elements.inspectorPanel.style.top = `${rect.top}px`;
    elements.inspectorPanel.style.right = "auto";
    elements.inspectorPanel.style.bottom = "auto";
    elements.inspectorPanel.style.height = `${rect.height}px`;
    drag = { startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top };
    setInteracting(true);
    event.preventDefault();
  });
  addEventListener("pointermove", (event) => {
    if (!drag) return;
    const left = Math.max(8, Math.min(innerWidth - elements.inspectorPanel.offsetWidth - 8, drag.left + event.clientX - drag.startX));
    const top = Math.max(8, Math.min(innerHeight - 80, drag.top + event.clientY - drag.startY));
    pendingPosition = { left, top };
    if (dragFrame == null) dragFrame = requestAnimationFrame(flushPosition);
  });
  const endDrag = () => {
    if (!drag) return;
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
    flushPosition();
    drag = null;
    setInteracting(false);
  };
  addEventListener("pointerup", endDrag);
  addEventListener("pointercancel", endDrag);
}

function bindControls() {
  for (const button of document.querySelectorAll("[data-interaction-mode]")) {
    button.addEventListener("click", () => setInteractionMode(button.dataset.interactionMode));
  }
  for (const button of document.querySelectorAll("[data-tool]")) {
    button.addEventListener("click", () => {
      canvas.activeTool = button.dataset.tool;
      elements.canvasViewport.dataset.tool = canvas.activeTool;
      document.querySelectorAll("[data-tool]").forEach((candidate) => candidate.classList.toggle("is-active", candidate === button));
    });
  }
  elements.projectButton.addEventListener("click", () => togglePopover(elements.projectPopover));
  elements.routeBackButton.addEventListener("click", () => navigateActiveFrameHistory(-1));
  elements.routeForwardButton.addEventListener("click", () => navigateActiveFrameHistory(1));
  elements.addFrameButton.addEventListener("click", () => togglePopover(elements.addFramePopover));
  elements.addPageButton.addEventListener("click", () => togglePopover(elements.addPagePopover));
  elements.refreshButton.addEventListener("click", () => {
    if (!canvas.activeFrameId) return;
    refreshFrames([canvas.activeFrameId]);
    toast("当前视窗已刷新");
  });
  elements.undoButton.addEventListener("click", () => undo().catch(handleActionError));
  elements.redoButton.addEventListener("click", () => redo().catch(handleActionError));
  elements.zoomOutButton.addEventListener("click", () => setScale(canvas.transform.scale - 0.1));
  elements.zoomInButton.addEventListener("click", () => setScale(canvas.transform.scale + 0.1));
  elements.zoomLabel.addEventListener("click", fitCanvas);
  elements.fitButton.addEventListener("click", fitCanvas);
  elements.breakpointScope.addEventListener("change", () => {
    closeColorPicker();
    const element = elementForSelection();
    if (element) {
      for (const property of PREVIEW_STYLE_PROPERTIES) {
        if (element.properties?.[property]) previewStyleInFrames(element.id, property, "");
      }
    }
    renderInspector();
  });
  elements.collapseInspectorButton.addEventListener("click", () => {
    closeColorPicker();
    const collapsed = elements.inspectorPanel.classList.toggle("is-collapsed");
    elements.collapseInspectorButton.textContent = collapsed ? "+" : "−";
  });
  elements.collapseLayerPanelButton.addEventListener("click", () => {
    canvas.layerPanelCollapsed = !canvas.layerPanelCollapsed;
    elements.layerPanel.classList.toggle("is-collapsed", canvas.layerPanelCollapsed);
    elements.collapseLayerPanelButton.textContent = canvas.layerPanelCollapsed ? ">" : "−";
    elements.collapseLayerPanelButton.setAttribute(
      "aria-label",
      canvas.layerPanelCollapsed ? "展开导航器" : "折叠导航器",
    );
    writeStoredPreference("layer-panel-collapsed", canvas.layerPanelCollapsed);
  });
  elements.navigatorPagesTab.addEventListener("click", () => setNavigatorTab("pages"));
  elements.navigatorDesignLayersTab.addEventListener("click", () => setNavigatorTab("design"));
  elements.navigatorSourceLayersTab.addEventListener("click", () => setNavigatorTab("source"));
  for (const button of document.querySelectorAll("[data-close-popover]")) {
    button.addEventListener("click", () => togglePopover(document.getElementById(button.dataset.closePopover), false));
  }
  for (const button of document.querySelectorAll("[data-frame-preset]")) {
    button.addEventListener("click", () => addFrame(FRAME_PRESETS[button.dataset.framePreset]));
  }
  elements.addCustomFrameButton.addEventListener("click", () => addFrame({
    label: "Custom",
    width: Number(elements.customFrameWidth.value),
    height: Number(elements.customFrameHeight.value),
  }));
  elements.duplicatePageButton.addEventListener("click", duplicateCurrentPage);
  elements.createPageButton.addEventListener("click", addPageFromRoute);
  elements.importProjectButton.addEventListener("click", () => importProject().catch(handleActionError));
  elements.pickProjectButton.addEventListener("click", () => pickProject().catch(handleActionError));
  elements.pickHtmlButton.addEventListener("click", () => pickHtmlProject().catch(handleActionError));
  elements.reconnectSourceButton.addEventListener("click", () => reconnectSourceService({ manual: true }));
  elements.openHandoffButton.addEventListener("click", openHandoff);
  elements.annotationButton.addEventListener("click", openHandoff);
  elements.prepareHandoffButton.addEventListener("click", () => prepareHandoff().catch(handleActionError));
  elements.colorPickerCloseButton.addEventListener("click", closeColorPicker);
  elements.colorApplyButton.addEventListener("click", () => {
    try {
      const value = setIroColor(elements.colorHexInput.value);
      commitColorValue(value).catch(handleActionError);
    } catch (error) {
      handleActionError(error);
    }
  });
  elements.colorHexInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") elements.colorApplyButton.click();
  });
  for (const input of [elements.colorHue, elements.colorSaturation, elements.colorBrightness, elements.colorAlpha]) {
    input.addEventListener("input", previewColorChannels);
    input.addEventListener("change", commitColorChannels);
    bindNumericScrub(input, [input.closest("label")?.querySelector("span")]);
  }
  for (const input of [elements.customFrameWidth, elements.customFrameHeight]) {
    bindNumericScrub(input, [input.closest("label")?.querySelector("span")]);
  }
  addEventListener("pointerdown", (event) => {
    if (
      elements.colorPickerPopover.hidden
      || elements.colorPickerPopover.contains(event.target)
      || canvas.colorPicker.trigger?.contains(event.target)
    ) return;
    closeColorPicker();
  });

  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !elements.colorPickerPopover.hidden) {
      event.preventDefault();
      closeColorPicker();
      return;
    }
    if (event.target.matches("input, textarea, select, button, [contenteditable]")) return;
    if (event.code === "Space") {
      event.preventDefault();
      setSpacePanPressed(true);
    }
    if (event.key === "Enter" && event.shiftKey && canvas.selection) {
      event.preventDefault();
      if (canvas.selection.targetKind === "text") {
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth,
          { targetKind: "element" },
        );
      } else if (canvas.selection.elementDepth > 0) {
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth - 1,
          { targetKind: "element" },
        );
      }
    } else if (event.key === "Enter" && canvas.selection?.targetKind === "element") {
      const element = elementForSelection();
      const textTargets = selectionTextTargets(element);
      if (textTargets.length === 1) {
        event.preventDefault();
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth,
          { targetKind: "text", targetId: textTargets[0].targetId },
        );
      }
    }
    if (event.key === "Escape" && canvas.selection) {
      event.preventDefault();
      if (canvas.selection.targetKind === "text") {
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth,
          { targetKind: "element" },
        );
      } else if (canvas.selection.elementDepth > 0) {
        selectFromPath(
          canvas.selection.frameId,
          canvas.selection.path,
          canvas.selection.elementDepth - 1,
          { targetKind: "element" },
        );
      } else clearSelection();
    }
    if (event.key.toLowerCase() === "h") document.querySelector('[data-tool="hand"]').click();
    if (event.key.toLowerCase() === "v") document.querySelector('[data-tool="select"]').click();
    if (event.key.toLowerCase() === "d") {
      setInteractionMode(canvas.interactionMode === "edit" ? "interact" : "edit");
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      (event.shiftKey ? redo() : undo()).catch(handleActionError);
    }
  });
  addEventListener("keyup", (event) => {
    if (event.code === "Space") setSpacePanPressed(false);
  });
  addEventListener("message", handleFrameMessage);
  addEventListener("blur", resetInteractionState);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) resetInteractionState();
  });
  addEventListener("resize", () => {
    applyTransform();
    positionColorPicker();
  });
}

bindCanvasPanAndZoom();
bindInspectorDrag();
bindControls();

try {
  setSourceServiceStatus("connecting");
  await loadServerState({ restoreRequestedProject: true });
  fitCanvas();
  connectSourceEvents();
} catch (error) {
  markSourceServiceOffline();
  toast(SOURCE_SERVICE_OFFLINE_MESSAGE);
}
