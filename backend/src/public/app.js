// Public, read-only API + the public frontend. Exposes only the Drive folder
// tree (names and links) — none of the internal statuses, owners or editing.

import express from "express";
import { cors, serveFiles } from "../http.js";
import { countFiles, readTree } from "./tree.js";
import { Refreshing } from "../cache.js";

const FRONTEND_ROOT = new URL("../../../", import.meta.url);
const FRONTEND_FILES = ["index.html", "app.js", "data.js", "styles.css", "kse-logo.svg"];

// Caches the tree and re-reads Drive when it is older than refreshMs. Readers
// share one in-flight refresh; if Drive fails, the last good tree is served.
// now() returns milliseconds.
export class PublicTree extends Refreshing {
  constructor(source, { rootId, refreshMs = 60_000, now = () => Date.now() }) {
    super({ maxAgeMs: refreshMs, now: () => new Date(now()) });
    Object.assign(this, { source, rootId, refreshMs });
  }

  get tree() { return this.value; }

  async _read() {
    const sections = await readTree(this.source, this.rootId);
    return { updatedAt: this.now().toISOString(), source: this.source.name, sections };
  }
}

export function createPublicApp(tree, { corsOrigins = [], serveFrontend = true } = {}) {
  const app = express();
  app.disable("x-powered-by");

  app.use("/api", cors(corsOrigins, { methods: "GET, OPTIONS" }));
  app.use("/api", (req, res, next) => (req.method === "GET" ? next() : res.status(405).json({ error: "Read-only API" })));

  app.get("/api/health", (req, res) => {
    res.json({
      ok: !tree.lastError,
      site: "public",
      source: tree.source.name,
      updatedAt: tree.tree?.updatedAt ?? null,
      counts: tree.tree ? countFiles(tree.tree.sections) : null,
      lastError: tree.lastError,
      refreshMs: tree.refreshMs,
    });
  });

  app.get("/api/public/tree", async (req, res, next) => {
    try {
      res.set("Cache-Control", "public, max-age=30");
      res.json(await tree.get());
    } catch (err) { next(err); }
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

  if (serveFrontend) serveFiles(app, FRONTEND_ROOT, FRONTEND_FILES);

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(`[public] ${err.message}`);
    res.status(502).json({ error: "Could not read Google Drive" });
  });

  return app;
}
