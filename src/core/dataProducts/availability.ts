const UNAVAILABLE_PATTERNS = [
  /\b403\b/,
  /\b404\b/,
  /access[\s_-]*denied/i,
  /access[\s_-]*forbidden/i,
  /not authorized/i,
  /unauthorized/i,
  /forbidden/i,
  /not found/i,
  /unlicensed/i,
  /not licensed/i,
  /license/i,
  /feature[\s_-]*disabled/i,
  /feature[\s_-]*not[\s_-]*enabled/i,
  /not enabled/i,
  /unknown command/i,
  /unknown subcommand/i,
  /is not a qlik command/i,
];

export function isMissingCliCommand(text: string): boolean {
  return /unknown command|unknown subcommand|is not a qlik command/i.test(text);
}

export function isDataProductsUnavailableText(text: string): boolean {
  return UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text));
}

export function isDataProductsUnavailableResult(
  stdout: string,
  stderr: string,
  exitCode: number,
): boolean {
  if (exitCode === 0) {
    return false;
  }
  return isDataProductsUnavailableText(`${stdout}\n${stderr}`);
}
