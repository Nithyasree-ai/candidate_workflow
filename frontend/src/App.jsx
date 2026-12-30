import { useEffect, useState } from "react";
import { api } from "./api.js";
import MatrixView from "./components/MatrixView.jsx";
import ApplicationsView from "./components/ApplicationsView.jsx";
import ValidationView from "./components/ValidationView.jsx";

const ACTOR_OPTIONS = [
  { value: "recruiter", label: "recruiter (reviewer)" },
  { value: "owner", label: "owner (hiring_manager)" },
  { value: "agent", label: "agent (coordinator)" },
  { value: "requester", label: "requester (candidate)" },
  { value: "viewer", label: "viewer (read-only)" },
];

export default function App() {
  const [tab, setTab] = useState("matrix");
  const [activeRole, setActiveRole] = useState("recruiter");
  const [workflowData, setWorkflowData] = useState(null);
  const [appsPayload, setAppsPayload] = useState({ items: [], count: 0, summary: null });
  const [validationReport, setValidationReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [wf, apps, val] = await Promise.all([
        api.getWorkflow(),
        api.getApplications(),
        api.getValidationResults(),
      ]);
      if (!wf.ok) throw new Error(wf.data?.detail ?? "Failed to load workflow policy");
      setWorkflowData(wf.data);
      if (apps.ok) setAppsPayload(apps.data);
      if (val.ok) setValidationReport(val.data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const refreshApplications = async (filters = {}) => {
    const res = await api.getApplications(filters);
    if (res.ok) setAppsPayload(res.data);
  };

  useEffect(() => {
    loadAll();
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">SW</div>
            <div>
              <h1>Candidate Workflow &amp; Schema Studio</h1>
              <div className="brand-sub">
                Swynex Technologies Internship · Curriculum V2 / Task 01
              </div>
            </div>
          </div>

          <div className="topbar-controls">
            <span className="badge badge-warn">Synthetic Data · Local Sandbox</span>
            <div className="role-switcher" title="Simulate how each role sees and mutates workflow transitions">
              <label htmlFor="actor-role-select">Active Actor:</label>
              <select
                id="actor-role-select"
                value={activeRole}
                onChange={(e) => setActiveRole(e.target.value)}
              >
                {ACTOR_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <nav className="nav-bar" aria-label="Primary">
          <button
            className={`nav-tab ${tab === "matrix" ? "active" : ""}`}
            onClick={() => setTab("matrix")}
          >
            Workflow Matrix
          </button>
          <button
            className={`nav-tab ${tab === "applications" ? "active" : ""}`}
            onClick={() => setTab("applications")}
          >
            Applications ({appsPayload.summary?.total ?? appsPayload.count ?? 0})
          </button>
          <button
            className={`nav-tab ${tab === "validation" ? "active" : ""}`}
            onClick={() => setTab("validation")}
          >
            Validation Runner
            {validationReport && (
              <span
                className={`badge ${validationReport.all_passed ? "badge-pass" : "badge-fail"}`}
                style={{ marginLeft: 8 }}
              >
                {validationReport.passed}/{validationReport.total_cases}
              </span>
            )}
          </button>
        </nav>
      </header>

      <main className="main-container">
        {error && (
          <div className="alert alert-error">
            <strong>API Error:</strong> {error}. Make sure the backend is running on port 3001.
          </div>
        )}

        {loading && !workflowData ? (
          <div className="card">Loading workflow policy, applications, and validation suite…</div>
        ) : (
          <>
            {tab === "matrix" && workflowData && (
              <MatrixView
                policy={workflowData.policy}
                matrixGrid={workflowData.matrix_grid}
                activeRole={activeRole}
              />
            )}

            {tab === "applications" && workflowData && (
              <ApplicationsView
                policy={workflowData.policy}
                appsPayload={appsPayload}
                activeRole={activeRole}
                refreshApplications={refreshApplications}
              />
            )}

            {tab === "validation" && (
              <ValidationView
                report={validationReport}
                onReportUpdated={setValidationReport}
              />
            )}
          </>
        )}
      </main>

      <footer className="footer">
        <span>Immutable source: <code>data/raw/mock-input.json</code> · Working copy: <code>data/working/</code></span>
        <span>Zero credentials · Synthetic local practice environment</span>
      </footer>
    </div>
  );
}
