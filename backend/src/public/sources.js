// Data sources for the public tree: live Drive (read-only) or a JSON fixture.
// Both expose listChildren(parentIds) → [{ id, name, mimeType, parentId, webViewLink? }].

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FOLDER } from "./tree.js";

export async function createDriveSource() {
  const { google } = await import("googleapis");
  const { googleAuth, listByParents } = await import("../sources/drive.js");
  const drive = google.drive({ version: "v3", auth: googleAuth(["https://www.googleapis.com/auth/drive.readonly"]) });

  return {
    name: "google",
    async listChildren(parentIds) {
      const out = [];
      await listByParents(drive, parentIds, { fields: "id, name, mimeType, webViewLink, shortcutDetails" }, (f, parentId) => {
        // A shortcut to a folder behaves like that folder.
        const target = f.shortcutDetails;
        if (target?.targetMimeType === FOLDER) {
          out.push({ id: target.targetId, name: f.name, mimeType: FOLDER, parentId });
        } else {
          out.push({ id: f.id, name: f.name, mimeType: f.mimeType, parentId, webViewLink: f.webViewLink });
        }
      });
      return out;
    },
  };
}

// fixtures/public-drive.json: { "<parentId>": [{ id, name, mimeType? }] } — a
// snapshot of the real tree, so the public site runs without credentials.
export function createFixtureSource(tree = JSON.parse(readFileSync(fileURLToPath(new URL("../../fixtures/public-drive.json", import.meta.url)), "utf8"))) {
  tree = structuredClone(tree);
  return {
    name: "fixtures",
    async listChildren(parentIds) {
      return parentIds.flatMap((parentId) =>
        (tree[parentId] || []).map((f) => ({ mimeType: FOLDER, ...f, parentId })));
    },
    _tree: tree, // tests: simulate someone adding a folder or file in Drive
  };
}
