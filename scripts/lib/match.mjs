// Pure semantic matcher: align an observed inventory to a persisted page map.
//
// The matcher never mutates inputs and never decides product intent. It only
// proposes identity links with explicit evidence so a later diff can run on
// stable element IDs.

const AUTO = 0.8;
const REVIEW = 0.6;

export function normalizeLabel(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, " ")
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .trim();
}

export function similarity(left, right) {
  const a = normalizeLabel(left);
  const b = normalizeLabel(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const lev = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  const jaccard = tokenJaccard(a, b);
  // A rename usually changes one token; max() keeps that signal while the
  // landmark veto below prevents matching unrelated controls.
  return Math.max(0, Math.max(lev, jaccard));
}

function tokenJaccard(left, right) {
  const a = new Set(left.split(" ").filter(Boolean));
  const b = new Set(right.split(" ").filter(Boolean));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function levenshtein(left, right) {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

function nameOf(element) {
  return element.locator?.name ?? element.locator?.value ?? element.name ?? "";
}

function testIdOf(element) {
  return element.locator?.strategy === "testId" ? element.locator.value : null;
}

function hrefOf(element) {
  return element.locator?.strategy === "href" ? element.locator.value : null;
}

/**
 * Score a single baseline/observed pair. Returns { score, evidence }.
 * Landmark disagreement is a hard veto unless a stable identifier agrees.
 */
export function scorePair(baseline, observed) {
  const evidence = [];
  const baseLandmark = baseline.landmark ?? null;
  const obsLandmark = observed.landmark ?? null;
  const roleMatches = Boolean(baseline.locator?.role) && baseline.locator.role === observed.locator?.role;

  const baseTestId = testIdOf(baseline);
  const obsTestId = testIdOf(observed);
  if (baseTestId && obsTestId && baseTestId === obsTestId) {
    return { score: 1, evidence: [`testId:${baseTestId}`] };
  }
  const baseHref = hrefOf(baseline);
  const obsHref = hrefOf(observed);
  if (baseHref && obsHref && baseHref === obsHref && roleMatches) {
    return { score: 0.92, evidence: [`href:${baseHref}`, `role:${baseline.locator.role}`] };
  }

  // A named landmark only vetoes when both sides disagree on a non-root
  // container. `main` is an application shell, so a more specific observation
  // (for example `primary` navigation) must not count as a different page area.
  if (baseLandmark && obsLandmark && baseLandmark !== obsLandmark &&
      baseLandmark !== "main" && obsLandmark !== "main") {
    return { score: 0, evidence: [`landmark:${baseLandmark}!=${obsLandmark}`] };
  }
  if (roleMatches) evidence.push(`role:${baseline.locator.role}`);

  const baseName = normalizeLabel(nameOf(baseline));
  const obsName = normalizeLabel(nameOf(observed));
  if (roleMatches && baseName === obsName) {
    // Covers unnamed landmarks (main, nav) and exactly renamed-free controls.
    evidence.push(baseName ? `name:${baseName}` : "unnamed-landmark");
    return { score: 0.95, evidence };
  }

  const nameScore = similarity(baseName, obsName);
  if (nameScore > 0) evidence.push(`name:${nameScore.toFixed(2)}`);

  if (roleMatches) {
    const sameLandmark = Boolean(baseLandmark && obsLandmark);
    if (sameLandmark) {
      evidence.push(`landmark:${baseLandmark}`);
      if (nameScore >= 0.45) {
        return { score: Math.min(0.94, 0.7 + 0.3 * nameScore), evidence };
      }
      return { score: 0.5 + 0.2 * nameScore, evidence };
    }
    return { score: 0.5 + 0.2 * nameScore, evidence };
  }

  if (nameScore >= 0.999) return { score: 0.45, evidence };
  return { score: 0.25 * nameScore, evidence };
}

export function matchElements(baselineElements, observedElements) {
  const pairs = [];
  for (const observed of observedElements) {
    for (const baseline of baselineElements) {
      const { score, evidence } = scorePair(baseline, observed);
      if (score > 0) pairs.push({ baseline, observed, score, evidence });
    }
  }
  pairs.sort((left, right) => right.score - left.score ||
    left.observed.proposedId.localeCompare(right.observed.proposedId) ||
    left.baseline.id.localeCompare(right.baseline.id));

  const claimedBaseline = new Set();
  const claimedObserved = new Set();
  const aligned = [];
  for (const pair of pairs) {
    if (pair.score < REVIEW) break;
    if (claimedBaseline.has(pair.baseline.id) || claimedObserved.has(pair.observed.proposedId)) continue;
    claimedBaseline.add(pair.baseline.id);
    claimedObserved.add(pair.observed.proposedId);
    aligned.push({
      elementId: pair.baseline.id,
      observedId: pair.observed.proposedId,
      confidence: Number(pair.score.toFixed(2)),
      status: pair.score >= AUTO ? "auto" : "review",
      evidence: pair.evidence,
    });
  }

  const unmatchedObserved = observedElements
    .filter((element) => !claimedObserved.has(element.proposedId))
    .map((element) => ({
      observedId: element.proposedId,
      candidates: nearest(baselineElements, element),
    }));
  const unmatchedBaseline = baselineElements
    .filter((element) => !claimedBaseline.has(element.id))
    .map((element) => element.id);

  return { aligned, unmatchedObserved, unmatchedBaseline };
}

function nearest(baselineElements, observed) {
  return baselineElements
    .map((baseline) => {
      const { score, evidence } = scorePair(baseline, observed);
      return { elementId: baseline.id, confidence: Number(score.toFixed(2)), evidence };
    })
    .filter((candidate) => candidate.confidence > 0)
    .sort((left, right) => right.confidence - left.confidence)
    .slice(0, 3);
}

/**
 * Rewrites a draft inventory into a page-map-shaped observation that the
 * existing diff can consume.
 *
 * Durable facts are inherited from the baseline for aligned elements: intent,
 * safety, required, requiredBy, and actions are human classifications, not
 * observation results. Only locator and landmark come from the live page.
 */
export function normalizeObserved({ baseline, observed, alignment }) {
  const list = Array.isArray(alignment) ? alignment : alignment.aligned;
  const baselineById = new Map(baseline.elements.map((element) => [element.id, element]));
  const byObservedId = new Map(list.map((entry) => [entry.observedId, entry]));
  const observedElements = observed.elements.map((element) => {
    const match = byObservedId.get(element.proposedId);
    if (!match) {
      return {
        id: element.proposedId,
        intent: element.name || element.proposedId,
        locator: structuredClone(element.locator),
        ...(element.landmark ? { landmark: element.landmark } : {}),
        safety: element.safetyGuess,
        required: false,
        requiredBy: [],
      };
    }
    const durable = baselineById.get(match.elementId);
    if (!durable) throw new Error(`alignment references unknown baseline element '${match.elementId}'`);
    return {
      id: durable.id,
      intent: durable.intent,
      locator: structuredClone(element.locator),
      ...(element.landmark ? { landmark: element.landmark } : durable.landmark ? { landmark: durable.landmark } : {}),
      safety: durable.safety,
      ...(durable.actions ? { actions: durable.actions } : {}),
      required: Boolean(durable.required),
      requiredBy: [...(durable.requiredBy ?? [])],
    };
  });

  return {
    schemaVersion: 1,
    page: {
      id: baseline.page.id,
      route: observed.page.route,
      ...(baseline.page.description ? { description: baseline.page.description } : {}),
      ...(baseline.page.targetAlias ? { targetAlias: baseline.page.targetAlias } : {}),
      safety: baseline.page.safety,
    },
    signature: observed.signature,
    elements: observedElements,
  };
}
