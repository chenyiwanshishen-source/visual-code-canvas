import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  publicTechnologyAdapter,
  technologyAdapterRegistry,
} from "./technology-adapters.mjs";
import {
  canonicalizeTechnologySelection,
  discoverVanillaHtmlFiles,
} from "./vanilla-runtime.mjs";

const HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 45_000;

function runtimeError(message, code, details) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 400;
  if (details) error.details = details;
  return error;
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function detectPackageManager(projectDir) {
  for (const [fileName, id, command] of [
    ["pnpm-lock.yaml", "pnpm", "pnpm"],
    ["yarn.lock", "yarn", "yarn"],
    ["bun.lock", "bun", "bun"],
    ["bun.lockb", "bun", "bun"],
    ["package-lock.json", "npm", "npm"],
  ]) {
    if (await pathExists(resolve(projectDir, fileName))) return { id, command };
  }
  return { id: "npm", command: "npm" };
}

export function buildDevCommand(
  packageManager,
  framework,
  port,
  { instrumented = false, adapter = null } = {},
) {
  const resolvedAdapter = adapter
    || technologyAdapterRegistry.get(framework?.adapterId);
  if (!resolvedAdapter) {
    throw runtimeError(
      `没有为 ${framework?.label || framework?.id || "当前技术栈"} 注册启动 Adapter。`,
      "TECHNOLOGY_ADAPTER_NOT_FOUND",
    );
  }
  const scriptArgs = resolvedAdapter.devServerArgs({
    host: HOST,
    port,
    instrumented,
    framework,
  });
  if (packageManager.id === "npm") {
    return { command: packageManager.command, args: ["run", "dev", "--", ...scriptArgs] };
  }
  if (packageManager.id === "yarn") {
    return { command: packageManager.command, args: ["dev", ...scriptArgs] };
  }
  return { command: packageManager.command, args: ["run", "dev", ...scriptArgs] };
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolvePromise, rejectPromise) => {
    probe.once("error", rejectPromise);
    probe.listen(0, HOST, () => {
      probe.off("error", rejectPromise);
      resolvePromise();
    });
  });
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolvePromise) => probe.close(resolvePromise));
  return port;
}

function appendLog(logs, chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    const normalized = line.trim();
    if (normalized) logs.push(normalized);
  }
  if (logs.length > 80) logs.splice(0, logs.length - 80);
}

async function waitUntilReady(runtime) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (runtime.spawnError) {
      throw runtimeError(
        `无法启动 ${runtime.packageManager.command}：${runtime.spawnError.message}`,
        "DEV_SERVER_SPAWN_FAILED",
      );
    }
    if (runtime.child.exitCode != null) {
      const detail = runtime.logs.slice(-8).join("\n");
      throw runtimeError(
        `项目 dev server 已退出（code ${runtime.child.exitCode}）。${detail ? `\n${detail}` : ""}`,
        "DEV_SERVER_EXITED",
      );
    }
    try {
      const response = await fetch(runtime.baseUrl, {
        redirect: "manual",
        signal: AbortSignal.timeout(1_000),
      });
      if (response.status < 500) return;
    } catch {
      // The dev server is still compiling or has not opened its port yet.
    }
    await delay(200);
  }
  const detail = runtime.logs.slice(-8).join("\n");
  throw runtimeError(
    `等待项目 dev server 超时。${detail ? `\n${detail}` : ""}`,
    "DEV_SERVER_TIMEOUT",
  );
}

function signalRuntime(runtime, signal) {
  if (!runtime?.child || runtime.child.exitCode != null) return;
  try {
    if (process.platform !== "win32" && runtime.child.pid) process.kill(-runtime.child.pid, signal);
    else runtime.child.kill(signal);
  } catch {
    // The process may have already exited between the status check and the signal.
  }
}

export async function inspectTechnologySelection({
  projectRoot,
  selectedPath = projectRoot,
  selectionKind = "project-directory",
} = {}) {
  const selection = await canonicalizeTechnologySelection({
    projectRoot,
    selectedPath,
    selectionKind,
  });
  const resolvedProjectDir = selection.projectRoot;
  const packagePath = resolve(resolvedProjectDir, "package.json");
  let packageJson = null;
  try {
    packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw runtimeError("package.json 不是有效的 JSON。", "INVALID_PACKAGE_JSON");
    }
    if (error?.code !== "ENOENT") {
      throw runtimeError("package.json 不可读取。", "PACKAGE_JSON_NOT_READABLE");
    }
  }
  const evidence = packageJson
    ? {}
    : {
        htmlFiles: selection.selectionKind === "project-directory"
          ? await discoverVanillaHtmlFiles(selection.projectRoot)
          : [],
      };
  const technology = technologyAdapterRegistry.classify({
    packageJson,
    ...selection,
    evidence,
  });
  if (technology.status !== "supported") {
    if (!packageJson && technology.technologyKind === "unknown-directory") {
      throw runtimeError(
        "所选目录中既没有 package.json，也没有可预览的 HTML 页面。",
        "PACKAGE_JSON_NOT_FOUND",
      );
    }
    const viteNonReact = technology.technologyKind === "vite-non-react";
    throw runtimeError(
      viteNonReact
        ? "检测到 Vite 项目，但缺少专属 React Vite 插件证据，或同时存在其他框架标记；不会回退为 Vanilla 或按 React 启动。"
        : "当前选择没有命中已注册的 Next.js React、Vite React 或 Vanilla Web Adapter。",
      viteNonReact ? "UNSUPPORTED_VITE_NON_REACT" : "UNSUPPORTED_TECHNOLOGY",
      { technologyKind: technology.technologyKind },
    );
  }
  if (
    technology.adapter.runtimeKind === "framework-dev-server"
    && !packageJson?.scripts?.dev
  ) {
    throw runtimeError("package.json 中没有 dev 脚本，无法启动真实预览。", "DEV_SCRIPT_NOT_FOUND");
  }
  const packageManager = technology.adapter.runtimeKind === "framework-dev-server"
    ? await detectPackageManager(resolvedProjectDir)
    : { id: "none", command: null };
  return {
    projectDir: resolvedProjectDir,
    packagePath,
    packageJson,
    framework: technology.framework,
    adapter: technology.adapter,
    technologyKind: technology.technologyKind,
    selection,
    packageManager,
  };
}

export async function inspectLiveProject(projectDir) {
  return inspectTechnologySelection({
    projectRoot: projectDir,
    selectedPath: projectDir,
    selectionKind: "project-directory",
  });
}

export async function startTechnologySelection(selection) {
  const inspection = await inspectTechnologySelection(selection);
  if (inspection.adapter.runtimeKind === "isolated-static-server") {
    const started = await inspection.adapter.startRuntime({
      selection: inspection.selection,
      framework: inspection.framework,
    });
    return {
      child: null,
      logs: [],
      spawnError: null,
      server: started.server,
      projectDir: inspection.projectDir,
      runDir: inspection.projectDir,
      sourceWorkspace: null,
      mappingError: {
        code: "VANILLA_MAPPING_UNAVAILABLE",
        message: "Vanilla Web 当前为 preview-only；DOM → 源码映射与写回不可用。",
      },
      adapter: inspection.adapter,
      selection: started.selection,
      framework: inspection.framework,
      packageManager: inspection.packageManager,
      command: { command: "internal:vanilla-static", args: [] },
      host: started.host,
      port: started.port,
      baseUrl: started.baseUrl,
      status: "ready",
      exitPromise: Promise.resolve(),
    };
  }
  const port = await availablePort();
  const logs = [];
  let sourceWorkspace = null;
  let mappingError = null;
  try {
    sourceWorkspace = await inspection.adapter.createSourceWorkspace(
      inspection.projectDir,
      inspection.framework,
    );
  } catch (error) {
    mappingError = {
      code: error?.code || "LIVE_MAPPING_SETUP_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  // Next 16 defaults to Turbopack, which rejects the shadow workspace's
  // node_modules symlink when it points outside the detected project root.
  // Webpack keeps the validation workspace isolated without copying dependencies.
  // Next 14/15 already default to Webpack and do not accept the Next 16 flag.
  const command = buildDevCommand(inspection.packageManager, inspection.framework, port, {
    instrumented: Boolean(sourceWorkspace),
    adapter: inspection.adapter,
  });
  const child = spawn(command.command, command.args, {
    cwd: sourceWorkspace?.runDir || inspection.projectDir,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      BROWSER: "none",
      HOST: HOST,
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const runtime = {
    child,
    logs,
    spawnError: null,
    projectDir: inspection.projectDir,
    runDir: sourceWorkspace?.runDir || inspection.projectDir,
    sourceWorkspace,
    mappingError,
    adapter: inspection.adapter,
    selection: inspection.selection,
    framework: inspection.framework,
    packageManager: inspection.packageManager,
    command,
    host: HOST,
    port,
    baseUrl: `http://${HOST}:${port}/`,
    status: "starting",
    exitPromise: new Promise((resolvePromise) => child.once("exit", resolvePromise)),
  };
  child.stdout?.on("data", (chunk) => appendLog(logs, chunk));
  child.stderr?.on("data", (chunk) => appendLog(logs, chunk));
  child.once("error", (error) => {
    runtime.spawnError = error;
  });
  try {
    await waitUntilReady(runtime);
    runtime.status = "ready";
    return runtime;
  } catch (error) {
    await stopLiveProject(runtime);
    throw error;
  }
}

export async function startLiveProject(projectDir) {
  return startTechnologySelection({
    projectRoot: projectDir,
    selectedPath: projectDir,
    selectionKind: "project-directory",
  });
}

export async function stopLiveProject(runtime) {
  if (!runtime) return;
  if (runtime.adapter?.runtimeKind === "isolated-static-server") {
    await runtime.adapter.stopRuntime(runtime);
    runtime.status = "stopped";
    return;
  }
  if (runtime.child && runtime.child.exitCode == null) {
    signalRuntime(runtime, "SIGTERM");
    await Promise.race([runtime.exitPromise, delay(2_000)]);
    if (runtime.child.exitCode == null) {
      signalRuntime(runtime, "SIGKILL");
      await Promise.race([runtime.exitPromise, delay(1_000)]);
    }
  }
  await runtime.adapter?.destroySourceWorkspace(runtime.sourceWorkspace);
  runtime.sourceWorkspace = null;
  runtime.status = "stopped";
}

export async function syncLiveSourceFile(runtime, relativePath) {
  if (!runtime?.sourceWorkspace) {
    throw runtimeError(
      runtime?.mappingError?.message || "当前真实项目没有可用的 DOM → 源码映射工作区。",
      "LIVE_MAPPING_UNAVAILABLE",
    );
  }
  return runtime.adapter.syncSourceWorkspaceFile(runtime.sourceWorkspace, relativePath);
}

export async function removeLiveSourceFile(runtime, relativePath) {
  if (!runtime?.sourceWorkspace) {
    throw runtimeError(
      runtime?.mappingError?.message || "当前真实项目没有可用的 DOM → 源码映射工作区。",
      "LIVE_MAPPING_UNAVAILABLE",
    );
  }
  return runtime.adapter.removeSourceWorkspaceFile(runtime.sourceWorkspace, relativePath);
}

export function publicLiveRuntime(runtime) {
  if (!runtime) return null;
  return {
    status: runtime.status,
    ...publicTechnologyAdapter(runtime.adapter),
    selection: runtime.selection,
    framework: runtime.framework,
    packageManager: runtime.packageManager.id,
    command: [runtime.command.command, ...runtime.command.args].join(" "),
    host: runtime.host,
    port: runtime.port,
    baseUrl: runtime.baseUrl,
    mapping: runtime.sourceWorkspace
      ? runtime.adapter.publicSourceMapping(runtime.sourceWorkspace)
      : {
          status: "unavailable",
          strategy: "none",
          elementCount: 0,
          fileCount: 0,
          error: runtime.mappingError,
        },
    logs: runtime.logs.slice(-12),
  };
}
