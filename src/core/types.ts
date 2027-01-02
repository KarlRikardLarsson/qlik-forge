import type { LeftOutSheet } from "./unbuild/privateSheets";

export interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
  args: string[];
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface CliExecutor {
  run(args: string[], options?: RunOptions): Promise<CliResult>;
  /** When set, commands in this window use this qlik-cli context instead of the global current one. */
  contextName?: string;
}

export interface QlikContext {
  name: string;
  current: boolean;
  server?: string;
  serverType?: string;
}

export interface QlikSpace {
  id: string;
  name: string;
  type: string;
  ownerId?: string;
}

export interface QlikApp {
  id: string;
  name: string;
  spaceId?: string;
  description?: string;
}

export interface QlikUser {
  id: string;
  subject: string;
  name?: string;
}

export interface QlikAutomation {
  id: string;
  name: string;
  state?: string;
  spaceId?: string;
}

export interface QlikDataProduct {
  id: string;
  name: string;
  description?: string;
  spaceId?: string;
  datasetIds: string[];
  apiConsumableDatasetIds: string[];
  glossaryIds: string[];
  activated?: boolean;
  readMe?: string;
}

export interface DownloadedApp {
  appId: string;
  appName: string;
  spaceId?: string;
  /** Host of the tenant the app was downloaded from. Missing in older downloads. */
  tenant?: string;
  srcPath: string;
  scriptPath: string;
  autoPublish?: boolean;
  deployScript?: boolean;
  publishedAppId?: string;
  targetSpaceId?: string;
  sandboxAppId?: string;
  sandboxAppName?: string;
}

export interface ForgeManifestDefaults {
  autoPublish: boolean;
  deployScript?: boolean;
}

export type BatchItemStatus = "succeeded" | "skipped" | "failed";

export interface BatchItemResult {
  name: string;
  id?: string;
  status: BatchItemStatus;
  reason?: string;
  /** For a downloaded app: the sheets that are not in the files because they are private. */
  leftOutSheets?: LeftOutSheet[];
}

export interface BatchSummary {
  succeeded: BatchItemResult[];
  skipped: BatchItemResult[];
  failed: BatchItemResult[];
  /** For downloaded apps. */
  publishedCopies?: PublishedCopiesReport;
}

export interface PublishedCopiesReport {
  /** The apps whose published copy is now in the manifest, each with its space. */
  saved: string[];
  /** Apps with several copies, or why the lookup failed. */
  warnings: string[];
}

export interface ReloadRecord {
  id: string;
  appId?: string;
  status: string;
  errorMessage?: string;
  errorCode?: string;
  /** Qlik Cloud's short summary of the outcome, not the full script log. */
  log?: string;
}

export interface MasterMeasure {
  id: string;
  title: string;
  expression: string;
  description: string;
  tags: string[];
  filePath: string;
}

export interface MasterDimension {
  id: string;
  title: string;
  fieldDefs: string[];
  description: string;
  tags: string[];
  filePath: string;
}

export interface ObjectField {
  label: string;
  expression: string;
  /** Set when the object uses a master dimension or master measure. */
  masterItemId?: string;
}

export interface SheetObjectSummary {
  id: string;
  type: string;
  /** The object id when the object has no title. */
  title: string;
  dimensions: ObjectField[];
  measures: ObjectField[];
  /** Set when the object is an instance of a master visualization. */
  masterObjectId?: string;
}

export interface MasterObjectSummary extends SheetObjectSummary {
  description: string;
  filePath: string;
}

export interface ScriptSection {
  title: string;
  /** First line, counted from 1. */
  line: number;
  lineCount: number;
}

export interface ScriptInspection {
  filePath: string;
  lineCount: number;
  sections: ScriptSection[];
  connections: string[];
  reads: string[];
  writes: string[];
}

export interface SheetSummary {
  id: string;
  title: string;
  description: string;
  published?: boolean;
  objectCount: number;
  objects: SheetObjectSummary[];
  filePath: string;
}

export interface UnbuiltAppInspection {
  directory: string;
  appTitle: string;
  measures: MasterMeasure[];
  dimensions: MasterDimension[];
  sheets: SheetSummary[];
  masterObjects: MasterObjectSummary[];
  /** Undefined when the app has no local load script. */
  script?: ScriptInspection;
}

export interface GitStatusResult {
  isRepo: boolean;
  clean: boolean;
  entries: string[];
  /** Set when git could not answer, so the tree must not be treated as clean. */
  error?: string;
}


export const AUTOMATION_NOISY_FIELDS = [
  "createdAt",
  "updatedAt",
  "lastRunAt",
  "lastRun",
  "created",
  "modified",
  "savedAt",
  "boundAt",
] as const;

export const RELOAD_ACTIVE_STATUSES = ["QUEUED", "RELOADING", "CANCELING"] as const;
export const RELOAD_SUCCESS_STATUSES = ["SUCCEEDED"] as const;
export const RELOAD_FAILURE_STATUSES = [
  "FAILED",
  "CANCELED",
  "EXCEEDED_LIMIT",
] as const;
