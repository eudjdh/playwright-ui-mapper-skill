# Changelog

## 0.3.0 — 2026-12-03

### Added

- `screenshot`, `a11y`, and `performance` assertions, with runtime helpers
  `scanA11y` and `expectNavigationTiming`.
- `action: raw` escape hatch for capabilities YAML does not model.
- `matrix` data driving: one generated `test()` per row, `{{token}}` substitution
  across title, route, values, raw code, and assertion operands.
- `covers` on flows plus the `coverage` command (per-module counts, uncovered
  flows, duplicate claims).
- `affected` command and `run --affected`: changed page maps map to the flows that
  must re-run. Changes under `support/`, `templates/`, or `ui-mapper.json` mark
  every flow as affected.
- `run --trace` (default `retain-on-failure`) and `run --workers`.
- `doctor` preflight: node, Playwright, asset validation, spec freshness, runtime
  drift, storage-state freshness, `BASE_URL` reachability, orphan page maps, and
  covers coverage.
- Page-map `inherits` for shared navigation, dialogs, and tables.
- `observe --flow <id>` writes a starter flow alongside the page draft.
- Failure attribution (`selector-drift`, `product-regression`, `environment`,
  `asset`, `unknown`), `flaky` detection across repeats, and a stale-session hint
  on authenticated flows.
- Drift reports carry `candidates` and a `suggestion` for ambiguous matches.

### Changed

- `GENERATOR_VERSION` is `0.3.0`. Specs whose flows use none of the new features
  render byte-identically, but the generated header records the new version.
- `generate` fails when the vendored runtime is missing helpers the generated
  specs import. `generate --update-runtime` refreshes it, keeping a timestamped
  backup.
- `validate` rejects malformed `covers`, undeclared `matrix` tokens, `raw` steps
  without `code`, screenshot assertions without `name`, and performance
  assertions without a positive `max`.

### Notes

- `a11y` assertions need the optional `axe-core` package in the target project.
- Visual baselines are updated with Playwright's `--update-snapshots`;
  `run --update-baseline` still only writes allow-rule suggestions.
