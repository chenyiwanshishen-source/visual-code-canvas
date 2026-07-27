import { createHash } from "node:crypto";

import { parse } from "@babel/parser";
import MagicString from "magic-string";
import { canvasGeometryRuntimeSource } from "./canvas-geometry-runtime.mjs";
import {
  createStylePreviewSessionController,
  runtimeTextRangesFromChildNodes,
} from "./runtime-selection.mjs";
import {
  PREVIEW_STYLE_PROPERTY_NAMES,
  createSelectionTargets,
} from "../public/selection-targets.js";
import {
  conflictingTextEnumTailwindToken,
  textEnumTailwindTokenBelongsTo,
} from "../public/text-style-utilities.js";
import {
  BREAKPOINTS,
  HREF_DEFINITION,
  LIVE_EDITABLE_PROPERTIES,
  PROPERTY_REGISTRY,
  SPACING_VALUES,
  STATIC_TAILWIND_ADAPTER,
  STYLE_DEFINITIONS,
  TARGET_DEFINITION,
  TEXT_CONTENT_DEFINITION,
  createBoundaryDecision,
  createDirectBoundaryDecision,
  createEditContext,
  createReadOnlyReason,
  createResolvedProperty,
  createValueOrigin,
  createWriteTarget,
  parseTailwindEditContext,
  publicStyleDefinitionsFromRegistry,
  readOnlyReasonForLiveElement,
  readOnlyReasonForDynamicStyleOwner,
  readOnlyReasonForProperty,
} from "./property-protocol.mjs";

export { BREAKPOINTS, LIVE_EDITABLE_PROPERTIES, STYLE_DEFINITIONS };

export function hashSource(source) {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

function sourceAdapterForProperty(property, { textSourceKind = null, componentCallsite = false } = {}) {
  if (componentCallsite) return "component-callsite-class";
  if (property === "textContent") return textSourceKind === "jsx-static-data" ? "jsx-static-data" : "jsx-static-text";
  if (property === "href" || property === "target") return "jsx-static-attribute";
  return "tailwind-static-class";
}

function directDecisionForSourceProperty({
  property,
  definition,
  elementId,
  sourceId,
  sourcePath,
  sourceHash,
  locatorFingerprint,
  mappingRevision = 0,
  textSourceKind = null,
  context = createEditContext(),
  componentCallsite = false,
}) {
  return createDirectBoundaryDecision({
    property,
    definitionId: definition.id,
    elementId,
    sourceId,
    sourcePath,
    sourceKind: property === "textContent"
      ? textSourceKind || "jsx-static-text"
      : property === "href" || property === "target"
        ? "jsx-static-attribute"
        : componentCallsite ? "component-callsite" : "static-tailwind-class",
    sourceAdapter: sourceAdapterForProperty(property, { textSourceKind, componentCallsite }),
    sourceHash,
    locatorFingerprint,
    mappingRevision,
    context,
  });
}

function parseAst(source) {
  return parse(source, {
    sourceType: "module",
    plugins: ["jsx", "typescript"],
    errorRecovery: false,
  });
}

function jsxAttribute(openingElement, name) {
  return openingElement.attributes.find(
    (attribute) => attribute.type === "JSXAttribute"
      && attribute.name?.type === "JSXIdentifier"
      && attribute.name.name === name,
  );
}

function stringAttribute(openingElement, name) {
  const attribute = jsxAttribute(openingElement, name);
  return attribute?.value?.type === "StringLiteral" ? attribute.value.value : null;
}

function staticStringAttributeCandidate(openingElement, name) {
  const attribute = jsxAttribute(openingElement, name);
  if (!attribute) return null;
  if (attribute.value?.type === "StringLiteral") {
    return {
      kind: "jsx-string-attribute",
      attribute,
      start: attribute.value.start + 1,
      end: attribute.value.end - 1,
      value: attribute.value.value,
      token: "JSXStringAttribute",
    };
  }
  if (
    attribute.value?.type === "JSXExpressionContainer"
    && attribute.value.expression.type === "StringLiteral"
  ) {
    return {
      kind: "jsx-string-expression",
      attribute,
      start: attribute.value.expression.start,
      end: attribute.value.expression.end,
      value: attribute.value.expression.value,
      token: "JSXStringExpression",
    };
  }
  return null;
}

function staticClassNameCandidate(openingElement) {
  const attribute = jsxAttribute(openingElement, "className");
  if (!attribute) return null;
  if (attribute.value?.type === "StringLiteral") {
    return {
      kind: "jsx-string-attribute",
      attribute,
      start: attribute.value.start + 1,
      end: attribute.value.end - 1,
      value: attribute.value.value,
    };
  }
  const expression = attribute.value?.type === "JSXExpressionContainer"
    ? attribute.value.expression
    : null;
  if (
    expression?.type === "TemplateLiteral"
    && expression.expressions.length === 0
    && expression.quasis.length === 1
  ) {
    return {
      kind: "jsx-static-template",
      attribute,
      start: expression.start + 1,
      end: expression.end - 1,
      value: expression.quasis[0].value.cooked ?? expression.quasis[0].value.raw,
    };
  }
  if (
    expression?.type === "TemplateLiteral"
    && expression.expressions.length === 1
    && expression.quasis.length === 2
  ) {
    const overrideExpression = unwrapExpression(expression.expressions[0]);
    const lookup = overrideExpression?.type === "LogicalExpression" && overrideExpression.operator === "??"
      ? unwrapExpression(overrideExpression.left)
      : null;
    const callee = lookup?.type === "CallExpression" ? unwrapExpression(lookup.callee) : null;
    if (
      callee?.type === "MemberExpression"
      && !callee.computed
      && callee.object?.type === "Identifier"
      && callee.object.name.startsWith("__vccInstanceStyles_")
      && callee.property?.type === "Identifier"
      && callee.property.name === "get"
      && lookup.arguments?.[0]?.type === "Identifier"
    ) {
      return {
        kind: "jsx-instance-override-template",
        attribute,
        start: null,
        end: null,
        value: (expression.quasis[0].value.cooked ?? expression.quasis[0].value.raw).trim(),
        instanceOverrideName: callee.object.name,
        instanceItemName: lookup.arguments[0].name,
      };
    }
  }
  return null;
}

function tagName(openingElement) {
  if (openingElement.name.type === "JSXIdentifier") return openingElement.name.name;
  return "div";
}

function normalizeStaticText(value) {
  return String(value).replace(/\s+/g, " ").trim();
}

function staticTextCandidate(child) {
  if (child.type === "JSXText") {
    const text = normalizeStaticText(child.value);
    if (!text) return null;
    const leadingWhitespace = child.value.length - child.value.trimStart().length;
    const trailingWhitespace = child.value.length - child.value.trimEnd().length;
    return {
      kind: "jsx-text",
      node: child,
      start: child.start + leadingWhitespace,
      end: child.end - trailingWhitespace,
      text,
      token: "JSXText",
    };
  }
  if (child.type === "JSXExpressionContainer" && child.expression.type === "StringLiteral") {
    return {
      kind: "jsx-string-expression",
      node: child,
      start: child.expression.start,
      end: child.expression.end,
      text: child.expression.value,
      token: "JSXStringExpression",
    };
  }
  return null;
}

function dynamicTextMessage(child) {
  if (child.type === "JSXSpreadChild") {
    return "文字来自 JSX Spread，无法定位到唯一静态文字节点，当前保持只读。";
  }
  const expression = child.type === "JSXExpressionContainer" ? child.expression : null;
  if (expression?.type === "ConditionalExpression" || expression?.type === "LogicalExpression") {
    return "文字来自条件表达式；M3-A1 不改写运行时分支，当前保持只读。";
  }
  if (expression?.type === "CallExpression") {
    return "文字来自函数调用（包括国际化调用）；M3-A1 不改写运行时结果，当前保持只读。";
  }
  return "文字包含插值或运行时数据；M3-A1 只支持唯一直接静态文字节点，当前保持只读。";
}

function analyzeDirectText(element, textDataBinding = null) {
  const meaningful = [];
  for (const child of element.children) {
    const staticCandidate = staticTextCandidate(child);
    if (staticCandidate) {
      meaningful.push({ type: "static", candidate: staticCandidate });
      continue;
    }
    if (child.type === "JSXText" || (
      child.type === "JSXExpressionContainer"
      && child.expression.type === "JSXEmptyExpression"
    )) continue;
    if (child.type === "JSXExpressionContainer" || child.type === "JSXSpreadChild") {
      meaningful.push({ type: "dynamic", child });
      continue;
    }
    if (child.type === "JSXElement" || child.type === "JSXFragment") {
      meaningful.push({ type: "nested", child });
    }
  }
  let directTextIndex = 0;
  const textTargets = meaningful.flatMap((entry, index) => {
    if (entry.type !== "static") return [];
    const node = entry.candidate.node;
    if (node?.start == null || node?.end == null) return [];
    const targetDirectTextIndex = directTextIndex;
    directTextIndex += 1;
    return [{
      identity: `${node.start}-${node.end}-${index}`,
      directTextIndex: targetDirectTextIndex,
      sourceRange: { start: node.start, end: node.end },
      sourceKind: entry.candidate.kind,
      text: entry.candidate.text,
      writable: false,
    }];
  });

  if (meaningful.length === 0) {
    return { editableText: null, property: null, readOnlyReason: null, textTargets };
  }
  if (meaningful.length === 1 && meaningful[0].type === "static") {
    const editableText = meaningful[0].candidate;
    textTargets[0].writable = true;
    return {
      editableText,
      property: createResolvedProperty(TEXT_CONTENT_DEFINITION, {
        base: {
          token: editableText.token,
          rawToken: editableText.token,
          value: editableText.text,
        },
      }),
      readOnlyReason: null,
      textTargets,
    };
  }
  if (
    meaningful.length === 1
    && meaningful[0].type === "dynamic"
    && textDataBinding?.candidates?.length > 0
  ) {
    const editableText = {
      kind: "jsx-static-data",
      node: meaningful[0].child,
      start: null,
      end: null,
      text: null,
      token: "JSXStaticData",
      binding: textDataBinding,
    };
    const dataNode = meaningful[0].child;
    textTargets.push({
      identity: `${dataNode.start}-${dataNode.end}-data`,
      directTextIndex: 0,
      sourceRange: { start: dataNode.start, end: dataNode.end },
      sourceKind: "jsx-static-data",
      text: null,
      writable: true,
    });
    return {
      editableText,
      property: createResolvedProperty(TEXT_CONTENT_DEFINITION, {
        base: {
          token: editableText.token,
          rawToken: editableText.token,
          value: null,
        },
      }),
      readOnlyReason: null,
      textTargets,
    };
  }

  const staticCandidates = meaningful
    .filter((entry) => entry.type === "static")
    .map((entry) => entry.candidate);
  const dynamicEntry = meaningful.find((entry) => entry.type === "dynamic");
  const nestedEntry = meaningful.find((entry) => entry.type === "nested");
  const readOnlyReason = dynamicEntry
    ? createReadOnlyReason("DYNAMIC_EXPRESSION", dynamicTextMessage(dynamicEntry.child))
    : nestedEntry
      ? createReadOnlyReason("UNSUPPORTED_ADAPTER", "文字与子元素混合或由嵌套元素组成；M3-A1 只支持唯一直接静态文字节点。")
      : createReadOnlyReason("UNSUPPORTED_ADAPTER", "当前元素包含多个直接静态文字节点；为避免合并节点，M3-A1 保持只读。");
  const value = staticCandidates.length > 0
    ? staticCandidates.map((candidate) => candidate.text).join(" ")
    : null;
  return {
    editableText: null,
    property: createResolvedProperty(TEXT_CONTENT_DEFINITION, {
      base: {
        token: dynamicEntry ? "JSXExpression" : nestedEntry ? "JSXChildren" : "JSXTextMultiple",
        rawToken: dynamicEntry ? "JSXExpression" : nestedEntry ? "JSXChildren" : "JSXTextMultiple",
        value,
      },
    }),
    readOnlyReason,
    textTargets,
  };
}

function analyzeStaticHref(openingElement) {
  if (tagName(openingElement) !== "a") {
    return { editableHref: null, property: null, readOnlyReason: null };
  }
  const attribute = jsxAttribute(openingElement, "href");
  if (!attribute) return { editableHref: null, property: null, readOnlyReason: null };
  const editableHref = staticStringAttributeCandidate(openingElement, "href");
  if (editableHref) {
    return {
      editableHref,
      property: createResolvedProperty(HREF_DEFINITION, {
        base: {
          token: editableHref.token,
          rawToken: editableHref.token,
          value: editableHref.value,
        },
      }),
      readOnlyReason: null,
    };
  }
  const expression = attribute.value?.type === "JSXExpressionContainer"
    ? attribute.value.expression
    : null;
  const message = expression
    ? "链接地址来自动态表达式；M3-A2 只支持已有的静态 href 字符串，当前保持只读。"
    : "当前 href 不是静态字符串属性；M3-A2 不改写该属性，当前保持只读。";
  return {
    editableHref: null,
    property: createResolvedProperty(HREF_DEFINITION, {
      base: {
        token: expression ? "JSXExpression" : "JSXAttribute",
        rawToken: expression ? "JSXExpression" : "JSXAttribute",
        value: null,
      },
    }),
    readOnlyReason: createReadOnlyReason(
      expression ? "DYNAMIC_EXPRESSION" : "UNSUPPORTED_ADAPTER",
      message,
    ),
  };
}

function analyzeStaticTarget(openingElement) {
  if (tagName(openingElement) !== "a") {
    return { editableTarget: null, property: null, readOnlyReason: null, hasSafeBlankRel: false };
  }
  const attribute = jsxAttribute(openingElement, "target");
  if (!attribute) {
    return { editableTarget: null, property: null, readOnlyReason: null, hasSafeBlankRel: false };
  }
  const staticTarget = staticStringAttributeCandidate(openingElement, "target");
  const relValue = staticStringAttributeCandidate(openingElement, "rel")?.value || "";
  const relTokens = new Set(relValue.toLowerCase().split(/\s+/).filter(Boolean));
  const hasSafeBlankRel = relTokens.has("noopener") || relTokens.has("noreferrer");
  if (staticTarget && TARGET_DEFINITION.allowedValues.includes(staticTarget.value)) {
    return {
      editableTarget: staticTarget,
      property: createResolvedProperty(TARGET_DEFINITION, {
        base: {
          token: staticTarget.token,
          rawToken: staticTarget.token,
          value: staticTarget.value,
        },
      }),
      readOnlyReason: null,
      hasSafeBlankRel,
    };
  }
  const expression = attribute.value?.type === "JSXExpressionContainer"
    ? attribute.value.expression
    : null;
  const value = staticTarget?.value ?? null;
  const readOnlyReason = expression && !staticTarget
    ? createReadOnlyReason(
        "DYNAMIC_EXPRESSION",
        "打开方式来自动态表达式；M3-A3 只支持已有的静态 target 枚举，当前保持只读。",
      )
    : createReadOnlyReason(
        "UNSUPPORTED_ADAPTER",
        value
          ? `当前 target=${value} 不是 M3-A3 开放的标准枚举，当前保持只读。`
          : "当前 target 不是静态字符串属性；M3-A3 不改写该属性，当前保持只读。",
      );
  return {
    editableTarget: null,
    property: createResolvedProperty(TARGET_DEFINITION, {
      base: {
        token: staticTarget?.token || (expression ? "JSXExpression" : "JSXAttribute"),
        rawToken: staticTarget?.token || (expression ? "JSXExpression" : "JSXAttribute"),
        value,
      },
    }),
    readOnlyReason,
    hasSafeBlankRel,
  };
}

function directText(element) {
  return element.children
    .map((child) => staticTextCandidate(child)?.text)
    .filter(Boolean)
    .join(" ");
}

function splitResponsiveToken(token) {
  const parsed = parseTailwindEditContext(token);
  return {
    breakpoint: parsed.supportedForWrite ? parsed.context.breakpoint : null,
    token: parsed.token,
    context: parsed.context,
  };
}

function valueForToken(definition, token) {
  return STATIC_TAILWIND_ADAPTER.readToken(definition, token);
}

function authoredProperties(classes) {
  const result = {};
  for (const [property, definition] of Object.entries(STYLE_DEFINITIONS)) {
    const scopes = {};
    for (const fullToken of classes) {
      const parsed = splitResponsiveToken(fullToken);
      if (!parsed.breakpoint || !definition.tokenPattern.test(parsed.token)) continue;
      scopes[parsed.breakpoint] = {
        token: fullToken,
        rawToken: parsed.token,
        value: valueForToken(definition, parsed.token),
        context: parsed.context,
      };
    }
    if (Object.keys(scopes).length > 0) {
      result[property] = createResolvedProperty(definition, scopes);
    }
  }
  return result;
}

const TEXT_ENUM_STYLE_PROPERTIES = ["textDecoration", "textTransform", "whiteSpace"];

function textEnumTokenConflict(classes, property) {
  const byBreakpoint = new Map();
  for (const fullToken of classes) {
    const parsed = splitResponsiveToken(fullToken);
    if (!parsed.breakpoint) continue;
    const exact = textEnumTailwindTokenBelongsTo(property, parsed.token);
    const conflicting = conflictingTextEnumTailwindToken(property, parsed.token);
    if (!exact && !conflicting) continue;
    const entries = byBreakpoint.get(parsed.breakpoint) || [];
    entries.push({ fullToken, exact, conflicting });
    byBreakpoint.set(parsed.breakpoint, entries);
  }
  for (const [breakpoint, entries] of byBreakpoint) {
    if (entries.some((entry) => entry.conflicting) || entries.length > 1) {
      return {
        breakpoint,
        tokens: entries.map((entry) => entry.fullToken),
      };
    }
  }
  return null;
}

function textEnumTokenIndex(tokens, property, breakpoint) {
  const exactIndexes = [];
  const conflictingTokens = [];
  tokens.forEach((fullToken, index) => {
    const parsed = splitResponsiveToken(fullToken);
    if (parsed.breakpoint !== breakpoint) return;
    if (textEnumTailwindTokenBelongsTo(property, parsed.token)) exactIndexes.push(index);
    else if (conflictingTextEnumTailwindToken(property, parsed.token)) conflictingTokens.push(fullToken);
  });
  if (exactIndexes.length > 1 || conflictingTokens.length > 0) {
    const error = new Error(
      `${STYLE_DEFINITIONS[property].label}在 ${breakpoint} 存在同族冲突 Token，已停止写入。`,
    );
    error.code = "BOUNDARY_UNSUPPORTED";
    throw error;
  }
  return exactIndexes[0] ?? -1;
}

function styleTokenIndex(tokens, property, breakpoint) {
  if (TEXT_ENUM_STYLE_PROPERTIES.includes(property)) {
    return textEnumTokenIndex(tokens, property, breakpoint);
  }
  const definition = STYLE_DEFINITIONS[property];
  return tokens.findIndex((fullToken) => {
    const parsed = splitResponsiveToken(fullToken);
    return parsed.breakpoint === breakpoint && definition.tokenPattern.test(parsed.token);
  });
}

const SPACING_CASCADE = {
  paddingTop: [{ prefix: "p" }, { prefix: "py" }, { prefix: "pt" }],
  paddingRight: [{ prefix: "p" }, { prefix: "px" }, { prefix: "pr" }],
  paddingBottom: [{ prefix: "p" }, { prefix: "py" }, { prefix: "pb" }],
  paddingLeft: [{ prefix: "p" }, { prefix: "px" }, { prefix: "pl" }],
  marginTop: [{ prefix: "m", allowNegative: true }, { prefix: "my", allowNegative: true }, { prefix: "mt", allowNegative: true }],
  marginRight: [{ prefix: "m", allowNegative: true }, { prefix: "mx", allowNegative: true }, { prefix: "mr", allowNegative: true }],
  marginBottom: [{ prefix: "m", allowNegative: true }, { prefix: "my", allowNegative: true }, { prefix: "mb", allowNegative: true }],
  marginLeft: [{ prefix: "m", allowNegative: true }, { prefix: "mx", allowNegative: true }, { prefix: "ml", allowNegative: true }],
  rowGap: [{ prefix: "gap" }, { prefix: "gap-y" }],
  columnGap: [{ prefix: "gap" }, { prefix: "gap-x" }],
};

function cascadedSpacingProperty(classes, property) {
  const definition = STYLE_DEFINITIONS[property];
  const scopes = {};
  for (const candidate of SPACING_CASCADE[property] || []) {
    const prefixDefinition = {
      prefix: candidate.prefix,
      values: SPACING_VALUES,
      kind: "number",
      allowNegative: Boolean(candidate.allowNegative),
    };
    const pattern = new RegExp(`^${candidate.allowNegative ? "-?" : ""}${candidate.prefix}-(?:${[...SPACING_VALUES.values()].join("|")}|\\[\\d+px\\])$`);
    for (const fullToken of classes) {
      const parsed = splitResponsiveToken(fullToken);
      if (!parsed.breakpoint || !pattern.test(parsed.token)) continue;
      scopes[parsed.breakpoint] = {
        token: fullToken,
        rawToken: parsed.token,
        value: valueForToken(prefixDefinition, parsed.token),
        context: parsed.context,
      };
    }
  }
  return createResolvedProperty(definition, scopes);
}

function layoutForClasses(classes) {
  if (classes.includes("absolute")) return "absolute";
  if (classes.includes("grid")) return "grid";
  if (classes.includes("flex")) return "flex";
  return "flow";
}

function emptyStyleProperty(definition) {
  return createResolvedProperty(definition, {});
}

function propertiesForElement(node, classes, {
  completeSpacing = false,
  textDataBinding = null,
} = {}) {
  const textAnalysis = analyzeDirectText(node, textDataBinding);
  const hrefAnalysis = analyzeStaticHref(node.openingElement);
  const targetAnalysis = analyzeStaticTarget(node.openingElement);
  const editableText = textAnalysis.editableText;
  const properties = {};
  if (textAnalysis.property) properties.textContent = textAnalysis.property;
  if (hrefAnalysis.property) properties.href = hrefAnalysis.property;
  if (targetAnalysis.property) properties.target = targetAnalysis.property;
  Object.assign(properties, authoredProperties(classes));
  const layout = layoutForClasses(classes);
  if (completeSpacing) {
    for (const property of [
      "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
      "marginTop", "marginRight", "marginBottom", "marginLeft",
    ]) {
      properties[property] = cascadedSpacingProperty(classes, property);
    }
    properties.borderRadius ||= emptyStyleProperty(STYLE_DEFINITIONS.borderRadius);
    properties.backgroundColor ||= emptyStyleProperty(STYLE_DEFINITIONS.backgroundColor);
    properties.fontSize ||= emptyStyleProperty(STYLE_DEFINITIONS.fontSize);
  }
  const unresolvedColorToken = classes.find((fullToken) => {
    const parsed = splitResponsiveToken(fullToken);
    return /^text-\[(?:currentColor|inherit|initial|unset)\]$/i.test(parsed.token);
  }) || null;
  const unsupportedTypographyTokens = Object.fromEntries([
    ["fontFamily", classes.find((fullToken) => {
      const parsed = splitResponsiveToken(fullToken);
      return /^font-.+/.test(parsed.token)
        && !STYLE_DEFINITIONS.fontFamily.tokenPattern.test(parsed.token)
        && !STYLE_DEFINITIONS.fontWeight.tokenPattern.test(parsed.token);
    })],
    ["fontWeight", classes.find((fullToken) => {
      const parsed = splitResponsiveToken(fullToken);
      return /^font-\[.+\]$/.test(parsed.token) && !STYLE_DEFINITIONS.fontWeight.tokenPattern.test(parsed.token);
    })],
    ["lineHeight", classes.find((fullToken) => {
      const parsed = splitResponsiveToken(fullToken);
      return /^leading-\[.+\]$/.test(parsed.token) && !STYLE_DEFINITIONS.lineHeight.tokenPattern.test(parsed.token);
    })],
    ["letterSpacing", classes.find((fullToken) => {
      const parsed = splitResponsiveToken(fullToken);
      return /^-?tracking-\[.+\]$/.test(parsed.token) && !STYLE_DEFINITIONS.letterSpacing.tokenPattern.test(parsed.token);
    })],
    ["whiteSpace", classes.find((fullToken) => {
      const parsed = splitResponsiveToken(fullToken);
      return /^whitespace-\[.+\]$/.test(parsed.token) && !STYLE_DEFINITIONS.whiteSpace.tokenPattern.test(parsed.token);
    })],
    ...TEXT_ENUM_STYLE_PROPERTIES.map((property) => {
      const conflict = textEnumTokenConflict(classes, property);
      return [
        property,
        conflict
          ? `${conflict.breakpoint}:${conflict.tokens.join("|")}`
          : null,
      ];
    }),
  ].filter(([, token]) => token));
  if (textAnalysis.property && !properties.color) {
    properties.color = emptyStyleProperty(STYLE_DEFINITIONS.color);
  }
  if (textAnalysis.property) {
    properties.fontFamily ||= emptyStyleProperty(STYLE_DEFINITIONS.fontFamily);
    properties.fontWeight ||= emptyStyleProperty(STYLE_DEFINITIONS.fontWeight);
    properties.lineHeight ||= emptyStyleProperty(STYLE_DEFINITIONS.lineHeight);
    properties.letterSpacing ||= emptyStyleProperty(STYLE_DEFINITIONS.letterSpacing);
    properties.textAlign ||= emptyStyleProperty(STYLE_DEFINITIONS.textAlign);
    properties.textDecoration ||= emptyStyleProperty(STYLE_DEFINITIONS.textDecoration);
    properties.textTransform ||= emptyStyleProperty(STYLE_DEFINITIONS.textTransform);
    properties.whiteSpace ||= emptyStyleProperty(STYLE_DEFINITIONS.whiteSpace);
  }
  if (layout === "flex") {
    properties.alignItems ||= emptyStyleProperty(STYLE_DEFINITIONS.alignItems);
    properties.justifyContent ||= emptyStyleProperty(STYLE_DEFINITIONS.justifyContent);
  }
  if (completeSpacing && ["flex", "grid"].includes(layout)) {
    properties.gap ||= emptyStyleProperty(STYLE_DEFINITIONS.gap);
    properties.rowGap = cascadedSpacingProperty(classes, "rowGap");
    properties.columnGap = cascadedSpacingProperty(classes, "columnGap");
  }
  if (editableText && !properties.fontSize) {
    properties.fontSize = emptyStyleProperty(STYLE_DEFINITIONS.fontSize);
  }
  const styleReadOnlyReasons = Object.fromEntries(Object.entries(unsupportedTypographyTokens).map(([property, token]) => [
    property,
    createReadOnlyReason(
      "UNSUPPORTED_ADAPTER",
      `${STYLE_DEFINITIONS[property].label}来自 ${token}；当前单位或值语义尚未进入确定性转换器。`,
    ),
  ]));
  if (unresolvedColorToken) {
    styleReadOnlyReasons.color = createReadOnlyReason(
      "UNSUPPORTED_ADAPTER",
      `文字颜色来自 ${unresolvedColorToken}；当前值依赖级联语义，暂不创建覆盖。`,
    );
  }
  return {
    editableText,
    textTargets: textAnalysis.textTargets,
    editableHref: hrefAnalysis.editableHref,
    editableTarget: targetAnalysis.editableTarget,
    targetHasSafeBlankRel: targetAnalysis.hasSafeBlankRel,
    textReadOnlyReason: textAnalysis.readOnlyReason,
    hrefReadOnlyReason: hrefAnalysis.readOnlyReason,
    targetReadOnlyReason: targetAnalysis.readOnlyReason,
    styleReadOnlyReasons,
    layout,
    properties,
  };
}

function intrinsicTag(openingElement) {
  const name = openingElement.name;
  return name.type === "JSXIdentifier" && /^[a-z]/.test(name.name) ? name.name : null;
}

function componentTag(openingElement) {
  const name = openingElement.name;
  if (name.type === "JSXIdentifier" && /^[A-Z]/.test(name.name)) return name.name;
  if (name.type !== "JSXMemberExpression") return null;
  const segments = [];
  let current = name;
  while (current?.type === "JSXMemberExpression") {
    if (current.property?.type === "JSXIdentifier") segments.unshift(current.property.name);
    current = current.object;
  }
  if (current?.type === "JSXIdentifier") segments.unshift(current.name);
  return segments.length > 1 && /^[A-Z]/.test(segments[0]) ? segments.join(".") : null;
}

function sourcePoint(node, source, relativePath) {
  if (!node) return {
    sourcePath: relativePath,
    sourceId: `${relativePath}:1:1`,
    sourceSnippet: "",
  };
  return {
    sourcePath: relativePath,
    sourceId: `${relativePath}:${node.loc?.start.line || 1}:${(node.loc?.start.column || 0) + 1}`,
    sourceSnippet: source.slice(node.start ?? 0, node.end ?? 0).replace(/\s+/g, " ").trim().slice(0, 240),
  };
}

function staticExpressionPreview(expression) {
  const node = unwrapExpression(expression);
  if (!node) return null;
  if (["StringLiteral", "NumericLiteral", "BooleanLiteral"].includes(node.type)) return String(node.value);
  if (node.type === "NullLiteral") return "null";
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? "";
  }
  if (node.type === "ArrayExpression") {
    const values = node.elements.map((item) => staticExpressionPreview(item));
    return values.every((value) => value !== null) ? `[${values.join(", ")}]` : `[${node.elements.length} 项]`;
  }
  if (node.type === "ObjectExpression") {
    const keys = node.properties.flatMap((property) => {
      if (property.type !== "ObjectProperty" || property.computed) return [];
      if (property.key.type === "Identifier") return [property.key.name];
      if (property.key.type === "StringLiteral") return [property.key.value];
      return [];
    });
    return `{ ${keys.slice(0, 6).join(", ")}${keys.length > 6 ? ", …" : ""} }`;
  }
  return null;
}

function expressionValueType(expression) {
  const node = unwrapExpression(expression);
  if (node?.type === "StringLiteral" || node?.type === "TemplateLiteral") return "string";
  if (node?.type === "NumericLiteral") return "number";
  if (node?.type === "BooleanLiteral") return "boolean";
  if (node?.type === "ArrayExpression") return "array";
  if (node?.type === "ObjectExpression") return "object";
  if (node?.type === "JSXElement" || node?.type === "JSXFragment") return "element";
  return "unknown";
}

function provenanceStep(kind, label, point, valuePreview = null) {
  return {
    kind,
    label,
    sourcePath: point?.sourcePath || null,
    sourceId: point?.sourceId || null,
    sourceSnippet: point?.sourceSnippet || null,
    valuePreview,
  };
}

function valueOriginForExpression(expression, {
  source,
  relativePath,
  astIndex,
  componentName,
  via,
  label,
  seen = new Set(),
} = {}) {
  const node = unwrapExpression(expression);
  const point = sourcePoint(node, source, relativePath);
  if (!node) {
    return createValueOrigin({
      kind: "runtime-expression",
      label,
      via,
      valueType: "unknown",
      valuePreview: null,
      expressionType: null,
      static: false,
      confidence: "low",
      supportStatus: "blocked",
      ...point,
      chain: [provenanceStep("expression", "缺少可解析的源码表达式", point)],
    });
  }
  if (["StringLiteral", "NumericLiteral", "BooleanLiteral"].includes(node.type)
    || (node.type === "TemplateLiteral" && node.expressions.length === 0)) {
    const preview = staticExpressionPreview(node);
    return createValueOrigin({
      kind: via === "children" || via === "textContent" ? "jsx-static-text" : "jsx-static-prop",
      label,
      via,
      valueType: expressionValueType(node),
      valuePreview: preview,
      expressionType: node.type,
      static: true,
      confidence: "high",
      supportStatus: "supported",
      ...point,
      chain: [provenanceStep(via === "children" ? "children" : "prop", label, point, preview)],
    });
  }
  if (["ArrayExpression", "ObjectExpression"].includes(node.type)) {
    const kind = node.type === "ArrayExpression" ? "local-array" : "local-object";
    const preview = staticExpressionPreview(node);
    return createValueOrigin({
      kind,
      label,
      via,
      valueType: expressionValueType(node),
      valuePreview: preview,
      expressionType: node.type,
      static: preview !== null,
      confidence: "high",
      supportStatus: preview !== null ? "supported" : "unsupported",
      ...point,
      chain: [provenanceStep("expression", node.type === "ArrayExpression" ? "内联数组" : "内联对象", point, preview)],
    });
  }
  if (node.type === "Identifier") {
    const parameterNames = astIndex.componentParameters.get(componentName) || new Set();
    if (parameterNames.has(node.name)) {
      return createValueOrigin({
        kind: "component-input",
        label,
        via: node.name,
        valueType: "unknown",
        valuePreview: null,
        expressionType: node.type,
        static: false,
        confidence: "high",
        supportStatus: "planned",
        ...point,
        chain: [provenanceStep(node.name === "children" ? "children" : "prop", `组件输入 ${node.name}`, point)],
      });
    }
    const imported = astIndex.importsByName.get(node.name);
    if (imported) {
      return createValueOrigin({
        kind: "imported-value",
        label,
        via,
        valueType: "unknown",
        valuePreview: imported.source,
        expressionType: node.type,
        static: false,
        confidence: "high",
        supportStatus: imported.source.startsWith(".") || imported.source.startsWith("@/") ? "planned" : "blocked",
        ...point,
        chain: [provenanceStep("expression", `导入值 ${node.name} · ${imported.source}`, point, imported.source)],
      });
    }
    const declarations = astIndex.declarationsByName.get(node.name) || [];
    if (declarations.length === 1 && !seen.has(node.name)) {
      const declaration = declarations[0];
      const nextSeen = new Set(seen).add(node.name);
      const resolved = valueOriginForExpression(declaration.init, {
        source,
        relativePath,
        astIndex,
        componentName,
        via,
        label,
        seen: nextSeen,
      });
      const declarationPoint = sourcePoint(declaration.node, source, relativePath);
      return createValueOrigin({
        ...resolved,
        kind: resolved.kind === "jsx-static-prop" || resolved.kind === "jsx-static-text"
          ? "local-literal"
          : resolved.kind,
        sourcePath: declarationPoint.sourcePath,
        sourceId: declarationPoint.sourceId,
        sourceSnippet: declarationPoint.sourceSnippet,
        chain: [
          provenanceStep("local-declaration", `本地声明 ${node.name}`, declarationPoint, resolved.valuePreview),
          ...resolved.chain,
        ],
      });
    }
  }
  const preview = staticExpressionPreview(node);
  return createValueOrigin({
    kind: "runtime-expression",
    label,
    via,
    valueType: expressionValueType(node),
    valuePreview: preview,
    expressionType: node.type,
    static: false,
    confidence: ["ConditionalExpression", "LogicalExpression", "CallExpression", "MemberExpression", "Identifier"].includes(node.type)
      ? "high"
      : "medium",
    supportStatus: "unsupported",
    ...point,
    chain: [provenanceStep("expression", `运行时表达式 ${node.type}`, point, preview)],
  });
}

function componentCallsite(openingElement, source, relativePath, ownerComponent, astIndex, parentElementId = null) {
  const name = componentTag(openingElement);
  if (!name) return null;
  const classNameCandidate = staticClassNameCandidate(openingElement);
  const classNameAttribute = jsxAttribute(openingElement, "className");
  const props = openingElement.attributes.flatMap((attribute) => {
    if (attribute.type === "JSXSpreadAttribute") return ["...spread"];
    if (attribute.name?.type !== "JSXIdentifier") return [];
    return [attribute.name.name];
  });
  const point = sourcePoint(openingElement, source, relativePath);
  const childValues = [];
  for (const child of astIndex.parentByNode.get(openingElement)?.children || []) {
    const candidate = staticTextCandidate(child);
    if (candidate) {
      childValues.push(valueOriginForExpression(
        child.type === "JSXText" ? { ...child, type: "StringLiteral", value: candidate.text } : child.expression,
        { source, relativePath, astIndex, componentName: ownerComponent, via: "children", label: `${name} children` },
      ));
      continue;
    }
    if (child.type === "JSXExpressionContainer" && child.expression.type !== "JSXEmptyExpression") {
      childValues.push(valueOriginForExpression(child.expression, {
        source,
        relativePath,
        astIndex,
        componentName: ownerComponent,
        via: "children",
        label: `${name} children`,
      }));
    }
  }
  const propValues = openingElement.attributes.flatMap((attribute) => {
    if (attribute.type !== "JSXAttribute" || attribute.name?.type !== "JSXIdentifier") return [];
    const value = attribute.value;
    if (!value) {
      return [{
        name: attribute.name.name,
        origin: valueOriginForExpression({ ...attribute, type: "BooleanLiteral", value: true }, {
          source,
          relativePath,
          astIndex,
          componentName: ownerComponent,
          via: attribute.name.name,
          label: `${name}.${attribute.name.name}`,
        }),
      }];
    }
    const expression = value.type === "StringLiteral"
      ? value
      : value.type === "JSXExpressionContainer"
        ? value.expression
        : null;
    if (!expression || expression.type === "JSXEmptyExpression") return [];
    return [{
      name: attribute.name.name,
      origin: valueOriginForExpression(expression, {
        source,
        relativePath,
        astIndex,
        componentName: ownerComponent,
        via: attribute.name.name,
        label: `${name}.${attribute.name.name}`,
      }),
    }];
  });
  return {
    componentName: name,
    ownerComponent,
    sourcePath: relativePath,
    sourceId: point.sourceId,
    sourceHash: hashSource(source),
    sourceStart: openingElement.start,
    sourceEnd: openingElement.end,
    nameEnd: openingElement.name.end,
    sourceSnippet: source.slice(openingElement.start, openingElement.end),
    className: classNameCandidate ? {
      kind: classNameCandidate.kind,
      value: classNameCandidate.value,
      valueStart: classNameCandidate.start,
      valueEnd: classNameCandidate.end,
      attributeStart: classNameCandidate.attribute.start,
      attributeEnd: classNameCandidate.attribute.end,
    } : classNameAttribute ? {
      kind: "dynamic-expression",
      value: null,
      valueStart: null,
      valueEnd: null,
      attributeStart: classNameAttribute.start,
      attributeEnd: classNameAttribute.end,
    } : null,
    props,
    parentElementId,
    childValues,
    propValues,
  };
}

const LOCATOR_ATTRIBUTES = new Set([
  "id",
  "key",
  "name",
  "type",
  "role",
  "href",
  "title",
  "aria-label",
  "data-testid",
  "data-test-id",
]);

function locatorAttributeSignature(openingElement, { includeEditableHref = false } = {}) {
  const editableHrefAttribute = tagName(openingElement) === "a"
    ? staticStringAttributeCandidate(openingElement, "href")?.attribute
    : null;
  const attributeSignature = openingElement.attributes
    .flatMap((attribute) => {
      if (
        attribute.type !== "JSXAttribute"
        || (!includeEditableHref && attribute === editableHrefAttribute)
        || attribute.name?.type !== "JSXIdentifier"
        || !LOCATOR_ATTRIBUTES.has(attribute.name.name)
        || attribute.value?.type !== "StringLiteral"
      ) return [];
      return [`${attribute.name.name}=${attribute.value.value.trim()}`];
    })
    .sort()
    .join("&");
  const classNameCandidate = staticClassNameCandidate(openingElement);
  const stableClassTokens = classNameCandidate
    ? classNameCandidate.value
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .filter((fullToken) => {
          const { token } = splitResponsiveToken(fullToken);
          return !Object.values(STYLE_DEFINITIONS).some((definition) => definition.tokenPattern.test(token));
        })
        .sort()
    : [];
  return [attributeSignature, stableClassTokens.length > 0 ? `class-stable=${stableClassTokens.join(".")}` : ""]
    .filter(Boolean)
    .join("&");
}

function unwrapExpression(node) {
  let current = node;
  while (["TSAsExpression", "TSSatisfiesExpression", "TypeCastExpression", "ParenthesizedExpression"].includes(current?.type)) {
    current = current.expression;
  }
  return current;
}

function buildAstIndex(ast) {
  const parentByNode = new WeakMap();
  const arraysByName = new Map();
  const declarationsByName = new Map();
  const importsByName = new Map();
  const componentParameters = new Map();
  const calls = [];
  function parameterNames(parameters = []) {
    const names = new Set();
    for (const parameter of parameters) {
      const candidate = parameter.type === "AssignmentPattern" ? parameter.left : parameter;
      if (candidate?.type === "Identifier") names.add(candidate.name);
      if (candidate?.type === "ObjectPattern") {
        for (const property of candidate.properties) {
          if (property.type === "ObjectProperty") {
            const value = property.value?.type === "AssignmentPattern" ? property.value.left : property.value;
            if (value?.type === "Identifier") names.add(value.name);
          } else if (property.type === "RestElement" && property.argument?.type === "Identifier") {
            names.add(property.argument.name);
          }
        }
      }
    }
    return names;
  }
  function visit(node, parent = null) {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (parent) parentByNode.set(node, parent);
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") {
      const initializer = unwrapExpression(node.init);
      const declarations = declarationsByName.get(node.id.name) || [];
      declarations.push({ node, init: initializer });
      declarationsByName.set(node.id.name, declarations);
      if (initializer?.type === "ArrayExpression") {
        const entries = arraysByName.get(node.id.name) || [];
        entries.push(initializer);
        arraysByName.set(node.id.name, entries);
      }
      if (["ArrowFunctionExpression", "FunctionExpression"].includes(initializer?.type)) {
        componentParameters.set(node.id.name, parameterNames(initializer.params));
      }
    }
    if (node.type === "FunctionDeclaration" && node.id?.name) {
      componentParameters.set(node.id.name, parameterNames(node.params));
    }
    if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers || []) {
        if (specifier.local?.name) importsByName.set(specifier.local.name, { source: node.source.value });
      }
    }
    if (node.type === "CallExpression") calls.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) visit(child, node);
      } else if (value && typeof value === "object" && typeof value.type === "string") {
        visit(value, node);
      }
    }
  }
  visit(ast.program);
  return {
    parentByNode,
    arraysByName,
    declarationsByName,
    importsByName,
    componentParameters,
    calls,
  };
}

function directMemberTextReference(element) {
  const meaningful = element.children.filter((child) => {
    if (child.type === "JSXText") return Boolean(child.value.replace(/\s+/g, "").trim());
    if (child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") return false;
    return true;
  });
  if (meaningful.length !== 1 || meaningful[0].type !== "JSXExpressionContainer") return null;
  const expression = unwrapExpression(meaningful[0].expression);
  if (
    expression?.type !== "MemberExpression"
    || expression.computed
    || expression.object?.type !== "Identifier"
    || expression.property?.type !== "Identifier"
  ) return null;
  return {
    expression,
    objectName: expression.object.name,
    propertyName: expression.property.name,
  };
}

function enclosingFunction(node, parentByNode) {
  let current = parentByNode.get(node) || null;
  while (current) {
    if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(current.type)) return current;
    current = parentByNode.get(current) || null;
  }
  return null;
}

function functionBindingName(fn, parentByNode) {
  if (fn.type === "FunctionDeclaration") return fn.id?.name || null;
  const parent = parentByNode.get(fn);
  return parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier"
    ? parent.id.name
    : null;
}

function directArrayExpressions(expression, arraysByName) {
  const resolved = unwrapExpression(expression);
  if (resolved?.type === "ArrayExpression") return [resolved];
  if (resolved?.type !== "Identifier") return [];
  const candidates = arraysByName.get(resolved.name) || [];
  return candidates.length === 1 ? candidates : [];
}

function staticDataCandidates(arrayBindings, propertyName) {
  const candidates = [];
  arrayBindings.forEach(({ expression: arrayExpression, collectionName }, collectionIndex) => {
    arrayExpression.elements.forEach((element, itemIndex) => {
      const object = unwrapExpression(element);
      if (object?.type !== "ObjectExpression") return;
      const property = object.properties.find((candidate) => {
        if (candidate.type !== "ObjectProperty" || candidate.computed) return false;
        if (candidate.key.type === "Identifier") return candidate.key.name === propertyName;
        return candidate.key.type === "StringLiteral" && candidate.key.value === propertyName;
      });
      const value = unwrapExpression(property?.value);
      if (value?.type !== "StringLiteral") return;
      candidates.push({
        value: value.value,
        start: value.start,
        end: value.end,
        candidateIndex: candidates.length,
        collectionIndex,
        collectionName,
        itemIndex,
      });
    });
  });
  return candidates;
}

function staticObjectProperty(object, propertyName) {
  return object?.properties?.find((candidate) => {
    if (candidate.type !== "ObjectProperty" || candidate.computed) return false;
    if (candidate.key.type === "Identifier") return candidate.key.name === propertyName;
    return candidate.key.type === "StringLiteral" && candidate.key.value === propertyName;
  }) || null;
}

function staticRepeatKeyValue(node) {
  const value = unwrapExpression(node);
  if (value?.type === "StringLiteral" || value?.type === "NumericLiteral") return String(value.value);
  return null;
}

function resolveStaticRepeatKeyEvidence(repeatRoot, mapCallback, arrayBindings, source) {
  if (repeatRoot?.type !== "JSXElement") return null;
  const itemParameter = mapCallback?.params?.[0];
  if (itemParameter?.type !== "Identifier") return null;
  const keyAttribute = jsxAttribute(repeatRoot.openingElement, "key");
  const keyExpression = unwrapExpression(keyAttribute?.value?.type === "JSXExpressionContainer"
    ? keyAttribute.value.expression
    : null);
  if (
    keyExpression?.type !== "MemberExpression"
    || keyExpression.computed
    || keyExpression.object?.type !== "Identifier"
    || keyExpression.object.name !== itemParameter.name
    || keyExpression.property?.type !== "Identifier"
  ) return null;

  const propertyName = keyExpression.property.name;
  const candidates = [];
  let complete = true;
  arrayBindings.forEach(({ expression: arrayExpression, collectionName }, collectionIndex) => {
    arrayExpression.elements.forEach((element, itemIndex) => {
      const object = unwrapExpression(element);
      const property = object?.type === "ObjectExpression"
        ? staticObjectProperty(object, propertyName)
        : null;
      const stableKey = staticRepeatKeyValue(property?.value);
      if (stableKey == null || !collectionName) {
        complete = false;
        return;
      }
      candidates.push({ collectionIndex, collectionName, itemIndex, stableKey });
    });
  });
  if (!complete || candidates.length === 0) return null;
  const stableKeys = candidates.map((candidate) => candidate.stableKey);
  if (new Set(stableKeys).size !== stableKeys.length) return null;
  return {
    protocol: "StableRepeatKeyEvidence/v1",
    propertyName,
    expressionSource: source.slice(keyExpression.start, keyExpression.end),
    candidateCount: candidates.length,
    candidates,
  };
}

function returnedJsxElement(callback) {
  const body = unwrapExpression(callback?.body);
  if (["JSXElement", "JSXFragment"].includes(body?.type)) return body;
  if (body?.type !== "BlockStatement") return null;
  const returns = body.body
    .filter((statement) => statement.type === "ReturnStatement")
    .map((statement) => unwrapExpression(statement.argument))
    .filter((argument) => ["JSXElement", "JSXFragment"].includes(argument?.type));
  return returns.length === 1 ? returns[0] : null;
}

function resolveStaticDataTextBinding(element, astIndex, source) {
  const reference = directMemberTextReference(element);
  if (!reference) return null;
  const { parentByNode, arraysByName, calls } = astIndex;
  let cursor = reference.expression;
  let mapCallback = null;
  let mapCall = null;
  while (cursor) {
    if (["ArrowFunctionExpression", "FunctionExpression"].includes(cursor.type)) {
      const firstParam = cursor.params[0];
      const parent = parentByNode.get(cursor);
      const callee = unwrapExpression(parent?.callee);
      if (
        firstParam?.type === "Identifier"
        && firstParam.name === reference.objectName
        && parent?.type === "CallExpression"
        && parent.arguments[0] === cursor
        && callee?.type === "MemberExpression"
        && !callee.computed
        && callee.property?.type === "Identifier"
        && callee.property.name === "map"
      ) {
        mapCallback = cursor;
        mapCall = parent;
        break;
      }
    }
    cursor = parentByNode.get(cursor) || null;
  }
  if (!mapCallback || !mapCall) return null;

  const collection = unwrapExpression(mapCall.callee.object);
  let arrayExpressions = [];
  const ownerFunction = enclosingFunction(mapCallback, parentByNode);
  if (collection?.type === "Identifier" && ownerFunction) {
    const parameterIndex = ownerFunction.params.findIndex((parameter) => (
      parameter.type === "Identifier" && parameter.name === collection.name
    ));
    const ownerName = functionBindingName(ownerFunction, parentByNode);
    if (parameterIndex >= 0 && ownerName) {
      for (const call of calls) {
        const callee = unwrapExpression(call.callee);
        if (callee?.type !== "Identifier" || callee.name !== ownerName) continue;
        arrayExpressions.push(...directArrayExpressions(call.arguments[parameterIndex], arraysByName));
      }
    }
  }
  if (arrayExpressions.length === 0) {
    arrayExpressions = directArrayExpressions(collection, arraysByName);
  }
  arrayExpressions = [...new Set(arrayExpressions)];
  const arrayBindings = arrayExpressions.map((expression) => ({
    expression,
    collectionName: [...arraysByName.entries()].find(([, candidates]) => candidates.includes(expression))?.[0] || null,
  }));
  const candidates = staticDataCandidates(arrayBindings, reference.propertyName);
  if (candidates.length === 0) return null;
  const repeatRoot = returnedJsxElement(mapCallback);
  if (!repeatRoot) return null;
  const stableKeyEvidence = resolveStaticRepeatKeyEvidence(
    repeatRoot,
    mapCallback,
    arrayBindings,
    source,
  );
  if (stableKeyEvidence) {
    for (const candidate of candidates) {
      candidate.stableKey = stableKeyEvidence.candidates.find((keyCandidate) => (
        keyCandidate.collectionIndex === candidate.collectionIndex
        && keyCandidate.itemIndex === candidate.itemIndex
      ))?.stableKey ?? null;
    }
  }
  let ownerDeclaration = ownerFunction;
  while (
    ownerDeclaration
    && !["VariableDeclaration", "FunctionDeclaration"].includes(ownerDeclaration.type)
  ) {
    ownerDeclaration = parentByNode.get(ownerDeclaration) || null;
  }
  let statementCursor = mapCall;
  let repeatOverrideInsertPosition = null;
  while (statementCursor && statementCursor !== ownerFunction) {
    if (["ReturnStatement", "VariableDeclaration"].includes(statementCursor.type)) {
      repeatOverrideInsertPosition = statementCursor.start;
      break;
    }
    statementCursor = parentByNode.get(statementCursor) || null;
  }
  return {
    objectName: reference.objectName,
    propertyName: reference.propertyName,
    candidateCount: candidates.length,
    candidates,
    repeatRootStart: repeatRoot.start,
    ownerFunctionStart: ownerDeclaration?.start ?? ownerFunction?.start ?? null,
    repeatCallbackStart: mapCallback.start,
    repeatCallbackEnd: mapCallback.end,
    stableKeyEvidence: stableKeyEvidence
      ? {
          protocol: stableKeyEvidence.protocol,
          propertyName: stableKeyEvidence.propertyName,
          expressionSource: stableKeyEvidence.expressionSource,
          candidateCount: stableKeyEvidence.candidateCount,
        }
      : null,
    repeatOverrideInsertPosition: repeatOverrideInsertPosition
      ?? ownerDeclaration?.start
      ?? ownerFunction?.start
      ?? null,
  };
}

function renderedValueOrigin(element, source, relativePath, astIndex, componentName, textDataBinding = null) {
  const meaningful = element.children.filter((child) => {
    if (child.type === "JSXText") return Boolean(normalizeStaticText(child.value));
    if (child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") return false;
    return true;
  });
  if (meaningful.length === 0) return null;
  if (textDataBinding && meaningful.length === 1) {
    const point = sourcePoint(meaningful[0], source, relativePath);
    return createValueOrigin({
      kind: "local-array",
      label: "本地静态数组字段",
      via: `${textDataBinding.objectName}.${textDataBinding.propertyName}`,
      valueType: "string",
      valuePreview: `${textDataBinding.candidateCount} 个候选值`,
      expressionType: "MemberExpression",
      static: true,
      confidence: "high",
      supportStatus: "supported",
      ...point,
      chain: [provenanceStep(
        "local-declaration",
        `本地数组字段 ${textDataBinding.objectName}.${textDataBinding.propertyName}`,
        point,
        `${textDataBinding.candidateCount} 个候选值`,
      )],
    });
  }
  if (meaningful.length === 1) {
    const child = meaningful[0];
    const candidate = staticTextCandidate(child);
    if (candidate) {
      const expression = child.type === "JSXText"
        ? { ...child, type: "StringLiteral", value: candidate.text }
        : child.expression;
      return valueOriginForExpression(expression, {
        source,
        relativePath,
        astIndex,
        componentName,
        via: "textContent",
        label: "当前元素文字",
      });
    }
    if (child.type === "JSXExpressionContainer") {
      return valueOriginForExpression(child.expression, {
        source,
        relativePath,
        astIndex,
        componentName,
        via: "textContent",
        label: "当前元素文字",
      });
    }
    if (child.type === "JSXElement" || child.type === "JSXFragment") {
      const point = sourcePoint(child, source, relativePath);
      return createValueOrigin({
        kind: "nested-component",
        label: "嵌套元素生成的可见内容",
        via: "children",
        valueType: "element",
        valuePreview: null,
        expressionType: child.type,
        static: false,
        confidence: "high",
        supportStatus: "planned",
        ...point,
        chain: [provenanceStep("intrinsic-element", "嵌套 JSX 输出", point)],
      });
    }
  }
  const point = sourcePoint(element, source, relativePath);
  return createValueOrigin({
    kind: "runtime-expression",
    label: "混合或多来源可见内容",
    via: "children",
    valueType: "unknown",
    valuePreview: directText(element) || null,
    expressionType: "JSXChildren",
    static: false,
    confidence: "high",
    supportStatus: "unsupported",
    ...point,
    chain: [provenanceStep("intrinsic-element", "多个 children 共同生成内容", point, directText(element) || null)],
  });
}

function staticTextSignature(element, limit = 96) {
  const values = [];
  function collect(node) {
    if (!node || typeof node !== "object" || values.join(" ").length >= limit) return;
    if (node.type === "JSXElement") {
      const editableTextNode = analyzeDirectText(node).editableText?.node || null;
      for (const child of node.children) {
        if (child !== editableTextNode) collect(child);
      }
      return;
    }
    if (node.type === "JSXFragment") {
      for (const child of node.children) collect(child);
      return;
    }
    if (node.type === "JSXText") {
      const text = node.value.replace(/\s+/g, " ").trim();
      if (text) values.push(text);
      return;
    }
    if (node.type === "JSXExpressionContainer" && node.expression.type === "StringLiteral") {
      const text = node.expression.value.replace(/\s+/g, " ").trim();
      if (text) values.push(text);
      return;
    }
  }
  collect(element);
  return values.join(" ").slice(0, limit);
}

function locatorHash(value, length = 18) {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

function authorNodeIdentity(
  relativePath,
  componentName,
  semanticFingerprint,
  semanticOccurrence,
  tag,
) {
  const authorNodePath = `${semanticFingerprint}[${semanticOccurrence}]`;
  const authorNodeId = `author-${locatorHash([
    relativePath,
    componentName,
    authorNodePath,
    tag,
  ].join("::"))}`;
  return {
    version: "AuthorNodeIdentity/v2",
    authorNodeId,
    authorNodePath,
    locatorFingerprint: `node-${locatorHash(`${relativePath}::${authorNodeId}`)}`,
  };
}

function componentNameForVariable(node, fallback) {
  return node.id?.type === "Identifier" ? node.id.name : fallback;
}

function analyzeLiveSource(source, relativePath) {
  const ast = parseAst(source);
  const astIndex = buildAstIndex(ast);
  const entries = [];
  const componentUsages = [];
  const occurrences = new Map();
  const fallbackOccurrences = new Map();

  function visit(node, {
    parentId = null,
    depth = 0,
    componentName = "<module>",
    ancestorSegments = [],
    ancestorFingerprints = [],
    fallbackAncestorSegments = [],
    fallbackAncestorFingerprints = [],
  } = {}) {
    if (!node || typeof node !== "object") return;

    if (node.type === "FunctionDeclaration") {
      visit(node.body, {
        parentId,
        depth,
        componentName: node.id?.name || componentName,
        ancestorSegments,
        ancestorFingerprints,
        fallbackAncestorSegments,
        fallbackAncestorFingerprints,
      });
      return;
    }

    if (
      node.type === "VariableDeclarator"
      && node.id?.type === "Identifier"
      && node.init
    ) {
      visit(node.init, {
        parentId,
        depth,
        componentName: componentNameForVariable(node, componentName),
        ancestorSegments,
        ancestorFingerprints,
        fallbackAncestorSegments,
        fallbackAncestorFingerprints,
      });
      return;
    }

    if (node.type === "ExportDefaultDeclaration") {
      const nextName = node.declaration?.id?.name || "default";
      visit(node.declaration, {
        parentId,
        depth,
        componentName: nextName,
        ancestorSegments,
        ancestorFingerprints,
        fallbackAncestorSegments,
        fallbackAncestorFingerprints,
      });
      return;
    }

    if (node.type === "JSXElement") {
      const opening = node.openingElement;
      const usage = componentCallsite(opening, source, relativePath, componentName, astIndex, parentId);
      if (usage) componentUsages.push(usage);
      const tag = intrinsicTag(opening);
      let nextParentId = parentId;
      let nextDepth = depth;
      let nextAncestorSegments = ancestorSegments;
      let nextAncestorFingerprints = ancestorFingerprints;
      let nextFallbackAncestorSegments = fallbackAncestorSegments;
      let nextFallbackAncestorFingerprints = fallbackAncestorFingerprints;
      if (tag) {
        const attributes = locatorAttributeSignature(opening);
        const fallbackAttributes = locatorAttributeSignature(opening, { includeEditableHref: true });
        const descendantText = staticTextSignature(node);
        const fingerprintInput = [
          relativePath,
          componentName,
          ancestorSegments.join("/"),
          tag,
          attributes,
          descendantText,
        ].join("::");
        const semanticFingerprint = `shape-${locatorHash(fingerprintInput)}`;
        const semanticOccurrence = occurrences.get(semanticFingerprint) || 0;
        occurrences.set(semanticFingerprint, semanticOccurrence + 1);
        const fallbackFingerprintInput = [
          relativePath,
          componentName,
          fallbackAncestorSegments.join("/"),
          tag,
          fallbackAttributes,
          descendantText,
        ].join("::");
        const fallbackSemanticFingerprint = `shape-${locatorHash(fallbackFingerprintInput)}`;
        const fallbackSemanticOccurrence = fallbackOccurrences.get(fallbackSemanticFingerprint) || 0;
        fallbackOccurrences.set(fallbackSemanticFingerprint, fallbackSemanticOccurrence + 1);
        const identity = authorNodeIdentity(
          relativePath,
          componentName,
          semanticFingerprint,
          semanticOccurrence,
          tag,
        );
        const locatorOccurrence = 0;
        const id = liveElementId(relativePath, identity.locatorFingerprint, locatorOccurrence);
        const textDataBinding = resolveStaticDataTextBinding(node, astIndex, source);
        entries.push({
          id,
          node,
          opening,
          tag,
          parentId,
          depth,
          componentName,
          identityVersion: identity.version,
          authorNodeId: identity.authorNodeId,
          authorNodePath: identity.authorNodePath,
          locatorFingerprint: identity.locatorFingerprint,
          locatorOccurrence,
          semanticFingerprint,
          semanticOccurrence,
          ancestorFingerprints,
          fallbackSemanticFingerprint,
          fallbackSemanticOccurrence,
          fallbackAncestorFingerprints,
          hasEditableHref: Boolean(staticStringAttributeCandidate(opening, "href")),
          textDataBinding,
          renderedValueOrigin: renderedValueOrigin(
            node,
            source,
            relativePath,
            astIndex,
            componentName,
            textDataBinding,
          ),
        });
        nextParentId = id;
        nextDepth = depth + 1;
        nextAncestorSegments = [...ancestorSegments, `${semanticFingerprint}:${semanticOccurrence}`];
        nextAncestorFingerprints = [...ancestorFingerprints, semanticFingerprint];
        nextFallbackAncestorSegments = [...fallbackAncestorSegments, `${fallbackSemanticFingerprint}:${fallbackSemanticOccurrence}`];
        nextFallbackAncestorFingerprints = [...fallbackAncestorFingerprints, fallbackSemanticFingerprint];
      }
      for (const child of node.children) {
        visit(child, {
          parentId: nextParentId,
          depth: nextDepth,
          componentName,
          ancestorSegments: nextAncestorSegments,
          ancestorFingerprints: nextAncestorFingerprints,
          fallbackAncestorSegments: nextFallbackAncestorSegments,
          fallbackAncestorFingerprints: nextFallbackAncestorFingerprints,
        });
      }
      return;
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) {
          visit(child, {
            parentId,
            depth,
            componentName,
            ancestorSegments,
            ancestorFingerprints,
            fallbackAncestorSegments,
            fallbackAncestorFingerprints,
          });
        }
      } else if (value && typeof value === "object" && typeof value.type === "string") {
        visit(value, {
          parentId,
          depth,
          componentName,
          ancestorSegments,
          ancestorFingerprints,
          fallbackAncestorSegments,
          fallbackAncestorFingerprints,
        });
      }
    }
  }

  visit(ast.program);
  const counts = new Map();
  const semanticCounts = new Map();
  for (const entry of entries) {
    counts.set(entry.locatorFingerprint, (counts.get(entry.locatorFingerprint) || 0) + 1);
    semanticCounts.set(entry.semanticFingerprint, (semanticCounts.get(entry.semanticFingerprint) || 0) + 1);
  }
  const idRemap = new Map();
  for (const entry of entries) {
    const previousId = entry.id;
    entry.hrefLocatorIndependent = true;
    entry.locatorMatchCount = counts.get(entry.locatorFingerprint) || 1;
    entry.semanticMatchCount = semanticCounts.get(entry.semanticFingerprint) || 1;
    entry.locatorStatus = entry.locatorMatchCount === 1 ? "stable" : "ambiguous";
    entry.id = liveElementId(relativePath, entry.locatorFingerprint, entry.locatorOccurrence);
    idRemap.set(previousId, entry.id);
  }
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const repeatContexts = entries.flatMap((entry) => {
    const binding = entry.textDataBinding;
    if (binding?.repeatRootStart == null) return [];
    let rootNode = entry.node;
    while (rootNode && rootNode.start !== binding.repeatRootStart) {
      rootNode = astIndex.parentByNode.get(rootNode) || null;
    }
    return rootNode ? [{ start: rootNode.start, end: rootNode.end, binding }] : [];
  });
  for (const entry of entries) {
    entry.parentId = entry.parentId ? idRemap.get(entry.parentId) || entry.parentId : null;
    const repeatContext = repeatContexts
      .filter((context) => context.start <= entry.node.start && context.end >= entry.node.end)
      .sort((left, right) => (left.end - left.start) - (right.end - right.start))[0] || null;
    if (repeatContext) {
      entry.repeatStyleBinding = {
        ...repeatContext.binding,
        repeatRootElementId: entry.id,
        validatesRuntimeValue: Boolean(entry.textDataBinding),
      };
      delete entry.repeatStyleBinding.repeatRootStart;
    }
    if (entry.textDataBinding?.repeatRootStart != null) {
      if (repeatContext) {
        entry.textDataBinding.repeatRootElementId = entry.id;
        delete entry.textDataBinding.repeatRootStart;
      } else {
        entry.textDataBinding = null;
        entry.renderedValueOrigin = renderedValueOrigin(
          entry.node,
          source,
          relativePath,
          astIndex,
          entry.componentName,
          null,
        );
      }
    }
  }
  for (const usage of componentUsages) {
    usage.parentElementId = usage.parentElementId
      ? idRemap.get(usage.parentElementId) || usage.parentElementId
      : null;
  }
  for (const entry of entries) {
    const ancestorEntries = [];
    let parent = entry.parentId ? entryById.get(entry.parentId) : null;
    while (parent) {
      ancestorEntries.push(parent);
      parent = parent.parentId ? entryById.get(parent.parentId) : null;
    }
    entry.locatorAncestorAmbiguous = ancestorEntries.some((ancestor) => ancestor.locatorStatus === "ambiguous");
  }
  return { ast, entries, componentUsages };
}

export function liveElementId(relativePath, locatorFingerprint, occurrence = 0) {
  const digest = createHash("sha256")
    .update(`${relativePath}:${locatorFingerprint}:${occurrence}`)
    .digest("hex")
    .slice(0, 14);
  return `vcc-${digest}`;
}

function enforceTextDecorationPropagationBoundary(elements, elementById) {
  for (const element of elements) {
    if (!element.properties?.textDecoration) continue;
    let ancestor = element.parentId ? elementById.get(element.parentId) : null;
    let sourceKind = null;
    let sourceConflict = null;
    while (ancestor) {
      const ancestorValues = Object.values(
        ancestor.properties?.textDecoration?.scopes || {},
      ).map((scope) => scope.value);
      const conflict = textEnumTokenConflict(ancestor.classes || [], "textDecoration");
      if (ancestorValues.some((value) => value !== "none")) {
        sourceKind = "propagated";
        break;
      }
      if (conflict) {
        sourceKind = "unproven";
        sourceConflict = conflict;
        break;
      }
      ancestor = ancestor.parentId ? elementById.get(ancestor.parentId) : null;
    }
    if (!ancestor) continue;
    const reason = createReadOnlyReason(
      "UNSUPPORTED_ADAPTER",
      sourceKind === "propagated"
        ? `文字装饰线由祖先 ${ancestor.sourceId || ancestor.id} 传播；不得在当前 TextTarget 创建伪装来源的覆盖。`
        : `祖先 ${ancestor.sourceId || ancestor.id} 的文字装饰来自 ${sourceConflict?.tokens.join("、") || "无法证明的声明"}；当前无法证明是否存在装饰线传播，已停止写入。`,
    );
    element.propertyReadOnlyReasons.textDecoration = reason;
    element.propertyBoundaryDecisions.textDecoration = createBoundaryDecision({ reason });
    if (element.writeTargets) delete element.writeTargets.textDecoration;
    if (Array.isArray(element.editableProperties)) {
      element.editableProperties = element.editableProperties.filter((property) => (
        property !== "textDecoration"
      ));
      element.editable = element.editableProperties.length > 0;
    }
    if (sourceKind === "propagated") {
      element.propagatedPropertySources ||= {};
      element.propagatedPropertySources.textDecoration = {
        kind: "ancestor-propagation",
        confidence: "high",
        ownerElementId: ancestor.id,
        sourceId: ancestor.sourceId,
        sourcePath: ancestor.sourcePath,
        componentName: ancestor.componentName || null,
        tokenSource: "tailwind-theme",
      };
    }
  }
}

export function parseSourceModel(source, { relativePath = "unknown.tsx" } = {}) {
  const ast = parseAst(source);
  const elements = [];
  const elementById = new Map();

  function visit(node, parentId = null, depth = 0) {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXElement") {
      const opening = node.openingElement;
      const id = stringAttribute(opening, "data-vcc-id");
      const nextParentId = id || parentId;
      const nextDepth = id ? depth + 1 : depth;

      if (id) {
        if (elementById.has(id)) throw new Error(`Duplicate data-vcc-id: ${id}`);
        const classAttribute = jsxAttribute(opening, "className");
        if (!classAttribute || classAttribute.value?.type !== "StringLiteral") {
          throw new Error(`Element ${id} must use a static className string.`);
        }
        const classes = classAttribute.value.value.trim().split(/\s+/).filter(Boolean);
        const {
          editableText,
          textTargets,
          editableHref,
          editableTarget,
          targetHasSafeBlankRel,
          textReadOnlyReason,
          hrefReadOnlyReason,
          targetReadOnlyReason,
          styleReadOnlyReasons,
          layout,
          properties,
        } = propertiesForElement(node, classes, { completeSpacing: true });
        const tag = tagName(opening);
        const sourceId = `${relativePath}:${opening.loc.start.line}:${opening.loc.start.column + 1}`;
        const sourceHash = hashSource(source);
        const locatorFingerprint = `fixture-${id}-${opening.start}`;
        const selectionTargets = createSelectionTargets({
          elementId: id,
          parentElementId: parentId,
          tagName: tag,
          inputType: stringAttribute(opening, "type"),
          textNodes: textTargets,
          sourceRange: { start: opening.start, end: opening.end },
        });
        const propertyReadOnlyReasons = {
          ...(textReadOnlyReason ? { textContent: textReadOnlyReason } : {}),
          ...(hrefReadOnlyReason ? { href: hrefReadOnlyReason } : {}),
          ...(targetReadOnlyReason ? { target: targetReadOnlyReason } : {}),
          ...styleReadOnlyReasons,
        };
        const propertyBoundaryDecisions = Object.fromEntries(Object.keys(properties).map((property) => {
          const reason = propertyReadOnlyReasons[property] || null;
          return [property, reason
            ? createBoundaryDecision({ reason })
            : directDecisionForSourceProperty({
                property,
                definition: PROPERTY_REGISTRY[property],
                elementId: id,
                sourceId,
                sourcePath: relativePath,
                sourceHash,
                locatorFingerprint,
                mappingRevision: 0,
                textSourceKind: editableText?.kind ?? null,
              })];
        }));
        const writeTargets = Object.fromEntries(Object.keys(properties)
          .filter((property) => propertyBoundaryDecisions[property].result === "DIRECT")
          .map((property) => [property, createWriteTarget({
            definition: PROPERTY_REGISTRY[property],
            sourceAdapter: sourceAdapterForProperty(property, {
              textSourceKind: editableText?.kind ?? null,
            }),
            sourcePath: relativePath,
            sourceId,
            elementId: id,
            sourceHash,
            mappingRevision: 0,
            locatorFingerprint,
            context: Object.values(properties[property]?.scopes || {})
              .find((scope) => scope.context)?.context || createEditContext(),
          })]));
        const firstDirectDecision = Object.values(propertyBoundaryDecisions)
          .find((decision) => decision.result === "DIRECT");
        const element = {
          id,
          parentId,
          depth,
          tag,
          elementFamily: selectionTargets.element.family,
          selectionTargets,
          text: directText(node),
          classes,
          className: classAttribute.value.value,
          classValueStart: classAttribute.value.start + 1,
          classValueEnd: classAttribute.value.end - 1,
          textValueStart: editableText?.start ?? null,
          textValueEnd: editableText?.end ?? null,
          textSourceKind: editableText?.kind ?? null,
          hrefValueStart: editableHref?.start ?? null,
          hrefValueEnd: editableHref?.end ?? null,
          hrefSourceKind: editableHref?.kind ?? null,
          targetValueStart: editableTarget?.start ?? null,
          targetValueEnd: editableTarget?.end ?? null,
          targetSourceKind: editableTarget?.kind ?? null,
          targetHasSafeBlankRel,
          sourceId,
          sourcePath: relativePath,
          sourceHash,
          locatorFingerprint,
          mappingRevision: 0,
          layout,
          properties,
          boundaryDecision: firstDirectDecision || createBoundaryDecision({
            reason: Object.values(propertyReadOnlyReasons)[0] || createReadOnlyReason("UNSUPPORTED_ADAPTER"),
          }),
          propertyBoundaryDecisions,
          writeTargets,
          supplementalBoundaryDecisions: [],
          propertyReadOnlyReasons,
          children: [],
        };
        elements.push(element);
        elementById.set(id, element);
        if (parentId && elementById.has(parentId)) elementById.get(parentId).children.push(id);
      }

      for (const child of node.children) visit(child, nextParentId, nextDepth);
      return;
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) visit(child, parentId, depth);
      } else if (value && typeof value === "object" && typeof value.type === "string") {
        visit(value, parentId, depth);
      }
    }
  }

  visit(ast.program);
  enforceTextDecorationPropagationBoundary(elements, elementById);
  if (elements.length === 0) {
    throw new Error("No editable elements found. Add stable data-vcc-id attributes to the fixture.");
  }

  return {
    elements,
    roots: elements.filter((element) => element.parentId === null).map((element) => element.id),
  };
}

function liveModelFromAnalysis(source, analysis, {
  relativePath = "unknown.tsx",
  mappingRevision = 0,
} = {}) {
  const sourceHash = hashSource(source);
  const elements = [];
  const elementById = new Map();
  for (const entry of analysis.entries) {
    const { id, node, opening, tag, parentId, depth } = entry;
    const classAttribute = jsxAttribute(opening, "className");
    const staticClassName = staticClassNameCandidate(opening);
    const styleWritable = !classAttribute || Boolean(staticClassName);
    const classes = staticClassName
      ? staticClassName.value.trim().split(/\s+/).filter(Boolean)
      : [];
    const details = propertiesForElement(node, classes, {
      completeSpacing: styleWritable,
      textDataBinding: entry.textDataBinding,
    });
    const hrefReadOnlyReason = details.hrefReadOnlyReason || (
      details.editableHref && !entry.hrefLocatorIndependent
        ? createReadOnlyReason(
            "AMBIGUOUS_SOURCE",
            "移除 href 值后无法唯一定位该链接；为避免修改后元素身份漂移，M3-A2 保持该 href 只读。",
          )
        : null
    );
    const propertyTokenSource = (property, definition) => {
      if (property === "textContent") {
        return details.editableText?.kind === "jsx-static-data"
          ? "jsx-static-data"
          : details.editableText
            ? "jsx-static-text"
            : "runtime-expression";
      }
      if (property === "href") {
        return details.editableHref ? "jsx-static-attribute" : "runtime-expression";
      }
      if (property === "target") {
        return details.editableTarget ? "jsx-static-attribute" : "runtime-expression";
      }
      const tokens = Object.values(definition?.scopes || {}).map((scope) => scope.rawToken || scope.token);
      if (tokens.some((token) => /\[var\(--/.test(token))) return "css-variable";
      if (tokens.some((token) => token.includes("["))) return "literal";
      return "tailwind-theme";
    };
    let editableProperties = entry.locatorStatus === "stable"
      ? LIVE_EDITABLE_PROPERTIES.filter((property) => {
          if (!details.properties[property]) return false;
          if (property === "textContent") return Boolean(details.editableText);
          if (property === "href") return Boolean(details.editableHref && entry.hrefLocatorIndependent);
          if (property === "target") return Boolean(details.editableTarget);
          if (details.styleReadOnlyReasons?.[property]) return false;
          return styleWritable
            && propertyTokenSource(property, details.properties[property]) !== "css-variable";
        })
      : [];
    const repeatStyleSafetyReason = entry.repeatStyleBinding
      && !entry.repeatStyleBinding.stableKeyEvidence
      ? createReadOnlyReason(
          "AMBIGUOUS_SOURCE",
          "当前重复列表只有实例序号和数量，没有可核对的稳定数据 Key，已停止实例样式写入。",
        )
      : null;
    if (repeatStyleSafetyReason) {
      editableProperties = editableProperties.filter((property) => (
        ["textContent", "href", "target"].includes(property)
      ));
    }
    const sourceId = `${relativePath}:${opening.loc.start.line}:${opening.loc.start.column + 1}`;
    const selectionTargets = createSelectionTargets({
      elementId: id,
      parentElementId: parentId,
      tagName: tag,
      inputType: stringAttribute(opening, "type"),
      textNodes: details.textTargets,
      sourceRange: { start: opening.start, end: opening.end },
    });
    const authoredPropertyOwners = Object.fromEntries(Object.entries(details.properties)
          .filter(([property]) => ["textContent", "href", "target"].includes(property) || Boolean(staticClassName))
          .filter(([, definition]) => definition.scopes && Object.keys(definition.scopes).length > 0)
          .map(([property, definition]) => {
            const tokenSource = propertyTokenSource(property, definition);
            return [property, {
              kind: entry.componentName === "<module>" ? "jsx-element" : "component-definition",
              scope: "source-definition",
              confidence: "high",
              sourceId,
              sourcePath: relativePath,
              componentName: entry.componentName,
              ownerElementId: id,
              tokenSource,
            }];
          }));
    const dynamicClassSource = classAttribute && !staticClassName
      ? source.slice(classAttribute.start, classAttribute.end)
      : null;
    const dynamicClassExpression = dynamicClassSource
      ? dynamicClassSource.replace(/^className\s*=\s*/, "").trim()
      : null;
    const dynamicStyleOwner = !dynamicClassSource
      ? null
      : /\bcva\b|\b[A-Za-z_$][\w$]*Variants?\b/.test(dynamicClassExpression)
        ? { kind: "cva-variant", confidence: "medium", source: dynamicClassSource }
        : /\bprops\??\.className\b/.test(dynamicClassExpression) || /^\{\s*className\s*\}$/.test(dynamicClassExpression)
          ? { kind: "component-prop", confidence: "medium", source: dynamicClassSource }
          : { kind: "dynamic-expression", confidence: "low", source: dynamicClassSource };
    const readOnlyReason = readOnlyReasonForLiveElement({
      locatorStatus: entry.locatorStatus,
      staticClassName,
      classAttributePresent: Boolean(classAttribute),
      editableProperties,
      propertyOwners: authoredPropertyOwners,
      dynamicStyleOwner,
      textReadOnlyReason: details.textReadOnlyReason || hrefReadOnlyReason || details.targetReadOnlyReason,
    });
    const propertyReadOnlyReasons = Object.fromEntries(Object.keys(details.properties)
      .filter((property) => !editableProperties.includes(property))
      .map((property) => [property, readOnlyReasonForProperty({
        property,
        propertyOwner: authoredPropertyOwners[property],
        elementReason: readOnlyReason,
        propertyReason: property === "textContent"
          ? details.textReadOnlyReason
          : property === "href"
            ? hrefReadOnlyReason
            : property === "target"
              ? details.targetReadOnlyReason
              : details.styleReadOnlyReasons?.[property]
                ? details.styleReadOnlyReasons[property]
              : repeatStyleSafetyReason,
      })]));
    const propertyBoundaryDecisions = Object.fromEntries(Object.keys(details.properties).map((property) => {
      const reason = propertyReadOnlyReasons[property] || null;
      const resolvedContext = Object.values(details.properties[property]?.scopes || {})
        .find((scope) => scope.context)?.context || createEditContext();
      return [property, editableProperties.includes(property)
        ? directDecisionForSourceProperty({
            property,
            definition: PROPERTY_REGISTRY[property],
            elementId: id,
            sourceId,
            sourcePath: relativePath,
            sourceHash,
            locatorFingerprint: entry.locatorFingerprint,
            mappingRevision,
            textSourceKind: details.editableText?.kind ?? null,
            context: resolvedContext,
          })
        : createBoundaryDecision({ reason })];
    }));
    const firstDirectDecision = Object.values(propertyBoundaryDecisions)
      .find((decision) => decision.result === "DIRECT");
    const dynamicStyleReason = readOnlyReasonForDynamicStyleOwner(dynamicStyleOwner);
    const supplementalBoundaryDecisions = dynamicStyleReason
      ? [{
          id: "dynamicStyle",
          label: "动态样式",
          decision: createBoundaryDecision({ reason: dynamicStyleReason }),
        }]
      : [];
    const element = {
      id,
      parentId,
      depth,
      tag,
      elementFamily: selectionTargets.element.family,
      selectionTargets,
      text: directText(node),
      classes,
      className: staticClassName ? staticClassName.value : null,
      classValueStart: staticClassName?.start ?? null,
      classValueEnd: staticClassName?.end ?? null,
      classAttributeStart: classAttribute?.start ?? null,
      classAttributeEnd: classAttribute?.end ?? null,
      classInsertPosition: classAttribute ? null : opening.name.end,
      instanceOverrideName: staticClassName?.instanceOverrideName || null,
      instanceItemName: staticClassName?.instanceItemName || null,
      textValueStart: details.editableText?.start ?? null,
      textValueEnd: details.editableText?.end ?? null,
      textSourceKind: details.editableText?.kind ?? null,
      textDataBinding: details.editableText?.binding || null,
      repeatStyleBinding: entry.repeatStyleBinding || null,
      renderedValueOrigin: entry.renderedValueOrigin || null,
      hrefValueStart: details.editableHref?.start ?? null,
      hrefValueEnd: details.editableHref?.end ?? null,
      hrefSourceKind: details.editableHref?.kind ?? null,
      targetValueStart: details.editableTarget?.start ?? null,
      targetValueEnd: details.editableTarget?.end ?? null,
      targetSourceKind: details.editableTarget?.kind ?? null,
      targetHasSafeBlankRel: details.targetHasSafeBlankRel,
      sourceId,
      sourcePath: relativePath,
      sourceHash,
      sourceStart: opening.start,
      sourceEnd: opening.end,
      sourceSnippet: source.slice(opening.start, opening.end),
      componentName: entry.componentName,
      identityVersion: entry.identityVersion,
      authorNodeId: entry.authorNodeId,
      authorNodePath: entry.authorNodePath,
      locatorFingerprint: entry.locatorFingerprint,
      locatorOccurrence: entry.locatorOccurrence,
      locatorMatchCount: entry.locatorMatchCount,
      semanticFingerprint: entry.semanticFingerprint,
      semanticMatchCount: entry.semanticMatchCount,
      locatorAncestorAmbiguous: entry.locatorAncestorAmbiguous,
      locatorStatus: entry.locatorStatus,
      hrefLocatorIndependent: entry.hrefLocatorIndependent,
      mappingRevision,
      layout: details.layout,
      properties: details.properties,
      propertyOwners: authoredPropertyOwners,
      layoutPropertyOwners: {},
      dynamicStyleOwner,
      styleOrigin: staticClassName ? "static-class" : classAttribute ? "dynamic-class" : "none",
      editable: editableProperties.length > 0,
      editableProperties,
      boundaryDecision: firstDirectDecision || createBoundaryDecision({
        reason: readOnlyReason || createReadOnlyReason("UNSUPPORTED_ADAPTER"),
      }),
      readOnlyReason,
      propertyReadOnlyReasons,
      propertyBoundaryDecisions,
      supplementalBoundaryDecisions,
      editReason: readOnlyReason?.message || null,
      runtimeScope: "source-definition",
      children: [],
    };
    elements.push(element);
    elementById.set(id, element);
    if (parentId && elementById.has(parentId)) elementById.get(parentId).children.push(id);
  }
  for (const element of elements) {
    const parent = element.parentId ? elementById.get(element.parentId) : null;
    if (!parent || !["flex", "grid"].includes(parent.layout)) continue;
    for (const property of ["gap", "rowGap", "columnGap"]) {
      if (!parent.properties[property]) continue;
      element.layoutPropertyOwners[property] = {
        kind: "parent-layout",
        confidence: "high",
        ownerElementId: parent.id,
        sourceId: parent.sourceId,
        sourcePath: parent.sourcePath,
        componentName: parent.componentName,
      };
    }
  }
  enforceTextDecorationPropagationBoundary(elements, elementById);
  return {
    sourceHash,
    elements,
    roots: elements.filter((element) => element.parentId === null).map((element) => element.id),
    componentUsages: analysis.componentUsages || [],
  };
}

export function parseLiveSourceModel(source, {
  relativePath = "unknown.tsx",
  mappingRevision = 0,
} = {}) {
  const analysis = analyzeLiveSource(source, relativePath);
  return liveModelFromAnalysis(source, analysis, { relativePath, mappingRevision });
}

export function instrumentLiveSource(source, {
  relativePath = "unknown.tsx",
  injectBridge = false,
} = {}) {
  const analysis = analyzeLiveSource(source, relativePath);
  const editor = new MagicString(source);
  let bridgeInjected = false;
  for (const entry of analysis.entries) {
    const { opening, tag, id } = entry;
    const insertionPoint = opening.end - (opening.selfClosing ? 2 : 1);
    editor.appendLeft(insertionPoint, ` data-vcc-source-id="${id}"`);
    const stableKeyExpression = entry.repeatStyleBinding?.stableKeyEvidence?.expressionSource;
    if (stableKeyExpression) {
      editor.appendLeft(
        insertionPoint,
        ` data-vcc-repeat-key={String(${stableKeyExpression})}`,
      );
    }
    if (injectBridge && tag === "body" && !bridgeInjected) {
      editor.appendLeft(opening.end, '<script src="/__vcc/bridge.js" defer></script>');
      bridgeInjected = true;
    }
  }
  return {
    source: editor.toString(),
    model: liveModelFromAnalysis(source, analysis, { relativePath }),
    bridgeInjected,
  };
}

export function resolvePropertyAtWidth(element, property, width) {
  const definition = element.properties[property];
  if (!definition) return null;
  let resolved = null;
  for (const breakpoint of BREAKPOINTS) {
    if (breakpoint.minWidth > width) break;
    if (definition.scopes[breakpoint.id]) {
      resolved = {
        breakpoint: breakpoint.id,
        ...definition.scopes[breakpoint.id],
      };
    }
  }
  return resolved;
}

function tokenForValue(property, value) {
  const definition = STYLE_DEFINITIONS[property];
  if (!definition) throw new Error(`Unsupported style property: ${property}`);
  return STATIC_TAILWIND_ADAPTER.writeToken(definition, value);
}

function unsupportedBoundary(message) {
  const error = new Error(message);
  error.code = "BOUNDARY_UNSUPPORTED";
  return error;
}

function walkAst(node, visitor) {
  if (!node || typeof node !== "object" || typeof node.type !== "string") return;
  visitor(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) walkAst(child, visitor);
    } else if (value && typeof value === "object" && typeof value.type === "string") {
      walkAst(value, visitor);
    }
  }
}

function jsxOpeningAt(ast, sourceStart) {
  const matches = [];
  walkAst(ast.program, (node) => {
    if (node.type === "JSXOpeningElement" && node.start === sourceStart) matches.push(node);
  });
  return matches.length === 1 ? matches[0] : null;
}

function componentFunction(ast, componentName) {
  const matches = [];
  walkAst(ast.program, (node) => {
    if (node.type === "FunctionDeclaration" && node.id?.name === componentName) {
      matches.push({ fn: node, declaration: node });
      return;
    }
    if (node.type !== "VariableDeclarator" || node.id?.type !== "Identifier" || node.id.name !== componentName) return;
    const initializer = unwrapExpression(node.init);
    if (["ArrowFunctionExpression", "FunctionExpression"].includes(initializer?.type)) {
      matches.push({ fn: initializer, declaration: node });
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

function propertyKeyName(property) {
  const key = property?.key;
  if (key?.type === "Identifier") return key.name;
  if (key?.type === "StringLiteral") return key.value;
  return null;
}

function componentPropsContainer(ast, componentName) {
  const expectedName = `${componentName}Props`;
  const matches = [];
  walkAst(ast.program, (node) => {
    if (node.type === "TSInterfaceDeclaration" && node.id?.name === expectedName) {
      matches.push({ body: node.body, members: node.body.body || [] });
    }
    if (
      node.type === "TSTypeAliasDeclaration"
      && node.id?.name === expectedName
      && node.typeAnnotation?.type === "TSTypeLiteral"
    ) {
      matches.push({ body: node.typeAnnotation, members: node.typeAnnotation.members || [] });
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

function expressionReferencesIdentifier(node, name) {
  let found = false;
  walkAst(node, (candidate) => {
    if (candidate.type === "Identifier" && candidate.name === name) found = true;
  });
  return found;
}

function firstComponentIntrinsicOpening(fn) {
  const openings = [];
  function visit(node, nestedFunction = false) {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    const isFunction = ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node.type);
    if (node !== fn && isFunction) return;
    if (node.type === "JSXOpeningElement" && intrinsicTag(node)) openings.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) visit(child, nestedFunction || isFunction);
      } else if (value && typeof value === "object" && typeof value.type === "string") {
        visit(value, nestedFunction || isFunction);
      }
    }
  }
  visit(fn);
  return openings.sort((left, right) => left.start - right.start)[0] || null;
}

function appendObjectPatternProperty(editor, source, objectPattern, propertyName) {
  if (objectPattern.properties.some((property) => property.type === "RestElement")) {
    throw unsupportedBoundary("组件参数使用了 Rest 解构，当前不能确定性插入实例样式输入。");
  }
  if (objectPattern.properties.some((property) => propertyKeyName(property) === propertyName)) return false;
  const patternSyntaxEnd = objectPattern.typeAnnotation?.start ?? objectPattern.end;
  const closingBrace = source.lastIndexOf("}", patternSyntaxEnd - 1);
  if (closingBrace < objectPattern.start) {
    throw unsupportedBoundary("组件参数的对象解构边界无法安全定位。");
  }
  const fragment = source.slice(objectPattern.start, closingBrace + 1);
  if (fragment.includes("\n")) {
    const closingLineStart = source.lastIndexOf("\n", closingBrace - 1) + 1;
    const closingIndent = source.slice(closingLineStart, closingBrace);
    editor.appendLeft(closingLineStart, `${closingIndent}  ${propertyName},\n`);
  } else {
    const lastProperty = objectPattern.properties.at(-1);
    const separator = lastProperty && !source.slice(lastProperty.end, closingBrace).includes(",") ? "," : "";
    if (lastProperty) editor.overwrite(lastProperty.end, closingBrace, `${separator} ${propertyName} `);
    else editor.appendLeft(closingBrace, propertyName);
  }
  return true;
}

function appendOptionalStringMember(editor, source, container, propertyName) {
  if (container.members.some((member) => propertyKeyName(member) === propertyName)) return false;
  const closingBrace = container.body.end - 1;
  const closingLineStart = source.lastIndexOf("\n", closingBrace - 1) + 1;
  const closingIndent = source.slice(closingLineStart, closingBrace);
  editor.appendLeft(closingLineStart, `${closingIndent}  ${propertyName}?: string;\n`);
  return true;
}

function updateComponentDefinitionClassName(source, {
  componentName,
  rootSourceStart,
}) {
  const ast = parseAst(source);
  const component = componentFunction(ast, componentName);
  if (!component) throw unsupportedBoundary(`组件 ${componentName} 的定义不唯一，已停止自动修改。`);
  const parameter = component.fn.params?.[0];
  if (parameter?.type !== "ObjectPattern") {
    throw unsupportedBoundary(`组件 ${componentName} 未使用可安全扩展的对象解构参数。`);
  }
  const rootOpening = jsxOpeningAt(ast, rootSourceStart) || firstComponentIntrinsicOpening(component.fn);
  if (!rootOpening || !intrinsicTag(rootOpening)) {
    throw unsupportedBoundary(`组件 ${componentName} 的根元素无法唯一定位。`);
  }
  const editor = new MagicString(source);
  const hasParameter = parameter.properties.some((property) => propertyKeyName(property) === "className");
  const propsContainer = componentPropsContainer(ast, componentName);
  if (!hasParameter) {
    if (!propsContainer) throw unsupportedBoundary(`组件 ${componentName} 缺少可安全扩展的 ${componentName}Props 类型。`);
    appendOptionalStringMember(editor, source, propsContainer, "className");
    appendObjectPatternProperty(editor, source, parameter, "className");
  }

  const attribute = jsxAttribute(rootOpening, "className");
  const expression = attribute?.value?.type === "JSXExpressionContainer"
    ? unwrapExpression(attribute.value.expression)
    : null;
  const alreadyForwarded = expressionReferencesIdentifier(expression, "className");
  if (!alreadyForwarded) {
    const staticCandidate = staticClassNameCandidate(rootOpening);
    if (!attribute) {
      editor.appendLeft(rootOpening.name.end, " className={className}");
    } else if (staticCandidate && ["jsx-string-attribute", "jsx-static-template"].includes(staticCandidate.kind)) {
      const baseClass = staticCandidate.value.trim();
      const mergedAttribute = "className={`" + baseClass + (baseClass ? " " : "") + "${className ?? \"\"}`}";
      editor.overwrite(attribute.start, attribute.end, mergedAttribute);
    } else if (expression?.type === "TemplateLiteral") {
      editor.appendLeft(expression.end - 1, ' ${className ?? ""}');
    } else {
      throw unsupportedBoundary(`组件 ${componentName} 的根 className 不是可安全追加的模板表达式。`);
    }
  }
  return { source: editor.toString(), changed: editor.hasChanged() };
}

function updateComponentCallsiteClassName(source, {
  sourceStart,
  property,
  value,
  breakpoint,
}) {
  const definition = STYLE_DEFINITIONS[property];
  if (!definition) throw unsupportedBoundary(`属性 ${property} 不能通过组件调用位置写入。`);
  const ast = parseAst(source);
  const opening = jsxOpeningAt(ast, sourceStart);
  if (!opening || !componentTag(opening)) throw unsupportedBoundary("组件调用位置已经变化，请重新选择当前实例。");
  const rawAfterToken = tokenForValue(property, value);
  const afterToken = breakpoint === "base" ? rawAfterToken : `${breakpoint}:${rawAfterToken}`;
  const candidate = staticClassNameCandidate(opening);
  const attribute = jsxAttribute(opening, "className");
  const editor = new MagicString(source);
  let beforeToken = null;
  if (candidate && ["jsx-string-attribute", "jsx-static-template"].includes(candidate.kind)) {
    const tokens = candidate.value.trim().split(/\s+/).filter(Boolean);
    const currentIndex = styleTokenIndex(tokens, property, breakpoint);
    beforeToken = currentIndex >= 0 ? tokens[currentIndex] : null;
    if (beforeToken !== afterToken) {
      if (currentIndex >= 0) tokens[currentIndex] = afterToken;
      else tokens.push(afterToken);
      editor.overwrite(candidate.start, candidate.end, tokens.join(" "));
    }
  } else if (!attribute) {
    editor.appendLeft(opening.name.end, ` className=${JSON.stringify(afterToken)}`);
  } else {
    throw unsupportedBoundary("当前组件调用位置使用动态 className，无法确定性合并实例覆盖。");
  }
  return {
    source: editor.toString(),
    changed: editor.hasChanged(),
    beforeToken,
    afterToken,
  };
}

export function updateComponentCallsiteStyleSources({
  definitionSource,
  callsiteSource,
  componentName,
  definitionRootSourceStart,
  callsiteSourceStart,
  definitionSourcePath,
  callsiteSourcePath,
  callsiteSourceId,
  elementId,
  property,
  value,
  breakpoint = "base",
  updates = null,
}) {
  const normalizedUpdates = Array.isArray(updates) && updates.length
    ? updates
    : [{ property, value, breakpoint }];
  for (const update of normalizedUpdates) {
    if (!BREAKPOINTS.some((candidate) => candidate.id === (update.breakpoint || "base"))) {
      throw new Error(`Unsupported breakpoint: ${update.breakpoint}`);
    }
  }
  const sameSource = definitionSourcePath === callsiteSourcePath;
  let nextCallsiteSource = callsiteSource;
  const callsiteChanges = [];
  for (const update of normalizedUpdates) {
    const change = updateComponentCallsiteClassName(nextCallsiteSource, {
      sourceStart: callsiteSourceStart,
      property: update.property,
      value: update.value,
      breakpoint: update.breakpoint || "base",
    });
    nextCallsiteSource = change.source;
    callsiteChanges.push({
      ...change,
      property: update.property,
      value: update.value,
      breakpoint: update.breakpoint || "base",
    });
  }
  const definitionInput = sameSource ? nextCallsiteSource : definitionSource;
  const definitionChange = updateComponentDefinitionClassName(definitionInput, {
    componentName,
    rootSourceStart: definitionRootSourceStart,
  });
  const finalDefinitionSource = definitionChange.source;
  const finalCallsiteSource = sameSource ? finalDefinitionSource : nextCallsiteSource;
  const primary = callsiteChanges[0];
  const instanceOverride = {
    version: "InstanceOverrideTarget/v1",
    strategy: "component-callsite-class",
    componentName,
    definitionSourcePath,
    callsiteSourcePath,
    callsiteSourceId,
  };
  return {
    definitionSource: finalDefinitionSource,
    callsiteSource: finalCallsiteSource,
    changed: definitionChange.changed || callsiteChanges.some((change) => change.changed),
    elementId,
    property: primary.property,
    breakpoint: primary.breakpoint,
    value: primary.value,
    beforeToken: primary.beforeToken,
    afterToken: primary.afterToken,
    instanceOverride,
    changes: callsiteChanges.map((change) => ({
      elementId,
      property: change.property,
      breakpoint: change.breakpoint,
      value: change.value,
      beforeToken: change.beforeToken,
      afterToken: change.afterToken,
      changed: change.changed,
      instanceOverride,
    })),
  };
}

function repeatStyleCandidate(element, runtimeInstancePath) {
  const binding = element.repeatStyleBinding || element.textDataBinding;
  if (!binding?.repeatRootElementId || !Array.isArray(runtimeInstancePath)) return null;
  const repeatInstance = runtimeInstancePath.findLast(
    (instance) => instance.elementId === binding.repeatRootElementId,
  );
  if (!repeatInstance || repeatInstance.instanceCount !== binding.candidateCount) return null;
  const candidate = binding.candidates?.find(
    (entry) => entry.candidateIndex === repeatInstance.instanceIndex,
  );
  if (
    !binding.stableKeyEvidence
    || !repeatInstance.stableKey
    || candidate?.stableKey !== repeatInstance.stableKey
  ) return null;
  return candidate?.collectionName ? { binding, candidate } : null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function updateRepeatedInstanceStyle(source, element, {
  elementId,
  property,
  value,
  breakpoint,
  runtimeInstancePath,
}) {
  const repeatBinding = element.repeatStyleBinding || element.textDataBinding;
  if (repeatBinding?.repeatRootElementId && !repeatBinding.stableKeyEvidence) {
    const error = new Error("当前重复列表没有可核对的稳定数据 Key，已停止实例样式写入。");
    error.code = "BOUNDARY_SAFETY_BLOCKED";
    throw error;
  }
  const repeatTarget = repeatStyleCandidate(element, runtimeInstancePath);
  if (repeatBinding?.repeatRootElementId && !repeatTarget) {
    const error = new Error("运行时稳定 Key 与静态数据候选项不一致，已停止实例样式写入。");
    error.code = "BOUNDARY_SAFETY_BLOCKED";
    throw error;
  }
  if (!repeatTarget) return null;
  const { binding, candidate } = repeatTarget;
  const definition = STYLE_DEFINITIONS[property];
  const rawAfterToken = tokenForValue(property, value);
  const afterToken = breakpoint === "base" ? rawAfterToken : `${breakpoint}:${rawAfterToken}`;
  const candidateReference = `${candidate.collectionName}[${candidate.itemIndex}]`;
  const overrideName = element.instanceOverrideName
    || `__vccInstanceStyles_${locatorHash(element.authorNodeId || element.id, 10)}`;
  let overrideTokens = [];
  let tokenValueStart = null;
  let tokenValueEnd = null;

  if (element.instanceOverrideName) {
    const declarationPattern = new RegExp(
      `const\\s+${escapeRegExp(overrideName)}\\s*=\\s*new\\s+WeakMap<object,\\s*string>\\(\\[([\\s\\S]*?)\\]\\);`,
    );
    const declaration = declarationPattern.exec(source);
    if (!declaration) {
      const error = new Error("当前实例覆盖记录无法安全定位，已停止写入。");
      error.code = "BOUNDARY_UNSUPPORTED";
      throw error;
    }
    const entryPattern = new RegExp(`\\[\\s*${escapeRegExp(candidateReference)}\\s*,\\s*("(?:[^"\\\\]|\\\\.)*")\\s*\\]`);
    const entry = entryPattern.exec(declaration[1]);
    if (entry) {
      overrideTokens = JSON.parse(entry[1]).trim().split(/\s+/).filter(Boolean);
      const declarationBodyStart = declaration.index + declaration[0].indexOf(declaration[1]);
      tokenValueStart = declarationBodyStart + entry.index + entry[0].indexOf(entry[1]);
      tokenValueEnd = tokenValueStart + entry[1].length;
    }
  }

  const currentOverrideIndex = styleTokenIndex(overrideTokens, property, breakpoint);
  const sharedIndex = styleTokenIndex(element.classes, property, breakpoint);
  const beforeToken = currentOverrideIndex >= 0
    ? overrideTokens[currentOverrideIndex]
    : sharedIndex >= 0 ? element.classes[sharedIndex] : null;
  if (beforeToken === afterToken) {
    return { changed: false, source, beforeToken, afterToken, elementId, property, breakpoint, value };
  }
  if (currentOverrideIndex >= 0) overrideTokens[currentOverrideIndex] = afterToken;
  else overrideTokens.push(afterToken);

  const editor = new MagicString(source);
  if (tokenValueStart != null) {
    editor.overwrite(tokenValueStart, tokenValueEnd, JSON.stringify(overrideTokens.join(" ")));
  } else if (element.instanceOverrideName) {
    const declarationPattern = new RegExp(
      `const\\s+${escapeRegExp(overrideName)}\\s*=\\s*new\\s+WeakMap<object,\\s*string>\\(\\[`,
    );
    const declaration = declarationPattern.exec(source);
    editor.appendLeft(
      declaration.index + declaration[0].length,
      `[${candidateReference}, ${JSON.stringify(overrideTokens.join(" "))}], `,
    );
  } else {
    const itemName = binding.objectName;
    if (
      !itemName
      || binding.repeatOverrideInsertPosition == null
      || (element.classAttributeStart == null && element.classInsertPosition == null)
      || element.sourceStart < binding.repeatCallbackStart
      || element.sourceEnd > binding.repeatCallbackEnd
    ) {
      const error = new Error("当前重复实例缺少可安全生成局部覆盖的位置。");
      error.code = "BOUNDARY_UNSUPPORTED";
      throw error;
    }
    const declaration = `const ${overrideName} = new WeakMap<object, string>([[${candidateReference}, ${JSON.stringify(overrideTokens.join(" "))}]]);\n\n`;
    const baseClass = element.className || "";
    const nextAttribute = "className={`" + baseClass + (baseClass ? " " : "")
      + "${" + overrideName + ".get(" + itemName + ") ?? \"\"}`}";
    editor.appendLeft(binding.repeatOverrideInsertPosition, declaration);
    if (element.classAttributeStart != null && element.classAttributeEnd != null) {
      editor.overwrite(element.classAttributeStart, element.classAttributeEnd, nextAttribute);
    } else {
      editor.appendLeft(element.classInsertPosition, ` ${nextAttribute}`);
    }
  }
  return {
    changed: true,
    source: editor.toString(),
    beforeToken,
    afterToken,
    elementId,
    property,
    breakpoint,
    value,
    instanceOverride: {
      version: "InstanceOverrideTarget/v1",
      repeatRootElementId: binding.repeatRootElementId,
      candidateIndex: candidate.candidateIndex,
      collectionName: candidate.collectionName,
      itemIndex: candidate.itemIndex,
      stableKey: candidate.stableKey,
    },
  };
}

function updateElementStyleSource(source, element, {
  elementId,
  property,
  value,
  breakpoint = "base",
  codeScope = "instance",
  runtimeValue = null,
  runtimeInstancePath = null,
}) {
  if (!BREAKPOINTS.some((candidate) => candidate.id === breakpoint)) {
    throw new Error(`Unsupported breakpoint: ${breakpoint}`);
  }
  if (property === "textContent") {
    if (breakpoint !== "base") throw new Error("文字内容只属于 Base，不生成断点副本。");
    const staticDataText = element.textSourceKind === "jsx-static-data";
    if (!staticDataText && (element.textValueStart == null || element.textValueEnd == null)) {
      throw new Error(`Element ${elementId} does not have one editable static text node.`);
    }
    const normalized = String(value).replace(/\s+/g, " ").trim();
    if (!normalized) throw new Error("文字内容不能为空。");
    if (normalized.length > 500) throw new Error("单次文字编辑最多支持 500 个字符。");
    const beforeToken = staticDataText
      ? String(runtimeValue ?? "")
      : element.properties.textContent?.scopes?.base?.value ?? element.text;
    if (staticDataText && !beforeToken) {
      const error = new Error("当前循环实例没有提供可核对的运行时文字，已停止写入。");
      error.code = "BOUNDARY_UNSUPPORTED";
      throw error;
    }
    const afterToken = normalized;
    if (beforeToken === afterToken) {
      return { changed: false, source, beforeToken, afterToken, elementId, property, breakpoint, value: normalized };
    }
    if (staticDataText) {
      const binding = element.textDataBinding;
      const repeatInstance = Array.isArray(runtimeInstancePath)
        ? runtimeInstancePath.findLast((instance) => instance.elementId === binding?.repeatRootElementId)
        : null;
      const repeatIndex = Number.isInteger(repeatInstance?.instanceIndex)
        ? repeatInstance.instanceIndex
        : null;
      const candidate = repeatIndex == null
        ? null
        : binding?.candidates?.find((entry) => entry.candidateIndex === repeatIndex) || null;
      const runtimeCount = Number.isInteger(repeatInstance?.instanceCount)
        ? repeatInstance.instanceCount
        : null;
      if (
        !binding?.repeatRootElementId
        || !candidate
        || runtimeCount !== binding.candidateCount
        || candidate.value !== beforeToken
      ) {
        const error = new Error(
          !repeatInstance
            ? "当前循环实例缺少可核对的运行时实例路径，已停止写入。"
            : runtimeCount !== binding?.candidateCount
              ? "运行时循环数量与静态数据候选数量不一致，已停止写入。"
              : candidate && candidate.value !== beforeToken
                ? "运行时实例文字与目标静态数据项不一致，已停止写入。"
                : "运行时循环实例无法定位到唯一静态数据项，已停止写入。",
        );
        error.code = "BOUNDARY_UNSUPPORTED";
        throw error;
      }
      const editor = new MagicString(source);
      editor.overwrite(candidate.start, candidate.end, JSON.stringify(normalized));
      return {
        changed: true,
        source: editor.toString(),
        beforeToken,
        afterToken,
        elementId,
        property,
        breakpoint,
        value: normalized,
        repeatTarget: {
          repeatRootElementId: binding.repeatRootElementId,
          candidateIndex: candidate.candidateIndex,
          collectionIndex: candidate.collectionIndex,
          itemIndex: candidate.itemIndex,
        },
      };
    }
    const safeJsxText = element.textSourceKind === "jsx-string-expression"
      ? JSON.stringify(normalized)
      : normalized
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll("{", "&#123;")
          .replaceAll("}", "&#125;");
    const editor = new MagicString(source);
    editor.overwrite(element.textValueStart, element.textValueEnd, safeJsxText);
    return {
      changed: true,
      source: editor.toString(),
      beforeToken,
      afterToken,
      elementId,
      property,
      breakpoint,
      value: normalized,
    };
  }
  if (property === "href") {
    if (breakpoint !== "base") throw new Error("链接地址只属于 Base，不生成断点副本。");
    if (element.tag !== "a" || element.hrefValueStart == null || element.hrefValueEnd == null) {
      throw new Error(`Element ${elementId} does not have one editable static href attribute.`);
    }
    const normalized = String(value).trim();
    if (!normalized) throw new Error("链接地址不能为空。");
    if (normalized.length > 2048) throw new Error("单次链接编辑最多支持 2048 个字符。");
    if (/\s|[\u0000-\u001f\u007f]/.test(normalized)) {
      throw new Error("链接地址不能包含空格或控制字符，请先进行 URL 编码。");
    }
    if (normalized.startsWith("//") || normalized.includes("\\")) {
      throw new Error("当前不支持协议相对地址或反斜杠路径。");
    }
    const scheme = normalized.match(/^([A-Za-z][A-Za-z0-9+.-]*):/)?.[1]?.toLowerCase() || null;
    if (scheme && !["http", "https", "mailto", "tel"].includes(scheme)) {
      throw new Error(`不允许写入 ${scheme}: 协议。`);
    }
    const beforeToken = element.properties.href?.scopes?.base?.value ?? "";
    const afterToken = normalized;
    if (beforeToken === afterToken) {
      return { changed: false, source, beforeToken, afterToken, elementId, property, breakpoint, value: normalized };
    }
    const safeHref = element.hrefSourceKind === "jsx-string-expression"
      ? JSON.stringify(normalized)
      : normalized
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
    const editor = new MagicString(source);
    editor.overwrite(element.hrefValueStart, element.hrefValueEnd, safeHref);
    return {
      changed: true,
      source: editor.toString(),
      beforeToken,
      afterToken,
      elementId,
      property,
      breakpoint,
      value: normalized,
    };
  }
  if (property === "target") {
    if (breakpoint !== "base") throw new Error("打开方式只属于 Base，不生成断点副本。");
    if (element.tag !== "a" || element.targetValueStart == null || element.targetValueEnd == null) {
      throw new Error(`Element ${elementId} does not have one editable static target attribute.`);
    }
    const normalized = String(value).trim();
    if (!TARGET_DEFINITION.allowedValues.includes(normalized)) {
      throw new Error("打开方式只支持 _self、_blank、_parent 或 _top。");
    }
    if (normalized === "_blank" && !element.targetHasSafeBlankRel) {
      throw new Error("写入 _blank 前，当前链接必须已有静态 rel=\"noopener\" 或 rel=\"noreferrer\"。");
    }
    const beforeToken = element.properties.target?.scopes?.base?.value ?? "";
    const afterToken = normalized;
    if (beforeToken === afterToken) {
      return { changed: false, source, beforeToken, afterToken, elementId, property, breakpoint, value: normalized };
    }
    const safeTarget = element.targetSourceKind === "jsx-string-expression"
      ? JSON.stringify(normalized)
      : normalized;
    const editor = new MagicString(source);
    editor.overwrite(element.targetValueStart, element.targetValueEnd, safeTarget);
    return {
      changed: true,
      source: editor.toString(),
      beforeToken,
      afterToken,
      elementId,
      property,
      breakpoint,
      value: normalized,
    };
  }
  const definition = STYLE_DEFINITIONS[property];
  if (!definition) throw new Error(`Unsupported style property: ${property}`);

  const repeatedInstanceUpdate = updateRepeatedInstanceStyle(source, element, {
    elementId,
    property,
    value,
    breakpoint,
    runtimeInstancePath,
  });
  if (repeatedInstanceUpdate) return repeatedInstanceUpdate;

  const rawAfterToken = tokenForValue(property, value);
  const afterToken = breakpoint === "base" ? rawAfterToken : `${breakpoint}:${rawAfterToken}`;
  const classes = [...element.classes];
  const currentIndex = styleTokenIndex(classes, property, breakpoint);
  const beforeToken = currentIndex === -1 ? null : classes[currentIndex];
  if (beforeToken === afterToken) {
    return { changed: false, source, beforeToken, afterToken, elementId, property, breakpoint, value };
  }
  if (currentIndex === -1) classes.push(afterToken);
  else classes[currentIndex] = afterToken;

  const editor = new MagicString(source);
  if (element.classValueStart != null && element.classValueEnd != null) {
    editor.overwrite(element.classValueStart, element.classValueEnd, classes.join(" "));
  } else if (element.classInsertPosition != null) {
    editor.appendLeft(element.classInsertPosition, ` className=${JSON.stringify(classes.join(" "))}`);
  } else {
    const error = new Error("当前样式表达式需要自动生成实例覆盖，已停止共享模板写入。");
    error.code = "BOUNDARY_UNSUPPORTED";
    throw error;
  }
  return {
    changed: true,
    source: editor.toString(),
    beforeToken,
    afterToken,
    elementId,
    property,
    breakpoint,
    value,
  };
}

function assertInstanceScope(codeScope) {
  if (codeScope === "instance") return;
  const error = new Error(`The ${codeScope} scope is outside the deterministic instance-write boundary.`);
  error.code = "BOUNDARY_UNSUPPORTED";
  throw error;
}

export function updateStyleSource(source, {
  elementId,
  property,
  value,
  breakpoint = "base",
  codeScope = "instance",
  relativePath = "unknown.tsx",
}) {
  assertInstanceScope(codeScope);
  const model = parseSourceModel(source, { relativePath });
  const element = model.elements.find((candidate) => candidate.id === elementId);
  if (!element) throw new Error(`Could not locate element: ${elementId}`);
  return updateElementStyleSource(source, element, {
    elementId,
    property,
    value,
    breakpoint,
    codeScope,
  });
}

export function updateLiveStyleSource(source, {
  elementId,
  property,
  value,
  breakpoint = "base",
  codeScope = "instance",
  relativePath = "unknown.tsx",
  runtimeValue = null,
  runtimeInstancePath = null,
}) {
  assertInstanceScope(codeScope);
  if (!LIVE_EDITABLE_PROPERTIES.includes(property)) {
    const error = new Error("当前属性还没有可安全保存的确定性转换器。");
    error.code = "BOUNDARY_UNSUPPORTED";
    throw error;
  }
  const model = parseLiveSourceModel(source, { relativePath });
  const element = model.elements.find((candidate) => candidate.id === elementId);
  if (!element) throw new Error(`Could not locate live element: ${elementId}`);
  const writeLocationMissing = property === "textContent"
    ? element.textSourceKind === "jsx-static-data"
      ? !element.textDataBinding?.candidates?.length
      : element.textValueStart == null || element.textValueEnd == null
    : property === "href"
      ? element.hrefValueStart == null || element.hrefValueEnd == null
      : property === "target"
        ? element.targetValueStart == null || element.targetValueEnd == null
      : element.classValueStart == null
        && element.classInsertPosition == null
        && !element.instanceOverrideName
        && !element.repeatStyleBinding?.candidates?.length
        && !element.textDataBinding?.candidates?.length;
  if (!element.editableProperties.includes(property) || writeLocationMissing) {
    const error = new Error(element.editReason || "当前元素不能安全写回静态 className。");
    error.code = "BOUNDARY_UNSUPPORTED";
    throw error;
  }
  return updateElementStyleSource(source, element, {
    elementId,
    property,
    value,
    breakpoint,
    codeScope,
    runtimeValue,
    runtimeInstancePath,
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function styleValue(element, property, width) {
  return resolvePropertyAtWidth(element, property, width)?.value ?? null;
}

function colorFromClass(classes, prefix, fallback = null) {
  const colors = {
    "slate-500": "#64748b",
    "slate-600": "#475569",
    "slate-700": "#334155",
    "slate-900": "#0f172a",
    "emerald-600": "#059669",
    white: "#ffffff",
  };
  const token = classes.find((candidate) => candidate.startsWith(`${prefix}-`));
  return token ? colors[token.slice(prefix.length + 1)] || fallback : fallback;
}

function inlineStyle(element, width) {
  const classes = element.classes;
  const style = {
    boxSizing: "border-box",
    position: classes.includes("absolute") ? "absolute" : classes.includes("relative") ? "relative" : undefined,
    display: classes.includes("flex") ? "flex" : classes.includes("grid") ? "grid" : undefined,
    flexDirection: classes.includes("flex-col") ? "column" : undefined,
    alignItems: flexCssValue(styleValue(element, "alignItems", width)),
    justifyContent: flexCssValue(styleValue(element, "justifyContent", width)),
    width: classes.includes("w-full") ? "100%" : undefined,
    padding: styleValue(element, "padding", width) != null ? `${styleValue(element, "padding", width)}px` : undefined,
    gap: styleValue(element, "gap", width) != null ? `${styleValue(element, "gap", width)}px` : undefined,
    rowGap: styleValue(element, "rowGap", width) != null ? `${styleValue(element, "rowGap", width)}px` : undefined,
    columnGap: styleValue(element, "columnGap", width) != null ? `${styleValue(element, "columnGap", width)}px` : undefined,
    borderRadius: styleValue(element, "borderRadius", width) != null ? `${styleValue(element, "borderRadius", width)}px` : undefined,
    background: styleValue(element, "backgroundColor", width) || undefined,
    color: styleValue(element, "color", width) || colorFromClass(classes, "text", classes.includes("text-white") ? "#ffffff" : undefined),
    left: styleValue(element, "left", width) != null ? `${styleValue(element, "left", width)}px` : undefined,
    right: styleValue(element, "right", width) != null ? `${styleValue(element, "right", width)}px` : undefined,
    top: styleValue(element, "top", width) != null ? `${styleValue(element, "top", width)}px` : undefined,
    bottom: styleValue(element, "bottom", width) != null ? `${styleValue(element, "bottom", width)}px` : undefined,
    marginTop: styleValue(element, "marginTop", width) != null ? `${styleValue(element, "marginTop", width)}px` : undefined,
    marginRight: styleValue(element, "marginRight", width) != null ? `${styleValue(element, "marginRight", width)}px` : undefined,
    marginBottom: styleValue(element, "marginBottom", width) != null ? `${styleValue(element, "marginBottom", width)}px` : undefined,
    marginLeft: styleValue(element, "marginLeft", width) != null ? `${styleValue(element, "marginLeft", width)}px` : undefined,
    paddingLeft: styleValue(element, "paddingLeft", width) != null ? `${styleValue(element, "paddingLeft", width)}px` : undefined,
    paddingRight: styleValue(element, "paddingRight", width) != null ? `${styleValue(element, "paddingRight", width)}px` : undefined,
    paddingTop: styleValue(element, "paddingTop", width) != null ? `${styleValue(element, "paddingTop", width)}px` : undefined,
    paddingBottom: styleValue(element, "paddingBottom", width) != null ? `${styleValue(element, "paddingBottom", width)}px` : undefined,
    fontSize: styleValue(element, "fontSize", width) != null ? `${styleValue(element, "fontSize", width)}px` : classes.includes("text-xs") ? "12px" : classes.includes("text-sm") ? "14px" : classes.includes("text-xl") ? "20px" : undefined,
    fontWeight: styleValue(element, "fontWeight", width) || (classes.includes("font-semibold") ? "600" : classes.includes("font-medium") ? "500" : undefined),
    fontFamily: styleValue(element, "fontFamily", width),
    lineHeight: styleValue(element, "lineHeight", width) != null ? `${styleValue(element, "lineHeight", width)}px` : classes.includes("leading-6") ? "24px" : undefined,
    letterSpacing: styleValue(element, "letterSpacing", width) != null ? `${styleValue(element, "letterSpacing", width)}px` : classes.includes("tracking-wide") ? ".06em" : undefined,
    textAlign: styleValue(element, "textAlign", width),
    textDecorationLine: styleValue(element, "textDecoration", width),
    textTransform: styleValue(element, "textTransform", width),
    whiteSpace: styleValue(element, "whiteSpace", width),
    border: classes.includes("border") ? "1px solid #e2e8f0" : undefined,
    boxShadow: classes.includes("shadow-sm") ? "0 18px 42px rgba(15, 23, 42, .10)" : undefined,
    cursor: element.tag === "button" ? "pointer" : undefined,
  };
  if (classes.includes("bg-emerald-600")) style.background = "#059669";
  if (classes.includes("bg-blue-600")) style.background = "#2563eb";
  if (classes.includes("bg-violet-600")) style.background = "#7c3aed";
  return Object.entries(style)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`)
    .join(";");
}

function flexCssValue(value) {
  if (value === "start") return "flex-start";
  if (value === "end") return "flex-end";
  if (value === "between") return "space-between";
  if (value === "around") return "space-around";
  if (value === "evenly") return "space-evenly";
  return value || undefined;
}

function renderElement(element, elementMap, width) {
  const allowedTags = new Set(["article", "section", "div", "p", "h1", "h2", "h3", "span", "button", "a"]);
  const tag = allowedTags.has(element.tag) ? element.tag : "div";
  const children = element.children.map((id) => renderElement(elementMap.get(id), elementMap, width)).join("");
  const text = element.text ? escapeHtml(element.text) : "";
  const href = tag === "a" && element.properties.href?.scopes?.base?.value
    ? ` href="${escapeHtml(element.properties.href.scopes.base.value)}"`
    : "";
  const target = tag === "a" && element.properties.target?.scopes?.base?.value
    ? ` target="${escapeHtml(element.properties.target.scopes.base.value)}"`
    : "";
  return `<${tag}${href}${target} data-vcc-id="${escapeHtml(element.id)}" data-vcc-source="${escapeHtml(element.sourceId)}" data-vcc-layout="${element.layout}" style="${escapeHtml(inlineStyle(element, width))}">${text}${children}</${tag}>`;
}

export function renderPreviewDocument(source, {
  relativePath,
  frameId,
  width,
  title = "Visual Code Canvas Preview",
}) {
  const model = parseSourceModel(source, { relativePath });
  const elementMap = new Map(model.elements.map((element) => [element.id, element]));
  const content = model.roots.map((id) => renderElement(elementMap.get(id), elementMap, width)).join("");
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      * { box-sizing: border-box; }
      html, body { min-height: 100%; }
      body { margin: 0; padding: 48px 32px; background: #f8fafc; color: #0f172a; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
      [data-vcc-id] { transition: outline-color .12s ease, box-shadow .12s ease; }
      [data-vcc-hover="true"] { outline: 1px solid #60a5fa !important; outline-offset: 2px; }
      html[data-vcc-interaction-mode="edit"] ::selection { background: transparent !important; color: inherit !important; }
      html[data-vcc-space-pan="true"], html[data-vcc-space-pan="true"] * { cursor: grab !important; }
      html[data-vcc-frame-panning="true"], html[data-vcc-frame-panning="true"] * { cursor: grabbing !important; }
      .vcc-gap-handle { position: fixed; z-index: 9999; display: grid; place-items: center; min-width: 18px; min-height: 12px; border: 1px solid rgba(124, 58, 237, .55); border-radius: 4px; background: rgba(139, 92, 246, .20); color: #5b21b6; font: 9px/1 Inter, system-ui, sans-serif; cursor: ns-resize; user-select: none; }
      .vcc-gap-handle[data-axis="x"] { cursor: ew-resize; }
      button { border: 0; font: inherit; }
    </style>
  </head>
  <body>
    ${content}
    <script>
      (() => {
        ${canvasGeometryRuntimeSource()}
        const runtimeTextRangesFromChildNodes = ${runtimeTextRangesFromChildNodes.toString()};
        const createStylePreviewSessionController = ${createStylePreviewSessionController.toString()};
        const fixturePreviewStyleProperties = new Set(${JSON.stringify(PREVIEW_STYLE_PROPERTY_NAMES)});
        const frameId = ${JSON.stringify(frameId)};
        const platform = navigator.userAgentData?.platform || navigator.platform || "";
        const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(platform);
        let depth = 0;
        let selectedId = null;
        let selectedSelectionTarget = null;
        let hoverTarget = null;
        let interactionMode = "edit";
        let absoluteDrag = null;
        let spacePanPressed = false;
        let framePan = null;
        let frameTreeTimer = null;
        let frameTreeSignature = "";
        let navigationSignature = "";
        const stylePreviewSessions = createStylePreviewSessionController();

        function editablePath(target) {
          const path = [];
          let current = target?.closest?.("[data-vcc-id]") || null;
          while (current) {
            path.unshift(current.dataset.vccId);
            current = current.parentElement?.closest?.("[data-vcc-id]") || null;
          }
          return path;
        }

        function post(type, payload = {}) {
          parent.postMessage({ type, frameId, ...payload }, "*");
        }

        function clearNativeTextSelection() {
          const selection = globalThis.getSelection?.();
          if (selection?.rangeCount) selection.removeAllRanges();
        }

        function navigationSnapshot(reason) {
          const url = new URL(location.href);
          url.searchParams.delete("__vcc_frame");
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

        function fixtureRuntimeId(element) {
          const id = element?.dataset?.vccId || "";
          return id ? frameId + ":" + id : null;
        }

        function fixtureRuntimeTextRanges(element) {
          if (!element) return [];
          const ownerRuntimeId = fixtureRuntimeId(element);
          return runtimeTextRangesFromChildNodes(element.childNodes).map((range) => ({
            ...range,
            runtimeTextId: ownerRuntimeId + ":text:" + range.directTextIndex,
          }));
        }

        function fixtureRuntimePath(element) {
          const result = [];
          let current = element || null;
          while (current) {
            const elementId = current.dataset?.vccId || null;
            if (elementId) {
              result.unshift({
                elementId,
                runtimeId: fixtureRuntimeId(current),
                instanceIndex: 0,
                instanceCount: 1,
                runtimeValue: runtimeText(current),
                runtimeTextRanges: fixtureRuntimeTextRanges(current),
                runtimeProperties: {},
                stableKey: null,
              });
            }
            current = current.parentElement?.closest?.("[data-vcc-id]") || null;
          }
          return result;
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

        function fixtureTypographySource(element, field, property, computedField = field) {
          const computedValue = boundedRuntimeText(getComputedStyle(element)[computedField], 120);
          if (field === "textDecoration") {
            let directOwner = null;
            let current = element;
            while (current instanceof Element) {
              const line = boundedRuntimeText(
                current.style?.getPropertyValue?.("text-decoration-line"),
                120,
              ).toLowerCase();
              if (current === element && line) directOwner = current;
              if (current !== element && line && line !== "none") {
                return {
                  property: field,
                  origin: "propagated-from-ancestor",
                  value: line,
                  ownerSourceId: boundedRuntimeText(current.dataset?.vccSource, 120) || null,
                  ownerTag: boundedRuntimeText(current.tagName?.toLowerCase(), 32) || null,
                };
              }
              current = current.parentElement;
            }
            if (directOwner) {
              return {
                property: field,
                origin: "direct",
                value: computedValue,
                ownerSourceId: boundedRuntimeText(directOwner.dataset?.vccSource, 120) || null,
                ownerTag: boundedRuntimeText(directOwner.tagName?.toLowerCase(), 32) || null,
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
          let current = element;
          while (current instanceof Element) {
            const direct = boundedRuntimeText(current.style?.getPropertyValue?.(property), 120)
              || (
                property.startsWith("font-") || property === "line-height"
                  ? boundedRuntimeText(current.style?.getPropertyValue?.("font"), 120)
                  : property === "text-decoration-line"
                    ? boundedRuntimeText(current.style?.getPropertyValue?.("text-decoration"), 120)
                  : ""
              );
            if (direct) {
              return {
                property: field,
                origin: current === element ? "direct" : "inherited",
                value: computedValue,
                ownerSourceId: boundedRuntimeText(current.dataset?.vccSource, 120) || null,
                ownerTag: boundedRuntimeText(current.tagName?.toLowerCase(), 32) || null,
              };
            }
            current = current.parentElement;
          }
          return {
            property: field,
            origin: "browser-default",
            value: computedValue,
            ownerSourceId: null,
            ownerTag: null,
          };
        }

        function fixtureAccessibleNameSource(element) {
          const explicit = boundedRuntimeText(element.getAttribute("aria-label"), 160);
          if (explicit) return { value: explicit, source: "aria-label" };
          if (element.hasAttribute("aria-label")) return { value: "", source: "unproven" };
          const labelledBy = boundedRuntimeText(element.getAttribute("aria-labelledby"), 160);
          if (labelledBy) {
            const value = boundedRuntimeText(
              labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" "),
              160,
            );
            return value
              ? { value, source: "aria-labelledby" }
              : { value: "", source: "unproven" };
          }
          const tag = element.tagName?.toUpperCase() || "";
          const inputType = tag === "INPUT"
            ? boundedRuntimeText(element.getAttribute("type"), 40).toLowerCase()
            : "";
          const altEligible = tag === "IMG" || tag === "AREA" || (tag === "INPUT" && inputType === "image");
          const alt = altEligible ? boundedRuntimeText(element.getAttribute("alt"), 160) : "";
          if (alt) return { value: alt, source: "alt" };
          if (altEligible && element.hasAttribute("alt")) return { value: "", source: "none" };
          const labels = Array.from(element.labels || []);
          const label = boundedRuntimeText(labels.map((entry) => entry.textContent || "").join(" "), 160);
          if (label) return { value: label, source: "label" };
          if (tag === "INPUT" && ["button", "submit", "reset"].includes(inputType)) {
            const value = boundedRuntimeText(element.getAttribute("value"), 160);
            return value ? { value, source: "value" } : { value: "", source: "unproven" };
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
          if (text || role || element.children.length > 0 || element.shadowRoot) {
            return { value: text, source: "unproven" };
          }
          return { value: "", source: "none" };
        }

        function fixtureReadOnlySources(element, targetKind) {
          const textTarget = targetKind === "text";
          return {
            version: 1,
            typography: textTarget
              ? typographySourceFields.map(([field, property, computedField]) => (
                  fixtureTypographySource(element, field, property, computedField)
                ))
              : [],
            accessibleName: textTarget ? null : fixtureAccessibleNameSource(element),
          };
        }

        function postSelectedReadOnlySources() {
          if (
            interactionMode !== "edit"
            || !selectedId
            || !["element", "text"].includes(selectedSelectionTarget?.targetKind)
            || !selectedSelectionTarget.targetId
          ) return;
          const element = document.querySelector('[data-vcc-id="' + CSS.escape(selectedId) + '"]');
          if (!element) return;
          post("vcc:selection-readonly-sources", {
            elementId: selectedId,
            runtimeId: fixtureRuntimeId(element),
            targetId: selectedSelectionTarget.targetId,
            targetKind: selectedSelectionTarget.targetKind,
            sources: fixtureReadOnlySources(element, selectedSelectionTarget.targetKind),
          });
        }

        function collectFrameTree() {
          const nodes = [];
          for (const element of document.querySelectorAll("[data-vcc-id]")) {
            const path = editablePath(element);
            const id = path.at(-1);
            if (!id) continue;
            const rect = element.getBoundingClientRect();
            const computed = getComputedStyle(element);
            const runtimeId = fixtureRuntimeId(element);
            const textRanges = fixtureRuntimeTextRanges(element);
            nodes.push({
              id,
              parentId: path.at(-2) || null,
              path,
              depth: path.length - 1,
              tag: element.tagName.toLowerCase(),
              text: runtimeText(element),
              visible: rect.width > 0 && rect.height > 0
                && computed.display !== "none"
                && computed.visibility !== "hidden",
              instanceCount: 1,
              instances: [{
                index: 0,
                runtimeId,
                text: runtimeText(element),
                runtimeTextRanges: textRanges,
                runtimeProperties: {},
                visible: rect.width > 0 && rect.height > 0
                  && computed.display !== "none"
                  && computed.visibility !== "hidden",
                runtimePath: fixtureRuntimePath(element),
              }],
            });
          }
          return nodes;
        }

        function postFrameTree() {
          frameTreeTimer = null;
          const nodes = collectFrameTree();
          const signature = JSON.stringify(nodes);
          if (signature === frameTreeSignature) return;
          frameTreeSignature = signature;
          post("vcc:frame-tree", { nodes });
        }

        function scheduleFrameTree() {
          clearTimeout(frameTreeTimer);
          frameTreeTimer = setTimeout(postFrameTree, 40);
        }

        function setSpacePan(pressed, notify = false) {
          spacePanPressed = Boolean(pressed);
          if (spacePanPressed) document.documentElement.dataset.vccSpacePan = "true";
          else delete document.documentElement.dataset.vccSpacePan;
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
          delete document.documentElement.dataset.vccFramePanning;
          post("vcc:canvas-pan-end");
        }

        function targetAtDepth(path) {
          if (path.length === 0) return null;
          return path.at(-1);
        }

        function clearAttribute(name) {
          document.querySelectorAll("[" + name + "]").forEach((element) => element.removeAttribute(name));
        }

        const geometry = createVccCanvasGeometry({
          selector: "[data-vcc-id]",
          interactionMode: () => interactionMode,
          resolveSelection: ({ id }) => id
            ? document.querySelector('[data-vcc-id="' + CSS.escape(id) + '"]')
            : null,
        });
        window.__VCC_GEOMETRY_DEBUG__ = () => geometry.debugSnapshot();

        function markSelection(id, selectionTarget = selectedSelectionTarget) {
          clearAttribute("data-vcc-selected");
          selectedId = id;
          selectedSelectionTarget = selectionTarget;
          if (interactionMode !== "edit") {
            removeGapHandles();
            geometry.setSelection(null);
            return;
          }
          const element = id ? document.querySelector('[data-vcc-id="' + CSS.escape(id) + '"]') : null;
          renderGapHandles(element);
          geometry.setSelection(element ? {
            id,
            targetKind: selectionTarget?.targetKind || "element",
            directTextIndex: selectionTarget?.directTextIndex ?? null,
            runtimeTextRange: selectionTarget?.runtimeTextRange || null,
          } : null);
          postSelectedReadOnlySources();
        }

        function removeGapHandles() {
          document.querySelectorAll(".vcc-gap-handle").forEach((handle) => handle.remove());
        }

        function renderGapHandles(element) {
          removeGapHandles();
          if (interactionMode !== "edit" || !element || !["flex", "grid"].includes(element.dataset.vccLayout)) return;
          const children = [...element.children].filter((child) => child.matches("[data-vcc-id]"));
          if (children.length < 2) return;
          const computed = getComputedStyle(element);
          const vertical = computed.flexDirection === "column" || element.dataset.vccLayout === "grid";
          const currentGap = Number.parseFloat(vertical ? computed.rowGap : computed.columnGap) || 0;
          for (let index = 0; index < children.length - 1; index += 1) {
            const before = children[index].getBoundingClientRect();
            const after = children[index + 1].getBoundingClientRect();
            const handle = document.createElement("div");
            handle.className = "vcc-gap-handle";
            handle.dataset.axis = vertical ? "y" : "x";
            handle.dataset.vccGapOwner = element.dataset.vccId;
            handle.textContent = String(Math.round(currentGap));
            if (vertical) {
              handle.style.left = Math.max(before.left, after.left) + "px";
              handle.style.top = ((before.bottom + after.top) / 2 - 6) + "px";
              handle.style.width = Math.max(24, Math.min(before.width, after.width)) + "px";
              handle.style.height = "12px";
            } else {
              handle.style.left = ((before.right + after.left) / 2 - 6) + "px";
              handle.style.top = Math.max(before.top, after.top) + "px";
              handle.style.width = "12px";
              handle.style.height = Math.max(24, Math.min(before.height, after.height)) + "px";
            }
            handle.addEventListener("pointerdown", (event) => {
              if (interactionMode !== "edit") return;
              event.stopPropagation();
              event.preventDefault();
              const startCoordinate = vertical ? event.clientY : event.clientX;
              let nextGap = currentGap;
              const move = (moveEvent) => {
                const coordinate = vertical ? moveEvent.clientY : moveEvent.clientX;
                nextGap = Math.max(0, Math.round(currentGap + coordinate - startCoordinate));
                handle.textContent = String(nextGap);
              };
              const up = () => {
                removeEventListener("pointermove", move);
                removeEventListener("pointerup", up);
                post("vcc:gap-drag", { targetId: element.dataset.vccId, value: nextGap });
              };
              addEventListener("pointermove", move);
              addEventListener("pointerup", up, { once: true });
            });
            document.body.append(handle);
          }
        }

        document.addEventListener("pointerover", (event) => {
          if (interactionMode !== "edit" || absoluteDrag) {
            clearAttribute("data-vcc-hover");
            hoverTarget = null;
            return;
          }
          const path = editablePath(event.target);
          const id = targetAtDepth(path);
          if (hoverTarget === id) return;
          clearAttribute("data-vcc-hover");
          hoverTarget = id;
          const element = id ? document.querySelector('[data-vcc-id="' + CSS.escape(id) + '"]') : null;
          if (element && id !== selectedId) element.dataset.vccHover = "true";
          post("vcc:hover", { path, targetId: id });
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

        document.addEventListener("selectstart", (event) => {
          if (interactionMode !== "edit" || event.target.closest?.("input, textarea, [contenteditable]")) return;
          event.preventDefault();
        }, { capture: true });

        document.addEventListener("dblclick", (event) => {
          if (interactionMode !== "edit") return;
          const path = editablePath(event.target);
          if (path.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          clearNativeTextSelection();
          requestAnimationFrame(clearNativeTextSelection);
          post("vcc:double-click", { path });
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
          document.documentElement.dataset.vccFramePanning = "true";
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

        document.addEventListener("pointerdown", (event) => {
          if (interactionMode === "interact" && event.button === 0 && !spacePanPressed && !framePan) {
            post("vcc:frame-activate");
          }
          if (interactionMode !== "edit" || event.button !== 0 || spacePanPressed || framePan || event.target.closest?.(".vcc-gap-handle")) return;
          clearNativeTextSelection();
          const path = editablePath(event.target);
          if (path.length === 0) {
            post("vcc:clear-selection");
            return;
          }
          post("vcc:select", { path, depth, targetId: targetAtDepth(path) });
          const element = event.target.closest?.('[data-vcc-layout="absolute"]');
          if (!element || element.dataset.vccId !== selectedId) return;
          absoluteDrag = { element, startX: event.clientX, startY: event.clientY };
          element.setPointerCapture?.(event.pointerId);
          event.preventDefault();
        });

        document.addEventListener("pointermove", (event) => {
          if (!absoluteDrag) return;
          const dx = event.clientX - absoluteDrag.startX;
          const dy = event.clientY - absoluteDrag.startY;
          absoluteDrag.element.style.transform = "translate(" + dx + "px, " + dy + "px)";
        });

        document.addEventListener("pointerup", (event) => {
          if (!absoluteDrag) return;
          const dx = Math.round(event.clientX - absoluteDrag.startX);
          const dy = Math.round(event.clientY - absoluteDrag.startY);
          const id = absoluteDrag.element.dataset.vccId;
          absoluteDrag.element.style.transform = "";
          absoluteDrag = null;
          post("vcc:absolute-move", { targetId: id, dx, dy });
        });

        addEventListener("message", (event) => {
          if (event.source !== parent) return;
          if (event.data?.frameId !== frameId) return;
          if (event.data.type === "vcc:set-space-pan") {
            setSpacePan(Boolean(event.data.pressed));
            return;
          }
          if (event.data.type === "vcc:set-selection") {
            depth = event.data.depth || 0;
            markSelection(event.data.elementId || null, event.data.selectionTarget || null);
            return;
          }
          if (event.data.type === "vcc:set-interaction-mode") {
            interactionMode = event.data.mode === "interact" ? "interact" : "edit";
            document.documentElement.dataset.vccInteractionMode = interactionMode;
            clearAttribute("data-vcc-hover");
            hoverTarget = null;
            if (interactionMode !== "edit") absoluteDrag = null;
            markSelection(selectedId);
            return;
          }
          if (event.data.type === "vcc:set-geometry-property") {
            geometry.setProperty(event.data.property || null);
            return;
          }
          if (event.data.type === "vcc:navigate-history") {
            const delta = Number(event.data.delta);
            if (interactionMode === "interact" && (delta === -1 || delta === 1)) history.go(delta);
            return;
          }
          if (event.data.type === "vcc:focus-selection") {
            const id = event.data.elementId || null;
            const element = id ? document.querySelector('[data-vcc-id="' + CSS.escape(id) + '"]') : null;
            if (!element) return;
            markSelection(id);
            element.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
            return;
          }
          if (event.data.type === "vcc:preview-text") {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(event.data.elementId || "") + '"]');
            if (!element) return;
            const textNode = [...element.childNodes].find((node) => node.nodeType === 3);
            if (textNode) textNode.nodeValue = String(event.data.value ?? "");
            return;
          }
          if (event.data.type === "vcc:preview-href") {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(event.data.elementId || "") + '"]');
            if (element?.tagName === "A") element.setAttribute("href", String(event.data.value ?? ""));
            return;
          }
          if (event.data.type === "vcc:preview-target") {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(event.data.elementId || "") + '"]');
            if (element?.tagName === "A") element.setAttribute("target", String(event.data.value ?? ""));
            return;
          }
          if (event.data.type === "vcc:preview-style") {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(event.data.elementId || "") + '"]');
            const property = String(event.data.property || "");
            const previewSessionId = String(event.data.previewSessionId || "");
            if (element && fixturePreviewStyleProperties.has(property) && previewSessionId) {
              stylePreviewSessions.begin(
                element,
                property,
                previewSessionId,
                event.data.value,
                property === "textDecoration" ? "textDecorationLine" : property,
              );
            }
            geometry.refresh();
            if (property === "whiteSpace") scheduleFrameTree();
            return;
          }
          if (event.data.type === "vcc:cancel-style-preview") {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(event.data.elementId || "") + '"]');
            const property = String(event.data.property || "");
            const previewSessionId = String(event.data.previewSessionId || "");
            if (element && fixturePreviewStyleProperties.has(property) && previewSessionId) {
              stylePreviewSessions.cancel(element, property, previewSessionId);
            }
            geometry.refresh();
            if (property === "whiteSpace") scheduleFrameTree();
            return;
          }
          if (event.data.type !== "vcc:update-preview") return;
          const stylePreviewAdoptions = Array.isArray(event.data.stylePreviewAdoptions)
            ? event.data.stylePreviewAdoptions
            : [];
          for (const update of event.data.elements || []) {
            const element = document.querySelector('[data-vcc-id="' + CSS.escape(update.id) + '"]');
            if (!element) continue;
            for (const adoption of stylePreviewAdoptions) {
              const property = String(adoption?.property || "");
              const previewSessionId = String(adoption?.previewSessionId || "");
              if (
                adoption?.elementId !== update.id
                || !fixturePreviewStyleProperties.has(property)
                || !previewSessionId
              ) continue;
              const committedValue = property === "backgroundColor"
                ? update.styles?.background
                : property === "textDecoration"
                  ? update.styles?.textDecorationLine
                  : update.styles?.[property];
              stylePreviewSessions.adopt(
                element,
                property,
                previewSessionId,
                committedValue ?? "",
              );
            }
            for (const [property, value] of Object.entries(update.styles || {})) {
              const sessionProperty = property === "background"
                ? "backgroundColor"
                : property === "textDecorationLine"
                  ? "textDecoration"
                  : property;
              const blockedByActiveShorthand = (
                property.startsWith("padding")
                && stylePreviewSessions.activeSessionId(element, "padding")
              ) || (
                ["gap", "rowGap", "columnGap"].includes(property)
                && stylePreviewSessions.activeSessionId(element, "gap")
              );
              if (
                blockedByActiveShorthand
                || stylePreviewSessions.activeSessionId(element, sessionProperty)
              ) continue;
              element.style[property] = value || "";
            }
            if (update.text != null) {
              const textNode = [...element.childNodes].find((node) => node.nodeType === 3 && node.nodeValue.trim());
              if (textNode) textNode.nodeValue = update.text;
              else element.insertBefore(document.createTextNode(update.text), element.firstChild);
            }
            if (update.href != null && element.tagName === "A") element.setAttribute("href", update.href);
            if (update.target != null && element.tagName === "A") element.setAttribute("target", update.target);
          }
          markSelection(selectedId);
          geometry.refresh();
          scheduleFrameTree();
        });

        const treeObserver = new MutationObserver(scheduleFrameTree);
        treeObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-vcc-id", "aria-label", "alt", "title", "hidden", "class", "style"],
        });
        document.documentElement.dataset.vccInteractionMode = interactionMode;
        postFrameTree();
        post("vcc:frame-ready", { width: ${Number(width)} });
        postNavigation("load");
      })();
    </script>
  </body>
</html>`;
}

export function publicStyleDefinitions() {
  return publicStyleDefinitionsFromRegistry();
}
