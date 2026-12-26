import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { afterEach, expect, layer, vi } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";
import { fixture } from "./__fixtures__/files.ts";

const solution = (...paths: ReadonlyArray<string>) =>
	JSON.stringify({ files: [], references: paths.map((path) => ({ path })) });

const composite = JSON.stringify({ compilerOptions: { composite: true }, include: ["src"] });

const source = "export const a = 1;\n";

/** Opens `paths` together and returns each file's config and the messages of its errors. */
const projectsOf = (files: Readonly<Record<string, string>>, paths: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const root = yield* fixture(files);

		return yield* Effect.gen(function* () {
			const workspace = yield* TypeScript.Workspace;
			const { snapshot, compilerPath } = yield* workspace.open(
				paths.map((path) => ({ path, text: files[path] ?? "" })),
			);

			return yield* Effect.forEach(paths, (path) =>
				Effect.promise(async () => {
					const project = await snapshot.getDefaultProjectForFile(compilerPath(path));
					const errors = await project?.program.getSemanticDiagnostics(
						compilerPath(path),
					);

					return {
						config: project?.configFileName?.slice(workspace.root.length + 1),
						errors: errors?.map(({ text }) => text),
					};
				}),
			);
		}).pipe(
			Effect.scoped,
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds a workspace for its own temporary root
			Effect.provide(TypeScriptNode.layer({ root })),
		);
	});

type Layout = {
	readonly layout: string;
	readonly files: Readonly<Record<string, string>>;
	readonly path: string;
};

/** TypeScript 7.1.2 crashes on each layout when it opens the file in one request. */
const layouts: ReadonlyArray<Layout> = [
	{
		layout: "an empty config",
		files: { "tsconfig.json": '{ "files": [] }' },
		path: ".deltafold/a.ts",
	},
	{
		layout: "an empty config in the same directory",
		files: { "tsconfig.json": '{ "files": [] }' },
		path: "a.ts",
	},
	{
		layout: "a solution",
		files: {
			"tsconfig.json": solution("packages/a"),
			"packages/a/tsconfig.json": composite,
		},
		path: ".deltafold/a.ts",
	},
	{
		layout: "a solution of solutions",
		files: {
			"tsconfig.json": solution("packages"),
			"packages/tsconfig.json": solution("a"),
			"packages/a/tsconfig.json": composite,
			"packages/a/src/index.ts": source,
		},
		path: ".deltafold/a.ts",
	},
	{
		layout: "a referenced package that excludes it",
		files: {
			"tsconfig.json": solution("packages/a"),
			"packages/a/tsconfig.json": composite,
			"packages/a/src/index.ts": source,
		},
		path: "packages/a/.deltafold/a.ts",
	},
	{
		layout: "a composite package without a solution",
		files: { "packages/a/tsconfig.json": composite, "packages/a/src/index.ts": source },
		path: "packages/a/.deltafold/a.ts",
	},
	{
		layout: "an empty jsconfig.json",
		files: { "jsconfig.json": '{ "files": [] }' },
		path: ".deltafold/a.ts",
	},
];

const inferred = { config: undefined, errors: [] };

layer(NodeFileSystem.layer)("files that no config includes", (it) => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	for (const { layout, files, path } of layouts) {
		it.effect(`open in the inferred project under ${layout}`, () =>
			Effect.gen(function* () {
				expect(yield* projectsOf({ ...files, [path]: source }, [path])).toEqual([inferred]);
			}),
		);
	}

	it.effect("open as JSON and JSONC under a solution", () =>
		Effect.gen(function* () {
			const files = { "tsconfig.json": solution(), "a.json": "{}\n", "b.jsonc": "{} // b\n" };

			expect(yield* projectsOf(files, ["a.json", "b.jsonc"])).toEqual([inferred, inferred]);
		}),
	);

	it.effect("open beside included files, which keep their project's options", () =>
		Effect.gen(function* () {
			const files = {
				"tsconfig.json": solution("./tsconfig.app.json"),
				"tsconfig.app.json": JSON.stringify({
					compilerOptions: {
						composite: true,
						strict: true,
						module: "preserve",
						paths: { "~/*": ["./src/*"] },
					},
					include: ["src"],
				}),
				"node_modules/dep/package.json": '{ "name": "dep", "types": "index.d.ts" }',
				"node_modules/dep/index.d.ts": "export declare const dep: number;\n",
				"src/lib.ts": source,
				"src/app.ts":
					'import { dep } from "dep";\nimport { a } from "~/lib";\nexport const b: number = a + dep;\n',
				".deltafold/m.ts": 'import { dep } from "dep";\nexport const b: number = dep;\n',
				".deltafold/n.ts": 'import { a } from "~/lib";\nexport const b = a;\n',
			};

			expect(
				yield* projectsOf(files, ["src/app.ts", ".deltafold/m.ts", ".deltafold/n.ts"]),
			).toEqual([
				{ config: "tsconfig.app.json", errors: [] },
				inferred,
				{
					config: undefined,
					errors: [expect.stringContaining("Cannot find module '~/lib'")],
				},
			]);
		}),
	);

	it.effect("open in one request when no config needs the workaround", () =>
		Effect.gen(function* () {
			const { API } = yield* Effect.promise(() => import("typescript/async"));
			const createSnapshot = vi.spyOn(API.prototype, "createSnapshot");
			const files = { "tsconfig.json": '{ "include": ["src"] }', "src/a.ts": source };

			expect(yield* projectsOf(files, ["src/a.ts"])).toEqual([
				{ config: "tsconfig.json", errors: [] },
			]);
			expect(createSnapshot.mock.calls).toEqual([
				[{ openFiles: [expect.stringMatching(/\/src\/a\.ts$/)] }],
			]);
		}),
	);

	it.effect("release the first snapshot when opening the files fails", () =>
		Effect.gen(function* () {
			const { Snapshot } = yield* Effect.promise(() => import("typescript/async"));
			vi.spyOn(Snapshot.prototype, "update").mockRejectedValue(new Error("update"));
			const dispose = vi.spyOn(Snapshot.prototype, "dispose");
			const root = yield* fixture({ "tsconfig.json": solution(), "a.ts": "" });
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const exit = yield* Effect.exit(workspace.open([{ path: "a.ts", text: "" }]));

				expect(exit).toMatchObject(Exit.fail({ cause: new Error("update") }));
				expect(dispose).toHaveBeenCalledTimes(1);
			}).pipe(
				Effect.scoped,
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's snapshots
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);
});
