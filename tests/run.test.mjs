import assert from "node:assert/strict";
import test from "node:test";

import {
  collectTests,
  enrichFailures,
  failedStepMarkers,
  suggestAllowRules,
  verdictFor,
  warningAnnotations,
} from "../scripts/run.mjs";

function reportWith({ status = "expected", steps = [], annotations = [] } = {}) {
  return {
    suites: [
      {
        specs: [
          {
            title: "Open the workspace",
            file: "e2e/tests/open-workspace.spec.ts",
            tests: [
              {
                status,
                annotations,
                results: [
                  {
                    status: status === "expected" ? "passed" : "failed",
                    duration: 120,
                    steps,
                    attachments: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

const failingStep = {
  title: '[open-workspace/open] goto /workspace',
  status: "failed",
  error: { message: "boom" },
  steps: [
    {
      title: '[open-workspace/open] nested',
      status: "failed",
      error: { message: "nested boom" },
      steps: [],
    },
  ],
};

test("test results are flattened with retries and durations", () => {
  const tests = collectTests(reportWith());
  assert.equal(tests.length, 1);
  assert.equal(tests[0].ok, true);
  assert.equal(tests[0].retries, 0);
  assert.equal(tests[0].durationMs, 120);
});

test("failed step markers resolve to flow and step ids", () => {
  const tests = collectTests(reportWith({ status: "unexpected", steps: [failingStep] }));
  const failures = failedStepMarkers(tests);
  assert.equal(failures.length, 2);
  assert.equal(failures[0].flowId, "open-workspace");
  assert.equal(failures[0].stepId, "open");
});

test("verdict distinguishes fail, warn, and pass", () => {
  assert.equal(verdictFor(collectTests(reportWith())), "pass");
  assert.equal(
    verdictFor(collectTests(reportWith({ status: "unexpected", steps: [failingStep] }))),
    "fail",
  );
  const warned = reportWith({
    annotations: [{ type: "ui-mapper-warning", description: "[console] deprecated API" }],
  });
  assert.equal(verdictFor(collectTests(warned)), "warn");
  assert.equal(warningAnnotations(collectTests(warned)).length, 1);
});

test("failures are enriched with page, element, and action", () => {
  const assetSet = {
    flows: [
      {
        flow: {
          id: "open-workspace",
          steps: [{ id: "open", page: "workspace", action: "goto", route: "/workspace" }],
          cleanup: [],
        },
      },
    ],
  };
  const enriched = enrichFailures(
    [{ flowId: "open-workspace", stepId: "open", title: "t", error: "boom" }],
    assetSet,
  );
  assert.equal(enriched[0].resolved, true);
  assert.equal(enriched[0].pageId, "workspace");
  assert.equal(enriched[0].elementId, null);
  assert.equal(enriched[0].route, "/workspace");

  const unresolved = enrichFailures(
    [{ flowId: "gone", stepId: "gone", title: "t", error: "boom" }],
    assetSet,
  );
  assert.equal(unresolved[0].resolved, false);
});

test("allow suggestions are narrow and never catch-all", () => {
  const tests = collectTests(reportWith({
    status: "unexpected",
    steps: [{
      title: '[open-workspace/open] goto /workspace',
      status: "failed",
      error: {
        message: "New browser diagnostics:\n  - [console] Failed to load resource: favicon\n  - [request] 404 GET https://example.test/font.woff2",
      },
      steps: [],
    }],
  }));
  const rules = suggestAllowRules(tests);
  assert.equal(rules.length, 2);
  assert.equal(rules[0].kind, "console");
  assert.match(rules[0].pattern, /favicon/);
  assert.equal(rules[1].kind, "request");
  assert.equal(rules[1].status, 404);
  assert.ok(rules.every((rule) => rule.pattern !== ".*"));
});
