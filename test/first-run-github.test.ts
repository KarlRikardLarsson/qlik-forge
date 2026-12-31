import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { plainGitHubFailure, plainGitHubMessage } from "../src/extension/progress";

vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 15 },
  window: { withProgress: vi.fn() },
}));

describe("GitHub setup wording", () => {
  it("keeps HTTP codes and internal client type names out of user-facing errors", () => {
    const shown = plainGitHubMessage(
      'The OAuth client could not sign in to Qlik Cloud: denied (HTTP 400). Delete team-client under Administration > OAuth.',
    );
    expect(shown).not.toMatch(/HTTP|OAuth client type|team-client|Administration > OAuth/);
    expect(shown).toContain("GitHub client");
    const failure = plainGitHubFailure(
      'GitHub setup stopped: GitHub did not save QLIK_OAUTH_CLIENT_SECRET: HTTP 502 Already created: created the GitHub client "Hypersmith". Try GitHub Again continues with the same GitHub client.',
    );
    expect(failure).toContain("GitHub could not save the deploy credentials.");
    expect(failure).toContain('Already created: created the GitHub client "Hypersmith".');
    expect(failure).not.toContain("QLIK_");
    expect(failure).toContain("Try GitHub Again");
    expect(failure).not.toMatch(/HTTP|OAuth client type|QLIK_OAUTH/);
  });

  it("asks one sentence before GitHub setup and offers Details", async () => {
    const source = await readFile(join(process.cwd(), "src/extension/deploySetup.ts"), "utf8");
    expect(source).toContain("Let GitHub deploy this repository to the tenant?");
    expect(source).toContain('"Details"');
    expect(source).toContain("plainGitHubMessage");
    const progress = await readFile(join(process.cwd(), "src/extension/progress.ts"), "utf8");
    expect(progress).toContain("cancellable");
  });
});
