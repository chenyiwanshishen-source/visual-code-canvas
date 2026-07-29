import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
} from "@modelcontextprotocol/ext-apps/server";

const require = createRequire(import.meta.url);
let cachedBrowserBundle = "";

export function registerWidgetResource(
  server,
  { name, uri, title, description, html, csp = {}, prefersBorder = false },
) {
  const metadata = {
    ui: {
      prefersBorder,
      csp,
    },
    "openai/widgetDescription": description,
    "openai/widgetPrefersBorder": prefersBorder,
    "openai/widgetCSP": {
      connect_domains: csp.connectDomains ?? [],
      resource_domains: csp.resourceDomains ?? [],
      frame_domains: csp.frameDomains ?? [],
    },
  };

  registerAppResource(
    server,
    name,
    uri,
    { title, description, _meta: metadata },
    async () => ({
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: injectMcpBridge(typeof html === "function" ? await html() : html),
          _meta: metadata,
        },
      ],
    }),
  );
}

function injectMcpBridge(html) {
  const bridge = [
    '<script id="vccMcpAppsBundle">',
    escapeInlineScript(mcpAppsGlobalScript()),
    "</script>",
    '<script id="vccMcpHostBridge">',
    mcpHostBridgeScript(),
    "</script>",
  ].join("\n");

  if (html.includes("</head>")) {
    return html.replace("</head>", `${bridge}\n</head>`);
  }
  return `${bridge}\n${html}`;
}

function mcpAppsGlobalScript() {
  if (cachedBrowserBundle) return cachedBrowserBundle;

  const sourcePath = require.resolve("@modelcontextprotocol/ext-apps/app-with-deps");
  const source = readFileSync(sourcePath, "utf8");
  const exportStart = source.lastIndexOf("export{");
  if (exportStart === -1) throw new Error("Could not find the MCP Apps browser export block.");

  const exportBlock = source.slice(exportStart).match(/^export\{([^}]+)\};?\s*$/s);
  if (!exportBlock) throw new Error("Could not parse the MCP Apps browser export block.");

  const exportMap = new Map();
  for (const rawEntry of exportBlock[1].split(",")) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const parts = entry.split(/\s+as\s+/);
    exportMap.set((parts[1] || parts[0]).trim(), parts[0].trim());
  }

  const appExport = exportMap.get("App");
  if (!appExport) throw new Error("Missing MCP Apps browser export: App");

  cachedBrowserBundle = [
    source.slice(0, exportStart),
    `;globalThis.__VCC_MCP_APPS__={App:${appExport}};`,
  ].join("");
  return cachedBrowserBundle;
}

function escapeInlineScript(source) {
  return source.replaceAll("</script", "<\\/script").replaceAll("</SCRIPT", "<\\/SCRIPT");
}

function mcpHostBridgeScript() {
  return `(() => {
  "use strict";

  const apps = globalThis.__VCC_MCP_APPS__;
  if (!apps || typeof apps.App !== "function") return;

  let app = null;
  let appError = null;

  function withTimeout(promise, timeoutMs, label) {
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(label)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
  }

  function publish(globals) {
    window.openai = Object.assign(window.openai || {}, globals);
    window.dispatchEvent(new CustomEvent("openai:set_globals", {
      detail: { globals: window.openai },
    }));
  }

  function payloadFromResult(result) {
    const metadata = result && typeof result === "object" ? result._meta || {} : {};
    return metadata.widgetData || result?.structuredContent || result || {};
  }

  function handleToolResult(result) {
    publish({ rawToolResult: result, toolOutput: payloadFromResult(result) });
  }

  window.addEventListener("message", (event) => {
    const result = event.data?.params?.result;
    if (event.data?.method === "ui/notifications/tool-result" && result) {
      handleToolResult(result);
    }
  });

  try {
    app = new apps.App(
      { name: "visual-code-canvas", version: "0.2.1" },
      { availableDisplayModes: ["inline", "fullscreen"] },
      { autoResize: true },
    );

    window.vccMcp = {
      callServerTool: async (request, options) => {
        if (!app || typeof app.callServerTool !== "function") {
          throw new Error("MCP host tool bridge is unavailable.");
        }
        await withTimeout(app.ready, 4000, "MCP Apps initialization timed out.");
        if (appError) throw appError;
        return withTimeout(
          app.callServerTool(request, options),
          options?.timeoutMs || 8000,
          "MCP Apps server tool call timed out.",
        );
      },
      isReady: () => window.openai?.mcpReady === true && appError === null,
      getHostCapabilities: () => app?.getHostCapabilities?.() ?? null,
      requestDisplayMode: (mode) => app?.requestDisplayMode?.({ mode }),
    };

    app.addEventListener("toolresult", handleToolResult);
    publish({ mcpReady: null, mcpConnecting: true, mcpError: null });
    app.ready = app.connect()
      .then(() => publish({
        mcpReady: true,
        mcpConnecting: false,
        mcpError: null,
        hostCapabilities: app.getHostCapabilities?.() ?? null,
        hostContext: app.getHostContext?.() ?? null,
      }))
      .catch((error) => {
        appError = error instanceof Error ? error : new Error(String(error));
        publish({
          mcpReady: false,
          mcpConnecting: false,
          mcpError: String(appError),
        });
      });
  } catch (error) {
    appError = error instanceof Error ? error : new Error(String(error));
    publish({
      mcpReady: false,
      mcpConnecting: false,
      mcpError: String(appError),
    });
  }
})();`;
}
