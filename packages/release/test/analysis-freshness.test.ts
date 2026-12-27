import { describe, expect, layer } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { analyzeFiles, CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import {
	a,
	conditions,
	direct,
	dualPackage,
	files,
	importItem,
	libPackage,
	next,
	outcome,
	pending,
	select,
	siblingPackage,
} from "./__fixtures__/consumption.ts";
import { draft, linkTo, packages } from "./__fixtures__/release-workspace.ts";

const formatter = (map: object, release = "1.0.0") =>
	JSON.stringify({ name: "formatter", version: release, exports: map });

const linkedConfig =
	'{ "compilerOptions": { "module": "preserve", "allowImportingTsExtensions": true, "noEmit": true, "preserveSymlinks": true } }';

layer(CompilerProcess.layer)("consumption safety", (it) => {
	describe("freshness", () => {
		const reexport = 'export { item } from "../.deltafold/changes/a.ts";\n';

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
				"a new module with a parenthesized specifier",
				"src/added.cts",
				'export const use = require(("acme/active"));\n',
				["src/added.cts"],
			],
			[
				"a new module with a loader from a chain of modules",
				"src/added.ts",
				'import { read } from "../tools/alias.ts";\nexport const use = read("acme/active");\n',
				["src/added.ts"],
			],
			[
				"an edit of a helper's own helper",
				"docs/words.ts",
				'import "../.deltafold/drafts/next.ts";\nexport const word = "word";\n',
				["docs/words.ts"],
			],
			["an edit of a module that no helper loads", "docs/links.ts", "export {};\n", []],
			[
				"a new module that takes over a factory's import",
				"tools/api.ts",
				"export const ReleaseChange = {};\n",
				["tools/api.ts"],
			],
			[
				"a new module that takes over a helper's import",
				"docs/more.ts",
				'export const more = "other";\n',
				["docs/more.ts"],
			],
			[
				"a new file that takes over a helper's require",
				"docs/child.cts",
				'require("../.deltafold/drafts/next.ts");\n',
				["docs/child.cts"],
			],
			[
				"an edit of a file that a helper requires",
				"docs/child/index.cjs",
				'require("../../.deltafold/drafts/next.ts");\n',
				["docs/child/index.cjs"],
			],
			[
				"a new module that takes over a package's import",
				"packages/widgets/.deltafold/names.ts",
				'export const name = "other";\n',
				["packages/widgets/.deltafold/names.ts"],
			],
			[
				"an edit of the code behind declarations",
				"docs/text.js",
				'import "../.deltafold/drafts/next.ts";\n',
				["docs/text.js"],
			],
			[
				"a manifest edit that moves only the code behind declarations",
				"package.json",
				JSON.stringify({
					name: "acme",
					exports: {
						"./active": "./.deltafold/changes/a.ts",
						"./text": {
							types: "./docs/text.d.ts",
							default: "./.deltafold/drafts/next.ts",
						},
					},
				}),
				[next, "docs/helper.ts", "package.json"],
			],
			[
				"a manifest edit that moves another package's export",
				"packages/react/package.json",
				siblingPackage("./unsafe.cjs"),
				["packages/react/package.json", "packages/react/unsafe.cjs"],
			],
			[
				"an edit of a file that another package exports",
				"packages/react/safe.cjs",
				'require("../../.deltafold/drafts/next.ts");\n',
				["packages/react/safe.cjs"],
			],
			[
				"a second package with the name that a helper requires",
				"packages/copy/package.json",
				siblingPackage("../react/unsafe.cjs"),
				// Node rejects a target above the package, so the helper no longer loads either.
				["docs/helper.ts", "packages/copy/package.json", "packages/react/unsafe.cjs"],
			],
			[
				"an installed package that takes over a helper's require",
				"node_modules/@acme/react/package.json",
				siblingPackage("./published.cjs"),
				["node_modules/@acme/react/package.json"],
			],
			[
				"an edit of the file that a directory's manifest names",
				"docs/entry/active.cjs",
				'require("../../.deltafold/drafts/next.ts");\n',
				["docs/entry/active.cjs"],
			],
			[
				"a manifest edit that points a directory at the file",
				"scripts/child/package.json",
				'{ "main": "../../.deltafold/changes/a.ts" }',
				["scripts/child/package.json", "src/directory.cts"],
			],
			[
				"a manifest edit that selects another index",
				"docs/dual/package.json",
				'{ "main": "./index.cjs" }',
				["docs/dual/package.json"],
			],
			[
				"a manifest edit that swaps the targets of two conditions",
				"packages/dual/package.json",
				dualPackage(conditions("two", "one")),
				["packages/dual/package.json"],
			],
			[
				"a manifest edit that swaps the targets of a name and a wildcard",
				"packages/ranked/package.json",
				'{ "name": "ranked", "exports": { "./*": "./one.cjs", "./guide": "./two.cjs" } }',
				["packages/ranked/package.json"],
			],
			[
				"an edit of a hidden file and a loader from another directory",
				"tools/.private/use.cjs",
				'require("../../.deltafold/changes/a.ts");\n',
				["tools/.private/use.cjs"],
			],
			[
				"a durable edit of a hidden file that a helper loads",
				"tools/.shared/use.cjs",
				"exports.shared = 2;\n",
				["tools/.shared/use.cjs"],
			],
			...["tools/.shared/helper", "tools/visible"].map(
				(directory) =>
					[
						`a manifest edit that selects another file of ${directory}`,
						`${directory}/package.json`,
						'{ "main": "./index.cjs" }',
						[`${directory}/package.json`],
					] as const,
			),
			[
				"a manifest edit that points a hidden directory at the file",
				"tools/.shared/helper/package.json",
				'{ "main": "../../../.deltafold/changes/a.ts" }',
				[a, "tools/.shared/helper/package.json"],
			],
			[
				"a durable edit of a file that a constant names through a manifest",
				"docs/run.cjs",
				"exports.guide = 2;\n",
				["docs/run.cjs"],
			],
			[
				"a manifest edit that moves the entry from main to exports",
				"packages/entry/package.json",
				'{ "name": "entry", "exports": { ".": "./run.cjs" } }',
				["packages/entry/package.json"],
			],
			[
				"a manifest edit that only reorders names",
				"packages/ranked/package.json",
				'{ "name": "ranked", "exports": { "./*": "./two.cjs", "./guide": "./one.cjs" } }',
				[],
			],
			[
				"a manifest edit that changes only the version",
				"packages/dual/package.json",
				dualPackage(conditions("one", "two"), "2"),
				[],
			],
			[
				"an edit of a hidden file that a module requires",
				".private/use.cjs",
				'require("../.deltafold/changes/a.ts");\n',
				[".private/use.cjs"],
			],
			[
				"a new import with a query",
				"src/added.ts",
				'import "../.deltafold/changes/a.ts?rev=1";\n',
				["src/added.ts"],
			],
			[
				"a new script in a managed directory",
				".deltafold/tools/package.json",
				'{ "scripts": { "inspect": "node ../drafts/next.ts" } }',
				[".deltafold/tools/package.json"],
			],
			["a new unrelated package", "tools/other/package.json", '{ "name": "other" }', []],
			[
				"an edit of a module between two star exports",
				"tools/inner.ts",
				"export const ReleaseChange = {};\n",
				["tools/inner.ts"],
			],
			[
				"a new file outside every project that requires the file",
				"scripts/added.cjs",
				'require("../.deltafold/changes/a.ts");\n',
				["scripts/added.cjs"],
			],
			[
				"a new string that names the file",
				"scripts/added.mjs",
				'load("./.deltafold/changes/a.ts");\n',
				["scripts/added.mjs"],
			],
			[
				"a new string that names the draft",
				"scripts/added.mjs",
				'load("./.deltafold/drafts/next.ts");\n',
				["scripts/added.mjs"],
			],
			[
				"an edit beside a string that names the file",
				"scripts/named.mjs",
				'load("./.deltafold/changes/a.ts");\nload("other");\n',
				[],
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

		for (const [name, id, path, text, changed] of [
			[
				"finds a build that adds the missing entry of a directory",
				"a",
				"docs/child/dist/index.js",
				"exports.child = 1;\n",
				["docs/child/dist/index.js"],
			],
			[
				"finds a manifest that selects another missing entry of a directory",
				"a",
				"docs/child/package.json",
				'{ "main": "./build/index.js" }',
				["docs/child/package.json"],
			],
			[
				"finds an edit of the entry of a helper's own directory",
				"a",
				"docs/dist/index.js",
				"exports.docs = 2;\n",
				["docs/dist/index.js"],
			],
			[
				"ignores a package directory with the name of a change",
				"citrus",
				"tools/citrus/package.json",
				'{ "name": "@acme/citrus", "main": "./b.cjs" }',
				[],
			],
		] as const) {
			it.effect(name, () => {
				const memory = memoryWorkspace({
					"docs/helper.cts":
						'const load = require;\nload(".");\nexport const title = load("./child");\n',
					"docs/child/package.json": '{ "main": "./dist/index.js" }',
					"docs/package.json": '{ "main": "./dist/index.js" }',
					"docs/dist/index.js": "exports.docs = 1;\n",
					"tools/citrus/package.json": '{ "name": "@acme/citrus", "main": "./a.cjs" }',
					"tools/citrus/a.cjs": "exports.a = 1;\n",
					"tools/citrus/b.cjs": "exports.b = 1;\n",
					[a]: `import { title } from "../../docs/helper.cts";\n${pending(id).replace("`Text.`", "`${title}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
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

		for (const [name, more, path, text] of [
			[
				"the name of a package",
				{
					"packages/widgets/name.ts": 'export const name = "@acme/widgets";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../name.ts";
export const widgets = Package.make(name, {});
`,
				},
				"packages/widgets/name.ts",
				'export const name = "@acme/react";\n',
			],
			[
				"the packages around an alias",
				{
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							resolveJsonModule: true,
							allowImportingTsExtensions: true,
							noEmit: true,
							paths: { name: ["./tools/name.ts"] },
						},
						include: [".deltafold/**/*"],
					}),
					"tools/name.ts": 'export const name = "@acme/widgets";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "name";
export const widgets = Package.make(name, {});
`,
				},
				"node_modules/name/package.json",
				'{ "name": "name", "exports": "./index.js" }',
			],
			[
				"a build beside the source of a factory",
				{
					"packages/widgets/name.ts": 'export const name = "@acme/widgets";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../name.js";
export const widgets = Package.make(name, {});
`,
				},
				"packages/widgets/name.js",
				'export const name = "@acme/react";\n',
			],
			[
				"the installed entry of a factory",
				{ "node_modules/deltafold/browser.js": "export {};\n" },
				"node_modules/deltafold/package.json",
				JSON.stringify({
					name: "deltafold",
					type: "module",
					exports: { ".": { browser: "./browser.js", default: "./index.js" } },
				}),
			],
			[
				"the kind of an installed entry",
				{
					"node_modules/deltafold/package.json": JSON.stringify({
						name: "deltafold",
						version: "1.0.0",
						type: "module",
						main: "./index.js",
					}),
				},
				"node_modules/deltafold/package.json",
				JSON.stringify({
					name: "deltafold",
					type: "module",
					exports: { ".": "./index.js" },
				}),
			],
			[
				"the installed entry of a draft",
				{},
				"node_modules/@deltafold/release/package.json",
				JSON.stringify({
					name: "@deltafold/release",
					type: "module",
					exports: { ".": { source: "./src/index.ts", default: "./index.js" } },
				}),
			],
		] as const) {
			it.effect(`finds an edit of ${name}`, () => {
				const memory = memoryWorkspace({
					...more,
					[a]: 'import { Change } from "deltafold";\nexport const item = Change.make("a")`Text.`;\n',
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					const manifest = "node_modules/deltafold/package.json";
					const installed = memory.files.get(`${root}/${manifest}`) ?? "";
					memory.files.set(
						`${root}/${manifest}`,
						installed.replace('"version":"1.0.0"', '"version":"1.0.1"'),
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					memory.files.set(`${root}/${path}`, text);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([path]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		it.effect("does not verify a package with a nearer directory that has no manifest", () => {
			const nearer = ".deltafold/node_modules/deltafold";
			const memory = memoryWorkspace({
				[a]: direct("deltafold")("a"),
				[next]: select(importItem),
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

				memory.files.set(`${root}/${nearer}/index.js`, "export {};\n");
				expect(yield* changedPaths(workspace, before.evidence)).toEqual([
					`${nearer}/package.json`,
				]);
				expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
					{ action: "retain", reason: "unverified" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		it.effect("follows a file of an installed package whose manifest is a link", () => {
			const run = ".hidden/jobs/run.cjs";
			const memory = memoryWorkspace({
				[a]: pending("a"),
				[next]: select(importItem),
				"tools/use.cjs": 'require("jobs");\n',
				"packages/shared/package.json": '{ "name": "shared", "exports": "./run.cjs" }',
				"packages/shared/run.cjs": "exports.run = 1;\n",
				"node_modules/jobs/package.json": linkTo("packages/shared/package.json"),
				"node_modules/jobs/run.cjs": linkTo(run),
				[run]: "exports.run = 1;\n",
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

				memory.files.set(`${root}/${run}`, 'require("../../.deltafold/drafts/next.ts");\n');
				expect(yield* changedPaths(workspace, before.evidence)).toEqual([run]);
				expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
					{ action: "retain", reason: "draft-in-use" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		for (const specifier of ["jobs", "jobs.json"]) {
			it.effect(`follows ${specifier} to a JSON file without a package`, () => {
				const run = ".hidden/jobset/jobs.json";
				const memory = memoryWorkspace({
					[a]: pending("a"),
					[next]: select(importItem),
					"tools/use.cjs": `const config = require("${specifier}");\nrequire(config.draft);\n`,
					"tools/node_modules/jobs.json": linkTo(run),
					[run]: '{ "draft": "./other.cjs" }',
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

					memory.files.set(
						`${root}/${run}`,
						'{ "draft": "../.deltafold/drafts/next.ts" }',
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([
						run,
						"tools/use.cjs",
					]);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: "retain", reason: "draft-in-use" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, code, imported, text, reasons] of [
			["a value", 'export const guide = "text";', "{ guide }", "${guide}", []],
			[
				"a member of the module",
				'export const guide = "text";',
				"* as names",
				"${names.guide}",
				[],
			],
			[
				"a name without a value",
				"export declare const guide: string;",
				"{ guide }",
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a value beside a missing import",
				'import "missing-runtime";\nexport const guide = "text";',
				"{ guide }",
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"the whole module",
				'export const guide = "text";',
				"* as names",
				"${Object.keys(names).join()}",
				["UnsupportedImport"],
			],
			[
				"a type from a pending file",
				'export type { Text } from "./.deltafold/changes/b.ts";',
				"type { Text }",
				'${"text" satisfies Text}',
				["ConsumedImport", "UnsupportedStatement"],
			],
		] as const) {
			it.effect(`reads ${name} from a linked package by its real path`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"packages/widgets/package.json":
							'{ "name": "@acme/widgets", "exports": "./index.ts" }',
						"packages/widgets/index.ts": `${code}\n`,
						"node_modules/@acme/widgets/package.json": linkTo(
							"packages/widgets/package.json",
						),
						"node_modules/@acme/widgets/index.ts": linkTo("packages/widgets/index.ts"),
						[a]: `import ${imported} from "@acme/widgets";\n${pending("a").replace("`Text.`", `\`${text}\``)}`,
						...(code.includes("b.ts") && {
							"packages/widgets/.deltafold/changes/b.ts": `export type Text = string;\n${pending("b").replace("../", "../../../../.deltafold/")}`,
							"node_modules/@acme/widgets/.deltafold/changes/b.ts": linkTo(
								"packages/widgets/.deltafold/changes/b.ts",
							),
						}),
						[next]: select(importItem),
					});

					expect(
						result.reasons.filter((reason) => reason !== "UnsupportedDraft"),
					).toEqual(reasons);
				}),
			);
		}

		it.effect("gives a helper from a linked package the path of its real file", () =>
			Effect.gen(function* () {
				const { changes } = yield* analyzeFiles({
					"packages/names/package.json": '{ "name": "names", "exports": "./index.ts" }',
					"packages/names/index.ts": 'export const guide = "text";\n',
					"node_modules/names/package.json": linkTo("packages/names/package.json"),
					"node_modules/names/index.ts": linkTo("packages/names/index.ts"),
					[a]: `import { guide } from "names";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				expect(
					changes.flatMap(({ source }) =>
						"imports" in source ? source.imports.map(({ target }) => target) : [],
					),
				).toContainEqual({ kind: "package", path: "packages/names/index.ts" });
			}),
		);

		for (const [name, home, reasons, specifier] of [
			["only beside the link", ".deltafold/node_modules", ["UnresolvedBinding"], "values"],
			["beside both paths", "node_modules", [], "values"],
			["in its own package", ".deltafold/node_modules", [], "names/guide"],
		] as const) {
			it.effect(`checks a linked helper with a dependency ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json":
							'{ "compilerOptions": { "module": "preserve", "allowImportingTsExtensions": true, "noEmit": true, "preserveSymlinks": true } }',
						"packages/names/package.json":
							'{ "name": "names", "exports": { ".": "./index.ts", "./guide": "./guide.ts" } }',
						"packages/names/index.ts": `export { guide } from "${specifier}";\n`,
						"packages/names/guide.ts": 'export const guide = "text";\n',
						"packages/values/package.json":
							'{ "name": "values", "exports": "./index.ts" }',
						"packages/values/index.ts": 'export const guide = "text";\n',
						".deltafold/node_modules/names/package.json": linkTo(
							"packages/names/package.json",
						),
						".deltafold/node_modules/names/index.ts": linkTo("packages/names/index.ts"),
						".deltafold/node_modules/names/guide.ts": linkTo("packages/names/guide.ts"),
						[`${home}/values/package.json`]: linkTo("packages/values/package.json"),
						[`${home}/values/index.ts`]: linkTo("packages/values/index.ts"),
						[a]: `import { guide } from "names";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					expect(
						result.reasons.filter((reason) => reason !== "UnsupportedDraft"),
					).toEqual(reasons);
				}),
			);
		}

		for (const [name, more, reasons] of [
			["only beside the link", { "setup.ts": "export {};\n" }, ["UnresolvedBinding"]],
			[
				"beside both paths",
				{ "setup.ts": "export {};\n", "vendor/setup.ts": "export {};\n" },
				[],
			],
			["only beside the real path", { "vendor/setup.ts": "export {};\n" }, []],
		] as const) {
			it.effect(`checks a linked helper with a relative import ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json": linkedConfig,
						"vendor/deep/names/package.json":
							'{ "name": "names", "exports": "./index.ts" }',
						"vendor/deep/names/index.ts":
							'import "../../setup.ts";\nexport const guide = "text";\n',
						"node_modules/names/package.json": linkTo("vendor/deep/names/package.json"),
						"node_modules/names/index.ts": linkTo("vendor/deep/names/index.ts"),
						[a]: `import { guide } from "names";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
						...more,
					});

					expect(
						result.reasons.filter((reason) => reason !== "UnsupportedDraft"),
					).toEqual(reasons);
				}),
			);
		}

		for (const [name, directory] of [
			["beside the link", "node_modules/names"],
			["beside the real path", "packages/names"],
		] as const) {
			it.effect(`finds new JavaScript ${name} of a module`, () => {
				const memory = memoryWorkspace({
					"tsconfig.json": linkedConfig,
					"packages/names/package.json": '{ "name": "names", "exports": "./index.ts" }',
					"packages/names/index.ts": 'export { name } from "./other.js";\n',
					"packages/names/other.ts": 'export const name = "@acme/widgets";\n',
					...Object.fromEntries(
						["package.json", "index.ts", "other.ts"].map((file) => [
							`node_modules/names/${file}`,
							linkTo(`packages/names/${file}`),
						]),
					),
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "names";
export const widgets = Package.make(name, {});
`,
					[a]: pending("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

					memory.files.set(`${root}/${directory}/unrelated.js`, "export {};\n");
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					memory.files.set(
						`${root}/${directory}/other.js`,
						'export const name = "@acme/react";\n',
					);
					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: "retain", reason: "unverified" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, types] of [
			["with separate types", { "index.d.ts": "export {};\n" }],
			[
				"with a separate declared module",
				{ "index.d.ts": 'declare module "missing-runtime" {}\n' },
			],
			["without types", {}],
		] as const) {
			it.effect(`finds that the code of a package ${name} is gone`, () => {
				const code = "node_modules/missing-runtime/index.js";
				const memory = memoryWorkspace({
					"docs/helper.ts": 'import "missing-runtime";\nexport const guide = "text";\n',
					[code]: "exports.run = 1;\n",
					"node_modules/missing-runtime/readme.md": "Text.\n",
					...Object.fromEntries(
						Object.entries(types).map(([file, text]) => [
							`node_modules/@types/missing-runtime/${file}`,
							text,
						]),
					),
					[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(before.issues).toEqual([]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					memory.files.delete(`${root}/${code}`);
					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					const { issues } = yield* analyze({ packages });
					expect(issues.map(({ reason }) => reason)).toContain("UnresolvedBinding");
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		const linkTarget = "./tools/node_modules/names/index.ts";

		const realTarget = "./packages/names/index.ts";

		for (const [name, targets, expected] of [
			["the link and another file", [linkTarget, "./tools/wrapper.ts"], "retain"],
			["the real file and another one", [realTarget, "./tools/wrapper.ts"], "retain"],
			["another file and the link", ["./tools/missing.ts", linkTarget], "retain"],
			["a directory and another file", ["./packages/names", "./tools/wrapper.ts"], "retain"],
			["the link without its extension", [linkTarget.replace(".ts", "")], "retain"],
			["the link", [linkTarget], "consume"],
			["the real file", [realTarget], "consume"],
			["no file", ["./tools/missing.ts", "./tools/other.ts"], "consume"],
			["a missing file with the name of a directory", ["./packages/names.ts"], "consume"],
		] as const) {
			it.effect(`gives ${expected} for a name that paths maps to ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json": JSON.stringify({
							compilerOptions: {
								module: "preserve",
								allowImportingTsExtensions: true,
								noEmit: true,
								preserveSymlinks: true,
								paths: { names: targets },
							},
							include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
						}),
						"packages/names/package.json":
							'{ "name": "names", "main": "./index.ts", "exports": "./index.ts" }',
						"packages/names/index.ts": 'export const name = "@acme/widgets";\n',
						"tools/node_modules/names/package.json": linkTo(
							"packages/names/package.json",
						),
						"tools/node_modules/names/index.ts": linkTo("packages/names/index.ts"),
						"tools/use.ts": 'export { name } from "names";\n',
						"tools/wrapper.ts": 'export const name = "@acme/react";\n',
						"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
						[a]: pending("a"),
						[next]: select(importItem),
					});

					expect(result.files).toEqual({
						[a]: expected === "consume" ? expected : "unverified",
					});
				}),
			);
		}

		for (const [form, write, config] of [
			["an absolute", (path: string) => `${root}/${path}`, "tsconfig.json"],
			["a templated", (path: string) => `\${configDir}/${path}`, "tsconfig.json"],
			[
				"a backslashed",
				(path: string) => `.\\${path.replaceAll("/", "\\")}`,
				"tsconfig.json",
			],
			["an inherited", (path: string) => `../${path}`, "config/base.json"],
			["an inherited absolute", (path: string) => `${root}/${path}`, "config/base.json"],
		] as const) {
			const link = "tools/node_modules/names/index.ts";

			for (const [name, targets, expected] of [
				["a link", [link], "consume"],
				["a link and another file", [link, "tools/wrapper.ts"], "retain"],
				["a link without its extension", [link.replace(".ts", "")], "retain"],
			] as const) {
				it.effect(`gives ${expected} for ${form} path to ${name}`, () =>
					Effect.gen(function* () {
						const compilerOptions = {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
							preserveSymlinks: true,
							paths: { names: targets.map(write) },
						};
						const result = yield* outcome({
							"tsconfig.json": JSON.stringify({
								include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
								...(config === "tsconfig.json"
									? { compilerOptions }
									: { extends: `./${config}` }),
							}),
							...(config === "tsconfig.json"
								? {}
								: { [config]: JSON.stringify({ compilerOptions }) }),
							"packages/names/package.json":
								'{ "name": "names", "exports": "./index.ts" }',
							"packages/names/index.ts": 'export const name = "@acme/widgets";\n',
							"tools/node_modules/names/package.json": linkTo(
								"packages/names/package.json",
							),
							[link]: linkTo("packages/names/index.ts"),
							"tools/use.ts": 'export { name } from "names";\n',
							"tools/wrapper.ts": 'export const name = "@acme/react";\n',
							"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
							[a]: pending("a"),
							[next]: select(importItem),
						});

						expect(result.files).toEqual({
							[a]: expected === "consume" ? expected : "unverified",
						});
					}),
				);
			}
		}

		for (const [name, paths, reasons] of [
			["the file", ["../packages/names/index.js"], []],
			["a missing file", ["../packages/names/other.js"], ["UnresolvedBinding"]],
		] as const) {
			it.effect(`checks a manifest when an inherited paths maps the name to ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json":
							'{ "extends": "./config/base.json", "include": [".deltafold/**/*"] }',
						"config/base.json": JSON.stringify({
							compilerOptions: {
								module: "preserve",
								allowJs: true,
								paths: { names: paths },
							},
						}),
						"packages/names/package.json": JSON.stringify({
							name: "names",
							exports: { import: "./index.js", default: "./gone.js" },
						}),
						"packages/names/index.js": 'export const guide = "text";\n',
						"node_modules/names/package.json": linkTo("packages/names/package.json"),
						"node_modules/names/index.js": linkTo("packages/names/index.js"),
						"docs/helper.ts": 'export { guide } from "names";\n',
						[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					expect(
						result.reasons.filter((reason) => reason !== "UnsupportedDraft"),
					).toEqual(reasons);
				}),
			);
		}

		for (const [name, area, path] of [
			["a root draft", ".deltafold/drafts/team", "more.ts"],
			["a package draft", "packages/react/.deltafold/drafts/team", "more.ts"],
			["a pending change", ".deltafold/changes/team", "more.ts"],
			["a nested directory", ".deltafold/drafts/team", "one/more.ts"],
		] as const) {
			it.effect(`does not take a workspace for empty when it cannot list ${name}`, () => {
				const unlisted = new Set<string>();
				const memory = memoryWorkspace({}, unlisted);
				const file = `${area}/${path}`;

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
					expect(yield* changedPaths(workspace, evidence)).toEqual([]);

					memory.files.set(
						`${root}/${file}`,
						area.includes("changes") ? pending("a") : select("", ""),
					);
					unlisted.add(`${root}/${area}`);
					const failure = { _tag: "@deltafold/typescript/ReadFailed", path: area };
					expect(yield* Effect.flip(changedPaths(workspace, evidence))).toMatchObject(
						failure,
					);
					expect(yield* Effect.flip(analyze({ packages }))).toMatchObject(failure);

					unlisted.clear();
					expect(yield* changedPaths(workspace, evidence)).toEqual([file]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, specifier, manifests] of [
			[
				"a private name",
				"#setup",
				['{ "name": "names", "exports": "./src/index.ts" }', "{}"],
			],
			[
				"its own name",
				"names/setup",
				['{ "name": "other", "exports": "./src/index.ts" }', '{ "name": "names" }'],
			],
		] as const) {
			const manifest = JSON.stringify({
				name: "names",
				exports: { ".": "./src/index.ts", "./setup": "./src/setup.ts" },
				imports: { "#setup": "./src/setup.ts" },
			});

			for (const without of manifests) {
				it.effect(`needs ${name} in the real manifest, which is ${without}`, () => {
					const real = "vendor/deep/names/package.json";
					const memory = memoryWorkspace({
						"tsconfig.json": linkedConfig,
						[real]: manifest,
						"vendor/deep/names/src/index.ts": `import "${specifier}";\nexport const guide = "text";\n`,
						"vendor/deep/names/src/setup.ts": "export {};\n",
						"tools/node_modules/names/package.json": manifest,
						"tools/node_modules/names/src/index.ts": linkTo(
							"vendor/deep/names/src/index.ts",
						),
						"tools/node_modules/names/src/setup.ts": linkTo(
							"vendor/deep/names/src/setup.ts",
						),
						"tools/helper.ts": 'export { guide } from "names";\n',
						[a]: `import { guide } from "../../tools/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(before.issues).toEqual([]);

						memory.files.set(
							`${root}/${real}`,
							manifest.replace("{", '{ "private": true,'),
						);
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						memory.files.set(`${root}/${real}`, without);
						expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
						const { issues } = yield* analyze({ packages });
						expect(issues.map(({ reason }) => reason)).toContain("UnresolvedBinding");
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

		for (const [name, specifier, types] of [
			["with a query and a declared module", "lib/entry?raw", 'declare module "*?raw" {}\n'],
			["with a query", "lib/entry?raw", ""],
			["without a query", "lib/entry", ""],
		] as const) {
			for (const gone of [["one.js"], ["two.js"], ["one.js", "two.js"]]) {
				it.effect(`needs ${gone.join(" and ")} for an import ${name}`, () => {
					const memory = memoryWorkspace({
						"docs/helper.ts": `import "${specifier}";\nexport const guide = "text";\n`,
						"docs/types.d.ts": types,
						"tsconfig.json": JSON.stringify({
							...JSON.parse(linkedConfig),
							include: [".deltafold/**/*", "docs/types.d.ts"],
						}),
						"packages/lib/package.json": JSON.stringify({
							name: "lib",
							exports: { "./entry": { import: "./one.js", default: "./two.js" } },
						}),
						"packages/lib/one.js": "export {};\n",
						"packages/lib/two.js": "export {};\n",
						"packages/lib/other.js": "export {};\n",
						...Object.fromEntries(
							["package.json", "one.js", "two.js"].map((file) => [
								`node_modules/lib/${file}`,
								linkTo(`packages/lib/${file}`),
							]),
						),
						[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(before.issues).toEqual([]);

						memory.files.delete(`${root}/packages/lib/other.js`);
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						for (const file of gone) {
							memory.files.delete(`${root}/packages/lib/${file}`);
							memory.files.delete(`${root}/node_modules/lib/${file}`);
						}

						expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
						const { issues } = yield* analyze({ packages });
						expect(issues.map(({ reason }) => reason)).toContain("UnresolvedBinding");
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

		const entry = "packages/lib/entry";

		for (const [name, text] of [
			["breaks", 'require("./missing.cjs");\n'],
			["loses", undefined],
		] as const) {
			it.effect(`sees when an edit ${name} the file that a bundler loads for a query`, () => {
				const memory = memoryWorkspace({
					...libPackage({ "./*": "./*.js" }),
					[entry]: "exports.a = 1;\n",
					...Object.fromEntries(
						["package.json", "entry", "entry.js"].map((file) => [
							`node_modules/lib/${file}`,
							linkTo(`packages/lib/${file}`),
						]),
					),
					"docs/helper.ts": 'import "lib/entry?raw";\nexport const guide = "text";\n',
					[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(before.issues).toEqual([]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					if (text === undefined) {
						memory.files.delete(`${root}/${entry}.js`);
						memory.files.delete(`${root}/node_modules/lib/entry.js`);
					} else memory.files.set(`${root}/${entry}.js`, text);

					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					const { issues } = yield* analyze({ packages });
					expect(issues.map(({ reason }) => reason).slice(0, 1)).toEqual(
						text === undefined ? [] : ["UnresolvedBinding"],
					);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, specifier, imports, issues] of [
			[
				"a fragment after the query",
				"#entry?fmt=ab#preview",
				{ "#entry?fmt=*": "gone/*.js", "#entry": "./fallback.js" },
				["UnresolvedBinding"],
			],
			[
				"a fragment after an escape",
				"#entry?fmt=a%20b#preview",
				{ "#entry?fmt=*": "gone/*.js", "#entry": "./fallback.js" },
				["UnresolvedBinding"],
			],
			[
				"a fragment and a path in the package",
				"#entry?fmt=ab#preview",
				{ "#entry?fmt=*": "./*.js", "#entry": "./fallback.js" },
				["UnresolvedBinding"],
			],
			[
				"a pattern that takes the query",
				"#a/entry?raw",
				{ "#a/*": "gone/*.js", "#a/entry": "./fallback.js" },
				["UnresolvedBinding"],
			],
			...(["./fallback.js", "formatter"] as const).flatMap((target) =>
				(["gone/*", "./gone/*"] as const).flatMap((unused) =>
					[
						{ "#entry": target, "#*": unused },
						{ "#*": unused, "#entry": target },
					].map(
						(mapped, index) =>
							[
								`${target} ${index === 0 ? "before" : "after"} an unused ${unused}`,
								"#entry",
								mapped,
								[],
							] as const,
					),
				),
			),
		] as const) {
			it.effect(`checks only the selected rule of a private name for ${name}`, () =>
				Effect.gen(function* () {
					const { reasons } = yield* outcome({
						"docs/package.json": JSON.stringify({ imports }),
						"docs/fallback.js": "export {};\n",
						"node_modules/formatter/package.json":
							'{ "name": "formatter", "exports": "./run.js" }',
						"node_modules/formatter/run.js": "export {};\n",
						"docs/helper.ts": `const key = "${specifier}";\nrequire(key);\nexport const guide = "text";\n`,
						[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					expect(reasons.filter((reason) => reason !== "UnsupportedDraft")).toEqual(
						issues,
					);
				}),
			);
		}

		// The same name can lead to another file from the directory where a command runs.
		for (const [place, runs] of [
			["docs/helper.ts", ["docs/local.cjs", "tools/root.cjs"]],
			["docs/deep/helper.ts", ["docs/local.cjs", "tools/root.cjs"]],
			["docs/deep/more/helper.ts", ["docs/deep/own.cjs", "docs/local.cjs", "tools/root.cjs"]],
		] as const) {
			for (const code of [
				'const load = createRequire(import.meta.url);\nload("#launch");\nexecSync("node --require=#launch -e 0");',
				'execSync("node --require=#launch -e 0");',
			])
				it.effect(`records each file of a name in ${place} for ${code}`, () => {
					const text = "exports.a = 1;\n";
					const memory = memoryWorkspace({
						"package.json": '{ "imports": { "#launch": "./tools/root.cjs" } }',
						"tools/root.cjs": text,
						"docs/package.json": '{ "imports": { "#launch": "./local.cjs" } }',
						"docs/local.cjs": text,
						...(place.includes("more") && {
							"docs/deep/package.json": '{ "imports": { "#launch": "./own.cjs" } }',
							"docs/deep/own.cjs": text,
						}),
						[place]: `import { execSync } from "node:child_process";\nimport { createRequire } from "node:module";\n${code}\nexport const guide = "text";\n`,
						[a]: `import { guide } from "../../${place}";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const { evidence, issues } = yield* analyze({ packages });
						expect(issues).toEqual([]);

						for (const file of runs) {
							memory.files.set(`${root}/${file}`, "exports.a = 2;\n");
							expect(yield* changedPaths(workspace, evidence)).toEqual([file]);

							memory.files.set(`${root}/${file}`, text);
						}
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
		}

		for (const file of ["tool-a b", "tool-b"])
			for (const code of [
				'execFileSync("node", ["--require=acme/tools/a b", "-e", "0"]);',
				'execFileSync("node", ["-r", "acme/tools/a b"]);',
				"execSync('node \"--require=acme/tools/a b\" -e 0');",
				'execFileSync("node", ["--require=#tool-a b", "-e", "0"]);',
				'execFileSync("node", ["--require=acme/tools/a%20b", "-e", "0"]);',
			])
				it.effect(
					`${file.includes(" ") ? "records" : "ignores"} ${file} for ${code}`,
					() => {
						const path = `.private/${file}.cjs`;
						const memory = memoryWorkspace({
							"package.json":
								'{ "name": "acme", "imports": { "#tool-*": "./.private/tool-*.cjs" }, "exports": { "./tools/*": "./.private/tool-*.cjs" } }',
							".private/tool-a b.cjs": "exports.a = 1;\n",
							[path]: "exports.a = 1;\n",
							"docs/helper.ts": `import { execFileSync, execSync } from "node:child_process";\n${code}\nexport const guide = "text";\n`,
							[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const { evidence, issues } = yield* analyze({ packages });
							expect(issues).toEqual([]);

							memory.files.set(`${root}/${path}`, "exports.a = 2;\n");
							expect(yield* changedPaths(workspace, evidence)).toEqual(
								file.includes(" ") ? [path] : [],
							);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);

		for (const [command, file, isUsed = true] of [
			["node --import=acme/tools/a -e 0", ".private/tool-a.cjs"],
			["node -r acme/tools/a -e 0", ".private/tool-a.cjs"],
			["sh -c 'node --require acme/tools/a -e 0'", ".private/tool-a.cjs"],
			["node --require=#tool-a -e 0", ".private/tool-a.cjs"],
			["node --require=#again-a -e 0", ".private/tool-a.cjs"],
			["node --import=acme/tools/a -e 0", ".private/tool-b.cjs", false],
			["node --import=setup -e 0", "tools/setup/run.cjs"],
			["node -r setup/more -e 0", "tools/setup/run.cjs"],
			["echo a setup", "tools/setup/run.cjs", false],
			["node --import=other -e 0", "tools/setup/run.cjs", false],
		] as const) {
			for (const code of [
				`execSync("${command}");`,
				`const command = "${command}";\nexecSync(command);`,
				// A string that is only the name of a package counts without a flag too.
				...(command.startsWith("echo")
					? []
					: [
							`execFileSync("${command.split(" ")[0]}", ${JSON.stringify(command.split(" ").slice(1))});`,
						]),
			])
				it.effect(`${isUsed ? "records" : "ignores"} ${file} for ${code}`, () => {
					const text = "exports.a = 1;\n";
					const memory = memoryWorkspace({
						"package.json": JSON.stringify({
							name: "acme",
							imports: {
								"#tool-*": "./.private/tool-*.cjs",
								"#again-*": "acme/tools/*",
							},
							exports: { "./tools/*": "./.private/tool-*.cjs" },
						}),
						".private/tool-a.cjs": text,
						".private/tool-b.cjs": text,
						"node_modules/setup/package.json": linkTo("tools/setup/package.json"),
						"node_modules/setup/run.cjs": linkTo("tools/setup/run.cjs"),
						"tools/setup/package.json":
							'{ "name": "setup", "exports": { ".": "./run.cjs", "./more": "./run.cjs" } }',
						"tools/setup/run.cjs": text,
						"docs/helper.ts": `import { execFileSync, execSync } from "node:child_process";\n${code}\nexport const guide = "text";\n`,
						[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const { evidence, issues } = yield* analyze({ packages });
						expect(issues).toEqual([]);
						expect(yield* changedPaths(workspace, evidence)).toEqual([]);

						memory.files.set(`${root}/${file}`, "exports.a = 2;\n");
						expect(yield* changedPaths(workspace, evidence)).toEqual(
							isUsed ? [file] : [],
						);

						memory.files.delete(`${root}/${file}`);
						expect((yield* changedPaths(workspace, evidence)).includes(file)).toBe(
							isUsed,
						);

						memory.files.set(`${root}/${file}`, text);
						expect(yield* changedPaths(workspace, evidence)).toEqual([]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
		}

		for (const [name, load] of [
			["an import", (specifier: string) => `import "${specifier}";`],
			["a require", (specifier: string) => `require("${specifier}");`],
			["a constant", (specifier: string) => `const name = "${specifier}";\nrequire(name);`],
		] as const) {
			for (const [field, specifier, prefix] of [
				["exports", "lib/entry", "."],
				["imports", "#lib/entry", "#lib"],
			] as const) {
				it.effect(`keeps each rule in ${field} for ${name} with a query`, () => {
					const manifest =
						field === "exports" ? "node_modules/lib/package.json" : "docs/package.json";
					const at = field === "exports" ? "./" : "lib/";
					const rules = {
						[`${prefix}/entry?raw`]: `${at}one.cjs`,
						[`${prefix}/entry`]: `${at}fallback.cjs`,
						[`${prefix}/other`]: `${at}one.cjs`,
					};
					const textOf = (changes: object) =>
						JSON.stringify({ name: "lib", [field]: { ...rules, ...changes } });
					const memory = memoryWorkspace({
						"node_modules/lib/package.json": '{ "name": "lib" }',
						"node_modules/lib/one.cjs": "exports.a = 1;\n",
						"node_modules/lib/two.cjs": "exports.a = 1;\n",
						"node_modules/lib/fallback.cjs": "exports.a = 1;\n",
						[manifest]: textOf({}),
						"docs/helper.ts": `${load(`${specifier}?raw`)}\nexport const guide = "text";\n`,
						[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const { evidence, issues } = yield* analyze({ packages });
						expect(issues).toEqual([]);

						for (const [key, isUsed] of [
							["entry?raw", true],
							["entry", true],
							["other", false],
						] as const) {
							memory.files.set(
								`${root}/${manifest}`,
								textOf({ [`${prefix}/${key}`]: `${at}two.cjs` }),
							);
							const changed = yield* changedPaths(workspace, evidence);
							expect(changed.includes(manifest)).toBe(isUsed);
							expect(changed.length > 0).toBe(isUsed);
						}
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

		for (const [name, exports, issues] of [
			["the name without its query", { "./entry": "./entry.js" }, []],
			["both names", { "./entry?raw": "./entry.js", "./entry": "./entry.js" }, []],
			["only the whole name", { "./entry?raw": "./entry.js" }, ["UnresolvedBinding"]],
			[
				"only the whole name and blocks the other",
				{ "./entry?raw": "./entry.js", "./entry": null },
				["UnresolvedBinding"],
			],
			["another name", { "./other": "./entry.js" }, ["UnresolvedBinding"]],
			[
				"nothing for the whole name",
				{ "./entry?raw": null, "./entry": "./entry.js" },
				["UnresolvedBinding"],
			],
		] as const) {
			for (const types of [
				"docs/types.d.ts",
				"node_modules/asset-types/index.d.ts",
				"node_modules/@types/asset-types/index.d.ts",
			])
				it.effect(
					`reads an installed package with types in ${types} that exports ${name}`,
					() =>
						Effect.gen(function* () {
							const { reasons } = yield* outcome({
								"tsconfig.json": JSON.stringify({
									...JSON.parse(linkedConfig),
									include: [".deltafold/**/*", types],
								}),
								[types]: 'declare module "*?raw" {}\n',
								"node_modules/lib/package.json": JSON.stringify({
									name: "lib",
									exports,
								}),
								"node_modules/lib/entry.js": "export {};\n",
								"docs/helper.ts":
									'import "lib/entry?raw";\nexport const guide = "text";\n',
								[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
								[next]: select(importItem),
							});

							expect(
								reasons.filter((reason) => reason !== "UnsupportedDraft"),
							).toEqual(
								// With installed types, analysis knows the file that Node loads.
								name.startsWith("only the whole name") &&
									types.startsWith("node_modules/")
									? []
									: issues,
							);
						}),
				);
		}

		const both = { import: "./one.js", default: "./two.js" };

		for (const [name, exports, gone, isMissing, specifier = "lib/entry?raw"] of [
			["a rule for the query", { "./entry?raw": both }, ["one.js"], true],
			["another file of that rule", { "./entry?raw": both }, ["two.js"], true],
			["every file of that rule", { "./entry?raw": both }, ["one.js", "two.js"], true],
			[
				"a pattern with the query",
				{ "./*?raw": { import: "./*.js", default: "./two.js" } },
				["two.js"],
				true,
			],
			["a pattern that takes the query", { "./*": "./*.js" }, ["one.js"], false],
			["no rule for the query", {}, ["one.js"], false],
			["a pattern with one target", { "./*": "./two.js" }, ["two.js"], true],
			["a pattern with one target", { "./*": "./two.js" }, ["one.js"], false],
			[
				"a pattern for the value of the query",
				{ "./entry?fmt=*": "./one.js" },
				["one.js"],
				true,
				"lib/entry?fmt=a%20b",
			],
			[
				"a pattern that keeps the file name",
				{ "./*": "./*", "./entry.js": "./fallback.js" },
				["entry.js"],
				true,
				"lib/entry.js?raw",
			],
			[
				"a pattern that adds an ending after the query",
				{ "./*": "./*.js", "./entry.js": "./fallback.js" },
				["entry.js"],
				true,
				"lib/entry.js?raw",
			],
			[
				"a pattern for an escaped name",
				{ "./*": "./*.js", "./one": "./fallback.js" },
				["one.js"],
				true,
				"lib/o%6ee",
			],
			[
				"a private name for a pattern with one target",
				{ "./*": "./two.js" },
				["two.js"],
				true,
				"#lib/entry?raw",
			],
			[
				"a pattern for a name with an escaped dot",
				{ "./*": "./*.js", "./entry.js": "./fallback.js" },
				["entry.js"],
				true,
				"lib/entry%2Ejs?raw",
			],
			[
				"a private pattern for the value of the query",
				{ "./*": "./two.js" },
				["package.json"],
				true,
				"#entry?fmt=a%20b",
			],
			[
				"a private pattern that takes the query",
				{ "./*": "./two.js" },
				["package.json", "entry.js"],
				true,
				"#lib/entry?raw",
			],
		] as const) {
			for (const types of ["", 'declare module "*?raw" {}\n']) {
				it.effect(
					`${isMissing ? "reports" : "accepts"} ${name} without ${gone.join(" and ")}${types && ", with a declared module"}`,
					() => {
						const memory = memoryWorkspace({
							"docs/helper.ts": `import "${specifier}";\nexport const guide = "text";\n`,
							"docs/package.json": JSON.stringify({
								imports: {
									"#lib/*": "lib/*",
									"#lib/entry": gone.some((file) => file === "package.json")
										? "./fallback.js"
										: "lib/entry",
									"#entry?fmt=*": "lib/*.js",
									"#entry": "./fallback.js",
								},
							}),
							"docs/fallback.js": "export {};\n",
							"docs/types.d.ts": types,
							"tsconfig.json": JSON.stringify({
								...JSON.parse(linkedConfig),
								include: [".deltafold/**/*", "docs/types.d.ts"],
							}),
							"packages/lib/package.json": JSON.stringify({
								name: "lib",
								exports: { "./entry": "./fallback.js", ...exports },
							}),
							...Object.fromEntries(
								["one.js", "two.js", "entry.js", "fallback.js"].map((file) => [
									`packages/lib/${file}`,
									"export {};\n",
								]),
							),
							...Object.fromEntries(
								["package.json", "one.js", "two.js", "entry.js", "fallback.js"].map(
									(file) => [
										`node_modules/lib/${file}`,
										linkTo(`packages/lib/${file}`),
									],
								),
							),
							[a]: `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const before = yield* analyze({ packages });
							expect(before.issues).toEqual([]);

							for (const file of gone) {
								memory.files.delete(`${root}/packages/lib/${file}`);
								memory.files.delete(`${root}/node_modules/lib/${file}`);
							}

							if (isMissing)
								expect(yield* changedPaths(workspace, before.evidence)).not.toEqual(
									[],
								);

							const { issues } = yield* analyze({ packages });
							expect(issues.map(({ reason }) => reason).slice(0, 1)).toEqual(
								isMissing ? ["UnresolvedBinding"] : [],
							);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}
		}

		const loadsFormatter = 'export const guide = require("formatter").guide;\n';

		for (const [name, exports, issues] of [
			["gives it a file", { ".": "./other.cjs" }, []],
			[
				"blocks it for one condition",
				{ ".": { require: null, default: "./other.cjs" } },
				["UnresolvedBinding"],
			],
			["lacks it", { "./other": "./other.cjs" }, ["UnresolvedBinding"]],
			[
				"gives it only to a type checker",
				{ ".": { types: "./other.cjs" } },
				["UnresolvedBinding"],
			],
			["gives it a missing file", { ".": "./missing.cjs" }, ["UnresolvedBinding"]],
		] as const) {
			for (const isInstalled of [true, false]) {
				it.effect(
					`finds that a package ${name} for its own name ${isInstalled ? "beside" : "without"} an installed copy`,
					() => {
						const manifest = "docs/package.json";
						const memory = memoryWorkspace({
							...(isInstalled && {
								"node_modules/formatter/package.json": formatter({
									".": "./one.cjs",
								}),
								"node_modules/formatter/one.cjs": 'exports.guide = "one";\n',
							}),
							[manifest]: formatter({ ".": "./other.cjs" }),
							"docs/other.cjs": 'exports.guide = "other";\n',
							"docs/helper.cts": loadsFormatter,
							[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const first = yield* analyze({ packages });
							expect(first.issues).toEqual([]);

							memory.files.set(`${root}/${manifest}`, formatter(exports));
							const changed = yield* changedPaths(workspace, first.evidence);
							expect(changed.length === 0).toBe(issues.length === 0);
							const { issues: found } = yield* analyze({ packages });
							expect(
								found.flatMap(({ reason }) =>
									reason === "UnsupportedDraft" ? [] : reason,
								),
							).toEqual(issues);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}
		}

		for (const [name, exports, issues] of [
			["removes the entry of a helper", { "./other": "./two.cjs" }, ["UnresolvedBinding"]],
			[
				"blocks the entry of a helper",
				{ ".": null, "./other": "./two.cjs" },
				["UnresolvedBinding"],
			],
			[
				"blocks one condition of a helper",
				{ ".": { types: "./index.d.ts", default: null } },
				["UnresolvedBinding"],
			],
			[
				"blocks the first condition of a helper",
				{ ".": { types: "./index.d.ts", require: null, default: "./two.cjs" } },
				["UnresolvedBinding"],
			],
			[
				"gives a helper only types",
				{ ".": { types: "./index.d.ts" } },
				["UnresolvedBinding"],
			],
			[
				"gives a helper another file",
				{ ".": { types: "./index.d.ts", default: "./two.cjs" } },
				[],
			],
		] as const) {
			it.effect(`finds an installed manifest that ${name}`, () => {
				const manifest = "node_modules/formatter/package.json";
				const before = { ".": { types: "./index.d.ts", default: "./one.cjs" } };
				const memory = memoryWorkspace({
					[manifest]: formatter(before),
					"node_modules/formatter/index.d.ts": "export declare const guide: string;\n",
					"node_modules/formatter/one.cjs": 'exports.guide = "one";\n',
					"node_modules/formatter/two.cjs": 'exports.guide = "two";\n',
					"docs/helper.cts": 'export const guide = require("formatter").guide;\n',
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const first = yield* analyze({ packages });
					expect(first.issues).toEqual([]);
					expect(consumption(first, next)).toEqual([{ path: a, action: "consume" }]);

					memory.files.set(`${root}/${manifest}`, formatter(before, "1.0.1"));
					expect(yield* changedPaths(workspace, first.evidence)).toEqual([]);

					memory.files.set(`${root}/${manifest}`, formatter(exports));
					expect(yield* changedPaths(workspace, first.evidence)).toContain(manifest);
					const { issues: found } = yield* analyze({ packages });
					expect(
						found.flatMap(({ reason }) =>
							reason === "UnsupportedDraft" ? [] : reason,
						),
					).toEqual(issues);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, use, issues, changed = 0] of [
			["an ordinary word", 'export const guide = "formatter";', []],
			[
				"a package that a flag loads",
				'execSync("node --import=formatter -e 0");\nexport const guide = "text";',
				[],
				1,
			],
			[
				"a package that a flag loads in a list",
				'execFileSync("node", ["-r", "formatter"]);\nexport const guide = "text";',
				[],
				1,
			],
			[
				"a direct require",
				'export const guide = require("formatter").guide;',
				["UnresolvedBinding"],
				2,
			],
		] as const) {
			it.effect(`reads the name of an installed package as ${name}`, () => {
				const manifest = "node_modules/formatter/package.json";
				const memory = memoryWorkspace({
					[manifest]: formatter({ ".": "./one.cjs" }),
					"node_modules/formatter/one.cjs": 'exports.guide = "one";\n',
					"docs/helper.cts": `["node:fs"].map(require);\n${use}\n`,
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const first = yield* analyze({ packages });
					expect(first.issues).toEqual([]);

					memory.files.set(`${root}/${manifest}`, formatter({ "./other": "./one.cjs" }));
					expect(yield* changedPaths(workspace, first.evidence)).toHaveLength(changed);
					const { issues: found } = yield* analyze({ packages });
					expect(
						found.flatMap(({ reason }) =>
							reason === "UnsupportedDraft" ? [] : reason,
						),
					).toEqual(issues);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		it.effect("finds a new target of an import when there is only an index", () => {
			const memory = memoryWorkspace({
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						module: "preserve",
						allowImportingTsExtensions: true,
						noEmit: true,
						paths: { "version-id": ["./ids.ts", "./fallback.ts"] },
					},
					include: ["packages/*/.deltafold/**/*"],
				}),
				"fallback.ts": 'export const id = "1";\n',
				"packages/widgets/.deltafold/versions/1.ts":
					'import { Version } from "deltafold";\nimport { id } from "version-id";\nexport const version = Version.make(id, { changes: [] });\n',
				"packages/widgets/.deltafold/versions/index.ts":
					'import { version } from "./1.ts";\nexport const versions = [version];\n',
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence, indexes } = yield* analyze({ packages });
				expect(indexes).toMatchObject([{ versions: [{ id: "1" }] }]);

				memory.files.set(`${root}/unrelated.ts`, 'export const id = "3";\n');
				expect(yield* changedPaths(workspace, evidence)).toEqual([]);

				memory.files.set(`${root}/ids.ts`, 'export const id = "2";\n');
				expect(yield* changedPaths(workspace, evidence)).toEqual(["ids.ts"]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		const installed = "node_modules/deltafold/package.json";

		const declarations = "packages/widgets/.deltafold/changes/note.d.ts";

		const importsGuide = `import { guide } from "../../docs/links.ts";\n${direct("deltafold")("a").replace("`Text.`", "`${guide}`")}`;

		for (const [name, path, text] of [
			[
				"an edit of a helper",
				"docs/links.ts",
				'export const guide = "docs/guide.md"; // new\n',
			],
			["an edit of a pending file", a, `${importsGuide}// new\n`],
			["a new declaration file", declarations, "export {};\n"],
			[
				"a new entry of an installed manifest",
				installed,
				'{ "name": "deltafold", "type": "module", "exports": { ".": { "types": "./index.d.ts", "default": "./index.js" } } }',
			],
			["no edit", undefined, ""],
		] as const) {
			it.effect(`compares the input again after ${name} before the new snapshot`, () => {
				const memory = memoryWorkspace({
					[a]: importsGuide,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
					let matches = 0;
					const changing: typeof workspace = {
						...workspace,
						match: (...parameters) => {
							matches++;

							// The quick comparison has ended, and the new analysis starts.
							if (matches === evidence.matches.length + 1 && path !== undefined)
								memory.files.set(`${root}/${path}`, text);

							return workspace.match(...parameters);
						},
					};

					expect(yield* changedPaths(changing, evidence)).toEqual(
						path === undefined ? [] : [path],
					);
					expect(matches).toBeGreaterThan(evidence.matches.length);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, text, expected] of [
			["changes the result", "export {};\n", [a, next]],
			["changes nothing in the result", undefined, []],
		] as const) {
			it.effect(`compares the result after an edit of an installed file that ${name}`, () => {
				const index = `${root}/node_modules/deltafold/index.d.ts`;
				const memory = memoryWorkspace({
					[a]: direct("deltafold")("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

					memory.files.set(index, text ?? `${memory.files.get(index)}// new\n`);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(expected);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: expected.length > 0 ? "retain" : "consume" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		it.effect("opens no compiler without release files", () => {
			const memory = memoryWorkspace({});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence } = yield* analyze({ packages });
				expect(memory.opened()).toBe(0);

				expect(yield* changedPaths(workspace, evidence)).toEqual([]);
				expect(memory.opened()).toBe(0);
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
