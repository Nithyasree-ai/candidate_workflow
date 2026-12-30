# Candidate & Recruiter Workflow Design

> **Dataset notice:** Built strictly from the synthetic practice inputs (`practice-data.csv`, `data-dictionary.csv`, `mock-input.json`). No real candidate, employee, or client records are used.

## 1. Objective

Map candidate and recruiter application states, define role-based transition permissions (RBAC), enforce guard conditions, and specify full-stack API/database contracts so the workflow is unambiguous, auditable, and testable.

## 2. Role Mapping (Practice Data → Recruitment Domain)

The supplied practice dataset uses two role columns:
- `role` — initiator / workflow participant role (`requester`, `agent`, `owner`)
- `reviewer_role` — assigned reviewer access level (`recruiter`, `viewer`)

| Supplied Field | Practice Value | Canonical Portal Role | Count in `practice-data.csv` | Mutate State? | Responsibilities |
|---|---|---|---:|---|---|
| `role` | `requester` | `candidate` | 6 | Limited | Submits and tracks own application; may withdraw active (`open`/`pending`) applications only |
| `role` | `agent` | `coordinator` | 8 | Limited | Performs intake triage (`open` → `pending`) |
| `role` | `owner` | `hiring_manager` | 10 | Full | Owns final decision, may close, return to intake, or reopen a `closed` application with reason |
| `reviewer_role` | `recruiter` | `recruiter` | 15 | Yes | Primary reviewer; moves applications across `open`, `pending`, and `closed` (cannot reopen `closed`) |
| `reviewer_role` | `viewer` | `viewer` | 9 | **No** | Read-only stakeholder; every transition attempt returns `403 FORBIDDEN` (`VIEWER_READ_ONLY`) |

## 3. State Lifecycle

### Core States (Exact Match to `practice-data.csv`)

| Status | Canonical Stage | Count in Practice Data | Initial? | Terminal? | Description |
|---|---|---:|---|---|---|
| `open` | `submitted` | 9 | Yes | No | New/submitted application waiting for initial triage |
| `pending` | `in_review` | 10 | No | No | Under screening, review, or awaiting candidate/panel action |
| `closed` | `closed` | 5 | No | Yes* | Finalized (`hired`, `rejected`, or `withdrawn`). *Locked except explicit `owner` reopen |

```mermaid
stateDiagram-v2
    [*] --> open : Application submitted
    open --> pending : TR-01 start_review\n[recruiter, agent, owner]
    open --> closed : TR-02 close_from_open\n[recruiter, owner, requester*]\n(reason required)
    pending --> open : TR-03 return_to_intake\n[recruiter, owner]\n(reason required)
    pending --> closed : TR-04 finalize_review\n[recruiter, owner, requester*]\n(reason required)
    closed --> pending : TR-05 reopen_application\n[owner only]\n(reason required, audited)
    closed --> [*]
```

*\* `requester` (`candidate`) may close only with `reason = "withdrawn"`.*

### Extended Full-Stack Portal States (Future Expansion)

To keep exact compatibility with `practice-data.csv`, the executable engine validates the three core states (`open`, `pending`, `closed`). In a production recruitment portal, these decompose cleanly without breaking the core state machine:

```mermaid
flowchart LR
    D["draft (candidate edits)"] --> O["open (submitted)"]
    O --> P["pending (screening / in review)"]
    P --> I["interviewing (sub-stage of pending)"]
    I --> OF["offer (sub-stage of pending)"]
    OF --> C["closed (hired / rejected / withdrawn)"]
    I --> C
    P --> C
    O --> C
```

## 4. Transition Permission Matrix

| ID | From | To | Action | `requester` (candidate) | `agent` (coordinator) | `owner` (hiring_manager) | `recruiter` | `viewer` | Reason Required? |
|---|---|---|---|---|---|---|---|---|---|
| TR-01 | `open` | `pending` | `start_review` | Deny (`403`) | Allow | Allow | Allow | Deny (`403`) | No |
| TR-02 | `open` | `closed` | `close_from_open` | Allow (`withdrawn` only) | Deny (`403`) | Allow | Allow | Deny (`403`) | **Yes** |
| TR-03 | `pending` | `open` | `return_to_intake` | Deny (`403`) | Deny (`403`) | Allow | Allow | Deny (`403`) | **Yes** |
| TR-04 | `pending` | `closed` | `finalize_review` | Allow (`withdrawn` only) | Deny (`403`) | Allow | Allow | Deny (`403`) | **Yes** |
| TR-05 | `closed` | `pending` | `reopen_application` | Deny (`403`) | Deny (`403`) | Allow | Deny (`403`) | Deny (`403`) | **Yes** |
| — | `closed` | `open` | — | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`403`) | N/A |
| — | Same state | Same state | — | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`409`) | Deny (`403`) | N/A |

### Guard Evaluation Order (Backend Contract)

1. **Input validation (`400`)** — Verify required fields (`application_id`, `status`, `actor_role`, `target_status`) are present, non-empty, and in allowed enums.
2. **Read-only check (`403`)** — Reject `viewer` immediately with `VIEWER_READ_ONLY`.
3. **No-op check (`409`)** — Reject `from_status == target_status` with `NO_OP_TRANSITION`.
4. **Transition existence check (`409`)** — Verify `(from_status, target_status)` exists in `workflow/transition-matrix.json`; otherwise return `INVALID_TRANSITION`.
5. **Role authorization check (`403`)** — Verify `actor_role` is listed in `allowed_actor_roles`; otherwise return `ROLE_NOT_AUTHORIZED`.
6. **Reason guard (`400`)** — If `requires_reason` is true, require non-empty `reason`; if `allowed_reasons_by_role` defines restrictions for `actor_role`, validate membership (`MISSING_REASON` / `INVALID_REASON_FOR_ROLE`).
7. **Atomic commit & audit event** — Update `applications.status`, increment `version` (optimistic locking), and append an immutable row to `application_status_history`.

## 5. Full-Stack API Contract (Proposed Endpoints)

| Method & Path | Role Access | Purpose | Success / Errors |
|---|---|---|---|
| `GET /api/applications` | `owner`, `recruiter`, `agent`, `viewer` (own only for `requester`) | List applications with pagination and filters (`status`, `reviewer_role`) | `200 OK` |
| `GET /api/applications/:application_id` | Assigned reviewer / `owner` / owning `requester` | Fetch record plus allowed next transitions for caller's role | `200 OK`, `404 Not Found` |
| `POST /api/applications` | `requester`, `agent`, `owner` | Create a new application in initial status `open` | `201 Created`, `400 Bad Request`, `409 Conflict` |
| `POST /api/applications/:application_id/transitions` | Per matrix (never `viewer`) | Request a state transition `{ target_status, reason, expected_version }` | `200 OK`, `400`, `403`, `409` |
| `GET /api/applications/:application_id/history` | Assigned reviewer / `owner` / owning `requester` | Return immutable audit log of status transitions | `200 OK`, `404 Not Found` |

### Sample Transition Request & Response

```json
// POST /api/applications/APPLICATION-0011/transitions
{
  "actor_role": "recruiter",
  "target_status": "pending",
  "reason": "Resume meets baseline criteria; moving to screening.",
  "expected_version": 1
}
```

```json
// 200 OK
{
  "application_id": "APPLICATION-0011",
  "previous_status": "open",
  "current_status": "pending",
  "action": "start_review",
  "audit_event": "application.review_started",
  "version": 2
}
```

## 6. Data Quality & Non-Silent Handling Policy

- `submitted_date` in `data-dictionary.csv` specifies unit `ISO date/time`, but all 24 records in `practice-data.csv` contain placeholder text (`"Submitted Date 1"` through `"Submitted Date 5"`).
- **Rule:** Never silently fabricate or overwrite dates. Store the original string in `submitted_date`, set `submitted_date_is_iso = false`, and record flag `NON_ISO_SUBMITTED_DATE` in working outputs so reviewers can see the exact gap.
- Keep `application_id` as text (`APPLICATION-0001`), never parse as an integer.
