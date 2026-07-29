export const DESIGN_LAYER_PROJECTION_VERSION = 1;

const CONTROL_FAMILIES = new Set([
  "link",
  "button",
  "form",
  "text-input",
  "choice-control",
  "select",
  "disclosure",
  "status",
]);

const FRAME_FAMILIES = new Set([
  "document",
  "container",
  "list",
  "table",
  "embedded",
  "canvas",
  "custom-element",
  "foreign",
]);

const SEMANTIC_LABELS = Object.freeze({
  html: "页面",
  body: "页面内容",
  main: "主内容",
  header: "页头",
  nav: "导航",
  section: "区块",
  article: "内容",
  aside: "侧栏",
  footer: "页尾",
  form: "表单",
  button: "按钮",
  a: "链接",
  input: "输入框",
  textarea: "文本输入",
  select: "选择器",
  img: "图片",
  picture: "图片",
  video: "视频",
  audio: "音频",
  canvas: "画布",
  svg: "图标",
});

const DESIGN_KIND_LABELS = Object.freeze({
  "auto-layout": "自动布局",
  control: "控件",
  frame: "Frame",
  group: "编组",
  icon: "图标",
  image: "图片",
  media: "媒体",
  shape: "形状",
  text: "文字",
});

function normalizedText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function designKindForElement(element) {
  const family = element?.elementFamily || "container";
  const tag = String(element?.tag || "").toLowerCase();
  if (CONTROL_FAMILIES.has(family)) return "control";
  if (family === "image") return "image";
  if (family === "media") return "media";
  if (family === "svg-shape") return "shape";
  if (family === "svg-container") return tag === "svg" ? "icon" : "group";
  if (family === "svg-text") return "text";
  if (element?.layout === "flex" || element?.layout === "grid") return "auto-layout";
  if (FRAME_FAMILIES.has(family)) return "frame";
  return "group";
}

function designLabelForElement(element, node, designKind) {
  const tag = String(element?.tag || node?.tag || "").toLowerCase();
  const runtimeText = normalizedText(node?.text);
  if (designKind === "control" && runtimeText) return runtimeText;
  if (SEMANTIC_LABELS[tag]) return SEMANTIC_LABELS[tag];
  if (designKind === "auto-layout") return "Auto Layout";
  return DESIGN_KIND_LABELS[designKind] || "图层";
}

function projectedNode(node, {
  designKind,
  designLabel,
  designMeta = DESIGN_KIND_LABELS[designKind] || "图层",
  id = `design:${node.targetId || node.id}`,
  parentId = node.parentId ? `design:${node.parentId}` : null,
  depth = node.depth,
  targetId = node.targetId || node.id,
  targetKind = node.targetKind || "element",
  ownerElementId = node.ownerElementId || node.id,
  sourceElementId = node.ownerElementId || node.id,
  projection = "element",
} = {}) {
  const {
    locatorFingerprint: _locatorFingerprint,
    mappingRevision: _mappingRevision,
    selectionTarget: _selectionTarget,
    sourceRange: _sourceRange,
    writeTargets: _writeTargets,
    ...runtimeNode
  } = node;
  return Object.freeze({
    ...runtimeNode,
    id,
    parentId,
    depth,
    targetId,
    targetKind,
    ownerElementId,
    sourceElementId,
    sourceElementIds: Object.freeze([sourceElementId]),
    collapsedSourceElementIds: Object.freeze([]),
    designKind,
    designLabel,
    designMeta,
    projection,
    projectionVersion: DESIGN_LAYER_PROJECTION_VERSION,
  });
}

export function projectDesignLayers({
  sourceLayerNodes = [],
  sourceElements = [],
} = {}) {
  const elementById = new Map(sourceElements.map((element) => [element.id, element]));
  const textNodesByOwner = new Map();
  const childElementCount = new Map();

  for (const node of sourceLayerNodes) {
    if (node.targetKind === "text") {
      const ownerId = node.ownerElementId;
      const textNodes = textNodesByOwner.get(ownerId) || [];
      textNodes.push(node);
      textNodesByOwner.set(ownerId, textNodes);
      continue;
    }
    if (node.parentId) {
      childElementCount.set(node.parentId, (childElementCount.get(node.parentId) || 0) + 1);
    }
  }

  const mergedTextTargetIds = new Set();
  const result = [];
  for (const node of sourceLayerNodes) {
    if (node.targetKind === "text") {
      if (mergedTextTargetIds.has(node.targetId || node.id)) continue;
      result.push(projectedNode(node, {
        designKind: "text",
        designLabel: normalizedText(node.text) || "文字",
        projection: "text-target",
      }));
      continue;
    }

    const element = elementById.get(node.ownerElementId || node.id) || null;
    const directTextNodes = textNodesByOwner.get(node.id) || [];
    const mergeAsText = element?.elementFamily === "text-container"
      && directTextNodes.length === 1
      && (childElementCount.get(node.id) || 0) === 0
      && (element?.children?.length || 0) === 0
      && element?.layout === "flow";

    if (mergeAsText) {
      const textNode = directTextNodes[0];
      mergedTextTargetIds.add(textNode.targetId || textNode.id);
      result.push(projectedNode(textNode, {
        id: `design:${textNode.targetId || textNode.id}`,
        parentId: node.parentId ? `design:${node.parentId}` : null,
        depth: node.depth,
        designKind: "text",
        designLabel: normalizedText(textNode.text || node.text) || "文字",
        sourceElementId: node.id,
        projection: "merged-text-container",
      }));
      continue;
    }

    const designKind = designKindForElement(element);
    result.push(projectedNode(node, {
      designKind,
      designLabel: designLabelForElement(element, node, designKind),
      projection: "element",
    }));
  }

  return Object.freeze(result);
}
