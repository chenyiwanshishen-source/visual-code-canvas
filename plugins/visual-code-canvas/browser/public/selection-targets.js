export const SELECTION_TARGET_VERSION = 1;

export const PREVIEW_STYLE_PROPERTY_NAMES = Object.freeze([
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
]);

export const ELEMENT_FAMILIES = [
  "document",
  "container",
  "text-container",
  "link",
  "button",
  "form",
  "text-input",
  "choice-control",
  "select",
  "disclosure",
  "status",
  "list",
  "table",
  "image",
  "media",
  "embedded",
  "canvas",
  "custom-element",
  "foreign",
  "svg-container",
  "svg-shape",
  "svg-text",
];

export const TEXT_CAPABLE_ELEMENT_FAMILIES = [
  "container",
  "text-container",
  "link",
  "button",
  "status",
  "list",
  "table",
  "svg-text",
];

export const TEXT_PRESENTATION_PROPERTIES = new Set([
  "textContent",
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

export function runtimePropertiesForRevision(selection, elementId, revision) {
  if (
    !selection
    || selection.elementId !== elementId
    || selection.runtimePropertiesRevision !== revision
  ) return {};
  return selection.runtimeProperties && typeof selection.runtimeProperties === "object"
    ? selection.runtimeProperties
    : {};
}

export function sameRuntimeProperties(left, right) {
  const a = left && typeof left === "object" ? left : {};
  const b = right && typeof right === "object" ? right : {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function runtimeSnapshotMatchesRevision(runtimeRevision, serverRevision) {
  return runtimeRevision != null
    && serverRevision != null
    && runtimeRevision === serverRevision;
}

const TEXT_CONTAINER_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "span", "strong", "em", "small", "mark", "code", "pre",
  "blockquote", "q", "label", "time", "abbr", "b", "i", "u", "s",
  "bdi", "bdo", "cite", "data", "del", "ins", "dfn", "kbd", "samp",
  "var", "ruby", "sub", "sup",
]);

const CONTAINER_TAGS = new Set([
  "main", "header", "nav", "search", "section", "article", "aside",
  "footer", "address", "div", "fieldset", "figure", "figcaption",
]);

const CHOICE_INPUT_TYPES = new Set([
  "checkbox", "radio", "range", "color", "file", "date", "datetime-local",
  "month", "time", "week",
]);

const BUTTON_INPUT_TYPES = new Set(["button", "submit", "reset", "image"]);

export function elementFamilyForTag(tagName, inputType = "") {
  const tag = String(tagName || "").toLowerCase();
  const type = String(inputType || "").toLowerCase();
  if (tag === "html" || tag === "body") return "document";
  if (tag === "a" || tag === "area") return "link";
  if (tag === "button" || (tag === "input" && BUTTON_INPUT_TYPES.has(type))) return "button";
  if (tag === "form") return "form";
  if (tag === "input" && CHOICE_INPUT_TYPES.has(type)) return "choice-control";
  if (tag === "input" || tag === "textarea") return "text-input";
  if (tag === "select" || tag === "option" || tag === "optgroup" || tag === "datalist") return "select";
  if (tag === "details" || tag === "summary" || tag === "dialog") return "disclosure";
  if (tag === "progress" || tag === "meter" || tag === "output") return "status";
  if (["ul", "ol", "menu", "dl", "li", "dt", "dd"].includes(tag)) return "list";
  if (["table", "caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td"].includes(tag)) return "table";
  if (tag === "img" || tag === "picture" || tag === "source") return "image";
  if (tag === "video" || tag === "audio" || tag === "track") return "media";
  if (tag === "iframe" || tag === "object" || tag === "embed") return "embedded";
  if (tag === "canvas") return "canvas";
  if (tag === "svg" || tag === "g" || tag === "symbol" || tag === "defs"
    || tag === "use" || tag === "clippath" || tag === "mask") return "svg-container";
  if (["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"].includes(tag)) return "svg-shape";
  if (tag === "text" || tag === "tspan" || tag === "textpath") return "svg-text";
  if (tag.includes("-") || tag === "slot") return "custom-element";
  if (tag === "math") return "foreign";
  if (TEXT_CONTAINER_TAGS.has(tag)) return "text-container";
  if (CONTAINER_TAGS.has(tag)) return "container";
  return "container";
}

export function targetKindForProperty(property) {
  return TEXT_PRESENTATION_PROPERTIES.has(property) ? "text" : "element";
}

export function textTargetId(ownerElementId, identity = "0") {
  return `${ownerElementId}::text:${identity}`;
}

export function hasTextSelectionTarget(element) {
  if (Array.isArray(element?.selectionTargets?.texts)) {
    return element.selectionTargets.texts.length > 0;
  }
  if (element?.selectionTargets && "text" in element.selectionTargets) {
    return Boolean(element.selectionTargets.text);
  }
  return element?.textValueStart != null;
}

export function propertyAppliesToSelectionTarget(definition, targetKind, elementFamily) {
  if (!definition) return false;
  const allowedKinds = definition.allowedTargetKinds || [targetKindForProperty(definition.property)];
  if (!allowedKinds.includes(targetKind)) return false;
  const allowedFamilies = definition.allowedElementFamilies || ELEMENT_FAMILIES;
  return allowedFamilies.includes(elementFamily);
}

export function readonlySourceMessageMatchesSelection(selection, data) {
  return ["element", "text"].includes(selection?.targetKind)
    && selection.frameId === data?.frameId
    && selection.targetKind === data?.targetKind
    && selection.elementId === data?.elementId
    && selection.targetId === data?.targetId
    && (!selection.runtimeId || selection.runtimeId === data?.runtimeId);
}

function normalizedTextIdentity(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function textSelectionTargets(element) {
  if (Array.isArray(element?.selectionTargets?.texts)) {
    return element.selectionTargets.texts;
  }
  return element?.selectionTargets?.text ? [element.selectionTargets.text] : [];
}

export function rebaseTextSelectionTarget(selection, element) {
  if (
    selection?.targetKind !== "text"
    || !element
    || selection.elementId !== element.id
  ) return null;
  const runtimeRange = selection.runtimeTextRange;
  if (!Number.isInteger(runtimeRange?.directTextIndex)) return null;
  const expectedText = normalizedTextIdentity(runtimeRange.text);
  if (!expectedText) return null;
  const candidates = textSelectionTargets(element).filter((target) => (
    target.directTextIndex === runtimeRange.directTextIndex
    && normalizedTextIdentity(target.text) === expectedText
  ));
  if (candidates.length !== 1) return null;
  const target = candidates[0];
  const path = Array.isArray(selection.path) ? selection.path : [];
  const elementDepth = Number.isInteger(selection.elementDepth)
    ? selection.elementDepth
    : Math.max(0, path.lastIndexOf(selection.elementId));
  return {
    ...selection,
    targetId: target.targetId,
    targetPath: [...path, target.targetId],
    depth: elementDepth + 1,
    elementDepth,
    elementFamily: target.family || selection.elementFamily,
    parentTargetId: target.parentTargetId || selection.elementId,
    ownerElementId: target.ownerElementId || selection.elementId,
    presentationOwnerElementId: target.presentationOwnerElementId || selection.elementId,
    runtimeTextRange: {
      ...runtimeRange,
      targetId: target.targetId,
    },
    runtimeTextRanges: Array.isArray(selection.runtimeTextRanges)
      ? selection.runtimeTextRanges.map((range) => (
          range?.directTextIndex === target.directTextIndex
            ? { ...range, targetId: target.targetId }
            : range
        ))
      : selection.runtimeTextRanges,
  };
}

export function createSelectionTargets({
  elementId,
  parentElementId = null,
  tagName,
  inputType = "",
  hasDirectText = false,
  textNodes = [],
  sourceRange = null,
  textSourceRange = null,
} = {}) {
  const family = elementFamilyForTag(tagName, inputType);
  const element = {
    targetId: elementId,
    kind: "element",
    family,
    parentTargetId: parentElementId,
    ownerElementId: elementId,
    presentationOwnerElementId: elementId,
    sourceRange,
    tagName: String(tagName || "").toLowerCase(),
  };
  const normalizedTextNodes = textNodes.length > 0
    ? textNodes
    : hasDirectText
      ? [{ sourceRange: textSourceRange }]
      : [];
  const texts = TEXT_CAPABLE_ELEMENT_FAMILIES.includes(family)
    ? normalizedTextNodes.map((node, index) => {
      const range = node?.sourceRange || null;
      const identity = range?.start != null && range?.end != null
        ? `${range.start}-${range.end}`
        : String(node?.identity || index);
      return {
        targetId: textTargetId(elementId, identity),
        kind: "text",
        family,
        parentTargetId: elementId,
        ownerElementId: elementId,
        presentationOwnerElementId: elementId,
        sourceRange: range,
        runtimeTextRange: node?.runtimeTextRange || null,
        directTextIndex: Number.isInteger(node?.directTextIndex) ? node.directTextIndex : index,
        sourceKind: node?.sourceKind || null,
        text: node?.text ?? null,
        writable: node?.writable === true,
        tagName: "#text",
      };
    })
    : [];
  return {
    element,
    text: texts.length === 1 ? texts[0] : null,
    texts,
  };
}
