export const TEXT_ENUM_TAILWIND_TOKENS = Object.freeze({
  textDecoration: Object.freeze({
    none: "no-underline",
    underline: "underline",
    overline: "overline",
    "line-through": "line-through",
  }),
  textTransform: Object.freeze({
    none: "normal-case",
    uppercase: "uppercase",
    lowercase: "lowercase",
    capitalize: "capitalize",
  }),
  whiteSpace: Object.freeze({
    normal: "whitespace-normal",
    nowrap: "whitespace-nowrap",
    pre: "whitespace-pre",
    "pre-line": "whitespace-pre-line",
    "pre-wrap": "whitespace-pre-wrap",
    "break-spaces": "whitespace-break-spaces",
  }),
});

export function textEnumTailwindValues(property) {
  return TEXT_ENUM_TAILWIND_TOKENS[property] || null;
}

export function textEnumTailwindToken(property, value) {
  return textEnumTailwindValues(property)?.[String(value)] || null;
}

export function textEnumTailwindPropertyForToken(token) {
  const normalized = String(token || "");
  for (const [property, values] of Object.entries(TEXT_ENUM_TAILWIND_TOKENS)) {
    if (Object.values(values).includes(normalized)) return property;
  }
  return null;
}

export function textEnumTailwindTokenBelongsTo(property, token) {
  return textEnumTailwindPropertyForToken(token) === property;
}

export function conflictingTextEnumTailwindToken(property, token) {
  const normalized = String(token || "");
  if (textEnumTailwindTokenBelongsTo(property, normalized)) return false;
  if (property === "textDecoration") {
    return normalized === "decoration"
      || normalized.startsWith("decoration-")
      || normalized.startsWith("[text-decoration-line:")
      || normalized.startsWith("[text-decoration:");
  }
  if (property === "textTransform") {
    return normalized.startsWith("[text-transform:");
  }
  if (property === "whiteSpace") {
    return normalized.startsWith("whitespace-")
      || normalized.startsWith("[white-space:");
  }
  return false;
}

export function runtimeTextStyleSourceBlocksWrite(projectMode, property, source) {
  if (!Object.hasOwn(TEXT_ENUM_TAILWIND_TOKENS, property)) return false;
  if (!source) return projectMode === "live";
  if (source.origin === "unproven") return true;
  return property === "textDecoration"
    && source.origin === "propagated-from-ancestor";
}

function resolvedTextStyleAtWidth(element, property, width, breakpoints) {
  let resolved = null;
  for (const breakpoint of breakpoints || []) {
    if (breakpoint.minWidth > width) break;
    if (element?.properties?.[property]?.scopes?.[breakpoint.id]) {
      resolved = element.properties[property].scopes[breakpoint.id];
    }
  }
  return resolved;
}

function supportedResponsiveUtility(fullToken, breakpoints) {
  const parts = [];
  let current = "";
  let bracketDepth = 0;
  for (const character of String(fullToken || "")) {
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    if (character === ":" && bracketDepth === 0) {
      parts.push(current);
      current = "";
    } else current += character;
  }
  parts.push(current);
  const variants = parts.slice(0, -1).filter(Boolean);
  const breakpointIds = new Set((breakpoints || []).map((breakpoint) => breakpoint.id));
  const supported = variants.length === 0
    || (variants.length === 1 && breakpointIds.has(variants[0]));
  return supported ? parts.at(-1) || "" : null;
}

export function staticClosedRangeTextStyleRestore({
  property,
  element,
  elementById,
  width,
  breakpoints,
  defaultValue,
}) {
  if (!Object.hasOwn(TEXT_ENUM_TAILWIND_TOKENS, property) || !element) {
    return { proven: false, value: null };
  }
  let current = element;
  let isTarget = true;
  while (current) {
    const decision = current.propertyBoundaryDecisions?.[property] || null;
    const hasConflictingUtility = (current.classes || []).some((fullToken) => {
      const utility = supportedResponsiveUtility(fullToken, breakpoints);
      return utility != null && conflictingTextEnumTailwindToken(property, utility);
    });
    if (
      current.dynamicStyleOwner
      || current.styleOrigin === "dynamic-class"
      || current.propertyReadOnlyReasons?.[property]
      || (decision && decision.result !== "DIRECT")
      || hasConflictingUtility
    ) {
      return { proven: false, value: null };
    }
    const resolved = resolvedTextStyleAtWidth(current, property, width, breakpoints);
    if (resolved?.value != null) {
      if (property === "textDecoration" && !isTarget) {
        if (resolved.value !== "none") return { proven: false, value: null };
      } else {
        return { proven: true, value: resolved.value };
      }
    }
    isTarget = false;
    current = current.parentId ? elementById(current.parentId) : null;
  }
  return { proven: true, value: defaultValue };
}
