import assert from "node:assert/strict";
import test from "node:test";

import {
  buildInventory,
  classifySafety,
  parseAriaSnapshot,
  slugify,
} from "../scripts/observe.mjs";

const SNAPSHOT = `- main:
  - heading "Workspace" [level=1]
  - navigation "Primary":
    - link "Review"
  - button "Create"
  - button "Delete record"
  - textbox "Search"
- button "Create"
`;

test("aria snapshots are parsed into role and name nodes", () => {
  const nodes = parseAriaSnapshot(SNAPSHOT);
  assert.equal(nodes[0].role, "main");
  assert.equal(nodes[1].role, "heading");
  assert.equal(nodes[1].name, "Workspace");
  assert.equal(nodes[3].name, "Review");
  assert.equal(nodes[3].parent.role, "navigation");
});

test("inventory keeps landmarks, classes safety, and marks duplicates", () => {
  const inventory = buildInventory(parseAriaSnapshot(SNAPSHOT), { pageId: "workspace" });
  const byId = new Map(inventory.elements.map((element) => [element.proposedId, element]));

  assert.ok(byId.has("main"));
  assert.equal(byId.get("workspace").role, "heading");
  assert.equal(byId.get("workspace").locator.unique, true);
  assert.equal(byId.get("review").landmark, "primary");
  assert.equal(byId.get("review").safetyGuess, "navigation");
  assert.equal(byId.get("create").safetyGuess, "write");
  assert.equal(byId.get("delete-record").safetyGuess, "destructive");
  assert.equal(byId.get("create").matches, 2);
  assert.equal(byId.get("create").locator.unique, false);
  assert.equal(byId.get("create-2").matches, 2);
});

test("slugify and safety classification are deterministic", () => {
  assert.equal(slugify("  Delete  Record! "), "delete-record");
  assert.equal(slugify("!!!"), "");
  assert.equal(classifySafety("link", "Docs"), "navigation");
  assert.equal(classifySafety("button", "Archive"), "destructive");
  assert.equal(classifySafety("button", "Publish"), "write");
  assert.equal(classifySafety("button", "Help"), "read-only");
});
