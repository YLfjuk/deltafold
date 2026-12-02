import { Config, Context, Effect, LogLevel, Option, References, Stdio, Stream } from "effect";
import { Flag, GlobalFlag } from "effect/cli";

import * as PackageConfig from "../../../configs/package.ts";

/**
 * `Cli.run` installs it. Effect matches global flags by object identity, so a root that
 * skips `Cli.run` installs this object with `Command.withGlobalFlags` and never defines its
 * own `--json`.
 *
 * @since @next
 */
export const Json = GlobalFlag.Setting("json")({
	flag: Flag.Boolean("json").pipe(
		Flag.withDefault(false),
		Flag.withDescription("Print one versioned JSON document on stdout"),
	),
});

/**
 * Installed like `Json`.
 *
 * @since @next
 */
export const NoColor = GlobalFlag.Setting("no-color")({
	flag: Flag.Boolean("no-color").pipe(
		Flag.withDefault(false),
		Flag.withDescription("Disable color"),
	),
});

/** Styles are identity functions when color is off. */
export type Style = {
	/** A terminal that is not `TERM=dumb`. */
	readonly rich: boolean;
	readonly bold: (text: string) => string;
	readonly dim: (text: string) => string;
	readonly green: (text: string) => string;
	readonly yellow: (text: string) => string;
	readonly red: (text: string) => string;
	readonly arrow: string;
};

const sgr = (open: number, close: number) => (text: string) =>
	`\u001b[${open}m${text}\u001b[${close}m`;
const plain = (text: string) => text;

const makeStyle = (rich: boolean, color: boolean): Style => ({
	rich,
	bold: color ? sgr(1, 22) : plain,
	dim: color ? sgr(2, 22) : plain,
	green: color ? sgr(32, 39) : plain,
	yellow: color ? sgr(33, 39) : plain,
	red: color ? sgr(31, 39) : plain,
	arrow: rich ? "→" : "->",
});

/** Results go to stdout; diagnostics, progress, and errors go to stderr. */
export class Output extends Context.Service<
	Output,
	{
		readonly json: boolean;
		/** The start of suggested commands, such as `["deltafold", "self"]` when mounted. */
		readonly program: ReadonlyArray<string>;
		/** stdin and stderr are terminals, and neither `--json` nor `CI` is set. */
		readonly interactive: boolean;
		readonly out: Style;
		readonly err: Style;
		readonly result: (lines: string | ReadonlyArray<string>) => Effect.Effect<void>;
		/** Writes to stderr without a trailing newline. */
		readonly prompt: (text: string) => Effect.Effect<void>;
		/** Writes to stderr at any log level. */
		readonly failure: (lines: string | ReadonlyArray<string>) => Effect.Effect<void>;
		/**
		 * Writes to stderr when the minimum log level admits `level`. `--json` drops it, so
		 * stderr holds at most one error document.
		 */
		readonly diagnostic: (
			lines: string | ReadonlyArray<string>,
			level?: LogLevel.LogLevel,
		) => Effect.Effect<void>;
	}
>()(`${PackageConfig.name}/cli/Output`) {}

const isPresent = (value: Option.Option<string>) => Option.isSome(value) && value.value.length > 0;

const environment = Config.all({
	noColor: Config.option(Config.String("NO_COLOR")),
	forceColor: Config.option(Config.String("FORCE_COLOR")),
	term: Config.option(Config.String("TERM")),
	ci: Config.option(Config.String("CI")),
});

const toText = (lines: string | ReadonlyArray<string>) =>
	typeof lines === "string" ? `${lines}\n` : lines.map((line) => `${line}\n`).join("");

/**
 * Color precedence: `--no-color`, then a non-empty `NO_COLOR`, then `FORCE_COLOR` (`0` and
 * `false` mean off), then whether the stream is a terminal. `TERM=dumb` turns off rich
 * presentation and color unless color is forced.
 */
export const make = (program: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const stdio = yield* Stdio.Stdio;
		const json = yield* Json;
		const noColorFlag = yield* NoColor;
		const env = yield* Effect.orDie(environment);
		const dumb = Option.getOrUndefined(env.term) === "dumb";
		const forced = Option.match(env.forceColor, {
			onNone: () => undefined,
			onSome: (value) =>
				value.length === 0 ? undefined : value !== "0" && value.toLowerCase() !== "false",
		});
		const styleFor = (terminal: boolean) => {
			const rich = terminal && !dumb;
			const color = !json && !noColorFlag && !isPresent(env.noColor) && (forced ?? rich);

			return makeStyle(rich, color);
		};
		const stderrIsTerminal = yield* stdio.stderrIsTerminal;
		const out = styleFor(yield* stdio.stdoutIsTerminal);
		const err = styleFor(stderrIsTerminal);
		const ci = Option.match(env.ci, {
			onNone: () => false,
			onSome: (value) => value !== "" && value !== "0" && value.toLowerCase() !== "false",
		});
		const interactive = !json && !ci && stderrIsTerminal && (yield* stdio.stdinIsTerminal);

		// A closed stream, such as one piped to `head`, ends output quietly instead of failing.
		const writeText = (stream: "stdout" | "stderr", text: string) =>
			Stream.make(text).pipe(
				Stream.run(stream === "stdout" ? stdio.stdout() : stdio.stderr()),
				Effect.ignore,
			);
		const write = (stream: "stdout" | "stderr", lines: string | ReadonlyArray<string>) =>
			writeText(stream, toText(lines));

		return Output.of({
			json,
			program,
			interactive,
			out,
			err,
			result: (lines) => write("stdout", lines),
			prompt: (text) => writeText("stderr", text),
			failure: (lines) => write("stderr", lines),
			diagnostic: (lines, level = "Info") =>
				Effect.gen(function* () {
					const minimum = yield* References.MinimumLogLevel;
					if (!json && LogLevel.isGreaterThanOrEqualTo(level, minimum)) {
						yield* write("stderr", lines);
					}
				}),
		});
	});

export const stringify = (document: unknown) => JSON.stringify(document);
