#!/usr/bin/env node
// Coverage report: which external test-case ids (TC/IT/SEC/PERF) each flow
// claims through its `covers:` list, and which flows claim nothing at all.
//
// The report never edits assets and never fails the build. Tracking what is
// automated must stay observable without turning into a gate.

import { loadAssetSet, loadLayout, projectRoot } from "./lib/project.mjs";

export function buildCoverage(assetSet) {
  const caseOwners = new Map();
  const byFlow = [];
  for (const { flow } of assetSet.flows) {
    const covers = [...(flow.covers ?? [])];
    byFlow.push({
      flow: flow.id,
      title: flow.title,
      covers,
      cases: Array.isArray(flow.matrix) ? flow.matrix.length : 1,
      steps: flow.steps.length,
    });
    for (const caseId of covers) {
      const owners = caseOwners.get(caseId) ?? [];
      owners.push(flow.id);
      caseOwners.set(caseId, owners);
    }
  }

  const duplicates = [...caseOwners.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([caseId, owners]) => ({ caseId, flows: owners }))
    .sort((left, right) => left.caseId.localeCompare(right.caseId));

  const modules = {};
  for (const caseId of caseOwners.keys()) {
    const module = caseId.split("-")[1] ?? "unknown";
    modules[module] = (modules[module] ?? 0) + 1;
  }

  const flows = byFlow.length;
  const covered = byFlow.filter((entry) => entry.covers.length).length;
  return {
    flows,
    flowsWithCovers: covered,
    flowsWithoutCovers: byFlow.filter((entry) => !entry.covers.length).map((entry) => entry.flow),
    coveredCaseIds: caseOwners.size,
    duplicates,
    modules: Object.fromEntries(Object.entries(modules).sort(([left], [right]) => left.localeCompare(right))),
    byFlow,
  };
}

export function formatCoverageReport(coverage) {
  const lines = [];
  const percent = coverage.flows ? Math.round((coverage.flowsWithCovers / coverage.flows) * 100) : 0;
  lines.push("# UI automation coverage");
  lines.push("");
  lines.push(`- flows: **${coverage.flows}**`);
  lines.push(`- flows with covers: **${coverage.flowsWithCovers}** (${percent}%)`);
  lines.push(`- distinct case ids: **${coverage.coveredCaseIds}**`);
  lines.push("");
  if (Object.keys(coverage.modules).length) {
    lines.push("## Case ids by module");
    lines.push("");
    lines.push("| module | cases |");
    lines.push("|:---|:---|");
    for (const [module, count] of Object.entries(coverage.modules)) {
      lines.push(`| ${module} | ${count} |`);
    }
    lines.push("");
  }
  if (coverage.flowsWithoutCovers.length) {
    lines.push("## Flows that claim no test case");
    lines.push("");
    for (const flow of coverage.flowsWithoutCovers) lines.push(`- ${flow}`);
    lines.push("");
  }
  if (coverage.duplicates.length) {
    lines.push("## Case ids claimed by more than one flow");
    lines.push("");
    for (const entry of coverage.duplicates) {
      lines.push(`- ${entry.caseId}: ${entry.flows.join(", ")}`);
    }
    lines.push("");
  }
  lines.push("## Per flow");
  lines.push("");
  lines.push("| flow | cases | covers |");
  lines.push("|:---|:---|:---|");
  for (const entry of coverage.byFlow) {
    lines.push(`| ${entry.flow} | ${entry.cases} | ${entry.covers.join(", ") || "—"} |`);
  }
  return `${lines.join("\n")}\n`;
}

export async function main(argv) {
  let root = process.cwd();
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--root") root = argv[++index];
    else if (name === "--json") json = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  const resolved = projectRoot(root);
  const layout = await loadLayout(resolved);
  const assetSet = await loadAssetSet(resolved, layout);
  const coverage = buildCoverage(assetSet);
  process.stdout.write(json ? `${JSON.stringify(coverage, null, 2)}\n` : formatCoverageReport(coverage));
}
