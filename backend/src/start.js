// Container entry point: SITE=internal (default) runs the status tracker
// (server.js), SITE=public runs the experimental public site (public-server.js).
const site = (process.env.SITE || "internal").trim().toLowerCase();
if (site === "public") await import("./public-server.js");
else if (site === "internal") await import("./server.js");
else throw new Error(`Unknown SITE="${site}" (use "internal" or "public")`);
