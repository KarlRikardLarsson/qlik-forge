import { chmod, mkdir, rm, writeFile } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await writeFile(
  "dist/cli.js",
  `#!/usr/bin/env node
"use strict";
const { main } = require("../out/cli/main.js");
// process.exit() can cut off long output that another program reads through a pipe.
main().then((exitCode) => {
  process.exitCode = exitCode;
});
`,
  "utf8",
);
await chmod("dist/cli.js", 0o755);
