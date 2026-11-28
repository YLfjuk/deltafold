import { Effect, Stdio } from "effect";
import type { Terminal } from "effect";
import { CliConfig, CliError, CliOutput, Command, GlobalFlag } from "effect/cli";

import type { CliFailure, Reason } from "./failure.ts";
import { fail } from "./failure.ts";
import { Json, make as makeOutput, NoColor, Output } from "./output.ts";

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

// Help and version go to stdout. Usage errors are reported by `run` on stderr instead of
// printing the full help, so stdout only ever holds a requested result.
const presenter: CliOutput.Presenter = {
	present: (event) =>
		event._tag === "InvalidInvocation"
			? Effect.void
			: CliOutput.defaultPresenter.present(event),
};

// No wizard: the only prompts are manual-handler confirmations.
const config = CliConfig.make({
	builtIns: [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions, GlobalFlag.LogLevel],
});

// Parsing stopped before `--json` and `--no-color` had values, so usage errors are always
// text, with color from the environment and the terminal.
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
 * Reads `argv` from the `Stdio` service unless it is passed. The shared `Json` and
 * `NoColor` settings are installed here, at the root, and apply once the arguments parse.
 * A usage error is always reported as text on stderr, instead of the full help, with exit
 * code 2. The interactive wizard is off.
 *
 * Provide the platform services and the handlers' and observers' services, and run it with
 * the platform's main runner, which maps failures to exit codes: 0 on success, 1 for
 * operational failures, 2 for usage errors and choices the caller must make, and 130 when
 * interrupted.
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
		// A root that already installs them keeps one copy: Effect dedupes global flags by
		// object identity.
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
