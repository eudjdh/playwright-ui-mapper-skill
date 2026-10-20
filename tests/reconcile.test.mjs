import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { applySafeChanges } from "../scripts/reconcile.mjs";
import { validatePageMapValue } from "../scripts/validate-assets.mjs";

const SOURCE = `schemaVersion: 1
page:
  id: workspace
  route: /workspace
  safety: read-only
signature:
  landmarks:
    - strategy: role
      role: main
elements:
  - id: main
    intent: Identify the shell
    locator:
      strategy: role
      role: main
      exact: true
    safety: read-only
  - id: primary
    intent: Primary navigation
    locator:
      strategy: role
      role: navigation
      name: Primary
      exact: true
    safety: read-only
  # keep this comment: the review link is required by the flow
  - id: review-navigation
    intent: Navigate to the review queue
    locator:
      strategy: role
      role: link
      name: Review
      exact: true
    landmark: main
    safety: navigation
    required: true
    requiredBy:
      - open-workspace
  - id: obsolete-widget
    intent: Render the obsolete widget
    locator:
      strategy: role
      role: button
      name: Old
    safety: read-only
`;

function observed(elements) {
  return {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace", safety: "read-only" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements,
  };
}

const reviewElement = {
  id: "review-navigation",
  intent: "Different intent written by an observation",
  locator: { strategy: "role", role: "link", name: "Review queue", exact: true, unique: true },
  landmark: "primary",
  safety: "navigation",
  actions: ["click"],
  required: true,
  requiredBy: ["open-workspace"],
};

test("safe changes update locators and landmarks without touching intent", () => {
  const result = applySafeChanges({
    source: SOURCE,
    pageId: "workspace",
    observed: observed([reviewElement]),
    report: {
      changes: [{
        kind: "locator-changed",
        elementId: "review-navigation",
        impact: "safe-structural",
      }, {
        kind: "landmark-changed",
        elementId: "review-navigation",
        impact: "safe-structural",
      }],
    },
  });
  const map = parse(result.source);
  const element = map.elements.find((candidate) => candidate.id === "review-navigation");
  assert.equal(element.locator.name, "Review queue");
  assert.equal(element.landmark, "primary");
  assert.equal(element.intent, "Navigate to the review queue");
  assert.deepEqual(element.requiredBy, ["open-workspace"]);
  assert.match(result.source, /keep this comment/);
  assert.deepEqual(validatePageMapValue("inline", map), []);
});

test("review-required changes are never applied", () => {
  const result = applySafeChanges({
    source: SOURCE,
    pageId: "workspace",
    observed: observed([reviewElement]),
    report: {
      changes: [{
        kind: "locator-changed",
        elementId: "review-navigation",
        impact: "review-required",
      }],
    },
  });
  assert.equal(result.applied.length, 0);
  assert.equal(result.source, SOURCE.replace(/\n$/, "\n"));
});

test("removing an unreferenced element keeps the rest of the file intact", () => {
  const result = applySafeChanges({
    source: SOURCE,
    pageId: "workspace",
    observed: observed([reviewElement]),
    report: {
      changes: [{
        kind: "removed",
        elementId: "obsolete-widget",
        impact: "safe-structural",
      }],
    },
  });
  const map = parse(result.source);
  assert.equal(map.elements.some((element) => element.id === "obsolete-widget"), false);
  assert.match(result.source, /keep this comment/);
  assert.deepEqual(validatePageMapValue("inline", map), []);
});

test("new informational elements are appended with no flow ownership", () => {
  const extra = {
    id: "help-link",
    intent: "Open help",
    locator: { strategy: "role", role: "link", name: "Help", exact: true, unique: true },
    safety: "navigation",
    required: false,
    requiredBy: [],
  };
  const result = applySafeChanges({
    source: SOURCE,
    pageId: "workspace",
    observed: observed([reviewElement, extra]),
    report: {
      changes: [{ kind: "added", elementId: "help-link", impact: "informational" }],
    },
  });
  const map = parse(result.source);
  const element = map.elements.find((candidate) => candidate.id === "help-link");
  assert.equal(element.required, false);
  assert.deepEqual(element.requiredBy, []);
});
