// All IDs, sheet names and column headers live here so a renamed sheet/column
// is a one-line change. Columns are located by HEADER TEXT, not by letter, so
// inserting or reordering columns in the spreadsheets does not break anything.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;

// Live mode is chosen automatically when any Google credentials are available:
// a key (env vars), keyless gcloud login / impersonation (the ADC file), or
// Google Cloud hosting such as Cloud Run (K_SERVICE is set there).
const adcFile = env.APPDATA
  ? join(env.APPDATA, "gcloud", "application_default_credentials.json")
  : join(homedir(), ".config", "gcloud", "application_default_credentials.json");
const hasGoogleCreds = Boolean(
  env.GOOGLE_APPLICATION_CREDENTIALS || env.GOOGLE_SERVICE_ACCOUNT_JSON || env.K_SERVICE || existsSync(adcFile),
);

// «Звіт по документах» (report + «Відповідальні» tabs) and
// «Періоди оновлення документів КШЕ» (periods + deadlines tabs).
const REPORT_SPREADSHEET_ID = env.REPORT_SPREADSHEET_ID || "15j921px4mPbQ0uVL1_bbc4HyBvSd2qnWwSo3hwcye18";
const PERIODS_SPREADSHEET_ID = env.PERIODS_SPREADSHEET_ID || "1my11xA8bGr8ckBxJ6zRrHt55bAfARtjU1ibsv-8aGgI";

export const config = {
  port: Number(env.PORT || 3000),

  // "google" — live Drive/Sheets API; "fixtures" — local JSON snapshot (no credentials needed).
  dataSource: env.DATA_SOURCE || (hasGoogleCreds ? "google" : "fixtures"),

  // How often the backend re-reads Drive + Sheets to pick up edits made directly in the table.
  pollIntervalMs: Number(env.POLL_INTERVAL_MS || 30_000),

  // If set, PATCH/POST endpoints require `Authorization: Bearer <ADMIN_TOKEN>`.
  // Trimmed: secrets stored from a shell often carry a trailing newline.
  adminToken: (env.ADMIN_TOKEN || "").trim(),

  // Comma-separated list of origins allowed to call the API from a browser.
  corsOrigins: (env.CORS_ORIGINS || "http://127.0.0.1:5180,http://localhost:5180")
    .split(",").map((s) => s.trim()).filter(Boolean),

  // Serve the tracker frontend (internal/index.html, app.js, …).
  serveFrontend: env.SERVE_FRONTEND !== "0",

  // «Документи» — its direct subfolders are the blocks. Inside a block:
  //   "Назва [Тип]"                       → a document; what's inside it is its content;
  //   no [Тип], has subfolders            → a group of documents (at any depth);
  //   no [Тип], no subfolders             → a document that has no type yet.
  documentsFolderId: env.DOCUMENTS_FOLDER_ID || "1awFZGigqGekfTfcXr-9xR_Akbq0k9wCj",

  // How many folder levels below «Документи» are read (blocks are level 1).
  maxFolderDepth: Number(env.MAX_FOLDER_DEPTH || 8),

  // «Звіт по документах» — source of truth for each document's relevance status.
  report: {
    spreadsheetId: REPORT_SPREADSHEET_ID,
    sheet: env.REPORT_SHEET || "Sheet1",
    columns: {
      name: "Назва документу",
      status: "Статус",
      // The responsible person only (dropdown from the «Відповідальні» tab).
      owner: "Відповідальний",
      // Free-text notes on where/how to get the update. Before the
      // «Відповідальний» column existed this was the only owner field, so it
      // is used as the owner when that column is missing.
      ownerNote: "У кого знайти оновлений",
      action: "Рекомендована дія",
      // Link to the document's Drive folder (or just its ID). A row is matched
      // to a folder by this link first and by name only while it is empty, so
      // renaming a folder or a row doesn't break the match. The backend fills
      // it in whenever it writes to a row that was matched by name.
      folder: "Папка",
    },
  },

  // Tab with the list of people who can be responsible (one name per row).
  people: {
    spreadsheetId: REPORT_SPREADSHEET_ID,
    sheet: env.PEOPLE_SHEET || "Відповідальні",
    columns: { name: "Відповідальний" },
  },

  // «Періоди оновлення документів КШЕ»
  periods: {
    spreadsheetId: PERIODS_SPREADSHEET_ID,
    sheet: env.PERIODS_SHEET || "Періоди оновлення",
    columns: {
      name: "Назва документу",
      type: "Тип оновлення",
      period: "Період",
      trigger: "Коли / тригер оновлення",
    },
  },
  deadlines: {
    spreadsheetId: PERIODS_SPREADSHEET_ID,
    sheet: env.DEADLINES_SHEET || "Регулярні — строки",
    columns: {
      name: "Назва документу",
      cycle: "Цикл",
      rule: "Конкретний строк оновлення",
      // Header is "Найближче оновлення (від 09.11.2026)" — matched by prefix.
      next: "Найближче оновлення*",
    },
  },

  // Stable slugs for the blocks (the frontend uses them in URLs), keyed by the
  // block folder ID so renaming a block in Drive keeps its slug. Unknown/new
  // blocks fall back to their folder ID.
  sectionSlugs: {
    "1tl_bX0FQ1G-l9n4ARQ079k2cCeoOWrQ9": "admission", // Вступна кампанія
    "1UNHcdzfJ4f6I66pjfvTnkgoH1pA-Sox5": "finance", // Фінансові питання
    "1zy_94kC2rZUt9oBdIRESCAd3hEgnmAjJ": "education", // Освітній процес
    "1H5Rdpqg0ne1IUDqUeywSoLUlq265QM1o": "operations", // Якість освіти (was «Операційні питання»)
    "1qN39e3veADPYPg3-DvLjprhvoudPL6vU": "policies", // Загальна інформація (was «Загальні політики»)
    "1SfCjiNsXV_vNvt5swK_iXDGJsgiPWqUh": "hr", // Кадрові питання
    "1ki5xIVDrzS8FUBgYRPzPg1KE9TUVOf0x": "upbringing", // Виховні процеси
    "1poHFf2abS5BzReTU5baHTk6kNGsi7ozD": "science", // Наука та аспірантура
    "1s7jEq5uqQUsscExWf6yJwXNQDBDefVun": "selfgov", // Студентське самоврядування
  },
};
