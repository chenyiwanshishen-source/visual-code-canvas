import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import {
  startTechnologySelection,
  stopLiveProject,
} from "../browser/lib/project-runtime.mjs";

const root = await mkdtemp(resolve(tmpdir(), "vcc-vanilla-assets-"));
const assets = [
  ["site.css", "text/css", Buffer.from("body{color:#123456}\n")],
  ["site.js", "text/javascript", Buffer.from("globalThis.asset=true;\n")],
  ["module.mjs", "text/javascript", Buffer.from("export const asset=true;\n")],
  ["data.json", "application/json", Buffer.from('{"asset":true}\n')],
  ["data.map", "application/json", Buffer.from('{"version":3}\n')],
  ["note.txt", "text/plain", Buffer.from("asset text\n")],
  ["icon.svg", "image/svg+xml", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>\n')],
  ["pixel.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])],
  ["photo.jpg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x00])],
  ["photo.jpeg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x01])],
  ["image.gif", "image/gif", Buffer.from("GIF89a\0", "binary")],
  ["image.webp", "image/webp", Buffer.from("RIFFxxxxWEBP", "binary")],
  ["image.avif", "image/avif", Buffer.from("....ftypavif", "binary")],
  ["favicon.ico", "image/x-icon", Buffer.from([0x00, 0x00, 0x01, 0x00])],
  ["font.woff", "font/woff", Buffer.from("wOFFasset", "binary")],
  ["font.woff2", "font/woff2", Buffer.from("wOF2asset", "binary")],
  ["font.ttf", "font/ttf", Buffer.from([0x00, 0x01, 0x00, 0x00])],
  ["font.otf", "font/otf", Buffer.from("OTTOasset", "binary")],
  ["font.eot", "application/vnd.ms-fontobject", Buffer.from("EOTasset", "binary")],
  ["module.wasm", "application/wasm", Buffer.from([0x00, 0x61, 0x73, 0x6d])],
  ["sound.mp3", "audio/mpeg", Buffer.from("ID3asset", "binary")],
  ["sound.ogg", "audio/ogg", Buffer.from("OggSasset", "binary")],
  ["sound.wav", "audio/wav", Buffer.from("RIFFxxxxWAVE", "binary")],
  ["video.mp4", "video/mp4", Buffer.from("....ftypisom", "binary")],
  ["video.webm", "video/webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3])],
];

async function fingerprintTree(directory) {
  const records = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolutePath = resolve(current, entry.name);
      const sourcePath = relative(directory, absolutePath).split("\\").join("/");
      if (entry.isDirectory()) {
        records.push(`d:${sourcePath}`);
        await walk(absolutePath);
      } else {
        const bytes = await readFile(absolutePath);
        records.push(`f:${sourcePath}:${createHash("sha256").update(bytes).digest("hex")}`);
      }
    }
  }
  await walk(directory);
  return createHash("sha256").update(records.join("\n")).digest("hex");
}

let runtime = null;
try {
  await mkdir(resolve(root, "assets"), { recursive: true });
  await mkdir(resolve(root, "docs"), { recursive: true });
  await writeFile(resolve(root, "index.html"), "<h1>Assets</h1>\n", "utf8");
  await writeFile(resolve(root, "about.html"), "<h1>About</h1>\n", "utf8");
  await writeFile(resolve(root, "docs/index.html"), "<h1>Docs</h1>\n", "utf8");
  await writeFile(resolve(root, "a b.html"), "<h1>Space route</h1>\n", "utf8");
  await writeFile(resolve(root, "a%20b.html"), "<h1>Percent route</h1>\n", "utf8");
  await writeFile(resolve(root, "问#?.html"), "<h1>Encoded route</h1>\n", "utf8");
  for (const [fileName, _contentType, bytes] of assets) {
    await writeFile(resolve(root, "assets", fileName), bytes);
  }
  await writeFile(resolve(root, "assets/blocked.bin"), Buffer.from([0xde, 0xad, 0xbe, 0xef]));
  const beforeFingerprint = await fingerprintTree(root);

  runtime = await startTechnologySelection({
    projectRoot: root,
    selectedPath: root,
    selectionKind: "project-directory",
  });
  const encodedPages = await runtime.adapter.discoverPages(runtime.selection);
  const encodedRouteExpectations = new Map([
    ["/a%20b.html", "Space route"],
    ["/a%2520b.html", "Percent route"],
    ["/%E9%97%AE%23%3F.html", "Encoded route"],
  ]);
  for (const [route, marker] of encodedRouteExpectations) {
    if (!encodedPages.some((page) => page.route === route)) {
      throw new Error(`Vanilla Navigator did not publish encoded route ${route}.`);
    }
    const response = await fetch(new URL(route, runtime.baseUrl));
    if (response.status !== 200 || !(await response.text()).includes(marker)) {
      throw new Error(`Vanilla encoded route did not preserve file identity: ${route}.`);
    }
  }
  for (const [fileName, contentType, expectedBytes] of assets) {
    const response = await fetch(new URL(`/assets/${fileName}`, runtime.baseUrl));
    const receivedBytes = Buffer.from(await response.arrayBuffer());
    if (
      response.status !== 200
      || !String(response.headers.get("content-type") || "").startsWith(contentType)
      || response.headers.get("x-content-type-options") !== "nosniff"
      || response.headers.get("cache-control") !== "no-store"
      || response.headers.get("content-length") !== String(expectedBytes.byteLength)
      || !receivedBytes.equals(expectedBytes)
    ) {
      throw new Error(`Vanilla asset contract failed for ${fileName}.`);
    }
    const head = await fetch(new URL(`/assets/${fileName}`, runtime.baseUrl), { method: "HEAD" });
    if (
      head.status !== 200
      || head.headers.get("content-length") !== String(expectedBytes.byteLength)
      || (await head.arrayBuffer()).byteLength !== 0
    ) {
      throw new Error(`Vanilla HEAD contract failed for ${fileName}.`);
    }
  }

  for (const [path, expectedStatus] of [
    ["/about.html", 200],
    ["/docs/", 200],
    ["/about", 404],
    ["/docs", 404],
    ["/missing", 404],
    ["/assets/", 404],
    ["/assets/blocked.bin", 404],
  ]) {
    const response = await fetch(new URL(path, runtime.baseUrl), { redirect: "manual" });
    if (response.status !== expectedStatus) {
      throw new Error(`Expected ${expectedStatus} for exact static route ${path}, received ${response.status}.`);
    }
  }
  const methodResponse = await fetch(runtime.baseUrl, { method: "POST", body: "blocked" });
  if (
    methodResponse.status !== 405
    || methodResponse.headers.get("allow") !== "GET, HEAD"
    || methodResponse.headers.get("x-content-type-options") !== "nosniff"
    || methodResponse.headers.get("cache-control") !== "no-store"
  ) {
    throw new Error("Vanilla static runtime method allowlist regressed.");
  }

  await stopLiveProject(runtime);
  runtime = null;
  const afterFingerprint = await fingerprintTree(root);
  if (afterFingerprint !== beforeFingerprint) {
    throw new Error("Vanilla asset runtime mutated source bytes.");
  }

  console.log(JSON.stringify({
    ok: true,
    mimeCount: assets.length,
    fingerprint: beforeFingerprint,
    checks: [
      "mime-allowlist",
      "avif-eot-wasm-audio-video",
      "get-byte-identity",
      "head-content-length-no-body",
      "nosniff-no-store",
      "method-allowlist",
      "no-directory-listing",
      "no-spa-or-extensionless-fallback",
      "unknown-mime-not-served",
      "encoded-route-and-percent-filename-identity",
      "source-tree-fingerprint-unchanged",
    ],
  }, null, 2));
} finally {
  if (runtime) await stopLiveProject(runtime);
  await rm(root, { recursive: true, force: true });
}
