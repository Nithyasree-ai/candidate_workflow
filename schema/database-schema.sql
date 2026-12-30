-- Candidate & Recruiter Workflow Schema (PostgreSQL 14+ reference DDL)
-- Synthetic practice project only: no real PII or credentials stored.

CREATE TABLE roles (
    role_code       TEXT PRIMARY KEY,
    field_source    TEXT NOT NULL CHECK (field_source IN ('role', 'reviewer_role')),
    canonical_role  TEXT NOT NULL,
    can_mutate      BOOLEAN NOT NULL DEFAULT FALSE,
    description     TEXT NOT NULL
);

CREATE TABLE users (
    user_id         TEXT PRIMARY KEY,                 -- e.g., synthetic 'USER-0001'
    display_name    TEXT NOT NULL,
    role_code       TEXT NOT NULL REFERENCES roles (role_code),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE applications (
    application_id          TEXT PRIMARY KEY,         -- Preserved as text (e.g., APPLICATION-0001)
    role                    TEXT NOT NULL CHECK (role IN ('owner', 'agent', 'requester'))
                                REFERENCES roles (role_code),
    status                  TEXT NOT NULL CHECK (status IN ('open', 'pending', 'closed')),
    submitted_date_raw      TEXT NOT NULL,            -- Original input value preserved verbatim
    submitted_date_iso      TIMESTAMPTZ NULL,         -- Populated ONLY when input parses as valid ISO-8601
    reviewer_role           TEXT NOT NULL CHECK (reviewer_role IN ('recruiter', 'viewer'))
                                REFERENCES roles (role_code),
    assigned_reviewer_id    TEXT NULL REFERENCES users (user_id),
    version                 INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    data_quality_flags      TEXT[] NOT NULL DEFAULT '{}',
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_application_id_format
        CHECK (application_id ~ '^APPLICATION-[0-9]{4,}$')
);

CREATE TABLE transition_permissions (
    transition_id       TEXT NOT NULL,                -- e.g., TR-01
    from_status         TEXT NOT NULL CHECK (from_status IN ('open', 'pending', 'closed')),
    to_status           TEXT NOT NULL CHECK (to_status IN ('open', 'pending', 'closed')),
    actor_role          TEXT NOT NULL REFERENCES roles (role_code),
    requires_reason     BOOLEAN NOT NULL DEFAULT FALSE,
    allowed_reasons     TEXT[] NULL,                  -- NULL means any non-empty reason when required
    PRIMARY KEY (from_status, to_status, actor_role),
    CONSTRAINT chk_no_self_transition CHECK (from_status <> to_status)
);

-- Immutable append-only audit log of every accepted transition
CREATE TABLE application_status_history (
    history_id          BIGSERIAL PRIMARY KEY,
    application_id      TEXT NOT NULL REFERENCES applications (application_id) ON DELETE RESTRICT,
    previous_status     TEXT NOT NULL CHECK (previous_status IN ('open', 'pending', 'closed')),
    new_status          TEXT NOT NULL CHECK (new_status IN ('open', 'pending', 'closed')),
    actor_role          TEXT NOT NULL REFERENCES roles (role_code),
    actor_user_id       TEXT NULL REFERENCES users (user_id),
    transition_id       TEXT NOT NULL,
    reason              TEXT NULL,
    audit_event         TEXT NOT NULL,
    occurred_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Useful query indexes for recruiter dashboards & audit timelines
CREATE INDEX idx_applications_status ON applications (status);
CREATE INDEX idx_applications_reviewer_role ON applications (reviewer_role);
CREATE INDEX idx_history_app_time ON application_status_history (application_id, occurred_at DESC);

-- Seed reference roles (synthetic configuration, no PII)
INSERT INTO roles (role_code, field_source, canonical_role, can_mutate, description) VALUES
    ('requester', 'role',          'candidate',      TRUE,  'Applicant; may submit and withdraw own active application.'),
    ('agent',     'role',          'coordinator',    TRUE,  'Coordinator; intake triage from open to pending.'),
    ('owner',     'role',          'hiring_manager', TRUE,  'Hiring owner; full lifecycle including audited reopen.'),
    ('recruiter', 'reviewer_role', 'recruiter',      TRUE,  'Primary reviewer; moves open/pending/closed (no reopen).'),
    ('viewer',    'reviewer_role', 'viewer',         FALSE, 'Read-only stakeholder; no mutations allowed.');

-- Seed RBAC transition permission policy matching workflow/transition-matrix.json
INSERT INTO transition_permissions (transition_id, from_status, to_status, actor_role, requires_reason, allowed_reasons) VALUES
    ('TR-01', 'open',    'pending', 'recruiter', FALSE, NULL),
    ('TR-01', 'open',    'pending', 'agent',     FALSE, NULL),
    ('TR-01', 'open',    'pending', 'owner',     FALSE, NULL),
    ('TR-02', 'open',    'closed',  'recruiter', TRUE,  ARRAY['rejected', 'duplicate', 'position_filled']),
    ('TR-02', 'open',    'closed',  'owner',     TRUE,  ARRAY['rejected', 'duplicate', 'position_filled', 'cancelled']),
    ('TR-02', 'open',    'closed',  'requester', TRUE,  ARRAY['withdrawn']),
    ('TR-03', 'pending', 'open',    'recruiter', TRUE,  NULL),
    ('TR-03', 'pending', 'open',    'owner',     TRUE,  NULL),
    ('TR-04', 'pending', 'closed',  'recruiter', TRUE,  ARRAY['hired', 'rejected', 'withdrawn_by_candidate', 'position_filled']),
    ('TR-04', 'pending', 'closed',  'owner',     TRUE,  ARRAY['hired', 'rejected', 'withdrawn_by_candidate', 'position_filled', 'cancelled']),
    ('TR-04', 'pending', 'closed',  'requester', TRUE,  ARRAY['withdrawn']),
    ('TR-05', 'closed',  'pending', 'owner',     TRUE,  NULL);
