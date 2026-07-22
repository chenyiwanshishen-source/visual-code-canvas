import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const child = spawn(process.execPath, [resolve(root, "mcp", "server.mjs")], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
});

let nextId = 1;
const pending = new Map();
const lines = createInterface({ input: child.stdout });

lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id == null) return;
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
  else entry.resolve(message.result);
});

function send(method, params = {}) {
  const id = nextId++;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((resolvePromise, rejectPromise) => {
    pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
  });
}

try {
  await send("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "visual-code-canvas-probe", version: "0.1.0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  const tools = await send("tools/list");
  const toolNames = tools.tools.map((tool) => tool.name);
  for (const expected of [
    "render_visual_code_canvas_m0",
    "get_visual_code_canvas_health",
    "start_visual_code_canvas",
  ]) {
    if (!toolNames.includes(expected)) throw new Error(`Missing tool: ${expected}`);
  }
  const renderTool = tools.tools.find((tool) => tool.name === "render_visual_code_canvas_m0");
  const healthTool = tools.tools.find((tool) => tool.name === "get_visual_code_canvas_health");
  const browserTool = tools.tools.find((tool) => tool.name === "start_visual_code_canvas");
  if (!renderTool?.outputSchema) {
    throw new Error("Render tool outputSchema is missing.");
  }
  if (!healthTool?.outputSchema) {
    throw new Error("Health tool outputSchema is missing.");
  }
  if (!browserTool?.outputSchema || browserTool.outputSchema.properties?.surface?.const !== "browser") {
    throw new Error("Browser launcher outputSchema is missing or invalid.");
  }
  if (browserTool.outputSchema.properties?.phase?.const !== "M3-A4.9-selected-instance-geometry") {
    throw new Error("Browser launcher phase is stale.");
  }
  if (
    !browserTool.description?.includes("M3-A4.9")
    || !browserTool.description?.includes("selected-instance deterministic writeback")
    || !browserTool.description?.includes("geometry overlays")
    || !browserTool.description?.includes("distance measurement")
    || !browserTool.description?.includes("strict isolation gates")
    || !browserTool.description?.includes("responsive Frames")
    || !browserTool.description?.includes("route locking")
    || !browserTool.description?.includes("recovery")
  ) {
    throw new Error("Browser launcher description does not expose the current M3-A4.9 selected-instance geometry contract.");
  }
  if (healthTool?._meta?.["openai/widgetAccessible"] !== true) {
    throw new Error("Health tool is not callable through the OpenAI compatibility bridge.");
  }
  const healthVisibility = healthTool?._meta?.ui?.visibility;
  if (!Array.isArray(healthVisibility) || healthVisibility.length !== 1 || healthVisibility[0] !== "app") {
    throw new Error("Health tool must be explicitly app-only.");
  }

  const resources = await send("resources/list");
  const widgetUri = "ui://visual-code-canvas/m0.html";
  if (!resources.resources.some((resource) => resource.uri === widgetUri)) {
    throw new Error(`Missing widget resource: ${widgetUri}`);
  }

  const resource = await send("resources/read", { uri: widgetUri });
  const content = resource.contents[0];
  if (!content?.text?.includes("Visual Code Canvas M0")) {
    throw new Error("Widget HTML was not returned.");
  }
  if (!content?._meta?.ui?.csp?.frameDomains) {
    throw new Error("Widget frameDomains CSP metadata is missing.");
  }
  const widgetScriptStart = content.text.indexOf("<script>\n      (() => {");
  const widgetScriptEnd = content.text.indexOf("</script>", widgetScriptStart);
  if (widgetScriptStart === -1 || widgetScriptEnd === -1) {
    throw new Error("Widget application script was not found.");
  }
  const widgetScript = content.text.slice(
    widgetScriptStart + "<script>".length,
    widgetScriptEnd,
  );
  if (!widgetScript.includes("frame.srcdoc = frameDocument;")) {
    throw new Error("Widget script ended before the frame initialization code.");
  }
  if (!widgetScript.includes("window.vccMcp.callServerTool")) {
    throw new Error("Widget script is missing the standard MCP Apps tool call.");
  }
  if (widgetScript.includes("window.openai.callTool(name, args)")) {
    throw new Error("Widget script still prioritizes the OpenAI compatibility tool bridge.");
  }
  if (!widgetScript.includes("vccMcpReady")) {
    throw new Error("Widget script is missing host bridge diagnostics.");
  }
  if (!content.text.includes("MCP Apps initialization timed out.")) {
    throw new Error("Injected MCP Apps bridge is missing its initialization timeout.");
  }
  if (!content.text.includes("if (appError) throw appError;")) {
    throw new Error("Injected MCP Apps bridge swallows initialization failures.");
  }
  new Function(widgetScript);

  const health = await send("tools/call", {
    name: "get_visual_code_canvas_health",
    arguments: { source: "probe" },
  });
  if (health.isError || health.structuredContent?.ok !== true) {
    throw new Error("Health tool failed.");
  }

  const render = await send("tools/call", {
    name: "render_visual_code_canvas_m0",
    arguments: { projectDir: resolve(root, "..") },
  });
  if (render.isError || render.structuredContent?.phase !== "M0") {
    throw new Error("Render tool failed.");
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    tools: toolNames,
    resource: widgetUri,
    health: health.structuredContent,
    render: render.structuredContent,
  }, null, 2)}\n`);
} finally {
  child.kill();
  lines.close();
}
