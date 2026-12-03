#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { stringify as stringifyYaml } from "yaml";

import { matchElements, normalizeObserved } from "./lib/match.mjs";
import { loadPlaywright } from "./lib/playwright.mjs";
import {
  absolutePaths,
  loadAssetSet,
  loadLayout,
  projectRoot,
  readIfExists,
  writeIfChanged,
} from "./lib/project.mjs";

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "spinbutton",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "switch",
  "slider",
]);

const LANDMARK_ROLES = new Set(["main", "navigation", "banner", "contentinfo", "region", "form", "complementary"]);

const HEADING_ROLES = new Set(["heading"]);

const DESTRUCTIVE = /\b(delete|remove|destroy|archive|revoke|discard|purge)\b/i;
const WRITE = /\b(save|submit|create|update|edit|send|publish|deploy|pay|purchase|upload|invite|approve|confirm)\b/i;

export function parseAriaSnapshot(source) {
  const nodes = [];
  const stack = [];
  for (const raw of source.split("\n")) {
    const match = /^(\s*)- ([a-z][a-z0-9-]*)(?: "((?:[^"\\]|\\.)*)")?/.exec(raw);
    if (!match) continue;
    const depth = Math.floor(match[1].length / 2);
    const node = {
      role: match[2],
      name: match[3] === undefined ? "" : match[3].replace(/\\"/g, '"').replace(/\\\\/g, "\\"),
      depth,
      parent: null,
    };
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    node.parent = stack[stack.length - 1] ?? null;
    stack.push(node);
    nodes.push(node);
  }
  return nodes;
}

export function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function classifySafety(role, name) {
  if (role === "link") return "navigation";
  if (DESTRUCTIVE.test(name)) return "destructive";
  if (WRITE.test(name)) return "write";
  return "read-only";
}

function nearestLandmark(node) {
  let current = node.parent;
  while (current) {
    if (LANDMARK_ROLES.has(current.role) && current.name) return current;
    current = current.parent;
  }
  return null;
}

function locatorFor(node) {
  if (node.name) {
    return { strategy: "role", role: node.role, name: node.name, exact: true, unique: node.matches === 1 };
  }
  return { strategy: "role", role: node.role, exact: true, unique: node.matches === 1 };
}

export function buildInventory(nodes, { pageId }) {
  const candidates = [];
  const landmarks = [];
  for (const node of nodes) {
    if (LANDMARK_ROLES.has(node.role)) {
      const named = node.name || node.role === "main";
      if (!named) continue;
      landmarks.push(node);
      candidates.push(node);
      continue;
    }
    if (INTERACTIVE_ROLES.has(node.role) || HEADING_ROLES.has(node.role)) {
      candidates.push(node);
    }
  }

  const counts = new Map();
  for (const node of candidates) {
    const key = `${node.role}|${node.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const node of candidates) {
    node.matches = counts.get(`${node.role}|${node.name}`) ?? 1;
  }

  const usedIds = new Set();
  const idByNode = new Map();
  const takeId = (base) => {
    let id = base || "element";
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    return id;
  };

  // Reserve landmark ids first so element ids never steal them.
  for (const node of landmarks) {
    const base = node.role === "main" ? "main" : slugify(node.name) || node.role;
    idByNode.set(node, takeId(base));
  }

  const elements = [];
  for (const node of candidates) {
    const isLandmark = LANDMARK_ROLES.has(node.role);
    if (!node.name && !isLandmark) continue;
    const id = idByNode.get(node) ?? takeId(slugify(`${node.name || node.role}`) || node.role);
    idByNode.set(node, id);

    const landmark = nearestLandmark(node);
    const landmarkId = landmark ? idByNode.get(landmark) : null;
    const safetyGuess = isLandmark ? "read-only" : classifySafety(node.role, node.name);
    elements.push({
      proposedId: id,
      role: node.role,
      ...(node.name ? { name: node.name } : {}),
      locator: locatorFor(node),
      ...(landmarkId && landmarkId !== id ? { landmark: landmarkId } : {}),
      safetyGuess,
      confidence: node.name ? (node.matches === 1 ? "high" : "medium") : "low",
      matches: node.matches,
      ...(isLandmark ? { notes: `landmark (${node.role})` } : {}),
    });
  }

  const signatureLandmarks = elements
    .filter((element) => element.role === "main" || element.role === "navigation")
    .map((element) => structuredClone(element.locator));

  return {
    schemaVersion: 1,
    page: { id: pageId, route: "/" },
    signature: {
      landmarks: signatureLandmarks.length
        ? signatureLandmarks
        : [{ strategy: "role", role: "main", exact: true }],
    },
    elements,
  };
}

const FLOW_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Build a starting flow from an observation. The draft is deliberately thin:
 * it opens the page and asserts one stable landmark, so the agent only has to
 * add the outcomes it actually cares about.
 */
export function buildDraftFlow({ flowId, pageId, route, title, inventory }) {
  if (!FLOW_ID.test(String(flowId))) {
    throw new Error(`--flow '${flowId}' must be kebab-case starting with a letter`);
  }
  const isUsable = (element) => element.locator?.unique !== false;
  const target =
    inventory.elements.find((element) => element.locator?.role === "heading" && isUsable(element)) ??
    inventory.elements.find(isUsable) ??
    null;
  const expect = target
    ? [{ type: "visible", target: target.id }]
    : [{ type: "no-page-errors" }, { type: "no-console-errors" }];
  return {
    schemaVersion: 1,
    id: flowId,
    title: title ? `${title}` : `Open ${pageId}`,
    description:
      "Draft generated by `ui-mapper observe --flow`. Replace the placeholder " +
      "assertion with the outcome this flow must prove before promoting it.",
    safety: "read-only",
    pages: [pageId],
    authentication: { mode: "none" },
    steps: [{ id: "open", page: pageId, action: "goto", route, expect }],
  };
}

async function resolveStateFile({ root, paths, flow }) {
  if (!flow) return null;
  if (flow.authentication.mode === "manual-state" && flow.authentication.statePathEnv) {
    const configured = process.env[flow.authentication.statePathEnv];
    if (configured) {
      const path = resolve(root, configured);
      if (await readIfExists(path)) return path;
    }
    return null;
  }
  if (flow.authentication.mode === "form-env") {
    const path = join(paths.authDir, `${flow.id}.json`);
    if (await readIfExists(path)) return path;
  }
  return null;
}

export function parseArgs(argv) {
  const out = { root: process.cwd(), headed: false, merge: false };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const next = () => argv[++index];
    if (name === "--root") out.root = next();
    else if (name === "--page") out.page = next();
    else if (name === "--route") out.route = next();
    else if (name === "--out") out.out = next();
    else if (name === "--base-url") out.baseUrl = next();
    else if (name === "--session") out.session = next();
    else if (name === "--storage-state") out.storageState = next();
    else if (name === "--timeout") out.timeout = Number(next());
    else if (name === "--headed") out.headed = true;
    else if (name === "--merge") out.merge = true;
    else if (name === "--flow") out.flow = next();
    else throw new Error(`Unknown argument '${name}'`);
  }
  if (!out.page) throw new Error("--page is required");
  return out;
}

export async function observe({
  flow: flowId,
  root,
  page: pageId,
  route,
  baseUrl = process.env.BASE_URL,
  headed = false,
  merge = false,
  session,
  storageState,
  timeout = 30000,
  logs = () => {},
}) {
  if (!baseUrl) throw new Error("A base URL is required: pass --base-url or set BASE_URL");
  const resolvedRoot = projectRoot(root);
  const layout = await loadLayout(resolvedRoot);
  const paths = absolutePaths(resolvedRoot, layout);
  const assetSet = await loadAssetSet(resolvedRoot, layout);
  const baselineEntry = assetSet.maps.find((entry) => entry.map.page.id === pageId);
  if (merge && !baselineEntry) throw new Error(`Cannot merge: no page map for '${pageId}'`);
  const targetRoute = route ?? baselineEntry?.map.page.route;
  if (!targetRoute) throw new Error("--route is required when no page map exists");
  const relatedFlow = assetSet.flows.find((entry) => entry.flow.pages.includes(pageId))?.flow;
  const resolvedState = storageState ?? await resolveStateFile({ root: resolvedRoot, paths, flow: relatedFlow });
  const sessionName = session ?? `ui-mapper-${process.pid}`;
  const profileDir = join(paths.evidenceDir, "profiles", sessionName);
  await mkdir(profileDir, { recursive: true });
  await mkdir(join(paths.pageMapDir), { recursive: true });

  const { chromium } = await loadPlaywright(resolvedRoot);
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: !headed,
    ...(resolvedState ? { storageState: resolvedState } : {}),
  });
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(timeout);
  try {
    const url = new URL(targetRoute, baseUrl).toString();
    logs(`opening ${url}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    const aria = await page.locator("body").ariaSnapshot({ timeout });
    const nodes = parseAriaSnapshot(aria);
    const inventory = buildInventory(nodes, { pageId });
    inventory.page.route = targetRoute;
    const title = await page.title();
    if (title) inventory.signature.title = title;
    if (!inventory.signature.landmarks.length) {
      inventory.signature.landmarks = [{ strategy: "role", role: "main", exact: true }];
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const evidenceDir = join(paths.evidenceDir, "observations", stamp);
    await mkdir(evidenceDir, { recursive: true });
    await writeIfChanged(join(evidenceDir, `${pageId}.aria.yml`), aria);

    const draftPath = join(paths.pageMapDir, `${pageId}.draft.yaml`);
    await writeIfChanged(draftPath, stringifyYaml(inventory));

    let flowDraftPath = null;
    if (flowId) {
      const flowDraft = buildDraftFlow({
        flowId,
        pageId,
        route: targetRoute,
        title: inventory.signature.title,
        inventory,
      });
      flowDraftPath = join(paths.flowDir, `${flowId}.draft.yaml`);
      await writeIfChanged(flowDraftPath, stringifyYaml(flowDraft));
    }

    let observed = null;
    let alignment = null;
    if (merge) {
      alignment = matchElements(baselineEntry.map.elements, inventory.elements);
      observed = normalizeObserved({
        baseline: baselineEntry.map,
        observed: inventory,
        alignment,
      });
      const observedPath = join(evidenceDir, `${pageId}.observed.page.yaml`);
      await writeIfChanged(observedPath, stringifyYaml(observed));
      logs(`observed map written to ${relative(resolvedRoot, observedPath)}`);
    }

    return {
      draft: inventory,
      draftPath,
      flowDraftPath,
      evidenceDir,
      observed,
      alignment,
      aria,
    };
  } finally {
    await context.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    const result = await observe({
      ...args,
      root: projectRoot(args.root),
      logs: (message) => console.log(message),
    });
    console.log(`draft written to ${result.draftPath}`);
    if (result.flowDraftPath) console.log(`flow draft written to ${result.flowDraftPath}`);
    console.log(`${result.draft.elements.length} elements observed`);
    if (result.alignment) {
      const { aligned, unmatchedObserved, unmatchedBaseline } = result.alignment;
      console.log(`aligned ${aligned.length} elements ` +
        `(${aligned.filter((entry) => entry.status === "review").length} need review)`);
      if (unmatchedObserved.length) {
        console.log(`new elements: ${unmatchedObserved.map((entry) => entry.observedId).join(", ")}`);
      }
      if (unmatchedBaseline.length) {
        console.log(`missing elements: ${unmatchedBaseline.join(", ")}`);
      }
    }
    if (args.out && result.observed) {
      await writeIfChanged(resolve(args.out), stringifyYaml(result.observed));
      console.log(`observed map written to ${args.out}`);
    }
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
