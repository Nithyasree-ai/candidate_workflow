import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..", "..");
export const MATRIX_PATH = path.join(ROOT_DIR, "workflow", "transition-matrix.json");

export interface RawApplicationInput {
  application_id?: unknown;
  role?: unknown;
  status?: unknown;
  submitted_date?: unknown;
  reviewer_role?: unknown;
}

export interface ValidationIssue {
  code: string;
  field: string;
  detail: string;
}

export interface TransitionRule {
  id: string;
  from_status: string;
  to_status: string;
  action: string;
  allowed_actor_roles: string[];
  requires_reason: boolean;
  allowed_reasons_by_role?: Record<string, string[]>;
  guards: string[];
  audit_event: string;
}

export interface WorkflowPolicy {
  workflow_name: string;
  version: string;
  dataset_classification: string;
  notes: string;
  states: Record<
    string,
    {
      label: string;
      canonical_stage: string;
      description: string;
      is_initial: boolean;
      is_terminal: boolean;
      source_scope: string;
    }
  >;
  extended_portal_states: Array<{
    status: string;
    parent_core_status: string | null;
    description: string;
  }>;
  roles: Record<
    string,
    {
      field_source: "role" | "reviewer_role";
      canonical_role: string;
      description: string;
      can_mutate: boolean;
    }
  >;
  transitions: TransitionRule[];
  error_codes: Record<string, { http_status: number; message: string }>;
}

export interface TransitionEvaluation {
  allowed: boolean;
  http_status: number;
  error_code?: string;
  detail?: string;
  issues?: ValidationIssue[];
  transition_id?: string;
  action?: string;
  previous_status?: string;
  current_status?: string | null;
  actor_role?: string;
  reason?: string | null;
  audit_event?: string;
}

export const REQUIRED_FIELDS = [
  "application_id",
  "role",
  "status",
  "submitted_date",
  "reviewer_role",
] as const;

export const APP_ID_REGEX = /^APPLICATION-[0-9]{4,}$/;

let cachedPolicy: WorkflowPolicy | null = null;

export function loadWorkflowPolicy(): WorkflowPolicy {
  if (!cachedPolicy) {
    cachedPolicy = JSON.parse(fs.readFileSync(MATRIX_PATH, "utf-8")) as WorkflowPolicy;
  }
  return cachedPolicy;
}

export function isValidIsoDateTime(value: string): boolean {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  const isoPattern =
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
  if (!isoPattern.test(trimmed)) return false;
  const parsed = Date.parse(trimmed);
  return !Number.isNaN(parsed);
}

export function getAllowedInitiatorRoles(policy: WorkflowPolicy = loadWorkflowPolicy()): string[] {
  return Object.entries(policy.roles)
    .filter(([, meta]) => meta.field_source === "role")
    .map(([key]) => key);
}

export function getAllowedReviewerRoles(policy: WorkflowPolicy = loadWorkflowPolicy()): string[] {
  return Object.entries(policy.roles)
    .filter(([, meta]) => meta.field_source === "reviewer_role")
    .map(([key]) => key);
}

export function getAllowedStatuses(policy: WorkflowPolicy = loadWorkflowPolicy()): string[] {
  return Object.keys(policy.states);
}

export function getAllActorRoles(policy: WorkflowPolicy = loadWorkflowPolicy()): string[] {
  return Object.keys(policy.roles);
}

/**
 * Validates raw record fields strictly without mutating or imputing missing values.
 * Note: Non-ISO placeholder strings like "Submitted Date 1" are reported as warnings/flags
 * (not fatal errors) when ingesting supplied mock-input.json records, while empty/null
 * or missing submitted_date IS strictly rejected.
 */
export function validateApplicationRecord(
  input: RawApplicationInput,
  options: { requireStrictIsoDate?: boolean } = {},
  policy: WorkflowPolicy = loadWorkflowPolicy()
): { valid: boolean; issues: ValidationIssue[]; dataQualityFlags: string[]; isoDateValid: boolean } {
  const issues: ValidationIssue[] = [];
  const dataQualityFlags: string[] = [];

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      valid: false,
      issues: [
        {
          code: "INVALID_PAYLOAD",
          field: "body",
          detail: "Request body must be a JSON object.",
        },
      ],
      dataQualityFlags,
      isoDateValid: false,
    };
  }

  for (const field of REQUIRED_FIELDS) {
    const val = input[field];
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      issues.push({
        code: "MISSING_REQUIRED_FIELD",
        field,
        detail: `Field '${field}' is required and cannot be null, missing, or empty.`,
      });
    } else if (typeof val !== "string") {
      issues.push({
        code: "INVALID_FIELD_TYPE",
        field,
        detail: `Field '${field}' must be a string (received ${typeof val}).`,
      });
    }
  }

  const appId = typeof input.application_id === "string" ? input.application_id.trim() : "";
  if (appId && !APP_ID_REGEX.test(appId)) {
    issues.push({
      code: "INVALID_APPLICATION_ID",
      field: "application_id",
      detail: `'${appId}' does not match required format ^APPLICATION-[0-9]{4,}$.`,
    });
  }

  const role = typeof input.role === "string" ? input.role.trim() : "";
  const validRoles = getAllowedInitiatorRoles(policy);
  if (role && !validRoles.includes(role)) {
    issues.push({
      code: "INVALID_ROLE",
      field: "role",
      detail: `Role '${role}' is not valid. Allowed values: ${validRoles.join(", ")}.`,
    });
  }

  const status = typeof input.status === "string" ? input.status.trim() : "";
  const validStatuses = getAllowedStatuses(policy);
  if (status && !validStatuses.includes(status)) {
    issues.push({
      code: "INVALID_STATUS",
      field: "status",
      detail: `Status '${status}' is not valid. Allowed values: ${validStatuses.join(", ")}.`,
    });
  }

  const reviewerRole = typeof input.reviewer_role === "string" ? input.reviewer_role.trim() : "";
  const validReviewerRoles = getAllowedReviewerRoles(policy);
  if (reviewerRole && !validReviewerRoles.includes(reviewerRole)) {
    issues.push({
      code: "INVALID_ROLE",
      field: "reviewer_role",
      detail: `Reviewer role '${reviewerRole}' is not valid. Allowed values: ${validReviewerRoles.join(", ")}.`,
    });
  }

  const submittedDate = typeof input.submitted_date === "string" ? input.submitted_date : "";
  const isoDateValid = submittedDate.trim() !== "" && isValidIsoDateTime(submittedDate);
  if (submittedDate.trim() !== "" && !isoDateValid) {
    dataQualityFlags.push("NON_ISO_SUBMITTED_DATE");
    if (options.requireStrictIsoDate) {
      issues.push({
        code: "INVALID_SUBMITTED_DATE_FORMAT",
        field: "submitted_date",
        detail: `'${submittedDate}' is not a valid ISO 8601 date or date-time.`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    dataQualityFlags,
    isoDateValid,
  };
}

export function getAllowedNextStatuses(
  currentStatus: string,
  actorRole: string,
  policy: WorkflowPolicy = loadWorkflowPolicy()
): string[] {
  return policy.transitions
    .filter((tr) => tr.from_status === currentStatus && tr.allowed_actor_roles.includes(actorRole))
    .map((tr) => tr.to_status);
}

/**
 * Evaluates a transition request against RBAC and state-machine guards.
 * Pure function: never mutates the passed record.
 */
export function evaluateTransition(
  record: RawApplicationInput,
  actorRole: unknown,
  targetStatus: unknown,
  reason: unknown,
  policy: WorkflowPolicy = loadWorkflowPolicy()
): TransitionEvaluation {
  const errors = policy.error_codes;
  const validation = validateApplicationRecord(record, {}, policy);
  if (!validation.valid) {
    const hasMissing = validation.issues.some((i) => i.code === "MISSING_REQUIRED_FIELD");
    const code = hasMissing ? "MISSING_REQUIRED_FIELD" : validation.issues[0].code;
    return {
      allowed: false,
      http_status: errors[code]?.http_status ?? 400,
      error_code: code,
      current_status: typeof record?.status === "string" ? record.status : null,
      issues: validation.issues,
      detail: validation.issues.map((i) => i.detail).join(" "),
    };
  }

  if (typeof actorRole !== "string" || !actorRole.trim()) {
    return {
      allowed: false,
      http_status: 400,
      error_code: "MISSING_REQUIRED_FIELD",
      current_status: record.status as string,
      detail: "Field 'actor_role' is required.",
    };
  }

  if (typeof targetStatus !== "string" || !targetStatus.trim()) {
    return {
      allowed: false,
      http_status: 400,
      error_code: "MISSING_REQUIRED_FIELD",
      current_status: record.status as string,
      detail: "Field 'target_status' is required.",
    };
  }

  const cleanActor = actorRole.trim();
  const cleanTarget = targetStatus.trim();
  const currentStatus = (record.status as string).trim();

  if (!(cleanActor in policy.roles)) {
    return {
      allowed: false,
      http_status: errors.INVALID_ROLE.http_status,
      error_code: "INVALID_ROLE",
      current_status: currentStatus,
      detail: `Unknown actor_role '${cleanActor}'. Allowed: ${Object.keys(policy.roles).join(", ")}.`,
    };
  }

  if (!(cleanTarget in policy.states)) {
    return {
      allowed: false,
      http_status: errors.INVALID_STATUS.http_status,
      error_code: "INVALID_STATUS",
      current_status: currentStatus,
      detail: `Unknown target_status '${cleanTarget}'. Allowed: ${Object.keys(policy.states).join(", ")}.`,
    };
  }

  // Rule 2: Read-only viewer cannot mutate any application state
  if (!policy.roles[cleanActor].can_mutate) {
    return {
      allowed: false,
      http_status: errors.VIEWER_READ_ONLY.http_status,
      error_code: "VIEWER_READ_ONLY",
      current_status: currentStatus,
      detail: `Role '${cleanActor}' is read-only and cannot perform state transitions.`,
    };
  }

  // Rule 3: No-op self-transition check
  if (currentStatus === cleanTarget) {
    return {
      allowed: false,
      http_status: errors.NO_OP_TRANSITION.http_status,
      error_code: "NO_OP_TRANSITION",
      current_status: currentStatus,
      detail: `Application is already in status '${currentStatus}'.`,
    };
  }

  // Rule 4: Transition must exist in matrix
  const transition = policy.transitions.find(
    (tr) => tr.from_status === currentStatus && tr.to_status === cleanTarget
  );
  if (!transition) {
    return {
      allowed: false,
      http_status: errors.INVALID_TRANSITION.http_status,
      error_code: "INVALID_TRANSITION",
      current_status: currentStatus,
      detail: `Transition '${currentStatus}' -> '${cleanTarget}' is not allowed from '${currentStatus}'.`,
    };
  }

  // Rule 5: Actor role authorization
  if (!transition.allowed_actor_roles.includes(cleanActor)) {
    return {
      allowed: false,
      http_status: errors.ROLE_NOT_AUTHORIZED.http_status,
      error_code: "ROLE_NOT_AUTHORIZED",
      current_status: currentStatus,
      detail: `Role '${cleanActor}' is not authorized for ${transition.id} (${currentStatus} -> ${cleanTarget}). Allowed roles: ${transition.allowed_actor_roles.join(", ")}.`,
    };
  }

  // Rule 6: Reason guard
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  if (transition.requires_reason && !cleanReason) {
    return {
      allowed: false,
      http_status: errors.MISSING_REASON.http_status,
      error_code: "MISSING_REASON",
      current_status: currentStatus,
      detail: `Transition ${transition.id} (${currentStatus} -> ${cleanTarget}) requires a non-empty reason.`,
    };
  }

  const allowedReasons = transition.allowed_reasons_by_role?.[cleanActor];
  if (allowedReasons && !allowedReasons.includes(cleanReason)) {
    return {
      allowed: false,
      http_status: errors.INVALID_REASON_FOR_ROLE.http_status,
      error_code: "INVALID_REASON_FOR_ROLE",
      current_status: currentStatus,
      detail: `Reason '${cleanReason}' is not permitted for role '${cleanActor}'. Allowed: ${allowedReasons.join(", ")}.`,
    };
  }

  return {
    allowed: true,
    http_status: 200,
    transition_id: transition.id,
    action: transition.action,
    previous_status: currentStatus,
    current_status: cleanTarget,
    actor_role: cleanActor,
    reason: cleanReason || null,
    audit_event: transition.audit_event,
  };
}

/**
 * Builds the full permission matrix grid across all (from_status -> to_status) pairs x roles.
 */
export function buildPermissionMatrixGrid(policy: WorkflowPolicy = loadWorkflowPolicy()) {
  const statuses = getAllowedStatuses(policy);
  const roles = getAllActorRoles(policy);
  const rows: Array<{
    from_status: string;
    to_status: string;
    transition_id: string | null;
    action: string | null;
    requires_reason: boolean;
    cells: Record<
      string,
      {
        allowed: boolean;
        http_status: number;
        error_code: string | null;
        allowed_reasons: string[] | null;
        reason_hint: string;
      }
    >;
  }> = [];

  for (const fromStatus of statuses) {
    for (const toStatus of statuses) {
      if (fromStatus === toStatus) continue;
      const tr = policy.transitions.find(
        (t) => t.from_status === fromStatus && t.to_status === toStatus
      );
      const cells: Record<string, any> = {};
      for (const role of roles) {
        if (!policy.roles[role].can_mutate) {
          cells[role] = {
            allowed: false,
            http_status: 403,
            error_code: "VIEWER_READ_ONLY",
            allowed_reasons: null,
            reason_hint: "Read-only role",
          };
        } else if (!tr) {
          cells[role] = {
            allowed: false,
            http_status: 409,
            error_code: "INVALID_TRANSITION",
            allowed_reasons: null,
            reason_hint: "Transition disallowed",
          };
        } else if (!tr.allowed_actor_roles.includes(role)) {
          cells[role] = {
            allowed: false,
            http_status: 403,
            error_code: "ROLE_NOT_AUTHORIZED",
            allowed_reasons: null,
            reason_hint: `Only: ${tr.allowed_actor_roles.join(", ")}`,
          };
        } else {
          const allowedReasons = tr.allowed_reasons_by_role?.[role] ?? null;
          cells[role] = {
            allowed: true,
            http_status: 200,
            error_code: null,
            allowed_reasons: allowedReasons,
            reason_hint: allowedReasons
              ? `Reason: ${allowedReasons.join(" | ")}`
              : tr.requires_reason
                ? "Reason required"
                : "Reason optional",
          };
        }
      }
      rows.push({
        from_status: fromStatus,
        to_status: toStatus,
        transition_id: tr?.id ?? null,
        action: tr?.action ?? null,
        requires_reason: tr?.requires_reason ?? false,
        cells,
      });
    }
  }
  return rows;
}
