import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("git test environment isolation", () => {
  it("ignores host global git config such as commit.gpgsign and core.fsmonitor", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "hypersmith-fake-home-"));
    const repo = await mkdtemp(join(tmpdir(), "hypersmith-git-iso-"));
    temps.push(fakeHome, repo);

    await writeFile(
      join(fakeHome, ".gitconfig"),
      ["[commit]", "\tgpgsign = true", "[core]", "\tfsmonitor = true", ""].join("\n"),
      "utf8",
    );

    const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
    execFileSync("git", ["init", "-q"], { cwd: repo, env });

    const effective = execFileSync("git", ["config", "--list"], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    expect(effective).not.toContain("commit.gpgsign=true");
    expect(effective).not.toContain("core.fsmonitor=true");
  });
});
