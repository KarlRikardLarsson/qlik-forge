const SECRET_FLAGS = new Set(["--api-key", "--oauth-client-secret"]);

export function redactCliArgs(args: string[]): string[] {
  const redacted: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    redacted.push(arg);
    if (SECRET_FLAGS.has(arg) && index + 1 < args.length) {
      redacted.push("***");
      index += 1;
    }
  }
  return redacted;
}

export function formatRedactedCliInvocation(args: string[]): string {
  return ["qlik", ...redactCliArgs(args)].join(" ");
}

export function redactSecretsInText(text: string, secrets: Iterable<string>): string {
  let next = text;
  for (const secret of secrets) {
    const value = secret.trim();
    if (!value) {
      continue;
    }
    next = next.split(value).join("***");
  }
  return next;
}

export function secretValuesFromArgs(args: string[]): string[] {
  const secrets: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (SECRET_FLAGS.has(args[index] ?? "") && args[index + 1]) {
      secrets.push(args[index + 1] ?? "");
    }
  }
  return secrets;
}
