import { Command, CommanderError } from "commander";
import { type Charter, loadCharterAt } from "./charter.ts";
import { runDoctor } from "./doctor.ts";
import { type RunResult, runCheck, runHook } from "./engine.ts";
import { resolveRole } from "./engines.ts";
import { gitToplevel } from "./git.ts";
import { trustedHome } from "./home.ts";
import { projectLedgerDir } from "./ledger/report/coverage.ts";
import { ghRunner } from "./ledger/report/gh.ts";
import { runLedgerReport } from "./ledger/report/index.ts";
import { engineMessage } from "./messages.ts";
import { readRepo } from "./sync/anchor.ts";
import { runSync } from "./sync/index.ts";
import { runAgentTrailer } from "./trailer.ts";
import { bundlePrimary } from "./trusted.ts";
import { runWorktreeHook } from "./worktree/hook.ts";
import { agentRefusal, type Result, runWorktree } from "./worktree/index.ts";
import { fail, msg, realDeps } from "./worktree/types.ts";

function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return Promise.resolve("");
  }
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    process.stdin.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    process.stdin.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", reject);
  });
}

function isRoleName(
  charter: Charter,
  name: string,
): name is keyof Charter["roles"] {
  return Object.hasOwn(charter.roles, name);
}

function printResolvedRole(name: string | undefined): 0 | 2 {
  if (!name) {
    process.stderr.write("usage: wardens check role <name>\n");
    return 2;
  }
  const toplevel = gitToplevel(process.cwd());
  if (!toplevel) {
    process.stderr.write(
      `${engineMessage("git toplevel could not be resolved")}\n`,
    );
    return 2;
  }
  const loaded = loadCharterAt(toplevel);
  if (!loaded.ok) {
    process.stderr.write(`${loaded.errors.join("\n")}\n`);
    return 2;
  }
  if (!isRoleName(loaded.charter, name)) {
    process.stderr.write(`unknown role ${name}\n`);
    return 2;
  }
  const resolved = resolveRole(loaded.charter.roles[name]);
  process.stdout.write(`${JSON.stringify(resolved)}\n`);
  return 0;
}

function emit(result: RunResult): 0 | 2 {
  try {
    if (result.stdout.length > 0) {
      process.stdout.write(result.stdout);
    }
    if (result.stderr.length > 0) {
      process.stderr.write(result.stderr);
    }
    return result.exitCode;
  } catch {
    process.stderr.write(
      `${engineMessage("the hook response could not be written")}\n`,
    );
    return 2;
  }
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .name("wardens")
    .description("PANOPTICON Wardens")
    .exitOverride((err) => {
      throw err;
    });

  program
    .command("check")
    .argument("<rule>", "rule id, or role")
    .argument("[name]", "role name, or message file for agent-trailer")
    .action(async (rule: string, name?: string) => {
      if (rule === "role") {
        process.exitCode = printResolvedRole(name);
        return;
      }
      if (rule === "agent-trailer") {
        const result = runAgentTrailer(name);
        if (result.stderr.length > 0) {
          process.stderr.write(result.stderr);
        }
        process.exitCode = result.exitCode;
        return;
      }
      const stdin = rule === "charter-validate" ? "" : await readStdin();
      process.exitCode = emit(runCheck(rule, stdin));
    });

  program
    .command("sync")
    .description("generate tool configs from The Charter")
    .option("--check", "compare with the generated output, write nothing")
    .action((opts: { check?: boolean }) => {
      const result = runSync(opts.check === true);
      if (result.stdout.length > 0) {
        process.stdout.write(result.stdout);
      }
      if (result.stderr.length > 0) {
        process.stderr.write(result.stderr);
      }
      process.exitCode = result.exitCode;
    });

  program
    .command("worktree")
    .description("task worktrees: new, setup, list, remove, prune")
    .argument("<sub>", "new, setup, list, remove or prune")
    .argument("[arg]", "issue number for new, name for remove")
    .option("--slug <slug>", "slug for new")
    .option("--force", "remove or prune despite uncommitted or unpushed work")
    .option("--refresh", "setup: re-read Allowed paths from the issue")
    .option(
      "--tool <tool>",
      "create or remove as a tool hook (claude): the payload is read from stdin",
    )
    .action(
      async (
        sub: string,
        arg: string | undefined,
        opts: {
          slug?: string;
          force?: boolean;
          refresh?: boolean;
          tool?: string;
        },
      ) => {
        const { tool, ...rest } = opts;
        let result: Result;
        if (tool !== undefined || sub === "create") {
          // The hook entrypoints: never the human-only `new` and `remove` paths.
          result =
            (sub === "create" || sub === "remove") && tool !== undefined
              ? runWorktreeHook(sub, tool, await readStdin())
              : fail(
                  msg(
                    "worktree create and --tool belong to the Claude Code worktree hooks",
                    "Use wardens worktree new <issue> or remove <name> instead",
                  ),
                );
        } else {
          // An agent is refused before any primary is resolved.
          const refusal = agentRefusal(sub, realDeps.env);
          const trusted =
            refusal === null
              ? bundlePrimary(import.meta.url, trustedHome(process.env))
              : null;
          result =
            refusal ??
            runWorktree(
              { sub, arg, ...rest },
              trusted === null
                ? realDeps
                : { ...realDeps, charterRoot: trusted },
            );
        }
        if (result.stdout.length > 0) {
          process.stdout.write(result.stdout);
        }
        if (result.stderr.length > 0) {
          process.stderr.write(result.stderr);
        }
        process.exitCode = result.exitCode;
      },
    );

  program
    .command("doctor")
    .description("self-test the Wardens setup")
    .option("--ci", "skip checks that depend on the developer's machine")
    .option("--json", "print one JSON array")
    .action((opts: { ci?: boolean; json?: boolean }) => {
      const result = runDoctor({
        ci: opts.ci === true,
        json: opts.json === true,
      });
      process.stdout.write(result.stdout);
      process.exitCode = result.exitCode;
    });

  program
    .command("ledger")
    .description("Ledger tools")
    .command("report")
    .description("phase-1 criteria report")
    .option("--since <date>", "first UTC day, YYYY-MM-DD")
    .option("--until <date>", "last UTC day, YYYY-MM-DD (default: now)")
    .option("--backfill", "compute from 2026-11-03")
    .option("--json", "print JSON instead of Markdown")
    .option("--repo <owner/repo>", "repository (default: recorded by sync)")
    .action(
      (opts: {
        since?: string;
        until?: string;
        backfill?: boolean;
        json?: boolean;
        repo?: string;
      }) => {
        const home = trustedHome(process.env);
        const primary = bundlePrimary(import.meta.url, home);
        const result = runLedgerReport(opts, {
          gh: ghRunner(),
          now: () => new Date(),
          sidecar:
            home !== null && primary !== null ? readRepo(home, primary) : null,
          ledgerDir: projectLedgerDir(home, primary),
        });
        if (result.stdout.length > 0) {
          process.stdout.write(result.stdout);
        }
        if (result.stderr.length > 0) {
          process.stderr.write(result.stderr);
        }
        process.exitCode = result.exitCode;
      },
    );

  program
    .command("hook")
    .requiredOption("--tool <tool>", "claude or cursor")
    .requiredOption("--event <event>", "hook event name")
    .action(async (opts: { tool: string; event: string }) => {
      const stdin = await readStdin();
      // The primary comes from where this bundle sits (the launcher exec'd it
      // from the trusted primary), never from the environment or the worktree.
      // `null` makes the engine fail closed.
      const primary = bundlePrimary(import.meta.url, trustedHome(process.env));
      process.exitCode = emit(
        runHook(opts.tool, opts.event, stdin, { primary }),
      );
    });

  await program.parseAsync(process.argv);
}

try {
  await main();
} catch (err) {
  if (err instanceof CommanderError) {
    const helpOrVersion =
      err.code === "commander.helpDisplayed" ||
      err.code === "commander.version" ||
      err.code === "commander.help";
    process.exitCode = helpOrVersion || err.exitCode === 0 ? 0 : 2;
  } else {
    process.stderr.write(`${engineMessage("the engine failed")}\n`);
    process.exitCode = 2;
  }
}
