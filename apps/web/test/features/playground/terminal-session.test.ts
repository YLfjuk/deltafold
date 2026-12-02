import { describe, expect, it } from "@effect/vitest";
import { Effect, Schedule } from "effect";
import type { Scope } from "effect";

import { justBashRuntime } from "@/features/playground/just-bash";
import { PlaygroundRuntime } from "@/features/playground/runtime";
import {
	interruptedExitCode,
	makeTerminalSession,
	maxLineLength,
} from "@/features/playground/terminal-session";

const workspace = new Map([["config.json", '{ "timeout": 30 }\n']]);

/** Each test needs a fresh workspace, so the tests cannot share one layer. */
const inWorkspace = <A, E>(effect: Effect.Effect<A, E, PlaygroundRuntime | Scope.Scope>) =>
	effect.pipe(
		Effect.scoped,
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(justBashRuntime(workspace)),
	);

const session = Effect.fnUntraced(function* () {
	let output = "";
	const terminal = yield* makeTerminalSession({
		write: (text) => {
			output += text;
		},
	});
	const waitFor = (text: string) =>
		Effect.suspend(() => (output.includes(text) ? Effect.void : Effect.fail("waiting"))).pipe(
			Effect.retry(Schedule.spaced("1 millis")),
			Effect.timeout("2 seconds"),
		);
	return { terminal, output: () => output, waitFor };
});

describe("terminal session", () => {
	it.live("runs a command line against the workspace", () =>
		Effect.gen(function* () {
			const { terminal, output } = yield* session();

			terminal.input("sed -i 's/30/60/' config.json && cat config.json\r");

			expect(yield* terminal.settled).toBe(0);
			expect(output()).toContain('{ "timeout": 60 }\r\n');
			const files = yield* (yield* PlaygroundRuntime).files;
			expect(files.get("config.json")).toBe('{ "timeout": 60 }\n');
		}).pipe(inWorkspace),
	);

	it.live("passes the next entered line to a (y/N) prompt", () =>
		Effect.gen(function* () {
			const { terminal, waitFor } = yield* session();

			terminal.input("confirm Apply 1 change? && echo applied\r");
			yield* waitFor("Apply 1 change? (y/N) ");
			terminal.input("y\r");

			expect(yield* terminal.settled).toBe(0);
			yield* waitFor("applied\r\n");
		}).pipe(inWorkspace),
	);

	it.live("declines on an empty answer", () =>
		Effect.gen(function* () {
			const { terminal, waitFor } = yield* session();

			terminal.input("confirm Apply?\r");
			yield* waitFor("(y/N) ");
			terminal.input("\r");

			expect(yield* terminal.settled).toBe(1);
		}).pipe(inWorkspace),
	);

	it.live("stops a waiting command on Ctrl+C with exit code 130", () =>
		Effect.gen(function* () {
			const { terminal, output, waitFor } = yield* session();

			terminal.input("confirm Apply? && echo applied\r");
			yield* waitFor("(y/N) ");
			terminal.input("\x03");

			expect(yield* terminal.settled).toBe(interruptedExitCode);
			expect(output()).toMatch(/\(y\/N\) \^C\r\n\$ $/);

			terminal.input("echo next\r");
			expect(yield* terminal.settled).toBe(0);
			yield* waitFor("next\r\n");
		}).pipe(inWorkspace),
	);

	it.live("clears the input line on Ctrl+C at the prompt", () =>
		Effect.gen(function* () {
			const { terminal, output } = yield* session();

			terminal.input("echo nothing\x03");

			expect(yield* terminal.settled).toBe(interruptedExitCode);
			expect(output()).toBe("$ echo nothing^C\r\n$ ");
		}).pipe(inWorkspace),
	);

	it.live("stops echoing input past the longest line", () =>
		Effect.gen(function* () {
			const { terminal, output } = yield* session();

			terminal.input("x".repeat(maxLineLength + 10));

			expect(output()).toBe(`$ ${"x".repeat(maxLineLength)}`);
		}).pipe(inWorkspace),
	);
});
