// Refreshes fixtures/drive.json and fixtures/sheets.json from the live data
// (needs Google credentials, see README → "Live data"). Only the columns the
// backend reads are kept; the others are blanked so column positions stay real.
//   npm run snapshot-fixtures
//   npm run snapshot-fixtures -- --public   — instead refreshes fixtures/public-drive.json
//                                              (folders and files, for the public site)
// Tests depend on the fixtures, so run `npm test` afterwards and update them.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "../src/config.js";
import { readTable } from "../src/parse.js";
import { createGoogleSource } from "../src/sources/google.js";

const today = new Date().toISOString().slice(0, 10);
const out = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const j = JSON.stringify;

if (process.argv.includes("--public")) {
  // Same levels the public site reads (public/tree.js): sections → items → … → files.
  const { createDriveSource } = await import("../src/public/sources.js");
  const { FOLDER } = await import("../src/public/tree.js");
  const src = await createDriveSource();
  const tree = {};
  let level = [config.documentsFolderId];
  for (let d = 0; d < 4 && level.length; d++) {
    const items = await src.listChildren(level);
    for (const f of items) {
      if (d === 0 && f.mimeType !== FOLDER) continue;
      // mimeType is left out for folders: the fixture source assumes a folder.
      (tree[f.parentId] ||= []).push({ id: f.id, name: f.name, ...(f.mimeType === FOLDER ? {} : { mimeType: f.mimeType }) });
    }
    level = items.filter((f) => f.mimeType === FOLDER).map((f) => f.id);
  }
  writeFileSync(out("public-drive.json"), `${JSON.stringify(tree, null, 1)}
`);
  console.log(`public-drive.json updated: ${Object.values(tree).flat().length} items`);
  process.exit(0);
}

const s = createGoogleSource();

const folders = {};
let level = [config.documentsFolderId];
for (let d = 0; d < config.maxFolderDepth && level.length; d++) {
  const items = await s.listFolders(level);
  for (const f of items) (folders[f.parentId] ||= []).push({ id: f.id, name: f.name });
  level = items.map((f) => f.id);
}
for (const k in folders) folders[k].sort((a, b) => a.name.localeCompare(b.name, "uk"));
writeFileSync(out("drive.json"), `{\n  "_comment": ${j(`Snapshot of the Drive folder tree under «Документи» (all levels) taken ${today}. Used when DATA_SOURCE=fixtures.`)},\n  "folders": {\n${
  Object.entries(folders).map(([k, v]) => `    ${j(k)}: [\n${v.map((f) => `      { "id": ${j(f.id)}, "name": ${j(f.name)} }`).join(",\n")}\n    ]`).join(",\n")}\n  }\n}\n`);

const sheets = {};
for (const t of [config.report, config.people, config.periods, config.deadlines]) {
  const v = await s.getValues(t.spreadsheetId, t.sheet);
  const keep = new Set(Object.values(readTable(v, t.columns).idx).filter((i) => i >= 0));
  (sheets[t.spreadsheetId] ||= {})[t.sheet] = v.map((r) => {
    const o = r.map((c, i) => (keep.has(i) ? c : ""));
    while (o.length && o.at(-1) === "") o.pop();
    return o;
  });
}
writeFileSync(out("sheets.json"), `{\n  "_comment": ${j(`Snapshot of the columns the backend reads from «Звіт по документах» and «Періоди оновлення документів КШЕ», taken ${today}. Column positions mirror the real sheets («Статус» is D, «Відповідальний» G, «Папка» P). Used when DATA_SOURCE=fixtures.`)},\n${
  Object.entries(sheets).map(([id, tabs]) => `  ${j(id)}: {\n${Object.entries(tabs).map(([t, rows]) => `    ${j(t)}: [\n${rows.map((r) => `      ${j(r)}`).join(",\n")}\n    ]`).join(",\n")}\n  }`).join(",\n")}\n}\n`);
console.log(`fixtures updated: ${Object.values(folders).flat().length} folders`);
