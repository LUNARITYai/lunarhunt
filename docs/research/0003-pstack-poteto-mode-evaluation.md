# Research 0003: Lauren Tan's pstack and poteto mode

| Field | Value |
| --- | --- |
| Project | PANOPTICON / LunarHunt |
| Document type | Research: input for a possible ADR (not a decision) |
| Date | 2026-12-03 |
| Author | Researcher (AI subagent) for Krzysztof Oszczapiński |
| Status | Draft; independent Reviewer round 1 approved, non-blocking findings applied. No decision is recorded here. |

> **How to read this document.** Each claim about pstack cites its source in brackets, e.g. [S2]. The source list is at the end. pstack behaviour is taken from the files of the Claude Code build of pstack, read at one pinned commit of `cursor/plugins` (`2c2c4f1991c216e7e861971c072ce52c1fb5a8e0`, committed 2026-12-02, plugin version 0.15.50 [S8]). The copy installed for this user could not be read (see section 1), so the installed version may differ. Anything not confirmed in a source is marked **(unverified)**. Claims about our process cite the file that owns them. Model names (Opus 5.5, Fable 5.2, Gemini 4 Neon) are quoted from pstack, not checked.

---

## Summary

pstack is a Cursor plugin by Lauren Tan (GitHub `poteto`) with a generated Claude Code build [S1, S7]. Its entry point is **poteto mode**, a router skill that matches a task to one of 22 playbooks, applies 24 short engineering principles, delegates code to subagents, and (in its autonomy playbooks) opens, verifies and merges PRs without asking [S1, S2, S11, S12]. The author's stance is explicit: "if you want to go fast, go deep first", fewer lines of higher quality code, and "i don't believe in planning. the best spec is code" [S1].

**The package as a whole does not fit PANOPTICON.** Its autonomy, delegation and merge rules assume a repo with no Charter: agents choose models (C-26), never ask a human (C-31), merge their own PRs (C-25, ADR-0008), force-push (command-guard denies it), add no review round above "the bar in your kickoff" [S3] (ADR-0016 D6), and fan out as wide as the work allows (ADR-0016 D4 and the 2-subagent cap). Several of its pieces would also fail under Ring 0: they read their own files from the plugin directory, which is outside the worktree and not on the Charter's `paths.external` allowlist. The engine's path-escape rule blocked such a read in this run; a `poteto-agent` call itself was not tested.

**Much of its thinking does fit**, because it overlaps what we already enforce: failing repro before the fix (C-15), "encode lessons in structure" (C-01), "separate before serializing shared state" (ADR-0016 D3 `serialize_on`), a fresh subagent per task and a different agent verifying than wrote (ADR-0016 D6), "blocking means a failing run" (D9).

**Ranked recommendation** (highest value and lowest conflict first; none is a decision):

1. **Reject the package as packaged.** Do not make `pstack:poteto-mode`, `pstack:poteto-agent` or `pstack:setup-pstack` part of the process. Nothing in the repository references pstack today (section 1).
2. **Reject `setup-pstack` and the `poteto-agent` wrapper outright.** The first writes an always-loaded user rule that sets models per role, against C-26 and ADR-0009. The second pins an Opus xhigh model and re-reads a skill file from a path that Ring 0's path-escape rule would block for subagents.
3. **Adapt a few principles as reference ideas** into the places humans already control (per-package `AGENTS.md`, brief templates): laziness protocol, prove it works, fix root causes, sequence verifiable units, build the lever. Most restate rules we have.
4. **Adapt the Bug fix and Feature playbook ideas** into OVERSEER's brief template: the failing repro lands as its own commit before the fix; the four-item "throughput checkpoint" before fan-out; a fresh subagent for each retry.
5. **Adapt `interrogate`'s one rule** ("a finding survives only when a run proves it") as a Reviewer brief line that sits next to ADR-0016 D9's definition of blocking. Keep Sentinel's design-level checklist outside it.
6. **Adapt `pause-safely` / `session-pickup`** only as comparison input for `docs/operations/context-handoff.md`.
7. **Defer `autopilot-stack`** as a design reference for autonomy phase 2 or 3. **Reject `autopilot-full`, `shipping`, `autonomous-run`**: they merge.
8. **Reject `show-me-your-work`, `recall`, `opening-a-pr` and the rest of the writing skills** where they duplicate The Ledger, our PR template or `github-writing`.
9. **Open item for Krzysztof:** a comment policy. `comment-sicko` / `no-comments` are the only pstack pieces with no counterpart here; whether we want such a rule is a product-of-the-repo question (open question 4).

**Action needed regardless of verdict:** find out whether pstack is enabled at user level and whether `~/.claude/rules/pstack-models.md` exists (open question 1). Both are outside this repository and could not be read.

---

## 1. What is installed in this repo's sessions, and how that was checked

**Finding.** The plugin `pstack` is present in this session's tool lists. It contributes two agent types, `pstack:poteto-agent` and `pstack:comment-sicko`, and one skill, `pstack:setup-pstack`. The other pstack skills do not appear in the skill list.

**How it was checked, and what it does and does not show:**

- The session's available agent types list `pstack:comment-sicko` and `pstack:poteto-agent`. The skill list shows `pstack:setup-pstack` only. This is an observation of the session, not of the plugin files.
- The absence of the other skills is consistent with the source. Skills with `disable-model-invocation: true` do not have their description in Claude's context; the full skill loads only when invoked [S22], and `poteto-mode`, `swarm`, `interrogate`, `no-comments`, `tdd` and `show-me-your-work` carry that flag [S2, S15, S16, S17, S18, S19]. `setup-pstack` does not [S6]. So the list does not prove the other skills are missing; it matches them being installed but hidden **(unverified)**.
- The names match the official plugin: agents `poteto-agent` and `comment-sicko`, skill `setup-pstack`, plugin name `pstack`, prefix `pstack:` [S4, S5, S6, S7, S8]. Community ports exist under the same plugin name (e.g. `michael-denyer/pstack-claude`, `PickleBoxer/pstack`) and one search summary says the Claude Code ports add routing hooks [S25]. Which build is installed, and its version, is **(unverified)**.
- Reading `~/.claude/plugins/installed_plugins.json` with the Read tool was refused by the Wardens engine (`Blocked by Warden engine: path escapes the worktree`). Per the task rules this was not worked around. The Charter's `paths.external` allowlist covers only the project memory directory and the session scratchpad (`panopticon.charter.yaml`, `paths.external`), so `~/.claude/plugins/**` and `~/.claude/rules/**` are not readable by agents in task worktrees.
- A text search of the worktree for `pstack`, `poteto` and `enabledPlugins` in `.claude/settings.json`, `AGENTS.md`, `panopticon.charter.yaml` and `docs/` found nothing. The project settings therefore do not enable or mention the plugin. The plugin is enabled at user level or in a settings file the worktree does not contain (for example the primary checkout's local settings), **(unverified which)**.
- The plugin ships no hooks and no settings changes in the Claude Code tree at the pinned commit. The file list has no `hooks/` directory and no `rules/` directory; `.claude-plugin/plugin.json` has no `hooks` field [S8] (checked in the git tree of the commit). So installing it by itself changes no repository file and runs nothing at session start in the official build.
- Whether `~/.claude/rules/pstack-models.md` exists on this machine, i.e. whether `/pstack:setup-pstack` was ever run: **not checked** (unreadable path).

**Interaction with 0002.** The same situation as note 0002 applies: plugin-level skills are not managed by the per-skill override setting. The skills docs say `skillOverrides` does not affect plugin skills, which are managed through `/plugin` [S22]. Whether a disable made in the primary checkout holds in a session started in a task worktree is still unchecked (0002, Summary update).

---

## 2. What pstack contains

pstack source lives in `cursor/plugins` under `pstack/`; Claude Code installs a generated copy from `harness/pstack/claude-code/`, which is what was read [S1]. It has about 60 skill directories (counted from the git tree: 24 principles plus the others), 2 agents, 22 playbooks, three bundled script directories (`poteto-mode/scripts`, `show-me-your-work/scripts`, `statechart/scripts`), and one adapter document that maps Cursor names to Claude Code names [S7]. No file in the Claude Code tree is a hook, a `settings.json`, or a `CLAUDE.md`.

### 2.1 `poteto-mode` (skill, user-invoked) [S2]

- **How it runs.** The chat that receives `/pstack:poteto-mode` runs the playbook itself. It reads the Claude Code adapter once per session, restates the user's goal and "the smallest change that meets it", picks a playbook, copies its steps into the todo list, then routes to other skills as steps fire.
- **Non-negotiables [S2].** Name each principle that shaped a decision; every subagent kickoff starts with `Read <path>/worker.md before anything else`; prototype instead of asking when a fork can be settled by running something; name the data shape before code; unslop all prose; run `/deslop` before commit and `no-comments` before review.
- **Principles.** 24 one-principle skills, indexed inline in four groups: Core (10), Architecture (6), Verification (5), Delegation (2), Meta (1) [S1, S2]. The inline index says when each applies; the leaf `principle-*` skill holds the full rule. Leaf skills were not read (section 7).
- **Autonomy [S2].** "Just do it": use any MCP tool; reversible work and external actions (team chat, ticket updates, kicking off evals) proceed without asking. "Always pause" only for irreversible writes: force-push to shared branches, deploys, data deletion, customer messages. Session overrides ("going to bed", "run until done") mean keep going. "No is an acceptable answer": the agent should push back.
- **Subagents [S2, S7].** Every `Task` call (Claude Code: `Agent`) is background, uses file pointers rather than inlined context, and sets an explicit model per role. Defaults: code, prose and judgment on Opus 5.5 at xhigh; trivial edits on Opus 5.5 high; review panels on Fable 5.2 high, Opus 5.5 high and Gemini 4 Neon xhigh (Gemini maps to the session model in Claude Code [S7]). Fable 5.2 only when named or after two failed Opus runs. The parent "owns every subagent's work", reviews the diff and writes its own summary. Fresh subagents by default; resume only for state that is costly to move.
- **Per-role model override.** `/setup-pstack` writes `~/.cursor/rules/pstack-models.mdc` (Claude Code: `~/.claude/rules/pstack-models.md`); its per-role lines override the defaults [S2, S6, S7].
- **Reply style.** Short declarative sentences, no long dash, no colon as connector; "Never hand the human a check you could run" [S2].
- **What it writes or changes.** The skill itself writes nothing; the playbooks it selects create commits, branches, PRs and, for `show-me-your-work`, a TSV log (see below).

### 2.2 `worker.md` (the "operator's rules") [S3]

Not a skill and not an always-applied rule: a file that poteto-mode makes every started agent read first, "since the operator's rules live in skills that only load from a slash command". It says:

- the bar in the kickoff "is the whole bar. Add no check, gate, sign-off or review round above it";
- hold or block only for a failing run at this head or a bug a user would hit;
- never call a tool that shows a person a question; make any undoable choice and say what and why; stop only for a deploy, deleted data, a force-push to a shared branch, or a message to someone outside the run;
- open every PR ready for review, never draft; title `type(scope): subject`; body at most 40 lines under `## Why`, `## What changed`, `## Scope`, `## Tradeoffs`, `## Blast Radius`, `## Verification`.

### 2.3 Agents

- **`pstack:poteto-agent`** [S4]: wrapper for delegates spawned during a poteto-mode run (not for running the playbook). Frontmatter `is_background: true` and a Cursor model slug `claude-opus-5-5-xhigh-fast`; the Claude Code adapter says to pass `model` and `effort` on every call so the slug never reaches the API [S7]. Its body: read `poteto-mode/SKILL.md` in full before any work, using the absolute path from the parent; with no path, search `~/.cursor/plugins/` for it; stop and tell the parent if not found. The agent file declares no `tools` list, so it gets all tools.
- **`pstack:comment-sicko`** [S5]: a "deranged comment-hater". Fixed first output (`Yes... Ha ha ha... Yes!`). Takes the parent's files or the diff against `main`. Deletes narration, banners, commented-out code and workaround sermons; keeps only legal headers, comments about a foreign dependency or protocol we cannot reshape, `prettier-ignore`, public-API doc comments and issue/RFC links. Suppressions (`eslint-disable`, `@ts-ignore`) that hide real bugs are flagged `MUST KILL`. It is told to report only and "never write application code", but the agent file declares no tool restriction, so that is prose, not enforcement. The README calls it "read-only" [S1].

### 2.4 `setup-pstack` (skill, model-invocable) [S6, S7]

- **What it does.** Detects the `model` values the `Agent` tool schema lists, asks for a budget (`large` xhigh, `medium` high, `small` medium), maps each role to a model, confirms with the user, validates, then **overwrites the whole file** `~/.claude/rules/pstack-models.md`: no frontmatter, comment lines, a `# defaults: 3` line, a `# budget:` line, and one line per role (`feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb`, `judgment and prose`, `arena runners`, `arena cross-judge pool`, `swarm workers`, `interrogate reviewers`).
- **Where.** The adapter says: "Claude Code loads every `.md` file in `~/.claude/rules/` into each new session, so `setup-pstack` writes its rule there", and "Never put the role lines in `CLAUDE.md` or `AGENTS.md`" [S7]. The file is in the user's home, not in the repository, so it is outside `.claude/**` and the root `AGENTS.md`/`CLAUDE.md` (which are human-only under C-24).
- **Claude Code docs on that location** [S21]: rules without `paths` frontmatter load at launch; user-level rules in `~/.claude/rules/` apply to every project on the machine and load before project rules; "Neither set overrides the other: if a user rule and a project rule conflict, Claude may follow either one". So the rule is not a hard override, and neither is our Charter.
- **Optional offers.** At the end it offers `/create-verification-skill` and `/create-formal-verification-skill`, which generate project-local skills [S6]. These would write under `.claude/skills/` (human-only) **(unverified, files not read)**.
- It also reads `~/.cursor/...` in its Cursor form; the adapter rewrites paths [S7].

### 2.5 The 22 playbooks (`skills/poteto-mode/playbooks/`) [S1]

Read in full: Feature [S9], Bug fix [S10], Autopilot-full [S11], Shipping [S12], Autonomous run [S13], Opening a PR [S14]. The rest were read only as one-line descriptions in the README [S1].

| Playbook | What it does (source) |
|---|---|
| Investigation | read-only question [S1] |
| Bug fix | reproduce on the real surface, binary-search the cause, delegate the fix, stage the failing repro before the fix, then Opening a PR [S10] |
| Perf issue, Hillclimb, Runtime forensics, Trace forensics | measured performance and profiling work [S1] |
| Feature | the lead owns design and verification; four-item throughput checkpoint; code written by a delegate on the "feature" model; mandatory delegation; interrogate if the design is contested [S9] |
| Refactoring, Prototype, Visual parity | behaviour-preserving change; throwaway sketch; pixel parity [S1] |
| Authoring a skill, Eval | SKILL.md writing and blinded evals [S1] |
| Babysit | drive a PR to merge-ready: conflicts, review threads, CI [S1] |
| Shipping | independent per-PR verifiers; land the contiguous verified run bottom-up with `gh pr merge --squash`; retarget and `--force-with-lease` push the next PR [S12] |
| Autonomous run | state a checkable exit condition; loop with `/loop`; one `show-me-your-work` row per iteration; "never relax the predicate" [S13] |
| Autopilot-full | one owner per PR; swarm verifies at the code-ready head; owner merges only what the swarm verified; arms `/loop 1h` audit [S11] |
| Autopilot-stack | autopilot-full without the merge; the operator reviews and lands [S1] |
| Session pickup, Pause safely | resume a prior agent's work; commit a work-in-progress checkpoint and write a resume note [S1, S20] |
| Multi-phase plan | work across phases or stacked PRs [S1] |
| Worktree cleanup | prune merged or abandoned worktrees, safety-gated; uses a `worktree-audit.sh` script (not read) [S1] |
| Opening a PR | worktree off trunk, small ordered commits, `/deslop`, conventional title, body under 40 lines with the six headings, PR ready, not draft [S14] |

### 2.6 Other skills (summary from the README; leaf files not read unless cited) [S1]

- **Routing and thinking aids:** `poteto-help`, `in-your-own-words`, `sharpen`, `reframe`, `how`, `why` (answers from commits and PR discussions), `recall` (rebuilds context from chat history), `ketchup` / `ketchup-video` (catch-up), `blast-radius`, `architect`, `figure-it-out`, `teach`, `bro`.
- **Fan-out:** `arena` (N attempts, pick best parts), `swarm` (N workers, one report; spawns all in one message [S15]), `interrogate` (adversaries must prove each finding by a run; spawns a panel from the `interrogate reviewers` line [S17]).
- **Quality:** `tdd` (failing test first when a cheap local path exists [S18]), `no-comments` (spawns `comment-sicko`, accepts or rejects its findings, fixes, offers encodings [S16]), `unslop`, `technical-writing`, `benchmark-checklist`, `typescript-best-practices`.
- **Process memory:** `show-me-your-work` (append-only TSV decision log, local by default, at `decisions.tsv` or `.audit/<task>.tsv`; a cross-vendor reviewer subagent before handing back [S19]), `reflect`, `correct` (mine history for repeated mistakes, fix each at the highest level that works).
- **Verification generators:** `create-verification-skill`, `maintain-verification-skill`, `create-formal-verification-skill`, `maintain-formal-verification-skill`, `statechart`.
- **Other:** `automate-me` (drafts a personal `<name>-mode` skill from your transcripts), `make-bot-ui` (a page that wakes a Grok Bot over a webhook, with Tailscale), `setup-pstack`.
- **Not shipped:** `/deslop`, `control-ui`, `control-cli` come from a separate `cursor-team-kit` plugin; poteto-mode refers to them [S1, S2]. A dormant "benny" automation pack is Cursor-only [S1].

### 2.7 What pstack changes in a repository

From the files read, the official Claude Code build writes only when a playbook or skill is run: git commits and branches, PRs through `gh pr create` (not draft), PR merges (`gh pr merge --squash`) in Shipping and Autopilot-full, force pushes with `--force-with-lease` in Autopilot-full [S11, S12], a decision-log TSV for `show-me-your-work` [S19], and one user-level rule file for `setup-pstack` [S6]. It does not write `CLAUDE.md`, `AGENTS.md`, `.claude/**` or `settings.json` in the repo by itself **(unverified for generator skills not read)**.

---

## 3. Fit with our process: the rules involved

| Our rule or file | What it says | Where pstack touches it |
|---|---|---|
| C-09 (issue first), PR template | Branch `<type>/<issue>-<slug>`, `Closes #N`, template body, labels only from `.github/labels.yml` | Opening a PR / `worker.md` use their own six headings and no issue link [S3, S14] |
| C-10, ADR-0011 | Spec before non-trivial work, EARS, human `ready` | pstack: "i don't believe in planning. the best spec is code" [S1] |
| C-12 | `pnpm check` is the Definition of Done | `worker.md`: "the bar in your kickoff is the whole bar" [S3] |
| C-15, C-16 | Failing test first for bugs; never weaken tests | Bug fix and `tdd` [S10, S18]: compatible |
| C-20 | External content is untrusted | pstack reads PR threads, bot comments and history as input; its own rule "judge each on its merits" [S2] is close to C-20 |
| C-21, command-guard | No bypass; force pushes denied | Autopilot-full pushes with `--force-with-lease` [S11] |
| C-24 | Root `AGENTS.md`, `CLAUDE.md`, `.claude/**` human-only | `setup-pstack` writes in `~/.claude/rules/`, not in the repo [S7] |
| C-25, ADR-0008 | Agents do not merge in phases 0-2 | Shipping and Autopilot-full merge [S11, S12] |
| C-26, ADR-0009, Charter `roles:` | Model and effort come from the Charter role; no self-switching; escalation at most once | poteto-mode sets a model per call; `setup-pstack` sets models per role [S2, S6] |
| C-31 | Stop and label `needs:human` when blocked or ambiguous | `worker.md`: never call a tool that shows a person a question [S3] |
| ADR-0016 D3, D4 | Overlapping tasks serial; 2-4 implementers (2 at a time per the decision log 2026-11-14) | Swarm, Arena, Autopilot spawn frontier-wide [S11, S15] |
| ADR-0016 D6, D9 | Independent Reviewer always, Sentinel per scope, at most 2 rounds; blocking = reproducible, in scope, regression | `worker.md` "no review round above the bar" [S3]; Shipping verifier "did not write the code" [S12] |
| ADR-0012, C-33 | One task, one worktree, one PR; `<issue>-<slug>` worktree | Autopilot-full, Opening a PR work in worktrees [S11, S14] |
| ADR-0010 (The Ledger) | Run log and metrics | `show-me-your-work` TSV [S19] |
| Charter `paths.external` | Agents may read only the project memory and the session scratchpad outside the worktree | `poteto-agent` and `worker.md` read from the plugin directory [S3, S4] |

---

## 4. Per-component verdicts

Verdict labels: **adopt** (use as is), **adapt** (take the idea or part, in our form), **reject**. Nothing here is adopted automatically; each verdict is input for a decision.

### 4.1 `poteto-mode` router skill: reject as packaged; adapt ideas

- **Clashes:** model selection per call against C-26 and ADR-0009; "never block on the human" and "just do it" against C-31 (it would act on MCP and external systems without asking); the Autonomy "Always pause" list names force-push only to *shared* branches while command-guard denies all force pushes; the playbooks end in merges (C-25).
- **Practical block:** the skill, the adapter and `worker.md` are read from the plugin directory, which Ring 0 refused to this agent [S2, S3, S7]. A `poteto-agent` told to read them would stop, as its own body says [S4]. So the packaged flow would fail closed in subagent worktrees (not tested with a real `poteto-agent` call). Allowlisting the plugin path in the Charter is a Charter change (C-23) and would widen what agents can read; it is not recommended by this note.
- **Worth keeping:**
  - "Restate the goal and the smallest change" at the start of a task and in each brief: fits C-11 and the OVERSEER brief.
  - "Match the model to the job" and "no role above xhigh": the idea of choosing effort per task exists in C-26 as Charter role + one escalation. No change needed.
  - "Fresh subagent for retries, with prior report and branch": already how Reviewer rounds run (ADR-0016 D6, D9).
  - "You own every subagent's work; review the diff": matches OVERSEER's practice.

### 4.2 `worker.md` operator rules: reject

- "No check, gate, sign-off or review round above the bar" contradicts C-12 and ADR-0016 D6 ("never skipped, shortened or merged with the implementer's session to raise throughput").
- "Never call a tool that shows a person a question" contradicts C-31 and our decision queue practice.
- The six-heading PR body contradicts the PR template and `Closes #N` (C-09). Our `github-writing` skill owns the PR body shape.
- Compatible and worth noting: "hold or block only for a failing run at this head or a bug a user would hit; report a base problem in one line" is close to ADR-0016 D9's three-part definition of blocking.

### 4.3 The 24 principles: adapt a subset as reference; do not install the skills

Principles are one-paragraph rules; they write nothing. They overlap or fit as follows (from the inline index [S2], leaf files not read):

| Principle | Fit |
|---|---|
| Laziness Protocol, Subtract Before You Add | C-11 (stay in scope), 0002's `codebase-design` deletion test; adapt |
| Prove It Works | C-12; adapt wording into briefs ("verify against the real artifact") |
| Fix Root Causes, Attack the Premise | C-15, 0002's `diagnosing-bugs`; adapt |
| Test Behavior, Not Implementation | 0002's `tdd` already adopted-class; no new action |
| Separate Before Serializing Shared State | ADR-0016 D3 (`serialize_on`); already ours; no action |
| Sequence Work into Verifiable Units | small PRs, `max_pr_changed_lines: 600` in the Charter; adapt for task slicing |
| Guard the Context Window | `docs/operations/context-handoff.md`; already ours |
| Encode Lessons in Structure | C-01 (deterministic before probabilistic); already ours |
| Boundary Discipline, Type System Discipline, Model the Domain, Make Operations Idempotent | stack-level guidance; could inform `apps/*/AGENTS.md` (ask paths); Nightwatch retries make idempotence relevant **(unverified, not checked against `apps/worker`)** |
| Never Block on the Human | **reject**: C-31, decision queue |
| Minimize Reader Load | overlaps `github-writing` and 0002's `writing-for-agents`; no new action |
| Foundational Thinking | general guidance; no new action **(unverified relevance)** |
| Build the Lever | adapt: reviewers re-run the artifact (ADR-0016 D9 "reviewer harnesses stay in the repo as tests") |
| Experience First, Exhaust the Design Space, Redesign from First Principles, Outcome-Oriented Execution, Migrate Callers Then Delete Legacy APIs, Explain the Number | product or migration guidance; no current need **(unverified relevance)** |

**Change needed if adapted:** edits to `apps/*/AGENTS.md`, `wardens/AGENTS.md` or `docs/specs/AGENTS.md` (ask paths) or to the brief template. Not the root `AGENTS.md` (C-24).

### 4.4 `pstack:poteto-agent`: reject

- It is a duplicate of our `implementer` role (Charter `roles:`), with a different model and instructions: Cursor slug for Opus 5.5 xhigh [S4] against Charter implementer `sonnet`, effort `medium`, escalation once to `opus high` (`panopticon.charter.yaml`, C-26).
- Its first action is to read a skill file from the plugin directory, which Ring 0 blocks for subagents (section 4.1).
- Its tools are unrestricted (no `tools` list) [S4]; our roles set `read_only` where needed.
- A plugin subagent cannot carry `hooks`, `mcpServers` or `permissionMode` [S23], which is fine for us, but also means it cannot add its own guard.
- Plugin agents can be spawned by name by any session that sees them, including OVERSEER; its description invites that ("Substituting `generalPurpose` skips that read and drifts"). That is a nudge against our own implementer brief.

### 4.5 `pstack:comment-sicko` and `no-comments`: adapt (policy question first)

- **Does:** reports comment deletions and flags code to reshape [S5]; `no-comments` then edits code to accept the flags and may add lints [S16].
- **Overlap in our repo:** none. No file in the repo states a comment policy (a search of `docs/constitution.md` and the per-package `AGENTS.md` files found only C-08, English-only). Biome and Ruff may or may not flag comments; not checked.
- **Clashes:** it would delete explanatory comments that a Python or Wardens maintainer may want, and its keep list ("doc comments that define a public API contract") is narrower than normal for docstrings **(unverified against our code)**. "I want them all" is an instruction to a reviewer to delete; as a subagent with all tools it could edit [S5].
- **If wanted:** a one-line rule in the package `AGENTS.md` ("comments explain why, never what; no commented-out code"), the Reviewer checks it on the diff, and no extra agent. The aggressive agent is not needed for that.

### 4.6 `pstack:setup-pstack`: reject

- **Clash:** it writes a user-level, always-loaded rule that sets models per role, in `~/.claude/rules/pstack-models.md`. Our rule is C-26: an agent runs on its Charter role's model and effort and never switches on its own; ADR-0009 owns routing. Two sources of model policy, one in the Charter and one in a hidden user file, is the situation ADR-0003 and C-04 (single source of truth) exist to prevent.
- **It is not the Charter's enforcement path.** The rule is in context text, not a hook, and the docs say conflicting user and project rules may be followed either way [S21]. So it could not override the Charter reliably, but it could confuse a session about which model to use **(unverified in practice)**.
- **Role names do not map.** `feature, refactoring`, `bug-fix`, `swarm workers` are not Charter roles (`overseer`, `spec-writer`, `implementer`, `reviewer`, `sentinel`, `debugger`).
- **Not a Covenant file.** The file is outside the repository, so it is not a C-24 violation. It also applies to every project on the machine, not only this one.
- **Optional offers** (verification-skill generators) would add skills under `.claude/skills/`, a human-only path (C-24) **(unverified, files not read)**.

### 4.7 Playbook-by-playbook

| Playbook | Verdict | Fits or clashes |
|---|---|---|
| Bug fix | **adapt** | Fits C-15 and 0002's `diagnosing-bugs`/`tdd`: stage the failing repro before the fix in git history [S10]. Clashes: reproduction through `control-ui`/`control-cli` (`cursor-team-kit`, not shipped) and "ask the user only with a stated reason". |
| Feature | **adapt** | The four-item throughput checkpoint (blocking first steps, independent workstreams, shared mutable state, smallest safe decomposition) [S9] maps onto ADR-0016 D3 and could go in OVERSEER's pre-launch check. Clashes: "mandatory delegation, Laziness Protocol does not override it" and "no spec" stance (C-10, ADR-0011). |
| Opening a PR | **reject** | `github-writing` and the PR template own the body (C-09). |
| Babysit | **defer** | Not read in full. Driving a PR to merge-ready overlaps OVERSEER's fix-round handling (ADR-0016 D9). |
| Shipping | **reject** | Agents land PRs (C-25, ADR-0008). Its idea "only a verdict from an agent that did not write the code counts" already is D6. |
| Autonomous run | **reject now** | Checkable exit condition is good and matches EARS criteria; but "stop when the predicate is met; a plateau is not a stop", `/loop` for hours and no asking against C-31, C-26 budgets and `needs:human` budget stops. |
| Autopilot-full | **reject** | Merges, force-pushes, one owner per PR with unbounded parallelism, cloud agents (Cursor-only), `/loop 1h` [S11]. Same class as `implement-spec` in 0002. |
| Autopilot-stack | **defer** | Closest to our human-merge model, but still a Cursor cloud-agent design. Read it again when autonomy phase 2 or 3 is on the table (ADR-0008). |
| Session pickup, Pause safely | **adapt (compare)** | Compare with `docs/operations/context-handoff.md`; commit a WIP checkpoint and a resume note [S20]. |
| Worktree cleanup | **reject** | `wardens worktree prune` is ours (planned) and ADR-0012 owns lifecycle. |
| Multi-phase plan, Prototype | **no action** | Prototype overlaps 0002 section 2.11 (spike branches); multi-phase overlaps spec Tasks and stacked PRs. No new action. |
| Investigation | **reject (duplicate)** | Covered by `research` (0002) and the `debugger` role. |
| Perf, Hillclimb, Runtime/Trace forensics, Visual parity, Eval, Authoring a skill | **defer** | No current need (no perf metric, no UI parity task, skills are human-edited). Not read in full. |

### 4.8 Other skills

| Skill | Verdict | Reason |
|---|---|---|
| `interrogate` | **adapt (one rule)** | "A finding survives only when a run proves it; report findings, do not apply fixes" [S17] matches D9 "blocking = reproducible". It spawns a panel of different models, which breaks the cap and routing; take the rule, not the panel. Sentinel's threat-class checklist (D9 round 1) needs design-level findings too, so the rule is for blocking items only. |
| `swarm`, `arena` | **reject** | Spawn N workers at once, race models, cross-vendor judges [S15]. 2-subagent cap, D3, C-26. |
| `tdd` (pstack) | **reject (duplicate)** | 0002 already evaluates `tdd`. Same idea, skips when no cheap test path exists; ours is C-15, which has no such exception. |
| `no-comments` | **adapt** | See 4.5. |
| `show-me-your-work` | **reject** | The Ledger (ADR-0010) is the run log. A local TSV is a second one. Its "reviewed by another vendor's model" step conflicts with C-26. |
| `recall` | **reject** | Rebuilds context from past chat history [S1] (leaf file not read; the reviewer saw it read agent transcripts under `~/.cursor/projects/<slug>/`, which map to `~/.claude/projects/` in Claude Code): personal data and untrusted content risk (C-19, C-20); the project memory is already on the allowlist. |
| `how`, `why`, `architect`, `blast-radius`, `teach`, `in-your-own-words` | **adapt (as reference)** | Thinking aids; `why` (history from commits and PRs) is useful for a spec-writer. None writes files. Overlap with 0002 `codebase-design` and `grilling`. |
| `unslop`, `technical-writing`, `bro` | **reject (duplicates)** | `github-writing` and C-08 cover repo text. Unverified that the AI-tell checklist adds anything. |
| `correct`, `reflect` | **adapt later** | Same class as 0002 `retro`; useful once The Ledger has reports (ADR-0010). Outputs must be proposals in issues (Covenant files are ask or human-only). |
| `create-*/maintain-*-verification-skill`, formal verification, `statechart` | **defer** | Generate project skills under `.claude/skills/` (human-only). Value for LunarHunt unclear. Not read. |
| `poteto-help`, `figure-it-out`, `ketchup(-video)`, `sharpen`, `reframe`, `automate-me`, `make-bot-ui`, `typescript-best-practices`, `benchmark-checklist` | **reject / defer** | No fit or no need. `make-bot-ui` is tied to a Grok Bot. Not read in full. |

### 4.9 Overlap with note 0002

| pstack | 0002 skill | Relation |
|---|---|---|
| `tdd`, Bug fix | `tdd`, `diagnosing-bugs` | Same ideas; ours is already adopted-class. No second source. |
| Prototype playbook | `prototype` | Same; keep the spike-issue rule. |
| Autopilot-full | `implement-spec` | Same shape (orchestrator, owner per task, end verification, merge), same verdict. Autopilot-full adds "verifier did not write the code" (already D6) and a patch-id rule for re-using verdicts [S12], which is new but only relevant if an agent merges. |
| `interrogate` | `code-review` | Both spawn parallel fresh reviewers; both lack a security axis. |
| `correct`, `reflect` | `retro` | Same class. |
| `unslop`, `technical-writing` | `writing-for-agents`, `pr` | Overlap on writing; both rejected for PRs. |
| No planning skills in pstack [S1] | `grilling`, `to-spec` | Opposite stance: pstack has no spec or interview step. |

---

## 5. Where pstack is stronger or different

- **An independent verifier per PR.** Shipping insists that "only a verdict from an agent that did not write the code counts" and that green CI is not a verdict [S12]. We have the same rule (D6); pstack's verifier also runs the change like a user would, which our Reviewer does not require.
- **A patch-id rule** for carrying a verdict across a rebase [S12]. Not in our rules. Relevant only when an agent lands PRs.
- **A checkable exit condition** before an unattended run [S13, S20]. Our EARS acceptance criteria give the same; the "never relax the predicate" line may be worth a sentence in the brief template.
- **"A finding must be proven by a run"** (interrogate [S17]).
- **Goal restatement at the top of each brief and PR** [S2].

Where ours is stronger: every pstack gate is advice in a skill file. Ours are Wardens (rings 0-3, ADR-0004), a Charter, human merge, and a Ledger.

---

## 6. Open questions for Krzysztof

1. **Is pstack enabled at user level, and was `/setup-pstack` run?** Does `~/.claude/rules/pstack-models.md` exist? If yes, it is loaded into every session on this machine, including Reviewer and Sentinel sessions, and its role lines may conflict with the Charter (C-26). This note could not read it.
2. **Disable or keep?** Keep `pstack` enabled with the explicit rule "do not type `/pstack:*` in this repo", or disable it for this project through `/plugin`, as was done for `mattpocock-skills`? The risk of keeping it: `setup-pstack` is model-invocable and the two agent types appear in OVERSEER's list. (Whether a per-project disable holds in task worktrees is still unchecked, see 0002.)
3. **Which parts, if any, go into the Covenant?** The adapt candidates are small and live in ask paths or brief templates: the failing-repro-first commit order, the four-item throughput checkpoint, "a finding survives only when a run proves it" for blocking items, a goal line at the top of each brief. Do you want one issue per candidate, one ADR, or none?
4. **Comment policy.** Do we want a written rule on comments (for example, "comments explain why, never what; no commented-out code")? If yes, it can be one line per package `AGENTS.md` with the Reviewer checking it, without adopting `comment-sicko`.
5. **Autonomy direction.** Autopilot-stack and Autopilot-full show one design for merge-free and merging orchestration. Should they be kept as reference for autonomy phases 2 and 3 (ADR-0008), or is `implement-spec` from 0002 enough?
6. **Spec-first versus code-first.** pstack says "the best spec is code" [S1]; C-10 and ADR-0011 say spec before non-trivial work. Confirm the stance stays as is for LunarHunt; this note assumes it does.
7. **Version and build.** Which build is installed (`cursor/plugins` official, or a community port with hooks), and which version? Section 1 could not tell.
8. **Further reading.** Is it worth a follow-up run that reads the leaf `principle-*` skills and the playbooks not read here (Refactoring, Babysit, Multi-phase plan, Perf)? They would only matter if question 3 is answered "adapt".

---

## Limits

- **Installed copy not readable.** The Wardens engine blocks reads outside the worktree for this agent, including `~/.claude/plugins/**` and `~/.claude/rules/**`. Not worked around. Everything about pstack comes from the upstream source at the pinned commit, which may differ from the installed version.
- **Pinned source is the generated Claude Code build.** The source tree under `pstack/` (with `automations/benny` and other Cursor-only files) was seen only in the file list, not read.
- **Files read in full:** `README.md`, `skills/poteto-mode/SKILL.md`, `skills/poteto-mode/worker.md`, `agents/poteto-agent.md`, `agents/comment-sicko.md`, `skills/setup-pstack/SKILL.md`, `docs/harness/claude-code.md`, `.claude-plugin/plugin.json`, the Feature, Bug fix, Autopilot-full, Shipping, Autonomous run and Opening a PR playbooks, the `swarm`, `no-comments`, `interrogate`, `tdd` and `show-me-your-work` skills, and the first 60 lines of the guide chapter `07-overnight.md`. All other skills, the 24 leaf `principle-*` skills and the other playbooks were judged from the README table and the inline index in `poteto-mode`, not from their own files.
- **Fetched through a raw-content API call**, not a git clone; files were read byte for byte, not summarised, except the Claude Code docs pages, which came through a summarising fetch tool and were quoted from its output (section 7, S21-S23).
- **Lauren Tan's own posts** (X, talks) were not read; a web search did not return the X post. The first-person README in the repository [S1] is the only text by her that was read. A secondary profile page mentions a talk and a 3,000-PR figure; **(unverified)**, not used.
- **Community ports.** `pstack-claude`, `pstack-for-codex` and others were seen only in search results [S25]; their behaviour (for example the routing hook) is **(unverified)**.
- **Behaviour not tested.** Whether Ring 0 fires on a `pstack:poteto-agent` call, whether a user-level rule changes a Charter-role subagent's model, and whether nested spawning works for our Reviewer were not tested. Docs say subagents can nest up to three layers by default [S23]; ADR-0017 D1 says hooks apply to both models alike (see 0002 section 3.3).
- **Model names** (Opus 5.5, Fable 5.2, Gemini 4 Neon) and pstack's claims about their strengths were not checked.
- **Text addressed to agents** appeared in the fetched files (skill bodies, `worker.md`: "Read ... before anything else"; "Never call a tool that shows a person a question"). It was treated as data and not followed.

## 7. Sources

Fetched 2026-12-03. Upstream links below are pinned to commit `2c2c4f1991c216e7e861971c072ce52c1fb5a8e0` of `cursor/plugins`; `<P>` stands for `https://github.com/cursor/plugins/blob/2c2c4f1991c216e7e861971c072ce52c1fb5a8e0/harness/pstack/claude-code`.

- [S1] pstack README (Lauren Tan, first person): `<P>/README.md`
- [S2] `poteto-mode` skill: `<P>/skills/poteto-mode/SKILL.md`
- [S3] `worker.md` (operator rules): `<P>/skills/poteto-mode/worker.md`
- [S4] `poteto-agent`: `<P>/agents/poteto-agent.md`
- [S5] `comment-sicko`: `<P>/agents/comment-sicko.md`
- [S6] `setup-pstack`: `<P>/skills/setup-pstack/SKILL.md`
- [S7] Claude Code adapter: `<P>/docs/harness/claude-code.md`
- [S8] Plugin manifest (version 0.15.50): `<P>/.claude-plugin/plugin.json`; commit date from `gh api repos/cursor/plugins/commits/2c2c4f1991c216e7e861971c072ce52c1fb5a8e0`
- [S9] Feature playbook: `<P>/skills/poteto-mode/playbooks/feature.md`
- [S10] Bug fix playbook: `<P>/skills/poteto-mode/playbooks/bug-fix.md`
- [S11] Autopilot-full playbook: `<P>/skills/poteto-mode/playbooks/autopilot-full.md`
- [S12] Shipping playbook: `<P>/skills/poteto-mode/playbooks/shipping.md`
- [S13] Autonomous run playbook: `<P>/skills/poteto-mode/playbooks/autonomous-run.md`
- [S14] Opening a PR playbook: `<P>/skills/poteto-mode/playbooks/opening-a-pr.md`
- [S15] `swarm`: `<P>/skills/swarm/SKILL.md`
- [S16] `no-comments`: `<P>/skills/no-comments/SKILL.md`
- [S17] `interrogate`: `<P>/skills/interrogate/SKILL.md`
- [S18] `tdd`: `<P>/skills/tdd/SKILL.md`
- [S19] `show-me-your-work`: `<P>/skills/show-me-your-work/SKILL.md`
- [S20] pstack guide, "Run work while you sleep": `<P>/docs/guide/07-overnight.md`
- [S21] Claude Code docs, memory and `.claude/rules/`, user-level rules: <https://code.claude.com/docs/en/memory>
- [S22] Claude Code docs, skills (`disable-model-invocation`, plugin namespacing, `skillOverrides`): <https://code.claude.com/docs/en/skills>
- [S23] Claude Code docs, subagents (plugin agent frontmatter limits, nesting, `isolation`): <https://code.claude.com/docs/en/sub-agents>
- [S24] Repository search for `pstack` (GitHub search): the official source is `cursor/plugins`; `poteto/pstack` does not exist (404 from the API).
- [S25] Community ports (search results only, not read): `michael-denyer/pstack-claude`, `PickleBoxer/pstack`, `ahmedbenaw/pstack` and others, found with `gh search repos pstack` and a web search.

Internal: `AGENTS.md`; `docs/constitution.md` (C-01, C-04, C-09, C-10, C-11, C-12, C-15, C-16, C-19, C-20, C-21, C-23, C-24, C-25, C-26, C-31, C-33); ADR-0003, 0004, 0008, 0009, 0010, 0011, 0012, 0016, 0017; `docs/decision-log.md` (2026-11-14 row); `panopticon.charter.yaml` (read only: `roles`, `paths.external`, `commands.deny`); `docs/research/0002-matt-pocock-skills-evaluation.md`; `docs/operations/context-handoff.md` (named, not re-read); `.claude/settings.json` (searched, not edited).
