import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { diffPageMaps } from "../scripts/diff-page-map.mjs";
import { validateAssetPaths } from "../scripts/validate-assets.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXAMPLE_MAP = resolve(
  ROOT,
  "examples/read-only-workspace/e2e/page-maps/workspace.page.yaml",
);
const EXAMPLE_FLOW = resolve(
  ROOT,
  "examples/read-only-workspace/e2e/flows/login-workspace.flow.yaml",
);
const EXAMPLE_DRIFT_REPORT = resolve(
  ROOT,
  "examples/read-only-workspace/e2e/reports/workspace.drift-report.json",
);

test("example assets validate", async () => {
  const errors = await validateAssetPaths({
    pageMaps: [EXAMPLE_MAP],
    flows: [EXAMPLE_FLOW],
    driftReports: [EXAMPLE_DRIFT_REPORT],
  });
  assert.deepEqual(errors, []);
});

test("removing a referenced element requires review", () => {
  const baseline = mapWith(element("review-navigation", {
    required: true,
    requiredBy: ["login-workspace"],
  }));
  const report = diffPageMaps(baseline, mapWith(), [flowTargeting("review-navigation")]);

  assert.equal(report.verdict, "review-required");
  assert.equal(report.summary.reviewRequired, 1);
  assert.deepEqual(report.affectedFlows, ["login-workspace"]);
});

test("an unrelated new element is a safe update", () => {
  const baseline = mapWith();
  const observed = mapWith(element("help-link"));
  const report = diffPageMaps(baseline, observed);

  assert.equal(report.verdict, "safe-update");
  assert.equal(report.changes[0].impact, "informational");
});

test("locator drift on an unreferenced element is a safe update", () => {
  const before = element("help-link");
  const after = structuredClone(before);
  after.locator.name = "Help center";
  const report = diffPageMaps(mapWith(before), mapWith(after));

  assert.equal(report.verdict, "safe-update");
  assert.equal(report.changes[0].kind, "locator-changed");
});

test("unconfirmed locator drift on a used element requires review", () => {
  const before = element("review-navigation", {
    requiredBy: ["login-workspace"],
  });
  const after = structuredClone(before);
  after.locator.name = "Maybe review";
  const report = diffPageMaps(
    mapWith(before),
    mapWith(after),
    [flowTargeting("review-navigation")],
  );

  assert.equal(report.verdict, "review-required");
});

test("page signature changes require review", () => {
  const baseline = mapWith();
  const observed = mapWith();
  observed.signature.landmarks = [];

  const report = diffPageMaps(baseline, observed);
  assert.equal(report.verdict, "review-required");
  assert.equal(report.changes[0].kind, "page-signature-changed");
});

test("additional landmarks are additive observations, not identity changes", () => {
  const baseline = mapWith();
  const observed = mapWith();
  observed.signature.landmarks.push({
    strategy: "role",
    role: "navigation",
    name: "Primary",
    unique: true,
  });

  const report = diffPageMaps(baseline, observed);
  assert.equal(report.verdict, "no-drift");
  assert.equal(report.changes.length, 0);
});

test("weakening a required element requires review", () => {
  const before = element("review-navigation", {
    required: true,
    requiredBy: ["login-workspace"],
  });
  const after = element("review-navigation");

  const report = diffPageMaps(mapWith(before), mapWith(after));
  assert.equal(report.verdict, "review-required");
  assert.equal(report.changes[0].kind, "requirement-changed");
});

test("page safety and visibility variant changes require review", () => {
  const baseline = mapWith(element("create-record"));
  baseline.variants = [{
    id: "viewer-role",
    condition: "viewer",
    visibilityOverrides: [{ element: "create-record", visible: false }],
  }];
  const observed = structuredClone(baseline);
  observed.page.safety = "write";
  observed.variants[0].visibilityOverrides[0].visible = true;

  const report = diffPageMaps(baseline, observed);
  assert.equal(report.verdict, "review-required");
  assert.deepEqual(report.changes.map((item) => item.kind), [
    "page-safety-changed",
    "variants-changed",
  ]);
});

test("page-level drift lists every affected page flow", () => {
  const baseline = mapWith();
  const observed = mapWith();
  observed.page.safety = "write";

  const report = diffPageMaps(baseline, observed, [flowTargeting(null)]);
  assert.deepEqual(report.affectedFlows, ["login-workspace"]);
});

test("malformed flow operands and authentication are rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ui-mapper-"));
  const mapPath = join(directory, "map.json");
  const flowPath = join(directory, "flow.json");
  const map = mapWith(element("email-input", {
    requiredBy: ["bad-flow"],
    safety: "read-only",
  }));
  const flow = {
    schemaVersion: 1,
    id: "bad-flow",
    title: "Bad flow",
    safety: "read-only",
    pages: ["workspace"],
    authentication: { mode: "form-env" },
    steps: [{
      id: "fill-email",
      page: "workspace",
      action: "fill",
      target: "email-input",
      expect: [{ type: "visible" }],
    }],
  };
  try {
    await writeFile(mapPath, JSON.stringify(map));
    await writeFile(flowPath, JSON.stringify(flow));
    const errors = await validateAssetPaths({
      pageMaps: [mapPath],
      flows: [flowPath],
      driftReports: [],
    });
    assert(errors.some((error) => error.includes("requires value")));
    assert(errors.some((error) => error.includes("requires target")));
    assert(errors.some((error) => error.includes("requires usernameEnv")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function mapWith(...elements) {
  return {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace", safety: "read-only" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements,
  };
}

function element(id, overrides = {}) {
  return {
    id,
    intent: `Intent for ${id}`,
    locator: {
      strategy: "role",
      role: "link",
      name: id,
      exact: true,
    },
    safety: "navigation",
    ...overrides,
  };
}

function flowTargeting(target) {
  return {
    schemaVersion: 1,
    id: "login-workspace",
    title: "Example",
    safety: "read-only",
    pages: ["workspace"],
    authentication: { mode: "none" },
    steps: [{
      id: "observe-target",
      page: "workspace",
      action: "observe",
      ...(target ? { target } : {}),
      expect: target ? [{ type: "visible", target }] : [{ type: "no-page-errors" }],
    }],
  };
}
