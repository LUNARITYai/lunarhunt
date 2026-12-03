import { loadCharterAt } from "../../charter.ts";
import { readLedgerDirectory } from "../reader.ts";
import { ledgerRecordSchema, UNKNOWN_PROJECT } from "../record.ts";
import { ledgerProjectDirectory } from "../writer.ts";

export type ProjectLedger = { dir: string; project: string };

/**
 * The `<project>` Ledger directory the writer uses, with its project name: the Charter's `project`
 * read from the trusted primary, under the trusted home, with the record schema's own project rule.
 * Null when the home, the primary, the Charter or the project name is unusable (`_unknown`
 * included): the report then shows coverage "none". Never throws.
 */
export function projectLedgerDir(
  home: string | null,
  primary: string | null,
): ProjectLedger | null {
  if (home === null || primary === null) {
    return null;
  }
  try {
    const loaded = loadCharterAt(primary);
    if (!loaded.ok) {
      return null;
    }
    const project = ledgerRecordSchema.shape.project.safeParse(
      loaded.charter.project,
    );
    return project.success && project.data !== UNKNOWN_PROJECT
      ? {
          dir: ledgerProjectDirectory(home, project.data),
          project: project.data,
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * "Ledger coverage start" (spec "Report", "Inputs"): the earliest `ts` among `<project>` records,
 * read with the Ledger reader. Only records whose `project` field equals the resolved project
 * count: `_unknown` and any other name in the file are ignored. `ledger` is null when there is no
 * directory; a missing or empty directory also gives null. Only `ts` is kept: Task 7 reads the
 * rest of the records.
 */
export function ledgerCoverageStart(
  ledger: ProjectLedger | null,
): string | null {
  if (ledger === null) {
    return null;
  }
  let earliest: string | null = null;
  readLedgerDirectory(ledger.dir, (record) => {
    // `ts` is an ISO string with milliseconds, so string order is time order.
    if (
      record.project === ledger.project &&
      (earliest === null || record.ts < earliest)
    ) {
      earliest = record.ts;
    }
  });
  return earliest;
}
