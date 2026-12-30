import { createHash } from "node:crypto";
import { HypersmithError } from "../errors";

const LATEST_RELEASE_URL = "https://api.github.com/repos/KarlRikardLarsson/qlik-forge/releases/latest";
const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface Release {
  version: string;
  pageUrl: string;
  downloadUrl: string;
  /** Hex SHA-256 of the package, when GitHub reports one. */
  sha256?: string;
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  assets?: { name?: string; browser_download_url?: string; digest?: string | null }[];
}

export async function latestRelease(request: typeof fetch = fetch): Promise<Release> {
  const response = await get(request, LATEST_RELEASE_URL, CHECK_TIMEOUT_MS);
  const release = (await response.json()) as GitHubRelease;
  const version = release.tag_name?.replace(/^v/, "") ?? "";
  const asset = release.assets?.find((candidate) => candidate.name === `hypersmith-${version}.vsix`);
  if (!parseVersion(version) || !asset?.browser_download_url) {
    throw new HypersmithError("UPDATE_FAILED", "The latest GitHub Release has no Hypersmith package.");
  }
  return {
    version,
    pageUrl: release.html_url ?? "",
    downloadUrl: asset.browser_download_url,
    sha256: /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1],
  };
}

export async function downloadRelease(release: Release, request: typeof fetch = fetch): Promise<Uint8Array> {
  const response = await get(request, release.downloadUrl, DOWNLOAD_TIMEOUT_MS);
  const content = new Uint8Array(await response.arrayBuffer());
  if (release.sha256 && createHash("sha256").update(content).digest("hex") !== release.sha256) {
    throw new HypersmithError("UPDATE_FAILED", "The downloaded package does not match the one on GitHub.");
  }
  return content;
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) {
    return false;
  }
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] > b[index];
}

function parseVersion(version: string): number[] | undefined {
  return /^\d+\.\d+\.\d+$/.test(version) ? version.split(".").map(Number) : undefined;
}

async function get(request: typeof fetch, url: string, timeoutMs: number): Promise<Response> {
  // GitHub refuses requests without a user agent.
  const response = await request(url, {
    headers: { "User-Agent": "hypersmith" },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error: unknown) => {
    throw new HypersmithError("UPDATE_FAILED", `Could not reach GitHub to update Hypersmith: ${String(error)}`);
  });
  if (!response.ok) {
    throw new HypersmithError("UPDATE_FAILED", `GitHub answered ${response.status} for ${url}`);
  }
  return response;
}
