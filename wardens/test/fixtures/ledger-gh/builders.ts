import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GhResult, GhRunner } from "../../../src/ledger/report/gh.ts";

/**
 * Wire-shaped `gh api --slurp` responses for the report tests. All text is synthetic. The recorded
 * fixtures in `recorded/` are reduced copies of real responses of the spec's call shapes; the
 * builders make the synthetic edge cases.
 */

export const SENTINEL = "SENTINEL_TITLE_9f1c";
export const INJECTION = `${SENTINEL} [click](http://evil.example/x) <img src=x onerror=alert(1)>\n# injected heading`;

export const REQUIRED = ["check", "contract", "charter-drift", "wardens-test"];

export type World = {
  /** stdout of `gh --version`. */
  version: string;
  /** Items of the single page of call 1. */
  pulls: unknown[];
  /** Call 2, by PR number: the commits of the single page. */
  commits: Record<number, unknown[]>;
  /** Call 3, by raw branch name. */
  runs: Record<string, unknown[]>;
  /** Call 4, by head SHA. */
  checks: Record<string, unknown[]>;
  /** Call 5, by PR number: the comments of the single page. A PR the world does not list has none. */
  comments: Record<number, unknown[]>;
  /** Call 6: the commits on `main` of the single page. */
  main: unknown[];
};

export const GH_VERSION =
  "gh version 2.103.3 (2026-10-26)\nhttps://example.invalid/\n";

export function emptyWorld(): World {
  return {
    version: GH_VERSION,
    pulls: [],
    commits: {},
    runs: {},
    checks: {},
    comments: {},
    main: [],
  };
}

/** The argv shapes of the spec, calls 0 to 6. Anything else is a bug the fake runner reports. */
export const ARGV_SHAPES: RegExp[] = [
  /^--version$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pulls\?state=closed&base=main&per_page=100$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pulls\/[1-9][0-9]*\/commits\?per_page=100$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\?event=pull_request&branch=[A-Za-z0-9._%-]+&per_page=100$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits\/[0-9a-f]{40}\/check-runs\?filter=all&per_page=100$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9][0-9]*\/comments\?per_page=100$/,
  /^api --paginate --slurp repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits\?sha=main&since=[0-9]{4}-[0-9]{2}-[0-9]{2}T00:00:00Z&until=[0-9]{4}-[0-9]{2}-[0-9]{2}T23:59:59Z&per_page=100$/,
];

export type FakeGh = { gh: GhRunner; calls: string[][] };

/**
 * A runner that answers from `world`. `override` may answer a call itself (a failure, a timeout, a
 * broken body). A call outside `ARGV_SHAPES` throws, so a test cannot pass with a stray argv.
 */
export function fakeGh(
  world: World,
  override?: (argv: readonly string[]) => GhResult | undefined,
): FakeGh {
  const calls: string[][] = [];
  const page = (value: unknown): GhResult => ({
    status: 0,
    stdout: JSON.stringify(value),
  });
  const gh: GhRunner = (argv) => {
    calls.push([...argv]);
    const line = argv.join(" ");
    if (!ARGV_SHAPES.some((shape) => shape.test(line))) {
      throw new Error(`unexpected gh argv: ${line}`);
    }
    const overridden = override?.(argv);
    if (overridden !== undefined) {
      return overridden;
    }
    if (line === "--version") {
      return { status: 0, stdout: world.version };
    }
    const path = argv[3] ?? "";
    const commits = /\/pulls\/([0-9]+)\/commits\?/.exec(path)?.[1];
    if (/\/pulls\?/.test(path)) {
      return page([world.pulls]);
    }
    const commented = /\/issues\/([0-9]+)\/comments\?/.exec(path)?.[1];
    if (commented !== undefined) {
      return page([world.comments[Number(commented)] ?? []]);
    }
    if (/\/commits\?sha=main&/.test(path)) {
      return page([world.main]);
    }
    if (commits !== undefined) {
      const list = world.commits[Number(commits)];
      return list === undefined ? { status: 1, stdout: "" } : page([list]);
    }
    const branch = /[?&]branch=([^&]+)/.exec(path)?.[1];
    if (branch !== undefined) {
      const list = world.runs[decodeURIComponent(branch)];
      return list === undefined
        ? { status: 1, stdout: "" }
        : page([{ total_count: list.length, workflow_runs: list }]);
    }
    const sha = /\/commits\/([0-9a-f]{40})\/check-runs/.exec(path)?.[1];
    // A SHA the world does not list has no check runs (a 200 with an empty list).
    const checks = (sha === undefined ? undefined : world.checks[sha]) ?? [];
    return page([{ total_count: checks.length, check_runs: checks }]);
  };
  return { gh, calls };
}

/** A 40-character hex SHA from a number. */
export function sha(n: number): string {
  return n.toString(16).padStart(40, "0");
}

export function pullItem(spec: {
  number: number;
  ref: string;
  created: string;
  merged: string | null;
  head: string;
  title?: string;
  /** The squash commit; default `sha(number + 5000)`. */
  mergeSha?: string | null;
}): Record<string, unknown> {
  return {
    number: spec.number,
    title: spec.title ?? `Synthetic title ${spec.number}`,
    body: `Synthetic body ${spec.number}`,
    created_at: spec.created,
    merged_at: spec.merged,
    merge_commit_sha:
      spec.mergeSha === undefined ? sha(spec.number + 5000) : spec.mergeSha,
    head: { sha: spec.head, ref: spec.ref },
  };
}

export function commitItem(
  message: string,
  sha40: string = sha(1),
  parents = 1,
): Record<string, unknown> {
  return {
    sha: sha40,
    parents: Array.from({ length: parents }, (_, i) => ({ sha: sha(2 + i) })),
    commit: { message, committer: { date: "2026-11-10T10:00:00Z" } },
  };
}

export const AGENT_TRAILER = "Agent: claude (synthetic-model)";

export function agentCommit(): Record<string, unknown> {
  return commitItem(`synthetic: change\n\nSynthetic body.\n\n${AGENT_TRAILER}`);
}

export function runItem(spec: {
  id: number;
  sha: string;
  created: string;
  pulls?: number[];
}): Record<string, unknown> {
  return {
    id: spec.id,
    head_sha: spec.sha,
    head_branch: "synthetic/branch",
    created_at: spec.created,
    name: `Synthetic workflow ${spec.id}`,
    pull_requests: (spec.pulls ?? []).map((number) => ({ number })),
  };
}

export function checkItem(spec: {
  id: number;
  name: string;
  conclusion: string | null;
  started: string | null;
  status?: string;
  slug?: string | null;
}): Record<string, unknown> {
  return {
    id: spec.id,
    name: spec.name,
    status:
      spec.status ?? (spec.conclusion === null ? "in_progress" : "completed"),
    conclusion: spec.conclusion,
    started_at: spec.started,
    app: spec.slug === null ? null : { slug: spec.slug ?? "github-actions" },
  };
}

/** Every required check, green, one second apart from `start` (an ISO second like `2026-11-10T10:00:00Z`). */
export function greenChecks(
  idBase: number,
  start: string,
  names: string[] = REQUIRED,
): Record<string, unknown>[] {
  return names.map((name, i) =>
    checkItem({
      id: idBase + i,
      name,
      conclusion: "success",
      started: new Date(Date.parse(start) + i * 1000)
        .toISOString()
        .replace(".000Z", "Z"),
    }),
  );
}

/** An issue comment as call 5 returns it, reduced to `body` and a synthetic author. */
export function commentItem(
  body: string,
  association: string | null = "OWNER",
): Record<string, unknown> {
  return {
    id: 1,
    user: { login: "synthetic-user" },
    body,
    ...(association === null ? {} : { author_association: association }),
  };
}

/** The first line of a review-round comment as the github-writing skill shapes it. */
export function reviewHeader(
  role: "Reviewer" | "Sentinel",
  round: number,
  tail = "",
): string {
  return `**${role} round ${round}: 0 blocking, 2 non-blocking** at abc1234${tail}`;
}

/** A commit as call 6 returns it, reduced to its SHA. */
export function mainCommit(sha40: string): Record<string, unknown> {
  return { sha: sha40, commit: { message: "synthetic: direct push" } };
}

/** One merged agent PR in a world, with call 2 to 4 data supplied by the caller. */
export function addPull(
  world: World,
  spec: Parameters<typeof pullItem>[0],
  options: {
    commits?: unknown[];
    runs?: unknown[];
    checks?: Record<string, unknown[]>;
    comments?: unknown[];
  },
): void {
  world.pulls.push(pullItem(spec));
  world.commits[spec.number] = options.commits ?? [agentCommit()];
  if (options.comments !== undefined) {
    world.comments[spec.number] = options.comments;
  }
  world.runs[spec.ref] = options.runs ?? [];
  Object.assign(world.checks, options.checks ?? {});
}

const RECORDED = join(import.meta.dirname, "recorded");

function recorded(name: string): unknown[] {
  return JSON.parse(readFileSync(join(RECORDED, name), "utf8")) as unknown[];
}

/**
 * The recorded world: two merged agent PRs of this repository (numbers 141 and 142, merged on
 * 2026-11-17), reduced to the fields the report uses, with synthetic text.
 */
export function recordedWorld(): World {
  const world = emptyWorld();
  world.pulls = (recorded("pulls.json")[0] as unknown[]).slice();
  for (const number of [141, 142]) {
    world.commits[number] = recorded(`commits-${number}.json`)[0] as unknown[];
    world.comments[number] = recorded(
      `comments-${number}.json`,
    )[0] as unknown[];
    const runs = (
      recorded(`runs-${number}.json`)[0] as {
        workflow_runs: { head_branch: string }[];
      }
    ).workflow_runs;
    const branch = runs[0]?.head_branch;
    if (branch === undefined) {
      throw new Error("recorded runs are empty");
    }
    world.runs[branch] = runs;
  }
  const known = new Set<string>();
  for (const pull of world.pulls as { head: { sha: string } }[]) {
    known.add(pull.head.sha);
  }
  for (const runs of Object.values(world.runs)) {
    for (const run of runs as { head_sha: string }[]) {
      known.add(run.head_sha);
    }
  }
  for (const file of readdirSync(RECORDED)) {
    const short = /^check-runs-([0-9a-f]{7})\.json$/.exec(file)?.[1];
    if (short === undefined) {
      continue;
    }
    const full = [...known].find((candidate) => candidate.startsWith(short));
    if (full === undefined) {
      throw new Error(`no full SHA for ${file}`);
    }
    world.checks[full] = (
      recorded(file)[0] as { check_runs: unknown[] }
    ).check_runs;
  }
  return world;
}
