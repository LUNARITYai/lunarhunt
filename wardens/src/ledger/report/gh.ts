import { spawnSync } from "node:child_process";
import { z } from "zod";
import { TRAILER_PATTERN } from "../../trailer.ts";
import { dayStartMs, validNumber, validRepo, validSha } from "./input.ts";

/**
 * The `gh` runner and the GitHub calls of the report (spec "`gh` calls"). Every response is parsed
 * with zod and reduced to the fields the metrics use; titles, bodies and comment text are dropped
 * here, at parse time, and never reach a metric or the output.
 */

export const GH_TIMEOUT_MS = 60_000;
/** `spawnSync` buffers all output; the default 1 MiB is below one real page of closed pull requests. */
export const GH_MAX_BUFFER = 256 * 1024 * 1024;
export const MIN_GH_VERSION = "2.48.0";

export type GhResult = { status: number | null; stdout: string };
/** The injected runner: the report calls `gh` through nothing else. */
export type GhRunner = (argv: readonly string[]) => GhResult;

type SpawnOptions = {
  shell: false;
  timeout: number;
  maxBuffer: number;
  encoding: "utf8";
  stdio: ["ignore", "pipe", "ignore"];
};
type SpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => { status: number | null; stdout: unknown };

/**
 * `spawnSync("gh", argv, { shell: false, timeout: 60_000 })` plus the buffer and stdio options it
 * needs. stderr is never read: it can carry tokens or untrusted text.
 */
export function ghRunner(spawn: SpawnFn = spawnSync as SpawnFn): GhRunner {
  return (argv) => {
    const result = spawn("gh", [...argv], {
      shell: false,
      timeout: GH_TIMEOUT_MS,
      maxBuffer: GH_MAX_BUFFER,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return {
      status: result.status,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
    };
  };
}

/** A failure that stops the report with exit 2. `message` is safe to print: no `gh` stderr, no response text. */
export class ReportError extends Error {}

type CallLabel = `call ${0 | 1 | 2 | 3 | 4 | 5 | 6} (${string})`;

function failed(call: CallLabel, status: number | null): ReportError {
  return new ReportError(
    `${call}: ${status === null ? "gh did not finish" : `gh exit code ${status}`}`,
  );
}

/** Call 0: `gh api --slurp` exists from 2.48.0, so a lower or unparsable version stops the report. */
export function checkGhVersion(gh: GhRunner): void {
  const call = "call 0 (version)" as const;
  const result = gh(["--version"]);
  if (result.status !== 0) {
    throw failed(call, result.status);
  }
  const match = /^gh version ([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(result.stdout);
  const [major, minor] = [Number(match?.[1]), Number(match?.[2])];
  if (match === null || major < 2 || (major === 2 && minor < 48)) {
    throw new ReportError(`${call}: gh too old, need ${MIN_GH_VERSION}`);
  }
}

function slurp<T>(
  gh: GhRunner,
  call: CallLabel,
  argv: string[],
  schema: z.ZodType<T>,
): T {
  const result = gh(argv);
  if (result.status !== 0) {
    throw failed(call, result.status);
  }
  let json: unknown;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new ReportError(`${call}: response did not parse, gh exit code 0`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ReportError(`${call}: response did not parse, gh exit code 0`);
  }
  return parsed.data;
}

const timestamp = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/)
  .refine(
    // Round trip: `Date.parse` rolls `02-31` over to March and reads `24:00:00` as the next day.
    (value) => {
      const ms = Date.parse(value);
      return (
        !Number.isNaN(ms) &&
        new Date(ms).toISOString().replace(".000Z", "Z") === value
      );
    },
  )
  .transform((value) => Date.parse(value));
const sha = z.string().refine(validSha);
const number = z.number().refine(validNumber);

const pullSchema = z.object({
  number,
  created_at: timestamp,
  merged_at: timestamp.nullable(),
  merge_commit_sha: sha.nullish(),
  // `ref` is checked later against the `branch` field rule; a failing ref makes the first SHA `unknown`.
  head: z.object({ sha, ref: z.string() }),
});

export type Pull = {
  number: number;
  createdAt: number;
  /** Epoch ms; only merged pull requests are kept. */
  mergedAt: number;
  /** The squash commit on `main` (B3 compares call 6 against it), or null. */
  mergeCommitSha: string | null;
  headSha: string;
  headRef: string;
};

/**
 * The sorted distinct trailer tools of a commit message, matched with the `agent-trailer` Warden's
 * own pattern (`TRAILER_PATTERN`, `wardens/src/trailer.ts`). Only the tool group is used. The
 * message itself is not kept.
 */
export function trailerTools(message: string): ("claude" | "cursor")[] {
  const tools = new Set<"claude" | "cursor">();
  for (const line of message.split("\n")) {
    const tool = TRAILER_PATTERN.exec(line.replace(/\r$/, ""))?.[1];
    if (tool === "claude" || tool === "cursor") {
      tools.add(tool);
    }
  }
  return [...tools].sort();
}

const commitSchema = z
  .object({
    sha,
    parents: z.array(z.unknown()),
    commit: z.object({ message: z.string() }),
  })
  .transform((raw) => ({
    sha: raw.sha,
    parents: raw.parents.length,
    tools: trailerTools(raw.commit.message),
  }));

export type PrCommit = z.infer<typeof commitSchema>;

const runSchema = z
  .object({
    id: number,
    head_sha: sha,
    created_at: timestamp,
    pull_requests: z
      .array(z.object({ number }))
      .nullish()
      .transform((list) => (list ?? []).map((pull) => pull.number)),
  })
  .transform((raw) => ({
    id: raw.id,
    headSha: raw.head_sha,
    createdAt: raw.created_at,
    pulls: raw.pull_requests,
  }));

export type WorkflowRun = z.infer<typeof runSchema>;

const checkRunSchema = z
  .object({
    id: number,
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    started_at: timestamp.nullable(),
    app: z.object({ slug: z.string() }).nullish(),
  })
  .transform((raw) => ({
    id: raw.id,
    name: raw.name,
    completed: raw.status === "completed",
    success: raw.status === "completed" && raw.conclusion === "success",
    startedAt: raw.started_at,
    slug: raw.app?.slug ?? null,
  }));

export type CheckRun = z.infer<typeof checkRunSchema>;

function guardRepo(repo: string): void {
  if (!validRepo(repo)) {
    throw new Error("unvalidated repository");
  }
}

/**
 * Call 1. Every merged pull request of the repository, newest first as GitHub sends them. The
 * window is applied by `pullsInWindow`: B3 compares call 6 against the merge commits of all of them.
 */
export function fetchMergedPulls(gh: GhRunner, repo: string): Pull[] {
  guardRepo(repo);
  const pages = slurp(
    gh,
    "call 1 (pulls)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls?state=closed&base=main&per_page=100`,
    ],
    z.array(z.array(pullSchema)),
  );
  return pages.flat().flatMap((raw) =>
    raw.merged_at === null
      ? []
      : [
          {
            number: raw.number,
            createdAt: raw.created_at,
            mergedAt: raw.merged_at,
            mergeCommitSha: raw.merge_commit_sha ?? null,
            headSha: raw.head.sha,
            headRef: raw.head.ref,
          },
        ],
  );
}

/** The pull requests with `merged_at` in the inclusive window. */
export function pullsInWindow(
  pulls: Pull[],
  fromMs: number,
  toMs: number,
): Pull[] {
  return pulls.filter(
    (pull) => pull.mergedAt >= fromMs && pull.mergedAt <= toMs,
  );
}

/** Call 2. The GitHub endpoint returns at most 250 commits. */
export function fetchPrCommits(
  gh: GhRunner,
  repo: string,
  pull: number,
): PrCommit[] {
  guardRepo(repo);
  if (!validNumber(pull)) {
    throw new Error("unvalidated pull request number");
  }
  return slurp(
    gh,
    "call 2 (commits)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/${pull}/commits?per_page=100`,
    ],
    z.array(z.array(commitSchema)),
  ).flat();
}

/** Call 3. `encodedRef` comes from `encodedHeadRef`, which has already applied the `branch` field rule. */
export function fetchWorkflowRuns(
  gh: GhRunner,
  repo: string,
  encodedRef: string,
): WorkflowRun[] {
  guardRepo(repo);
  if (!/^[A-Za-z0-9._%-]+$/.test(encodedRef)) {
    throw new Error("unvalidated head_ref");
  }
  return slurp(
    gh,
    "call 3 (runs)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/actions/runs?event=pull_request&branch=${encodedRef}&per_page=100`,
    ],
    z.array(z.object({ workflow_runs: z.array(runSchema) })),
  ).flatMap((page) => page.workflow_runs);
}

/** Call 4. `filter=all` returns every run, not only the latest per name. */
export function fetchCheckRuns(
  gh: GhRunner,
  repo: string,
  headSha: string,
): CheckRun[] {
  guardRepo(repo);
  if (!validSha(headSha)) {
    throw new Error("unvalidated SHA");
  }
  return slurp(
    gh,
    "call 4 (check-runs)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/commits/${headSha}/check-runs?filter=all&per_page=100`,
    ],
    z.array(z.object({ check_runs: z.array(checkRunSchema) })),
  ).flatMap((page) => page.check_runs);
}

export type ReviewRole = "reviewer" | "sentinel";
export type ReviewHeader = { role: ReviewRole; round: number };

/**
 * The review-round header (github-writing skill, ADR-0016 D9): the first line of a comment only.
 * Nothing after the match is kept, so no comment text can reach a metric.
 */
const REVIEW_HEADER =
  /^\*\*(Reviewer|Sentinel) round ([1-9][0-9]?): [0-9]+ blocking, [0-9]+ non-blocking\*\* at [0-9a-f]{7,40}/;

/**
 * The repository is public, so any account can post a header-shaped comment. Only these
 * `author_association` values count; a missing field or any other value is ignored. This is
 * narrower than the spec's assumption that all comments come from one token.
 */
const TRUSTED_ASSOCIATIONS: readonly string[] = [
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
];

/** A comment is reduced to its header, or to null; the body is not kept. */
const commentSchema = z
  .object({
    body: z.string().nullish(),
    author_association: z.string().nullish(),
  })
  .transform((raw): ReviewHeader | null => {
    if (!TRUSTED_ASSOCIATIONS.includes(raw.author_association ?? "")) {
      return null;
    }
    const first = (raw.body ?? "").split("\n", 1)[0] ?? "";
    const match = REVIEW_HEADER.exec(first.replace(/\r$/, ""));
    return match === null
      ? null
      : {
          role: match[1] === "Reviewer" ? "reviewer" : "sentinel",
          round: Number(match[2]),
        };
  });

/** Call 5. The review-round headers among the comments of a pull request, in the order sent. */
export function fetchReviewHeaders(
  gh: GhRunner,
  repo: string,
  pull: number,
): ReviewHeader[] {
  guardRepo(repo);
  if (!validNumber(pull)) {
    throw new Error("unvalidated pull request number");
  }
  return slurp(
    gh,
    "call 5 (comments)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/issues/${pull}/comments?per_page=100`,
    ],
    z.array(z.array(commentSchema)),
  )
    .flat()
    .filter((header) => header !== null);
}

/** Call 6. The SHAs of the commits on `main` between the two validated UTC days, as GitHub lists them. */
export function fetchMainCommits(
  gh: GhRunner,
  repo: string,
  since: string,
  until: string,
): string[] {
  guardRepo(repo);
  if (dayStartMs(since) === null || dayStartMs(until) === null) {
    throw new Error("unvalidated date");
  }
  return slurp(
    gh,
    "call 6 (main-commits)",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/commits?sha=main&since=${since}T00:00:00Z&until=${until}T23:59:59Z&per_page=100`,
    ],
    z.array(z.array(z.object({ sha }))),
  )
    .flat()
    .map((commit) => commit.sha);
}
