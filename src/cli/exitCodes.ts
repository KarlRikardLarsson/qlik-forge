export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  DIRTY_GIT: 3,
  ACCESS_DENIED: 4,
  STRAY_APP: 5,
  FORBIDDEN_FILE: 6,
  UNLICENSED: 7,
  CLI_NOT_FOUND: 8,
  SANDBOX_SPACE: 9,
  CLOUD_CHANGED: 10,
  CHECK_FAILED: 11,
  APPROVAL_REQUIRED: 12,
  TENANT_MISMATCH: 13,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
