import assert from "node:assert/strict";
import test from "node:test";

import {
  matchElements,
  normalizeObserved,
  normalizeLabel,
  similarity,
} from "../scripts/lib/match.mjs";

function element(id, overrides = {}) {
  return {
    id,
    intent: `intent for ${id}`,
    locator: { strategy: "role", role: "button", name: id.replace(/-/g, " "), exact: true },
    safety: "read-only",
    ...overrides,
  };
}

function draft(proposedId, overrides = {}) {
  return {
    proposedId,
    role: "button",
    locator: { strategy: "role", role: "button", name: proposedId.replace(/-/g, " "), exact: true, unique: true },
    safetyGuess: "read-only",
    confidence: "high",
    matches: 1,
    ...overrides,
  };
}

test("labels are normalized for comparison only", () => {
  assert.equal(normalizeLabel("  Save   Changes! "), "save changes");
  assert.equal(similarity("Save changes", "Save"), similarity("Save", "Save changes"));
  assert.ok(similarity("Save changes", "Save change") > 0.85);
  assert.equal(similarity("", "Save"), 0);
});

test("test ids match at full confidence", () => {
  const baseline = [element("save", { locator: { strategy: "testId", value: "save-btn" } })];
  const observed = [draft("save-2", { locator: { strategy: "testId", value: "save-btn" } })];
  const result = matchElements(baseline, observed);
  assert.equal(result.aligned.length, 1);
  assert.equal(result.aligned[0].elementId, "save");
  assert.equal(result.aligned[0].confidence, 1);
  assert.equal(result.aligned[0].status, "auto");
});

test("a renamed button keeps its identity through role and landmark", () => {
  const baseline = [element("save", { landmark: "main" })];
  const observed = [draft("save-record", { landmark: "main" })];
  const result = matchElements(baseline, observed);
  assert.equal(result.aligned.length, 1);
  assert.equal(result.aligned[0].elementId, "save");
  assert.equal(result.aligned[0].status, "auto");
});

test("cross-landmark matches require stable evidence", () => {
  const baseline = [element("save", { landmark: "sidebar" })];
  const observed = [draft("save", { landmark: "footer" })];
  const result = matchElements(baseline, observed);
  assert.equal(result.aligned.length, 0);
  assert.equal(result.unmatchedBaseline.length, 1);
  assert.equal(result.unmatchedObserved[0].candidates.length, 0);
});

test("test ids survive a landmark move", () => {
  const baseline = [element("save", { landmark: "main", locator: { strategy: "testId", value: "save-btn" } })];
  const observed = [draft("save", { landmark: "sidebar", locator: { strategy: "testId", value: "save-btn" } })];
  const result = matchElements(baseline, observed);
  assert.equal(result.aligned.length, 1);
});

test("weak candidates stay unmatched and keep the nearest options", () => {
  const baseline = [element("create", { locator: { strategy: "role", role: "button", name: "Create" } })];
  const observed = [draft("publish", { locator: { strategy: "role", role: "button", name: "Publish" } })];
  const result = matchElements(baseline, observed);
  assert.equal(result.aligned.length, 0);
  assert.ok(result.unmatchedObserved[0].candidates.length >= 1);
  assert.ok(result.unmatchedObserved[0].candidates[0].confidence < 0.6);
});

test("matching is one-to-one and deterministic", () => {
  const baseline = [element("save"), element("save-2")];
  const observed = [draft("save"), draft("save-2")];
  const first = matchElements(baseline, observed);
  const second = matchElements(structuredClone(baseline), structuredClone(observed));
  assert.deepEqual(first, second);
  const ids = first.aligned.map((entry) => entry.elementId);
  assert.equal(new Set(ids).size, ids.length);
});

test("normalizeObserved inherits durable classification and keeps live locators", () => {
  const baseline = {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace", safety: "read-only", description: "d" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements: [
      element("save", {
        landmark: "main",
        safety: "write",
        actions: ["click"],
        required: true,
        requiredBy: ["save-flow"],
        intent: "Persist the record",
      }),
    ],
  };
  const observed = {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements: [draft("save-record", { landmark: "main", locator: { strategy: "role", role: "button", name: "Save record", exact: true, unique: true } })],
  };
  const alignment = matchElements(baseline.elements, observed.elements);
  const normalized = normalizeObserved({ baseline, observed, alignment });
  assert.equal(normalized.elements[0].id, "save");
  assert.equal(normalized.elements[0].intent, "Persist the record");
  assert.equal(normalized.elements[0].safety, "write");
  assert.deepEqual(normalized.elements[0].requiredBy, ["save-flow"]);
  assert.deepEqual(normalized.elements[0].actions, ["click"]);
  assert.equal(normalized.elements[0].locator.name, "Save record");
  assert.equal(normalized.page.safety, "read-only");
});

test("unmatched observations are added as unrequired elements", () => {
  const baseline = {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace", safety: "read-only" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements: [],
  };
  const observed = {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements: [draft("help-link", { role: "link", safetyGuess: "navigation", landmark: undefined })],
  };
  const alignment = matchElements(baseline.elements, observed.elements);
  const normalized = normalizeObserved({ baseline, observed, alignment });
  assert.equal(normalized.elements[0].id, "help-link");
  assert.equal(normalized.elements[0].required, false);
  assert.equal(normalized.elements[0].safety, "navigation");
});
