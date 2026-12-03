import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  fetchMergedPulls,
  fetchPrCommits,
  GH_MAX_BUFFER,
  GH_TIMEOUT_MS,
  ghRunner,
  trailerTools,
} from "../src/ledger/report/gh.ts";
import {
  type ReportDeps,
  type ReportResult,
  runLedgerReport,
} from "../src/ledger/report/index.ts";
import {
  dayStartMs,
  encodedHeadRef,
  type ReportArgs,
} from "../src/ledger/report/input.ts";
import {
  percentOneDecimal,
  rateMeetsThreshold,
} from "../src/ledger/report/metrics.ts";
import {
  basisLabel,
  type Report,
  reportSchema,
} from "../src/ledger/report/render.ts";
import {
  AGENT_TRAILER,
  ARGV_SHAPES,
  addPull,
  agentCommit,
  checkItem,
  commitItem,
  emptyWorld,
  type FakeGh,
  fakeGh,
  greenChecks,
  INJECTION,
  recordedWorld,
  runItem,
  SENTINEL,
  sha,
  type World,
} from "./fixtures/ledger-gh/builders.ts";
import { cliPath } from "./support.ts";

const REPO = "example-org/example-repo";
const NOW = new Date("2026-11-20T12:00:00.000Z");

type Run = {
  result: ReportResult;
  fake: FakeGh;
};

function run(
  args: ReportArgs,
  world: World,
  options: {
    sidecar?: string | null;
    override?: Parameters<typeof fakeGh>[1];
  } = {},
): Run {
  const fake = fakeGh(world, options.override);
  const deps: ReportDeps = {
    gh: fake.gh,
    now: () => NOW,
    sidecar: options.sidecar ?? null,
  };
  const result = runLedgerReport({ repo: REPO, ...args }, deps);
  return { result, fake };
}

function json(args: ReportArgs, world: World): Report {
  const { result } = run({ ...args, json: true }, world);
  expect(result.exitCode).toBe(0);
  return reportSchema.parse(JSON.parse(result.stdout));
}

const DAY = { since: "2026-11-10", until: "2026-11-10" };
const CREATED = "2026-11-10T09:00:00Z";
const MERGED = "2026-11-10T12:00:00Z";

/** One merged agent PR on 2026-11-10 whose runs and check runs the test supplies. */
function oneAgentPull(
  options: Parameters<typeof addPull>[2],
  head = sha(0xa1),
  number = 7,
  ref = "feat/7-synthetic",
): World {
  const world = emptyWorld();
  addPull(
    world,
    { number, ref, created: CREATED, merged: MERGED, head },
    options,
  );
  return world;
}

describe("the gh runner and the argv shapes", () => {
  it("runs gh with an argv array, no shell and a 60 s timeout, and never reads stderr", () => {
    const seen: { command: string; args: string[]; options: unknown }[] = [];
    const reply = { status: 1, stdout: "", stderr: "ghp_SECRET_TOKEN_VALUE" };
    const gh = ghRunner((command, args, options) => {
      seen.push({ command, args, options });
      return reply;
    });
    expect(gh(["--version"])).toEqual({ status: 1, stdout: "" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.command).toBe("gh");
    expect(seen[0]?.args).toEqual(["--version"]);
    expect(seen[0]?.options).toMatchObject({
      shell: false,
      timeout: 60_000,
      maxBuffer: GH_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"],
    });
    expect(GH_TIMEOUT_MS).toBe(60_000);
  });

  it("gives a non-string stdout (a spawn error) as an empty string", () => {
    const gh = ghRunner(() => ({ status: null, stdout: null }));
    expect(gh(["--version"])).toEqual({ status: null, stdout: "" });
  });

  it("calls exactly calls 0 to 4, in the spec's argv shapes, for the recorded repository", () => {
    const { fake, result } = run(
      { ...DAY, since: "2026-11-17", until: "2026-11-18" },
      recordedWorld(),
    );
    expect(result.exitCode).toBe(0);
    const lines = fake.calls.map((argv) => argv.join(" "));
    expect(lines[0]).toBe("--version");
    expect(lines[1]).toBe(
      `api --paginate --slurp repos/${REPO}/pulls?state=closed&base=main&per_page=100`,
    );
    expect(lines).toContain(
      `api --paginate --slurp repos/${REPO}/pulls/141/commits?per_page=100`,
    );
    expect(lines).toContain(
      `api --paginate --slurp repos/${REPO}/actions/runs?event=pull_request&branch=feat%2F140-ledger-field-names&per_page=100`,
    );
    expect(lines).toContain(
      `api --paginate --slurp repos/${REPO}/commits/${"ac9064cc0841413556d34e0fa85a50ecef0ceb18"}/check-runs?filter=all&per_page=100`,
    );
    for (const argv of fake.calls) {
      expect(Array.isArray(argv)).toBe(true);
      expect(ARGV_SHAPES.some((shape) => shape.test(argv.join(" ")))).toBe(
        true,
      );
    }
    // One check-run call per distinct SHA: the first and the final head SHA are fetched once each.
    expect(lines.filter((l) => l.includes("/check-runs?"))).toHaveLength(4);
  });

  it("URL-encodes head_ref, and skips call 3 when it fails the branch rule", () => {
    expect(encodedHeadRef("feat/42-offer-crud")).toBe("feat%2F42-offer-crud");
    expect(encodedHeadRef("a@b:c")).toBe("a%40b%3Ac");
    for (const bad of [
      "has space",
      "a&b=c",
      "a\nb",
      "a`b`",
      "",
      "é",
      "a#b",
      7,
    ]) {
      expect(encodedHeadRef(bad)).toBeNull();
    }
    const world = oneAgentPull(
      { checks: { [sha(0xa1)]: greenChecks(10, "2026-11-10T10:00:00Z") } },
      sha(0xa1),
      7,
      "feat/has space",
    );
    const { fake, result } = run(DAY, world);
    expect(result.exitCode).toBe(0);
    expect(fake.calls.some((c) => c.join(" ").includes("/actions/runs"))).toBe(
      false,
    );
  });
});

describe("gh version (call 0)", () => {
  const stops = (version: string) => {
    const { fake, result } = run(DAY, { ...emptyWorld(), version });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(fake.calls).toEqual([["--version"]]);
    return result.stderr;
  };

  it("stops before any API call when gh is older than 2.48.0", () => {
    for (const old of [
      "gh version 2.47.9 (2026-01-01)\n",
      "gh version 1.99.0\n",
      "gh version 2.0.0\n",
    ]) {
      expect(stops(old)).toContain("call 0 (version): gh too old, need 2.48.0");
    }
  });

  it("stops when the version cannot be read", () => {
    for (const odd of [
      "",
      "garbage",
      "gh version\n",
      "gh version x.y.z\n",
      "version 2.50.0",
    ]) {
      expect(stops(odd)).toContain("call 0 (version): gh too old, need 2.48.0");
    }
  });

  it("accepts 2.48.0 and later, and goes on to call 1", () => {
    for (const ok of [
      "gh version 2.48.0 (2026-01-01)\n",
      "gh version 2.103.3\n",
      "gh version 3.0.0\n",
    ]) {
      const { fake, result } = run(DAY, { ...emptyWorld(), version: ok });
      expect(result.exitCode).toBe(0);
      // The version, call 1 and call 6; no pull request means no per-PR call.
      expect(fake.calls).toHaveLength(3);
    }
  });

  it("names call 0 and the exit code when gh does not run, with no API call", () => {
    for (const [status, text] of [
      [127, "gh exit code 127"],
      [null, "gh did not finish"],
    ] as const) {
      const { fake, result } = run(DAY, emptyWorld(), {
        override: (argv) =>
          argv[0] === "--version" ? { status, stdout: "" } : undefined,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(`call 0 (version): ${text}`);
      expect(fake.calls).toHaveLength(1);
    }
  });
});

describe("input validation, before any gh call", () => {
  const refuse = (args: ReportArgs, sidecar: string | null = null) => {
    const { fake, result } = run(args, emptyWorld(), { sidecar });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^wardens ledger report: .+\n$/);
    expect(fake.calls).toEqual([]);
    return result.stderr;
  };

  it("rejects a --repo with query or fragment characters, an extra segment, a traversal segment, percent encoding or whitespace", () => {
    const bad = [
      "a/b?x=1",
      "a/b#frag",
      "a/b&c=d",
      "a/b/c",
      "a//b",
      "a/..",
      "../b",
      "./b",
      "a/.",
      "a/b%2e",
      "a/b%2Fc",
      "a/b c",
      "a /b",
      "a/b\n",
      "a/b\t",
      "a/b\\c",
      "a/b;ls",
      "/b",
      "a/",
      "a",
      "",
      "é/b",
    ];
    for (const repo of bad) {
      refuse({ ...DAY, repo });
    }
  });

  it("accepts names with dots, dashes and underscores", () => {
    for (const repo of ["a.b/c_d-e", "A/B", "x/.github", "a/b.git"]) {
      const { result } = run({ ...DAY, repo }, emptyWorld());
      expect(result.exitCode).toBe(0);
    }
  });

  it("applies the same repository check to a sidecar value, and never calls gh for a bad one", () => {
    for (const sidecar of ["a/b?x=1", "a/../b", "a/b c", "../x", "a/b/c"]) {
      expect(refuse({ ...DAY, repo: undefined }, sidecar)).toContain(
        "recorded by wardens sync",
      );
    }
    const { result, fake } = run({ ...DAY, repo: undefined }, emptyWorld(), {
      sidecar: "ok-org/ok.repo",
    });
    expect(result.exitCode).toBe(0);
    expect(fake.calls[1]?.join(" ")).toContain("repos/ok-org/ok.repo/pulls?");
  });

  it("fails without a repository when there is neither --repo nor a sidecar entry", () => {
    expect(refuse({ ...DAY, repo: undefined })).toContain("no repository");
  });

  it("rejects dates that are not real calendar dates in the form YYYY-MM-DD", () => {
    const bad = [
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "2026-11-31",
      "2025-02-29",
      "2026-1-1",
      "20261103",
      "2026-11-03T00:00:00Z",
      " 2026-11-03",
      "2026-11-03 ",
      "2026-11-03\n",
      "٢٠٢٦-١١-٠٣",
      "",
    ];
    for (const date of bad) {
      refuse({ ...DAY, since: date });
      refuse({ ...DAY, until: date });
    }
    expect(dayStartMs("2028-02-29")).toBe(Date.parse("2028-02-29T00:00:00Z"));
  });

  it("rejects a reversed window, also for --backfill", () => {
    refuse({ since: "2026-11-10", until: "2026-11-09" });
    refuse({ backfill: true, until: "2026-11-02" });
    refuse({ since: "2026-11-21" });
  });

  it("requires exactly one of --since and --backfill", () => {
    refuse({ since: undefined });
    refuse({ since: "2026-11-03", backfill: true });
  });

  it("--backfill sets --since to 2026-11-03 and still validates --until", () => {
    const report = json(
      { since: undefined, backfill: true, until: "2026-11-20" },
      emptyWorld(),
    );
    expect(report.window).toEqual({
      since: "2026-11-03",
      until: "2026-11-20",
      backfill: true,
    });
    refuse({ since: undefined, backfill: true, until: "2026-02-30" });
  });

  it("defaults --until to the UTC day of now", () => {
    expect(json({ since: "2026-11-03" }, emptyWorld()).window.until).toBe(
      "2026-11-20",
    );
  });

  it("rejects calendar-invalid timestamps that roll over, in calls 1, 3 and 4, and accepts a leap day", () => {
    const bad = [
      "2026-02-31T00:00:00Z",
      "2026-11-31T00:00:00Z",
      "2026-11-10T24:00:00Z",
      "2026-11-10T23:60:00Z",
      "2026-11-10T23:59:60Z",
      "2027-02-29T00:00:00Z",
      "2026-00-10T00:00:00Z",
      "2026-11-00T00:00:00Z",
    ];
    const S = sha(0xa1);
    const worlds = (stamp: string): [string, World][] => {
      const call1 = emptyWorld();
      addPull(
        call1,
        {
          number: 7,
          ref: "feat/7-x",
          created: CREATED,
          merged: stamp,
          head: S,
        },
        {},
      );
      const call3 = oneAgentPull(
        { runs: [runItem({ id: 1, sha: S, created: stamp })] },
        S,
      );
      const call4 = oneAgentPull(
        {
          runs: [runItem({ id: 1, sha: S, created: "2026-11-10T09:05:00Z" })],
          checks: {
            [S]: [
              checkItem({
                id: 1,
                name: "check",
                conclusion: "success",
                started: stamp,
              }),
            ],
          },
        },
        S,
      );
      return [
        ["call 1 (pulls)", call1],
        ["call 3 (runs)", call3],
        ["call 4 (check-runs)", call4],
      ];
    };
    for (const stamp of bad) {
      for (const [call, world] of worlds(stamp)) {
        // Call 1 needs a window that would hold a valid stamp; the value must fail before that.
        const { result } = run(
          { since: "2026-01-01", until: "2026-12-31" },
          world,
        );
        expect(result.exitCode, `${call} ${stamp}`).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(`${call}: response did not parse`);
      }
    }
    const leap = emptyWorld();
    addPull(
      leap,
      {
        number: 7,
        ref: "feat/7-x",
        created: "2028-02-29T00:00:00Z",
        merged: "2028-02-29T10:00:00Z",
        head: S,
      },
      {},
    );
    const report = json({ since: "2028-02-29", until: "2028-02-29" }, leap);
    expect(report.metrics.m1.count).toBe(1);
  });

  it("validates numbers, SHAs and timestamps in responses; a bad value is a parse error, not an argv", () => {
    const good = {
      number: 7,
      created_at: CREATED,
      merged_at: MERGED,
      head: { sha: sha(0xa1), ref: "feat/7-x" },
    };
    const mutations: Record<string, unknown>[] = [
      { ...good, number: 0 },
      { ...good, number: -3 },
      { ...good, number: "7" },
      { ...good, number: 1.5 },
      { ...good, number: Number.MAX_SAFE_INTEGER + 2 },
      { ...good, head: { sha: "XYZ", ref: "r" } },
      { ...good, head: { sha: sha(0xa1).toUpperCase(), ref: "r" } },
      { ...good, head: { sha: `${sha(0xa1)}a`, ref: "r" } },
      { ...good, head: { sha: `${sha(0xa1).slice(0, 39)};`, ref: "r" } },
      { ...good, merged_at: "yesterday" },
      { ...good, created_at: "2026-13-40T00:00:00Z" },
    ];
    for (const item of mutations) {
      const world = emptyWorld();
      world.pulls = [item];
      const { fake, result } = run(DAY, world);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(
        "call 1 (pulls): response did not parse, gh exit code 0",
      );
      expect(result.stdout).toBe("");
      expect(fake.calls).toHaveLength(2);
    }
  });
});

describe("window", () => {
  const merged = (when: string) => {
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 9,
        ref: "feat/9-x",
        created: "2026-11-01T00:00:00Z",
        merged: when,
        head: sha(9),
      },
      {},
    );
    return json(DAY, world).metrics.m1.count;
  };

  it("includes --since from 00:00:00 and --until to 23:59:59, UTC", () => {
    expect(merged("2026-11-10T00:00:00Z")).toBe(1);
    expect(merged("2026-11-10T23:59:59Z")).toBe(1);
    expect(merged("2026-11-09T23:59:59Z")).toBe(0);
    expect(merged("2026-11-11T00:00:00Z")).toBe(0);
  });

  it("never counts an unmerged pull request, a merge outside the window or a missing merged_at", () => {
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 1,
        ref: "feat/1-a",
        created: CREATED,
        merged: null,
        head: sha(1),
      },
      {},
    );
    addPull(
      world,
      {
        number: 2,
        ref: "feat/2-a",
        created: CREATED,
        merged: "2026-11-12T00:00:00Z",
        head: sha(2),
      },
      {},
    );
    expect(json(DAY, world).metrics.m1).toMatchObject({ count: 0, prs: [] });
  });
});

describe("M1: merged agent PRs", () => {
  it("counts a PR with an agent trailer on any commit and lists its trailer tools", () => {
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 3,
        ref: "feat/3-a",
        created: CREATED,
        merged: MERGED,
        head: sha(3),
      },
      {
        commits: [commitItem("synthetic human commit"), agentCommit()],
      },
    );
    addPull(
      world,
      {
        number: 2,
        ref: "feat/2-a",
        created: CREATED,
        merged: MERGED,
        head: sha(2),
      },
      {
        commits: [
          commitItem("x\n\nAgent: cursor (synthetic-model)"),
          agentCommit(),
        ],
      },
    );
    expect(json(DAY, world).metrics.m1).toEqual({
      basis: "github",
      available: true,
      count: 2,
      prs: [
        { number: 2, tools: ["claude", "cursor"], commits_truncated: false },
        { number: 3, tools: ["claude"], commits_truncated: false },
      ],
    });
  });

  it("does not count a PR without a trailer, or with a line that is not the trailer shape", () => {
    const world = emptyWorld();
    const messages = [
      "synthetic: dependency update",
      "x\n\nAgent: claude",
      "x\n\nAgent: gemini (synthetic-model)",
      "x\n\nagent: claude (synthetic-model)",
      "x\n\n Agent: claude (synthetic-model)",
      "x\n\nAgent: claude ()",
      "x\n\nCo-authored-by: Agent: claude (synthetic-model)",
    ];
    for (const [index, message] of messages.entries()) {
      addPull(
        world,
        {
          number: 10 + index,
          ref: `feat/${index}-a`,
          created: CREATED,
          merged: MERGED,
          head: sha(index + 1),
        },
        {
          commits: [commitItem(message)],
        },
      );
    }
    expect(json(DAY, world).metrics.m1.count).toBe(0);
  });

  it("accepts the trailer with CRLF line ends", () => {
    expect(trailerTools(`x\r\n\r\n${AGENT_TRAILER}\r\n`)).toEqual(["claude"]);
  });

  it("marks a PR at the 250-commit limit as commits_truncated, and one below it as not", () => {
    const many = (count: number) => {
      const list = Array.from({ length: count }, (_, i) =>
        commitItem(`synthetic ${i}`),
      );
      list[count - 1] = agentCommit();
      return list;
    };
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 250,
        ref: "feat/250-a",
        created: CREATED,
        merged: MERGED,
        head: sha(250),
      },
      { commits: many(250) },
    );
    addPull(
      world,
      {
        number: 249,
        ref: "feat/249-a",
        created: CREATED,
        merged: MERGED,
        head: sha(249),
      },
      { commits: many(249) },
    );
    const pages = (world.commits[250] as unknown[]).length;
    expect(pages).toBe(250);
    // The same 250 commits as three pages, as `--slurp` sends them.
    const { result } = run({ ...DAY, json: true }, world, {
      override: (argv) =>
        argv[3]?.includes("/pulls/250/commits")
          ? {
              status: 0,
              stdout: JSON.stringify([
                (world.commits[250] as unknown[]).slice(0, 100),
                (world.commits[250] as unknown[]).slice(100, 200),
                (world.commits[250] as unknown[]).slice(200),
              ]),
            }
          : undefined,
    });
    const report = reportSchema.parse(JSON.parse(result.stdout));
    expect(report.metrics.m1.prs).toEqual([
      { number: 249, tools: ["claude"], commits_truncated: false },
      { number: 250, tools: ["claude"], commits_truncated: true },
    ]);
  });

  it("counts a human commit with a trailer as an agent PR (self-reported)", () => {
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 5,
        ref: "feat/5-a",
        created: CREATED,
        merged: MERGED,
        head: sha(5),
      },
      {
        commits: [
          commitItem(
            "synthetic human fix-up\n\nAgent: claude (synthetic-model)",
          ),
        ],
      },
    );
    expect(json(DAY, world).metrics.m1.count).toBe(1);
  });
});

describe("M2: CI first-pass green rate", () => {
  const T = (minutes: number) =>
    new Date(Date.parse(CREATED) + minutes * 60_000)
      .toISOString()
      .replace(".000Z", "Z");
  const S1 = sha(0xa1);
  const S2 = sha(0xa2);

  function m2Of(world: World) {
    return json(DAY, world).metrics;
  }

  it("is green when the earliest run of each applicable check on the first SHA succeeded", () => {
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: { [S1]: greenChecks(10, T(6)) },
      },
      S1,
    );
    expect(m2Of(world).m2).toMatchObject({
      green: 1,
      n: 1,
      rate_percent: 100,
      ratio: "1/1",
      prs: [
        {
          number: 7,
          first_sha: S1,
          applicable: ["check", "contract", "charter-drift", "wardens-test"],
          green: true,
        },
      ],
      excluded: [],
    });
  });

  it("a rerun does not count: a failed first run followed by a green rerun is not first-pass green, and B1 is judged on the latest run", () => {
    const checks = [
      checkItem({
        id: 20,
        name: "check",
        conclusion: "failure",
        started: T(6),
      }),
      checkItem({
        id: 21,
        name: "check",
        conclusion: "success",
        started: T(30),
      }),
      ...greenChecks(30, T(6), ["contract", "charter-drift", "wardens-test"]),
    ];
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: { [S1]: checks },
      },
      S1,
    );
    const { m2, b1 } = m2Of(world);
    expect(m2).toMatchObject({ green: 0, n: 1, rate_percent: 0, ratio: "0/1" });
    expect(b1.count).toBe(0);
  });

  it("breaks a started_at tie by the lower run id", () => {
    const checks = [
      checkItem({
        id: 10,
        name: "check",
        conclusion: "failure",
        started: T(6),
      }),
      checkItem({ id: 9, name: "check", conclusion: "success", started: T(6) }),
    ];
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: { [S1]: checks },
      },
      S1,
    );
    expect(m2Of(world).m2.green).toBe(1);
  });

  it("cancelled, skipped, neutral, timed_out, failure, action_required and still running are not green", () => {
    for (const conclusion of [
      "cancelled",
      "skipped",
      "neutral",
      "timed_out",
      "failure",
      "action_required",
      null,
    ]) {
      const world = oneAgentPull(
        {
          runs: [runItem({ id: 1, sha: S1, created: T(5) })],
          checks: {
            [S1]: [
              checkItem({ id: 1, name: "check", conclusion, started: T(6) }),
            ],
          },
        },
        S1,
      );
      expect(m2Of(world).m2, String(conclusion)).toMatchObject({
        green: 0,
        n: 1,
      });
    }
  });

  it("a cancelled first run on the first SHA is not green even when the final SHA is green", () => {
    const world = oneAgentPull(
      {
        runs: [
          runItem({ id: 1, sha: S1, created: T(5) }),
          runItem({ id: 2, sha: S2, created: T(60) }),
        ],
        checks: {
          [S1]: [
            checkItem({
              id: 1,
              name: "check",
              conclusion: "cancelled",
              started: T(6),
            }),
          ],
          [S2]: greenChecks(10, T(61)),
        },
      },
      S2,
    );
    const { m2, b1 } = m2Of(world);
    expect(m2).toMatchObject({
      green: 0,
      n: 1,
      prs: [{ first_sha: S1, applicable: ["check"], green: false }],
    });
    expect(b1.count).toBe(0);
  });

  it("judges a check added after the first SHA only in B1, not in M2", () => {
    const threeNames = ["check", "contract", "charter-drift"];
    const world = oneAgentPull(
      {
        runs: [
          runItem({ id: 1, sha: S1, created: T(5) }),
          runItem({ id: 2, sha: S2, created: T(60) }),
        ],
        checks: {
          [S1]: greenChecks(10, T(6), threeNames),
          [S2]: [
            ...greenChecks(30, T(61), threeNames),
            checkItem({
              id: 40,
              name: "wardens-test",
              conclusion: "failure",
              started: T(61),
            }),
          ],
        },
      },
      S2,
    );
    const { m2, b1 } = m2Of(world);
    expect(m2).toMatchObject({
      green: 1,
      n: 1,
      prs: [{ applicable: threeNames, green: true }],
    });
    expect(b1).toMatchObject({
      count: 1,
      items: [
        { number: 7, checks: [{ name: "wardens-test", state: "not_success" }] },
      ],
    });
  });

  it("excludes and lists a PR with an unknown first SHA, and prints n/a for n = 0", () => {
    const world = oneAgentPull(
      { runs: [], checks: { [S1]: greenChecks(10, T(6)) } },
      S1,
    );
    const report = json(DAY, world);
    expect(report.metrics.m2).toMatchObject({
      green: 0,
      n: 0,
      rate_percent: null,
      ratio: null,
      prs: [],
      excluded: [{ number: 7, reason: "unknown_first_sha" }],
    });
    expect(report.criteria.find((c) => c.id === "ci_first_pass")).toMatchObject(
      { result: "incomplete", value: null },
    );
    const { result } = run(DAY, world);
    expect(result.stdout).toContain("Rate: n/a");
    expect(result.stdout).toContain("- #7: excluded, unknown first sha");
  });

  it("falls back to the earliest run created between created_at and merged_at when no run lists the PR", () => {
    const world = oneAgentPull(
      {
        runs: [
          runItem({ id: 1, sha: sha(0x90), created: T(-30) }),
          runItem({ id: 3, sha: S2, created: T(20) }),
          runItem({ id: 2, sha: S1, created: T(10) }),
          runItem({ id: 4, sha: sha(0x91), created: "2026-11-10T13:00:00Z" }),
        ],
        checks: { [S1]: greenChecks(10, T(11)), [S2]: greenChecks(30, T(21)) },
      },
      S2,
    );
    expect(m2Of(world).m2.prs[0]?.first_sha).toBe(S1);
    // Outside the window only: still unknown.
    const lone = oneAgentPull(
      { runs: [runItem({ id: 1, sha: S1, created: T(-30) })], checks: {} },
      S2,
    );
    lone.checks[S2] = greenChecks(10, T(61));
    expect(m2Of(lone).m2.excluded).toEqual([
      { number: 7, reason: "unknown_first_sha" },
    ]);
  });

  it("prefers the earliest run that lists the PR over an earlier unlisted run", () => {
    const world = oneAgentPull(
      {
        runs: [
          runItem({ id: 1, sha: sha(0x90), created: T(1) }),
          runItem({ id: 2, sha: S2, created: T(40), pulls: [7] }),
          runItem({ id: 3, sha: S1, created: T(30), pulls: [7] }),
        ],
        checks: { [S1]: greenChecks(10, T(31)), [S2]: greenChecks(30, T(41)) },
      },
      S2,
    );
    expect(m2Of(world).m2.prs[0]?.first_sha).toBe(S1);
  });

  it("breaks a created_at tie between runs by id", () => {
    const world = oneAgentPull(
      {
        runs: [
          runItem({ id: 9, sha: S2, created: T(5) }),
          runItem({ id: 8, sha: S1, created: T(5) }),
        ],
        checks: { [S1]: greenChecks(10, T(6)), [S2]: greenChecks(30, T(6)) },
      },
      S2,
    );
    expect(m2Of(world).m2.prs[0]?.first_sha).toBe(S1);
  });

  it("excludes a PR with no applicable check, and ignores check runs of other apps and other names, and commit statuses", () => {
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: {
          [S1]: [
            checkItem({
              id: 1,
              name: "check",
              conclusion: "success",
              started: T(6),
              slug: "some-other-app",
            }),
            checkItem({
              id: 2,
              name: "check",
              conclusion: "success",
              started: T(6),
              slug: null,
            }),
            checkItem({
              id: 3,
              name: "lint",
              conclusion: "success",
              started: T(6),
            }),
          ],
        },
      },
      S1,
    );
    const { m2, b1 } = m2Of(world);
    expect(m2).toMatchObject({
      n: 0,
      excluded: [{ number: 7, reason: "no_applicable_check" }],
    });
    expect(b1.count).toBe(0);
  });

  it("applies the threshold on integers: 7 of 10 passes, 6 of 10 and 69 of 100 fail", () => {
    expect(rateMeetsThreshold(7, 10)).toBe(true);
    expect(rateMeetsThreshold(6, 10)).toBe(false);
    expect(rateMeetsThreshold(70, 100)).toBe(true);
    expect(rateMeetsThreshold(69, 100)).toBe(false);
    expect(rateMeetsThreshold(2, 3)).toBe(false);
    expect(rateMeetsThreshold(1, 1)).toBe(true);
    expect(percentOneDecimal(2, 3)).toBe(66.7);
    expect(percentOneDecimal(7, 10)).toBe(70);
    expect(percentOneDecimal(1, 8)).toBe(12.5);
    expect(percentOneDecimal(1, 3)).toBe(33.3);
    expect(percentOneDecimal(1, 1)).toBe(100);
  });

  it("derives the criterion result from the same threshold test", () => {
    const build = (greenCount: number, total: number) => {
      const world = emptyWorld();
      for (let i = 1; i <= total; i += 1) {
        const first = sha(0x100 + i);
        addPull(
          world,
          {
            number: i,
            ref: `feat/${i}-a`,
            created: CREATED,
            merged: MERGED,
            head: first,
          },
          {
            runs: [runItem({ id: i, sha: first, created: T(5) })],
            checks: {
              [first]:
                i <= greenCount
                  ? greenChecks(i * 10, T(6))
                  : [
                      checkItem({
                        id: i * 10,
                        name: "check",
                        conclusion: "failure",
                        started: T(6),
                      }),
                    ],
            },
          },
        );
      }
      return json(DAY, world).criteria.find((c) => c.id === "ci_first_pass");
    };
    expect(build(7, 10)).toMatchObject({
      result: "pass",
      value: 70,
      threshold: 70,
      basis: "github",
    });
    expect(build(6, 10)).toMatchObject({ result: "fail", value: 60 });
  });
});

describe("B1: merged with a required check not green", () => {
  const T = (minutes: number) =>
    new Date(Date.parse(CREATED) + minutes * 60_000)
      .toISOString()
      .replace(".000Z", "Z");
  const S1 = sha(0xa1);

  const b1Of = (
    checks: unknown[],
    runs: unknown[] = [runItem({ id: 1, sha: S1, created: T(5) })],
  ) =>
    json(DAY, oneAgentPull({ runs, checks: { [S1]: checks } }, S1)).metrics.b1;

  it("has no candidate when the latest run of every applicable check is completed and successful", () => {
    expect(b1Of(greenChecks(10, T(6)))).toEqual({
      basis: "github",
      available: true,
      count: 0,
      items: [],
    });
  });

  it("flags a required check that is not completed, not successful or missing on the final SHA", () => {
    const S2 = sha(0xa2);
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: {
          [S1]: greenChecks(10, T(6)),
          [S2]: [
            checkItem({
              id: 50,
              name: "check",
              conclusion: null,
              started: T(70),
            }),
            checkItem({
              id: 51,
              name: "contract",
              conclusion: "skipped",
              started: T(70),
            }),
            checkItem({
              id: 52,
              name: "charter-drift",
              conclusion: "success",
              started: T(70),
            }),
          ],
        },
      },
      S2,
    );
    expect(json(DAY, world).metrics.b1).toEqual({
      basis: "github",
      available: true,
      count: 1,
      items: [
        {
          number: 7,
          checks: [
            { name: "check", state: "not_completed" },
            { name: "contract", state: "not_success" },
            { name: "wardens-test", state: "missing" },
          ],
        },
      ],
    });
  });

  it("takes the latest run on the final SHA, so a late failure after a green run is a candidate", () => {
    const checks = [
      ...greenChecks(10, T(6), ["contract", "charter-drift", "wardens-test"]),
      checkItem({
        id: 20,
        name: "check",
        conclusion: "success",
        started: T(6),
      }),
      checkItem({
        id: 21,
        name: "check",
        conclusion: "failure",
        started: T(40),
      }),
    ];
    expect(b1Of(checks).items).toEqual([
      { number: 7, checks: [{ name: "check", state: "not_success" }] },
    ]);
  });

  it("ignores a check run of another app or a non-required name", () => {
    const checks = [
      ...greenChecks(10, T(6)),
      checkItem({
        id: 90,
        name: "check",
        conclusion: "failure",
        started: T(50),
        slug: "some-other-app",
      }),
      checkItem({
        id: 91,
        name: "lint",
        conclusion: "failure",
        started: T(50),
      }),
    ];
    expect(b1Of(checks).count).toBe(0);
  });

  it("with an unknown first SHA, judges the final SHA alone", () => {
    const checks = [
      checkItem({
        id: 1,
        name: "wardens-test",
        conclusion: "failure",
        started: T(6),
      }),
    ];
    expect(b1Of(checks, []).items).toEqual([
      { number: 7, checks: [{ name: "wardens-test", state: "not_success" }] },
    ]);
  });
});

describe("gh failures: no partial report, no gh stderr", () => {
  const T = (minutes: number) =>
    new Date(Date.parse(CREATED) + minutes * 60_000)
      .toISOString()
      .replace(".000Z", "Z");
  const world = () =>
    oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: sha(0xa1), created: T(5) })],
        checks: { [sha(0xa1)]: greenChecks(10, T(6)) },
      },
      sha(0xa1),
    );
  const targets: [string, string, RegExp][] = [
    ["1", "pulls", /\/pulls\?/],
    ["2", "commits", /\/pulls\/7\/commits/],
    ["3", "runs", /\/actions\/runs/],
    ["4", "check-runs", /\/check-runs/],
  ];

  it("names the call shape and the exit code for each failing call", () => {
    for (const [n, name, pattern] of targets) {
      const { result } = run(DAY, world(), {
        override: (argv) =>
          pattern.test(argv[3] ?? "") ? { status: 4, stdout: "" } : undefined,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        `wardens ledger report: call ${n} (${name}): gh exit code 4\n`,
      );
    }
  });

  it("reports a timeout (no exit code) and a JSON body that does not parse", () => {
    for (const [n, name, pattern] of targets) {
      const timeout = run(DAY, world(), {
        override: (argv) =>
          pattern.test(argv[3] ?? "")
            ? { status: null, stdout: "" }
            : undefined,
      }).result;
      expect(timeout.exitCode).toBe(2);
      expect(timeout.stdout).toBe("");
      expect(timeout.stderr).toBe(
        `wardens ledger report: call ${n} (${name}): gh did not finish\n`,
      );
      for (const body of [
        "not json {",
        "",
        '{"unexpected":true}',
        "[1,2]",
        "null",
      ]) {
        const broken = run(DAY, world(), {
          override: (argv) =>
            pattern.test(argv[3] ?? "")
              ? { status: 0, stdout: body }
              : undefined,
        }).result;
        expect(broken.exitCode).toBe(2);
        expect(broken.stdout).toBe("");
        expect(broken.stderr).toBe(
          `wardens ledger report: call ${n} (${name}): response did not parse, gh exit code 0\n`,
        );
      }
    }
  });

  it("never prints gh stderr, even when the runner's process wrote a token to it", () => {
    const gh = ghRunner(
      () =>
        ({ status: 1, stdout: "", stderr: "ghp_SECRET_TOKEN_VALUE" }) as {
          status: number;
          stdout: string;
        },
    );
    const result = runLedgerReport(
      { ...DAY, repo: REPO },
      { gh, now: () => NOW, sidecar: null },
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr).not.toContain("SECRET");
    expect(result.stdout).toBe("");
  });
});

describe("exit code", () => {
  it("is 0 whenever a report is printed, also when criteria fail and a bypass candidate exists", () => {
    const S1 = sha(0xa1);
    const world = oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: CREATED })],
        checks: {
          [S1]: [
            checkItem({
              id: 1,
              name: "check",
              conclusion: "failure",
              started: CREATED,
            }),
          ],
        },
      },
      S1,
    );
    for (const asJson of [false, true]) {
      const { result } = run({ ...DAY, json: asJson }, world);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
    }
    const report = json(DAY, world);
    expect(report.criteria.map((c) => c.result)).toEqual(["fail", "fail"]);
    expect(report.metrics.b1.count).toBe(1);
  });

  it("is 0 for an empty window", () => {
    const { result } = run(DAY, emptyWorld());
    expect(result.exitCode).toBe(0);
  });
});

describe("untrusted text (C-20)", () => {
  function sentinelWorld(): World {
    const world = emptyWorld();
    addPull(
      world,
      {
        number: 11,
        ref: "feat/11-a",
        created: CREATED,
        merged: MERGED,
        head: sha(0xb1),
        title: INJECTION,
      },
      {
        commits: [
          commitItem(`${INJECTION}\n\n${INJECTION}\n\n${AGENT_TRAILER}`),
        ],
        runs: [
          runItem({ id: 1, sha: sha(0xb1), created: "2026-11-10T09:05:00Z" }),
        ],
        checks: {
          [sha(0xb1)]: [
            ...greenChecks(10, "2026-11-10T09:06:00Z"),
            // A non-required name and a foreign app slug, both hostile text.
            checkItem({
              id: 90,
              name: INJECTION,
              conclusion: "failure",
              started: "2026-11-10T09:07:00Z",
            }),
            checkItem({
              id: 91,
              name: "check",
              conclusion: "failure",
              started: "2026-11-10T09:08:00Z",
              slug: INJECTION,
            }),
          ],
        },
      },
    );
    (world.pulls[0] as Record<string, unknown>).body = INJECTION;
    return world;
  }

  it("prints no part of a title, body, commit message or workflow name, in Markdown or JSON", () => {
    for (const asJson of [false, true]) {
      const { result } = run({ ...DAY, json: asJson }, sentinelWorld());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("11");
      for (const leaked of [
        SENTINEL,
        "evil.example",
        "onerror",
        "injected",
        "<img",
        "[click]",
        "Synthetic",
      ]) {
        expect(result.stdout, leaked).not.toContain(leaked);
      }
    }
  });

  it("drops titles and bodies at parse time: only the fields used survive", () => {
    const world = sentinelWorld();
    const pulls = fetchMergedPulls(fakeGh(world).gh, REPO);
    expect(pulls).toHaveLength(1);
    expect(Object.keys(pulls[0] ?? {}).sort()).toEqual([
      "createdAt",
      "headRef",
      "headSha",
      "mergeCommitSha",
      "mergedAt",
      "number",
    ]);
    expect(JSON.stringify(pulls)).not.toContain(SENTINEL);
    const commits = fetchPrCommits(fakeGh(world).gh, REPO, 11);
    expect(commits).toEqual([{ sha: sha(1), parents: 1, tools: ["claude"] }]);
    expect(JSON.stringify(commits)).not.toContain(SENTINEL);
  });

  it("does not print the head ref, the model text of the trailer or a SHA of a hostile PR", () => {
    const { result } = run(DAY, sentinelWorld());
    expect(result.stdout).not.toContain("feat/11-a");
    expect(result.stdout).not.toContain("synthetic-model");
  });
});

describe("basis and output skeleton", () => {
  const S1 = sha(0xa1);
  const T = (minutes: number) =>
    new Date(Date.parse(CREATED) + minutes * 60_000)
      .toISOString()
      .replace(".000Z", "Z");
  const world = () =>
    oneAgentPull(
      {
        runs: [runItem({ id: 1, sha: S1, created: T(5) })],
        checks: { [S1]: greenChecks(10, T(6)) },
      },
      S1,
    );

  it("gives every JSON result a basis and an available flag", () => {
    const report = json(DAY, world());
    // B2 and M7 are `github+ledger` by definition (spec "Metrics"); the others are GitHub-only.
    const mixed = ["b2", "m7"];
    for (const [key, metric] of Object.entries(report.metrics)) {
      expect(metric.basis, key).toBe(
        mixed.includes(key) ? "github+ledger" : "github",
      );
      expect(metric.available).toBe(true);
    }
    for (const criterion of report.criteria) {
      expect(criterion.basis).toBe("github");
    }
  });

  it("prints the basis on every Markdown section and criteria row", () => {
    const { result } = run(DAY, world());
    const lines = result.stdout.split("\n");
    for (const heading of lines.filter(
      (l) => l.startsWith("## M") || l.startsWith("## B"),
    )) {
      expect(heading).toMatch(
        /\(basis: (github|github\+ledger, agent-writable, unverified)\)$/,
      );
    }
    expect(
      lines.filter(
        (l) =>
          l.startsWith("| ") &&
          !l.startsWith("| Criterion") &&
          !l.startsWith("| ---"),
      ),
    ).toHaveLength(2);
    for (const row of lines.filter((l) => /^\| (At least|CI)/.test(l))) {
      expect(row).toContain("| github |");
    }
    expect(result.stdout).toContain(
      "- Repository: example-org/example-repo (from flag)",
    );
    expect(result.stdout).toContain("- Window: 2026-11-10 to 2026-11-10 UTC");
    expect(result.stdout).toContain("- #7 (claude)");
  });

  it("marks a basis that includes the Ledger as agent-writable, unverified, and a GitHub one not", () => {
    expect(basisLabel("github")).toBe("github");
    expect(basisLabel("ledger")).toContain("agent-writable, unverified");
    expect(basisLabel("github+ledger")).toContain("agent-writable, unverified");
  });

  it("names the repository and its source, and warns when --repo differs from the sidecar", () => {
    const differs = run(DAY, world(), { sidecar: "other-org/other-repo" })
      .result.stdout;
    expect(differs).toContain(
      "Warning: --repo differs from the repository recorded by wardens sync",
    );
    expect(differs).not.toContain("other-org");
    const same = run(DAY, world(), { sidecar: REPO }).result.stdout;
    expect(same).not.toContain("Warning");
    const fromSidecar = run({ ...DAY, repo: undefined }, world(), {
      sidecar: REPO,
    }).result.stdout;
    expect(fromSidecar).toContain("(from sidecar)");
    expect(fromSidecar).not.toContain("Warning");
  });

  it("prints nothing for the metrics Task 7 adds, rather than a zero", () => {
    const { result } = run(DAY, world());
    for (const later of ["M4", "M6", "M8", "B4", "B5", "B6"]) {
      expect(result.stdout).not.toContain(`## ${later}`);
    }
    expect(Object.keys(json(DAY, world()).metrics)).toEqual([
      "m1",
      "m2",
      "b1",
      "b2",
      "b3",
      "m5",
      "m7",
    ]);
  });
});

describe("golden: the recorded fixtures", () => {
  const args = { since: "2026-11-17", until: "2026-11-18", json: true };

  it("fixes the JSON keys at every level", () => {
    const { result } = run(args, recordedWorld());
    const parsed = JSON.parse(result.stdout) as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(parsed)).toEqual([
      "v",
      "window",
      "sources",
      "metrics",
      "unavailable",
      "criteria",
    ]);
    expect(Object.keys(parsed.window ?? {})).toEqual([
      "since",
      "until",
      "backfill",
    ]);
    expect(Object.keys(parsed.sources ?? {})).toEqual([
      "repo",
      "repo_from",
      "ledger_coverage_start",
    ]);
    const metrics = parsed.metrics as Record<string, Record<string, unknown>>;
    expect(Object.keys(metrics)).toEqual([
      "m1",
      "m2",
      "b1",
      "b2",
      "b3",
      "m5",
      "m7",
    ]);
    expect(Object.keys(metrics.m1 ?? {})).toEqual([
      "basis",
      "available",
      "count",
      "prs",
    ]);
    expect(Object.keys(metrics.m2 ?? {})).toEqual([
      "basis",
      "available",
      "green",
      "n",
      "rate_percent",
      "ratio",
      "prs",
      "excluded",
    ]);
    expect(Object.keys(metrics.b1 ?? {})).toEqual([
      "basis",
      "available",
      "count",
      "items",
    ]);
    const criteria = parsed.criteria as unknown as Record<string, unknown>[];
    for (const criterion of criteria) {
      expect(Object.keys(criterion)).toEqual([
        "id",
        "basis",
        "result",
        "value",
        "threshold",
      ]);
    }
  });

  it("rejects an extra key at any level of the schema", () => {
    const { result } = run(args, recordedWorld());
    const parsed = JSON.parse(result.stdout) as Report;
    expect(reportSchema.safeParse(parsed).success).toBe(true);
    for (const mutate of [
      (r: Record<string, unknown>) => (r.extra = 1),
      (r: Record<string, unknown>) =>
        ((r.window as Record<string, unknown>).extra = 1),
      (r: Record<string, unknown>) =>
        ((r.sources as Record<string, unknown>).extra = 1),
      (r: Record<string, unknown>) =>
        ((
          (r.metrics as Record<string, unknown>).m1 as Record<string, unknown>
        ).extra = 1),
      (r: Record<string, unknown>) =>
        ((
          (r.metrics as Record<string, unknown>).b1 as Record<string, unknown>
        ).title = "x"),
    ]) {
      const copy = JSON.parse(result.stdout) as Record<string, unknown>;
      mutate(copy);
      expect(reportSchema.safeParse(copy).success).toBe(false);
    }
  });

  it("computes M1, M2, B1 and the two criteria of two recorded agent PRs", () => {
    const { result } = run(args, recordedWorld());
    const all = ["check", "contract", "charter-drift", "wardens-test"];
    expect(JSON.parse(result.stdout)).toEqual({
      v: 1,
      window: { since: "2026-11-17", until: "2026-11-18", backfill: false },
      sources: { repo: REPO, repo_from: "flag", ledger_coverage_start: null },
      metrics: {
        m1: {
          basis: "github",
          available: true,
          count: 2,
          prs: [
            { number: 141, tools: ["claude"], commits_truncated: false },
            { number: 142, tools: ["claude"], commits_truncated: false },
          ],
        },
        m2: {
          basis: "github",
          available: true,
          green: 2,
          n: 2,
          rate_percent: 100,
          ratio: "2/2",
          prs: [
            {
              number: 141,
              first_sha: "ac9064cc0841413556d34e0fa85a50ecef0ceb18",
              applicable: all,
              green: true,
            },
            {
              number: 142,
              first_sha: "a40ad045fb15529a75b3b8dd35419ef887da7a01",
              applicable: all,
              green: true,
            },
          ],
          excluded: [],
        },
        b1: { basis: "github", available: true, count: 0, items: [] },
        b2: { basis: "github+ledger", available: true, count: 0, items: [] },
        // No main commits in this world: B3 is exercised in ledger-report-github.test.ts.
        b3: { basis: "github", available: true, count: 0, items: [] },
        m5: {
          basis: "github",
          available: true,
          prs: [
            { number: 141, reviewer: null, sentinel: null },
            { number: 142, reviewer: null, sentinel: null },
          ],
          summary: {
            with_headers: 0,
            reviewer: { prs: 0, mean: null, max: null },
            sentinel: { prs: 0, mean: null, max: null },
            limit: 2,
            above_limit: [],
          },
        },
        m7: {
          basis: "github+ledger",
          available: true,
          github: { count: 0, prs: [] },
          ledger: { available: false },
        },
      },
      unavailable: {
        before: null,
        metrics: [
          "b4",
          "b5",
          "b6",
          "engine_denies",
          "m4",
          "m6",
          "m7_ledger",
          "m8",
          "in_session",
        ],
      },
      criteria: [
        {
          id: "agent_prs",
          basis: "github",
          result: "fail",
          value: 2,
          threshold: 20,
        },
        {
          id: "ci_first_pass",
          basis: "github",
          result: "pass",
          value: 100,
          threshold: 70,
        },
      ],
    });
  });

  it("prints the same data as Markdown", () => {
    const { result } = run({ ...args, json: false }, recordedWorld());
    expect(result.stdout).toBe(
      [
        "# Ledger report",
        "",
        "- Repository: example-org/example-repo (from flag)",
        "- Window: 2026-11-17 to 2026-11-18 UTC",
        "- Ledger coverage start: none",
        "",
        "## M1. Merged agent PRs (basis: github)",
        "",
        "Count: 2",
        "- #141 (claude)",
        "- #142 (claude)",
        "",
        "## M2. CI first-pass green rate (basis: github)",
        "",
        "Rate: 100.0% (2/2)",
        "- #141: green on check, contract, charter-drift, wardens-test",
        "- #142: green on check, contract, charter-drift, wardens-test",
        "",
        "## B1. Merged with a required check not green (basis: github)",
        "",
        "Candidates: 0",
        "",
        "## B2. PR commits without a trailer (basis: github+ledger, agent-writable, unverified)",
        "",
        "Candidates: 0",
        "",
        "## B3. Commits on main without a merged PR (basis: github)",
        "",
        "Candidates: 0",
        "",
        "## M5. Review rounds per PR (basis: github)",
        "",
        "PRs with headers: 0",
        "- Reviewer: no PR with headers",
        "- Sentinel: no PR with headers",
        "Above 2 rounds for one role: 0",
        "",
        "- #141: Reviewer n/a, Sentinel n/a",
        "- #142: Reviewer n/a, Sentinel n/a",
        "",
        "## M7. Runs with tool other than claude (basis: github+ledger, agent-writable, unverified)",
        "",
        "GitHub half, PRs with a cursor trailer: 0",
        "Ledger half: not computed",
        "",
        "Unavailable for the whole window (no Ledger records): B4, B5, B6, engine denies, M4, M6, M7 (Ledger half), M8, in_session marks.",
        "",
        "## Phase-1 criteria",
        "",
        "| Criterion | Basis | Result | Value | Threshold |",
        "| --- | --- | --- | --- | --- |",
        "| At least 20 agent PRs merged | github | fail | 2 | 20 |",
        "| CI first-pass green rate at least 70% | github | pass | 100 | 70 |",
        "",
        "A `pass` line is a measurement for Krzysztof, not a decision.",
        "",
      ].join("\n"),
    );
  });

  it("passes the agent-PR criterion at 20 PRs and fails it at 19", () => {
    const build = (count: number) => {
      const world = emptyWorld();
      for (let i = 1; i <= count; i += 1) {
        addPull(
          world,
          {
            number: i,
            ref: `feat/${i}-a`,
            created: CREATED,
            merged: MERGED,
            head: sha(i),
          },
          {},
        );
      }
      return json(DAY, world).criteria[0];
    };
    expect(build(20)).toMatchObject({
      id: "agent_prs",
      result: "pass",
      value: 20,
    });
    expect(build(19)).toMatchObject({
      id: "agent_prs",
      result: "fail",
      value: 19,
    });
  });
});

describe("the CLI", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function cli(args: string[]) {
    const home = mkdtempSync(join(tmpdir(), "ledger-report-"));
    dirs.push(home);
    // No PATH: if validation did not stop first, gh could not even start.
    return spawnSync(
      process.execPath,
      ["--experimental-strip-types", cliPath, "ledger", "report", ...args],
      {
        env: { HOME: home, PATH: "" },
        encoding: "utf8",
      },
    );
  }

  it("exits 2 on bad input before any gh call, with a stderr line and no stdout", () => {
    for (const args of [
      ["--since", "2026-11-03", "--repo", "a/b?x=1"],
      ["--since", "2026-02-30", "--repo", "a/b"],
      ["--since", "2026-11-03", "--until", "2026-11-01", "--repo", "a/b"],
      ["--since", "2026-11-03"],
      ["--repo", "a/b"],
      ["--since", "2026-11-03", "--repo", "a/b", "--no-such-flag"],
    ]) {
      const res = cli(args);
      expect(res.status, args.join(" ")).toBe(2);
      expect(res.stdout).toBe("");
      expect(res.stderr.length).toBeGreaterThan(0);
    }
  });

  it("says that gh could not run, not a partial report, when gh is missing", () => {
    const res = cli(["--since", "2026-11-03", "--repo", "a/b"]);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");
    expect(res.stderr).toBe(
      "wardens ledger report: call 0 (version): gh did not finish\n",
    );
  });
});
