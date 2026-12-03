#!/usr/bin/env node
// Impact analysis: map changed files to the flows that must be re-run.
//
// A changed page map invalidates every flow that declares that page; a changed
// flow only invalidates itself. This is the cheap first step toward running
// only what moved instead of the whole suite.

import { spawnSync } from "node:child_process";
import { basename } from "node:path";

import { loadAssetSet, loadLayout, projectRoot } from "./lib/project.mjs";

const GLOBAL_PATTERNS = [
  { pattern: /(^|\/)ui-mapper\.json$/, reason: "the mapper layout config changed" },
  { pattern: /(^|\/)support\/[^/]+$/, reason: "the vendored runtime changed" },
  { pattern: /(^|\/)templates\/[^/]+$/, reason: "skill templates changed" },
];

/** True when a change invalidates every flow, not just the ones naming a page. */
export function globalChange(path) {
  const normalized = String(path).replace(/\\/g, "/");
  for (const { pattern, reason } of GLOBAL_PATTERNS) {
    if (pattern.test(normalized)) return reason;
  }
  return null;
}

export function selectAffected(assetSet, changedPaths) {
  const pageMapsByFile = new Map();
  for (const entry of assetSet.maps) pageMapsByFile.set(basename(entry.file ?? ""), entry.map.page.id);
  const flowsByFile = new Map();
  for (const entry of assetSet.flows) flowsByFile.set(basename(entry.file ?? ""), entry.flow.id);

  const pageIds = new Set();
  const changedFlows = new Set();
  const unmatched = [];
  let globalReason = null;
  for (const path of changedPaths) {
    const reason = globalChange(path);
    if (reason) {
      globalReason = reason;
      continue;
    }
    const file = basename(path);
    if (pageMapsByFile.has(file)) {
      pageIds.add(pageMapsByFile.get(file));
      continue;
    }
    if (flowsByFile.has(file)) {
      changedFlows.add(flowsByFile.get(file));
      continue;
    }
    unmatched.push(path);
  }

  const flows = [];
  for (const { flow } of assetSet.flows) {
    if (changedFlows.has(flow.id) || flow.pages.some((page) => pageIds.has(page))) {
      flows.push(flow.id);
    }
  }

  const affectedFlows = globalReason
    ? assetSet.flows.map((entry) => entry.flow.id).sort()
    : [...new Set(flows)].sort();
  return {
    global: Boolean(globalReason),
    globalReason,
    changedPages: [...pageIds].sort(),
    changedFlows: [...changedFlows].sort(),
    affectedFlows,
    unmatched,
  };
}

export function gitChangedFiles(root) {
  const commands = [
    ["diff", "--name-only", "HEAD"],
    ["ls-files", "--others", "--exclude-standard"],
  ];
  const files = new Set();
  for (const args of commands) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) continue;
    for (const line of result.stdout.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  }
  return [...files];
}

export function formatAffectedReport(result) {
  const lines = [];
  lines.push("# Affected flows");
  lines.push("");
  lines.push(`- changed page maps: ${result.changedPages.join(", ") || "—"}`);
  lines.push(`- changed flows: ${result.changedFlows.join(", ") || "—"}`);
  if (result.global) {
    lines.push(`- **global change:** ${result.globalReason} — every flow is affected`);
  }
  const target = result.global
    ? `all ${result.affectedFlows.length} flow(s)`
    : result.affectedFlows.join(", ") || "(none)";
  lines.push(`- flows to re-run: **${target}**`);
  if (result.unmatched.length) {
    lines.push("");
    lines.push("## Changed files outside the mapper asset set");
    lines.push("");
    for (const file of result.unmatched) lines.push(`- ${file}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function main(argv) {
  let root = process.cwd();
  let json = false;
  let changed = null;
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--root") root = argv[++index];
    else if (name === "--json") json = true;
    else if (name === "--changed") {
      changed = [];
      while (argv[index + 1] && !argv[index + 1].startsWith("--")) changed.push(argv[++index]);
    } else throw new Error(`Unknown argument '${name}'`);
  }

  const resolved = projectRoot(root);
  const layout = await loadLayout(resolved);
  const assetSet = await loadAssetSet(resolved, layout);
  const result = selectAffected(assetSet, changed ?? gitChangedFiles(resolved));
  process.stdout.write(json ? `${JSON.stringify(result, null, 2)}\n` : formatAffectedReport(result));
}
