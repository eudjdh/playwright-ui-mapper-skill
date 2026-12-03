---
name: playwright-ui-mapper
description: Explore web UI with Playwright, persist reusable page maps, generate deterministic Playwright tests, verify them with evidence, and repair UI drift automatically. Use when a task mentions UI exploration, page mapping, Playwright test generation, selector drift, changed buttons or fields, or maintaining E2E tests after UI changes.
license: MIT
metadata:
  version: "0.3.0"
  domain: quality
  output-format: yaml-and-typescript
---

# Playwright UI Mapper

Persist UI knowledge, then compile it into executable tests. The pipeline keeps
three facts separate and never lets one silently overwrite another:

| Asset | Answers |
|---|---|
| `page-map.yaml` | What the page looks like and how to locate its elements |
| `flow.yaml` | What the product flow must do and how success is judged |
| `*.spec.ts` | Generated output — how to execute the flow |

## Invariants

1. Generated specs are build artifacts. Never hand-edit them; change the flow
   and regenerate. `generate --check` fails on drift in CI.
2. Never weaken or rewrite an assertion to match the current UI. If the product
   contract changed, report it instead.
3. Commit page maps, flows, and generated specs. Ignore evidence, drafts,
   storage state, profiles, traces, and screenshots.
4. Default to `read-only`. Widen the boundary only with explicit approval.
5. The generator fails loudly. It never emits `nth()`, `first()`, CSS fallbacks,
   `waitForTimeout()`, or a looser locator than the page map declares.

## Commands

Run from the skill directory as `node scripts/cli.mjs <command>`, or install the
`ui-mapper` bin with `npm link`. Every command accepts `--root <target-project>`,
which defaults to the current directory.

| Command | Purpose | Needs browser |
|---|---|---|
| `validate` | Validate page maps, flows, drafts, and drift reports | no |
| `generate` | Render flows into specs; `--check` verifies they are current, `--update-runtime` refreshes the vendored runtime | no |
| `run` | Execute specs 3x and produce a verdict; `--flows a,b`, `--affected`, `--shard n/m`, `--workers n`, `--trace <mode>` | yes |
| `observe` | Capture a semantic inventory draft from one route; `--flow <id>` also writes a flow draft | yes |
| `auth` | `login`, `check`, or `clear` authentication state | yes |
| `diff` | Compare two page maps (`0` none, `1` review, `2` safe update) | no |
| `reconcile` | Observe → diff → apply safe drift → regenerate → re-run | yes |
| `coverage` | Report the TC/IT/SEC/PERF case ids each flow claims | no |
| `affected` | List the flows invalidated by changed page maps or flows | no |
| `doctor` | Preflight: node, Playwright, assets, specs, runtime, auth, `BASE_URL`, orphans, covers | optional |

Required environment: `BASE_URL` for browser commands, plus the credential
variables named by each flow's `authentication` block.

Browser commands reuse the **target project's** Playwright installation. The
skill itself only depends on `ajv` and `yaml`; install `@playwright/test` and a
browser in the target project before running `observe`, `auth`, or `run`.

Target layout (defaults, overridable in `e2e/ui-mapper.json`):

```text
e2e/
├── page-maps/*.page.yaml
├── flows/*.flow.yaml
├── tests/*.spec.ts          # generated
├── tests/*.auth.setup.ts    # generated for form-env flows
├── support/ui-mapper-runtime.ts  # vendored once
├── reports/*.drift-report.json   # ignored
├── evidence/<runId>/             # ignored
└── .auth/                        # ignored
```

## Phase 0: Declare

Collect before opening a browser:

- Target base URL through the environment, never in committed assets.
- Pages and flows to cover.
- Authentication mode: `none`, `manual-state`, `form-env`.
- Safety boundary: `read-only`, `isolated-write`, or `full-flow`.
- One descriptive alias for the target system.

## Phase 1: Observe and author

If matching assets exist, validate them and confirm the live page still matches
the persisted signature before re-exploring. See
`references/exploration-protocol.md`.

```bash
ui-mapper observe --page workspace --route /workspace [--headed] [--merge]
```

`observe` writes `e2e/page-maps/workspace.draft.yaml` (ignored) and raw ARIA
evidence. With `--flow <id>` it also writes `e2e/flows/<id>.draft.yaml`: a
minimal flow that opens the page and asserts one stable heading. Promote it by
replacing the placeholder assertion with the outcome the flow must prove.

Page maps may declare `inherits: [other-page-id]` to reuse shared navigation,
dialogs, or tables. Lookup follows the chain; the same element id must not be
declared by both a child and its parent; cycles are rejected by `validate`. In `--merge` mode it also aligns the observation to the existing map
and writes an `observed.page.yaml` for audit.

The agent now does the only work that needs judgement: assign stable
intent-based element IDs, keep `intent` and `safety` meaningful, add
`actions`, and write the flow's expected outcomes. Never persist snapshot refs,
coordinates, generated classes, positional selectors, or `unique: false`.

A page observation is not a product requirement. Expected outcomes belong in the
flow, not inferred from what the page happens to do.

## Phase 2: Generate

```bash
ui-mapper generate
ui-mapper generate --check   # CI gate
```

The generator is deterministic: same assets and generator version produce the
same file. Each step becomes a `test.step("[flow/step] intent")`, which lets
`run` map a failure straight back to a page element.

`no-console-errors`, `no-page-errors`, and `no-failed-requests` are evaluated
through the vendored diagnostics fixture. They are cursor-based: each assertion
reports only diagnostics produced since the previous assertion of that kind.
Known noise is suppressed with narrow `allow` rules that require a reason.

Three optional assertion families extend the surface beyond DOM state:

- `screenshot` — visual baseline through `toHaveScreenshot`. Baseline updates go
  through Playwright's `--update-snapshots`, never through `run --update-baseline`.
- `a11y` — axe scan, optional `axe-core` dependency in the target project.
- `performance` — one navigation-timing budget per assertion
  (`ttfb`, `domContentLoaded`, `load`, `fcp`, `lcp`).

When a capability is not worth modelling in YAML, use `action: raw` with a `code`
block. The generator indents and places it verbatim inside `test.step`; `page` and
`expect` are in scope. Raw is an escape hatch, not a second DSL: keep locators in
the page map, keep the code short, and never use it to weaken an assertion.

## Phase 3: Run

```bash
ui-mapper run [--repeat 3] [--headed]
```

Verdicts:

| Verdict | Meaning |
|---|---|
| `pass` | Every test passed and no new console warnings |
| `warn` | Tests passed, but the runtime recorded console warnings |
| `fail` | At least one test failed |

Every run writes `e2e/evidence/<runId>/manifest.json`: git SHA, command, per-test
status, failed steps resolved to `flowId`/`stepId`/`elementId`, warnings, and the
raw Playwright JSON report. Failure evidence is the input to the next phase.

`--update-baseline` writes `allow-suggestions.yaml` next to the evidence. It
never edits a flow: a human must supply the reason.

Every failure carries a `category`. Read the category before acting:

| Category | Meaning | Next move |
|---|---|---|
| `selector-drift` | Locator missing, hidden, or ambiguous | `reconcile`, not a bug report |
| `product-regression` | Assertion received a different value | Report it; do not relax the asset |
| `environment` | Network error, timeout, closed page | Re-run once, then investigate |
| `asset` | The failing step is not in the asset set | Assets and specs are out of sync |
| `unknown` | Not classifiable | Read the trace |

A title that both passes and fails across repeats is recorded as `flaky` and
counted separately. Attribution is advisory: it tells you where to look. It never
suppresses a failure, and it never justifies editing an assertion to match the
current page.

## Phase 4: Reconcile

```bash
ui-mapper reconcile [--dry-run] [--max-rounds 3]
```

The loop observes each target page, aligns the observation to stable element IDs,
diffs, applies only safe changes, regenerates, and re-runs.

Auto-applied: new unreferenced elements, removed unreferenced elements, locator
or landmark changes with match confidence ≥ 0.8 **and** no flow assertion that
depends on the changed label, and narrowed safety classifications.

Review required: removed referenced elements, new required fields, changed
outcomes or URLs, widened safety, `intent` or `requiredBy` changes, and
ambiguous matches. Reconciliation stops and writes the drift report. An
ambiguous change carries `candidates` (up to three, with `confidence` and
`evidence`) and a `suggestion` describing what to confirm, so review does not
start from a bare boolean.

A referenced locator change is never accepted just to make a test green. It is
accepted only when no assertion depends on the changed label, and the repaired
suite must pass three consecutive runs.

## What remains manual, and why

| Step | Why it cannot be automated |
|---|---|
| Choosing flows worth testing | Product judgement |
| Naming elements and writing `intent` | Semantic identity, not observation |
| Classifying safety | Risk acceptance |
| Resolving ambiguous locators | The page does not contain the answer |
| Reviewing drift reports with `review-required` | Contract change needs a decision |

Do not turn these into silent fallbacks. A loud ambiguity is a correct outcome.

## Known limitations

- `api-setup` authentication is rejected by the validator; use `manual-state` or
  `form-env`.
- Only the top-level document is mapped; iframe content is out of scope.
- Locators are role, label, test id, placeholder, text, or stable `href`. There
  is no CSS or XPath escape hatch by design.
- `ariaSnapshot` requires Playwright ≥ 1.49.

## Safety

- Never commit credentials, storage state, drafts, screenshots, traces, or raw
  browser profiles.
- Plan-mode discovery may log in manually in a headed browser; CI must use
  environment credentials or a pre-issued state file.
- In `read-only` mode, do not submit forms, upload files, trigger jobs, or
  mutate data. Widen only with explicit approval and isolated test data.
- Evidence may contain customer data. Apply the target organization's retention
  policy; it is ignored by git but not by backups.

## Completion criteria

The task is complete only when assets validate, `generate --check` passes, the
suite passes three consecutive runs, no safety boundary was crossed, and a fresh
agent can reproduce the result from committed assets without re-exploring the UI.
