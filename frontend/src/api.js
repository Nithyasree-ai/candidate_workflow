const API_BASE = "";

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export const api = {
  getHealth: () => request("/api/health"),
  getWorkflow: () => request("/api/workflow"),
  getApplications: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request(`/api/applications${suffix}`);
  },
  getApplication: (id) => request(`/api/applications/${encodeURIComponent(id)}`),
  createApplication: (payload) =>
    request("/api/applications", { method: "POST", body: payload }),
  transitionApplication: (id, payload) =>
    request(`/api/applications/${encodeURIComponent(id)}/transition`, {
      method: "POST",
      body: payload,
    }),
  getValidationResults: () => request("/api/validation/results"),
  runValidation: () => request("/api/validation/run", { method: "POST" }),
};
