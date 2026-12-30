export default function MatrixView({ policy, matrixGrid, activeRole }) {
  const roles = Object.keys(policy.roles);
  const states = Object.entries(policy.states);

  return (
    <div>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">State Lifecycle Diagram</h2>
            <p className="card-subtitle">
              Core statuses match <code>mock-input.json</code> verbatim. Highlighted actor:{" "}
              <strong>{activeRole}</strong> (<code>{policy.roles[activeRole]?.canonical_role}</code>)
            </p>
          </div>
          <span className={`badge ${policy.roles[activeRole]?.can_mutate ? "badge-pass" : "badge-danger"}`}>
            {policy.roles[activeRole]?.can_mutate ? "Can mutate allowed transitions" : "Read-only (403 on all mutations)"}
          </span>
        </div>

        <div className="diagram-wrap">
          <svg viewBox="0 0 820 215" width="100%" style={{ minWidth: 640, display: "block" }}>
            <defs>
              <marker id="arrow-ok" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#4f46e5" />
              </marker>
              <marker id="arrow-muted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
              </marker>
              <marker id="arrow-warn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#b45309" />
              </marker>
            </defs>

            {/* Nodes */}
            <rect x="35" y="75" width="175" height="68" rx="12" fill="#eff6ff" stroke="#3b82f6" strokeWidth="2" />
            <text x="122" y="102" textAnchor="middle" fontSize="15" fontWeight="700" fill="#1e3a8a">open</text>
            <text x="122" y="122" textAnchor="middle" fontSize="11.5" fill="#1d4ed8">Submitted (initial)</text>

            <rect x="322" y="75" width="175" height="68" rx="12" fill="#fffbeb" stroke="#d97706" strokeWidth="2" />
            <text x="410" y="102" textAnchor="middle" fontSize="15" fontWeight="700" fill="#92400e">pending</text>
            <text x="410" y="122" textAnchor="middle" fontSize="11.5" fill="#b45309">In Review / Screening</text>

            <rect x="610" y="75" width="175" height="68" rx="12" fill="#ecfdf5" stroke="#059669" strokeWidth="2" />
            <text x="697" y="102" textAnchor="middle" fontSize="15" fontWeight="700" fill="#065f46">closed</text>
            <text x="697" y="122" textAnchor="middle" fontSize="11.5" fill="#047857">Terminal (locked*)</text>

            {/* TR-01: open -> pending */}
            <path d="M 212 96 L 318 96" fill="none" stroke="#4f46e5" strokeWidth="2.2" markerEnd="url(#arrow-ok)" />
            <text x="265" y="84" textAnchor="middle" fontSize="11" fontWeight="600" fill="#4338ca">TR-01: start_review</text>

            {/* TR-03: pending -> open */}
            <path d="M 320 124 L 214 124" fill="none" stroke="#64748b" strokeWidth="1.8" strokeDasharray="5,3" markerEnd="url(#arrow-muted)" />
            <text x="265" y="141" textAnchor="middle" fontSize="10.5" fill="#475569">TR-03: return (reason)</text>

            {/* TR-04: pending -> closed */}
            <path d="M 499 96 L 606 96" fill="none" stroke="#4f46e5" strokeWidth="2.2" markerEnd="url(#arrow-ok)" />
            <text x="553" y="84" textAnchor="middle" fontSize="11" fontWeight="600" fill="#4338ca">TR-04: finalize</text>

            {/* TR-05: closed -> pending */}
            <path d="M 608 124 L 501 124" fill="none" stroke="#b45309" strokeWidth="1.8" strokeDasharray="5,3" markerEnd="url(#arrow-warn)" />
            <text x="553" y="141" textAnchor="middle" fontSize="10.5" fill="#92400e">TR-05: owner reopen</text>

            {/* TR-02: open -> closed */}
            <path d="M 122 73 Q 410 -12 697 73" fill="none" stroke="#4f46e5" strokeWidth="2" markerEnd="url(#arrow-ok)" />
            <text x="410" y="25" textAnchor="middle" fontSize="11" fontWeight="600" fill="#4338ca">
              TR-02: close_from_open [recruiter, owner, requester='withdrawn']
            </text>

            {/* Disallowed closed -> open */}
            <path d="M 697 146 Q 410 218 122 146" fill="none" stroke="#be123c" strokeWidth="1.6" strokeDasharray="4,4" />
            <text x="410" y="198" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#be123c">
              closed → open BLOCKED (409 INVALID_TRANSITION)
            </text>
          </svg>
        </div>

        <div className="ext-states-row">
          {states.map(([key, st]) => (
            <div key={key} className="ext-state-box" style={{ borderStyle: "solid", background: "#fff" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className={`badge badge-${key}`}>{key}</span>
                <span className="mono" style={{ color: "var(--text-soft)" }}>{st.canonical_stage}</span>
              </div>
              <div style={{ marginTop: 6, color: "var(--text-muted)", fontSize: 12 }}>
                {st.description}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">RBAC State-Transition Permission Matrix</h2>
            <p className="card-subtitle">
              Green cells indicate allowed transitions; red cells are enforced rejections returning{" "}
              <code>403</code> or <code>409</code>. Column for active actor{" "}
              <strong>{activeRole}</strong> is highlighted.
            </p>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Transition</th>
                <th>ID / Action</th>
                <th>Reason Guard</th>
                {roles.map((r) => (
                  <th key={r} className={r === activeRole ? "col-highlight" : ""}>
                    <div>{r}</div>
                    <div style={{ fontWeight: 500, textTransform: "none", color: "var(--text-soft)" }}>
                      {policy.roles[r].canonical_role}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrixGrid.map((row) => (
                <tr key={`${row.from_status}-${row.to_status}`}>
                  <td>
                    <span className={`badge badge-${row.from_status}`}>{row.from_status}</span>
                    <span style={{ margin: "0 6px", color: "var(--text-soft)" }}>→</span>
                    <span className={`badge badge-${row.to_status}`}>{row.to_status}</span>
                  </td>
                  <td>
                    {row.transition_id ? (
                      <>
                        <div className="mono" style={{ fontWeight: 700 }}>{row.transition_id}</div>
                        <div style={{ fontSize: 11.5, color: "var(--text-soft)" }}>{row.action}</div>
                      </>
                    ) : (
                      <span className="badge badge-danger">Not defined</span>
                    )}
                  </td>
                  <td style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {row.transition_id
                      ? row.requires_reason
                        ? "Required"
                        : "Optional"
                      : "N/A"}
                  </td>
                  {roles.map((r) => {
                    const cell = row.cells[r];
                    return (
                      <td key={r} className={r === activeRole ? "col-highlight" : ""}>
                        <div className={`matrix-cell ${cell.allowed ? "matrix-allow" : "matrix-deny"}`}>
                          <div style={{ fontWeight: 700 }}>
                            {cell.allowed ? "✓ ALLOW (200)" : `✕ DENY (${cell.http_status})`}
                          </div>
                          <div style={{ fontSize: 11, opacity: 0.9, marginTop: 2 }}>
                            {cell.error_code ? `${cell.error_code}` : cell.reason_hint}
                          </div>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Documented Extended Portal States (Future Expansion)</h2>
            <p className="card-subtitle">
              Outside the strict 3-state enum of <code>mock-input.json</code>; documented separately to keep raw records clean.
            </p>
          </div>
        </div>
        <div className="ext-states-row">
          {policy.extended_portal_states.map((ext) => (
            <div key={ext.status} className="ext-state-box">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="badge badge-accent">{ext.status}</span>
                <span className="mono" style={{ color: "var(--text-soft)" }}>
                  parent: {ext.parent_core_status ?? "pre-submit"}
                </span>
              </div>
              <div style={{ marginTop: 6, color: "var(--text-muted)" }}>{ext.description}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
