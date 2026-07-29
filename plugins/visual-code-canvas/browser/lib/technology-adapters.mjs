import {
  createInstrumentedWorkspace,
  destroyInstrumentedWorkspace,
  publicLiveMapping,
  removeInstrumentedFile,
  syncInstrumentedFile,
} from "./live-instrumentation.mjs";
import { discoverNextAppPages } from "./route-discovery.mjs";
import {
  instrumentLiveSource,
  updateComponentCallsiteStyleSources,
  updateLiveStyleSource,
} from "./source-model.mjs";
import {
  discoverVanillaHtmlPages,
  startVanillaRuntime,
  stopVanillaRuntime,
} from "./vanilla-runtime.mjs";

export const TECHNOLOGY_ADAPTER_CONTRACT = "TechnologyAdapter/v1";
export const SOURCE_PATCH_PLAN_CONTRACT = "SourcePatchPlan/v1";

const SOURCE_PATCH_PLAN_KINDS = new Set([
  "single-source",
  "component-callsite",
]);
const TECHNOLOGY_SELECTION_KINDS = new Set([
  "project-directory",
  "source-file",
]);
const NEXT_PAGE_FILE_PATTERN = /^(?:src\/)?app(?:\/.*)?\/page\.(?:js|jsx|ts|tsx)$/;

function normalizedDependencies(packageJson) {
  return {
    ...(packageJson?.dependencies || {}),
    ...(packageJson?.devDependencies || {}),
  };
}

function frozenRecord(value) {
  return Object.freeze({ ...(value || {}) });
}

function normalizeSourcePaths(sourcePaths) {
  if (!Array.isArray(sourcePaths)) return [];
  const normalized = sourcePaths.map((value) => String(value || "").trim()).filter(Boolean);
  for (const sourcePath of normalized) {
    const segments = sourcePath.split("/");
    if (
      sourcePath.startsWith("/")
      || sourcePath.includes("\\")
      || sourcePath.includes("\0")
      || /^[a-z]:/i.test(sourcePath)
      || segments.includes("..")
    ) {
      throw new TypeError(`SourcePatchPlan source path must stay project-relative: ${sourcePath}`);
    }
  }
  return [...new Set(normalized)];
}

function cloneAndFreezePlanValue(value, seen = new Set()) {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new TypeError("SourcePatchPlan updates must contain data values only.");
  }
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) {
    throw new TypeError("SourcePatchPlan updates must not contain cycles.");
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("SourcePatchPlan updates must contain plain objects and arrays only.");
  }
  seen.add(value);
  const clone = Array.isArray(value)
    ? value.map((nestedValue) => cloneAndFreezePlanValue(nestedValue, seen))
    : Object.fromEntries(
        Object.entries(value).map(([key, nestedValue]) => (
          [key, cloneAndFreezePlanValue(nestedValue, seen)]
        )),
      );
  seen.delete(value);
  return Object.freeze(clone);
}

function normalizePlanUpdates(updates) {
  if (!Array.isArray(updates)) return [];
  return updates.map((update) => {
    if (!update || Object.getPrototypeOf(update) !== Object.prototype) {
      throw new TypeError("SourcePatchPlan updates must contain plain objects.");
    }
    return cloneAndFreezePlanValue(update);
  });
}

function technologySelection({
  projectRoot = null,
  selectedPath = projectRoot,
  selectionKind = "project-directory",
} = {}) {
  if (!TECHNOLOGY_SELECTION_KINDS.has(selectionKind)) {
    throw new TypeError(`Unsupported technology selection kind: ${selectionKind || "missing"}.`);
  }
  return Object.freeze({
    projectRoot: projectRoot ? String(projectRoot) : null,
    selectedPath: selectedPath ? String(selectedPath) : null,
    selectionKind,
  });
}

function frameworkMajorVersion(framework) {
  const match = String(framework?.version || "").match(/\d+/);
  return match ? Number(match[0]) : null;
}

function technologySnapshot(packageJson, selection, evidence) {
  const dependencies = normalizedDependencies(packageJson);
  return {
    packageJson,
    dependencies,
    selection,
    projectRoot: selection.projectRoot,
    selectedPath: selection.selectedPath,
    selectionKind: selection.selectionKind,
    evidence: frozenRecord(evidence),
    hasNext: Boolean(dependencies.next),
    hasVite: Boolean(dependencies.vite),
    hasReact: Boolean(dependencies.react),
    hasReactDom: Boolean(dependencies["react-dom"]),
    hasVue: Boolean(dependencies.vue || dependencies["@vitejs/plugin-vue"]),
    hasPreact: Boolean(
      dependencies.preact
      || dependencies["@preact/preset-vite"],
    ),
    hasSvelte: Boolean(
      dependencies.svelte
      || dependencies["@sveltejs/vite-plugin-svelte"],
    ),
    hasSolid: Boolean(
      dependencies["solid-js"]
      || dependencies["vite-plugin-solid"],
    ),
    hasLit: Boolean(dependencies.lit || dependencies["lit-element"]),
    hasAngular: Boolean(
      dependencies["@angular/core"]
      || dependencies["@analogjs/vite-plugin-angular"],
    ),
    hasQwik: Boolean(
      dependencies["@builder.io/qwik"]
      || dependencies["@builder.io/qwik-city"],
    ),
    hasAstro: Boolean(dependencies.astro),
    hasViteReactPlugin: Boolean(
      dependencies["@vitejs/plugin-react"]
      || dependencies["@vitejs/plugin-react-swc"],
    ),
  };
}

export class SourcePatchPlan {
  constructor({
    adapterId,
    adapterVersion,
    kind,
    sourcePaths,
    updates,
    projectRoot = null,
    selectedPath = null,
    selectionKind = "source-file",
  } = {}) {
    const normalizedPaths = normalizeSourcePaths(sourcePaths);
    const normalizedUpdates = normalizePlanUpdates(updates);
    if (!adapterId || !adapterVersion) {
      throw new TypeError("SourcePatchPlan requires adapterId and adapterVersion.");
    }
    if (!SOURCE_PATCH_PLAN_KINDS.has(kind)) {
      throw new TypeError(`Unsupported SourcePatchPlan kind: ${kind || "missing"}.`);
    }
    if (normalizedPaths.length === 0) {
      throw new TypeError("SourcePatchPlan requires at least one source path.");
    }
    if (normalizedUpdates.length === 0 || normalizedUpdates.length > 12) {
      throw new TypeError("SourcePatchPlan requires 1 to 12 deterministic updates.");
    }
    const normalizedSelectedPath = normalizeSourcePaths([
      selectedPath || normalizedPaths[0],
    ])[0];
    const selection = technologySelection({
      projectRoot,
      selectedPath: normalizedSelectedPath,
      selectionKind,
    });
    this.contract = SOURCE_PATCH_PLAN_CONTRACT;
    this.version = 1;
    this.adapterId = adapterId;
    this.adapterVersion = adapterVersion;
    this.kind = kind;
    this.projectRoot = selection.projectRoot;
    this.selectedPath = selection.selectedPath;
    this.selectionKind = selection.selectionKind;
    this.sourcePaths = Object.freeze(normalizedPaths);
    this.updates = Object.freeze(normalizedUpdates);
    this.transactionOwner = "visual-code-canvas-server";
    Object.freeze(this);
  }
}

export class TechnologyAdapter {
  constructor({
    id,
    version,
    label,
    runtimeKind,
    priority = 0,
    capabilities,
    matches,
    framework,
    devServerArgs,
    discoverPages,
    pageFileAffectsDiscovery = () => false,
    createSourceWorkspace,
    destroySourceWorkspace,
    syncSourceWorkspaceFile,
    removeSourceWorkspaceFile,
    publicSourceMapping,
    instrumentSource,
    patchSource,
    patchComponentCallsiteSources,
    startRuntime,
    stopRuntime,
  } = {}) {
    if (!id || !version || !label || !runtimeKind) {
      throw new TypeError("TechnologyAdapter requires id, version, label, and runtimeKind.");
    }
    for (const [name, operation] of Object.entries({
      matches,
      framework,
      discoverPages,
      pageFileAffectsDiscovery,
    })) {
      if (typeof operation !== "function") {
        throw new TypeError(`TechnologyAdapter ${id} requires ${name}().`);
      }
    }
    const requiredRuntimeOperations = runtimeKind === "framework-dev-server"
      ? { devServerArgs }
      : { startRuntime, stopRuntime };
    for (const [name, operation] of Object.entries(requiredRuntimeOperations)) {
      if (typeof operation !== "function") {
        throw new TypeError(`TechnologyAdapter ${id} requires ${name}().`);
      }
    }
    if (capabilities?.deterministicSourcePatch === true) {
      for (const [name, operation] of Object.entries({
        createSourceWorkspace,
        destroySourceWorkspace,
        syncSourceWorkspaceFile,
        removeSourceWorkspaceFile,
        publicSourceMapping,
        instrumentSource,
        patchSource,
        patchComponentCallsiteSources,
      })) {
        if (typeof operation !== "function") {
          throw new TypeError(`TechnologyAdapter ${id} requires ${name}().`);
        }
      }
    }
    this.contract = TECHNOLOGY_ADAPTER_CONTRACT;
    this.id = id;
    this.version = version;
    this.label = label;
    this.runtimeKind = runtimeKind;
    this.priority = Number(priority) || 0;
    this.capabilities = frozenRecord(capabilities);
    this.matches = matches;
    this.framework = framework;
    this.devServerArgs = devServerArgs;
    this.discoverPages = discoverPages;
    this.pageFileAffectsDiscovery = pageFileAffectsDiscovery;
    this.createSourceWorkspace = createSourceWorkspace;
    this.destroySourceWorkspace = destroySourceWorkspace;
    this.syncSourceWorkspaceFile = syncSourceWorkspaceFile;
    this.removeSourceWorkspaceFile = removeSourceWorkspaceFile;
    this.publicSourceMapping = publicSourceMapping;
    this.instrumentSource = instrumentSource;
    this.patchSource = patchSource;
    this.patchComponentCallsiteSources = patchComponentCallsiteSources;
    this.startRuntime = startRuntime;
    this.stopRuntime = stopRuntime;
    Object.freeze(this);
  }

  createSourcePatchPlan(input) {
    if (this.capabilities.deterministicSourcePatch !== true) {
      const error = new Error(`TechnologyAdapter ${this.id} is preview-only and cannot create SourcePatchPlan.`);
      error.code = "ADAPTER_READ_ONLY";
      error.statusCode = 409;
      throw error;
    }
    return new SourcePatchPlan({
      ...input,
      adapterId: this.id,
      adapterVersion: this.version,
    });
  }
}

export class TechnologyAdapterRegistry {
  constructor() {
    this.adapters = new Map();
  }

  register(adapter) {
    if (!(adapter instanceof TechnologyAdapter)) {
      throw new TypeError("TechnologyAdapterRegistry only accepts TechnologyAdapter instances.");
    }
    if (this.adapters.has(adapter.id)) {
      throw new Error(`TechnologyAdapter already registered: ${adapter.id}`);
    }
    this.adapters.set(adapter.id, adapter);
    return adapter;
  }

  get(adapterId) {
    return this.adapters.get(adapterId) || null;
  }

  list() {
    return [...this.adapters.values()].sort((left, right) => (
      right.priority - left.priority || left.id.localeCompare(right.id)
    ));
  }

  classify({
    packageJson = null,
    projectRoot = null,
    selectedPath = projectRoot,
    selectionKind = "project-directory",
    evidence = {},
  } = {}) {
    const selection = technologySelection({
      projectRoot,
      selectedPath,
      selectionKind,
    });
    const snapshot = technologySnapshot(packageJson, selection, evidence);
    const matches = this.list().filter((adapter) => (
      adapter.capabilities.selectionKinds?.includes(selection.selectionKind)
      && adapter.matches(snapshot)
    ));
    if (matches.length > 1) {
      return {
        status: "ambiguous",
        technologyKind: "ambiguous",
        adapter: null,
        adapterIds: matches.map((adapter) => adapter.id),
        selection,
      };
    }
    if (matches.length > 0) {
      return {
        status: "supported",
        technologyKind: matches[0].id,
        adapter: matches[0],
        framework: matches[0].framework(snapshot),
        selection,
      };
    }
    if (selection.selectionKind === "source-file") {
      return {
        status: "unsupported",
        technologyKind: "unregistered-source-file",
        adapter: null,
        selection,
      };
    }
    if (!packageJson) {
      return {
        status: "unsupported",
        technologyKind: "unknown-directory",
        adapter: null,
        selection,
      };
    }
    if (snapshot.hasVite) {
      return {
        status: "unsupported",
        technologyKind: "vite-non-react",
        adapter: null,
        selection,
      };
    }
    return {
      status: "unsupported",
      technologyKind: "unknown-technology",
      adapter: null,
      selection,
    };
  }
}

const SHARED_REACT_CAPABILITIES = {
  runtimePreview: true,
  sourceInstrumentation: "react-jsx-shadow-workspace",
  sourcePatchPlan: SOURCE_PATCH_PLAN_CONTRACT,
  deterministicSourcePatch: true,
  componentCallsitePatch: true,
  selectionKinds: Object.freeze(["project-directory"]),
};
const SHARED_REACT_OPERATIONS = {
  createSourceWorkspace: createInstrumentedWorkspace,
  destroySourceWorkspace: destroyInstrumentedWorkspace,
  syncSourceWorkspaceFile: syncInstrumentedFile,
  removeSourceWorkspaceFile: removeInstrumentedFile,
  publicSourceMapping: publicLiveMapping,
  instrumentSource: instrumentLiveSource,
  patchSource: updateLiveStyleSource,
  patchComponentCallsiteSources: updateComponentCallsiteStyleSources,
};

export const nextReactAdapter = new TechnologyAdapter({
  id: "next-react",
  version: "1.0.0",
  label: "Next.js React",
  runtimeKind: "framework-dev-server",
  priority: 200,
  capabilities: {
    ...SHARED_REACT_CAPABILITIES,
    pageDiscovery: "next-app-router",
  },
  ...SHARED_REACT_OPERATIONS,
  matches: (snapshot) => snapshot.hasNext,
  framework: (snapshot) => ({
    id: "next",
    label: "Next.js",
    version: String(snapshot.dependencies.next),
    adapterId: "next-react",
  }),
  devServerArgs: ({ host, port, instrumented, framework }) => {
    const major = frameworkMajorVersion(framework);
    return [
      "--hostname",
      host,
      "--port",
      String(port),
      ...(instrumented && major != null && major >= 16 ? ["--webpack"] : []),
    ];
  },
  discoverPages: ({ projectRoot }) => discoverNextAppPages(projectRoot),
  pageFileAffectsDiscovery: (relativePath) => NEXT_PAGE_FILE_PATTERN.test(relativePath),
});

export const viteReactAdapter = new TechnologyAdapter({
  id: "vite-react",
  version: "1.0.0",
  label: "Vite React",
  runtimeKind: "framework-dev-server",
  priority: 100,
  capabilities: {
    ...SHARED_REACT_CAPABILITIES,
    pageDiscovery: "runtime-root",
  },
  ...SHARED_REACT_OPERATIONS,
  matches: (snapshot) => (
    snapshot.hasVite
    && snapshot.hasReact
    && snapshot.hasReactDom
    && snapshot.hasViteReactPlugin
    && !snapshot.hasVue
    && !snapshot.hasPreact
    && !snapshot.hasSvelte
    && !snapshot.hasSolid
    && !snapshot.hasLit
    && !snapshot.hasAngular
    && !snapshot.hasQwik
    && !snapshot.hasAstro
    && !snapshot.hasNext
  ),
  framework: (snapshot) => ({
    id: "vite",
    label: "Vite",
    version: String(snapshot.dependencies.vite),
    adapterId: "vite-react",
  }),
  devServerArgs: ({ host, port }) => [
    "--host",
    host,
    "--port",
    String(port),
    "--strictPort",
  ],
  discoverPages: async () => [],
});

export const vanillaWebAdapter = new TechnologyAdapter({
  id: "vanilla-web",
  version: "1.0.0",
  label: "Vanilla Web",
  runtimeKind: "isolated-static-server",
  priority: 50,
  capabilities: {
    runtimePreview: true,
    runtimeIsolation: "independent-loopback-origin",
    sourceInstrumentation: "none",
    sourcePatchPlan: "unavailable",
    deterministicSourcePatch: false,
    componentCallsitePatch: false,
    mapping: "unavailable",
    editing: "read-only",
    selectionKinds: Object.freeze(["project-directory", "source-file"]),
    pageDiscovery: "static-html",
  },
  matches: (snapshot) => (
    (
      snapshot.selectionKind === "source-file"
      && String(snapshot.selectedPath || "").toLowerCase().endsWith(".html")
    )
    || (
      !snapshot.packageJson
      && (
        snapshot.selectionKind === "project-directory"
        && Array.isArray(snapshot.evidence.htmlFiles)
        && snapshot.evidence.htmlFiles.length > 0
      )
    )
  ),
  framework: () => ({
    id: "vanilla-web",
    label: "Vanilla Web",
    version: null,
    adapterId: "vanilla-web",
  }),
  discoverPages: (selection) => discoverVanillaHtmlPages(selection),
  startRuntime: ({ selection }) => startVanillaRuntime({ selection }),
  stopRuntime: stopVanillaRuntime,
});

export const technologyAdapterRegistry = new TechnologyAdapterRegistry();
technologyAdapterRegistry.register(nextReactAdapter);
technologyAdapterRegistry.register(viteReactAdapter);
technologyAdapterRegistry.register(vanillaWebAdapter);

export function publicTechnologyAdapter(adapter) {
  return {
    adapterId: adapter?.id || null,
    adapterVersion: adapter?.version || null,
    runtimeKind: adapter?.runtimeKind || null,
    capabilities: adapter ? { ...adapter.capabilities } : {},
  };
}
