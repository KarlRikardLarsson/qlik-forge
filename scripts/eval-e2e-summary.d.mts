export interface E2EJourneyResult {
  name: string;
  passed: boolean;
  seconds: number;
  timings?: Record<string, number>;
  firstRun?: {
    stepsAfterCli?: number;
    promptsAfterCli?: number;
    msToFirstBuild?: number;
    deadEnds?: readonly string[];
  };
  error?: string;
}

export interface ScorecardOptions {
  wallSeconds?: number;
  latencyMs?: string | number;
  stepTails?: Readonly<Record<string, string>>;
}

export const EXPECTED_JOURNEYS: readonly string[];

export function formatScorecard(
  results: readonly E2EJourneyResult[],
  options?: ScorecardOptions,
): string;
