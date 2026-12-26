import type { Process } from "node:child_process";
import childProcess from "node:child_process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { afterEach, expect, layer, vi } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";
import { fixture } from "./__fixtures__/files.ts";

/**
 * Runs `act` instead of sending the first message that contains `method`, unless `act` calls
 * `send`. It returns the processes that start.
 */
const intercept = (method: string, act: (child: Process, send: () => void) => void) => {
	const spawn = childProcess.spawn.bind(childProcess);
	const children: Array<Process> = [];
	let done = false;
	vi.spyOn(childProcess, "spawn").mockImplementation((...args) => {
		const child = spawn(...args);
		const write = child.stdin.write.bind(child.stdin);
		children.push(child);
		vi.spyOn(child.stdin, "write").mockImplementation((text) => {
			if (done || !text.includes(`"method":"${method}"`)) {
				write(text);

				return;
			}

			done = true;
			act(child, () => write(text));
		});

		return child;
	});

	return children;
};

const killOn = (method: string) => intercept(method, (child) => child.kill("SIGKILL"));

const open = Effect.flatMap(TypeScript.Workspace, (workspace) =>
	workspace.open([{ path: "a.ts", text: "" }]),
);

const stopped = Exit.fail({
	_tag: "@deltafold/typescript/CompilerUnavailable",
	cause: { message: expect.stringContaining("The TypeScript compiler stopped with") },
});

const run = <A, E>(effect: Effect.Effect<A, E, TypeScript.Workspace>) =>
	Effect.gen(function* () {
		const root = yield* fixture({ "a.ts": "" });

		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test observes its own compiler process
		return yield* effect.pipe(Effect.provide(TypeScriptNode.layer({ root })));
	});

const hasExited = ({ exitCode, signalCode }: Process) => exitCode !== null || signalCode !== null;

layer(NodeFileSystem.layer)("a compiler process that dies", (it) => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	for (const method of ["initialize", "createSnapshot"]) {
		it.effect(
			`fails concurrent and later snapshots without a restart when it dies on ${method}`,
			() =>
				Effect.gen(function* () {
					const children = killOn(method);
					const [together, later] = yield* run(
						Effect.gen(function* () {
							const attempt = Effect.exit(Effect.scoped(open));

							return [
								yield* Effect.all([attempt, attempt, attempt], {
									concurrency: "unbounded",
								}),
								yield* attempt,
							] as const;
						}),
					);

					for (const exit of [...together, later]) expect(exit).toMatchObject(stopped);

					expect(children).toHaveLength(1);
				}),
		);
	}

	it.effect("fails concurrent and later snapshots when its output cannot be read", () =>
		Effect.gen(function* () {
			const cause = new Error("read");
			const children = intercept("initialize", (child) => child.stdout.destroy(cause));
			const exits = yield* run(
				Effect.gen(function* () {
					const attempt = Effect.exit(Effect.scoped(open));
					const together = yield* Effect.all([attempt, attempt], {
						concurrency: "unbounded",
					});

					return [...together, yield* attempt];
				}),
			);

			for (const exit of exits) {
				expect(exit).toMatchObject(
					Exit.fail({
						_tag: "@deltafold/typescript/CompilerUnavailable",
						cause: { message: "Could not read from the TypeScript compiler", cause },
					}),
				);
			}

			expect(children).toHaveLength(1);
			expect(children.every(hasExited)).toBe(true);
		}),
	);

	it.effect("rejects a request on an open snapshot, then closes every scope", () =>
		Effect.gen(function* () {
			killOn("getDefaultProjectForFile");
			const exit = yield* run(
				Effect.gen(function* () {
					const { snapshot, compilerPath } = yield* open;

					return yield* Effect.tryPromise({
						try: () => snapshot.getDefaultProjectForFile(compilerPath("a.ts")),
						catch: String,
					});
				}).pipe(Effect.scoped, Effect.exit),
			);

			expect(exit).toMatchObject(
				Exit.fail(expect.stringContaining("The TypeScript compiler stopped with")),
			);
		}),
	);

	it.effect("closes every scope when it dies while it releases a snapshot", () =>
		Effect.gen(function* () {
			const children = killOn("release");
			const exits = yield* run(
				Effect.all([Effect.exit(Effect.scoped(open)), Effect.exit(Effect.scoped(open))], {
					concurrency: "unbounded",
				}),
			);

			expect(exits.some(Exit.isSuccess)).toBe(true);
			expect(children).toHaveLength(1);
			expect(children.every(hasExited)).toBe(true);
		}),
	);

	it.effect("keeps the process that starts while the first open is interrupted", () =>
		Effect.gen(function* () {
			const children = intercept("none", () => {});
			yield* run(
				Effect.gen(function* () {
					const first = yield* Effect.forkChild(Effect.scoped(open), {
						startImmediately: true,
					});
					yield* Fiber.interrupt(first);
					expect(children).toHaveLength(1);

					yield* Effect.scoped(open);
				}),
			);

			expect(children).toHaveLength(1);
			expect(children.every(hasExited)).toBe(true);
		}),
	);

	it.effect("leaves no process after an interrupted open", () =>
		Effect.gen(function* () {
			const sent = yield* Deferred.make<void>();
			const children = intercept("createSnapshot", (_, send) => {
				send();
				Deferred.doneUnsafe(sent, Effect.void);
			});
			yield* run(
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(Effect.scoped(open));
					yield* Deferred.await(sent);
					yield* Fiber.interrupt(fiber);
				}),
			);

			expect(children).toHaveLength(1);
			expect(children.every(hasExited)).toBe(true);
		}),
	);

	it.effect("has exited when the layer's scope closes", () =>
		Effect.gen(function* () {
			const children = intercept("none", () => {});
			yield* run(Effect.scoped(open));

			expect(children).toHaveLength(1);
			expect(children.every(hasExited)).toBe(true);
		}),
	);
});
