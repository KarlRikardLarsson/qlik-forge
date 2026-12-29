import { describe, expect, it } from "vitest";
import { parseVerifyConfig } from "../src/core/verify/config";
import {
  describeContext,
  islandSelectionFields,
  parseBookmarkList,
  parseFieldValues,
  pickDefaultFieldValue,
  resolveVerifyContext,
} from "../src/core/verify/context";
import { evaluateMeasureAssertion } from "../src/core/verify/checks";
import { FakeCli } from "./helpers/fakeCli";

describe("verify-data evaluation context", () => {
  it("parses defaultBookmark and defaultSelections", () => {
    const loaded = parseVerifyConfig(
      JSON.stringify({
        defaultBookmark: "Month close",
        defaultSelections: { "Select Range": ["CM"], "Select Scale": ["KR"] },
        measures: [{ name: "AC", expression: "Sum(Amount)" }],
      }),
    );
    expect(loaded.apps[0]?.defaultBookmark).toBe("Month close");
    expect(loaded.apps[0]?.defaultSelections).toEqual({
      "Select Range": ["CM"],
      "Select Scale": ["KR"],
    });
  });

  it("picks Select* fields from island tables", () => {
    expect(
      islandSelectionFields({
        tables: [
          { name: "FACT", rowCount: 10, fieldCount: 2, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "Select Range", rowCount: 6, fieldCount: 4, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "Select Calender", rowCount: 24, fieldCount: 2, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
        ],
        fields: [
          { name: "Select Range", srcTables: ["Select Range"], isSystem: false, isSynthetic: false },
          { name: "Range", srcTables: ["Select Range"], isSystem: false, isSynthetic: false },
          { name: "Select Year", srcTables: ["Select Calender"], isSystem: false, isSynthetic: false },
          { name: "Select MonthNameLong", srcTables: ["Select Calender"], isSystem: false, isSynthetic: false },
        ],
      }),
    ).toEqual(["Select Year", "Select MonthNameLong", "Select Range"]);
  });

  it("prefers the current year and month when those values exist", () => {
    const now = new Date("2026-12-29T00:00:00Z");
    expect(pickDefaultFieldValue("Select Year", ["2025", "2026"], now)).toBe("2026");
    expect(pickDefaultFieldValue("Select MonthNameLong", ["January", "December"], now)).toBe("December");
    expect(pickDefaultFieldValue("Select Range", ["CM", "YTD"], now)).toBe("CM");
  });

  it("uses a default bookmark before island selections", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "bookmark") {
        return {
          stdout: JSON.stringify([{ qInfo: { qId: "bm-1" }, title: "Opening", qIsDefault: true }]),
        };
      }
      return { stdout: "[]" };
    });
    const context = await resolveVerifyContext({
      cli,
      appId: "app-1",
      metadata: {
        tables: [
          { name: "Select Range", rowCount: 2, fieldCount: 1, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
        ],
        fields: [{ name: "Select Range", srcTables: ["Select Range"], isSystem: false, isSynthetic: false }],
      },
    });
    expect(context.source).toBe("bookmark");
    expect(context.bookmarkId).toBe("bm-1");
    expect(describeContext(context)).toMatch(/Opening/);
  });

  it("records island defaults from field values when no bookmark exists", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "bookmark") {
        return { stdout: "[]" };
      }
      if (args[0] === "app" && args[1] === "values") {
        return { stdout: JSON.stringify([{ qText: args[2] === "Select Scale" ? "KR" : "CM" }]) };
      }
      return { stdout: "[]" };
    });
    const context = await resolveVerifyContext({
      cli,
      appId: "app-1",
      metadata: {
        tables: [
          { name: "Select Range", rowCount: 2, fieldCount: 1, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
          { name: "Select Scale", rowCount: 3, fieldCount: 1, keyFieldCount: 0, isSystem: false, isSynthetic: false, isLoose: false },
        ],
        fields: [
          { name: "Select Range", srcTables: ["Select Range"], isSystem: false, isSynthetic: false },
          { name: "Select Scale", srcTables: ["Select Scale"], isSystem: false, isSynthetic: false },
        ],
      },
    });
    expect(context.source).toBe("islands");
    expect(context.selections).toEqual({ "Select Range": ["CM"], "Select Scale": ["KR"] });
  });

  it("explains why a measure stayed not checked", () => {
    const result = evaluateMeasureAssertion(
      { name: "AC", expression: "AC", tolerancePct: 0 },
      { numeric: null, text: "-" },
      { numeric: null, text: "-" },
      { notCheckedReason: "AC was empty in both apps after applying island defaults (Select Range=CM)." },
    );
    expect(result.status).toBe("NOT_CHECKED");
    expect(result.notCheckedReason).toMatch(/Select Range=CM/);
  });

  it("parses bookmark lists and field values", () => {
    expect(parseBookmarkList(JSON.stringify([{ id: "bm-2", title: "Default", isDefault: true }]))).toEqual([
      { id: "bm-2", title: "Default", isDefault: true },
    ]);
    expect(parseFieldValues(JSON.stringify([{ qText: "KR" }, { qText: "TKR" }]))).toEqual(["KR", "TKR"]);
  });
});
