#!/usr/bin/env node
// Preflight: answer "is the tooling ready?" before a run produces confusing
// failures. Every check is advisory except the ones that would make a run
// meaningless (missing Playwright, missing auth state, broken assets).

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { generate } from "./generate-spec.mjs";
import { loadAssetSet, loadLayout, projectRoot } from "./lib/project.mjs";
import { resolveRunner } from "./run.mjs";

const OK = "ok";
const WARN = "warn";
const FAIL = "fail";

/** Classify a Playwright storage state by its cookies. */
export function authStateStatus(source, nowMs = Date.now()) {
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    return { status: "invalid", expiresAt: null };
  }
  const cookies = Array.isArray(data.cookies) ? data.cookies : [];
  if (!cookies.length) {
    const origins = Array.isArray(data.origins) ? data.origins : [];
    const stored = origins.some((origin) => (origin.localStorage ?? []).length);
    return { status: stored ? "origins-only" : "unknown", expiresAt: null };
  }
  const now = Math.floor(nowMs / 1000);
  const dated = cookies.filter((cookie) => typeof cookie.expires === "number" && cookie.expires > 0);
  if (!dated.length) return { status: "session", expiresAt: null };
  const expired = dated.filter((cookie) => cookie.expires <= now);
  if (expired.length === dated.length) {
    return { status: "expired", expiresAt: Math.max(...dated.map((cookie) => cookie.expires)) };
  }
  return { status: "valid", expiresAt: Math.min(...dated.map((cookie) => cookie.expires)) };
}

/** Page maps no flow references. */
export function orphanPageMaps(assetSet) {
  const used = new Set();
  for (const { flow } of assetSet.flows) {
    for (const pageId of flow.pages ?? []) used.add(pageId);
  }
  return assetSet.maps
    .filter(({ map }) => !used.has(map.page.id))
    .map(({ map }) => map.page.id)
    .sort();
}

function stateFileFor(flow, paths) {
  const auth = flow.authentication ?? {};
  if (auth.mode === "manual-state") {
    const configured = auth.statePathEnv ? process.env[auth.statePathEnv] : undefined;
    return configured ? resolve(configured) : { missingEnv: auth.statePathEnv };
  }
  if (auth.mode === "form-env") return join(paths.authDir, `${flow.id}.json`);
  return null;
}

function formatDate(seconds) {
  return seconds ? new Date(seconds * 1000).toISOString().slice(0, 10) : "-";
}

export async function runDoctor({ root, baseUrl, probeBaseUrl = true } = {}) {
  const resolvedRoot = projectRoot(root);
  const layout = await loadLayout(resolvedRoot);
  const assetSet = await loadAssetSet(resolvedRoot, layout);
  const paths = assetSet.paths;
  const checks = [];
  const add = (level, title, detail = "") => checks.push({ level, title, detail });

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  add(nodeMajor >= 20 ? OK : FAIL, `node ${process.versions.node}`, nodeMajor >= 20 ? "" : "requires node >= 20");

  const runner = resolveRunner(resolvedRoot, undefined);
  const runnerCommand = runner.prefix.length ? `${runner.bin} ${runner.prefix.join(" ")}` : runner.bin;
  const version = spawnSync(runner.bin, [...runner.prefix, "--version"], { encoding: "utf8" });
  if (version.status === 0) {
    add(OK, `playwright ${(version.stdout ?? "").trim()}`);
  } else {
    add(FAIL, "playwright is not runnable", `resolved '${runnerCommand}'`);
  }

  add(OK, `assets: ${assetSet.maps.length} page maps, ${assetSet.flows.length} flows`);

  const generated = await generate({ root: resolvedRoot, check: true });
  if (generated.errors.length) {
    add(FAIL, `asset validation: ${generated.errors.length} error(s)`, generated.errors[0]);
  } else {
    add(OK, "assets validate");
  }
  if (generated.stale.length) {
    add(WARN, `${generated.stale.length} generated file(s) are stale`, "run: ui-mapper generate");
  } else {
    add(OK, "generated specs are current");
  }
  if (generated.runtimeOutdated) {
    add(WARN, "vendored runtime differs from the bundled template", "run: ui-mapper generate --update-runtime");
  }

  const authIssues = new Map();
  let authReady = 0;
  const noteIssue = (key, level, detail, flowId) => {
    const entry = authIssues.get(key) ?? { level, detail, flows: [] };
    entry.flows.push(flowId);
    authIssues.set(key, entry);
  };
  for (const { flow } of assetSet.flows) {
    const target = stateFileFor(flow, paths);
    if (!target) continue;
    if (typeof target === "object" && target.missingEnv) {
      noteIssue(`env:${target.missingEnv}`, WARN, `${target.missingEnv} is not set`, flow.id);
      continue;
    }
    if (!existsSync(target)) {
      noteIssue(`missing:${target}`, WARN, `no storage state at ${target}`, flow.id);
      continue;
    }
    const status = authStateStatus(await readFile(target, "utf8"));
    if (status.status === "expired") {
      noteIssue(`expired:${target}`, FAIL, `auth state expired ${formatDate(status.expiresAt)}`, flow.id);
    } else if (status.status === "invalid") {
      noteIssue(`invalid:${target}`, FAIL, "auth state is not valid JSON", flow.id);
    } else if (status.status === "origins-only") {
      noteIssue(
        `origins:${target}`,
        WARN,
        "storage state keeps auth in localStorage only; cookie expiry cannot be checked",
        flow.id,
      );
    } else if (status.status === "unknown") {
      noteIssue(`empty:${target}`, WARN, "storage state has no cookies and no localStorage", flow.id);
    } else {
      authReady += 1;
    }
  }
  if (authReady) add(OK, `auth: ${authReady} flow(s) have usable storage state`);
  for (const issue of authIssues.values()) {
    const scope = issue.flows.length === 1 ? issue.flows[0] : `${issue.flows.length} flow(s)`;
    add(issue.level, `${scope}: ${issue.detail}`, issue.detail.includes("expired") ? "run: ui-mapper auth login" : "");
  }

  const resolvedBase = baseUrl ?? process.env.BASE_URL ?? process.env.ARAGON_BASE_URL;
  if (!resolvedBase) {
    add(WARN, "BASE_URL is not set", "browser commands and probes are skipped");
  } else if (probeBaseUrl) {
    try {
      const response = await fetch(resolvedBase, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      add(OK, `BASE_URL ${resolvedBase} -> ${response.status}`);
    } catch (error) {
      add(FAIL, `BASE_URL ${resolvedBase} is unreachable`, error.message);
    }
  } else {
    add(OK, `BASE_URL ${resolvedBase}`);
  }

  const orphans = orphanPageMaps(assetSet);
  if (orphans.length) {
    add(WARN, `${orphans.length} page map(s) are not referenced by any flow`, orphans.slice(0, 6).join(", "));
  } else {
    add(OK, "every page map is referenced by a flow");
  }

  const withCovers = assetSet.flows.filter(({ flow }) => (flow.covers ?? []).length).length;
  if (!withCovers) {
    add(WARN, `covers: 0/${assetSet.flows.length} flows claim a case id`, "run: ui-mapper coverage");
  } else {
    add(OK, `covers: ${withCovers}/${assetSet.flows.length} flows claim a case id`);
  }

  const failures = checks.filter((check) => check.level === FAIL).length;
  const warnings = checks.filter((check) => check.level === WARN).length;
  return { root: resolvedRoot, checks, failures, warnings };
}

export function formatDoctorReport(report) {
  const mark = { ok: "✓", warn: "!", fail: "✗" };
  const lines = [`ui-mapper doctor — ${report.root}`, ""];
  for (const check of report.checks) {
    lines.push(`${mark[check.level]} ${check.title}${check.detail ? `  (${check.detail})` : ""}`);
  }
  lines.push("");
  lines.push(`${report.failures} failure(s), ${report.warnings} warning(s)`);
  return `${lines.join("\n")}\n`;
}

export async function main(argv) {
  let root = process.cwd();
  let json = false;
  let baseUrl;
  let offline = false;
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--root") root = argv[++index];
    else if (name === "--json") json = true;
    else if (name === "--base-url") baseUrl = argv[++index];
    else if (name === "--offline") offline = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  const report = await runDoctor({ root, baseUrl, probeBaseUrl: !offline });
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report));
  process.exitCode = report.failures ? 1 : 0;
}
