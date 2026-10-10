# Test Generation Rules

Generate tests from both a validated page map and a validated flow. The page
map supplies navigation and location knowledge. The flow supplies intent and
assertions.

## Locator Translation

Translate locator records as follows:

| Strategy | Playwright API |
|---|---|
| `role` | `page.getByRole(role, { name, exact })` |
| `label` | `page.getByLabel(value, { exact })` |
| `testId` | `page.getByTestId(value)` |
| `placeholder` | `page.getByPlaceholder(value, { exact })` |
| `text` | `page.getByText(value, { exact })` |
| `href` | `page.locator('a[href="/stable-path"]')` with the href value escaped |

Prefer role and label strategies. Do not emit runtime fallback chains that hide
drift. If the selected locator fails, reconcile the page map.

## Test Shape

- Keep a simple flow in one spec function.
- Extract helpers or page objects only when multiple flows reuse behavior.
- Use a separate authentication setup when CI authentication is automated.
- Start each test from a declared route and known state.
- Keep tests independent and safe for parallel execution unless the flow says
  otherwise.
- Use environment variables for base URL, usernames, passwords, and test data.

## Waiting And Assertions

- Use `expect(locator).toBeVisible()`, `toHaveText()`, `toHaveURL()`, and other
  web-first assertions.
- Wait for the observable result of an action, not for elapsed time.
- Do not use `waitForTimeout()`.
- Do not use `networkidle` as a universal readiness signal for applications
  with polling, streaming, or background requests.
- Assert business outcomes. Do not assert every implementation detail observed
  during exploration.

## Diagnostics

Configure:

- Trace on first retry.
- Screenshot on failure.
- Video only when justified by debugging needs.
- Collection of `pageerror`, console errors, and failed responses.

Known noise must be suppressed by a narrow structured rule, normally request
URL plus status. Never suppress all console errors with the same status code.

## Regeneration

Regenerate only specs whose flows reference changed page or element IDs. A
new unrelated element can update the map without rewriting every spec.

After generation, run the test at least three consecutive times. A passing
single run is insufficient evidence that waits and selectors are stable.
