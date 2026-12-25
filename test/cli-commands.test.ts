import { describe, expect, it } from "vitest";
import {
  appBuildArgs,
  appListByNameArgs,
  appObjectPropertiesArgs,
  appObjectPublishArgs,
  appPublishCreateArgs,
  appPublishUpdateArgs,
  appUnbuildArgs,
  dataProductGetArgs,
  dataProductItemListArgs,
  licenseOverviewArgs,
  assertNoDataFlagAbsent,
  assertSafeBuildArgs,
  automationGetArgs,
  LIST_LIMIT,
  automationListArgs,
  containsNoDataFlag,
  reloadCreateArgs,
  reloadGetArgs,
  userMeArgs,
} from "../src/core/cli/commands";

describe("CLI argument builders", () => {
  it("uses --no-data only for unbuild", () => {
    expect(appUnbuildArgs("app-1", "/tmp/out")).toEqual([
      "app",
      "unbuild",
      "--app",
      "app-1",
      "--dir",
      "/tmp/out",
      "--no-data",
    ]);
  });

  it("builds with --no-reload and never passes forbidden flags", () => {
    const args = appBuildArgs("app-1", {
      objects: "objects/*.json",
      dimensions: "dimensions.json",
      measures: "measures.json",
    });
    expect(args).toContain("--no-reload");
    expect(containsNoDataFlag(args)).toBe(false);
    expect(args).not.toContain("--config");
    expect(args).not.toContain("--script");
    expect(args).not.toContain("--variables");
    expect(args).not.toContain("--connections");
    expect(args).not.toContain("--app-properties");
    expect(args).toEqual([
      "app",
      "build",
      "--app",
      "app-1",
      "--no-reload",
      "--objects",
      "objects/*.json",
      "--dimensions",
      "dimensions.json",
      "--measures",
      "measures.json",
    ]);
  });

  it("refuses --no-data on write commands", () => {
    expect(() => assertNoDataFlagAbsent(["app", "build", "--no-data"])).toThrow(/--no-data/);
    expect(containsNoDataFlag(appObjectPublishArgs("sheet-1", "app-1"))).toBe(false);
    expect(() =>
      assertSafeBuildArgs(["app", "build", "--app", "app-1", "--no-reload", "--config", "config.yml"]),
    ).toThrow(/--config/);
  });

  it("opens app objects with data for the pre-flight check", () => {
    expect(appObjectPropertiesArgs("appprops", "app-1")).toEqual([
      "app",
      "object",
      "properties",
      "appprops",
      "--app",
      "app-1",
      "--json",
    ]);
    expect(appObjectPropertiesArgs("appprops", "app-1")).not.toContain("--no-data");
  });

  it("uses the Reloads API commands", () => {
    expect(reloadCreateArgs("app-1")).toEqual(["reload", "create", "--appId", "app-1", "--json"]);
    expect(reloadGetArgs("reload-001")).toEqual(["reload", "get", "reload-001", "--json"]);
  });

  it("builds user and automation commands", () => {
    expect(userMeArgs()).toEqual(["user", "me", "--json"]);
    expect(automationListArgs()).toEqual(["automation", "ls", "--json", "--limit", LIST_LIMIT]);
    expect(automationGetArgs("auto-1")).toEqual(["automation", "get", "auto-1", "--json"]);
    expect(appListByNameArgs("app-1")).toEqual([
      "app",
      "ls",
      "--name",
      "app-1",
      "--json",
      "--limit",
      LIST_LIMIT,
    ]);
    expect(appPublishCreateArgs("app-1", "managed-1")).toEqual([
      "app",
      "publish",
      "create",
      "app-1",
      "--spaceId",
      "managed-1",
      "--json",
    ]);
    expect(appPublishUpdateArgs("app-1", "published-1")).toEqual([
      "app",
      "publish",
      "update",
      "app-1",
      "--targetId",
      "published-1",
      "--json",
    ]);
    expect(licenseOverviewArgs()).toEqual(["license", "overview", "--json"]);
    expect(dataProductItemListArgs()).toEqual([
      "item",
      "ls",
      "--resourceType",
      "dataproduct",
      "--json",
      "--limit",
      LIST_LIMIT,
    ]);
    expect(dataProductGetArgs("dp-1")).toEqual([
      "data-governance",
      "data-product",
      "get",
      "dp-1",
      "--json",
    ]);
  });
});
