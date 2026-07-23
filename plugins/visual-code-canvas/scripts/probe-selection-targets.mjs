import {
  buildPropertyCoverageReport,
  publicStyleDefinitionsFromRegistry,
} from "../browser/lib/property-protocol.mjs";
import { parseLiveSourceModel } from "../browser/lib/source-model.mjs";
import {
  createSelectionTargets,
  elementFamilyForTag,
  hasTextSelectionTarget,
  propertyAppliesToSelectionTarget,
  textTargetId,
} from "../browser/public/selection-targets.js";
import { verifySelectionTargetForUpdate } from "../browser/server.mjs";

const familyCases = new Map([
  [["button", ""], "button"],
  [["input", "submit"], "button"],
  [["input", "checkbox"], "choice-control"],
  [["input", "text"], "text-input"],
  [["a", ""], "link"],
  [["h2", ""], "text-container"],
  [["path", ""], "svg-shape"],
  [["text", ""], "svg-text"],
  [["canvas", ""], "canvas"],
  [["my-card", ""], "custom-element"],
]);

for (const [[tag, type], expected] of familyCases) {
  const actual = elementFamilyForTag(tag, type);
  if (actual !== expected) {
    throw new Error(`Expected ${tag}[type=${type}] to map to ${expected}, received ${actual}.`);
  }
}

const buttonTargets = createSelectionTargets({
  elementId: "save",
  parentElementId: "actions",
  tagName: "button",
  hasDirectText: true,
  sourceRange: { start: 10, end: 20 },
  textSourceRange: { start: 21, end: 25 },
});
if (
  buttonTargets.element.targetId !== "save"
  || buttonTargets.element.parentTargetId !== "actions"
  || buttonTargets.text?.targetId !== textTargetId("save", "21-25")
  || buttonTargets.text?.parentTargetId !== "save"
  || buttonTargets.text?.presentationOwnerElementId !== "save"
) {
  throw new Error("Button element and virtual text targets must keep separate stable identities and one presentation owner.");
}

const inputTargets = createSelectionTargets({
  elementId: "email",
  tagName: "input",
  inputType: "text",
  hasDirectText: true,
});
if (inputTargets.text !== null) {
  throw new Error("Replaced form controls must not create a virtual TextTarget.");
}

const source = `export function Example() {
  return (
    <section className="flex gap-4 bg-white">
      <button className="px-4 py-2 rounded-lg bg-blue-600 text-white font-semibold">Save</button>
      <a href="/docs" target="_self" className="text-sm text-blue-600">Docs</a>
    </section>
  );
}
`;
const model = parseLiveSourceModel(source, {
  relativePath: "src/Example.tsx",
  mappingRevision: 3,
});
const button = model.elements.find((element) => element.tag === "button");
const link = model.elements.find((element) => element.tag === "a");
if (
  !button?.selectionTargets?.text
  || button.selectionTargets.element.family !== "button"
  || button.selectionTargets.text.ownerElementId !== button.id
  || !link?.selectionTargets?.text
  || link.selectionTargets.element.family !== "link"
) {
  throw new Error("Live source analysis must emit element and text SelectionTarget metadata.");
}

const nestedModel = parseLiveSourceModel(`export function Nested() {
  return (
    <div className="p-4">
      <span className="text-sm">Nested</span>
    </div>
  );
}
`, {
  relativePath: "src/Nested.tsx",
  mappingRevision: 4,
});
const nestedParent = nestedModel.elements.find((element) => element.tag === "div");
const nestedTextOwner = nestedModel.elements.find((element) => element.tag === "span");
if (
  hasTextSelectionTarget(nestedParent)
  || nestedParent?.selectionTargets?.texts?.length !== 0
  || !hasTextSelectionTarget(nestedTextOwner)
  || nestedTextOwner?.selectionTargets?.texts?.length !== 1
) {
  throw new Error("A parent with nested-only children must not fabricate a TextTarget from descendant text.");
}

const mixedModel = parseLiveSourceModel(`export function Mixed() {
  return <p className="text-sm">Before <strong className="font-bold">Strong</strong> After</p>;
}
`, {
  relativePath: "src/Mixed.tsx",
  mappingRevision: 5,
});
const mixedParent = mixedModel.elements.find((element) => element.tag === "p");
const mixedTargets = mixedParent?.selectionTargets?.texts || [];
if (
  mixedTargets.length !== 2
  || mixedTargets[0].targetId === mixedTargets[1].targetId
  || mixedTargets[0].directTextIndex !== 0
  || mixedTargets[1].directTextIndex !== 1
  || mixedTargets.some((target) => target.writable || target.sourceRange?.start == null || target.sourceRange?.end == null)
) {
  throw new Error("Distinct direct text children must keep separate read-only target identities and source ranges.");
}

const dynamicModel = parseLiveSourceModel(`export function Dynamic({ label }) {
  return <p className="text-sm">{label}</p>;
}
`, {
  relativePath: "src/Dynamic.tsx",
  mappingRevision: 6,
});
const dynamicTextOwner = dynamicModel.elements.find((element) => element.tag === "p");
if (
  hasTextSelectionTarget(dynamicTextOwner)
  || dynamicTextOwner?.selectionTargets?.texts?.length !== 0
) {
  throw new Error("Unresolved runtime expressions must remain ElementTarget context and must not create a TextTarget.");
}

const definitions = publicStyleDefinitionsFromRegistry();
const buttonElementProperties = Object.keys(button.properties).filter((property) => (
  propertyAppliesToSelectionTarget(definitions[property], "element", "button")
));
const buttonTextProperties = Object.keys(button.properties).filter((property) => (
  propertyAppliesToSelectionTarget(definitions[property], "text", "button")
));
if (
  buttonElementProperties.includes("textContent")
  || buttonElementProperties.includes("fontWeight")
  || !buttonElementProperties.includes("backgroundColor")
  || !buttonTextProperties.includes("textContent")
  || !buttonTextProperties.includes("fontWeight")
  || buttonTextProperties.includes("backgroundColor")
  || buttonTextProperties.includes("paddingLeft")
) {
  throw new Error("Inspector property applicability must isolate element and text targets.");
}

const validTextTarget = button.selectionTargets.texts[0];
verifySelectionTargetForUpdate(button, {
  property: "fontWeight",
  selectionTarget: {
    version: 1,
    targetId: validTextTarget.targetId,
    targetKind: validTextTarget.kind,
    elementFamily: validTextTarget.family,
    ownerElementId: validTextTarget.ownerElementId,
    presentationOwnerElementId: validTextTarget.presentationOwnerElementId,
    sourceRange: validTextTarget.sourceRange,
    directTextIndex: validTextTarget.directTextIndex,
    runtimeTextRange: {
      runtimeTextId: "frame-1:runtime:1:text:0",
      directTextIndex: validTextTarget.directTextIndex,
      textNodeIndex: 0,
      startOffset: 0,
      endOffset: 4,
      text: "Save",
    },
  },
});
let targetMismatchRejected = false;
try {
  verifySelectionTargetForUpdate(button, {
    property: "fontWeight",
    selectionTarget: {
      version: 1,
      targetId: button.selectionTargets.element.targetId,
      targetKind: "element",
      elementFamily: button.selectionTargets.element.family,
      ownerElementId: button.id,
      presentationOwnerElementId: button.id,
      sourceRange: button.selectionTargets.element.sourceRange,
    },
  });
} catch (error) {
  targetMismatchRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED";
}
if (!targetMismatchRejected) {
  throw new Error("The source service must reject a text property submitted with an ElementTarget identity.");
}
let missingTargetRejected = false;
try {
  verifySelectionTargetForUpdate(button, { property: "fontWeight" });
} catch (error) {
  missingTargetRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED";
}
if (!missingTargetRejected) {
  throw new Error("The source service must reject a text property without SelectionTarget evidence.");
}
let missingRuntimeRangeRejected = false;
try {
  verifySelectionTargetForUpdate(button, {
    property: "fontWeight",
    selectionTarget: {
      version: 1,
      targetId: validTextTarget.targetId,
      targetKind: validTextTarget.kind,
      elementFamily: validTextTarget.family,
      ownerElementId: validTextTarget.ownerElementId,
      presentationOwnerElementId: validTextTarget.presentationOwnerElementId,
      sourceRange: validTextTarget.sourceRange,
      directTextIndex: validTextTarget.directTextIndex,
      runtimeTextRange: null,
    },
  });
} catch (error) {
  missingRuntimeRangeRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED";
}
if (!missingRuntimeRangeRejected) {
  throw new Error("The source service must reject a TextTarget without a runtime text range.");
}
let runtimeRangeMismatchRejected = false;
try {
  verifySelectionTargetForUpdate(button, {
    property: "fontWeight",
    selectionTarget: {
      version: 1,
      targetId: validTextTarget.targetId,
      targetKind: validTextTarget.kind,
      elementFamily: validTextTarget.family,
      ownerElementId: validTextTarget.ownerElementId,
      presentationOwnerElementId: validTextTarget.presentationOwnerElementId,
      sourceRange: validTextTarget.sourceRange,
      directTextIndex: validTextTarget.directTextIndex,
      runtimeTextRange: {
        runtimeTextId: "frame-1:runtime:1:text:1",
        directTextIndex: validTextTarget.directTextIndex + 1,
        textNodeIndex: 1,
        startOffset: 0,
        endOffset: 4,
        text: "Save",
      },
    },
  });
} catch (error) {
  runtimeRangeMismatchRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED";
}
if (!runtimeRangeMismatchRejected) {
  throw new Error("The source service must reject a TextTarget whose runtime range points to another direct text node.");
}

const linkElementProperties = Object.keys(link.properties).filter((property) => (
  propertyAppliesToSelectionTarget(definitions[property], "element", "link")
));
const linkTextProperties = Object.keys(link.properties).filter((property) => (
  propertyAppliesToSelectionTarget(definitions[property], "text", "link")
));
if (
  !linkElementProperties.includes("href")
  || !linkElementProperties.includes("target")
  || linkTextProperties.includes("href")
  || linkTextProperties.includes("target")
) {
  throw new Error("Link semantics must stay on ElementTarget while typography stays on TextTarget.");
}

const coverage = buildPropertyCoverageReport({
  mode: "live",
  elements: model.elements,
  fileCount: 1,
});
if (
  coverage.boundary.supportUnits.some((unit) => !["element", "text"].includes(unit.selectionTargetKind))
  || !coverage.boundary.supportUnits.some((unit) => (
    unit.property === "fontWeight" && unit.selectionTargetKind === "text"
  ))
  || !coverage.boundary.supportUnits.some((unit) => (
    unit.property === "backgroundColor" && unit.selectionTargetKind === "element"
  ))
) {
  throw new Error("Coverage support units must include the selection-target-kind dimension.");
}

console.log(JSON.stringify({
  ok: true,
  protocol: "SelectionTarget/v1",
  buttonTargets: Object.keys(button.selectionTargets).filter((key) => button.selectionTargets[key]),
  buttonElementProperties,
  buttonTextProperties,
  supportUnitCount: coverage.boundary.supportUnits.length,
}, null, 2));
