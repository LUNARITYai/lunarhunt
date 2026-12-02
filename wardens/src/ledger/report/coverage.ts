import { readLedgerDirectory } from "../reader.ts";
import { UNKNOWN_PROJECT } from "../record.ts";

/**
 * "Ledger coverage start" (spec "Report", "Inputs"): the earliest `ts` among `<project>` records,
 * read with the Ledger reader. `_unknown` records do not count. `dir` is the `<project>`
 * directory, or null when there is none; a missing or empty directory also gives null. Only `ts`
 * is kept: Task 7 reads the rest of the records.
 */
export function ledgerCoverageStart(dir: string | null): string | null {
  if (dir === null) {
    return null;
  }
  let earliest: string | null = null;
  readLedgerDirectory(dir, (record) => {
    // `ts` is an ISO string with milliseconds, so string order is time order.
    if (
      record.project !== UNKNOWN_PROJECT &&
      (earliest === null || record.ts < earliest)
    ) {
      earliest = record.ts;
    }
  });
  return earliest;
}
