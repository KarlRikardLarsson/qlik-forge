import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGitHubRepository, type GitHubAccessError, type GitHubCli } from "../src/core/gitops/github";
import { isRepositoryName, planPublish, publishFolder } from "../src/core/gitops/publishFolder";

let root: string;
const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function fakeGh(exitCode = 0): { gh: GitHubCli; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    gh: async (args) => {
      calls.push(args);
      return args[0] === "api"
        ? { stdout: JSON.stringify({ login: "acme", id: 7 }), stderr: "", exitCode: 0 }
        : { stdout: "", stderr: exitCode ? "name already exists" : "", exitCode };
    },
  };
}

beforeEach(async () => {
  // No identity from this computer, so the test shows where the commit's author comes from.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  root = join(await mkdtemp(join(tmpdir(), "qlik-forge-publish-")), "New customer (1)");
  await mkdir(root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(join(root, ".."), { recursive: true, force: true });
});

describe("publishing a folder", () => {
  it("commits what .gitignore leaves, to a private repository, on main", async () => {
    await writeFile(join(root, ".gitignore"), "secret.txt\n");
    await writeFile(join(root, "secret.txt"), "x");
    await writeFile(join(root, "app.json"), "{}");
    const { gh, calls } = fakeGh();
    const plan = await planPublish(root, gh);
    expect(plan).toMatchObject({
      suggestedName: "acme/New-customer-1",
      files: [".gitignore", "app.json"],
      isRepository: false,
    });
    expect(existsSync(join(root, ".git"))).toBe(false);
    await publishFolder(root, "acme/new", plan, gh);
    expect(git("ls-files").split("\n")).toEqual([".gitignore", "app.json"]);
    expect(git("branch", "--show-current")).toBe("main");
    expect(git("log", "-1", "--format=%an <%ae>")).toBe("acme <7+acme@users.noreply.github.com>");
    expect(calls.at(-1)).toEqual(["repo", "create", "acme/new", "--private", "--source", root, "--remote", "origin", "--push"]);
  });

  it("leaves changes alone when there are commits, and can be tried again", async () => {
    const plan = await planPublish(root, fakeGh().gh);
    expect(plan.files).toEqual([]);
    await expect(publishFolder(root, "acme/new", plan, fakeGh(1).gh)).rejects.toThrow("name already exists");

    await writeFile(join(root, "draft.txt"), "x");
    const again = await planPublish(root, fakeGh().gh);
    expect(again).toMatchObject({ files: undefined, isRepository: true });
    await publishFolder(root, "acme/new", again, fakeGh().gh);
    expect(git("status", "--porcelain")).toBe("?? draft.txt");
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });

  it("tells a folder without a remote from one that belongs elsewhere", async () => {
    const problem = () => readGitHubRepository(root, fakeGh().gh).catch((error: GitHubAccessError) => error.problem);
    expect(await problem()).toBe("not-published");
    git("init", "-q");
    git("remote", "add", "origin", "https://gitlab.com/acme/reports.git");
    expect(await problem()).toBe("no-repository");
    const signedOut: GitHubCli = async () => ({ stdout: "", stderr: "gh auth login", exitCode: 4 });
    await expect(planPublish(root, signedOut)).rejects.toMatchObject({ problem: "signed-out" });
  });

  it("accepts only owner/name", () => {
    expect(["acme/reports", "a-b/c.d_e"].every(isRepositoryName)).toBe(true);
    expect(["reports", "acme/", "acme/a b", "--public/x", "a/b/c", "acme/.."].some(isRepositoryName)).toBe(false);
  });
});
