export function normalizeTenantUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Tenant URL is required.");
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("Tenant URL is not valid.");
  }

  if (!parsed.hostname) {
    throw new Error("Tenant URL must include a hostname.");
  }

  const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, "");
  return normalized;
}

export function defaultContextNameFromTenantUrl(input: string): string {
  const normalized = normalizeTenantUrl(input);
  const hostname = new URL(normalized).hostname;
  const tenant = hostname.split(".")[0] ?? "tenant";
  const cleaned = tenant
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "tenant";
}

export function normalizeContextName(input: string): string {
  const name = input.trim();
  if (!name) {
    throw new Error("Context name is required.");
  }
  if (!/^[A-Za-z0-9._@-]+$/.test(name)) {
    throw new Error("Context name may contain letters, numbers, dots, underscores, @, and hyphens.");
  }
  return name;
}
