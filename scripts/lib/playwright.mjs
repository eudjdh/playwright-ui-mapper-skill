import { createRequire } from "node:module";
import { join } from "node:path";

/**
 * Resolve Playwright from the target project first.
 *
 * The skill deliberately does not depend on Playwright at runtime: playwright-core
 * ships its own agent skills, and installing it under ~/.config/opencode/skills
 * makes hosts that scan skills recursively register playwright-cli and friends.
 * The target project already needs @playwright/test for the generated specs, so
 * reuse its copy and keep the skill's own dependency tree small.
 */
export async function loadPlaywright(root) {
  const errors = [];
  if (root) {
    for (const name of ["playwright", "playwright-core"]) {
      try {
        const requireFromTarget = createRequire(join(root, "package.json"));
        return requireFromTarget(name);
      } catch (error) {
        errors.push(`${name} from ${root}: ${error.message}`);
      }
    }
  }
  try {
    return await import("playwright");
  } catch (error) {
    errors.push(`skill-local playwright: ${error.message}`);
  }
  throw new Error(
    "Playwright is not available. Install it in the target project:\n" +
      "  npm install -D @playwright/test\n" +
      "  npx playwright install chromium\n" +
      `Details:\n${errors.join("\n")}`,
  );
}
