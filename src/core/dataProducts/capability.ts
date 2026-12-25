import { licenseOverviewArgs } from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor } from "../types";
import { listDataProducts } from "./catalog";

const DATA_PRODUCT_LICENSE_PRODUCTS = [
  "qlik talend cloud enterprise",
  "qlik talend cloud premium",
  "qlik cloud analytics premium",
  "qlik cloud analytics enterprise",
  "qlik sense enterprise saas",
];

export async function detectDataProductsCapability(cli: CliExecutor): Promise<boolean> {
  const licenseHint = await readLicenseDataProductsHint(cli);
  if (licenseHint === false) {
    return false;
  }

  const listed = await listDataProducts(cli);
  if (listed.available) {
    return true;
  }
  return licenseHint === true;
}

export function licenseOverviewIndicatesDataProducts(payload: unknown): boolean | undefined {
  const record = asRecord(payload);
  if (!record) {
    return undefined;
  }

  const explicit = findExplicitDataProductsFlag(payload);
  if (explicit !== undefined) {
    return explicit;
  }

  const product = readString(record, ["product"])?.toLowerCase();
  if (!product) {
    return undefined;
  }
  if (DATA_PRODUCT_LICENSE_PRODUCTS.some((name) => product.includes(name))) {
    return true;
  }
  if (product.includes("qlik cloud analytics standard") || product.includes("qlik sense business")) {
    return false;
  }
  return undefined;
}

async function readLicenseDataProductsHint(cli: CliExecutor): Promise<boolean | undefined> {
  const result = await cli.run(licenseOverviewArgs(), { timeoutMs: 20_000 });
  if (result.exitCode !== 0) {
    return undefined;
  }
  const payload = extractJsonPayload(result.stdout || result.stderr || combinedOutput(result));
  return licenseOverviewIndicatesDataProducts(payload);
}

function findExplicitDataProductsFlag(value: unknown): boolean | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = findExplicitDataProductsFlag(entry);
      if (nested !== undefined) {
        return nested;
      }
    }
    return undefined;
  }

  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  for (const [key, nested] of Object.entries(record)) {
    if (/data[\s_-]*products?/i.test(key)) {
      const interpreted = interpretCapabilityValue(nested);
      if (interpreted !== undefined) {
        return interpreted;
      }
    }
    if (key === "name" && typeof nested === "string" && /data[\s_-]*products?/i.test(nested)) {
      const interpreted = interpretCapabilityValue(record.values ?? record.value ?? record.enabled);
      if (interpreted !== undefined) {
        return interpreted;
      }
    }
  }

  for (const nested of Object.values(record)) {
    const found = findExplicitDataProductsFlag(nested);
    if (found !== undefined) {
      return found;
    }
  }

  const parameters = asArray(record.parameters);
  for (const parameter of parameters) {
    const found = findExplicitDataProductsFlag(parameter);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function interpretCapabilityValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value > 0;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "yes", "on", "enabled", "full", "ok"].includes(normalized)) {
      return true;
    }
    if (["false", "no", "off", "disabled", "none", "0"].includes(normalized)) {
      return false;
    }
  }
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  for (const nested of Object.values(record)) {
    const interpreted = interpretCapabilityValue(nested);
    if (interpreted !== undefined) {
      return interpreted;
    }
  }
  return undefined;
}
