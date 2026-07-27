import { spawn } from "node:child_process";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  BUILD_ID,
  GIT_SHA,
  PLUGIN_VERSION,
  createBuildIdentity,
  healthMatchesBuildIdentity,
} from "../browser/lib/build-identity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cacheCopyRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-build-"));
const probeProjectRoot = resolve(cacheCopyRoot, "probe-project");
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
  await mkdir(resolve(probeProjectRoot, "fixtures", "m0"), { recursive: true });
  await writeFile(
    resolve(probeProjectRoot, "fixtures", "m0", "Card.tsx"),
    'export function Card() { return <article data-vcc-id="card" className="p-4 rounded-lg bg-white">Installed probe</article>; }\n',
    "utf8",
  );
  await writeFile(resolve(probeProjectRoot, "first.html"), "<h1>First HTML</h1>\n", "utf8");
  await writeFile(resolve(probeProjectRoot, "sibling.html"), "<h1>Sibling HTML</h1>\n", "utf8");
  const canonicalProbeProjectRoot = await realpath(probeProjectRoot);
  await mkdir(resolve(cacheCopyRoot, ".codex-plugin"), { recursive: true });
  await Promise.all([
    cp(resolve(root, ".codex-plugin", "plugin.json"), resolve(cacheCopyRoot, ".codex-plugin", "plugin.json")),
    cp(resolve(root, "package.json"), resolve(cacheCopyRoot, "package.json")),
    cp(resolve(root, "browser"), resolve(cacheCopyRoot, "browser"), { recursive: true }),
    cp(resolve(root, "mcp"), resolve(cacheCopyRoot, "mcp"), { recursive: true }),
  ]);
  const cachedIdentity = createBuildIdentity(cacheCopyRoot);
  if (
    cachedIdentity.buildId !== BUILD_ID
    || cachedIdentity.pluginVersion !== PLUGIN_VERSION
    || cachedIdentity.gitSha !== null
  ) {
    throw new Error(`Cache-copy identity is invalid: ${JSON.stringify(cachedIdentity)}`);
  }
  await appendFile(resolve(cacheCopyRoot, "browser", "public", "index.html"), "\n<!-- identity-probe -->\n");
  const changedCacheIdentity = createBuildIdentity(cacheCopyRoot);
  if (changedCacheIdentity.buildId === cachedIdentity.buildId) {
    throw new Error("Runtime source change did not change buildId.");
  }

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
  for (const field of ["buildId", "pluginVersion", "gitSha"]) {
    if (!healthTool.outputSchema.properties?.[field]) {
      throw new Error(`Health tool outputSchema is missing ${field}.`);
    }
  }
  if (!browserTool?.outputSchema || browserTool.outputSchema.properties?.surface?.const !== "browser") {
    throw new Error("Browser launcher outputSchema is missing or invalid.");
  }
  for (const field of ["buildId", "pluginVersion", "gitSha", "selectedPath", "selectionKind"]) {
    if (!browserTool.outputSchema.properties?.[field]) {
      throw new Error(`Browser launcher outputSchema is missing ${field}.`);
    }
  }
  if (browserTool.outputSchema.properties?.phase?.const !== "M3-A6.1-vanilla-web-runtime-complete") {
    throw new Error("Browser launcher phase is stale.");
  }
  if (
    !browserTool.description?.includes("M3-A6.1")
    || !browserTool.description?.includes("TechnologyAdapter/v1")
    || !browserTool.description?.includes("standalone HTML file")
    || !browserTool.description?.includes("preview-only/read-only")
    || !browserTool.description?.includes("selected-instance deterministic writeback")
    || !browserTool.description?.includes("responsive Frames")
    || !browserTool.description?.includes("recovery")
  ) {
    throw new Error("Browser launcher description does not expose the current M3-A6.1 adapter and read-only Vanilla contract.");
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
  if (!/^vcc-b1-[0-9a-f]{16}$/.test(health.structuredContent.buildId)) {
    throw new Error(`Invalid buildId format: ${health.structuredContent.buildId}`);
  }
  if (
    health.structuredContent.buildId !== BUILD_ID
    || health.structuredContent.pluginVersion !== PLUGIN_VERSION
    || health.structuredContent.gitSha !== GIT_SHA
  ) {
    throw new Error("MCP health identity does not match the local plugin identity.");
  }
  if (!healthMatchesBuildIdentity(health.structuredContent, BUILD_ID)) {
    throw new Error("Matching Browser health payload was rejected.");
  }
  if (healthMatchesBuildIdentity({ ok: true }, BUILD_ID)) {
    throw new Error("A legacy health payload without buildId was accepted.");
  }
  if (healthMatchesBuildIdentity({
    ...health.structuredContent,
    buildId: `${BUILD_ID}-stale`,
  }, BUILD_ID)) {
    throw new Error("A mismatched Browser buildId was accepted.");
  }

  const browser = await send("tools/call", {
    name: "start_visual_code_canvas",
    arguments: { projectDir: probeProjectRoot },
  });
  if (browser.isError || browser.structuredContent?.ok !== true) {
    throw new Error(`Browser launcher failed: ${JSON.stringify(browser)}`);
  }
  if (
    browser.structuredContent.selectedPath !== canonicalProbeProjectRoot
    || browser.structuredContent.selectionKind !== "project-directory"
  ) {
    throw new Error("MCP directory selection identity is missing or stale.");
  }
  const browserHealthResponse = await fetch(
    new URL("/api/health", browser.structuredContent.url),
    { signal: AbortSignal.timeout(2_000) },
  );
  const browserHealth = await browserHealthResponse.json();
  if (!browserHealthResponse.ok || !healthMatchesBuildIdentity(browserHealth, BUILD_ID)) {
    throw new Error("Browser health identity is missing or stale.");
  }
  for (const field of ["buildId", "pluginVersion", "gitSha"]) {
    if (
      browser.structuredContent[field] !== health.structuredContent[field]
      || browserHealth[field] !== health.structuredContent[field]
    ) {
      throw new Error(`MCP start, MCP health and Browser health disagree on ${field}.`);
    }
  }

  const firstHtmlPath = resolve(probeProjectRoot, "first.html");
  const siblingHtmlPath = resolve(probeProjectRoot, "sibling.html");
  const canonicalFirstHtmlPath = await realpath(firstHtmlPath);
  const canonicalSiblingHtmlPath = await realpath(siblingHtmlPath);
  const firstFileBrowser = await send("tools/call", {
    name: "start_visual_code_canvas",
    arguments: { projectDir: firstHtmlPath },
  });
  const firstFileState = await fetch(
    new URL("/api/state", firstFileBrowser.structuredContent.url),
  ).then((response) => response.json());
  if (
    firstFileBrowser.structuredContent.selectedPath !== canonicalFirstHtmlPath
    || firstFileBrowser.structuredContent.selectionKind !== "source-file"
    || firstFileState.project.path !== canonicalFirstHtmlPath
    || firstFileState.project.name !== "first.html"
    || firstFileState.project.selectedPath !== canonicalFirstHtmlPath
    || firstFileState.project.selectionKind !== "source-file"
  ) {
    throw new Error("MCP file selection did not preserve Browser source-file identity.");
  }

  const sameParentDirectoryBrowser = await send("tools/call", {
    name: "start_visual_code_canvas",
    arguments: { projectDir: probeProjectRoot },
  });
  if (
    sameParentDirectoryBrowser.structuredContent.selectedPath !== canonicalProbeProjectRoot
    || sameParentDirectoryBrowser.structuredContent.selectionKind !== "project-directory"
    || sameParentDirectoryBrowser.structuredContent.projectMode !== "fixture"
  ) {
    throw new Error("MCP cache conflated a selected file with its same-parent directory.");
  }

  const siblingFileBrowser = await send("tools/call", {
    name: "start_visual_code_canvas",
    arguments: { projectDir: siblingHtmlPath },
  });
  const siblingStateBeforeRepeat = await fetch(
    new URL("/api/state", siblingFileBrowser.structuredContent.url),
  ).then((response) => response.json());
  if (
    siblingFileBrowser.structuredContent.selectedPath !== canonicalSiblingHtmlPath
    || siblingFileBrowser.structuredContent.selectionKind !== "source-file"
    || siblingStateBeforeRepeat.project.name !== "sibling.html"
  ) {
    throw new Error("MCP cache did not switch to a sibling HTML source file.");
  }
  const repeatedSiblingBrowser = await send("tools/call", {
    name: "start_visual_code_canvas",
    arguments: { projectDir: siblingHtmlPath },
  });
  const siblingStateAfterRepeat = await fetch(
    new URL("/api/state", repeatedSiblingBrowser.structuredContent.url),
  ).then((response) => response.json());
  if (
    repeatedSiblingBrowser.structuredContent.selectedPath !== canonicalSiblingHtmlPath
    || repeatedSiblingBrowser.structuredContent.selectionKind !== "source-file"
    || siblingStateAfterRepeat.revision !== siblingStateBeforeRepeat.revision
  ) {
    throw new Error("MCP same-file cache hit restarted or switched the Browser selection.");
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
    browser: {
      buildId: browser.structuredContent.buildId,
      pluginVersion: browser.structuredContent.pluginVersion,
      gitSha: browser.structuredContent.gitSha,
      health: browserHealth,
    },
    identityChecks: [
      "build-id-format",
      "gitless-cache-copy-stable",
      "runtime-source-change-updates-build-id",
      "legacy-health-rejected",
      "mismatched-build-rejected",
      "mcp-browser-identity-consistent",
      "file-to-same-parent-directory-cache-separation",
      "same-parent-directory-to-sibling-file-switch",
      "same-file-cache-hit",
    ],
    render: render.structuredContent,
  }, null, 2)}\n`);
} finally {
  child.kill();
  lines.close();
  await rm(cacheCopyRoot, { recursive: true, force: true });
}
