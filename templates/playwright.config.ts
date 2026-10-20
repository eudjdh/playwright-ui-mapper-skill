import { existsSync, readdirSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const AUTH_SETUP = /.*\.auth\.setup\.ts/;
const testDir = "./e2e/tests";
const hasAuthSetup = existsSync(testDir) &&
  readdirSync(testDir).some((name) => AUTH_SETUP.test(name));

// Generated specs declare their own storageState per flow, so this config
// deliberately does not set a global `use.storageState`.
export default defineConfig({
  testDir,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: hasAuthSetup
    ? [
        { name: "auth-setup", testMatch: AUTH_SETUP },
        {
          name: "chromium",
          use: { ...devices["Desktop Chrome"] },
          dependencies: ["auth-setup"],
          testIgnore: AUTH_SETUP,
        },
      ]
    : [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
