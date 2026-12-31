import { chmod, rm } from "node:fs/promises";
import { build, context } from "esbuild";

const options = {
  entryPoints: { extension: "src/extension/extension.ts", cli: "src/cli/bin.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node18",
  external: ["vscode"],
  minifySyntax: true,
  minifyWhitespace: true,
  minifyIdentifiers: true,
  sourcemap: "linked",
  logLevel: "info",
};

await rm("dist", { recursive: true, force: true });
if (process.argv.includes("--watch")) {
  await (await context(options)).watch();
} else {
  await build(options);
  await chmod("dist/cli.js", 0o755);
}
