// Deterministic renderer: page maps + flows -> Playwright TypeScript.
//
// This module is intentionally pure. It never touches the filesystem, never
// reads the clock, and never falls back to a looser locator when a translation
// is ambiguous. Unsupported input throws.

import { createHash } from "node:crypto";

export const GENERATOR_VERSION = "0.2.0";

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
  const context = createContext({ flow, maps });
  const uses = { diagnostics: false, requiredEnv: flow.authentication.mode === "manual-state" };
  const body = [];
  for (const step of flow.steps) body.push(...renderStep(step, context, uses), "");
  const cleanup = (flow.cleanup ?? []).map((step) => renderStep(step, context, uses, "cleanup"));
  const allow = allowLiterals(flow);

  const runtimeImports = ["expect", "test"];
  if (uses.requiredEnv) runtimeImports.push("requiredEnv");
  const head = [
    ...generatedHeader({ flow, maps, generatorVersion }),
    `import { ${runtimeImports.join(", ")} } from ${literal(RUNTIME_IMPORT)};`,
    "",
    renderUse(flow, allow),
    "",
    `test(${literal(flow.title)}, async ({ page${uses.diagnostics ? ", diagnostics" : ""} }) => {`,
    "",
  ];

  const inner = [];
  const hasCleanup = cleanup.some((lines) => lines.length);
  if (hasCleanup) {
    inner.push("  try {");
    inner.push(...body.map((line) => (line ? `    ${line}` : "")));
    inner.push("  } finally {");
    for (const lines of cleanup) {
      inner.push(...lines.map((line) => (line ? `    ${line}` : "")));
    }
    inner.push("  }");
  } else {
    inner.push(...body.map((line) => (line ? `  ${line}` : "")));
  }
  while (inner.length && inner[inner.length - 1] === "") inner.pop();

  return `${[...head, ...inner, "});"].join("\n")}\n`;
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
  const assertions = step.expect.map((assertion) => {
    if (assertion.type.startsWith("no-")) uses.diagnostics = true;
    return renderAssertion(assertion, context, { soft: step.soft, stepPage: step.page });
  });
  if (action?.includes("requiredEnv(")) uses.requiredEnv = true;
  lines.push(`await test.step(${literal(stepTitle(step, context))}, async () => {`);
  if (action) lines.push(`  ${action}`);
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
  const mapById = new Map(maps.map((map) => [map.page.id, map]));
  return {
    flow,
    locator(pageId, elementId) {
      return renderLocator(findElement(mapById, pageId, elementId).locator);
    },
    intent(pageId, elementId) {
      return findElement(mapById, pageId, elementId).intent;
    },
    actions(pageId, elementId) {
      return findElement(mapById, pageId, elementId).actions;
    },
  };
}

function findElement(mapById, pageId, elementId) {
  const map = mapById.get(pageId);
  if (!map) throw new Error(`Flow references page '${pageId}' which has no page map`);
  const element = map.elements.find((candidate) => candidate.id === elementId);
  if (!element) throw new Error(`Page map '${pageId}' has no element '${elementId}'`);
  return element;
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
  return [
    `// @generated by playwright-ui-mapper v${generatorVersion} (${suffix}) — do not edit.`,
    `// flow: ${flow.id}@${digest}`,
    `// page-maps: ${mapDigests}`,
    "// Regenerate with: ui-mapper generate. Verify with: ui-mapper generate --check.",
  ];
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
