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
