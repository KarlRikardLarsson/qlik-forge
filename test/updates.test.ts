import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { downloadRelease, isNewer, latestRelease } from "../src/core/update/release";

const content = new TextEncoder().encode("package");
const sha256 = createHash("sha256").update(content).digest("hex");

function answer(body: unknown, status = 200): typeof fetch {
  return async () => new Response(body instanceof Uint8Array ? body : JSON.stringify(body), { status });
}

function release(assetName: string) {
  return {
    tag_name: "v0.13.0",
    html_url: "https://example.com/release",
    assets: [
      { name: "qlik-forge.vsix", browser_download_url: "https://example.com/latest" },
      { name: assetName, browser_download_url: "https://example.com/versioned", digest: `sha256:${sha256}` },
    ],
  };
}

it.each([
  ["0.13.0", "0.12.0", true],
  ["0.10.0", "0.9.0", true],
  ["1.0.0", "0.99.99", true],
  ["0.12.0", "0.12.0", false],
  ["0.12.0", "0.13.0", false],
  ["0.12.9", "0.13.0", false],
  ["nightly", "0.12.0", false],
])("compares %s with %s", (candidate, current, expected) => {
  expect(isNewer(candidate, current)).toBe(expected);
});

it("finds the package that belongs to the release version", async () => {
  expect(await latestRelease(answer(release("qlik-forge-0.13.0.vsix")))).toEqual({
    version: "0.13.0",
    pageUrl: "https://example.com/release",
    downloadUrl: "https://example.com/versioned",
    sha256,
  });
});

it("rejects a release without its package, and an error from GitHub", async () => {
  await expect(latestRelease(answer(release("qlik-forge-0.12.0.vsix")))).rejects.toThrow("no Qlik Forge package");
  await expect(latestRelease(answer({}, 403))).rejects.toThrow("403");
  const offline: typeof fetch = () => Promise.reject(new TypeError("fetch failed"));
  await expect(latestRelease(offline)).rejects.toThrow("Could not reach GitHub");
});

it("rejects a download that differs from the published package", async () => {
  const found = await latestRelease(answer(release("qlik-forge-0.13.0.vsix")));
  expect(await downloadRelease(found, answer(content))).toEqual(content);
  await expect(downloadRelease(found, answer(new Uint8Array([1])))).rejects.toThrow("does not match");
});
