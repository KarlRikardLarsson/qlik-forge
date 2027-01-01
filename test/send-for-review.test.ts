import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { GitHubApi } from "../src/core/gitops/githubApi";
import { approveAndPublish, sendForReview } from "../src/core/review/send";
import type { GitRunner } from "../src/core/unbuild/gitCheck";

function fakeGit(state: { branch: string; files: string[]; calls: string[][] }): GitRunner {
  return async (args) => {
    state.calls.push(args);
    if (args[0] === "remote") {
      return { stdout: "https://github.com/acme/reports.git\n", stderr: "", exitCode: 0 };
    }
    if (args[0] === "status") {
      return { stdout: state.files.map((file) => ` M ${file}`).join("\n"), stderr: "", exitCode: 0 };
    }
    if (args[0] === "branch") {
      return { stdout: `${state.branch}\n`, stderr: "", exitCode: 0 };
    }
    if (args[0] === "checkout") {
      state.branch = args[2] ?? state.branch;
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    if (args[0] === "config" && args.length === 2) {
      return { stdout: "Ada\n", stderr: "", exitCode: 0 };
    }
    if (args[0] === "diff") {
      return { stdout: `${state.files.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    if (args[0] === "commit") {
      state.files = [];
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  };
}

describe("send for review and approve", () => {
  it("saves changes on a review branch, pushes, and opens a review with the session token", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-review-"));
    await mkdir(join(root, "apps", "Sales", "src"), { recursive: true });
    await writeFile(
      join(root, "apps", "Sales", "src", "measures.json"),
      JSON.stringify([{ qMetaDef: { title: "Revenue" } }]),
    );
    const state = { branch: "main", files: ["apps/Sales/src/measures.json"], calls: [] as string[][] };
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const api: GitHubApi = async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === "GET" && path.includes("/pulls?")) {
        return { status: 200, json: [] };
      }
      if (method === "POST" && path.endsWith("/pulls")) {
        return { status: 201, json: { html_url: "https://github.com/acme/reports/pull/4", number: 4 } };
      }
      return { status: 200, json: {} };
    };
    let pushed: { branch: string; token: string } | undefined;
    const result = await sendForReview({
      root,
      token: "session-token",
      api,
      git: fakeGit(state),
      push: async (_root, branch, token) => {
        pushed = { branch, token };
      },
    });
    expect(state.calls.some((args) => args[0] === "checkout" && args[1] === "-b" && args[2]?.startsWith("review/"))).toBe(true);
    expect(state.calls.some((args) => args[0] === "commit" && args.includes("Update Sales"))).toBe(true);
    expect(pushed).toEqual({ branch: state.branch, token: "session-token" });
    expect(calls.some((call) => call.method === "POST" && call.path === "/repos/acme/reports/pulls")).toBe(true);
    const created = calls.find((call) => call.method === "POST");
    expect(JSON.stringify(created?.body)).toContain("Revenue");
    expect(JSON.stringify(created?.body)).not.toMatch(/pull request|commit/i);
    expect(result.url).toBe("https://github.com/acme/reports/pull/4");
  });

  it("publishes the open review", async () => {
    const state = { branch: "review/now", files: [], calls: [] as string[][] };
    const calls: string[] = [];
    const api: GitHubApi = async (method, path) => {
      calls.push(`${method} ${path}`);
      if (method === "GET") {
        return { status: 200, json: [{ number: 4, html_url: "https://github.com/acme/reports/pull/4" }] };
      }
      return { status: 200, json: { merged: true } };
    };
    const result = await approveAndPublish({ root: "/tmp", api, git: fakeGit(state) });
    expect(calls.some((call) => call.startsWith("PUT /repos/acme/reports/pulls/4/merge"))).toBe(true);
    expect(result.url).toContain("/pull/4");
  });
});
