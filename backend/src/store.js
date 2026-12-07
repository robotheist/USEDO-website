// Holds the current snapshot, refreshes it from the data source on a timer
// (so edits made directly in the spreadsheet show up on the site), and writes
// status and owner changes made on the site back into «Звіт по документах».

import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { assignReportRows, buildModel } from "./model.js";
import { columnLetter, folderUrl, normalizeName, readTable, resolveStatus, statusFromLabel } from "./parse.js";
import { readFolderTree } from "./tree.js";

export const NOTE_MAX = 500;

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

export class Store extends EventEmitter {
  constructor(source, cfg, { now = () => new Date() } = {}) {
    super();
    this.source = source;
    this.cfg = cfg;
    this.now = now;
    this.snapshot = null;
    this.version = 0;
    this.hash = "";
    this.lastError = null;
    this._inflight = null;
    this._writeChain = Promise.resolve();
    this._timer = null;
  }

  async _fetchRaw() {
    const { cfg, source } = this;
    const [tree, report, periods, deadlines, people] = await Promise.all([
      readFolderTree(source, cfg.documentsFolderId, cfg.maxFolderDepth),
      source.getValues(cfg.report.spreadsheetId, cfg.report.sheet),
      source.getValues(cfg.periods.spreadsheetId, cfg.periods.sheet),
      source.getValues(cfg.deadlines.spreadsheetId, cfg.deadlines.sheet),
      // Optional tab: without it the site just has no names to choose from.
      source.getValues(cfg.people.spreadsheetId, cfg.people.sheet).catch(() => []),
    ]);
    return { tree, report, periods, deadlines, people };
  }

  // Re-reads everything. Concurrent callers share one in-flight refresh.
  refresh() {
    if (!this._inflight) {
      this._inflight = (async () => {
        try {
          const raw = await this._fetchRaw();
          const model = buildModel(raw, this.cfg, this.now());
          const hash = createHash("sha1").update(JSON.stringify(model)).digest("hex");
          this.lastError = null;
          this._refreshedAt = this.now().getTime();
          if (hash !== this.hash) {
            this.hash = hash;
            this.version++;
            this.snapshot = { version: this.version, updatedAt: this.now().toISOString(), source: this.source.name, ...model };
            this.emit("change", { version: this.version });
          }
          return this.snapshot;
        } catch (err) {
          this.lastError = { message: err.message, at: this.now().toISOString() };
          throw err;
        } finally {
          this._inflight = null;
        }
      })();
    }
    return this._inflight;
  }

  // Returns the snapshot, re-reading first if it is older than the poll
  // interval. The timer alone isn't enough on hosts that pause idle instances
  // (Cloud Run): after a quiet spell the first request would get stale data.
  // If that re-read fails, the last good snapshot is served.
  async get() {
    if (!this.snapshot) return this.refresh();
    const maxAge = this.cfg.pollIntervalMs;
    if (maxAge && this.now().getTime() - (this._refreshedAt || 0) > maxAge) {
      try { return await this.refresh(); } catch { return this.snapshot; }
    }
    return this.snapshot;
  }

  start() {
    if (this._timer || !this.cfg.pollIntervalMs) return;
    this._timer = setInterval(() => {
      this.refresh().catch((err) => console.error(`[store] refresh failed: ${err.message}`));
    }, this.cfg.pollIntervalMs);
    this._timer.unref?.();
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }

  findDocument(snapshot, id) {
    for (const s of snapshot.sections) for (const d of s.documents) if (d.id === id) return d;
    return null;
  }

  findSection(snapshot, idOrSlug) {
    return snapshot.sections.find((s) => s.id === idOrSlug || s.slug === idOrSlug) || null;
  }

  // Writes a new status for a document into «Звіт по документах».
  // `expected` (optional status key) guards against overwriting a change someone
  // else made in the table since the client loaded the page → 409.
  setStatus(documentId, statusInput, { expected } = {}) {
    return this._writeCell(documentId, "status", () => {
      const status = resolveStatus(statusInput);
      if (!status) throw new HttpError(400, `Unknown status "${statusInput}"`);
      return status.label;
    }, {
      current: (row) => (row ? statusFromLabel(row.get("status"))?.key ?? (row.get("status") ? "unknown" : "not_set") : "not_in_report"),
      conflict: (current) => Boolean(expected) && expected !== current,
      what: "status",
    });
  }

  // Writes the responsible person into the «Відповідальний» column. Only
  // names from the «Відповідальні» tab are accepted ("" clears it), so the
  // column stays clean; the spelling from that tab is what gets written.
  // `expected` (optional, the owner the client last saw; "" = none) → 409 on mismatch.
  setOwner(documentId, ownerInput, { expected } = {}) {
    return this._writeCell(documentId, "owner", (snap) => {
      if (typeof ownerInput !== "string") throw new HttpError(400, "owner must be a string");
      const owner = ownerInput.replace(/\s+/g, " ").trim();
      if (!owner) return "";
      const match = snap.people.find((p) => normalizeName(p) === normalizeName(owner));
      if (!match) throw new HttpError(400, `"${owner}" is not in the «${this.cfg.people.sheet}» tab; add the person there first`);
      return match;
    }, {
      current: (row) => (row ? row.get("owner").replace(/\s+/g, " ").trim() : ""),
      conflict: (current) => expected !== undefined && expected !== null && normalizeName(expected) !== normalizeName(current),
      what: "responsible person",
    });
  }

  // Writes the free-text note («У кого знайти оновлений»). Line breaks and
  // repeated spaces are collapsed; "" clears it; at most NOTE_MAX characters.
  // `expected` (optional, the note text the client started editing from) → 409 on mismatch.
  setNote(documentId, noteInput, { expected } = {}) {
    const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    return this._writeCell(documentId, "ownerNote", () => {
      if (typeof noteInput !== "string") throw new HttpError(400, "note must be a string");
      const note = clean(noteInput);
      if (note.length > NOTE_MAX) throw new HttpError(400, `The note is longer than ${NOTE_MAX} characters`);
      return note;
    }, {
      current: (row) => (row ? clean(row.get("ownerNote")) : ""),
      conflict: (current) => expected !== undefined && expected !== null && clean(expected) !== current,
      what: "note",
    });
  }

  // Shared write path: validate → find the row (by «Папка» link, else by name)
  // in a FRESH read of the sheet
  // (rows may have been inserted, deleted or re-sorted since the last refresh)
  // → conflict check → write one cell, or append a row for a document the
  // table doesn't have yet → re-read so the response reflects the table.
  _writeCell(documentId, key, makeValue, { current, conflict, what }) {
    const run = async () => {
      const snap = await this.get();
      const doc = this.findDocument(snap, documentId);
      if (!doc) throw new HttpError(404, "Document not found");
      const value = makeValue(snap);

      const { report } = this.cfg;
      const values = await this.source.getValues(report.spreadsheetId, report.sheet);
      const table = readTable(values, report.columns);
      if (table.idx[key] < 0) throw new HttpError(500, `Column "${report.columns[key]}" not found in the report sheet`);
      // Pair rows exactly as the snapshot does, but against the sheet as it is now.
      const hit = assignReportRows(table, snap.sections.flatMap((s) => s.documents)).get(doc.id);

      const now = current(hit && hit.row);
      if (conflict(now)) {
        throw new HttpError(409, `The ${what} was changed in the table in the meantime`, { current: now });
      }

      const link = table.idx.folder >= 0 ? folderUrl(doc.id) : null;
      if (hit) {
        const cells = [{ a1: `${columnLetter(table.idx[key])}${hit.row.rowNumber}`, value }];
        // A row found by name gets the folder link, so later renames can't break the match.
        if (link && hit.how !== "folder") cells.push({ a1: `${columnLetter(table.idx.folder)}${hit.row.rowNumber}`, value: link });
        await this.source.updateValues(report.spreadsheetId, report.sheet, cells);
      } else {
        const row = new Array(Math.max(table.width, table.idx.name + 1, table.idx[key] + 1, table.idx.folder + 1)).fill("");
        row[table.idx.name] = doc.name;
        row[table.idx[key]] = value;
        if (link) row[table.idx.folder] = link;
        await this.source.appendRow(report.spreadsheetId, report.sheet, row);
      }

      // A poll that started before the write would return pre-write data, so
      // wait it out and start a new read.
      if (this._inflight) await this._inflight.catch(() => {});
      const fresh = await this.refresh();
      return this.findDocument(fresh, documentId);
    };
    // Serialize writes so two quick edits can't race on row lookup.
    const p = this._writeChain.then(run, run);
    this._writeChain = p.catch(() => {});
    return p;
  }
}
