---
name: playwright-ui-mapper
description: Explore web UI with Playwright, persist reusable page maps, and generate or repair page-specific Playwright tests. Use when a task mentions UI exploration, page mapping, Playwright test generation, selector drift, changed buttons or fields, or maintaining E2E tests after UI changes.
license: MIT
metadata:
  version: "0.1.0"
  domain: quality
  output-format: yaml-and-typescript
---

# Playwright UI Mapper

Build durable UI knowledge before writing tests. Treat page maps as reusable
observations, flow files as intended behavior, and Playwright specs as executable
outputs. Never rewrite an expectation merely to match the current UI.

## Required Inputs

Collect these before opening a browser:

- Target base URL through configuration, never in this skill.
- Page or user flow to cover.
- Authentication mode and runtime credential source.
- Safety boundary: `read-only`, `isolated-write`, or `full-flow`.
- Output directory for page maps, flows, tests, and ignored evidence.

Default to `read-only`. Ask before widening the boundary.

## Workflow

1. Search the target project for matching `page-maps/*.yaml` and
   `flows/*.yaml` before using browser exploration tools.
2. Validate existing assets with `scripts/validate-assets.mjs`, then confirm
   the current browser page still matches the persisted page signature. If both
   checks pass, use the assets directly and do not rediscover the layout.
3. If assets are absent or stale, read
   `references/exploration-protocol.md` and
   `references/playwright-tool-adapters.md`, then explore only the requested
   scope.
4. Identify elements by semantics: role, accessible name, label, placeholder,
   test id, or stable href. Never persist snapshot refs, coordinates, generated
   CSS classes, or positional selectors.
5. Write or update a page map using `schemas/page-map.schema.json`. Keep stable
   element IDs based on intent even when visible text or location changes.
6. Write the intended behavior separately using `schemas/flow.schema.json`.
   A page observation is not a product requirement.
7. Read `references/generation-rules.md`, then generate a Playwright TypeScript
   spec. Use web-first assertions and observable waits; never use
   `waitForTimeout()`.
8. Run the generated test at least three times. Capture trace, screenshot,
   console errors, page errors, and failed requests on failure.
9. When the UI differs, read `references/drift-reconciliation.md`. Re-explore
   only the affected page or component and produce a drift report.
10. Apply safe structural updates, validate all assets, regenerate affected
     tests, and run them three times again.

## Asset Placement

Prefer this target-project layout unless the project already has an E2E
convention:

- `e2e/page-maps/` for `*.page.yaml` files.
- `e2e/flows/` for `*.flow.yaml` files.
- `e2e/tests/` for generated `*.spec.ts` files.
- `e2e/reports/` for drift reports and non-secret summaries.
- `e2e/evidence/` for ignored screenshots, traces, snapshots, and network logs.
- `e2e/.auth/` for ignored storage state and browser profiles.

Run generated specs at least three consecutive times, for example:

```bash
npx playwright test e2e/tests/login-workspace.spec.ts --repeat-each=3
```

## Update Policy

Automatically update a page map only when semantic identity is confirmed and
the intended behavior is unchanged. Examples include an element moving or a
label changing while its stable href, role, landmark, and outcome remain the
same.

Require review when:

- An element used by a flow was removed.
- A new required field appeared.
- The action outcome or URL changed.
- Authentication, permissions, or safety classification changed.
- More than one replacement candidate is plausible.
- Updating would remove or weaken an assertion.

New unrelated controls may update the page inventory and create a coverage-gap
notice. They do not automatically become test requirements.

## Safety Rules

- Read `references/security-boundaries.md` before handling authentication or
  performing writes.
- Never commit credentials, storage state, screenshots containing sensitive
  data, uploaded documents, traces, or raw browser profiles.
- In `read-only` mode, do not submit forms, upload files, trigger AI jobs,
  mutate settings, create records, or delete data.
- Browser exploration tools discover the UI. Generated test files must use
  `@playwright/test` and must not depend on temporary exploration refs.
- If a product contract may have changed, report the ambiguity instead of
  making the test pass.

## Completion Criteria

The task is complete only when page maps and flows validate, the generated test
runs three consecutive times, no safety boundary was crossed, and a fresh agent
can execute the test from persisted assets without a full layout exploration.
