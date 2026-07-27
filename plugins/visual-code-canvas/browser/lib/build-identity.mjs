import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  dirname,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = resolve(here, "../..");
const BUILD_ID_PREFIX = "vcc-b1";
const HASH_LENGTH = 16;
const SOURCE_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".mjs"]);

function normalizeRelativePath(value) {
  return value.split(sep).join("/");
}

function extensionFor(path) {
  const dotIndex = path.lastIndexOf(".");
  return dotIndex === -1 ? "" : path.slice(dotIndex);
}

function collectRuntimeSourcePaths(pluginRoot) {
  const paths = [
    resolve(pluginRoot, ".codex-plugin", "plugin.json"),
    resolve(pluginRoot, "package.json"),
  ];
  const pendingDirectories = [
    resolve(pluginRoot, "browser"),
    resolve(pluginRoot, "mcp"),
  ];
  while (pendingDirectories.length > 0) {
    const directory = pendingDirectories.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        pendingDirectories.push(path);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extensionFor(entry.name))) {
        paths.push(path);
      }
    }
  }
  return [...new Set(paths)].sort((left, right) => (
    normalizeRelativePath(relative(pluginRoot, left))
      .localeCompare(normalizeRelativePath(relative(pluginRoot, right)))
  ));
}

function readPluginVersion(pluginRoot) {
  const manifestPath = resolve(pluginRoot, ".codex-plugin", "plugin.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new Error("Visual Code Canvas plugin manifest is missing a valid version.");
  }
  return manifest.version;
}

function readGitSha(pluginRoot) {
  try {
    const canonicalPluginRoot = realpathSync(pluginRoot);
    const gitRoot = execFileSync(
      "git",
      ["-C", canonicalPluginRoot, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const canonicalGitRoot = realpathSync(gitRoot);
    const manifestPath = resolve(canonicalPluginRoot, ".codex-plugin", "plugin.json");
    const manifestRelativePath = normalizeRelativePath(relative(canonicalGitRoot, manifestPath));
    if (
      !manifestRelativePath
      || manifestRelativePath === ".."
      || manifestRelativePath.startsWith("../")
    ) {
      return null;
    }
    execFileSync(
      "git",
      ["-C", canonicalGitRoot, "ls-files", "--error-unmatch", "--", manifestRelativePath],
      { stdio: ["ignore", "ignore", "ignore"] },
    );
    const pluginRelativePath = normalizeRelativePath(relative(canonicalGitRoot, canonicalPluginRoot)) || ".";
    const pluginStatus = execFileSync(
      "git",
      [
        "-C",
        canonicalGitRoot,
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--",
        pluginRelativePath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (pluginStatus) return null;
    const sha = execFileSync(
      "git",
      ["-C", canonicalGitRoot, "rev-parse", "--verify", "HEAD"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function createBuildIdentity(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  const resolvedPluginRoot = resolve(pluginRoot);
  const sourcePaths = collectRuntimeSourcePaths(resolvedPluginRoot);
  const hash = createHash("sha256");
  for (const path of sourcePaths) {
    const source = readFileSync(path);
    const sourcePath = normalizeRelativePath(relative(resolvedPluginRoot, path));
    hash.update(sourcePath);
    hash.update("\0");
    hash.update(String(statSync(path).size));
    hash.update("\0");
    hash.update(source);
    hash.update("\0");
  }
  return Object.freeze({
    buildId: `${BUILD_ID_PREFIX}-${hash.digest("hex").slice(0, HASH_LENGTH)}`,
    pluginVersion: readPluginVersion(resolvedPluginRoot),
    gitSha: readGitSha(resolvedPluginRoot),
  });
}

export function healthMatchesBuildIdentity(payload, expectedBuildId) {
  return Boolean(
    payload
    && payload.ok === true
    && typeof expectedBuildId === "string"
    && expectedBuildId.length > 0
    && payload.buildId === expectedBuildId
  );
}

export const BUILD_IDENTITY = createBuildIdentity();
export const BUILD_ID = BUILD_IDENTITY.buildId;
export const PLUGIN_VERSION = BUILD_IDENTITY.pluginVersion;
export const GIT_SHA = BUILD_IDENTITY.gitSha;
