import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const loadSummary = () => import("../scripts/eval-e2e-summary.mjs");

describe("E2E eval scorecard", () => {
  it("formats an all-pass scorecard table with durations and timings", async () => {
    const { formatScorecard } = await loadSummary();
    const markdown = formatScorecard(
      [
        {
          name: "cli",
          passed: true,
          seconds: 3.45,
          timings: { "cli downloads a space with 3 apps": 1520 },
        },
        {
          name: "browse",
          passed: true,
          seconds: 12.1,
          timings: {},
        },
      ],
      { wallSeconds: 14.2, latencyMs: 150 },
    );

    expect(markdown).toContain("## Hypersmith E2E Eval Scorecard");
    expect(markdown).toContain("**Result:** PASS (2/2 journeys passed)");
    expect(markdown).toContain("**Wall time:** 14.2s");
    expect(markdown).toContain("**Simulated latency:** 150ms");
    expect(markdown).toContain("| `cli` | PASS | 3.5s | cli downloads a space with 3 apps: 1.5s | — |");
    expect(markdown).toContain("| `browse` | PASS | 12.1s | — | — |");
    expect(markdown).not.toContain("### Failure Details");
  });

  it("includes escaped error notes and collapsible failure details when a journey fails", async () => {
    const { formatScorecard } = await loadSummary();
    const markdown = formatScorecard(
      [
        { name: "cli", passed: true, seconds: 2.0, timings: {} },
        {
          name: "build",
          passed: false,
          seconds: 19.8,
          timings: {},
          error: "AssertionError: Expected | pipe\n    at build (verify.mjs:100:5)",
        },
      ],
      {
        wallSeconds: 20.1,
        latencyMs: 150,
        stepTails: { build: "1.0s  open the Hypersmith view\n2.5s  Sales: button Safe Build" },
      },
    );

    expect(markdown).toContain("**Result:** FAIL (1/2 journeys passed, 1 failed)");
    expect(markdown).toContain("| `build` | FAIL | 19.8s | — | AssertionError: Expected \\| pipe |");
    expect(markdown).toContain("### Failure Details");
    expect(markdown).toContain("<details><summary><code>build</code> failure log</summary>");
    expect(markdown).toContain("Last recorded steps:");
    expect(markdown).toContain("2.5s  Sales: button Safe Build");
  });

  it("handles missing or empty results gracefully", async () => {
    const { formatScorecard } = await loadSummary();
    const markdown = formatScorecard([], { wallSeconds: 5.0 });

    expect(markdown).toContain("FAIL (no journey results recorded)");
    expect(markdown).toContain("No `results.json` entries were produced");
  });

  it("stays aligned with the journeys declared in verify.mjs", async () => {
    const { EXPECTED_JOURNEYS } = await loadSummary();
    const verifySource = await readFile(
      join(process.cwd(), ".claude/skills/verify-hypersmith/scripts/verify.mjs"),
      "utf8",
    );
    const match = verifySource.match(/const journeys = \{([^}]+)\};/);
    expect(match).not.toBeNull();
    const declared = match![1]!
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const quoted = entry.match(/^["']([^"']+)["']\s*:/);
        if (quoted) {
          return quoted[1];
        }
        return entry.split(":")[0]!.trim();
      });

    expect(declared).toEqual([...EXPECTED_JOURNEYS]);
    expect(declared).toHaveLength(EXPECTED_JOURNEYS.length);
  });

  it("shows first-run step counts on the scorecard", async () => {
    const { formatScorecard } = await loadSummary();
    const markdown = formatScorecard([
      {
        name: "first-run",
        passed: true,
        seconds: 17,
        timings: { msToFirstBuild: 8886 },
        firstRun: { stepsAfterCli: 8, promptsAfterCli: 3, msToFirstBuild: 9799, deadEnds: ["a"] },
      },
    ]);
    expect(markdown).toContain("stepsAfterCli 8, promptsAfterCli 3, 9799 ms, 1 dead ends");
  });
});
