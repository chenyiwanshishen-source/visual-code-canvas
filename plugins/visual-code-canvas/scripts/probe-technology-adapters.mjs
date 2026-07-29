import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SOURCE_PATCH_PLAN_CONTRACT,
  TECHNOLOGY_ADAPTER_CONTRACT,
  SourcePatchPlan,
  TechnologyAdapter,
  TechnologyAdapterRegistry,
  nextReactAdapter,
  publicTechnologyAdapter,
  technologyAdapterRegistry,
  vanillaWebAdapter,
  viteReactAdapter,
} from "../browser/lib/technology-adapters.mjs";
import {
  buildDevCommand,
  inspectLiveProject,
} from "../browser/lib/project-runtime.mjs";
import { parseLiveSourceModel } from "../browser/lib/source-model.mjs";

const root = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-adapters-"));
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function packageJson({
  dependencies = {},
  devDependencies = {},
} = {}) {
  return {
    name: "technology-adapter-probe",
    private: true,
    scripts: { dev: "node dev-server.mjs" },
    dependencies,
    devDependencies,
  };
}

async function writeProject(name, value, { html = false } = {}) {
  const projectDir = resolve(root, name);
  await mkdir(projectDir, { recursive: true });
  if (value) {
    await writeFile(resolve(projectDir, "package.json"), JSON.stringify(value, null, 2), "utf8");
  }
  if (html) {
    await writeFile(resolve(projectDir, "index.html"), "<!doctype html><main>HTML only</main>\n", "utf8");
  }
  return projectDir;
}

function expectClassification(value, expectedKind, expectedAdapterId = null, selection = {}) {
  const classification = technologyAdapterRegistry.classify({
    packageJson: value,
    ...selection,
  });
  if (
    classification.technologyKind !== expectedKind
    || (classification.adapter?.id || null) !== expectedAdapterId
  ) {
    throw new Error(`Unexpected technology classification: ${JSON.stringify({
      actualKind: classification.technologyKind,
      actualAdapterId: classification.adapter?.id || null,
      expectedKind,
      expectedAdapterId,
    })}`);
  }
  return classification;
}

try {
  if (
    TECHNOLOGY_ADAPTER_CONTRACT !== "TechnologyAdapter/v1"
    || SOURCE_PATCH_PLAN_CONTRACT !== "SourcePatchPlan/v1"
    || JSON.stringify(technologyAdapterRegistry.list().map((adapter) => adapter.id))
      !== JSON.stringify(["next-react", "vite-react", "vanilla-web"])
  ) {
    throw new Error("The default TechnologyAdapterRegistry contract is incomplete or unstable.");
  }

  const nextPackage = packageJson({
    dependencies: {
      next: "16.2.9",
      react: "19.2.0",
      "react-dom": "19.2.0",
    },
    devDependencies: { vite: "7.0.0" },
  });
  const viteReactPackage = packageJson({
    dependencies: {
      react: "19.2.0",
      "react-dom": "19.2.0",
    },
    devDependencies: {
      vite: "7.0.0",
      "@vitejs/plugin-react": "5.0.0",
    },
  });
  const nonReactVitePackage = packageJson({
    devDependencies: { vite: "7.0.0" },
  });
  const unknownPackage = packageJson({
    dependencies: { vue: "3.5.0" },
  });
  const vueWithReactPackage = packageJson({
    dependencies: {
      vue: "3.5.0",
      react: "19.2.0",
      "react-dom": "19.2.0",
    },
    devDependencies: { vite: "7.0.0" },
  });
  const reactViteWithoutPlugin = packageJson({
    dependencies: {
      react: "19.2.0",
      "react-dom": "19.2.0",
    },
    devDependencies: { vite: "7.0.0" },
  });
  const competingVitePackages = [
    packageJson({
      dependencies: {
        preact: "10.27.0",
        react: "19.2.0",
        "react-dom": "19.2.0",
      },
      devDependencies: {
        vite: "7.0.0",
        "@preact/preset-vite": "2.10.0",
      },
    }),
    packageJson({
      dependencies: {
        lit: "3.3.0",
        react: "19.2.0",
        "react-dom": "19.2.0",
      },
      devDependencies: { vite: "7.0.0" },
    }),
    packageJson({
      dependencies: {
        "@angular/core": "20.0.0",
        react: "19.2.0",
        "react-dom": "19.2.0",
      },
      devDependencies: { vite: "7.0.0" },
    }),
    packageJson({
      dependencies: {
        "@builder.io/qwik": "1.16.0",
        react: "19.2.0",
        "react-dom": "19.2.0",
      },
      devDependencies: { vite: "7.0.0" },
    }),
    packageJson({
      dependencies: {
        astro: "5.12.0",
        react: "19.2.0",
        "react-dom": "19.2.0",
      },
      devDependencies: { vite: "7.0.0" },
    }),
  ];

  const nextClassification = expectClassification(nextPackage, "next-react", "next-react");
  const viteClassification = expectClassification(viteReactPackage, "vite-react", "vite-react");
  expectClassification(nonReactVitePackage, "vite-non-react");
  expectClassification(unknownPackage, "unknown-technology");
  expectClassification(vueWithReactPackage, "vite-non-react");
  expectClassification(reactViteWithoutPlugin, "vite-non-react");
  for (const competingPackage of competingVitePackages) {
    expectClassification(competingPackage, "vite-non-react");
  }
  const unknownDirectory = technologyAdapterRegistry.classify();
  if (unknownDirectory.technologyKind !== "unknown-directory" || unknownDirectory.adapter !== null) {
    throw new Error("A directory without package evidence must remain unknown and must not fall back to React.");
  }

  const nextProject = await writeProject("next", nextPackage);
  const viteReactProject = await writeProject("vite-react", viteReactPackage);
  const nonReactViteProject = await writeProject("vite-html", nonReactVitePackage, { html: true });
  const unknownProject = await writeProject("unknown", unknownPackage);
  const htmlOnlyProject = await writeProject("html-only", null, { html: true });
  const htmlOnlyPath = resolve(htmlOnlyProject, "index.html");
  const vanillaSourceFile = technologyAdapterRegistry.classify({
    projectRoot: htmlOnlyProject,
    selectedPath: htmlOnlyPath,
    selectionKind: "source-file",
  });
  if (
    vanillaSourceFile.technologyKind !== "vanilla-web"
    || vanillaSourceFile.adapter !== vanillaWebAdapter
    || vanillaSourceFile.selection.projectRoot !== htmlOnlyProject
    || vanillaSourceFile.selection.selectedPath !== htmlOnlyPath
    || vanillaSourceFile.selection.selectionKind !== "source-file"
  ) {
    throw new Error("An explicit source file must remain a strong selection signal without silently registering a fallback adapter.");
  }
  const packagedHtmlSelection = expectClassification(
    nonReactVitePackage,
    "vanilla-web",
    "vanilla-web",
    {
      projectRoot: nonReactViteProject,
      selectedPath: resolve(nonReactViteProject, "index.html"),
      selectionKind: "source-file",
    },
  );
  if (packagedHtmlSelection.selection.selectionKind !== "source-file") {
    throw new Error("A package.json must not erase an explicit source-file selection signal.");
  }

  const inspectedNext = await inspectLiveProject(nextProject);
  const inspectedVite = await inspectLiveProject(viteReactProject);
  const inspectedVanilla = await inspectLiveProject(htmlOnlyProject);
  const canonicalNextProject = await realpath(nextProject);
  if (
    inspectedNext.adapter !== nextReactAdapter
    || inspectedNext.framework.id !== "next"
    || inspectedNext.framework.adapterId !== "next-react"
    || inspectedVite.adapter !== viteReactAdapter
    || inspectedVite.framework.id !== "vite"
    || inspectedVite.framework.adapterId !== "vite-react"
    || inspectedNext.selection.projectRoot !== canonicalNextProject
    || inspectedNext.selection.selectedPath !== canonicalNextProject
    || inspectedNext.selection.selectionKind !== "project-directory"
    || inspectedVanilla.adapter !== vanillaWebAdapter
  ) {
    throw new Error("Live project inspection did not preserve registered adapter identity.");
  }

  for (const [projectDir, expectedCode] of [
    [nonReactViteProject, "UNSUPPORTED_VITE_NON_REACT"],
    [unknownProject, "UNSUPPORTED_TECHNOLOGY"],
  ]) {
    let code = null;
    try {
      await inspectLiveProject(projectDir);
    } catch (error) {
      code = error?.code || null;
    }
    if (code !== expectedCode) {
      throw new Error(`Expected ${expectedCode} for ${projectDir}, received ${code || "no error"}.`);
    }
  }

  const next16Command = buildDevCommand(
    { id: "npm", command: "npm" },
    nextClassification.framework,
    3000,
    { instrumented: true, adapter: nextClassification.adapter },
  );
  const next14Command = buildDevCommand(
    { id: "yarn", command: "yarn" },
    { ...nextClassification.framework, version: "14.2.3" },
    3001,
    { instrumented: true, adapter: nextClassification.adapter },
  );
  const viteCommand = buildDevCommand(
    { id: "pnpm", command: "pnpm" },
    viteClassification.framework,
    3002,
    { instrumented: true, adapter: viteClassification.adapter },
  );
  if (
    !next16Command.args.includes("--webpack")
    || next14Command.args.includes("--webpack")
    || JSON.stringify(viteCommand.args.slice(-6))
      !== JSON.stringify(["dev", "--host", "127.0.0.1", "--port", "3002", "--strictPort"])
  ) {
    throw new Error("Registered adapter startup arguments changed existing Next.js or Vite React behavior.");
  }
  let hardcodedFallbackCode = null;
  try {
    buildDevCommand(
      { id: "npm", command: "npm" },
      { id: "next", label: "Next.js", version: "16.2.9" },
      3003,
      { instrumented: true },
    );
  } catch (error) {
    hardcodedFallbackCode = error?.code || null;
  }
  if (hardcodedFallbackCode !== "TECHNOLOGY_ADAPTER_NOT_FOUND") {
    throw new Error("buildDevCommand must require an explicit registered adapter identity.");
  }

  const appRoot = resolve(nextProject, "app");
  await mkdir(resolve(appRoot, "about"), { recursive: true });
  await writeFile(resolve(appRoot, "page.tsx"), "export default function Page() { return null; }\n", "utf8");
  await writeFile(resolve(appRoot, "about/page.tsx"), "export default function Page() { return null; }\n", "utf8");
  const nextPages = await nextReactAdapter.discoverPages({
    projectRoot: nextProject,
    selectedPath: nextProject,
    selectionKind: "project-directory",
  });
  const vitePages = await viteReactAdapter.discoverPages({
    projectRoot: viteReactProject,
    selectedPath: viteReactProject,
    selectionKind: "project-directory",
  });
  if (
    JSON.stringify(nextPages.map((page) => page.route)) !== JSON.stringify(["/", "/about"])
    || vitePages.length !== 0
    || !nextReactAdapter.pageFileAffectsDiscovery("app/about/page.tsx")
    || viteReactAdapter.pageFileAffectsDiscovery("src/App.tsx")
  ) {
    throw new Error("Registered adapter page discovery changed existing Next.js or Vite React behavior.");
  }

  const source = `export function Card() {
  return <main className="p-4">Adapter probe</main>;
}
`;
  const relativePath = "src/Card.tsx";
  const model = parseLiveSourceModel(source, { relativePath });
  const element = model.elements[0];
  const update = {
    elementId: element.id,
    property: "padding",
    value: 20,
    breakpoint: "base",
    codeScope: "instance",
    evidence: {
      locator: { stable: true },
    },
  };
  const plan = nextReactAdapter.createSourcePatchPlan({
    kind: "single-source",
    projectRoot: nextProject,
    selectedPath: relativePath,
    selectionKind: "source-file",
    sourcePaths: [relativePath],
    updates: [update],
  });
  const nextPatched = nextReactAdapter.patchSource(source, {
    ...plan.updates[0],
    relativePath,
  });
  const vitePatched = viteReactAdapter.patchSource(source, {
    ...viteReactAdapter.createSourcePatchPlan({
      kind: "single-source",
      sourcePaths: [relativePath],
      updates: [update],
    }).updates[0],
    relativePath,
  });
  const instrumented = nextReactAdapter.instrumentSource(source, { relativePath });
  if (
    !(plan instanceof SourcePatchPlan)
    || plan.contract !== SOURCE_PATCH_PLAN_CONTRACT
    || plan.adapterId !== "next-react"
    || plan.transactionOwner !== "visual-code-canvas-server"
    || plan.projectRoot !== nextProject
    || plan.selectedPath !== relativePath
    || plan.selectionKind !== "source-file"
    || !Object.isFrozen(plan)
    || !Object.isFrozen(plan.updates)
    || !Object.isFrozen(plan.updates[0])
    || !Object.isFrozen(plan.updates[0].evidence)
    || !Object.isFrozen(plan.updates[0].evidence.locator)
    || Object.isFrozen(update)
    || Object.isFrozen(update.evidence)
    || Object.isFrozen(update.evidence.locator)
    || !nextPatched.source.includes('className="p-5"')
    || vitePatched.source !== nextPatched.source
    || !instrumented.source.includes("data-vcc-source-id=")
  ) {
    throw new Error("SourcePatchPlan or registered React instrumentation/patch behavior regressed.");
  }

  for (const invalidPlan of [
    { kind: "single-source", sourcePaths: [], updates: [update] },
    { kind: "single-source", sourcePaths: [relativePath], updates: [] },
    { kind: "html-fallback", sourcePaths: [relativePath], updates: [update] },
    { kind: "single-source", sourcePaths: ["../secret.tsx"], updates: [update] },
    { kind: "single-source", selectedPath: "../secret.tsx", sourcePaths: [relativePath], updates: [update] },
    { kind: "single-source", sourcePaths: [relativePath], updates: [{ ...update, execute: () => {} }] },
  ]) {
    let rejected = false;
    try {
      nextReactAdapter.createSourcePatchPlan(invalidPlan);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error(`Invalid SourcePatchPlan was accepted: ${JSON.stringify(invalidPlan)}`);
  }

  const isolatedRegistry = new TechnologyAdapterRegistry();
  isolatedRegistry.register(nextReactAdapter);
  let duplicateRejected = false;
  try {
    isolatedRegistry.register(nextReactAdapter);
  } catch {
    duplicateRejected = true;
  }
  let implicitReactFallbackRejected = false;
  try {
    new TechnologyAdapter({
      id: "future-source-file",
      version: "0.0.0",
      label: "Future source file",
      runtimeKind: "isolated-static-server",
      matches: () => false,
      framework: () => null,
      devServerArgs: () => [],
      discoverPages: async () => [],
    });
  } catch {
    implicitReactFallbackRejected = true;
  }
  const ambiguousRegistry = new TechnologyAdapterRegistry();
  ambiguousRegistry.register(nextReactAdapter);
  ambiguousRegistry.register(new TechnologyAdapter({
    ...nextReactAdapter,
    id: "lower-priority-next",
    priority: -100,
  }));
  const ambiguousClassification = ambiguousRegistry.classify({
    packageJson: nextPackage,
    projectRoot: nextProject,
    selectedPath: nextProject,
    selectionKind: "project-directory",
  });
  const nextPublic = publicTechnologyAdapter(nextReactAdapter);
  if (
    !duplicateRejected
    || !implicitReactFallbackRejected
    || ambiguousClassification.status !== "ambiguous"
    || nextPublic.adapterId !== "next-react"
    || nextPublic.adapterVersion !== "1.0.0"
    || nextPublic.runtimeKind !== "framework-dev-server"
    || nextPublic.capabilities.sourcePatchPlan !== SOURCE_PATCH_PLAN_CONTRACT
    || nextPublic.capabilities.pageDiscovery !== "next-app-router"
    || JSON.stringify(nextPublic.capabilities.selectionKinds)
      !== JSON.stringify(["project-directory"])
  ) {
    throw new Error("TechnologyAdapter registration or public metadata contract regressed.");
  }

  const adapterSource = await readFile(
    resolve(pluginRoot, "browser/lib/technology-adapters.mjs"),
    "utf8",
  );
  const serverSource = await readFile(resolve(pluginRoot, "browser/server.mjs"), "utf8");
  if (
    /node:fs|writeAtomically|undoStack|redoStack|expectedHash|expectedMappingRevision|expectedLocatorFingerprint/.test(adapterSource)
    || !serverSource.includes("const hashesAreCurrent = mappedUpdates.every")
    || !serverSource.includes("expectedMappingRevision !== workspace.mappingRevision")
    || !serverSource.includes("expectedLocatorFingerprint !== mappedElement.locatorFingerprint")
    || !serverSource.includes("async function writeTransactionSnapshot(context, files, targetSourceKey, rollbackSourceKey)")
    || !serverSource.includes("await writeTransactionSnapshot(context, [{")
    || !serverSource.includes("expectedHash: hashSource(file[rollbackSourceKey])")
    || !serverSource.includes("function enqueueMutation(context, operation)")
    || !serverSource.includes("context.undoStack.push(transaction)")
    || !serverSource.includes("context.redoStack.push(transaction)")
    || !serverSource.includes("adapter.createSourcePatchPlan")
    || !serverSource.includes("adapter.patchSource")
  ) {
    throw new Error("Hash, Mapping, Locator, atomic write, Diff, Undo, and Redo ownership must remain in the common server.");
  }

  console.log(JSON.stringify({
    ok: true,
    contracts: [
      TECHNOLOGY_ADAPTER_CONTRACT,
      SOURCE_PATCH_PLAN_CONTRACT,
    ],
    adapters: technologyAdapterRegistry.list().map((adapter) => publicTechnologyAdapter(adapter)),
    classifications: [
      "next-react",
      "vite-react",
      "vite-non-react",
      "unknown-technology",
      "unknown-directory",
      "vanilla-web",
    ],
    checks: [
      "registered-next-vite-react-detection",
      "non-react-vite-rejected",
      "vite-react-requires-positive-plugin-evidence",
      "vue-preact-lit-angular-qwik-astro-vite-rejected",
      "html-directory-vanilla-detection",
      "explicit-source-file-vanilla-strong-intent",
      "no-implicit-react-adapter-operations",
      "all-multiple-matches-ambiguous",
      "no-hardcoded-build-adapter-fallback",
      "adapter-startup-characterization",
      "adapter-page-discovery-characterization",
      "adapter-instrumentation-characterization",
      "source-patch-plan-characterization",
      "source-patch-plan-deep-freeze-and-validation",
      "server-owned-transaction-boundary",
    ],
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
