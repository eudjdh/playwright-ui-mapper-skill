#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { parseDocument } from "yaml";

import { diffPageMaps } from "./diff-page-map.mjs";
import { validatePageMapValue } from "./validate-assets.mjs";
import { matchElements, normalizeObserved } from "./lib/match.mjs";
import { observe } from "./observe.mjs";
import { run } from "./run.mjs";
import { generate } from "./generate-spec.mjs";
import {
  absolutePaths,
  loadAssetSet,
  loadLayout,
  projectRoot,
  readIfExists,
  writeIfChanged,
} from "./lib/project.mjs";

export const AUTO_APPLY_KINDS = new Set([
  "added",
  "removed",
  "locator-changed",
  "landmark-changed",
  "safety-changed",
]);

export function parseArgs(argv) {
  const out = {
    root: process.cwd(),
    pages: [],
    flows: [],
    maxRounds: 3,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const next = () => argv[++index];
    if (name === "--root") out.root = next();
    else if (name === "--page") out.pages.push(next());
    else if (name === "--flow") out.flows.push(next());
    else if (name === "--max-rounds") out.maxRounds = Number(next());
    else if (name === "--base-url") out.baseUrl = next();
    else if (name === "--session") out.session = next();
    else if (name === "--timeout") out.timeout = Number(next());
    else if (name === "--dry-run") out.dryRun = true;
    else if (name === "--headed") out.headed = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  if (!Number.isInteger(out.maxRounds) || out.maxRounds < 1) throw new Error("--max-rounds must be a positive integer");
  return out;
}

function hasLabelAssertion(flows, elementId) {
  for (const flow of flows) {
    for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
      for (const assertion of step.expect) {
        if (assertion.target !== elementId) continue;
        if (assertion.type === "text" || assertion.type === "attribute") return true;
      }
    }
  }
  return false;
}

/**
 * A referenced locator change is normally review-required. It becomes
 * auto-repairable only when the matcher has strong independent evidence and no
 * flow assertion depends on the label that changed. Assertions are never
 * rewritten here.
 */
function maybeAutoAccept(change, { confidenceByElement, flows }) {
  if (change.impact !== "review-required") return change;
  if (!["locator-changed", "landmark-changed"].includes(change.kind)) return change;
  const confidence = confidenceByElement.get(change.elementId) ?? 0;
  if (confidence < 0.8) return change;
  if (hasLabelAssertion(flows, change.elementId)) return change;
  return {
    ...change,
    impact: "safe-structural",
    reason: `${change.reason} Auto-accepted: semantic match confidence ${confidence} ` +
      "and no flow assertion depends on the changed label.",
  };
}

export function buildReports({ pages, alignmentByPage, diffByPage, baselineByPage, flows }) {
  return pages.map((pageId) => {
    const diff = diffByPage.get(pageId);
    const alignment = alignmentByPage.get(pageId);
    const ambiguous = [
      ...alignment.aligned
        .filter((entry) => entry.status === "review")
        .map((entry) => ({
          kind: "ambiguous-match",
          elementId: entry.elementId,
          impact: "review-required",
          reason: `observed '${entry.observedId}' matched '${entry.elementId}' at confidence ${entry.confidence}`,
          candidates: [{
            elementId: entry.elementId,
            observedId: entry.observedId,
            confidence: entry.confidence,
            evidence: entry.evidence ?? null,
          }],
          suggestion:
            `Confirm that observed '${entry.observedId}' is the same element as '${entry.elementId}' ` +
            `(confidence ${entry.confidence}). If it is, the locator can follow the new name.`,
          before: baselineByPage.get(pageId).elements.find((element) => element.id === entry.elementId) ?? null,
          after: null,
        })),
      ...alignment.unmatchedObserved
        .filter((entry) => entry.candidates.some((candidate) => candidate.confidence >= 0.6))
        .map((entry) => ({
          kind: "ambiguous-match",
          elementId: entry.candidates[0].elementId,
          impact: "review-required",
          reason: `observed '${entry.observedId}' did not match uniquely: ` +
            entry.candidates.map((candidate) => `${candidate.elementId}@${candidate.confidence}`).join(", "),
          candidates: entry.candidates,
          suggestion:
            `No unique owner for observed '${entry.observedId}'. ` +
            `Candidates: ${entry.candidates.map((candidate) => `${candidate.elementId}@${candidate.confidence}`).join(", ")}. ` +
            "Pick one by renaming the element in the page map, or re-observe the page.",
          before: null,
          after: null,
        })),
    ];
    const confidenceByElement = new Map(alignment.aligned.map((entry) => [entry.elementId, entry.confidence]));
    const changes = [...diff.changes, ...ambiguous]
      .map((change) => maybeAutoAccept(change, { confidenceByElement, flows }));
    const reviewRequired = changes.filter((change) => change.impact === "review-required").length;
    return {
      ...diff,
      verdict: reviewRequired ? "review-required" : changes.length ? "safe-update" : "no-drift",
      summary: {
        ...diff.summary,
        reviewRequired,
      },
      matched: alignment.aligned.map((entry) => ({
        elementId: entry.elementId,
        observedId: entry.observedId,
        confidence: entry.confidence,
        evidence: entry.evidence,
      })),
      changes,
      affectedFlows: diff.affectedFlows,
    };
  });
}

export function applySafeChanges({ source, pageId, observed, report }) {
  const doc = parseDocument(source);
  const elements = doc.get("elements");
  if (!elements || !elements.items) throw new Error(`page map '${pageId}' has no elements`);
  const observedById = new Map(observed.elements.map((element) => [element.id, element]));
  const applied = [];

  for (const change of report.changes) {
    if (change.impact !== "safe-structural" && change.impact !== "informational") continue;
    if (!AUTO_APPLY_KINDS.has(change.kind)) continue;
    const node = elements.items.find((item) => item.get("id") === change.elementId);

    if (change.kind === "removed") {
      if (!node) continue;
      const index = elements.items.indexOf(node);
      elements.items.splice(index, 1);
      applied.push(change);
      continue;
    }
    if (change.kind === "added") {
      const element = observedById.get(change.elementId);
      if (!element) continue;
      elements.items.push(doc.createNode(element));
      applied.push(change);
      continue;
    }
    if (!node) continue;
    const element = observedById.get(change.elementId);
    if (!element) continue;
    if (change.kind === "locator-changed") {
      node.set("locator", doc.createNode(element.locator));
      applied.push(change);
    } else if (change.kind === "landmark-changed") {
      if (element.landmark) node.set("landmark", element.landmark);
      else node.delete("landmark");
      applied.push(change);
    } else if (change.kind === "safety-changed") {
      node.set("safety", element.safety);
      applied.push(change);
    }
  }

  const repaired = doc.toJS();
  const errors = validatePageMapValue(`page '${pageId}'`, repaired);
  if (errors.length) {
    throw new Error(`repair produced an invalid page map: ${errors.join("; ")}`);
  }
  return { source: doc.toString(), applied };
}

export async function reconcile({
  root,
  pages = [],
  flows = [],
  baseUrl = process.env.BASE_URL,
  maxRounds = 3,
  dryRun = false,
  headed = false,
  session,
  timeout = 30000,
  logs = () => {},
}) {
  const resolvedRoot = projectRoot(root);
  const layout = await loadLayout(resolvedRoot);
  const paths = absolutePaths(resolvedRoot, layout);
  const initialAssets = await loadAssetSet(resolvedRoot, layout);
  const flowModels = initialAssets.flows.map((entry) => entry.flow);

  const targetPages = pages.length
    ? pages
    : flows.length
      ? [...new Set(initialAssets.flows
        .filter((entry) => flows.includes(entry.flow.id))
        .flatMap((entry) => entry.flow.pages))]
      : initialAssets.maps.map((entry) => entry.map.page.id);
  if (!targetPages.length) throw new Error("No page maps to reconcile");

  const reportsDir = join(resolvedRoot, "e2e", "reports");
  await mkdir(reportsDir, { recursive: true });

  const appliedSoFar = [];
  const regeneratedSoFar = [];
  const runs = [];
  let lastReports = [];

  async function persist(reports, applyResult) {
    lastReports = reports;
    for (const report of reports) {
      await writeIfChanged(
        join(reportsDir, `${report.pageId}.drift-report.json`),
        `${JSON.stringify({ ...report, applyResult }, null, 2)}\n`,
      );
    }
  }

  for (let round = 1; round <= maxRounds; round += 1) {
    logs(`round ${round}/${maxRounds}`);
    const assetSet = await loadAssetSet(resolvedRoot, layout);
    const alignmentByPage = new Map();
    const diffByPage = new Map();
    const baselineByPage = new Map();
    const observedByPage = new Map();

    for (const pageId of targetPages) {
      const baseline = assetSet.maps.find((entry) => entry.map.page.id === pageId)?.map;
      if (!baseline) throw new Error(`no page map for '${pageId}'`);
      baselineByPage.set(pageId, baseline);
      const observation = await observe({
        root: resolvedRoot,
        page: pageId,
        route: baseline.page.route,
        baseUrl,
        headed,
        merge: true,
        session: session ?? `reconcile-${process.pid}`,
        timeout,
        logs,
      });
      alignmentByPage.set(pageId, observation.alignment);
      observedByPage.set(pageId, observation.observed);
      diffByPage.set(pageId, diffPageMaps(baseline, observation.observed, flowModels));
    }

    const reports = buildReports({
      pages: targetPages,
      alignmentByPage,
      diffByPage,
      baselineByPage,
      flows: flowModels,
    });
    const review = reports.filter((report) => report.verdict === "review-required");
    const changed = reports.filter((report) => report.changes.length);

    if (!changed.length) {
      // Drift is gone. If this follows an applied repair whose verification
      // failed, the page map is now current but the product is still broken.
      const verdict = appliedSoFar.length ? "needs-human" : "healthy";
      await persist(reports, {
        applied: appliedSoFar.length > 0,
        regenerated: regeneratedSoFar,
        rounds: round - 1,
        verdict,
      });
      return {
        verdict,
        rounds: round - 1,
        reports,
        applied: appliedSoFar,
        regenerated: regeneratedSoFar,
        runs,
      };
    }

    if (review.length) {
      logs(`review required for ${review.map((report) => report.pageId).join(", ")}`);
      await persist(reports, {
        applied: appliedSoFar.length > 0,
        regenerated: regeneratedSoFar,
        rounds: round - 1,
        verdict: "needs-human",
      });
      return {
        verdict: "needs-human",
        rounds: round - 1,
        reports,
        applied: appliedSoFar,
        regenerated: regeneratedSoFar,
        runs,
      };
    }

    const applied = [];
    for (const report of reports) {
      if (!report.changes.length) continue;
      const entry = assetSet.maps.find((candidate) => candidate.map.page.id === report.pageId);
      const source = await readIfExists(entry.path);
      if (source === null) throw new Error(`page map disappeared: ${entry.path}`);
      const result = applySafeChanges({
        source,
        pageId: report.pageId,
        observed: observedByPage.get(report.pageId),
        report,
      });
      applied.push(...result.applied.map((change) => ({ pageId: report.pageId, ...change })));
      if (!dryRun) await writeIfChanged(entry.path, result.source);
    }

    appliedSoFar.push(...applied);
    if (dryRun) {
      await persist(reports, {
        applied: false,
        regenerated: [],
        rounds: round,
        verdict: "healthy",
      });
      return { verdict: "dry-run", rounds: round, reports, applied: appliedSoFar, regenerated: [], runs: [] };
    }

    const generation = await generate({ root: resolvedRoot, check: false });
    if (generation.errors.length) {
      throw new Error(`regeneration failed: ${generation.errors.join("; ")}`);
    }
    const regenerated = generation.changed.map((path) => relative(resolvedRoot, path));
    regeneratedSoFar.push(...regenerated);

    const runResult = await run({ root: resolvedRoot, repeat: 3, headed });
    runs.push({ runId: runResult.runId, verdict: runResult.verdict, evidenceDir: runResult.evidenceDir });
    logs(`verification verdict: ${runResult.verdict}`);
    if (runResult.verdict === "pass" || runResult.verdict === "warn") {
      await persist(reports, {
        applied: true,
        regenerated: regeneratedSoFar,
        rounds: round,
        verdict: "repaired",
      });
      return {
        verdict: "repaired",
        rounds: round,
        reports,
        applied: appliedSoFar,
        regenerated: regeneratedSoFar,
        runs,
      };
    }
  }

  await persist(lastReports, {
    applied: appliedSoFar.length > 0,
    regenerated: regeneratedSoFar,
    rounds: maxRounds,
    verdict: "needs-human",
  });
  return {
    verdict: "needs-human",
    rounds: maxRounds,
    reports: lastReports,
    applied: appliedSoFar,
    regenerated: regeneratedSoFar,
    runs,
  };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    const root = projectRoot(args.root);
    const result = await reconcile({
      ...args,
      root,
      logs: (message) => console.log(message),
    });
    console.log(`verdict: ${result.verdict} after ${result.rounds} round(s)`);
    for (const change of result.applied) {
      console.log(`applied ${change.kind} ${change.pageId}/${change.elementId}`);
    }
    for (const file of result.regenerated) console.log(`regenerated ${file}`);
    for (const runResult of result.runs) console.log(`run ${runResult.runId}: ${runResult.verdict}`);
    if (result.verdict === "needs-human") process.exitCode = 1;
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
