// Element lookup across page maps that declare `inherits`.
//
// A page map may reuse another map's elements (shared navigation, dialogs,
// tables). Lookup is resolved lazily so a cycle is reported with the path that
// produced it instead of blowing the stack.

export function createElementIndex(maps) {
  const mapById = new Map();
  for (const map of maps) mapById.set(map.page.id, map);
  const cache = new Map();

  function resolve(pageId, stack = []) {
    if (cache.has(pageId)) return cache.get(pageId);
    const map = mapById.get(pageId);
    if (!map) throw new Error(`Flow references page '${pageId}' which has no page map`);
    if (stack.includes(pageId)) {
      throw new Error(`Cyclic inherits: ${[...stack, pageId].join(" -> ")}`);
    }
    const index = new Map();
    for (const parentId of map.inherits ?? []) {
      for (const [elementId, element] of resolve(parentId, [...stack, pageId])) {
        index.set(elementId, element);
      }
    }
    for (const element of map.elements) {
      index.set(element.id, { ...element, owner: pageId });
    }
    cache.set(pageId, index);
    return index;
  }

  return {
    /** All elements visible on a page, own elements overriding inherited ones. */
    elements(pageId) {
      return resolve(pageId);
    },
    /** One element visible on a page; `owner` names the map that declares it. */
    element(pageId, elementId) {
      const found = resolve(pageId).get(elementId);
      if (!found) throw new Error(`Page map '${pageId}' has no element '${elementId}'`);
      return found;
    },
  };
}
export function inheritCycle(maps) {
  const mapById = new Map(maps.map((map) => [map.page.id, map]));
  const state = new Map();
  const walk = (pageId, stack) => {
    if (state.get(pageId) === "done") return null;
    if (state.get(pageId) === "active") return [...stack, pageId];
    state.set(pageId, "active");
    for (const parentId of mapById.get(pageId)?.inherits ?? []) {
      if (!mapById.has(parentId)) continue;
      const cycle = walk(parentId, [...stack, pageId]);
      if (cycle) return cycle;
    }
    state.set(pageId, "done");
    return null;
  };
  for (const map of maps) {
    const cycle = walk(map.page.id, []);
    if (cycle) return cycle;
  }
  return null;
}
