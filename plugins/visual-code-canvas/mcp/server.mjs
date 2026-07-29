import { readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";
import {
  BUILD_ID,
  GIT_SHA,
  PLUGIN_VERSION,
  healthMatchesBuildIdentity,
} from "../browser/lib/build-identity.mjs";
import { registerWidgetResource } from "./lib/widget-resource.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..");
const manifest = JSON.parse(
  readFileSync(resolve(pluginRoot, ".codex-plugin", "plugin.json"), "utf8"),
);

const WIDGET_URI = "ui://visual-code-canvas/m0.html";
const TOOL_RENDER = "render_visual_code_canvas_m0";
const TOOL_HEALTH = "get_visual_code_canvas_health";
const TOOL_START_BROWSER = "start_visual_code_canvas";
let browserRuntime = null;
const CURRENT_BROWSER_PHASE = "M3-A6.1-vanilla-web-runtime-complete";

async function browserRuntimeHealthy(runtime) {
  if (!runtime?.url) return false;
  try {
    const response = await fetch(new URL("/api/health", runtime.url), {
      signal: AbortSignal.timeout(1_000),
    });
    const payload = await response.json();
    return response.ok && healthMatchesBuildIdentity(payload, BUILD_ID);
  } catch {
    return false;
  }
}

async function canonicalBrowserSelection(projectDir) {
  const canonicalPath = await realpath(resolve(projectDir));
  const pathStats = await stat(canonicalPath);
  const selectionKind = pathStats.isFile() ? "source-file" : "project-directory";
  return {
    projectRoot: selectionKind === "source-file" ? dirname(canonicalPath) : canonicalPath,
    selectedPath: canonicalPath,
    selectionKind,
  };
}

function browserRuntimeMatchesSelection(runtime, selection) {
  return (
    runtime?.selectedPath === selection.selectedPath
    && runtime?.selectionKind === selection.selectionKind
  );
}

const server = new McpServer(
  { name: manifest.name, version: manifest.version },
  {
    instructions:
      "Use start_visual_code_canvas for the primary workflow, then open its local URL in the Codex in-app Browser. TechnologyAdapter/v1 detects Next.js React, Vite React, and Vanilla Web without fallback guessing. Supported React projects use a temporary instrumented workspace for selected-instance deterministic writeback. A selected .html file or no-package static HTML directory runs on an independent loopback origin with local assets and multi-page preview; Vanilla Web is preview-only/read-only and never exposes source writeback. Unsupported writes never auto-route to Codex. Hash, mapping revision, stable locator, HMR, Diff, Undo, Redo, and conflict protection remain mandatory for writable React adapters. The inline widget is legacy transport evidence only.",
  },
);

registerWidgetResource(server, {
  name: "visual-code-canvas-m0-widget",
  uri: WIDGET_URI,
  title: "Visual Code Canvas M0",
  description: "M0 validation widget for nested page-frame selection and MCP tool communication.",
  prefersBorder: false,
  csp: {
    connectDomains: ["http://localhost:*", "http://127.0.0.1:*"],
    frameDomains: ["blob:", "data:", "http://localhost:*", "http://127.0.0.1:*"],
    resourceDomains: ["blob:", "data:"],
  },
  html: widgetHtml,
});

registerAppTool(
  server,
  TOOL_RENDER,
  {
    title: "Open Visual Code Canvas M0",
    description: "Render the M0 validation widget for page-frame and MCP communication tests.",
    inputSchema: {
      projectDir: z.string().trim().optional(),
    },
    outputSchema: {
      version: z.number(),
      phase: z.literal("M0"),
      projectDir: z.string(),
      widget: z.string(),
      expectedChecks: z.array(z.string()),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: { resourceUri: WIDGET_URI, visibility: ["model", "app"] },
      "ui/resourceUri": WIDGET_URI,
      "openai/outputTemplate": WIDGET_URI,
      "openai/widgetAccessible": true,
    },
  },
  async ({ projectDir } = {}) => ({
    content: [{ type: "text", text: "Rendered the Visual Code Canvas M0 validation widget." }],
    structuredContent: {
      version: 1,
      phase: "M0",
      projectDir: projectDir || process.cwd(),
      widget: "visual-code-canvas-m0-widget",
      expectedChecks: ["widget-render", "frame-message", "mcp-health"],
    },
  }),
);

server.registerTool(
  TOOL_HEALTH,
  {
    title: "Visual Code Canvas Health",
    description: "Return a deterministic health payload to prove widget-to-MCP communication.",
    inputSchema: {
      source: z.string().trim().optional(),
    },
    outputSchema: {
      ok: z.boolean(),
      phase: z.literal("M0"),
      source: z.string(),
      server: z.string(),
      version: z.string(),
      buildId: z.string(),
      pluginVersion: z.string(),
      gitSha: z.string().nullable(),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      ui: { visibility: ["app"] },
      "openai/widgetAccessible": true,
    },
  },
  async ({ source } = {}) => ({
    content: [{ type: "text", text: "Visual Code Canvas MCP is healthy." }],
    structuredContent: {
      ok: true,
      phase: "M0",
      source: source || "unknown",
      server: manifest.name,
      version: manifest.version,
      buildId: BUILD_ID,
      pluginVersion: PLUGIN_VERSION,
      gitSha: GIT_SHA,
    },
  }),
);

server.registerTool(
  TOOL_START_BROWSER,
  {
    title: "Start Visual Code Canvas",
    description:
      "Start, recover or switch a project directory or standalone HTML file in the Codex in-app Browser. M3-A6.1 provides TechnologyAdapter/v1 detection for Next.js React, Vite React and Vanilla Web. React adapters preserve selected-instance deterministic writeback, responsive Frames, recovery, Diff, Undo, Redo, Hash and mapping protection. Vanilla Web uses an independent loopback runtime for local static assets and multi-page five-Frame preview, and is explicitly preview-only/read-only.",
    inputSchema: {
      projectDir: z.string().trim().min(1),
    },
    outputSchema: {
      ok: z.boolean(),
      phase: z.literal(CURRENT_BROWSER_PHASE),
      surface: z.literal("browser"),
      url: z.string(),
      host: z.string(),
      port: z.number(),
      projectDir: z.string(),
      selectedPath: z.string(),
      selectionKind: z.enum(["project-directory", "source-file"]),
      projectMode: z.enum(["fixture", "live"]),
      fixturePath: z.string().nullable(),
      fixtureRelativePath: z.string().nullable(),
      buildId: z.string(),
      pluginVersion: z.string(),
      gitSha: z.string().nullable(),
      capabilities: z.array(z.string()),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async ({ projectDir }) => {
    const selection = await canonicalBrowserSelection(projectDir);
    if (browserRuntime && !(await browserRuntimeHealthy(browserRuntime))) {
      await browserRuntime.close().catch(() => {});
      browserRuntime = null;
    }
    if (!browserRuntime) {
      browserRuntime = await startVisualCodeCanvasBrowser({
        projectDir: selection.selectedPath,
        projectRoot: selection.projectRoot,
        selectedPath: selection.selectedPath,
        selectionKind: selection.selectionKind,
        host: "127.0.0.1",
        port: 0,
      });
    } else if (!browserRuntimeMatchesSelection(browserRuntime, selection)) {
      await browserRuntime.switchProject({
        projectDir: selection.selectedPath,
        projectRoot: selection.projectRoot,
        selectedPath: selection.selectedPath,
        selectionKind: selection.selectionKind,
      });
    }

    const structuredContent = {
      ok: true,
      phase: CURRENT_BROWSER_PHASE,
      surface: "browser",
      url: browserRuntime.url,
      host: browserRuntime.host,
      port: browserRuntime.port,
      projectDir: browserRuntime.projectDir,
      selectedPath: browserRuntime.selectedPath,
      selectionKind: browserRuntime.selectionKind,
      projectMode: browserRuntime.projectMode,
      fixturePath: browserRuntime.fixturePath,
      fixtureRelativePath: browserRuntime.fixtureRelativePath,
      buildId: BUILD_ID,
      pluginVersion: PLUGIN_VERSION,
      gitSha: GIT_SHA,
      capabilities: [
        "fullscreen-infinite-canvas-shell",
        "responsive-frames",
        "technology-adapter-registry-v1",
        "source-patch-plan-v1",
        "next-vite-live-preview",
        "standalone-html-file-selection",
        "vanilla-web-static-directory-preview",
        "vanilla-independent-loopback-origin",
        "vanilla-local-assets-and-multipage-navigation",
        "vanilla-five-frame-synchronized-reload",
        "vanilla-preview-only-read-only-boundary",
        "real-dev-server-lifecycle",
        "shadow-workspace-stable-locator",
        "deterministic-boundary-decision-v1",
        "boundary-evidence-v1",
        "capability-family-registry-v1",
        "unsupported-writes-never-auto-route-to-codex",
        "live-mapping-revision-safety",
        "selected-instance-runtime-path-preview",
        "shared-fixture-live-canvas-geometry-overlay",
        "figma-alt-option-distance-measurement",
        "geometry-property-range-focus",
        "component-fragment-repeat-instance-override",
        "live-static-jsx-text-preview-commit",
        "live-static-jsx-text-hmr-diff-undo-redo",
        "live-dynamic-text-read-only-boundaries",
        "live-static-jsx-href-preview-commit",
        "live-static-jsx-href-hmr-diff-undo-redo",
        "live-dynamic-unsafe-href-read-only-boundaries",
        "live-static-jsx-target-preview-commit",
        "live-static-jsx-target-hmr-diff-undo-redo",
        "live-target-blank-rel-safety-boundary",
        "live-static-padding-writeback",
        "live-static-radius-writeback",
        "live-static-gap-color-font-alignment-writeback",
        "live-component-impact-index",
        "live-parent-layout-ownership",
        "live-multi-property-atomic-writeback",
        "live-project-switch-without-browser-restart",
        "source-service-offline-write-protection",
        "source-service-background-reconnect",
        "source-service-project-recovery",
        "launcher-stale-runtime-self-heal",
        "live-source-add-remove-move-rebuild",
        "live-external-save-mapping-rebuild",
        "live-source-conflict-protection",
        "nested-element-selection",
        "ast-tailwind-writeback",
        "undo-redo",
        "external-source-sync",
        "instance-override-target-v1",
        "deterministic-boundary-no-automatic-model-routing",
      ],
    };
    return {
      content: [
        {
          type: "text",
          text: `Visual Code Canvas is ready at ${browserRuntime.url}`,
        },
      ],
      structuredContent,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);

function widgetHtml() {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Visual Code Canvas M0</title>
    <style>
      :root { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; background: #f5f5f3; color: #1d1d1f; }
      main { min-height: 100vh; display: grid; grid-template-columns: minmax(360px, 1fr) 300px; gap: 16px; padding: 16px; }
      .panel { background: white; border: 1px solid #deded9; border-radius: 14px; overflow: hidden; }
      .panel-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-bottom: 1px solid #ecece7; }
      .panel-header h1, .panel-header h2 { margin: 0; font-size: 14px; }
      .frame-shell { padding: 16px; background: #e9e9e4; min-height: 460px; }
      iframe { display: block; width: 100%; height: 420px; border: 1px solid #c9c9c2; border-radius: 10px; background: white; }
      .inspector { padding: 14px; display: grid; gap: 12px; }
      .status { display: grid; gap: 8px; }
      .status-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; }
      .badge { padding: 3px 8px; border-radius: 999px; background: #eee; font-size: 11px; }
      .badge.pass { color: #075d39; background: #dff6e9; }
      .badge.pending { color: #715200; background: #fff2c7; }
      pre { margin: 0; min-height: 144px; padding: 10px; overflow: auto; border-radius: 8px; background: #191919; color: #e9f1ec; font-size: 11px; white-space: pre-wrap; }
      button { appearance: none; border: 0; border-radius: 8px; padding: 9px 12px; background: #1d1d1f; color: white; cursor: pointer; font: inherit; }
      button:disabled { opacity: .45; cursor: wait; }
      .hint { margin: 0; color: #6a6a65; font-size: 12px; line-height: 1.5; }
      @media (max-width: 760px) { main { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <main>
      <section class="panel">
        <header class="panel-header">
          <h1>M0 页面 Frame</h1>
          <span id="frameBadge" class="badge pending">等待消息</span>
        </header>
        <div class="frame-shell">
          <iframe id="previewFrame" title="M0 测试页面"></iframe>
        </div>
      </section>
      <aside class="panel">
        <header class="panel-header"><h2>通信检查</h2></header>
        <div class="inspector">
          <div class="status">
            <div class="status-row"><span>Widget 渲染</span><span class="badge pass">Pass</span></div>
            <div class="status-row"><span>Frame 消息</span><span id="frameStatus" class="badge pending">Pending</span></div>
            <div class="status-row"><span>宿主桥</span><span id="bridgeStatus" class="badge pending">Detecting</span></div>
            <div class="status-row"><span>MCP 工具</span><span id="mcpStatus" class="badge pending">Pending</span></div>
          </div>
          <button id="healthButton" type="button" disabled>调用 MCP 健康检查</button>
          <p class="hint">点击左侧测试卡片验证 Frame → Widget；再点击按钮验证 Widget → MCP。</p>
          <pre id="output">尚未收到结构化数据。</pre>
        </div>
      </aside>
    </main>
    <script>
      (() => {
        const frame = document.getElementById("previewFrame");
        const output = document.getElementById("output");
        const frameStatus = document.getElementById("frameStatus");
        const frameBadge = document.getElementById("frameBadge");
        const bridgeStatus = document.getElementById("bridgeStatus");
        const mcpStatus = document.getElementById("mcpStatus");
        const healthButton = document.getElementById("healthButton");

        const frameDocument = \`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
          *{box-sizing:border-box}body{margin:0;padding:32px;background:#fafaf7;color:#1f2937;font-family:Inter,system-ui,sans-serif}
          .eyebrow{margin:0 0 8px;color:#697068;font-size:12px;text-transform:uppercase;letter-spacing:.08em}
          .card{max-width:420px;padding:16px;border:2px solid transparent;border-radius:8px;background:#fff;box-shadow:0 8px 28px rgba(20,20,20,.1);cursor:pointer;transition:.16s ease}
          .card:hover{border-color:#111827;transform:translateY(-2px)}h1{margin:0 0 8px;font-size:22px}p{margin:0;color:#5e665f;line-height:1.5}
        </style></head><body><p class="eyebrow">模拟真实页面元素</p><article id="testCard" class="card" data-vcc-source="fixtures/m0/Card.tsx:4:3"><h1>点击这张卡片</h1><p>它会把 sourceId、标签和样式类通过 postMessage 发送给外层 Widget。</p></article><script>
          const card=document.getElementById('testCard');
          parent.postMessage({type:'vcc:frame-ready'},'*');
          card.addEventListener('click',()=>parent.postMessage({type:'vcc:element-selected',payload:{sourceId:card.dataset.vccSource,tag:card.tagName.toLowerCase(),id:card.id,classes:['card'],computed:{padding:'16px',borderRadius:'8px'}}},'*'));
          window.addEventListener('message',(event)=>{if(event.data?.type==='vcc:host-ping'){parent.postMessage({type:'vcc:frame-pong',payload:{received:true}},'*')}});
        \` + String.fromCharCode(60) + "/script></body></html>";

        frame.srcdoc = frameDocument;

        function markPass(element, text) {
          element.textContent = text;
          element.className = "badge pass";
        }

        function show(data) {
          output.textContent = JSON.stringify(data, null, 2);
        }

        function withTimeout(promise, timeoutMs, label) {
          let timeoutId;
          const timeout = new Promise((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error(label)), timeoutMs);
          });
          return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
        }

        function bridgeDiagnostics() {
          return {
            hasOpenAiCallTool: Boolean(window.openai?.callTool),
            hasVccMcpCallTool: Boolean(window.vccMcp?.callServerTool),
            vccMcpReady: Boolean(window.vccMcp?.isReady?.()),
            mcpReady: window.openai?.mcpReady ?? null,
            mcpConnecting: window.openai?.mcpConnecting ?? null,
            mcpError: window.openai?.mcpError ?? null,
            openAiKeys: window.openai ? Object.keys(window.openai).sort() : [],
            hasMcpAppsBundle: Boolean(window.__VCC_MCP_APPS__),
          };
        }

        function refreshBridgeStatus() {
          const diagnostics = bridgeDiagnostics();
          const ready = diagnostics.hasVccMcpCallTool && diagnostics.vccMcpReady;
          healthButton.disabled = !ready;
          if (ready) {
            markPass(bridgeStatus, "MCP Apps");
          } else if (diagnostics.mcpReady === false) {
            bridgeStatus.textContent = "Needs Fix";
            bridgeStatus.className = "badge pending";
            show({ bridgeError: diagnostics.mcpError, diagnostics });
          } else {
            bridgeStatus.textContent = diagnostics.hasVccMcpCallTool ? "Connecting" : "Unavailable";
            bridgeStatus.className = "badge pending";
          }
          return diagnostics;
        }

        async function callServerTool(name, args) {
          const diagnostics = refreshBridgeStatus();
          if (!diagnostics.hasVccMcpCallTool || !diagnostics.vccMcpReady) {
            throw new Error("MCP Apps host bridge is not ready. " + JSON.stringify(diagnostics));
          }
          return withTimeout(
            window.vccMcp.callServerTool(
              { name, arguments: args },
              { timeoutMs: 8000 },
            ),
            9000,
            "MCP Apps health tool call timed out.",
          );
        }

        window.addEventListener("openai:set_globals", refreshBridgeStatus);
        refreshBridgeStatus();
        setTimeout(refreshBridgeStatus, 500);

        window.addEventListener("message", (event) => {
          if (event.source !== frame.contentWindow) return;
          if (event.data?.type === "vcc:frame-ready") {
            markPass(frameStatus, "Ready");
            markPass(frameBadge, "Frame Ready");
            frame.contentWindow.postMessage({ type: "vcc:host-ping" }, "*");
          }
          if (event.data?.type === "vcc:element-selected") {
            markPass(frameStatus, "Selected");
            markPass(frameBadge, "Element Selected");
            show(event.data.payload);
          }
          if (event.data?.type === "vcc:frame-pong") {
            markPass(frameStatus, "Bidirectional");
          }
        });

        healthButton.addEventListener("click", async () => {
          healthButton.disabled = true;
          mcpStatus.textContent = "Calling";
          try {
            const result = await callServerTool(
              "get_visual_code_canvas_health",
              { source: "m0-widget" },
            );
            if (result?.isError) throw new Error("MCP health tool returned an error.");
            markPass(mcpStatus, "Pass");
            show(result.structuredContent ?? result);
          } catch (error) {
            mcpStatus.textContent = "Needs Fix";
            mcpStatus.className = "badge pending";
            show({ error: String(error) });
          } finally {
            refreshBridgeStatus();
          }
        });
      })();
    </script>
  </body>
</html>`;
}
