import {
  buildInspectorIntegrityReport,
  buildPropertyCoverageReport,
  publicStyleDefinitionsFromRegistry,
} from "../browser/lib/property-protocol.mjs";
import {
  parseLiveSourceModel,
  parseSourceModel,
} from "../browser/lib/source-model.mjs";
import {
  createSelectionTargets,
  elementFamilyForTag,
  hasTextSelectionTarget,
  propertyAppliesToSelectionTarget,
  rebaseTextSelectionTarget,
  readonlySourceMessageMatchesSelection,
  textTargetId,
} from "../browser/public/selection-targets.js";
import {
  runtimeTextStyleSourceBlocksWrite,
  staticClosedRangeTextStyleRestore,
  textEnumTailwindPropertyForToken,
  textEnumTailwindToken,
} from "../browser/public/text-style-utilities.js";
import {
  selectionTargetMismatchReasons,
  verifySelectionTargetForUpdate,
} from "../browser/server.mjs";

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

const rebasedButtonTargets = createSelectionTargets({
  elementId: "save",
  parentElementId: "actions",
  tagName: "button",
  textNodes: [{
    directTextIndex: 0,
    sourceRange: { start: 41, end: 45 },
    text: "Save",
    writable: true,
  }],
});
const rebasedButtonSelection = rebaseTextSelectionTarget({
  frameId: "desktop",
  path: ["actions", "save"],
  targetPath: ["actions", "save", buttonTargets.text.targetId],
  depth: 2,
  elementDepth: 1,
  elementId: "save",
  targetId: buttonTargets.text.targetId,
  targetKind: "text",
  runtimeTextRange: {
    directTextIndex: 0,
    textNodeIndex: 0,
    startOffset: 0,
    endOffset: 4,
    text: "Save",
    targetId: buttonTargets.text.targetId,
  },
  runtimeTextRanges: [{
    directTextIndex: 0,
    textNodeIndex: 0,
    startOffset: 0,
    endOffset: 4,
    text: "Save",
    targetId: buttonTargets.text.targetId,
  }],
}, {
  id: "save",
  selectionTargets: rebasedButtonTargets,
});
if (
  rebasedButtonSelection?.targetId !== rebasedButtonTargets.text.targetId
  || rebasedButtonSelection.targetPath.at(-1) !== rebasedButtonTargets.text.targetId
  || rebasedButtonSelection.runtimeTextRange.targetId !== rebasedButtonTargets.text.targetId
  || rebasedButtonSelection.runtimeTextRanges[0].targetId !== rebasedButtonTargets.text.targetId
) {
  throw new Error("A TextTarget selection must rebase to the same direct text after a source-range-only HMR shift.");
}
if (rebaseTextSelectionTarget({
  ...rebasedButtonSelection,
  runtimeTextRange: {
    ...rebasedButtonSelection.runtimeTextRange,
    text: "Different",
  },
}, {
  id: "save",
  selectionTargets: rebasedButtonTargets,
}) !== null) {
  throw new Error("TextTarget HMR recovery must fail closed when the runtime text identity no longer matches.");
}

const externalRangeBeforeModel = parseSourceModel(`export function ExternalRange() {
  return <p data-vcc-id="external-text" className="p-2">Stable copy</p>;
}`, {
  relativePath: "src/ExternalRange.tsx",
});
const externalRangeAfterModel = parseSourceModel(`export function ExternalRange() {
  return <p data-vcc-id="external-text" className="p-20">Stable copy</p>;
}`, {
  relativePath: "src/ExternalRange.tsx",
});
const externalRangeBeforeElement = externalRangeBeforeModel.elements.find((element) => (
  element.id === "external-text"
));
const externalRangeAfterElement = externalRangeAfterModel.elements.find((element) => (
  element.id === "external-text"
));
const externalRangeBeforeTarget = externalRangeBeforeElement?.selectionTargets?.texts?.[0] || null;
const externalRangeAfterTarget = externalRangeAfterElement?.selectionTargets?.texts?.[0] || null;
const externalRangeSelection = {
  frameId: "desktop",
  path: ["external-text"],
  targetPath: ["external-text", externalRangeBeforeTarget?.targetId],
  depth: 1,
  elementDepth: 0,
  elementId: "external-text",
  targetId: externalRangeBeforeTarget?.targetId,
  targetKind: "text",
  ownerElementId: "external-text",
  presentationOwnerElementId: "external-text",
  runtimeId: "desktop:external-text:0",
  instanceIndex: 0,
  instanceCount: 1,
  runtimePath: [{
    elementId: "external-text",
    runtimeId: "desktop:external-text:0",
    instanceIndex: 0,
    instanceCount: 1,
    stableKey: "external-text",
  }],
  runtimeTextRange: {
    runtimeTextId: "desktop:external-text:text:0",
    directTextIndex: externalRangeBeforeTarget?.directTextIndex,
    textNodeIndex: 0,
    startOffset: 0,
    endOffset: 11,
    text: "Stable copy",
    targetId: externalRangeBeforeTarget?.targetId,
  },
};
const externalRangeRebasedSelection = rebaseTextSelectionTarget(
  externalRangeSelection,
  externalRangeAfterElement,
);
if (
  !externalRangeBeforeTarget
  || !externalRangeAfterTarget
  || externalRangeBeforeTarget.targetId === externalRangeAfterTarget.targetId
  || externalRangeRebasedSelection?.targetId !== externalRangeAfterTarget.targetId
  || externalRangeRebasedSelection?.runtimeId !== externalRangeSelection.runtimeId
  || externalRangeRebasedSelection?.instanceIndex !== externalRangeSelection.instanceIndex
  || externalRangeRebasedSelection?.runtimePath?.[0]?.stableKey !== "external-text"
) {
  throw new Error("A preserveLayout external update may recover only a range-shifted TextTarget while preserving runtime instance identity.");
}
const externalTextChangedModel = parseSourceModel(`export function ExternalRange() {
  return <p data-vcc-id="external-text" className="p-20">Changed copy</p>;
}`, {
  relativePath: "src/ExternalRange.tsx",
});
const externalTextChangedElement = externalTextChangedModel.elements.find((element) => (
  element.id === "external-text"
));
const externalIndexChangedElement = {
  ...externalRangeAfterElement,
  selectionTargets: {
    ...externalRangeAfterElement.selectionTargets,
    text: null,
    texts: externalRangeAfterElement.selectionTargets.texts.map((target) => ({
      ...target,
      directTextIndex: target.directTextIndex + 1,
    })),
  },
};
if (
  rebaseTextSelectionTarget(externalRangeSelection, externalTextChangedElement) !== null
  || rebaseTextSelectionTarget(externalRangeSelection, externalIndexChangedElement) !== null
) {
  throw new Error("preserveLayout TextTarget recovery must fail closed when text or direct-text index changes.");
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
  || !["textDecoration", "textTransform", "whiteSpace"].every((property) => (
    buttonTextProperties.includes(property)
    && !buttonElementProperties.includes(property)
  ))
  || buttonTextProperties.includes("backgroundColor")
  || buttonTextProperties.includes("paddingLeft")
) {
  throw new Error("Inspector property applicability must isolate element and text targets.");
}
if (
  definitions.textDecoration.inheritance !== "none"
  || textEnumTailwindToken("textDecoration", "line-through") !== "line-through"
  || textEnumTailwindPropertyForToken("whitespace-pre-wrap") !== "whiteSpace"
) {
  throw new Error("The shared exact-token contract must keep text-decoration line-only.");
}

const delayedSourceSelection = {
  frameId: "desktop",
  targetKind: "text",
  elementId: "save",
  targetId: buttonTargets.text.targetId,
  runtimeId: "desktop:runtime:2",
};
const sameTargetSource = {
  ...delayedSourceSelection,
  typography: [{ property: "textDecoration", origin: "direct" }],
};
const staleTargetSource = {
  ...sameTargetSource,
  targetId: "old::text:0",
  runtimeId: "desktop:runtime:1",
};
let acceptedRuntimeSource = null;
if (!runtimeTextStyleSourceBlocksWrite("live", "textDecoration", acceptedRuntimeSource)) {
  throw new Error("Live text enum controls must fail closed before runtime source evidence arrives.");
}
if (readonlySourceMessageMatchesSelection(delayedSourceSelection, sameTargetSource)) {
  acceptedRuntimeSource = sameTargetSource.typography[0];
}
if (
  runtimeTextStyleSourceBlocksWrite("live", "textDecoration", acceptedRuntimeSource)
  || readonlySourceMessageMatchesSelection(delayedSourceSelection, staleTargetSource)
) {
  throw new Error("Only same-target proven runtime source evidence may unlock a guarded text enum control.");
}

const closedRangeParent = {
  id: "parent",
  parentId: null,
  styleOrigin: "static-class",
  properties: {
    textTransform: {
      scopes: {
        xl: { value: "uppercase" },
      },
    },
  },
};
const closedRangeChild = {
  id: "child",
  parentId: "parent",
  styleOrigin: "static-class",
  properties: {
    textTransform: { scopes: {} },
  },
};
const closedRangeElements = new Map([
  ["parent", closedRangeParent],
  ["child", closedRangeChild],
]);
const inheritedEndRestore = staticClosedRangeTextStyleRestore({
  property: "textTransform",
  element: closedRangeChild,
  elementById: (id) => closedRangeElements.get(id),
  width: 1280,
  breakpoints: [
    { id: "base", minWidth: 0 },
    { id: "lg", minWidth: 1024 },
    { id: "xl", minWidth: 1280 },
  ],
  defaultValue: "none",
});
if (!inheritedEndRestore.proven || inheritedEndRestore.value !== "uppercase") {
  throw new Error("Closed-range restore must preserve a proven ancestor xl value instead of writing a destructive default.");
}
const arbitraryAncestor = {
  ...closedRangeParent,
  classes: ["xl:[text-transform:uppercase]"],
  properties: { textTransform: { scopes: {} } },
  propertyReadOnlyReasons: {
    textTransform: { code: "UNSUPPORTED_ADAPTER" },
  },
  propertyBoundaryDecisions: {
    textTransform: { result: "UNSUPPORTED" },
  },
};
const arbitraryClosedRangeElements = new Map([
  ["parent", arbitraryAncestor],
  ["child", closedRangeChild],
]);
const arbitraryEndRestore = staticClosedRangeTextStyleRestore({
  property: "textTransform",
  element: closedRangeChild,
  elementById: (id) => arbitraryClosedRangeElements.get(id),
  width: 1280,
  breakpoints: [
    { id: "base", minWidth: 0 },
    { id: "lg", minWidth: 1024 },
    { id: "xl", minWidth: 1280 },
  ],
  defaultValue: "none",
});
if (arbitraryEndRestore.proven || arbitraryEndRestore.value !== null) {
  throw new Error("An arbitrary ancestor text-transform must fail closed instead of proving a default restore.");
}

const textEnumDirect = parseLiveSourceModel(`export function TextEnums() {
  return <p className="underline uppercase whitespace-pre-wrap md:line-through md:lowercase md:whitespace-nowrap">Enums</p>;
}`, { relativePath: "src/TextEnums.tsx" }).elements[0];
if (
  textEnumDirect.properties.textDecoration.scopes.base.value !== "underline"
  || textEnumDirect.properties.textDecoration.scopes.md.value !== "line-through"
  || textEnumDirect.properties.textTransform.scopes.base.value !== "uppercase"
  || textEnumDirect.properties.whiteSpace.scopes.base.value !== "pre-wrap"
  || !["textDecoration", "textTransform", "whiteSpace"].every((property) => (
    textEnumDirect.editableProperties.includes(property)
  ))
) {
  throw new Error("Direct and responsive exact text enum tokens were not exposed.");
}

const textEnumConflict = parseLiveSourceModel(`export function TextEnumConflict() {
  return <p className="underline overline uppercase lowercase whitespace-normal whitespace-nowrap md:[text-decoration-line:underline] md:[text-transform:uppercase] md:[white-space:pre]">Conflict</p>;
}`, { relativePath: "src/TextEnumConflict.tsx" }).elements[0];
if (!["textDecoration", "textTransform", "whiteSpace"].every((property) => (
  !textEnumConflict.editableProperties.includes(property)
  && textEnumConflict.propertyReadOnlyReasons[property]?.code === "UNSUPPORTED_ADAPTER"
))) {
  throw new Error("Same-context and arbitrary-property text enum conflicts must remain read-only.");
}

const unsupportedVariantIsolation = parseLiveSourceModel(`export function UnsupportedVariants() {
  return <p className="hover:underline dark:uppercase focus:whitespace-pre">Variants</p>;
}`, { relativePath: "src/UnsupportedVariants.tsx" }).elements[0];
if (!["textDecoration", "textTransform", "whiteSpace"].every((property) => (
  unsupportedVariantIsolation.editableProperties.includes(property)
  && Object.keys(unsupportedVariantIsolation.properties[property].scopes).length === 0
))) {
  throw new Error("Unsupported variants must stay isolated from the base exact-token family.");
}

const propagatedDecoration = parseLiveSourceModel(`export function PropagatedDecoration() {
  return <p className="underline">Parent <span className="no-underline">Child</span></p>;
}`, { relativePath: "src/PropagatedDecoration.tsx" });
const propagatedChild = propagatedDecoration.elements.find((element) => element.tag === "span");
if (
  propagatedChild.editableProperties.includes("textDecoration")
  || propagatedChild.propertyBoundaryDecisions.textDecoration?.result !== "UNSUPPORTED"
  || propagatedChild.propertyOwners.textDecoration?.ownerElementId !== propagatedChild.id
  || propagatedChild.propagatedPropertySources.textDecoration?.ownerElementId === propagatedChild.id
) {
  throw new Error("A child no-underline utility must not pretend to cancel ancestor decoration propagation.");
}
const propagatedIntegrity = buildInspectorIntegrityReport({
  elements: propagatedDecoration.elements,
});
if (
  !propagatedIntegrity.gatePassed
  || Object.values(propagatedIntegrity.counters).some((count) => count !== 0)
) {
  throw new Error(`Ancestor decoration propagation must preserve the child presentation owner: ${JSON.stringify(propagatedIntegrity.counters)}`);
}

const unprovenAncestorDecoration = parseLiveSourceModel(`export function UnprovenAncestorDecoration() {
  return <p className="decoration-red-500 decoration-wavy decoration-2"><span className="">Child</span></p>;
}`, { relativePath: "src/UnprovenAncestorDecoration.tsx" });
const unprovenDecorationChild = unprovenAncestorDecoration.elements.find((element) => element.tag === "span");
if (
  unprovenDecorationChild.editableProperties.includes("textDecoration")
  || unprovenDecorationChild.propertyBoundaryDecisions.textDecoration?.result !== "UNSUPPORTED"
  || !unprovenDecorationChild.propertyReadOnlyReasons.textDecoration?.message.includes("当前无法证明")
  || unprovenDecorationChild.propagatedPropertySources?.textDecoration
) {
  throw new Error("Ancestor decoration color/style/thickness conflicts must be unproven, not propagated.");
}
const unprovenDecorationIntegrity = buildInspectorIntegrityReport({
  elements: unprovenAncestorDecoration.elements,
});
if (
  !unprovenDecorationIntegrity.gatePassed
  || Object.values(unprovenDecorationIntegrity.counters).some((count) => count !== 0)
) {
  throw new Error(`Unproven ancestor decoration must preserve Inspector integrity: ${JSON.stringify(unprovenDecorationIntegrity.counters)}`);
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
    sourceText: validTextTarget.text,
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
const validElementTarget = button.selectionTargets.element;
verifySelectionTargetForUpdate(button, {
  property: "backgroundColor",
  selectionTarget: {
    version: 1,
    targetId: validElementTarget.targetId,
    targetKind: validElementTarget.kind,
    elementFamily: validElementTarget.family,
    ownerElementId: validElementTarget.ownerElementId,
    presentationOwnerElementId: validElementTarget.presentationOwnerElementId,
    sourceRange: validElementTarget.sourceRange,
  },
});
let missingElementTargetRejected = false;
try {
  verifySelectionTargetForUpdate(button, { property: "backgroundColor" });
} catch (error) {
  missingElementTargetRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED";
}
if (!missingElementTargetRejected) {
  throw new Error("The source service must reject an element property without SelectionTarget evidence.");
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
      sourceText: validTextTarget.text,
      runtimeTextRange: null,
    },
  });
} catch (error) {
  missingRuntimeRangeRejected = error?.code === "BOUNDARY_SAFETY_BLOCKED"
    && error?.selectionTargetMismatchReasons?.length === 1
    && error.selectionTargetMismatchReasons[0] === "runtime-range-missing";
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
      sourceText: validTextTarget.text,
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
const exactTargetMismatchReasons = selectionTargetMismatchReasons(button, {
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
    sourceText: "Wrong source text",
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
if (
  exactTargetMismatchReasons.length !== 1
  || exactTargetMismatchReasons[0] !== "source-text"
) {
  throw new Error(`SelectionTarget diagnostics must identify only the mismatched field: ${JSON.stringify(exactTargetMismatchReasons)}`);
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
if (
  coverage.inspectorIntegrity?.protocol !== "InspectorIntegrity/v1"
  || !coverage.inspectorIntegrity.gatePassed
  || Object.values(coverage.inspectorIntegrity.counters || {}).some((count) => count !== 0)
) {
  throw new Error("Valid SelectionTarget coverage must pass all inspector integrity counters.");
}

const wrongOwnerElement = {
  ...button,
  properties: {
    fontWeight: button.properties.fontWeight,
  },
  propertyOwners: {
    fontWeight: {
      ...(button.propertyOwners?.fontWeight || {}),
      ownerElementId: "wrong-owner",
    },
  },
  propertyBoundaryDecisions: {
    fontWeight: button.propertyBoundaryDecisions.fontWeight,
  },
};
const wrongOwnerReport = buildInspectorIntegrityReport({
  elements: [wrongOwnerElement],
});
if (
  wrongOwnerReport.counters.wrongOwnerCount < 1
  || wrongOwnerReport.gatePassed
) {
  throw new Error("Inspector integrity must detect a property whose resolved owner does not match its SelectionTarget owner.");
}

const missingRequiredOwnerElement = {
  ...button,
  properties: {
    fontWeight: button.properties.fontWeight,
  },
  propertyOwners: {},
  propertyBoundaryDecisions: {
    fontWeight: {
      ...button.propertyBoundaryDecisions.fontWeight,
      evidence: {
        ...button.propertyBoundaryDecisions.fontWeight.evidence,
        ownershipEvidence: {
          ...button.propertyBoundaryDecisions.fontWeight.evidence.ownershipEvidence,
          details: {
            sourcePath: button.sourcePath,
            projectOwned: true,
          },
        },
      },
    },
  },
};
const missingRequiredOwnerReport = buildInspectorIntegrityReport({
  elements: [missingRequiredOwnerElement],
});
if (
  missingRequiredOwnerReport.requiredOwnerEvidenceMissingCount < 1
  || missingRequiredOwnerReport.gatePassed
) {
  throw new Error("Inspector integrity must fail when a DIRECT field has no SelectionTarget owner evidence.");
}

const wrongLayoutOwnerReport = buildInspectorIntegrityReport({
  elements: [{
    ...button,
    parentId: "expected-parent",
    properties: {},
    propertyOwners: {},
    propertyBoundaryDecisions: {},
    layoutPropertyOwners: {
      gap: {
        kind: "parent-layout",
        ownerElementId: "wrong-parent",
      },
    },
  }],
});
if (
  wrongLayoutOwnerReport.counters.wrongOwnerCount < 1
  || wrongLayoutOwnerReport.checkedContextOwnerCount !== 1
  || wrongLayoutOwnerReport.gatePassed
) {
  throw new Error("Inspector integrity must validate parent-layout owner evidence even when it is not a selected property field.");
}

const wrongTargetDefinitions = {
  ...definitions,
  textContent: {
    ...definitions.textContent,
    allowedTargetKinds: ["element", "text"],
  },
};
const wrongTargetReport = buildInspectorIntegrityReport({
  elements: [button],
  definitions: wrongTargetDefinitions,
});
if (
  wrongTargetReport.counters.wrongPropertyDisplayCount < 1
  || wrongTargetReport.counters.crossTargetPreviewCount < 1
  || wrongTargetReport.gatePassed
) {
  throw new Error("Inspector integrity must detect a property displayed or previewed across incompatible target kinds.");
}

const wrongGlobalElement = {
  ...button,
  properties: {
    fontWeight: button.properties.fontWeight,
  },
  propertyOwners: {
    fontWeight: button.propertyOwners?.fontWeight,
  },
  propertyBoundaryDecisions: {
    fontWeight: {
      ...button.propertyBoundaryDecisions.fontWeight,
      result: "DIRECT",
      evidence: {
        ...button.propertyBoundaryDecisions.fontWeight.evidence,
        contextEvidence: {
          status: "proven",
          details: {
            scope: "global",
          },
        },
      },
    },
  },
};
const wrongGlobalReport = buildInspectorIntegrityReport({
  elements: [wrongGlobalElement],
});
if (
  wrongGlobalReport.counters.wrongGlobalPropagationCount < 1
  || wrongGlobalReport.gatePassed
) {
  throw new Error("Inspector integrity must detect a DIRECT decision without proven instance scope.");
}

console.log(JSON.stringify({
  ok: true,
  protocol: "SelectionTarget/v1",
  buttonTargets: Object.keys(button.selectionTargets).filter((key) => button.selectionTargets[key]),
  buttonElementProperties,
  buttonTextProperties,
  selectionRebaseChecks: [
    "source-range-only-rebase",
    "runtime-instance-preserved",
    "text-mismatch-fail-closed",
    "direct-text-index-mismatch-fail-closed",
  ],
  supportUnitCount: coverage.boundary.supportUnits.length,
  inspectorIntegrity: coverage.inspectorIntegrity,
}, null, 2));
