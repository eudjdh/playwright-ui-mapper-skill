#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import {
  formatErrors,
  loadStructuredFile,
  uniqueById,
  validators,
} from "./assets.mjs";
import { createElementIndex, inheritCycle } from "./lib/inherit.mjs";

const UNSAFE_IN_READ_ONLY = new Set(["write", "destructive", "resource-intensive"]);

export function parseArgs(argv) {
  const out = { pageMaps: [], flows: [], driftReports: [], drafts: [] };
  const names = {
    "--page-map": "pageMaps",
    "--flow": "flows",
    "--drift-report": "driftReports",
    "--draft": "drafts",
  };
  for (let index = 0; index < argv.length; index += 2) {
    const key = names[argv[index]];
    const value = argv[index + 1];
    if (!key || !value) {
      throw new Error(`Unknown or incomplete argument '${argv[index] ?? ""}'`);
    }
    out[key].push(value);
  }
  if (!out.pageMaps.length && !out.flows.length && !out.driftReports.length && !out.drafts.length) {
    throw new Error("Provide at least one --page-map, --flow, --drift-report, or --draft");
  }
  return out;
}

export async function validateAssetPaths(paths) {
  const compiled = await validators();
  const errors = [];
  const pageMaps = await loadMany(paths.pageMaps ?? [], compiled.pageMap, errors);
  const flows = await loadMany(paths.flows ?? [], compiled.flow, errors);
  await loadMany(paths.driftReports ?? [], compiled.driftReport, errors);
  await loadMany(paths.drafts ?? [], compiled.draftPageMap, errors);

  for (const [path, map] of pageMaps) validatePageMap(path, map, errors);
  for (const [path, flow] of flows) validateFlow(path, flow, errors);
  validateInheritance(pageMaps, errors);
  validateReferences(pageMaps, flows, errors);
  return errors;
}

async function loadMany(paths, validate, errors) {
  const loaded = [];
  for (const path of paths) {
    try {
      const asset = await loadStructuredFile(path);
      if (!validate(asset)) {
        errors.push(...formatErrors(validate.errors).map((error) => `${path}: ${error}`));
        continue;
      }
      loaded.push([path, asset]);
    } catch (error) {
      errors.push(`${path}: ${error.message}`);
    }
  }
  return loaded;
}

export function validatePageMapValue(path, map) {
  const errors = [];
  validatePageMap(path, map, errors);
  return errors;
}

function validatePageMap(path, map, errors) {
  errors.push(...uniqueById(map.elements, `${path}: elements`));
  const ids = new Set(map.elements.map((element) => element.id));
  for (const element of map.elements) {
    if (element.landmark && !ids.has(element.landmark)) {
      errors.push(`${path}: element '${element.id}' references unknown landmark '${element.landmark}'`);
    }
  }
  for (const variant of map.variants ?? []) {
    for (const override of variant.visibilityOverrides) {
      if (!ids.has(override.element)) {
        errors.push(`${path}: variant '${variant.id}' references unknown element '${override.element}'`);
      }
    }
  }
}

export function validateFlowValue(path, flow) {
  const errors = [];
  validateFlow(path, flow, errors);
  return errors;
}

function validateFlow(path, flow, errors) {
  errors.push(...uniqueById(flow.steps, `${path}: steps`));
  errors.push(...uniqueById(flow.allow ?? [], `${path}: allow`));
  validateAllowRules(path, flow.allow ?? [], errors);
  for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
    if (!flow.pages.includes(step.page)) {
      errors.push(`${path}: step '${step.id}' references undeclared page '${step.page}'`);
    }
    if (step.action === "goto" && !step.route) {
      errors.push(`${path}: goto step '${step.id}' requires route`);
    }
    if (!["goto", "observe", "press", "raw"].includes(step.action) && !step.target) {
      errors.push(`${path}: ${step.action} step '${step.id}' requires target`);
    }
    validateStepShape(path, step, errors);
    for (const assertion of step.expect) {
      validateAssertion(path, step.id, assertion, errors);
      if (assertion.page && !flow.pages.includes(assertion.page)) {
        errors.push(`${path}: assertion in '${step.id}' references undeclared page '${assertion.page}'`);
      }
    }
  }
  validateCovers(path, flow, errors);
  validateMatrix(path, flow, errors);
  validateAuthentication(path, flow.authentication, errors);
}

const CATCH_ALL_PATTERNS = new Set([".*", "^.*$", "(.*)", "^.*", ".*$", "/.*/"]);

function validateAllowRules(path, rules, errors) {
  for (const rule of rules) {
    if (CATCH_ALL_PATTERNS.has(rule.pattern.trim())) {
      errors.push(`${path}: allow rule '${rule.id}' must not suppress every ${rule.kind} entry`);
    }
    try {
      new RegExp(rule.pattern);
    } catch (error) {
      errors.push(`${path}: allow rule '${rule.id}' has an invalid pattern: ${error.message}`);
    }
    if (rule.kind !== "request" && rule.status !== undefined) {
      errors.push(`${path}: allow rule '${rule.id}' only accepts status for request rules`);
    }
  }
}

function validateStepShape(path, step, errors) {
  const hasValue = step.value !== undefined;
  const hasEnv = step.valueFromEnv !== undefined;
  if (hasValue && hasEnv) {
    errors.push(`${path}: step '${step.id}' cannot use both value and valueFromEnv`);
  }
  if (["fill", "select", "press"].includes(step.action) && !hasValue && !hasEnv) {
    errors.push(`${path}: ${step.action} step '${step.id}' requires value or valueFromEnv`);
  }
  if (hasValue && ["fill", "select", "press"].includes(step.action) &&
      typeof step.value !== "string") {
    errors.push(`${path}: ${step.action} step '${step.id}' requires a string value`);
  }
  if (["goto", "click", "check", "uncheck", "observe", "hover"].includes(step.action) &&
      (hasValue || hasEnv)) {
    errors.push(`${path}: ${step.action} step '${step.id}' does not accept a value`);
  }
  if (step.action !== "goto" && step.route) {
    errors.push(`${path}: non-goto step '${step.id}' does not accept route`);
  }
  if (step.action === "goto" && step.target) {
    errors.push(`${path}: goto step '${step.id}' does not accept target`);
  }
  if (step.soft && step.expect.some((assertion) => assertion.type.startsWith("no-"))) {
    errors.push(`${path}: step '${step.id}' cannot soften diagnostic assertions`);
  }
  if (step.action === "raw" && !step.code) {
    errors.push(`${path}: raw step '${step.id}' requires code`);
  }
  if (step.action === "raw" && (step.target || step.route || hasValue || hasEnv)) {
    errors.push(`${path}: raw step '${step.id}' accepts only code`);
  }
  if (step.action !== "raw" && step.code !== undefined) {
    errors.push(`${path}: code is only valid on a raw step ('${step.id}')`);
  }
}

function validateAssertion(path, stepId, assertion, errors) {
  const targetTypes = new Set(["visible", "hidden", "focused", "text", "count", "attribute"]);
  const valueTypes = new Set(["url", "text", "count", "attribute"]);
  const matchTypes = new Set(["url", "text", "attribute"]);
  if (targetTypes.has(assertion.type) && !assertion.target) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' requires target`);
  }
  if (valueTypes.has(assertion.type) && assertion.value === undefined) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' requires value`);
  }
  if (assertion.match !== undefined && !matchTypes.has(assertion.type)) {
    errors.push(`${path}: match is not supported by ${assertion.type} assertion in '${stepId}'`);
  }
  if (assertion.match === "regex" && typeof assertion.value === "string") {
    try {
      new RegExp(assertion.value);
    } catch (error) {
      errors.push(`${path}: regex assertion in '${stepId}' is invalid: ${error.message}`);
    }
  }
  const templated = typeof assertion.value === "string" &&
    /^\{\{\s*[A-Za-z_][A-Za-z0-9_-]*\s*\}\}$/.test(assertion.value.trim());
  if (assertion.type === "count" && !templated && typeof assertion.value !== "number") {
    errors.push(`${path}: count assertion in '${stepId}' requires a numeric value`);
  }
  if (assertion.type === "count" && !templated &&
      (!Number.isInteger(assertion.value) || assertion.value < 0)) {
    errors.push(`${path}: count assertion in '${stepId}' requires a non-negative integer`);
  }
  if (["url", "text", "attribute"].includes(assertion.type) &&
      !templated && typeof assertion.value !== "string") {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' requires a string value`);
  }
  if (assertion.type === "attribute" && !assertion.attribute) {
    errors.push(`${path}: attribute assertion in '${stepId}' requires attribute`);
  }
  if (assertion.type.startsWith("no-") &&
      (assertion.target || assertion.value !== undefined || assertion.attribute)) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' accepts no operands`);
  }
  if (["visible", "hidden", "focused"].includes(assertion.type) &&
      (assertion.value !== undefined || assertion.attribute)) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' accepts only target`);
  }
  if (assertion.type === "url" && (assertion.target || assertion.attribute)) {
    errors.push(`${path}: url assertion in '${stepId}' accepts only value`);
  }
  if (["text", "count"].includes(assertion.type) && assertion.attribute) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' does not accept attribute`);
  }
  if (assertion.type === "screenshot") {
    if (!assertion.name) {
      errors.push(`${path}: screenshot assertion in '${stepId}' requires name`);
    }
    if (assertion.maxDiffPixels !== undefined && assertion.maxDiffPixelRatio !== undefined) {
      errors.push(`${path}: screenshot assertion in '${stepId}' accepts maxDiffPixels or maxDiffPixelRatio, not both`);
    }
  }
  if (["a11y", "performance"].includes(assertion.type) && assertion.target) {
    errors.push(`${path}: ${assertion.type} assertion in '${stepId}' scans the page, not a target`);
  }
  if (assertion.type === "a11y" && assertion.impact !== undefined &&
      !["minor", "moderate", "serious", "critical"].includes(assertion.impact)) {
    errors.push(`${path}: a11y assertion in '${stepId}' has unknown impact '${assertion.impact}'`);
  }
  if (assertion.type === "performance") {
    if (!assertion.metric) {
      errors.push(`${path}: performance assertion in '${stepId}' requires metric`);
    }
    if (typeof assertion.max !== "number" || assertion.max <= 0) {
      errors.push(`${path}: performance assertion in '${stepId}' requires a positive max in milliseconds`);
    }
  }
  if (assertion.type !== "performance" && assertion.max !== undefined) {
    errors.push(`${path}: max is only valid on a performance assertion ('${stepId}')`);
  }
}

const CASE_ID = /^(?:TC|IT|SEC|PERF)-[A-Z][A-Z0-9]*-\d{3,}$/;
const TEMPLATE_TOKEN = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g;

function validateCovers(path, flow, errors) {
  const seen = new Set();
  for (const id of flow.covers ?? []) {
    if (!CASE_ID.test(id)) {
      errors.push(`${path}: covers entry '${id}' is not a TC/IT/SEC/PERF case id`);
    }
    if (seen.has(id)) {
      errors.push(`${path}: covers lists '${id}' more than once`);
    }
    seen.add(id);
  }
}

function collectTemplateTokens(value, tokens) {
  if (typeof value === "string") {
    for (const match of value.matchAll(TEMPLATE_TOKEN)) tokens.add(match[1]);
    return tokens;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTemplateTokens(item, tokens);
    return tokens;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectTemplateTokens(item, tokens);
  }
  return tokens;
}

function validateMatrix(path, flow, errors) {
  const tokens = new Set();
  for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
    collectTemplateTokens(step.value, tokens);
    collectTemplateTokens(step.route, tokens);
    collectTemplateTokens(step.code, tokens);
    for (const assertion of step.expect) {
      collectTemplateTokens(assertion.value, tokens);
      collectTemplateTokens(assertion.name, tokens);
    }
  }
  collectTemplateTokens(flow.title, tokens);
  collectTemplateTokens(flow.description, tokens);

  const rows = flow.matrix ?? [];
  if (!rows.length) {
    if (tokens.size) {
      errors.push(`${path}: uses {{${[...tokens][0]}}} but declares no matrix`);
    }
    return;
  }
  const keys = new Set();
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row) || !Object.keys(row).length) {
      errors.push(`${path}: matrix row ${index + 1} must be a non-empty object`);
      continue;
    }
    for (const key of Object.keys(row)) {
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
        errors.push(`${path}: matrix row ${index + 1} has an invalid key '${key}'`);
      }
      keys.add(key);
    }
  }
  for (const token of tokens) {
    if (!keys.has(token)) {
      errors.push(`${path}: token {{${token}}} is not declared by any matrix row`);
    }
  }
}

function validateAuthentication(path, authentication, errors) {
  if (authentication.mode === "manual-state" && !authentication.statePathEnv) {
    errors.push(`${path}: manual-state authentication requires statePathEnv`);
  }
  if (authentication.mode === "form-env") {
    if (!authentication.usernameEnv || !authentication.passwordEnv) {
      errors.push(`${path}: form-env authentication requires usernameEnv and passwordEnv`);
    }
    if (!authentication.login) {
      errors.push(`${path}: form-env authentication requires a login block`);
    }
  }
  if (authentication.mode !== "form-env" && authentication.login) {
    errors.push(`${path}: login block is only valid for form-env authentication`);
  }
  if (authentication.mode === "api-setup") {
    errors.push(`${path}: api-setup authentication is not supported yet; use manual-state or form-env`);
  }
  for (const assertion of authentication.login?.success ?? []) {
    validateAssertion(path, "login.success", assertion, errors);
  }
}

function validateInheritance(pageMaps, errors) {
  const byId = new Map(pageMaps.map(([path, map]) => [map.page.id, { path, map }]));
  for (const [path, map] of pageMaps) {
    for (const parentId of map.inherits ?? []) {
      if (parentId === map.page.id) {
        errors.push(`${path}: page map '${map.page.id}' cannot inherit itself`);
        continue;
      }
      if (!byId.has(parentId)) {
        errors.push(`${path}: inherits unknown page map '${parentId}'`);
      }
    }
  }
  const cycle = inheritCycle(pageMaps.map(([, map]) => map));
  if (cycle) errors.push(`inherits cycle: ${cycle.join(" -> ")}`);
  for (const [path, map] of pageMaps) {
    for (const parentId of map.inherits ?? []) {
      const parent = byId.get(parentId)?.map;
      if (!parent) continue;
      const inherited = new Set(parent.elements.map((element) => element.id));
      for (const element of map.elements) {
        if (inherited.has(element.id)) {
          errors.push(`${path}: element '${element.id}' is declared by both this map and inherited '${parentId}'`);
        }
      }
    }
  }
}

function validateReferences(pageMaps, flows, errors) {
  const mapsById = new Map();
  for (const [path, map] of pageMaps) {
    if (mapsById.has(map.page.id)) {
      errors.push(`${path}: duplicate page map id '${map.page.id}'`);
    }
    mapsById.set(map.page.id, { path, map });
  }
  let index = null;
  try {
    index = createElementIndex([...mapsById.values()].map((entry) => entry.map));
  } catch (error) {
    errors.push(error.message);
  }
  for (const [flowPath, flow] of flows) {
    const elementsByPage = new Map();
    const elementOwners = new Map();
    for (const pageId of flow.pages) {
      const entry = mapsById.get(pageId);
      if (!entry) {
        errors.push(`${flowPath}: references missing page map '${pageId}'`);
        continue;
      }
      const pageElements = new Map();
      const visible = index ? index.elements(pageId) : new Map(entry.map.elements.map((element) => [element.id, element]));
      for (const element of visible.values()) {
        const owner = element.owner ?? pageId;
        const previous = elementOwners.get(element.id);
        if (previous && previous.owner !== owner) {
          errors.push(`${flowPath}: element id '${element.id}' exists on both ` +
            `'${previous.page}' and '${pageId}'`);
        }
        elementOwners.set(element.id, { page: pageId, owner });
        const ownerEntry = mapsById.get(owner) ?? entry;
        pageElements.set(element.id, { element, mapPath: ownerEntry.path });
      }
      elementsByPage.set(pageId, pageElements);
    }
    for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
      if (step.target) {
        validateTarget(flowPath, flow.id, step.id, step.page, step.target,
          elementsByPage, errors);
        validateActionCompatibility(flowPath, step, elementsByPage, errors);
      }
      for (const assertion of step.expect) {
        if (!assertion.target) continue;
        validateTarget(flowPath, flow.id, step.id, assertion.page ?? step.page,
          assertion.target, elementsByPage, errors);
      }
    }
    if (flow.safety === "read-only") {
      validateReadOnlyFlow(flowPath, flow, elementsByPage, errors);
    }
  }
}

function validateTarget(flowPath, flowId, stepId, pageId, target, pages, errors) {
  const entry = pages.get(pageId)?.get(target);
  if (!entry) {
    errors.push(`${flowPath}: step '${stepId}' targets '${target}' outside page '${pageId}'`);
    return;
  }
  if (!(entry.element.requiredBy ?? []).includes(flowId)) {
    errors.push(`${entry.mapPath}: element '${target}' must list flow '${flowId}' in requiredBy`);
  }
}

const ACTION_REQUIREMENT = {
  click: "click",
  fill: "fill",
  check: "check",
  uncheck: "check",
  select: "select",
  press: "press",
  hover: "hover",
};

function validateActionCompatibility(flowPath, step, pages, errors) {
  const required = ACTION_REQUIREMENT[step.action];
  if (!required) return;
  const element = pages.get(step.page)?.get(step.target)?.element;
  if (!element?.actions?.length) return;
  if (!element.actions.includes(required)) {
    errors.push(`${flowPath}: step '${step.id}' performs ${step.action} on element ` +
      `'${step.target}' which declares actions [${element.actions.join(", ")}]`);
  }
}

function validateReadOnlyFlow(path, flow, pages, errors) {
  for (const step of [...flow.steps, ...(flow.cleanup ?? [])]) {
    if (!step.target || ["goto", "observe"].includes(step.action)) continue;
    const element = pages.get(step.page)?.get(step.target)?.element;
    if (element && UNSAFE_IN_READ_ONLY.has(element.safety)) {
      errors.push(`${path}: read-only flow acts on ${element.safety} element '${step.target}'`);
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const paths = parseArgs(argv);
    const errors = await validateAssetPaths(paths);
    if (errors.length) {
      for (const error of errors) console.error(`ERROR ${error}`);
      process.exitCode = 1;
      return;
    }
    console.log("Assets are valid.");
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
