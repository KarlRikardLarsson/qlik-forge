import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installQlikCli, installedQlikPath, qlikCliAsset } from "../src/core/cli/installQlik";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("qlik-cli install", () => {
  it("pins a checksum for each supported desktop platform", () => {
    expect(qlikCliAsset("linux", "x64")?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(qlikCliAsset("darwin", "arm64")?.file).toBe("qlik-Darwin-x86_64.tar.gz");
    expect(qlikCliAsset("win32", "x64")?.binary).toBe("qlik.exe");
    expect(qlikCliAsset("linux", "arm64")).toBeUndefined();
  });

  it("refuses a download whose checksum does not match", async () => {
    const home = await mkdtemp(join(tmpdir(), "hypersmith-qlik-home-"));
    temps.push(home);
    await expect(
      installQlikCli({
        home,
        platform: "linux",
        arch: "x64",
        fetchBytes: async () => Buffer.from("not-the-archive"),
      }),
    ).rejects.toThrow(/checksum did not match/);
  });

  it("writes the verified binary into ~/.hypersmith/bin", async () => {
    if (process.platform === "win32") {
      return;
    }
    const home = await mkdtemp(join(tmpdir(), "hypersmith-qlik-home-"));
    temps.push(home);
    const archive = await readFile("/tmp/qlik-cli-install/qlik.tgz").catch(() => undefined);
    if (!archive) {
      return;
    }
    const digest = createHash("sha256").update(archive).digest("hex");
    expect(digest).toBe(qlikCliAsset("linux", "x64")?.sha256);
    const path = await installQlikCli({
      home,
      platform: "linux",
      arch: "x64",
      fetchBytes: async () => archive,
    });
    expect(path).toBe(installedQlikPath(home, "linux"));
    expect((await readFile(path)).subarray(0, 4).toString("utf8")).toBe("\x7fELF");
  });
});
