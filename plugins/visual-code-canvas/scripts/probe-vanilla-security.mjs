import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  inspectTechnologySelection,
  startTechnologySelection,
  stopLiveProject,
} from "../browser/lib/project-runtime.mjs";

const scratchRoot = await mkdtemp(resolve(tmpdir(), "vcc-vanilla-security-"));
const siteRoot = resolve(scratchRoot, "site");
const outsideRoot = resolve(scratchRoot, "outside");
const outsideMarker = "VCC_OUTSIDE_SECRET_MUST_NEVER_LEAK";

function rawRequest(runtime, target, method = "GET") {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = connect(runtime.port, runtime.host);
    const chunks = [];
    socket.once("error", rejectPromise);
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("end", () => {
      const response = Buffer.concat(chunks).toString("latin1");
      const status = Number(response.match(/^HTTP\/1\.1 (\d{3})/)?.[1] || 0);
      const body = response.split("\r\n\r\n").slice(1).join("\r\n\r\n");
      resolvePromise({ status, body, response });
    });
    socket.once("connect", () => {
      socket.write(`${method} ${target} HTTP/1.1\r\nHost: ${runtime.host}:${runtime.port}\r\nConnection: close\r\n\r\n`);
    });
  });
}

async function expectBlocked(runtime, target, allowedStatuses = [400, 403]) {
  const response = await rawRequest(runtime, target);
  if (
    !allowedStatuses.includes(response.status)
    || response.body.includes(outsideMarker)
  ) {
    throw new Error(`Unsafe target was not blocked: ${JSON.stringify({
      target,
      status: response.status,
      body: response.body,
    })}`);
  }
}

let directoryRuntime = null;
let sourceRuntime = null;
try {
  await mkdir(resolve(siteRoot, ".git"), { recursive: true });
  await mkdir(resolve(siteRoot, "docs"), { recursive: true });
  await mkdir(outsideRoot, { recursive: true });
  await writeFile(resolve(siteRoot, "index.html"), "<h1>Safe Home</h1>\n", "utf8");
  await writeFile(resolve(siteRoot, "selected.html"), "<h1>Safe Selected</h1>\n", "utf8");
  await writeFile(resolve(siteRoot, "race.txt"), "safe race\n", "utf8");
  await writeFile(resolve(siteRoot, ".env"), "SECRET=blocked\n", "utf8");
  await writeFile(resolve(siteRoot, ".git/config"), "blocked=true\n", "utf8");
  await writeFile(resolve(siteRoot, "docs/index.html"), "<h1>Docs</h1>\n", "utf8");
  await writeFile(resolve(outsideRoot, "secret.txt"), `${outsideMarker}\n`, "utf8");
  await writeFile(resolve(outsideRoot, "secret.html"), `<h1>${outsideMarker}</h1>\n`, "utf8");
  await symlink(resolve(outsideRoot, "secret.txt"), resolve(siteRoot, "escape.txt"));

  directoryRuntime = await startTechnologySelection({
    projectRoot: siteRoot,
    selectedPath: siteRoot,
    selectionKind: "project-directory",
  });
  for (const target of [
    "/../outside/secret.txt",
    "/%2e%2e/outside/secret.txt",
    "/%252e%252e%252foutside%252fsecret.txt",
    "/..%2foutside%2fsecret.txt",
    "/%2foutside%2fsecret.txt",
    "/%5c..%5coutside%5csecret.txt",
    "/%255c..%255coutside%255csecret.txt",
    "/..\\outside\\secret.txt",
    "/%00",
    "/%2500",
    "/.env",
    "/.git/config",
    "/%2eenv",
    "/%2egit/config",
    "/escape.txt",
    "http://127.0.0.1:9/secret.txt",
    "https://example.com/secret.txt",
    "file:///etc/passwd",
    "//example.com/secret.txt",
    "/file:///etc/passwd",
  ]) {
    await expectBlocked(directoryRuntime, target);
  }
  await expectBlocked(directoryRuntime, `/bad\0path`, [400]);

  await rm(resolve(siteRoot, "race.txt"));
  await symlink(resolve(outsideRoot, "secret.txt"), resolve(siteRoot, "race.txt"));
  await expectBlocked(directoryRuntime, "/race.txt", [403, 409]);

  sourceRuntime = await startTechnologySelection({
    projectRoot: siteRoot,
    selectedPath: resolve(siteRoot, "selected.html"),
    selectionKind: "source-file",
  });
  await rm(resolve(siteRoot, "selected.html"));
  await symlink(resolve(outsideRoot, "secret.html"), resolve(siteRoot, "selected.html"));
  await expectBlocked(sourceRuntime, "/", [403, 409]);

  const escapedSelectionRoot = resolve(scratchRoot, "escaped-selection");
  await mkdir(escapedSelectionRoot);
  await symlink(resolve(outsideRoot, "secret.html"), resolve(escapedSelectionRoot, "chosen.html"));
  let escapedSelectionCode = null;
  try {
    await inspectTechnologySelection({
      projectRoot: escapedSelectionRoot,
      selectedPath: resolve(escapedSelectionRoot, "chosen.html"),
      selectionKind: "source-file",
    });
  } catch (error) {
    escapedSelectionCode = error?.code || null;
  }
  if (escapedSelectionCode !== "SELECTION_SYMLINK_ESCAPE") {
    throw new Error(`Expected SELECTION_SYMLINK_ESCAPE, received ${escapedSelectionCode || "no error"}.`);
  }

  const collisionRoot = resolve(scratchRoot, "collision");
  await mkdir(resolve(collisionRoot, "docs"), { recursive: true });
  await writeFile(resolve(collisionRoot, "index.html"), "<h1>Collision root</h1>\n", "utf8");
  await writeFile(resolve(collisionRoot, "docs/index.html"), "<h1>Docs directory</h1>\n", "utf8");
  await writeFile(resolve(collisionRoot, "docs\\index.html"), "<h1>Docs slash alias</h1>\n", "utf8");
  const collisionInspection = await inspectTechnologySelection({
    projectRoot: collisionRoot,
    selectedPath: collisionRoot,
    selectionKind: "project-directory",
  });
  let collisionCode = null;
  try {
    await collisionInspection.adapter.discoverPages(collisionInspection.selection);
  } catch (error) {
    collisionCode = error?.code || null;
  }
  if (collisionCode !== "VANILLA_ROUTE_COLLISION") {
    throw new Error(`Expected VANILLA_ROUTE_COLLISION, received ${collisionCode || "no error"}.`);
  }

  console.log(JSON.stringify({
    ok: true,
    checks: [
      "raw-traversal-blocked",
      "single-and-multiple-encoded-traversal-blocked",
      "encoded-forward-slash-blocked",
      "raw-and-encoded-backslash-blocked",
      "raw-and-encoded-nul-blocked",
      "dotfile-env-git-blocked",
      "http-https-file-proxy-blocked",
      "symlink-escape-blocked",
      "directory-file-swap-no-leak",
      "source-file-swap-no-leak",
      "selection-realpath-escape-blocked",
      "route-collision-fail-closed",
    ],
  }, null, 2));
} finally {
  if (sourceRuntime) await stopLiveProject(sourceRuntime);
  if (directoryRuntime) await stopLiveProject(directoryRuntime);
  await rm(scratchRoot, { recursive: true, force: true });
}
