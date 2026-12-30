import { useMemo, useState } from "react";
import { api } from "../api.js";

const EMPTY_FORM = {
  application_id: "APPLICATION-0025",
  role: "requester",
  status: "open",
  submitted_date: "2026-12-30T10:00:00Z",
  reviewer_role: "recruiter",
  strict_iso_date: false,
};

export default function ApplicationsView({ policy, appsPayload, activeRole, refreshApplications }) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [reviewerFilter, setReviewerFilter] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [reason, setReason] = useState("");
  const [transitionFeedback, setTransitionFeedback] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [createResult, setCreateResult] = useState(null);

  const items = useMemo(() => {
    return (appsPayload.items ?? []).filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (reviewerFilter && item.reviewer_role !== reviewerFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${item.application_id} ${item.role} ${item.status} ${item.reviewer_role} ${item.submitted_date}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [appsPayload.items, search, statusFilter, reviewerFilter]);

  const nonIsoCount = useMemo(
    () => (appsPayload.items ?? []).filter((i) => !i.submitted_date_is_iso).length,
    [appsPayload.items]
  );

  const openDetail = async (id) => {
    setSelectedId(id);
    setTransitionFeedback(null);
    setReason("");
    setDetailLoading(true);
    const res = await api.getApplication(id);
    if (res.ok) setDetailData(res.data);
    setDetailLoading(false);
  };

  const handleTransition = async (targetStatus) => {
    if (!detailData) return;
    setTransitionFeedback(null);
    const app = detailData.application;
    const res = await api.transitionApplication(app.application_id, {
      actor_role: activeRole,
      target_status: targetStatus,
      reason,
      expected_version: app.version,
    });
    if (res.ok) {
      setDetailData({
        application: res.data.application,
        audit_history: res.data.audit_history,
      });
      setTransitionFeedback({
        type: "success",
        title: `200 OK · ${res.data.transition.transition_id} (${res.data.transition.previous_status} → ${res.data.transition.current_status})`,
        detail: `audit_event=${res.data.transition.audit_event}`,
        raw: res.data.transition,
      });
      setReason("");
      await refreshApplications();
    } else {
      setTransitionFeedback({
        type: "error",
        title: `${res.status} · ${res.data.error_code ?? "TRANSITION_BLOCKED"}`,
        detail: res.data.detail ?? "Transition denied by workflow policy.",
        raw: res.data,
      });
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setCreateResult(null);
    const res = await api.createApplication(form);
    if (res.ok) {
      setCreateResult({ type: "success", status: res.status, data: res.data });
      await refreshApplications();
    } else {
      setCreateResult({ type: "error", status: res.status, data: res.data });
    }
  };

  const summary = appsPayload.summary;
  const allStatuses = Object.keys(policy.states);

  const getTransitionCheckForActiveRole = (app, targetStatus) => {
    const tr = policy.transitions.find(
      (t) => t.from_status === app.status && t.to_status === targetStatus
    );
    if (!policy.roles[activeRole]?.can_mutate) {
      return { allowed: false, code: "403 VIEWER_READ_ONLY", note: "viewer role is strictly read-only" };
    }
    if (!tr) {
      return { allowed: false, code: "409 INVALID_TRANSITION", note: `No transition defined from ${app.status} → ${targetStatus}` };
    }
    if (!tr.allowed_actor_roles.includes(activeRole)) {
      return {
        allowed: false,
        code: "403 ROLE_NOT_AUTHORIZED",
        note: `Allowed roles: ${tr.allowed_actor_roles.join(", ")}`,
      };
    }
    const allowedReasons = tr.allowed_reasons_by_role?.[activeRole];
    return {
      allowed: true,
      code: tr.id,
      note: allowedReasons
        ? `Requires reason: ${allowedReasons.join(" | ")}`
        : tr.requires_reason
          ? "Requires non-empty reason"
          : "Reason optional",
    };
  };

  return (
    <div>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Records</div>
          <div className="kpi-value">{summary?.total ?? 0}</div>
          <div className="kpi-note">Seeded from mock-input.json</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Open</div>
          <div className="kpi-value" style={{ color: "var(--blue)" }}>{summary?.by_status?.open ?? 0}</div>
          <div className="kpi-note">Awaiting initial triage</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Pending</div>
          <div className="kpi-value" style={{ color: "var(--amber)" }}>{summary?.by_status?.pending ?? 0}</div>
          <div className="kpi-note">Under active review</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Closed</div>
          <div className="kpi-value" style={{ color: "var(--green)" }}>{summary?.by_status?.closed ?? 0}</div>
          <div className="kpi-note">Terminal (owner reopen only)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Non-ISO Dates Flagged</div>
          <div className="kpi-value" style={{ color: "var(--amber)" }}>{nonIsoCount}</div>
          <div className="kpi-note">Preserved verbatim (not mutated)</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Applications Workspace</h2>
            <p className="card-subtitle">
              Click any row to compare <strong>Original Snapshot</strong> vs.{" "}
              <strong>Working State</strong>, inspect audit logs, and test role-gated transitions as{" "}
              <strong>{activeRole}</strong>.
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => {
              setForm(EMPTY_FORM);
              setCreateResult(null);
              setShowCreateModal(true);
            }}
          >
            + New Application
          </button>
        </div>

        <div className="filters-bar">
          <input
            className="input"
            placeholder="Search ID, role, status, date…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ minWidth: 230 }}
          />
          <select className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="open">open</option>
            <option value="pending">pending</option>
            <option value="closed">closed</option>
          </select>
          <select className="select" value={reviewerFilter} onChange={(e) => setReviewerFilter(e.target.value)}>
            <option value="">All reviewer roles</option>
            <option value="recruiter">recruiter</option>
            <option value="viewer">viewer</option>
          </select>
          <span style={{ fontSize: 12, color: "var(--text-soft)", marginLeft: "auto" }}>
            Showing {items.length} of {appsPayload.items?.length ?? 0}
          </span>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>application_id</th>
                <th>role (canonical)</th>
                <th>status</th>
                <th>submitted_date (raw)</th>
                <th>reviewer_role</th>
                <th>Next for {activeRole}</th>
                <th>Flags / State</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const nextForRole = item.allowed_next_by_role?.[activeRole] ?? [];
                return (
                  <tr
                    key={item.application_id}
                    className="clickable"
                    onClick={() => openDetail(item.application_id)}
                  >
                    <td className="mono" style={{ fontWeight: 700 }}>{item.application_id}</td>
                    <td>
                      <span className="mono">{item.role}</span>{" "}
                      <span style={{ color: "var(--text-soft)", fontSize: 11.5 }}>
                        ({item.canonical_actor_role})
                      </span>
                    </td>
                    <td>
                      <span className={`badge badge-${item.status}`}>{item.status}</span>
                      {item.has_mutated && (
                        <div style={{ fontSize: 10.5, color: "var(--accent)", marginTop: 2 }}>
                          was: {item.original.status}
                        </div>
                      )}
                    </td>
                    <td className="mono">{item.submitted_date}</td>
                    <td>
                      <span className={`badge ${item.reviewer_role === "viewer" ? "badge-neutral" : "badge-accent"}`}>
                        {item.reviewer_role}
                      </span>
                    </td>
                    <td>
                      {nextForRole.length > 0 ? (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {nextForRole.map((ns) => (
                            <span key={ns} className={`badge badge-${ns}`}>→ {ns}</span>
                          ))}
                        </div>
                      ) : (
                        <span className="badge badge-danger">blocked</span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {item.data_quality_flags.map((f) => (
                          <span key={f} className="badge badge-warn">{f}</span>
                        ))}
                        {item.has_mutated && <span className="badge badge-accent">v{item.version}</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Slide-over Detail Drawer */}
      {selectedId && (
        <div className="overlay" onClick={() => setSelectedId(null)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>{selectedId}</div>
                <div style={{ fontSize: 12, color: "var(--text-soft)" }}>
                  Original vs. Working State &amp; Role-Gated Transitions
                </div>
              </div>
              <button className="btn btn-sm" onClick={() => setSelectedId(null)}>Close</button>
            </div>

            <div className="drawer-body">
              {detailLoading || !detailData ? (
                <div>Loading details…</div>
              ) : (
                <>
                  <div className="diff-grid">
                    <div className="diff-box">
                      <h4>Original Snapshot (Immutable)</h4>
                      {Object.entries(detailData.application.original).map(([k, v]) => (
                        <div key={k} className="kv-row">
                          <span className="kv-key mono">{k}</span>
                          <span className="mono" style={{ fontWeight: 600 }}>{String(v)}</span>
                        </div>
                      ))}
                    </div>
                    <div className="diff-box" style={{ background: "#fff" }}>
                      <h4>Working State (v{detailData.application.version})</h4>
                      <div className="kv-row">
                        <span className="kv-key mono">application_id</span>
                        <span className="mono" style={{ fontWeight: 600 }}>
                          {detailData.application.application_id}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key mono">role</span>
                        <span className="mono">{detailData.application.role}</span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key mono">status</span>
                        <span className={`badge badge-${detailData.application.status}`}>
                          {detailData.application.status}
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key mono">submitted_date</span>
                        <span className="mono">{detailData.application.submitted_date}</span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-key mono">reviewer_role</span>
                        <span className="mono">{detailData.application.reviewer_role}</span>
                      </div>
                    </div>
                  </div>

                  {detailData.application.data_quality_flags.length > 0 && (
                    <div className="alert alert-info">
                      <strong>Data quality flags (preserved verbatim):</strong>{" "}
                      {detailData.application.data_quality_flags.join(", ")} —{" "}
                      <code>data-dictionary.csv</code> expects ISO date/time, so this record is flagged without silently replacing{" "}
                      <code>&quot;{detailData.application.submitted_date}&quot;</code>.
                    </div>
                  )}

                  <div className="transition-panel">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong>Transition Controls</strong>
                      <span className="badge badge-accent">Acting as: {activeRole}</span>
                    </div>

                    <div className="form-field" style={{ marginTop: 10 }}>
                      <label htmlFor="transition-reason">Transition Reason (required for TR-02..TR-05)</label>
                      <input
                        id="transition-reason"
                        className="input"
                        placeholder={
                          activeRole === "requester"
                            ? "Must be 'withdrawn' for requester closure"
                            : "e.g., Screening completed, hired, rejected, withdrawn"
                        }
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </div>

                    <div className="transition-actions">
                      {allStatuses
                        .filter((s) => s !== detailData.application.status)
                        .map((target) => {
                          const check = getTransitionCheckForActiveRole(detailData.application, target);
                          return (
                            <div key={target} className="action-card">
                              <div>
                                <div style={{ fontWeight: 600 }}>
                                  <span className={`badge badge-${detailData.application.status}`}>
                                    {detailData.application.status}
                                  </span>{" "}
                                  →{" "}
                                  <span className={`badge badge-${target}`}>{target}</span>{" "}
                                  <span className="mono" style={{ fontSize: 11, color: "var(--text-soft)" }}>
                                    {check.code}
                                  </span>
                                </div>
                                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                                  {check.note}
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 6 }}>
                                {check.allowed ? (
                                  <button
                                    className="btn btn-primary btn-sm"
                                    onClick={() => handleTransition(target)}
                                  >
                                    Execute
                                  </button>
                                ) : (
                                  <>
                                    <button className="btn btn-sm" disabled title={check.note}>
                                      Disabled
                                    </button>
                                    <button
                                      className="btn btn-danger-outline btn-sm"
                                      title="Send request anyway to verify backend enforces 403/409"
                                      onClick={() => handleTransition(target)}
                                    >
                                      Test API Block
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>

                    {transitionFeedback && (
                      <div
                        className={`alert ${transitionFeedback.type === "success" ? "alert-success" : "alert-error"}`}
                        style={{ marginTop: 12, marginBottom: 0 }}
                      >
                        <strong>{transitionFeedback.title}</strong>
                        <div>{transitionFeedback.detail}</div>
                        <pre className="code-block">{JSON.stringify(transitionFeedback.raw, null, 2)}</pre>
                      </div>
                    )}
                  </div>

                  <div>
                    <h4 style={{ margin: "0 0 8px", fontSize: 13 }}>
                      Audit History ({detailData.audit_history.length})
                    </h4>
                    <div className="audit-list">
                      {detailData.audit_history.map((h) => (
                        <div key={h.history_id} className="audit-item">
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <strong>
                              {h.transition_id}: {h.previous_status} → {h.new_status}
                            </strong>
                            <span className="mono" style={{ color: "var(--text-soft)", fontSize: 11 }}>
                              {h.actor_role}
                            </span>
                          </div>
                          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                            {h.audit_event} {h.reason ? `· "${h.reason}"` : ""}
                          </div>
                          <div className="mono" style={{ color: "var(--text-soft)", fontSize: 10.5, marginTop: 2 }}>
                            {h.occurred_at}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Application Modal */}
      {showCreateModal && (
        <div className="overlay overlay-center" onClick={() => setShowCreateModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Create Synthetic Application</h3>
              <button className="btn btn-sm" onClick={() => setShowCreateModal(false)}>Close</button>
            </div>
            <p className="card-subtitle">
              Tests strict <code>POST /api/applications</code> validation (empty/null fields rejected with HTTP 400).
            </p>

            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setForm({
                    application_id: "",
                    role: "requester",
                    status: "open",
                    submitted_date: "",
                    reviewer_role: "recruiter",
                    strict_iso_date: false,
                  })
                }
              >
                Load Empty-Input Case (400)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setForm(EMPTY_FORM)}
              >
                Load Valid Case (201)
              </button>
            </div>

            <form className="form-grid" onSubmit={handleCreate}>
              <div className="form-field">
                <label>application_id (text, e.g. APPLICATION-0025)</label>
                <input
                  className="input mono"
                  value={form.application_id}
                  onChange={(e) => setForm({ ...form, application_id: e.target.value })}
                />
              </div>
              <div className="form-field">
                <label>role</label>
                <select
                  className="select"
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value })}
                >
                  <option value="requester">requester (candidate)</option>
                  <option value="agent">agent (coordinator)</option>
                  <option value="owner">owner (hiring_manager)</option>
                </select>
              </div>
              <div className="form-field">
                <label>status</label>
                <select
                  className="select"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  <option value="open">open</option>
                  <option value="pending">pending</option>
                  <option value="closed">closed</option>
                </select>
              </div>
              <div className="form-field">
                <label>submitted_date (ISO date/time expected; placeholders flagged)</label>
                <input
                  className="input mono"
                  value={form.submitted_date}
                  onChange={(e) => setForm({ ...form, submitted_date: e.target.value })}
                />
              </div>
              <div className="form-field">
                <label>reviewer_role</label>
                <select
                  className="select"
                  value={form.reviewer_role}
                  onChange={(e) => setForm({ ...form, reviewer_role: e.target.value })}
                >
                  <option value="recruiter">recruiter</option>
                  <option value="viewer">viewer (read-only)</option>
                </select>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={form.strict_iso_date}
                  onChange={(e) => setForm({ ...form, strict_iso_date: e.target.checked })}
                />
                Enforce strict ISO date-time rejection (reject placeholder strings)
              </label>

              <button type="submit" className="btn btn-primary">Submit to POST /api/applications</button>
            </form>

            {createResult && (
              <div className={`alert ${createResult.type === "success" ? "alert-success" : "alert-error"}`}>
                <strong>HTTP {createResult.status}</strong>
                <pre className="code-block">{JSON.stringify(createResult.data, null, 2)}</pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
