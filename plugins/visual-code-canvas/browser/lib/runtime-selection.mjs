export function runtimeTextRangesFromChildNodes(childNodes) {
  let directTextIndex = 0;
  return Array.from(childNodes || []).flatMap((node, textNodeIndex) => {
    if (node?.nodeType !== 3) return [];
    const rawText = String(node.nodeValue || "");
    const text = rawText.replace(/\s+/g, " ").trim();
    if (!text) return [];
    const leadingWhitespace = rawText.length - rawText.trimStart().length;
    const trailingWhitespace = rawText.length - rawText.trimEnd().length;
    const range = {
      directTextIndex,
      textNodeIndex,
      startOffset: leadingWhitespace,
      endOffset: rawText.length - trailingWhitespace,
      text,
    };
    directTextIndex += 1;
    return [range];
  });
}

export function createStylePreviewSessionController() {
  const sessions = new WeakMap();

  function propertySessions(element) {
    let properties = sessions.get(element);
    if (!properties) {
      properties = new Map();
      sessions.set(element, properties);
    }
    return properties;
  }

  function begin(element, property, previewSessionId, value, styleProperty = property) {
    if (!element || !property || !previewSessionId) return null;
    const properties = propertySessions(element);
    const previousSession = properties.get(property) || null;
    const resolvedStyleProperty = previousSession?.styleProperty || styleProperty;
    properties.set(property, {
      id: previewSessionId,
      styleProperty: resolvedStyleProperty,
      baselineValue: previousSession?.baselineValue
        ?? String(element.style[resolvedStyleProperty] || ""),
    });
    element.style[resolvedStyleProperty] = String(value ?? "");
    return previousSession?.id || null;
  }

  function owns(element, property, previewSessionId) {
    return Boolean(element && property && previewSessionId)
      && sessions.get(element)?.get(property)?.id === previewSessionId;
  }

  function activeSessionId(element, property) {
    return sessions.get(element)?.get(property)?.id || null;
  }

  function adopt(element, property, previewSessionId, committedValue) {
    if (!owns(element, property, previewSessionId)) return false;
    const properties = sessions.get(element);
    const session = properties.get(property);
    element.style[session.styleProperty] = String(committedValue ?? "");
    properties.delete(property);
    if (properties.size === 0) sessions.delete(element);
    return true;
  }

  function finish(element, property, previewSessionId, restoreBaseline) {
    if (!owns(element, property, previewSessionId)) return false;
    const properties = sessions.get(element);
    const session = properties.get(property);
    element.style[session.styleProperty] = restoreBaseline ? session.baselineValue : "";
    properties.delete(property);
    if (properties.size === 0) sessions.delete(element);
    return true;
  }

  function settle(element, property, previewSessionId) {
    return finish(element, property, previewSessionId, false);
  }

  function cancel(element, property, previewSessionId) {
    return finish(element, property, previewSessionId, true);
  }

  return { begin, owns, activeSessionId, adopt, settle, cancel };
}
