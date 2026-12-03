#!/usr/bin/env node
import { main as affected } from "./affected.mjs";
import { main as auth } from "./auth.mjs";
import { main as coverage } from "./coverage.mjs";
import { main as diff } from "./diff-page-map.mjs";
import { main as doctor } from "./doctor.mjs";
import { main as generate } from "./generate-spec.mjs";
import { main as observe } from "./observe.mjs";
import { main as reconcile } from "./reconcile.mjs";
import { main as runTests } from "./run.mjs";
import { main as validate } from "./validate-assets.mjs";

const COMMANDS = {
  validate,
  diff,
  observe,
  generate,
  run: runTests,
  auth,
  reconcile,
  coverage,
  affected,
  doctor,
};

const USAGE = `playwright-ui-mapper <command> [args]

Commands:
  validate    Validate page maps, flows, drafts, and drift reports
  diff        Compare two page maps (exit 0 no drift, 1 review, 2 safe update)
  observe     Capture a semantic inventory draft from a live route
  generate    Render flow assets into Playwright specs (--check in CI)
  run         Execute generated specs 3x and collect evidence
  auth        login | check | clear authentication state
  reconcile   Observe, diff, apply safe drift, regenerate, verify
  coverage    Report which TC/IT/SEC/PERF case ids each flow claims
  affected    List flows invalidated by changed page maps or flows
  doctor      Preflight: assets, runtime, auth state, BASE_URL, coverage
`;

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "--help" || command === "-h") {
  process.stdout.write(USAGE);
  process.exitCode = command ? 0 : 1;
} else if (!COMMANDS[command]) {
  process.stderr.write(`Unknown command '${command}'\n\n${USAGE}`);
  process.exitCode = 1;
} else {
  await COMMANDS[command](rest);
}
