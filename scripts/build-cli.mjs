import { chmod, mkdir, writeFile } from "node:fs/promises";

await mkdir("dist", { recursive: true });
await writeFile(
  "dist/cli.js",
  `#!/usr/bin/env node
"use strict";
const { main } = require("./cli/main.js");
main().then((exitCode) => {
  process.exit(exitCode);
});
`,
  "utf8",
);
await chmod("dist/cli.js", 0o755);
