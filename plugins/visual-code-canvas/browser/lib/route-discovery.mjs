import { readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";

const PAGE_FILE_PATTERN = /^page\.(?:js|jsx|ts|tsx)$/;
const ROUTE_GROUP_PATTERN = /^\([^/]+\)$/;
const DYNAMIC_SEGMENT_PATTERN = /\[(?:\[)?\.{0,3}[^\]]+\](?:\])?/;

function normalizeRelativePath(value) {
  return value.split("\\").join("/");
}

function publicRouteSegments(segments) {
  return segments.filter((segment) => (
    segment && !ROUTE_GROUP_PATTERN.test(segment) && !segment.startsWith("@")
  ));
}

function pageTitle(route, segments) {
  if (route === "/") return "Home";
  return segments.at(-1) || route;
}

async function collectPageFiles(directory, segments = [], results = []) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return results;
    throw error;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await collectPageFiles(resolve(directory, entry.name), [...segments, entry.name], results);
      continue;
    }
    if (entry.isFile() && PAGE_FILE_PATTERN.test(entry.name)) {
      results.push({ directory, fileName: entry.name, segments });
    }
  }
  return results;
}

export async function discoverNextAppPages(projectDir) {
  const roots = [resolve(projectDir, "src/app"), resolve(projectDir, "app")];
  const pageFiles = [];
  for (const root of roots) {
    for (const pageFile of await collectPageFiles(root)) {
      pageFiles.push({ ...pageFile, root });
    }
  }

  const routes = new Map();
  for (const pageFile of pageFiles) {
    const publicSegments = publicRouteSegments(pageFile.segments);
    const route = `/${publicSegments.join("/")}`.replace(/\/{2,}/g, "/");
    const sourcePath = normalizeRelativePath(relative(projectDir, resolve(pageFile.directory, pageFile.fileName)));
    const dynamic = publicSegments.some((segment) => DYNAMIC_SEGMENT_PATTERN.test(segment));
    const page = {
      id: `next-app:${sourcePath}`,
      title: pageTitle(route, publicSegments),
      route,
      sourcePath,
      routeKind: dynamic ? "dynamic-template" : "static",
      navigable: !dynamic,
    };
    const existing = routes.get(route);
    if (!existing || sourcePath.localeCompare(existing.sourcePath) < 0) routes.set(route, page);
  }

  return [...routes.values()].sort((left, right) => {
    if (left.route === "/") return -1;
    if (right.route === "/") return 1;
    if (left.navigable !== right.navigable) return left.navigable ? -1 : 1;
    return left.route.localeCompare(right.route);
  });
}
