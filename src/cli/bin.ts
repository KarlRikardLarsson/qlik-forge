#!/usr/bin/env node
import { main } from "./main";

// process.exit() can cut off long output that another program reads through a pipe.
void main().then((exitCode) => {
  process.exitCode = exitCode;
});
