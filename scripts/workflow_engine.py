#!/usr/bin/env python3
"""
Candidate & Recruiter Workflow Engine (zero external dependencies, Python 3.9+).

Reads:
  - practice-data.csv (original synthetic input; never modified)
  - workflow/transition-matrix.json (state machine + RBAC policy)
  - data/synthetic-test-cases.json (clearly labeled synthetic test suite)

Writes:
  - data/working-output.csv (original fields preserved verbatim + derived metadata)
  - data/working-output.json (structured copy of working output)
  - validation/validation-results.csv (same schema as validation-template.csv)
  - validation/test-run-log.txt (human-readable execution evidence)
"""

from __future__ import annotations

import csv
import datetime as dt
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
PRACTICE_CSV = ROOT / "practice-data.csv"
MATRIX_JSON = ROOT / "workflow" / "transition-matrix.json"
TESTS_JSON = ROOT / "data" / "synthetic-test-cases.json"

OUT_CSV = ROOT / "data" / "working-output.csv"
OUT_JSON = ROOT / "data" / "working-output.json"
VAL_CSV = ROOT / "validation" / "validation-results.csv"
VAL_LOG = ROOT / "validation" / "test-run-log.txt"

APP_ID_RE = re.compile(r"^APPLICATION-[0-9]{4,}$")
REQUIRED_FIELDS = ("application_id", "role", "status", "submitted_date", "reviewer_role")


def is_valid_iso_datetime(value: str) -> bool:
    """Return True if value parses as ISO 8601 date or date-time."""
    if not value or not isinstance(value, str):
        return False
    candidate = value.strip()
    if candidate.endswith("Z"):
        candidate = candidate[:-1] + "+00:00"
    try:
        dt.datetime.fromisoformat(candidate)
        return True
    except ValueError:
        pass
    try:
        dt.date.fromisoformat(candidate)
        return True
    except ValueError:
        return False


def load_policy() -> dict[str, Any]:
    with MATRIX_JSON.open("r", encoding="utf-8") as f:
        return json.load(f)


def validate_record_fields(record: dict[str, Any], policy: dict[str, Any]) -> list[dict[str, str]]:
    """Validate raw record fields without silently mutating values."""
    issues: list[dict[str, str]] = []
    valid_statuses = set(policy["states"].keys())
    valid_actor_roles = {
        k for k, v in policy["roles"].items() if v.get("field_source") == "role"
    }
    valid_reviewer_roles = {
        k for k, v in policy["roles"].items() if v.get("field_source") == "reviewer_role"
    }

    for field in REQUIRED_FIELDS:
        raw_val = record.get(field)
        if raw_val is None or str(raw_val).strip() == "":
            issues.append(
                {
                    "code": "MISSING_REQUIRED_FIELD",
                    "field": field,
                    "detail": f"Field '{field}' is missing or empty.",
                }
            )

    app_id = str(record.get("application_id") or "").strip()
    if app_id and not APP_ID_RE.match(app_id):
        issues.append(
            {
                "code": "INVALID_APPLICATION_ID",
                "field": "application_id",
                "detail": f"'{app_id}' does not match ^APPLICATION-[0-9]{{4,}}$.",
            }
        )

    role = str(record.get("role") or "").strip()
    if role and role not in valid_actor_roles:
        issues.append(
            {
                "code": "INVALID_ROLE",
                "field": "role",
                "detail": f"'{role}' is not in {sorted(valid_actor_roles)}.",
            }
        )

    status = str(record.get("status") or "").strip()
    if status and status not in valid_statuses:
        issues.append(
            {
                "code": "INVALID_STATUS",
                "field": "status",
                "detail": f"'{status}' is not in {sorted(valid_statuses)}.",
            }
        )

    reviewer_role = str(record.get("reviewer_role") or "").strip()
    if reviewer_role and reviewer_role not in valid_reviewer_roles:
        issues.append(
            {
                "code": "INVALID_ROLE",
                "field": "reviewer_role",
                "detail": f"'{reviewer_role}' is not in {sorted(valid_reviewer_roles)}.",
            }
        )

    return issues


def allowed_next_statuses(current_status: str, actor_role: str, policy: dict[str, Any]) -> list[str]:
    result: list[str] = []
    for tr in policy["transitions"]:
        if tr["from_status"] == current_status and actor_role in tr["allowed_actor_roles"]:
            result.append(tr["to_status"])
    return result


def validate_transition(
    record: dict[str, Any],
    actor_role: str,
    target_status: str,
    reason: str | None,
    policy: dict[str, Any],
) -> dict[str, Any]:
    """Evaluate state machine + RBAC transition request."""
    errors = policy["error_codes"]
    field_issues = validate_record_fields(record, policy)
    if field_issues:
        missing = [i["field"] for i in field_issues if i["code"] == "MISSING_REQUIRED_FIELD"]
        code = "MISSING_REQUIRED_FIELD" if missing else field_issues[0]["code"]
        return {
            "allowed": False,
            "http_status": errors.get(code, {"http_status": 400})["http_status"],
            "error_code": code,
            "issues": field_issues,
            "current_status": record.get("status"),
            "detail": "; ".join(i["detail"] for i in field_issues),
        }

    if actor_role not in policy["roles"]:
        return {
            "allowed": False,
            "http_status": errors["INVALID_ROLE"]["http_status"],
            "error_code": "INVALID_ROLE",
            "current_status": record["status"],
            "detail": f"Unknown actor_role '{actor_role}'.",
        }

    if target_status not in policy["states"]:
        return {
            "allowed": False,
            "http_status": errors["INVALID_STATUS"]["http_status"],
            "error_code": "INVALID_STATUS",
            "current_status": record["status"],
            "detail": f"Unknown target_status '{target_status}'.",
        }

    # Rule 2: Read-only viewer is always blocked
    if not policy["roles"][actor_role]["can_mutate"]:
        return {
            "allowed": False,
            "http_status": errors["VIEWER_READ_ONLY"]["http_status"],
            "error_code": "VIEWER_READ_ONLY",
            "current_status": record["status"],
            "detail": f"Role '{actor_role}' is read-only and cannot change status.",
        }

    current_status = record["status"]

    # Rule 3: No-op transition check
    if current_status == target_status:
        return {
            "allowed": False,
            "http_status": errors["NO_OP_TRANSITION"]["http_status"],
            "error_code": "NO_OP_TRANSITION",
            "current_status": current_status,
            "detail": f"Application is already in status '{current_status}'.",
        }

    # Rule 4: Find matching transition definition
    transition = next(
        (
            tr
            for tr in policy["transitions"]
            if tr["from_status"] == current_status and tr["to_status"] == target_status
        ),
        None,
    )
    if transition is None:
        return {
            "allowed": False,
            "http_status": errors["INVALID_TRANSITION"]["http_status"],
            "error_code": "INVALID_TRANSITION",
            "current_status": current_status,
            "detail": f"Transition '{current_status}' -> '{target_status}' is not defined.",
        }

    # Rule 5: Role authorization check
    if actor_role not in transition["allowed_actor_roles"]:
        return {
            "allowed": False,
            "http_status": errors["ROLE_NOT_AUTHORIZED"]["http_status"],
            "error_code": "ROLE_NOT_AUTHORIZED",
            "current_status": current_status,
            "detail": (
                f"Role '{actor_role}' is not authorized for {transition['id']} "
                f"({current_status} -> {target_status})."
            ),
        }

    # Rule 6: Reason guard
    cleaned_reason = (reason or "").strip()
    if transition.get("requires_reason") and not cleaned_reason:
        return {
            "allowed": False,
            "http_status": errors["MISSING_REASON"]["http_status"],
            "error_code": "MISSING_REASON",
            "current_status": current_status,
            "detail": f"Transition {transition['id']} requires a non-empty reason.",
        }

    allowed_reasons_map = transition.get("allowed_reasons_by_role") or {}
    if actor_role in allowed_reasons_map:
        allowed_reasons = allowed_reasons_map[actor_role]
        if cleaned_reason not in allowed_reasons:
            return {
                "allowed": False,
                "http_status": errors["INVALID_REASON_FOR_ROLE"]["http_status"],
                "error_code": "INVALID_REASON_FOR_ROLE",
                "current_status": current_status,
                "detail": (
                    f"Reason '{cleaned_reason}' is not allowed for role '{actor_role}'; "
                    f"expected one of {allowed_reasons}."
                ),
            }

    return {
        "allowed": True,
        "http_status": 200,
        "transition_id": transition["id"],
        "action": transition["action"],
        "previous_status": current_status,
        "current_status": target_status,
        "actor_role": actor_role,
        "reason": cleaned_reason or None,
        "audit_event": transition["audit_event"],
    }


def enrich_practice_data(policy: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Produce non-destructive working output from practice-data.csv."""
    with PRACTICE_CSV.open("r", encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))

    enriched: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    non_iso_count = 0
    invalid_record_count = 0
    duplicate_id_count = 0

    for idx, row in enumerate(rows, start=1):
        flags: list[str] = []
        field_issues = validate_record_fields(row, policy)
        if field_issues:
            invalid_record_count += 1
            for issue in field_issues:
                flags.append(issue["code"])

        app_id = row["application_id"]
        if app_id in seen_ids:
            duplicate_id_count += 1
            flags.append("DUPLICATE_APPLICATION_ID")
        seen_ids.add(app_id)

        iso_ok = is_valid_iso_datetime(row["submitted_date"])
        if not iso_ok:
            non_iso_count += 1
            flags.append("NON_ISO_SUBMITTED_DATE")

        reviewer = row["reviewer_role"]
        status = row["status"]
        role = row["role"]

        enriched.append(
            {
                "row_index": idx,
                "application_id": app_id,
                "role": role,
                "status": status,
                "submitted_date": row["submitted_date"],  # verbatim, never rewritten
                "reviewer_role": reviewer,
                "canonical_actor_role": policy["roles"][role]["canonical_role"],
                "canonical_reviewer_role": policy["roles"][reviewer]["canonical_role"],
                "canonical_status": policy["states"][status]["canonical_stage"],
                "is_terminal_state": bool(policy["states"][status]["is_terminal"]),
                "submitted_date_is_iso": iso_ok,
                "reviewer_can_mutate": bool(policy["roles"][reviewer]["can_mutate"]),
                "allowed_next_statuses_for_reviewer": allowed_next_statuses(status, reviewer, policy),
                "data_quality_flags": flags,
                "version": 1,
                "dataset_source": "practice-data.csv (synthetic)",
            }
        )

    OUT_CSV.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = list(enriched[0].keys())
    with OUT_CSV.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for item in enriched:
            csv_row = dict(item)
            csv_row["allowed_next_statuses_for_reviewer"] = ";".join(
                item["allowed_next_statuses_for_reviewer"]
            )
            csv_row["data_quality_flags"] = ";".join(item["data_quality_flags"])
            writer.writerow(csv_row)

    with OUT_JSON.open("w", encoding="utf-8") as f:
        json.dump(enriched, f, indent=2)

    summary = {
        "total_records": len(enriched),
        "non_iso_submitted_date_count": non_iso_count,
        "invalid_record_count": invalid_record_count,
        "duplicate_id_count": duplicate_id_count,
    }
    return enriched, summary


def evaluate_expectation(test_id: str, result: dict[str, Any]) -> tuple[bool, str]:
    """Compare observed engine output against test contract."""
    if test_id == "T01":
        ok = (
            result.get("allowed") is True
            and result.get("http_status") == 200
            and result.get("transition_id") == "TR-01"
            and result.get("current_status") == "pending"
            and result.get("audit_event") == "application.review_started"
        )
        obs = (
            f"ALLOWED ({result['http_status']}): {result.get('previous_status')} -> "
            f"{result.get('current_status')} via {result.get('transition_id')}; "
            f"audit_event={result.get('audit_event')}"
        )
    elif test_id == "T02":
        missing_fields = [i["field"] for i in result.get("issues", []) if i["code"] == "MISSING_REQUIRED_FIELD"]
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 400
            and result.get("error_code") == "MISSING_REQUIRED_FIELD"
            and set(missing_fields) == {"application_id", "submitted_date"}
        )
        obs = (
            f"REJECTED ({result['http_status']}): {result.get('error_code')} "
            f"fields={missing_fields}; no silent mutation"
        )
    elif test_id == "T03":
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 403
            and result.get("error_code") == "VIEWER_READ_ONLY"
            and result.get("current_status") == "open"
        )
        obs = (
            f"REJECTED ({result['http_status']}): {result.get('error_code')}; "
            f"status remains {result.get('current_status')}"
        )
    elif test_id == "T04":
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 409
            and result.get("error_code") == "INVALID_TRANSITION"
            and result.get("current_status") == "closed"
        )
        obs = (
            f"REJECTED ({result['http_status']}): {result.get('error_code')}; "
            f"status remains {result.get('current_status')}"
        )
    elif test_id == "T05":
        ok = (
            result.get("allowed") is True
            and result.get("http_status") == 200
            and result.get("transition_id") == "TR-05"
            and result.get("current_status") == "pending"
            and result.get("audit_event") == "application.reopened"
        )
        obs = (
            f"ALLOWED ({result['http_status']}): {result.get('previous_status')} -> "
            f"{result.get('current_status')} via {result.get('transition_id')}; "
            f"audit_event={result.get('audit_event')}"
        )
    elif test_id == "T06":
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 403
            and result.get("error_code") == "ROLE_NOT_AUTHORIZED"
            and result.get("current_status") == "closed"
        )
        obs = (
            f"REJECTED ({result['http_status']}): {result.get('error_code')}; "
            f"status remains {result.get('current_status')}"
        )
    elif test_id == "T07":
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 400
            and result.get("error_code") == "INVALID_REASON_FOR_ROLE"
        )
        obs = f"REJECTED ({result['http_status']}): {result.get('error_code')}; {result.get('detail')}"
    elif test_id == "T08":
        ok = (
            result.get("allowed") is False
            and result.get("http_status") == 400
            and result.get("error_code") == "MISSING_REASON"
            and result.get("current_status") == "pending"
        )
        obs = (
            f"REJECTED ({result['http_status']}): {result.get('error_code')}; "
            f"status remains {result.get('current_status')}"
        )
    else:
        ok = False
        obs = f"Unhandled test_id: {test_id}"
    return ok, obs


def run_validation_suite(policy: dict[str, Any], data_summary: dict[str, Any]) -> tuple[int, int]:
    with TESTS_JSON.open("r", encoding="utf-8") as f:
        suite = json.load(f)

    VAL_CSV.parent.mkdir(parents=True, exist_ok=True)
    results_rows: list[dict[str, str]] = []
    log_lines: list[str] = [
        "Candidate & Recruiter Workflow — Validation Run Log",
        f"Timestamp (UTC): {dt.datetime.now(dt.timezone.utc).isoformat()}",
        f"Practice input: practice-data.csv ({data_summary['total_records']} records)",
        f"Data quality check: non_iso_submitted_date_count={data_summary['non_iso_submitted_date_count']}, "
        f"invalid_record_count={data_summary['invalid_record_count']}, "
        f"duplicate_id_count={data_summary['duplicate_id_count']}",
        "-" * 72,
    ]

    passed = 0
    failed = 0
    for case in suite["cases"]:
        res = validate_transition(
            record=case["record"],
            actor_role=case["actor_role"],
            target_status=case["target_status"],
            reason=case.get("reason"),
            policy=policy,
        )
        ok, observed = evaluate_expectation(case["test_id"], res)
        status_label = "PASS" if ok else "FAIL"
        if ok:
            passed += 1
        else:
            failed += 1

        evidence = f"validation/test-run-log.txt [{case['test_id']}] JSON={json.dumps(res, sort_keys=True)}"
        results_rows.append(
            {
                "test_id": case["test_id"],
                "test_case": case["test_case"],
                "expected": case["expected"],
                "observed": observed,
                "pass_fail": status_label,
                "evidence": evidence,
            }
        )
        log_lines.append(f"[{case['test_id']}] {case['test_case']} -> {status_label}")
        log_lines.append(f"  Description: {case['description']}")
        log_lines.append(f"  Expected:    {case['expected']}")
        log_lines.append(f"  Observed:    {observed}")
        log_lines.append(f"  Raw JSON:    {json.dumps(res, sort_keys=True)}")
        log_lines.append("")

    log_lines.append("-" * 72)
    log_lines.append(f"Summary: {passed} passed, {failed} failed, {passed + failed} total")

    with VAL_CSV.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=["test_id", "test_case", "expected", "observed", "pass_fail", "evidence"],
        )
        writer.writeheader()
        writer.writerows(results_rows)

    VAL_LOG.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
    return passed, failed


def main() -> None:
    policy = load_policy()
    _, summary = enrich_practice_data(policy)
    passed, failed = run_validation_suite(policy, summary)
    print(f"Processed {summary['total_records']} practice records -> {OUT_CSV.relative_to(ROOT)}, {OUT_JSON.relative_to(ROOT)}")
    print(f"Data quality flags: non_iso_submitted_date={summary['non_iso_submitted_date_count']}, duplicate_ids={summary['duplicate_id_count']}")
    print(f"Validation suite: {passed} passed, {failed} failed -> {VAL_CSV.relative_to(ROOT)}, {VAL_LOG.relative_to(ROOT)}")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
