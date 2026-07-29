import { createServer } from "node:http";
import {
  lstat,
  open,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
} from "node:path";

const HOST = "127.0.0.1";
const HTML_EXTENSION = ".html";
const MAX_DISCOVERY_ENTRIES = 10_000;
const IGNORED_DIRECTORIES = new Set(["node_modules"]);
const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".eot", "application/vnd.ms-fontobject"],
  [".wasm", "application/wasm"],
  [".mp3", "audio/mpeg"],
  [".ogg", "audio/ogg"],
  [".wav", "audio/wav"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
]);

function runtimeError(message, code, statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function normalizeRelativePath(value) {
  return value.split("\\").join("/");
}

function isWithinRoot(root, candidate) {
  const relativePath = relative(root, candidate);
  return (
    relativePath === ""
    || (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  );
}

function hasHiddenSegment(relativePath) {
  return normalizeRelativePath(relativePath)
    .split("/")
    .some((segment) => segment.startsWith("."));
}

export async function canonicalizeTechnologySelection({
  projectRoot,
  selectedPath = projectRoot,
  selectionKind = "project-directory",
} = {}) {
  if (!["project-directory", "source-file"].includes(selectionKind)) {
    throw runtimeError(
      `不支持的选择类型：${selectionKind || "missing"}`,
      "UNSUPPORTED_SELECTION_KIND",
    );
  }
  if (!projectRoot || !selectedPath) {
    throw runtimeError("选择必须包含 projectRoot 与 selectedPath。", "SELECTION_PATH_REQUIRED");
  }
  let canonicalRoot;
  let canonicalSelectedPath;
  try {
    canonicalRoot = await realpath(resolve(projectRoot));
    canonicalSelectedPath = await realpath(resolve(selectedPath));
  } catch {
    throw runtimeError("所选路径不存在或不可读取。", "SELECTION_PATH_NOT_FOUND", 404);
  }
  const rootStats = await stat(canonicalRoot);
  const selectedStats = await stat(canonicalSelectedPath);
  if (!rootStats.isDirectory()) {
    throw runtimeError("projectRoot 必须是目录。", "PROJECT_ROOT_NOT_DIRECTORY");
  }
  if (!isWithinRoot(canonicalRoot, canonicalSelectedPath)) {
    throw runtimeError("所选文件的真实路径超出 projectRoot。", "SELECTION_SYMLINK_ESCAPE", 403);
  }
  if (selectionKind === "project-directory" && !selectedStats.isDirectory()) {
    throw runtimeError("目录选择必须指向目录。", "SELECTION_KIND_MISMATCH");
  }
  if (selectionKind === "source-file" && !selectedStats.isFile()) {
    throw runtimeError("文件选择必须指向普通文件。", "SELECTION_KIND_MISMATCH");
  }
  if (selectionKind === "source-file") {
    canonicalRoot = dirname(canonicalSelectedPath);
  }
  return Object.freeze({
    projectRoot: canonicalRoot,
    selectedPath: canonicalSelectedPath,
    selectionKind,
  });
}

async function collectHtmlFiles(directory, projectRoot, state) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    state.entryCount += 1;
    if (state.entryCount > MAX_DISCOVERY_ENTRIES) {
      throw runtimeError(
        `HTML 页面发现超过 ${MAX_DISCOVERY_ENTRIES} 个目录项，已停止扫描。`,
        "VANILLA_DISCOVERY_LIMIT",
      );
    }
    if (entry.name.startsWith(".")) continue;
    const absolutePath = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        await collectHtmlFiles(absolutePath, projectRoot, state);
      }
      continue;
    }
    if (entry.isFile() && extname(entry.name).toLowerCase() === HTML_EXTENSION) {
      state.files.push(normalizeRelativePath(relative(projectRoot, absolutePath)));
    }
  }
}

export async function discoverVanillaHtmlFiles(projectRoot) {
  const state = { entryCount: 0, files: [] };
  await collectHtmlFiles(projectRoot, projectRoot, state);
  return state.files;
}

function routeForHtmlFile(sourcePath) {
  const normalized = normalizeRelativePath(sourcePath);
  if (normalized === "index.html") return "/";
  const encodedRoute = (value) => value
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  if (normalized.endsWith("/index.html")) {
    return `/${encodedRoute(normalized.slice(0, -"/index.html".length))}/`;
  }
  return `/${encodedRoute(normalized)}`;
}

function titleForHtmlFile(sourcePath, route) {
  if (route === "/") return "Home";
  const normalized = normalizeRelativePath(sourcePath);
  const withoutIndex = normalized.endsWith("/index.html")
    ? normalized.slice(0, -"/index.html".length)
    : normalized.slice(0, -HTML_EXTENSION.length);
  return withoutIndex.split("/").at(-1) || route;
}

export async function discoverVanillaHtmlPages(selection) {
  if (selection.selectionKind === "source-file") {
    const sourcePath = normalizeRelativePath(relative(selection.projectRoot, selection.selectedPath));
    return [{
      id: `vanilla-web:${sourcePath}`,
      title: titleForHtmlFile(sourcePath, "/"),
      route: "/",
      sourcePath,
      routeKind: "static-html",
      navigable: true,
    }];
  }
  const sourcePaths = await discoverVanillaHtmlFiles(selection.projectRoot);
  const routes = new Map();
  for (const sourcePath of sourcePaths) {
    const route = routeForHtmlFile(sourcePath);
    const page = {
      id: `vanilla-web:${sourcePath}`,
      title: titleForHtmlFile(sourcePath, route),
      route,
      sourcePath,
      routeKind: "static-html",
      navigable: true,
    };
    if (routes.has(route)) {
      throw runtimeError(
        `多个 HTML 文件映射到同一路由 ${route}，已停止预览。`,
        "VANILLA_ROUTE_COLLISION",
        409,
      );
    }
    routes.set(route, page);
  }
  return [...routes.values()].sort((left, right) => {
    if (left.route === "/") return -1;
    if (right.route === "/") return 1;
    return left.route.localeCompare(right.route);
  });
}

function validateDecodedPath(pathname) {
  if (pathname.includes("\0")) {
    throw runtimeError("请求路径包含 NUL。", "VANILLA_PATH_NUL", 403);
  }
  if (pathname.includes("\\")) {
    throw runtimeError("请求路径包含反斜杠。", "VANILLA_PATH_BACKSLASH", 403);
  }
  if (/%(?:2f|5c|00)/i.test(pathname)) {
    throw runtimeError(
      "请求路径包含编码的分隔符、反斜杠或 NUL。",
      "VANILLA_PATH_ENCODING",
      403,
    );
  }
  if (!pathname.startsWith("/")) {
    throw runtimeError("请求目标必须是 origin-form 路径。", "VANILLA_PROXY_TARGET", 403);
  }
  const lower = pathname.toLowerCase();
  if (
    lower.startsWith("//")
    || lower.startsWith("/http:")
    || lower.startsWith("/https:")
    || lower.startsWith("/file:")
  ) {
    throw runtimeError("禁止代理 URL 或本地文件 URL。", "VANILLA_PROXY_TARGET", 403);
  }
  const segments = pathname.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "..")) {
    throw runtimeError("请求路径包含目录穿越。", "VANILLA_PATH_TRAVERSAL", 403);
  }
  if (segments.some((segment) => segment.startsWith("."))) {
    throw runtimeError("禁止访问 dotfile 或隐藏目录。", "VANILLA_DOTFILE_BLOCKED", 403);
  }
}

function decodeRequestPath(requestTarget) {
  const rawTarget = String(requestTarget || "");
  if (
    /^[a-z][a-z\d+.-]*:\/\//i.test(rawTarget)
    || rawTarget.startsWith("//")
    || rawTarget.includes("\\")
    || rawTarget.includes("\0")
  ) {
    throw runtimeError("禁止代理 URL、反斜杠或 NUL 请求目标。", "VANILLA_PROXY_TARGET", 403);
  }
  const pathname = rawTarget.split("?", 1)[0] || "/";
  validateDecodedPath(pathname);
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw runtimeError("请求路径包含无效编码。", "VANILLA_PATH_ENCODING", 400);
  }
  validateDecodedPath(decoded);
  if (/%(?:2e|2f|5c|00)/i.test(decoded)) {
    throw runtimeError("请求路径包含过度编码的危险字符。", "VANILLA_PATH_ENCODING", 403);
  }
  return decoded;
}

function candidateRelativePaths(pathname) {
  const normalized = pathname.replace(/^\/+/, "").replace(/\/+/g, "/");
  if (!normalized) return ["index.html"];
  if (pathname.endsWith("/")) return [`${normalized.replace(/\/$/, "")}/index.html`];
  return [normalized];
}

async function openStaticFile(selection, pathname) {
  const { projectRoot } = selection;
  const sourceFileRoot = selection.selectionKind === "source-file" && pathname === "/";
  const candidates = sourceFileRoot
    ? [normalizeRelativePath(relative(projectRoot, selection.selectedPath))]
    : candidateRelativePaths(pathname);
  for (const relativePath of candidates) {
    if (hasHiddenSegment(relativePath)) {
      throw runtimeError("禁止访问 dotfile 或隐藏目录。", "VANILLA_DOTFILE_BLOCKED", 403);
    }
    const extension = extname(relativePath).toLowerCase();
    const contentType = MIME_TYPES.get(extension);
    if (!contentType) continue;
    const unresolvedPath = resolve(projectRoot, relativePath);
    if (!isWithinRoot(projectRoot, unresolvedPath)) {
      throw runtimeError("请求路径超出静态站点根目录。", "VANILLA_PATH_TRAVERSAL", 403);
    }
    let fileHandle;
    try {
      fileHandle = await open(
        unresolvedPath,
        fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0),
      );
    } catch (error) {
      if (error?.code === "ELOOP") {
        throw runtimeError("禁止读取符号链接文件。", "VANILLA_SYMLINK_ESCAPE", 403);
      }
      continue;
    }
    try {
      const openedStats = await fileHandle.stat();
      if (!openedStats.isFile()) {
        await fileHandle.close();
        continue;
      }
      const canonicalPath = await realpath(unresolvedPath);
      if (!isWithinRoot(projectRoot, canonicalPath)) {
        throw runtimeError("符号链接目标超出静态站点根目录。", "VANILLA_SYMLINK_ESCAPE", 403);
      }
      const canonicalRelativePath = relative(projectRoot, canonicalPath);
      if (hasHiddenSegment(canonicalRelativePath)) {
        throw runtimeError("禁止通过别名访问 dotfile。", "VANILLA_DOTFILE_BLOCKED", 403);
      }
      const canonicalStats = await lstat(canonicalPath);
      if (
        !canonicalStats.isFile()
        || canonicalStats.dev !== openedStats.dev
        || canonicalStats.ino !== openedStats.ino
      ) {
        throw runtimeError(
          "静态资源在安全校验期间发生变化，已停止读取。",
          "VANILLA_FILE_RACE",
          409,
        );
      }
      return {
        handle: fileHandle,
        contentType,
        size: openedStats.size,
      };
    } catch (error) {
      await fileHandle.close();
      throw error;
    }
  }
  return null;
}

function commonHeaders(contentType = "text/plain; charset=utf-8") {
  return {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  };
}

function sendError(response, error, head = false) {
  const statusCode = error?.statusCode || 500;
  const payload = Buffer.from(statusCode === 404 ? "Not Found\n" : "Request Blocked\n", "utf8");
  response.writeHead(statusCode, {
    ...commonHeaders(),
    "Content-Length": String(payload.byteLength),
  });
  response.end(head ? undefined : payload);
}

export async function startVanillaRuntime({ selection, host = HOST, port = 0 } = {}) {
  if (host !== HOST) {
    throw runtimeError("Vanilla runtime 只允许绑定 127.0.0.1。", "VANILLA_HOST_NOT_LOOPBACK");
  }
  const canonicalSelection = await canonicalizeTechnologySelection(selection);
  const server = createServer(async (request, response) => {
    try {
      if (!["GET", "HEAD"].includes(request.method || "")) {
        const payload = Buffer.from("Method Not Allowed\n", "utf8");
        response.writeHead(405, {
          ...commonHeaders(),
          Allow: "GET, HEAD",
          "Content-Length": String(payload.byteLength),
        });
        response.end(request.method === "HEAD" ? undefined : payload);
        return;
      }
      const pathname = decodeRequestPath(request.url);
      const file = await openStaticFile(canonicalSelection, pathname);
      if (!file) {
        sendError(
          response,
          runtimeError("未找到静态资源。", "VANILLA_NOT_FOUND", 404),
          request.method === "HEAD",
        );
        return;
      }
      if (request.method === "HEAD") {
        await file.handle.close();
        response.writeHead(200, {
          ...commonHeaders(file.contentType),
          "Content-Length": String(file.size),
        });
        response.end();
        return;
      }
      let payload;
      try {
        payload = await file.handle.readFile();
      } finally {
        await file.handle.close();
      }
      if (payload.byteLength !== file.size) {
        throw runtimeError(
          "静态资源在读取期间发生变化，已停止响应。",
          "VANILLA_FILE_RACE",
          409,
        );
      }
      response.writeHead(200, {
        ...commonHeaders(file.contentType),
        "Content-Length": String(file.size),
      });
      response.end(payload);
    } catch (error) {
      sendError(response, error, request.method === "HEAD");
    }
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(port, host, () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });
  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : 0;
  return {
    server,
    host,
    port: boundPort,
    baseUrl: `http://${host}:${boundPort}/`,
    selection: canonicalSelection,
  };
}

export async function stopVanillaRuntime(runtime) {
  if (!runtime?.server?.listening) return;
  await new Promise((resolvePromise, rejectPromise) => {
    runtime.server.close((error) => {
      if (error) rejectPromise(error);
      else resolvePromise();
    });
  });
}
