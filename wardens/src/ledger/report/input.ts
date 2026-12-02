import { branchOrNull } from "../record.ts";

/** Report input validation (spec "Report", "Inputs"). Runs before any `gh` call; a failure is exit 2. */

/** `--backfill` sets `--since` to this day (the first merged PR, spec "Inputs"). */
export const BACKFILL_SINCE = "2026-11-03";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const SHA = /^[0-9a-f]{40}$/;
const DAY_MS = 86_400_000;

export type ReportArgs = {
  since?: string | undefined;
  until?: string | undefined;
  backfill?: boolean | undefined;
  json?: boolean | undefined;
  repo?: string | undefined;
};

export type ReportInput = {
  repo: string;
  repoFrom: "flag" | "sidecar";
  /** True when a sidecar entry exists and differs from `--repo`; the header warns without printing the value. */
  sidecarDiffers: boolean;
  since: string;
  until: string;
  backfill: boolean;
  json: boolean;
  /** Inclusive window in epoch milliseconds: 00:00:00.000 of `since` to 23:59:59.999 of `until` (or `now`). */
  fromMs: number;
  toMs: number;
};

/** True for `owner/repo` with only the allowed characters and no `.` or `..` segment. */
export function validRepo(value: unknown): value is string {
  return (
    typeof value === "string" &&
    REPO.test(value) &&
    value.split("/").every((part) => part !== "." && part !== "..")
  );
}

/** Epoch milliseconds of 00:00:00.000 UTC of a real `YYYY-MM-DD` day, else null. */
export function dayStartMs(value: unknown): number | null {
  if (typeof value !== "string" || !DATE.test(value)) {
    return null;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value
    ? null
    : ms;
}

export function validSha(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}

/** A pull request number: a positive safe integer. */
export function validNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * The URL-encoded `head_ref` for call 3, or null when it fails the `branch` field rule. A null
 * makes the first SHA of that PR `unknown` and call 3 is skipped.
 */
export function encodedHeadRef(value: unknown): string | null {
  const branch = branchOrNull(value);
  return branch === null ? null : encodeURIComponent(branch);
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Validate flags and the sidecar value. `sidecar` is the `readRepo` value or null. The repository
 * is `--repo`, else the sidecar, else an error. `--since` and `--backfill` are mutually exclusive
 * and one of them is required (the spec's usage line; it is silent on both given).
 */
export function parseReportInput(
  args: ReportArgs,
  sidecar: string | null,
  now: Date,
): { ok: true; input: ReportInput } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const backfill = args.backfill === true;
  if (backfill === (args.since !== undefined)) {
    return fail("pass exactly one of --since <YYYY-MM-DD> and --backfill");
  }
  let repo: string;
  let repoFrom: "flag" | "sidecar";
  if (args.repo !== undefined) {
    if (!validRepo(args.repo)) {
      return fail("--repo must be owner/repo");
    }
    repo = args.repo;
    repoFrom = "flag";
  } else if (sidecar !== null) {
    if (!validRepo(sidecar)) {
      return fail("the repository recorded by wardens sync is not owner/repo");
    }
    repo = sidecar;
    repoFrom = "sidecar";
  } else {
    return fail(
      "no repository: pass --repo owner/repo or ask Krzysztof to run wardens sync",
    );
  }
  const since = backfill ? BACKFILL_SINCE : (args.since as string);
  const fromMs = dayStartMs(since);
  if (fromMs === null) {
    return fail("--since must be a real date as YYYY-MM-DD");
  }
  let until = args.until;
  let toMs: number;
  if (until === undefined) {
    toMs = now.getTime();
    until = utcDay(toMs);
  } else {
    const start = dayStartMs(until);
    if (start === null) {
      return fail("--until must be a real date as YYYY-MM-DD");
    }
    toMs = start + DAY_MS - 1;
  }
  if (fromMs > toMs) {
    return fail("--since is after --until");
  }
  return {
    ok: true,
    input: {
      repo,
      repoFrom,
      sidecarDiffers:
        args.repo !== undefined && sidecar !== null && sidecar !== args.repo,
      since,
      until,
      backfill,
      json: args.json === true,
      fromMs,
      toMs,
    },
  };
}
