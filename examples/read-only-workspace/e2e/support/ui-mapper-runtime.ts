// Vendored runtime for generated playwright-ui-mapper specs.
//
// The generator copies this file to e2e/support/ui-mapper-runtime.ts when it is
// missing. It is safe to extend locally: `generate --check` verifies existence,
// not content. Keep the exported surface stable or regenerate the specs.

import { expect, test as base } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";

export { expect };

export type DiagnosticKind = "console" | "pageerror" | "request";

export interface AllowRule {
  kind: DiagnosticKind;
  /** Regular expression source. Never a catch-all: the asset validator rejects those. */
  pattern: string;
  status?: number;
  reason?: string;
}

interface DiagnosticEntry {
  kind: DiagnosticKind;
  text: string;
  status?: number;
}

export interface Diagnostics {
  readonly entries: DiagnosticEntry[];
  readonly warnings: DiagnosticEntry[];
  assertClean(kind?: DiagnosticKind): void;
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. ` +
        `See e2e/flows/*.flow.yaml for the expected authentication configuration.`,
    );
  }
  return value;
}

function createDiagnostics(page: Page, rules: AllowRule[]): Diagnostics {
  const entries: DiagnosticEntry[] = [];
  const warnings: DiagnosticEntry[] = [];
  const cursor: Record<DiagnosticKind, number> = { console: 0, pageerror: 0, request: 0 };
  const allow = rules.map((rule) => ({ ...rule, matcher: new RegExp(rule.pattern) }));

  page.on("console", (message) => {
    if (message.type() === "error") entries.push({ kind: "console", text: message.text() });
    if (message.type() === "warning") warnings.push({ kind: "console", text: message.text() });
  });
  page.on("pageerror", (error) => {
    entries.push({ kind: "pageerror", text: error.message });
  });
  page.on("requestfailed", (request) => {
    entries.push({
      kind: "request",
      text: `${request.method()} ${request.url()} ${request.failure()?.errorText ?? "failed"}`,
    });
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      entries.push({
        kind: "request",
        text: `${response.status()} ${response.request().method()} ${response.url()}`,
        status: response.status(),
      });
    }
  });

  function isAllowed(entry: DiagnosticEntry): boolean {
    return allow.some((rule) => {
      if (rule.kind !== entry.kind) return false;
      if (rule.status !== undefined && rule.status !== entry.status) return false;
      return rule.matcher.test(entry.text);
    });
  }

  return {
    entries,
    warnings,
    assertClean(kind?: DiagnosticKind): void {
      const kinds: DiagnosticKind[] = kind ? [kind] : ["console", "pageerror", "request"];
      const failures: DiagnosticEntry[] = [];
      for (const current of kinds) {
        for (let index = cursor[current]; index < entries.length; index += 1) {
          const entry = entries[index];
          if (entry.kind !== current) continue;
          if (isAllowed(entry)) continue;
          failures.push(entry);
        }
        cursor[current] = entries.length;
      }
      if (!failures.length) return;
      const lines = failures.map((entry) => `  - [${entry.kind}] ${entry.text}`);
      throw new Error(`New browser diagnostics since the previous step:\n${lines.join("\n")}`);
    },
  };
}

function reportWarnings(diagnostics: Diagnostics, testInfo: TestInfo): void {
  if (!diagnostics.warnings.length) return;
  const lines = diagnostics.warnings.map((entry) => `[${entry.kind}] ${entry.text}`);
  testInfo.annotations.push({
    type: "ui-mapper-warning",
    description: lines.join("\n"),
  });
}

export const test = base.extend<
  { mapperAllow: AllowRule[] } & { diagnostics: Diagnostics }
>({
  mapperAllow: [[], { option: true }],
  diagnostics: async ({ page, mapperAllow }, use, testInfo) => {
    const diagnostics = createDiagnostics(page, mapperAllow);
    await use(diagnostics);
    reportWarnings(diagnostics, testInfo);
  },
});

/**
 * Accessibility scan used by `type: a11y` assertions.
 *
 * Requires the optional `axe-core` package in the target project:
 *   npm i -D axe-core
 */
export interface A11yOptions {
  /** Lowest impact that fails the step. Defaults to "serious". */
  impact?: "minor" | "moderate" | "serious" | "critical";
  /** axe rule ids to skip, e.g. ["color-contrast"]. */
  ignore?: string[];
}

const IMPACT_RANK = { minor: 1, moderate: 2, serious: 3, critical: 4 };

// Indirect import: keeps this file compilable when axe-core is not installed.
const dynamicImport = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<any>;

async function loadAxe(): Promise<{ source: string }> {
  try {
    const loaded = await dynamicImport("axe-core");
    return (loaded?.default ?? loaded) as { source: string };
  } catch {
    throw new Error(
      "The a11y assertion requires the optional 'axe-core' package. " +
        "Install it in the target project: npm i -D axe-core",
    );
  }
}

export async function scanA11y(page: Page, options: A11yOptions = {}): Promise<void> {
  const threshold = IMPACT_RANK[options.impact ?? "serious"];
  const axe = await loadAxe();
  await page.addScriptTag({ content: axe.source });
  const violations = (await page.evaluate(
    async ({ ignore }: { ignore: string[] }) => {
      const runner = (globalThis as any).axe;
      const result = await runner.run(document, {
        resultTypes: ["violations"],
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
      return (result.violations ?? [])
        .filter((violation: any) => !ignore.includes(violation.id))
        .map((violation: any) => ({
          id: String(violation.id),
          impact: String(violation.impact ?? "minor"),
          help: String(violation.help ?? ""),
          nodes: (violation.nodes ?? [])
            .slice(0, 3)
            .map((node: any) => String(node.target?.join?.(" ") ?? node.html ?? "")),
        }));
    },
    { ignore: options.ignore ?? [] },
  )) as Array<{ id: string; impact: string; help: string; nodes: string[] }>;

  const relevant = violations.filter(
    (violation) =>
      (IMPACT_RANK[violation.impact as keyof typeof IMPACT_RANK] ?? 1) >= threshold,
  );
  if (!relevant.length) return;
  const lines = relevant.map(
    (violation) => `  - [${violation.impact}] ${violation.id}: ${violation.help} (${violation.nodes.join(" | ")})`,
  );
  throw new Error(
    `Accessibility violations at or above '${options.impact ?? "serious"}':\n${lines.join("\n")}`,
  );
}

/**
 * Navigation timing budget used by `type: performance` assertions.
 *
 * Metrics come from the Navigation Timing and Paint Timing APIs, so the
 * assertion must run after the navigation it measures.
 */
export type NavigationMetric = "ttfb" | "domContentLoaded" | "load" | "fcp" | "lcp";

export async function expectNavigationTiming(
  page: Page,
  metric: NavigationMetric,
  max: number,
): Promise<void> {
  const value = (await page.evaluate((name: string) => {
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    switch (name) {
      case "ttfb":
        return navigation?.responseStart ?? null;
      case "domContentLoaded":
        return navigation?.domContentLoadedEventEnd ?? null;
      case "load":
        return navigation?.loadEventEnd ?? null;
      case "fcp": {
        const paint = performance
          .getEntriesByType("paint")
          .find((entry) => entry.name === "first-contentful-paint");
        return paint?.startTime ?? null;
      }
      case "lcp": {
        const entries = performance.getEntriesByType("largest-contentful-paint");
        return entries.length ? entries[entries.length - 1].startTime : null;
      }
      default:
        return null;
    }
  }, metric)) as number | null;

  if (value === null || Number.isNaN(value)) {
    throw new Error(
      `Performance metric '${metric}' is not available on this page. ` +
        "Measure it after the navigation or paint it describes.",
    );
  }
  expect(value, `${metric} must be <= ${max}ms (measured ${Math.round(value)}ms)`).toBeLessThanOrEqual(max);
}
