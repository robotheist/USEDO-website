// Live Google Drive + Sheets access as a service account (auth: see drive.js).
// The service account needs Viewer on the folders and Editor on
// «Звіт по документах» (to write statuses back).

import { google } from "googleapis";
import { quoteSheet } from "../parse.js";
import { googleAuth, listByParents } from "./drive.js";

export function createGoogleSource() {
  const scopes = [
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
  ];
  const auth = googleAuth(scopes);
  const drive = google.drive({ version: "v3", auth });
  const sheets = google.sheets({ version: "v4", auth });

  return {
    name: "google",

    // Subfolders of several folders at once: [{ id, name, parentId }].
    async listFolders(parentIds) {
      const out = [];
      await listByParents(drive, parentIds, { filter: "mimeType = 'application/vnd.google-apps.folder'" },
        (f, parentId) => out.push({ id: f.id, name: f.name, parentId }));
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

    // Several cells in one request: [{ a1, value }]. RAW so a value can never
    // be interpreted as a formula.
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
