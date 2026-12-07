// Reads the folder tree under «Документи» from Drive.
//
// One batched query per level (`'a' in parents or 'b' in parents …`), so a full
// read costs a handful of API calls however many folders there are. Folders
// named "Назва [Тип]" are documents and are not opened: whatever is inside them
// is the document's content, not more documents.

import { parseFolderName } from "./parse.js";

const byName = (a, b) => a.name.localeCompare(b.name, "uk", { numeric: true });

// source.listFolders(parentIds) → [{ id, name, parentId }]
// Returns the blocks: [{ id, name, children: [{ id, name, children: […] }] }].
export async function readFolderTree(source, rootId, maxDepth = 8) {
  const root = { id: rootId, name: "", children: [] };
  let level = [root];
  for (let depth = 1; depth <= maxDepth && level.length; depth++) {
    const byId = new Map(level.map((n) => [n.id, n]));
    const items = await source.listFolders([...byId.keys()]);
    const next = [];
    const seen = new Set();
    for (const f of items) {
      const parent = byId.get(f.parentId);
      if (!parent || seen.has(f.id)) continue;
      seen.add(f.id);
      const node = { id: f.id, name: f.name, children: [] };
      parent.children.push(node);
      if (depth === 1 || !parseFolderName(f.name).typeLabel) next.push(node);
    }
    for (const n of level) n.children.sort(byName);
    level = next;
  }
  return root.children;
}
