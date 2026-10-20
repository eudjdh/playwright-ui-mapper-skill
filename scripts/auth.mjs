#!/usr/bin/env node
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadPlaywright } from "./lib/playwright.mjs";
import {
  absolutePaths,
  loadAssetSet,
  loadLayout,
  projectRoot,
  readIfExists,
} from "./lib/project.mjs";

const KEEP_BACKUPS = 5;

export function parseArgs(argv) {
  const out = { root: process.cwd(), headed: false, command: argv[0] };
  for (let index = 1; index < argv.length; index += 1) {
    const name = argv[index];
    const next = () => argv[++index];
    if (name === "--root") out.root = next();
    else if (name === "--flow") out.flow = next();
    else if (name === "--page") out.page = next();
    else if (name === "--session") out.session = next();
    else if (name === "--timeout") out.timeout = Number(next());
    else if (name === "--headed") out.headed = true;
    else throw new Error(`Unknown argument '${name}'`);
  }
  return out;
}

export function statePathFor({ root, authDir, flow, mode }) {
  if (mode === "manual-state" && flow?.authentication?.statePathEnv) {
    const configured = process.env[flow.authentication.statePathEnv];
    if (configured) return resolve(root, configured);
  }
  return resolve(authDir, `${flow?.id ?? "state"}.json`);
}

export async function readMeta(authDir) {
  const source = await readIfExists(join(authDir, "meta.json"));
  return source ? JSON.parse(source) : {};
}

export async function saveState(context, { root, authDir, flow, route, mode }) {
  await mkdir(authDir, { recursive: true });
  const path = statePathFor({ root, authDir, flow, mode });
  await mkdir(resolve(path, ".."), { recursive: true });
  await context.storageState({ path });

  const backups = join(authDir, "backups");
  await mkdir(backups, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeFile(join(backups, `${flow?.id ?? "state"}-${stamp}.json`), JSON.stringify({ path, savedAt: stamp }));
  await pruneBackups(backups);

  const metaPath = join(authDir, "meta.json");
  const meta = await readMeta(authDir);
  meta[flow?.id ?? "state"] = {
    mode,
    route,
    savedAt: new Date().toISOString(),
    path: relative(root, path),
  };
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return path;
}

async function pruneBackups(dir) {
  const entries = await readdir(dir);
  const files = [];
  for (const name of entries) {
    const path = join(dir, name);
    files.push({ path, mtime: (await stat(path)).mtimeMs });
  }
  files.sort((left, right) => right.mtime - left.mtime);
  for (const extra of files.slice(KEEP_BACKUPS)) await unlink(extra.path);
}

export async function checkState({ root, flow, authDir, headed = false, timeout = 30000, logs = () => {} }) {
  const mode = flow?.authentication?.mode ?? "manual-state";
  const statePath = statePathFor({ root, authDir, flow, mode });
  const exists = await readIfExists(statePath);
  if (!exists) return { ok: false, reason: `no saved state at ${relative(root, statePath)}` };

  const meta = await readMeta(authDir);
  const entry = meta[flow?.id ?? "state"];
  const { chromium } = await loadPlaywright(root);
  const browser = await chromium.launch({ headless: !headed });
  try {
    const context = await browser.newContext({ storageState: statePath });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    const assetSet = await loadAssetSet(root, await loadLayout(root));
    const pageId = flow?.pages?.[0];
    const map = assetSet.maps.find((candidate) => candidate.map.page.id === pageId)?.map;
    if (!map) return { ok: false, reason: `flow '${flow?.id}' has no page map for '${pageId}'` };
    const baseUrl = process.env.BASE_URL;
    if (!baseUrl) return { ok: false, reason: "BASE_URL is required to check authentication" };
    await page.goto(new URL(map.page.route, baseUrl).toString(), { waitUntil: "domcontentloaded" });
    for (const landmark of map.signature.landmarks) {
      await pageLocator(page, landmark).waitFor({ state: "visible", timeout });
    }
    logs(`state from ${entry?.savedAt ?? "unknown time"} is still accepted`);
    return { ok: true, savedAt: entry?.savedAt ?? null, statePath };
  } catch (error) {
    return { ok: false, reason: error.message, statePath };
  } finally {
    await browser.close();
  }
}

export function pageLocator(page, locator) {
  switch (locator.strategy) {
    case "role":
      return page.getByRole(locator.role, {
        ...(locator.name !== undefined ? { name: locator.name } : {}),
        exact: locator.exact !== false,
      });
    case "label":
      return page.getByLabel(locator.value, { exact: locator.exact !== false });
    case "testId":
      return page.getByTestId(locator.value);
    case "placeholder":
      return page.getByPlaceholder(locator.value, { exact: locator.exact !== false });
    case "text":
      return page.getByText(locator.value, { exact: locator.exact !== false });
    case "href":
      return page.locator(`a[href="${locator.value.replace(/"/g, '\\"')}"]`);
    default:
      throw new Error(`Unknown locator strategy '${locator.strategy}'`);
  }
}

async function waitForSuccess(page, map, flow, timeout) {
  for (const assertion of flow.authentication.login.success) {
    if (assertion.type === "visible") {
      await pageLocator(page, findLocator(map, assertion, flow)).waitFor({ state: "visible", timeout });
    } else if (assertion.type === "hidden") {
      await pageLocator(page, findLocator(map, assertion, flow)).waitFor({ state: "hidden", timeout });
    } else if (assertion.type === "url") {
      await page.waitForURL(new RegExp(String(assertion.value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), { timeout });
    } else {
      throw new Error(`login success assertion '${assertion.type}' is not supported by auth login`);
    }
  }
}

function findLocator(map, assertion, flow) {
  if (!assertion.target) throw new Error("login success assertions require a target");
  const element = map.elements.find((candidate) => candidate.id === assertion.target);
  if (!element) {
    throw new Error(`login success assertion targets '${assertion.target}' which is not in '${map.page.id}'`);
  }
  return element.locator;
}

async function loginWithForm({ root, flow, authDir, headed, timeout }) {
  const login = flow.authentication.login;
  if (!login) throw new Error(`flow '${flow.id}' has no login block`);
  const username = process.env[flow.authentication.usernameEnv];
  const password = process.env[flow.authentication.passwordEnv];
  if (!username || !password) {
    throw new Error(`set ${flow.authentication.usernameEnv} and ${flow.authentication.passwordEnv}`);
  }
  const baseUrl = process.env.BASE_URL;
  if (!baseUrl) throw new Error("BASE_URL is required");
  const assetSet = await loadAssetSet(root, await loadLayout(root));
  const map = assetSet.maps.find((candidate) => candidate.map.page.id === flow.pages[0])?.map;
  if (!map) throw new Error(`flow '${flow.id}' has no page map for '${flow.pages[0]}'`);

  const { chromium } = await loadPlaywright(root);
  const browser = await chromium.launch({ headless: !headed });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    await page.goto(new URL(login.route, baseUrl).toString(), { waitUntil: "domcontentloaded" });
    await pageLocator(page, login.username).fill(username);
    await pageLocator(page, login.password).fill(password);
    await pageLocator(page, login.submit).click();
    await waitForSuccess(page, map, flow, timeout);
    const path = await saveState(context, { root, authDir, flow, route: login.route, mode: "form-env" });
    return { ok: true, statePath: path };
  } finally {
    await browser.close();
  }
}

async function loginManual({ root, flow, authDir, headed, timeout, logs }) {
  if (!process.stdin.isTTY) {
    throw new Error(
      "manual login needs an interactive terminal. Run this command yourself, " +
        "or use form-env authentication with credentials in environment variables.",
    );
  }
  const baseUrl = process.env.BASE_URL;
  if (!baseUrl) throw new Error("BASE_URL is required");
  const assetSet = await loadAssetSet(root, await loadLayout(root));
  const pageId = flow?.pages?.[0];
  const map = assetSet.maps.find((candidate) => candidate.map.page.id === pageId)?.map;
  if (!map) throw new Error(`flow '${flow?.id}' has no page map for '${pageId}'`);
  const { chromium } = await loadPlaywright(root);
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(new URL(map.page.route, baseUrl).toString(), { waitUntil: "domcontentloaded" });
    logs("Complete the login in the browser, then press Enter here.");
    await waitForEnter(timeout);
    const path = await saveState(context, { root, authDir, flow, route: map.page.route, mode: "manual-state" });
    return { ok: true, statePath: path };
  } finally {
    await browser.close();
  }
}

function waitForEnter(timeout) {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      process.stdin.off("data", onData);
      reject(new Error(`manual login timed out after ${timeout}ms`));
    }, timeout);
    function onData() {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.pause();
      resolvePromise();
    }
    process.stdin.resume();
    process.stdin.once("data", onData);
  });
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    const root = projectRoot(args.root);
    const layout = await loadLayout(root);
    const paths = absolutePaths(root, layout);
    const assetSet = await loadAssetSet(root, layout);
    const flow = args.flow
      ? assetSet.flows.find((entry) => entry.flow.id === args.flow)?.flow
      : assetSet.flows.find((entry) => entry.flow.pages.includes(args.page))?.flow;
    if ((args.flow || args.page) && !flow) {
      throw new Error(`no flow found for ${args.flow ?? args.page}`);
    }
    const timeout = args.timeout ?? 300_000;

    if (args.command === "clear") {
      const mode = flow?.authentication?.mode ?? "manual-state";
      const statePath = statePathFor({ root, authDir: paths.authDir, flow, mode });
      await unlink(statePath).catch(() => {});
      console.log(`removed ${relative(root, statePath)}`);
      return;
    }

    if (args.command === "check") {
      const result = await checkState({
        root,
        flow,
        authDir: paths.authDir,
        headed: args.headed,
        logs: (message) => console.log(message),
      });
      if (!result.ok) {
        console.error(`stale: ${result.reason}`);
        process.exitCode = 1;
        return;
      }
      console.log(`ok: ${relative(root, result.statePath)} saved at ${result.savedAt}`);
      return;
    }

    if (args.command !== "login") {
      throw new Error("Expected one of: auth login | auth check | auth clear");
    }
    if (!flow) throw new Error("auth login requires --flow or --page");
    const result = flow.authentication.mode === "form-env"
      ? await loginWithForm({ root, flow, authDir: paths.authDir, headed: args.headed, timeout })
      : await loginManual({
        root,
        flow,
        authDir: paths.authDir,
        headed: true,
        timeout,
        logs: (message) => console.log(message),
      });
    console.log(`state written to ${relative(root, result.statePath)}`);
    if (flow.authentication.mode === "manual-state" && flow.authentication.statePathEnv) {
      console.log(`export ${flow.authentication.statePathEnv}=${relative(root, result.statePath)}`);
    }
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
