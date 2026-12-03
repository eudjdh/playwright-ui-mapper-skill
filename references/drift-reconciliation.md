# Drift Reconciliation

UI drift is a difference between a persisted page map and a current semantic
observation. It is not automatically a product requirement change.

## Detection Modes

1. **Signature check:** run before normal generation or maintenance work.
2. **Failure-directed check:** inspect only the page or component implicated by
   a failed test. `ui-mapper run` resolves the failure to a page and element.
3. **Scheduled map audit:** periodically revisit mapped pages to detect additive
   changes that do not break existing tests.
4. **Automated reconcile:** `ui-mapper reconcile` performs modes 1 and 2 in a
   loop, applies safe changes, regenerates, and re-runs.

## Matching Before Diffing

A raw observation has no stable IDs. Never diff by position or by guessing an
ID. `observe --merge` aligns the observation to the baseline first:

| Evidence | Confidence |
|---|---|
| Same test id | 1.0 |
| Same href and role | 0.92 |
| Same role and normalized name | 0.95 |
| Same landmark plus name similarity ≥ 0.45 | 0.70–0.94 |
| Role only | ≤ 0.70 |
| Different non-root landmark | 0 (veto) |

`main` is an application shell, so a more specific observed landmark (`primary`
navigation) is not treated as a different page area. Matching is one-to-one and
deterministic. Between 0.6 and 0.8 the match is a candidate and requires review;
below 0.6 it is unmatched.

Durable facts are inherited from the baseline for matched elements: `intent`,
`safety`, `required`, `requiredBy`, and `actions`. Only `locator` and `landmark`
come from the live page. Safety is a human classification, not an observable
one.

## Change Classes

| Change | Default impact | Default action |
|---|---|---|
| New unreferenced element | informational | Update inventory, report coverage gap |
| Removed unreferenced element | safe structural | Update inventory |
| Locator or landmark changed, unreferenced | safe structural | Update |
| Locator or landmark changed, referenced, confidence ≥ 0.8, no label assertion | safe structural | Update, regenerate, re-run 3× |
| Locator or landmark changed, referenced, otherwise | contract risk | Review required |
| Referenced element removed | contract risk | Review required |
| New required input | contract risk | Review required |
| Expected URL or outcome changed | contract risk | Review required |
| Safety level widened | security risk | Review required |
| `intent` or `requiredBy` changed | contract risk | Review required |
| Permission-only visibility | variant | Record variant, do not replace baseline |

Extra landmarks in the observed signature are additive. Only a missing baseline
landmark, or a changed title/route, is an identity change.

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

## Automated Repair Boundary

`reconcile` may apply a change only when all of these hold:

- The change class is `added`, `removed`, `locator-changed`,
  `landmark-changed`, or `safety-changed`.
- Its impact is `informational` or `safe-structural`.
- For a referenced locator change: match confidence is at least 0.8 **and** no
  flow assertion of type `text` or `attribute` targets that element.
- Safety is unchanged or narrower.
- No assertion is removed, weakened, or broadened.
- The updated assets validate and the regenerated suite passes three
  consecutive runs.

The confidence gate and the label-assertion gate exist because a locator change
on a referenced element is usually a contract question. When the only change is
a renamed accessible name and nothing asserts that name, the change is safe to
repair and the three-run verification is the proof. When a flow asserts the old
text, the test must fail and a human must decide.

A repair whose verification fails is never retried into a green state. The loop
stops after `--max-rounds` and reports `needs-human`.

`diff-page-map.mjs` exit code `2` represents the safe class; `reconcile` reports
`0` for `healthy` or `repaired` and `1` for `needs-human`.

## Review-Required Updates

Do not automatically:

- Delete a failed flow step because its control disappeared.
- Change expected text, count, URL, or state to the current observed result.
- Invent a value for a new required field.
- Switch to a more privileged account to recover a missing control.
- Turn a write or destructive action into a read-only classification.
- Add `first()`, `nth()`, broad text matching, or CSS classes to force a match.

Exit code `1` from `diff-page-map.mjs` represents this class.

## Ambiguous Matches

When an observation matches several baseline elements, or matches none but is
close to some, the change is `ambiguous-match` and carries:

| Field | Meaning |
|---|---|
| `candidates` | up to three `{ elementId, observedId, confidence, evidence }` |
| `suggestion` | one sentence naming what a human should confirm |

Candidates are evidence, not a decision: reconciliation still refuses to pick.
The suggestion exists so review does not start by re-deriving the match.

## Reconciliation Output

Preserve normalized findings in a drift report. Raw evidence belongs in an
ignored directory. Git history is the audit trail for accepted page-map and
flow changes; avoid changing committed timestamps on every successful run.

Each report includes:

- `matched`: element ID, observed ID, confidence, and evidence.
- `changes`: kind, impact, reason, before/after.
- `affectedFlows`: flows that reference the changed page or elements.
- `applyResult` when a repair was attempted: applied, regenerated, rounds, and
  the final verdict.
