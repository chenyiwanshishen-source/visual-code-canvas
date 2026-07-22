import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  createInstrumentedWorkspace,
  destroyInstrumentedWorkspace,
  publicLiveMapping,
  removeInstrumentedFile,
  syncInstrumentedFile,
} from "./live-instrumentation.mjs";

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

function allDependencies(packageJson) {
  return {
    ...(packageJson.dependencies || {}),
    ...(packageJson.devDependencies || {}),
  };
}

function detectFramework(packageJson) {
  const dependencies = allDependencies(packageJson);
  if (dependencies.next) {
    return { id: "next", label: "Next.js", version: String(dependencies.next) };
  }
  if (dependencies.vite) {
    return { id: "vite", label: "Vite", version: String(dependencies.vite) };
  }
  throw runtimeError(
    "当前只支持 Next.js 或 Vite 项目。没有在 package.json 中发现 next 或 vite。",
    "UNSUPPORTED_FRAMEWORK",
  );
}

function frameworkMajorVersion(framework) {
  const match = String(framework?.version || "").match(/\d+/);
  return match ? Number(match[0]) : null;
}

function needsExplicitNextWebpack(framework, instrumented) {
  if (!instrumented || framework.id !== "next") return false;
  const major = frameworkMajorVersion(framework);
  return major != null && major >= 16;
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

export function buildDevCommand(packageManager, framework, port, { instrumented = false } = {}) {
  const scriptArgs = framework.id === "next"
    ? [
        "--hostname",
        HOST,
        "--port",
        String(port),
        ...(needsExplicitNextWebpack(framework, instrumented) ? ["--webpack"] : []),
      ]
    : ["--host", HOST, "--port", String(port), "--strictPort"];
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

export async function inspectLiveProject(projectDir) {
  const resolvedProjectDir = resolve(projectDir);
  const packagePath = resolve(resolvedProjectDir, "package.json");
  let packageJson;
  try {
    packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw runtimeError("package.json 不是有效的 JSON。", "INVALID_PACKAGE_JSON");
    }
    throw runtimeError("所选目录中没有可读取的 package.json。", "PACKAGE_JSON_NOT_FOUND");
  }
  if (!packageJson.scripts?.dev) {
    throw runtimeError("package.json 中没有 dev 脚本，无法启动真实预览。", "DEV_SCRIPT_NOT_FOUND");
  }
  const framework = detectFramework(packageJson);
  const packageManager = await detectPackageManager(resolvedProjectDir);
  return {
    projectDir: resolvedProjectDir,
    packagePath,
    packageJson,
    framework,
    packageManager,
  };
}

export async function startLiveProject(projectDir) {
  const inspection = await inspectLiveProject(projectDir);
  const port = await availablePort();
  const logs = [];
  let sourceWorkspace = null;
  let mappingError = null;
  try {
    sourceWorkspace = await createInstrumentedWorkspace(inspection.projectDir, inspection.framework);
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

export async function stopLiveProject(runtime) {
  if (!runtime) return;
  if (runtime.child && runtime.child.exitCode == null) {
    signalRuntime(runtime, "SIGTERM");
    await Promise.race([runtime.exitPromise, delay(2_000)]);
    if (runtime.child.exitCode == null) {
      signalRuntime(runtime, "SIGKILL");
      await Promise.race([runtime.exitPromise, delay(1_000)]);
    }
  }
  await destroyInstrumentedWorkspace(runtime.sourceWorkspace);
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
  return syncInstrumentedFile(runtime.sourceWorkspace, relativePath);
}

export async function removeLiveSourceFile(runtime, relativePath) {
  if (!runtime?.sourceWorkspace) {
    throw runtimeError(
      runtime?.mappingError?.message || "当前真实项目没有可用的 DOM → 源码映射工作区。",
      "LIVE_MAPPING_UNAVAILABLE",
    );
  }
  return removeInstrumentedFile(runtime.sourceWorkspace, relativePath);
}

export function publicLiveRuntime(runtime) {
  if (!runtime) return null;
  return {
    status: runtime.status,
    framework: runtime.framework,
    packageManager: runtime.packageManager.id,
    command: [runtime.command.command, ...runtime.command.args].join(" "),
    host: runtime.host,
    port: runtime.port,
    baseUrl: runtime.baseUrl,
    mapping: runtime.sourceWorkspace
      ? publicLiveMapping(runtime.sourceWorkspace)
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
