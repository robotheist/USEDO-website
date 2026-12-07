// Nested folders (groups inside blocks) and the «Папка» link column.
// Fixtures are a snapshot of the real Drive tree and sheets.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { config as baseConfig } from "../src/config.js";
import { Store } from "../src/store.js";
import { createFixtureSource } from "../src/sources/fixtures.js";
import { folderIdFromCell, readTable } from "../src/parse.js";

const REPORT = baseConfig.report;
const GENERAL = "1qN39e3veADPYPg3-DvLjprhvoudPL6vU"; // «Загальна інформація»
const LICENSING = "1dS0EY-QoDWdG9XOeFtpe00AmDyCBzRH_"; // group «Ліцензійні умови»
const GOVERNANCE = "10iTMh9MK-wWhVkaCGjfr-zyPW-NlSJxX"; // group «Управління університетом»
const LICENSES = "10geX3bSF8WwSjJw3C_rdh0_wHqLo_ZA3"; // «Ліцензії на провадження…» in «Ліцензійні умови», row 6
const VACANCIES = "17thnwhFq0LEi2X5MCxOaCFQQs-PXgMAS"; // «Інформація про вакантні посади… [Стихійний]», has subfolders
const ANNUAL = "1gG6M33s38-KZifyQQWt5ILC3EUpfsqTW"; // «Щорічний звіт про діяльність закладу освіти»
const HEAD_REPORT = "1f5jd7fOyHLoFbcdTez8yFr1lGh9s2SWi"; // «Щорічний звіт про діяльність керівника…», row 32
const BUDGET = "1zZebMjToE7DejjQwUEMAxJd4012Yjmbp"; // row 41
const HR = "1SfCjiNsXV_vNvt5swK_iXDGJsgiPWqUh";
const FOLDER_COL = 15; // P
const link = (id) => `https://drive.google.com/drive/folders/${id}`;

let source, store, rows;
const all = (snap) => snap.sections.flatMap((s) => s.documents);
const fresh = () => store.refresh();

beforeEach(async () => {
  source = createFixtureSource();
  rows = source._sheets[REPORT.spreadsheetId][REPORT.sheet];
  store = new Store(source, { ...baseConfig, pollIntervalMs: 0 }, { now: () => new Date("2026-12-07T10:00:00Z") });
  await store.refresh();
});

test("groups: an untyped folder with subfolders is a group; its documents belong to the block", async () => {
  const snap = await fresh();
  const general = snap.sections.find((s) => s.id === GENERAL);
  assert.deepEqual(general.groups.map((g) => [g.name, g.documentIds.length]), [["Ліцензійні умови", 5], ["Нормативні документи", 3], ["Управління університетом", 4]]);
  const lic = store.findDocument(snap, LICENSES);
  assert.equal(lic.sectionId, GENERAL);
  assert.deepEqual(lic.group, { id: LICENSING, name: "Ліцензійні умови" });
  assert.deepEqual(lic.groupPath, [{ id: LICENSING, name: "Ліцензійні умови" }]);
  assert.equal(lic.relevance.reportRow, 6);
  assert.equal(lic.relevance.status, "up_to_date");
  assert.ok(general.documents.some((d) => d.id === LICENSES)); // flat list keeps every document
  assert.ok(!all(snap).some((d) => ["Ліцензійні умови", "Управління університетом", "Протидія булінгу"].includes(d.name)));
});

test("a [Тип] folder is a document; its subfolders are content, not documents, and are not even read", async () => {
  const asked = new Set();
  const list = source.listFolders.bind(source);
  source.listFolders = async (ids) => { ids.forEach((id) => asked.add(id)); return list(ids); };
  const snap = await fresh();
  const vac = store.findDocument(snap, VACANCIES);
  assert.equal(vac.updateType.key, "ad_hoc");
  assert.ok(!all(snap).some((d) => d.name === "Умови конкурсу" || d.name.startsWith("Накази про")));
  assert.ok(!asked.has(VACANCIES));
});

test("a group's status reflects every document inside it, and the block counts nested documents", async () => {
  let snap = await fresh();
  const group = () => snap.sections.find((s) => s.id === GENERAL).groups.find((g) => g.id === LICENSING);
  assert.equal(group().status, "needs_renewal");
  for (const id of group().documentIds) await store.setStatus(id, "up_to_date");
  snap = store.snapshot;
  assert.equal(group().status, "up_to_date");
  assert.deepEqual(group().counts, { total: 5, applicable: 5, upToDate: 5, needsRenewal: 0, notApplicable: 0, untracked: 0 });
  assert.equal(snap.sections.find((s) => s.id === GENERAL).status, "needs_renewal"); // other groups still aren't
});

test("groups nest to any depth", async () => {
  source._drive.folders[HR].push({ id: "G1", name: "Група" });
  source._drive.folders.G1 = [{ id: "G2", name: "Підгрупа" }, { id: "D1", name: "Документ А [Регулярний]" }];
  source._drive.folders.G2 = [{ id: "D2", name: "Документ Б [Стихійний]" }];
  const snap = await fresh();
  const hr = snap.sections.find((s) => s.id === HR);
  const g1 = hr.groups.find((g) => g.id === "G1");
  assert.deepEqual(g1.documentIds.sort(), ["D1", "D2"]);
  assert.deepEqual(g1.groups.map((g) => [g.id, g.documentIds]), [["G2", ["D2"]]]);
  assert.deepEqual(store.findDocument(snap, "D2").groupPath.map((g) => g.name), ["Група", "Підгрупа"]);
});

test("untracked: a folder with no [Тип] and no row is shown but not counted; a row makes it tracked", async () => {
  source._drive.folders[HR] = source._drive.folders[HR].filter((f) => f.name.includes("["));
  source._drive.folders[HR].push({ id: "U", name: "Новий документ без типу" });
  let snap = await fresh();
  const hr = () => snap.sections.find((s) => s.id === HR);
  const u = store.findDocument(snap, "U");
  assert.equal(u.tracked, false);
  assert.equal(u.relevance.status, "not_in_report");
  assert.equal(hr().counts.untracked, 1);
  for (const d of hr().documents.filter((d) => d.tracked)) await store.setStatus(d.id, "up_to_date");
  snap = store.snapshot;
  assert.equal(hr().status, "up_to_date"); // the untracked folder doesn't hold the block back
  assert.ok(snap.warnings.some((w) => w.code === "untracked_folder" && w.documentId === "U"));

  await store.setStatus("U", "outdated"); // editing it on the site adds a row
  snap = store.snapshot;
  assert.equal(store.findDocument(snap, "U").tracked, true);
  assert.equal(hr().status, "needs_renewal");
});

test("«Папка»: a renamed folder or a reworded row stays matched to its row", async () => {
  const fin = Object.values(source._drive.folders).find((list) => list.some((f) => f.id === BUDGET));
  fin.find((f) => f.id === BUDGET).name = "Бюджет університету (нова назва) [Регулярний]";
  rows[40][0] = "Бюджет — інше формулювання";
  const doc = store.findDocument(await fresh(), BUDGET);
  assert.equal(doc.relevance.reportRow, 41);
  assert.equal(doc.relevance.matchedBy, "folder");
  assert.equal(doc.relevance.reportName, "Бюджет — інше формулювання");

  await store.setStatus(BUDGET, "missing");
  assert.equal(rows[40][3], "Відсутній");
});

test("«Папка»: a row matched by name gets the link when the site writes to it", async () => {
  rows[40][FOLDER_COL] = "";
  let doc = store.findDocument(await fresh(), BUDGET);
  assert.equal(doc.relevance.matchedBy, "exact");
  await store.setStatus(BUDGET, "up_to_date");
  assert.equal(rows[40][FOLDER_COL], link(BUDGET));
  doc = store.findDocument(store.snapshot, BUDGET);
  assert.equal(doc.relevance.matchedBy, "folder");
});

test("«Папка»: a new row appended from the site carries the link", async () => {
  source._drive.folders[HR].push({ id: "NEWDOC1234567", name: "Новий документ [Стихійний]" });
  await fresh();
  await store.setStatus("NEWDOC1234567", "under_review");
  assert.equal(rows.at(-1)[0], "Новий документ");
  assert.equal(rows.at(-1)[FOLDER_COL], link("NEWDOC1234567"));
});

test("«Папка»: an invalid link is reported and the row falls back to name matching", async () => {
  rows[40][FOLDER_COL] = "див. папку бюджету";
  const snap = await fresh();
  assert.equal(store.findDocument(snap, BUDGET).relevance.matchedBy, "exact");
  assert.ok(snap.warnings.some((w) => w.code === "report_folder_link_invalid" && w.reportRow === 41));
});

test("matching is one row per document: a near-identical name doesn't steal another document's row", async () => {
  const snap = await fresh();
  assert.equal(store.findDocument(snap, HEAD_REPORT).relevance.reportRow, 32);
  assert.equal(store.findDocument(snap, ANNUAL).relevance.reportRow, null);

  // Same without any links: «…закладу освіти» must not fuzzy-match the «…керівника…» row.
  rows.forEach((r) => { if (r.length > FOLDER_COL) r[FOLDER_COL] = ""; });
  rows[0][FOLDER_COL] = "Папка";
  const again = await fresh();
  assert.equal(store.findDocument(again, HEAD_REPORT).relevance.reportRow, 32);
  assert.equal(store.findDocument(again, ANNUAL).relevance.reportRow, null);
});

test("an empty «Статус» cell is not_set, without an unknown_status warning", async () => {
  const snap = await fresh();
  const honors = all(snap).find((d) => d.name === "Політика Програми Honors");
  assert.equal(honors.relevance.status, "not_set");
  assert.ok(!snap.warnings.some((w) => w.code === "unknown_status"));
  rows[honors.relevance.reportRow - 1][3] = "щось незрозуміле";
  assert.ok((await fresh()).warnings.some((w) => w.code === "unknown_status"));
});

test("groups get a status in the API", async () => {
  const snap = await fresh();
  const gov = snap.sections.find((s) => s.id === GENERAL).groups.find((g) => g.id === GOVERNANCE);
  assert.equal(gov.url, link(GOVERNANCE));
  assert.ok(["up_to_date", "needs_renewal"].includes(gov.status));
  assert.equal(gov.counts.total, 4);
});

test("folderIdFromCell and readTable width", () => {
  assert.equal(folderIdFromCell(link("1zZebMjToE7DejjQwUEMAxJd4012Yjmbp") + "?usp=sharing"), "1zZebMjToE7DejjQwUEMAxJd4012Yjmbp");
  assert.equal(folderIdFromCell("https://drive.google.com/open?id=1zZebMjToE7DejjQwUEMAxJd4012Yjmbp"), "1zZebMjToE7DejjQwUEMAxJd4012Yjmbp");
  assert.equal(folderIdFromCell("1zZebMjToE7DejjQwUEMAxJd4012Yjmbp"), "1zZebMjToE7DejjQwUEMAxJd4012Yjmbp");
  assert.equal(folderIdFromCell("Не той файл за посиланням"), null);
  assert.equal(folderIdFromCell(""), null);
  // A column with data but no header counts toward the width, so a new
  // column is never put on top of it.
  assert.equal(readTable([["Назва документу", "Статус"], ["А", "Оновлений", "", "нотатка без заголовка"]], { name: "Назва документу" }).width, 4);
});

test("«Не визначено»: a block or group whose documents are all untyped is undetermined", async () => {
  const SELFGOV = "1s7jEq5uqQUsscExWf6yJwXNQDBDefVun";
  let snap = await fresh();
  const selfgov = () => snap.sections.find((s) => s.id === SELFGOV);
  assert.equal(selfgov().status, "undetermined");
  assert.equal(selfgov().counts.untracked, 3);
  const general = snap.sections.find((s) => s.id === GENERAL);
  assert.equal(general.groups.find((g) => g.name === "Нормативні документи").status, "undetermined");
  assert.equal(general.status, "needs_renewal"); // the block has typed documents too

  // One typed document is enough to give the block a real status.
  source._drive.folders[SELFGOV].push({ id: "TYPED", name: "Звіт ради [Регулярний]" });
  snap = await fresh();
  assert.equal(selfgov().status, "needs_renewal");
  await store.setStatus("TYPED", "up_to_date");
  snap = store.snapshot;
  assert.equal(selfgov().status, "up_to_date");
});

test("/api/meta lists the block statuses with labels", async () => {
  const { BLOCK_STATUSES } = await import("../src/model.js");
  assert.deepEqual(BLOCK_STATUSES.map((s) => s.label), ["Актуальний", "Потребує оновлення", "Не визначено"]);
});
