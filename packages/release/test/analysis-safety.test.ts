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

const version = (id: string) =>
	`import { Version } from "deltafold";\nexport const version = Version.make("${id}", { changes: [] });\n`;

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

		it.effect("does not select a change through a namespace that exports only its type", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					"tools/barrel.ts": 'export type * from "../.deltafold/changes/a.ts";\n',
					"tools/outer.ts": 'export * from "./barrel.ts";\n',
					[a]: pending("a"),
					[next]: select('import * as api from "../../tools/outer.ts";', "api.item"),
				});

				expect(result).toMatchObject({
					reasons: ["UnresolvedBinding"],
					files: { [a]: "uncertain" },
				});
			}),
		);

		const guides: ReadonlyArray<
			readonly [name: string, imports: string, text: string, reasons: ReadonlyArray<string>]
		> = [
			[
				"a type-only import as a value",
				'import type { guide } from "../../docs/links.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a type-only export as a value",
				'import { guide } from "../../docs/types.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a type-only member as a value",
				'import * as links from "../../docs/types.ts";',
				"${links.guide}",
				["UnresolvedBinding"],
			],
			[
				"a type-only member by key",
				'import * as links from "../../docs/types.ts";',
				'${links["guide"]}',
				["UnresolvedBinding"],
			],
			[
				"a type-only member of a wrapped namespace",
				'import * as links from "../../docs/types.ts";',
				"${(links).guide}",
				["UnresolvedBinding"],
			],
			[
				"a type-only member by key of a wrapped namespace",
				'import * as links from "../../docs/types.ts";',
				'${((links as typeof links)!)[("guide")]}',
				["UnresolvedBinding"],
			],
			[
				"a member that two star exports define",
				'import * as links from "../../docs/conflict.ts";',
				"${links.guide}",
				["UnresolvedBinding"],
			],
			[
				"an import that two star exports define",
				'import { guide } from "../../docs/conflict.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a member from a draft",
				'import * as links from "../../docs/drafted.ts";',
				"${links.gone}",
				["ConsumedImport"],
			],
			[
				"the type of a member from a draft",
				'import * as links from "../../docs/drafted.ts";',
				'${"x" as string as typeof links.gone}',
				["ConsumedImport"],
			],
			[
				"a member from a draft in a nested namespace",
				'import * as docs from "../../docs/nested.ts";',
				"${docs.links.gone}",
				["ConsumedImport"],
			],
			[
				"another member of a module that exports from a draft",
				'import * as links from "../../docs/drafted.ts";',
				"${links.guide}",
				[],
			],
			[
				"a default export of a name from a draft",
				'import gone from "../../docs/default-drafted.ts";',
				"${gone}",
				["ConsumedImport"],
			],
			["a default export", 'import guide from "../../docs/default.ts";', "${guide}", []],
			[
				"a default export of a type",
				'import guide from "../../docs/default-type.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a namespace as an object",
				'import * as links from "../../docs/links.ts";',
				"${Object.keys(links).length}",
				["UnsupportedImport"],
			],
			[
				"a type-only import as a type",
				'import type { guide } from "../../docs/links.ts";',
				'${"x" as string as typeof guide}',
				[],
			],
			[
				"a member that a second export gives a value",
				'import * as links from "../../docs/both.ts";',
				"${links.guide}",
				[],
			],
			[
				"two imports of one name",
				'import { guide } from "../../docs/links.ts";\nimport { guide } from "../../docs/other.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
		];

		const later = `import { ReleaseDraft } from "@deltafold/release";
import { group } from "../../../../.deltafold/release.ts";
export const gone = "gone";
export const later = ReleaseDraft.make(group, { packages: [] });
`;

		for (const [name, imports, text, reasons] of guides) {
			it.effect(`gives ${reasons.length} issues for a change that uses ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"docs/types.ts": 'export type * from "./links.ts";\n',
						"docs/both.ts":
							'export type * from "./links.ts";\nexport * from "./links.ts";\n',
						"docs/other.ts": 'export const guide = "other";\n',
						"docs/conflict.ts":
							'export * from "./links.ts";\nexport * from "./other.ts";\n',
						"docs/drafted.ts":
							'export { gone } from "../packages/widgets/.deltafold/drafts/later.ts";\nexport * from "./links.ts";\n',
						"docs/default.ts":
							'import { guide } from "./links.ts";\nexport default guide;\n',
						"docs/default-type.ts":
							'import type { guide } from "./links.ts";\nexport default guide;\n',
						"docs/default-drafted.ts":
							'import { gone } from "../packages/widgets/.deltafold/drafts/later.ts";\nexport default gone;\n',
						"docs/nested.ts": 'export * as links from "./drafted.ts";\n',
						"packages/widgets/.deltafold/drafts/later.ts": later,
						[a]: `import { ProjectChange } from "../change.ts";
${imports}
export const item = ProjectChange.make("a", { bump: "patch", area: "docs" })\`${text}\`;
`,
						[next]: select(importItem),
					});

					expect(result.reasons).toEqual(
						reasons.length === 0 ? [] : [...reasons, "UnsupportedDraft"],
					);
					expect(result.files).toEqual({
						[a]: reasons.length === 0 ? "consume" : "uncertain",
					});
				}),
			);
		}

		it.effect("does not select a change through a name that two imports bind", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					[a]: pending("a"),
					[b]: pending("b"),
					[next]: select(`${importItem}\nimport { item } from "../changes/b.ts";`),
				});

				expect(result).toMatchObject({
					reasons: ["UnresolvedBinding"],
					files: { [a]: "uncertain", [b]: "uncertain" },
				});
			}),
		);

		it.effect("rejects an index with two imports of one name", () =>
			Effect.gen(function* () {
				const directory = "packages/widgets/.deltafold/versions";
				const result = yield* outcome({
					[`${directory}/1.ts`]: version("1"),
					[`${directory}/2.ts`]: version("2"),
					[`${directory}/index.ts`]: `import { version as a } from "./1.ts";
import { version as a } from "./2.ts";
export const versions = [a];
`,
					[a]: pending("a"),
					[next]: select(importItem),
				});

				expect(result).toMatchObject({
					reasons: ["UnsupportedIndex"],
					files: { [a]: "uncertain" },
				});
			}),
		);

		const factories: ReadonlyArray<readonly [name: string, tools: string, expected: string]> = [
			[
				"a wrapper",
				'export const make = (id: string) => Change.make("prefix/" + id);',
				"unverified",
			],
			["the public factory", "export const make = Change.make;", "consume"],
		];

		const wrapper = `import { ReleaseChange as Genuine } from "@deltafold/release";
export const ReleaseChange = {
	...Genuine,
	make: (id: string, ...rest: [{ bump: "patch" }]) => Genuine.make("prefix/" + id, ...rest),
};
`;
		const unreadable = ["UnsupportedChange", "UnsupportedDraft"];
		const barrels: ReadonlyArray<
			readonly [
				name: string,
				barrel: string,
				expected: string,
				reasons?: ReadonlyArray<string>,
			]
		> = [
			[
				"a type-only star export beside a wrapper",
				'export type * from "@deltafold/release";\nexport * from "./altered.ts";',
				"unverified",
			],
			[
				"a type-only export beside a wrapper",
				'export type { ReleaseChange } from "@deltafold/release";\nexport * from "./altered.ts";',
				"uncertain",
				unreadable,
			],
			[
				"star exports that lead to one factory",
				'export * from "@deltafold/release";\nexport * from "./again.ts";',
				"consume",
			],
		];

		for (const [name, barrel, expected, reasons = []] of barrels) {
			it.effect(`gives ${expected} for a factory behind ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tools/altered.ts": wrapper,
						"tools/again.ts": 'export { ReleaseChange } from "@deltafold/release";\n',
						"tools/barrel.ts": `${barrel}\n`,
						[a]: `import * as api from "../../tools/barrel.ts";
export const item = api.ReleaseChange.make("a", { bump: "patch" })\`Text.\`;
`,
						[next]: select(importItem),
					});

					expect(result).toMatchObject({ reasons, files: { [a]: expected } });
				}),
			);
		}

		it.effect("does not verify a wrapper behind an alias for a private module", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
							paths: { "deltafold/release": ["./packages/deltafold/local.ts"] },
						},
						include: [".deltafold/**/*"],
					}),
					"packages/deltafold/package.json": JSON.stringify({
						name: "deltafold",
						exports: { ".": "./index.ts", "./release": "./release.ts" },
					}),
					"packages/deltafold/local.ts": 'export * as Change from "./tools.ts";\n',
					"packages/deltafold/tools.ts":
						'import { Change } from "deltafold";\nexport const make = (id: string) => Change.make("prefix/" + id);\n',
					[a]: `import { Change } from "deltafold/release";
export const item = Change.make("a")\`Text.\`;
`,
					[next]: select(importItem),
				});

				expect(result.ids).toEqual(["a"]);
				expect(result.files).toEqual({ [a]: "unverified" });
			}),
		);

		it.effect("rejects an index whose version two star exports define", () =>
			Effect.gen(function* () {
				const directory = "packages/widgets/.deltafold/versions";
				const result = yield* outcome({
					[`${directory}/1.ts`]: version("1"),
					[`${directory}/2.ts`]: version("2"),
					[`${directory}/all.ts`]: 'export * from "./1.ts";\nexport * from "./2.ts";\n',
					[`${directory}/index.ts`]:
						'import { version } from "./all.ts";\nexport const versions = [version];\n',
					[a]: pending("a"),
					[next]: select(importItem),
				});

				expect(result).toMatchObject({
					reasons: ["UnsupportedIndex"],
					files: { [a]: "uncertain" },
				});
			}),
		);

		for (const [name, tools, expected] of factories) {
			it.effect(`gives ${expected} for ${name} inside a package named deltafold`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"packages/deltafold/package.json": '{ "name": "deltafold" }',
						"packages/deltafold/tools.ts": `import { Change } from "deltafold";\n${tools}\n`,
						[a]: `import { make } from "../../packages/deltafold/tools.ts";
export const item = make("a")\`Text.\`;
`,
						[next]: select(importItem),
					});

					expect(result).toMatchObject({ reasons: [], files: { [a]: expected } });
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

				expect(result).toMatchObject({
					reasons: ["UnresolvedBinding", "UnsupportedDraft"],
					files: { [a]: "uncertain" },
				});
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
					reasons: ["UnsupportedStatement", "UnsupportedStatement", "UnresolvedBinding"],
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
				"a created require with another base",
				"imported",
				"src/use.ts",
				'import { createRequire } from "node:module";\nconst load = createRequire(new URL("../package.json", import.meta.url));\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			[
				"a renamed createRequire",
				"imported",
				"src/use.ts",
				`import { createRequire as from } from "node:module";\nconst require = from(import.meta.url);\nexport const use = require(${load});`,
			],
			[
				"a created require that is called at once",
				"imported",
				"src/use.ts",
				`import * as module from "node:module";\nexport const use = module.createRequire(import.meta.url)(${load});`,
			],
			[
				"a created require from another module",
				"imported",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			[
				"an imported loader named require",
				"imported",
				"src/use.ts",
				'import { load as require } from "../tools/load.ts";\nexport const use = require("acme/active");',
			],
			[
				"an imported loader named require and a path",
				"imported",
				"src/use.ts",
				'import { load as require } from "../tools/load.ts";\nexport const use = require("./.deltafold/changes/a.cts");',
			],
			[
				"an imported loader in a constant",
				"imported",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nconst go = load;\nexport const use = go("acme/active");',
			],
			[
				"an imported loader in a namespace",
				"imported",
				"src/use.ts",
				'import * as tools from "../tools/index.ts";\nexport const use = tools.load("acme/active");',
			],
			[
				"a required loader",
				"imported",
				"src/use.cts",
				'const { load } = require("../tools/load");\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			[
				"a parameter named require beside another import",
				"consume",
				"src/use.ts",
				`import { other } from "./other.cts";\nexport const use = (require: (path: string) => unknown) => [other, require(${load})];`,
			],
			[
				"a renamed require",
				"imported",
				"src/use.cts",
				`const load = require;\nexport const use = load(${load});`,
			],
			[
				"a package's own export",
				"imported",
				"src/use.cts",
				'export const use = require("acme/active");',
			],
			[
				"a package's own export pattern",
				"imported",
				"src/use.cts",
				'export const use = require("acme/files/a");',
			],
			[
				"another export of the package",
				"consume",
				"src/use.cts",
				'export const use = require("acme/other");',
			],
			[
				"a function that loads nothing",
				"consume",
				"src/use.ts",
				`const print = (path: string) => path;\nexport const use = print(${load});`,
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

		const manifest = JSON.stringify({
			name: "acme",
			exports: {
				"./active": { types: "./src/other.cts", default: "./.deltafold/changes/a.cts" },
				"./files/*": "./.deltafold/changes/*.cts",
				"./other": "./src/other.cts",
			},
		});

		for (const [name, expected, path, text] of consumers) {
			it.effect(`gives ${expected} for a pending file and ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json": config,
						"package.json": manifest,
						"src/other.cts": "export const other = 1;\n",
						"tools/index.ts": 'export * from "./load.ts";\n',
						"tools/load.ts":
							'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("../package.json", import.meta.url));\n',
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
			"package.json": JSON.stringify({
				name: "acme",
				exports: { "./active": "./.deltafold/changes/a.ts" },
			}),
			"src/consumer.ts": "export {};\n",
			"tools/load.ts":
				'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
			"tools/outer.ts": 'export * from "./inner.ts";\n',
			"tools/inner.ts": 'export * from "@deltafold/release";\n',
			[a]: `import { ReleaseChange } from "../../tools/outer.ts";
export const item = ReleaseChange.make("a", { bump: "patch" })\`Text.\`;
`,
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
			[
				"a new module that requires the file through its package",
				"src/added.cts",
				'export const use = require("acme/active");\n',
				["src/added.cts"],
			],
			[
				"a new module that requires the file from another directory",
				"src/added.ts",
				'import { createRequire } from "node:module";\nconst load = createRequire(new URL("../package.json", import.meta.url));\nexport const use = load("./.deltafold/changes/a.ts");\n',
				["src/added.ts"],
			],
			[
				"a new module with an imported loader named require",
				"src/added.ts",
				'import { load as require } from "../tools/load.ts";\nexport const use = require("acme/active");\n',
				["src/added.ts"],
			],
			[
				"an edit of a module between two star exports",
				"tools/inner.ts",
				"export const ReleaseChange = {};\n",
				["tools/inner.ts"],
			],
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
