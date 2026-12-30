import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { createAppServer } from "../src/server.ts";
import { seedWorkspace } from "../src/seed.ts";

let tempDir: string;
let tempDb: string;
let server: Server;
let baseUrl: string;

async function api(method: string, route: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "swynex-wf-test-"));
  tempDb = path.join(tempDir, "test.sqlite");
  seedWorkspace({ resetDb: true, dbPath: tempDb });
  const app = createAppServer({ dbPath: tempDb, persistValidation: false });
  server = app.server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Candidate Workflow Full-Stack Backend Tests", () => {
  it("GET /api/health reports 24 seeded synthetic applications", async () => {
    const res = await api("GET", "/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.data.status, "ok");
    assert.equal(res.data.application_count, 24);
  });

  it("GET /api/applications returns all 24 records with accurate role/status summaries", async () => {
    const res = await api("GET", "/api/applications");
    assert.equal(res.status, 200);
    assert.equal(res.data.count, 24);
    assert.deepEqual(res.data.summary.by_status, { open: 9, pending: 10, closed: 5 });
    assert.deepEqual(res.data.summary.by_role, { owner: 10, agent: 8, requester: 6 });
    assert.deepEqual(res.data.summary.by_reviewer_role, { recruiter: 15, viewer: 9 });
  });

  it("T01: recruiter transitions APPLICATION-0011 open -> pending and preserves original snapshot", async () => {
    const res = await api("POST", "/api/applications/APPLICATION-0011/transition", {
      actor_role: "recruiter",
      target_status: "pending",
      reason: "Resume passed baseline check",
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.transition.transition_id, "TR-01");
    assert.equal(res.data.application.status, "pending");
    assert.equal(res.data.application.original.status, "open");
    assert.equal(res.data.application.has_mutated, true);
    assert.equal(res.data.application.version, 2);
    assert.ok(res.data.audit_history.length >= 2);
  });

  it("T02: POST /api/applications strictly rejects null/empty/missing fields without imputing", async () => {
    const res = await api("POST", "/api/applications", {
      application_id: "",
      role: "requester",
      status: "open",
      submitted_date: null,
      reviewer_role: "recruiter",
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.error_code, "MISSING_REQUIRED_FIELD");
    const fields = res.data.issues.map((i: any) => i.field);
    assert.ok(fields.includes("application_id"));
    assert.ok(fields.includes("submitted_date"));
  });

  it("POST /api/applications accepts valid synthetic record and flags placeholder date", async () => {
    const res = await api("POST", "/api/applications", {
      application_id: "APPLICATION-9001",
      role: "requester",
      status: "open",
      submitted_date: "Submitted Date 9",
      reviewer_role: "recruiter",
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.application.submitted_date, "Submitted Date 9");
    assert.equal(res.data.application.submitted_date_is_iso, false);
    assert.ok(res.data.warnings.includes("NON_ISO_SUBMITTED_DATE"));
  });

  it("POST /api/applications rejects duplicate application_id with 409", async () => {
    const res = await api("POST", "/api/applications", {
      application_id: "APPLICATION-0001",
      role: "owner",
      status: "pending",
      submitted_date: "2026-12-30T10:00:00Z",
      reviewer_role: "recruiter",
    });
    assert.equal(res.status, 409);
    assert.equal(res.data.error_code, "DUPLICATE_APPLICATION_ID");
  });

  it("T03: read-only viewer transition attempt is rejected with 403 VIEWER_READ_ONLY", async () => {
    const res = await api("POST", "/api/applications/APPLICATION-0023/transition", {
      actor_role: "viewer",
      target_status: "pending",
      reason: "Unauthorized attempt",
    });
    assert.equal(res.status, 403);
    assert.equal(res.data.error_code, "VIEWER_READ_ONLY");
    assert.equal(res.data.current_status, "open");
  });

  it("T04: closed -> open direct shortcut is rejected with 409 INVALID_TRANSITION", async () => {
    const res = await api("POST", "/api/applications/APPLICATION-0004/transition", {
      actor_role: "recruiter",
      target_status: "open",
      reason: "Invalid shortcut",
    });
    assert.equal(res.status, 409);
    assert.equal(res.data.error_code, "INVALID_TRANSITION");
  });

  it("T05/T06: only owner can reopen closed -> pending (recruiter rejected 403)", async () => {
    const denied = await api("POST", "/api/applications/APPLICATION-0007/transition", {
      actor_role: "recruiter",
      target_status: "pending",
      reason: "Recruiter trying to reopen",
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error_code, "ROLE_NOT_AUTHORIZED");

    const allowed = await api("POST", "/api/applications/APPLICATION-0007/transition", {
      actor_role: "owner",
      target_status: "pending",
      reason: "Approved reconsideration",
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.data.transition.transition_id, "TR-05");
    assert.equal(allowed.data.application.status, "pending");
  });

  it("T07: requester withdrawal rejects 'hired' (400) and accepts 'withdrawn' (200)", async () => {
    const bad = await api("POST", "/api/applications/APPLICATION-0018/transition", {
      actor_role: "requester",
      target_status: "closed",
      reason: "hired",
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error_code, "INVALID_REASON_FOR_ROLE");

    const good = await api("POST", "/api/applications/APPLICATION-0018/transition", {
      actor_role: "requester",
      target_status: "closed",
      reason: "withdrawn",
    });
    assert.equal(good.status, 200);
    assert.equal(good.data.application.status, "closed");
  });

  it("Optimistic concurrency guard rejects stale expected_version with 409", async () => {
    const res = await api("POST", "/api/applications/APPLICATION-0011/transition", {
      actor_role: "recruiter",
      target_status: "open",
      reason: "Need more details",
      expected_version: 1, // already updated to version 2 in T01 test
    });
    assert.equal(res.status, 409);
    assert.equal(res.data.error_code, "VERSION_CONFLICT");
  });

  it("POST /api/validation/run returns 8/8 passing cases", async () => {
    const res = await api("POST", "/api/validation/run");
    assert.equal(res.status, 200);
    assert.equal(res.data.total_cases, 8);
    assert.equal(res.data.passed, 8);
    assert.equal(res.data.failed, 0);
    assert.equal(res.data.all_passed, true);
  });
});
