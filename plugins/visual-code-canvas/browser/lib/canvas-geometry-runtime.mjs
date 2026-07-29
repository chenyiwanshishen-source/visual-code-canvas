export function geometryGapPairs(rects, vertical) {
  const pairs = [];
  for (let index = 0; index < rects.length; index += 1) {
    const before = rects[index];
    const candidates = rects.slice(index + 1).map((rect, offset) => ({ rect, index: index + offset + 1 }))
      .filter(({ rect: after }) => vertical
        ? after.top >= before.bottom && Math.min(before.right, after.right) > Math.max(before.left, after.left)
        : after.left >= before.right && Math.min(before.bottom, after.bottom) > Math.max(before.top, after.top));
    candidates.sort((left, right) => vertical ? left.rect.top - right.rect.top : left.rect.left - right.rect.left);
    if (candidates[0]) pairs.push([index, candidates[0].index]);
  }
  return pairs;
}

export function geometryRectDelta(actual, expected) {
  if (!actual || !expected) return Number.POSITIVE_INFINITY;
  return Math.max(...["left", "top", "right", "bottom", "width", "height"].map((property) => (
    Math.abs(Number(actual[property]) - Number(expected[property]))
  )));
}

export function geometryModifierState(event = {}) {
  return {
    measurePressed: Boolean(event.altKey),
    nestedMeasurePressed: Boolean(event.altKey && (event.metaKey || event.ctrlKey)),
  };
}

function createVccCanvasGeometry({ selector, resolveSelection, interactionMode }) {
  const root = document.createElement("div");
  root.dataset.vccGeometryRoot = "true";
  root.setAttribute("aria-hidden", "true");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483646",
    pointerEvents: "none",
    overflow: "hidden",
  });

  const propertyLayers = [];
  const measurementLayers = [];
  const selectedBox = layer("box", false, true);
  const dimensionBadge = layer("badge", false, true);
  const selectionHandles = ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => {
    const node = layer("handle", false, true);
    node.dataset.vccGeometryHandle = corner;
    Object.assign(node.style, {
      width: "8px",
      height: "8px",
      border: "1.5px solid #2563eb",
      borderRadius: "1px",
      background: "#fff",
      transform: "translate(-50%, -50%)",
    });
    return node;
  });
  let selectedElement = null;
  let selectedIdentity = null;
  let focusedProperty = null;
  let lastPointer = null;
  let measurePressed = false;
  let nestedMeasurePressed = false;
  let frameRequest = null;
  let mutationObserver = null;
  let resizeObserver = null;

  function directTextNodes(element) {
    return [...(element?.childNodes || [])].filter((node) => (
      node.nodeType === 3 && String(node.nodeValue || "").trim().length > 0
    ));
  }

  function textRangeRect(element, identity) {
    if (!element || identity?.targetKind !== "text") return null;
    const runtimeRange = identity.runtimeTextRange || null;
    const directTextIndex = Number.isInteger(runtimeRange?.directTextIndex)
      ? runtimeRange.directTextIndex
      : Number.isInteger(identity.directTextIndex) ? identity.directTextIndex : null;
    if (directTextIndex == null) return null;
    const textNode = directTextNodes(element)[directTextIndex] || null;
    if (!textNode) return null;
    const rawText = String(textNode.nodeValue || "");
    const defaultStart = rawText.length - rawText.trimStart().length;
    const defaultEnd = rawText.length - (rawText.length - rawText.trimEnd().length);
    const startOffset = Math.max(0, Math.min(
      rawText.length,
      Number.isInteger(runtimeRange?.startOffset) ? runtimeRange.startOffset : defaultStart,
    ));
    const endOffset = Math.max(startOffset, Math.min(
      rawText.length,
      Number.isInteger(runtimeRange?.endOffset) ? runtimeRange.endOffset : defaultEnd,
    ));
    if (endOffset <= startOffset) return null;
    const range = document.createRange();
    range.setStart(textNode, startOffset);
    range.setEnd(textNode, endOffset);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    range.detach?.();
    if (!rects.length) return null;
    const left = Math.min(...rects.map((rect) => rect.left));
    const top = Math.min(...rects.map((rect) => rect.top));
    const right = Math.max(...rects.map((rect) => rect.right));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }

  function selectedRect() {
    return textRangeRect(selectedElement, selectedIdentity)
      || selectedElement?.getBoundingClientRect?.()
      || null;
  }

  function layer(kind, measurement = false, persistent = false) {
    const node = document.createElement("div");
    node.dataset.vccGeometry = kind;
    Object.assign(node.style, {
      position: "fixed",
      display: "none",
      pointerEvents: "none",
      boxSizing: "border-box",
      color: measurement ? "#b42318" : "#4338ca",
      font: "600 10px/1.2 Inter, ui-sans-serif, system-ui, sans-serif",
    });
    root.append(node);
    if (!persistent) (measurement ? measurementLayers : propertyLayers).push(node);
    return node;
  }

  function badge(text, x, y, measurement = false) {
    const node = layer("value", measurement);
    node.textContent = text;
    Object.assign(node.style, {
      display: "block",
      left: Math.round(x) + "px",
      top: Math.round(y) + "px",
      padding: "3px 5px",
      borderRadius: "4px",
      color: "#fff",
      background: measurement ? "#d92d20" : "#4f46e5",
      boxShadow: "0 1px 2px rgba(15,23,42,.18)",
      whiteSpace: "nowrap",
      transform: "translate(-50%, -50%)",
    });
    return node;
  }

  function rectLayer(rect, color, border = "none") {
    const node = layer("range");
    Object.assign(node.style, {
      display: rect.width > 0 && rect.height > 0 ? "block" : "none",
      left: rect.left + "px",
      top: rect.top + "px",
      width: Math.max(0, rect.width) + "px",
      height: Math.max(0, rect.height) + "px",
      background: color,
      border,
    });
    return node;
  }

  function clear(nodes) {
    while (nodes.length) nodes.pop()?.remove();
  }

  function hideSelectionLayers() {
    selectedBox.style.display = "none";
    dimensionBadge.style.display = "none";
    for (const handle of selectionHandles) handle.style.display = "none";
  }

  function showSelectionHandles(rect) {
    const points = [
      [rect.left, rect.top],
      [rect.right, rect.top],
      [rect.right, rect.bottom],
      [rect.left, rect.bottom],
    ];
    selectionHandles.forEach((handle, index) => {
      Object.assign(handle.style, {
        display: "block",
        left: points[index][0] + "px",
        top: points[index][1] + "px",
      });
    });
  }

  function number(value) {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function labelNumber(value) {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function showBand(rect, side, size, color, value) {
    if (size <= 0) return;
    const band = side === "top"
      ? { left: rect.left, top: rect.top, width: rect.width, height: size }
      : side === "right"
        ? { left: rect.right - size, top: rect.top, width: size, height: rect.height }
        : side === "bottom"
          ? { left: rect.left, top: rect.bottom - size, width: rect.width, height: size }
          : { left: rect.left, top: rect.top, width: size, height: rect.height };
    rectLayer(band, color);
    const x = side === "left" || side === "right" ? band.left + band.width / 2 : rect.left + rect.width / 2;
    const y = side === "top" || side === "bottom" ? band.top + band.height / 2 : rect.top + rect.height / 2;
    badge(labelNumber(value), x, y);
  }

  function showSpacing(rect, computed) {
    const paddingProperty = focusedProperty?.startsWith("padding");
    const marginProperty = focusedProperty?.startsWith("margin");
    if (!paddingProperty && !marginProperty) return;
    const prefix = paddingProperty ? "padding" : "margin";
    const sides = focusedProperty === prefix
      ? ["top", "right", "bottom", "left"]
      : [focusedProperty.slice(prefix.length).toLowerCase()];
    for (const side of sides) {
      const cssName = prefix + side[0].toUpperCase() + side.slice(1);
      const size = number(computed[cssName]);
      if (paddingProperty) {
        showBand(rect, side, size, "rgba(167,139,250,.32)", size);
      } else {
        const distance = Math.abs(size);
        const negative = size < 0;
        const outer = side === "top"
          ? { left: rect.left, top: negative ? rect.top : rect.top - distance, width: rect.width, height: distance }
          : side === "right"
            ? { left: negative ? rect.right - distance : rect.right, top: rect.top, width: distance, height: rect.height }
            : side === "bottom"
              ? { left: rect.left, top: negative ? rect.bottom - distance : rect.bottom, width: rect.width, height: distance }
              : { left: negative ? rect.left : rect.left - distance, top: rect.top, width: distance, height: rect.height };
        rectLayer(outer, negative ? "rgba(239,68,68,.24)" : "rgba(251,146,60,.26)");
        badge(labelNumber(size), outer.left + outer.width / 2, outer.top + outer.height / 2);
      }
    }
  }

  function visibleChildren(element) {
    return [...element.children].filter((child) => {
      const rect = child.getBoundingClientRect();
      const style = getComputedStyle(child);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    });
  }

  function showGapAxis(children, vertical, value) {
    const rects = children.map((child) => child.getBoundingClientRect());
    for (const [beforeIndex, afterIndex] of geometryGapPairs(rects, vertical)) {
      const before = rects[beforeIndex];
      const after = rects[afterIndex];
      const gapRect = vertical
        ? {
            left: Math.max(before.left, after.left),
            top: before.bottom,
            width: Math.max(1, Math.min(before.right, after.right) - Math.max(before.left, after.left)),
            height: Math.max(0, after.top - before.bottom),
          }
        : {
            left: before.right,
            top: Math.max(before.top, after.top),
            width: Math.max(0, after.left - before.right),
            height: Math.max(1, Math.min(before.bottom, after.bottom) - Math.max(before.top, after.top)),
          };
      rectLayer(gapRect, "rgba(236,72,153,.22)", "1px solid rgba(219,39,119,.45)");
      badge(labelNumber(value), gapRect.left + gapRect.width / 2, gapRect.top + gapRect.height / 2);
    }
  }

  function showGap(element, computed) {
    if (!["gap", "rowGap", "columnGap"].includes(focusedProperty)) return;
    const children = visibleChildren(element);
    if (children.length < 2) return;
    const grid = computed.display.includes("grid");
    if (focusedProperty !== "columnGap" && (grid || focusedProperty === "rowGap" || computed.flexDirection === "column")) {
      showGapAxis(children, true, number(computed.rowGap));
    }
    if (focusedProperty !== "rowGap" && (grid || focusedProperty === "columnGap" || computed.flexDirection !== "column")) {
      showGapAxis(children, false, number(computed.columnGap));
    }
  }

  function showRadius(rect, computed) {
    if (focusedProperty !== "borderRadius") return;
    const value = number(computed.borderTopLeftRadius);
    const marker = layer("radius");
    Object.assign(marker.style, {
      display: "block",
      left: rect.left + "px",
      top: rect.top + "px",
      width: Math.min(rect.width, Math.max(16, value * 2)) + "px",
      height: Math.min(rect.height, Math.max(16, value * 2)) + "px",
      borderTop: "2px solid #7c3aed",
      borderLeft: "2px solid #7c3aed",
      borderTopLeftRadius: value + "px",
    });
    badge(labelNumber(value), rect.left + Math.max(12, value), rect.top + Math.max(12, value));
  }

  function line(x, y, width, height) {
    const node = layer("measure-line", true);
    Object.assign(node.style, {
      display: "block",
      left: Math.round(x) + "px",
      top: Math.round(y) + "px",
      width: Math.max(1, Math.round(width)) + "px",
      height: Math.max(1, Math.round(height)) + "px",
      background: "#d92d20",
    });
  }

  function measurementTarget(target) {
    let candidate = target?.closest?.(selector) || null;
    if (!candidate || candidate === selectedElement || candidate.contains(selectedElement)) return null;
    if (nestedMeasurePressed) return candidate;
    const selectedParent = selectedElement?.parentElement?.closest?.(selector) || null;
    while (candidate?.parentElement && candidate.parentElement.closest?.(selector) !== selectedParent) {
      const parent = candidate.parentElement.closest?.(selector) || null;
      if (!parent || parent === selectedElement || parent.contains(selectedElement)) break;
      candidate = parent;
    }
    return candidate;
  }

  function showMeasurement(target) {
    clear(measurementLayers);
    if (!measurePressed || !selectedElement || !target || interactionMode() !== "edit") return;
    const a = selectedRect();
    const b = target.getBoundingClientRect();
    if (!a) return;
    const horizontal = b.left >= a.right
      ? { start: a.right, end: b.left }
      : a.left >= b.right ? { start: b.right, end: a.left } : null;
    const vertical = b.top >= a.bottom
      ? { start: a.bottom, end: b.top }
      : a.top >= b.bottom ? { start: b.bottom, end: a.top } : null;
    if (horizontal) {
      const y = Math.max(Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)) || (a.top + b.top) / 2;
      line(horizontal.start, y, horizontal.end - horizontal.start, 1);
      badge(labelNumber(horizontal.end - horizontal.start), (horizontal.start + horizontal.end) / 2, y, true);
    }
    if (vertical) {
      const x = Math.max(Math.max(a.left, b.left), Math.min(a.right, b.right)) || (a.left + b.left) / 2;
      line(x, vertical.start, 1, vertical.end - vertical.start);
      badge(labelNumber(vertical.end - vertical.start), x, (vertical.start + vertical.end) / 2, true);
    }
  }

  function render() {
    frameRequest = null;
    clear(propertyLayers);
    if (!selectedElement?.isConnected || interactionMode() !== "edit") {
      hideSelectionLayers();
      clear(measurementLayers);
      return;
    }
    const rect = selectedRect();
    if (!rect) {
      hideSelectionLayers();
      return;
    }
    if (rect.width <= 0 || rect.height <= 0) {
      hideSelectionLayers();
      return;
    }
    Object.assign(selectedBox.style, {
      display: "block",
      left: rect.left + "px",
      top: rect.top + "px",
      width: rect.width + "px",
      height: rect.height + "px",
      border: "1.5px solid #2563eb",
      background: "transparent",
    });
    selectedBox.dataset.vccGeometryTarget = selectedIdentity?.targetKind === "text" ? "text" : "element";
    showSelectionHandles(rect);
    dimensionBadge.textContent = labelNumber(rect.width) + " × " + labelNumber(rect.height);
    Object.assign(dimensionBadge.style, {
      display: "block",
      left: (rect.left + rect.width / 2) + "px",
      top: Math.min(innerHeight - 12, rect.bottom + 12) + "px",
      padding: "3px 5px",
      borderRadius: "4px",
      color: "#fff",
      background: "#2563eb",
      transform: "translate(-50%, -50%)",
      whiteSpace: "nowrap",
    });
    const computed = getComputedStyle(selectedElement);
    showSpacing(rect, computed);
    showGap(selectedElement, computed);
    showRadius(rect, computed);
    if (measurePressed && lastPointer) showMeasurement(measurementTarget(lastPointer.target));
  }

  function schedule() {
    if (frameRequest == null) frameRequest = requestAnimationFrame(render);
  }

  function setSelection(identity) {
    selectedIdentity = identity || null;
    selectedElement = selectedIdentity ? resolveSelection(selectedIdentity) : null;
    focusedProperty = null;
    clear(measurementLayers);
    schedule();
  }

  function setProperty(property) {
    focusedProperty = property || null;
    schedule();
  }

  function snapshotRect(node) {
    if (!node?.isConnected || node.style.display === "none") return null;
    const rect = node.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      text: node.textContent || "",
      kind: node.dataset.vccGeometry || null,
    };
  }

  function debugSnapshot() {
    const rect = selectedRect();
    return {
      selected: selectedElement?.isConnected ? snapshotRect(selectedElement) : null,
      selectionTarget: selectedIdentity?.targetKind || "element",
      selectionRect: rect ? {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      } : null,
      selectedBox: snapshotRect(selectedBox),
      dimensionBadge: snapshotRect(dimensionBadge),
      selectionHandles: selectionHandles.map(snapshotRect).filter(Boolean),
      focusedProperty,
      measurePressed,
      nestedMeasurePressed,
      propertyLayers: propertyLayers.map(snapshotRect).filter(Boolean),
      measurementLayers: measurementLayers.map(snapshotRect).filter(Boolean),
    };
  }

  addEventListener("scroll", schedule, true);
  addEventListener("resize", schedule);
  document.addEventListener("pointermove", (event) => {
    lastPointer = event;
    if (measurePressed) showMeasurement(measurementTarget(event.target));
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!["Alt", "Meta", "Control"].includes(event.key) || !event.altKey) return;
    ({ measurePressed, nestedMeasurePressed } = geometryModifierState(event));
    if (lastPointer) showMeasurement(measurementTarget(lastPointer.target));
  }, true);
  document.addEventListener("keyup", (event) => {
    if (event.key !== "Alt" && event.key !== "Meta" && event.key !== "Control") return;
    ({ measurePressed, nestedMeasurePressed } = geometryModifierState(event));
    if (!measurePressed) clear(measurementLayers);
  }, true);
  addEventListener("blur", () => {
    measurePressed = false;
    nestedMeasurePressed = false;
    clear(measurementLayers);
  });
  document.fonts?.addEventListener?.("loadingdone", schedule);
  document.fonts?.ready?.then(schedule).catch(() => {});

  function startGeometryObservers() {
    const observationRoot = document.documentElement || document.body;
    if (!observationRoot) return false;
    if (!root.isConnected) observationRoot.append(root);
    if (!mutationObserver) {
      mutationObserver = new MutationObserver((mutations) => {
        if (mutations.some((mutation) => mutation.type === "childList" && !root.contains(mutation.target))) schedule();
      });
      mutationObserver.observe(observationRoot, {
        childList: true,
        subtree: true,
      });
    }
    if (globalThis.ResizeObserver && !resizeObserver) {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(observationRoot);
    }
    schedule();
    return true;
  }

  if (!startGeometryObservers()) {
    addEventListener("DOMContentLoaded", startGeometryObservers, { once: true });
  }

  return { setSelection, setProperty, refresh: schedule, debugSnapshot };
}

export function canvasGeometryRuntimeSource() {
  return `const geometryGapPairs = ${geometryGapPairs.toString()};\nconst geometryRectDelta = ${geometryRectDelta.toString()};\nconst geometryModifierState = ${geometryModifierState.toString()};\nconst createVccCanvasGeometry = ${createVccCanvasGeometry.toString()};`;
}
