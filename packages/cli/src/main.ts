// The `quest` command line: argument parsing and output around the core.

import { CommanderError } from "commander";
import { registerContext, registerGuide, registerHook, registerSkill } from "./commands/agent";
import { argumentBoundary } from "./commands/arguments";
import { registerCache, registerChanged, registerCi, registerFmt, registerGate, registerTest } from "./commands/ci";
import { type Cli, createCli, type Output } from "./commands/cli";
import { registerInit, registerSetup, registerUninstall, registerUpgrade } from "./commands/install";
import {
	registerIterate,
	registerMerge,
	registerPr,
	registerReady,
	registerRelease,
	registerStatus,
	registerWait,
} from "./commands/pr";
import {
	registerCheck,
	registerLoop,
	registerMv,
	registerNext,
	registerResolve,
	registerRm,
	registerStart,
	registerUnblocked,
	registerWaiting,
} from "./commands/quest";
import { registerModels, registerReview } from "./commands/review";
import { registerSchema } from "./commands/schema";
import { registerImplementer, registerQuery, registerRecords } from "./commands/telemetry";
import { heal } from "./quest/setup";

/** Every command, in the order help lists them. */
export const COMMANDS: ((cli: Cli) => void)[] = [
	registerGate,
	registerTest,
	registerChanged,
	registerFmt,
	registerCache,
	registerCheck,
	registerUpgrade,
	registerUnblocked,
	registerWaiting,
	registerNext,
	registerLoop,
	registerStart,
	registerWait,
	registerStatus,
	registerIterate,
	registerReady,
	registerMerge,
	registerRelease,
	registerPr,
	registerModels,
	registerImplementer,
	registerQuery,
	registerCi,
	registerRecords,
	registerReview,
	registerMv,
	registerRm,
	registerResolve,
	registerGuide,
	registerContext,
	registerSkill,
	registerSchema,
	registerSetup,
	registerHook,
	registerInit,
	registerUninstall,
];

/** Run the CLI with `argv` (arguments only, no executable). Returns the exit code. */
export function main(argv: string[], out: Output): number | Promise<number> {
	const cli = createCli(argv, out);
	const { asJson, fail, outcome, program, root } = cli;
	for (const register of COMMANDS) register(cli);

	// Fresh clones and worktrees get the merge driver from whichever command runs first.
	program.hook("preAction", (_program, action) => {
		// `setup` and `hook` act on the user's settings, and every session waits on `hook`.
		if (action.parent !== program || !["init", "uninstall", "setup", "hook", "upgrade"].includes(action.name()))
			heal(root());
	});

	try {
		program.parse(argumentBoundary(argv), { from: "user" });
		return outcome.pending ?? outcome.code;
	} catch (error) {
		if (error instanceof CommanderError) {
			// Help and version exit 0; any other parse failure is a usage error.
			if (error.exitCode === 0) return 0;
			// Commander already printed it in words.
			return asJson() ? fail(error) : 2;
		}
		return fail(error);
	}
}
