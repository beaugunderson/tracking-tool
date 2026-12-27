# Tracking Tool

Electron desktop app for oncology social workers at Swedish Cancer Institute (SCI) to track patient encounters, interventions, and generate reports.

## Tech Stack

- **Runtime**: Electron 33 + React 18 + TypeScript 5
- **UI**: Semantic UI React + Formik (forms) + Mosaic vgplot over in-renderer DuckDB-WASM (interactive report)
- **Data**: @seald-io/nedb (file-based JSON database) on shared network drive, per-user directories
- **Build**: electron-vite 5 + Vite 7 + electron-builder
- **Package manager**: pnpm
- **Linting**: ESLint (airbnb config) + Prettier (single quotes, 99 print width)
- **Tests**: Vitest 4

## Architecture

Context isolation is enabled. The renderer has no direct access to Node.js or Electron APIs. All filesystem, database, and system access goes through IPC:

```
Renderer (React)  <-->  preload (contextBridge)  <-->  main process (ipcMain handlers)
  window.trackingTool.*      ipcRenderer.invoke()       fs, NeDB, dialog, clipboard, etc.
```

- `src/preload/index.ts` - Exposes `window.trackingTool` via `contextBridge`
- `src/main/ipc-handlers.ts` - All `ipcMain.handle()` registrations (DB, config, filesystem, dialog, clipboard, shell, logging)
- `src/main/reporting-service.ts` - Reporting I/O pipeline (file copying, NeDB access, migrations) in main process
  - Encounter worker threads (`encounter-pool.ts`, `encounter-shard.ts`, one per core but one, up to 8) parse, hold, transform and Arrow-encode the `encounters.json` files; main re-reads a file only when its modification time or size changes; fixes are applied to copies, never the held objects
  - Workers are built with electron-vite's `?nodeWorker` import; Vitest aliases it to `encounter-worker-in-process.ts`. Worker errors carry only the error's name, since messages can quote patient data
  - Report order is the sorted file order, rebuilt from each worker's share (`inFileOrder`); MRN inference runs in main between the workers' `mrnPairs` and `rows`/`transform` passes
  - The parsed files also persist across restarts in `<userData>/report-cache/`, encrypted with `safeStorage` (`encounter-cache-store.ts`), since they hold every user's patient data; without encryption nothing is written. Entries are written after the report has its answer (`settleCacheWrites` in tests)
  - An encounter with several MRN fixes gets the one with the newest `createdAt`; NeDB rewrites `fixes.json` sorted by `_id` on every open, so file order means nothing
- `src/renderer/src/electron-api.d.ts` - TypeScript declarations for `window.trackingTool`

Build output: `electron-vite build` → `out/main/`, `out/preload/`, `out/renderer/`

## Commands

```
pnpm dev            # dev mode (electron-vite dev)
pnpm typecheck      # renderer+shared (tsconfig.web.json) + main/preload/shared (tsconfig.node.json)
pnpm build          # typecheck + electron-vite build (production)
pnpm test           # vitest tests
pnpm eslint         # lint + fix
pnpm dist-mac       # build + package macOS
pnpm dist-win       # package Windows (CI)
```

- `TRACKING_TOOL_NO_QUIT_PROMPT=1` skips the "Are you sure you want to quit?" dialog; set it when driving the app with Playwright's `_electron`, or closing it hangs.

## Project Structure

- `src/renderer/src/App.tsx` - Main app component, page routing (enum-based, no router), encounter list
- `src/renderer/src/main.tsx` - Entry point (renders App into #root)
- `src/renderer/src/forms/` - Encounter forms: Patient, Community, Staff, Other (all use Formik + withFormik HOC)
- `src/renderer/src/reporting/` - Reports: InteractiveReport (Mosaic charts), CrisisReport, DataAuditReport, GridReport, LinkMrnReport, SupervisoryReport, AnnualGoalReport
  - The main process turns every encounter into a row (`src/shared/encounter-row.ts`, NULL where a value doesn't apply) and sends them as Arrow bytes (`src/shared/encounter-arrow.ts`), one stream per worker; `duckdb.ts` creates a table from each, behind one base view, once per data version
  - While main builds the rows, `duckdb.ts` warms DuckDB-WASM with made-up rows through the report's own SQL (`warm-up.ts`): its first large insert runs about twice as slowly otherwise
  - `encounter-table.ts` selects the `encounters` table from the base table in SQL for the report's controls and type, and defines one view per chart column; the `psychosocial` columns are per patient, computed from all of a patient's base rows before the controls narrow them; `category-order.ts` sizes bars in SQL; `mosaic-charts.ts` builds the charts; `ReportStats.tsx` computes the totals
  - Never publish a selection update while a chart's marks are still initializing (built but not yet drawn): the selection's update queue then waits forever and every chart freezes. `MosaicPlot` hands filters to a rebuilt chart only after its first draw
  - Mosaic doesn't redraw charts listed in the active clause's `clients`, so a rebuilt chart takes over its old filter by publishing its own clause and then clearing the old one with no clients (`takeOverFilter`)
  - Charts over list columns (tests, interventions) use `listRowChart`: vgplot's `unnest` source option groups by the list instead of its values (uwdata/mosaic#1432; once fixed, `rowChart` with `unnest` can replace it)
- `src/renderer/src/reporting/data.ts` - Pure data transformation, MRN inference, score categorization, plus `transform()` wrapper that calls IPC
- `src/renderer/src/patient-interventions.tsx` - Intervention definitions (groups, field names, descriptions)
- `src/renderer/src/data.ts` - Type exports (Fix, etc.) — NeDB access is now in main process
- `src/renderer/src/store.ts` - Cached root path, file path helpers, async directory management via IPC
- `src/renderer/src/components/FindBar.tsx` - Find-in-page UI using built-in `webContents.findInPage()` via IPC
- `src/renderer/src/options.ts` - Clinic/location/diagnosis options, monthly report grid config
- `src/renderer/src/doctors.ts` - Provider list with active/inactive status
- `src/shared/usernames.ts` - Username-to-name mapping (one person can have two usernames, so reports match people by name), intern tracking with date-based transitions
- `src/renderer/src/shared-fields.tsx` - Reusable form field components
- `src/renderer/src/constants.ts` - Date formats, tracking start date
- `src/main/index.ts` - Electron main process (contextIsolation: true, nodeIntegration: false)
- `src/preload/index.ts` - Context bridge exposing `window.trackingTool`
- `src/main/ipc-handlers.ts` - IPC handler registrations
- `src/main/encounter-search.ts` - Builds the NeDB query for the Encounters page and patient form searches
- `src/main/reporting-service.ts` - Reporting pipeline and data migrations (main process)
- `electron.vite.config.ts` - electron-vite config (main, preload, renderer)
- `vitest.config.ts` - Vitest config
- `src/renderer/index.html` - Root HTML

## Domain Concepts

- **Encounter types**: Patient (most complex), Community, Staff, Other
- **Interventions**: ~50 social work interventions across groups (Crisis, Financial, Psychological, Care Coordination, etc.), stored as boolean fields on encounters
- **Scored assessments**: PHQ (depression), GAD (anxiety), MoCA (cognitive) - tracked with scores and severity labels
- **MRN linkage**: Providence MRN (600 + 8 digits) and Swedish MRN (100 + 7 digits), with inference logic to map between them
- **Locations**: Ballard, Cherry Hill, Edmonds, Issaquah, First Hill, True Cancer Center - each with a subset of clinics
- **Access control**: Hardcoded username lists in `App.tsx` (`canSeeReporting`, `canSeeAuditReport`); everyone sees the Annual Goal report, limited to their own row unless `canSeeReporting`
  - Demo mode: Ctrl-D, only when the OS user is Caryn, shows the app as someone without `canSeeReporting` sees it; components must use `this.canSeeReporting()`, which accounts for it

## Constraints

- **No server components or network access** - the app is fully offline, all data lives on the filesystem
- **No file locking** - data is on a shared network drive where locking is unreliable; do not introduce solutions that depend on correct locking behavior
- **No concurrent access** - each user writes only to their own `<username>/encounters.json`; reporting reads all users' files by copying to temp directories first (in `src/main/reporting-service.ts`)
- There is currently no lockfile or single-instance guard (no `requestSingleInstanceLock`); isolation is achieved by per-user data directories
  - `sessions/` (`src/main/session-files.ts`) records who has the app open and which version, for the Data Audit report; it is information only, so nothing may wait on it or treat it as a lock
- **Context isolation** - renderer cannot access Node.js APIs; all system access goes through `window.trackingTool.*` IPC bridge

## Data Storage

NeDB stores data as JSON files on a shared network drive:

```
<root>/
  tracking-tool-root.txt   # sentinel file to validate directory
  <username>/
    encounters.json
    backups/<timestamp>.json
  fixes/
    fixes.json
  sessions/
    <username>@<computer>.json  # version, opened, last seen (every 5 minutes), closed
```

Root path configured via electron-store on first run. Default paths point to `S:\` or `G:\` network drives.

## CI/CD

- GitHub Actions: `.github/workflows/build.yml` - Windows build + Azure code signing on `v*` tags
- Releases via `release-it` with GitHub releases and artifact upload
