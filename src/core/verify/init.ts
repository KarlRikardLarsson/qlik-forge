import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { listApps } from "../catalog";
import {
  appDataMetadataArgs,
  appGetArgs,
  appMeasureListArgs,
  appMeasurePropertiesArgs,
  appValuesArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import {
  AccessDeniedError,
  CliNotFoundError,
  errorMessage,
  HypersmithError,
} from "../errors";
import { discoverDownloadedApps } from "../layout/manifest";
import { relativeWorkspacePath, toPosixPath } from "../layout/paths";
import { isAccessDeniedResult } from "../parsers/access";
import { parseApp } from "../parsers/apps";
import { isSyntheticName, parseDataModelMetadata, type DataModelMetadata } from "../parsers/dataModel";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor, DownloadedApp } from "../types";
import {
  DEFAULT_MODEL_HEALTH,
  DEFAULT_RELOAD_TIMEOUT_SEC,
  parseVerifyConfig,
  verifyConfigFile,
  type AnchorAssertionConfig,
  type AppVerifyConfig,
  type LoadedVerifyConfig,
  type MeasureAssertionConfig,
  type ModelHealthConfig,
} from "./config";
import { generateAnchors } from "./anchors";
import { islandSelectionFields, parseFieldValues, pickDefaultFieldValue } from "./context";

/**
 * Default percentage drift tolerance assigned to auto-generated Master Measure evals.
 * `0` enforces exact KPI parity out of the box; teams can relax it per measure or via `--tolerance-pct`.
 */
export const DEFAULT_TOLERANCE_PCT = 0;

export class VerifyConfigExistsError extends HypersmithError {
  readonly outputPath: string;

  constructor(outputPath: string) {
    super(
      "VERIFY_CONFIG_EXISTS",
      `${outputPath} already exists. Pass --merge to add new measures without overwriting existing rules, or --force to replace it.`,
    );
    this.name = "VerifyConfigExistsError";
    this.outputPath = outputPath;
  }
}

export interface InitVerifyOptions {
  /** Qlik space ID(s) to scan (e.g. managed or shared spaces). */
  spaceIds?: string[];
  /** Qlik app ID(s) or local app name(s) to scan. */
  appIds?: string[];
  /** Scan workspace apps from .hypersmith/manifest.json, resource-map.json, and apps/*\/src. Defaults to true when neither spaceIds nor appIds is provided. */
  fromWorkspace?: boolean;
  /** Default tolerancePct assigned to generated Master Measure assertions (default: 0). */
  tolerancePct?: number;
  /** Output path relative to workspaceRoot or absolute (default: hypersmith.verify.json). */
  outputPath?: string;
  /** Replace an existing config file from scratch. */
  force?: boolean;
  /** Non-destructively merge into an existing config file, preserving custom rules and tolerances. */
  merge?: boolean;
  /** Optional sandboxSpaceId to record in the generated config. */
  sandboxSpaceId?: string;
  /** Optional baselineAppId to record in the generated config. */
  baselineAppId?: string;
  /** Whether to write the generated config to disk (default: true). */
  write?: boolean;
  /** Progress callback for CLI / editor UI. */
  onProgress?: (message: string) => void;
}

export type MeasureSource = "qlik-cli" | "local" | "none";

export interface RawMeasureCandidate {
  id?: string;
  name?: string;
  expression?: string;
  /** True when the source object already carried a measure definition block/field (even if empty). */
  hasDefinition?: boolean;
}

export interface SanitizedMeasuresResult {
  measures: MeasureAssertionConfig[];
  skippedEmpty: number;
  skippedDuplicates: number;
}

export interface ScannedAppSummary {
  app: string;
  appId?: string;
  appName: string;
  spaceId?: string;
  measureSource: MeasureSource;
  measureCount: number;
  addedMeasures: number;
  preservedMeasures: number;
  skippedEmptyMeasures: number;
  skippedDuplicateMeasures: number;
  expectedTables: string[];
  anchors: AnchorAssertionConfig[];
}

export interface VerifyConfigAppEntry {
  app?: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  reloadTimeoutSec?: number;
  partial?: boolean;
  debugLimit?: number;
  failOnNotChecked?: boolean;
  defaultBookmark?: string;
  defaultSelections?: Record<string, string[]>;
  modelHealth?: Partial<ModelHealthConfig>;
  measures?: MeasureAssertionConfig[];
  anchors?: AnchorAssertionConfig[];
}

export interface VerifyConfigFileDocument extends VerifyConfigAppEntry {
  apps?: VerifyConfigAppEntry[];
}

export interface InitVerifyResult {
  outputPath: string;
  absolutePath: string;
  mode: "created" | "merged" | "overwritten" | "preview";
  written: boolean;
  tolerancePct: number;
  apps: ScannedAppSummary[];
  totalMeasures: number;
  totalTables: number;
  warnings: string[];
  config: VerifyConfigFileDocument;
  serialized: string;
}

interface ScanTarget {
  appId?: string;
  appName: string;
  spaceId?: string;
  local?: DownloadedApp;
  /** Prefer local selector when available and unique. */
  selector: string;
}

interface ScannedAppData {
  target: ScanTarget;
  measureSource: MeasureSource;
  measures: MeasureAssertionConfig[];
  skippedEmptyMeasures: number;
  skippedDuplicateMeasures: number;
  expectedTables: string[];
  anchors: AnchorAssertionConfig[];
  defaultSelections?: Record<string, string[]>;
}

export async function initVerifyConfig(
  cli: CliExecutor,
  workspaceRoot: string,
  options: InitVerifyOptions = {},
): Promise<InitVerifyResult> {
  const tolerancePct = options.tolerancePct ?? DEFAULT_TOLERANCE_PCT;
  if (!Number.isFinite(tolerancePct) || tolerancePct < 0) {
    throw new HypersmithError("INVALID_TOLERANCE", "tolerancePct must be a finite number >= 0.");
  }
  if (options.force && options.merge) {
    throw new HypersmithError("CONFLICTING_OPTIONS", "Cannot combine --force and --merge.");
  }

  const outputPath = options.outputPath?.trim() || verifyConfigFile(workspaceRoot);
  const absolutePath = isAbsolute(outputPath) ? outputPath : join(workspaceRoot, outputPath);
  const shouldWrite = options.write !== false;

  const existingRaw = await readExistingFile(absolutePath);
  if (existingRaw !== undefined && shouldWrite && !options.force && !options.merge) {
    throw new VerifyConfigExistsError(outputPath);
  }
  const existingConfig =
    existingRaw !== undefined && options.merge
      ? parseVerifyConfig(existingRaw, outputPath)
      : undefined;

  const warnings: string[] = [];
  const spaceIds = dedupeStrings(options.spaceIds ?? []);
  const appIds = dedupeStrings(options.appIds ?? []);
  const includeWorkspace = options.fromWorkspace ?? (spaceIds.length === 0 && appIds.length === 0);

  const localApps = await discoverDownloadedApps(workspaceRoot);
  const targets = await resolveTargets(cli, workspaceRoot, localApps, {
    spaceIds,
    appIds,
    includeWorkspace,
    warnings,
    onProgress: options.onProgress,
  });

  if (targets.length === 0) {
    throw new HypersmithError(
      "NO_APPS_FOUND",
      "No Qlik apps found to scan. Download an app into the workspace, or pass --space <spaceId> or --app <appId>.",
    );
  }

  const scannedApps: ScannedAppData[] = [];
  for (const target of targets) {
    options.onProgress?.(`Scanning Master Measures for ${target.appName}`);
    const scanned = await scanSingleTarget(cli, workspaceRoot, target, tolerancePct, warnings);
    scannedApps.push(scanned);
  }

  let document: VerifyConfigFileDocument;
  const mergeStats = new Map<string, { added: number; preserved: number }>();

  if (existingConfig) {
    const merged = mergeVerifyConfigs(existingConfig, scannedApps, {
      sandboxSpaceId: options.sandboxSpaceId,
      baselineAppId: options.baselineAppId,
    });
    document = merged.document;
    for (const [key, stat] of merged.stats) {
      mergeStats.set(key, stat);
    }
  } else {
    document = buildFreshDocument(scannedApps, {
      sandboxSpaceId: options.sandboxSpaceId,
      baselineAppId: options.baselineAppId,
    });
    for (const scanned of scannedApps) {
      mergeStats.set(targetKey(scanned.target), {
        added: scanned.measures.length,
        preserved: 0,
      });
    }
  }

  const serialized = `${JSON.stringify(document, null, 2)}\n`;
  // Guarantee round-trip compatibility with src/core/verify/config.ts before writing.
  const validated = parseVerifyConfig(serialized, outputPath);

  let mode: InitVerifyResult["mode"] = "preview";
  if (shouldWrite) {
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, serialized, "utf8");
    mode = existingConfig ? "merged" : existingRaw !== undefined ? "overwritten" : "created";
  } else if (existingConfig) {
    mode = "merged";
  }

  const appSummaries: ScannedAppSummary[] = scannedApps.map((scanned) => {
    const stats = mergeStats.get(targetKey(scanned.target)) ?? {
      added: scanned.measures.length,
      preserved: 0,
    };
    const matchedValidated =
      validated.apps.find((entry) => entry.app === scanned.target.selector) ??
      (validated.apps.length === 1 ? validated.apps[0] : undefined);
    const finalMeasures = matchedValidated?.measures.length ?? scanned.measures.length;
    const finalTables = matchedValidated?.modelHealth.expectedTables ?? scanned.expectedTables;
    const finalAnchors = matchedValidated?.anchors ?? scanned.anchors;
    return {
      app: scanned.target.selector,
      ...(scanned.target.appId ? { appId: scanned.target.appId } : {}),
      appName: scanned.target.appName,
      ...(scanned.target.spaceId ? { spaceId: scanned.target.spaceId } : {}),
      measureSource: scanned.measureSource,
      measureCount: finalMeasures,
      addedMeasures: stats.added,
      preservedMeasures: stats.preserved,
      skippedEmptyMeasures: scanned.skippedEmptyMeasures,
      skippedDuplicateMeasures: scanned.skippedDuplicateMeasures,
      expectedTables: finalTables,
      anchors: finalAnchors,
    };
  });

  const totalMeasures = validated.apps.reduce((sum, entry) => sum + entry.measures.length, 0);
  const totalTables = validated.apps.reduce(
    (sum, entry) => sum + entry.modelHealth.expectedTables.length,
    0,
  );

  return {
    outputPath,
    absolutePath,
    mode,
    written: shouldWrite,
    tolerancePct,
    apps: appSummaries,
    totalMeasures,
    totalTables,
    warnings,
    config: document,
    serialized,
  };
}

/**
 * Parses Master Measure entries from `qlik app measure ls --json`,
 * `qlik app measure properties <id> --json`, or a local `measures.json` file.
 */
export function parseAppMeasuresOutput(output: string): RawMeasureCandidate[] {
  const payload = extractJsonPayload(output);
  if (payload === undefined) {
    return [];
  }

  const items = extractMeasureItems(payload);
  return items
    .map((entry) => parseMeasureCandidate(entry))
    .filter((candidate): candidate is RawMeasureCandidate => candidate !== undefined);
}

/**
 * Sanitizes, filters empty expressions, and deduplicates Master Measures by normalized name.
 */
export function sanitizeMeasures(
  candidates: RawMeasureCandidate[],
  tolerancePct = DEFAULT_TOLERANCE_PCT,
): SanitizedMeasuresResult {
  const measures: MeasureAssertionConfig[] = [];
  const seenNames = new Set<string>();
  let skippedEmpty = 0;
  let skippedDuplicates = 0;

  for (const candidate of candidates) {
    const expression = normalizeExpression(candidate.expression);
    if (!expression) {
      skippedEmpty += 1;
      continue;
    }

    const name = normalizeMeasureName(candidate.name) || normalizeMeasureName(candidate.id) || expression;
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    seenNames.add(key);

    measures.push({
      name,
      expression,
      tolerancePct,
    });
  }

  return { measures, skippedEmpty, skippedDuplicates };
}

/**
 * Non-destructively merges newly scanned apps/measures into an existing verification config,
 * preserving all custom user tolerances, bounds, timeouts, and modelHealth flags.
 */
export function mergeVerifyConfigs(
  existing: LoadedVerifyConfig,
  scanned: ScannedAppData[],
  options: { sandboxSpaceId?: string; baselineAppId?: string } = {},
): {
  document: VerifyConfigFileDocument;
  stats: Map<string, { added: number; preserved: number }>;
} {
  const stats = new Map<string, { added: number; preserved: number }>();
  const entries: AppVerifyConfig[] = existing.apps.map((entry) => ({
    ...entry,
    modelHealth: {
      ...entry.modelHealth,
      expectedTables: [...entry.modelHealth.expectedTables],
    },
    measures: entry.measures.map((measure) => ({ ...measure })),
    anchors: entry.anchors.map((anchor) => ({ ...anchor })),
  }));

  for (const item of scanned) {
    const matchIndex = findMatchingConfigIndex(entries, item.target, scanned.length);
    if (matchIndex >= 0) {
      const current = entries[matchIndex]!;
      const existingNames = new Set(current.measures.map((m) => m.name.trim().toLowerCase()));
      const preserved = current.measures.length;
      let added = 0;

      for (const measure of item.measures) {
        if (existingNames.has(measure.name.toLowerCase())) {
          continue;
        }
        existingNames.add(measure.name.toLowerCase());
        current.measures.push({ ...measure });
        added += 1;
      }

      const tableSet = new Set(current.modelHealth.expectedTables);
      for (const table of item.expectedTables) {
        if (!tableSet.has(table)) {
          tableSet.add(table);
          current.modelHealth.expectedTables.push(table);
        }
      }

      const existingAnchors = new Set(current.anchors.map((anchor) => anchor.name.trim().toLowerCase()));
      for (const anchor of item.anchors) {
        if (existingAnchors.has(anchor.name.toLowerCase())) {
          continue;
        }
        existingAnchors.add(anchor.name.toLowerCase());
        current.anchors.push({ ...anchor });
      }

      if (!current.app) {
        current.app = item.target.selector;
      }
      if (options.sandboxSpaceId) {
        current.sandboxSpaceId = options.sandboxSpaceId;
      }
      if (options.baselineAppId) {
        current.baselineAppId = options.baselineAppId;
      }
      if (!current.defaultSelections && item.defaultSelections) {
        current.defaultSelections = item.defaultSelections;
      }

      stats.set(targetKey(item.target), { added, preserved });
    } else {
      entries.push({
        app: item.target.selector,
        ...(options.sandboxSpaceId ? { sandboxSpaceId: options.sandboxSpaceId } : {}),
        ...(options.baselineAppId ? { baselineAppId: options.baselineAppId } : {}),
        reloadTimeoutSec: DEFAULT_RELOAD_TIMEOUT_SEC,
        partial: false,
        failOnNotChecked: false,
        modelHealth: {
          ...DEFAULT_MODEL_HEALTH,
          expectedTables: [...item.expectedTables],
        },
        measures: item.measures.map((measure) => ({ ...measure })),
        anchors: item.anchors.map((anchor) => ({ ...anchor })),
        ...(item.defaultSelections ? { defaultSelections: item.defaultSelections } : {}),
      });
      stats.set(targetKey(item.target), { added: item.measures.length, preserved: 0 });
    }
  }

  return {
    document: serializeAppConfigs(entries),
    stats,
  };
}

export function formatInitSummary(result: InitVerifyResult): string {
  const action =
    result.mode === "merged"
      ? "Merged"
      : result.mode === "overwritten"
        ? "Overwrote"
        : result.mode === "preview"
          ? "Generated (preview)"
          : "Generated";
  const lines: string[] = [
    `${action} ${result.outputPath} (${result.apps.length} app(s), ${result.totalMeasures} measure(s), ${result.totalTables} expected table(s), default tolerancePct: ${result.tolerancePct}%).`,
  ];

  for (const app of result.apps) {
    const idNote = app.appId ? ` (${app.appId})` : "";
    const mergeNote =
      result.mode === "merged"
        ? `, +${app.addedMeasures} added / ${app.preservedMeasures} preserved`
        : "";
    const skippedParts = [
      app.skippedEmptyMeasures > 0 ? `${app.skippedEmptyMeasures} empty skipped` : undefined,
      app.skippedDuplicateMeasures > 0 ? `${app.skippedDuplicateMeasures} duplicate skipped` : undefined,
    ].filter(Boolean);
    const skipNote = skippedParts.length > 0 ? ` (${skippedParts.join(", ")})` : "";
    lines.push(
      `- ${app.appName}${idNote}: ${app.measureCount} measure(s) [source: ${app.measureSource}]${mergeNote}, ${app.expectedTables.length} expected table(s), ${app.anchors.length} anchor(s)${skipNote}`,
    );
  }

  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }

  if (result.written) {
    lines.push(`Next: run \`hypersmith verify-data\` to verify against a temporary sandbox app.`);
  }

  return `${lines.join("\n")}\n`;
}

async function resolveTargets(
  cli: CliExecutor,
  workspaceRoot: string,
  localApps: DownloadedApp[],
  params: {
    spaceIds: string[];
    appIds: string[];
    includeWorkspace: boolean;
    warnings: string[];
    onProgress?: (message: string) => void;
  },
): Promise<ScanTarget[]> {
  const byKey = new Map<string, Omit<ScanTarget, "selector">>();

  const addTarget = (entry: Omit<ScanTarget, "selector">): void => {
    const key = entry.appId
      ? `id:${entry.appId}`
      : entry.local
        ? `src:${entry.local.srcPath.toLowerCase()}`
        : `name:${entry.appName.toLowerCase()}`;
    if (!byKey.has(key)) {
      byKey.set(key, entry);
    }
  };

  for (const spaceId of params.spaceIds) {
    params.onProgress?.(`Listing apps in space ${spaceId}`);
    const apps = await listApps(cli, spaceId);
    if (apps.length === 0) {
      params.warnings.push(`No apps found in space ${spaceId}.`);
    }
    for (const cloudApp of apps) {
      const local = matchLocalApp(localApps, cloudApp.id, cloudApp.name);
      addTarget({
        appId: cloudApp.id,
        appName: local?.appName ?? cloudApp.name,
        spaceId: cloudApp.spaceId ?? spaceId,
        local,
      });
    }
  }

  for (const token of params.appIds) {
    const local = findLocalBySelector(workspaceRoot, localApps, token);
    if (local) {
      addTarget({
        appId: local.publishedAppId === token ? token : (local.appId || undefined),
        appName: local.appName,
        spaceId: local.spaceId,
        local,
      });
      continue;
    }

    params.onProgress?.(`Inspecting app ${token}`);
    const cloudInfo = await fetchAppInfo(cli, token, params.warnings);
    addTarget({
      appId: cloudInfo?.id ?? token,
      appName: cloudInfo?.name ?? token,
      spaceId: cloudInfo?.spaceId,
    });
  }

  if (params.includeWorkspace) {
    for (const local of localApps) {
      addTarget({
        appId: local.appId || undefined,
        appName: local.appName,
        spaceId: local.spaceId,
        local,
      });
    }
  }

  const rawTargets = [...byKey.values()];
  // Count app names across both localApps and rawTargets so ambiguous names fall back to appId.
  const nameCounts = new Map<string, number>();
  const counted = new Set<string>();
  for (const item of [...localApps.map((a) => ({ id: a.appId || a.srcPath, name: a.appName })), ...rawTargets.map((t) => ({ id: t.appId || t.local?.srcPath || t.appName, name: t.appName }))]) {
    if (counted.has(item.id)) {
      continue;
    }
    counted.add(item.id);
    const key = item.name.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return rawTargets
    .map((target): ScanTarget => {
      const ambiguousName = (nameCounts.get(target.appName.toLowerCase()) ?? 0) > 1;
      const selector = ambiguousName && target.appId ? target.appId : target.appName;
      return { ...target, selector };
    })
    .sort((left, right) => left.appName.localeCompare(right.appName) || (left.appId ?? "").localeCompare(right.appId ?? ""));
}

async function fetchAppInfo(
  cli: CliExecutor,
  appId: string,
  warnings: string[],
): Promise<{ id: string; name: string; spaceId?: string } | undefined> {
  try {
    const result = await cli.run(appGetArgs(appId), { timeoutMs: 30_000 });
    if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
      throw new AccessDeniedError(appId, combinedOutput(result));
    }
    if (result.exitCode === 0) {
      const parsed = parseApp(result.stdout || result.stderr);
      if (parsed) {
        return { id: parsed.id, name: parsed.name, spaceId: parsed.spaceId };
      }
    }
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof CliNotFoundError) {
      throw error;
    }
    warnings.push(`Could not fetch metadata for app ${appId}: ${errorMessage(error)}`);
  }
  return undefined;
}

async function scanSingleTarget(
  cli: CliExecutor,
  workspaceRoot: string,
  target: ScanTarget,
  tolerancePct: number,
  warnings: string[],
): Promise<ScannedAppData> {
  let measureSource: MeasureSource = "none";
  let candidates: RawMeasureCandidate[] = [];

  if (target.appId) {
    const cliMeasures = await scanMeasuresViaCli(cli, target.appId, Boolean(target.local), warnings);
    if (cliMeasures !== undefined) {
      candidates = cliMeasures;
      if (candidates.length > 0) {
        measureSource = "qlik-cli";
      }
    }
  }

  if (candidates.length === 0 && target.local) {
    const localMeasures = await readLocalMeasures(workspaceRoot, target.local.srcPath);
    if (localMeasures.length > 0) {
      candidates = localMeasures;
      measureSource = "local";
    }
  }

  const sanitized = sanitizeMeasures(candidates, tolerancePct);
  const metadata = target.appId ? await scanMetadataViaCli(cli, target.appId) : undefined;
  const expectedTables = metadata
    ? [
        ...new Set(
          metadata.tables
            .filter((table) => !table.isSystem && !table.isSynthetic && !isSyntheticName(table.name))
            .map((table) => table.name.trim())
            .filter(Boolean),
        ),
      ].sort((left, right) => left.localeCompare(right))
    : [];
  const anchors = metadata ? generateAnchors(metadata, tolerancePct) : [];
  const defaultSelections = target.appId
    ? await scanIslandDefaultSelections(cli, target.appId, metadata)
    : undefined;

  return {
    target,
    measureSource,
    measures: sanitized.measures,
    skippedEmptyMeasures: sanitized.skippedEmpty,
    skippedDuplicateMeasures: sanitized.skippedDuplicates,
    expectedTables,
    anchors,
    ...(defaultSelections ? { defaultSelections } : {}),
  };
}

async function scanIslandDefaultSelections(
  cli: CliExecutor,
  appId: string,
  metadata: DataModelMetadata | undefined,
): Promise<Record<string, string[]> | undefined> {
  const fields = islandSelectionFields(metadata);
  if (fields.length === 0) {
    return undefined;
  }
  const selections: Record<string, string[]> = {};
  for (const field of fields) {
    const result = await cli.run(appValuesArgs(field, appId), { timeoutMs: 30_000 });
    if (result.exitCode !== 0) {
      continue;
    }
    const picked = pickDefaultFieldValue(field, parseFieldValues(result.stdout || result.stderr));
    if (picked) {
      selections[field] = [picked];
    }
  }
  return Object.keys(selections).length > 0 ? selections : undefined;
}

async function scanMeasuresViaCli(
  cli: CliExecutor,
  appId: string,
  hasLocalFallback: boolean,
  warnings: string[],
): Promise<RawMeasureCandidate[] | undefined> {
  try {
    const listed = await cli.run(appMeasureListArgs(appId), { timeoutMs: 60_000 });
    if (isAccessDeniedResult(listed.stdout, listed.stderr, listed.exitCode)) {
      if (!hasLocalFallback) {
        throw new AccessDeniedError(appId, combinedOutput(listed));
      }
      warnings.push(`Access denied querying measures for ${appId}; falling back to local measures.json.`);
      return undefined;
    }
    if (listed.exitCode !== 0) {
      const detail = combinedOutput(listed) || `exit ${listed.exitCode}`;
      warnings.push(
        hasLocalFallback
          ? `qlik app measure ls failed for ${appId} (${detail}); falling back to local measures.json.`
          : `qlik app measure ls failed for ${appId}: ${detail}`,
      );
      return undefined;
    }

    const candidates = parseAppMeasuresOutput(listed.stdout || listed.stderr);
    const enriched: RawMeasureCandidate[] = [];
    for (const candidate of candidates) {
      if (candidate.hasDefinition || normalizeExpression(candidate.expression) || !candidate.id) {
        enriched.push(candidate);
        continue;
      }
      const hydrated = await fetchMeasureProperties(cli, candidate.id, appId);
      enriched.push({
        id: candidate.id,
        name: hydrated?.name || candidate.name,
        expression: hydrated?.expression ?? candidate.expression,
        hasDefinition: hydrated?.hasDefinition ?? true,
      });
    }
    return enriched;
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      throw error;
    }
    if (error instanceof CliNotFoundError && !hasLocalFallback) {
      throw error;
    }
    warnings.push(
      hasLocalFallback
        ? `Could not query measures via qlik-cli for ${appId} (${errorMessage(error)}); falling back to local measures.json.`
        : `Could not query measures via qlik-cli for ${appId}: ${errorMessage(error)}`,
    );
    return undefined;
  }
}

async function fetchMeasureProperties(
  cli: CliExecutor,
  measureId: string,
  appId: string,
): Promise<RawMeasureCandidate | undefined> {
  try {
    const result = await cli.run(appMeasurePropertiesArgs(measureId, appId), { timeoutMs: 30_000 });
    if (result.exitCode !== 0) {
      return undefined;
    }
    return parseAppMeasuresOutput(result.stdout || result.stderr)[0];
  } catch {
    return undefined;
  }
}

async function scanMetadataViaCli(cli: CliExecutor, appId: string) {
  try {
    const result = await cli.run(appDataMetadataArgs(appId), { timeoutMs: 60_000 });
    if (result.exitCode !== 0) {
      return undefined;
    }
    return parseDataModelMetadata(result.stdout || result.stderr);
  } catch {
    return undefined;
  }
}

async function readLocalMeasures(
  workspaceRoot: string,
  srcPath: string,
): Promise<RawMeasureCandidate[]> {
  try {
    const raw = await readFile(join(workspaceRoot, srcPath, "measures.json"), "utf8");
    return parseAppMeasuresOutput(raw);
  } catch {
    return [];
  }
}

function buildFreshDocument(
  scanned: ScannedAppData[],
  options: { sandboxSpaceId?: string; baselineAppId?: string },
): VerifyConfigFileDocument {
  const entries: AppVerifyConfig[] = scanned.map((item) => ({
    app: item.target.selector,
    ...(options.sandboxSpaceId ? { sandboxSpaceId: options.sandboxSpaceId } : {}),
    ...(options.baselineAppId ? { baselineAppId: options.baselineAppId } : {}),
    reloadTimeoutSec: DEFAULT_RELOAD_TIMEOUT_SEC,
    partial: false,
    failOnNotChecked: false,
    modelHealth: {
      ...DEFAULT_MODEL_HEALTH,
      expectedTables: [...item.expectedTables],
    },
    measures: item.measures.map((measure) => ({ ...measure })),
    anchors: item.anchors.map((anchor) => ({ ...anchor })),
    ...(item.defaultSelections ? { defaultSelections: item.defaultSelections } : {}),
  }));
  return serializeAppConfigs(entries);
}

function serializeAppConfigs(entries: AppVerifyConfig[]): VerifyConfigFileDocument {
  if (entries.length === 1) {
    return toConfigEntry(entries[0]!, true);
  }

  return {
    reloadTimeoutSec: DEFAULT_RELOAD_TIMEOUT_SEC,
    modelHealth: {
      ...DEFAULT_MODEL_HEALTH,
      expectedTables: [],
    },
    apps: entries.map((entry) => toConfigEntry(entry, false)),
  };
}

function toConfigEntry(entry: AppVerifyConfig, includeDefaults: boolean): VerifyConfigAppEntry {
  const result: VerifyConfigAppEntry = {};
  if (entry.app) {
    result.app = entry.app;
  }
  if (entry.sandboxSpaceId) {
    result.sandboxSpaceId = entry.sandboxSpaceId;
  }
  if (entry.baselineAppId) {
    result.baselineAppId = entry.baselineAppId;
  }
  if (includeDefaults || entry.reloadTimeoutSec !== DEFAULT_RELOAD_TIMEOUT_SEC) {
    result.reloadTimeoutSec = entry.reloadTimeoutSec;
  }
  if (entry.partial) {
    result.partial = true;
  }
  if (entry.debugLimit !== undefined) {
    result.debugLimit = entry.debugLimit;
  }

  const healthDiffers =
    includeDefaults ||
    entry.modelHealth.forbidSyntheticKeys !== DEFAULT_MODEL_HEALTH.forbidSyntheticKeys ||
    entry.modelHealth.forbidCircularLoops !== DEFAULT_MODEL_HEALTH.forbidCircularLoops ||
    entry.modelHealth.requireNonEmptyTables !== DEFAULT_MODEL_HEALTH.requireNonEmptyTables ||
    entry.modelHealth.expectedTables.length > 0;

  if (healthDiffers) {
    if (includeDefaults) {
      result.modelHealth = {
        forbidSyntheticKeys: entry.modelHealth.forbidSyntheticKeys,
        forbidCircularLoops: entry.modelHealth.forbidCircularLoops,
        requireNonEmptyTables: entry.modelHealth.requireNonEmptyTables,
        expectedTables: [...entry.modelHealth.expectedTables],
      };
    } else {
      const partialHealth: Partial<ModelHealthConfig> = {};
      if (entry.modelHealth.forbidSyntheticKeys !== DEFAULT_MODEL_HEALTH.forbidSyntheticKeys) {
        partialHealth.forbidSyntheticKeys = entry.modelHealth.forbidSyntheticKeys;
      }
      if (entry.modelHealth.forbidCircularLoops !== DEFAULT_MODEL_HEALTH.forbidCircularLoops) {
        partialHealth.forbidCircularLoops = entry.modelHealth.forbidCircularLoops;
      }
      if (entry.modelHealth.requireNonEmptyTables !== DEFAULT_MODEL_HEALTH.requireNonEmptyTables) {
        partialHealth.requireNonEmptyTables = entry.modelHealth.requireNonEmptyTables;
      }
      if (entry.modelHealth.expectedTables.length > 0) {
        partialHealth.expectedTables = [...entry.modelHealth.expectedTables];
      }
      result.modelHealth = partialHealth;
    }
  }

  result.measures = entry.measures.map((measure) => ({ ...measure }));
  if (includeDefaults || entry.failOnNotChecked) {
    result.failOnNotChecked = entry.failOnNotChecked;
  }
  if (entry.defaultBookmark) {
    result.defaultBookmark = entry.defaultBookmark;
  }
  if (entry.defaultSelections && Object.keys(entry.defaultSelections).length > 0) {
    result.defaultSelections = entry.defaultSelections;
  }
  if (entry.anchors.length > 0) {
    result.anchors = entry.anchors.map((anchor) => ({ ...anchor }));
  }
  return result;
}

function findMatchingConfigIndex(
  entries: AppVerifyConfig[],
  target: ScanTarget,
  scannedCount: number,
): number {
  const candidates = new Set(
    [target.selector, target.appName, target.appId, target.local?.srcPath]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.toLowerCase()),
  );

  const exactIndex = entries.findIndex((entry) => entry.app && candidates.has(entry.app.toLowerCase()));
  if (exactIndex >= 0) {
    return exactIndex;
  }

  if (entries.length === 1 && scannedCount === 1 && !entries[0]?.app) {
    return 0;
  }

  return -1;
}

function extractMeasureItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  const record = asRecord(payload);
  if (!record) {
    return [];
  }
  const measureList = asRecord(record.qMeasureList);
  if (measureList && Array.isArray(measureList.qItems)) {
    return measureList.qItems;
  }
  for (const key of ["data", "items", "measures", "qItems"]) {
    if (Array.isArray(record[key])) {
      return record[key] as unknown[];
    }
  }
  return [record];
}

function parseMeasureCandidate(entry: unknown): RawMeasureCandidate | undefined {
  const raw = asRecord(entry);
  if (!raw) {
    return undefined;
  }
  const record = asRecord(raw.qProperty) ?? raw;
  const info = asRecord(record.qInfo) ?? asRecord(raw.qInfo);
  const data = asRecord(record.qData);
  const measure =
    asRecord(record.qMeasure) ??
    asRecord(data?.measure) ??
    asRecord(data?.qMeasure) ??
    asRecord(record.measure);
  const meta =
    asRecord(record.qMetaDef) ??
    asRecord(record.qMeta) ??
    asRecord(raw.qMetaDef) ??
    asRecord(raw.qMeta);

  const id =
    readString(info, ["qId", "id"]) ??
    readString(record, ["qId", "id"]);

  const name =
    readString(meta, ["title", "name"]) ??
    readString(data, ["title", "name"]) ??
    readString(measure, ["qLabel", "label", "title"]) ??
    readString(record, ["title", "qTitle", "name", "qLabel", "label"]);

  const expression =
    readString(measure, ["qDef", "expression", "def"]) ??
    firstString(measure?.qExpressions) ??
    readString(data, ["qDef", "expression", "def"]) ??
    readString(record, ["qDef", "expression", "def"]);

  const hasDefinition = Boolean(
    measure ||
      "qDef" in record ||
      "expression" in record ||
      "def" in record ||
      (data && ("qDef" in data || "expression" in data || "def" in data)),
  );

  if (!id && !name && expression === undefined && !hasDefinition) {
    return undefined;
  }

  return { id, name, expression, ...(hasDefinition ? { hasDefinition: true } : {}) };
}

function normalizeExpression(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  const trimmed = raw.replace(/\r\n?/g, "\n").trim();
  if (!trimmed) {
    return "";
  }
  const withoutLeadingEquals = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
  return withoutLeadingEquals;
}

function normalizeMeasureName(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  return raw.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function matchLocalApp(
  localApps: DownloadedApp[],
  cloudAppId: string,
  cloudAppName: string,
): DownloadedApp | undefined {
  return (
    localApps.find((app) => app.appId === cloudAppId || app.publishedAppId === cloudAppId) ??
    localApps.find((app) => app.appName.toLowerCase() === cloudAppName.toLowerCase())
  );
}

function findLocalBySelector(
  workspaceRoot: string,
  localApps: DownloadedApp[],
  selector: string,
): DownloadedApp | undefined {
  const byId = localApps.find((app) => app.appId === selector || app.publishedAppId === selector);
  if (byId) {
    return byId;
  }
  const normalized = toPosixPath(
    selector.startsWith(workspaceRoot) ? relativeWorkspacePath(workspaceRoot, selector) : selector,
  ).replace(/^\.\//, "");
  const byPath = localApps.find(
    (app) => normalized === app.srcPath || normalized === app.scriptPath,
  );
  if (byPath) {
    return byPath;
  }
  return localApps.find((app) => app.appName.toLowerCase() === selector.toLowerCase());
}

function targetKey(target: ScanTarget): string {
  return target.appId ? `id:${target.appId}` : `selector:${target.selector.toLowerCase()}`;
}

function firstString(value: unknown): string | undefined {
  const items = asArray(value);
  for (const item of items) {
    if (typeof item === "string" && item.trim()) {
      return item;
    }
  }
  return undefined;
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

async function readExistingFile(filePath: string): Promise<string | undefined> {
  try {
    await access(filePath);
    return await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}
