// Express pieces shared by the tracker (app.js) and the public site (public/app.js).

import { fileURLToPath } from "node:url";

// CORS for /api: echoes allowed origins (or "*" in the list allows any) and
// answers preflight requests.
export const cors = (origins, { methods, headers }) => (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (origins.includes("*") || origins.includes(origin))) {
    res.set({ "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Allow-Methods": methods });
    if (headers) res.set("Access-Control-Allow-Headers", headers);
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
};

// Serves exactly `files` from the folder at `rootUrl` (and index.html at /) —
// never anything else (backend/, keys, .git, …). no-cache: the other site may
// have run on the same port before, and the browser must not keep its
// app.js / styles.css.
export function serveFiles(app, rootUrl, files) {
  const root = fileURLToPath(rootUrl);
  const send = (f) => (req, res) => res.set("Cache-Control", "no-cache").sendFile(f, { root });
  app.get("/", send("index.html"));
  for (const f of files) app.get(`/${f}`, send(f));
}
