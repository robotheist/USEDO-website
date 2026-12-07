// Reads the «Документи» folder tree from Drive for the public site.
//
//   level 1  sections   (folders in «Документи»)
//   level 2  items      (a document folder, a group folder, or a file)
//   level 3  documents  (inside a group) or files (inside a document)
//   level 4  files      (inside a document of a group)
//
// The level-by-level walk is shared with the tracker (../tree.js).

import { folderUrl, parseFolderName, squash } from "../parse.js";
import { byName, walkTree } from "../tree.js";

export const FOLDER = "application/vnd.google-apps.folder";
const MAX_DEPTH = 4;

// "Бюджет закладу освіти [Регулярний]" → "Бюджет закладу освіти".
// The update type is internal bookkeeping and is not shown publicly; other
// bracketed text stays.
export const publicName = (name) => {
  const parsed = parseFolderName(name || "");
  return squash(parsed.type ? parsed.name : name);
};

// Folders first, then files; each by name.
const foldersFirst = (a, b) => (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) || byName(a, b);

const fileUrl = (id) => `https://drive.google.com/file/d/${id}/view`;

function toNode(f) {
  const isFolder = f.mimeType === FOLDER;
  return {
    id: f.id,
    name: publicName(f.name),
    kind: isFolder ? "folder" : "file",
    ...(isFolder ? {} : { mimeType: f.mimeType }),
    url: isFolder ? folderUrl(f.id) : f.webViewLink || fileUrl(f.id),
    ...(isFolder ? { children: [] } : {}),
  };
}

// source.listChildren(parentIds) → [{ id, name, mimeType, parentId, webViewLink? }]
export async function readTree(source, rootId, { maxDepth = MAX_DEPTH } = {}) {
  const sections = await walkTree(rootId, {
    maxDepth,
    list: (ids) => source.listChildren(ids),
    // Only folders at level 1 are sections; loose files there are ignored.
    toNode: (f, depth) => (depth === 1 && f.mimeType !== FOLDER ? null : toNode(f)),
    sort: foldersFirst,
  });
  return sections.map(({ id, name, url, children }) => ({ id, name, url, items: children }));
}

export function countFiles(sections) {
  let folders = 0, files = 0;
  const walk = (nodes) => { for (const n of nodes) { n.kind === "file" ? files++ : folders++; if (n.children) walk(n.children); } };
  for (const s of sections) walk(s.items);
  return { sections: sections.length, folders, files };
}
