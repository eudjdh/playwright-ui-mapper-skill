#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import {
  formatErrors,
  loadStructuredFile,
  referencedTargets,
  validators,
} from "./assets.mjs";
import {
  validateFlowValue,
  validatePageMapValue,
} from "./validate-assets.mjs";

const SAFETY_RANK = {
  "read-only": 0,
  navigation: 1,
  write: 2,
  "resource-intensive": 3,
  destructive: 4,
};

export function diffPageMaps(baseline, observed, flows = []) {
  if (baseline.page.id !== observed.page.id) {
    throw new Error(`Page IDs differ: '${baseline.page.id}' and '${observed.page.id}'`);
  }
  const references = flowReferences(flows);
  registerDeclaredDependencies(references, baseline.elements);
  registerDeclaredDependencies(references, observed.elements);
  const pageFlows = new Set(
    flows.filter((flow) => flow.pages.includes(baseline.page.id))
      .map((flow) => flow.id),
  );
  assertUniqueElements(baseline, "baseline");
  assertUniqueElements(observed, "observed");
  const before = new Map(baseline.elements.map((element) => [element.id, element]));
  const after = new Map(observed.elements.map((element) => [element.id, element]));
  const changes = [];

  if (baseline.page.route !== observed.page.route || signatureBroken(baseline.signature, observed.signature)) {
    changes.push(change(
      "page-signature-changed",
      baseline.page.id,
      "review-required",
      "The route or page identity signature changed; confirm that this is still the same page.",
      { route: baseline.page.route, signature: baseline.signature },
      { route: observed.page.route, signature: observed.signature },
    ));
  }
  if (baseline.page.safety !== observed.page.safety) {
    changes.push(change(
      "page-safety-changed",
      baseline.page.id,
      "review-required",
      "The page safety classification changed and requires an explicit boundary review.",
      { safety: baseline.page.safety },
      { safety: observed.page.safety },
    ));
  }
  if (variantShape(baseline.variants) !== variantShape(observed.variants)) {
    changes.push(change(
      "variants-changed",
      baseline.page.id,
      "review-required",
      "Permission, feature, data, or viewport visibility variants changed.",
      { variants: baseline.variants ?? [] },
      { variants: observed.variants ?? [] },
    ));
  }

  for (const [id, element] of after) {
    if (!before.has(id)) changes.push(classifyAdded(element));
  }
  for (const [id, element] of before) {
    if (!after.has(id)) changes.push(classifyRemoved(element, references));
  }
  for (const [id, oldElement] of before) {
    const newElement = after.get(id);
    if (!newElement) continue;
    if (JSON.stringify(oldElement.locator) !== JSON.stringify(newElement.locator)) {
      changes.push(classifyLocatorChange(oldElement, newElement, references));
    }
    if (oldElement.safety !== newElement.safety) {
      changes.push(classifySafetyChange(oldElement, newElement, references));
    }
    if (oldElement.landmark !== newElement.landmark) {
      const used = isUsed(oldElement, references);
      changes.push(change(
        "landmark-changed",
        id,
        used ? "review-required" : "safe-structural",
        used ? "A referenced element moved to a different semantic landmark." :
          "An unreferenced element moved to a different semantic landmark.",
        oldElement,
        newElement,
      ));
    }
    if (oldElement.intent !== newElement.intent) {
      changes.push(change(
        "intent-changed",
        id,
        "review-required",
        "The persisted business intent changed and cannot be inferred from UI observation.",
        oldElement,
        newElement,
      ));
    }
    if (requirementShape(oldElement) !== requirementShape(newElement)) {
      changes.push(change(
        "requirement-changed",
        id,
        "review-required",
        "Required status or flow ownership changed; do not weaken coverage automatically.",
        oldElement,
        newElement,
      ));
    }
  }

  const reviewRequired = changes.filter((change) => change.impact === "review-required").length;
  const affectedFlows = new Set();
  for (const change of changes) {
    const flowIds = change.elementId === baseline.page.id ? pageFlows :
      references.get(change.elementId) ?? [];
    for (const flowId of flowIds) affectedFlows.add(flowId);
  }
  return {
    schemaVersion: 1,
    pageId: baseline.page.id,
    verdict: reviewRequired ? "review-required" : changes.length ? "safe-update" : "no-drift",
    summary: {
      added: changes.filter((change) => change.kind === "added").length,
      removed: changes.filter((change) => change.kind === "removed").length,
      changed: changes.filter((change) => !["added", "removed"].includes(change.kind)).length,
      reviewRequired,
    },
    changes,
    affectedFlows: [...affectedFlows].sort(),
  };
}

function registerDeclaredDependencies(references, elements) {
  for (const element of elements) {
    const ids = references.get(element.id) ?? new Set();
    for (const flowId of element.requiredBy ?? []) ids.add(flowId);
    if (ids.size) references.set(element.id, ids);
  }
}

function assertUniqueElements(map, label) {
  const ids = new Set();
  for (const element of map.elements) {
    if (ids.has(element.id)) {
      throw new Error(`${label} page map has duplicate element id '${element.id}'`);
    }
    ids.add(element.id);
  }
}

function canonicalLocator(locator) {
  return JSON.stringify({
    strategy: locator.strategy,
    role: locator.role ?? null,
    name: locator.name ?? null,
    value: locator.value ?? null,
    exact: locator.exact !== false,
  });
}

/**
 * A page signature must still recognise the page. Extra landmarks are an
 * additive observation, not an identity change: a newly mapped navigation
 * region must not force a review on every reconcile run.
 */
function signatureBroken(baseline, observed) {
  if (baseline.title && observed.title && baseline.title !== observed.title) return true;
  const observedLandmarks = new Set(observed.landmarks.map(canonicalLocator));
  return baseline.landmarks.some((landmark) => !observedLandmarks.has(canonicalLocator(landmark)));
}

function variantShape(variants = []) {
  return JSON.stringify(variants.map((variant) => ({
    id: variant.id,
    condition: variant.condition,
    visibilityOverrides: [...variant.visibilityOverrides]
      .sort((left, right) => left.element.localeCompare(right.element)),
  })).sort((left, right) => left.id.localeCompare(right.id)));
}

function requirementShape(element) {
  return JSON.stringify({
    required: Boolean(element.required),
    requiredBy: [...(element.requiredBy ?? [])].sort(),
  });
}

function flowReferences(flows) {
  const references = new Map();
  for (const flow of flows) {
    for (const target of referencedTargets(flow)) {
      const ids = references.get(target) ?? new Set();
      ids.add(flow.id);
      references.set(target, ids);
    }
  }
  return references;
}

function classifyAdded(element) {
  const review = Boolean(element.required);
  return change("added", element.id, review ? "review-required" : "informational",
    review ? "A newly observed required element may change the product contract." :
      "A new unreferenced element creates a coverage gap but not a test requirement.",
    null, element);
}

function classifyRemoved(element, references) {
  const used = isUsed(element, references);
  return change("removed", element.id, used ? "review-required" : "safe-structural",
    used ? "A flow-dependent element was removed; do not delete the flow step automatically." :
      "An unreferenced element was removed.", element, null);
}

function classifyLocatorChange(before, after, references) {
  const review = isUsed(before, references);
  return change("locator-changed", before.id, review ? "review-required" : "safe-structural",
    review ? "A referenced locator changed and requires fresh identity confirmation." :
      "The locator changed on an unreferenced element.",
    before, after);
}

function classifySafetyChange(before, after, references) {
  const widened = SAFETY_RANK[after.safety] > SAFETY_RANK[before.safety];
  const used = isUsed(before, references);
  const review = widened || used;
  return change("safety-changed", before.id, review ? "review-required" : "safe-structural",
    review ? "Safety classification changed on a used element or widened its effects." :
      "Safety classification narrowed on an unreferenced element.", before, after);
}

function isUsed(element, references) {
  return Boolean(element.required || element.requiredBy?.length || references.has(element.id));
}

function change(kind, elementId, impact, reason, before, after) {
  return { kind, elementId, impact, reason, before, after };
}

function parseArgs(argv) {
  const out = { flows: [] };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!value) throw new Error(`Incomplete argument '${name}'`);
    if (name === "--flow") out.flows.push(value);
    else if (name === "--baseline") out.baseline = value;
    else if (name === "--observed") out.observed = value;
    else if (name === "--output") out.output = value;
    else throw new Error(`Unknown argument '${name}'`);
  }
  if (!out.baseline || !out.observed) {
    throw new Error("Both --baseline and --observed are required");
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    const [baseline, observed, ...flows] = await Promise.all([
      loadStructuredFile(args.baseline),
      loadStructuredFile(args.observed),
      ...args.flows.map(loadStructuredFile),
    ]);
    const compiled = await validators();
    assertValid(compiled.pageMap, baseline, args.baseline);
    assertValid(compiled.pageMap, observed, args.observed);
    assertSemantic(validatePageMapValue(args.baseline, baseline));
    assertSemantic(validatePageMapValue(args.observed, observed));
    for (let index = 0; index < flows.length; index += 1) {
      assertValid(compiled.flow, flows[index], args.flows[index]);
      assertSemantic(validateFlowValue(args.flows[index], flows[index]));
    }
    const report = diffPageMaps(baseline, observed, flows);
    assertValid(compiled.driftReport, report, "generated drift report");
    const output = `${JSON.stringify(report, null, 2)}\n`;
    if (args.output) await writeFile(args.output, output);
    else process.stdout.write(output);
    process.exitCode = report.verdict === "no-drift" ? 0 :
      report.verdict === "safe-update" ? 2 : 1;
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

function assertSemantic(errors) {
  if (errors.length) throw new Error(errors.join("; "));
}

function assertValid(validate, value, label) {
  if (validate(value)) return;
  throw new Error(`${label}: ${formatErrors(validate.errors).join("; ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
