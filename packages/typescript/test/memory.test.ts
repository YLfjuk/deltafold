import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Path } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { readFiles, writeFiles } from "./__fixtures__/files.ts";
import { memoryFs } from "./__fixtures__/memory-fs.ts";

/** The workspace over memory, with a compiler that records what it opens and then fails. */
const memoryWorkspace = (root: string) => {
	const { files, layer } = memoryFs();
	const opened: Array<ReadonlyArray<TypeScript.OpenFile>> = [];
	const compiler = Layer.succeed(TypeScript.Compiler, {
		open: (requested) =>
			Effect.suspend(() => {
				opened.push(requested);

				return Effect.fail(new TypeScript.CompilerUnavailable({ cause: "stub" }));
			}),
	});

	return {
		files,
		opened,
		layer: TypeScript.layer({ root }).pipe(
			Layer.provide(Layer.mergeAll(compiler, Path.layer)),
			Layer.provideMerge(layer),
		),
	};
};

describe("TypeScript.layer", () => {
	it.effect("matches, reads, and writes files of an in-memory file system", () => {
		const root = "/workspace";
		const memory = memoryWorkspace(root);

		return Effect.gen(function* () {
			yield* writeFiles(root, {
				"src/a.ts": "\uFEFFa\n",
				"src/b.ts": "b\n",
				"node_modules/pkg/index.ts": "",
			});
			const workspace = yield* TypeScript.Workspace;
			const matched = yield* workspace.match(["**/*.ts"]);
			expect(matched).toEqual(["src/a.ts", "src/b.ts"]);
			expect(yield* workspace.realPath("src/../src/a.ts")).toBe("src/a.ts");

			yield* workspace.lock(matched);
			const expected = yield* workspace.read("src/a.ts");
			expect(expected).toBe("\uFEFFa\n");
			yield* workspace.write([{ path: "src/a.ts", expected, text: "\uFEFFA\n" }]);

			const stale = yield* workspace
				.write([
					{ path: "src/a.ts", expected: "\uFEFFA\n", text: "lost" },
					{ path: "src/b.ts", expected: "stale", text: "lost" },
				])
				.pipe(Effect.exit);
			expect(stale).toMatchObject(
				Exit.fail({
					_tag: "@deltafold/typescript/WriteFailed",
					writtenPaths: [],
					failed: { path: "src/b.ts", status: "not-written" },
					pendingPaths: ["src/a.ts"],
				}),
			);
			expect(yield* readFiles(root, matched)).toEqual({
				"src/a.ts": "\uFEFFA\n",
				"src/b.ts": "b\n",
			});
			expect([...memory.files.keys()].filter((path) => path.includes("tmp"))).toEqual([]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own file system
			Effect.provide(memory.layer),
		);
	});

	it.effect("opens snapshots through the provided compiler, by absolute path", () => {
		const memory = memoryWorkspace("/workspace");

		return Effect.gen(function* () {
			const workspace = yield* TypeScript.Workspace;
			const exit = yield* workspace
				.open([{ path: "./src/a.ts", text: "a" }])
				.pipe(Effect.exit);

			expect(exit).toMatchObject(
				Exit.fail({ _tag: "@deltafold/typescript/CompilerUnavailable", cause: "stub" }),
			);
			expect(memory.opened).toEqual([[{ path: "/workspace/src/a.ts", text: "a" }]]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own file system
			Effect.provide(memory.layer),
		);
	});

	it.effect("keeps a file system root as the workspace root", () => {
		const memory = memoryWorkspace("/");

		return Effect.gen(function* () {
			yield* writeFiles("", { "a.ts": "a\n", "src/b.ts": "b\n" });
			const workspace = yield* TypeScript.Workspace;
			expect(workspace.root).toBe("/");
			expect(workspace.absolute("a.ts")).toBe("/a.ts");
			expect(yield* workspace.match(["**/*.ts"])).toEqual(["a.ts", "src/b.ts"]);

			const expected = yield* workspace.read("a.ts");
			yield* workspace.write([{ path: "a.ts", expected, text: "A\n" }]);
			expect(yield* readFiles("", ["a.ts"])).toEqual({ "a.ts": "A\n" });

			yield* workspace.open([{ path: "a.ts", text: "A\n" }]).pipe(Effect.exit);
			expect(memory.opened).toEqual([[{ path: "/a.ts", text: "A\n" }]]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own file system
			Effect.provide(memory.layer),
		);
	});
});
