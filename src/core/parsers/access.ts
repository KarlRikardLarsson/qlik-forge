/**
 * Single source of truth for Qlik Cloud and Engine access-denied detection.
 * Patterns use POSIX ERE syntax so both core (JS RegExp) and the generated
 * GitHub deploy workflow (`grep -qiE`) enforce the exact same rules.
 */
const ACCESS_DENIED_ERE_PATTERNS = [
  "access[[:space:]_-]*denied",
  "access[[:space:]_-]*forbidden",
  "permission[[:space:]_-]*denied",
  "not authorized",
  "unauthorized",
  "you do not have access",
  "insufficient privileges",
  "\\b403\\b",
  '"code"[[:space:]]*:[[:space:]]*5\\b',
  "error code[:[:space:]]+5\\b",
] as const;

const ACCESS_DENIED_PATTERNS = ACCESS_DENIED_ERE_PATTERNS.map(
  (pattern) => new RegExp(pattern.replaceAll("[:space:]", "\\s"), "i"),
);

export const ACCESS_DENIED_GREP_PATTERN = ACCESS_DENIED_ERE_PATTERNS.join("|");

export function isAccessDeniedText(text: string): boolean {
  return ACCESS_DENIED_PATTERNS.some((pattern) => pattern.test(text));
}

export function isAccessDeniedResult(stdout: string, stderr: string, _exitCode: number): boolean {
  return isAccessDeniedText(`${stdout}\n${stderr}`);
}
