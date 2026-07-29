import assert from "node:assert/strict";
import {
  DESIGN_LAYER_PROJECTION_VERSION,
  projectDesignLayers,
} from "../browser/public/design-layer-projection.js";

const sourceElements = [
  { id: "root", tag: "div", elementFamily: "container", layout: "flex", children: ["heading", "button", "mixed"] },
  { id: "heading", tag: "h4", elementFamily: "text-container", layout: "flow", children: [] },
  { id: "button", tag: "button", elementFamily: "button", layout: "flex", children: [] },
  { id: "mixed", tag: "span", elementFamily: "text-container", layout: "flow", children: ["strong"] },
  { id: "strong", tag: "strong", elementFamily: "text-container", layout: "flow", children: [] },
  { id: "multiple", tag: "p", elementFamily: "text-container", layout: "flow", children: [] },
  { id: "dynamic", tag: "h3", elementFamily: "text-container", layout: "flow", children: [] },
  { id: "wrapper", tag: "div", elementFamily: "container", layout: "flow", children: [] },
];

const sourceLayerNodes = [
  { id: "root", targetId: "root", targetKind: "element", ownerElementId: "root", parentId: null, depth: 0, tag: "div" },
  { id: "heading", targetId: "heading", targetKind: "element", ownerElementId: "heading", parentId: "root", depth: 1, tag: "h4", text: "1,879" },
  { id: "heading::text:0", targetId: "heading::text:0", targetKind: "text", ownerElementId: "heading", parentId: "heading", depth: 2, tag: "#text", text: "1,879" },
  { id: "button", targetId: "button", targetKind: "element", ownerElementId: "button", parentId: "root", depth: 1, tag: "button", text: "保存" },
  { id: "button::text:0", targetId: "button::text:0", targetKind: "text", ownerElementId: "button", parentId: "button", depth: 2, tag: "#text", text: "保存" },
  { id: "mixed", targetId: "mixed", targetKind: "element", ownerElementId: "mixed", parentId: "root", depth: 1, tag: "span", text: "重点说明" },
  { id: "mixed::text:0", targetId: "mixed::text:0", targetKind: "text", ownerElementId: "mixed", parentId: "mixed", depth: 2, tag: "#text", text: "说明" },
  { id: "strong", targetId: "strong", targetKind: "element", ownerElementId: "strong", parentId: "mixed", depth: 2, tag: "strong", text: "重点" },
  { id: "strong::text:0", targetId: "strong::text:0", targetKind: "text", ownerElementId: "strong", parentId: "strong", depth: 3, tag: "#text", text: "重点" },
  { id: "multiple", targetId: "multiple", targetKind: "element", ownerElementId: "multiple", parentId: "root", depth: 1, tag: "p", text: "前后" },
  { id: "multiple::text:0", targetId: "multiple::text:0", targetKind: "text", ownerElementId: "multiple", parentId: "multiple", depth: 2, tag: "#text", text: "前" },
  { id: "multiple::text:1", targetId: "multiple::text:1", targetKind: "text", ownerElementId: "multiple", parentId: "multiple", depth: 2, tag: "#text", text: "后" },
  { id: "dynamic", targetId: "dynamic", targetKind: "element", ownerElementId: "dynamic", parentId: "root", depth: 1, tag: "h3", text: "运行时", selectionTarget: { unsafe: true }, sourceRange: { start: 1, end: 2 }, writeTargets: ["unsafe"] },
  { id: "wrapper", targetId: "wrapper", targetKind: "element", ownerElementId: "wrapper", parentId: "root", depth: 1, tag: "div", text: "" },
];

const sourceSnapshot = JSON.stringify(sourceLayerNodes);
const projected = projectDesignLayers({ sourceLayerNodes, sourceElements });

assert.equal(DESIGN_LAYER_PROJECTION_VERSION, 1);
assert.equal(JSON.stringify(sourceLayerNodes), sourceSnapshot);
assert.equal(Object.isFrozen(projected), true);

const root = projected.find((node) => node.targetId === "root");
assert.equal(root.designKind, "auto-layout");
assert.equal(root.designLabel, "Auto Layout");

assert.equal(projected.some((node) => node.targetId === "heading"), false);
const heading = projected.find((node) => node.targetId === "heading::text:0");
assert.equal(heading.projection, "merged-text-container");
assert.equal(heading.designKind, "text");
assert.equal(heading.designLabel, "1,879");
assert.equal(heading.id, "design:heading::text:0");
assert.equal(heading.parentId, "design:root");
assert.equal(heading.depth, 1);
assert.equal(heading.ownerElementId, "heading");

const button = projected.find((node) => node.targetId === "button");
assert.equal(button.designKind, "control");
assert.equal(button.designLabel, "保存");
assert.ok(projected.some((node) => node.targetId === "button::text:0"));

assert.ok(projected.some((node) => node.targetId === "mixed"));
assert.ok(projected.some((node) => node.targetId === "mixed::text:0"));
assert.equal(projected.some((node) => node.targetId === "strong"), false);
assert.ok(projected.some((node) => (
  node.targetId === "strong::text:0"
  && node.parentId === "design:mixed"
  && node.depth === 2
)));
assert.ok(projected.some((node) => node.targetId === "multiple"));
assert.ok(projected.some((node) => node.targetId === "multiple::text:0"));
assert.ok(projected.some((node) => node.targetId === "multiple::text:1"));
assert.ok(projected.some((node) => node.targetId === "dynamic"));
assert.ok(projected.some((node) => node.targetId === "wrapper"));
assert.equal(projected.some((node) => (
  "selectionTarget" in node
  || "sourceRange" in node
  || "writeTargets" in node
  || "mappingRevision" in node
  || "locatorFingerprint" in node
)), false);

console.log(JSON.stringify({
  ok: true,
  protocol: `DesignLayerProjection/v${DESIGN_LAYER_PROJECTION_VERSION}`,
  checks: [
    "source-tree-immutable",
    "flex-grid-auto-layout-classification",
    "pure-text-container-single-text-projection",
    "control-keeps-element-and-text-child",
    "mixed-children-preserve-source-owners",
    "multiple-and-dynamic-text-fail-closed",
    "wrapper-preserved-without-pass-through-proof",
    "projection-carries-no-write-payload",
    "merged-text-parent-depth-rebase",
  ],
}, null, 2));
