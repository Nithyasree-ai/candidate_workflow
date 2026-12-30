# Swynex Candidate Workflow & Schema Studio

**Full Stack Development Internship — Curriculum V2 / Task 01: "Design candidate workflow"**

> **Synthetic data & hygiene:** All data is synthetic practice data for local sandbox use only. No real credentials, API keys, PII, or production systems are used.

---

## 1. Monorepo Structure

```text
pro/
├── package.json                          # Root one-command scripts (install, seed, build, start, test)
├── README.md                             # Setup, assumptions, discrepancy check, rubric mapping
├── data-dictionary.csv                   # Supplied original (untouched)
├── mock-input.json                       # Supplied original, 24 records (untouched)
├── mock-input (1).json                   # Supplied SHA-256 duplicate download (untouched)
├── practice-data.csv                     # Supplied original, 1,438 bytes / 24 rows (untouched)
├── validation-template.csv               # Supplied blank template (untouched)
├── task-brief.pdf / learning-guide.pdf / submission-checklist.pdf
├── data/
│   ├── raw/mock-input.json               # Immutable copied original input snapshot
│   ├── working/
│   │   ├── applications-working.json     # Generated working copy (raw values preserved + metadata)
│   │   └── applications-working.csv      # CSV export of working copy
│   └── workflow.sqlite                   # Local SQLite database (auto-created by seed)
├── backend/
│   ├── package.json                      # Zero-dependency Node.js 24 TypeScript backend
│   ├── src/
│   │   ├── workflow.ts                   # State machine, RBAC matrix & strict validation engine
│   │   ├── db.ts                         # SQLite schema (node:sqlite), raw+working columns, audit log
│   │   ├── validation.ts                 # T01–T08 validation runner + CSV/JSON/log writer
│   │   ├── run-validation.ts             # CLI entrypoint for validation suite
│   │   ├── seed.ts                       # Seeds SQLite + exports data/working/*
│   │   └── server.ts                     # REST API + serves built React frontend on port 3001
│   └── tests/
│       └── workflow.test.ts              # 12 automated integration tests (node:test)
├── frontend/
│   ├── package.json                      # React 19 + Vite 6
│   ├── vite.config.js                    # Dev proxy /api -> http://127.0.0.1:3001
│   └── src/
│       ├── App.jsx                       # Navigation shell + global actor-role simulator
│       ├── api.js                        # REST API client
│       ├── index.css                     # Clean modern design system
│       └── components/
│           ├── MatrixView.jsx            # Interactive lifecycle diagram & RBAC matrix
│           ├── ApplicationsView.jsx      # Filters, table, Create modal, Detail drawer & Audit log
│           └── ValidationView.jsx        # Validation Runner UI + CSV/JSON evidence exports
├── workflow/
│   ├── candidate-workflow.md             # Detailed workflow spec
│   └── transition-matrix.json            # Single source of truth for states, roles & transitions
├── schema/
│   ├── application-raw.schema.json       # Draft 2020-12 JSON Schema (raw 5-field record)
│   ├── application.schema.json           # Draft 2020-12 JSON Schema (working record)
│   ├── transition-request.schema.json    # Draft 2020-12 JSON Schema (transition payload)
│   └── database-schema.sql               # PostgreSQL 14+ reference DDL
├── docs/
│   ├── workflow-and-schema.md            # Mermaid diagram, matrix, schema & API documentation
│   └── original-to-output-workflow.md    # Field-by-field lineage summary
├── scripts/
│   └── workflow_engine.py                # Cross-check zero-dependency Python 3 validator
└── validation/
    ├── validation-template.csv           # Populated validation results (T01–T08)
    ├── validation-results.csv            # Cross-check Python engine output
    ├── test-run-log.txt                  # Python run log
    └── evidence/
        ├── backend-test-log.txt          # Captured output of `npm test` (12/12 passing)
        ├── validation-run-report.json    # Structured JSON report from POST /api/validation/run
        └── validation-run-log.txt        # Human-readable validation transcript
```

---

## 2. Tools & One-Command Reproduction

- **Backend:** Node.js `v24.19.0` (uses built-in `node:http`, `node:sqlite`, `node:test`, native TypeScript stripping — **zero** backend npm dependencies)
- **Frontend:** React `19` + Vite `6`
- **Cross-check engine:** Python `3.14.7` (stdlib only, optional)

### Install, Seed, Build, Run, and Test

```powershell
# 1. Install frontend dependencies
npm run install:all

# 2. Seed SQLite DB, export data/working/*, and run validation suite (T01–T08)
npm run seed

# 3. Build React frontend into frontend/dist/
npm run build

# 4. Start full-stack app (API + built React UI) at http://127.0.0.1:3001
npm start

# 5. Run automated backend integration tests (12 tests)
npm test

# (Optional) Run standalone validation suite CLI
npm run validate

# (Optional) Cross-check with Python stdlib engine
python scripts/workflow_engine.py
```

For hot-reload frontend development, run `npm run dev:backend` in one terminal and `npm run dev:frontend` (`http://localhost:5173`) in another.

---

## 3. Input Inspection & Discrepancy Notes

1. **`practice-data.csv` status:** While the task note mentioned `practice-data.csv` might be empty, actual inspection of this workspace shows `practice-data.csv` is **1,438 bytes** (header + **24 records**) and matches `mock-input.json` (4,095 bytes, 24 records) identically. Both original root files are preserved untouched; the full-stack app reads strictly from the immutable snapshot `data/raw/mock-input.json`.
2. **`mock-input (1).json`:** Exact SHA-256 duplicate of `mock-input.json` (`670BA7A426FE8141962693CB09B616AC2F6DF7A5E280B127A30EC2ADDDBCF46D`). Left untouched.
3. **`submitted_date` format mismatch:** `data-dictionary.csv` specifies `ISO date/time`, but all **24/24** supplied records contain placeholder strings (`"Submitted Date 1"` .. `"Submitted Date 5"`). Per task guidelines, values are **never silently rewritten or imputed**; raw strings are preserved, `submitted_date_iso` remains `NULL`, and every affected record carries the flag `NON_ISO_SUBMITTED_DATE`.
4. **Observed value counts (verified from `mock-input.json`):**
   - `role`: `owner` (10), `agent` (8), `requester` (6)
   - `status`: `pending` (10), `open` (9), `closed` (5)
   - `reviewer_role`: `recruiter` (15), `viewer` (9)

---

## 4. Assumptions & Limitations

### Assumptions
- Initiator roles map to canonical portal roles (`requester` → `candidate`, `agent` → `coordinator`, `owner` → `hiring_manager`), while `reviewer_role` controls reviewer access (`recruiter` can mutate; `viewer` is strictly read-only).
- `closed` is terminal for all roles except an explicit, reason-bearing `owner` reopen (`TR-05`: `closed` → `pending`).
- `requester` (`candidate`) may close their own active application only with `reason = "withdrawn"`.
- Missing, `null`, or empty required fields are rejected (`400 MISSING_REQUIRED_FIELD`) without silent defaults.

### Limitations
- **Placeholder timestamps:** True SLA aging and date sorting require real ISO 8601 dates to replace `"Submitted Date N"` strings.
- **No live auth / SSO / per-user ownership IDs:** Actor roles are simulated in the UI switcher for local sandbox testing because `mock-input.json` does not include user account IDs.
- **Local SQLite storage:** Designed for local reproducibility; `schema/database-schema.sql` provides the PostgreSQL 14+ reference DDL for production deployment.

---

## 5. Validation Evidence Summary

| ID | Case | Expected | Observed | Status |
|---|---|---|---|---|
| `T01` | Normal input | `ALLOWED (200)` `open → pending` (`TR-01`) | `ALLOWED (200)` `open → pending` (`TR-01`) | **PASS** |
| `T02` | Missing or empty input | `REJECTED (400)` `MISSING_REQUIRED_FIELD` | `REJECTED (400)` `application_id`, `submitted_date` | **PASS** |
| `T03` | Constraint violation | `REJECTED (403)` `VIEWER_READ_ONLY` | `REJECTED (403)` `VIEWER_READ_ONLY` | **PASS** |
| `T04` | Invalid transition from closed | `REJECTED (409)` `INVALID_TRANSITION` | `REJECTED (409)` `INVALID_TRANSITION` | **PASS** |
| `T05` | Authorized owner reopen | `ALLOWED (200)` `closed → pending` (`TR-05`) | `ALLOWED (200)` `closed → pending` (`TR-05`) | **PASS** |
| `T06` | Unauthorized recruiter reopen | `REJECTED (403)` `ROLE_NOT_AUTHORIZED` | `REJECTED (403)` `ROLE_NOT_AUTHORIZED` | **PASS** |
| `T07` | Candidate withdrawal reason guard | `REJECTED (400)` `INVALID_REASON_FOR_ROLE` | `REJECTED (400)` `INVALID_REASON_FOR_ROLE` | **PASS** |
| `T08` | Non-ISO placeholder date flagged | `isoDateValid=false` + `NON_ISO_SUBMITTED_DATE` | `isoDateValid=false` + value preserved verbatim | **PASS** |

Full evidence artifacts:
- [`validation/validation-template.csv`](validation/validation-template.csv)
- [`validation/evidence/validation-run-report.json`](validation/evidence/validation-run-report.json)
- [`validation/evidence/validation-run-log.txt`](validation/evidence/validation-run-log.txt)
- [`validation/evidence/backend-test-log.txt`](validation/evidence/backend-test-log.txt)
