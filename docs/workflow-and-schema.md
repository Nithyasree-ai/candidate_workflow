# Workflow & Schema Specification

**Assignment:** Swynex Technologies Internship — Curriculum V2 / Task 01 (*Design candidate workflow*)  
**Classification:** Synthetic local practice dataset only — no real PII, credentials, or production secrets.

---

## 1. Input Fields & Units

Preserved verbatim from `data-dictionary.csv` and `data/raw/mock-input.json` (24 records):

| Field Name | Type | Expected Unit / Format | Observed Values in `mock-input.json` | Normalization Rule |
|---|---|---|---|---|
| `application_id` | `TEXT` (PK) | Synthetic ID (`^APPLICATION-[0-9]{4,}$`), preserved as text | `APPLICATION-0001` .. `APPLICATION-0024` (0 duplicates) | Never cast to integer |
| `role` | `TEXT` (enum) | Fictional initiator role (`owner`, `agent`, `requester`) | `owner` (10), `agent` (8), `requester` (6) | Mapped separately to `canonical_actor_role`: `owner`→`hiring_manager`, `agent`→`coordinator`, `requester`→`candidate` |
| `status` | `TEXT` (enum) | Core workflow status (`open`, `pending`, `closed`) | `pending` (10), `open` (9), `closed` (5) | Mapped separately to `canonical_status`: `open`→`submitted`, `pending`→`in_review`, `closed`→`closed` |
| `submitted_date` | `TEXT` | `ISO 8601` date/time per `data-dictionary.csv` | `"Submitted Date 1"` (5), `"Submitted Date 2"` (5), `"Submitted Date 3"` (5), `"Submitted Date 4"` (5), `"Submitted Date 5"` (4) | **Never overwritten.** Preserved verbatim in `submitted_date`; `submitted_date_iso` stays `NULL`; flagged `NON_ISO_SUBMITTED_DATE` |
| `reviewer_role` | `TEXT` (enum) | Assigned reviewer access level (`recruiter`, `viewer`) | `recruiter` (15), `viewer` (9) | `recruiter` may mutate; `viewer` is strictly read-only (`403 VIEWER_READ_ONLY`) |

> **Workspace discrepancy check (`practice-data.csv`):** Although one prompt note referenced `practice-data.csv` as empty, inspection on disk confirmed `practice-data.csv` is **1,438 bytes** (header + 24 records) and matches `mock-input.json` record-for-record. Both root files are preserved untouched; `data/raw/mock-input.json` is stored as the immutable raw snapshot used by the full-stack app.

---

## 2. State Machine Diagram

```mermaid
stateDiagram-v2
    [*] --> open : Submitted (TR-00 initial)
    open --> pending : TR-01 start_review\n[recruiter, agent, owner]
    open --> closed : TR-02 close_from_open\n[recruiter, owner, requester='withdrawn']\n(reason required)
    pending --> open : TR-03 return_to_intake\n[recruiter, owner]\n(reason required)
    pending --> closed : TR-04 finalize_review\n[recruiter, owner, requester='withdrawn']\n(reason required)
    closed --> pending : TR-05 reopen_application\n[owner only]\n(reason required, audited)
    closed --> [*]
```

### Extended Portal States (Documented Expansion)

For a full production recruitment portal, three additional states layer cleanly around the 3-state core without breaking `mock-input.json`:
- `draft` (pre-submission, before `open`)
- `interviewing` (sub-stage inside `pending`)
- `offer` (sub-stage inside `pending`)

---

## 3. Role-Based Transition Permission Matrix

| Transition | ID / Action | Reason Guard | `requester` (`candidate`) | `agent` (`coordinator`) | `owner` (`hiring_manager`) | `recruiter` | `viewer` |
|---|---|---|---|---|---|---|---|
| `open → pending` | `TR-01` (`start_review`) | Optional | Deny (`403`) | Allow (`200`) | Allow (`200`) | Allow (`200`) | Deny (`403 VIEWER_READ_ONLY`) |
| `open → closed` | `TR-02` (`close_from_open`) | Required | Allow (`withdrawn` only) | Deny (`403`) | Allow (`200`) | Allow (`200`) | Deny (`403 VIEWER_READ_ONLY`) |
| `pending → open` | `TR-03` (`return_to_intake`) | Required | Deny (`403`) | Deny (`403`) | Allow (`200`) | Allow (`200`) | Deny (`403 VIEWER_READ_ONLY`) |
| `pending → closed` | `TR-04` (`finalize_review`) | Required | Allow (`withdrawn` only) | Deny (`403`) | Allow (`200`) | Allow (`200`) | Deny (`403 VIEWER_READ_ONLY`) |
| `closed → pending` | `TR-05` (`reopen_application`) | Required | Deny (`403`) | Deny (`403`) | Allow (`200`) | Deny (`403`) | Deny (`403 VIEWER_READ_ONLY`) |
| `closed → open` | Not defined | N/A | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`403 VIEWER_READ_ONLY`) |
| Same → Same | No-op | N/A | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`403 VIEWER_READ_ONLY`) |

---

## 4. JSON Schema & SQL DDL

- Raw 5-field contract: [`schema/application-raw.schema.json`](../schema/application-raw.schema.json)
- Enriched working record contract: [`schema/application.schema.json`](../schema/application.schema.json)
- Transition request payload: [`schema/transition-request.schema.json`](../schema/transition-request.schema.json)
- PostgreSQL 14+ reference DDL: [`schema/database-schema.sql`](../schema/database-schema.sql)
- Runtime SQLite schema (local sandbox): initialized in [`backend/src/db.ts`](../backend/src/db.ts) with immutable `raw_*` columns alongside working columns and append-only `application_status_history`.

---

## 5. REST API Reference

| Endpoint | Method | Description | Key Status Codes |
|---|---|---|---|
| `/api/health` | `GET` | Service status & seeded application count | `200` |
| `/api/workflow` | `GET` | Workflow policy JSON + evaluated matrix grid | `200` |
| `/api/applications` | `GET` | List working applications (`?status=&reviewer_role=&role=&search=`) + summary counts | `200` |
| `/api/applications/:id` | `GET` | Full record (`original` vs working state), allowed transitions, and audit log | `200`, `404` |
| `/api/applications` | `POST` | Strict creation (rejects `null`, `""`, missing fields; never silently imputes) | `201`, `400`, `409` |
| `/api/applications/:id/transition` | `POST` | Enforce RBAC + state guards + optimistic version lock + audit insert | `200`, `400`, `403`, `409` |
| `/api/validation/results` | `GET` | Latest persisted validation evidence report | `200` |
| `/api/validation/run` | `POST` | Re-run validation suite `T01`–`T08` and update `validation/` artifacts | `200` |
