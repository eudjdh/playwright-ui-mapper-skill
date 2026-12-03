import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { selectAffected } from "../scripts/affected.mjs";
import { buildCoverage, formatCoverageReport } from "../scripts/coverage.mjs";
import { generate } from "../scripts/generate-spec.mjs";
import { classifyFailure, detectFlaky, grepPatternForFlows } from "../scripts/run.mjs";
import { validateFlowValue } from "../scripts/validate-assets.mjs";

function pageMap(flowIds) {
  return `schemaVersion: 1
page:
  id: workspace
  route: /workspace
  safety: read-only
signature:
  landmarks:
    - strategy: role
      role: main
elements:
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
${flowIds.map((id) => `      - ${id}`).join("\n")}
`;
}

const RICH_FLOW = `schemaVersion: 1
id: rich
title: Rich assertions
safety: read-only
pages:
  - workspace
covers:
  - TC-VER-001
  - TC-VER-002
tags:
  - smoke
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
      - type: screenshot
        name: workspace
        maxDiffPixelRatio: 0.01
      - type: a11y
        impact: serious
        ignore:
          - color-contrast
      - type: performance
        metric: ttfb
        max: 800
  - id: probe
    page: workspace
    action: raw
    code: |
      const title = await page.title();
      expect(title).toContain("Workspace");
    expect:
      - type: visible
        target: workspace-heading
`;

const MATRIX_FLOW = `schemaVersion: 1
id: matrix
title: Search {{name}}
safety: read-only
pages:
  - workspace
matrix:
  - name: alpha
    count: 1
  - name: beta
    count: 2
authentication:
  mode: none
steps:
  - id: open
    page: workspace
    action: goto
    route: /search?q={{name}}
    expect:
      - type: count
        target: workspace-heading
        value: "{{count}}"
`;

async function project(flows) {
  const root = await mkdtemp(join(tmpdir(), "ui-mapper-feature-"));
  await mkdir(join(root, "e2e/page-maps"), { recursive: true });
  await mkdir(join(root, "e2e/flows"), { recursive: true });
  await writeFile(
    join(root, "e2e/page-maps/workspace.page.yaml"),
    pageMap(Object.keys(flows)),
  );
  for (const [name, source] of Object.entries(flows)) {
    await writeFile(join(root, `e2e/flows/${name}.flow.yaml`), source);
  }
  return root;
}

test("screenshot, a11y and performance assertions render their runtime helpers", async () => {
  const root = await project({ rich: RICH_FLOW });
  try {
    const result = await generate({ root });
    assert.deepEqual(result.errors, []);
    const spec = await readFile(join(root, "e2e/tests/rich.spec.ts"), "utf8");
    assert.match(spec, /toHaveScreenshot\("workspace\.png", \{ maxDiffPixelRatio: 0\.01 \}\)/);
    assert.match(spec, /scanA11y\(page, \{ impact: "serious", ignore: \["color-contrast"\] \}\)/);
    assert.match(spec, /expectNavigationTiming\(page, "ttfb", 800\)/);
    assert.match(spec, /import \{ expect, test, scanA11y, expectNavigationTiming \}/);
    assert.match(spec, /\/\/ covers: TC-VER-001, TC-VER-002/);
    assert.match(spec, /\/\/ tags: smoke/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("raw steps keep their code and are indented inside the step", async () => {
  const root = await project({ rich: RICH_FLOW });
  try {
    await generate({ root });
    const spec = await readFile(join(root, "e2e/tests/rich.spec.ts"), "utf8");
    assert.match(spec, /^\s+const title = await page\.title\(\);$/m);
    assert.match(spec, /^\s+expect\(title\)\.toContain\("Workspace"\);$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a matrix expands into one test per row with substituted values", async () => {
  const root = await project({ matrix: MATRIX_FLOW });
  try {
    const result = await generate({ root });
    assert.deepEqual(result.errors, []);
    const spec = await readFile(join(root, "e2e/tests/matrix.spec.ts"), "utf8");
    assert.match(spec, /test\("Search alpha \[1\/2: count=1, name=alpha\]"/);
    assert.match(spec, /test\("Search beta \[2\/2: count=2, name=beta\]"/);
    assert.match(spec, /page\.goto\("\/search\?q=alpha"\)/);
    assert.match(spec, /toHaveCount\(2\)/);
    assert.match(spec, /\/\/ matrix: 2 case\(s\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validation rejects malformed covers, matrix tokens, and new assertion operands", () => {
  const base = {
    schemaVersion: 1,
    id: "bad",
    title: "Bad flow",
    safety: "read-only",
    pages: ["workspace"],
    authentication: { mode: "none" },
  };
  const step = (extra) => ({
    id: "open",
    page: "workspace",
    action: "goto",
    route: "/workspace",
    expect: [{ type: "visible", target: "workspace-heading" }],
    ...extra,
  });

  const badCovers = validateFlowValue("f.yaml", {
    ...base,
    covers: ["VER-001"],
    steps: [step()],
  });
  assert.ok(badCovers.some((error) => error.includes("is not a TC/IT/SEC/PERF case id")));

  const badToken = validateFlowValue("f.yaml", {
    ...base,
    steps: [step({ route: "/{{missing}}" })],
  });
  assert.ok(badToken.some((error) => error.includes("declares no matrix")));

  const badRaw = validateFlowValue("f.yaml", {
    ...base,
    steps: [{ id: "raw-step", page: "workspace", action: "raw", expect: [] }],
  });
  assert.ok(badRaw.some((error) => error.includes("requires code")));

  const badScreenshot = validateFlowValue("f.yaml", {
    ...base,
    steps: [step({ expect: [{ type: "screenshot" }] })],
  });
  assert.ok(badScreenshot.some((error) => error.includes("screenshot assertion") && error.includes("name")));

  const badPerformance = validateFlowValue("f.yaml", {
    ...base,
    steps: [step({ expect: [{ type: "performance", metric: "ttfb" }] })],
  });
  assert.ok(badPerformance.some((error) => error.includes("positive max")));
});

test("coverage reports claimed ids, module counts, and duplicates", () => {
  const assetSet = {
    maps: [{ file: "workspace.page.yaml", map: { page: { id: "workspace" }, elements: [] } }],
    flows: [
      { file: "rich.flow.yaml", flow: { id: "rich", title: "Rich", covers: ["TC-VER-001", "TC-VER-002"], steps: [{}], pages: ["workspace"] } },
      { file: "other.flow.yaml", flow: { id: "other", title: "Other", covers: ["TC-VER-001", "IT-REQ-007"], steps: [{}], pages: ["workspace"] } },
      { file: "bare.flow.yaml", flow: { id: "bare", title: "Bare", steps: [{}], pages: ["workspace"] } },
    ],
  };
  const coverage = buildCoverage(assetSet);
  assert.equal(coverage.flows, 3);
  assert.equal(coverage.flowsWithCovers, 2);
  assert.deepEqual(coverage.flowsWithoutCovers, ["bare"]);
  assert.equal(coverage.coveredCaseIds, 3);
  assert.deepEqual(coverage.duplicates.map((entry) => entry.caseId), ["TC-VER-001"]);
  assert.deepEqual(coverage.modules, { REQ: 1, VER: 2 });
  const report = formatCoverageReport(coverage);
  assert.match(report, /flows with covers: \*\*2\*\*/);
  assert.match(report, /TC-VER-001: rich, other/);
});

test("affected maps changed page maps to every dependent flow", () => {
  const assetSet = {
    maps: [{ file: "workspace.page.yaml", map: { page: { id: "workspace" } } }],
    flows: [
      { file: "rich.flow.yaml", flow: { id: "rich", pages: ["workspace"] } },
      { file: "other.flow.yaml", flow: { id: "other", pages: ["workspace"] } },
      { file: "solo.flow.yaml", flow: { id: "solo", pages: ["elsewhere"] } },
    ],
  };
  const byPageMap = selectAffected(assetSet, ["e2e/page-maps/workspace.page.yaml"]);
  assert.deepEqual(byPageMap.affectedFlows, ["other", "rich"]);
  assert.deepEqual(byPageMap.changedPages, ["workspace"]);

  const byFlow = selectAffected(assetSet, ["e2e/flows/solo.flow.yaml", "README.md"]);
  assert.deepEqual(byFlow.affectedFlows, ["solo"]);
  assert.deepEqual(byFlow.unmatched, ["README.md"]);
});

test("failures are attributed to an owner", () => {
  assert.equal(
    classifyFailure("Error: strict mode violation: getByRole('button') resolved to 3 elements"),
    "selector-drift",
  );
  assert.equal(
    classifyFailure("Locator: getByRole('button')\nError: element(s) not found."),
    "selector-drift",
  );
  assert.equal(
    classifyFailure("net::ERR_CONNECTION_REFUSED at http://localhost:3000"),
    "environment",
  );
  assert.equal(
    classifyFailure("expect(locator).toHaveText(expected) failed\nExpected string: \"A\"\nReceived string: \"B\""),
    "product-regression",
  );
  assert.equal(classifyFailure("Timeout 30000ms exceeded."), "environment");
  assert.equal(classifyFailure(""), "unknown");
});

test("flaky titles are separated from clean failures", () => {
  const tests = [
    { title: "stable", ok: true },
    { title: "flaky", ok: true },
    { title: "flaky", ok: false },
    { title: "broken", ok: false },
    { title: "broken", ok: false },
  ];
  const flaky = detectFlaky(tests);
  assert.deepEqual(flaky, [{ title: "flaky", runs: 2, passed: 1, failed: 1 }]);
});

test("flow ids become an escaped grep pattern for incremental runs", () => {
  const assetSet = {
    flows: [
      { flow: { id: "open", title: "Open (workspace)" } },
      { flow: { id: "close", title: "Close" } },
    ],
  };
  assert.equal(grepPatternForFlows(assetSet, "open"), "Open \\(workspace\\)");
  assert.equal(grepPatternForFlows(assetSet, "open, close"), "Open \\(workspace\\)|Close");
  assert.throws(() => grepPatternForFlows(assetSet, "missing"), /Unknown flow id/);
});
