import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { launcherDirectory } from "../agents/launcher";

const execFileAsync = promisify(execFile);

/** Pinned qlik-cli 4.1.0 archives and SHA-256 digests from the official release. */
export const QLIK_CLI_VERSION = "4.1.0";

const RELEASES: Record<string, { file: string; sha256: string; binary: string }> = {
  "linux-x64": {
    file: "qlik-Linux-x86_64.tar.gz",
    sha256: "36401f364448e79acdf092c96e90e916147293c092ec562e22a4e47a578b7c99",
    binary: "qlik",
  },
  "darwin-x64": {
    file: "qlik-Darwin-x86_64.tar.gz",
    sha256: "fb15bcc02b83b577f284ea1427bc34ad823cb34bf1245bd2b5f353a59d80b5cd",
    binary: "qlik",
  },
  "darwin-arm64": {
    file: "qlik-Darwin-x86_64.tar.gz",
    sha256: "fb15bcc02b83b577f284ea1427bc34ad823cb34bf1245bd2b5f353a59d80b5cd",
    binary: "qlik",
  },
  "win32-x64": {
    file: "qlik-Windows-x86_64.zip",
    sha256: "ececa9faa2eda199521dbab0150d4fde215c53515b986ffa01f8ed94eb5053a3",
    binary: "qlik.exe",
  },
};

export function qlikCliAsset(
  platform: string = process.platform,
  arch: string = process.arch,
): { file: string; sha256: string; binary: string; url: string } | undefined {
  const release = RELEASES[`${platform}-${arch}`];
  if (!release) {
    return undefined;
  }
  return {
    ...release,
    url: `https://github.com/qlik-oss/qlik-cli/releases/download/v${QLIK_CLI_VERSION}/${release.file}`,
  };
}

export function installedQlikPath(home?: string, platform = process.platform): string {
  return join(launcherDirectory(home), platform === "win32" ? "qlik.exe" : "qlik");
}

export async function installQlikCli(options: {
  home?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchBytes?: (url: string) => Promise<Buffer>;
} = {}): Promise<string> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const asset = qlikCliAsset(platform, arch);
  if (!asset) {
    throw new Error(`No qlik-cli ${QLIK_CLI_VERSION} build for ${platform}/${arch}. Install qlik-cli yourself, or set hypersmith.cliPath.`);
  }
  const bytes = await (options.fetchBytes ?? download)(asset.url);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== asset.sha256) {
    throw new Error(`qlik-cli download checksum did not match. Expected ${asset.sha256}, got ${digest}.`);
  }
  const directory = launcherDirectory(options.home);
  await mkdir(directory, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), "hypersmith-qlik-"));
  try {
    const archive = join(scratch, asset.file);
    await writeFile(archive, bytes);
    await extract(archive, scratch, platform);
    const extracted = join(scratch, asset.binary);
    const target = installedQlikPath(options.home, platform);
    await writeFile(target, await readFile(extracted));
    if (platform !== "win32") {
      await chmod(target, 0o755);
    }
    return target;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Could not download qlik-cli (${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function extract(archive: string, destination: string, platform: NodeJS.Platform): Promise<void> {
  if (platform === "win32") {
    await execFileAsync("powershell.exe", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`,
    ]);
    return;
  }
  await execFileAsync("tar", ["-xzf", archive, "-C", destination]);
}
