import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, "../../..");
const nextlyRoot = resolve(workspaceRoot, "test-projects/nextly-template");
const tailadminRoot = resolve(workspaceRoot, "test-projects/tailadmin-nextjs");
const nextlyPatch = resolve(workspaceRoot, "test-projects/nextly-regression.patch");
const tempRoot = await mkdtemp(resolve(tmpdir(), "visual-code-canvas-regression-fixtures-"));

const expectedNextlyCommit = "97b3fe2b2bf0a40cf3ca2350752f9aec42748867";
const expectedTailadminCommit = "d3526b35fb7e579a4585129fe6eaa47f54ec9a0b";
const expectedNextlyPatchSha256 = "b4442fa5aa9515b4637bda41da8009d26c1c9976900e50d1fcf66818eb423383";

async function git(args, cwd) {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function cloneFixedFixture(source, destination, commit) {
  await git(["clone", "--shared", "--no-checkout", source, destination], workspaceRoot);
  await git(["checkout", "--detach", commit], destination);
  const head = await git(["rev-parse", "HEAD"], destination);
  if (head !== commit) throw new Error(`Expected ${commit}, received ${head} at ${destination}`);
}

try {
  const nextlyPatchSha256 = createHash("sha256")
    .update(await readFile(nextlyPatch))
    .digest("hex");
  if (nextlyPatchSha256 !== expectedNextlyPatchSha256) {
    throw new Error(
      `Nextly patch SHA256 drifted: expected ${expectedNextlyPatchSha256}, received ${nextlyPatchSha256}`,
    );
  }

  const nextlyCopy = resolve(tempRoot, "nextly-template");
  const tailadminCopy = resolve(tempRoot, "tailadmin-nextjs");
  await cloneFixedFixture(nextlyRoot, nextlyCopy, expectedNextlyCommit);
  await cloneFixedFixture(tailadminRoot, tailadminCopy, expectedTailadminCommit);

  await git(["apply", "--check", nextlyPatch], nextlyCopy);
  await git(["apply", nextlyPatch], nextlyCopy);

  const nextlyStatus = await git(["status", "--porcelain"], nextlyCopy);
  const nextlyHero = await readFile(resolve(nextlyCopy, "src/components/Hero.tsx"), "utf8");
  const expectedRoutes = [
    "src/app/blog/[slug]/page.tsx",
    "src/app/blog/article-demo/page.tsx",
    "src/app/blog/page.tsx",
    "src/app/company/page.tsx",
    "src/app/features/page.tsx",
    "src/app/pricing/page.tsx",
    "src/app/product/page.tsx",
  ];
  for (const route of expectedRoutes) {
    await readFile(resolve(nextlyCopy, route), "utf8");
  }
  if (
    !nextlyStatus.includes("src/components/Hero.tsx")
    || !nextlyHero.includes("text-xl font-medium")
    || !nextlyHero.includes("rounded-xl")
    || nextlyHero.includes("pl-8 2xl:pr-8")
  ) {
    throw new Error("Nextly public patch does not match the declared portable regression baseline.");
  }

  const tailadminStatus = await git(["status", "--porcelain"], tailadminCopy);
  const tailadminMetrics = await readFile(
    resolve(tailadminCopy, "src/components/ecommerce/EcommerceMetrics.tsx"),
    "utf8",
  );
  if (tailadminStatus || !tailadminMetrics.includes("5,359")) {
    throw new Error("TailAdmin portable regression baseline must remain the clean pinned upstream source.");
  }

  const [nextlyLocalStatus, tailadminLocalStatus] = await Promise.all([
    git(["status", "--porcelain"], nextlyRoot),
    git(["status", "--porcelain"], tailadminRoot),
  ]);

  process.stdout.write(`${JSON.stringify({
    ok: true,
    nextly: {
      commit: expectedNextlyCommit,
      patchApplies: true,
      patchSha256: nextlyPatchSha256,
      addedRoutes: expectedRoutes.length,
      callerWorkingTreeEntries: nextlyLocalStatus.split("\n").filter(Boolean).length,
    },
    tailadmin: {
      commit: expectedTailadminCommit,
      portableBaseline: "clean-upstream",
      callerWorkingTreeEntries: tailadminLocalStatus.split("\n").filter(Boolean).length,
    },
  }, null, 2)}\n`);
} finally {
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
