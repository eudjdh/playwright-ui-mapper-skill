import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { globalChange, selectAffected } from "../scripts/affected.mjs";
import { authStateStatus, orphanPageMaps } from "../scripts/doctor.mjs";
import { generate, missingRuntimeExports, runtimeExports } from "../scripts/generate-spec.mjs";
import { buildDraftFlow } from "../scripts/observe.mjs";
import { buildReports } from "../scripts/reconcile.mjs";
import { enrichFailures, parseArgs as runArgs } from "../scripts/run.mjs";
import { validateAssetPaths } from "../scripts/validate-assets.mjs";

const NAV_MAP = `schemaVersion: 1
page:
  id: nav
  route: /nav
  safety: read-only
signature:
  landmarks:
    - strategy: role
      role: navigation
elements:
  - id: nav-home
    intent: Shared home link
    locator:
      strategy: role
      role: link
      name: Home
      exact: true
      unique: true
    safety: read-only
    required: true
    requiredBy:
      - inherits-flow
`;

function workspaceMap(inherits = "nav", extra = "") {
  return `schemaVersion: 1
page:
  id: workspace
  route: /workspace
  safety: read-only
signature:
  landmarks:
    - strategy: role
      role: main
${inherits ? `inherits:\n  - ${inherits}\n` : ""}elements:
  - id: workspace-heading
    intent: Identify the workspace
    locator:
      strategy: role
      role: heading
      name: Workspace
      exact: true
      unique: true
    safety: read-only
    required: true
    requiredBy:
      - inherits-flow
${extra}`;
}

const FLOW = `schemaVersion: 1
id: inherits-flow
title: Open workspace through the shared nav
safety: read-only
pages:
  - workspace
authentication:
  mode: none
steps:
  - id: open
    page: workspace
    action: goto
    route: /workspace
    expect:
      - type: visible
        target: workspace-heading
      - type: visible
        target: nav-home
`;

async function project(maps, flows) {
  const root = await mkdtemp(join(tmpdir(), "ui-mapper-adv-"));
  await mkdir(join(root, "e2e/page-maps"), { recursive: true });
  await mkdir(join(root, "e2e/flows"), { recursive: true });
  for (const [name, source] of Object.entries(maps)) {
    await writeFile(join(root, `e2e/page-maps/${name}.page.yaml`), source);
  }
  for (const [name, source] of Object.entries(flows)) {
    await writeFile(join(root, `e2e/flows/${name}.flow.yaml`), source);
  }
  return root;
}

test("a flow can target elements inherited from another page map", async () => {
  const root = await project({ nav: NAV_MAP, workspace: workspaceMap() }, { "inherits-flow": FLOW });
  try {
    const result = await generate({ root });
    assert.deepEqual(result.errors, []);
    const spec = await readFile(join(root, "e2e/tests/inherits-flow.spec.ts"), "utf8");
    assert.match(spec, /getByRole\("link", \{ name: "Home", exact: true \}\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inheritance rejects unknown parents, cycles, and shadowed ids", async () => {
  const root = await mkdtemp(join(tmpdir(), "ui-mapper-adv-"));
  try {
    await mkdir(join(root, "e2e/page-maps"), { recursive: true });
    await mkdir(join(root, "e2e/flows"), { recursive: true });

    const unknown = join(root, "e2e/page-maps/unknown.page.yaml");
    await writeFile(unknown, workspaceMap("completely-missing"));
    const unknownErrors = await validateAssetPaths({ pageMaps: [unknown], flows: [] });
    assert.ok(unknownErrors.some((error) => error.includes("inherits unknown page map")));

    const cyclicA = join(root, "e2e/page-maps/cyclic-a.page.yaml");
    const cyclicB = join(root, "e2e/page-maps/cyclic-b.page.yaml");
    await writeFile(cyclicA, workspaceMap("cyclic-b").replace("id: workspace", "id: cyclic-a"));
    await writeFile(cyclicB, workspaceMap("cyclic-a").replace("id: workspace", "id: cyclic-b"));
    const cycleErrors = await validateAssetPaths({ pageMaps: [cyclicA, cyclicB], flows: [] });
    assert.ok(cycleErrors.some((error) => error.includes("inherits cycle")));

    const navPath = join(root, "e2e/page-maps/nav.page.yaml");
    await writeFile(navPath, NAV_MAP);
    const shadowing = join(root, "e2e/page-maps/workspace.page.yaml");
    await writeFile(shadowing, workspaceMap("nav").replace(
      'elements:\n  - id: workspace-heading',
      'elements:\n  - id: nav-home\n    intent: Shadowed copy\n    locator:\n      strategy: role\n      role: link\n      name: Home\n      exact: true\n      unique: true\n    safety: read-only\n  - id: workspace-heading',
    ));
    const shadowErrors = await validateAssetPaths({ pageMaps: [navPath, shadowing], flows: [] });
    assert.ok(shadowErrors.some((error) => error.includes("is declared by both this map and inherited 'nav'")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a draft flow prefers a heading and falls back to diagnostics", () => {
  const withHeading = buildDraftFlow({
    flowId: "open-workspace",
    pageId: "workspace",
    route: "/workspace",
    title: "Workspace",
    inventory: {
      elements: [
        { id: "nav-home", locator: { strategy: "role", role: "link", unique: true } },
        { id: "workspace-heading", locator: { strategy: "role", role: "heading", unique: true } },
      ],
    },
  });
  assert.equal(withHeading.id, "open-workspace");
  assert.deepEqual(withHeading.pages, ["workspace"]);
  assert.equal(withHeading.steps[0].route, "/workspace");
  assert.deepEqual(withHeading.steps[0].expect, [{ type: "visible", target: "workspace-heading" }]);

  const empty = buildDraftFlow({
    flowId: "bare",
    pageId: "workspace",
    route: "/workspace",
    inventory: { elements: [{ id: "x", locator: { unique: false } }] },
  });
  assert.deepEqual(empty.steps[0].expect, [
    { type: "no-page-errors" },
    { type: "no-console-errors" },
  ]);

  assert.throws(() => buildDraftFlow({ flowId: "Bad_Id", pageId: "w", route: "/", inventory: { elements: [] } }),
    /kebab-case/);
});

test("ambiguous drift carries candidates and a suggestion", () => {
  const reports = buildReports({
    pages: ["workspace"],
    alignmentByPage: new Map([["workspace", {
      aligned: [{
        elementId: "save",
        observedId: "save-button",
        confidence: 0.62,
        status: "review",
        evidence: "role+label",
      }],
      unmatchedObserved: [{
        observedId: "new-dialog",
        candidates: [
          { elementId: "dialog", confidence: 0.65, evidence: "role" },
          { elementId: "panel", confidence: 0.61, evidence: "landmark" },
        ],
      }],
      unmatchedBaseline: [],
    }]]),
    diffByPage: new Map([["workspace", { changes: [], summary: {} }]]),
    baselineByPage: new Map([["workspace", { elements: [{ id: "save", locator: {} }] }]]),
    flows: [],
  });

  const [ambiguous, unmatched] = reports[0].changes;
  assert.equal(ambiguous.kind, "ambiguous-match");
  assert.equal(ambiguous.candidates[0].elementId, "save");
  assert.match(ambiguous.suggestion, /Confirm that observed 'save-button'/);

  assert.equal(unmatched.kind, "ambiguous-match");
  assert.equal(unmatched.candidates.length, 2);
  assert.match(unmatched.suggestion, /No unique owner for observed 'new-dialog'/);
  assert.equal(reports[0].verdict, "review-required");
});

test("run accepts shard and affected flags", () => {
  const args = runArgs(["--shard", "2/3", "--affected", "--flows", "a,b"]);
  assert.equal(args.shard, "2/3");
  assert.equal(args.affected, true);
  assert.equal(args.flows, "a,b");
});

test("authenticated flows carry a stale-session hint on unresolved targets", () => {
  const assetSet = {
    flows: [{
      flow: {
        id: "secure",
        authentication: { mode: "manual-state", statePathEnv: "STATE" },
        steps: [{ id: "open", page: "p", action: "goto", route: "/p", target: "missing-target" }],
        cleanup: [],
      },
    }],
  };
  const [failure] = enrichFailures(
    [{ flowId: "secure", stepId: "open", title: "[secure/open] goto /p", error: "element(s) not found" }],
    assetSet,
  );
  assert.equal(failure.resolved, true);
  assert.match(failure.hint, /expired storage state/);

  const anonymous = enrichFailures(
    [{ flowId: "secure", stepId: "open", error: "x" }],
    { flows: [{ flow: { id: "secure", authentication: { mode: "none" }, steps: [], cleanup: [] } }] },
  );
  assert.equal(anonymous[0].resolved, false);
});

const MIN_FLOW = `schemaVersion: 1
id: inherits-flow
title: Minimal flow
safety: read-only
pages:
  - workspace
authentication:
  mode: none
steps:
  - id: open
    page: workspace
    action: goto
    route: /workspace
    expect:
      - type: visible
        target: workspace-heading
      - type: no-console-errors
`;

test("a stale vendored runtime fails generation and --update-runtime repairs it", async () => {
  const root = await project({ workspace: workspaceMap(null) }, { "inherits-flow": MIN_FLOW });
  try {
    const first = await generate({ root });
    assert.deepEqual(first.errors, []);
    assert.equal(first.missingSupport, true);

    const supportPath = join(root, "e2e/support/ui-mapper-runtime.ts");
    await writeFile(supportPath, "export const test = 1;\n");

    const checked = await generate({ root, check: true });
    assert.ok(checked.errors.some((error) =>
      error.includes("missing export") && error.includes("expect")));
    assert.equal(checked.runtimeOutdated, true);

    const repaired = await generate({ root, updateRuntime: true });
    assert.deepEqual(repaired.errors, []);
    assert.equal(repaired.supportWritten, true);
    const support = await readFile(supportPath, "utf8");
    assert.match(support, /export async function scanA11y/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runtime export helpers agree on names", () => {
  const source = "export function a() {}\nexport const b = 1;\nexport { c as d };\nexport interface E {}";
  const names = runtimeExports(source);
  for (const name of ["a", "b", "d", "E"]) assert.ok(names.has(name), name);
  assert.deepEqual(missingRuntimeExports(source, new Set(["a", "zzz"])), ["zzz"]);
});

test("doctor classifies storage states and finds orphan page maps", () => {
  const now = Date.UTC(2026, 11, 3);
  const past = Math.floor(now / 1000) - 3600;
  const future = Math.floor(now / 1000) + 3600;

  assert.equal(authStateStatus("not json", now).status, "invalid");
  assert.equal(authStateStatus(JSON.stringify({ cookies: [], origins: [] }), now).status, "unknown");
  assert.equal(
    authStateStatus(JSON.stringify({ cookies: [], origins: [{ origin: "http://x", localStorage: [{ name: "t", value: "1" }] }] }), now).status,
    "origins-only",
  );
  assert.equal(
    authStateStatus(JSON.stringify({ cookies: [{ name: "s", expires: future }] }), now).status,
    "valid",
  );
  assert.equal(
    authStateStatus(JSON.stringify({ cookies: [{ name: "s", expires: past }, { name: "t", expires: past }] }), now).status,
    "expired",
  );
  assert.equal(authStateStatus(JSON.stringify({ cookies: [{ name: "s", expires: -1 }] }), now).status, "session");

  const orphans = orphanPageMaps({
    maps: [{ map: { page: { id: "a" } } }, { map: { page: { id: "b" } } }],
    flows: [{ flow: { pages: ["a"] } }],
  });
  assert.deepEqual(orphans, ["b"]);
});

test("global changes invalidate every flow", () => {
  assert.equal(globalChange("e2e/support/ui-mapper-runtime.ts"), "the vendored runtime changed");
  assert.equal(globalChange("e2e/ui-mapper.json"), "the mapper layout config changed");
  assert.equal(globalChange("e2e/page-maps/a.page.yaml"), null);

  const result = selectAffected(
    { maps: [], flows: [{ flow: { id: "one", pages: [] } }, { flow: { id: "two", pages: [] } }] },
    ["e2e/support/ui-mapper-runtime.ts"],
  );
  assert.equal(result.global, true);
  assert.deepEqual(result.affectedFlows, ["one", "two"]);
});

test("run rejects invalid trace and worker values", () => {
  assert.throws(() => runArgs(["--trace", "sometimes"]), /--trace must be one of/);
  assert.throws(() => runArgs(["--workers", "0"]), /--workers must be a positive integer/);
});
