import { basename, join } from "node:path";

/** The folder with package.json, media/, and skills/. The build bundles this file into dist/, one level below it. */
export const PACKAGE_ROOT = join(__dirname, basename(__dirname) === "core" ? "../.." : "..");
