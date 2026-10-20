import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";

import { generate } from "../../scripts/generate-spec.mjs";
import { observe } from "../../scripts/observe.mjs";
import { reconcile } from "../../scripts/reconcile.mjs";
import { run } from "../../scripts/run.mjs";
import { main as authMain } from "../../scripts/auth.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SITE = join(ROOT, "tests/fixtures/site");
const PROJECT = join(ROOT, "tests/fixtures/project");
const GENERATED = /e2e\/(tests|support|evidence|reports|\.auth)\//;

let workdir;
let projectRoot;
let siteRoot;
let server;
let baseUrl;

function skipGenerated(source) {
  return !GENERATED.test(source) && !source.endsWith(".draft.yaml");
}

async function copyProject() {
  await cp(PROJECT, projectRoot, {
    recursive: true,
    filter: (source) => skipGenerated(source.replace(PROJECT, "")),
  });
}

before(async () => {
  await mkdir(join(ROOT, "tests/fixtures/.tmp"), { recursive: true });
  workdir = await mkdtemp(join(ROOT, "tests/fixtures/.tmp/run-"));
  projectRoot = join(workdir, "project");
  siteRoot = join(workdir, "site");
  await mkdir(projectRoot, { recursive: true });
  await cp(SITE, siteRoot, { recursive: true });
  await copyProject();

  server = spawn(process.execPath, [
    join(siteRoot, "server.mjs"),
    "--dir", siteRoot,
    "--port", "0",
  ]);
  const port = await new Promise((resolvePort, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("fixture server did not start")), 10_000);
    server.stdout.on("data", (chunk) => {
      buffer += chunk;
      const match = /listening (\d+)/.exec(buffer);
      if (!match) return;
      clearTimeout(timer);
      resolvePort(Number(match[1]));
    });
    server.on("error", reject);
  });
  baseUrl = `http://127.0.0.1:${port}`;
  process.env.BASE_URL = baseUrl;
});

after(async () => {
  server?.kill();
  if (workdir && !process.env.KEEP_WORKDIR) await rm(workdir, { recursive: true, force: true });
  if (workdir && process.env.KEEP_WORKDIR) console.log(`kept ${workdir}`);
});

test("generated specs pass against the fixture site", async () => {
  const generated = await generate({ root: projectRoot });
  assert.deepEqual(generated.errors, []);
  const result = await run({
    root: projectRoot,
    repeat: 1,
    grep: "Open the fixture workspace",
  });
  assert.equal(result.verdict, "pass");
  const manifest = JSON.parse(await readFile(join(result.evidenceDir, "manifest.json"), "utf8"));
  assert.equal(manifest.verdict, "pass");
  assert.equal(manifest.tests.length, 1);
});

test("console warnings produce a warn verdict without failing", async () => {
  const result = await run({
    root: projectRoot,
    repeat: 1,
    grep: "Keep passing while surfacing",
  });
  assert.equal(result.verdict, "warn");
  assert.match(result.warnings[0].detail, /deprecated widget/);
});

test("observe captures a semantic inventory and aligns it to the baseline", async () => {
  const observation = await observe({
    root: projectRoot,
    page: "workspace",
    route: "/",
    baseUrl,
    merge: true,
  });
  const ids = observation.draft.elements.map((element) => element.proposedId);
  assert.ok(ids.includes("workspace"));
  assert.ok(ids.includes("review"));
  assert.ok(ids.includes("create"));

  const aligned = observation.alignment.aligned.map((entry) => entry.elementId).sort();
  assert.deepEqual(aligned, ["create-record", "main", "review-navigation", "workspace-heading"]);
  assert.equal(observation.observed.page.route, "/");
  assert.equal(observation.observed.elements.find((element) => element.id === "review-navigation").required, true);
});

test("form-env authentication writes reusable state and the login spec passes", async () => {
  process.env.FIXTURE_USER = "user@example.test";
  process.env.FIXTURE_PASS = "secret";
  const previous = process.exitCode;
  process.exitCode = 0;
  await authMain([
    "login",
    "--root", projectRoot,
    "--flow", "form-login",
    "--timeout", "15000",
  ]);
  assert.equal(process.exitCode, 0);
  process.exitCode = previous;
  const state = await readFile(join(projectRoot, "e2e/.auth/form-login.json"), "utf8");
  assert.match(state, /session/);

  const result = await run({
    root: projectRoot,
    repeat: 1,
    grep: "Sign in with environment credentials",
  });
  assert.equal(result.verdict, "pass");
});

test("failed diagnostics resolve to the step and suggest narrow allow rules", async () => {
  await writeFile(join(projectRoot, "e2e/flows/broken-requests.flow.yaml"), `schemaVersion: 1
id: broken-requests
title: Broken request detection
safety: read-only
pages:
  - workspace
authentication:
  mode: none
steps:
  - id: open
    page: workspace
    action: goto
    route: /broken.html
    expect:
      - type: url
        value: /broken.html
      - type: no-failed-requests
`);
  const generated = await generate({ root: projectRoot });
  assert.deepEqual(generated.errors, []);

  const result = await run({
    root: projectRoot,
    repeat: 1,
    grep: "Broken request detection",
  });
  assert.equal(result.verdict, "fail");
  assert.equal(result.failures[0].flowId, "broken-requests");
  assert.equal(result.failures[0].stepId, "open");
  assert.ok(result.allowSuggestions.some((rule) => rule.kind === "request" && rule.status === 404));

  await rm(join(projectRoot, "e2e/flows/broken-requests.flow.yaml"));
  await generate({ root: projectRoot });
});

test("reconcile repairs a renamed locator, regenerates, and re-runs green", async () => {
  await cp(join(SITE, "drift.html"), join(siteRoot, "index.html"));
  const result = await reconcile({
    root: projectRoot,
    maxRounds: 2,
    logs: () => {},
  });
  assert.equal(result.verdict, "repaired", JSON.stringify(result, null, 2));
  assert.ok(result.applied.some((change) => change.kind === "locator-changed"));

  const map = await readFile(join(projectRoot, "e2e/page-maps/workspace.page.yaml"), "utf8");
  assert.match(map, /name: Review queue/);
  const spec = await readFile(join(projectRoot, "e2e/tests/open-workspace.spec.ts"), "utf8");
  assert.match(spec, /name: "Review queue"/);
});
