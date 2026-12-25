export interface ScriptSecret {
  /** Counted from 1. */
  line: number;
  /** What was matched, such as a variable name. Never the secret itself. */
  name: string;
}

/** Put this in a comment on the line to accept it. */
export const IGNORE_MARKER = "qlik-forge-ignore";

const NAMED_VALUE =
  /([\w.-]*(?:password|passwd|pwd|secret|api[_-]?key|token)\d*)["']?(\s*=\s*|\s*:\s*|\s+is\s+)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;,'"()&]+))/gi;
const URL_LOGIN = /(?<!lib):\/\/[^\s/:@'"\]]+:([^\s/@'"\]]+)@/gi;
const BEARER = /\bBearer\s+([\w.~+/-]{16,})/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** Expanded at reload, or a stand-in such as *** or <password>. */
const NOT_A_SECRET = /\$\(|^[*x.]+$|^<.*>$/i;

/** Lines that seem to hold a password or key. Comments count too, because git keeps them. */
export function findScriptSecrets(script: string): ScriptSecret[] {
  return script.split(/\r?\n/).flatMap((text, index) => {
    const name = text.includes(IGNORE_MARKER) ? undefined : secretIn(text);
    return name ? [{ line: index + 1, name }] : [];
  });
}

function secretIn(text: string): string | undefined {
  for (const match of text.matchAll(NAMED_VALUE)) {
    const [, name = "", separator = "", double, single, bare] = match;
    const value = double ?? single ?? bare ?? "";
    const before = text.slice(0, match.index);
    if (!NOT_A_SECRET.test(value) && (bare === undefined || isLiteral(before, separator))) {
      return name;
    }
  }
  for (const [pattern, name] of [
    [URL_LOGIN, "login in a URL"],
    [BEARER, "bearer token"],
  ] as const) {
    if ([...text.matchAll(pattern)].some((match) => !NOT_A_SECRET.test(match[1] ?? ""))) {
      return name;
    }
  }
  return PRIVATE_KEY.test(text) ? "private key" : undefined;
}

/** An unquoted value is text in SET, in a connection string, and after "Password is". Elsewhere it is a field. */
function isLiteral(before: string, separator: string): boolean {
  return (
    /\bSET\s+$/i.test(before) ||
    (separator === "=" && /[;?&'"]\s*$/.test(before)) ||
    /\bis\b/i.test(separator)
  );
}
