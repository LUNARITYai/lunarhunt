---
status: accepted
date: 2026-12-07
decision-makers: Krzysztof Oszczapiński
consulted: OVERSEER (AI)
---

# ADR-0021: Code comments explain why; no commented-out code

## Context and Problem Statement

No file in the repository states a rule for code comments. Research note 0003 (section 4.5) found only C-08 (English only). pstack's `comment-sicko` agent and `no-comments` skill offer an aggressive answer: a subagent that deletes comments and reshapes code. The note recommended a written rule that the Reviewer checks instead.

On 2026-12-06 Krzysztof accepted a written rule ("151 comment rule ok"), and on 2026-12-07 he chose the constitution as its place ("154 constitution"). The rule applies to the whole repository, so it cannot go into the per-package `AGENTS.md` files, which hold local rules only.

What should the rule say, where does it live, and what checks it?

## Decision Drivers

- One global rule, stated once (`AGENTS.md`, "Per-package AGENTS.md")
- The Reviewer already checks every diff against the C-rules
- C-01: a rule that must hold needs an enforcer in code, so the wording must be honest about what is checked today
- No new agent and no new tool (C-14)

## Considered Options

1. A new principle in `docs/constitution.md`
2. One line in the root `AGENTS.md`
3. One line in each package `AGENTS.md`
4. Adopt pstack's `comment-sicko` agent

## Decision Outcome

Chosen option: **1**, because the Reviewer reads the C-rules on every diff, and the constitution is the one global place agents may propose edits to (an `ask` path, C-24).

### Decisions

Enforcement status per C-01: **enforced** (a check exists today), **planned** (named enforcer, not built), **not yet enforced** (no enforcer).

**D1. Comments explain why, not what.** A comment states a reason, a constraint, a trade-off or a link to an issue or ADR that the code cannot show. A comment that restates the next line is a finding. Docstrings and doc comments that describe a public interface are allowed. This part is a SHOULD: it is a judgement, and no tool can decide it.
- Enforcement: **not yet enforced** (Reviewer, non-blocking finding).

**D2. No commented-out code.** Code that is not needed is deleted; git keeps the history. This part is a MUST.
- Enforcement: **planned** for Python: Ruff rule `ERA001` (eradicate) in `pyproject.toml`, #157. TypeScript: **not yet enforced** (Reviewer); Biome is not relied on for it.

**D3. The Reviewer checks the rule on every diff.** A finding under D1 or D2 is non-blocking. It is blocking only when it also meets ADR-0016 D9, for example commented-out code that switches off a check that runs on `main`.
- Enforcement: **not yet enforced** (OVERSEER's review briefs).

**D4. pstack's `comment-sicko` and `no-comments` are not used.** They would delete explanatory comments and edit code from a review role.

### Normative change (applied by Krzysztof on an `ask` path, with a one-off script)

`docs/constitution.md`, section II (Way of working), new principle after C-33 and its enforcement line. C-34 is reserved by ADR-0016 and not yet in the file, so this principle is C-35:

> **C-35 Comments explain why.** Code comments SHOULD explain why the code is as it is (a reason, constraint, trade-off or link to an issue or ADR), not restate what it does. Commented-out code MUST NOT be committed; delete it, git keeps the history. The rule applies to new and changed lines; existing comments are not swept.
> *Enforced by:* Reviewer on every diff (not yet enforced by a tool); Ruff `ERA001` for Python (planned, #157). [ADR-0021](decisions/0021-code-comments-explain-why.md)

### Consequences

- Good, because the rule is written once, in the place the Reviewer already reads.
- Good, because no new agent and no new tool is added.
- Bad, because until `ERA001` is on, D2 rests on the Reviewer, and for TypeScript it stays there.
- Neutral, because existing comments are not swept; the rule applies to new and changed lines.

### Confirmation

- Reviewer: every diff is checked against C-35 (D3).
- Ruff `ERA001` (planned, #157): commented-out Python code fails `pnpm check`.
- Human: Krzysztof merges this pull request (`risk:high`, C-24, C-32).

## Pros and Cons of the Options

### 1. A new principle in the constitution

- Good, because it is global and the Reviewer reads it on every diff.
- Good, because an agent can propose the edit on an `ask` path.
- Bad, because a constitution change needs an ADR (C-32).

### 2. The root `AGENTS.md`

- Good, because it is read by every session.
- Bad, because it is human-only; Krzysztof would make the edit himself.

### 3. Each package `AGENTS.md`

- Bad, because per-package files hold local rules only, and the rule would be repeated five times.

### 4. pstack's `comment-sicko`

- Bad, because it deletes comments a maintainer wants, and a review role must not edit code.

## More Information

- Issue #154. Source: research note 0003, section 4.5 and section 6 question 4 (PR #151).
- Decided by Krzysztof: "151 comment rule ok" (2026-12-06), "154 constitution" (2026-12-07).
- Related: ADR-0016 (review economy, C-34 reserved), ADR-0020 (status set by the merge).
