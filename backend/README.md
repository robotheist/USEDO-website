# Backend — KSE public-information tracker

Node.js API that reads the Drive folder tree and the two spreadsheets, computes statuses, and writes status changes back to the table. It also serves the tracker UI from `internal/`.

> The repo also contains an experimental **public** site (`src/public-server.js` + the frontend in the repo root, see the root README). `npm start` runs that one; the tracker described here is `npm run start:internal`.

| Source | What it gives |
|---|---|
| Drive `Документи/` | blocks = its subfolders; inside a block, documents and groups (see below) |
| «Звіт по документах», column **Статус** | relevance status of each document (read **and written**) |
| … column **Відповідальний** | responsible person (read **and written**); the column **У кого знайти оновлений** is a free-text note (read **and written**) |
| … column **Папка** | link to the document's Drive folder — how rows are matched to folders (see below) |
| … tab **Відповідальні** | the list of people offered in the «Відповідальний» dropdown (one name per row; add people here) |
| «Періоди оновлення документів КШЕ» → «Періоди оновлення» | period (`Щороку`, …) |
| … → «Регулярні — строки» | next update window → parsed into a due date |

**Folders inside a block** (any depth):

| Folder | Is |
|---|---|
| `Назва [Тип]` (`[Регулярний]`, `[Змішаний]`, `[Стихійний]`, `[Не застосовується]`) | a **document**. Everything inside it (files, subfolders like «Накази…») is its content |
| no `[Тип]`, has subfolders | a **group** (e.g. «Протидія булінгу», «Ліцензійні умови»); groups can contain groups |
| no `[Тип]`, no subfolders | a document without a type. With a row in «Звіт по документах» it is tracked normally (the type may come from «Періоди оновлення»); without one it is shown as `tracked: false` and **not counted** in block/group status until it gets a type or a row (editing it on the site adds the row) |

**Rows ↔ folders.** Each document gets one row of «Звіт по документах»: by the **«Папка»** link first; rows without a link by exact (normalised) name; what is left by fuzzy name, only among unclaimed rows and only if unambiguous. Whenever the site writes to a row that was matched by name, it also fills in «Папка», so renaming a folder or a row later doesn't break anything. `npm run link-folders` shows rows that still lack a link and folders without a row (with a hint for the likely row); `-- --write` fills the links it can match (only into empty cells). The «Періоди оновлення» tabs are looked up by the report row's wording, then by the folder name.

Columns are found **by header text**, so reordering or inserting columns in the sheets doesn't break anything.

## Run

```bash
cd backend
npm install
npm run start:internal   # http://127.0.0.1:3000 — the tracker: API + UI from internal/
npm test
npm run link-folders     # report on the «Папка» links (read-only); add -- --write to fill them
npm run snapshot-fixtures  # refresh fixtures/ from live data (then fix tests that depend on them)
npm run snapshot-fixtures -- --public  # the same for the public site's fixtures/public-drive.json
```

With no Google credentials it runs on `fixtures/` (a snapshot of the real data from 07.12.2026; writes stay in memory).

The tracker UI has no offline copy: it always loads `/api/snapshot`, and if the backend can't be reached it shows an error with a «Спробувати ще раз» link.

## Live data (no key files)

The backend uses Google's Application Default Credentials, so it needs **no service-account key file**. (KSE's organisation policy blocks key creation anyway.)

**One-time setup**

1. Google Cloud Console → create a project → enable **Google Drive API** and **Google Sheets API**.
2. *IAM & Admin → Service Accounts* → create a service account. Skip the optional role steps and **don't create a key**.
3. In Drive, share with the service account's e-mail like with a person:
   - the shared drive (or the «Документи» folder and the periods spreadsheet) — **Viewer**;
   - «Звіт по документах» — **Editor** (needed to write statuses back).

   If sharing outside the organisation's domain is restricted, a Drive admin has to allow it for this address.

**Local run — impersonation.** Your own Google login acts as the service account, no key involved.

1. On the service account → *Permissions* → grant **your own account** the role **Service Account Token Creator**.
2. Install the [gcloud CLI](https://cloud.google.com/sdk/docs/install) and run once:
   ```bash
   gcloud auth application-default login --impersonate-service-account=<service-account-email>
   ```
3. `npm run start:internal` — the log should say `loaded 9 blocks, … from "google"`.

**Server — Google Cloud Run.** See [Deploy to Cloud Run](#deploy-to-cloud-run) below.

**Check:** `GET /api/health` → `"source": "google"` and `"lastError": null`. A `403`/permission error almost always means step 3 (sharing) is missing.

Live mode is chosen automatically when credentials are found (gcloud login above, Cloud Run, or a key via env vars); force it with `DATA_SOURCE=google`.

## Deploy to Cloud Run

One container (see `Dockerfile` in the repo root) serves both the API and the tracker UI. The same image can run the public site instead; `SITE` picks which (`internal` is the default, and the deploy command below sets it explicitly). The whole site sits behind Google sign-in (Identity-Aware Proxy) for KSE accounts; `ADMIN_TOKEN` additionally guards editing and lives in Secret Manager. No key files anywhere.

Prerequisites: the one-time setup from [Live data](#live-data-no-key-files), a **billing account linked** to the project (a service this size normally stays within the free tier), and the gcloud CLI. Commands are PowerShell, run from the **repo root**:

```powershell
$PROJECT = "<project-id>"
$SA      = "<service-account-email>"
$REGION  = "europe-central2"   # Warsaw

gcloud auth login
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com iap.googleapis.com cloudresourcemanager.googleapis.com
$NUM = gcloud projects describe $PROJECT --format="value(projectNumber)"
# the build runs as the project's default compute account and needs this role
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$NUM-compute@developer.gserviceaccount.com" --role=roles/run.builder --condition=None
```

**1. Admin token → Secret Manager** (generated, never typed or committed)

```powershell
gcloud secrets create kse-docs-admin-token --replication-policy=automatic
# (don't pipe into gcloud from PowerShell — it mangles the value; go via a temp file)
$f = New-TemporaryFile
node -e "require('fs').writeFileSync(process.argv[1], require('crypto').randomBytes(24).toString('base64url'))" $f
gcloud secrets versions add kse-docs-admin-token --data-file=$f
Remove-Item $f
gcloud secrets add-iam-policy-binding kse-docs-admin-token --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
```

Show it to hand to editors: `gcloud secrets versions access latest --secret=kse-docs-admin-token`. To rotate, add a new version and redeploy (step 2).

**2. Deploy** (re-run this to ship updates)

```powershell
gcloud run deploy kse-docs --source . --region $REGION --service-account $SA --no-allow-unauthenticated --iap --set-env-vars SITE=internal --set-secrets "ADMIN_TOKEN=kse-docs-admin-token:latest" --max-instances 1 --timeout 3600 --quiet
```

- `--max-instances 1`: the snapshot and live-update stream live in memory, so one instance keeps every viewer consistent. It still scales to zero when unused.
- `--timeout 3600`: live-update connections are recycled hourly instead of every 5 minutes (the browser reconnects automatically either way).

**3. Let KSE accounts in**

```powershell
gcloud run services add-iam-policy-binding kse-docs --region $REGION --member="serviceAccount:service-$NUM@gcp-sa-iap.iam.gserviceaccount.com" --role=roles/run.invoker
gcloud iap web add-iam-policy-binding --resource-type=cloud-run --service=kse-docs --region=$REGION --member="domain:kse.org.ua" --role=roles/iap.httpsResourceAccessor
```

To allow only specific people instead of the whole domain, use `--member="user:name@kse.org.ua"` (repeat per person).

**4. Open** the `https://kse-docs-….run.app` URL printed by step 2 and sign in with a KSE account. `/api/health` should show `"source": "google"`.

**Troubleshooting**

| Symptom | Fix |
|---|---|
| Build fails with `storage.objects.get` denied | The `run.builder` grant in the prerequisites is missing or still propagating — wait a minute and repeat step 2 |
| The deploy warns "IAP … outside of an Organization" | Harmless if the project is under KSE's organisation; access is still enforced (anonymous requests are redirected to Google sign-in) |
| "You don't have access" after signing in | Step 3 not done, or signed in with a non-KSE account |
| Site shows data but `/api/health` has a `lastError` | The service account lost access to the folders/table (see Live data, step 3) |
| Logs | `gcloud run services logs read kse-docs --region $REGION` |

## Settings

| Env var | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `DATA_SOURCE` | `google` if credentials are found, else `fixtures` | |
| `GOOGLE_APPLICATION_CREDENTIALS` / `GOOGLE_SERVICE_ACCOUNT_JSON` | — | only if you do use a key file / inline key JSON |
| `POLL_INTERVAL_MS` | `30000` | how fast table edits reach the site |
| `ADMIN_TOKEN` | — | if set, writes need `Authorization: Bearer …` |
| `CORS_ORIGINS` | `http://127.0.0.1:5180,http://localhost:5180` | for a separate frontend dev server |
| `SERVE_FRONTEND` | on | `0` to serve only `/api` |
| `MAX_FOLDER_DEPTH` | `8` | folder levels read below «Документи» |
| `SITE` | `internal` | container only: `internal` (tracker) or `public` (experimental public site) |

IDs, sheet names and header texts are in `src/config.js`.

## API

| | |
|---|---|
| `GET /api/snapshot` | all blocks with documents (main call) |
| `GET /api/sections` · `/api/sections/:idOrSlug` | blocks (with their groups) / one block with documents |
| `GET /api/documents/:id` | one document (`id` = Drive folder ID) |
| `PATCH /api/documents/:id/status` | body `{"status": "up_to_date", "expected": "outdated"}` → writes the label into «Статус». `expected` is optional; on mismatch → `409` with `current` |
| `GET /api/events` | Server-Sent Events: `change` `{version}` whenever anything changes |
| `PATCH /api/documents/:id/owner` | body `{"owner": "Берзеніна", "expected": "Юдін"}` → writes the name into «Відповідальний». Only names from the «Відповідальні» tab are accepted (`""` clears); `expected` (the owner the page showed, `""` = none) is optional, mismatch → `409` with `current` |
| `PATCH /api/documents/:id/note` | body `{"note": "free text", "expected": "<previous text>"}` → writes «У кого знайти оновлений». Line breaks/extra spaces are collapsed, `""` clears, max 500 characters; `expected` should be `relevance.note` (the raw text), mismatch → `409` with `current` |
| `GET /api/people` | the names from the «Відповідальні» tab (also in `snapshot.people`) |
| `GET /api/meta` · `/api/health` · `POST /api/refresh` | vocabularies · status · force re-read |

Block (and group): `status` = `undetermined` («Не визначено») if **every** document in it is untyped (no `[Тип]` in the folder name and none in «Періоди оновлення»); otherwise `up_to_date` if every tracked document in it, groups included, except `[Не застосовується]`, is up to date, else `needs_renewal`. `/api/meta` → `blockStatuses` has the labels. `counts`: `total`, `applicable`, `upToDate`, `needsRenewal`, `notApplicable`, `untracked`. `documents` is the flat list of every document in the block; `groups` is the tree:
```jsonc
{ "id": "1dS0E…", "name": "Ліцензійні умови", "url": "…", "status": "needs_renewal", "counts": { … },
  "documentIds": ["10geX…", …],   // every document inside, sub-groups included
  "groups": [] }                  // sub-groups, same shape
```

Document:
```jsonc
{
  "id": "1zZeb…", "name": "Бюджет закладу освіти", "url": "https://drive.google.com/drive/folders/1zZeb…",
  "group": null, "groupPath": [],   // e.g. { "id": "1dS0E…", "name": "Ліцензійні умови" } and the chain of groups from the block down
  "tracked": true,                  // false: no [Тип] and no report row — shown, not counted
  "updateType": { "key": "regular", "label": "Регулярний", "code": "R" },
  "periodicity": { "periodic": true, "period": "Щороку", "label": "periodic: Щороку" },   // or "non-periodic"
  "relevance": { "upToDate": false, "status": "outdated", "statusLabel": "Застарілий", "owner": "Берзеніна", "ownerNote": null, "note": "Берзеніна", "reportRow": 41, "reportName": "Бюджет закладу освіти", "matchedBy": "folder" },
  "nextUpdate": { "label": "Січень 2027", "due": "2027-01-31", "daysLeft": 76, "overdue": false, "cycle": "Щороку" }
}
```
`relevance.ownerNote` is the «У кого знайти оновлений» text when it says more than the owner's name (e.g. "Висновок + інформація від Яковенко"), otherwise `null`; `relevance.note` is that cell exactly as in the table (what the site's note editor starts from). If the sheet has no «Відповідальний» column, that text is used as `owner` (read-only) and a warning is reported.

`relevance.status`: `up_to_date` · `outdated` · `broken_link` · `missing` · `under_review` · `not_in_report` (no row in the table) · `unknown` (unrecognised text) · `not_set` (empty cell).
`periodic` is true for `[Регулярний]` and `[Змішаний]`.

`relevance.reportName` is the row's own wording (may differ from the folder name); `matchedBy` is `folder` (the «Папка» link), `exact` or `fuzzy` (by name), or `null`.

`snapshot.warnings` lists data problems: `untracked_folder`, `folder_without_type`, `not_in_report`, `report_row_without_folder`, `report_folder_link_invalid` (a «Папка» cell that isn't a link to a document folder), `type_mismatch` (folder name vs «Періоди оновлення»), `periodic_without_period`, `unknown_status`, `owner_not_in_list`.
