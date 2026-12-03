import { ledgerCoverageStart, type ProjectLedger } from "./coverage.ts";
import {
  checkGhVersion,
  fetchMergedPulls,
  type GhRunner,
  ReportError,
} from "./gh.ts";
import { parseReportInput, type ReportArgs } from "./input.ts";
import { collectGithubMetrics } from "./metrics.ts";
import {
  githubCriteria,
  type Report,
  renderMarkdown,
  reportSchema,
  unavailableBlock,
} from "./render.ts";

/** `wardens ledger report` (spec "Report"). Exit 0 whenever a report is printed; exit 2 otherwise, with nothing on stdout. */

export type ReportResult = { exitCode: 0 | 2; stdout: string; stderr: string };

export type ReportDeps = {
  gh: GhRunner;
  now: () => Date;
  /** The issue-repository sidecar value of the primary checkout (`readRepo`), or null. */
  sidecar: string | null;
  /**
   * The `<project>` Ledger directory (`~/.local/state/panopticon/ledger/<project>`) and its project
   * name, from `projectLedgerDir`, or null/absent when there is none. `cli.ts` passes it; only
   * records whose `project` equals this name count for the coverage start.
   */
  ledger?: ProjectLedger | null;
};

const PREFIX = "wardens ledger report: ";

function failure(message: string): ReportResult {
  return { exitCode: 2, stdout: "", stderr: `${PREFIX}${message}\n` };
}

export function runLedgerReport(
  args: ReportArgs,
  deps: ReportDeps,
): ReportResult {
  const parsed = parseReportInput(args, deps.sidecar, deps.now());
  if (!parsed.ok) {
    return failure(parsed.error);
  }
  const { input } = parsed;
  try {
    checkGhVersion(deps.gh);
    const merged = fetchMergedPulls(deps.gh, input.repo);
    // Task 7 adds the Ledger metrics; 6b reads only the coverage start from the Ledger.
    const metrics = collectGithubMetrics(deps.gh, input.repo, merged, input);
    const coverageStart = ledgerCoverageStart(deps.ledger ?? null);
    const report: Report = reportSchema.parse({
      v: 1,
      window: {
        since: input.since,
        until: input.until,
        backfill: input.backfill,
      },
      sources: {
        repo: input.repo,
        repo_from: input.repoFrom,
        ledger_coverage_start: coverageStart,
      },
      metrics,
      unavailable: unavailableBlock(
        coverageStart,
        input.fromMs,
        input.backfill,
      ),
      criteria: githubCriteria(metrics),
    });
    const stdout = input.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : renderMarkdown(report, { sidecarDiffers: input.sidecarDiffers });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (error) {
    if (error instanceof ReportError) {
      return failure(error.message);
    }
    throw error;
  }
}
