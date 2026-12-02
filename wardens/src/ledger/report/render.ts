import { z } from "zod";
import {
  type B1Result,
  type Basis,
  type GithubMetrics,
  type M1Result,
  type M2Result,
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
  }),
  metrics: z.strictObject({ m1: m1Schema, m2: m2Schema, b1: b1Schema }),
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
