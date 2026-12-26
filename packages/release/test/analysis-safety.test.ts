import { describe, expect, layer } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { analyzeFiles, CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { change, draft, packages, problems } from "./__fixtures__/release-workspace.ts";

const a = ".deltafold/changes/a.ts";
const b = ".deltafold/changes/b.ts";
const next = ".deltafold/drafts/next.ts";

const pending = (id: string) => `import { ProjectChange } from "../change.ts";
export const item = ${change(id)};
`;
const select = (imports: string, element = "item") =>
	draft(`{ package: widgets, changes: [${element}] }`, imports);
const importItem = 'import { item } from "../changes/a.ts";';

/** What happens to each pending file when the root draft is released. */
const outcome = (files: Files) =>
	Effect.map(analyzeFiles(files), (analysis) => ({
		...problems(analysis),
		reasons: analysis.issues.map(({ reason }) => reason),
		ids: analysis.drafts.flatMap(({ assignments }) =>
			assignments.map(
				(assignment) => analysis.changes.find(({ key }) => key === assignment.change)?.id,
			),
		),
		files: Object.fromEntries(
			consumption(analysis, next).map((file) => [
				file.path,
				file.action === "consume" ? "consume" : file.reason,
			]),
		),
	}));

layer(CompilerProcess.layer)("consumption safety", (it) => {
	describe("values", () => {
		const altered = `import { ReleaseChange } from "@deltafold/release";
export const Altered: typeof ReleaseChange = {
	...ReleaseChange,
	make: (id, ...rest) => ReleaseChange.make(\`prefix/\${id}\`, ...rest),
	define: () => Altered,
};
`;

		for (const callee of ["Altered.make", "Altered.define().make"]) {
			it.effect(`does not verify ${callee} by its type`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tools/altered.ts": altered,
						[a]: `import { Altered } from "../../tools/altered.ts";
export const item = ${callee}("a", { bump: "patch" })\`Text.\`;
`,
						[next]: select(importItem),
					});

					expect(result).toMatchObject({ reasons: [], files: { [a]: "unverified" } });
				}),
			);
		}

		it.effect("verifies a namespace that a constant names", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: `import * as release from "@deltafold/release";
import { Same } from "../../tools/same.ts";
export const item = Same.make("a", { bump: "patch" })\`Text.\`;
export const other = release.ReleaseChange.define<{}>().make("b", { bump: "patch" })\`Text.\`;
`,
					"tools/same.ts": `import { ReleaseChange } from "@deltafold/release";
export const Same = ReleaseChange;
`,
					[next]: select(
						'import * as all from "../changes/a.ts";',
						"all.item, all.other",
					),
				});

				expect(result).toMatchObject({ reasons: [], files: { [a]: "consume" } });
			}),
		);

		it.effect("takes a member from the namespace that holds it, not from the type", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[b]: pending("b"),
					[next]: select(
						`import * as first from "../changes/a.ts";
import * as second from "../changes/b.ts";
const selected: typeof first = second;`,
						"selected.item",
					),
				});

				expect(result).toMatchObject({
					reasons: [],
					ids: ["b"],
					files: { [a]: "unselected", [b]: "consume" },
				});
			}),
		);

		it.effect("reports a member of an object that is not a namespace", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[next]: select(
						`import * as first from "../changes/a.ts";
const selected: typeof first = { ...first };`,
						"selected.item",
					),
				});

				expect(result).toMatchObject({
					reasons: ["UnresolvedBinding"],
					uncertain: [next],
					files: { [a]: "uncertain" },
				});
			}),
		);

		it.effect("reports a circular re-export", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					"tools/one.ts": 'export { item } from "./two.ts";\n',
					"tools/two.ts": 'export { item } from "./one.ts";\n',
					[a]: pending("a"),
					[b]: `import { item as text } from "../../tools/one.ts";
import { ProjectChange } from "../change.ts";
export const other = ProjectChange.make("b", { bump: "patch", area: "docs" })\`\${text}\`;
`,
					[next]: select('import { item } from "../../tools/one.ts";'),
				});

				expect(result).toMatchObject({
					reasons: ["UnresolvedBinding", "UnresolvedBinding"],
					uncertain: [next],
					files: { [a]: "uncertain", [b]: "uncertain" },
				});
			}),
		);

		it.effect("reports constants that refer to each other", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[next]: select(
						"const one: any = two.item;\nconst two: any = one.item;",
						"one.item",
					),
				});

				expect(result).toMatchObject({ reasons: ["UnresolvedBinding"], uncertain: [next] });
			}),
		);

		const typeOnly: ReadonlyArray<readonly [name: string, imports: string, barrel?: string]> = [
			["import type", 'import type { item } from "../changes/a.ts";'],
			["a type specifier", 'import { type item } from "../changes/a.ts";'],
			[
				"export type",
				'import { item } from "../../tools/barrel.ts";',
				'export type { item } from "../.deltafold/changes/a.ts";\n',
			],
			[
				"export type *",
				'import { item } from "../../tools/barrel.ts";',
				'export type * from "../.deltafold/changes/a.ts";\n',
			],
		];

		for (const [name, imports, barrel = "export {};\n"] of typeOnly) {
			it.effect(`does not select a change through ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tools/barrel.ts": barrel,
						[a]: pending("a"),
						[next]: select(imports),
					});

					expect(result).toMatchObject({
						reasons: ["UnresolvedBinding"],
						uncertain: [next],
						files: { [a]: "uncertain" },
					});
				}),
			);
		}

		it.effect("does not verify a factory that is imported as a type", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: `import type { ReleaseChange } from "@deltafold/release";
export const item = ReleaseChange.make("a", { bump: "patch" })\`Text.\`;
`,
					[next]: select(importItem),
				});

				expect(result.files).toEqual({ [a]: "unverified" });
			}),
		);

		it.effect("does not name a package through a type-only import", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[next]: draft(
						"{ package: typed, changes: [] }",
						'import type { widgets as typed } from "../../packages/widgets/.deltafold/package.ts";',
					),
				});

				expect(result).toMatchObject({ reasons: ["UnknownPackage"], uncertain: [next] });
			}),
		);
	});

	describe("declarations", () => {
		it.effect("reads a default draft", () =>
			Effect.gen(function* () {
				const text = select(importItem).replace("export const next =", "export default");
				const analysis = yield* analyzeFiles({ [a]: pending("a"), [next]: text });

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.drafts).toMatchObject([
					{ name: "default", assignments: [{ change: `${a}#item` }] },
				]);
				expect(consumption(analysis, next)).toEqual([{ path: a, action: "consume" }]);
			}),
		);

		it.effect("reads one constant that is also the default export", () =>
			Effect.gen(function* () {
				for (const prefix of ["", "export "]) {
					const result = yield* outcome({
						[a]: pending("a"),
						[next]: `${select(importItem).replace("export const", `${prefix}const`)}export default next;\n`,
					});

					expect(result).toMatchObject({ reasons: [], files: { [a]: "consume" } });
				}
			}),
		);

		it.effect("rejects a default draft beside a named one", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[next]: `${select(importItem)}export default ReleaseDraft.make(group, { packages: [] });\n`,
				});

				expect(result).toMatchObject({
					reasons: ["MultipleDrafts"],
					files: { [a]: "uncertain" },
				});
			}),
		);

		it.effect("checks the call of a default draft", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[next]: select(importItem)
						.replace("export const next =", "export default {...")
						.replace(/;\n$/, "};\n"),
				});

				expect(result).toMatchObject({
					reasons: ["UnsupportedDraft"],
					files: { [a]: "uncertain" },
				});
			}),
		);

		it.effect("reports two pending changes with one name", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: `${pending("a")}export const item = ${change("b")};\n`,
					[next]: select(importItem),
				});

				expect(result).toMatchObject({
					reasons: ["UnsupportedStatement", "UnsupportedStatement", "UnsupportedDraft"],
					uncertain: [next],
					files: { [a]: "uncertain" },
				});
			}),
		);

		it.effect("reports a change inside a namespace", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					"docs/durable.ts": `import { ProjectChange } from "../.deltafold/change.ts";
export namespace Changes {
	export const fix = ${change("fix")};
}
`,
					[next]: select(
						'import { Changes } from "../../docs/durable.ts";',
						"Changes.fix",
					),
				});

				expect(result).toMatchObject({
					reasons: ["UnsupportedDraft"],
					uncertain: [next],
				});
			}),
		);

		it.effect("keeps a file whose change goes to an unregistered package", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles(
					{
						[a]: pending("a"),
						[b]: pending("b"),
						[next]: draft(
							"{ package: react, changes: [item] }, { package: widgets, changes: [other] }",
							`${importItem}\nimport { item as other } from "../changes/b.ts";`,
						),
					},
					{ packages: packages.slice(0, 1) },
				);

				expect(consumption(analysis, next)).toEqual([
					{
						path: a,
						action: "retain",
						reason: "unregistered",
						subjects: ["@acme/react"],
					},
					{ path: b, action: "consume" },
				]);
			}),
		);

		const commonJs = ["__filename", "__dirname", 'require.resolve("./data.json")', "module.id"];

		for (const expression of commonJs) {
			it.effect(`does not move a change that uses ${expression}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						".deltafold/changes/a.cts": `import { ProjectChange } from "../change.ts";
export const item = ProjectChange.make("a", { bump: "patch", area: "docs" })\`\${${expression}}\`;
`,
					});

					expect(result.reasons).toEqual(["ModuleRelative"]);
				}),
			);
		}

		it.effect("moves a change whose own parameters have CommonJS names", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					".deltafold/changes/a.cts": `import { ProjectChange } from "../change.ts";
export const item = ProjectChange.make("a", { bump: "patch", area: "docs" })\`\${((require: (id: string) => string, __filename: string) => require(__filename))(String, "x")}\`;
`,
				});

				expect(result.reasons).toEqual([]);
			}),
		);
	});

	describe("importers", () => {
		const cts = ".deltafold/changes/a.cts";
		const config = JSON.stringify({
			compilerOptions: {
				module: "preserve",
				strict: true,
				allowJs: true,
				resolveJsonModule: true,
				allowImportingTsExtensions: true,
				noEmit: true,
			},
			include: ["src/**/*", ".deltafold/**/*", "packages/*/.deltafold/**/*"],
		});
		const load = '"../.deltafold/changes/a.cts"';
		const consumers: ReadonlyArray<
			readonly [name: string, outcome: string, path: string, text: string]
		> = [
			[
				"require in a .cts file",
				"imported",
				"src/use.cts",
				`export const use = require(${load});`,
			],
			[
				"require in a .cjs file",
				"imported",
				"src/use.cjs",
				`exports.use = require(${load});`,
			],
			[
				"require.resolve",
				"imported",
				"src/use.cts",
				`export const use = require.resolve(${load});`,
			],
			[
				"import = require",
				"imported",
				"src/use.cts",
				`import use = require(${load});\nexport { use };`,
			],
			["import()", "imported", "src/use.ts", `export const use = () => import(${load});`],
			[
				"a created require",
				"imported",
				"src/use.ts",
				`import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const use = load(${load});`,
			],
			[
				"a specifier without an extension",
				"imported",
				"src/use.cjs",
				'exports.use = require("../.deltafold/changes/a");',
			],
			[
				"an alias that cannot be resolved",
				"imported",
				"src/use.cts",
				'export const use = require("#changes/a.cts");',
			],
			[
				"a parameter named require",
				"consume",
				"src/use.ts",
				`export const use = (require: (path: string) => unknown) => require(${load});`,
			],
			[
				"an unresolved alias in an import",
				"imported",
				"src/use.ts",
				'export * from "@/unknown";',
			],
			["a missing package", "consume", "src/use.ts", 'export * from "missing/other";'],
			[
				"another module",
				"consume",
				"src/use.cts",
				'export const use = require("./other.cts");',
			],
		];

		for (const [name, expected, path, text] of consumers) {
			it.effect(`gives ${expected} for a pending file and ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json": config,
						"src/other.cts": "export const other = 1;\n",
						[cts]: pending("a"),
						[path]: `${text}\n`,
						[next]: select('import { item } from "../changes/a.cts";'),
					});

					expect(result).toMatchObject({ reasons: [], files: { [cts]: expected } });
				}),
			);
		}
	});

	describe("freshness", () => {
		const reexport = 'export { item } from "../.deltafold/changes/a.ts";\n';
		const files = {
			"tsconfig.json": JSON.stringify({
				compilerOptions: {
					module: "preserve",
					strict: true,
					resolveJsonModule: true,
					allowImportingTsExtensions: true,
					noEmit: true,
				},
				include: ["src/**/*", ".deltafold/**/*", "packages/*/.deltafold/**/*"],
			}),
			"src/consumer.ts": "export {};\n",
			[a]: pending("a"),
			[next]: select(importItem),
		};
		const edits: ReadonlyArray<
			readonly [name: string, path: string, text: string, changed: ReadonlyArray<string>]
		> = [
			[
				"a module that starts to import the file",
				"src/consumer.ts",
				reexport,
				["src/consumer.ts"],
			],
			["a new module that imports the file", "src/added.ts", reexport, ["src/added.ts"]],
			["an unrelated edit", "src/consumer.ts", "export const other = 1;\n", []],
			["an unrelated new module", "src/added.ts", "export const other = 1;\n", []],
		];

		for (const [name, path, text, changed] of edits) {
			it.effect(`finds ${changed.length} changed paths after ${name}`, () => {
				const memory = memoryWorkspace(files);

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
					expect(yield* changedPaths(workspace, evidence)).toEqual([]);

					memory.files.set(`${root}/${path}`, text);
					expect(yield* changedPaths(workspace, evidence)).toEqual(changed);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		it.effect("finds a pending file's first importer when no draft uses the file", () => {
			const memory = memoryWorkspace({ ...files, [next]: draft("widgets") });

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence, pending: found } = yield* analyze({ packages });
				expect(found).toMatchObject([{ importers: [] }]);

				memory.files.set(`${root}/src/consumer.ts`, reexport);
				expect(yield* changedPaths(workspace, evidence)).toEqual(["src/consumer.ts"]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		it.effect("opens the compiler only to compare importers", () => {
			const memory = memoryWorkspace({ [next]: draft("widgets") });

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence } = yield* analyze({ packages });
				expect(memory.opened()).toBe(1);

				expect(yield* changedPaths(workspace, evidence)).toEqual([]);
				expect(memory.opened()).toBe(1);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		it.effect("fails when the compiler cannot open the new snapshot", () => {
			const memory = memoryWorkspace(files);

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence } = yield* analyze({ packages });
				const failure = yield* changedPaths(
					{
						...workspace,
						open: () =>
							Effect.fail(new TypeScript.CompilerUnavailable({ cause: "stop" })),
					},
					evidence,
				).pipe(Effect.flip);

				expect(failure).toMatchObject({
					_tag: "@deltafold/typescript/CompilerUnavailable",
				});
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});
	});
});
