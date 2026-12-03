import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectLedgerDir } from "../src/ledger/report/coverage.ts";
import {
  fetchMainCommits,
  fetchMergedPulls,
  fetchReviewHeaders,
  trailerTools,
} from "../src/ledger/report/gh.ts";
import {
  type ReportDeps,
  type ReportResult,
  runLedgerReport,
} from "../src/ledger/report/index.ts";
import type { ReportArgs } from "../src/ledger/report/input.ts";
import {
  MAX_REVIEW_ROUNDS,
  meanOneDecimal,
} from "../src/ledger/report/metrics.ts";
import {
  type Report,
  reportSchema,
  unavailableBlock,
} from "../src/ledger/report/render.ts";
import { ledgerProjectDirectory } from "../src/ledger/writer.ts";
import { writeAnchor } from "../src/sync/anchor.ts";
import { TRAILER_PATTERN } from "../src/trailer.ts";
import {
  ledgerDirectory,
  sampleRecord,
  tempHome,
} from "./fixtures/ledger/sample.ts";
import {
  AGENT_TRAILER,
  addPull,
  agentCommit,
  commentItem,
  commitItem,
  emptyWorld,
  type FakeGh,
  fakeGh,
  INJECTION,
  mainCommit,
  pullItem,
  recordedWorld,
  reviewHeader,
  SENTINEL,
  sha,
  type World,
} from "./fixtures/ledger-gh/builders.ts";
import { repoRoot, tempRepo } from "./support.ts";

const REPO = "example-org/example-repo";
const NOW = new Date("2026-11-20T12:00:00.000Z");
const DAY = { since: "2026-11-10", until: "2026-11-10" };
const CREATED = "2026-11-10T09:00:00Z";
const MERGED = "2026-11-10T12:00:00Z";
const CURSOR_TRAILER = "Agent: cursor (synthetic-model)";

function run(
  args: ReportArgs,
  world: World,
  options: {
    ledgerDir?: string | null;
    override?: Parameters<typeof fakeGh>[1];
  } = {},
): { result: ReportResult; fake: FakeGh } {
  const fake = fakeGh(world, options.override);
  const deps: ReportDeps = {
    gh: fake.gh,
    now: () => NOW,
    sidecar: null,
    ...(options.ledgerDir === undefined
      ? {}
      : {
          ledger:
            options.ledgerDir === null
              ? null
              : { dir: options.ledgerDir, project: "lunarhunt" },
        }),
  };
  return { result: runLedgerReport({ repo: REPO, ...args }, deps), fake };
}

function json(
  args: ReportArgs,
  world: World,
  options: { ledgerDir?: string | null } = {},
): Report {
  const { result } = run({ ...args, json: true }, world, options);
  expect(result.exitCode).toBe(0);
  return reportSchema.parse(JSON.parse(result.stdout));
}

/** One merged PR on 2026-11-10 (number 7 unless given), by default with one agent commit. */
function onePull(
  options: Parameters<typeof addPull>[2] = {},
  number = 7,
  world: World = emptyWorld(),
): World {
  addPull(
    world,
    {
      number,
      ref: `feat/${number}-synthetic`,
      created: CREATED,
      merged: MERGED,
      head: sha(0xa0 + number),
    },
    options,
  );
  return world;
}

const commentsOf = (...bodies: string[]) => bodies.map((b) => commentItem(b));

describe("calls 5 and 6: argv shapes and when they run", () => {
  it("calls comments once per agent PR and main commits once, in the spec's shapes", () => {
    const world = onePull({}, 7);
    onePull({}, 8, world);
    // PR 9 has no trailer anywhere: it is not an M1 PR, so no comments call.
    onePull({ commits: [commitItem("synthetic: human change")] }, 9, world);
    const { fake, result } = run(DAY, world);
    expect(result.exitCode).toBe(0);
    const lines = fake.calls.map((argv) => argv.join(" "));
    expect(lines.filter((l) => l.includes("/comments?"))).toEqual([
      `api --paginate --slurp repos/${REPO}/issues/7/comments?per_page=100`,
      `api --paginate --slurp repos/${REPO}/issues/8/comments?per_page=100`,
    ]);
    expect(lines.filter((l) => l.includes("sha=main"))).toEqual([
      `api --paginate --slurp repos/${REPO}/commits?sha=main&since=2026-11-10T00:00:00Z&until=2026-11-10T23:59:59Z&per_page=100`,
    ]);
  });

  it("calls the main commits even when no PR merged in the window", () => {
    const { fake, result } = run(DAY, emptyWorld());
    expect(result.exitCode).toBe(0);
    expect(fake.calls.map((argv) => argv.join(" "))).toEqual([
      "--version",
      `api --paginate --slurp repos/${REPO}/pulls?state=closed&base=main&per_page=100`,
      `api --paginate --slurp repos/${REPO}/commits?sha=main&since=2026-11-10T00:00:00Z&until=2026-11-10T23:59:59Z&per_page=100`,
    ]);
  });

  it("uses the validated window days in call 6, and today when --until is omitted", () => {
    const { fake } = run({ since: "2026-11-03" }, emptyWorld());
    expect(fake.calls.at(-1)?.join(" ")).toContain(
      "since=2026-11-03T00:00:00Z&until=2026-11-20T23:59:59Z",
    );
  });

  it("never passes an unvalidated date or repository to call 6", () => {
    const gh = fakeGh(emptyWorld()).gh;
    expect(() =>
      fetchMainCommits(gh, REPO, "2026-02-30", "2026-03-01"),
    ).toThrow("unvalidated date");
    expect(() => fetchMainCommits(gh, REPO, "2026-03-01", "x&y=1")).toThrow(
      "unvalidated date",
    );
    expect(() =>
      fetchMainCommits(gh, "a/b?x=1", "2026-03-01", "2026-03-02"),
    ).toThrow("unvalidated repository");
    expect(() => fetchReviewHeaders(gh, REPO, 0)).toThrow(
      "unvalidated pull request number",
    );
    expect(() => fetchReviewHeaders(gh, "a/../b", 7)).toThrow(
      "unvalidated repository",
    );
  });
});

describe("R3: one agent-trailer pattern", () => {
  it("matches exactly what the agent-trailer Warden's pattern matches", () => {
    const lines = [
      AGENT_TRAILER,
      CURSOR_TRAILER,
      "Agent: claude (x)",
      "Agent: claude ()",
      "Agent: claude",
      "Agent: gemini (x)",
      "agent: claude (x)",
      " Agent: claude (x)",
      "Agent: claude (x) trailing",
      "Agent:  claude (x)",
      "Agent: Claude (x)",
    ];
    for (const line of lines) {
      expect(trailerTools(line).length > 0, line).toBe(
        TRAILER_PATTERN.test(line),
      );
    }
    expect(trailerTools(`${AGENT_TRAILER}\n${CURSOR_TRAILER}`)).toEqual([
      "claude",
      "cursor",
    ]);
  });

  it("does not define a second trailer pattern in the report", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../src/ledger/report/gh.ts"),
      "utf8",
    );
    expect(source).toContain('from "../../trailer.ts"');
    expect(source).not.toMatch(/\^Agent:/);
  });
});

describe("B2: PR commits without a trailer", () => {
  const b2 = (world: World) => json(DAY, world).metrics.b2;

  it("lists a one-parent commit without a trailer of an agent PR", () => {
    const human = sha(0x51);
    const world = onePull({
      commits: [agentCommit(), commitItem("synthetic: fix-up", human)],
    });
    expect(b2(world)).toEqual({
      basis: "github+ledger",
      available: true,
      count: 1,
      items: [{ number: 7, sha: human }],
    });
  });

  it("skips merge commits from main and root commits: only exactly one parent counts", () => {
    const world = onePull({
      commits: [
        agentCommit(),
        commitItem("synthetic: merge main into branch", sha(0x52), 2),
        commitItem("synthetic: octopus", sha(0x53), 3),
        commitItem("synthetic: root", sha(0x54), 0),
      ],
    });
    expect(b2(world).items).toEqual([]);
  });

  it("counts a trailer of either tool, and only a trailer line, not text inside a message", () => {
    const world = onePull({
      commits: [
        agentCommit(),
        commitItem(`synthetic\n\n${CURSOR_TRAILER}`, sha(0x55)),
        commitItem(`synthetic: mentions "${AGENT_TRAILER}" inline`, sha(0x56)),
        commitItem(`synthetic\n\n${AGENT_TRAILER} extra`, sha(0x57)),
      ],
    });
    expect(b2(world).items.map((item) => item.sha)).toEqual([
      sha(0x56),
      sha(0x57),
    ]);
  });

  it("does not look at PRs that are not agent PRs, and keeps each PR's own commits", () => {
    const world = onePull(
      { commits: [commitItem("synthetic: human only", sha(0x58))] },
      7,
    );
    onePull(
      { commits: [agentCommit(), commitItem("synthetic: fix", sha(0x59))] },
      8,
      world,
    );
    expect(b2(world).items).toEqual([{ number: 8, sha: sha(0x59) }]);
  });

  it("is empty for the recorded agent PRs, and prints the short SHA with the Ledger mark", () => {
    const world = recordedWorld();
    const args = { since: "2026-11-17", until: "2026-11-18" };
    expect(json(args, world).metrics.b2.count).toBe(0);
    const full = "abcdef1".padEnd(40, "0");
    const { result } = run(
      DAY,
      onePull({ commits: [agentCommit(), commitItem("synthetic", full)] }),
    );
    expect(result.stdout).toContain(
      "## B2. PR commits without a trailer (basis: github+ledger, agent-writable, unverified)",
    );
    expect(result.stdout).toContain("- #7: abcdef1\n");
    expect(result.stdout).not.toContain(full);
  });
});

describe("B3: commits on main without a merged PR", () => {
  const b3 = (world: World, args: ReportArgs = DAY) =>
    json(args, world).metrics.b3;

  it("lists a direct push and not the squash commit of a merged PR", () => {
    const world = onePull();
    world.main = [mainCommit(sha(5007)), mainCommit(sha(0x61))];
    expect(b3(world)).toEqual({
      basis: "github",
      available: true,
      count: 1,
      items: [{ sha: sha(0x61) }],
    });
  });

  it("excuses a commit by a merged PR outside the window, and not by a closed PR that never merged", () => {
    const world = onePull();
    addPullRaw(world, {
      number: 3,
      merged: "2026-11-01T12:00:00Z",
      mergeSha: sha(0x62),
    });
    addPullRaw(world, { number: 4, merged: null, mergeSha: sha(0x63) });
    world.main = [mainCommit(sha(0x62)), mainCommit(sha(0x63))];
    expect(b3(world).items).toEqual([{ sha: sha(0x63) }]);
  });

  it("handles a merged PR without a merge commit SHA, and a repeated SHA across pages", () => {
    const world = onePull();
    addPullRaw(world, { number: 5, merged: MERGED, mergeSha: null });
    world.main = [mainCommit(sha(0x64)), mainCommit(sha(0x64))];
    expect(b3(world).items).toEqual([{ sha: sha(0x64) }]);
  });

  it("is empty when main has no commits in the window", () => {
    expect(b3(emptyWorld())).toMatchObject({ count: 0, items: [] });
  });

  it("judges the recorded main commits against the two recorded merge commits", () => {
    const world = recordedWorld();
    world.main = (
      JSON.parse(
        readFileSync(
          join(
            import.meta.dirname,
            "fixtures/ledger-gh/recorded/main-commits.json",
          ),
          "utf8",
        ),
      ) as unknown[][]
    )[0] as unknown[];
    expect(world.main).toHaveLength(7);
    const items = b3(world, { since: "2026-11-17", until: "2026-11-18" }).items;
    // The recorded set holds two of the seven; the other five belong to PRs outside the recorded set.
    expect(items).toHaveLength(5);
    const merged = fetchMergedPulls(fakeGh(world).gh, REPO).map(
      (pull) => pull.mergeCommitSha,
    );
    for (const item of items) {
      expect(merged).not.toContain(item.sha);
    }
  });

  it("prints a direct push as a short SHA only", () => {
    const world = onePull();
    const first = "6500000".padEnd(40, "a");
    const second = "6600000".padEnd(40, "b");
    world.main = [mainCommit(first)];
    world.main.push({
      ...mainCommit(second),
      commit: { message: INJECTION },
    });
    const { result } = run(DAY, world);
    expect(result.stdout).toContain("Candidates: 2\n- 6500000\n- 6600000\n");
    expect(result.stdout).not.toContain(first);
    expect(result.stdout).not.toContain(SENTINEL);
  });

  it("is a candidate class, not a failure: the exit code stays 0", () => {
    const world = onePull();
    world.main = [mainCommit(sha(0x67))];
    const { result } = run(DAY, world);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
  });
});

function addPullRaw(
  world: World,
  spec: { number: number; merged: string | null; mergeSha: string | null },
): void {
  world.pulls.push(
    pullItem({
      number: spec.number,
      ref: `feat/${spec.number}-raw`,
      created: "2026-10-30T09:00:00Z",
      merged: spec.merged,
      head: sha(0xd0 + spec.number),
      mergeSha: spec.mergeSha,
    }),
  );
  world.commits[spec.number] = [commitItem("synthetic: human only")];
}

describe("M5: review rounds per PR", () => {
  const m5 = (comments: unknown[], extra: Partial<World> = {}) =>
    json(DAY, { ...onePull({ comments }), ...extra }).metrics.m5;

  it("counts the distinct round numbers per role, and null for a role without a header", () => {
    const result = m5(
      commentsOf(
        reviewHeader("Reviewer", 1),
        reviewHeader("Reviewer", 2),
        reviewHeader("Reviewer", 2, " again"),
        reviewHeader("Sentinel", 1),
        "Synthetic: no header here",
      ),
    );
    expect(result.prs).toEqual([{ number: 7, reviewer: 2, sentinel: 1 }]);
    expect(m5(commentsOf(reviewHeader("Sentinel", 1))).prs).toEqual([
      { number: 7, reviewer: null, sentinel: 1 },
    ]);
    expect(m5([]).prs).toEqual([{ number: 7, reviewer: null, sentinel: null }]);
  });

  it("matches only the fixed pattern, on the first line", () => {
    const base = reviewHeader("Reviewer", 1);
    const misses = [
      `Synthetic intro\n${base}`,
      `\n${base}`,
      ` ${base}`,
      "**Reviewer round 0: 0 blocking, 0 non-blocking** at abc1234",
      "**Reviewer round 100: 0 blocking, 0 non-blocking** at abc1234",
      "**Reviewer round 1: 0 blocking, 0 non-blocking** at abc123",
      "**Reviewer round 1: 0 blocking, 0 non-blocking** at ABC1234",
      "**Reviewer round 1: x blocking, 0 non-blocking** at abc1234",
      "**Reviewer round 1: 0 blocking, 0 non-blocking** abc1234",
      "**reviewer round 1: 0 blocking, 0 non-blocking** at abc1234",
      "**Debugger round 1: 0 blocking, 0 non-blocking** at abc1234",
      "Reviewer round 1: 0 blocking, 0 non-blocking at abc1234",
    ];
    for (const body of misses) {
      expect(m5(commentsOf(body)).summary.with_headers, body).toBe(0);
    }
    const hits = [
      base,
      `${base}\r\nSynthetic detail`,
      `${base}\nSynthetic detail`,
      reviewHeader("Reviewer", 99),
      "**Reviewer round 1: 12 blocking, 0 non-blocking** at 0123456789abcdef0123456789abcdef01234567",
    ];
    for (const body of hits) {
      expect(m5(commentsOf(body)).summary.with_headers, body).toBe(1);
    }
  });

  it("tolerates a comment without a body", () => {
    const result = m5([
      { id: 1, body: null },
      { id: 2 },
      commentItem(reviewHeader("Sentinel", 1)),
    ]);
    expect(result.summary.with_headers).toBe(1);
  });

  it("summarises mean and maximum per role, half up at one decimal", () => {
    const world = emptyWorld();
    const rounds: [number, number, number][] = [
      [7, 1, 1],
      [8, 1, 2],
      [9, 1, 3],
      [10, 2, 0],
    ];
    for (const [number, reviewer, sentinel] of rounds) {
      const comments = [
        ...Array.from({ length: reviewer }, (_, i) =>
          commentItem(reviewHeader("Reviewer", i + 1)),
        ),
        ...Array.from({ length: sentinel }, (_, i) =>
          commentItem(reviewHeader("Sentinel", i + 1)),
        ),
      ];
      onePull({ comments }, number, world);
    }
    const { summary } = json(DAY, world).metrics.m5;
    expect(summary.with_headers).toBe(4);
    // Reviewer 1,1,1,2 gives 1.25, which rounds half up to 1.3.
    expect(summary.reviewer).toEqual({ prs: 4, mean: 1.3, max: 2 });
    // Sentinel 1,2,3 over three PRs; the PR without Sentinel headers is not in the mean.
    expect(summary.sentinel).toEqual({ prs: 3, mean: 2, max: 3 });
    expect(summary.limit).toBe(2);
  });

  it("flags a role above 2 rounds and not one at 2", () => {
    const comments = [1, 2, 3].map((n) =>
      commentItem(reviewHeader("Sentinel", n)),
    );
    const atLimit = [1, 2].map((n) => commentItem(reviewHeader("Reviewer", n)));
    const result = m5([...comments, ...atLimit]);
    expect(MAX_REVIEW_ROUNDS).toBe(2);
    expect(result.summary.above_limit).toEqual([
      { number: 7, role: "sentinel", rounds: 3 },
    ]);
  });

  it("rounds the mean on integers", () => {
    expect(meanOneDecimal(5, 4)).toBe(1.3);
    expect(meanOneDecimal(4, 3)).toBe(1.3);
    expect(meanOneDecimal(7, 3)).toBe(2.3);
    expect(meanOneDecimal(3, 2)).toBe(1.5);
    expect(meanOneDecimal(2, 1)).toBe(2);
  });

  it("counts a header only from an OWNER, MEMBER or COLLABORATOR; any other author is ignored", () => {
    const header = reviewHeader("Reviewer", 1);
    for (const association of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      expect(
        m5([commentItem(header, association)]).summary.with_headers,
        association,
      ).toBe(1);
    }
    for (const association of [
      "NONE",
      "CONTRIBUTOR",
      "FIRST_TIME_CONTRIBUTOR",
      "FIRST_TIMER",
      "MANNEQUIN",
      "owner",
      "",
      null,
    ]) {
      const result = m5([commentItem(header, association)]);
      expect(result.summary.with_headers, String(association)).toBe(0);
      expect(result.prs).toEqual([
        { number: 7, reviewer: null, sentinel: null },
      ]);
    }
    // A forged header next to a real one adds no round.
    const mixed = m5([
      commentItem(reviewHeader("Sentinel", 1), "OWNER"),
      commentItem(reviewHeader("Sentinel", 2), "NONE"),
    ]);
    expect(mixed.prs).toEqual([{ number: 7, reviewer: null, sentinel: 1 }]);
  });

  it("prints no text of a comment, also for header-shaped comments with Markdown", () => {
    const hostile = `${reviewHeader("Reviewer", 1, ` ${INJECTION}`)}\n${INJECTION}`;
    const world = onePull({ comments: commentsOf(hostile, INJECTION) });
    for (const args of [DAY, { ...DAY, json: true }]) {
      const { result } = run(args, world);
      expect(result.exitCode).toBe(0);
      for (const leaked of [
        SENTINEL,
        "evil.example",
        "onerror",
        "injected",
        "<img",
        "[click]",
      ]) {
        expect(result.stdout, leaked).not.toContain(leaked);
      }
    }
    const { result } = run(DAY, world);
    expect(result.stdout).toContain("- #7: Reviewer 1, Sentinel n/a");
  });

  it("reduces a comment to its role and round at parse time", () => {
    const world = onePull({
      comments: commentsOf(reviewHeader("Sentinel", 4, ` ${INJECTION}`)),
    });
    const headers = fetchReviewHeaders(fakeGh(world).gh, REPO, 7);
    expect(headers).toEqual([{ role: "sentinel", round: 4 }]);
    expect(JSON.stringify(headers)).not.toContain(SENTINEL);
  });

  it("lists a PR without any comment as n/a, not as zero rounds", () => {
    const { result } = run(DAY, onePull());
    expect(result.stdout).toContain("PRs with headers: 0");
    expect(result.stdout).toContain("- #7: Reviewer n/a, Sentinel n/a");
    expect(result.stdout).not.toMatch(/Reviewer 0/);
  });
});

describe("M7: the GitHub half", () => {
  const m7 = (commits: unknown[]) => json(DAY, onePull({ commits })).metrics.m7;

  it("counts PRs with a cursor trailer, alone or next to a claude one", () => {
    const world = onePull(
      { commits: [commitItem(`x\n\n${CURSOR_TRAILER}`)] },
      7,
    );
    onePull(
      {
        commits: [agentCommit(), commitItem(`x\n\n${CURSOR_TRAILER}`, sha(3))],
      },
      8,
      world,
    );
    onePull({}, 9, world);
    expect(json(DAY, world).metrics.m7).toEqual({
      basis: "github+ledger",
      available: true,
      github: { count: 2, prs: [7, 8] },
      ledger: { available: false },
    });
  });

  it("is zero when every agent PR is claude", () => {
    expect(m7([agentCommit()]).github).toEqual({ count: 0, prs: [] });
  });

  it("marks the Ledger half as not computed, with the Ledger mark on the heading", () => {
    const { result } = run(
      DAY,
      onePull({ commits: [commitItem(`x\n\n${CURSOR_TRAILER}`)] }),
    );
    expect(result.stdout).toContain(
      "## M7. Runs with tool other than claude (basis: github+ledger, agent-writable, unverified)",
    );
    expect(result.stdout).toContain(
      "GitHub half, PRs with a cursor trailer: 1\n- #7",
    );
    expect(result.stdout).toContain("Ledger half: not computed");
  });
});

describe("--backfill", () => {
  const args = { backfill: true, since: undefined, until: "2026-11-20" };

  function backfillWorld(): World {
    const world = emptyWorld();
    for (const [number, merged] of [
      [10, "2026-11-02T23:59:59Z"],
      [11, "2026-11-03T00:00:00Z"],
      [12, "2026-11-15T10:00:00Z"],
    ] as const) {
      addPull(
        world,
        {
          number,
          ref: `feat/${number}-b`,
          created: "2026-11-01T09:00:00Z",
          merged,
          head: sha(0xb0 + number),
        },
        { comments: commentsOf(reviewHeader("Reviewer", 1)) },
      );
    }
    return world;
  }

  it("computes the GitHub metrics from 2026-11-03 on, and not before", () => {
    const report = json(args, backfillWorld());
    expect(report.window).toEqual({
      since: "2026-11-03",
      until: "2026-11-20",
      backfill: true,
    });
    expect(report.metrics.m1.prs.map((pr) => pr.number)).toEqual([11, 12]);
    expect(report.metrics.m5.prs.map((pr) => pr.number)).toEqual([11, 12]);
    expect(report.metrics.m5.summary.with_headers).toBe(2);
  });

  it("asks call 6 from 2026-11-03", () => {
    const { fake } = run(args, backfillWorld());
    expect(fake.calls.at(-1)?.join(" ")).toContain(
      "since=2026-11-03T00:00:00Z&until=2026-11-20T23:59:59Z",
    );
  });

  it("names every Ledger-based result as unavailable for the whole window without Ledger records", () => {
    const { result } = run({ ...args, json: false }, backfillWorld());
    expect(result.stdout).toContain(
      "Unavailable for the whole window (no Ledger records): B4, B5, B6, engine denies, M4, M6, M7 (Ledger half), M8, in_session marks.",
    );
    expect(result.stdout).toContain("- Ledger coverage start: none");
  });

  it("marks the GitHub results of earlier PRs as having null rounds when they carry no header", () => {
    const world = backfillWorld();
    world.comments[12] = commentsOf(
      "Synthetic: before the header shape existed",
    );
    const m5 = json(args, world).metrics.m5;
    expect(m5.prs).toEqual([
      { number: 11, reviewer: 1, sentinel: null },
      { number: 12, reviewer: null, sentinel: null },
    ]);
  });

  it("does not compute a Ledger metric even when Ledger records exist", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-18T09:00:00.000Z" }),
    ]);
    const report = json(args, backfillWorld(), { ledgerDir: dir });
    expect(Object.keys(report.metrics)).toEqual([
      "m1",
      "m2",
      "b1",
      "b2",
      "b3",
      "m5",
      "m7",
    ]);
    const { result } = run({ ...args, json: false }, backfillWorld(), {
      ledgerDir: dir,
    });
    for (const later of ["B4", "B5", "B6", "M4", "M6", "M8"]) {
      expect(result.stdout).not.toContain(`## ${later}`);
    }
  });
});

function projectDirectory(
  records: ReturnType<typeof sampleRecord>[],
  project = "lunarhunt",
): string {
  const dir = ledgerDirectory(tempHome(), project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "events.jsonl"),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
  return dir;
}

describe("the Unavailable before line and the coverage start", () => {
  const world = () => onePull();
  const unavailable = (
    args: ReportArgs,
    ledgerDir: string | null | undefined,
  ) =>
    json(args, world(), ledgerDir === undefined ? {} : { ledgerDir })
      .unavailable;

  it("names the date of the earliest project record, whatever the file order", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-19T09:00:00.000Z" }),
      sampleRecord({ ts: "2026-11-12T08:30:00.000Z" }),
      sampleRecord({ ts: "2026-11-15T07:00:00.000Z" }),
    ]);
    const report = json(DAY, world(), { ledgerDir: dir });
    expect(report.sources.ledger_coverage_start).toBe(
      "2026-11-12T08:30:00.000Z",
    );
    expect(report.unavailable?.before).toBe("2026-11-12T08:30:00.000Z");
    const { result } = run(DAY, world(), { ledgerDir: dir });
    expect(result.stdout).toContain(
      "- Ledger coverage start: 2026-11-12T08:30:00.000Z",
    );
    expect(result.stdout).toContain(
      "Unavailable before 2026-11-12 (first Ledger record): B4, B5, B6, engine denies, M4, M6, M7 (Ledger half), M8, in_session marks.",
    );
  });

  it("reads rotated files too", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-19T09:00:00.000Z" }),
    ]);
    writeFileSync(
      join(dir, "events-20261101T000000Z-1.jsonl"),
      `${JSON.stringify(sampleRecord({ ts: "2026-11-05T01:02:03.004Z" }))}\n`,
    );
    expect(
      unavailable({ since: "2026-11-01", until: "2026-11-10" }, dir)?.before,
    ).toBe("2026-11-05T01:02:03.004Z");
  });

  it("does not count _unknown records", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-01T00:00:00.000Z", project: "_unknown" }),
      sampleRecord({ ts: "2026-11-14T00:00:00.000Z" }),
    ]);
    expect(unavailable(DAY, dir)?.before).toBe("2026-11-14T00:00:00.000Z");
    const onlyUnknown = projectDirectory([
      sampleRecord({ ts: "2026-11-01T00:00:00.000Z", project: "_unknown" }),
    ]);
    expect(unavailable(DAY, onlyUnknown)?.before).toBeNull();
  });

  it("does not let a record that names another project move the coverage start", () => {
    const dir = projectDirectory([
      sampleRecord({
        ts: "2026-11-01T00:00:00.000Z",
        project: "other-project",
      }),
      sampleRecord({ ts: "2026-11-14T00:00:00.000Z" }),
    ]);
    expect(unavailable(DAY, dir)?.before).toBe("2026-11-14T00:00:00.000Z");
    const onlyOther = projectDirectory([
      sampleRecord({
        ts: "2026-11-01T00:00:00.000Z",
        project: "other-project",
      }),
    ]);
    expect(unavailable(DAY, onlyOther)?.before).toBeNull();
  });

  it("reads a missing directory, no directory and an empty file as no coverage", () => {
    const home = tempHome();
    for (const dir of [
      ledgerDirectory(home),
      null,
      undefined,
      projectDirectory([]),
    ]) {
      const report = json(
        DAY,
        world(),
        dir === undefined ? {} : { ledgerDir: dir },
      );
      expect(report.sources.ledger_coverage_start).toBeNull();
      expect(report.unavailable).toEqual({
        before: null,
        metrics: expect.any(Array),
      });
    }
  });

  it("ignores malformed lines and takes the earliest of the valid ones", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-14T00:00:00.000Z" }),
    ]);
    writeFileSync(
      join(dir, "events-20261101T000000Z-1.jsonl"),
      `not json\n${JSON.stringify({ ...sampleRecord(), ts: "2026-11-02T00:00:00.000Z", extra: 1 })}\n`,
    );
    expect(
      unavailable({ since: "2026-11-01", until: "2026-11-10" }, dir)?.before,
    ).toBe("2026-11-14T00:00:00.000Z");
  });

  it("prints no line when Ledger coverage starts at or before the window and there is no backfill", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-10T00:00:00.000Z" }),
    ]);
    expect(unavailable(DAY, dir)).toBeNull();
    const { result } = run(DAY, world(), { ledgerDir: dir });
    expect(result.stdout).not.toContain("Unavailable");
    // One millisecond after the window start leaves part of the window uncovered.
    const later = projectDirectory([
      sampleRecord({ ts: "2026-11-10T00:00:00.001Z" }),
    ]);
    expect(unavailable(DAY, later)?.before).toBe("2026-11-10T00:00:00.001Z");
  });

  it("prints the line for a backfill even when coverage began earlier", () => {
    const dir = projectDirectory([
      sampleRecord({ ts: "2026-11-01T00:00:00.000Z" }),
    ]);
    expect(
      unavailable({ backfill: true, until: "2026-11-20" }, dir)?.before,
    ).toBe("2026-11-01T00:00:00.000Z");
  });

  it("decides on the window start and the coverage start only", () => {
    expect(unavailableBlock(null, 0, false)?.before).toBeNull();
    expect(
      unavailableBlock(
        "2026-11-10T00:00:00.000Z",
        Date.parse("2026-11-10T00:00:00.000Z"),
        false,
      ),
    ).toBeNull();
    expect(
      unavailableBlock(
        "2026-11-10T00:00:00.000Z",
        Date.parse("2026-11-10T00:00:00.000Z"),
        true,
      ),
    ).not.toBeNull();
  });
});

describe("untrusted text (C-20) in calls 5 and 6", () => {
  function hostileWorld(): World {
    const world = emptyWorld();
    world.pulls.push(
      pullItem({
        number: 21,
        ref: "feat/21-x",
        created: CREATED,
        merged: MERGED,
        head: sha(0xc1),
        title: INJECTION,
      }),
    );
    world.commits[21] = [
      commitItem(`${INJECTION}\n\n${AGENT_TRAILER}`),
      commitItem(INJECTION, sha(0xc2)),
    ];
    world.runs["feat/21-x"] = [];
    world.comments[21] = commentsOf(
      INJECTION,
      reviewHeader("Reviewer", 1, ` ${INJECTION}`),
      `${reviewHeader("Sentinel", 2)}\n${INJECTION}`,
    );
    world.main = [{ ...mainCommit(sha(0xc3)), commit: { message: INJECTION } }];
    return world;
  }

  it("prints no title, commit message, comment or head ref in Markdown or JSON", () => {
    for (const json of [false, true]) {
      const { result } = run({ ...DAY, json }, hostileWorld());
      expect(result.exitCode).toBe(0);
      for (const leaked of [
        SENTINEL,
        "evil.example",
        "onerror",
        "injected",
        "<img",
        "[click]",
        "Synthetic",
        "feat/21-x",
        "synthetic-model",
      ]) {
        expect(result.stdout, leaked).not.toContain(leaked);
      }
    }
  });

  it("keeps only SHAs and numbers of call 6", () => {
    const shas = fetchMainCommits(
      fakeGh(hostileWorld()).gh,
      REPO,
      "2026-11-10",
      "2026-11-10",
    );
    expect(shas).toEqual([sha(0xc3)]);
  });
});

describe("failures of calls 5 and 6", () => {
  const failing = (
    needle: string,
    reply: { status: number | null; stdout: string },
  ) =>
    run(DAY, onePull(), {
      override: (argv) => (argv.join(" ").includes(needle) ? reply : undefined),
    });

  const expectStop = (
    { result }: { result: ReportResult },
    message: string,
  ) => {
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`wardens ledger report: ${message}\n`);
  };

  it("names call 5 and the exit code, with no partial report", () => {
    expectStop(
      failing("/comments?", { status: 1, stdout: "SENTINEL_STDOUT" }),
      "call 5 (comments): gh exit code 1",
    );
    expectStop(
      failing("/comments?", { status: null, stdout: "" }),
      "call 5 (comments): gh did not finish",
    );
  });

  it("names call 6 and the exit code, with no partial report", () => {
    expectStop(
      failing("sha=main", { status: 4, stdout: "" }),
      "call 6 (main-commits): gh exit code 4",
    );
    expectStop(
      failing("sha=main", { status: null, stdout: "" }),
      "call 6 (main-commits): gh did not finish",
    );
  });

  it("stops on a response that does not parse, without printing it", () => {
    const bad: [string, string, string[]][] = [
      [
        "/comments?",
        "call 5 (comments)",
        ["not json SENTINEL_STDOUT", "{}", `[{"body":"x"}]`, "[[1]]", ""],
      ],
      [
        "sha=main",
        "call 6 (main-commits)",
        [
          "not json SENTINEL_STDOUT",
          "{}",
          `[[{"sha":"nothex"}]]`,
          `[[{"nosha":1}]]`,
          `[{"sha":"${sha(1)}"}]`,
          "",
        ],
      ],
    ];
    for (const [needle, call, bodies] of bad) {
      for (const stdout of bodies) {
        expectStop(
          failing(needle, { status: 0, stdout }),
          `${call}: response did not parse, gh exit code 0`,
        );
      }
    }
  });

  it("does not stop on a comment without a body: it is simply not a header", () => {
    const { result } = failing("/comments?", {
      status: 0,
      stdout: `[[{"id":1}]]`,
    });
    expect(result.exitCode).toBe(0);
  });

  it("stops when a comment body is not a string", () => {
    expectStop(
      failing("/comments?", { status: 0, stdout: `[[{"body": 7}]]` }),
      "call 5 (comments): response did not parse, gh exit code 0",
    );
  });
});

describe("output and JSON shape of the new metrics", () => {
  const world = () => {
    const w = onePull({
      commits: [agentCommit(), commitItem("synthetic: fix", sha(0x71))],
      comments: commentsOf(
        reviewHeader("Reviewer", 1),
        reviewHeader("Reviewer", 2),
        reviewHeader("Reviewer", 3),
        reviewHeader("Sentinel", 1),
      ),
    });
    w.main = [mainCommit(sha(0x72))];
    return w;
  };

  it("fixes the JSON keys of B2, B3, M5, M7, the sources and the unavailable block", () => {
    const { result } = run({ ...DAY, json: true }, world());
    const parsed = JSON.parse(result.stdout) as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const metrics = parsed.metrics ?? {};
    expect(Object.keys(metrics.b2 ?? {})).toEqual([
      "basis",
      "available",
      "count",
      "items",
    ]);
    expect(Object.keys(metrics.b3 ?? {})).toEqual([
      "basis",
      "available",
      "count",
      "items",
    ]);
    expect(Object.keys(metrics.m5 ?? {})).toEqual([
      "basis",
      "available",
      "prs",
      "summary",
    ]);
    expect(Object.keys((metrics.m5?.summary as object) ?? {})).toEqual([
      "with_headers",
      "reviewer",
      "sentinel",
      "limit",
      "above_limit",
    ]);
    expect(
      Object.keys(reportSchema.parse(parsed).metrics.m5.prs[0] ?? {}),
    ).toEqual(["number", "reviewer", "sentinel"]);
    expect(Object.keys(metrics.m7 ?? {})).toEqual([
      "basis",
      "available",
      "github",
      "ledger",
    ]);
    expect(Object.keys(parsed.unavailable ?? {})).toEqual([
      "before",
      "metrics",
    ]);
    expect(Object.keys(parsed.sources ?? {})).toEqual([
      "repo",
      "repo_from",
      "ledger_coverage_start",
    ]);
    const report = reportSchema.parse(parsed);
    expect(report.metrics.b2.items).toEqual([{ number: 7, sha: sha(0x71) }]);
    expect(report.metrics.b3.items).toEqual([{ sha: sha(0x72) }]);
    expect(report.metrics.m5.summary.above_limit).toEqual([
      { number: 7, role: "reviewer", rounds: 3 },
    ]);
  });

  it("rejects an extra key at every new level of the schema", () => {
    const { result } = run({ ...DAY, json: true }, world());
    const mutations: [(string | number)[], unknown][] = [
      [["metrics", "b2", "extra"], 1],
      [["metrics", "b2", "items", 0, "title"], "x"],
      [["metrics", "b3", "items", 0, "message"], "x"],
      [["metrics", "m5", "prs", 0, "body"], "x"],
      [["metrics", "m5", "summary", "reviewer", "extra"], 1],
      [["metrics", "m5", "summary", "above_limit", 0, "text"], "x"],
      [["metrics", "m7", "github", "extra"], 1],
      [["metrics", "m7", "ledger", "available"], true],
      [["unavailable", "extra"], 1],
      [["unavailable", "metrics"], ["b7"]],
      [["metrics", "b2", "basis"], "github"],
      [["metrics", "b3", "items", 0, "sha"], "abc"],
    ];
    for (const [path, value] of mutations) {
      const copy = JSON.parse(result.stdout) as unknown;
      expect(reportSchema.safeParse(copy).success).toBe(true);
      let node = copy as Record<string | number, unknown>;
      for (const key of path.slice(0, -1)) {
        node = node[key] as Record<string | number, unknown>;
      }
      node[path.at(-1) as string | number] = value;
      expect(reportSchema.safeParse(copy).success, path.join(".")).toBe(false);
    }
  });

  it("prints every new section with its basis, in the spec's order, before the criteria", () => {
    const { result } = run(DAY, world());
    const headings = result.stdout
      .split("\n")
      .filter((l) => l.startsWith("## "));
    expect(headings).toEqual([
      "## M1. Merged agent PRs (basis: github)",
      "## M2. CI first-pass green rate (basis: github)",
      "## B1. Merged with a required check not green (basis: github)",
      "## B2. PR commits without a trailer (basis: github+ledger, agent-writable, unverified)",
      "## B3. Commits on main without a merged PR (basis: github)",
      "## M5. Review rounds per PR (basis: github)",
      "## M7. Runs with tool other than claude (basis: github+ledger, agent-writable, unverified)",
      "## Phase-1 criteria",
    ]);
    expect(result.stdout).toContain("- Reviewer: 1 PRs, mean 3.0, max 3");
    expect(result.stdout).toContain("- Sentinel: 1 PRs, mean 1.0, max 1");
    expect(result.stdout).toContain(
      "Above 2 rounds for one role: 1\n- #7: Reviewer 3 rounds",
    );
  });

  it("exits 0 with candidates in every class", () => {
    const { result } = run(DAY, world());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
  });
});

describe("the Ledger location, shared with the writer", () => {
  it("names the same directory as the writer's location", () => {
    const home = tempHome();
    expect(ledgerProjectDirectory(home, "lunarhunt")).toBe(
      ledgerDirectory(home),
    );
    expect(ledgerProjectDirectory(home, "other-project")).toBe(
      ledgerDirectory(home, "other-project"),
    );
  });

  it("gives null, never an error, when the home, primary, Charter or project is unusable", () => {
    const home = tempHome();
    const primary = realpathSync(tempRepo());
    try {
      expect(projectLedgerDir(home, primary)).toEqual({
        dir: ledgerDirectory(home),
        project: "lunarhunt",
      });
      expect(projectLedgerDir(null, primary)).toBeNull();
      expect(projectLedgerDir(home, null)).toBeNull();
      expect(projectLedgerDir(home, join(primary, "missing"))).toBeNull();
      const charter = readFileSync(
        join(primary, "panopticon.charter.yaml"),
        "utf8",
      );
      for (const project of ["Bad_Name", "../escape", "a/b", "_unknown"]) {
        writeFileSync(
          join(primary, "panopticon.charter.yaml"),
          charter.replace(/^project: .*$/m, `project: ${project}`),
        );
        expect(projectLedgerDir(home, primary), project).toBeNull();
      }
      writeFileSync(join(primary, "panopticon.charter.yaml"), "invalid: [\n");
      expect(projectLedgerDir(home, primary)).toBeNull();
    } finally {
      rmSync(primary, { recursive: true, force: true });
    }
  });
});

describe("wardens ledger report reads the project Ledger directory (CLI)", () => {
  // The built bundle is the only way to a trusted primary: it sits in `<primary>/wardens/dist`.
  const outDir = mkdtempSync(join(repoRoot, "wardens", ".bundle-test-"));
  const bundle = join(outDir, "wardens.mjs");
  const cleanup: string[] = [outDir];

  beforeAll(() => {
    execFileSync("pnpm", ["exec", "tsup", "--out-dir", outDir], {
      cwd: join(repoRoot, "wardens"),
      stdio: "pipe",
    });
  }, 60_000);

  afterAll(() => {
    for (const path of cleanup) {
      rmSync(path, { recursive: true, force: true });
    }
  });

  /** A temporary HOME, an anchored primary with the bundle, and a `gh` that finds nothing. */
  function setup(): { home: string; primary: string; env: NodeJS.ProcessEnv } {
    const home = tempHome();
    const primary = realpathSync(tempRepo());
    const bin = mkdtempSync(join(tmpdir(), "ledger-gh-bin-"));
    cleanup.push(home, primary, bin);
    mkdirSync(join(primary, "wardens", "dist"), { recursive: true });
    cpSync(bundle, join(primary, "wardens", "dist", "wardens.mjs"));
    cpSync(
      join(repoRoot, "wardens", "schema"),
      join(primary, "wardens", "schema"),
      { recursive: true },
    );
    writeAnchor(home, primary);
    const gh = join(bin, "gh");
    writeFileSync(
      gh,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.50.0"; else echo "[[]]"; fi\n',
    );
    chmodSync(gh, 0o755);
    return { home, primary, env: { PATH: bin, HOME: home } };
  }

  function report(fixture: ReturnType<typeof setup>, extra: string[] = []) {
    return spawnSync(
      process.execPath,
      [
        join(fixture.primary, "wardens", "dist", "wardens.mjs"),
        "ledger",
        "report",
        "--since",
        "2026-11-01",
        "--until",
        "2026-11-10",
        "--repo",
        REPO,
        ...extra,
      ],
      { cwd: fixture.primary, encoding: "utf8", env: fixture.env },
    );
  }

  function coverage(fixture: ReturnType<typeof setup>): string | null {
    const res = report(fixture, ["--json"]);
    expect(res.status, res.stderr).toBe(0);
    return reportSchema.parse(JSON.parse(res.stdout)).sources
      .ledger_coverage_start;
  }

  function write(dir: string, records: ReturnType<typeof sampleRecord>[]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "events.jsonl"),
      records.map((record) => `${JSON.stringify(record)}\n`).join(""),
    );
  }

  it("takes the coverage start from the record of the project directory", () => {
    const fixture = setup();
    write(ledgerDirectory(fixture.home), [
      sampleRecord({ ts: "2026-11-08T10:00:00.000Z" }),
      sampleRecord({ ts: "2026-11-09T10:00:00.000Z" }),
    ]);
    expect(coverage(fixture)).toBe("2026-11-08T10:00:00.000Z");
    const text = report(fixture);
    expect(text.stdout).toContain(
      "- Ledger coverage start: 2026-11-08T10:00:00.000Z",
    );
    expect(text.stdout).toContain("Unavailable before 2026-11-08 (first");
  });

  it("reports coverage none, and the whole-window line, without a directory", () => {
    const fixture = setup();
    expect(coverage(fixture)).toBeNull();
    const text = report(fixture);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("- Ledger coverage start: none");
    expect(text.stdout).toContain(
      "Unavailable for the whole window (no Ledger records):",
    );
  });

  it("does not read _unknown for the coverage start", () => {
    const fixture = setup();
    write(ledgerDirectory(fixture.home, "_unknown"), [
      sampleRecord({ ts: "2026-11-01T00:00:00.000Z", project: "_unknown" }),
    ]);
    expect(coverage(fixture)).toBeNull();
    write(ledgerDirectory(fixture.home), [
      sampleRecord({ ts: "2026-11-09T10:00:00.000Z" }),
    ]);
    expect(coverage(fixture)).toBe("2026-11-09T10:00:00.000Z");
  });

  it("still prints the report when the Charter of the primary cannot be read", () => {
    const fixture = setup();
    write(ledgerDirectory(fixture.home), [sampleRecord()]);
    writeFileSync(
      join(fixture.primary, "panopticon.charter.yaml"),
      "invalid: [\n",
    );
    expect(coverage(fixture)).toBeNull();
    expect(report(fixture).stdout).toContain(
      "Unavailable for the whole window",
    );
  });
});
