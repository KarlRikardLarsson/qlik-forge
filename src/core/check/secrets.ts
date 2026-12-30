export interface ScriptSecret {
  /** Counted from 1. */
  line: number;
  /** What was matched, such as a variable name. Never the secret itself. */
  name: string;
}

/** Put this in a comment on the line to accept it. */
export const IGNORE_MARKER = "hypersmith-ignore";
const LEGACY_IGNORE_MARKER = "qlik-forge-ignore";

const NAMED_VALUE =
  /([\w.-]*(?:password|passwd|pwd|secret|api[_-]?key|token)\d*)(["']?)(\s*=\s*|\s*:\s*|\s+is\s+)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;,'"()&]+))/gi;
const URL_LOGIN = /(?<!lib):\/\/[^\s/:@'"\]]+:([^\s/@'"\]]+)@/gi;
const BEARER = /\bBearer\s+([\w.~+/-]{16,})/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** Expanded at reload, joined from variables, a path, a switch, or a stand-in such as *** or <password>. */
const NOT_A_SECRET = /\$\(|["']\s*&|&\s*["']|^lib:|^(?:true|false|null|\d)$|^[*x.]+$|^<.*>$/i;

/** Lines that seem to hold a password or key. Comments count too, because git keeps them. */
export function findScriptSecrets(script: string): ScriptSecret[] {
  return script.split(/\r?\n/).flatMap((text, index) => {
    const ignored = text.includes(IGNORE_MARKER) || text.includes(LEGACY_IGNORE_MARKER);
    const name = ignored ? undefined : secretIn(text);
    return name ? [{ line: index + 1, name }] : [];
  });
}

function secretIn(text: string): string | undefined {
  for (const match of text.matchAll(NAMED_VALUE)) {
    const [whole, name = "", closing = "", separator = "", double, single, bare] = match;
    const value = double ?? single ?? bare ?? "";
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + whole.length);
    const quote = double !== undefined ? '"' : single !== undefined ? "'" : "";
    // In 'token=' & vToken & '&page=1', the quote after the name ends the text, so no value follows.
    const endsText = quote !== "" && !closing && before.split(quote).length % 2 === 0;
    const isCall = bare !== undefined && /^\s*\(/.test(after);
    if (!NOT_A_SECRET.test(value) && !endsText && !isCall && isLiteral(before, closing, separator, quote)) {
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

/** Tells a value that is assigned or sent from a comparison with a field, and from plain words in a comment. */
function isLiteral(before: string, closing: string, separator: string, quote: string): boolean {
  if (/is/i.test(separator)) {
    // Connection settings, such as (XUserId is abc, XPassword is abc).
    return /[(,]\s*$/.test(before);
  }
  if (separator.includes(":")) {
    return quote !== "";
  }
  return (
    /\bSET\s+$/i.test(before) ||
    (quote !== "" && /\bLET\s+$/i.test(before)) ||
    (!closing && /[;?&'"]\s*$/.test(before))
  );
}
