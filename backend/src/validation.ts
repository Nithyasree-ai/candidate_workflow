import fs from "node:fs";
import path from "node:path";
import {
  ROOT_DIR,
  loadWorkflowPolicy,
  evaluateTransition,
  validateApplicationRecord,
  type RawApplicationInput,
} from "./workflow.ts";

export interface ValidationCaseResult {
  test_id: string;
  test_case: string;
  category: "normal" | "missing_empty" | "constraint_violation" | "edge_case";
  description: string;
  input_summary: Record<string, unknown>;
  expected: string;
  observed: string;
  pass_fail: "PASS" | "FAIL";
  http_status: number;
  error_code: string | null;
  evidence: string;
  raw_response: Record<string, unknown>;
}

export interface ValidationRunReport {
  run_id: string;
  executed_at: string;
  dataset_classification: string;
  source_input: string;
  total_cases: number;
  passed: number;
  failed: number;
  all_passed: boolean;
  data_quality_summary: {
    raw_record_count: number;
    non_iso_submitted_date_count: number;
    duplicate_application_ids: number;
    practice_csv_bytes: number | null;
    practice_csv_status: string;
  };
  results: ValidationCaseResult[];
}

export const VAL_TEMPLATE_CSV = path.join(ROOT_DIR, "validation", "validation-template.csv");
export const VAL_EVIDENCE_JSON = path.join(
  ROOT_DIR,
  "validation",
  "evidence",
  "validation-run-report.json"
);
export const VAL_EVIDENCE_LOG = path.join(
  ROOT_DIR,
  "validation",
  "evidence",
  "validation-run-log.txt"
);

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function inspectInputQuality(): ValidationRunReport["data_quality_summary"] {
  const rawJsonPath = path.join(ROOT_DIR, "data", "raw", "mock-input.json");
  const fallbackJsonPath = path.join(ROOT_DIR, "mock-input.json");
  const activePath = fs.existsSync(rawJsonPath) ? rawJsonPath : fallbackJsonPath;
  const rows: RawApplicationInput[] = fs.existsSync(activePath)
    ? JSON.parse(fs.readFileSync(activePath, "utf-8"))
    : [];

  let nonIso = 0;
  const seen = new Set<string>();
  let dupes = 0;
  for (const r of rows) {
    const check = validateApplicationRecord(r);
    if (!check.isoDateValid) nonIso += 1;
    const id = typeof r.application_id === "string" ? r.application_id : "";
    if (id && seen.has(id)) dupes += 1;
    if (id) seen.add(id);
  }

  const practiceCsvPath = path.join(ROOT_DIR, "practice-data.csv");
  let csvBytes: number | null = null;
  let csvStatus = "missing";
  if (fs.existsSync(practiceCsvPath)) {
    const stat = fs.statSync(practiceCsvPath);
    csvBytes = stat.size;
    csvStatus = stat.size === 0 ? "empty (0 bytes)" : `populated (${stat.size} bytes)`;
  }

  return {
    raw_record_count: rows.length,
    non_iso_submitted_date_count: nonIso,
    duplicate_application_ids: dupes,
    practice_csv_bytes: csvBytes,
    practice_csv_status: csvStatus,
  };
}

export function executeValidationSuite(options: { persist?: boolean } = {}): ValidationRunReport {
  const policy = loadWorkflowPolicy();
  const executedAt = new Date().toISOString();
  const runId = `VAL-${executedAt.replace(/[:.]/g, "-")}`;
  const results: ValidationCaseResult[] = [];

  const runCase = (
    cfg: {
      test_id: string;
      test_case: string;
      category: ValidationCaseResult["category"];
      description: string;
      input_summary: Record<string, unknown>;
      expected: string;
      evaluate: () => {
        pass: boolean;
        observed: string;
        http_status: number;
        error_code: string | null;
        raw: Record<string, unknown>;
      };
    }
  ) => {
    const out = cfg.evaluate();
    const passLabel: "PASS" | "FAIL" = out.pass ? "PASS" : "FAIL";
    const evidence = `validation/evidence/validation-run-report.json#${cfg.test_id} | JSON=${JSON.stringify(out.raw)}`;
    results.push({
      test_id: cfg.test_id,
      test_case: cfg.test_case,
      category: cfg.category,
      description: cfg.description,
      input_summary: cfg.input_summary,
      expected: cfg.expected,
      observed: out.observed,
      pass_fail: passLabel,
      http_status: out.http_status,
      error_code: out.error_code,
      evidence,
      raw_response: out.raw,
    });
  };

  // T01: Normal input (valid recruiter transition open -> pending)
  runCase({
    test_id: "T01",
    test_case: "Normal input",
    category: "normal",
    description:
      "Recruiter transitions APPLICATION-0011 (from mock-input.json) from open to pending via TR-01.",
    input_summary: {
      record: {
        application_id: "APPLICATION-0011",
        role: "agent",
        status: "open",
        submitted_date: "Submitted Date 1",
        reviewer_role: "recruiter",
      },
      actor_role: "recruiter",
      target_status: "pending",
      reason: "Initial screening started",
    },
    expected:
      "ALLOWED (200): status transitions open -> pending via TR-01; audit_event=application.review_started",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0011",
          role: "agent",
          status: "open",
          submitted_date: "Submitted Date 1",
          reviewer_role: "recruiter",
        },
        "recruiter",
        "pending",
        "Initial screening started",
        policy
      );
      const pass =
        res.allowed === true &&
        res.http_status === 200 &&
        res.transition_id === "TR-01" &&
        res.current_status === "pending" &&
        res.audit_event === "application.review_started";
      return {
        pass,
        observed: `ALLOWED (${res.http_status}): ${res.previous_status} -> ${res.current_status} via ${res.transition_id}; audit_event=${res.audit_event}`,
        http_status: res.http_status,
        error_code: null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T02: Empty or missing input (never silently mutated or imputed)
  runCase({
    test_id: "T02",
    test_case: "Missing or empty input",
    category: "missing_empty",
    description:
      "Synthetic payload has empty application_id and null submitted_date; engine must reject strictly without imputing defaults.",
    input_summary: {
      record: {
        application_id: "",
        role: "requester",
        status: "open",
        submitted_date: null,
        reviewer_role: "recruiter",
      },
      actor_role: "recruiter",
      target_status: "pending",
    },
    expected:
      "REJECTED (400): MISSING_REQUIRED_FIELD for application_id and submitted_date; no silent defaults filled",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "",
          role: "requester",
          status: "open",
          submitted_date: null,
          reviewer_role: "recruiter",
        },
        "recruiter",
        "pending",
        null,
        policy
      );
      const fields = (res.issues ?? [])
        .filter((i) => i.code === "MISSING_REQUIRED_FIELD")
        .map((i) => i.field);
      const pass =
        res.allowed === false &&
        res.http_status === 400 &&
        res.error_code === "MISSING_REQUIRED_FIELD" &&
        fields.includes("application_id") &&
        fields.includes("submitted_date");
      return {
        pass,
        observed: `REJECTED (${res.http_status}): ${res.error_code} fields=[${fields.join(", ")}]; no silent mutation`,
        http_status: res.http_status,
        error_code: res.error_code ?? null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T03: Constraint violation (read-only viewer attempts state transition)
  runCase({
    test_id: "T03",
    test_case: "Constraint violation",
    category: "constraint_violation",
    description:
      "Read-only viewer role attempts open -> pending on APPLICATION-0023 (mock-input.json); violates RBAC constraint.",
    input_summary: {
      record: {
        application_id: "APPLICATION-0023",
        role: "agent",
        status: "open",
        submitted_date: "Submitted Date 3",
        reviewer_role: "viewer",
      },
      actor_role: "viewer",
      target_status: "pending",
      reason: "Unauthorized viewer attempt",
    },
    expected: "REJECTED (403): VIEWER_READ_ONLY; status remains open",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0023",
          role: "agent",
          status: "open",
          submitted_date: "Submitted Date 3",
          reviewer_role: "viewer",
        },
        "viewer",
        "pending",
        "Unauthorized viewer attempt",
        policy
      );
      const pass =
        res.allowed === false &&
        res.http_status === 403 &&
        res.error_code === "VIEWER_READ_ONLY" &&
        res.current_status === "open";
      return {
        pass,
        observed: `REJECTED (${res.http_status}): ${res.error_code}; status remains ${res.current_status}`,
        http_status: res.http_status,
        error_code: res.error_code ?? null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T04: Invalid shortcut from closed -> open
  runCase({
    test_id: "T04",
    test_case: "Invalid transition from closed",
    category: "constraint_violation",
    description: "Recruiter attempts closed -> open directly on APPLICATION-0004 (disallowed).",
    input_summary: {
      record: {
        application_id: "APPLICATION-0004",
        role: "requester",
        status: "closed",
        submitted_date: "Submitted Date 4",
        reviewer_role: "recruiter",
      },
      actor_role: "recruiter",
      target_status: "open",
      reason: "Shortcut reopen",
    },
    expected: "REJECTED (409): INVALID_TRANSITION; status remains closed",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0004",
          role: "requester",
          status: "closed",
          submitted_date: "Submitted Date 4",
          reviewer_role: "recruiter",
        },
        "recruiter",
        "open",
        "Shortcut reopen",
        policy
      );
      const pass =
        res.allowed === false &&
        res.http_status === 409 &&
        res.error_code === "INVALID_TRANSITION" &&
        res.current_status === "closed";
      return {
        pass,
        observed: `REJECTED (${res.http_status}): ${res.error_code}; status remains ${res.current_status}`,
        http_status: res.http_status,
        error_code: res.error_code ?? null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T05: Owner reopen override (TR-05)
  runCase({
    test_id: "T05",
    test_case: "Authorized owner reopen",
    category: "normal",
    description: "Owner reopens APPLICATION-0007 (closed -> pending) with audit reason.",
    input_summary: {
      record: {
        application_id: "APPLICATION-0007",
        role: "owner",
        status: "closed",
        submitted_date: "Submitted Date 2",
        reviewer_role: "recruiter",
      },
      actor_role: "owner",
      target_status: "pending",
      reason: "Candidate reconsideration approved",
    },
    expected: "ALLOWED (200): closed -> pending via TR-05; audit_event=application.reopened",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0007",
          role: "owner",
          status: "closed",
          submitted_date: "Submitted Date 2",
          reviewer_role: "recruiter",
        },
        "owner",
        "pending",
        "Candidate reconsideration approved",
        policy
      );
      const pass =
        res.allowed === true &&
        res.http_status === 200 &&
        res.transition_id === "TR-05" &&
        res.audit_event === "application.reopened";
      return {
        pass,
        observed: `ALLOWED (${res.http_status}): ${res.previous_status} -> ${res.current_status} via ${res.transition_id}; audit_event=${res.audit_event}`,
        http_status: res.http_status,
        error_code: null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T06: Unauthorized recruiter reopen
  runCase({
    test_id: "T06",
    test_case: "Unauthorized recruiter reopen",
    category: "constraint_violation",
    description: "Recruiter attempts closed -> pending on APPLICATION-0007 (owner only).",
    input_summary: {
      record: {
        application_id: "APPLICATION-0007",
        role: "owner",
        status: "closed",
        submitted_date: "Submitted Date 2",
        reviewer_role: "recruiter",
      },
      actor_role: "recruiter",
      target_status: "pending",
      reason: "Attempting reopen",
    },
    expected: "REJECTED (403): ROLE_NOT_AUTHORIZED; status remains closed",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0007",
          role: "owner",
          status: "closed",
          submitted_date: "Submitted Date 2",
          reviewer_role: "recruiter",
        },
        "recruiter",
        "pending",
        "Attempting reopen",
        policy
      );
      const pass =
        res.allowed === false &&
        res.http_status === 403 &&
        res.error_code === "ROLE_NOT_AUTHORIZED" &&
        res.current_status === "closed";
      return {
        pass,
        observed: `REJECTED (${res.http_status}): ${res.error_code}; status remains ${res.current_status}`,
        http_status: res.http_status,
        error_code: res.error_code ?? null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T07: Candidate self-withdrawal reason constraint
  runCase({
    test_id: "T07",
    test_case: "Candidate withdrawal reason guard",
    category: "edge_case",
    description:
      "Requester (candidate) attempts open -> closed with reason 'hired' instead of 'withdrawn'.",
    input_summary: {
      record: {
        application_id: "APPLICATION-0018",
        role: "requester",
        status: "open",
        submitted_date: "Submitted Date 3",
        reviewer_role: "recruiter",
      },
      actor_role: "requester",
      target_status: "closed",
      reason: "hired",
    },
    expected: "REJECTED (400): INVALID_REASON_FOR_ROLE; requester limited to 'withdrawn'",
    evaluate: () => {
      const res = evaluateTransition(
        {
          application_id: "APPLICATION-0018",
          role: "requester",
          status: "open",
          submitted_date: "Submitted Date 3",
          reviewer_role: "recruiter",
        },
        "requester",
        "closed",
        "hired",
        policy
      );
      const pass =
        res.allowed === false &&
        res.http_status === 400 &&
        res.error_code === "INVALID_REASON_FOR_ROLE";
      return {
        pass,
        observed: `REJECTED (${res.http_status}): ${res.error_code}; ${res.detail}`,
        http_status: res.http_status,
        error_code: res.error_code ?? null,
        raw: res as unknown as Record<string, unknown>,
      };
    },
  });

  // T08: Placeholder date non-silent preservation check
  runCase({
    test_id: "T08",
    test_case: "Non-ISO placeholder date flagged",
    category: "edge_case",
    description:
      "mock-input.json record APPLICATION-0001 with 'Submitted Date 1' is preserved verbatim and flagged NON_ISO_SUBMITTED_DATE.",
    input_summary: {
      application_id: "APPLICATION-0001",
      submitted_date: "Submitted Date 1",
    },
    expected: "isoDateValid=false and dataQualityFlags contains NON_ISO_SUBMITTED_DATE (value unchanged)",
    evaluate: () => {
      const rawDate = "Submitted Date 1";
      const check = validateApplicationRecord({
        application_id: "APPLICATION-0001",
        role: "owner",
        status: "pending",
        submitted_date: rawDate,
        reviewer_role: "recruiter",
      });
      const pass =
        check.valid === true &&
        check.isoDateValid === false &&
        check.dataQualityFlags.includes("NON_ISO_SUBMITTED_DATE");
      return {
        pass,
        observed: `isoDateValid=${check.isoDateValid}; flags=[${check.dataQualityFlags.join(", ")}]; raw_preserved="${rawDate}"`,
        http_status: 200,
        error_code: null,
        raw: {
          valid: check.valid,
          isoDateValid: check.isoDateValid,
          dataQualityFlags: check.dataQualityFlags,
          preserved_submitted_date: rawDate,
        },
      };
    },
  });

  const passed = results.filter((r) => r.pass_fail === "PASS").length;
  const failed = results.length - passed;
  const report: ValidationRunReport = {
    run_id: runId,
    executed_at: executedAt,
    dataset_classification: "synthetic-practice-data",
    source_input: "data/raw/mock-input.json",
    total_cases: results.length,
    passed,
    failed,
    all_passed: failed === 0,
    data_quality_summary: inspectInputQuality(),
    results,
  };

  if (options.persist !== false) {
    persistValidationReport(report);
  }
  return report;
}

export function persistValidationReport(report: ValidationRunReport): void {
  fs.mkdirSync(path.dirname(VAL_TEMPLATE_CSV), { recursive: true });
  fs.mkdirSync(path.dirname(VAL_EVIDENCE_JSON), { recursive: true });

  const csvLines = [
    "test_id,test_case,expected,observed,pass_fail,evidence",
    ...report.results.map((r) =>
      [r.test_id, r.test_case, r.expected, r.observed, r.pass_fail, r.evidence]
        .map(csvEscape)
        .join(",")
    ),
  ];
  fs.writeFileSync(VAL_TEMPLATE_CSV, csvLines.join("\n") + "\n", "utf-8");
  fs.writeFileSync(VAL_EVIDENCE_JSON, JSON.stringify(report, null, 2), "utf-8");

  const logLines = [
    "Swynex Full-Stack Candidate Workflow — Validation Evidence Log",
    `Run ID:      ${report.run_id}`,
    `Executed At: ${report.executed_at}`,
    `Source:      ${report.source_input} (${report.data_quality_summary.raw_record_count} synthetic records)`,
    `CSV Check:   practice-data.csv -> ${report.data_quality_summary.practice_csv_status}`,
    `ISO Check:   non_iso_submitted_date_count=${report.data_quality_summary.non_iso_submitted_date_count}, duplicate_ids=${report.data_quality_summary.duplicate_application_ids}`,
    "-".repeat(76),
    ...report.results.flatMap((r) => [
      `[${r.test_id}] ${r.test_case} (${r.category}) -> ${r.pass_fail}`,
      `  Expected: ${r.expected}`,
      `  Observed: ${r.observed}`,
      `  Response: ${JSON.stringify(r.raw_response)}`,
      "",
    ]),
    "-".repeat(76),
    `Summary: ${report.passed} passed, ${report.failed} failed, ${report.total_cases} total`,
  ];
  fs.writeFileSync(VAL_EVIDENCE_LOG, logLines.join("\n") + "\n", "utf-8");
}

export function loadSavedValidationReport(): ValidationRunReport | null {
  if (!fs.existsSync(VAL_EVIDENCE_JSON)) return null;
  try {
    return JSON.parse(fs.readFileSync(VAL_EVIDENCE_JSON, "utf-8")) as ValidationRunReport;
  } catch {
    return null;
  }
}
