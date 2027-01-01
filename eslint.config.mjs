import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.test.json"],
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/only-throw-error": "error",
    },
  },
  {
    files: ["src/core/**/*.ts", "src/cli/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "vscode",
              message:
                "Core and CLI modules must not import 'vscode' so dist/cli.js runs outside VS Code. Put editor code in src/extension/.",
            },
          ],
          patterns: [
            {
              group: ["**/extension", "**/extension/**"],
              message:
                "Core and CLI modules must not depend on src/extension/ so dist/cli.js stays independent of VS Code.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["test/fixtures/**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        Buffer: "readonly",
        module: "readonly",
      },
    },
  },
  {
    ignores: ["out/**", "dist/**", "node_modules/**", "*.vsix"],
  },
);
