# Exploration Protocol

Use this protocol only when no valid page map exists or when a mapped region is
stale. Exploration gathers observations; it does not define expected product
behavior.

## 1. Establish The Boundary

Record:

- Target page IDs and route patterns.
- Allowed roles or accounts.
- Safety mode.
- Allowed viewports.
- Whether authentication may be persisted locally.

In `read-only` mode, safe actions are limited to navigation, opening and closing
non-mutating panels, switching local tabs, scrolling, and inspecting element
state. Do not rely on button labels alone to decide that an action is safe.

## 2. Reuse Authentication

Use a headed browser for manual login when requested. Save storage state under
an ignored `.auth/` directory with restrictive filesystem permissions. Never
place a password in a page map, flow, generated test, screenshot name, command
line example, or report.

Manual login is a discovery bootstrap, not a CI authentication strategy.

Prefer the vendored `auth` command over ad-hoc scripts:

```bash
ui-mapper auth login --flow <flow-id>     # form-env, or headed manual login
ui-mapper auth check --flow <flow-id>     # is the saved state still accepted?
```

## 3. Capture The Page Signature

For every mapped page, record enough independent landmarks to distinguish it
from loading, error, unauthorized, and neighboring pages:

- Route pattern.
- Document title when stable.
- Primary heading.
- Main landmark or application shell.
- One or more page-specific landmarks.

Do not make every visible control part of the signature. A signature should
detect that the wrong page loaded without becoming noisy when optional controls
are added. The diff treats extra observed landmarks as additive; only a missing
baseline landmark or a changed title/route is an identity change.

## 4. Build The Semantic Inventory

Prefer the vendored observer, which uses the accessibility snapshot and never
persists snapshot refs:

```bash
ui-mapper observe --page <id> --route <route> [--headed] [--merge]
```

It writes `e2e/page-maps/<id>.draft.yaml` plus raw ARIA evidence. In `--merge`
mode it aligns the observation to the existing map and writes
`observed.page.yaml`, which is the only supported input for reconciliation.

For each relevant element record:

- Stable intent-based ID.
- Human-readable intent.
- Locator strategy and value.
- Nearest stable landmark.
- Safety classification.
- Declared `actions`, so the generator can reject `fill` on a link.
- Visibility variants.
- Flows that depend on it.

Locator preference:

1. `getByRole()` with a stable accessible name.
2. `getByLabel()` for form controls.
3. `getByTestId()` when the application intentionally exposes one.
4. Stable placeholder, href, or semantic text.
5. If no semantic option exists, report the ambiguity instead of persisting a
   structural selector.

Never persist browser-tool snapshot refs such as `e14`, coordinates, generated
CSS classes, DOM indexes, or `nth()` selectors. A draft element with
`unique: false` must be resolved before generation; the generator refuses it.

## 5. Model Variants

Do not merge every observed state into one inventory. Record variants for:

- Role or permission differences.
- Feature flags.
- Empty and populated data states.
- Responsive navigation changes.
- Loading and recoverable error states when they are part of the flow.

A transient loading skeleton is not evidence that the stable element was
removed.

## 6. Gather Evidence

Keep raw snapshots, screenshots, console logs, and network logs in ignored
evidence directories. Persist only the normalized map and flow in source
control. Evidence may contain sensitive data. Drafts (`*.draft.yaml`) and
observed maps (`*.observed.page.yaml`) are derived and ignored by default.

## 7. Stop Conditions

Stop exploration when:

- All requested pages have valid signatures.
- Every flow target has one unambiguous Locator.
- Safety classifications are known.
- Expected outcomes are represented in the flow, not inferred from observation.
- Unknown or ambiguous elements are explicitly reported.

Do not explore unrelated navigation branches just because they are visible.
