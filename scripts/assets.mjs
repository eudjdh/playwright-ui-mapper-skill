import { readFile } from "node:fs/promises";
import { extname } from "node:path";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";

const SCHEMA_FILES = {
  pageMap: new URL("../schemas/page-map.schema.json", import.meta.url),
  flow: new URL("../schemas/flow.schema.json", import.meta.url),
  driftReport: new URL("../schemas/drift-report.schema.json", import.meta.url),
  draftPageMap: new URL("../schemas/draft-page-map.schema.json", import.meta.url),
};

let validatorsPromise;

export async function loadStructuredFile(path) {
  const source = await readFile(path, "utf8");
  if (extname(path).toLowerCase() === ".json") return JSON.parse(source);
  return parseYaml(source);
}

export async function validators() {
  if (!validatorsPromise) validatorsPromise = buildValidators();
  return validatorsPromise;
}

async function buildValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const entries = await Promise.all(
    Object.entries(SCHEMA_FILES).map(async ([name, url]) => {
      const schema = JSON.parse(await readFile(url, "utf8"));
      return [name, ajv.compile(schema)];
    }),
  );
  return Object.fromEntries(entries);
}

export function formatErrors(errors = []) {
  return errors.map((error) => {
    const location = error.instancePath || "/";
    return `${location} ${error.message}`;
  });
}

export function uniqueById(items, label) {
  const seen = new Set();
  const errors = [];
  for (const item of items) {
    if (seen.has(item.id)) errors.push(`${label} has duplicate id '${item.id}'`);
    seen.add(item.id);
  }
  return errors;
}

export function referencedTargets(flow) {
  const targets = new Set();
  for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
    if (step.target) targets.add(step.target);
    for (const assertion of step.expect) {
      if (assertion.target) targets.add(assertion.target);
    }
  }
  return targets;
}
