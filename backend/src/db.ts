import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import {
  ROOT_DIR,
  loadWorkflowPolicy,
  getAllowedNextStatuses,
  getAllActorRoles,
  isValidIsoDateTime,
  type WorkflowPolicy,
} from "./workflow.ts";

export const DEFAULT_DB_PATH = path.join(ROOT_DIR, "data", "workflow.sqlite");

export function openDatabase(dbPath: string = DEFAULT_DB_PATH): DatabaseSync {
  const dir = path.dirname(dbPath);
  if (dbPath !== ":memory:" && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      role_code TEXT PRIMARY KEY,
      field_source TEXT NOT NULL CHECK (field_source IN ('role', 'reviewer_role')),
      canonical_role TEXT NOT NULL,
      can_mutate INTEGER NOT NULL CHECK (can_mutate IN (0, 1)),
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS applications (
      application_id TEXT PRIMARY KEY,
      -- Immutable snapshot of original input fields (never overwritten by transitions)
      raw_role TEXT NOT NULL,
      raw_status TEXT NOT NULL,
      raw_submitted_date TEXT NOT NULL,
      raw_reviewer_role TEXT NOT NULL,
      -- Current working state fields
      role TEXT NOT NULL CHECK (role IN ('owner', 'agent', 'requester')),
      status TEXT NOT NULL CHECK (status IN ('open', 'pending', 'closed')),
      submitted_date TEXT NOT NULL,
      submitted_date_iso TEXT NULL,
      reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('recruiter', 'viewer')),
      data_quality_flags TEXT NOT NULL DEFAULT '[]',
      version INTEGER NOT NULL DEFAULT 1,
      dataset_source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS application_status_history (
      history_id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id TEXT NOT NULL,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      transition_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NULL,
      audit_event TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      FOREIGN KEY (application_id) REFERENCES applications(application_id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
    CREATE INDEX IF NOT EXISTS idx_apps_reviewer_role ON applications(reviewer_role);
    CREATE INDEX IF NOT EXISTS idx_history_app ON application_status_history(application_id, occurred_at DESC);
  `);

  const policy = loadWorkflowPolicy();
  const upsertRole = db.prepare(`
    INSERT INTO roles (role_code, field_source, canonical_role, can_mutate, description)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(role_code) DO UPDATE SET
      field_source = excluded.field_source,
      canonical_role = excluded.canonical_role,
      can_mutate = excluded.can_mutate,
      description = excluded.description
  `);
  for (const [roleCode, meta] of Object.entries(policy.roles)) {
    upsertRole.run(
      roleCode,
      meta.field_source,
      meta.canonical_role,
      meta.can_mutate ? 1 : 0,
      meta.description
    );
  }
}

export interface HydratedApplication {
  application_id: string;
  role: string;
  status: string;
  submitted_date: string;
  submitted_date_iso: string | null;
  reviewer_role: string;
  original: {
    application_id: string;
    role: string;
    status: string;
    submitted_date: string;
    reviewer_role: string;
  };
  canonical_actor_role: string;
  canonical_reviewer_role: string;
  canonical_status: string;
  is_terminal_state: boolean;
  submitted_date_is_iso: boolean;
  reviewer_can_mutate: boolean;
  allowed_next_statuses_for_reviewer: string[];
  allowed_next_by_role: Record<string, string[]>;
  data_quality_flags: string[];
  version: number;
  dataset_source: string;
  has_mutated: boolean;
  created_at: string;
  updated_at: string;
}

export function hydrateApplicationRow(
  row: Record<string, any>,
  policy: WorkflowPolicy = loadWorkflowPolicy()
): HydratedApplication {
  const flags: string[] = JSON.parse(row.data_quality_flags || "[]");
  const roles = getAllActorRoles(policy);
  const allowedNextByRole: Record<string, string[]> = {};
  for (const r of roles) {
    allowedNextByRole[r] = getAllowedNextStatuses(row.status, r, policy);
  }

  return {
    application_id: row.application_id,
    role: row.role,
    status: row.status,
    submitted_date: row.submitted_date,
    submitted_date_iso: row.submitted_date_iso ?? null,
    reviewer_role: row.reviewer_role,
    original: {
      application_id: row.application_id,
      role: row.raw_role,
      status: row.raw_status,
      submitted_date: row.raw_submitted_date,
      reviewer_role: row.raw_reviewer_role,
    },
    canonical_actor_role: policy.roles[row.role]?.canonical_role ?? row.role,
    canonical_reviewer_role: policy.roles[row.reviewer_role]?.canonical_role ?? row.reviewer_role,
    canonical_status: policy.states[row.status]?.canonical_stage ?? row.status,
    is_terminal_state: Boolean(policy.states[row.status]?.is_terminal),
    submitted_date_is_iso: isValidIsoDateTime(row.submitted_date),
    reviewer_can_mutate: Boolean(policy.roles[row.reviewer_role]?.can_mutate),
    allowed_next_statuses_for_reviewer: getAllowedNextStatuses(row.status, row.reviewer_role, policy),
    allowed_next_by_role: allowedNextByRole,
    data_quality_flags: flags,
    version: row.version,
    dataset_source: row.dataset_source,
    has_mutated: row.status !== row.raw_status || row.version > 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
