// Deterministic renderer: page maps + flows -> Playwright TypeScript.
//
// This module is intentionally pure. It never touches the filesystem, never
// reads the clock, and never falls back to a looser locator when a translation
// is ambiguous. Unsupported input throws.

import { createHash } from "node:crypto";

import { createElementIndex } from "./inherit.mjs";

export const GENERATOR_VERSION = "0.3.0";

const RUNTIME_IMPORT = "../support/ui-mapper-runtime";

const ACTION_METHOD = {
  click: "click",
  fill: "fill",
  check: "check",
  uncheck: "uncheck",
  select: "selectOption",
  hover: "hover",
};

const ACTION_REQUIREMENT = {
  click: "click",
  fill: "fill",
  check: "check",
  uncheck: "check",
  select: "select",
  press: "press",
  hover: "hover",
};

const ALLOW_KINDS = new Set(["console", "pageerror", "request"]);

export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function renderLocator(locator, pageVar = "page") {
  if (locator.unique === false) {
    throw new Error(
      `Locator '${describeLocator(locator)}' is recorded as ambiguous; resolve it to a unique strategy before generating`,
    );
  }
  switch (locator.strategy) {
    case "role": {
      const options = [];
      if (locator.name !== undefined) options.push(`name: ${literal(locator.name)}`);
      options.push(`exact: ${locator.exact !== false}`);
      return `${pageVar}.getByRole(${literal(locator.role)}, { ${options.join(", ")} })`;
    }
    case "label":
      return `${pageVar}.getByLabel(${literal(locator.value)}, { exact: ${locator.exact !== false} })`;
    case "testId":
      return `${pageVar}.getByTestId(${literal(locator.value)})`;
    case "placeholder":
      return `${pageVar}.getByPlaceholder(${literal(locator.value)}, { exact: ${locator.exact !== false} })`;
    case "text":
      return `${pageVar}.getByText(${literal(locator.value)}, { exact: ${locator.exact !== false} })`;
    case "href":
      return `${pageVar}.locator(${literal(`a[href="${cssEscape(locator.value)}"]`)})`;
    default:
      throw new Error(`Unknown locator strategy '${locator.strategy}'`);
  }
}

export function renderUrlMatcher(assertion) {
  const value = String(assertion.value);
  if (assertion.match === "regex") return `new RegExp(${literal(value)})`;
  if (assertion.match === "contains") return `new RegExp(${literal(escapeRegex(value))})`;
  return `new RegExp(${literal(`${escapeRegex(value)}(?:[/?#]|$)`)})`;
}

export function renderTextMatcher(assertion) {
  const value = String(assertion.value);
  if (assertion.match === "regex") return `new RegExp(${literal(value)})`;
  return literal(value);
}

function renderAttributeMatcher(assertion) {
  const value = String(assertion.value);
  if (assertion.match === "regex") return `new RegExp(${literal(value)})`;
  if (assertion.match === "contains") return `new RegExp(${literal(escapeRegex(value))})`;
  return literal(value);
}

function expectCall(soft) {
  return soft ? "expect.soft" : "expect";
}

function screenshotName(assertion) {
  const name = String(assertion.name);
  return name.endsWith(".png") ? name : `${name}.png`;
}

function screenshotOptions(assertion) {
  const options = [];
  if (assertion.maxDiffPixelRatio !== undefined) {
    options.push(`maxDiffPixelRatio: ${assertion.maxDiffPixelRatio}`);
  }
  if (assertion.maxDiffPixels !== undefined) {
    options.push(`maxDiffPixels: ${assertion.maxDiffPixels}`);
  }
  if (assertion.fullPage !== undefined) {
    options.push(`fullPage: ${Boolean(assertion.fullPage)}`);
  }
  return options.length ? `, { ${options.join(", ")} }` : "";
}

function a11yOptions(assertion) {
  const options = [];
  if (assertion.impact !== undefined) options.push(`impact: ${literal(assertion.impact)}`);
  if (assertion.ignore?.length) {
    options.push(`ignore: [${assertion.ignore.map((rule) => literal(rule)).join(", ")}]`);
  }
  return options.length ? `, { ${options.join(", ")} }` : "";
}

export function renderAssertion(assertion, context, options = {}) {
  const assertFn = expectCall(Boolean(options.soft));
  const locator = assertion.target
    ? context.locator(assertion.page ?? options.stepPage, assertion.target)
    : null;

  switch (assertion.type) {
    case "visible":
      return `await ${assertFn}(${locator}).toBeVisible();`;
    case "hidden":
      return `await ${assertFn}(${locator}).toBeHidden();`;
    case "focused":
      return `await ${assertFn}(${locator}).toBeFocused();`;
    case "url":
      return `await ${assertFn}(page).toHaveURL(${renderUrlMatcher(assertion)});`;
    case "text":
      if (assertion.match === "contains") {
        return `await ${assertFn}(${locator}).toContainText(${literal(String(assertion.value))});`;
      }
      return `await ${assertFn}(${locator}).toHaveText(${renderTextMatcher(assertion)});`;
    case "count":
      return `await ${assertFn}(${locator}).toHaveCount(${assertion.value});`;
    case "attribute":
      return `await ${assertFn}(${locator}).toHaveAttribute(${literal(assertion.attribute)}, ${renderAttributeMatcher(assertion)});`;
    case "screenshot": {
      const subject = locator ?? "page";
      return `await ${assertFn}(${subject}).toHaveScreenshot(${literal(screenshotName(assertion))}${screenshotOptions(assertion)});`;
    }
    case "a11y":
      return `await scanA11y(page${a11yOptions(assertion)});`;
    case "performance":
      return `await expectNavigationTiming(page, ${literal(assertion.metric)}, ${Number(assertion.max)});`;
    case "no-console-errors":
      return `diagnostics.assertClean("console");`;
    case "no-page-errors":
      return `diagnostics.assertClean("pageerror");`;
    case "no-failed-requests":
      return `diagnostics.assertClean("request");`;
    default:
      throw new Error(`Unknown assertion type '${assertion.type}'`);
  }
}

export function stepTitle(step, context) {
  const suffix = step.target
    ? context.intent(step.page, step.target)
    : step.action === "goto"
      ? `goto ${step.route}`
      : step.action;
  return `[${context.flow.id}/${step.id}] ${suffix}`;
}

export function renderAction(step, context) {
  switch (step.action) {
    case "goto":
      if (!step.route) throw new Error(`goto step '${step.id}' is missing a route`);
      return `await page.goto(${literal(step.route)});`;
    case "observe":
      return null;
    case "raw": {
      if (!step.code) throw new Error(`raw step '${step.id}' is missing code`);
      const lines = String(step.code)
        .split("\n")
        .map((line) => line.replace(/\s+$/, ""))
        .filter((line) => line.length > 0);
      if (!lines.length) throw new Error(`raw step '${step.id}' has empty code`);
      return lines;
    }
    case "press": {
      const value = stepValue(step);
      if (!step.target) return `await page.keyboard.press(${value});`;
      return `await ${context.locator(step.page, step.target)}.press(${value});`;
    }
    default: {
      if (!step.target) throw new Error(`${step.action} step '${step.id}' is missing a target`);
      const method = ACTION_METHOD[step.action];
      if (!method) throw new Error(`Unknown action '${step.action}'`);
      const locator = context.locator(step.page, step.target);
      const required = ACTION_REQUIREMENT[step.action];
      const declared = context.actions(step.page, step.target);
      if (declared?.length && !declared.includes(required)) {
        throw new Error(
          `Step '${step.id}' performs ${step.action} on element '${step.target}' which declares [${declared.join(", ")}]`,
        );
      }
      if (step.action === "fill" || step.action === "select") {
        return `await ${locator}.${method}(${stepValue(step)});`;
      }
      return `await ${locator}.${method}();`;
    }
  }
}

function stepValue(step) {
  if (step.valueFromEnv) return `requiredEnv(${literal(step.valueFromEnv)})`;
  if (step.value === undefined) throw new Error(`Step '${step.id}' is missing a value`);
  return literal(String(step.value));
}

export function allowLiterals(flow) {
  return (flow.allow ?? []).map((rule) => {
    if (!ALLOW_KINDS.has(rule.kind)) throw new Error(`Unknown allow kind '${rule.kind}'`);
    const parts = [`kind: ${literal(rule.kind)}`, `pattern: ${literal(rule.pattern)}`];
    if (rule.status !== undefined) {
      if (rule.kind !== "request") throw new Error(`allow rule '${rule.id}' sets status on ${rule.kind}`);
      parts.push(`status: ${rule.status}`);
    }
    if (rule.reason) parts.push(`reason: ${literal(rule.reason)}`);
    return `{ ${parts.join(", ")} }`;
  });
}

export function renderSpec({ flow, maps, generatorVersion = GENERATOR_VERSION }) {
  const cases = expandFlowCases(flow);
  const uses = {
    diagnostics: false,
    requiredEnv: flow.authentication.mode === "manual-state",
    a11y: false,
    performance: false,
  };
  const rendered = [];
  for (const entry of cases) {
    const context = createContext({ flow: entry.flow, maps });
    const body = [];
    for (const step of entry.flow.steps) body.push(...renderStep(step, context, uses), "");
    const cleanup = (entry.flow.cleanup ?? []).map((step) => renderStep(step, context, uses, "cleanup"));
    rendered.push({ entry, body, cleanup });
  }

  const allow = allowLiterals(flow);
  const runtimeImports = ["expect", "test"];
  if (uses.requiredEnv) runtimeImports.push("requiredEnv");
  if (uses.a11y) runtimeImports.push("scanA11y");
  if (uses.performance) runtimeImports.push("expectNavigationTiming");

  const head = [
    ...generatedHeader({ flow, maps, generatorVersion }),
    `import { ${runtimeImports.join(", ")} } from ${literal(RUNTIME_IMPORT)};`,
    "",
    renderUse(flow, allow),
    "",
  ];

  const blocks = [];
  for (const item of rendered) {
    if (blocks.length) blocks.push("");
    blocks.push(...renderTestBlock(item, uses));
  }

  return `${[...head, ...blocks].join("\n")}\n`;
}

function renderTestBlock({ entry, body, cleanup }, uses) {
  const lines = [
    `test(${literal(entry.title)}, async ({ page${uses.diagnostics ? ", diagnostics" : ""} }) => {`,
    "",
  ];
  const inner = [];
  const hasCleanup = cleanup.some((lines) => lines.length);
  if (hasCleanup) {
    inner.push("  try {");
    inner.push(...body.map((line) => (line ? `    ${line}` : "")));
    inner.push("  } finally {");
    for (const cleanupLines of cleanup) {
      inner.push(...cleanupLines.map((line) => (line ? `    ${line}` : "")));
    }
    inner.push("  }");
  } else {
    inner.push(...body.map((line) => (line ? `  ${line}` : "")));
  }
  while (inner.length && inner[inner.length - 1] === "") inner.pop();
  lines.push(...inner, "});");
  return lines;
}

const TEMPLATE_TOKEN = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g;
const EXACT_TOKEN = /^\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}$/;

/**
 * Expand a flow into one case per matrix row. Flows without a matrix return a
 * single case whose flow is the original object, so rendering stays identical.
 */
export function expandFlowCases(flow) {
  const rows = Array.isArray(flow.matrix) ? flow.matrix : [];
  if (!rows.length) return [{ title: flow.title, params: null, flow }];
  return rows.map((row, index) => {
    const expanded = substituteFlow(flow, row);
    const suffix = `${index + 1}/${rows.length}: ${describeParams(row)}`;
    return { title: `${expanded.title} [${suffix}]`, params: row, flow: expanded };
  });
}

function describeParams(row) {
  return Object.keys(row)
    .sort()
    .map((key) => `${key}=${String(row[key])}`)
    .join(", ");
}

function substituteFlow(flow, params) {
  const clone = structuredClone(flow);
  clone.title = substituteValue(flow.title, params);
  if (flow.description !== undefined) clone.description = substituteValue(flow.description, params);
  clone.steps = flow.steps.map((step) => substituteStep(step, params));
  if (flow.cleanup) clone.cleanup = flow.cleanup.map((step) => substituteStep(step, params));
  return clone;
}

function substituteStep(step, params) {
  const clone = structuredClone(step);
  if (clone.value !== undefined) clone.value = substituteValue(clone.value, params);
  if (clone.route !== undefined) clone.route = substituteValue(clone.route, params);
  if (clone.code !== undefined) clone.code = substituteValue(clone.code, params);
  clone.expect = step.expect.map((assertion) => {
    const next = structuredClone(assertion);
    if (next.value !== undefined) next.value = substituteValue(next.value, params);
    if (next.name !== undefined) next.name = substituteValue(next.name, params);
    if (next.type === "count" && typeof next.value !== "number") {
      throw new Error(
        `Step '${step.id}' count assertion did not resolve to a number after matrix expansion ` +
          `(got ${JSON.stringify(next.value)})`,
      );
    }
    return next;
  });
  return clone;
}

function substituteValue(value, params) {
  if (typeof value !== "string") return value;
  const exact = EXACT_TOKEN.exec(value.trim());
  if (exact && Object.hasOwn(params, exact[1])) return params[exact[1]];
  return value.replace(TEMPLATE_TOKEN, (match, key) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  );
}

function renderUse(flow, allow) {
  const allowPart = allow.length ? `, mapperAllow: [${allow.join(", ")}]` : "";
  switch (flow.authentication.mode) {
    case "none":
      return `test.use({ storageState: { cookies: [], origins: [] }${allowPart} });`;
    case "manual-state":
      return `test.use({ storageState: requiredEnv(${literal(flow.authentication.statePathEnv)})${allowPart} });`;
    case "form-env":
      return `test.use({ storageState: ${literal(`e2e/.auth/${flow.id}.json`)}${allowPart} });`;
    case "api-setup":
      throw new Error("api-setup authentication is not supported yet");
    default:
      throw new Error(`Unknown authentication mode '${flow.authentication.mode}'`);
  }
}

export function renderStep(step, context, uses, phase = "step") {
  const lines = [];
  if (phase === "cleanup") lines.push(`// cleanup: ${step.id}`);
  const action = renderAction(step, context);
  const actionLines = action == null ? [] : Array.isArray(action) ? action : [action];
  const assertions = step.expect.map((assertion) => {
    if (assertion.type.startsWith("no-")) uses.diagnostics = true;
    if (assertion.type === "a11y") uses.a11y = true;
    if (assertion.type === "performance") uses.performance = true;
    return renderAssertion(assertion, context, { soft: step.soft, stepPage: step.page });
  });
  if (actionLines.some((line) => line.includes("requiredEnv("))) uses.requiredEnv = true;
  lines.push(`await test.step(${literal(stepTitle(step, context))}, async () => {`);
  for (const line of actionLines) lines.push(`  ${line}`);
  for (const line of assertions) lines.push(`  ${line}`);
  lines.push("});");
  return lines;
}

export function renderAuthSetup({ flow, maps, generatorVersion = GENERATOR_VERSION }) {
  const auth = flow.authentication;
  if (auth.mode !== "form-env") return null;
  if (!auth.login) throw new Error(`flow '${flow.id}' uses form-env without a login block`);
  const context = createContext({ flow, maps });
  const success = auth.login.success.map((assertion) =>
    renderAssertion(assertion, context, { stepPage: flow.pages[0] }),
  );
  const source = [
    ...generatedHeader({ flow, maps, generatorVersion, suffix: "auth setup" }),
    `import { expect, test, requiredEnv } from ${literal(RUNTIME_IMPORT)};`,
    "",
    `test(${literal(`authenticate ${flow.id}`)}, async ({ page }) => {`,
    `  await page.goto(${literal(auth.login.route)});`,
    `  await ${renderLocator(auth.login.username)}.fill(requiredEnv(${literal(auth.usernameEnv)}));`,
    `  await ${renderLocator(auth.login.password)}.fill(requiredEnv(${literal(auth.passwordEnv)}));`,
    `  await ${renderLocator(auth.login.submit)}.click();`,
    ...success.map((line) => `  ${line}`),
    `  await page.context().storageState({ path: ${literal(`e2e/.auth/${flow.id}.json`)} });`,
    "});",
    "",
  ];
  return source.join("\n");
}

function createContext({ flow, maps }) {
  const index = createElementIndex(maps);
  return {
    flow,
    locator(pageId, elementId) {
      return renderLocator(index.element(pageId, elementId).locator);
    },
    intent(pageId, elementId) {
      return index.element(pageId, elementId).intent;
    },
    actions(pageId, elementId) {
      return index.element(pageId, elementId).actions;
    },
  };
}

function generatedHeader({ flow, maps, generatorVersion, suffix = "spec" }) {
  const pageIds = [...flow.pages].sort();
  const mapDigests = pageIds
    .map((pageId) => {
      const map = maps.find((candidate) => candidate.page.id === pageId);
      if (!map) throw new Error(`Flow '${flow.id}' references missing page map '${pageId}'`);
      return `${pageId}@${shortHash(canonical(map))}`;
    })
    .join(", ");
  const digest = shortHash(canonical({ generatorVersion, flow, pageIds }));
  const lines = [
    `// @generated by playwright-ui-mapper v${generatorVersion} (${suffix}) — do not edit.`,
    `// flow: ${flow.id}@${digest}`,
    `// page-maps: ${mapDigests}`,
  ];
  if (flow.covers?.length) lines.push(`// covers: ${flow.covers.join(", ")}`);
  if (flow.tags?.length) lines.push(`// tags: ${flow.tags.join(", ")}`);
  if (flow.matrix?.length) lines.push(`// matrix: ${flow.matrix.length} case(s)`);
  lines.push("// Regenerate with: ui-mapper generate. Verify with: ui-mapper generate --check.");
  return lines;
}

function literal(value) {
  return JSON.stringify(String(value));
}

function cssEscape(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function describeLocator(locator) {
  return locator.strategy === "role"
    ? `role ${locator.role} "${locator.name ?? ""}"`
    : `${locator.strategy} "${locator.value}"`;
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function shortHash(value, length = 12) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, length);
}
