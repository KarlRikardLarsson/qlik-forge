import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAccessDeniedResult, isAccessDeniedText } from "../src/core/parsers/access";
import { parseAppId, parseAppSpaceMetadata, parseApps } from "../src/core/parsers/apps";
import { parseContexts } from "../src/core/parsers/contexts";
import { parseAppObjects, unpublishedSheets } from "../src/core/parsers/objects";
import { parseReloadRecord } from "../src/core/parsers/reload";
import { parseSpaces } from "../src/core/parsers/spaces";

const fixtures = join(__dirname, "fixtures", "cli");

function readFixture(name: string): string {
  return readFileSync(join(fixtures, name), "utf8");
}

describe("context parser", () => {
  it("reads the table of qlik-cli 4.1", () => {
    expect(parseContexts(readFixture("contexts-4.1.txt"))).toEqual([
      { name: "demo", current: true, server: "https://demo.example.com" },
      { name: "other one", current: false, server: "https://other.example.com" },
    ]);
  });

  it("reads a table that marks the context in front of its name", () => {
    expect(parseContexts(readFixture("contexts-table.txt"))).toMatchObject([
      { name: "development", current: true },
      { name: "staging", current: false },
    ]);
  });

  it("finds no contexts in an empty table", () => {
    expect(parseContexts("name     server     current     comment\n")).toEqual([]);
  });
});

describe("space and app parsers", () => {
  it("parses spaces from JSON", () => {
    const spaces = parseSpaces(readFixture("spaces.json"));
    expect(spaces).toEqual([
      { id: "space-shared-001", name: "Analytics", type: "shared", ownerId: "user-001" },
      { id: "space-managed-002", name: "Published Reports", type: "managed", ownerId: "user-002" },
    ]);
  });

  it("prefers resourceId as the app id", () => {
    const apps = parseApps(readFixture("apps.json"));
    expect(apps[0]).toMatchObject({
      id: "11111111-2222-3333-4444-555555555555",
      name: "Sales Overview",
      spaceId: "space-shared-001",
    });
    expect(apps[1]?.id).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  });

  it("reads an app id from app get output", () => {
    expect(parseAppId('{"attributes":{"id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}}')).toBe(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
  });

  it("reads personal and shared space metadata from app get payloads", () => {
    expect(parseAppSpaceMetadata('{"attributes":{"id":"app-1","spaceId":""}}')).toEqual({
      spaceId: "",
      spaceIdPresent: true,
      spaceType: undefined,
    });
    expect(
      parseAppSpaceMetadata(
        '{"resourceAttributes":{"spaceId":"space-shared-001"},"spaceType":"shared"}',
      ),
    ).toMatchObject({
      spaceId: "space-shared-001",
      spaceIdPresent: true,
      spaceType: "shared",
    });
    expect(parseAppSpaceMetadata('{"attributes":{"id":"app-1","name":"Sales"}}')).toEqual({
      spaceId: undefined,
      spaceIdPresent: false,
      spaceType: undefined,
    });
  });
});

describe("reload and object parsers", () => {
  it("parses reload records", () => {
    expect(parseReloadRecord(readFixture("reload-queued.json"))).toMatchObject({
      id: "reload-001",
      status: "QUEUED",
    });
  });

  it("finds unpublished sheets", () => {
    const objects = parseAppObjects(
      JSON.stringify([
        { qId: "sheet-1", qType: "sheet", qMeta: { title: "Draft", published: false } },
        { qId: "sheet-2", qType: "sheet", qMeta: { title: "Live", published: true } },
        { qId: "kpi-1", qType: "kpi", title: "KPI" },
      ]),
    );
    expect(unpublishedSheets(objects).map((item) => item.id)).toEqual(["sheet-1"]);
  });
});

describe("access denied detection", () => {
  it("matches common qlik-cli access denied messages", () => {
    expect(isAccessDeniedText("Error: Access denied")).toBe(true);
    expect(isAccessDeniedText('{"error":{"code":5,"message":"Access denied"}}')).toBe(true);
    expect(isAccessDeniedResult("", "Access Denied", 1)).toBe(true);
    expect(isAccessDeniedResult("[]", "", 0)).toBe(false);
  });
});
