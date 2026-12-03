import {
  type CheckRun,
  fetchCheckRuns,
  fetchMainCommits,
  fetchPrCommits,
  fetchReviewHeaders,
  fetchWorkflowRuns,
  type GhRunner,
  type Pull,
  pullsInWindow,
  type ReviewRole,
  type WorkflowRun,
} from "./gh.ts";
import { encodedHeadRef } from "./input.ts";

/**
 * GitHub metrics M1, M2 and B1 (spec "Metrics"). Pure arithmetic over parsed `gh` data; no title,
 * body or comment text exists here. Task 6b adds B2, B3, M5 and the GitHub half of M7 next to
 * these, fed by calls 5 and 6; Task 7 adds the Ledger metrics.
 */

export type Basis = "github" | "ledger" | "github+ledger";

/** Check runs named like this, from the `github-actions` app, are the required checks. */
export const REQUIRED_CHECKS = [
  "check",
  "contract",
  "charter-drift",
  "wardens-test",
] as const;
const REQUIRED_APP = "github-actions";
/** The commits endpoint returns at most this many commits; a PR at the limit is marked. */
export const COMMITS_LIMIT = 250;

export type M1Result = {
  basis: "github";
  available: true;
  count: number;
  prs: { number: number; tools: string[]; commits_truncated: boolean }[];
};

export type M2Result = {
  basis: "github";
  available: true;
  green: number;
  n: number;
  /** Percent with one decimal as a number, or null when `n` is 0. */
  rate_percent: number | null;
  ratio: string | null;
  prs: {
    number: number;
    first_sha: string;
    applicable: string[];
    green: boolean;
  }[];
  excluded: {
    number: number;
    reason: "unknown_first_sha" | "no_applicable_check";
  }[];
};

export type B1State = "missing" | "not_completed" | "not_success";

export type B1Result = {
  basis: "github";
  available: true;
  count: number;
  items: { number: number; checks: { name: string; state: B1State }[] }[];
};

/** B2 is `github+ledger` by definition; Task 7 adds the `in_session` mark from the Ledger half. */
export type B2Result = {
  basis: "github+ledger";
  available: true;
  count: number;
  items: { number: number; sha: string }[];
};

export type B3Result = {
  basis: "github";
  available: true;
  count: number;
  items: { sha: string }[];
};

/** ADR-0016 D9: more than this many rounds for one role is flagged. Hard-coded until `review.max_rounds` exists. */
export const MAX_REVIEW_ROUNDS = 2;

export type RoleSummary = {
  /** PRs with at least one header of this role. */
  prs: number;
  /** Mean rounds over those PRs, one decimal; null without any. */
  mean: number | null;
  max: number | null;
};

export type M5Result = {
  basis: "github";
  available: true;
  /** Rounds are the distinct round numbers of matching headers; null means no header of that role. */
  prs: { number: number; reviewer: number | null; sentinel: number | null }[];
  summary: {
    with_headers: number;
    reviewer: RoleSummary;
    sentinel: RoleSummary;
    limit: number;
    above_limit: { number: number; role: ReviewRole; rounds: number }[];
  };
};

/** The GitHub half only: the Ledger half (sessions with `tool` cursor or null) is Task 7. */
export type M7Result = {
  basis: "github+ledger";
  available: true;
  github: { count: number; prs: number[] };
  ledger: { available: false };
};

export type GithubMetrics = {
  m1: M1Result;
  m2: M2Result;
  b1: B1Result;
  b2: B2Result;
  b3: B3Result;
  m5: M5Result;
  m7: M7Result;
};

/** The report window: the merged-at bounds in epoch ms and the validated UTC days for call 6. */
export type MetricsWindow = {
  fromMs: number;
  toMs: number;
  since: string;
  until: string;
};

/** Sort key of a check run: a run that has not started yet counts as the newest. */
function started(run: CheckRun): number {
  return run.startedAt ?? Number.POSITIVE_INFINITY;
}

function byTime(a: CheckRun, b: CheckRun): number {
  const delta = started(a) - started(b);
  if (delta !== 0 && !Number.isNaN(delta)) {
    return delta < 0 ? -1 : 1;
  }
  return a.id - b.id;
}

function earliest(runs: CheckRun[]): CheckRun | undefined {
  return [...runs].sort(byTime)[0];
}

function latest(runs: CheckRun[]): CheckRun | undefined {
  return [...runs].sort(byTime).at(-1);
}

function required(runs: CheckRun[]): CheckRun[] {
  return runs.filter(
    (run) =>
      run.slug === REQUIRED_APP &&
      (REQUIRED_CHECKS as readonly string[]).includes(run.name),
  );
}

function namesIn(runs: CheckRun[]): string[] {
  return REQUIRED_CHECKS.filter((name) => runs.some((r) => r.name === name));
}

/** The head SHA of the earliest relevant `pull_request` run of this PR, or null (spec M2, "First head SHA"). */
export function firstHeadSha(pull: Pull, runs: WorkflowRun[]): string | null {
  const listing = runs.filter((run) => run.pulls.includes(pull.number));
  const pool =
    listing.length > 0
      ? listing
      : runs.filter(
          (run) =>
            run.createdAt >= pull.createdAt && run.createdAt <= pull.mergedAt,
        );
  const first = [...pool].sort(
    (a, b) => a.createdAt - b.createdAt || a.id - b.id,
  )[0];
  return first?.headSha ?? null;
}

/** Whole-number percent with one decimal, half up, on integers. */
export function percentOneDecimal(green: number, n: number): number {
  return Math.floor((green * 2000 + n) / (2 * n)) / 10;
}

/** The M2 threshold test (ADR-0008: at least 70%), on integers. */
export function rateMeetsThreshold(green: number, n: number): boolean {
  return green * 10 >= n * 7;
}

/** Mean of `total / count` with one decimal, half up, on integers. */
export function meanOneDecimal(total: number, count: number): number {
  return Math.floor((total * 20 + count) / (2 * count)) / 10;
}

function roleSummary(rounds: number[]): RoleSummary {
  return rounds.length === 0
    ? { prs: 0, mean: null, max: null }
    : {
        prs: rounds.length,
        mean: meanOneDecimal(
          rounds.reduce((sum, value) => sum + value, 0),
          rounds.length,
        ),
        max: Math.max(...rounds),
      };
}

/**
 * `merged` is every merged pull request of call 1; the window picks the PRs the metrics judge, and
 * B3 compares call 6 against the merge commits of all of them.
 */
export function collectGithubMetrics(
  gh: GhRunner,
  repo: string,
  merged: Pull[],
  window: MetricsWindow,
): GithubMetrics {
  const pulls = pullsInWindow(merged, window.fromMs, window.toMs);
  const checkCache = new Map<string, CheckRun[]>();
  const checkRuns = (sha: string): CheckRun[] => {
    let runs = checkCache.get(sha);
    if (runs === undefined) {
      runs = required(fetchCheckRuns(gh, repo, sha));
      checkCache.set(sha, runs);
    }
    return runs;
  };

  // M1: merged PRs in the window with at least one commit that has an agent trailer.
  const m1: M1Result = { basis: "github", available: true, count: 0, prs: [] };
  const b2: B2Result = {
    basis: "github+ledger",
    available: true,
    count: 0,
    items: [],
  };
  const m5: M5Result = {
    basis: "github",
    available: true,
    prs: [],
    summary: {
      with_headers: 0,
      reviewer: roleSummary([]),
      sentinel: roleSummary([]),
      limit: MAX_REVIEW_ROUNDS,
      above_limit: [],
    },
  };
  const agentPulls: Pull[] = [];
  for (const pull of [...pulls].sort((a, b) => a.number - b.number)) {
    const commits = fetchPrCommits(gh, repo, pull.number);
    const tools = [...new Set(commits.flatMap((c) => c.tools))].sort();
    if (tools.length === 0) {
      continue;
    }
    agentPulls.push(pull);
    // B2: one-parent commits without a trailer; merge commits from `main` are skipped.
    for (const commit of commits) {
      if (commit.parents === 1 && commit.tools.length === 0) {
        b2.items.push({ number: pull.number, sha: commit.sha });
      }
    }
    m1.prs.push({
      number: pull.number,
      tools,
      commits_truncated: commits.length >= COMMITS_LIMIT,
    });
  }
  m1.count = m1.prs.length;

  const m2: M2Result = {
    basis: "github",
    available: true,
    green: 0,
    n: 0,
    rate_percent: null,
    ratio: null,
    prs: [],
    excluded: [],
  };
  const b1: B1Result = {
    basis: "github",
    available: true,
    count: 0,
    items: [],
  };

  for (const pull of agentPulls) {
    // The first head SHA; `unknown` skips call 3 for a head ref that fails the field rule.
    const ref = encodedHeadRef(pull.headRef);
    const first =
      ref === null
        ? null
        : firstHeadSha(pull, fetchWorkflowRuns(gh, repo, ref));
    const firstRuns = first === null ? [] : checkRuns(first);

    // M2: judged on the required checks that ran on the first head SHA.
    const applicable = namesIn(firstRuns);
    if (first === null) {
      m2.excluded.push({ number: pull.number, reason: "unknown_first_sha" });
    } else if (applicable.length === 0) {
      m2.excluded.push({ number: pull.number, reason: "no_applicable_check" });
    } else {
      const green = applicable.every(
        (name) =>
          earliest(firstRuns.filter((run) => run.name === name))?.success ===
          true,
      );
      m2.prs.push({
        number: pull.number,
        first_sha: first,
        applicable,
        green,
      });
    }

    // B1: the latest run of each applicable check on the final head SHA must be green.
    const finalRuns = checkRuns(pull.headSha);
    const failing = [...new Set([...namesIn(firstRuns), ...namesIn(finalRuns)])]
      .sort((a, b) => order(a) - order(b))
      .flatMap((name): { name: string; state: B1State }[] => {
        const run = latest(finalRuns.filter((r) => r.name === name));
        if (run === undefined) {
          return [{ name, state: "missing" }];
        }
        if (!run.completed) {
          return [{ name, state: "not_completed" }];
        }
        return run.success ? [] : [{ name, state: "not_success" }];
      });
    if (failing.length > 0) {
      b1.items.push({ number: pull.number, checks: failing });
    }

    // M5: distinct round numbers per role among the review-round headers.
    const headers = fetchReviewHeaders(gh, repo, pull.number);
    const rounds = (role: ReviewRole): number | null => {
      const distinct = new Set(
        headers.filter((h) => h.role === role).map((h) => h.round),
      );
      return distinct.size === 0 ? null : distinct.size;
    };
    m5.prs.push({
      number: pull.number,
      reviewer: rounds("reviewer"),
      sentinel: rounds("sentinel"),
    });
  }
  m5.summary.with_headers = m5.prs.filter(
    (pr) => pr.reviewer !== null || pr.sentinel !== null,
  ).length;
  m5.summary.reviewer = roleSummary(
    m5.prs.flatMap((pr) => (pr.reviewer === null ? [] : [pr.reviewer])),
  );
  m5.summary.sentinel = roleSummary(
    m5.prs.flatMap((pr) => (pr.sentinel === null ? [] : [pr.sentinel])),
  );
  for (const pr of m5.prs) {
    for (const role of ["reviewer", "sentinel"] as const) {
      const value = pr[role];
      if (value !== null && value > MAX_REVIEW_ROUNDS) {
        m5.summary.above_limit.push({
          number: pr.number,
          role,
          rounds: value,
        });
      }
    }
  }

  // B3: commits on `main` in the window that no merged pull request produced.
  const produced = new Set(
    merged.flatMap((pull) =>
      pull.mergeCommitSha === null ? [] : [pull.mergeCommitSha],
    ),
  );
  const direct = [
    ...new Set(fetchMainCommits(gh, repo, window.since, window.until)),
  ].filter((sha) => !produced.has(sha));
  const b3: B3Result = {
    basis: "github",
    available: true,
    count: direct.length,
    items: direct.map((sha) => ({ sha })),
  };

  m2.n = m2.prs.length;
  m2.green = m2.prs.filter((pr) => pr.green).length;
  if (m2.n > 0) {
    m2.rate_percent = percentOneDecimal(m2.green, m2.n);
    m2.ratio = `${m2.green}/${m2.n}`;
  }
  b1.count = b1.items.length;
  b2.count = b2.items.length;
  const cursorPulls = m1.prs
    .filter((pr) => pr.tools.includes("cursor"))
    .map((pr) => pr.number);
  const m7: M7Result = {
    basis: "github+ledger",
    available: true,
    github: { count: cursorPulls.length, prs: cursorPulls },
    ledger: { available: false },
  };
  return { m1, m2, b1, b2, b3, m5, m7 };
}

function order(name: string): number {
  return (REQUIRED_CHECKS as readonly string[]).indexOf(name);
}
