import { errorMessage } from "../errors";
import { mapParallel } from "../parallel";
import type { BatchSummary } from "../types";

const PARALLEL_FETCHES = 6;

export type DownloadProgress<T> = (item: T, index: number, total: number) => void;

/** Fetches a few at a time, then writes one by one, so that items with the same file name always end the same way. */
export async function downloadBatch<T extends { id: string; name: string }, F>(
  items: T[],
  fetch: (item: T) => Promise<F>,
  write: (item: T, fetched: F) => Promise<unknown>,
  onProgress?: DownloadProgress<T>,
): Promise<BatchSummary> {
  const fetched = await mapParallel(items, PARALLEL_FETCHES, async (item, index) => {
    onProgress?.(item, index, items.length);
    return fetch(item).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  });
  const summary: BatchSummary = { succeeded: [], skipped: [], failed: [] };
  for (const [index, { id, name }] of items.entries()) {
    const result = fetched[index]!;
    try {
      if ("error" in result) {
        throw result.error;
      }
      await write(items[index]!, result.value);
      summary.succeeded.push({ name, id, status: "succeeded" });
    } catch (error) {
      const reason = errorMessage(error);
      summary.failed.push({ name, id, status: "failed", reason });
    }
  }
  return summary;
}
