import childProcess from "node:child_process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { afterEach, beforeEach, expect, layer } from "@effect/vitest";
import { Effect, Exit } from "effect";
// Vitest hoists mocks only for `vi` imported from its own module.
import { vi } from "vite-plus/test";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";
import { fixture, listFiles } from "./__fixtures__/files.ts";

const events = vi.hoisted((): Array<string> => []);

vi.mock(import("typescript/async"), async (importOriginal) => {
	const original = await importOriginal();
	events.push("load");

	class API extends original.API {
		constructor(...args: ConstructorParameters<typeof original.API>) {
			super(...args);
			events.push("start");
		}

		override async close() {
			try {
				await super.close();
			} finally {
				events.push("close");
			}
		}
	}

	return { ...original, API };
});

const open = (path: string, text: string) =>
	Effect.gen(function* () {
		const workspace = yield* TypeScript.Workspace;
		const { snapshot, compilerPath } = yield* workspace.open([{ path, text }]);
		const project = yield* Effect.promise(() =>
			snapshot.getDefaultProjectForFile(compilerPath(path)),
		);
		const sourceFile = yield* Effect.promise(async () =>
			project?.program.getSourceFile(compilerPath(path)),
		);

		return { snapshot, text: sourceFile?.text };
	});

layer(NodeFileSystem.layer)("TypeScriptNode.layer", (it) => {
	beforeEach(() => {
		events.length = 0;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	// This test comes first, because the module loads once per test file.
	it.effect(
		"loads and starts the compiler for the first snapshot and stops it with the layer",
		() =>
			Effect.gen(function* () {
				const root = yield* fixture({
					"a.ts": "export const a = 1;\n",
					"b.jsonc": "{} // b\n",
				});
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					expect(yield* workspace.match(["*.ts"])).toEqual(["a.ts"]);
					expect(yield* workspace.read("a.ts")).toBe("export const a = 1;\n");
					expect(events).toEqual([]);

					const texts = yield* Effect.all(
						[
							Effect.scoped(open("a.ts", "export const a = 1;\n")),
							Effect.scoped(open("b.jsonc", "{} // b\n")),
						],
						{ concurrency: "unbounded" },
					);
					expect(texts.map(({ text }) => text)).toEqual([
						"export const a = 1;\n",
						"{} // b\n",
					]);
					expect(events).toEqual(["load", "start"]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(events).toEqual(["load", "start", "close"]);
				expect(yield* listFiles(root)).toHaveLength(2);
			}),
	);

	it.effect("starts no compiler when no snapshot opens", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			yield* Effect.flatMap(TypeScript.Workspace, (workspace) => workspace.read("a.ts")).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(events).toEqual([]);
		}),
	);

	it.effect("disposes a snapshot when its scope closes, before the compiler stops", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			yield* Effect.gen(function* () {
				const { snapshot } = yield* Effect.scoped(open("a.ts", ""));
				const exit = yield* Effect.promise(() =>
					snapshot.getDefaultProjectForFile(`${root}/a.ts`),
				).pipe(Effect.exit);

				expect(Exit.isFailure(exit)).toBe(true);
				expect(events).toEqual(["start"]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(events).toEqual(["start", "close"]);
		}),
	);

	it.effect("stops the compiler when the program using the layer fails", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			yield* open("a.ts", "").pipe(
				Effect.andThen(Effect.fail("stop")),
				Effect.scoped,
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
				Effect.exit,
			);

			expect(events).toEqual(["start", "close"]);
		}),
	);

	it.effect("launches the compiler once when the launch fails", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			const spawn = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
				throw new Error("launch");
			});
			yield* Effect.gen(function* () {
				for (let attempt = 0; attempt < 2; attempt++) {
					const exit = yield* Effect.exit(Effect.scoped(open("a.ts", "")));
					expect(exit).toMatchObject(
						Exit.fail({
							_tag: "@deltafold/typescript/CompilerUnavailable",
							cause: new Error("launch"),
						}),
					);
				}
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(spawn).toHaveBeenCalledTimes(1);
			expect(events).toEqual(["start", "close"]);
		}),
	);

	it.effect("opens another snapshot after one fails, in the same process", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			const spawn = vi.spyOn(childProcess, "spawn");
			const { API } = yield* Effect.promise(() => import("typescript/async"));
			vi.spyOn(API.prototype, "createSnapshot").mockRejectedValueOnce(new Error("snapshot"));
			yield* Effect.gen(function* () {
				const failed = yield* Effect.exit(Effect.scoped(open("a.ts", "")));
				expect(failed).toMatchObject(Exit.fail({ cause: new Error("snapshot") }));
				expect(yield* Effect.scoped(open("a.ts", ""))).toMatchObject({ text: "" });
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(spawn).toHaveBeenCalledTimes(1);
		}),
	);

	it.effect("keeps the program's failure when the compiler rejects cleanup", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ "a.ts": "" });
			const exit = yield* open("a.ts", "").pipe(
				// Closing the compiler disposes the snapshot again, so both cleanups reject.
				Effect.tap(({ snapshot }) =>
					Effect.sync(() =>
						vi.spyOn(snapshot, "dispose").mockRejectedValue(new Error("dispose")),
					),
				),
				Effect.andThen(Effect.fail("stop")),
				Effect.scoped,
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
				Effect.exit,
			);

			expect(exit).toEqual(Exit.fail("stop"));
			expect(events).toEqual(["start", "close"]);
		}),
	);
});
