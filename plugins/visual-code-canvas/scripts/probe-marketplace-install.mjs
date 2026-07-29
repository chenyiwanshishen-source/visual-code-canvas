import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "..");
const workspaceRoot = process.env.VCC_WORKSPACE_ROOT
  ? resolve(process.env.VCC_WORKSPACE_ROOT)
  : resolve(pluginRoot, "../..");
const expectedVersion = "0.2.1";
const expectedMarketplace = "visual-code-canvas";
const expectedPluginPath = "./plugins/visual-code-canvas";

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

const marketplacePath = resolve(workspaceRoot, ".agents/plugins/marketplace.json");
const manifestPath = resolve(pluginRoot, ".codex-plugin/plugin.json");
const packagePath = resolve(pluginRoot, "package.json");
const lockfilePath = resolve(pluginRoot, "package-lock.json");
const mcpPath = resolve(pluginRoot, ".mcp.json");
const readmePath = resolve(workspaceRoot, "README.md");
const widgetResourcePath = resolve(pluginRoot, "mcp/lib/widget-resource.mjs");

const [
  marketplace,
  manifest,
  packageJson,
  lockfile,
  mcpConfig,
  readme,
  widgetResource,
] = await Promise.all([
  readJson(marketplacePath),
  readJson(manifestPath),
  readJson(packagePath),
  readJson(lockfilePath),
  readJson(mcpPath),
  readFile(readmePath, "utf8"),
  readFile(widgetResourcePath, "utf8"),
]);

const failures = [];
const pluginEntry = marketplace.plugins?.find((entry) => entry.name === "visual-code-canvas");
const lockRoot = lockfile.packages?.[""];
const mcpServer = mcpConfig.mcpServers?.visual_code_canvas_mcp;
const lockedDependencies = {
  extApps: lockfile.packages?.["node_modules/@modelcontextprotocol/ext-apps"]?.version,
  mcpSdk: lockfile.packages?.["node_modules/@modelcontextprotocol/sdk"]?.version,
  honoNodeServer: lockfile.packages?.["node_modules/@hono/node-server"]?.version,
  fastUri: lockfile.packages?.["node_modules/fast-uri"]?.version,
};

if (marketplace.name !== expectedMarketplace) {
  failures.push(`marketplace name must be ${expectedMarketplace}`);
}
if (marketplace.interface?.displayName !== "Visual Code Canvas") {
  failures.push("marketplace display name is missing");
}
if (marketplace.plugins?.length !== 1 || !pluginEntry) {
  failures.push("marketplace must expose exactly the visual-code-canvas plugin");
}
if (
  pluginEntry?.source?.source !== "local"
  || pluginEntry?.source?.path !== expectedPluginPath
) {
  failures.push(`plugin source must be ${expectedPluginPath} inside the repository`);
}
if (
  pluginEntry?.policy?.installation !== "AVAILABLE"
  || pluginEntry?.policy?.authentication !== "ON_INSTALL"
  || pluginEntry?.category !== "Productivity"
) {
  failures.push("marketplace install policy is incomplete");
}

for (const [label, version] of Object.entries({
  manifest: manifest.version,
  package: packageJson.version,
  lockfile: lockfile.version,
  lockfileRoot: lockRoot?.version,
})) {
  if (version !== expectedVersion) {
    failures.push(`${label} version must be ${expectedVersion}, received ${version ?? "missing"}`);
  }
}
if (manifest.name !== packageJson.name || manifest.name !== pluginEntry?.name) {
  failures.push("plugin identity differs across marketplace, manifest, and package");
}
if (packageJson.engines?.node !== ">=20" || lockRoot?.engines?.node !== ">=20") {
  failures.push("Node.js >=20 requirement must be recorded in package and lockfile");
}
if (
  packageJson.overrides?.["@hono/node-server"] !== "2.0.12"
  || packageJson.overrides?.["fast-uri"] !== "3.1.4"
  || lockedDependencies.extApps !== "1.7.5"
  || lockedDependencies.mcpSdk !== "1.30.0"
  || lockedDependencies.honoNodeServer !== "2.0.12"
  || lockedDependencies.fastUri !== "3.1.4"
) {
  failures.push("known-safe MCP and URI dependency versions must remain locked");
}
if (
  mcpServer?.command !== "node"
  || mcpServer?.cwd !== "."
  || JSON.stringify(mcpServer?.args) !== JSON.stringify(["./mcp/server.mjs"])
) {
  failures.push("MCP server entry must launch from the installed plugin root");
}
if (!widgetResource.includes(`name: "visual-code-canvas", version: "${expectedVersion}"`)) {
  failures.push("widget runtime version differs from the plugin release");
}

const requiredReadmeMarkers = [
  "codex plugin remove visual-code-canvas@personal --json",
  "npm --prefix plugins/visual-code-canvas ci",
  "codex plugin marketplace add /absolute/path/to/visual-code-canvas",
  "codex plugin add visual-code-canvas@visual-code-canvas --json",
  "codex plugin list --marketplace visual-code-canvas --json",
  "codex plugin remove visual-code-canvas@visual-code-canvas",
  "codex plugin marketplace remove visual-code-canvas",
  "$visual-code-canvas:open-visual-code-canvas",
];
for (const marker of requiredReadmeMarkers) {
  if (!readme.includes(marker)) failures.push(`README is missing lifecycle command: ${marker}`);
}
const bashBlocks = [...readme.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]);
if (
  bashBlocks.some((block) => block
    .split("\n")
    .some((line) => line.trim() === "codex plugin marketplace remove personal"))
) {
  failures.push("README must never tell users to remove the shared personal Marketplace");
}
if (!readme.includes("不要执行 `codex plugin marketplace remove personal`")) {
  failures.push("README must explicitly preserve the shared personal Marketplace during migration");
}
const installOrder = [
  "codex plugin remove visual-code-canvas@personal --json",
  "npm --prefix plugins/visual-code-canvas ci",
  "codex plugin marketplace add /absolute/path/to/visual-code-canvas",
  "codex plugin add visual-code-canvas@visual-code-canvas --json",
].map((marker) => readme.indexOf(marker));
if (
  installOrder.some((offset) => offset < 0)
  || installOrder.some((offset, index) => index > 0 && offset <= installOrder[index - 1])
) {
  failures.push("README must install dependencies before registering and installing the plugin");
}

try {
  await access(resolve(workspaceRoot, pluginEntry?.source?.path || ""));
} catch {
  failures.push("marketplace plugin source path does not exist");
}

if (failures.length > 0) {
  console.error("Marketplace installation contract failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

process.stdout.write(`${JSON.stringify({
  ok: true,
  marketplace: marketplace.name,
  plugin: manifest.name,
  version: manifest.version,
  sourcePath: pluginEntry.source.path,
  node: packageJson.engines.node,
  lockedDependencies,
  lifecycleCommandsDocumented: requiredReadmeMarkers.length,
}, null, 2)}\n`);
