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

export const DATA_PRODUCT_TIMESTAMP_FIELDS = [
  "createdAt",
  "updatedAt",
  "activatedAt",
  "createdDate",
  "modifiedDate",
  "publishTime",
  "lastReloadTime",
] as const;

export interface DownloadedApp {
  appId: string;
  appName: string;
  spaceId?: string;
  srcPath: string;
  scriptPath: string;
  autoPublish?: boolean;
  publishedAppId?: string;
  targetSpaceId?: string;
  sandboxAppId?: string;
  sandboxAppName?: string;
}

export interface ForgeManifestDefaults {
  autoPublish: boolean;
}

export type BatchItemStatus = "succeeded" | "skipped" | "failed";

export interface BatchItemResult {
  name: string;
  id?: string;
  status: BatchItemStatus;
  reason?: string;
}

export interface BatchSummary {
  succeeded: BatchItemResult[];
  skipped: BatchItemResult[];
  failed: BatchItemResult[];
}

export interface ReloadRecord {
  id: string;
  appId?: string;
  status: string;
  errorMessage?: string;
  errorCode?: string;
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

export interface SheetObjectSummary {
  id: string;
  type: string;
  title: string;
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
}

export interface UnbuildCleanupOptions {
  stripTimestamps: boolean;
  timestampFields: string[];
  stripVariables: boolean;
  stripScript: boolean;
  redactSecrets: boolean;
}

export interface GitStatusResult {
  isRepo: boolean;
  clean: boolean;
  entries: string[];
  /** Set when git could not answer, so the tree must not be treated as clean. */
  error?: string;
}

export const DEFAULT_TIMESTAMP_FIELDS = [
  "createdDate",
  "modifiedDate",
  "publishTime",
  "lastReloadTime",
  "qLastReloadTime",
  "qSavedInProductVersion",
  "modifiedByUserId",
  "createdByUserId",
  "qFileTime",
] as const;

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
