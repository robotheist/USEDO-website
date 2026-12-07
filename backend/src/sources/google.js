// Live Google Drive + Sheets access as a service account, via Application
// Default Credentials: gcloud impersonation locally, the attached identity on
// Cloud Run, or (optionally) a key file. See backend/README.md → "Live data".
// The service account needs Viewer on the folders and Editor on
// «Звіт по документах» (to write statuses back).

import { google } from "googleapis";
import { quoteSheet } from "../parse.js";

const IDS_PER_QUERY = 40; // keeps the `q` string well under Drive's length limit

export function createGoogleSource() {
  const scopes = [
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
  ];
  const auth = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
    ? new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes })
    : new google.auth.GoogleAuth({ scopes });
  const drive = google.drive({ version: "v3", auth });
  const sheets = google.sheets({ version: "v4", auth });

  return {
    name: "google",

    // Subfolders of several folders at once: [{ id, name, parentId }].
    async listFolders(parentIds) {
      const out = [];
      for (let i = 0; i < parentIds.length; i += IDS_PER_QUERY) {
        const chunk = parentIds.slice(i, i + IDS_PER_QUERY);
        const wanted = new Set(chunk);
        const parents = chunk.map((id) => `'${id.replace(/['\\]/g, "\\$&")}' in parents`).join(" or ");
        let pageToken;
        do {
          const { data } = await drive.files.list({
            q: `(${parents}) and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "nextPageToken, files(id, name, parents)",
            pageSize: 1000,
            pageToken,
            supportsAllDrives: true,
            includeItemsFromAllDrives: true,
            corpora: "allDrives",
          });
          for (const f of data.files || []) {
            const parentId = (f.parents || []).find((p) => wanted.has(p));
            if (parentId) out.push({ id: f.id, name: f.name, parentId });
          }
          pageToken = data.nextPageToken;
        } while (pageToken);
      }
      return out;
    },

    async getValues(spreadsheetId, sheet) {
      const { data } = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: quoteSheet(sheet),
        valueRenderOption: "FORMATTED_VALUE",
      });
      return data.values || [];
    },

    // RAW so a value can never be interpreted as a formula.
    async updateValue(spreadsheetId, sheet, a1, value) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${quoteSheet(sheet)}!${a1}`,
        valueInputOption: "RAW",
        requestBody: { values: [[value]] },
      });
    },

    // Several cells in one request: [{ a1, value }].
    async updateValues(spreadsheetId, sheet, cells) {
      if (!cells.length) return;
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: {
          valueInputOption: "RAW",
          data: cells.map(({ a1, value }) => ({ range: `${quoteSheet(sheet)}!${a1}`, values: [[value]] })),
        },
      });
    },

    async appendRow(spreadsheetId, sheet, row) {
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: quoteSheet(sheet),
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [row] },
      });
    },
  };
}
