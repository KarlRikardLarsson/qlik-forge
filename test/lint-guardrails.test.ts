import { resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
// When CI=true, typescript-eslint infers singleRun mode and reads files from disk
// on the first parse instead of the in-memory text passed to lintText().
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfig: {
    files: ["src/**/*.ts", "test/**/*.ts"],
    languageOptions: {
      parserOptions: {
        disallowAutomaticSingleRunInference: true,
      },
    },
  },
});

async function lintSnippet(relativePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: resolve(ROOT, relativePath) });
  return result.messages;
}

describe("lint guardrails", () => {
  it("catches floating promises in core code", async () => {
    const messages = await lintSnippet(
      "src/core/errors.ts",
      "async function work(): Promise<void> {}\nexport function trigger(): void {\n  work();\n}\n",
    );
    expect(messages.some((m) => m.ruleId === "@typescript-eslint/no-floating-promises")).toBe(true);
  });

  it("catches non-thenable values passed to Promise.all", async () => {
    const messages = await lintSnippet(
      "src/core/errors.ts",
      "export async function bad(): Promise<string[]> {\n  return Promise.all(['a', 'b']);\n}\n",
    );
    expect(messages.some((m) => m.ruleId === "@typescript-eslint/await-thenable")).toBe(true);
  });

  it("catches throwing non-Error literals", async () => {
    const messages = await lintSnippet(
      "src/core/errors.ts",
      "export function fail(): never {\n  throw 'boom';\n}\n",
    );
    expect(messages.some((m) => m.ruleId === "@typescript-eslint/only-throw-error")).toBe(true);
  });

  it("catches misused promises in boolean conditions", async () => {
    const messages = await lintSnippet(
      "src/core/errors.ts",
      "async function check(): Promise<boolean> { return true; }\nexport function run(): number {\n  return check() ? 1 : 0;\n}\n",
    );
    expect(messages.some((m) => m.ruleId === "@typescript-eslint/no-misused-promises")).toBe(true);
  });

  it("blocks importing vscode from core and cli modules with an actionable message", async () => {
    const coreMessages = await lintSnippet(
      "src/core/errors.ts",
      "import * as vscode from 'vscode';\nexport const version = vscode.version;\n",
    );
    const cliMessages = await lintSnippet(
      "src/cli/main.ts",
      "import * as vscode from 'vscode';\nexport const version = vscode.version;\n",
    );
    const coreImportError = coreMessages.find((m) => m.ruleId === "no-restricted-imports");
    const cliImportError = cliMessages.find((m) => m.ruleId === "no-restricted-imports");
    expect(coreImportError?.message).toContain("src/extension/");
    expect(cliImportError?.message).toContain("src/extension/");
  });

  it("blocks core and cli modules from depending on src/extension", async () => {
    const cliMessages = await lintSnippet(
      "src/cli/main.ts",
      "import { createSession } from '../extension/session';\nexport const ref = createSession;\n",
    );
    const coreMessages = await lintSnippet(
      "src/core/errors.ts",
      "import { createSession } from '../extension/session';\nexport const ref = createSession;\n",
    );
    const cliError = cliMessages.find((m) => m.ruleId === "no-restricted-imports");
    const coreError = coreMessages.find((m) => m.ruleId === "no-restricted-imports");
    expect(cliError?.message).toContain("src/extension/");
    expect(coreError?.message).toContain("src/extension/");
  });

  it("reports unused eslint-disable directives as errors", async () => {
    const messages = await lintSnippet(
      "src/core/errors.ts",
      "// eslint-disable-next-line @typescript-eslint/no-unused-vars\nexport const ok = 1;\n",
    );
    expect(messages.some((m) => m.severity === 2 && m.message.includes("Unused eslint-disable"))).toBe(true);
  });
});
