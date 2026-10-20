# Templates

Copy these files into a target project when it does not already have matching
E2E conventions. They are starting points, not tests for this skill package.

- `page-map.yaml`: page-map shape with `landmark`, `actions`, and `unique`
  locators, for `e2e/page-maps/*.page.yaml`.
- `flow.yaml`: flow shape with an `allow` block, for `e2e/flows/*.flow.yaml`.
- `playwright.config.ts`: config without a global `storageState`; generated
  specs declare their own. Adds an `auth-setup` project only when generated
  `*.auth.setup.ts` files exist.
- `read-only.spec.ts`: a hand-written reference for what the generator emits.
  Real specs are generated — do not hand-maintain both.
- `ui-mapper-runtime.ts`: vendored diagnostics fixture and `requiredEnv`.
  The generator copies it to `e2e/support/` when missing.

Keep target base URLs, credentials, storage state, traces, screenshots, drafts,
and raw browser evidence out of committed template files.
