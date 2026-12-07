// Joins the Drive folder tree with the three spreadsheet tabs into the API model.
// Pure function of its inputs — no I/O — so it is easy to test.

import {
  buildMatcher, cleanPeriod, folderIdFromCell, folderUrl, normalizeName, parseDueDate, parseFolderName, readTable, statusFromLabel, UPDATE_TYPES,
} from "./parse.js";

// Names from the «Відповідальні» tab, in sheet order, without blanks/duplicates.
export function readPeople(values, cfg) {
  const seen = new Set();
  return readTable(values, cfg.people.columns).rows
    .map((r) => r.get("name").replace(/\s+/g, " ").trim())
    .filter((n) => n && !seen.has(normalizeName(n)) && seen.add(normalizeName(n)));
}

// Owner of a report row: the «Відповідальний» column; if the sheet doesn't
// have it yet, the old free-text column. The note is the free-text column,
// dropped when it only repeats the owner's name.
export function ownerOf(row, idx) {
  const note = row.get("ownerNote").replace(/\s+/g, " ").trim();
  const owner = idx.owner >= 0 ? row.get("owner").replace(/\s+/g, " ").trim() : note;
  const ownerNote = idx.owner >= 0 && note && normalizeName(note) !== normalizeName(owner) ? note : null;
  return { owner: owner || null, ownerNote, note: note || null };
}

const DAY = 86_400_000;

// Pairs documents with rows of «Звіт по документах», one row per document:
//   1. by the «Папка» link;
//   2. rows without a (valid) link, by exact (normalised) name;
//   3. what is left, by fuzzy name — only among rows nobody has claimed, and
//      if two documents fuzzy-match the same row, neither gets it.
// So a row linked to (or named exactly like) one folder is never handed to a
// similarly named other folder.
//   docs: [{ id, name }] — every document folder in Drive now.
// → { get(docId) → { row, how: "folder" | "exact" | "fuzzy" } | null, badLinks }
export function assignReportRows(table, docs) {
  const knownIds = new Set(docs.map((d) => d.id));
  const result = new Map();
  const taken = new Set();
  const claim = (doc, row, how) => { result.set(doc.id, { row, how }); taken.add(row); };

  const byFolder = new Map();
  const badLinks = [];
  for (const row of table.rows) {
    const cell = table.idx.folder >= 0 ? row.get("folder") : "";
    const id = folderIdFromCell(cell);
    if (id && knownIds.has(id) && !byFolder.has(id)) { byFolder.set(id, row); continue; }
    if (cell) badLinks.push({ row, reason: !id ? "not_a_folder_link" : byFolder.has(id) ? "duplicate" : "no_such_document" });
  }
  for (const doc of docs) if (byFolder.has(doc.id)) claim(doc, byFolder.get(doc.id), "folder");

  const free = () => table.rows.filter((r) => !taken.has(r) && ![...byFolder.values()].includes(r));
  const exact = buildMatcher(free(), (r) => r.get("name"), { threshold: 2 }); // threshold > 1 → exact only
  for (const doc of docs) {
    if (result.has(doc.id)) continue;
    const hit = exact(doc.name);
    if (hit && !taken.has(hit.row)) claim(doc, hit.row, "exact");
  }

  const fuzzy = buildMatcher(free(), (r) => r.get("name"));
  const wanted = new Map(); // row → [{ doc, hit }]
  for (const doc of docs) {
    if (result.has(doc.id)) continue;
    const hit = fuzzy(doc.name);
    if (hit) wanted.set(hit.row, [...(wanted.get(hit.row) || []), { doc, hit }]);
  }
  for (const [row, claims] of wanted) if (claims.length === 1) claim(claims[0].doc, row, "fuzzy");

  return { get: (id) => result.get(id) || null, badLinks };
}

// Splits the Drive tree of one block into documents and groups.
//   "Назва [Тип]"                → document (its subfolders are content)
//   no [Тип] + has subfolders    → group
//   no [Тип] + no subfolders     → document without a type
export function classify(nodes, path = [], out = { documents: [], groups: [] }) {
  for (const node of nodes) {
    const parsed = parseFolderName(node.name);
    if (!parsed.typeLabel && node.children?.length) {
      const group = { id: node.id, name: parsed.name, url: folderUrl(node.id), groups: [], documentIds: [] };
      out.groups.push(group);
      const inner = classify(node.children, [...path, { id: node.id, name: parsed.name }], { documents: out.documents, groups: group.groups });
      group.documentIds = inner.documents.filter((d) => d.path.some((p) => p.id === node.id)).map((d) => d.node.id);
    } else {
      out.documents.push({ node, parsed, path });
    }
  }
  return out;
}

// Counts and up_to_date/needs_renewal for any set of documents. Only tracked
// documents that apply count: [Не застосовується] ones are legal notes, and
// untracked ones (no type, no report row) are not known to be documents yet.
// A block or group whose documents are ALL untyped (no [Тип] in the folder
// name and none in «Періоди оновлення») is "undetermined": nothing in it is
// known to be a publication yet, so neither up to date nor needing renewal.
export const BLOCK_STATUSES = [
  { key: "up_to_date", label: "Актуальний" },
  { key: "needs_renewal", label: "Потребує оновлення" },
  { key: "undetermined", label: "Не визначено" },
];

function tally(documents) {
  const applicable = documents.filter((d) => d.tracked && !d.notApplicable);
  const upToDate = applicable.filter((d) => d.relevance.upToDate).length;
  const undetermined = documents.length > 0 && documents.every((d) => !d.updateType);
  return {
    status: undetermined ? "undetermined" : upToDate === applicable.length ? "up_to_date" : "needs_renewal",
    counts: {
      total: documents.length,
      applicable: applicable.length,
      upToDate,
      needsRenewal: applicable.length - upToDate,
      notApplicable: documents.filter((d) => d.notApplicable).length,
      untracked: documents.filter((d) => !d.tracked).length,
    },
  };
}

/**
 * @param raw {
 *   tree: [{ id, name, children: [{ id, name, children }] }], // blocks from readFolderTree
 *   report, periods, deadlines, people: string[][]            // raw sheet values
 * }
 * @param cfg  the app config (for column headers and slugs)
 * @param today  Date used for deadline maths
 */
export function buildModel(raw, cfg, today = new Date()) {
  const warnings = [];
  const report = readTable(raw.report, cfg.report.columns);
  const periods = readTable(raw.periods, cfg.periods.columns);
  const deadlines = readTable(raw.deadlines, cfg.deadlines.columns);

  if (report.idx.name < 0 || report.idx.status < 0) {
    throw new Error(`Report sheet is missing the "${cfg.report.columns.name}" or "${cfg.report.columns.status}" column`);
  }
  if (report.idx.owner < 0) {
    warnings.push({ code: "owner_column_missing", message: `Column "${cfg.report.columns.owner}" not found in «Звіт по документах»; using "${cfg.report.columns.ownerNote}" as the owner (read-only)` });
  }
  if (report.idx.folder < 0) {
    warnings.push({ code: "folder_column_missing", message: `Column "${cfg.report.columns.folder}" not found in «Звіт по документах»; rows are matched to folders by name only` });
  }
  const people = readPeople(raw.people || [], cfg);
  const known = new Set(people.map(normalizeName));

  const blocks = raw.tree.map((sec) => ({ sec, ...classify(sec.children || []) }));
  const matcher = assignReportRows(report, blocks.flatMap((b) => b.documents.map((d) => ({ id: d.node.id, name: d.parsed.name }))));
  for (const { row, reason } of matcher.badLinks) {
    const why = { not_a_folder_link: "is not a Drive folder link", duplicate: "is already used by another row", no_such_document: "does not point to a document folder in «Документи»" }[reason];
    warnings.push({ code: "report_folder_link_invalid", reportRow: row.rowNumber, message: `Row ${row.rowNumber} "${row.get("name")}": the «${cfg.report.columns.folder}» link ${why}; matching by name instead` });
  }

  const matchPeriod = buildMatcher(periods.rows, (r) => r.get("name"));
  const matchDeadline = buildMatcher(deadlines.rows, (r) => r.get("name"));
  // The periods tabs use the report's wording, so look a document up by its
  // report row's name first and by the folder name second.
  const lookup = (match, names) => names.reduce((hit, n) => hit || (n ? match(n) : null), null);
  const usedReportRows = new Set();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());

  const sections = blocks.map(({ sec, documents: found, groups }, order) => {
    const documents = found.map(({ node: folder, parsed, path }) => {
      // --- relevance (from «Звіт по документах») ---
      const rep = matcher.get(folder.id);
      if (rep) usedReportRows.add(rep.row.rowNumber);
      const reportName = rep ? rep.row.get("name").replace(/\s+/g, " ").trim() : null;
      const rawStatus = rep ? rep.row.get("status") : "";
      const status = statusFromLabel(rawStatus);
      if (rep && rawStatus && !status) warnings.push({ code: "unknown_status", documentId: folder.id, message: `Unrecognised status "${rawStatus}" for "${parsed.name}"` });
      const statusKey = !rep ? "not_in_report" : status ? status.key : rawStatus ? "unknown" : "not_set";
      const { owner, ownerNote, note } = rep ? ownerOf(rep.row, report.idx) : { owner: null, ownerNote: null, note: null };
      if (owner && report.idx.owner >= 0 && people.length && !known.has(normalizeName(owner))) {
        warnings.push({ code: "owner_not_in_list", documentId: folder.id, message: `"${parsed.name}": «${owner}» is not in the «${cfg.people.sheet}» tab` });
      }

      // --- periodicity (type from the folder name, period from «Періоди оновлення») ---
      const per = lookup(matchPeriod, [reportName, parsed.name]);
      const period = per ? cleanPeriod(per.row.get("period")) : null;
      const sheetType = per ? parseFolderName(`x [${per.row.get("type")}]`).type : null;
      if (per && parsed.type && sheetType && sheetType.key !== parsed.type.key) {
        warnings.push({ code: "type_mismatch", documentId: folder.id, message: `"${parsed.name}": folder says ${parsed.type.label}, «Періоди оновлення» says ${sheetType.label}` });
      }
      const type = parsed.type || sheetType;

      // A folder with no type and no report row may be a document nobody has
      // set up yet, or just a folder: show it, but don't count it.
      const tracked = Boolean(parsed.type || rep);
      if (!tracked) {
        warnings.push({ code: "untracked_folder", documentId: folder.id, message: `"${parsed.name}" has no [Тип] and no row in «Звіт по документах»; it is shown but not counted in the block status` });
      } else {
        if (!parsed.type) warnings.push({ code: "folder_without_type", documentId: folder.id, message: `Folder "${folder.name}" has no recognised [Тип] suffix${type ? ` (using ${type.label} from «Періоди оновлення»)` : ""}` });
        if (!rep) warnings.push({ code: "not_in_report", documentId: folder.id, message: `"${parsed.name}" has no row in «Звіт по документах»` });
      }
      const periodic = type === UPDATE_TYPES.regular || type === UPDATE_TYPES.mixed;
      if (periodic && !period) warnings.push({ code: "periodic_without_period", documentId: folder.id, message: `"${parsed.name}" is ${type.label} but has no period in «Періоди оновлення»` });

      // --- next deadline (from «Регулярні — строки») ---
      const dl = periodic ? lookup(matchDeadline, [reportName, parsed.name]) : null;
      let nextUpdate = null;
      if (dl) {
        const label = dl.row.get("next").replace(/\s+/g, " ").trim() || null;
        const due = parseDueDate(label);
        const daysLeft = due ? Math.round((Date.parse(due + "T00:00:00Z") - todayUtc) / DAY) : null;
        nextUpdate = { label, due, daysLeft, overdue: daysLeft !== null && daysLeft < 0, cycle: dl.row.get("cycle").replace(/\s+/g, " ").trim() || null };
      }

      return {
        id: folder.id,
        sectionId: sec.id,
        name: parsed.name,
        folderName: folder.name,
        url: folderUrl(folder.id),
        // The innermost group the document is in, and the whole chain from the block down.
        group: path.length ? path[path.length - 1] : null,
        groupPath: path,
        tracked,
        updateType: type ? { key: type.key, label: type.label, code: type.code } : null,
        periodicity: {
          periodic,
          period,
          label: periodic ? `periodic: ${period || "?"}` : "non-periodic",
          trigger: per ? per.row.get("trigger").replace(/\s+/g, " ").trim() || null : null,
        },
        relevance: {
          upToDate: statusKey === "up_to_date",
          status: statusKey,
          statusLabel: rawStatus || null,
          owner,
          ownerNote, // note to display: null when it only repeats the owner's name
          note, // the «У кого знайти оновлений» cell as it is (what editing starts from)
          action: rep ? rep.row.get("action") || null : null,
          reportRow: rep ? rep.row.rowNumber : null,
          reportName, // the row's own wording (may differ from the folder name)
          matchedBy: rep ? rep.how : null, // "folder" (the «Папка» link) | "exact" | "fuzzy" (by name)
        },
        notApplicable: type === UPDATE_TYPES.not_applicable,
        nextUpdate,
      };
    });

    const byId = new Map(documents.map((d) => [d.id, d]));
    const withStatus = (gs) => gs.map((g) => ({ ...g, ...tally(g.documentIds.map((id) => byId.get(id))), groups: withStatus(g.groups) }));
    const { status, counts } = tally(documents);
    return {
      id: sec.id,
      slug: cfg.sectionSlugs[sec.id] || sec.id,
      name: sec.name,
      order,
      url: folderUrl(sec.id),
      status,
      empty: documents.length === 0,
      counts,
      // Nested groups (folders of documents); each lists all document IDs inside it.
      groups: withStatus(groups),
      // Every document of the block, groups included, in folder order.
      documents,
    };
  });

  for (const row of report.rows) {
    if (!usedReportRows.has(row.rowNumber)) {
      warnings.push({ code: "report_row_without_folder", reportRow: row.rowNumber, message: `Row ${row.rowNumber} "${row.get("name")}" in «Звіт по документах» has no matching folder in Drive` });
    }
  }

  return { sections, people, warnings };
}
