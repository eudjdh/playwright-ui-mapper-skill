# Drift Reconciliation

UI drift is a difference between a persisted page map and a current semantic
observation. It is not automatically a product requirement change.

## Detection Modes

1. **Signature check:** run before normal generation or maintenance work.
2. **Failure-directed check:** inspect only the page or component implicated by
   a failed test.
3. **Scheduled map audit:** periodically revisit mapped pages to detect additive
   changes that do not break existing tests.

## Change Classes

| Change | Default impact | Default action |
|---|---|---|
| New unreferenced element | informational | Update inventory, report coverage gap |
| Removed unreferenced element | safe structural | Update inventory |
| Locator or landmark changed | depends on references | Confirm identity, then update |
| Referenced element removed | contract risk | Review required |
| New required input | contract risk | Review required |
| Expected URL or outcome changed | contract risk | Review required |
| Safety level widened | security risk | Review required |
| Permission-only visibility | variant | Record variant, do not replace baseline |

## Semantic Identity

Treat identity as confirmed only when independent evidence agrees. Examples:

- Stable test ID is unchanged.
- Stable href and role are unchanged while the accessible name changed.
- Role, landmark, and observable navigation outcome all agree.

Name similarity or visual proximity alone is not confirmation. If multiple
candidates remain, report ambiguity.

## Impact Analysis

For every changed element:

1. Find flows listed in `requiredBy`.
2. Find flow steps whose `target` references the element ID.
3. Classify whether the difference affects location, action, assertion,
   permission, test data, or safety.
4. Produce a drift report before editing generated tests.

## Safe Automatic Updates

An Agent may classify a change as a safe update only when:

- The element is not referenced by a flow.
- The action and observable result are unchanged.
- Safety is unchanged or narrower.
- No assertion is removed, weakened, or broadened.
- The updated assets validate and all affected tests pass three times.

Exit code `2` from `diff-page-map.mjs` represents this class.

A Locator change on a flow-referenced element always enters explicit
reconciliation, even when the Agent finds strong semantic evidence. This keeps
historical evidence from silently approving a later, unrelated change. The
Agent may complete that review with fresh evidence, update the map, and rerun
the affected tests; human input is required only when the product contract is
ambiguous.

## Review-Required Updates

Do not automatically:

- Delete a failed flow step because its control disappeared.
- Change expected text, count, URL, or state to the current observed result.
- Invent a value for a new required field.
- Switch to a more privileged account to recover a missing control.
- Turn a write or destructive action into a read-only classification.
- Add `first()`, `nth()`, broad text matching, or CSS classes to force a match.

Exit code `1` represents this class.

## Reconciliation Output

Preserve normalized findings in a drift report. Raw evidence belongs in an
ignored directory. Git history is the audit trail for accepted page-map and
flow changes; avoid changing committed timestamps on every successful run.
