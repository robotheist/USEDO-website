// Fills the «Папка» column of «Звіт по документах» with each document's Drive
// folder link, so rows stay matched to folders after renames.
//
//   npm run link-folders            — dry run: shows what would be written and
//                                     which folders / rows still need a hand-made link
//   npm run link-folders -- --write — adds the «Папка» header if missing (in the
//                                     first column that is empty in every row) and
//                                     writes the links, only into empty cells
//
// Rows are paired exactly the way the server pairs them (link first, then name).

import { config } from "../src/config.js";
import { buildMatcher, columnLetter, folderUrl, readTable } from "../src/parse.js";
import { buildModel } from "../src/model.js";
import { readFolderTree } from "../src/tree.js";
import { createGoogleSource } from "../src/sources/google.js";

const write = process.argv.includes("--write");
const { report } = config;
const source = createGoogleSource();

const read = () => Promise.all([
  readFolderTree(source, config.documentsFolderId, config.maxFolderDepth),
  source.getValues(report.spreadsheetId, report.sheet),
  source.getValues(config.periods.spreadsheetId, config.periods.sheet),
  source.getValues(config.deadlines.spreadsheetId, config.deadlines.sheet),
]);

let [tree, values, periods, deadlines] = await read();
let table = readTable(values, report.columns);

if (table.idx.folder < 0) {
  const a1 = `${columnLetter(table.width)}1`;
  console.log(`Column «${report.columns.folder}» is missing → ${write ? "adding" : "would add"} it at ${a1}`);
  if (write) {
    await source.updateValue(report.spreadsheetId, report.sheet, a1, report.columns.folder);
    [tree, values, periods, deadlines] = await read();
    table = readTable(values, report.columns);
  }
}

const model = buildModel({ tree, report: values, periods, deadlines, people: [] }, config);
const docs = model.sections.flatMap((s) => s.documents.map((d) => ({ ...d, block: s.name })));
const col = table.idx.folder >= 0 ? columnLetter(table.idx.folder) : columnLetter(table.width);

const cellAt = (rowNumber) => String(values[rowNumber - 1]?.[table.idx.folder >= 0 ? table.idx.folder : table.width] ?? "").trim();
const cells = docs
  .filter((d) => d.relevance.reportRow && d.relevance.matchedBy !== "folder")
  .filter((d) => {
    const cur = cellAt(d.relevance.reportRow);
    if (cur) console.log(`  skip ${col}${d.relevance.reportRow}: not empty («${cur.slice(0, 60)}») — fix by hand`);
    return !cur;
  })
  .map((d) => ({ a1: `${col}${d.relevance.reportRow}`, value: folderUrl(d.id), doc: d }));

console.log(`\n${cells.length} row(s) matched by name → link ${write ? "written" : "to write"}:`);
for (const c of cells) console.log(`  ${c.a1}  ${c.doc.relevance.reportName}  ←  ${c.doc.block} / ${c.doc.groupPath.map((g) => g.name + " / ").join("")}${c.doc.folderName}`);
if (write && cells.length) await source.updateValues(report.spreadsheetId, report.sheet, cells.map(({ a1, value }) => ({ a1, value })));

// What is left for a person: folders without a row and rows without a folder,
// with the closest-sounding partner as a hint.
const used = new Set(docs.map((d) => d.relevance.reportRow).filter(Boolean));
const freeRows = table.rows.filter((r) => !used.has(r.rowNumber));
const unpaired = docs.filter((d) => !d.relevance.reportRow);
const hint = buildMatcher(freeRows, (r) => r.get("name"), { threshold: 0.25, margin: 0 });
console.log(`\n${unpaired.length} folder(s) without a row:`);
for (const d of unpaired) {
  const h = hint(d.name);
  console.log(`  ${d.block} / ${d.groupPath.map((g) => g.name + " / ").join("")}${d.folderName}\n      ${folderUrl(d.id)}${h ? `\n      maybe row ${h.row.rowNumber}: ${h.row.get("name").replace(/\s+/g, " ")}` : ""}`);
}
console.log(`\n${freeRows.length} row(s) without a folder:`);
for (const r of freeRows) console.log(`  row ${r.rowNumber}: ${r.get("name").replace(/\s+/g, " ")}`);
if (!write) console.log("\nDry run. Re-run with --write to apply.");
