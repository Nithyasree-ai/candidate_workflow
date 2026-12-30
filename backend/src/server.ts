import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { openDatabase, hydrateApplicationRow, DEFAULT_DB_PATH } from "./db.ts";
import {
  ROOT_DIR,
  loadWorkflowPolicy,
  validateApplicationRecord,
  evaluateTransition,
  buildPermissionMatrixGrid,
} from "./workflow.ts";
import {
  executeValidationSuite,
  loadSavedValidationReport,
} from "./validation.ts";

const FRONTEND_DIST = path.join(ROOT_DIR, "frontend", "dist");
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveStaticFrontend(reqPath: string, res: ServerResponse): boolean {
  if (!fs.existsSync(FRONTEND_DIST)) return false;
  const safePath = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
  let filePath = path.join(FRONTEND_DIST, safePath === "/" ? "index.html" : safePath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(FRONTEND_DIST, "index.html");
  }
  if (!fs.existsSync(filePath)) return false;
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

export function createAppServer(options: { dbPath?: string; persistValidation?: boolean } = {}) {
  const db = openDatabase(options.dbPath ?? DEFAULT_DB_PATH);
  const policy = loadWorkflowPolicy();
  const persistValidation = options.persistValidation ?? true;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    try {
      // GET /api/health
      if (method === "GET" && pathname === "/api/health") {
        const count = db.prepare("SELECT COUNT(*) as cnt FROM applications").get() as { cnt: number };
        sendJson(res, 200, {
          status: "ok",
          service: "swynex-candidate-workflow-api",
          dataset_classification: "synthetic-practice-data",
          application_count: count.cnt,
          workflow_version: policy.version,
        });
        return;
      }

      // GET /api/workflow
      if (method === "GET" && pathname === "/api/workflow") {
        sendJson(res, 200, {
          policy,
          matrix_grid: buildPermissionMatrixGrid(policy),
        });
        return;
      }

      // GET /api/applications
      if (method === "GET" && pathname === "/api/applications") {
        const statusFilter = url.searchParams.get("status");
        const reviewerFilter = url.searchParams.get("reviewer_role");
        const roleFilter = url.searchParams.get("role");
        const searchFilter = url.searchParams.get("search")?.trim().toLowerCase();

        const clauses: string[] = [];
        const params: string[] = [];
        if (statusFilter) {
          clauses.push("status = ?");
          params.push(statusFilter);
        }
        if (reviewerFilter) {
          clauses.push("reviewer_role = ?");
          params.push(reviewerFilter);
        }
        if (roleFilter) {
          clauses.push("role = ?");
          params.push(roleFilter);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
        const rows = db
          .prepare(`SELECT * FROM applications ${whereSql} ORDER BY application_id ASC`)
          .all(...params) as Record<string, any>[];

        let items = rows.map((row) => hydrateApplicationRow(row, policy));
        if (searchFilter) {
          items = items.filter(
            (i) =>
              i.application_id.toLowerCase().includes(searchFilter) ||
              i.role.toLowerCase().includes(searchFilter) ||
              i.status.toLowerCase().includes(searchFilter) ||
              i.reviewer_role.toLowerCase().includes(searchFilter) ||
              i.submitted_date.toLowerCase().includes(searchFilter)
          );
        }

        const allRows = db.prepare("SELECT status, reviewer_role, role FROM applications").all() as Record<
          string,
          string
        >[];
        const summary = {
          total: allRows.length,
          by_status: {} as Record<string, number>,
          by_role: {} as Record<string, number>,
          by_reviewer_role: {} as Record<string, number>,
        };
        for (const r of allRows) {
          summary.by_status[r.status] = (summary.by_status[r.status] ?? 0) + 1;
          summary.by_role[r.role] = (summary.by_role[r.role] ?? 0) + 1;
          summary.by_reviewer_role[r.reviewer_role] =
            (summary.by_reviewer_role[r.reviewer_role] ?? 0) + 1;
        }

        sendJson(res, 200, { items, count: items.length, summary });
        return;
      }

      // GET /api/applications/:id
      const appDetailMatch = pathname.match(/^\/api\/applications\/([^/]+)$/);
      if (method === "GET" && appDetailMatch) {
        const appId = decodeURIComponent(appDetailMatch[1]);
        const row = db
          .prepare("SELECT * FROM applications WHERE application_id = ?")
          .get(appId) as Record<string, any> | undefined;
        if (!row) {
          sendJson(res, 404, {
            error_code: "NOT_FOUND",
            detail: `Application '${appId}' was not found.`,
          });
          return;
        }
        const history = db
          .prepare(
            "SELECT * FROM application_status_history WHERE application_id = ? ORDER BY history_id DESC"
          )
          .all(appId);
        sendJson(res, 200, {
          application: hydrateApplicationRow(row, policy),
          audit_history: history,
        });
        return;
      }

      // POST /api/applications
      if (method === "POST" && pathname === "/api/applications") {
        let body: any;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, {
            error_code: "INVALID_JSON",
            detail: "Request body could not be parsed as valid JSON.",
          });
          return;
        }

        const requireStrictIso = Boolean(body?.strict_iso_date);
        const validation = validateApplicationRecord(
          {
            application_id: body?.application_id,
            role: body?.role,
            status: body?.status,
            submitted_date: body?.submitted_date,
            reviewer_role: body?.reviewer_role,
          },
          { requireStrictIsoDate: requireStrictIso },
          policy
        );

        if (!validation.valid) {
          sendJson(res, 400, {
            error_code: validation.issues.some((i) => i.code === "MISSING_REQUIRED_FIELD")
              ? "MISSING_REQUIRED_FIELD"
              : validation.issues[0].code,
            detail: "Application record failed strict validation. No fields were silently replaced.",
            issues: validation.issues,
          });
          return;
        }

        const appId = (body.application_id as string).trim();
        const existing = db
          .prepare("SELECT application_id FROM applications WHERE application_id = ?")
          .get(appId);
        if (existing) {
          sendJson(res, 409, {
            error_code: "DUPLICATE_APPLICATION_ID",
            detail: `Application '${appId}' already exists.`,
          });
          return;
        }

        const now = new Date().toISOString();
        const submittedDate = body.submitted_date as string;
        const isoVal = validation.isoDateValid ? new Date(submittedDate).toISOString() : null;

        db.prepare(`
          INSERT INTO applications (
            application_id,
            raw_role, raw_status, raw_submitted_date, raw_reviewer_role,
            role, status, submitted_date, submitted_date_iso, reviewer_role,
            data_quality_flags, version, dataset_source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `).run(
          appId,
          body.role,
          body.status,
          submittedDate,
          body.reviewer_role,
          body.role,
          body.status,
          submittedDate,
          isoVal,
          body.reviewer_role,
          JSON.stringify(validation.dataQualityFlags),
          "api-created (synthetic)",
          now,
          now
        );

        db.prepare(`
          INSERT INTO application_status_history (
            application_id, previous_status, new_status, actor_role,
            transition_id, action, reason, audit_event, occurred_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          appId,
          body.status,
          body.status,
          body.role,
          "CREATE",
          "create_application",
          "Created via POST /api/applications",
          "application.created",
          now
        );

        const created = db
          .prepare("SELECT * FROM applications WHERE application_id = ?")
          .get(appId) as Record<string, any>;
        sendJson(res, 201, {
          application: hydrateApplicationRow(created, policy),
          warnings: validation.dataQualityFlags,
        });
        return;
      }

      // POST /api/applications/:id/transition (also supports /transitions alias)
      const transMatch = pathname.match(/^\/api\/applications\/([^/]+)\/transitions?$/);
      if (method === "POST" && transMatch) {
        const appId = decodeURIComponent(transMatch[1]);
        const row = db
          .prepare("SELECT * FROM applications WHERE application_id = ?")
          .get(appId) as Record<string, any> | undefined;
        if (!row) {
          sendJson(res, 404, {
            error_code: "NOT_FOUND",
            detail: `Application '${appId}' was not found.`,
          });
          return;
        }

        let body: any;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, {
            error_code: "INVALID_JSON",
            detail: "Request body could not be parsed as valid JSON.",
          });
          return;
        }

        // Optimistic concurrency guard
        if (
          body?.expected_version !== undefined &&
          Number(body.expected_version) !== Number(row.version)
        ) {
          sendJson(res, 409, {
            error_code: "VERSION_CONFLICT",
            detail: `Expected version ${body.expected_version} does not match current version ${row.version}.`,
          });
          return;
        }

        const evalResult = evaluateTransition(
          {
            application_id: row.application_id,
            role: row.role,
            status: row.status,
            submitted_date: row.submitted_date,
            reviewer_role: row.reviewer_role,
          },
          body?.actor_role,
          body?.target_status,
          body?.reason,
          policy
        );

        if (!evalResult.allowed) {
          sendJson(res, evalResult.http_status, evalResult);
          return;
        }

        const now = new Date().toISOString();
        db.exec("BEGIN;");
        try {
          db.prepare(
            "UPDATE applications SET status = ?, version = version + 1, updated_at = ? WHERE application_id = ?"
          ).run(evalResult.current_status, now, appId);

          db.prepare(`
            INSERT INTO application_status_history (
              application_id, previous_status, new_status, actor_role,
              transition_id, action, reason, audit_event, occurred_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            appId,
            evalResult.previous_status,
            evalResult.current_status,
            evalResult.actor_role,
            evalResult.transition_id,
            evalResult.action,
            evalResult.reason ?? null,
            evalResult.audit_event,
            now
          );
          db.exec("COMMIT;");
        } catch (err) {
          db.exec("ROLLBACK;");
          throw err;
        }

        const updated = db
          .prepare("SELECT * FROM applications WHERE application_id = ?")
          .get(appId) as Record<string, any>;
        const history = db
          .prepare(
            "SELECT * FROM application_status_history WHERE application_id = ? ORDER BY history_id DESC"
          )
          .all(appId);

        sendJson(res, 200, {
          transition: evalResult,
          application: hydrateApplicationRow(updated, policy),
          audit_history: history,
        });
        return;
      }

      // GET /api/validation/results
      if (method === "GET" && pathname === "/api/validation/results") {
        const saved = loadSavedValidationReport();
        if (!saved) {
          const fresh = executeValidationSuite({ persist: persistValidation });
          sendJson(res, 200, fresh);
          return;
        }
        sendJson(res, 200, saved);
        return;
      }

      // POST /api/validation/run
      if (method === "POST" && pathname === "/api/validation/run") {
        const report = executeValidationSuite({ persist: persistValidation });
        sendJson(res, 200, report);
        return;
      }

      // Unknown /api route
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error_code: "NOT_FOUND", detail: `Endpoint ${method} ${pathname} not found.` });
        return;
      }

      // Serve built React frontend if available
      if (method === "GET" && serveStaticFrontend(pathname, res)) {
        return;
      }

      sendJson(res, 404, {
        error_code: "FRONTEND_NOT_BUILT",
        detail: "Frontend build not found at frontend/dist/. Run `npm run build` or `npm run dev:frontend`.",
      });
    } catch (err: any) {
      console.error("Server error:", err);
      sendJson(res, 500, {
        error_code: "INTERNAL_SERVER_ERROR",
        detail: err?.message ?? "Unexpected server error",
      });
    }
  });

  server.on("close", () => {
    try {
      db.close();
    } catch {
      // ignore double close
    }
  });

  return { server, db };
}

// Start HTTP server if run directly
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
) {
  const port = Number(process.env.PORT ?? 3001);
  const { server } = createAppServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`Swynex Candidate Workflow API running at http://127.0.0.1:${port}`);
    console.log("Synthetic practice data only — no real credentials or PII.");
  });
}
