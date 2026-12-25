const ACCESS_DENIED_PATTERNS = [
  /access[\s_-]*denied/i,
  /access[\s_-]*forbidden/i,
  /permission[\s_-]*denied/i,
  /not authorized/i,
  /unauthorized/i,
  /you do not have access/i,
  /insufficient privileges/i,
  /\b403\b/,
  /"code"\s*:\s*5\b/,
  /error code[:\s]+5\b/i,
];

export function isAccessDeniedText(text: string): boolean {
  return ACCESS_DENIED_PATTERNS.some((pattern) => pattern.test(text));
}

export function isAccessDeniedResult(stdout: string, stderr: string, exitCode: number): boolean {
  if (exitCode === 0 && !isAccessDeniedText(`${stdout}\n${stderr}`)) {
    return false;
  }
  return isAccessDeniedText(`${stdout}\n${stderr}`);
}
