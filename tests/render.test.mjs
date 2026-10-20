import assert from "node:assert/strict";
import test from "node:test";

import {
  canonical,
  renderAssertion,
  renderLocator,
  renderSpec,
  renderUrlMatcher,
  shortHash,
} from "../scripts/lib/render.mjs";

function map(overrides = {}) {
  return {
    schemaVersion: 1,
    page: { id: "workspace", route: "/workspace", safety: "read-only" },
    signature: { landmarks: [{ strategy: "role", role: "main" }] },
    elements: [
      {
        id: "workspace-heading",
        intent: "Identify the workspace",
        locator: { strategy: "role", role: "heading", name: "Workspace", exact: true },
        safety: "read-only",
        actions: [],
      },
      {
        id: "save-button",
        intent: "Save the record",
        locator: { strategy: "role", role: "button", name: "Save" },
        safety: "write",
        actions: ["click"],
      },
      {
        id: "name-field",
        intent: "Enter the record name",
        locator: { strategy: "label", value: "Name" },
        safety: "write",
        actions: ["fill", "press"],
      },
    ],
    ...overrides,
  };
}

function flow(overrides = {}) {
  return {
    schemaVersion: 1,
    id: "workspace-save",
    title: "Save a record",
    safety: "isolated-write",
    pages: ["workspace"],
    authentication: { mode: "none" },
    steps: [
      {
        id: "open",
        page: "workspace",
        action: "goto",
        route: "/workspace",
        expect: [{ type: "visible", target: "workspace-heading" }],
      },
    ],
    ...overrides,
  };
}

const context = {
  flow: flow(),
  locator: (pageId, elementId) => {
    const element = map().elements.find((candidate) => candidate.id === elementId);
    return renderLocator(element.locator);
  },
  intent: (pageId, elementId) => map().elements.find((candidate) => candidate.id === elementId).intent,
  actions: (pageId, elementId) => map().elements.find((candidate) => candidate.id === elementId).actions,
};

test("role locators always declare exact matching", () => {
  assert.equal(
    renderLocator({ strategy: "role", role: "button", name: "Save" }),
    'page.getByRole("button", { name: "Save", exact: true })',
  );
  assert.equal(
    renderLocator({ strategy: "role", role: "button", name: "Save", exact: false }),
    'page.getByRole("button", { name: "Save", exact: false })',
  );
});

test("locator values are escaped for code and CSS", () => {
  assert.equal(
    renderLocator({ strategy: "text", value: 'Say "hi"\nnow' }),
    'page.getByText("Say \\"hi\\"\\nnow", { exact: true })',
  );
  assert.equal(
    renderLocator({ strategy: "href", value: '/a"b' }),
    'page.locator("a[href=\\"/a\\\\\\"b\\"]")',
  );
});

test("ambiguous locators are rejected instead of downgraded", () => {
  assert.throws(
    () => renderLocator({ strategy: "role", role: "button", name: "Save", unique: false }),
    /ambiguous/,
  );
});

test("url matchers default to a path fragment, not an anchored full URL", () => {
  assert.equal(
    renderUrlMatcher({ type: "url", value: "/workspace" }),
    'new RegExp("/workspace(?:[/?#]|$)")',
  );
  assert.equal(
    renderUrlMatcher({ type: "url", value: "/workspace/.+", match: "regex" }),
    'new RegExp("/workspace/.+")',
  );
  assert.equal(
    renderUrlMatcher({ type: "url", value: "/workspace", match: "contains" }),
    'new RegExp("/workspace")',
  );
});

test("text assertions separate exact, contains, and regex", () => {
  assert.equal(
    renderAssertion({ type: "text", target: "workspace-heading", value: "Workspace" }, context, { stepPage: "workspace" }),
    'await expect(page.getByRole("heading", { name: "Workspace", exact: true })).toHaveText("Workspace");',
  );
  assert.equal(
    renderAssertion({ type: "text", target: "workspace-heading", value: "Work", match: "contains" }, context, { stepPage: "workspace" }),
    'await expect(page.getByRole("heading", { name: "Workspace", exact: true })).toContainText("Work");',
  );
  assert.equal(
    renderAssertion({ type: "text", target: "workspace-heading", value: "^Work.*$", match: "regex" }, context, { stepPage: "workspace" }),
    'await expect(page.getByRole("heading", { name: "Workspace", exact: true })).toHaveText(new RegExp("^Work.*$"));',
  );
});

test("soft steps use expect.soft", () => {
  assert.match(
    renderAssertion({ type: "visible", target: "workspace-heading" }, context, { soft: true, stepPage: "workspace" }),
    /^await expect\.soft\(/,
  );
});

test("diagnostic assertions route through the fixture", () => {
  assert.equal(
    renderAssertion({ type: "no-console-errors" }, context),
    'diagnostics.assertClean("console");',
  );
  assert.equal(
    renderAssertion({ type: "no-failed-requests" }, context),
    'diagnostics.assertClean("request");',
  );
});

test("valueFromEnv renders requiredEnv and imports it", () => {
  const source = renderSpec({
    flow: flow({
      steps: [
        {
          id: "fill-name",
          page: "workspace",
          action: "fill",
          target: "name-field",
          valueFromEnv: "RECORD_NAME",
          expect: [{ type: "hidden", target: "save-button" }],
        },
      ],
    }),
    maps: [map()],
  });
  assert.match(source, /import \{ expect, test, requiredEnv \}/);
  assert.match(source, /\.fill\(requiredEnv\("RECORD_NAME"\)\)/);
});

test("page-level press does not require a target", () => {
  const source = renderSpec({
    flow: flow({
      steps: [
        {
          id: "submit",
          page: "workspace",
          action: "press",
          value: "Enter",
          expect: [{ type: "visible", target: "workspace-heading" }],
        },
      ],
    }),
    maps: [map()],
  });
  assert.match(source, /await page\.keyboard\.press\("Enter"\);/);
});

test("actions are checked against the page map capability", () => {
  assert.throws(
    () => renderSpec({
      flow: flow({
        steps: [
          {
            id: "bad-fill",
            page: "workspace",
            action: "fill",
            target: "save-button",
            value: "x",
            expect: [{ type: "visible", target: "save-button" }],
          },
        ],
      }),
      maps: [map()],
    }),
    /declares \[click\]/,
  );
});

test("authentication modes render explicit storage state", () => {
  assert.match(
    renderSpec({ flow: flow(), maps: [map()] }),
    /test\.use\(\{ storageState: \{ cookies: \[\], origins: \[\] \} \}\);/,
  );
  assert.match(
    renderSpec({
      flow: flow({ authentication: { mode: "manual-state", statePathEnv: "STATE" } }),
      maps: [map()],
    }),
    /test\.use\(\{ storageState: requiredEnv\("STATE"\) \}\);/,
  );
  assert.match(
    renderSpec({
      flow: flow({ authentication: { mode: "form-env", usernameEnv: "U", passwordEnv: "P", login: {
        route: "/login",
        username: { strategy: "label", value: "Email" },
        password: { strategy: "label", value: "Password" },
        submit: { strategy: "role", role: "button", name: "Sign in" },
        success: [{ type: "visible", target: "workspace-heading" }],
      } } }),
      maps: [map()],
    }),
    /test\.use\(\{ storageState: "e2e\/\.auth\/workspace-save\.json" \}\);/,
  );
  assert.throws(
    () => renderSpec({ flow: flow({ authentication: { mode: "api-setup" } }), maps: [map()] }),
    /not supported/,
  );
});

test("allow rules are emitted narrowly with their reasons", () => {
  const source = renderSpec({
    flow: flow({
      allow: [{
        id: "known-font",
        kind: "request",
        pattern: "GET\\s+/fonts/.*",
        status: 404,
        reason: "Optional font is not shipped to the test environment",
      }],
    }),
    maps: [map()],
  });
  assert.match(source, /mapperAllow: \[\{ kind: "request", pattern: "GET\\\\s\+\/fonts\/\.\*", status: 404/);
  assert.match(source, /reason: "Optional font is not shipped to the test environment"/);
});

test("cleanup steps run in a finally block", () => {
  const source = renderSpec({
    flow: flow({
      cleanup: [{
        id: "remove-draft",
        page: "workspace",
        action: "click",
        target: "save-button",
        expect: [{ type: "hidden", target: "save-button" }],
      }],
    }),
    maps: [map()],
  });
  assert.match(source, /try \{/);
  assert.match(source, /\} finally \{/);
  assert.match(source, /\/\/ cleanup: remove-draft/);
});

test("generation is deterministic and carries source hashes", () => {
  const first = renderSpec({ flow: flow(), maps: [map()] });
  const second = renderSpec({ flow: flow(), maps: [map()] });
  assert.equal(first, second);
  assert.match(first, /flow: workspace-save@[0-9a-f]{12}/);
  assert.match(first, /page-maps: workspace@[0-9a-f]{12}/);
  assert.equal(shortHash(canonical({ a: 1, b: 2 })), shortHash(canonical({ b: 2, a: 1 })));
});
