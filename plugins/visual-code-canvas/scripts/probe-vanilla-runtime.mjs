import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  inspectTechnologySelection,
  publicLiveRuntime,
  startTechnologySelection,
  stopLiveProject,
} from "../browser/lib/project-runtime.mjs";
import { startVisualCodeCanvasBrowser } from "../browser/server.mjs";
import { vanillaWebAdapter } from "../browser/lib/technology-adapters.mjs";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureRoot = resolve(pluginRoot, "scripts/fixtures/vanilla-web");
const scratchRoot = await mkdtemp(resolve(tmpdir(), "vcc-vanilla-runtime-"));

async function fingerprintTree(root) {
  const records = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolutePath = resolve(directory, entry.name);
      const sourcePath = relative(root, absolutePath).split("\\").join("/");
      if (entry.isDirectory()) {
        records.push(`d:${sourcePath}`);
        await walk(absolutePath);
      } else if (entry.isFile()) {
        const bytes = await readFile(absolutePath);
        records.push(`f:${sourcePath}:${bytes.byteLength}:${createHash("sha256").update(bytes).digest("hex")}`);
      }
    }
  }
  await walk(root);
  return createHash("sha256").update(records.join("\n")).digest("hex");
}

async function expectedError(operation, expectedCode) {
  let receivedCode = null;
  try {
    await operation();
  } catch (error) {
    receivedCode = error?.code || null;
  }
  if (receivedCode !== expectedCode) {
    throw new Error(`Expected ${expectedCode}, received ${receivedCode || "no error"}.`);
  }
}

let directoryRuntime = null;
let sourceRuntime = null;
let canvasRuntime = null;
let fixtureCanvasRuntime = null;
try {
  const beforeFingerprint = await fingerprintTree(fixtureRoot);
  const canonicalFixtureRoot = await realpath(fixtureRoot);
  const inspectedDirectory = await inspectTechnologySelection({
    projectRoot: fixtureRoot,
    selectedPath: fixtureRoot,
    selectionKind: "project-directory",
  });
  if (
    inspectedDirectory.adapter !== vanillaWebAdapter
    || inspectedDirectory.selection.projectRoot !== canonicalFixtureRoot
    || inspectedDirectory.selection.selectedPath !== canonicalFixtureRoot
    || inspectedDirectory.selection.selectionKind !== "project-directory"
  ) {
    throw new Error("No-package HTML directory did not resolve to the canonical Vanilla Web adapter selection.");
  }

  const pages = await vanillaWebAdapter.discoverPages(inspectedDirectory.selection);
  if (
    JSON.stringify(pages.map((page) => page.route))
      !== JSON.stringify(["/", "/about.html", "/docs/"])
    || pages.some((page) => page.routeKind !== "static-html" || !page.navigable)
  ) {
    throw new Error(`Vanilla directory route contract regressed: ${JSON.stringify(pages)}`);
  }

  directoryRuntime = await startTechnologySelection(inspectedDirectory.selection);
  const directoryPublic = publicLiveRuntime(directoryRuntime);
  if (
    directoryRuntime.host !== "127.0.0.1"
    || directoryRuntime.port <= 0
    || directoryPublic.adapterId !== "vanilla-web"
    || directoryPublic.runtimeKind !== "isolated-static-server"
    || directoryPublic.mapping.status !== "unavailable"
    || directoryPublic.capabilities.editing !== "read-only"
    || directoryPublic.capabilities.mapping !== "unavailable"
    || directoryPublic.capabilities.deterministicSourcePatch !== false
  ) {
    throw new Error(`Vanilla public runtime contract is invalid: ${JSON.stringify(directoryPublic)}`);
  }
  const home = await fetch(directoryRuntime.baseUrl);
  if (!home.ok || !(await home.text()).includes("<h1>Vanilla Home</h1>")) {
    throw new Error("Vanilla directory runtime did not serve index.html at '/'.");
  }

  const selectedAbout = resolve(fixtureRoot, "about.html");
  const inspectedSource = await inspectTechnologySelection({
    projectRoot: fixtureRoot,
    selectedPath: selectedAbout,
    selectionKind: "source-file",
  });
  const selectedPages = await vanillaWebAdapter.discoverPages(inspectedSource.selection);
  if (
    inspectedSource.adapter !== vanillaWebAdapter
    || inspectedSource.selection.selectedPath !== await realpath(selectedAbout)
    || selectedPages.length !== 1
    || selectedPages[0].route !== "/"
    || selectedPages[0].sourcePath !== "about.html"
  ) {
    throw new Error("Explicit HTML source-file selection must be canonical and expose only that file at '/'.");
  }
  sourceRuntime = await startTechnologySelection(inspectedSource.selection);
  const selectedHome = await fetch(sourceRuntime.baseUrl);
  const selectedHomeSource = await selectedHome.text();
  if (!selectedHome.ok || !selectedHomeSource.includes("<h1>About Vanilla</h1>")) {
    throw new Error("Explicit HTML source-file runtime '/' did not map to selectedPath.");
  }
  const nestedSelectedPath = resolve(fixtureRoot, "docs/index.html");
  const nestedSelection = await inspectTechnologySelection({
    projectRoot: fixtureRoot,
    selectedPath: nestedSelectedPath,
    selectionKind: "source-file",
  });
  if (
    nestedSelection.selection.projectRoot !== await realpath(resolve(fixtureRoot, "docs"))
    || nestedSelection.selection.selectedPath !== await realpath(nestedSelectedPath)
  ) {
    throw new Error("Source-file projectRoot must normalize to dirname(selectedPath), never an arbitrary ancestor.");
  }

  const packagedRoot = resolve(scratchRoot, "packaged-html");
  await mkdir(packagedRoot, { recursive: true });
  await writeFile(
    resolve(packagedRoot, "package.json"),
    JSON.stringify({ name: "packaged-html", dependencies: { vue: "3.5.0" } }),
    "utf8",
  );
  await writeFile(resolve(packagedRoot, "chosen.html"), "<h1>Packaged explicit HTML</h1>\n", "utf8");
  const packagedExplicit = await inspectTechnologySelection({
    projectRoot: packagedRoot,
    selectedPath: resolve(packagedRoot, "chosen.html"),
    selectionKind: "source-file",
  });
  if (packagedExplicit.adapter !== vanillaWebAdapter) {
    throw new Error("Explicit .html source-file must be a strong Vanilla intent even when package.json exists.");
  }
  await expectedError(
    () => inspectTechnologySelection({
      projectRoot: packagedRoot,
      selectedPath: packagedRoot,
      selectionKind: "project-directory",
    }),
    "UNSUPPORTED_TECHNOLOGY",
  );

  const nonReactViteRoot = resolve(scratchRoot, "vite-html");
  await mkdir(nonReactViteRoot, { recursive: true });
  await writeFile(
    resolve(nonReactViteRoot, "package.json"),
    JSON.stringify({
      name: "vite-html",
      scripts: { dev: "vite" },
      devDependencies: { vite: "7.0.0" },
    }),
    "utf8",
  );
  await writeFile(resolve(nonReactViteRoot, "index.html"), "<h1>Vite HTML</h1>\n", "utf8");
  await expectedError(
    () => inspectTechnologySelection({
      projectRoot: nonReactViteRoot,
      selectedPath: nonReactViteRoot,
      selectionKind: "project-directory",
    }),
    "UNSUPPORTED_VITE_NON_REACT",
  );

  const fixturePriorityRoot = resolve(scratchRoot, "fixture-priority");
  await mkdir(resolve(fixturePriorityRoot, "fixtures/m0"), { recursive: true });
  await writeFile(
    resolve(fixturePriorityRoot, "fixtures/m0/Card.tsx"),
    'export default function Card() { return <main data-vcc-id="fixture-card" className="p-4">Fixture</main>; }\n',
    "utf8",
  );
  await writeFile(resolve(fixturePriorityRoot, "index.html"), "<h1>Must not win</h1>\n", "utf8");
  fixtureCanvasRuntime = await startVisualCodeCanvasBrowser({
    projectDir: fixturePriorityRoot,
    port: 0,
  });
  const fixtureState = await fetch(new URL("/api/state", fixtureCanvasRuntime.url)).then((response) => response.json());
  if (
    fixtureCanvasRuntime.projectMode !== "fixture"
    || fixtureState.project.mode !== "fixture"
    || fixtureState.adapterId !== null
  ) {
    throw new Error("Controlled Fixture must take precedence over no-package HTML directory detection.");
  }

  canvasRuntime = await startVisualCodeCanvasBrowser({ projectDir: fixtureRoot, port: 0 });
  const canvasState = await fetch(new URL("/api/state", canvasRuntime.url)).then((response) => response.json());
  if (
    canvasRuntime.projectMode !== "live"
    || canvasState.phase !== "M3-A6.1-vanilla-web-runtime-complete"
    || canvasState.adapterId !== "vanilla-web"
    || canvasState.project.runtime.baseUrl === canvasRuntime.url
    || canvasState.project.mapping.status !== "unavailable"
    || canvasState.project.selectedPath !== canonicalFixtureRoot
    || canvasState.project.selectionKind !== "project-directory"
    || canvasState.model.elements.length !== 0
    || JSON.stringify(canvasState.pages.map((page) => page.route))
      !== JSON.stringify(["/", "/about.html", "/docs/"])
  ) {
    throw new Error(`Canvas did not expose Vanilla as an isolated read-only live runtime: ${JSON.stringify(canvasState.project)}`);
  }
  const selectedFileState = await fetch(new URL("/api/project", canvasRuntime.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectDir: selectedAbout }),
  }).then((response) => response.json());
  if (
    selectedFileState.project.path !== await realpath(selectedAbout)
    || selectedFileState.project.name !== "about.html"
    || selectedFileState.project.selectedPath !== await realpath(selectedAbout)
    || selectedFileState.project.selectionKind !== "source-file"
    || selectedFileState.pages.length !== 1
    || selectedFileState.pages[0].route !== "/"
  ) {
    throw new Error(`Browser API did not preserve explicit HTML file identity: ${JSON.stringify(selectedFileState.project)}`);
  }

  const serverSource = await readFile(resolve(pluginRoot, "browser/server.mjs"), "utf8");
  if (
    !serverSource.includes('url.pathname === "/api/project/pick-html"')
    || !serverSource.includes('of type {"public.html"}')
    || !serverSource.includes('"PICKER_INVALID_HTML"')
    || !serverSource.includes('"PICKER_CANCELLED"')
    || !serverSource.includes('"PICKER_UNAVAILABLE"')
  ) {
    throw new Error("HTML picker endpoint must remain macOS HTML-only and fail closed on cancel or error.");
  }

  let planError = null;
  try {
    vanillaWebAdapter.createSourcePatchPlan({
      kind: "single-source",
      projectRoot: fixtureRoot,
      selectedPath: "index.html",
      selectionKind: "source-file",
      sourcePaths: ["index.html"],
      updates: [{ property: "padding", value: 20 }],
    });
  } catch (error) {
    planError = error?.code || null;
  }
  if (planError !== "ADAPTER_READ_ONLY") {
    throw new Error(`Vanilla createSourcePatchPlan must reject with ADAPTER_READ_ONLY, received ${planError}.`);
  }

  const aliasRoot = resolve(scratchRoot, "fixture-alias");
  await symlink(fixtureRoot, aliasRoot, "dir");
  const aliasedSelection = await inspectTechnologySelection({
    projectRoot: aliasRoot,
    selectedPath: aliasRoot,
    selectionKind: "project-directory",
  });
  if (aliasedSelection.selection.projectRoot !== canonicalFixtureRoot) {
    throw new Error("Technology selection did not normalize a directory symlink to its canonical realpath.");
  }

  await stopLiveProject(sourceRuntime);
  sourceRuntime = null;
  await stopLiveProject(directoryRuntime);
  directoryRuntime = null;
  await canvasRuntime.close();
  canvasRuntime = null;
  await fixtureCanvasRuntime.close();
  fixtureCanvasRuntime = null;
  const afterFingerprint = await fingerprintTree(fixtureRoot);
  if (afterFingerprint !== beforeFingerprint) {
    throw new Error("Vanilla preview mutated fixture source files.");
  }

  console.log(JSON.stringify({
    ok: true,
    adapterId: "vanilla-web",
    routes: pages.map((page) => page.route),
    fingerprint: beforeFingerprint,
    checks: [
      "canonical-realpath-selection",
      "directory-html-detection-without-package",
      "explicit-html-source-file-strong-intent",
      "explicit-source-root-maps-selected-path",
      "single-source-navigator-page",
      "browser-api-source-file-identity",
      "html-picker-fail-closed-contract",
      "package-directory-no-vanilla-fallback",
      "non-react-vite-directory-no-vanilla-fallback",
      "controlled-fixture-precedence",
      "independent-loopback-origin",
      "mapping-unavailable-read-only",
      "source-patch-plan-rejected",
      "multi-page-route-contract",
      "source-tree-fingerprint-unchanged",
    ],
  }, null, 2));
} finally {
  if (sourceRuntime) await stopLiveProject(sourceRuntime);
  if (directoryRuntime) await stopLiveProject(directoryRuntime);
  if (canvasRuntime) await canvasRuntime.close();
  if (fixtureCanvasRuntime) await fixtureCanvasRuntime.close();
  await rm(scratchRoot, { recursive: true, force: true });
}
