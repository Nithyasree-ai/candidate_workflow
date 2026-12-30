# Original-to-Output Workflow

This document traces the exact transformation from supplied synthetic input files to the validated working outputs and test evidence.

## 1. End-to-End Pipeline

```mermaid
flowchart LR
    A["Original Input (Read-Only)\npractice-data.csv\n(24 rows, 5 fields)"] --> B["Policy & Contract\nworkflow/transition-matrix.json\nschema/*.json"]
    B --> C["Workflow Engine\nscripts/workflow_engine.py\n(Python 3 stdlib)"]
    D["Synthetic Tests\ndata/synthetic-test-cases.json\n(T01-T08)"] --> C
    C --> E["Working Output\ndata/working-output.csv\ndata/working-output.json"]
    C --> F["Validation Evidence\nvalidation/validation-results.csv\nvalidation/test-run-log.txt"]
```

## 2. File Integrity Policy

Original supplied files were **never edited or overwritten**:
- `practice-data.csv` (24 records, 5 fields) — untouched
- `data-dictionary.csv` (5 field definitions) — untouched
- `mock-input.json` (identical JSON copy of `practice-data.csv`) — untouched
- `mock-input (1).json` (exact SHA-256 duplicate of `mock-input.json`) — untouched
- `validation-template.csv` — untouched template; populated copy saved to `validation/validation-results.csv`

## 3. Field-by-Field Lineage

| Output Field | Origin | Transformation | Example (`row_index = 1`) |
|---|---|---|---|
| `row_index` | Derived | 1-based CSV row index (excluding header) | `1` |
| `application_id` | `practice-data.csv` | **Copied verbatim** as text | `APPLICATION-0001` |
| `role` | `practice-data.csv` | **Copied verbatim** | `owner` |
| `status` | `practice-data.csv` | **Copied verbatim** | `pending` |
| `submitted_date` | `practice-data.csv` | **Copied verbatim** (not silently overwritten) | `Submitted Date 1` |
| `reviewer_role` | `practice-data.csv` | **Copied verbatim** | `recruiter` |
| `canonical_actor_role` | Derived via `transition-matrix.json` | Maps `owner`→`hiring_manager`, `agent`→`coordinator`, `requester`→`candidate` | `hiring_manager` |
| `canonical_reviewer_role` | Derived via `transition-matrix.json` | Maps `recruiter`→`recruiter`, `viewer`→`viewer` | `recruiter` |
| `canonical_status` | Derived via `transition-matrix.json` | Maps `open`→`submitted`, `pending`→`in_review`, `closed`→`closed` | `in_review` |
| `is_terminal_state` | Derived | `true` when `status == "closed"` | `False` |
| `submitted_date_is_iso` | Derived | Strict ISO-8601 date/date-time parse check | `False` |
| `reviewer_can_mutate` | Derived | `false` for `viewer`, `true` for `recruiter` | `True` |
| `allowed_next_statuses_for_reviewer` | Derived | Evaluated against `TR-01`..`TR-05` for `reviewer_role` | `open;closed` |
| `data_quality_flags` | Derived | Flags anomalies non-destructively | `NON_ISO_SUBMITTED_DATE` |
| `version` | Derived | Initial optimistic lock version (`1`) | `1` |
| `dataset_source` | Constant | Explicit lineage tag | `practice-data.csv (synthetic)` |

## 4. Observed Changes Summary

- **Rows read:** 24 (`APPLICATION-0001` through `APPLICATION-0024`)
- **Rows written:** 24 (zero rows dropped, zero identifiers altered)
- **Duplicate IDs found:** 0
- **Schema-invalid core enums:** 0
- **Format mismatches flagged:** 24/24 records flagged `NON_ISO_SUBMITTED_DATE` because `data-dictionary.csv` specifies `ISO date/time` while the supplied values are placeholder strings (`Submitted Date 1` .. `Submitted Date 5`).

## 5. Reproduction Step

```bash
python scripts/workflow_engine.py
```

Re-running overwrites only `data/working-output.*` and `validation/*` deterministically (timestamp in `test-run-log.txt` updates to current UTC).
