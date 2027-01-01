import { describe, expect, it } from "vitest";
import { readOpenReviewUrl, readPublishFailure, statusLabel } from "../src/core/review/status";

describe("review status", () => {
  it("names draft, in review, published, and failed", () => {
    expect(statusLabel({ status: "Draft" })).toBe("Draft");
    expect(statusLabel({ status: "In review", url: "https://github.com/acme/reports/pull/4" })).toBe("In review");
    expect(statusLabel({ status: "Published" })).toBe("Published");
    expect(statusLabel({ status: "Failed", detail: "Publishing failed." })).toBe("Failed");
  });

  it("reads an open review and a failed publish", async () => {
    const api = async (_method: string, path: string) => {
      if (path.includes("/pulls?")) {
        return { status: 200, json: [{ html_url: "https://github.com/acme/reports/pull/4" }] };
      }
      return {
        status: 200,
        json: { workflow_runs: [{ status: "completed", conclusion: "failure" }] },
      };
    };
    expect(await readOpenReviewUrl("acme/reports", "review/now", api)).toBe("https://github.com/acme/reports/pull/4");
    expect(await readPublishFailure("acme/reports", api)).toMatch(/Publishing failed/);
  });
});
