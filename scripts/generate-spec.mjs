#!/usr/bin/env node
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { validateAssetPaths } from "./validate-assets.mjs";
import {
  GENERATOR_VERSION,
  renderAuthSetup,
  renderSpec,
} from "./lib/render.mjs";
import {
  absolutePaths,
  generatedAuthSetupName,
  generatedSpecName,
  listGeneratedSpecs,
  loadAssetSet,
  loadLayout,
  projectRoot,
  readIfExists,
  writeIfChanged,
} from "./lib/project.mjs";

const RUNTIME_TEMPLATE = new URL("../templates/ui-mapper-runtime.ts", import.meta.url);

export function parseArgs(argv) {
  const out = { root: process.cwd(), check: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--root") out.root = argv[++index];
    else if (name === "--check") out.check = true;
    else if (name === "--json") out.json = true;
    else if (name === "--update-runtime") out.updateRuntime = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  return out;
}

const EXPORT_PATTERN = /export\s+(?:async\s+)?(?:function|const|let|var|class|interface|type)\s+([A-Za-z_$][\w$]*)/g;
const REEXPORT_PATTERN = /export\s*\{([^}]*)\}/g;
const RUNTIME_IMPORT_PATTERN = /import\s*\{([^}]+)\}\s*from\s*"\.\.\/support\/ui-mapper-runtime"/g;

/** Names re-exported by a runtime support file. */
export function runtimeExports(source) {
  const names = new Set();
  for (const match of source.matchAll(EXPORT_PATTERN)) names.add(match[1]);
  for (const match of source.matchAll(REEXPORT_PATTERN)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name.trim());
    }
  }
  return names;
}

/** Names the generated specs import from the runtime support file. */
export function requiredRuntimeExports(outputs) {
  const names = new Set();
  for (const output of outputs) {
    for (const match of String(output.source).matchAll(RUNTIME_IMPORT_PATTERN)) {
      for (const part of match[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name) names.add(name.trim());
      }
    }
  }
  return names;
}

export function missingRuntimeExports(source, required) {
  const available = runtimeExports(source);
  return [...required].filter((name) => !available.has(name)).sort();
}

export async function generate({ root, check = false, updateRuntime = false }) {
  const layout = await loadLayout(root);
  const assetSet = await loadAssetSet(root, layout);
  const paths = absolutePaths(root, layout);
  const errors = await validateAssetPaths({
    pageMaps: assetSet.maps.map((entry) => entry.path),
    flows: assetSet.flows.map((entry) => entry.path),
  });
  if (errors.length) return { errors, stale: [], missingSupport: false, outputs: [] };
  if (!assetSet.flows.length) {
    errors.push(`${layout.flowDir}: no *.flow.yaml assets found`);
  }

  const maps = assetSet.maps.map((entry) => entry.map);
  const outputs = [];
  const stale = [];

  for (const { flow } of assetSet.flows) {
    const specPath = join(paths.testDir, generatedSpecName(flow.id));
    const specSource = renderSpec({ flow, maps, generatorVersion: GENERATOR_VERSION });
    outputs.push({ path: specPath, source: specSource, kind: "spec", flowId: flow.id });

    const authSource = renderAuthSetup({ flow, maps, generatorVersion: GENERATOR_VERSION });
    if (authSource) {
      const authPath = join(paths.testDir, generatedAuthSetupName(flow.id));
      outputs.push({ path: authPath, source: authSource, kind: "auth-setup", flowId: flow.id });
    }
  }

  const supportPath = join(paths.supportDir, "ui-mapper-runtime.ts");
  const templateSource = await readFile(RUNTIME_TEMPLATE, "utf8");
  let supportSource = await readIfExists(supportPath);
  const missingSupport = supportSource === null;
  let supportWritten = false;

  if (!check && missingSupport) {
    supportWritten = await writeIfChanged(supportPath, templateSource);
    supportSource = templateSource;
  } else if (!check && updateRuntime && supportSource !== templateSource) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await copyFile(supportPath, `${supportPath}.bak-${stamp}`).catch(() => {});
    supportWritten = await writeIfChanged(supportPath, templateSource);
    supportSource = templateSource;
  }

  const runtimeOutdated = supportSource !== null && supportSource !== templateSource;
  const requiredExports = requiredRuntimeExports(outputs);
  const missingExports = supportSource === null
    ? []
    : missingRuntimeExports(supportSource, requiredExports);
  if (missingExports.length) {
    errors.push(
      `${relative(root, supportPath)} is missing export(s) ${missingExports.join(", ")} ` +
        "required by the generated specs; run `ui-mapper generate --update-runtime`",
    );
  }

  const expectedSpecs = new Set(outputs.map((output) => output.path));
  const generatedSpecs = await listGeneratedSpecs(paths.testDir);
  const removed = [];
  for (const spec of generatedSpecs) {
    if (expectedSpecs.has(spec.path)) continue;
    stale.push({ path: spec.path, reason: "orphan", detail: "generated spec has no matching flow" });
    if (!check) {
      await rm(spec.path);
      removed.push(spec.path);
    }
  }

  const changed = [];
  for (const output of outputs) {
    const current = await readIfExists(output.path);
    if (check) {
      if (current === null) {
        stale.push({ path: output.path, reason: "missing", detail: "generated file does not exist" });
      } else if (current !== output.source) {
        stale.push({
          path: output.path,
          reason: "outdated",
          detail: firstDifference(output.source, current),
        });
      }
    } else if (await writeIfChanged(output.path, output.source)) {
      changed.push(output.path);
    }
  }


  return {
    errors,
    stale,
    missingSupport,
    runtimeOutdated,
    missingExports,
    outputs,
    changed,
    removed,
    supportWritten,
    supportPath,
    checked: check,
  };
}

function firstDifference(expected, actual) {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  const limit = Math.max(expectedLines.length, actualLines.length);
  for (let index = 0; index < limit; index += 1) {
    if (expectedLines[index] !== actualLines[index]) {
      return `line ${index + 1}:\n  generated: ${JSON.stringify(expectedLines[index] ?? "<eof>")}\n  on disk:   ${JSON.stringify(actualLines[index] ?? "<eof>")}`;
    }
  }
  return "content differs";
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const root = projectRoot(args.root);
  try {
    const result = await generate({ root, check: args.check, updateRuntime: args.updateRuntime });
    if (result.errors.length) {
      if (args.json) {
        process.stdout.write(`${JSON.stringify({ ok: false, errors: result.errors }, null, 2)}\n`);
      } else {
        for (const error of result.errors) console.error(`ERROR ${error}`);
      }
      process.exitCode = 1;
      return;
    }
    if (args.check) {
      const problems = [...result.stale];
      if (result.missingSupport) {
        problems.push({
          path: result.supportPath,
          reason: "missing",
          detail: "run ui-mapper generate once to vendor the runtime support file",
        });
      }
      if (problems.length) {
        if (args.json) {
          process.stdout.write(`${JSON.stringify({ ok: false, problems }, null, 2)}\n`);
        } else {
          console.error("Generated specs are out of date:");
          for (const problem of problems) {
            console.error(`ERROR ${relative(root, problem.path)} (${problem.reason}): ${problem.detail}`);
          }
          console.error("Run: ui-mapper generate");
        }
        process.exitCode = 1;
        return;
      }
      if (result.runtimeOutdated) {
        console.error(
          `WARN ${relative(root, result.supportPath)} differs from the bundled runtime; ` +
            "run `ui-mapper generate --update-runtime` to refresh it",
        );
      }
      if (args.json) {
        process.stdout.write(`${JSON.stringify({
          ok: true,
          files: result.outputs.length,
          runtimeOutdated: result.runtimeOutdated,
        }, null, 2)}\n`);
      } else {
        console.log(`Generated specs are up to date (${result.outputs.length} files).`);
      }
      return;
    }
    if (args.json) {
      process.stdout.write(`${JSON.stringify({
        ok: true,
        changed: result.changed.map((path) => relative(root, path)),
        removed: result.removed.map((path) => relative(root, path)),
        support: result.supportWritten ? relative(root, result.supportPath) : null,
      }, null, 2)}\n`);
      return;
    }
    for (const path of result.changed) {
      console.log(`wrote ${relative(root, path)}`);
    }
    for (const path of result.removed) {
      console.log(`removed ${relative(root, path)}`);
    }
    if (result.supportWritten) console.log(`wrote ${relative(root, result.supportPath)}`);
    if (args.updateRuntime && result.runtimeOutdated && !result.supportWritten) {
      console.log("runtime support file already matches the bundled template");
    }
    if (!result.changed.length && !result.removed.length) {
      console.log(`Generated specs are already up to date (${result.outputs.length} files).`);
    }
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
