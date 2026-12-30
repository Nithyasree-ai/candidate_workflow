import fs from "node:fs";
import path from "node:path";
import { openDatabase, hydrateApplicationRow } from "./db.ts";
import {
  ROOT_DIR,
  loadWorkflowPolicy,
  validateApplicationRecord,
  type RawApplicationInput,
} from "./workflow.ts";
import { executeValidationSuite } from "./validation.ts";

const ROOT_MOCK_INPUT = path.join(ROOT_DIR, "mock-input.json");
const RAW_DIR = path.join(ROOT_DIR, "data", "raw");
const RAW_MOCK_INPUT = path.join(RAW_DIR, "mock-input.json");
const WORKING_DIR = path.join(ROOT_DIR, "data", "working");
const WORKING_JSON = path.join(WORKING_DIR, "applications-working.json");
const WORKING_CSV = path.join(WORKING_DIR, "applications-working.csv");

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function seedWorkspace(options: { resetDb?: boolean; dbPath?: string } = {}) {
  const policy = loadWorkflowPolicy();

  // 1. Ensure immutable raw snapshot exists without overwriting root source
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(WORKING_DIR, { recursive: true });
  if (!fs.existsSync(RAW_MOCK_INPUT)) {
    fs.copyFileSync(ROOT_MOCK_INPUT, RAW_MOCK_INPUT);
  }

  const rawRecords = JSON.parse(fs.readFileSync(RAW_MOCK_INPUT, "utf-8")) as RawApplicationInput[];
  const db = openDatabase(options.dbPath);

  if (options.resetDb) {
    db.exec("DELETE FROM application_status_history; DELETE FROM applications;");
  }

  const now = new Date().toISOString();
  const upsertApp = db.prepare(`
    INSERT INTO applications (
      application_id,
      raw_role, raw_status, raw_submitted_date, raw_reviewer_role,
      role, status, submitted_date, submitted_date_iso, reviewer_role,
      data_quality_flags, version, dataset_source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(application_id) DO NOTHING
  `);

  const insertSeedAudit = db.prepare(`
    INSERT INTO application_status_history (
      application_id, previous_status, new_status, actor_role,
      transition_id, action, reason, audit_event, occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const countHistory = db.prepare(
    "SELECT COUNT(*) as cnt FROM application_status_history WHERE application_id = ?"
  );

  let inserted = 0;
  let flaggedNonIso = 0;

  for (const raw of rawRecords) {
    const check = validateApplicationRecord(raw, {}, policy);
    if (!check.valid) {
      console.warn("Skipping invalid raw record:", raw.application_id, check.issues);
      continue;
    }
    if (!check.isoDateValid) flaggedNonIso += 1;

    const appId = raw.application_id as string;
    const role = raw.role as string;
    const status = raw.status as string;
    const submittedDate = raw.submitted_date as string; // verbatim, never overwritten
    const reviewerRole = raw.reviewer_role as string;
    const isoVal = check.isoDateValid ? new Date(submittedDate).toISOString() : null;

    const res = upsertApp.run(
      appId,
      role,
      status,
      submittedDate,
      reviewerRole,
      role,
      status,
      submittedDate,
      isoVal,
      reviewerRole,
      JSON.stringify(check.dataQualityFlags),
      "data/raw/mock-input.json (synthetic)",
      now,
      now
    );

    if (res.changes > 0) inserted += 1;

    const hist = countHistory.get(appId) as { cnt: number };
    if (hist.cnt === 0) {
      insertSeedAudit.run(
        appId,
        status,
        status,
        role,
        "SEED",
        "initial_ingest",
        "Loaded verbatim from immutable data/raw/mock-input.json",
        "application.ingested",
        now
      );
    }
  }

  // 2. Export working copy snapshot under data/working/
  const allRows = db
    .prepare("SELECT * FROM applications ORDER BY application_id ASC")
    .all() as Record<string, any>[];
  const hydrated = allRows.map((row) => hydrateApplicationRow(row, policy));

  fs.writeFileSync(WORKING_JSON, JSON.stringify(hydrated, null, 2), "utf-8");

  const headers = [
    "application_id",
    "role",
    "status",
    "submitted_date",
    "reviewer_role",
    "canonical_actor_role",
    "canonical_status",
    "is_terminal_state",
    "submitted_date_is_iso",
    "reviewer_can_mutate",
    "allowed_next_statuses_for_reviewer",
    "data_quality_flags",
    "version",
    "has_mutated",
    "dataset_source",
  ];
  const csvLines = [
    headers.join(","),
    ...hydrated.map((item) =>
      [
        item.application_id,
        item.role,
        item.status,
        item.submitted_date,
        item.reviewer_role,
        item.canonical_actor_role,
        item.canonical_status,
        item.is_terminal_state,
        item.submitted_date_is_iso,
        item.reviewer_can_mutate,
        item.allowed_next_statuses_for_reviewer.join(";"),
        item.data_quality_flags.join(";"),
        item.version,
        item.has_mutated,
        item.dataset_source,
      ]
        .map(csvCell)
        .join(",")
    ),
  ];
  fs.writeFileSync(WORKING_CSV, csvLines.join("\n") + "\n", "utf-8");

  db.close();
  return { total: hydrated.length, inserted, flaggedNonIso };
}

// Run when invoked directly via CLI
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const reset = process.argv.includes("--reset");
  const summary = seedWorkspace({ resetDb: reset });
  const report = executeValidationSuite({ persist: true });
  console.log(
    `Seeded SQLite DB (${summary.total} total, ${summary.inserted} newly inserted, ${summary.flaggedNonIso} non-ISO dates flagged verbatim)`
  );
  console.log("Working copies exported to data/working/applications-working.{json,csv}");
  console.log(`Validation suite: ${report.passed}/${report.total_cases} passed`);
}
