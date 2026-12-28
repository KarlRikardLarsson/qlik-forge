import { describe, expect, it } from "vitest";
import { findAdminContexts, findPersonalContexts } from "../src/core/context/adminContext";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const URL = "https://acme.eu.qlikcloud.com";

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

describe("finding a person's own login", () => {
  const subjects: Record<string, string> = { "acme-team": "qlikbot\\\\client-1", "acme-ci": "qlikbot\\\\client-2", acme: "auth0|me", other: "auth0|me" };
  const cli = (active: string) =>
    new FakeCli((args) => {
      if (args[0] === "context") {
        const names = [...Object.keys(subjects), "expired"];
        return {
          stdout: contextTable(
            names.map((name) => ({ name, current: name === active, server: name === "other" ? "https://other.eu.qlikcloud.com" : URL })),
          ),
        };
      }
      const subject = subjects[args.at(-1)!];
      return subject ? { stdout: `{"id":"u","subject":"${subject}"}` } : { stderr: "401 Unauthorized", exitCode: 1 };
    });

  it("offers the ones for the same tenant that work and are a person's", async () => {
    expect(await findPersonalContexts(cli("acme-team"))).toEqual({ name: "acme-team", server: URL, isClient: true, personal: ["acme"] });
  });

  it("leaves a person's active login alone", async () => {
    const own = cli("acme");
    expect(await findPersonalContexts(own)).toMatchObject({ isClient: false, personal: [] });
    expect(own.calls).toHaveLength(2);
  });
});
