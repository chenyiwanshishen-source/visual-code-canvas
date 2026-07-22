import {
  BOUNDARY_RESULTS,
  CAPABILITY_FAMILY_REGISTRY,
  buildPropertyCoverageReport,
  createBoundaryDecision,
  createDirectBoundaryDecision,
  createEditContext,
  createReadOnlyReason,
  publicPropertyProtocol,
} from "../browser/lib/property-protocol.mjs";
import { parseLiveSourceModel } from "../browser/lib/source-model.mjs";

const evidenceKeys = [
  "identityEvidence",
  "propertyEvidence",
  "provenanceEvidence",
  "ownershipEvidence",
  "adapterEvidence",
  "contextEvidence",
  "transactionEvidence",
];

let rejectedUnverifiedDirect = false;
try {
  createBoundaryDecision({ editable: true });
} catch {
  rejectedUnverifiedDirect = true;
}
if (!rejectedUnverifiedDirect) {
  throw new Error("DIRECT decisions must reject missing proof records.");
}

let rejectedInvalidEvidenceType = false;
try {
  createDirectBoundaryDecision({
    property: "paddingTop",
    definitionId: "box.paddingTop",
    elementId: "fixture:element",
    sourceId: "fixture:source",
    sourcePath: "src/Fixture.tsx",
    sourceKind: "tailwind-static-class",
    sourceAdapter: "tailwind-static-class",
    sourceHash: "fixture-hash",
    locatorFingerprint: "fixture-locator",
    mappingRevision: "0",
    context: createEditContext(),
  });
} catch {
  rejectedInvalidEvidenceType = true;
}
if (!rejectedInvalidEvidenceType) {
  throw new Error("DIRECT decisions must reject incorrectly typed proven evidence.");
}

const direct = createDirectBoundaryDecision({
  property: "paddingTop",
  definitionId: "box.paddingTop",
  elementId: "fixture:element",
  sourceId: "fixture:source",
  sourcePath: "src/Fixture.tsx",
  sourceKind: "tailwind-static-class",
  sourceAdapter: "tailwind-static-class",
  sourceHash: "fixture-hash",
  locatorFingerprint: "fixture-locator",
  mappingRevision: 0,
  context: createEditContext(),
});
if (
  direct.result !== "DIRECT"
  || direct.gapFamily !== null
  || direct.safetyCode !== null
  || evidenceKeys.some((key) => direct.evidence[key]?.status !== "proven")
) {
  throw new Error("DIRECT decisions must carry seven complete proof records.");
}

const boundaryCases = [
  ["AMBIGUOUS_SOURCE", "SAFETY_BLOCKED", "runtime-identity", "IDENTITY_NOT_UNIQUE"],
  ["STALE_MAPPING", "RETRYABLE_CONFLICT", "transaction-safety", null],
  ["SOURCE_HASH_CONFLICT", "RETRYABLE_CONFLICT", "transaction-safety", null],
  ["DYNAMIC_EXPRESSION", "UNSUPPORTED", "style-representation", null],
  ["UNSUPPORTED_ADAPTER", "UNSUPPORTED", "property-creation-conflict", null],
  ["MISSING_COMPONENT_SCHEMA", "UNSUPPORTED", "instance-isolation", null],
  ["HIGH_IMPACT_CONFIRMATION_REQUIRED", "MODE_REQUIRED", "cascade-context", null],
  ["THIRD_PARTY_SOURCE", "SAFETY_BLOCKED", "project-ownership", "THIRD_PARTY_NOT_OWNED"],
  ["GENERATED_SOURCE", "SAFETY_BLOCKED", "project-ownership", "GENERATED_SOURCE_PROTECTED"],
  ["RUNTIME_ONLY_VALUE", "SAFETY_BLOCKED", "value-provenance", "NO_PROJECT_SOURCE_OWNER"],
  ["INHERITED_WITHOUT_OWNER", "SAFETY_BLOCKED", "cascade-context", "INHERITED_OWNER_NOT_UNIQUE"],
];

for (const [code, result, gapFamily, safetyCode] of boundaryCases) {
  const decision = createBoundaryDecision({ reason: createReadOnlyReason(code) });
  const failedEvidence = evidenceKeys.filter((key) => decision.evidence[key].status === "failed");
  if (
    decision.result !== result
    || decision.gapFamily !== gapFamily
    || decision.safetyCode !== safetyCode
    || failedEvidence.length !== 1
  ) {
    throw new Error(`${code} did not produce one stable deterministic boundary failure.`);
  }
}

for (const gapFamily of ["element-semantics", "special-element-resource"]) {
  const decision = createBoundaryDecision({
    reason: createReadOnlyReason("UNSUPPORTED_ADAPTER", undefined, { gapFamily }),
  });
  if (decision.result !== "UNSUPPORTED" || decision.gapFamily !== gapFamily) {
    throw new Error(`${gapFamily} did not produce an explicit non-DIRECT fixture.`);
  }
}

const protocol = publicPropertyProtocol();
const serializedProtocol = JSON.stringify(protocol);
if (
  BOUNDARY_RESULTS.length !== 5
  || new Set(BOUNDARY_RESULTS).size !== 5
  || CAPABILITY_FAMILY_REGISTRY.length !== 10
  || new Set(CAPABILITY_FAMILY_REGISTRY.map((family) => family.id)).size !== 10
  || protocol.schemas.DeterministicBoundaryDecision !== "DeterministicBoundaryDecision/v1"
  || protocol.schemas.BoundaryEvidence !== "BoundaryEvidence/v1"
  || serializedProtocol.includes("requiresCodex")
  || serializedProtocol.includes("HANDOFF_CODEX")
  || serializedProtocol.includes("L4-codex")
) {
  throw new Error("The public protocol still exposes the removed model-routing capability system.");
}

const source = `const items = [{ label: "One" }, { label: "Two" }];
export function BoundaryFixture({ className, href }) {
  return <>
    <div className="p-4 dark:lg:hover:p-6">Static</div>
    <div className={className}>Dynamic</div>
    <a href={href}>Link</a>
    <input className="p-2" />
    <svg className="h-4 w-4"><path d="M0 0h1v1z" /></svg>
    <iframe className="h-20 w-20" src="about:blank" />
    {items.map((item) => <span className="text-sm">{item.label}</span>)}
  </>;
}`;
const model = parseLiveSourceModel(source, { relativePath: "src/BoundaryFixture.tsx" });
const coverage = buildPropertyCoverageReport({ mode: "live", elements: model.elements, fileCount: 1 });
const propertyDecisionCount = Object.values(coverage.boundary.propertyResults)
  .reduce((sum, count) => sum + count, 0);
const familyGapCount = Object.values(coverage.boundary.familyCounts)
  .reduce((sum, family) => sum + family.gapCount, 0);
const nonDirectPropertyCount = Object.entries(coverage.boundary.propertyResults)
  .filter(([result]) => result !== "DIRECT")
  .reduce((sum, [, count]) => sum + count, 0);
if (
  coverage.boundary.protocol !== "DeterministicBoundaryDecision/v1"
  || coverage.boundary.evidenceProtocol !== "BoundaryEvidence/v1"
  || coverage.boundary.supportUnits.length === 0
  || Object.keys(coverage.boundary.familyCounts).length !== 10
  || !coverage.boundary.supportUnits.some((unit) => unit.status === "supported")
  || !coverage.boundary.supportUnits.some((unit) => unit.status === "unsupported" || unit.status === "blocked")
  || propertyDecisionCount !== coverage.totals.readablePropertyCount
  || familyGapCount !== nonDirectPropertyCount
) {
  throw new Error("Boundary coverage did not produce finite multi-axis support units.");
}

for (const family of CAPABILITY_FAMILY_REGISTRY) {
  if (!coverage.boundary.familyCounts[family.id]) {
    throw new Error(`Coverage omitted capability family ${family.id}.`);
  }
}

process.stdout.write(`${JSON.stringify({
  ok: true,
  protocolVersion: protocol.version,
  boundaryResults: BOUNDARY_RESULTS,
  capabilityFamilies: CAPABILITY_FAMILY_REGISTRY.map((family) => family.id),
  supportUnitCount: coverage.boundary.supportUnits.length,
}, null, 2)}\n`);
