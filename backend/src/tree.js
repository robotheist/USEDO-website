// Reads folder trees from Drive level by level.
//
// One batched query per level (`'a' in parents or 'b' in parents …`), so a full
// read costs a handful of API calls however many folders there are.

import { parseFolderName } from "./parse.js";

export const byName = (a, b) => a.name.localeCompare(b.name, "uk", { numeric: true });

// Generic breadth-first walk, shared with the public site (public/tree.js).
//   list(parentIds)          → [{ id, parentId, … }] — the children of those folders
//   toNode(item, depth)      → a node, or null to skip the item; a node with
//                              `children` can be opened
//   descend(node, depth)     → whether to read the node's children
//   unique                   → keep an item only under the first parent it is found in
// Returns the root's children, each level sorted with `sort`.
export async function walkTree(rootId, { maxDepth, list, toNode, descend = () => true, sort = byName, unique = false }) {
  const root = { id: rootId, children: [] };
  let level = [root];
  for (let depth = 1; depth <= maxDepth && level.length; depth++) {
    const byId = new Map(level.map((n) => [n.id, n]));
    const items = await list([...byId.keys()]);
    const next = [];
    const seen = new Set();
    for (const item of items) {
      const parent = byId.get(item.parentId);
      if (!parent || (unique && seen.has(item.id))) continue;
      const node = toNode(item, depth);
      if (!node) continue;
      seen.add(item.id);
      parent.children.push(node);
      if (node.children && descend(node, depth)) next.push(node);
    }
    for (const n of level) n.children.sort(sort);
    level = next;
  }
  return root.children;
}

// The tracker's tree under «Документи»: folders only. Folders named
// "Назва [Тип]" are documents and are not opened: whatever is inside them is
// the document's content, not more documents.
// source.listFolders(parentIds) → [{ id, name, parentId }]
// Returns the blocks: [{ id, name, children: [{ id, name, children: […] }] }].
export function readFolderTree(source, rootId, maxDepth = 8) {
  return walkTree(rootId, {
    maxDepth,
    list: (ids) => source.listFolders(ids),
    toNode: (f) => ({ id: f.id, name: f.name, children: [] }),
    descend: (node, depth) => depth === 1 || !parseFolderName(node.name).typeLabel,
    unique: true,
  });
}
