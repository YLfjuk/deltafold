import { Effect, Stdio } from "effect";
import type { Terminal } from "effect";
import { CliConfig, CliError, CliOutput, Command, GlobalFlag } from "effect/cli";

import type { CliFailure, Reason } from "./failure.ts";
import { fail } from "./failure.ts";
import { Json, make as makeOutput, NoColor, Output } from "./output/service.ts";

export { Json, NoColor };

/** The shared settings that `run` installs at the root. */
type Settings = GlobalFlag.Setting.Identifier<"json"> | GlobalFlag.Setting.Identifier<"no-color">;

const reasonByTag: Record<CliError.CliError["_tag"], Reason> = {
	UnrecognizedOption: "unknown_option",
	DuplicateOption: "invalid_arguments",
	MissingOption: "missing_option",
	MissingArgument: "missing_option",
	UnexpectedArgument: "invalid_arguments",
	InvalidValue: "invalid_value",
	UnknownSubcommand: "unknown_command",
	ValidationError: "invalid_arguments",
	UserError: "invalid_arguments",
	ShowHelp: "invalid_arguments",
};

// `run` reports usage errors on stderr without the full help, so stdout holds only help,
// the version, or a requested result.
const presenter: CliOutput.Presenter = {
	present: (event) =>
		event._tag === "InvalidInvocation"
			? Effect.void
			: CliOutput.defaultPresenter.present(event),
};

// Leaves out the wizard, so the only prompts are manual-handler confirmations.
const config = CliConfig.make({
	builtIns: [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions, GlobalFlag.LogLevel],
});

// Parsing stopped before `--json` and `--no-color` got values, so a usage error is text,
// colored as the environment and terminal allow.
const usageFailure = (error: CliError.ShowHelp) => {
	const [first] = error.errors;
	const message = first?.message.split("\n")[0] ?? "Invalid arguments";
	const [program = "", ...path] = error.commandPath;

	return fail({
		reason: first === undefined ? "invalid_arguments" : reasonByTag[first._tag],
		message,
		status: "error",
		exitCode: 2,
		details: error.errors.flatMap((entry, index) => {
			const lines = entry.message.split("\n").filter((line) => line.trim() !== "");

			return index === 0 ? lines.slice(1) : lines;
		}),
		data: {
			errors: error.errors.map((entry) => ({ tag: entry._tag, message: entry.message })),
		},
		next: [{ purpose: "help", label: "See help", args: [...path, "--help"], text: true }],
	}).pipe(
		Effect.provideServiceEffect(Output, makeOutput([program])),
		Effect.provideService(Json, false),
		Effect.provideService(NoColor, false),
	);
};

/**
 * Installs `Json` and `NoColor` at the root and reads `argv` from `Stdio` unless
 * `options.argv` is given. A usage error prints as text on stderr, without the full help,
 * and exits 2, even with `--json`. There is no interactive wizard.
 *
 * Provide the platform services and the services that handlers and observers need. The
 * platform's main runner sets the exit code: 0 on success, 1 for an operational failure, 2
 * for a usage error or a choice the caller must make, and 130 on interrupt.
 *
 * @since @next
 */
export const run = <Name extends string, Input, ContextInput, E, R>(
	command: Command.Command<Name, Input, ContextInput, E, R>,
	options: {
		readonly version: string;
		readonly argv?: ReadonlyArray<string>;
	},
): Effect.Effect<
	void,
	Exclude<Exclude<E, Terminal.QuitError>, CliError.CliError> | CliFailure,
	Exclude<R, Settings> | Command.Environment
> =>
	Effect.gen(function* () {
		const args = options.argv ?? (yield* (yield* Stdio.Stdio).args);
		// Effect dedupes global flags by object identity, so a root that already installs
		// these keeps one copy.
		const root = Command.withGlobalFlags(command, [Json, NoColor]);

		return yield* Command.runWith(root, { version: options.version })(args).pipe(
			Effect.catchIf(CliError.isCliError, (error) => {
				if (error._tag === "ShowHelp") {
					return error.errors.length === 0 ? Effect.void : usageFailure(error);
				}

				return usageFailure(
					new CliError.ShowHelp({ commandPath: [command.name], errors: [error] }),
				);
			}),
		);
	}).pipe(
		Effect.provideService(CliOutput.Presenter, presenter),
		Effect.provideService(CliConfig.CliConfig, config),
	);
