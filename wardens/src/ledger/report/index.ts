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
} from "./render.ts";

/** `wardens ledger report` (spec "Report"). Exit 0 whenever a report is printed; exit 2 otherwise, with nothing on stdout. */

export type ReportResult = { exitCode: 0 | 2; stdout: string; stderr: string };

export type ReportDeps = {
  gh: GhRunner;
  now: () => Date;
  /** The issue-repository sidecar value of the primary checkout (`readRepo`), or null. */
  sidecar: string | null;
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
    const pulls = fetchMergedPulls(
      deps.gh,
      input.repo,
      input.fromMs,
      input.toMs,
    );
    // Task 6b adds calls 5 and 6 here; Task 7 adds the Ledger read.
    const metrics = collectGithubMetrics(deps.gh, input.repo, pulls);
    const report: Report = reportSchema.parse({
      v: 1,
      window: {
        since: input.since,
        until: input.until,
        backfill: input.backfill,
      },
      sources: { repo: input.repo, repo_from: input.repoFrom },
      metrics,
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
