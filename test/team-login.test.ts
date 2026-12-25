import { describe, expect, it } from "vitest";
import { findAdminContexts } from "../src/core/context/adminContext";
import {
  formatTeamLogin,
  parseTeamLogin,
  planTeamLogin,
  runTeamLogin,
  teamContext,
} from "../src/core/context/teamLogin";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const URL = "https://acme.eu.qlikcloud.com";
const SECRET = "secret-value";
const signIn = async () => ({ userId: "bot-1", subject: "qlikbot\\client-1", canOpenApp: async () => true });
const sleep = async () => undefined;

function tenant(clients: unknown[] = [], users: unknown[] = []): FakeCli {
  return new FakeCli((args) => {
    const command = args.join(" ");
    const json = (value: unknown) => ({ stdout: JSON.stringify(value) });
    if (command.startsWith("context ls")) {
      return { stdout: contextTable([{ name: "acme", current: true, server: URL }]) };
    }
    if (command.startsWith("oauth-client ls")) return json(clients);
    if (command.startsWith("oauth-client create")) {
      return json({ clientId: "client-1", clientSecret: SECRET, clientSecrets: [{ hint: "first" }] });
    }
    if (command.startsWith("oauth-client client-secret create")) return json({ clientSecret: SECRET, hint: "next" });
    if (command.startsWith("user ls")) return json(users);
    if (command.startsWith("user me")) return json({ id: "bot-1", subject: "qlikbot\\client-1" });
    if (command.startsWith("license assignment")) {
      return json([{ subject: "qlikbot\\client-1", type: "professional" }]);
    }
    if (command.startsWith("space ls")) {
      return json([
        { id: "s1", name: "Sales dev", type: "shared" },
        { id: "s2", name: "Sales prod", type: "managed" },
        { id: "s3", name: "Raw", type: "data" },
      ]);
    }
    return json([]);
  });
}

const changes = (cli: FakeCli) => cli.invocations().filter((call) => / (create|rm|update|use) /.test(call));

describe("the team login line", () => {
  it("survives a password manager", () => {
    const line = formatTeamLogin(URL, { clientId: "client-1", secret: SECRET });
    expect(line).not.toContain("\n");
    expect(parseTeamLogin(`  ${line}\n`)).toEqual({ tenantUrl: URL, clientId: "client-1", clientSecret: SECRET });
  });

  it("refuses anything else, without repeating it", () => {
    for (const text of ["", URL, `${URL} client-1`, `client-1 ${SECRET} ${URL}`]) {
      expect(() => parseTeamLogin(text)).toThrow("not a team login");
      expect(() => parseTeamLogin(text)).not.toThrow(SECRET);
    }
  });
});

describe("finding a login that can create clients", () => {
  const contexts = [
    { name: "acme-team", current: true, server: URL },
    { name: "acme", current: false, server: URL },
    { name: "expired", current: false, server: URL },
    { name: "other", current: false, server: "https://other.eu.qlikcloud.com" },
  ];
  const cli = (admins: string[]) =>
    new FakeCli((args) => {
      const context = args.at(-1)!;
      if (args[0] === "context") return { stdout: contextTable(contexts) };
      if (args[0] === "user") return { stdout: JSON.stringify({ id: "b", subject: "qlikbot\\client-1" }) };
      if (context === "expired") return { stderr: "401 Unauthorized", exitCode: 1 };
      return admins.includes(context) ? { stdout: "[]" } : { stderr: "403 Forbidden", exitCode: 1 };
    });

  it("uses the active context without asking the others", async () => {
    const active = cli(["acme-team"]);
    expect((await findAdminContexts(active)).admins).toEqual(["acme-team"]);
    expect(active.calls).toHaveLength(2);
  });

  it("finds another one for the same tenant only", async () => {
    expect(await findAdminContexts(cli(["acme", "other"]))).toEqual({
      active: "acme-team",
      host: "acme.eu.qlikcloud.com",
      admins: ["acme"],
      isClient: true,
    });
    expect((await findAdminContexts(cli([]))).admins).toEqual([]);
  });
});

describe("creating a team login", () => {
  it("creates the client as the admin, adds it to the chosen spaces, and connects", async () => {
    const cli = tenant();
    const plan = await planTeamLogin(cli);
    expect(changes(cli)).toEqual([]);
    expect(plan.spaces.map((space) => space.roles)).toEqual([
      ["producer", "codeveloper"],
      ["consumer", "publisher"],
      ["dataconsumer"],
    ]);
    const result = await runTeamLogin(cli, plan, plan.spaces.slice(0, 1), { signIn, sleep });
    expect(result).toEqual({ login: `${URL} client-1 ${SECRET}`, contextName: "acme-team", problems: [] });
    expect(changes(cli).map((call) => call.split(" --")[0])).toEqual([
      "oauth-client create",
      "space assignment create",
      "context create acme-team",
      "context use acme-team",
    ]);
    expect(changes(cli)[1]).toContain("--spaceId s1 --type user --assigneeId bot-1 --roles producer,codeveloper");
    expect(changes(cli)[1]).toContain("--context acme");
  });

  it("removes the new secret, and does not show it, when the client cannot sign in", async () => {
    const cli = tenant([{ clientId: "client-1", clientName: "Qlik Forge", clientSecrets: [{ hint: "team" }] }]);
    const failing = async () => {
      throw new Error(`refused ${SECRET}`);
    };
    const error = await runTeamLogin(cli, await planTeamLogin(cli), [], { signIn: failing, sleep }).catch((e) => e);
    expect(error.message).toContain("refused ***");
    expect(changes(cli).join()).toContain("client-secret rm next");
    expect(changes(cli).join()).not.toContain("rm team");
  });

  it("adds an existing client to spaces without a new secret", async () => {
    const cli = tenant(
      [{ clientId: "client-1", clientName: "Qlik Forge", clientSecrets: [{ hint: "team" }] }],
      [{ id: "bot-1", subject: "qlikbot\\client-1" }],
    );
    const plan = await planTeamLogin(cli);
    const result = await runTeamLogin(cli, plan, plan.spaces.slice(1, 2), { spacesOnly: true });
    expect(result).toEqual({ problems: [] });
    expect(changes(cli)).toHaveLength(1);
    expect(changes(cli)[0]).toContain("--assigneeId bot-1 --roles consumer,publisher");
  });
});

describe("the context of a team login", () => {
  const target = { tenantUrl: URL, tenantHost: "acme.eu.qlikcloud.com" };
  it("replaces the one for the same tenant, never another tenant's", () => {
    expect(teamContext([], target)).toEqual({ name: "acme-team", replace: false });
    expect(teamContext([{ name: "acme-team", current: true, server: URL }], target)).toEqual({
      name: "acme-team",
      replace: true,
    });
    const other = { name: "acme-team", current: true, server: "https://acme.us.qlikcloud.com" };
    expect(teamContext([other], target)).toEqual({ name: "acme-team-2", replace: false });
  });
});
