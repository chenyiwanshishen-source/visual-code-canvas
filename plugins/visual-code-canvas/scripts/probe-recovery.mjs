import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  FIXTURE_RELATIVE_PATH,
  startVisualCodeCanvasBrowser,
} from "../browser/server.mjs";

const projectDir = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-recovery-"));
const fixturePath = resolve(projectDir, FIXTURE_RELATIVE_PATH);
const originalSource = `export function Card() {
  return <article data-vcc-id="card" className="p-4 rounded-lg bg-white">Recovery</article>;
}
`;
let runtime = null;

async function requestJson(baseUrl, path, options) {
  const response = await fetch(new URL(path, baseUrl), {
    ...options,
    headers: { "Content-Type": "application/json" },
  });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `Request failed: ${response.status}`);
  }
  return payload;
}

async function writeRadius(baseUrl, state, value) {
  const element = state.model?.elements?.find((candidate) => candidate.id === "card");
  const target = element?.selectionTargets?.element;
  if (!target) throw new Error("Recovery probe is missing ElementTarget evidence.");
  return requestJson(baseUrl, "/api/style", {
    method: "POST",
    body: JSON.stringify({
      expectedHash: state.sourceHash,
      elementId: "card",
      property: "borderRadius",
      value,
      breakpoint: "base",
      codeScope: "instance",
      selectionTarget: {
        version: 1,
        targetId: target.targetId,
        targetKind: target.kind,
        elementFamily: target.family,
        ownerElementId: target.ownerElementId,
        presentationOwnerElementId: target.presentationOwnerElementId,
        sourceRange: target.sourceRange,
      },
    }),
  });
}

try {
  await mkdir(dirname(fixturePath), { recursive: true });
  await writeFile(fixturePath, originalSource, "utf8");

  runtime = await startVisualCodeCanvasBrowser({ projectDir, port: 0 });
  const originalPort = runtime.port;
  const firstState = await requestJson(runtime.url, "/api/state");
  const firstWrite = await writeRadius(runtime.url, firstState, 13);
  if (!firstWrite.source.includes("rounded-[13px]")) {
    throw new Error("Numeric radius did not commit before the source-service restart.");
  }
  await requestJson(runtime.url, "/api/undo", { method: "POST", body: "{}" });
  if (await readFile(fixturePath, "utf8") !== originalSource) {
    throw new Error("Undo did not restore the exact source before restart.");
  }

  await runtime.close();
  runtime = null;
  let offlineDetected = false;
  try {
    await fetch(`http://127.0.0.1:${originalPort}/api/health`, {
      signal: AbortSignal.timeout(500),
    });
  } catch {
    offlineDetected = true;
  }
  if (!offlineDetected) throw new Error("Closed source service still accepted health requests.");

  runtime = await startVisualCodeCanvasBrowser({ projectDir, port: originalPort });
  const recoveredState = await requestJson(runtime.url, "/api/state");
  if (
    recoveredState.project.path !== projectDir
    || recoveredState.source !== originalSource
    || recoveredState.sourceHash !== firstState.sourceHash
  ) {
    throw new Error("Restart did not recover the same project and exact original source.");
  }

  const recoveredWrite = await writeRadius(runtime.url, recoveredState, 14);
  if (!recoveredWrite.source.includes("rounded-[14px]")) {
    throw new Error("Numeric radius did not commit after source-service recovery.");
  }
  await requestJson(runtime.url, "/api/undo", { method: "POST", body: "{}" });
  if (await readFile(fixturePath, "utf8") !== originalSource) {
    throw new Error("Post-recovery Undo did not restore the exact source.");
  }

  const health = await requestJson(runtime.url, "/api/health");
  if (health.phase !== "M3-A6.1-vanilla-web-runtime-complete") {
    throw new Error(`Recovery health phase is stale: ${health.phase}`);
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    phase: health.phase,
    checks: [
      "source-service-offline-detected",
      "same-port-source-service-restart",
      "same-project-source-recovery",
      "numeric-write-after-recovery",
      "exact-undo-after-recovery",
    ],
  }, null, 2)}\n`);
} finally {
  if (runtime) await runtime.close();
  await rm(projectDir, { recursive: true, force: true });
}
