import { Fragment, useState } from "react";
import { api } from "../api.js";

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ValidationView({ report, onReportUpdated }) {
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState({});

  const runSuite = async () => {
    setRunning(true);
    try {
      const res = await api.runValidation();
      if (res.ok) onReportUpdated(res.data);
    } finally {
      setRunning(false);
    }
  };

  const exportCsv = () => {
    if (!report) return;
    const esc = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = [
      "test_id,test_case,expected,observed,pass_fail,evidence",
      ...report.results.map((r) =>
        [r.test_id, r.test_case, r.expected, r.observed, r.pass_fail, r.evidence].map(esc).join(",")
      ),
    ];
    downloadFile("validation-template.csv", lines.join("\n") + "\n", "text/csv");
  };

  const exportJson = () => {
    if (!report) return;
    downloadFile("validation-run-report.json", JSON.stringify(report, null, 2), "application/json");
  };

  return (
    <div>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Validation Runner &amp; Evidence Export</h2>
            <p className="card-subtitle">
              Executes <code>POST /api/validation/run</code> and persists evidence under{" "}
              <code>validation/validation-template.csv</code> and <code>validation/evidence/</code>.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-sm" onClick={exportCsv} disabled={!report}>
              Export CSV
            </button>
            <button className="btn btn-sm" onClick={exportJson} disabled={!report}>
              Export JSON
            </button>
            <button className="btn btn-primary" onClick={runSuite} disabled={running}>
              {running ? "Running…" : "Run Validation Suite"}
            </button>
          </div>
        </div>

        {report && (
          <div className="kpi-grid" style={{ marginBottom: 0 }}>
            <div className="kpi-card">
              <div className="kpi-label">Suite Status</div>
              <div
                className="kpi-value"
                style={{ color: report.all_passed ? "var(--green)" : "var(--red)" }}
              >
                {report.passed}/{report.total_cases} PASS
              </div>
              <div className="kpi-note">{report.failed} failed</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Raw Input Check</div>
              <div className="kpi-value">{report.data_quality_summary.raw_record_count}</div>
              <div className="kpi-note">
                {report.data_quality_summary.duplicate_application_ids} duplicates
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Non-ISO Dates</div>
              <div className="kpi-value" style={{ color: "var(--amber)" }}>
                {report.data_quality_summary.non_iso_submitted_date_count}
              </div>
              <div className="kpi-note">Flagged verbatim</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">practice-data.csv</div>
              <div className="kpi-value" style={{ fontSize: 16, marginTop: 10 }}>
                {report.data_quality_summary.practice_csv_status}
              </div>
              <div className="kpi-note">Run: {report.executed_at.slice(0, 19)}Z</div>
            </div>
          </div>
        )}
      </div>

      {report && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Expected vs. Observed Results</h2>
              <p className="card-subtitle">
                Includes required cases <code>T01</code> (normal), <code>T02</code> (missing/empty),{" "}
                <code>T03</code> (constraint violation), plus RBAC and data-quality edge cases.
              </p>
            </div>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Test Case</th>
                  <th>Expected</th>
                  <th>Observed</th>
                  <th>Result</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {report.results.map((r) => {
                  const isOpen = Boolean(expanded[r.test_id]);
                  return (
                    <Fragment key={r.test_id}>
                      <tr>
                        <td className="mono" style={{ fontWeight: 700 }}>{r.test_id}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{r.test_case}</div>
                          <div style={{ fontSize: 11.5, color: "var(--text-soft)", marginTop: 2 }}>
                            {r.description}
                          </div>
                        </td>
                        <td style={{ fontSize: 12.5, maxWidth: 260 }}>{r.expected}</td>
                        <td style={{ fontSize: 12.5, maxWidth: 260 }}>{r.observed}</td>
                        <td>
                          <span className={`badge ${r.pass_fail === "PASS" ? "badge-pass" : "badge-fail"}`}>
                            {r.pass_fail}
                          </span>
                        </td>
                        <td>
                          <button
                            className="btn btn-sm"
                            onClick={() =>
                              setExpanded((prev) => ({ ...prev, [r.test_id]: !prev[r.test_id] }))
                            }
                          >
                            {isOpen ? "Hide JSON" : "View JSON"}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr key={`${r.test_id}-raw`}>
                          <td colSpan={6} style={{ background: "var(--surface-muted)" }}>
                            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                              <strong>Evidence pointer:</strong> <code>{r.evidence}</code>
                            </div>
                            <pre className="code-block">{JSON.stringify(r.raw_response, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
