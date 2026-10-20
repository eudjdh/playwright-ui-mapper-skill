# Playwright Tool Adapters

Use the strongest Playwright interface available to the Agent. Tool names vary
between hosts, so match capabilities rather than assuming one provider.

## Preference Order

1. **Vendored commands** (`ui-mapper observe`, `ui-mapper auth`, `ui-mapper run`)
   when the skill is installed with its Node dependencies. These produce the
   normalized shapes the rest of the pipeline expects.
2. **Playwright MCP** for interactive exploration when the vendored commands are
   unavailable.
3. **playwright-cli** for a snapshot-driven, human-observable session.
4. **A temporary native Playwright script** as a last resort.

Whatever the adapter, exploration output is evidence, not executable test code.
Translate final locators to `@playwright/test` APIs through the page map.

## Playwright MCP

Typical capabilities include:

| Need | Common MCP tool |
|---|---|
| Open a route | `browser_navigate` |
| Read semantic layout | `browser_snapshot` |
| Click a safe element | `browser_click` |
| Fill an allowed field | `browser_type` or `browser_fill_form` |
| Wait for visible state | `browser_wait_for` |
| Inspect console | `browser_console_messages` |
| Inspect requests | `browser_network_requests` |
| Capture ignored evidence | `browser_take_screenshot` |
| Check responsive variants | `browser_resize` |

Use snapshot refs only to perform the next action in the active browser
session. Re-snapshot after navigation or substantial rendering changes. Never
copy refs such as `e14` into page maps or generated tests.

For manual authentication, use a headed MCP service when available and pause
while the user signs in. If the MCP service is headless-only, use another
approved authentication bootstrap rather than requesting credentials in a
committed file.

## playwright-cli

Use a named, isolated session and an ignored persistent profile. Prefer
snapshot-driven actions. Save authentication state under an ignored `.auth/`
directory. Re-read the current snapshot before resolving an element ref.

The vendored `observe` command does this automatically:

- one named session per invocation (`--session`, default `ui-mapper-<pid>`);
- a per-session profile under `e2e/evidence/profiles/<session>/`, so parallel
  agents never fight over the Chrome user-data lock;
- `locator.ariaSnapshot()` for role and accessible name, never ref IDs.

CLI exploration output is evidence, not executable test code.

## Native Playwright

When no interactive browser tool exists, write a temporary discovery script
that:

- Launches a headed browser when manual login is needed.
- Prints roles, accessible names, labels, hrefs, and page landmarks.
- Captures diagnostics only in ignored directories.
- Performs no action outside the declared safety boundary.

Delete or clearly separate temporary discovery code after normalized page maps
are written.

## Capability Gaps

If the available adapter cannot expose accessibility information, console
errors, failed requests, or headed manual login, state the missing capability.
Do not claim the corresponding map fields or assertions were verified.
