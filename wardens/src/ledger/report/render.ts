import { z } from "zod";
import {
  type B1Result,
  type B2Result,
  type B3Result,
  type Basis,
  type GithubMetrics,
  type M1Result,
  type M2Result,
  type M5Result,
  type M7Result,
  REQUIRED_CHECKS,
  rateMeetsThreshold,
} from "./metrics.ts";

/**
 * The report's JSON schema and Markdown (spec "Output"). The JSON keys are fixed by `reportSchema`
 * and the golden test. Nothing here prints a title, comment text or model text: the values come
 * from numbers, fixed names and fixed enums.
 *
 * Task 6a covers `m1`, `m2` and `b1` and the two GitHub criteria. Task 6b and Task 7 add their
 * metric keys to `metricsSchema`, their sections to `markdown` and their rows to `criteria`; the
 * `sources` object gains the Ledger keys with Task 7. Nothing prints an empty placeholder in the
 * meantime.
 */

const basis = z.enum(["github", "ledger", "github+ledger"]);
/** Only the fixed names are printable: a check run name from GitHub never reaches the output. */
const requiredCheck = z.enum(REQUIRED_CHECKS);
const metricBase = { basis: z.literal("github"), available: z.literal(true) };

const m1Schema = z.strictObject({
  ...metricBase,
  count: z.number().int().min(0),
  prs: z.array(
    z.strictObject({
      number: z.number().int().min(1),
      tools: z.array(z.enum(["claude", "cursor"])),
      commits_truncated: z.boolean(),
    }),
  ),
});

const m2Schema = z.strictObject({
  ...metricBase,
  green: z.number().int().min(0),
  n: z.number().int().min(0),
  rate_percent: z.number().nullable(),
  ratio: z.string().nullable(),
  prs: z.array(
    z.strictObject({
      number: z.number().int().min(1),
      first_sha: z.string().regex(/^[0-9a-f]{40}$/),
      applicable: z.array(requiredCheck),
      green: z.boolean(),
    }),
  ),
  excluded: z.array(
    z.strictObject({
      number: z.number().int().min(1),
      reason: z.enum(["unknown_first_sha", "no_applicable_check"]),
    }),
  ),
});

const b1Schema = z.strictObject({
  ...metricBase,
  count: z.number().int().min(0),
  items: z.array(
    z.strictObject({
      number: z.number().int().min(1),
      checks: z.array(
        z.strictObject({
          name: requiredCheck,
          state: z.enum(["missing", "not_completed", "not_success"]),
        }),
      ),
    }),
  ),
});

const prNumber = z.number().int().min(1);
const commitSha = z.string().regex(/^[0-9a-f]{40}$/);
const roundCount = z.number().int().min(1).nullable();

const b2Schema = z.strictObject({
  basis: z.literal("github+ledger"),
  available: z.literal(true),
  count: z.number().int().min(0),
  items: z.array(z.strictObject({ number: prNumber, sha: commitSha })),
});

const b3Schema = z.strictObject({
  ...metricBase,
  count: z.number().int().min(0),
  items: z.array(z.strictObject({ sha: commitSha })),
});

const roleSummarySchema = z.strictObject({
  prs: z.number().int().min(0),
  mean: z.number().nullable(),
  max: z.number().int().nullable(),
});

const m5Schema = z.strictObject({
  ...metricBase,
  prs: z.array(
    z.strictObject({
      number: prNumber,
      reviewer: roundCount,
      sentinel: roundCount,
    }),
  ),
  summary: z.strictObject({
    with_headers: z.number().int().min(0),
    reviewer: roleSummarySchema,
    sentinel: roleSummarySchema,
    limit: z.number().int(),
    above_limit: z.array(
      z.strictObject({
        number: prNumber,
        role: z.enum(["reviewer", "sentinel"]),
        rounds: z.number().int().min(1),
      }),
    ),
  }),
});

const m7Schema = z.strictObject({
  basis: z.literal("github+ledger"),
  available: z.literal(true),
  github: z.strictObject({
    count: z.number().int().min(0),
    prs: z.array(prNumber),
  }),
  ledger: z.strictObject({ available: z.literal(false) }),
});

/** The Ledger-based results the report cannot give for the dates before the first Ledger record. */
export const LEDGER_RESULTS = [
  "b4",
  "b5",
  "b6",
  "engine_denies",
  "m4",
  "m6",
  "m7_ledger",
  "m8",
  "in_session",
] as const;

const LEDGER_RESULT_NAMES: Record<(typeof LEDGER_RESULTS)[number], string> = {
  b4: "B4",
  b5: "B5",
  b6: "B6",
  engine_denies: "engine denies",
  m4: "M4",
  m6: "M6",
  m7_ledger: "M7 (Ledger half)",
  m8: "M8",
  in_session: "in_session marks",
};

const timestampString = z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);

const criterionSchema = z.strictObject({
  id: z.enum(["agent_prs", "ci_first_pass"]),
  basis,
  result: z.enum(["pass", "fail", "incomplete"]),
  value: z.number().nullable(),
  threshold: z.number(),
});

export const reportSchema = z.strictObject({
  v: z.literal(1),
  window: z.strictObject({
    since: z.string(),
    until: z.string(),
    backfill: z.boolean(),
  }),
  sources: z.strictObject({
    repo: z.string(),
    repo_from: z.enum(["flag", "sidecar"]),
    /** `ts` of the earliest `<project>` Ledger record, or null. */
    ledger_coverage_start: timestampString.nullable(),
  }),
  metrics: z.strictObject({
    m1: m1Schema,
    m2: m2Schema,
    b1: b1Schema,
    b2: b2Schema,
    b3: b3Schema,
    m5: m5Schema,
    m7: m7Schema,
  }),
  /** Set when part of the window lies before the first Ledger record (always for `--backfill`). */
  unavailable: z
    .strictObject({
      before: timestampString.nullable(),
      metrics: z.array(z.enum(LEDGER_RESULTS)),
    })
    .nullable(),
  criteria: z.array(criterionSchema),
});

export type Report = z.infer<typeof reportSchema>;
export type Criterion = z.infer<typeof criterionSchema>;

export const AGENT_PRS_THRESHOLD = 20;
export const CI_FIRST_PASS_THRESHOLD = 70;

/** The GitHub-based rows of the criteria table; the bypass and dashboard rows come with Task 7. */
export function githubCriteria(metrics: GithubMetrics): Criterion[] {
  const { m1, m2 } = metrics;
  return [
    {
      id: "agent_prs",
      basis: "github",
      result: m1.count >= AGENT_PRS_THRESHOLD ? "pass" : "fail",
      value: m1.count,
      threshold: AGENT_PRS_THRESHOLD,
    },
    {
      id: "ci_first_pass",
      basis: "github",
      result:
        m2.n === 0
          ? "incomplete"
          : rateMeetsThreshold(m2.green, m2.n)
            ? "pass"
            : "fail",
      value: m2.rate_percent,
      threshold: CI_FIRST_PASS_THRESHOLD,
    },
  ];
}

/** Every result whose basis includes `ledger` carries this mark (spec "Output"). */
export function basisLabel(value: Basis): string {
  return value.includes("ledger")
    ? `${value}, agent-writable, unverified`
    : value;
}

const CRITERION_NAMES: Record<Criterion["id"], string> = {
  agent_prs: "At least 20 agent PRs merged",
  ci_first_pass: "CI first-pass green rate at least 70%",
};

function m1Section(m1: M1Result): string[] {
  return [
    `## M1. Merged agent PRs (basis: ${basisLabel(m1.basis)})`,
    "",
    `Count: ${m1.count}`,
    ...m1.prs.map(
      (pr) =>
        `- #${pr.number} (${pr.tools.join(", ")}${pr.commits_truncated ? "; commits truncated" : ""})`,
    ),
    "",
  ];
}

function m2Section(m2: M2Result): string[] {
  const rate =
    m2.rate_percent === null || m2.ratio === null
      ? "n/a"
      : `${m2.rate_percent.toFixed(1)}% (${m2.ratio})`;
  return [
    `## M2. CI first-pass green rate (basis: ${basisLabel(m2.basis)})`,
    "",
    `Rate: ${rate}`,
    ...m2.prs.map(
      (pr) =>
        `- #${pr.number}: ${pr.green ? "green" : "not green"} on ${pr.applicable.join(", ")}`,
    ),
    ...m2.excluded.map(
      (pr) => `- #${pr.number}: excluded, ${pr.reason.replaceAll("_", " ")}`,
    ),
    "",
  ];
}

function b1Section(b1: B1Result): string[] {
  return [
    `## B1. Merged with a required check not green (basis: ${basisLabel(b1.basis)})`,
    "",
    `Candidates: ${b1.count}`,
    ...b1.items.map(
      (item) =>
        `- #${item.number}: ${item.checks
          .map((check) => `${check.name} ${check.state.replaceAll("_", " ")}`)
          .join(", ")}`,
    ),
    "",
  ];
}

/** `#N` for a pull request and the first seven hex digits for a commit: the only identifiers printed. */
const short = (sha: string): string => sha.slice(0, 7);

function b2Section(b2: B2Result): string[] {
  return [
    `## B2. PR commits without a trailer (basis: ${basisLabel(b2.basis)})`,
    "",
    `Candidates: ${b2.count}`,
    ...b2.items.map((item) => `- #${item.number}: ${short(item.sha)}`),
    "",
  ];
}

function b3Section(b3: B3Result): string[] {
  return [
    `## B3. Commits on main without a merged PR (basis: ${basisLabel(b3.basis)})`,
    "",
    `Candidates: ${b3.count}`,
    ...b3.items.map((item) => `- ${short(item.sha)}`),
    "",
  ];
}

function rounds(value: number | null): string {
  return value === null ? "n/a" : String(value);
}

function roleLine(name: string, summary: M5Result["summary"]["reviewer"]) {
  return summary.mean === null || summary.max === null
    ? `- ${name}: no PR with headers`
    : `- ${name}: ${summary.prs} PRs, mean ${summary.mean.toFixed(1)}, max ${summary.max}`;
}

function m5Section(m5: M5Result): string[] {
  const { summary } = m5;
  return [
    `## M5. Review rounds per PR (basis: ${basisLabel(m5.basis)})`,
    "",
    `PRs with headers: ${summary.with_headers}`,
    roleLine("Reviewer", summary.reviewer),
    roleLine("Sentinel", summary.sentinel),
    `Above ${summary.limit} rounds for one role: ${summary.above_limit.length}`,
    ...summary.above_limit.map(
      (item) =>
        `- #${item.number}: ${item.role === "reviewer" ? "Reviewer" : "Sentinel"} ${item.rounds} rounds`,
    ),
    "",
    ...m5.prs.map(
      (pr) =>
        `- #${pr.number}: Reviewer ${rounds(pr.reviewer)}, Sentinel ${rounds(pr.sentinel)}`,
    ),
    "",
  ];
}

function m7Section(m7: M7Result): string[] {
  return [
    `## M7. Runs with tool other than claude (basis: ${basisLabel(m7.basis)})`,
    "",
    `GitHub half, PRs with a cursor trailer: ${m7.github.count}`,
    ...m7.github.prs.map((number) => `- #${number}`),
    "Ledger half: not computed",
    "",
  ];
}

/** The "Unavailable before <date>" line; null when nothing of the window lies before the coverage start. */
export function unavailableBlock(
  coverageStart: string | null,
  windowStartMs: number,
  backfill: boolean,
): Report["unavailable"] {
  const show =
    backfill ||
    coverageStart === null ||
    Date.parse(coverageStart) > windowStartMs;
  return show ? { before: coverageStart, metrics: [...LEDGER_RESULTS] } : null;
}

function unavailableLine(block: NonNullable<Report["unavailable"]>): string {
  const names = block.metrics.map((id) => LEDGER_RESULT_NAMES[id]).join(", ");
  return block.before === null
    ? `Unavailable for the whole window (no Ledger records): ${names}.`
    : `Unavailable before ${block.before.slice(0, 10)} (first Ledger record): ${names}.`;
}

export function renderMarkdown(
  report: Report,
  options: { sidecarDiffers: boolean },
): string {
  const { window, sources, metrics } = report;
  const lines = [
    "# Ledger report",
    "",
    `- Repository: ${sources.repo} (from ${sources.repo_from})`,
    `- Window: ${window.since} to ${window.until} UTC${window.backfill ? " (backfill)" : ""}`,
    `- Ledger coverage start: ${sources.ledger_coverage_start ?? "none"}`,
  ];
  if (options.sidecarDiffers) {
    lines.push(
      "- Warning: --repo differs from the repository recorded by wardens sync",
    );
  }
  lines.push(
    "",
    ...m1Section(metrics.m1),
    ...m2Section(metrics.m2),
    ...b1Section(metrics.b1),
    ...b2Section(metrics.b2),
    ...b3Section(metrics.b3),
    ...m5Section(metrics.m5),
    ...m7Section(metrics.m7),
    ...(report.unavailable === null
      ? []
      : [unavailableLine(report.unavailable), ""]),
    "## Phase-1 criteria",
    "",
    "| Criterion | Basis | Result | Value | Threshold |",
    "| --- | --- | --- | --- | --- |",
    ...report.criteria.map(
      (c) =>
        `| ${CRITERION_NAMES[c.id]} | ${basisLabel(c.basis)} | ${c.result} | ${c.value === null ? "n/a" : c.value} | ${c.threshold} |`,
    ),
    "",
    "A `pass` line is a measurement for Krzysztof, not a decision.",
    "",
  );
  return lines.join("\n");
}
