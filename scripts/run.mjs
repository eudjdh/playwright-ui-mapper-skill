#!/usr/bin/env node
import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

import { escapeRegex } from "./lib/render.mjs";
import {
  absolutePaths,
  loadAssetSet,
  loadLayout,
  projectRoot,
  writeIfChanged,
} from "./lib/project.mjs";

const STEP_MARKER = /^\[([a-z0-9-]+)\/([a-z0-9-]+)\]/;

export function parseArgs(argv) {
  const out = {
    root: process.cwd(),
    repeat: 3,
    headed: false,
    json: false,
    updateBaseline: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const next = () => argv[++index];
    if (name === "--root") out.root = next();
    else if (name === "--repeat") out.repeat = Number(next());
    else if (name === "--grep") out.grep = next();
    else if (name === "--project") out.project = next();
    else if (name === "--playwright-bin") out.playwrightBin = next();
    else if (name === "--headed") out.headed = true;
    else if (name === "--json") out.json = true;
    else if (name === "--update-baseline") out.updateBaseline = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  if (!Number.isInteger(out.repeat) || out.repeat < 1) throw new Error("--repeat must be a positive integer");
  return out;
}

function gitSha(root) {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
}

export function walkSuites(suites, visit) {
  for (const suite of suites ?? []) {
    visit(suite);
    walkSuites(suite.suites, (nested) => visit(nested));
  }
}

export function collectTests(report) {
  const tests = [];
  walkSuites(report.suites, (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const last = results[results.length - 1] ?? {};
        tests.push({
          title: spec.title,
          file: spec.file ?? suite.file ?? null,
          status: test.status,
          ok: test.status === "expected" || test.status === "skipped",
          retries: Math.max(0, results.length - 1),
          durationMs: results.reduce((total, result) => total + (result.duration ?? 0), 0),
          error: last.error?.message ?? null,
          steps: flattenSteps(last.steps ?? []),
          annotations: test.annotations ?? [],
          attachments: results.flatMap((result) => result.attachments ?? []),
        });
      }
    }
  });
  return tests;
}

function flattenSteps(steps) {
  const out = [];
  for (const step of steps) {
    out.push(step);
    if (step.steps?.length) out.push(...flattenSteps(step.steps));
  }
  return out;
}

export function failedStepMarkers(tests) {
  const failures = [];
  for (const test of tests) {
    for (const step of test.steps) {
      const match = STEP_MARKER.exec(step.title ?? "");
      if (!match) continue;
      if (step.error || step.status === "failed") {
        failures.push({
          flowId: match[1],
          stepId: match[2],
          title: step.title,
          error: step.error?.message ?? test.error ?? "step failed",
        });
      }
    }
  }
  const seen = new Set();
  return failures.filter((failure) => {
    const key = `${failure.flowId}/${failure.stepId}/${failure.error}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function warningAnnotations(tests) {
  const warnings = [];
  for (const test of tests) {
    for (const annotation of test.annotations) {
      if (annotation.type !== "ui-mapper-warning") continue;
      warnings.push({ test: test.title, detail: annotation.description ?? "" });
    }
  }
  const seen = new Set();
  return warnings.filter((warning) => {
    const key = `${warning.test}/${warning.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function verdictFor(tests) {
  if (tests.some((test) => !test.ok && test.status !== "skipped")) return "fail";
  if (warningAnnotations(tests).length) return "warn";
  return "pass";
}

export function enrichFailures(failures, assetSet) {
  const stepsById = new Map();
  for (const { flow } of assetSet.flows) {
    for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
      stepsById.set(`${flow.id}/${step.id}`, { flow, step });
    }
  }
  return failures.map((failure) => {
    const found = stepsById.get(`${failure.flowId}/${failure.stepId}`);
    if (!found) return { ...failure, resolved: false };
    return {
      ...failure,
      resolved: true,
      pageId: found.step.page,
      elementId: found.step.target ?? null,
      action: found.step.action,
      route: found.step.route ?? null,
    };
  });
}

export function suggestAllowRules(tests) {
  const suggestions = [];
  for (const test of tests) {
    if (test.ok) continue;
    for (const step of test.steps) {
      if (!step.error) continue;
      const message = step.error.message ?? "";
      for (const line of message.split("\n")) {
        const consoleMatch = /^\s*-\s*\[console\]\s*(.*)$/.exec(line);
        if (consoleMatch) {
          suggestions.push({
            kind: "console",
            pattern: escapeRegex(consoleMatch[1].slice(0, 120)),
            reason: "REPLACE: explain why this console error is expected",
          });
        }
        const requestMatch = /^\s*-\s*\[request\]\s*(\d{3})\s+(\w+)\s+(\S+)/.exec(line);
        if (requestMatch) {
          suggestions.push({
            kind: "request",
            pattern: `${escapeRegex(requestMatch[2])}\\s+${escapeRegex(requestMatch[3])}`,
            status: Number(requestMatch[1]),
            reason: "REPLACE: explain why this failed request is expected",
          });
        }
      }
    }
  }
  return dedupe(suggestions);
}

function dedupe(rules) {
  const seen = new Set();
  return rules.filter((rule) => {
    const key = `${rule.kind}|${rule.status ?? ""}|${rule.pattern}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function resolveRunner(root, playwrightBin) {
  if (playwrightBin) {
    const isNpx = /npx(\.cmd)?$/.test(playwrightBin);
    return { bin: playwrightBin, prefix: isNpx ? ["playwright"] : [] };
  }
  for (const depth of ["", "..", "../.."]) {
    const candidate = join(root, depth, "node_modules/.bin/playwright");
    if (existsSync(candidate)) return { bin: candidate, prefix: [] };
  }
  return { bin: "npx", prefix: ["playwright"] };
}

export async function run({ root, repeat = 3, headed = false, grep, project, playwrightBin, updateBaseline = false }) {
  const resolvedRoot = projectRoot(root);
  const layout = await loadLayout(resolvedRoot);
  const paths = absolutePaths(resolvedRoot, layout);
  const assetSet = await loadAssetSet(resolvedRoot, layout);

  const runner = resolveRunner(resolvedRoot, playwrightBin);
  const args = [...runner.prefix, "test", `--repeat-each=${repeat}`, "--reporter=json"];
  if (headed) args.push("--headed");
  if (grep) args.push("--grep", grep);
  if (project) args.push("--project", project);

  const command = `${runner.bin} ${args.join(" ")}`;
  const startedAt = new Date().toISOString();
  const result = spawnSync(runner.bin, args, {
    cwd: resolvedRoot,
    encoding: "utf8",
    env: { ...process.env, CI: process.env.CI ?? "" },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error?.code === "ENOENT") {
    throw new Error(`Cannot run '${runner.bin}'. Install @playwright/test in the target project.`);
  }
  const stdout = result.stdout ?? "";
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error(
      `Playwright did not return a JSON report (exit ${result.status}).\n` +
        `stderr: ${(result.stderr ?? "").slice(0, 2000)}`,
    );
  }

  const tests = collectTests(report);
  const failures = enrichFailures(failedStepMarkers(tests), assetSet);
  const warnings = warningAnnotations(tests);
  const verdict = verdictFor(tests);
  const runId = `${stamp()}-${gitSha(resolvedRoot) ?? "nogit"}`;
  const evidenceDir = join(paths.evidenceDir, runId);
  await mkdir(evidenceDir, { recursive: true });

  const playwrightResults = join(resolvedRoot, "test-results");
  if (existsSync(playwrightResults)) {
    await cp(playwrightResults, join(evidenceDir, "test-results"), { recursive: true }).catch(() => {});
  }

  const manifest = {
    runId,
    command,
    root: resolvedRoot,
    startedAt,
    finishedAt: new Date().toISOString(),
    gitSha: gitSha(resolvedRoot),
    repeat,
    exitCode: result.status,
    verdict,
    stats: report.stats ?? null,
    tests: tests.map((test) => ({
      title: test.title,
      file: test.file,
      status: test.status,
      retries: test.retries,
      durationMs: test.durationMs,
    })),
    failures,
    warnings,
  };
  await writeIfChanged(join(evidenceDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeIfChanged(join(evidenceDir, "run-report.json"), `${JSON.stringify(report, null, 2)}\n`);

  const allowSuggestions = suggestAllowRules(tests);
  if (updateBaseline) {
    if (allowSuggestions.length) {
      const yaml = ["allow:"];
      for (const [index, rule] of allowSuggestions.entries()) {
        yaml.push(`  - id: suggested-${index + 1}`);
        yaml.push(`    kind: ${rule.kind}`);
        yaml.push(`    pattern: ${JSON.stringify(rule.pattern)}`);
        if (rule.status) yaml.push(`    status: ${rule.status}`);
        yaml.push(`    reason: ${JSON.stringify(rule.reason)}`);
      }
      await writeIfChanged(join(evidenceDir, "allow-suggestions.yaml"), `${yaml.join("\n")}\n`);
    }
  }

  return {
    runId,
    verdict,
    exitCode: result.status,
    evidenceDir,
    manifest,
    tests,
    failures,
    warnings,
    allowSuggestions,
    root: resolvedRoot,
  };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    const result = await run({ ...args, root: projectRoot(args.root) });
    if (args.json) {
      process.stdout.write(`${JSON.stringify({
        runId: result.runId,
        verdict: result.verdict,
        exitCode: result.exitCode,
        evidenceDir: result.evidenceDir,
        failures: result.failures,
        warnings: result.warnings,
        suggestions: result.allowSuggestions,
      }, null, 2)}\n`);
    } else {
      console.log(`verdict: ${result.verdict}`);
      console.log(`evidence: ${relative(result.root, result.evidenceDir)}`);
      for (const failure of result.failures) {
        const where = failure.resolved
          ? `page=${failure.pageId} element=${failure.elementId ?? "-"} action=${failure.action}`
          : "unresolved step";
        console.error(`FAIL ${failure.flowId}/${failure.stepId} (${where})\n  ${failure.error.split("\n")[0]}`);
      }
      for (const warning of result.warnings) {
        console.error(`WARN ${warning.test}: ${warning.detail.split("\n")[0]}`);
      }
      if (result.allowSuggestions.length) {
        console.log("Review e2e/evidence/<runId>/allow-suggestions.yaml before adding rules to the flow.");
      }
    }
    if (result.verdict === "fail") process.exitCode = 1;
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
