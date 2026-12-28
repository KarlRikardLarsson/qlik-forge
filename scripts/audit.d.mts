export interface AuditAdvisory {
  dependency: string;
  severity: string;
  url: string;
  title: string;
}

export interface AuditEvaluation {
  ok: boolean;
  blocked: AuditAdvisory[];
  staleAllowlist: string[];
}

export const ALLOWED_ADVISORIES: Readonly<Record<string, string>>;

export function evaluateAuditReport(
  report: unknown,
  allowlist?: Readonly<Record<string, string>>,
): AuditEvaluation;
