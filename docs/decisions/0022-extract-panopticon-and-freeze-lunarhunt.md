---
status: accepted
date: 2026-12-21
decision-makers: Krzysztof Oszczapiński
consulted: OVERSEER (AI)
---

# ADR-0022: Extract PANOPTICON into `LUNARITYai/panopticon` and freeze LunarHunt

## Context and Problem Statement

ADR-0007 put PANOPTICON and LunarHunt in one repository and planned to extract PANOPTICON "once it is stable". On 2026-12-21, 34 of 39 open issues and pull requests in `LUNARITYai/lunarhunt` are platform work (Wardens, The Ledger, sandbox, agent identity, CI). Only #14, #120–#122 and #157 are LunarHunt work.

Krzysztof decided to freeze LunarHunt: other projects have higher priority, gain more from PANOPTICON and make a better proving ground for it. PANOPTICON must therefore be usable outside this repository.

`wardens/` assumes it lives in the repository it guards:
- The hook launcher and `bundlePrimary` (`wardens/src/trusted.ts`, #73) derive the trusted primary checkout from `<primary>/wardens/dist/wardens.mjs`.
- The stale-bundle check (`wardens/src/stale.ts`) hashes `<primary>/wardens/src`.
- The generated `lefthook.yml` always runs Ruff through `uv` and runs `agent-trailer` from TypeScript source.

How is PANOPTICON moved, how do other repositories consume it, and what happens to LunarHunt?

## Decision Drivers

- Other repositories can adopt Wardens without copying source
- No change to the trusted-primary boundary without a spec and a Sentinel review (#73)
- Least human work on human-only paths (ADR-0019) while LunarHunt is frozen
- Issue history and links stay readable
- No registry token in CI, the Dev Container or agent sessions (C-18)

## Considered Options

1. Extract with history now; freeze LunarHunt with its in-tree `wardens/`; cut LunarHunt over at the unfreeze
2. Extract with history and cut LunarHunt over to the package in the same effort
3. Keep the monorepo; other projects consume Wardens from `LUNARITYai/lunarhunt`
4. Start `LUNARITYai/panopticon` from a fresh tree without history

Distribution of the built Wardens (for option 1 and 2):

- a. Consumer repositories vendor the built bundle at a fixed, committed path
- b. GitHub Packages (npm registry)
- c. A GitHub Release asset
- d. A git tag installed as a dependency

## Decision Outcome

Chosen option: **1** with distribution **a**. It gives other projects Wardens now. It moves the hardest part, the cutover of a repository under live Wardens, to a time when LunarHunt is active again and the package has been proven in another repository.

### Decisions

**D1. Boundary.** These move to `LUNARITYai/panopticon`:
- `wardens/` (all files)
- `docs/constitution.md`, `docs/decision-log.md`, `docs/decisions/README.md`, ADR-0001–0017 and ADR-0019–0022
- `docs/specs/AGENTS.md` and the specs `2026-11-04-wardens-core.md`, `2026-11-04-wardens-sync.md`, `2026-11-05-wardens-worktree.md`, `2026-11-14-ledger-v0.md`
- `docs/operations/` and `docs/research/`
- the `github-writing` skill and its Cursor rule

These stay in LunarHunt: `apps/`, `packages/`, ADR-0018, `docs/specs/2026-11-13-lunarhunt-data-model.md`, and the LunarHunt Charter, Covenant, toolchain and CI files.

`LUNARITYai/panopticon` gets a new root (Node and pnpm only), a dogfooded Charter and Covenant, a Node-only CI workflow and a `templates/` folder. The templates are a Charter without LunarHunt paths, ports, `uv` or `cv_data`, an `AGENTS.md`, and `.github` issue forms, labels and PR template.

**D2. History.** `git filter-repo` runs on a fresh mirror clone, never on `LUNARITYai/lunarhunt`. Its message callback rewrites a bare `#N` in commit messages to `LUNARITYai/lunarhunt#N`, so links do not point at unrelated panopticon issues. The tree and log are inspected before the first push.

**D3. Package and distribution.** The package is `@lunarity/wardens`. A consumer repository vendors the built `wardens.mjs` and `charter.schema.json` at a fixed path, committed. An update is a pull request that replaces both with the files of a tagged release. Nothing is published to a registry, so no token is needed (C-18), and `npm publish` stays denied.

**D4. Trusted primary for a vendored bundle.** Before `v0.1.0`, a spec in `LUNARITYai/panopticon` defines:
- the vendored path;
- how the launcher and `bundlePrimary` derive the primary from it;
- how staleness is checked: release version, not a source hash, since a consumer has no `wardens/src`.

Sentinel reviews that spec and its pull request. Inside `LUNARITYai/panopticon` the in-repo path `wardens/dist/wardens.mjs` stays. Until the spec is merged, no consumer repository installs the vendored bundle. #93 (shim on PATH) follows this spec.

**D5. Repo-neutral generated configs.** `render()` stays a pure function of The Charter:
- Python hooks (Ruff through `uv`) are emitted only when The Charter declares a Python toolchain, not by looking at `pyproject.toml`.
- `agent-trailer` runs the bundle, not `wardens/src/cli.ts`.
- `pnpm check` stays the Definition of Done command. A Charter field for it is added when a non-pnpm repository needs one.

**D6. LunarHunt freeze.**
- No new product or platform work starts in `LUNARITYai/lunarhunt`.
- Its `wardens/`, Charter, hooks and CI stay as they are and keep guarding the repository.
- The cutover to `@lunarity/wardens` waits for the unfreeze and gets its own issue. The cutover removes `wardens/` and the moved docs and changes the Charter, CODEOWNERS, workflows and `lefthook.yml`.
- Until then, the only LunarHunt change is a freeze note: Krzysztof edits the status line of the root `AGENTS.md` (human-only) and points to `LUNARITYai/panopticon`.
- #14, #120–#122 and #157 stay open in LunarHunt.

**D7. Issues and pull requests.**
- Open platform issues move to `LUNARITYai/panopticon` with `gh issue transfer`, which keeps comments. The labels from `labels.yml` are created there first.
- PR #70 and PR #85 are closed with a link to their moved issues. Their branches stay, and the documents are proposed again in panopticon when needed.

**D8. Sandbox and agent identity are parked.**
- #66, #69 and #82 (and PR #70, PR #85) are not built during the extraction.
- Whether `overment/limen` covers execution and isolation (isolated clones, OS sandbox, GitHub App identities) is tested in a pilot on a disposable private repository. A later ADR in panopticon records the result.
- Until that ADR, ADR-0008's phase-2 requirement of a GitHub App identity stands.

**D9. Tracking and numbering.**
- A new pinned tracking issue in `LUNARITYai/panopticon` holds the decision queue and the handoff. #7 gets a final comment that points there.
- Platform ADRs continue in panopticon from ADR-0023. Its `docs/decisions/README.md` notes that ADR-0018 stays in LunarHunt.

**D10. Who runs what.**
- Agents in a LunarHunt worktree cannot reach paths outside it, so Krzysztof runs the mirror clone and `git filter-repo`.
- Krzysztof also writes the panopticon root Covenant, `.github/` and `.claude/` until Wardens run there.
- Later steps run in a Claude Code session started in the panopticon checkout.
- The visibility of the new repository is Krzysztof's setting. The history is already public in LunarHunt, so either choice adds no exposure.

### Consequences

- Good, because other projects can take Wardens from a tagged release without a token.
- Good, because the trusted-primary boundary changes only through a reviewed spec (D4).
- Good, because LunarHunt keeps working unchanged and needs one human edit, not a cutover.
- Bad, because two copies of the Wardens code exist until the unfreeze; the LunarHunt copy gets no fixes while frozen.
- Bad, because a vendored bundle is a large generated file in each consumer's history, and its updates are manual pull requests.
- Neutral, because ADR numbers 0018 (LunarHunt) and 0023+ (panopticon) no longer form one sequence.

### Confirmation

- `LUNARITYai/panopticon` CI is green (build, test, lint, typecheck, `charter-validate`, `sync --check`, `doctor --ci`) before `v0.1.0` is tagged.
- The D4 spec has `status: ready` and a Sentinel review before any consumer vendors the bundle.
- `git log` in panopticon shows no bare `#N` that is not rewritten (D2).
- Human: Krzysztof merges this pull request (`risk:high`, C-32).

## Pros and Cons of the Options

### 1. Extract now, freeze LunarHunt, cut over later

- Good, because the work on human-only LunarHunt paths shrinks to one line.
- Good, because the cutover uses a package already proven in another repository.
- Bad, because the copies diverge while LunarHunt is frozen.

### 2. Extract and cut over now

- Good, because there is one copy of the code from day one.
- Bad, because the Charter, CODEOWNERS, workflows, `lefthook.yml` and root `AGENTS.md` are human-only, and the cutover depends on D4 being done first.
- Bad, because the effort goes into a repository that is about to be frozen.

### 3. Keep the monorepo

- Good, because nothing moves.
- Bad, because every other project would depend on the LunarHunt repository and its product toolchain.

### 4. Fresh tree without history

- Good, because it is the simplest to start.
- Bad, because the reasons behind the Wardens code and the advisory fixes would no longer be linked to commits.

### a. Vendored bundle

- Good, because it needs no token and keeps the bundle inside the trusted primary checkout.
- Bad, because updates are manual and the file is large.

### b. GitHub Packages

- Good, because version updates come through Renovate.
- Bad, because installs need a token in CI, the Dev Container and sessions, and the bundle would sit in a symlinked `node_modules`, which the current primary derivation does not handle.

### c. Release asset

- Bad, because a private repository's asset also needs a token, and it is still copied into `node_modules`.

### d. Git tag

- Bad, because it installs sources, not the built bundle, unless a build runs at install.

## More Information

- Issue #161. Extraction plan of 2026-12-21, reviewed by OVERSEER in the session where Krzysztof accepted all recommendations ("wszystko ok", 2026-12-21).
- Amends ADR-0007: carries out the extraction it planned.
- Related: ADR-0005 (engine and CLI), ADR-0008 (agent identity), ADR-0012 (worktrees), #73 (trusted primary), #93 (shim on PATH).
