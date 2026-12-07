// Google Drive helpers shared by the tracker (sources/google.js) and the
// public site (public/sources.js). Auth is Application Default Credentials
// (gcloud impersonation locally, the attached identity on Cloud Run) or a key
// in GOOGLE_SERVICE_ACCOUNT_JSON. See backend/README.md → "Live data".

import { google } from "googleapis";

const IDS_PER_QUERY = 40; // keeps the `q` string well under Drive's length limit

export function googleAuth(scopes) {
  return process.env.GOOGLE_SERVICE_ACCOUNT_JSON
    ? new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes })
    : new google.auth.GoogleAuth({ scopes });
}

// Drive query string literal: ' and \ are escaped with a backslash.
const quote = (s) => `'${String(s).replace(/['\\]/g, "\\$&")}'`;

// Lists the children of several folders at once, 40 parents per query, all
// pages. `filter` is extra query text ("mimeType = …"); `fields` the file
// fields to fetch (parents is always added). Calls onFile(file, parentId) for
// each child, parentId being the one of `parentIds` it was found under.
export async function listByParents(drive, parentIds, { filter = "", fields = "id, name" }, onFile) {
  for (let i = 0; i < parentIds.length; i += IDS_PER_QUERY) {
    const chunk = parentIds.slice(i, i + IDS_PER_QUERY);
    const wanted = new Set(chunk);
    const q = `(${chunk.map((id) => `${quote(id)} in parents`).join(" or ")}) and trashed = false${filter ? ` and ${filter}` : ""}`;
    let pageToken;
    do {
      const { data } = await drive.files.list({
        q,
        fields: `nextPageToken, files(${fields}, parents)`,
        pageSize: 1000,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        corpora: "allDrives",
      });
      for (const f of data.files || []) {
        const parentId = (f.parents || []).find((p) => wanted.has(p));
        if (parentId) onFile(f, parentId);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
}
