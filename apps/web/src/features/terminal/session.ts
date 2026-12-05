import { Cause, Effect, Exit, Fiber, FiberSet, Queue } from "effect";
import type { Scope } from "effect";

import { WorkspaceRuntime } from "@/features/workspace";
import type { Terminal } from "@/features/workspace";

/** Exit code of a command stopped with Ctrl+C, as in bash: 128 + SIGINT. */
export const interruptedExitCode = 130;

export type TerminalSession = {
	/** Takes raw terminal input, such as keystrokes or pasted text. */
	readonly input: (data: string) => void;
	/** Waits until no command runs and returns the exit code of the last one. */
	readonly settled: Effect.Effect<number>;
};

type Options = {
	readonly write: (text: string) => void;
	readonly prompt?: string;
	/** Called after each command exits, for example to show the files it changed. */
	readonly onExit?: (exitCode: number) => void;
};

function exitCodeOf(exit: Exit.Exit<number, unknown>): number {
	if (Exit.isSuccess(exit)) return exit.value;

	if (Cause.hasInterruptsOnly(exit.cause)) return interruptedExitCode;

	return 1;
}

const graphemes = new Intl.Segmenter();

/** Longest input line the terminal accepts. Longer pastes are cut off. */
export const maxLineLength = 4096;

/**
 * Echoes and edits the terminal's input line and runs each entered line through
 * {@link WorkspaceRuntime}. While a command runs, entered lines go to that command, and
 * Ctrl+C interrupts it.
 */
export const makeTerminalSession = Effect.fnUntraced(function* (
	options: Options,
): Effect.fn.Return<TerminalSession, never, WorkspaceRuntime | Scope.Scope> {
	const { write, prompt = "$ ", onExit } = options;

	const runtime = yield* WorkspaceRuntime;
	const runFork = yield* FiberSet.makeRuntime<never, number>();
	const lines = yield* Queue.unbounded<string>();

	let line = "";
	let lastExitCode = 0;
	let running: Fiber.Fiber<number> | undefined;

	const terminal: Terminal = {
		write: (text) => Effect.sync(() => write(text)),
		readLine: Queue.take(lines),
	};

	const start = (command: string) => {
		const fiber = runFork(
			runtime.run(command, terminal).pipe(
				Effect.catch((error) =>
					terminal.write(`\x1b[31m${error.message}\x1b[0m\r\n`).pipe(Effect.as(1)),
				),
				Effect.onExit((exit) =>
					Queue.clear(lines).pipe(
						Effect.andThen(
							Effect.sync(() => {
								lastExitCode = exitCodeOf(exit);
								running = undefined;
								write(prompt);
								onExit?.(lastExitCode);
							}),
						),
					),
				),
			),
		);

		// A command that fails synchronously has already exited by this point.
		if (fiber.pollUnsafe() === undefined) running = fiber;
	};

	const submit = () => {
		const entered = line;
		line = "";
		write("\r\n");

		if (running !== undefined) {
			Queue.offerUnsafe(lines, entered);
			return;
		}

		if (entered.trim() === "") {
			write(prompt);
			return;
		}

		start(entered);
	};

	const interrupt = () => {
		line = "";
		write("^C\r\n");

		if (running !== undefined) {
			running.interruptUnsafe();
			return;
		}

		lastExitCode = interruptedExitCode;
		write(prompt);
	};

	const erase = () => {
		const last = Array.from(graphemes.segment(line)).at(-1);

		if (last === undefined) return;

		line = line.slice(0, last.index);
		write("\b \b");
	};

	const input = (data: string) => {
		// Arrow keys and other escape sequences are not supported yet.
		if (data.startsWith("\x1b")) return;

		for (const character of data) {
			switch (character) {
				case "\x03":
					interrupt();
					break;
				case "\r":
					submit();
					break;
				case "\x7f":
				case "\b":
					erase();
					break;
				default:
					if (character >= " " && line.length < maxLineLength) {
						line += character;
						write(character);
					}
			}
		}
	};

	write(prompt);

	return {
		input,
		settled: Effect.suspend(() =>
			running === undefined ? Effect.void : Fiber.await(running).pipe(Effect.asVoid),
		).pipe(Effect.map(() => lastExitCode)),
	};
});
