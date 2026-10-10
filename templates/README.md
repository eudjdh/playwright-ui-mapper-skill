# Templates

Copy these files into a target project when it does not already have matching
E2E conventions. They are starting points, not tests for this skill package.

- `page-map.yaml`: example page-map shape for `e2e/page-maps/*.page.yaml`.
- `flow.yaml`: example flow shape for `e2e/flows/*.flow.yaml`.
- `read-only.spec.ts`: generated-spec style for `e2e/tests/*.spec.ts`.
- `playwright.config.ts`: minimal Playwright config for a target project.

Keep target base URLs, credentials, storage state, traces, screenshots, and raw
browser evidence out of committed template files.
