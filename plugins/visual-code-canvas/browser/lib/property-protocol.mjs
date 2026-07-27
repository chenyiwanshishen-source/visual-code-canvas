import { z } from "zod";

import {
  ELEMENT_FAMILIES,
  TEXT_CAPABLE_ELEMENT_FAMILIES,
  elementFamilyForTag,
  propertyAppliesToSelectionTarget,
  targetKindForProperty,
} from "../public/selection-targets.js";
import { TEXT_ENUM_TAILWIND_TOKENS } from "../public/text-style-utilities.js";

export const PROPERTY_PROTOCOL_VERSION = 5;

export const BOUNDARY_RESULTS = [
  "DIRECT",
  "RETRYABLE_CONFLICT",
  "MODE_REQUIRED",
  "UNSUPPORTED",
  "SAFETY_BLOCKED",
];

export const CAPABILITY_FAMILY_REGISTRY = [
  { id: "element-semantics", label: "元素与内容语义" },
  { id: "runtime-identity", label: "运行时实例身份" },
  { id: "instance-isolation", label: "实例隔离" },
  { id: "value-provenance", label: "值来源" },
  { id: "style-representation", label: "样式载体与表达式" },
  { id: "cascade-context", label: "级联与编辑上下文" },
  { id: "property-creation-conflict", label: "属性创建与冲突" },
  { id: "special-element-resource", label: "特殊元素与资源" },
  { id: "project-ownership", label: "项目所有权" },
  { id: "transaction-safety", label: "事务与运行安全" },
];

const CAPABILITY_FAMILY_IDS = new Set(CAPABILITY_FAMILY_REGISTRY.map((family) => family.id));

export const BREAKPOINTS = [
  { id: "base", label: "Base", minWidth: 0 },
  { id: "sm", label: "sm", minWidth: 640 },
  { id: "md", label: "md", minWidth: 768 },
  { id: "lg", label: "lg", minWidth: 1024 },
  { id: "xl", label: "xl", minWidth: 1280 },
  { id: "2xl", label: "2xl", minWidth: 1536 },
];

const BREAKPOINT_IDS = new Set(BREAKPOINTS.map((breakpoint) => breakpoint.id));

export const PropertyDefinitionSchema = z.object({
  id: z.string().min(1),
  property: z.string().min(1),
  label: z.string().min(1),
  group: z.enum(["content", "spacing", "size", "layout", "typography", "background", "border", "position"]),
  control: z.enum(["text", "number", "color", "select"]),
  valueType: z.enum(["string", "number", "color", "enum"]),
  unit: z.string(),
  allowedValues: z.array(z.union([z.string(), z.number()])),
  defaultValue: z.union([z.string(), z.number()]),
  constraints: z.object({
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    maxLength: z.number().optional(),
  }),
  sourceAdapters: z.array(z.string().min(1)).min(1),
  supportedContexts: z.array(z.string().min(1)).min(1),
  allowedTargetKinds: z.array(z.enum(["element", "text", "component"])).min(1),
  allowedElementFamilies: z.array(z.enum(ELEMENT_FAMILIES)).min(1),
  ownership: z.enum(["self", "text-presentation-owner", "parent-layout", "inherited"]),
  inheritance: z.enum(["none", "computed-on-target", "from-ancestor"]),
  fixtureWritable: z.boolean(),
  liveWritable: z.boolean(),
  maturity: z.enum(["fixture", "live"]),
});

export const EditContextSchema = z.object({
  breakpoint: z.string().min(1),
  variants: z.array(z.string()),
  pseudoState: z.string().nullable(),
  theme: z.string().nullable(),
  scope: z.enum(["instance", "component", "global"]),
  supportedForWrite: z.boolean(),
});

export const ResolvedPropertySchema = z.object({
  definitionId: z.string().min(1),
  property: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(["text", "number", "color", "enum"]),
  unit: z.string(),
  scopes: z.record(z.string(), z.object({
    token: z.string(),
    rawToken: z.string(),
    value: z.union([z.string(), z.number()]).nullable(),
    context: EditContextSchema.optional(),
  })),
  allowedValues: z.array(z.union([z.string(), z.number()])),
  defaultValue: z.union([z.string(), z.number()]),
});

export const WriteTargetSchema = z.object({
  definitionId: z.string().min(1),
  property: z.string().min(1),
  sourceAdapter: z.string().min(1),
  sourcePath: z.string().min(1),
  sourceId: z.string().min(1),
  elementId: z.string().min(1),
  sourceHash: z.string().min(1),
  mappingRevision: z.number().int().nonnegative(),
  locatorFingerprint: z.string().min(1),
  context: EditContextSchema,
  repeat: z.object({
    strategy: z.literal("runtime-instance-path"),
    repeatRootElementId: z.string().min(1),
    candidateCount: z.number().int().positive(),
    stableKeyRequired: z.boolean(),
    stableKeyProperty: z.string().min(1).nullable(),
  }).nullable().default(null),
});

export const ReadOnlyReasonSchema = z.object({
  code: z.enum([
    "AMBIGUOUS_SOURCE",
    "STALE_MAPPING",
    "SOURCE_HASH_CONFLICT",
    "DYNAMIC_EXPRESSION",
    "UNSUPPORTED_ADAPTER",
    "MISSING_COMPONENT_SCHEMA",
    "HIGH_IMPACT_CONFIRMATION_REQUIRED",
    "THIRD_PARTY_SOURCE",
    "GENERATED_SOURCE",
    "RUNTIME_ONLY_VALUE",
    "INHERITED_WITHOUT_OWNER",
  ]),
  message: z.string().min(1),
  recoverable: z.boolean(),
  boundaryResult: z.enum(BOUNDARY_RESULTS),
  gapFamily: z.string().nullable().refine((value) => value === null || CAPABILITY_FAMILY_IDS.has(value)),
  safetyCode: z.string().nullable(),
});

export const BoundaryEvidenceItemSchema = z.object({
  status: z.enum(["proven", "failed", "not-applicable"]),
  code: z.string().min(1),
  summary: z.string().min(1),
  details: z.record(z.string(), z.unknown()),
});

function boundaryEvidenceItemSchema(provenDetailsSchema) {
  const shared = {
    code: z.string().min(1),
    summary: z.string().min(1),
  };
  return z.discriminatedUnion("status", [
    z.object({ ...shared, status: z.literal("proven"), details: provenDetailsSchema }),
    z.object({ ...shared, status: z.literal("failed"), details: z.record(z.string(), z.unknown()) }),
    z.object({ ...shared, status: z.literal("not-applicable"), details: z.record(z.string(), z.unknown()) }),
  ]);
}

export const BoundaryEvidenceSchema = z.object({
  version: z.literal(1),
  identityEvidence: boundaryEvidenceItemSchema(z.object({
      elementId: z.string().min(1),
      sourceId: z.string().min(1),
      locatorFingerprint: z.string().min(1),
      mappingRevision: z.number().int().nonnegative(),
      repeatRootElementId: z.string().min(1).optional(),
      instanceIndex: z.number().int().nonnegative().optional(),
      instanceCount: z.number().int().positive().optional(),
      stableKey: z.string().min(1).optional(),
    })),
  propertyEvidence: boundaryEvidenceItemSchema(
    z.object({ property: z.string().min(1), definitionId: z.string().min(1) }),
  ),
  provenanceEvidence: boundaryEvidenceItemSchema(
    z.object({ sourcePath: z.string().min(1), sourceKind: z.string().min(1) }),
  ),
  ownershipEvidence: boundaryEvidenceItemSchema(
    z.object({
      sourcePath: z.string().min(1),
      projectOwned: z.literal(true),
      ownerElementId: z.string().min(1),
    }),
  ),
  adapterEvidence: boundaryEvidenceItemSchema(
    z.object({ adapterId: z.string().min(1), deterministic: z.literal(true) }),
  ),
  contextEvidence: boundaryEvidenceItemSchema(z.object({
      breakpoint: z.string().min(1),
      scope: z.literal("instance"),
      supportedForWrite: z.literal(true),
    })),
  transactionEvidence: boundaryEvidenceItemSchema(z.object({
      sourceHash: z.string().min(1),
      locatorFingerprint: z.string().min(1),
      mappingRevision: z.number().int().nonnegative(),
    })),
});

export const DeterministicBoundaryDecisionSchema = z.object({
  version: z.literal(1),
  result: z.enum(BOUNDARY_RESULTS),
  summary: z.string().min(1),
  reason: ReadOnlyReasonSchema.nullable(),
  gapFamily: z.string().nullable().refine((value) => value === null || CAPABILITY_FAMILY_IDS.has(value)),
  safetyCode: z.string().nullable(),
  evidence: BoundaryEvidenceSchema,
});

export const ValueProvenanceStepSchema = z.object({
  kind: z.enum([
    "intrinsic-element",
    "component-definition",
    "component-callsite",
    "children",
    "prop",
    "local-declaration",
    "expression",
    "third-party-output",
  ]),
  label: z.string().min(1),
  sourcePath: z.string().nullable(),
  sourceId: z.string().nullable(),
  sourceSnippet: z.string().nullable(),
  valuePreview: z.string().nullable(),
});

export const ValueOriginSchema = z.object({
  kind: z.enum([
    "jsx-static-text",
    "jsx-static-prop",
    "component-input",
    "local-literal",
    "local-array",
    "local-object",
    "imported-value",
    "runtime-expression",
    "nested-component",
  ]),
  label: z.string().min(1),
  via: z.string().min(1),
  valueType: z.enum(["string", "number", "boolean", "array", "object", "element", "unknown"]),
  valuePreview: z.string().nullable(),
  expressionType: z.string().nullable(),
  static: z.boolean(),
  confidence: z.enum(["high", "medium", "low"]),
  supportStatus: z.enum(["supported", "planned", "unsupported", "blocked"]),
  sourcePath: z.string().nullable(),
  sourceId: z.string().nullable(),
  sourceSnippet: z.string().nullable(),
  chain: z.array(ValueProvenanceStepSchema),
});

export const ComponentValueCallsiteSchema = z.object({
  componentName: z.string().min(1),
  ownerComponent: z.string().min(1),
  sourcePath: z.string().min(1),
  sourceId: z.string().min(1),
  sourceSnippet: z.string(),
  parentElementId: z.string().nullable(),
  definitionStatus: z.enum(["project-component", "unresolved-or-third-party"]),
  childValues: z.array(ValueOriginSchema),
  propValues: z.array(z.object({
    name: z.string().min(1),
    origin: ValueOriginSchema,
  })),
});

export const ValueProvenanceSchema = z.object({
  version: z.literal(1),
  status: z.enum(["resolved", "candidate", "runtime", "unavailable"]),
  summary: z.string().min(1),
  renderedValue: ValueOriginSchema.nullable(),
  componentBoundary: z.object({
    componentName: z.string().min(1),
    definitionSourcePath: z.string().min(1),
    callSites: z.array(ComponentValueCallsiteSchema),
  }).nullable(),
  nestedComponents: z.array(ComponentValueCallsiteSchema),
});

export const SOURCE_ADAPTERS = [
  {
    id: "tailwind-static-class",
    label: "Static Tailwind className",
    reads: ["jsx-string-literal"],
    writes: ["jsx-string-literal"],
    deterministic: true,
  },
  {
    id: "jsx-static-text",
    label: "Static JSX text",
    reads: ["jsx-text", "jsx-string-expression"],
    writes: ["jsx-text", "jsx-string-expression"],
    deterministic: true,
  },
  {
    id: "jsx-static-attribute",
    label: "Static JSX attribute",
    reads: ["jsx-string-attribute", "jsx-string-expression"],
    writes: ["jsx-string-attribute", "jsx-string-expression"],
    deterministic: true,
  },
  {
    id: "jsx-static-data",
    label: "Static local JSX data",
    reads: ["local-array-string-field"],
    writes: ["local-array-string-field"],
    deterministic: true,
  },
];

export const SPACING_VALUES = new Map([
  [0, "0"], [4, "1"], [8, "2"], [12, "3"], [16, "4"], [20, "5"],
  [24, "6"], [32, "8"], [40, "10"], [48, "12"],
]);

const RADIUS_VALUES = new Map([
  [0, "none"], [4, "sm"], [6, "md"], [8, "lg"], [12, "xl"],
  [16, "2xl"], [24, "3xl"], [9999, "full"],
]);

const FONT_SIZE_VALUES = new Map([
  [12, "xs"], [14, "sm"], [16, "base"], [18, "lg"], [20, "xl"],
  [24, "2xl"], [30, "3xl"], [36, "4xl"], [48, "5xl"], [60, "6xl"],
  [72, "7xl"], [96, "8xl"], [128, "9xl"],
]);

const FONT_WEIGHT_VALUES = new Map([
  ["100", "thin"], ["200", "extralight"], ["300", "light"],
  ["400", "normal"], ["500", "medium"], ["600", "semibold"],
  ["700", "bold"], ["800", "extrabold"], ["900", "black"],
]);

const FONT_FAMILY_VALUES = new Map([
  ["sans-serif", "sans"],
  ["serif", "serif"],
  ["monospace", "mono"],
]);

const LINE_HEIGHT_VALUES = new Map([
  [12, "3"], [16, "4"], [20, "5"], [24, "6"], [28, "7"],
  [32, "8"], [36, "9"], [40, "10"],
]);

const LETTER_SPACING_VALUES = new Map([[0, "normal"]]);
const RELATIVE_LINE_HEIGHT_TOKENS = ["none", "tight", "snug", "normal", "relaxed", "loose"];
const RELATIVE_LETTER_SPACING_TOKENS = ["tighter", "tight", "wide", "wider", "widest"];

const COLOR_VALUES = new Map([
  ["#ffffff", "white"], ["#f8fafc", "slate-50"], ["#f0fdf4", "green-50"],
  ["#ecfdf5", "emerald-50"], ["#eff6ff", "blue-50"], ["#f5f3ff", "violet-50"],
  ["#0f172a", "slate-900"], ["#059669", "emerald-600"], ["#2563eb", "blue-600"],
  ["#7c3aed", "violet-600"],
]);

const TEXT_ALIGN_VALUES = new Map([
  ["start", "start"], ["left", "left"], ["center", "center"],
  ["right", "right"], ["end", "end"], ["justify", "justify"],
]);

const TEXT_DECORATION_VALUES = new Map(Object.entries(TEXT_ENUM_TAILWIND_TOKENS.textDecoration));
const TEXT_TRANSFORM_VALUES = new Map(Object.entries(TEXT_ENUM_TAILWIND_TOKENS.textTransform));
const WHITE_SPACE_VALUES = new Map(
  Object.entries(TEXT_ENUM_TAILWIND_TOKENS.whiteSpace)
    .map(([value, token]) => [value, token.slice("whitespace-".length)]),
);

const ALIGN_ITEMS_VALUES = new Map([
  ["start", "start"], ["center", "center"], ["end", "end"],
  ["stretch", "stretch"], ["baseline", "baseline"],
]);

const JUSTIFY_CONTENT_VALUES = new Map([
  ["start", "start"], ["center", "center"], ["end", "end"],
  ["between", "between"], ["around", "around"], ["evenly", "evenly"],
]);

function runtimeDefinition({
  id,
  property,
  label,
  group,
  kind,
  prefix,
  values,
  defaultValue = [...values.keys()][0],
  liveWritable = false,
  min,
  max,
  step,
  allowNegative = false,
  allowFractional = false,
  tokenSuffixes = [],
  bareTokens = false,
  inheritance = group === "typography" ? "computed-on-target" : "none",
}) {
  const control = kind === "enum" ? "select" : kind;
  const valueType = kind === "number" ? "number" : kind === "color" ? "color" : kind === "enum" ? "enum" : "string";
  const arbitrary = kind === "number"
    ? "\\[\\d+(?:\\.\\d+)?px\\]"
    : kind === "color"
      ? "\\[#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\\]|\\[var\\(--[A-Za-z0-9_-]+\\)\\]"
      : "";
  const tokenAlternatives = [...values.values(), ...tokenSuffixes, arbitrary].filter(Boolean).join("|");
  const targetKind = targetKindForProperty(property);
  const definition = {
    id,
    property,
    label,
    group,
    control,
    valueType,
    kind,
    prefix,
    values,
    defaultValue,
    min,
    max,
    step,
    allowNegative,
    allowFractional,
    tokenSuffixes,
    bareTokens,
    unit: kind === "number" ? "px" : "",
    tokenPattern: new RegExp(
      bareTokens
        ? `^(?:${tokenAlternatives})$`
        : `^${allowNegative ? "-?" : ""}${prefix}-(?:${tokenAlternatives})$`,
    ),
    sourceAdapters: ["tailwind-static-class"],
    supportedContexts: ["base", "responsive-breakpoint"],
    allowedTargetKinds: [targetKind],
    allowedElementFamilies: targetKind === "text" ? TEXT_CAPABLE_ELEMENT_FAMILIES : ELEMENT_FAMILIES,
    ownership: targetKind === "text" ? "text-presentation-owner" : "self",
    inheritance,
    fixtureWritable: true,
    liveWritable,
    maturity: liveWritable ? "live" : "fixture",
  };
  PropertyDefinitionSchema.parse(publicDefinition(definition));
  return definition;
}

export const TEXT_CONTENT_DEFINITION = {
  id: "content.text",
  property: "textContent",
  label: "文字内容",
  group: "content",
  control: "text",
  valueType: "string",
  kind: "text",
  unit: "",
  allowedValues: [],
  defaultValue: "",
  sourceAdapters: ["jsx-static-text", "jsx-static-data"],
  supportedContexts: ["base"],
  allowedTargetKinds: ["text"],
  allowedElementFamilies: TEXT_CAPABLE_ELEMENT_FAMILIES,
  ownership: "text-presentation-owner",
  inheritance: "none",
  fixtureWritable: true,
  liveWritable: true,
  maturity: "live",
  constraints: { maxLength: 500 },
};
PropertyDefinitionSchema.parse(TEXT_CONTENT_DEFINITION);

export const HREF_DEFINITION = {
  id: "content.href",
  property: "href",
  label: "链接地址",
  group: "content",
  control: "text",
  valueType: "string",
  kind: "text",
  unit: "",
  allowedValues: [],
  defaultValue: "",
  sourceAdapters: ["jsx-static-attribute"],
  supportedContexts: ["base"],
  allowedTargetKinds: ["element"],
  allowedElementFamilies: ["link"],
  ownership: "self",
  inheritance: "none",
  fixtureWritable: true,
  liveWritable: true,
  maturity: "live",
  constraints: { maxLength: 2048 },
};
PropertyDefinitionSchema.parse(HREF_DEFINITION);

export const TARGET_DEFINITION = {
  id: "content.target",
  property: "target",
  label: "打开方式",
  group: "content",
  control: "select",
  valueType: "enum",
  kind: "enum",
  unit: "",
  allowedValues: ["_self", "_blank", "_parent", "_top"],
  defaultValue: "_self",
  sourceAdapters: ["jsx-static-attribute"],
  supportedContexts: ["base"],
  allowedTargetKinds: ["element"],
  allowedElementFamilies: ["link"],
  ownership: "self",
  inheritance: "none",
  fixtureWritable: true,
  liveWritable: true,
  maturity: "live",
  constraints: {},
};
PropertyDefinitionSchema.parse(TARGET_DEFINITION);

export const STYLE_DEFINITIONS = {
  padding: runtimeDefinition({ id: "spacing.padding", property: "padding", label: "Padding", group: "spacing", kind: "number", prefix: "p", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  paddingX: runtimeDefinition({ id: "spacing.padding-x", property: "paddingX", label: "按钮横向内边距", group: "spacing", kind: "number", prefix: "px", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  paddingY: runtimeDefinition({ id: "spacing.padding-y", property: "paddingY", label: "按钮纵向内边距", group: "spacing", kind: "number", prefix: "py", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  paddingTop: runtimeDefinition({ id: "spacing.padding-top", property: "paddingTop", label: "上内边距", group: "spacing", kind: "number", prefix: "pt", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  paddingRight: runtimeDefinition({ id: "spacing.padding-right", property: "paddingRight", label: "右内边距", group: "spacing", kind: "number", prefix: "pr", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  paddingBottom: runtimeDefinition({ id: "spacing.padding-bottom", property: "paddingBottom", label: "下内边距", group: "spacing", kind: "number", prefix: "pb", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  paddingLeft: runtimeDefinition({ id: "spacing.padding-left", property: "paddingLeft", label: "左内边距", group: "spacing", kind: "number", prefix: "pl", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  marginTop: runtimeDefinition({ id: "spacing.margin-top", property: "marginTop", label: "上外边距", group: "spacing", kind: "number", prefix: "mt", values: SPACING_VALUES, liveWritable: true, min: -9999, max: 9999, step: 1, allowNegative: true }),
  marginRight: runtimeDefinition({ id: "spacing.margin-right", property: "marginRight", label: "右外边距", group: "spacing", kind: "number", prefix: "mr", values: SPACING_VALUES, liveWritable: true, min: -9999, max: 9999, step: 1, allowNegative: true }),
  marginBottom: runtimeDefinition({ id: "spacing.margin-bottom", property: "marginBottom", label: "下外边距", group: "spacing", kind: "number", prefix: "mb", values: SPACING_VALUES, liveWritable: true, min: -9999, max: 9999, step: 1, allowNegative: true }),
  marginLeft: runtimeDefinition({ id: "spacing.margin-left", property: "marginLeft", label: "左外边距", group: "spacing", kind: "number", prefix: "ml", values: SPACING_VALUES, liveWritable: true, min: -9999, max: 9999, step: 1, allowNegative: true }),
  gap: runtimeDefinition({ id: "layout.gap", property: "gap", label: "Gap", group: "layout", kind: "number", prefix: "gap", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  rowGap: runtimeDefinition({ id: "layout.row-gap", property: "rowGap", label: "行间距", group: "layout", kind: "number", prefix: "gap-y", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  columnGap: runtimeDefinition({ id: "layout.column-gap", property: "columnGap", label: "列间距", group: "layout", kind: "number", prefix: "gap-x", values: SPACING_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  borderRadius: runtimeDefinition({ id: "border.radius", property: "borderRadius", label: "圆角", group: "border", kind: "number", prefix: "rounded", values: RADIUS_VALUES, liveWritable: true, min: 0, max: 9999, step: 1 }),
  fontFamily: runtimeDefinition({ id: "typography.font-family", property: "fontFamily", label: "字体", group: "typography", kind: "enum", prefix: "font", values: FONT_FAMILY_VALUES, defaultValue: "sans-serif", liveWritable: true }),
  fontSize: runtimeDefinition({ id: "typography.font-size", property: "fontSize", label: "字号", group: "typography", kind: "number", prefix: "text", values: FONT_SIZE_VALUES, defaultValue: 16, liveWritable: true, min: 0, max: 9999, step: 1 }),
  fontWeight: runtimeDefinition({ id: "typography.font-weight", property: "fontWeight", label: "字重", group: "typography", kind: "enum", prefix: "font", values: FONT_WEIGHT_VALUES, defaultValue: "400", liveWritable: true }),
  lineHeight: runtimeDefinition({ id: "typography.line-height", property: "lineHeight", label: "行高", group: "typography", kind: "number", prefix: "leading", values: LINE_HEIGHT_VALUES, defaultValue: 24, liveWritable: true, min: 0, max: 9999, step: 0.1, allowFractional: true, tokenSuffixes: RELATIVE_LINE_HEIGHT_TOKENS }),
  letterSpacing: runtimeDefinition({ id: "typography.letter-spacing", property: "letterSpacing", label: "字间距", group: "typography", kind: "number", prefix: "tracking", values: LETTER_SPACING_VALUES, defaultValue: 0, liveWritable: true, min: -100, max: 100, step: 0.1, allowNegative: true, allowFractional: true, tokenSuffixes: RELATIVE_LETTER_SPACING_TOKENS }),
  color: runtimeDefinition({ id: "typography.color", property: "color", label: "文字颜色", group: "typography", kind: "color", prefix: "text", values: COLOR_VALUES, defaultValue: "#0f172a", liveWritable: true }),
  textAlign: runtimeDefinition({ id: "typography.text-align", property: "textAlign", label: "文字对齐", group: "typography", kind: "enum", prefix: "text", values: TEXT_ALIGN_VALUES, defaultValue: "start", liveWritable: true }),
  textDecoration: runtimeDefinition({ id: "typography.text-decoration", property: "textDecoration", label: "文字装饰线", group: "typography", kind: "enum", prefix: "", values: TEXT_DECORATION_VALUES, defaultValue: "none", liveWritable: true, bareTokens: true, inheritance: "none" }),
  textTransform: runtimeDefinition({ id: "typography.text-transform", property: "textTransform", label: "大小写", group: "typography", kind: "enum", prefix: "", values: TEXT_TRANSFORM_VALUES, defaultValue: "none", liveWritable: true, bareTokens: true }),
  whiteSpace: runtimeDefinition({ id: "typography.white-space", property: "whiteSpace", label: "空白与换行", group: "typography", kind: "enum", prefix: "whitespace", values: WHITE_SPACE_VALUES, defaultValue: "normal", liveWritable: true }),
  left: runtimeDefinition({ id: "position.left", property: "left", label: "Left", group: "position", kind: "number", prefix: "left", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  right: runtimeDefinition({ id: "position.right", property: "right", label: "Right", group: "position", kind: "number", prefix: "right", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  top: runtimeDefinition({ id: "position.top", property: "top", label: "Top", group: "position", kind: "number", prefix: "top", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  bottom: runtimeDefinition({ id: "position.bottom", property: "bottom", label: "Bottom", group: "position", kind: "number", prefix: "bottom", values: SPACING_VALUES, min: 0, max: 9999, step: 1 }),
  backgroundColor: runtimeDefinition({ id: "background.color", property: "backgroundColor", label: "背景色", group: "background", kind: "color", prefix: "bg", values: COLOR_VALUES, liveWritable: true }),
  alignItems: runtimeDefinition({ id: "layout.align-items", property: "alignItems", label: "交叉轴对齐", group: "layout", kind: "enum", prefix: "items", values: ALIGN_ITEMS_VALUES, defaultValue: "start", liveWritable: true }),
  justifyContent: runtimeDefinition({ id: "layout.justify-content", property: "justifyContent", label: "主轴对齐", group: "layout", kind: "enum", prefix: "justify", values: JUSTIFY_CONTENT_VALUES, defaultValue: "start", liveWritable: true }),
};

export const PROPERTY_REGISTRY = {
  textContent: TEXT_CONTENT_DEFINITION,
  href: HREF_DEFINITION,
  target: TARGET_DEFINITION,
  ...STYLE_DEFINITIONS,
};

const LIVE_PROPERTY_ORDER = [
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
];

export const LIVE_EDITABLE_PROPERTIES = LIVE_PROPERTY_ORDER
  .filter((property) => PROPERTY_REGISTRY[property]?.liveWritable);

export function normalizeHexColor(value) {
  const match = String(value).trim().toLowerCase().match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (!match) return null;
  const digits = match[1];
  if (digits.length === 3 || digits.length === 4) {
    return `#${[...digits].map((digit) => `${digit}${digit}`).join("")}`;
  }
  return `#${digits}`;
}

function splitVariants(fullToken) {
  const parts = [];
  let current = "";
  let bracketDepth = 0;
  let escaped = false;
  for (const character of String(fullToken)) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      current += character;
      escaped = true;
      continue;
    }
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    if (character === ":" && bracketDepth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts.filter(Boolean);
}

export function createEditContext({
  breakpoint = "base",
  variants = [],
  pseudoState = null,
  theme = null,
  scope = "instance",
  supportedForWrite = true,
} = {}) {
  return EditContextSchema.parse({ breakpoint, variants, pseudoState, theme, scope, supportedForWrite });
}

export function parseTailwindEditContext(fullToken) {
  const parts = splitVariants(fullToken);
  const utility = parts.at(-1) || "";
  const variants = parts.slice(0, -1);
  const breakpoint = variants.find((variant) => BREAKPOINT_IDS.has(variant)) || "base";
  const pseudoState = variants.find((variant) => ["hover", "focus", "focus-visible", "active", "disabled", "visited"].includes(variant)) || null;
  const theme = variants.find((variant) => ["dark"].includes(variant)) || null;
  const supportedForWrite = variants.length === 0
    || (variants.length === 1 && BREAKPOINT_IDS.has(variants[0]) && variants[0] !== "base");
  return {
    token: utility,
    context: createEditContext({ breakpoint, variants, pseudoState, theme, supportedForWrite }),
    supportedForWrite,
  };
}

export const STATIC_TAILWIND_ADAPTER = {
  id: "tailwind-static-class",
  readToken(definition, token) {
    const negative = Boolean(definition.allowNegative && token.startsWith("-"));
    const normalizedToken = negative ? token.slice(1) : token;
    const suffix = definition.bareTokens
      ? normalizedToken
      : normalizedToken.slice(definition.prefix.length + 1);
    for (const [value, candidate] of definition.values) {
      if (candidate === suffix) return negative ? -Number(value) : value;
    }
    if (definition.kind === "color") {
      if (/^\[var\(--[A-Za-z0-9_-]+\)\]$/.test(suffix)) return suffix.slice(1, -1);
      return normalizeHexColor(suffix.slice(1, -1));
    }
    const arbitraryPixel = suffix.match(/^\[(\d+(?:\.\d+)?)px\]$/);
    if (arbitraryPixel) return (negative ? -1 : 1) * Number(arbitraryPixel[1]);
    return null;
  },
  writeToken(definition, value) {
    const normalized = definition.kind === "number" ? Number(value) : String(value).toLowerCase();
    if (definition.kind === "number") {
      if (!Number.isFinite(normalized) || (!definition.allowFractional && !Number.isInteger(normalized)) || normalized < definition.min || normalized > definition.max) {
        const precision = definition.allowFractional ? "number" : "integer";
        throw new Error(`${definition.label} must be a ${precision} from ${definition.min} to ${definition.max}${definition.unit}.`);
      }
      const magnitude = Math.abs(normalized);
      const token = `${definition.prefix}-${definition.values.get(magnitude) || `[${magnitude}px]`}`;
      return normalized < 0 && definition.allowNegative ? `-${token}` : token;
    }
    if (definition.kind === "color") {
      const color = normalizeHexColor(normalized);
      if (!color) throw new Error(`${definition.label}必须是 3、4、6 或 8 位 HEX 颜色。`);
      return `${definition.prefix}-${definition.values.get(color) || `[${color}]`}`;
    }
    if (!definition.values.has(normalized)) {
      throw new Error(`${definition.label} only supports: ${[...definition.values.keys()].join(", ")}${definition.unit}`);
    }
    return definition.bareTokens
      ? definition.values.get(normalized)
      : `${definition.prefix}-${definition.values.get(normalized)}`;
  },
};

export function createResolvedProperty(definition, scopes = {}) {
  const resolved = {
    definitionId: definition.id,
    property: definition.property,
    label: definition.label,
    kind: definition.kind,
    unit: definition.unit,
    scopes,
    allowedValues: definition.allowedValues || [...(definition.values?.keys() || [])],
    defaultValue: definition.defaultValue,
  };
  return ResolvedPropertySchema.parse(resolved);
}

export function createValueOrigin(origin) {
  return ValueOriginSchema.parse(origin);
}

export function createValueProvenance(provenance) {
  return ValueProvenanceSchema.parse(provenance);
}

export function createWriteTarget({ definition, property = definition.property, ...target }) {
  return WriteTargetSchema.parse({
    definitionId: definition.id,
    property,
    sourceAdapter: definition.sourceAdapters[0],
    ...target,
  });
}

const READ_ONLY_REASON_DEFINITIONS = {
  AMBIGUOUS_SOURCE: {
    message: "当前源码中存在相同结构的候选元素，定位不唯一，已停止自动写入。",
    recoverable: false,
    boundaryResult: "SAFETY_BLOCKED",
    gapFamily: "runtime-identity",
    safetyCode: "IDENTITY_NOT_UNIQUE",
  },
  STALE_MAPPING: {
    message: "源码定位版本已经变化，请重新选择目标元素。",
    recoverable: true,
    boundaryResult: "RETRYABLE_CONFLICT",
    gapFamily: "transaction-safety",
    safetyCode: null,
  },
  SOURCE_HASH_CONFLICT: {
    message: "源码已在外部发生变化，请基于最新代码重新修改。",
    recoverable: true,
    boundaryResult: "RETRYABLE_CONFLICT",
    gapFamily: "transaction-safety",
    safetyCode: null,
  },
  DYNAMIC_EXPRESSION: {
    message: "动态表达式尚无已验证的确定性写入适配器。",
    recoverable: false,
    boundaryResult: "UNSUPPORTED",
    gapFamily: "style-representation",
    safetyCode: null,
  },
  UNSUPPORTED_ADAPTER: {
    message: "当前源码表示法尚无已验证的确定性写入适配器。",
    recoverable: false,
    boundaryResult: "UNSUPPORTED",
    gapFamily: "property-creation-conflict",
    safetyCode: null,
  },
  MISSING_COMPONENT_SCHEMA: {
    message: "组件输入尚无已验证的实例隔离协议。",
    recoverable: false,
    boundaryResult: "UNSUPPORTED",
    gapFamily: "instance-isolation",
    safetyCode: null,
  },
  HIGH_IMPACT_CONFIRMATION_REQUIRED: {
    message: "该修改属于编辑组件或全局样式模式。",
    recoverable: false,
    boundaryResult: "MODE_REQUIRED",
    gapFamily: "cascade-context",
    safetyCode: null,
  },
  THIRD_PARTY_SOURCE: {
    message: "目标属于第三方源码，当前禁止写入。",
    recoverable: false,
    boundaryResult: "SAFETY_BLOCKED",
    gapFamily: "project-ownership",
    safetyCode: "THIRD_PARTY_NOT_OWNED",
  },
  GENERATED_SOURCE: {
    message: "目标属于生成源码，当前禁止直接写入。",
    recoverable: false,
    boundaryResult: "SAFETY_BLOCKED",
    gapFamily: "project-ownership",
    safetyCode: "GENERATED_SOURCE_PROTECTED",
  },
  RUNTIME_ONLY_VALUE: {
    message: "该值仅存在于运行时，无法证明唯一项目源码所有者。",
    recoverable: false,
    boundaryResult: "SAFETY_BLOCKED",
    gapFamily: "value-provenance",
    safetyCode: "NO_PROJECT_SOURCE_OWNER",
  },
  INHERITED_WITHOUT_OWNER: {
    message: "该值来自继承，但尚未定位到唯一所有者。",
    recoverable: false,
    boundaryResult: "SAFETY_BLOCKED",
    gapFamily: "cascade-context",
    safetyCode: "INHERITED_OWNER_NOT_UNIQUE",
  },
};

const EVIDENCE_KEYS = [
  "identityEvidence",
  "propertyEvidence",
  "provenanceEvidence",
  "ownershipEvidence",
  "adapterEvidence",
  "contextEvidence",
  "transactionEvidence",
];

const EVIDENCE_DEFAULTS = {
  identityEvidence: ["IDENTITY_UNIQUE", "运行时实例与作者节点身份唯一。"],
  propertyEvidence: ["PROPERTY_REGISTERED", "属性语义、当前值与目标值已注册。"],
  provenanceEvidence: ["PROVENANCE_RESOLVED", "当前值来源已解析。"],
  ownershipEvidence: ["PROJECT_SOURCE_OWNED", "写入目标属于当前项目源码。"],
  adapterEvidence: ["ADAPTER_REGISTERED", "写入表示法命中确定性 Adapter。"],
  contextEvidence: ["EDIT_CONTEXT_SUPPORTED", "响应式、主题、状态与级联上下文可保持。"],
  transactionEvidence: ["TRANSACTION_PRECONDITIONS_READY", "Hash、映射、Locator 与事务前置条件完整。"],
};

const FAILURE_EVIDENCE_KEY = {
  AMBIGUOUS_SOURCE: "identityEvidence",
  STALE_MAPPING: "transactionEvidence",
  SOURCE_HASH_CONFLICT: "transactionEvidence",
  DYNAMIC_EXPRESSION: "adapterEvidence",
  UNSUPPORTED_ADAPTER: "adapterEvidence",
  MISSING_COMPONENT_SCHEMA: "ownershipEvidence",
  HIGH_IMPACT_CONFIRMATION_REQUIRED: "contextEvidence",
  THIRD_PARTY_SOURCE: "ownershipEvidence",
  GENERATED_SOURCE: "ownershipEvidence",
  RUNTIME_ONLY_VALUE: "provenanceEvidence",
  INHERITED_WITHOUT_OWNER: "provenanceEvidence",
};

export function createBoundaryEvidence({ reason = null, details = {} } = {}) {
  const failedKey = reason ? FAILURE_EVIDENCE_KEY[reason.code] : null;
  return BoundaryEvidenceSchema.parse({
    version: 1,
    ...Object.fromEntries(EVIDENCE_KEYS.map((key) => {
      const [code, summary] = EVIDENCE_DEFAULTS[key];
      const failed = key === failedKey;
      const proven = !failed && Object.keys(details[key] || {}).length > 0;
      return [key, {
        status: failed ? "failed" : proven ? "proven" : "not-applicable",
        code: failed ? reason.code : code,
        summary: failed ? reason.message : summary,
        details: details[key] || {},
      }];
    })),
  });
}

export function createBoundaryDecision({ editable = false, reason = null, summary = null, evidence = null, evidenceDetails = {} } = {}) {
  const result = editable ? "DIRECT" : reason?.boundaryResult || "UNSUPPORTED";
  const gapFamily = editable ? null : reason?.gapFamily || "property-creation-conflict";
  const safetyCode = result === "SAFETY_BLOCKED" ? reason?.safetyCode || "UNPROVEN_WRITE_SAFETY" : null;
  if (editable && !evidence) {
    throw new Error("DIRECT boundary decisions require explicit verified BoundaryEvidence.");
  }
  return DeterministicBoundaryDecisionSchema.parse({
    version: 1,
    result,
    summary: summary || reason?.message || (editable
      ? "当前属性具备完整确定性写回证据。"
      : "当前能力尚未覆盖该源码表示法。"),
    reason,
    gapFamily,
    safetyCode,
    evidence: evidence || createBoundaryEvidence({ reason, details: evidenceDetails }),
  });
}

export function createDirectBoundaryDecision({
  property,
  definitionId,
  elementId,
  sourceId,
  sourcePath,
  sourceKind,
  sourceAdapter,
  sourceHash,
  locatorFingerprint,
  mappingRevision,
  context,
  instanceIdentity = null,
} = {}) {
  const adapter = SOURCE_ADAPTERS.find((entry) => entry.id === sourceAdapter)
    || (sourceAdapter === "component-callsite-class"
      ? { id: sourceAdapter, deterministic: true }
      : null);
  if (!adapter?.deterministic) throw new Error(`Unknown deterministic source adapter: ${sourceAdapter || "missing"}`);
  const evidence = createBoundaryEvidence({
    details: {
      identityEvidence: {
        elementId,
        sourceId,
        locatorFingerprint,
        mappingRevision,
        ...(instanceIdentity || {}),
      },
      propertyEvidence: { property, definitionId },
      provenanceEvidence: { sourcePath, sourceKind },
      ownershipEvidence: { sourcePath, projectOwned: true, ownerElementId: elementId },
      adapterEvidence: { adapterId: sourceAdapter, deterministic: true },
      contextEvidence: {
        breakpoint: context?.breakpoint,
        scope: context?.scope,
        supportedForWrite: context?.supportedForWrite,
      },
      transactionEvidence: { sourceHash, locatorFingerprint, mappingRevision },
    },
  });
  return createBoundaryDecision({ editable: true, evidence });
}

export function readOnlyReasonForDynamicStyleOwner(dynamicStyleOwner) {
  if (!dynamicStyleOwner) return null;
  if (dynamicStyleOwner.kind === "cva-variant") {
    return createReadOnlyReason("HIGH_IMPACT_CONFIRMATION_REQUIRED", "样式来自 CVA Variant；需要先确认 Variant 定义和受影响实例。");
  }
  if (dynamicStyleOwner.kind === "component-prop") {
    return createReadOnlyReason("MISSING_COMPONENT_SCHEMA", "样式来自组件 Prop；需要先确认可编辑字段、类型和实例范围。");
  }
  return createReadOnlyReason("DYNAMIC_EXPRESSION", "样式来自动态 className；需要解析条件分支后再修改。");
}

export function createReadOnlyReason(code, message, overrides = {}) {
  const definition = READ_ONLY_REASON_DEFINITIONS[code];
  if (!definition) throw new Error(`Unknown read-only reason: ${code}`);
  return ReadOnlyReasonSchema.parse({
    code,
    message: message || definition.message,
    recoverable: definition.recoverable,
    boundaryResult: definition.boundaryResult,
    gapFamily: overrides.gapFamily || definition.gapFamily,
    safetyCode: overrides.safetyCode === undefined ? definition.safetyCode : overrides.safetyCode,
  });
}

export function readOnlyReasonForLiveElement({
  locatorStatus,
  staticClassName,
  classAttributePresent,
  editableProperties,
  propertyOwners,
  dynamicStyleOwner,
  textReadOnlyReason,
}) {
  if (locatorStatus === "ambiguous") return createReadOnlyReason("AMBIGUOUS_SOURCE");
  if (editableProperties.length > 0) return null;
  if (textReadOnlyReason) return textReadOnlyReason;
  if (staticClassName) {
    if (Object.values(propertyOwners).some((owner) => owner.tokenSource === "css-variable")) {
      return createReadOnlyReason("HIGH_IMPACT_CONFIRMATION_REQUIRED", "样式来自全局 CSS Variable；已识别归属，但全局修改需要先展示影响范围。");
    }
    return createReadOnlyReason("UNSUPPORTED_ADAPTER", "当前静态 className 没有已开放的可写属性 Token。");
  }
  if (!classAttributePresent) return createReadOnlyReason("UNSUPPORTED_ADAPTER", "当前元素没有静态 className，当前保持只读。");
  return readOnlyReasonForDynamicStyleOwner(dynamicStyleOwner) || createReadOnlyReason("DYNAMIC_EXPRESSION");
}

export function readOnlyReasonForProperty({ property, propertyOwner, elementReason, propertyReason }) {
  if (elementReason?.code === "AMBIGUOUS_SOURCE") return elementReason;
  if (propertyReason) return propertyReason;
  if (propertyOwner?.tokenSource === "css-variable") {
    return createReadOnlyReason("HIGH_IMPACT_CONFIRMATION_REQUIRED", "该属性来自全局 CSS Variable；写入前必须展示影响范围。");
  }
  if (!PROPERTY_REGISTRY[property]?.liveWritable) {
    return createReadOnlyReason("UNSUPPORTED_ADAPTER", "该属性目前只在 Fixture 转换器中验证，尚未开放真实项目写入。");
  }
  return elementReason || createReadOnlyReason("UNSUPPORTED_ADAPTER");
}

export function readOnlyReasonForErrorCode(code) {
  if (code === "LIVE_MAPPING_STALE") return createReadOnlyReason("STALE_MAPPING");
  if (code === "SOURCE_CONFLICT") return createReadOnlyReason("SOURCE_HASH_CONFLICT");
  if (code === "BOUNDARY_MODE_REQUIRED") return createReadOnlyReason("HIGH_IMPACT_CONFIRMATION_REQUIRED");
  if (code === "BOUNDARY_SAFETY_BLOCKED") return createReadOnlyReason("AMBIGUOUS_SOURCE");
  if (code === "BOUNDARY_UNSUPPORTED") return createReadOnlyReason("UNSUPPORTED_ADAPTER");
  return null;
}

function publicDefinition(definition) {
  return {
    id: definition.id,
    property: definition.property,
    label: definition.label,
    group: definition.group,
    control: definition.control,
    valueType: definition.valueType,
    unit: definition.unit,
    allowedValues: definition.allowedValues || [...(definition.values?.keys() || [])],
    defaultValue: definition.defaultValue,
    constraints: definition.constraints || {
      min: definition.min,
      max: definition.max,
      step: definition.step,
    },
    sourceAdapters: definition.sourceAdapters,
    supportedContexts: definition.supportedContexts,
    allowedTargetKinds: definition.allowedTargetKinds,
    allowedElementFamilies: definition.allowedElementFamilies,
    ownership: definition.ownership,
    inheritance: definition.inheritance,
    fixtureWritable: definition.fixtureWritable,
    liveWritable: definition.liveWritable,
    maturity: definition.maturity,
  };
}

export function publicPropertyDefinitions() {
  return Object.fromEntries(Object.entries(PROPERTY_REGISTRY).map(([property, definition]) => [
    property,
    PropertyDefinitionSchema.parse(publicDefinition(definition)),
  ]));
}

export function publicStyleDefinitionsFromRegistry() {
  return Object.fromEntries(Object.entries(PROPERTY_REGISTRY).map(([property, definition]) => [
    property,
    {
      label: definition.label,
      kind: definition.kind,
      unit: definition.unit,
      allowedValues: definition.allowedValues || [...(definition.values?.keys() || [])],
      defaultValue: definition.defaultValue,
      min: definition.min,
      max: definition.max,
      step: definition.step,
      allowedTargetKinds: definition.allowedTargetKinds,
      allowedElementFamilies: definition.allowedElementFamilies,
      ownership: definition.ownership,
      inheritance: definition.inheritance,
    },
  ]));
}

export function publicPropertyProtocol() {
  return {
    version: PROPERTY_PROTOCOL_VERSION,
    definitions: publicPropertyDefinitions(),
    sourceAdapters: SOURCE_ADAPTERS,
    schemas: {
      PropertyDefinition: "PropertyDefinition/v1",
      EditContext: "EditContext/v1",
      ResolvedProperty: "ResolvedProperty/v1",
      WriteTarget: "WriteTarget/v1",
      ReadOnlyReason: "ReadOnlyReason/v1",
      DeterministicBoundaryDecision: "DeterministicBoundaryDecision/v1",
      BoundaryEvidence: "BoundaryEvidence/v1",
      CapabilityFamilyRegistry: "CapabilityFamilyRegistry/v1",
      SelectionTarget: "SelectionTarget/v1",
      InspectorPropertyBoundary: "InspectorPropertyBoundary/v1",
      ValueOrigin: "ValueOrigin/v1",
      ValueProvenance: "ValueProvenance/v1",
    },
    boundaryResults: BOUNDARY_RESULTS,
    capabilityFamilies: CAPABILITY_FAMILY_REGISTRY,
    liveEditableProperties: LIVE_EDITABLE_PROPERTIES,
    fixtureOnlyProperties: Object.values(PROPERTY_REGISTRY)
      .filter((definition) => definition.fixtureWritable && !definition.liveWritable)
      .map((definition) => definition.property),
    readOnlyReasonCodes: Object.keys(READ_ONLY_REASON_DEFINITIONS),
  };
}

export function elementFamilyFor(element) {
  return element.elementFamily || elementFamilyForTag(element.tag, element.inputType);
}

function representationFor(element, property) {
  if (property === "textContent") return element.textSourceKind || "runtime-text";
  if (property === "href") return element.hrefSourceKind || "missing-href";
  if (property === "target") return element.targetSourceKind || "missing-target";
  if (element.styleOrigin === "dynamic-class") return element.dynamicStyleOwner?.kind || "dynamic-class";
  if (element.styleOrigin === "none") return "missing-class";
  return element.styleOrigin || "static-class";
}

function instancePatternFor(element) {
  if (element.textSourceKind === "jsx-static-data" || element.textDataBinding) return "repeat-data-item";
  if (element.instanceCallsiteOverride || element.instanceOverrideName) return "component-callsite";
  if (element.componentImpact?.callSiteCount > 1) return "shared-component";
  return "single-source-instance";
}

function editContextFor(element, property) {
  const scopes = Object.keys(element.properties?.[property]?.scopes || {});
  if (scopes.length === 0) return "base";
  return scopes.sort().join("+");
}

function supportStatusForResult(result) {
  if (result === "DIRECT") return "supported";
  if (result === "MODE_REQUIRED" || result === "RETRYABLE_CONFLICT") return "planned";
  if (result === "SAFETY_BLOCKED") return "blocked";
  return "unsupported";
}

function coverageSelectionTargets(element) {
  const elementTarget = element.selectionTargets?.element || {
    targetId: element.id,
    kind: "element",
    family: elementFamilyFor(element),
    ownerElementId: element.id,
    presentationOwnerElementId: element.id,
  };
  const textTargets = Array.isArray(element.selectionTargets?.texts)
    ? element.selectionTargets.texts
    : element.selectionTargets?.text
      ? [element.selectionTargets.text]
      : [];
  return [elementTarget, ...textTargets];
}

export function buildInspectorIntegrityReport({
  elements,
  definitions = PROPERTY_REGISTRY,
} = {}) {
  const counters = {
    wrongPropertyDisplayCount: 0,
    wrongOwnerCount: 0,
    crossTargetPreviewCount: 0,
    wrongGlobalPropagationCount: 0,
  };
  const samples = Object.fromEntries(
    Object.keys(counters).map((counter) => [counter, []]),
  );
  const record = (counter, detail) => {
    counters[counter] += 1;
    if (samples[counter].length < 10) samples[counter].push(detail);
  };
  let checkedFieldCount = 0;
  let checkedDecisionCount = 0;
  let checkedContextOwnerCount = 0;
  let ownerEvidenceMissingCount = 0;
  let requiredOwnerEvidenceMissingCount = 0;

  for (const element of elements || []) {
    const targets = coverageSelectionTargets(element);
    for (const [property, resolved] of Object.entries(element.properties || {})) {
      if (!resolved) continue;
      const definition = definitions[property];
      if (!definition) continue;
      const applicableTargetKinds = new Set();
      for (const target of targets) {
        if (!propertyAppliesToSelectionTarget(definition, target.kind, target.family)) continue;
        checkedFieldCount += 1;
        applicableTargetKinds.add(target.kind);
        if (target.kind !== targetKindForProperty(property)) {
          record("wrongPropertyDisplayCount", {
            elementId: element.id,
            property,
            targetId: target.targetId,
            targetKind: target.kind,
            expectedTargetKind: targetKindForProperty(property),
          });
        }

        const decision = element.propertyBoundaryDecisions?.[property] || null;
        const authoredOwner = element.propertyOwners?.[property] || null;
        const decisionOwnerElementId = decision?.result === "DIRECT"
          ? decision.evidence?.ownershipEvidence?.details?.ownerElementId || null
          : null;
        const expectedOwnerElementId = target.kind === "text"
          ? target.presentationOwnerElementId
          : target.ownerElementId;
        if (!authoredOwner?.ownerElementId && !decisionOwnerElementId) {
          ownerEvidenceMissingCount += 1;
          if (decision?.result === "DIRECT") requiredOwnerEvidenceMissingCount += 1;
        } else {
          const ownerCandidates = [
            authoredOwner?.ownerElementId
              ? { kind: authoredOwner.kind || "authored-property", ownerElementId: authoredOwner.ownerElementId }
              : null,
            decisionOwnerElementId
              ? { kind: "boundary-decision", ownerElementId: decisionOwnerElementId }
              : null,
          ].filter(Boolean);
          for (const owner of ownerCandidates) {
            if (owner.ownerElementId === expectedOwnerElementId) continue;
            record("wrongOwnerCount", {
              elementId: element.id,
              sourcePath: element.sourcePath || null,
              property,
              targetId: target.targetId,
              targetKind: target.kind,
              expectedOwnerElementId,
              actualOwnerElementId: owner.ownerElementId,
              ownerKind: owner.kind,
            });
          }
        }
      }
      if (applicableTargetKinds.size > 1) {
        record("crossTargetPreviewCount", {
          elementId: element.id,
          property,
          targetKinds: [...applicableTargetKinds].sort(),
        });
      }

      const decision = element.propertyBoundaryDecisions?.[property];
      if (decision?.result !== "DIRECT") continue;
      checkedDecisionCount += 1;
      const contextEvidence = decision.evidence?.contextEvidence;
      if (
        contextEvidence?.status !== "proven"
        || contextEvidence.details?.scope !== "instance"
      ) {
        record("wrongGlobalPropagationCount", {
          elementId: element.id,
          property,
          contextEvidence: contextEvidence || null,
        });
      }
    }
    for (const [property, owner] of Object.entries(element.layoutPropertyOwners || {})) {
      checkedContextOwnerCount += 1;
      if (
        owner?.kind === "parent-layout"
        && owner.ownerElementId
        && owner.ownerElementId === element.parentId
      ) continue;
      record("wrongOwnerCount", {
        elementId: element.id,
        sourcePath: element.sourcePath || null,
        property,
        targetId: element.selectionTargets?.element?.targetId || element.id,
        targetKind: "element",
        expectedOwnerElementId: element.parentId || null,
        actualOwnerElementId: owner?.ownerElementId || null,
        ownerKind: owner?.kind || null,
        context: "parent-layout",
      });
    }
  }

  return {
    protocol: "InspectorIntegrity/v1",
    counters,
    samples,
    checkedFieldCount,
    checkedDecisionCount,
    checkedContextOwnerCount,
    ownerEvidenceMissingCount,
    requiredOwnerEvidenceMissingCount,
    gatePassed: Object.values(counters).every((count) => count === 0)
      && requiredOwnerEvidenceMissingCount === 0,
    evidenceScope: "property-registry-model-projection",
  };
}

export function buildPropertyCoverageReport({ mode, elements, fileCount = 1 }) {
  const properties = Object.fromEntries(Object.entries(PROPERTY_REGISTRY).map(([property, definition]) => {
    let readableElementCount = 0;
    let writableElementCount = 0;
    for (const element of elements) {
      if (!element.properties?.[property]) continue;
      readableElementCount += 1;
      const writable = mode === "fixture"
        ? definition.fixtureWritable && !element.propertyReadOnlyReasons?.[property]
        : element.editableProperties?.includes(property);
      if (writable) writableElementCount += 1;
    }
    return [property, {
      definitionId: definition.id,
      maturity: definition.maturity,
      readableElementCount,
      writableElementCount,
      readOnlyElementCount: readableElementCount - writableElementCount,
    }];
  }));
  const readOnlyReasons = {};
  for (const element of elements) {
    const propertyReasons = Object.values(element.propertyReadOnlyReasons || {});
    if (propertyReasons.length > 0) {
      for (const reason of propertyReasons) {
        readOnlyReasons[reason.code] = (readOnlyReasons[reason.code] || 0) + 1;
      }
      continue;
    }
    if (element.readOnlyReason) {
      readOnlyReasons[element.readOnlyReason.code] = (readOnlyReasons[element.readOnlyReason.code] || 0) + 1;
    }
  }
  const elementResults = {};
  const propertyResults = {};
  const familyCounts = Object.fromEntries(CAPABILITY_FAMILY_REGISTRY.map((family) => [family.id, {
    gapCount: 0,
    RETRYABLE_CONFLICT: 0,
    MODE_REQUIRED: 0,
    UNSUPPORTED: 0,
    SAFETY_BLOCKED: 0,
  }]));
  const supplementalGaps = [];
  const supportUnits = new Map();
  for (const element of elements) {
    const elementDecision = element.boundaryDecision;
    if (!elementDecision) {
      throw new Error(`Coverage invariant failed: ${element.id || "unknown element"} is missing an element boundary decision.`);
    }
    elementResults[elementDecision.result] = (elementResults[elementDecision.result] || 0) + 1;
    for (const [property, resolved] of Object.entries(element.properties || {})) {
      if (!resolved || !PROPERTY_REGISTRY[property]) continue;
      const decision = element.propertyBoundaryDecisions?.[property];
      if (!decision) {
        throw new Error(`Coverage invariant failed: ${element.id || "unknown element"}.${property} is missing a verified property boundary decision.`);
      }
      propertyResults[decision.result] = (propertyResults[decision.result] || 0) + 1;
      const status = supportStatusForResult(decision.result);
      const unit = {
        property,
        selectionTargetKind: targetKindForProperty(property),
        elementFamily: elementFamilyFor(element),
        representation: representationFor(element, property),
        instancePattern: instancePatternFor(element),
        editContext: editContextFor(element, property),
        status,
      };
      const unitKey = [
        unit.property,
        unit.selectionTargetKind,
        unit.elementFamily,
        unit.representation,
        unit.instancePattern,
        unit.editContext,
        unit.status,
      ].join("|");
      const currentUnit = supportUnits.get(unitKey) || { ...unit, count: 0 };
      currentUnit.count += 1;
      supportUnits.set(unitKey, currentUnit);
      if (decision.result !== "DIRECT") {
        const familyId = decision.gapFamily || "property-creation-conflict";
        familyCounts[familyId].gapCount += 1;
        familyCounts[familyId][decision.result] += 1;
      }
    }
    for (const entry of element.supplementalBoundaryDecisions || []) {
      const decision = entry.decision;
      supplementalGaps.push({
        elementId: element.id,
        kind: entry.kind,
        result: decision.result,
        gapFamily: decision.gapFamily,
        reasonCode: decision.reason?.code || null,
      });
    }
  }
  const readablePropertyCount = Object.values(properties)
    .reduce((sum, entry) => sum + entry.readableElementCount, 0);
  const countedPropertyResults = Object.values(propertyResults)
    .reduce((sum, count) => sum + count, 0);
  if (countedPropertyResults !== readablePropertyCount) {
    throw new Error(`Coverage invariant failed: ${countedPropertyResults} property decisions for ${readablePropertyCount} readable properties.`);
  }
  return {
    protocolVersion: PROPERTY_PROTOCOL_VERSION,
    mode,
    totals: {
      fileCount,
      elementCount: elements.length,
      readablePropertyCount,
      writablePropertyCount: Object.values(properties).reduce((sum, entry) => sum + entry.writableElementCount, 0),
      readOnlyPropertyCount: Object.values(properties).reduce((sum, entry) => sum + entry.readOnlyElementCount, 0),
      editableElementCount: mode === "fixture" ? elements.length : elements.filter((element) => element.editable).length,
      readOnlyElementCount: mode === "fixture" ? 0 : elements.filter((element) => !element.editable).length,
      ambiguousElementCount: elements.filter((element) => element.locatorStatus === "ambiguous").length,
    },
    properties,
    readOnlyReasons,
    boundary: {
      protocol: "DeterministicBoundaryDecision/v1",
      evidenceProtocol: "BoundaryEvidence/v1",
      familyRegistry: "CapabilityFamilyRegistry/v1",
      elementResults,
      propertyResults,
      familyCounts,
      supplementalGaps,
      supportUnits: [...supportUnits.values()].sort((left, right) => [
        left.property,
        left.elementFamily,
        left.representation,
        left.instancePattern,
        left.editContext,
        left.status,
      ].join("|").localeCompare([
        right.property,
        right.elementFamily,
        right.representation,
        right.instancePattern,
        right.editContext,
        right.status,
      ].join("|"))),
    },
    inspectorIntegrity: buildInspectorIntegrityReport({ elements }),
    liveEditableProperties: LIVE_EDITABLE_PROPERTIES,
    fixtureOnlyProperties: Object.values(PROPERTY_REGISTRY)
      .filter((definition) => definition.fixtureWritable && !definition.liveWritable)
      .map((definition) => definition.property),
  };
}
