import { describe, expect, layer } from "@effect/vitest";
import { Effect, PlatformError } from "effect";

import { TypeScript } from "@deltafold/typescript";
import coreManifest from "../../deltafold/package.json" with { type: "json" };
import releaseManifest from "../package.json" with { type: "json" };
import { HiddenSearchLimit, makeHiddenFiles } from "../src/features/analysis/hidden-files.ts";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { makeRuntimeFiles } from "../src/features/analysis/runtime-files.ts";
import { analyzeFiles, CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import {
	change,
	draft,
	linkPackage,
	linkTo,
	packages,
	problems,
} from "./__fixtures__/release-workspace.ts";

const a = ".deltafold/changes/a.ts";
const b = ".deltafold/changes/b.ts";
const next = ".deltafold/drafts/next.ts";

const pending = (id: string) => `import { ProjectChange } from "../change.ts";
export const item = ${change(id)};
`;
const select = (imports: string, element = "item") =>
	draft(`{ package: widgets, changes: [${element}] }`, imports);
const importItem = 'import { item } from "../changes/a.ts";';

const formatter = (map: object, release = "1.0.0") =>
	JSON.stringify({ name: "formatter", version: release, exports: map });

/** A package that `require` skips for the file beside it, unless its manifest has `exports`. */
const beside = (manifest: object) => ({
	"node_modules/jobs/package.json": JSON.stringify({ name: "jobs", ...manifest }),
	"node_modules/jobs/index.js": "exports.run = 1;\n",
	"node_modules/jobs.js": linkTo(".hidden/jobs/run.cjs"),
});

/** A change with the factory of a module. */
const direct = (specifier: string) => (id: string) =>
	`import { Change } from "${specifier}";\nexport const item = Change.make("${id}")\`Text.\`;\n`;

const version = (id: string) =>
	`import { Version } from "deltafold";\nexport const version = Version.make("${id}", { changes: [] });\n`;

const linkedConfig =
	'{ "compilerOptions": { "module": "preserve", "allowImportingTsExtensions": true, "noEmit": true, "preserveSymlinks": true } }';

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

const libPackage = (exports: unknown): Files => ({
	"packages/lib/package.json": JSON.stringify({ name: "lib", exports }),
	"packages/lib/entry.js": "exports.a = 1;\n",
});
const appPackage = (fields: object): Files => ({
	"packages/app/package.json": JSON.stringify({ name: "app", ...fields }),
});
const tool = (text: string): Files => ({ "tools/use.cjs": `${text}\n` });
const appTest = (text: string): Files => ({
	...appPackage({}),
	"packages/app/test/use.cjs": `${text}\n`,
});

/** The parts of a path without its extension, as arguments. */
const partsOf = (file: string) => file.replace(/\.ts$/, "").split("/").join('", "');
const scriptWith = (file: string) =>
	JSON.stringify({ name: "app", scripts: { x: `node --import="${file}" w.cjs` } });

/** A command that leads through a link to a module in another directory. */
const linkedTool = (text: string, path = "cli/start"): Files => ({
	...tool('exec("node bin/run");'),
	"bin/run": linkTo(path),
	[path]: `${text}\n`,
	"packages/cli/package.json": '{ "name": "cli" }',
});

const genuine =
	"export declare const make: (id: string) => (strings: TemplateStringsArray) => { readonly _tag: 'Change'; readonly id: string };\n";

const guidePackage = (target: string, types = "./docs/guide.d.ts") =>
	JSON.stringify({
		name: "acme",
		exports: { "./guide": { types, default: target } },
		imports: { "#guide": { types, default: target } },
	});

const siblingPackage = (target: string, name = "@acme/react") =>
	JSON.stringify({ name, exports: { "./guide": target } });

const wildcard = (target: string, key = "./changes/*") => ({
	"package.json": JSON.stringify({ name: "acme", exports: { [key]: target } }),
});

const dualPackage = (exports: object, release = "1") =>
	JSON.stringify({ name: "dual", version: release, exports });
const conditions = (required: string, other: string) => ({
	"./guide": { require: `./${required}.cjs`, default: `./${other}.cjs` },
});

/**
 * How often the search asks about a path, and how many results it gives, when each of these
 * modules is visited.
 */
const workFor = (modules: Files, others: Files = {}, maximumSteps = 100_000) => {
	const memory = memoryWorkspace({ ...modules, ...others });

	return Effect.gen(function* () {
		const workspace = yield* TypeScript.Workspace;
		const runtime = yield* makeRuntimeFiles(workspace, [], false);
		let count = 0;
		const hidden = makeHiddenFiles(
			workspace,
			{
				...runtime,
				exists: (path) => {
					count++;

					return runtime.exists(path);
				},
				resolve: (...parameters) => {
					count++;

					return runtime.resolve(...parameters);
				},
			},
			maximumSteps,
		);

		for (const [path, text] of Object.entries(modules))
			yield* hidden.visit({ path, real: path }, text);

		const visits = count;
		const found = yield* hidden.search;

		return { count: count - visits, found, unsearched: hidden.unsearched() };
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each count needs its own workspace
		Effect.provide(memory.layer),
	);
};

/** Directories with code, and hidden paths in the first of them. */
const hiddenPaths = (directories: number, paths: number): Files =>
	Object.fromEntries(
		Array.from({ length: directories }, (_, index) => [
			`packages/p${index}/use.ts`,
			index === 0
				? Array.from(
						{ length: paths },
						(_empty, name) => `load("./.private/use-${name}.cjs");\n`,
					).join("")
				: "export {};\n",
		]),
	);

const hiddenUse = "packages/p1/.private/use-0.cjs";

const countFor = (directories: number, paths: number) =>
	Effect.map(
		workFor(hiddenPaths(directories, paths), { [hiddenUse]: "exports.use = 1;\n" }),
		({ count, found }) => {
			expect(found).toContainEqual({
				from: hiddenUse,
				files: [{ path: hiddenUse, real: hiddenUse }],
			});

			return count;
		},
	);

/** Directories that each have a hidden directory and two paths into it. */
const fixturePaths = (directories: number): Files =>
	Object.fromEntries(
		Array.from({ length: directories }, (_, index) => [
			`packages/p${index}/use.ts`,
			`use("./.fixtures/p${index}-a.json", "./.fixtures/p${index}-b.json");\n`,
		]),
	);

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

		for (const [keyword, expected] of [
			["type ", "uncertain"],
			["", "consume"],
		]) {
			it.effect(`gives ${expected} for a change behind import ${keyword}= require`, () =>
				Effect.gen(function* () {
					const path = ".deltafold/changes/a.cts";
					const result = yield* outcome({
						[path]: pending("a"),
						[next]: select(
							`import ${keyword}found = require("../changes/a.cts");`,
							"found.item",
						),
					});

					expect(result.files).toEqual({ [path]: expected });
				}),
			);
		}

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
				"a durable member of a module that exports from a draft",
				'import * as links from "../../docs/drafted.ts";',
				"${links.guide}",
				["ConsumedImport"],
			],
			[
				"a durable name behind a star export through a draft",
				'import { guide } from "../../docs/through.ts";',
				"${guide}",
				["ConsumedImport"],
			],
			[
				"a durable member behind a star export through a draft",
				'import * as links from "../../docs/through.ts";',
				"${links.guide}",
				["ConsumedImport"],
			],
			[
				"a durable type behind a type-only star export through a draft",
				'import * as links from "../../docs/through-types.ts";',
				'${"x" as string as typeof links.guide}',
				["ConsumedImport"],
			],
			[
				"a helper that imports a draft for its side effects",
				'import { guide } from "../../docs/effect.ts";',
				"${guide}",
				["ConsumedImport"],
			],
			[
				"a helper whose own helper imports a draft",
				'import { guide } from "../../docs/deep.ts";',
				"${guide}",
				["ConsumedImport"],
			],
			[
				"a helper that requires a draft",
				'import { guide } from "../../docs/required.ts";',
				"${guide}",
				["ConsumedImport"],
			],
			[
				"a helper that imports another pending file",
				'import { guide } from "../../docs/uses-pending.ts";',
				"${guide}",
				["ConsumedImport"],
			],
			[
				"a helper that imports only a type from a draft",
				'import { guide } from "../../docs/typed.ts";',
				"${guide}",
				[],
			],
			[
				"helpers that import each other",
				'import { guide } from "../../docs/cycle.ts";',
				"${guide}",
				[],
			],
			[
				"a durable chain of helpers",
				'import * as docs from "../../docs/durable.ts";',
				"${docs.links.guide}",
				[],
			],
			[
				"a helper with an alias that cannot be resolved",
				'import { guide } from "../../docs/aliased.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a durable member through a constant",
				'import { links } from "../../docs/constant.ts";',
				"${links.guide}",
				[],
			],
			[
				"a namespace as an object through a constant",
				'import { links } from "../../docs/constant.ts";',
				"${Object.keys(links).length}",
				["UnsupportedImport"],
			],
			[
				"a draft's member through a constant",
				'import { links } from "../../docs/constant-drafted.ts";',
				"${links.gone}",
				["ConsumedImport"],
			],
			[
				"a type-only member through two constants",
				'import { again } from "../../docs/constant-types.ts";',
				"${again.guide}",
				["UnresolvedBinding"],
			],
			[
				"a type-only member through an object",
				'import { tools } from "../../docs/constant-types.ts";',
				'${tools.links["guide"]}',
				["UnresolvedBinding"],
			],
			[
				"a durable member through an object",
				'import { tools } from "../../docs/constant.ts";',
				"${tools.links.guide}",
				[],
			],
			[
				"constants that refer to each other",
				'import { one } from "../../docs/circular.ts";',
				"${one.guide}",
				[],
			],
			[
				"a declared value",
				'import { guide } from "../../docs/declared.ts";',
				"${guide}",
				["UnresolvedBinding"],
			],
			[
				"a value beside a declared one",
				'import { guide } from "../../docs/declared-star.ts";',
				"${guide}",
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
						"docs/through.ts":
							'export * from "../packages/react/.deltafold/drafts/passing.ts";\n',
						"docs/through-types.ts":
							'export type * from "../packages/react/.deltafold/drafts/passing.ts";\n',
						"packages/react/.deltafold/drafts/passing.ts": `${later}export * from "../../../../docs/links.ts";\n`,
						"docs/effect.ts":
							'import "../packages/widgets/.deltafold/drafts/later.ts";\nexport * from "./links.ts";\n',
						"docs/deep.ts": 'export { guide } from "./effect.ts";\n',
						"docs/required.ts":
							'export const load = () => require("../packages/widgets/.deltafold/drafts/later");\nexport * from "./links.ts";\n',
						"docs/uses-pending.ts":
							'import { item } from "../.deltafold/changes/b.ts";\nexport const guide = "guide";\nexport const used = item;\n',
						[b]: pending("b"),
						"docs/typed.ts":
							'import type { gone } from "../packages/widgets/.deltafold/drafts/later.ts";\nexport type Gone = typeof gone | typeof import("../packages/widgets/.deltafold/drafts/later.ts").gone;\nexport * from "./links.ts";\n',
						"docs/cycle.ts":
							'import { other } from "./cycle-end.ts";\nexport const guide = "guide";\nexport const again = () => other;\n',
						"docs/cycle-end.ts":
							'import { guide } from "./cycle.ts";\nexport const other = () => guide;\n',
						"docs/durable.ts": 'export * as links from "./default-names.ts";\n',
						"docs/default-names.ts":
							'export * from "./links.ts";\nexport { default as page } from "./default.ts";\n',
						// This alias could name any pending file, so only one case has it.
						...(imports.includes("aliased") && {
							"docs/aliased.ts": 'import "@/unknown";\nexport * from "./links.ts";\n',
						}),
						"docs/constant.ts":
							'import * as original from "./links.ts";\nexport const links = original;\nexport const tools = { links: original };\n',
						"docs/constant-drafted.ts":
							'import * as original from "./drafted.ts";\nexport const links = original;\n',
						"docs/constant-types.ts":
							'import * as original from "./types.ts";\nconst links = original;\nexport const again = links;\nexport const tools = { links };\n',
						"docs/circular.ts":
							"export const one: any = two;\nexport const two: any = one;\n",
						"docs/declared.ts": "export declare const guide: string;\n",
						"docs/declared-star.ts":
							'export declare const guide: string;\nexport * from "./links.ts";\n',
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
					expect(result.files[a]).toBe(reasons.length === 0 ? "consume" : "uncertain");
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

		for (const [name, target, exports, expected] of [
			["for a private module", "local", {}, "unverified"],
			[
				"that only a hidden pattern maps",
				"private/release",
				{ "./*": "./private/*.ts" },
				"unverified",
			],
			[
				"that a shorter pattern maps",
				"private/release",
				{ "./*": "./private/*.ts", "./rel*": "./rel*.ts", "./release": undefined },
				"unverified",
			],
			...[
				{ browser: "./private/release.ts", default: "./release.ts" },
				{ node: "./release.ts", default: "./private/release.ts" },
				{ browser: "./private/release.ts", default: "./dist/release.js" },
				{ import: { custom: "./private/release.ts" }, default: "./dist/release.js" },
				{
					source: "./private/release.ts",
					node: "./release.ts",
					default: "./dist/release.js",
				},
				{ source: "./private/release.ts", default: "./dist/release.js" },
				{ source: "./src/release.ts", default: "./private/release.ts" },
				{
					custom: "./private/release.ts",
					source: "./src/release.ts",
					default: "./src/release.js",
				},
				{
					source: "./src/release.ts",
					browser: "./private/release.ts",
					default: "./src/release.js",
				},
				{
					source: "./src/release.ts",
					custom: "./private/release.ts",
					default: "./dist/release.js",
				},
				["./release.ts", "./private/release.ts"],
			].map(
				(targets) =>
					[
						`that only one target has in ${JSON.stringify(targets)}`,
						"private/release",
						{ "./release": targets },
						"unverified",
					] as const,
			),
			...[
				{ development: "./src/release.ts", default: "./dist/release.js" },
				{ team: "./src/release.ts", default: "./dist/release.js" },
				{ browser: "./src/release.ts", default: "./src/release.js" },
				{ source: "./src/release.ts", default: "./dist/release.js" },
			].map(
				(targets) =>
					[
						`that is the source in ${JSON.stringify(targets)}`,
						"src/release",
						{ "./release": targets },
						"unverified",
					] as const,
			),
			[
				"that a key with two wildcards maps",
				"private/release",
				{ "./*": "./*.ts", "./**": "./private/*.ts", "./release": undefined },
				"unverified",
			],
			[
				"that a pattern maps with an empty wildcard",
				"private/release",
				{
					"./*": "./*.ts",
					"./release*": "./private/release*.ts",
					"./release": undefined,
				},
				"unverified",
			],
			[
				"that a pattern maps with an empty wildcard before more text",
				"private/release",
				{
					"./*": "./*.ts",
					"./rel*ease": "./private/rel*ease.ts",
					"./release": undefined,
				},
				"unverified",
			],
		] as const) {
			it.effect(`gives ${expected} for a wrapper behind an alias ${name}`, () =>
				Effect.gen(function* () {
					const directory = target.slice(0, target.lastIndexOf("/") + 1);
					const result = yield* outcome(
						linkPackage({
							"tsconfig.json": JSON.stringify({
								compilerOptions: {
									module: "preserve",
									allowImportingTsExtensions: true,
									noEmit: true,
									paths: {
										"deltafold/release": [`./packages/deltafold/${target}.ts`],
									},
								},
								include: [".deltafold/**/*"],
							}),
							"packages/deltafold/package.json": JSON.stringify({
								name: "deltafold",
								exports: {
									".": "./index.js",
									"./release": "./release.ts",
									...exports,
								},
							}),
							[`packages/deltafold/${target}.ts`]:
								'export * as Change from "./tools.ts";\n',
							[`packages/deltafold/${directory}tools.ts`]:
								'import { Change } from "deltafold";\nexport const make = (id: string) => Change.make("prefix/" + id);\n',
							[a]: `import { Change } from "deltafold/release";
export const item = Change.make("a")\`Text.\`;
`,
							[next]: select(importItem),
						}),
					);

					expect(result.ids).toEqual(["a"]);
					expect(result.files).toEqual({ [a]: expected });
				}),
			);
		}

		for (const [alias, target, expected] of [
			["src/release.ts", "./src/release.ts", "consume"],
			["dist/release.js", "./dist/release.js", "consume"],
			["dist/release.d.ts", "./dist/release.js", "consume"],
			["dist/release.d.mts", "./dist/release.mjs", "consume"],
			[
				"dist/release.d.ts",
				{ types: "./dist/release.d.ts", default: "./dist/release.js" },
				"consume",
			],
			[
				"release.ts",
				{ browser: "./release.ts", team: "./release.ts", default: "./release.ts" },
				"consume",
			],
			// Nothing shows that two files do the same.
			[
				"src/release.ts",
				{ team: "./src/release.ts", default: "./dist/release.js" },
				"unverified",
			],
			[
				"src/release.ts",
				{ browser: "./src/release.ts", default: "./src/release.js" },
				"unverified",
			],
			[
				"dist/release.d.ts",
				{ import: "./dist/release.mjs", default: "./dist/release.js" },
				"unverified",
			],
			[
				"types/release.d.ts",
				{ types: "./types/release.d.ts", default: "./dist/release.js" },
				"unverified",
			],
			[
				"src/release.ts",
				{
					source: "./src/release.ts",
					types: "./dist/release.d.ts",
					import: "./dist/release.mjs",
					default: "./dist/release.cjs",
				},
				"unverified",
			],
		] as const) {
			it.effect(
				`gives ${expected} for ${alias} as an entry of ${JSON.stringify(target)}`,
				() =>
					Effect.gen(function* () {
						const result = yield* outcome(
							linkPackage({
								"tsconfig.json": JSON.stringify({
									compilerOptions: {
										module: "preserve",
										allowImportingTsExtensions: true,
										allowJs: true,
										noEmit: true,
										paths: {
											"deltafold/release": [`./packages/deltafold/${alias}`],
										},
									},
									include: [".deltafold/**/*"],
								}),
								"packages/deltafold/package.json": JSON.stringify({
									name: "deltafold",
									exports: { ".": "./index.js", "./release": target },
								}),
								...Object.fromEntries(
									(typeof target === "string"
										? [target]
										: Object.values(target)
									).map((path) => [
										`packages/deltafold/${path.slice(2)}`,
										"export {};\n",
									]),
								),
								[`packages/deltafold/${alias}`]:
									'export * as Change from "deltafold-change";\n',
								"node_modules/deltafold-change/package.json":
									'{ "name": "deltafold-change", "types": "./index.d.ts" }',
								"node_modules/deltafold-change/index.d.ts": genuine,
								[a]: `import { Change } from "deltafold/release";
export const item = Change.make("a")\`Text.\`;
`,
								[next]: select(importItem),
							}),
						);

						expect(result.files).toEqual({ [a]: expected });
					}),
			);
		}

		for (const { exports, name, publishConfig } of [coreManifest, releaseManifest]) {
			for (const [shape, map, expected] of [
				["published", publishConfig.exports, "consume"],
				["workspace", exports, "unverified"],
			] as const) {
				it.effect(`gives ${expected} for the ${shape} exports of ${name}`, () =>
					Effect.gen(function* () {
						const namespace = name === "deltafold" ? "Change" : "ReleaseChange";
						const result = yield* outcome({
							[`node_modules/${name}/package.json`]: JSON.stringify({
								name,
								type: "module",
								exports: map,
							}),
							[`node_modules/${name}/dist/index.js`]: "export {};\n",
							[`node_modules/${name}/src/index.ts`]: 'export * from "../index.js";\n',
							[`node_modules/${name}/dist/index.d.ts`]: `export * from "../index.js";\n`,
							[a]: `import { ${namespace} } from "${name}";
export const item = ${namespace}.make("a", { bump: "patch" })\`Text.\`;
`,
							[next]: select(importItem),
						});

						expect(result.ids).toEqual(["a"]);
						expect(result.files).toEqual({ [a]: expected });
					}),
				);
			}
		}

		const factory = 'export { Change } from "deltafold";\n';
		const prefixing =
			'import { Change as Genuine } from "deltafold";\nexport const Change = { make: (id: string) => Genuine.make("prefix/" + id) };\n';
		const useFactory = `import { Change } from "../../tools/use.ts";
export const item = Change.make("a")\`Text.\`;
`;
		const conditional = { browser: "./tools/wrapper.ts", default: "./tools/factory.ts" };

		// Every import on the way to an id must lead to one file.
		for (const [name, imports, files, expected] of [
			["a factory of one file", { "#factory": "./tools/factory.ts" }, {}, "consume"],
			["a factory of another package", { "#factory": "deltafold" }, {}, "consume"],
			["a factory with a condition", { "#factory": conditional }, {}, "unverified"],
			[
				"a factory of another package with a condition",
				{ "#factory": { browser: "./tools/wrapper.ts", default: "deltafold" } },
				{},
				"unverified",
			],
			[
				"a factory behind a star",
				{ "#factory": "./tools/star.ts", "#inner": conditional },
				{ "tools/star.ts": 'export * from "#inner";\n' },
				"unverified",
			],
			[
				"a factory behind a star of a file with a condition",
				{ "#factory": { browser: "./tools/wrapper.ts", default: "./tools/star.ts" } },
				{ "tools/star.ts": 'export * from "./factory.ts";\n' },
				"unverified",
			],
			[
				"a factory in an object",
				{ "#inner": conditional },
				{
					"tools/object.ts":
						'import { Change } from "#inner";\nexport const all = { Change };\n',
					[a]: `import { all } from "../../tools/object.ts";
export const item = all.Change.make("a")\`Text.\`;
`,
				},
				"unverified",
			],
			[
				"an id with a condition",
				{ "#ids": { browser: "./tools/b.ts", default: "./tools/a.ts" } },
				{
					"tools/a.ts": 'export const id = "a";\n',
					"tools/b.ts": 'export const id = "b";\n',
					"tools/use.ts": 'export { id } from "#ids";\n',
					[a]: `import { Change } from "deltafold";
import { id } from "../../tools/use.ts";
export const item = Change.make(id)\`Text.\`;
`,
				},
				"unverified",
			],
			[
				"a package in the draft with a condition",
				{
					"#widgets": {
						browser: "./tools/other.ts",
						default: "./tools/widgets.ts",
					},
				},
				{
					"tools/widgets.ts":
						'export { widgets } from "../packages/widgets/.deltafold/package.ts";\n',
					"tools/other.ts":
						'export { react as widgets } from "../packages/react/.deltafold/package.ts";\n',
					[a]: 'import { Change } from "deltafold";\nexport const item = Change.make("a")`Text.`;\n',
					[next]: `import { ReleaseDraft } from "@deltafold/release";
import { group } from "../release.ts";
import { widgets } from "#widgets";
import { item } from "../changes/a.ts";
export const next = ReleaseDraft.make(group, { packages: [{ package: widgets, changes: [item] }] });
`,
				},
				"unverified",
			],
			// The manifest that maps an import can be above the nearest one of its target.
			...(
				[
					["another package", "./packages/widgets/factory.ts", "consume"],
					[
						"another package with a condition",
						{
							browser: "./tools/wrapper.ts",
							default: "./packages/widgets/factory.ts",
						},
						"unverified",
					],
				] as const
			).map(
				([place, target, result]) =>
					[
						`a factory of its own package in the directory of ${place}`,
						{},
						{
							"package.json": JSON.stringify({
								name: "acme",
								type: "module",
								exports: { "./factory": target },
							}),
							"packages/widgets/factory.ts": factory,
							"tools/use.ts": 'export { Change } from "acme/factory";\n',
						},
						result,
					] as const,
			),
			// Node takes the file as it is written, and the compiler can prefer another.
			...(
				[
					["a compiled path of a source", "./factory.js", {}, "consume"],
					[
						"a source beside its build",
						"./factory.js",
						{ "tools/factory.js": prefixing },
						"unverified",
					],
					["a path without an extension", "./factory", {}, "consume"],
					[
						"a path that also leads to an index",
						"./factory",
						{ "tools/factory/index.ts": prefixing },
						"unverified",
					],
				] as const
			).map(
				([place, specifier, more, result]) =>
					[
						`a factory behind ${place}`,
						{},
						{
							"tools/use.ts": `export { Change } from "${specifier}";\n`,
							...more,
						},
						result,
					] as const,
			),
			...(
				[
					["one path", ["./tools/factory.ts"], {}, "consume"],
					[
						"one of two paths",
						["./tools/factory.ts", "./tools/wrapper.ts"],
						{},
						"unverified",
					],
					[
						"a path without an extension, which a build can take",
						["./tools/factory"],
						{},
						"unverified",
					],
					[
						"a path that is not the installed package",
						["./tools/factory.ts"],
						{
							"node_modules/factory/package.json":
								'{ "name": "factory", "exports": "./index.js" }',
							"node_modules/factory/index.js": prefixing,
						},
						"unverified",
					],
				] as const
			).map(
				([place, targets, more, result]) =>
					[
						`a factory that a project maps to ${place}`,
						{},
						{
							"tsconfig.json": JSON.stringify({
								compilerOptions: {
									module: "preserve",
									resolveJsonModule: true,
									allowImportingTsExtensions: true,
									noEmit: true,
									paths: { factory: targets },
								},
								include: [".deltafold/**/*"],
							}),
							"tools/use.ts": 'export { Change } from "factory";\n',
							...more,
						},
						result,
					] as const,
			),
			// The draft must also show the package that gets the change.
			...(
				[
					["of one file", { "#name": "./tools/name.ts" }, "name", "consume"],
					[
						"with a condition",
						{ "#name": { browser: "./tools/other.ts", default: "./tools/name.ts" } },
						"name",
						"unverified",
					],
					...(
						[
							["null", null],
							["an empty list", []],
							["a path above the package", "./../acme/tools/name.ts"],
							["a path to an installed package", "./node_modules/name.ts"],
							["a number", 1],
						] as const
					).map(
						([target, value]) =>
							[
								`that ${target} blocks for one condition`,
								{
									"#name": {
										types: "./tools/name.ts",
										node: value,
										default: "./tools/name.ts",
									},
								},
								"name",
								"unverified",
							] as const,
					),
					[
						"of one file for each condition",
						{
							"#name": {
								types: "./tools/name.ts",
								node: "./tools/name.ts",
								default: "./tools/name.ts",
							},
						},
						"name",
						"consume",
					],
					[
						"that only a type checker gets",
						{ "#name": { types: "./tools/name.ts" } },
						"name",
						"unverified",
					],
					[
						"that only a type shows",
						{ "#name": "./tools/name.ts" },
						"typed",
						"unverified",
					],
				] as const
			).map(
				([place, mapped, exported, result]) =>
					[
						`a package name ${place}`,
						mapped,
						{
							"tools/name.ts":
								'export const name = "@acme/widgets";\nexport const typed = ["@acme/widgets" as const][0]!;\n',
							"tools/other.ts": 'export const name = "@acme/react";\n',
							"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { ${exported} } from "../../../tools/used-name.ts";
export const widgets = Package.make(${exported}, {});
`,
							"tools/used-name.ts": `export { ${exported} } from "#name";\n`,
							[a]: 'import { Change } from "deltafold";\nexport const item = Change.make("a")`Text.`;\n',
						},
						result,
					] as const,
			),
			// The compiler can keep the path of a link, and Node starts at the real path.
			...(
				[
					["the same package", "@acme/widgets", "values", {}, "consume"],
					["another package", "@acme/react", "values", {}, "unverified"],
					[
						"the same file",
						"@acme/widgets",
						"./other.ts",
						{ "node_modules/names/other.ts": linkTo("packages/names/other.ts") },
						"consume",
					],
					[
						"another file",
						"@acme/react",
						"./other.ts",
						{ "node_modules/names/other.ts": 'export const name = "@acme/widgets";\n' },
						"unverified",
					],
				] as const
			).map(
				([target, id, specifier, more, result]) =>
					[
						`a package name from a linked module whose real path leads to ${target} by ${specifier}`,
						{ "#name": "names" },
						{
							"packages/names/package.json":
								'{ "name": "names", "exports": "./index.ts" }',
							"packages/names/index.ts": `export { name } from "${specifier}";\n`,
							"packages/names/other.ts": `export const name = "${id}";\n`,
							"node_modules/names/package.json": linkTo(
								"packages/names/package.json",
							),
							"node_modules/names/index.ts": linkTo("packages/names/index.ts"),
							"packages/first/package.json":
								'{ "name": "values", "exports": "./index.ts" }',
							"packages/first/index.ts": 'export const name = "@acme/widgets";\n',
							"node_modules/values/package.json": linkTo(
								"packages/first/package.json",
							),
							"node_modules/values/index.ts": linkTo("packages/first/index.ts"),
							"packages/second/package.json":
								'{ "name": "values", "exports": "./index.ts" }',
							"packages/second/index.ts": `export const name = "${id}";\n`,
							...(id === "@acme/react" && {
								"packages/node_modules/values/package.json": linkTo(
									"packages/second/package.json",
								),
								"packages/node_modules/values/index.ts": linkTo(
									"packages/second/index.ts",
								),
							}),
							"tools/used-name.ts": 'export { name } from "#name";\n',
							"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/used-name.ts";
export const widgets = Package.make(name, {});
`,
							[a]: 'import { Change } from "deltafold";\nexport const item = Change.make("a")`Text.`;\n',
							...more,
						},
						result,
					] as const,
			),
			// What a description shows does not decide the id.
			[
				"a text with a condition",
				{ "#text": { browser: "./tools/b.ts", default: "./tools/a.ts" } },
				{
					"tools/a.ts": 'export const text = "a";\n',
					"tools/b.ts": 'export const text = "b";\n',
					"tools/use.ts": 'export { text } from "#text";\n',
					[a]: `import { Change } from "deltafold";
import { text } from "../../tools/use.ts";
export const item = Change.make("a")\`\${text}\`;
`,
				},
				"consume",
			],
		] satisfies ReadonlyArray<
			readonly [name: string, imports: object, files: Files, expected: string]
		>) {
			it.effect(`gives ${expected} for a change with ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"package.json": JSON.stringify({ name: "acme", type: "module", imports }),
						"tools/factory.ts": factory,
						"tools/wrapper.ts": prefixing,
						...("#factory" in imports && {
							"tools/use.ts": 'export { Change } from "#factory";\n',
						}),
						[a]: useFactory,
						[next]: select(importItem),
						...files,
					});

					expect(result.reasons).toEqual([]);
					expect(result.files).toEqual({ [a]: expected });
				}),
			);
		}

		const orders: ReadonlyArray<
			readonly [
				name: string,
				files: Files,
				uncertain: (id: string) => string,
				other: (id: string) => string,
				expected: string,
			]
		> = [
			[
				"a public entry with a condition",
				linkPackage({
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
							paths: { "deltafold/release": ["./packages/deltafold/entry.ts"] },
						},
						include: [".deltafold/**/*"],
					}),
					"packages/deltafold/package.json": JSON.stringify({
						name: "deltafold",
						exports: {
							".": "./index.js",
							"./release": { browser: "./other.ts", default: "./entry.ts" },
						},
					}),
					"packages/deltafold/other.ts": factory,
					"packages/deltafold/entry.ts": 'export * as Change from "./tools.ts";\n',
					"packages/deltafold/tools.ts":
						'import { Change } from "deltafold";\nexport const make = (id: string) => Change.make("prefix/" + id);\n',
				}),
				direct("deltafold/release"),
				(id) =>
					`import { make } from "../../packages/deltafold/tools.ts";\nexport const item = make("${id}")\`Text.\`;\n`,
				"unverified",
			],
			[
				"the package that a public entry takes its functions from",
				{
					"node_modules/deltafold/package.json": JSON.stringify({
						name: "deltafold",
						type: "module",
						exports: { ".": "./index.js", "./release": "./entry.js" },
					}),
					"node_modules/deltafold/entry.d.ts":
						'export * as Change from "deltafold-change";\n',
					"node_modules/deltafold-change/package.json":
						'{ "name": "deltafold-change", "types": "./index.d.ts" }',
					"node_modules/deltafold-change/index.d.ts": genuine,
				},
				(id) =>
					`import { make } from "deltafold-change";\nexport const item = make("${id}")\`Text.\`;\n`,
				direct("deltafold/release"),
				"consume",
			],
			[
				"a file behind a star",
				{
					"package.json": JSON.stringify({
						name: "acme",
						type: "module",
						imports: {
							"#factory": {
								browser: "./tools/wrapper.ts",
								default: "./tools/star.ts",
							},
						},
					}),
					"tools/factory.ts": factory,
					"tools/wrapper.ts": prefixing,
					"tools/star.ts": 'export * from "./factory.ts";\n',
					"tools/use.ts": 'export { Change } from "#factory";\n',
				},
				direct("../../tools/use.ts"),
				direct("../../tools/star.ts"),
				"consume",
			],
		];

		for (const [name, files, uncertain, other, expected] of orders) {
			for (const [first, second] of [
				[a, b],
				[b, a],
			] as const) {
				it.effect(`does not depend on the order of files for ${name} in ${first}`, () =>
					Effect.gen(function* () {
						const result = yield* outcome({
							...files,
							[first]: uncertain("one"),
							[second]: other("two"),
							[next]: select(
								'import { item } from "../changes/a.ts";\nimport { item as other } from "../changes/b.ts";',
								"item, other",
							),
						});

						expect(result.issues).toEqual([]);
						expect(result.files).toEqual({ [first]: "unverified", [second]: expected });
					}),
				);
			}
		}

		for (const [name, stars, expected] of [
			["only the inner package", ["deltafold-change"], "unverified"],
			["a public module first", ["deltafold/release", "deltafold-change"], "unverified"],
			["a public module last", ["deltafold-change", "deltafold/release"], "unverified"],
			["a module that gives the public one", ["../public.ts"], "consume"],
			["both branches to the function", ["deltafold-change", "../function.ts"], "consume"],
			["both branches in another order", ["../function.ts", "deltafold-change"], "consume"],
		] as const) {
			it.effect(`gives ${expected} for a factory behind stars of ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"node_modules/deltafold/package.json": JSON.stringify({
							name: "deltafold",
							type: "module",
							exports: { ".": "./index.js", "./release": "./entry.js" },
						}),
						"node_modules/deltafold/entry.d.ts":
							'export * as Change from "deltafold-change";\n',
						// The core package also gives the function itself here.
						"node_modules/deltafold/index.d.ts":
							'export * as Change from "deltafold-change";\nexport * as Package from "./package.js";\nexport * from "deltafold-change";\n',
						"function.ts": 'export * from "deltafold";\n',
						"node_modules/deltafold-change/package.json":
							'{ "name": "deltafold-change", "types": "./index.d.ts" }',
						"node_modules/deltafold-change/index.d.ts": genuine,
						"public.ts":
							'import { Change } from "deltafold/release";\nexport const make = Change.make;\n',
						"tools/use.ts": stars.map((from) => `export * from "${from}";\n`).join(""),
						[a]: 'import { make } from "../../tools/use.ts";\nexport const item = make("a")`Text.`;\n',
						[next]: select(importItem),
					});

					expect(result.files).toEqual({ [a]: expected });
				}),
			);
		}

		for (const [name, link, expected] of [
			["a link to the package", linkTo("packages/names/index.js"), "consume"],
			["a link to its manifest", 'export const name = "@acme/react";\n', "unverified"],
		] as const) {
			it.effect(`gives ${expected} for an alias of a package behind ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						"tsconfig.json": JSON.stringify({
							compilerOptions: {
								module: "preserve",
								allowImportingTsExtensions: true,
								allowJs: true,
								noEmit: true,
								paths: { names: ["./packages/names/index.js"] },
							},
							include: [".deltafold/**/*"],
						}),
						"packages/names/package.json":
							'{ "name": "names", "type": "module", "exports": "./index.js" }',
						"packages/names/index.js": 'export const name = "@acme/widgets";\n',
						"node_modules/names/package.json": linkTo("packages/names/package.json"),
						"node_modules/names/index.js": link,
						"tools/use.ts": 'export { name } from "names";\n',
						"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
						[a]: direct("deltafold")("a"),
						[next]: select(importItem),
					});

					expect(result.issues).toEqual([]);
					expect(result.files).toEqual({ [a]: expected });
				}),
			);
		}

		// The genuine function is also public under a name that always leads to one file.
		it.effect("gives unverified for a genuine function behind an entry with a condition", () =>
			Effect.gen(function* () {
				const result = yield* outcome({
					"node_modules/deltafold/package.json": JSON.stringify({
						name: "deltafold",
						type: "module",
						exports: {
							".": "./index.js",
							"./release": { browser: "./wrapper.js", default: "./entry.js" },
						},
					}),
					"node_modules/deltafold/entry.d.ts": 'export * as Change from "./change.js";\n',
					[a]: `import { Change } from "deltafold/release";
export const item = Change.make("a")\`Text.\`;
`,
					[next]: select(importItem),
				});

				expect(result.files).toEqual({ [a]: "unverified" });
			}),
		);

		// A change from a proven package is not enough when the package of the draft is not.
		it.effect("gives unverified for a change that an unproven draft assigns", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					"node_modules/@deltafold/release/package.json": JSON.stringify({
						name: "@deltafold/release",
						type: "module",
						exports: releaseManifest.exports,
					}),
					"node_modules/@deltafold/release/dist/index.js": "export {};\n",
					"node_modules/@deltafold/release/dist/index.d.ts":
						'export * from "../index.js";\n',
					[a]: `import { Change } from "deltafold";
export const item = Change.make("a")\`Text.\`;
`,
					[next]: select(importItem),
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.drafts).toHaveLength(1);
				expect(consumption(analysis, next)).toMatchObject([
					{ action: "retain", reason: "unverified" },
				]);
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

		const nothing = 'export * as Change from "./change.ts";\n';
		const entries: ReadonlyArray<
			readonly [
				specifier: string,
				alias: string,
				target: string,
				expected: string,
				isGenuine?: boolean,
			]
		> = [
			["deltafold/release", "release.mts", "./release.ts", "unverified"],
			["deltafold/release", "release.d.ts", "./release.ts", "unverified"],
			["deltafold", "index.mts", "./index.ts", "unverified"],
			["deltafold/release", "release.ts", "./release.mjs", "unverified"],
			["deltafold/release", "release.ts", "./release.js", "unverified"],
			["deltafold/release", "release.ts", "./release.ts", "consume", true],
			["deltafold/release", "release.d.mts", "./release.mjs", "consume", true],
			["deltafold/release", "release.d.cts", "./release.cjs", "consume", true],
		];

		for (const [specifier, alias, target, expected, isGenuine = false] of entries) {
			it.effect(`gives ${expected} for ${alias} when ${specifier} is ${target}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome(
						linkPackage({
							"tsconfig.json": JSON.stringify({
								compilerOptions: {
									module: "preserve",
									allowImportingTsExtensions: true,
									noEmit: true,
									paths: { [specifier]: [`./packages/deltafold/${alias}`] },
								},
								include: [".deltafold/**/*"],
							}),
							"packages/deltafold/package.json": JSON.stringify({
								name: "deltafold",
								exports: {
									".": "./index.js",
									"./release": "./main.ts",
									[specifier === "deltafold" ? "." : "./release"]: target,
								},
							}),
							"packages/deltafold/change.ts":
								'export { make } from "../../tools/genuine.js";\n',
							"tools/genuine.d.ts": genuine,
							"tools/genuine.js": "exports.make = () => {};\n",
							...(target.endsWith("js") && {
								[`packages/deltafold/${target.slice(2)}`]:
									'export * as Change from "./change.js";\n',
							}),
							...(specifier === "deltafold" && {
								"packages/deltafold/index.ts": nothing,
							}),
							"packages/deltafold/release.ts": nothing,
							[`packages/deltafold/${alias}`]: isGenuine
								? nothing
								: 'export * as Change from "./tools.ts";\nexport * as Package from "../../node_modules/genuine/package.js";\n',
							"packages/deltafold/tools.ts":
								'import { Change } from "../../node_modules/genuine/index.js";\nexport const make = (id: string) => Change.make("prefix/" + id);\n',
							[a]: `import { Change } from "${specifier}";
export const item = Change.make("a")\`Text.\`;
`,
							[next]: select(importItem),
						}),
					);

					expect(result.issues).toEqual([]);
					expect(result.ids).toEqual(["a"]);
					expect(result.files).toEqual({ [a]: expected });
				}),
			);
		}

		const indexes: ReadonlyArray<
			readonly [name: string, modules: Files, reasons: ReadonlyArray<string>]
		> = [
			[
				"re-exports a conflict beside a star",
				{ "outer.ts": 'export { version } from "./all.ts";\nexport * from "./3.ts";\n' },
				["UnsupportedIndex"],
			],
			[
				"re-exports a missing name beside a star",
				{ "outer.ts": 'export { version } from "./none.ts";\nexport * from "./3.ts";\n' },
				["UnsupportedIndex"],
			],
			[
				"exports an imported conflict beside a star",
				{
					"outer.ts":
						'import { version } from "./all.ts";\nexport { version };\nexport * from "./3.ts";\n',
				},
				["UnsupportedIndex"],
			],
			[
				"reaches a conflict through a second star",
				{
					"outer.ts": 'export * from "./inner.ts";\nexport * from "./3.ts";\n',
					"inner.ts": 'export { version } from "./all.ts";\n',
				},
				["UnsupportedIndex"],
			],
			[
				"re-exports one version beside a star",
				{ "outer.ts": 'export { version } from "./1.ts";\nexport * from "./3.ts";\n' },
				[],
			],
			[
				"re-exports a type beside a star",
				{
					"outer.ts": 'export type { version } from "./1.ts";\nexport * from "./3.ts";\n',
				},
				[],
			],
		];

		for (const [name, modules, reasons] of indexes) {
			it.effect(`gives ${reasons.length} issues for an index whose module ${name}`, () =>
				Effect.gen(function* () {
					const directory = "packages/widgets/.deltafold/versions";
					const result = yield* outcome({
						...Object.fromEntries(
							["1", "2", "3"].map((id) => [`${directory}/${id}.ts`, version(id)]),
						),
						[`${directory}/all.ts`]:
							'export * from "./1.ts";\nexport * from "./2.ts";\n',
						[`${directory}/none.ts`]: "export {};\n",
						...Object.fromEntries(
							Object.entries(modules).map(([path, text]) => [
								`${directory}/${path}`,
								text,
							]),
						),
						[`${directory}/index.ts`]:
							'import { version } from "./outer.ts";\nexport const versions = [version];\n',
						[a]: pending("a"),
						[next]: select(importItem),
					});

					expect(result).toMatchObject({
						reasons,
						files: { [a]: reasons.length === 0 ? "consume" : "uncertain" },
					});
				}),
			);
		}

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
		const plain = { "scripts/plain.cjs": 'require("../.deltafold/changes/a.cts");\n' };
		const child = {
			"scripts/child/package.json": '{ "main": "../../.deltafold/changes/a.cts" }',
		};
		const sibling = {
			"packages/react/package.json": siblingPackage("../../.deltafold/changes/a.cts"),
		};
		const entries = {
			"./files/*": "./.deltafold/changes/*.cts",
			"./other": "./src/other.cts",
		};
		const entry = {
			"package.json": JSON.stringify({
				name: "acme",
				exports: {
					...entries,
					"./active": { types: "./src/other.cts", default: "./.deltafold/changes/a.cts" },
				},
			}),
		};
		const consumers: ReadonlyArray<
			readonly [name: string, outcome: string, path: string, text: string, files?: Files]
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
				"mentioned",
				"src/use.ts",
				`import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const use = load(${load});`,
			],
			[
				"a created require with another base",
				"mentioned",
				"src/use.ts",
				'import { createRequire } from "node:module";\nconst load = createRequire(new URL("../package.json", import.meta.url));\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			[
				"a renamed createRequire",
				"mentioned",
				"src/use.ts",
				`import { createRequire as from } from "node:module";\nconst require = from(import.meta.url);\nexport const use = require(${load});`,
			],
			[
				"a created require that is called at once",
				"mentioned",
				"src/use.ts",
				`import * as module from "node:module";\nexport const use = module.createRequire(import.meta.url)(${load});`,
			],
			[
				"a created require from another module",
				"mentioned",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			[
				"an imported loader named require",
				"mentioned",
				"src/use.ts",
				'import { load as require } from "../tools/load.ts";\nexport const use = require("acme/active");',
				entry,
			],
			[
				"an imported loader named require and a path",
				"mentioned",
				"src/use.ts",
				'import { load as require } from "../tools/load.ts";\nexport const use = require("./.deltafold/changes/a.cts");',
			],
			[
				"an imported loader in a constant",
				"mentioned",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nconst go = load;\nexport const use = go("acme/active");',
				entry,
			],
			[
				"an imported loader in a namespace",
				"mentioned",
				"src/use.ts",
				'import * as tools from "../tools/index.ts";\nexport const use = tools.load("acme/active");',
				entry,
			],
			[
				"a required loader",
				"mentioned",
				"src/use.cts",
				'const { load } = require("../tools/load");\nexport const use = load("./.deltafold/changes/a.cts");',
			],
			...(
				[
					['require(("acme/active"))', "imported"],
					['require("acme/active" as const)', "imported"],
					['(require)("acme/active")', "imported"],
					['require["resolve"]("acme/active")', "imported"],
					['(0, require)("acme/active")', "mentioned"],
					['module.require("acme/active")', "mentioned"],
					['((path: string) => require(path))("acme/active")', "mentioned"],
					['import(("acme/active"))', "imported"],
					['import(true ? "acme/active" : "acme/other")', "mentioned"],
				] as const
			).map(
				([call, expected]) =>
					[call, expected, "src/use.cts", `export const use = ${call};`, entry] as const,
			),
			...(
				[
					[
						`declare const require: (name: string) => unknown;\nexport const use = require(${load});`,
						"imported",
					],
					[
						'declare const require: (name: string) => unknown;\nexport const use = require("acme/active");',
						"imported",
					],
					[
						`declare function require(name: string): unknown;\nexport const use = require(${load});`,
						"imported",
					],
					[
						`declare global {\n\tvar require: (name: string) => unknown;\n}\nexport const use = require(${load});`,
						"imported",
					],
					[
						'declare const require: (name: string) => unknown;\nconst load = require;\nexport const use = load("acme/active");',
						"mentioned",
					],
					[
						'declare const load: (name: string) => unknown;\nexport const use = load("acme/active");',
						"mentioned",
					],
				] as const
			).map(
				([text, expected]) =>
					[
						`the declaration in ${text.split("\n").join(" ")}`,
						expected,
						"src/use.cts",
						text,
						entry,
					] as const,
			),
			[
				"a real function named require",
				"mentioned",
				"src/use.ts",
				`function require(name: string) {\n\treturn name;\n}\nexport const use = require(${load});`,
			],
			[
				"a loader from a chain of modules",
				"mentioned",
				"src/use.ts",
				'import { read } from "../tools/alias.ts";\nexport const use = read("acme/active");',
				entry,
			],
			[
				"a loader from a chain of modules named require",
				"mentioned",
				"src/use.ts",
				'import { read as require } from "../tools/alias.ts";\nexport const use = require("acme/active");',
				entry,
			],
			[
				"a loader in an object from a chain of modules",
				"mentioned",
				"src/use.ts",
				'import { tools } from "../tools/alias.ts";\nexport const use = tools.read(("acme/active"));',
				entry,
			],
			[
				"a loader that the module gives to a callback",
				"mentioned",
				"src/use.ts",
				'import { run } from "../tools/alias.ts";\nexport const use = run((load) => load("acme/active"));',
				entry,
			],
			[
				"require in an object",
				"mentioned",
				"src/use.cts",
				'const tools = { require };\nexport const use = tools.require("acme/active");',
				entry,
			],
			[
				"a loader from a package",
				"mentioned",
				"src/use.ts",
				'import fresh from "fresh";\nexport const use = fresh("acme/active");',
				entry,
			],
			[
				"a package that gets another path",
				"consume",
				"src/use.ts",
				'import fresh from "fresh";\nexport const use = fresh("acme/other");',
			],
			[
				"a chain of modules without a loader",
				"consume",
				"src/use.ts",
				'import { print } from "../tools/plain.ts";\nexport const use = print("acme/other");',
			],
			[
				"a parameter named require beside another import",
				"mentioned",
				"src/use.ts",
				`import { other } from "./other.cts";\nexport const use = (require: (path: string) => unknown) => [other, require(${load})];`,
			],
			[
				"a renamed require",
				"mentioned",
				"src/use.cts",
				`const load = require;\nexport const use = load(${load});`,
			],
			[
				"a package's own export",
				"imported",
				"src/use.cts",
				'export const use = require("acme/active");',
				entry,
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
				"mentioned",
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
				"draft-in-use",
				"src/use.cts",
				'export const use = require("#changes/a.cts");',
			],
			[
				"a parameter named require",
				"mentioned",
				"src/use.ts",
				`export const use = (require: (path: string) => unknown) => require(${load});`,
			],
			[
				"an unresolved alias in an import",
				"draft-in-use",
				"src/use.ts",
				'export * from "@/unknown";',
			],
			["a missing package", "consume", "src/use.ts", 'export * from "missing/other";'],
			[
				"a directory whose manifest names the file",
				"imported",
				"src/use.cts",
				'export const use = require("../scripts/child");',
				child,
			],
			[
				"a loader and a directory whose manifest names the file",
				"mentioned",
				"src/use.cts",
				'const load = require;\nexport const use = load("../scripts/child");',
				child,
			],
			[
				"a file outside every project that requires it",
				"imported",
				"src/use.cts",
				'export const use = require("../scripts/plain.cjs");',
				plain,
			],
			[
				"another package whose export is the file",
				"imported",
				"src/use.cts",
				'export const use = require("@acme/react/guide");',
				sibling,
			],
			[
				"a loader from the root and a file that requires it",
				"imported",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nexport const use = load("./scripts/plain.cjs");',
				plain,
			],
			[
				"a loader that a caller passes and a file that requires it",
				"imported",
				"src/use.ts",
				'import { run } from "../tools/alias.ts";\nexport const use = run((load) => load("./scripts/plain.cjs"));',
				plain,
			],
			[
				"a loader from the root and a durable file",
				"consume",
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nexport const use = load("./src/other.cts");',
			],
			[
				"a loader from an unknown directory and any file",
				"consume",
				"src/use.ts",
				'import { load } from "../tools/unknown.ts";\nexport const use = load("./src/other.cts");',
			],
			[
				"a loader from an unknown directory and a package",
				"consume",
				"src/use.cts",
				'import { load } from "../tools/unknown.ts";\nexport const use = load("node:fs");',
			],
			[
				"a directory whose manifest names another file",
				"consume",
				"src/use.cts",
				'export const use = require("../scripts/durable");',
			],
			...(
				[
					["the pending file", "imported", "../.deltafold/changes/a.cts?raw"],
					["the draft", "draft-in-use", "../.deltafold/drafts/next.ts?raw"],
					["an alias of the pending file", "mentioned", "@changes/a"],
					["another file", "consume", "./other.cts?raw"],
				] as const
			).map(
				([target, expected, specifier]) =>
					[
						`a declared module for ${target}`,
						expected,
						"src/consumer.ts",
						`import text from "${specifier}";\nexport { text };`,
						{
							"src/raw.d.ts": ["*?raw", "@changes/*"]
								.map(
									(name) =>
										`declare module "${name}" {\n\tconst source: string;\n\texport default source;\n}\n`,
								)
								.join(""),
						},
					] as const,
			),
			[
				"another module",
				"consume",
				"src/use.cts",
				'export const use = require("./other.cts");',
			],
		];

		for (const [name, expected, path, text, files] of consumers) {
			it.effect(`gives ${expected} for a pending file and ${name}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						"package.json": JSON.stringify({ name: "acme", exports: entries }),
						"src/other.cts": "export const other = 1;\n",
						"scripts/durable/package.json": '{ "main": "../../src/other.cts" }',
						"tools/index.ts": 'export * from "./load.ts";\n',
						"tools/unknown.ts":
							'import { createRequire } from "node:module";\nexport const load = createRequire(process.cwd());\n',
						"tools/alias.ts":
							'import { load } from "./load.ts";\nexport const read = load;\nexport const tools = { read };\nexport const run = <A>(use: (load: (path: string) => unknown) => A) => use(load);\n',
						"tools/plain.ts":
							'import { other } from "../src/other.cts";\nexport const print = (path: string) => [path, other];\n',
						"node_modules/fresh/package.json":
							'{ "name": "fresh", "types": "./index.d.ts" }',
						"node_modules/fresh/index.d.ts":
							"declare const fresh: (path: string) => unknown;\nexport default fresh;\n",
						"tools/load.ts":
							'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("../package.json", import.meta.url));\n',
						[cts]: pending("a"),
						...files,
						[path]: `${text}\n`,
						[next]: select('import { item } from "../changes/a.cts";'),
					});
					const [file] = consumption(analysis, next);

					expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
					expect(file).toMatchObject(
						expected === "consume" ? { action: expected } : { reason: expected },
					);

					if (file?.action === "retain")
						// Another file in the case can be the one that names the pending file.
						expect(file.subjects).toContain(
							files === plain ? "scripts/plain.cjs" : path,
						);
				}),
			);
		}
	});

	describe("references", () => {
		/** Without `allowJs`, and without the sources, no project includes most of the code. */
		const config = JSON.stringify({
			compilerOptions: {
				module: "preserve",
				allowJs: false,
				allowImportingTsExtensions: true,
				noEmit: true,
			},
			include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
		});
		const requiresA = 'require("../.deltafold/changes/a.ts");\n';
		const cases: ReadonlyArray<
			readonly [
				name: string,
				files: Files,
				reason: string | undefined,
				subjects?: ReadonlyArray<string>,
			]
		> = [
			[
				"a caller's loader and a file that requires the pending file",
				{
					"src/use.ts":
						'export const use = (load: (path: string) => unknown) => load("./scripts/plain.cjs");\n',
					"scripts/plain.cjs": requiresA,
				},
				"imported",
				["scripts/plain.cjs"],
			],
			[
				"an ordinary callback",
				{ "src/use.ts": "export const use = (x: string) => x;\nuse('./other.ts');\n" },
				undefined,
			],
			[
				"declarations that hide a loader",
				{
					"tools/load.d.cts": "export declare const load: (path: string) => unknown;\n",
					"tools/load.cjs": "exports.load = require;\n",
					"tools/bridge.cjs": requiresA,
					"src/use.ts":
						'import { load } from "../tools/load.cjs";\nload("./bridge.cjs");\n',
				},
				"imported",
				["tools/bridge.cjs"],
			],
			[
				"an importer in a project that the compiler does not load",
				{
					"packages/app/tsconfig.json": '{ "include": ["src"] }',
					"packages/app/src/use.ts":
						'export * from "../../../.deltafold/changes/a.ts";\n',
				},
				"imported",
				["packages/app/src/use.ts"],
			],
			[
				"an alias in a project that the compiler does not load",
				{ "packages/app/src/use.ts": 'export * from "@changes/a";\n' },
				"mentioned",
				["packages/app/src/use.ts"],
			],
			[
				"an alias of another file in a project that the compiler does not load",
				{ "packages/app/src/use.ts": 'export * from "@/other";\n' },
				undefined,
			],
			[
				"a config that gives the pending file another name",
				{
					"packages/app/tsconfig.json":
						'{\n\t// Aliases\n\t"compilerOptions": { "paths": { "timeout": ["../../.deltafold/changes/a.ts"] } }\n}',
				},
				"mentioned",
				["packages/app/tsconfig.json"],
			],
			[
				"a manifest that exports the pending file",
				{
					"package.json":
						'{ "name": "acme", "exports": { "./active": "./.deltafold/changes/a.ts" } }',
				},
				"mentioned",
				["package.json"],
			],
			[
				"a script that runs the pending file",
				{ "package.json": '{ "scripts": { "try": "node .deltafold/changes/a.ts" } }' },
				"mentioned",
				["package.json"],
			],
			[
				"manifests that name files like the pending file",
				{
					"package.json":
						'{ "main": "./a.js", "exports": { "./a": "./dist/a.js" }, "scripts": { "a": "a ./a.ts" } }',
				},
				undefined,
			],
			...(
				[
					'load("./a.ts")',
					'load("../changes/a.js")',
					"load(`${root}/.deltafold/changes/a.ts`)",
					'load(path.join(directory, "a.ts"))',
					'load("C:\\\\work\\\\.deltafold\\\\changes\\\\a.ts")',
					'load("./a.ts?raw")',
					'load("./linked/a.ts")',
					'const paths = ["../.deltafold/changes/a.ts"]',
				] as const
			).map(
				(text) =>
					[
						text,
						{ "scripts/use.mjs": `${text};\n` },
						"mentioned",
						["scripts/use.mjs"],
					] as const,
			),
			...(
				[
					'load("./a.cts")',
					'load("a")',
					'load("https://example.com/changes/a.ts")',
					'load("../other/a.ts")',
					'import "./a.ts"',
					'require("./a")',
					"// See .deltafold/changes/a.ts.",
				] as const
			).map(
				(text) =>
					[
						text,
						{
							"scripts/use.cjs": `${text};\n`,
							"scripts/a.ts": "export {};\n",
							"other/a.ts": "export {};\n",
						},
						undefined,
					] as const,
			),
			[
				"a require beside a comment with that word",
				{
					"scripts/use.cjs": '// These tests require a file.\nrequire("./a.ts");\n',
					"scripts/a.ts": "export {};\n",
				},
				undefined,
			],
			[
				"a loader that takes the name require",
				{
					"scripts/use.cjs":
						'const load = (require) => require("./a.ts");\nload(other);\n',
					"scripts/a.ts": "export {};\n",
				},
				"mentioned",
				["scripts/use.cjs"],
			],
			...(
				[
					[`import "../${a}?rev=1";\n`, "imported"],
					[`import "../${a}#test";\n`, "imported"],
					['import "../.deltafold/changes/%61.ts";\n', "imported"],
					[`await import("../${next}?rev=1");\n`, "draft-in-use"],
				] as const
			).flatMap(([text, reason]) =>
				["src/use.ts", "scripts/use.mjs"].map(
					(path) =>
						[`${path} with ${text.trim()}`, { [path]: text }, reason, [path]] as const,
				),
			),
			[
				"an import of a private name",
				{
					"package.json": '{ "name": "acme", "imports": { "#a": "./src/a.ts" } }',
					"src/a.ts": "export {};\n",
					"src/use.ts": 'import "#a";\nimport "./a.ts?rev=1";\n',
				},
				undefined,
			],
			...(
				[
					["an import", 'import "../.private/use.cjs";\n'],
					["a loader", 'createRequire(import.meta.url)("../.private/use.cjs");\n'],
					["a loader without an extension", 'createRequire(base)("../.private/use");\n'],
				] as const
			).map(
				([by, text]) =>
					[
						`a hidden file that ${by} reaches`,
						{
							"src/use.ts": text,
							".private/use.cjs": 'require("./more.cjs");\n',
							".private/more.cjs": requiresA,
						},
						"imported",
						[".private/more.cjs"],
					] as const,
			),
			[
				"a hidden file with the name of another file",
				{
					"src/use.ts": 'import "../.private/use.cjs";\n',
					".private/use.cjs": 'const load = require;\nload("./more.cjs");\n',
					".private/more.cjs": requiresA,
					"src/more.cjs": "exports.more = 1;\n",
				},
				"imported",
				[".private/more.cjs"],
			],
			...(
				[
					["another directory", "tools/load.ts", 'load("./.private/use.cjs");\n'],
					[
						"another directory, without an extension",
						"tools/load.ts",
						'load("./.private/use");\n',
					],
					[
						"another directory, with a computed start",
						"tools/load.ts",
						"load(`${root}/.private/use.cjs`);\n",
					],
					["a hidden directory", "tools/.private/load.ts", 'load("./use.cjs");\n'],
				] as const
			).map(
				([from, supplier, call]) =>
					[
						`a hidden file and a loader from ${from}`,
						{
							[supplier]:
								'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
							"src/use.ts": `import { load } from "../${supplier}";\n${call}`,
							"tools/.private/use.cjs": 'require("../../.deltafold/changes/a.ts");\n',
						},
						"imported",
						["tools/.private/use.cjs"],
					] as const,
			),
			[
				"a hidden file and a loader that starts in its directory",
				{
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("./.private/", import.meta.url));\n',
					"src/use.ts": 'import { load } from "../tools/load.ts";\nload("./use.cjs");\n',
					"tools/.private/use.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["tools/.private/use.cjs"],
			],
			...[
				".-private/use.cjs",
				".my files/use it.cjs",
				".día/文件.cjs",
				".private/[id]/{a,b}.cjs",
				".private/(group)/!use.cjs",
				"..private/use.cjs",
			].map(
				(path) =>
					[
						`a loader from another directory that gets ./${path}`,
						{
							"src/use.ts": `load("./${path}");\n`,
							[`tools/${path}`]: `require("${"../".repeat(path.split("/").length)}.deltafold/changes/a.ts");\n`,
						},
						"imported",
						[`tools/${path}`],
					] as const,
			),
			...(
				[
					["a loader from another directory", "tools/load.ts", "./.private/use"],
					["a loader in the module", "src/other.ts", "../tools/.private/use"],
				] as const
			).map(
				([by, supplier, target]) =>
					[
						`a constant without an extension and ${by}`,
						{
							[supplier]:
								'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
							"src/use.ts": `import { load } from "../${supplier}";\nconst target = "${target}";\nload(target);\n`,
							"tools/.private/use.js": 'require("../../.deltafold/changes/a.ts");\n',
						},
						"imported",
						["tools/.private/use.js"],
					] as const,
			),
			[
				"a constant without an extension that a manifest maps to the pending file",
				{
					"src/use.cjs":
						'const load = require;\nconst target = "../linked/current";\nload(target);\n',
					"linked/current/package.json": '{ "main": "../../.deltafold/changes/a.ts" }',
				},
				"mentioned",
				["linked/current/package.json", "src/use.cjs"],
			],
			[
				"the last of many hidden paths",
				{
					"src/use.ts": Array.from(
						{ length: 400 },
						(_, index) => `load("./.private/use-${index}.cjs");\n`,
					).join(""),
					"tools/.private/use-399.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["tools/.private/use-399.cjs"],
			],
			[
				"a manifest that names a hidden file with a space",
				{
					"packages/app/package.json": '{ "main": "./.my files/use it.cjs" }',
					"packages/app/.my files/use it.cjs":
						'require("../../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["packages/app/.my files/use it.cjs"],
			],
			[
				"a hidden directory with an entry and a loader from another directory",
				{
					"src/use.ts": 'load("./.private/helper");\n',
					"tools/.private/helper/package.json": '{ "main": "./run.cjs" }',
					"tools/.private/helper/run.cjs":
						'require("../../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["tools/.private/helper/run.cjs"],
			],
			...(
				[
					["the pending file", "changes/a.ts", "mentioned"],
					["the pending file without its extension", "changes/a", "mentioned"],
					["the draft", "drafts/next.ts", "draft-in-use"],
				] as const
			).map(
				([target, path, reason]) =>
					[
						`a hidden directory whose main is ${target}`,
						{
							"src/use.ts": 'load("./.private/helper");\n',
							"tools/.private/helper/package.json": JSON.stringify({
								main: `../../../.deltafold/${path}`,
							}),
						},
						reason,
						["tools/.private/helper/package.json"],
					] as const,
			),
			...(
				[
					[
						"import() of a constant",
						'const target = "#tools/run";\nawait import(target);\n',
					],
					["import() of a string", 'await import("#tools/run");\n'],
					["require of a constant", 'const target = "#tools/run";\nrequire(target);\n'],
					[
						"an imported loader",
						'import { load } from "./load.mjs";\nconst target = "#tools/run";\nload(target);\n',
					],
				] as const
			).map(
				([by, text]) =>
					[
						`a mapped name that leads to a hidden file through ${by}`,
						{
							"scripts/package.json":
								'{ "imports": { "#tools/*": "./.private/*.cjs" } }',
							"scripts/.private/run.cjs":
								'require("../../.deltafold/changes/a.ts");\n',
							"scripts/load.mjs":
								'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
							"scripts/use.mjs": text,
						},
						"imported",
						["scripts/.private/run.cjs"],
					] as const,
			),
			...[".my%20files", "%2emy%20files", ".my files"].map(
				(directory) =>
					[
						`a loader that starts in the URL ./${directory}/`,
						{
							"tools/load.ts": `import { createRequire } from "node:module";\nexport const load = createRequire(new URL("./${directory}/", import.meta.url));\n`,
							"src/use.ts":
								'import { load } from "../tools/load.ts";\nconst target = "./use.cjs";\nload(target);\n',
							"tools/.my files/use.cjs":
								'require("../../.deltafold/changes/a.ts");\n',
						},
						"imported",
						["tools/.my files/use.cjs"],
					] as const,
			),
			...(
				[
					["./.private/dir", "dir/Index.js"],
					["./.private/dir/index.js", "dir/Index.JS"],
					["./.private/upper.js", "upper.JS"],
					["./.private/upper", "Upper.JS"],
				] as const
			).map(
				([path, file]) =>
					[
						`${path} and ${file} when the disk keeps letter case`,
						{
							"tools/load.ts":
								'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
							"src/use.ts": `import { load } from "../tools/load.ts";\nload("${path}");\n`,
							[`tools/.private/${file}`]: `require("${"../".repeat(file.split("/").length + 1)}.deltafold/changes/a.ts");\n`,
						},
						undefined,
					] as const,
			),
			...(
				[
					["an alias of require", 'const load = require;\nload(".");\n'],
					["a constant", 'const target = ".";\nrequire(target);\n'],
					["parentheses", 'const target = ".";\nrequire((target));\n'],
					["module.require", 'module.require(".");\n'],
					["the last of two values", '(0, require)(".");\n'],
					[
						"a renamed createRequire",
						'const { createRequire: make } = require("node:module");\nconst load = make(__filename);\nload(".");\n',
					],
					[
						"a loader in an object",
						'const tools = { load: require };\ntools.load(".");\n',
					],
				] as const
			).map(
				([by, text]) =>
					[
						`the entry of a hidden directory through ${by}`,
						{
							"src/use.ts": 'import "../tools/.private/use.cjs";\n',
							"tools/.private/use.cjs": text,
							"tools/.private/package.json": '{ "main": "./run.cjs" }',
							"tools/.private/run.cjs": 'require("../../.deltafold/changes/a.ts");\n',
						},
						"imported",
						["tools/.private/run.cjs"],
					] as const,
			),
			...["./.private/package.json", "./.private/"].flatMap((base) =>
				['load(".");', 'load("./");', 'const target = ".";\nload(target);'].flatMap(
					(call) =>
						(
							[
								[
									"its own module",
									`export const load = make(BASE);\n${call}\n`,
									"",
								],
								["another module", "export const load = make(BASE);\n", call],
							] as const
						).map(
							([by, loads, use]) =>
								[
									`${JSON.stringify(call)} with the base ${base} in ${by}`,
									{
										"tools/load.mjs": `import { createRequire as make } from "node:module";\n${loads.replace("BASE", `new URL("${base}", import.meta.url)`)}`,
										"src/use.ts": `import { load } from "../tools/load.mjs";\n${use}\n`,
										"tools/.private/package.json": '{ "main": "./run.cjs" }',
										"tools/.private/run.cjs":
											'require("../../.deltafold/changes/a.ts");\n',
									},
									"imported",
									["tools/.private/run.cjs"],
								] as const,
						),
				),
			),
			...(
				[
					['require("../tools/.private/plugin.d.ts");', "tools/.private/plugin.d.ts"],
					['require("../tools/plugin.d.ts");', "tools/plugin.d.ts"],
					['require("../tools/.private/plugin.d.cts/");', "tools/.private/plugin.d.cts"],
					[
						'const target = "./.private/plugin.d.ts";\nload(target);',
						"tools/.private/plugin.d.ts",
					],
				] as const
			).flatMap(([call, directory]) =>
				(
					[
						["index.js", {}],
						["run.cjs", { [`${directory}/package.json`]: '{ "main": "./run.cjs" }' }],
					] as const
				).map(
					([file, files]) =>
						[
							`${call} and the file ${directory}/${file}`,
							{
								"scripts/use.cjs": `${call}\n`,
								...files,
								[`${directory}/${file}`]: `require("${"../".repeat(directory.split("/").length)}.deltafold/changes/a.ts");\n`,
							},
							"imported",
							[`${directory}/${file}`],
						] as const,
				),
			),
			[
				"a hidden declaration file",
				{
					"scripts/use.cjs": 'require("../tools/.private/plugin.d.ts");\n',
					"tools/.private/plugin.d.ts": 'import "../../.deltafold/changes/a.ts";\n',
				},
				undefined,
			],
			[
				"a hidden loader that wraps import()",
				{
					"tools/.private/load.mjs": "export const load = (path) => import(path);\n",
					"src/use.ts":
						'import { load } from "../tools/.private/load.mjs";\nload("./use.cjs");\n',
					"tools/.private/use.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["tools/.private/use.cjs"],
			],
			[
				"a hidden directory with the name of a file",
				{
					"src/use.ts": 'load("./.private/file.js");\n',
					"tools/.private/file.js/index.js":
						'require("../../../.deltafold/changes/a.ts");\n',
				},
				"imported",
				["tools/.private/file.js/index.js"],
			],
			...(
				[
					["the main of", "package.json", '{ "main": "./run.cjs" }', "run.cjs"],
					["the index of", "note.txt", "", "index.js"],
				] as const
			).flatMap(([entry, other, content, run]) =>
				["tools/.private", "tools/files"].map(
					(directory) =>
						[
							`${entry} ${directory}/file.js beside file.ts`,
							{
								"tools/load.ts":
									'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
								"src/use.ts": `import { load } from "../tools/load.ts";\nconst target = "./${directory.slice(6)}/file.js";\nload(target);\n`,
								[`${directory}/file.ts`]: "export const file = 1;\n",
								[`${directory}/file.js/${other}`]: content,
								[`${directory}/file.js/${run}`]:
									'require("../../../.deltafold/changes/a.ts");\n',
							},
							"imported",
							[`${directory}/file.js/${run}`],
						] as const,
				),
			),
			...(["use.D.cts", "use.D.ts", "use.d.TS"] as const).map(
				(file) =>
					[
						`a source named ${file}`,
						{ [`scripts/${file}`]: 'require("../.deltafold/changes/a.ts");\n' },
						"imported",
						[`scripts/${file}`],
					] as const,
			),
			[
				"a declaration file",
				{ "scripts/use.d.cts": 'require("../.deltafold/changes/a.ts");\n' },
				undefined,
			],
			[
				"a file with an extension in capital letters",
				{ "tools/upper.JS": 'require("../.deltafold/changes/a.ts");\n' },
				"imported",
				["tools/upper.JS"],
			],
			[
				"a script that runs a hidden file",
				{
					"package.json": '{ "scripts": { "try": "node .private/use.cjs" } }',
					".private/use.cjs": requiresA,
				},
				"imported",
				[".private/use.cjs"],
			],
			...(
				[
					['exec("node .private/run");', "run.js"],
					["exec(`set -e\nnode .private/run --all\n`);", "run.js"],
					[String.raw`exec("node \"./.private/run\"");`, "run.js"],
					['exec("node .private/jobs");', "jobs/index.js"],
					['exec("node ./.private");', "index.js"],
					['exec("node .private");', "index.js"],
					['exec("cd tools && node .private/");', "index.js"],
				] as const
			).map(
				([command, file]) =>
					[
						`a command without an extension for a hidden file, ${command}`,
						{
							"src/use.ts": `${command}\n`,
							[`tools/.private/${file}`]: `require("${"../".repeat(file.split("/").length + 1)}.deltafold/changes/a.ts");\n`,
						},
						"imported",
						[`tools/.private/${file}`],
					] as const,
			),
			...(
				[
					[String.raw`exec("node .O\\'Brien/run");`, ".O'Brien"],
					['exec("node .private!/run");', ".private!"],
					[`exec("node .'private'/run");`, ".private"],
					['exec("node ./.private!");', ".private!"],
					['exec("node .private!");', ".private!"],
					['exec("node .private,ci/run");', ".private,ci"],
					['exec("node .private=ci/run");', ".private=ci"],
					['exec("node .private(ci)/run");', ".private(ci)"],
					['exec("node --file=.private,ci/run");', ".private,ci"],
					[`exec("sh -c 'node .private=ci/run'");`, ".private=ci"],
					[String.raw`exec("node\t.private/run");`, ".private"],
					[String.raw`exec("node\t.private,ci/run");`, ".private,ci"],
					['exec("cd tools&&.private/run");', ".private"],
					['exec("true;.private/run");', ".private"],
					['exec("node<.private/run");', ".private"],
					['spawn("node", ["--import=.private/run"]);', ".private"],
					['spawn("node", [".private"]);', ".private"],
				] as const
			).map(
				([command, directory]) =>
					[
						`a command for a hidden directory with punctuation, ${command}`,
						{
							"invoke.cjs": `${command}\n`,
							[`${directory}/run.js`]: 'require("../.deltafold/changes/a.ts");\n',
							[`${directory}/index.js`]: 'require("./run.js");\n',
						},
						"imported",
						[`${directory}/run.js`],
					] as const,
			),
			[
				"a script without an extension for a hidden directory",
				{
					"package.json": '{ "scripts": { "try": "node .private" } }',
					".private/index.js": 'require("../.deltafold/changes/a.ts");\n',
				},
				"imported",
				[".private/index.js"],
			],
			[
				"a command for another hidden file",
				{
					"src/use.ts": 'exec("node .private/other");\n',
					"tools/.private/run.js": 'require("../../.deltafold/changes/a.ts");\n',
				},
				undefined,
			],
			[
				"a hidden file with another name than the one a loader gets",
				{
					"src/use.ts": 'load("./.private/other.cjs");\n',
					"tools/.private/use.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				undefined,
			],
			[
				"a main without an extension",
				{
					"packages/entry/package.json": '{ "name": "entry", "main": "./run" }',
					"packages/entry/run.cjs": 'require("../../.deltafold/changes/a.ts");\n',
					"src/use.ts": 'import "entry";\n',
				},
				"imported",
				["packages/entry/run.cjs"],
			],
			[
				"a private name that a declared module hides",
				{
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
						},
						include: ["src/**/*", ".deltafold/**/*", "packages/*/.deltafold/**/*"],
					}),
					"package.json": JSON.stringify({
						name: "acme",
						type: "module",
						imports: { "#assets/*": "./assets/*" },
					}),
					"assets/logo.svg": "<svg/>\n",
					"src/assets.d.ts":
						'declare module "#assets/*" {\n\tconst path: string;\n\texport default path;\n}\n',
					"src/use.ts": 'import logo from "#assets/logo.svg";\nexport { logo };\n',
				},
				undefined,
			],
			...["#preview", "?rev=1"].map(
				(suffix) =>
					[
						`an export of the pending file with ${suffix}`,
						{
							"package.json": JSON.stringify({
								name: "acme",
								type: "module",
								exports: { "./current": `./${a}${suffix}` },
							}),
							"src/use.ts": 'import "acme/current";\n',
						},
						"imported",
						["src/use.ts"],
					] as const,
			),
			[
				"a durable hidden file that an import reaches",
				{
					"src/use.ts": 'import "../.private/use.cjs";\n',
					".private/use.cjs": "exports.a = 1;\n",
				},
				undefined,
			],
			[
				"a script in a managed directory that runs the draft",
				{
					".deltafold/tools/package.json":
						'{ "scripts": { "inspect": "node ../drafts/next.ts" } }',
				},
				"draft-in-use",
				[".deltafold/tools/package.json"],
			],
			[
				"a manifest in a managed directory that exports the pending file",
				{ ".deltafold/package.json": '{ "exports": "./changes/a.ts" }' },
				"mentioned",
				[".deltafold/package.json"],
			],
			...["require.main === module", "module === require.main", "require.cache[id]"].map(
				(guard) =>
					[
						`a direct require beside ${guard}`,
						{
							"scripts/use.cjs": `if (${guard}) require("./a.ts");\n`,
							"scripts/a.ts": "export {};\n",
						},
						undefined,
					] as const,
			),
			[
				"a require of the main module",
				{
					"scripts/use.cjs": 'require.main.require("./a.ts");\n',
					"scripts/a.ts": "export {};\n",
				},
				"mentioned",
				["scripts/use.cjs"],
			],
			[
				"hidden and installed code that names the pending file",
				{
					".cache/use.js": requiresA,
					"node_modules/tool/index.js": 'require("../../.deltafold/changes/a.ts");\n',
				},
				undefined,
			],
			[
				"a managed module that names the pending file",
				{ ".deltafold/tools.ts": 'export const paths = ["./changes/a.ts"];\n' },
				"mentioned",
				[".deltafold/tools.ts"],
			],
			[
				"a module that imports the draft",
				{ "src/use.ts": 'export * from "../.deltafold/drafts/next.ts";\n' },
				"draft-in-use",
				["src/use.ts"],
			],
			[
				"a string that names the draft",
				{ "src/use.ts": 'load("./.deltafold/drafts/next.ts");\n' },
				"draft-in-use",
				["src/use.ts"],
			],
		];

		for (const [name, files, reason, subjects] of cases) {
			it.effect(`gives ${reason ?? "consume"} for ${name}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						[a]: pending("a"),
						[next]: select(importItem),
						...files,
					});

					expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
					expect(consumption(analysis, next)).toEqual([
						reason === undefined
							? { path: a, action: "consume" }
							: { path: a, action: "retain", reason, subjects },
					]);
				}),
			);
		}

		const http = ".deltafold/changes/fix-http.cts";
		const mappings: ReadonlyArray<
			readonly [name: string, files: Files, subject: string | undefined, path?: string]
		> = [
			...["acme/changes/http", "acme/changes/http?raw", "renamed/changes/http"].map(
				(specifier) =>
					[
						`a loader that gets ${specifier}`,
						{
							...wildcard("./.deltafold/changes/fix-*.cts"),
							"src/use.ts": `import { load } from "../tools/load.ts";\nload("${specifier}");\n`,
						},
						"src/use.ts",
					] as const,
			),
			[
				"a target without an extension",
				{
					...wildcard("./.deltafold/changes/fix-*"),
					"src/use.ts": 'load("acme/changes/http.cts");\n',
				},
				"src/use.ts",
			],
			[
				"a wildcard inside a specifier",
				{
					...wildcard("./.deltafold/changes/fix-*", "./changes/*/source"),
					"src/use.ts":
						'import { load } from "../tools/load.ts";\nload("acme/changes/http.cts/source");\n',
				},
				"src/use.ts",
			],
			...(
				[
					["*", "http%20client"],
					["*/source", "http%20client.cts/source"],
				] as const
			).map(
				([key, name]) =>
					[
						`an escaped character in ${name}`,
						{
							...wildcard("./.deltafold/changes/fix-*", `./changes/${key}`),
							"src/use.ts": `import { load } from "../tools/load.ts";\nload("acme/changes/${name}");\n`,
						},
						"src/use.ts",
						".deltafold/changes/fix-http client.cts",
					] as const,
			),
			[
				"a target with a fragment",
				{
					...wildcard("./.deltafold/changes/fix-*.cts#preview"),
					"src/use.ts": 'load("acme/changes/http");\n',
				},
				"src/use.ts",
			],
			[
				"a config with a wildcard",
				{
					"packages/app/tsconfig.json":
						'{ "compilerOptions": { "paths": { "@/*": ["../../.deltafold/changes/fix-*.cts"] } } }',
				},
				"packages/app/tsconfig.json",
			],
			[
				"a wildcard for other names",
				{
					...wildcard("./.deltafold/changes/fix-*.cts"),
					"src/use.ts": 'load("acme/changes/other");\nload("acme/http");\n',
					"packages/app/tsconfig.json": '{ "include": ["../../.deltafold/changes/*"] }',
				},
				undefined,
			],
		];

		for (const [name, files, subject, path = http] of mappings) {
			it.effect(`gives ${subject === undefined ? "consume" : "mentioned"} for ${name}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						"tools/load.ts":
							'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
						[path]: pending("a"),
						[next]: select(
							`import { item } from "../changes/${path.slice(path.lastIndexOf("/") + 1)}";`,
						),
						...files,
					});

					expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
					expect(consumption(analysis, next)).toEqual([
						subject === undefined
							? { path, action: "consume" }
							: {
									path,
									action: "retain",
									reason: "mentioned",
									subjects: [subject],
								},
					]);
				}),
			);
		}

		for (const name of ["next", "index"]) {
			it.effect(`consumes a file named ${name} beside common uses of the name`, () =>
				Effect.gen(function* () {
					const path = `.deltafold/changes/${name}.ts`;
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						"package.json": JSON.stringify({
							name: "acme",
							main: "./index.js",
							exports: { ".": "./dist/index.js", "./next": "./dist/next.js" },
							scripts: { build: "next build ./index.ts" },
							dependencies: { next: "1.0.0" },
						}),
						"node_modules/next/package.json":
							'{ "name": "next", "main": "./index.js" }',
						"node_modules/next/index.js": "",
						"src/next.ts": "export const next = 1;\n",
						"src/index.ts": 'export * from "./next.ts";\nexport * from "./next";\n',
						"src/use.ts": `import next from "next";
import link from "next/link";
import other from "missing/other";
import { next as own } from "./next.js";
import * as all from "./index.ts";
import * as same from ".";
export const labels = ["next", "index", "Next.js", "next.js", "/next", "next/"];
export const parts = "a.b".split(".").concat(["..", "."]);
router.push("next");
`,
						"src/use.cjs": 'require("next");\nrequire(".");\nrequire("./index");\n',
						[path]: pending("a"),
						[next]: select(`import { item } from "../changes/${name}.ts";`),
					});

					expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
					expect(consumption(analysis, next)).toEqual([{ path, action: "consume" }]);
				}),
			);
		}

		for (const [name, expected] of [
			['require("node:module").createRequire(base)("./index.ts");', "mentioned"],
			['import(base + "index.ts");', "mentioned"],
			['test("./index.ts");', "consume"],
		] as const) {
			it.effect(`gives ${expected} for an index and ${name}`, () =>
				Effect.gen(function* () {
					const path = ".deltafold/changes/index.ts";
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						[path]: pending("a"),
						[next]: select('import { item } from "../changes/index.ts";'),
						"scripts/use.cjs": `${name}\n`,
					});

					expect(consumption(analysis, next)).toMatchObject([
						expected === "consume" ? { action: expected } : { reason: expected },
					]);
				}),
			);
		}

		const starts = {
			"tsconfig.json": config,
			[a]: pending("a"),
			[next]: select(importItem),
			"tools/load.ts":
				'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("./.private/", import.meta.url));\n',
			".config/other.json": "{}",
			"src/use.ts": 'import "../.config/use.cjs";\n',
		};

		for (const [name, denied, expected] of [
			["a missing hidden directory and file", undefined, { action: "consume" }],
			["a hidden directory that cannot be read", "tools/.private", "tools/.private"],
			["a hidden file that cannot be read", ".config/use.cjs", ".config/use.cjs"],
		] as const) {
			it.effect(`tells a missing path from an unreadable one: ${name}`, () => {
				const memory = memoryWorkspace(starts);

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const deny =
						<A>(read: (path: string) => Effect.Effect<A, TypeScript.ReadFailed>) =>
						(path: string) =>
							path === denied
								? Effect.fail(
										new TypeScript.ReadFailed({
											root,
											path,
											reason: "unreadable",
											cause: PlatformError.systemError({
												_tag: "PermissionDenied",
												module: "FileSystem",
												method: "read",
											}),
										}),
									)
								: read(path);
					const denying = {
						...workspace,
						read: deny(workspace.read),
						realPath: deny(workspace.realPath),
					};
					const analysis = yield* analyze({ packages }).pipe(
						Effect.provideService(TypeScript.Workspace, denying),
					);

					expect(consumption(analysis, next)).toMatchObject([
						typeof expected === "string"
							? { reason: "uncertain", subjects: [expected] }
							: expected,
					]);
					expect(yield* changedPaths(denying, analysis.evidence)).toEqual([]);
					expect(yield* changedPaths(workspace, analysis.evidence)).toEqual(
						denied === undefined ? [] : [denied],
					);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [denied, expected] of [
			[["docs"], "docs"],
			[["tools/.private"], "tools/.private"],
			[[".deltafold/tools"], ".deltafold/tools"],
			[["tools", "docs"], "docs"],
		] as const) {
			it.effect(`keeps every file when ${denied.join(" and ")} cannot be listed`, () => {
				const unlisted = new Set<string>();
				const memory = memoryWorkspace(
					{
						"tsconfig.json": config,
						[a]: pending("a"),
						[next]: select(importItem),
						"src/use.ts": 'load("./.private/use.cjs");\n',
						"tools/.private/use.cjs": "exports.use = 1;\n",
						"docs/use.cjs": "exports.use = 1;\n",
						".deltafold/tools/use.cjs": "exports.use = 1;\n",
					},
					unlisted,
				);

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

					for (const path of denied) unlisted.add(`${root}/${path}`);

					expect(yield* changedPaths(workspace, before.evidence)).toEqual([expected]);

					const analysis = yield* analyze({ packages });
					expect(analysis.issues).toMatchObject([
						{ reason: "UnreadWorkspace", location: { path: expected } },
					]);
					expect(consumption(analysis, next)).toMatchObject([
						{ path: a, action: "retain", reason: "uncertain", subjects: [expected] },
					]);

					unlisted.clear();
					expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([expected]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, files, path, text, importer] of [
			[
				"a computed import() of a mapped name",
				{
					"scripts/package.json": '{ "imports": { "#tools/*": "./.private/*.cjs" } }',
					"scripts/.private/run.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				"scripts/use.mjs",
				'const target = "#tools/run";\nawait import(target);\n',
				"scripts/.private/run.cjs",
			],
			[
				"a source with a capital letter in .D.cts",
				{},
				"scripts/use.D.cts",
				'require("../.deltafold/changes/a.ts");\n',
				"scripts/use.D.cts",
			],
			[
				"an entry of a directory beside a source of the same name",
				{
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
					"src/use.ts":
						'import { load } from "../tools/load.ts";\nconst target = "./.private/file.js";\nload(target);\n',
					"tools/.private/file.ts": "export const file = 1;\n",
					"tools/.private/file.js/package.json": '{ "main": "./run.cjs" }',
					"tools/.private/file.js/run.cjs": "exports.run = 1;\n",
				},
				"tools/.private/file.js/run.cjs",
				'exports.run = 1;\nrequire("../../../.deltafold/changes/a.ts");\n',
				"tools/.private/file.js/run.cjs",
			],
			[
				"a reference in the entry of a hidden base",
				{
					"tools/use.mjs":
						'import { createRequire } from "node:module";\nconst load = createRequire(new URL("./.private/package.json", import.meta.url));\nload(".");\n',
					"tools/.private/package.json": '{ "main": "./run.cjs" }',
					"tools/.private/run.cjs": "exports.run = 1;\n",
				},
				"tools/.private/run.cjs",
				'exports.run = 1;\nrequire("../../.deltafold/changes/a.ts");\n',
				"tools/.private/run.cjs",
			],
			[
				"a reference in the index of a directory named plugin.d.ts",
				{
					"scripts/use.cjs": 'require("../tools/.private/plugin.d.ts");\n',
					"tools/.private/plugin.d.ts/index.js": "exports.run = 1;\n",
				},
				"tools/.private/plugin.d.ts/index.js",
				'exports.run = 1;\nrequire("../../../.deltafold/changes/a.ts");\n',
				"tools/.private/plugin.d.ts/index.js",
			],
			[
				"a loader that starts in an escaped hidden directory",
				{
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("./.my%20files/", import.meta.url));\n',
					"tools/.my files/use.cjs": 'require("../../.deltafold/changes/a.ts");\n',
				},
				"src/use.ts",
				'import { load } from "../tools/load.ts";\nconst target = "./use.cjs";\nload(target);\n',
				"tools/.my files/use.cjs",
			],
		] as const) {
			it.effect(`finds ${name} that appears after analysis`, () => {
				const memory = memoryWorkspace({
					"tsconfig.json": config,
					[a]: pending("a"),
					[next]: select(importItem),
					...files,
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
					memory.files.set(`${root}/${path}`, text);
					expect(yield* changedPaths(workspace, evidence)).toEqual([importer]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [file, isDraft] of [
			["other.D.ts", true],
			["other.E.ts", true],
			["other.d.ts", false],
		] as const) {
			it.effect(`${isDraft ? "reads" : "skips"} a second draft named ${file}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						"tsconfig.json": config,
						[a]: pending("a"),
						[next]: select(importItem),
						[`.deltafold/drafts/${file}`]: select(importItem).replace(
							/export const \w+/,
							"export const other",
						),
					});

					expect(analysis.issues.map(({ reason }) => reason)).toEqual(
						isDraft ? ["DuplicateAssignment"] : [],
					);
					expect(consumption(analysis, next)).toMatchObject([
						{ path: a, action: "retain", ...(isDraft ? {} : { reason: "imported" }) },
					]);
				}),
			);
		}

		it.effect("keeps every file when the workspace cannot be searched", () => {
			const memory = memoryWorkspace({ [a]: pending("a"), [next]: select(importItem) });

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const linked = {
					...workspace,
					match: (...[include, options]: Parameters<typeof workspace.match>) =>
						include.some((pattern) => pattern.startsWith("**/*."))
							? Effect.fail(
									new TypeScript.ReadFailed({
										root,
										path: "src/linked.ts",
										reason: "link",
									}),
								)
							: workspace.match(include, options),
				};
				const analysis = yield* analyze({ packages }).pipe(
					Effect.provideService(TypeScript.Workspace, linked),
				);

				expect(analysis.issues).toMatchObject([
					{ reason: "UnreadWorkspace", location: { path: "src/linked.ts" } },
				]);
				expect(consumption(analysis, next)).toEqual([
					{ path: a, action: "retain", reason: "uncertain", subjects: ["src/linked.ts"] },
				]);
				expect(yield* changedPaths(linked, analysis.evidence)).toEqual([]);
				expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([
					"src/linked.ts",
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});
	});

	describe("helpers", () => {
		const later = ".deltafold/drafts/later.cts";
		const declared = { "docs/guide.d.ts": "export declare const guide: string;\n" };
		const durable = 'exports.guide = "text";\n';
		const text = 'export const guide = "text";\n';
		const helper = 'import { guide } from "../../docs/helper.cts";';
		const requiresDraft = 'require("../.deltafold/drafts/later.cts");\n';
		const importsLoad = 'import { load } from "../tools/load.ts";';
		const siblingDraft = 'require("../../.deltafold/drafts/later.cts");\n';
		const requiresSibling = `require("@acme/react/guide");\n${text}`;
		const requiresPlain = `require("./plain.cjs");\n${text}`;
		const cases: ReadonlyArray<
			readonly [name: string, imports: string, files: Files, reasons: ReadonlyArray<string>]
		> = [
			[
				"requires a module that requires a draft",
				helper,
				{
					"docs/helper.cts": `require("./child.cts");\n${text}`,
					"docs/child.cts": 'require("../.deltafold/drafts/later.cts");\n',
				},
				["ConsumedImport"],
			],
			[
				"requires a module without its extension that requires a draft",
				helper,
				{
					"docs/helper.cts": `require("./child");\n${text}`,
					"docs/child/index.ts": 'require("../../.deltafold/drafts/later.cts");\n',
				},
				["ConsumedImport"],
			],
			[
				"loads a draft with createRequire",
				helper,
				{
					"docs/helper.cts": `import { createRequire } from "node:module";\nconst load = createRequire(__filename);\nload("../.deltafold/drafts/later.cts");\n${text}`,
				},
				["ConsumedImport"],
			],
			[
				"loads a draft with a loader from another module",
				helper,
				{
					"docs/helper.cts": `import { load } from "./load.ts";\nload("./.deltafold/drafts/later.cts");\n${text}`,
					"docs/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("../package.json", import.meta.url));\n',
				},
				["ConsumedImport"],
			],
			...(
				[
					["a loader from another module", 'load("./.private/use.cjs");'],
					["a constant", 'const target = "./.private/use";\nload(target);'],
				] as const
			).map(
				([by, call]) =>
					[
						`reaches a hidden file that requires a draft through ${by}`,
						helper,
						{
							"docs/helper.cts": `import { load } from "../tools/load.ts";\n${call}\n${text}`,
							"tools/load.ts":
								'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
							"tools/.private/use.cjs":
								'require("../../.deltafold/drafts/later.cts");\n',
						},
						["ConsumedImport"],
					] as const,
			),
			...(
				[
					["a constant", 'const target = "#tools/run";\nrequire(target);'],
					["a call", 'require("#tools/run");'],
				] as const
			).map(
				([by, call]) =>
					[
						`requires a mapped name through ${by} for a file that requires a draft`,
						helper,
						{
							"package.json": '{ "imports": { "#tools/*": "./docs/*.cjs" } }',
							"docs/helper.cts": `${call}\n${text}`,
							"docs/run.cjs": requiresDraft,
						},
						["ConsumedImport"],
					] as const,
			),
			...(
				[
					["without a file", {}, ["UnresolvedBinding"]],
					["with its file", { "docs/child/dist/index.js": durable }, []],
				] as const
			).map(
				([state, files, reasons]) =>
					[
						`loads a directory whose manifest names an entry ${state}`,
						helper,
						{
							"docs/helper.cts":
								'const load = require;\nexport const guide = load("./child").guide;\n',
							"docs/child/package.json": '{ "main": "./dist/index.js" }',
							...files,
						},
						reasons,
					] as const,
			),
			...(
				[
					["an alias of require", 'const load = require;\nload("./child");'],
					["a constant", 'const target = "./child";\nrequire(target);'],
					["import() of a constant", 'const target = "./child";\nvoid import(target);'],
					[
						"a loader that starts at the module",
						'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nload("./child");',
					],
					[
						"a renamed createRequire",
						'import { createRequire as make } from "node:module";\nconst here = import.meta.url;\nconst load = make(here);\nload("./child");',
					],
					["a later assignment", 'let load;\nload = require;\nload("./child");'],
					[
						"an alias of require.resolve",
						'const find = require.resolve;\nfind("./child");',
					],
					[
						"a function that calls an alias",
						'const first = require;\nfunction load(path: string) {\n\treturn first(path);\n}\nload("./child");',
					],
					[
						"a function that calls require",
						'const load = (path: string) => require(path);\nload("./child");',
					],
				] as const
			).flatMap(([by, call]) =>
				(
					[
						["and no other file has its name", {}, ["UnresolvedBinding"]],
						[
							"and another directory has its name",
							{
								"tools/child/package.json": '{ "main": "./entry.js" }',
								"tools/child/entry.js": durable,
							},
							["UnresolvedBinding"],
						],
						[
							"and files elsewhere have its name",
							{ "tools/child.js": durable, "tools/.private/child.js": durable },
							["UnresolvedBinding"],
						],
						["that exists", { "docs/child/dist/index.js": durable }, []],
					] as const
				).map(
					([state, files, reasons]) =>
						[
							`loads a build through ${by} ${state}`,
							helper,
							{
								"docs/helper.cts": `${call}\n${text}`,
								"docs/child/package.json": '{ "main": "./dist/index.js" }',
								...files,
							},
							reasons,
						] as const,
				),
			),
			...(
				[
					["a package that is not installed", "@acme/missing", ["UnresolvedBinding"]],
					["a module of Node", "node:fs", []],
				] as const
			).map(
				([kind, specifier, reasons]) =>
					[
						`loads ${kind} through an alias of require`,
						helper,
						{
							"docs/helper.cts": `const load = require;\nload("${specifier}");\n${text}`,
						},
						reasons,
					] as const,
			),
			...(
				[
					[
						"only declares require",
						'declare const require: (name: string) => { guide: string };\nconst target = "./child";\nrequire(target);\n',
						true,
					],
					[
						"names require in a comment",
						'// const require = alternative;\nconst target = "./child";\nrequire(target);\n',
						true,
					],
					[
						"has another require in a function",
						'const other = () => {\n\tconst require = (name) => name;\n\treturn require("./none");\n};\nconst target = "./child";\nrequire(target);\n',
						true,
					],
					["has no semicolon", 'const target = "./child"\nrequire(target)\n', true],
					[
						"gives a condition a missing file",
						'require(process.env.NODE_ENV === "production" ? "./child" : "./other");\n',
						true,
					],
					[
						"compares first and gives a condition a missing file",
						'require("production" === process.env.NODE_ENV ? "./child" : "./other");\n',
						true,
					],
					[
						"compares first and gives a condition two files",
						'require("production" === process.env.NODE_ENV ? "./other" : "./other.cjs");\n',
						false,
					],
					[
						"gives a condition two files",
						'require(process.env.NODE_ENV === "production" ? "./other" : "./other.cjs");\n',
						false,
					],
					[
						"hides an imported loader in a function",
						`${importsLoad}\nconst other = () => {\n\tconst load = require;\n\treturn load("./other");\n};\nload("./child");\n`,
						false,
					],
				] as const
			).flatMap(([name, call, isMissing]) =>
				["\n", "\r\n"].flatMap((lineEnd) =>
					["docs/helper.cts", "docs/plain.cjs"].map(
						(path) =>
							[
								`${name} in ${path} with ${JSON.stringify(lineEnd)}`,
								helper,
								{
									"docs/helper.cts": requiresPlain,
									"docs/plain.cjs": durable,
									"docs/other.cjs": durable,
									"tools/load.ts":
										'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
									"tools/child.js": durable,
									[path]: `${call}${path === "docs/helper.cts" ? text : durable}`.replaceAll(
										"\n",
										lineEnd,
									),
								},
								isMissing ? ["UnresolvedBinding"] : [],
							] as const,
					),
				),
			),
			...(
				[
					["its own directory", 'const load = require;\nload(".");'],
					["its own directory in a constant", 'const target = ".";\nrequire(target);'],
					["its own directory with a slash", 'const load = require;\nload("./");'],
					["the directory above", 'const load = require;\nload("..");'],
				] as const
			).flatMap(([name, call]) =>
				(
					[
						["without a build", undefined, ["UnresolvedBinding"]],
						["with a build", durable, []],
						["with a build that requires a draft", "draft", ["ConsumedImport"]],
					] as const
				).map(([state, build, reasons]) => {
					const directory = call.includes('".."') ? "" : "docs/";

					return [
						`loads ${name} ${state}`,
						helper,
						{
							"docs/helper.cts": `${call}\n${text}`,
							[`${directory}package.json`]: '{ "main": "./dist/index.js" }',
							...(build === undefined
								? {}
								: {
										[`${directory}dist/index.js`]:
											build === "draft"
												? `require("${directory === "" ? "../" : "../../"}${later}");\n`
												: build,
									}),
						},
						reasons,
					] as const;
				}),
			),
			...(
				[
					["module.require", 'module.require(".");'],
					["module.require by its name", 'module["require"](".");'],
					["a value in parentheses", 'const target = ".";\nrequire((target));'],
					[
						"a createRequire from a pattern",
						'const { createRequire: make } = require("node:module");\nconst load = make(__filename);\nload(".");',
					],
					["the last of two values", '(0, require)(".");'],
				] as const
			).flatMap(([by, call]) =>
				// The text shows fewer forms than the syntax.
				(call.startsWith("(") || call.includes("[")
					? ["docs/helper.cts"]
					: ["docs/helper.cts", "docs/plain.cjs"]
				).flatMap((path) =>
					(
						[
							["without a build", {}, ["UnresolvedBinding"]],
							["with a build", { "docs/dist/index.js": durable }, []],
							[
								"with a build that requires a draft",
								{ "docs/dist/index.js": `require("../../${later}");\n` },
								["ConsumedImport"],
							],
						] as const
					).map(
						([state, files, reasons]) =>
							[
								`loads the directory of ${path} through ${by} ${state}`,
								helper,
								{
									"docs/helper.cts": requiresPlain,
									"docs/plain.cjs": durable,
									"docs/package.json": '{ "main": "./dist/index.js" }',
									...files,
									[path]: `${call}\n${path === "docs/helper.cts" ? text : durable}`,
								},
								reasons,
							] as const,
					),
				),
			),
			...['"."', '"./"'].map(
				(directory) =>
					[
						`loads ${directory} from a hidden directory for a file that requires a draft`,
						helper,
						{
							"docs/helper.cts": `import { load } from "../tools/load.ts";\nload(${directory});\n${text}`,
							"tools/load.ts":
								'import { createRequire } from "node:module";\nexport const load = createRequire(new URL("./.private/", import.meta.url));\n',
							"tools/.private/index.cjs": siblingDraft,
						},
						["ConsumedImport"],
					] as const,
			),
			...["docs/helper.cts", "docs/plain.cjs"].flatMap((path) =>
				[
					[
						"a template",
						"const file = `./names/${name}.json`;\nif (name) require(file);",
					],
					["a sum", 'const start = "./names/";\nif (name) require(start + name);'],
				].map(
					([by, call]) =>
						[
							`computes a path for require with ${by} in ${path}`,
							helper,
							{
								"docs/helper.cts": requiresPlain,
								"docs/plain.cjs": durable,
								"docs/names/en.json": "{}",
								[path]: `const name = process.argv[2];\n${call}\n${path === "docs/helper.cts" ? text : durable}`,
							},
							[],
						] as const,
				),
			),
			...["docs/helper.cts", "docs/plain.cjs"].map(
				(path) =>
					[
						`only splits or builds paths beside a loop in ${path}`,
						helper,
						{
							"docs/helper.cts": requiresPlain,
							"docs/plain.cjs": durable,
							"docs/other.cjs": durable,
							"docs/names/en.json": "{}",
							[path]: `for (const path of ["./other.cjs"]) require(path);\nconst name = "a.b".split(".")[0];\nconst other = "./none/" + name;\nconst file = "./names/" + name;\nif (name) require(file);\n${path === "docs/helper.cts" ? text : durable}`,
						},
						[],
					] as const,
			),
			...["docs/helper.cts", "docs/plain.cjs"].map(
				(path) =>
					[
						`names a file without a slash beside an empty directory in ${path}`,
						helper,
						{
							"docs/helper.cts": requiresPlain,
							"docs/plain.cjs": durable,
							"docs/dist.js": durable,
							"docs/dist/readme.txt": "",
							[path]: `for (const path of ["./dist"]) require(path);\n${path === "docs/helper.cts" ? text : durable}`,
						},
						[],
					] as const,
			),
			[
				"gives a directory to functions that load nothing",
				helper,
				{
					"docs/helper.cts": `import { join } from "node:path";\nconst name = require.main?.filename;\njoin(".", "a.b".split(".")[0]);\njoin("..");\n${text}`,
				},
				[],
			],
			[
				"gives a directory to a loader of another module",
				helper,
				{
					"docs/helper.cts": `import { load } from "../tools/load.ts";\nload(".");\n${text}`,
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
					"tools/index.js": durable,
				},
				[],
			],
			...(
				[
					["a directory", "docs/plugin.d.ts/index.cjs", ["ConsumedImport"]],
					["a declaration file", "docs/plugin.d.ts", ["UnresolvedBinding"]],
				] as const
			).map(
				([kind, path, reasons]) =>
					[
						`requires ${kind} named plugin.d.ts`,
						helper,
						{
							"docs/helper.cts": `require("./plugin.d.ts");\n${text}`,
							[path]: kind === "a directory" ? siblingDraft : "export {};\n",
						},
						reasons,
					] as const,
			),
			[
				"requires a module outside every project that misses a file",
				helper,
				{
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": 'const load = require;\nload("./child");\n',
					"tools/child.js": durable,
				},
				["UnresolvedBinding"],
			],
			[
				"loads a file beside the loader of another module",
				helper,
				{
					"docs/helper.cts": `import { load } from "../tools/load.ts";\nload("./child");\n${text}`,
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
					"tools/child.js": durable,
				},
				[],
			],
			[
				"requires a directory that requires a draft beside a source of the same name",
				helper,
				{
					"docs/helper.cts": `require("./file.js");\n${text}`,
					"docs/file.ts": text,
					"docs/file.js/index.cjs": siblingDraft,
				},
				["ConsumedImport"],
			],
			[
				"loads a directory with the name of a file that requires a draft",
				helper,
				{
					"docs/helper.cts": `import { load } from "../tools/load.ts";\nload("./file.js");\n${text}`,
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
					"tools/file.js/index.cjs": siblingDraft,
				},
				["ConsumedImport"],
			],
			[
				"requires a package whose main has no extension",
				helper,
				{
					"docs/helper.cts": `require("entry");\n${text}`,
					"packages/entry/package.json": '{ "name": "entry", "main": "./run" }',
					"packages/entry/run.cjs": durable,
				},
				[],
			],
			[
				"requires a package whose exports lack an extension",
				helper,
				{
					"docs/helper.cts": `require("entry");\n${text}`,
					"packages/entry/package.json":
						'{ "name": "entry", "exports": { ".": "./run" } }',
					"packages/entry/run.cjs": durable,
				},
				["UnresolvedBinding"],
			],
			[
				"declares the require that loads a draft",
				helper,
				{
					"docs/helper.cts": `declare const require: (name: string) => unknown;\nrequire("../.deltafold/drafts/later.cts");\n${text}`,
				},
				["ConsumedImport"],
			],
			[
				"runs a hidden file that requires a draft",
				helper,
				{
					"docs/helper.cts": `import { exec } from "node:child_process";\nexec("node .private/run");\n${text}`,
					"tools/.private/run.cjs": 'require("../../.deltafold/drafts/later.cts");\n',
				},
				["ConsumedImport"],
			],
			[
				"requires a file outside every project that requires a draft",
				helper,
				{
					"docs/helper.cts": `require("./plain.cjs");\n${text}`,
					"docs/plain.cjs": 'require("./deep.cjs");\n',
					"docs/deep.cjs": 'require("../.deltafold/drafts/later.cts");\n',
				},
				["ConsumedImport"],
			],
			[
				"has declarations beside code that requires a draft",
				'import { guide } from "../../docs/guide.js";',
				{
					...declared,
					"docs/guide.js": 'exports.guide = require("../.deltafold/drafts/later.cts");\n',
				},
				["ConsumedImport"],
			],
			[
				"passes a path to a loader that declarations hide",
				helper,
				{
					"docs/helper.cts": `import { load } from "../tools/load.cjs";\nload("./bridge.cjs");\n${text}`,
					"tools/load.d.cts": "export declare const load: (path: string) => unknown;\n",
					"tools/load.cjs": "exports.load = require;\n",
					"tools/bridge.cjs": requiresDraft,
				},
				["ConsumedImport"],
			],
			[
				"names a file in a string that needs a missing file",
				helper,
				{
					"docs/helper.cts": `export const guide = "../tools/bridge.cjs";\n`,
					"tools/bridge.cjs": 'require("./missing.cjs");\n',
				},
				[],
			],
			[
				"imports only types from a draft",
				helper,
				{
					"docs/helper.cts": `import type { guide as Guide } from "../.deltafold/drafts/later.cts";\nexport type { Guide };\n${text}`,
				},
				[],
			],
			[
				"imports only types from a draft with a continued name",
				helper,
				{
					"docs/helper.cts": `import type { guide as Guide } from "../.deltafold/drafts/la\\\nter.cts";\nexport type { Guide };\n${text}`,
				},
				[],
			],
			[
				"requires a missing file",
				helper,
				{ "docs/helper.cts": `require("./missing.cjs");\n${text}` },
				["UnresolvedBinding"],
			],
			[
				"requires durable modules",
				helper,
				{
					"docs/helper.cts": `require("./child.cts");\nrequire("./plain.cjs");\nrequire("./data.json");\n${text}`,
					"docs/child.cts": 'require("./helper.cts");\nexport {};\n',
					"docs/plain.cjs": `// It's durable.\n${durable}`,
					"docs/data.json": "{}",
				},
				[],
			],
			[
				"has declarations beside durable code",
				'import { guide } from "../../docs/guide.js";',
				{ ...declared, "docs/guide.js": durable },
				[],
			],
			[
				"is a package export that loads a draft at run time",
				'import { guide } from "acme/guide";',
				{ ...declared, "package.json": guidePackage(`./${later}`) },
				["ConsumedImport"],
			],
			[
				"loads a package export that is a draft at run time",
				helper,
				{
					...declared,
					"package.json": guidePackage(`./${later}`),
					"docs/helper.cts": `import "acme/guide";\n${text}`,
				},
				["ConsumedImport"],
			],
			[
				"loads a package import that is a draft at run time",
				helper,
				{
					...declared,
					"package.json": guidePackage(`./${later}`),
					"docs/helper.cts": `import "#guide";\n${text}`,
				},
				["ConsumedImport"],
			],
			[
				"is a package export whose code requires a draft",
				'import { guide } from "acme/guide";',
				{
					...declared,
					"package.json": guidePackage("./docs/guide.cjs"),
					"docs/guide.cjs":
						'exports.guide = require("../.deltafold/drafts/later.cts").guide;\n',
				},
				["ConsumedImport"],
			],
			[
				"is a package export without its code",
				'import { guide } from "acme/guide";',
				{ ...declared, "package.json": guidePackage("./docs/guide.cjs") },
				["UnresolvedBinding"],
			],
			[
				"is a package export with durable code",
				'import { guide } from "acme/guide";',
				{
					...declared,
					"package.json": guidePackage("./docs/guide.cjs"),
					"docs/guide.cjs": durable,
				},
				[],
			],
			...(["require", "createRequire(__filename)"] as const).flatMap((loader) => {
				const load = `import { createRequire } from "node:module";\nconst load = ${loader};\nload("./child.cjs");\nexport const guide = "some text";\n`;

				return [
					[
						`loads a file that requires a draft with ${loader}`,
						helper,
						{ "docs/helper.cts": load, "docs/child.cjs": requiresDraft },
						["ConsumedImport"],
					],
					[
						`loads a durable file with ${loader}`,
						helper,
						{
							"docs/helper.cts": `${load}export const isLocal = __filename.startsWith("./");\n`,
							"docs/child.cjs": durable,
						},
						[],
					],
					[
						`loads a missing file with ${loader}`,
						helper,
						{ "docs/helper.cts": load },
						["UnresolvedBinding"],
					],
				] as const;
			}),
			...(
				[
					[
						"a draft",
						'new URL("../package.json", import.meta.url)',
						requiresDraft,
						["ConsumedImport"],
					],
					["a durable file", 'new URL("../package.json", import.meta.url)', durable, []],
					["a file from an unknown directory", "process.cwd()", durable, []],
				] as const
			).map(
				([name, base, plain, reasons]) =>
					[
						`uses another module's loader for ${name}`,
						'import { guide } from "../../docs/helper.ts";',
						{
							"docs/helper.ts":
								'import { load } from "../tools/load.ts";\nload("./docs/plain.cjs");\nexport const guide = "some text";\n',
							"docs/plain.cjs": plain,
							"tools/load.ts": `import { createRequire } from "node:module";\nexport const load = createRequire(${base});\n`,
						},
						reasons,
					] as const,
			),
			[
				"requires a file outside every project that uses a private name of its package",
				helper,
				{
					...declared,
					"package.json": guidePackage(`./${later}`),
					"docs/package.json": '{ "imports": { "#guide": "./links.ts" } }',
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": 'require("#guide");\n',
				},
				[],
			],
			[
				"requires another package that requires a draft",
				helper,
				{
					"docs/helper.cts": requiresSibling,
					"packages/react/package.json": siblingPackage("./unsafe.cjs"),
					"packages/react/unsafe.cjs": siblingDraft,
				},
				["ConsumedImport"],
			],
			[
				"requires a durable package beside one that requires a draft",
				helper,
				{
					"docs/helper.cts": requiresSibling,
					"packages/react/package.json": siblingPackage("./safe.cjs"),
					"packages/react/safe.cjs": durable,
					"packages/other/package.json": siblingPackage("./unsafe.cjs", "@acme/other"),
					"packages/other/unsafe.cjs": siblingDraft,
				},
				[],
			],
			[
				"requires a package without its build",
				helper,
				{
					"docs/helper.cts": requiresSibling,
					"packages/react/package.json": siblingPackage("./dist/guide.cjs"),
				},
				["UnresolvedBinding"],
			],
			[
				"requires a package that is not installed",
				helper,
				{ "docs/helper.cts": `require("missing");\n${text}` },
				["UnresolvedBinding"],
			],
			[
				"requires a link to a package under another name",
				helper,
				{
					"docs/helper.cts": `require("linked/guide");\n${text}`,
					"node_modules/linked/package.json": siblingPackage("./unsafe.cjs"),
					"packages/react/package.json": siblingPackage("./unsafe.cjs"),
					"packages/react/unsafe.cjs": siblingDraft,
				},
				["ConsumedImport"],
			],
			[
				"requires installed packages and modules of Node",
				helper,
				{
					"docs/helper.cts": `require("fs");\nrequire("node:fs");\nrequire("installed");\n${requiresSibling}`,
					"node_modules/installed/package.json": '{ "name": "installed" }',
					"node_modules/@acme/react/package.json": siblingPackage("./published.cjs"),
					"packages/react/package.json": siblingPackage("./unsafe.cjs"),
					"packages/react/unsafe.cjs": siblingDraft,
				},
				[],
			],
			[
				"requires a file outside every project that requires another package",
				helper,
				{
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": 'require("@acme/react/guide");\n',
					"packages/react/package.json": siblingPackage("./unsafe.cjs"),
					"packages/react/unsafe.cjs": siblingDraft,
				},
				["ConsumedImport"],
			],
			[
				"requires a file outside every project that requires a package without its build",
				helper,
				{
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": 'require("@acme/react/guide");\n',
					"packages/react/package.json": siblingPackage("./dist/guide.cjs"),
				},
				["UnresolvedBinding"],
			],
			[
				"requires a file outside every project that names a file with a space",
				helper,
				{
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": 'require("./deep helper.cjs");\n',
					"docs/deep helper.cjs": requiresDraft,
				},
				["ConsumedImport"],
			],
			[
				"requires a file outside every project that names a file with an apostrophe",
				helper,
				{
					"docs/helper.cts": requiresPlain,
					"docs/plain.cjs": `require("./it's.cjs");\n`,
					"docs/it's.cjs": requiresDraft,
				},
				["ConsumedImport"],
			],
			...[
				'require("./missing.cjs");',
				'require(/* first */ "./missing file.cjs");',
				'const load = require;\nload("./missing.cjs");',
			].map(
				(missing) =>
					[
						`requires a file outside every project with ${JSON.stringify(missing)}`,
						helper,
						{ "docs/helper.cts": requiresPlain, "docs/plain.cjs": `${missing}\n` },
						["UnresolvedBinding"],
					] as const,
			),
			[
				"requires files outside every project with types and an optional package",
				helper,
				{
					"docs/helper.cts": `require("./.plain/plain.ts");\nrequire("./plain.cjs");\n${text}`,
					"docs/.plain/plain.ts": `import type { Guide } from "./types.ts";\n${text}`,
					"docs/plain.cjs": 'try { require("optional"); } catch {}\nrequire("fs");\n',
				},
				[],
			],
			[
				"requires a directory whose manifest names a file that requires a draft",
				helper,
				{
					"docs/helper.cts": `require("./child");\n${text}`,
					"docs/child/package.json": '{ "main": "./active.cjs" }',
					"docs/child/active.cjs": 'require("../../.deltafold/drafts/later.cts");\n',
					"docs/child/index.js": durable,
				},
				["ConsumedImport"],
			],
			[
				"uses a private name that only the root maps to a draft",
				helper,
				{
					...declared,
					"package.json": guidePackage(`./${later}`),
					"docs/package.json": '{ "imports": { "#guide": "./links.ts" } }',
					"docs/helper.cts": `import "#guide";\n${text}`,
				},
				[],
			],
			[
				"uses a private name of its own package for a draft",
				helper,
				{
					"docs/package.json": JSON.stringify({
						imports: { "#guide": `../${later}` },
					}),
					"docs/helper.cts": `import "#guide";\n${text}`,
				},
				["ConsumedImport"],
			],
			[
				"uses a private name that a condition gives to a module of Node",
				helper,
				{
					"docs/package.json":
						'{ "imports": { "#files": { "node": "fs", "default": "./files.cjs" } } }',
					"docs/files.cjs": durable,
					"docs/helper.cts": `for (const path of ["#files"]) require(path);\n${text}`,
				},
				[],
			],
			[
				"passes a value from a manifest with unbuilt types and patterns to its loader",
				helper,
				{
					"docs/package.json": JSON.stringify({
						config: { run: "./run.cjs" },
						types: "./dist/index.d.ts",
						exports: { "./guide": "./run.cjs", "./*": "./dist/*.js" },
					}),
					"docs/run.cjs": durable,
					"docs/helper.cts": `const pkg = require("./package.json");\nrequire(pkg.config.run);\n${text}`,
				},
				[],
			],
			[
				"uses a private name with a source, a declaration, and no build",
				helper,
				{
					"docs/package.json": JSON.stringify({
						imports: {
							"#one": {
								types: "./dist/one.d.ts",
								source: "./src/one.ts",
								default: "./dist/one.js",
							},
							"#two": {
								import: { source: "./src/two/index.ts", default: "./dist/two.mjs" },
							},
							"#w/*": { source: "./src/*.ts", default: "./dist/*.js" },
							"#three": "./src/one.ts",
							"#t*": "./missing/*.js",
						},
					}),
					"docs/src/one.ts": text,
					"docs/src/two/index.ts": text,
					"docs/helper.cts": `for (const path of ["#one", "#two", "#three", "#w/one"]) require(path);\n${text}`,
				},
				[],
			],
			[
				"gives its loader a value from a manifest of a package without an entry",
				helper,
				{
					"docs/package.json":
						'{ "name": "docs", "license": "MIT", "config": { "run": "./run.cjs" } }',
					"docs/run.cjs": durable,
					"docs/helper.cts": `const pkg = require("./package.json");\nrequire(pkg.config.run);\n${text}`,
				},
				[],
			],
			[
				"is a package export with source and no build",
				'import { guide } from "acme/guide";',
				{
					"docs/guide.ts": text,
					"package.json": guidePackage("./dist/guide.js", "./docs/guide.ts"),
				},
				[],
			],
		];

		for (const [name, imports, files, reasons] of cases) {
			it.effect(`gives ${reasons.join(" ") || "no issues"} for a helper that ${name}`, () =>
				Effect.gen(function* () {
					const result = yield* outcome({
						[later]: `import { ReleaseDraft } from "@deltafold/release";
import { group } from "../release.ts";
export const guide = "gone";
export const later = ReleaseDraft.make(group, { packages: [] });
`,
						...files,
						[a]: `import { ProjectChange } from "../change.ts";
${imports}
export const item = ProjectChange.make("a", { bump: "patch", area: "docs" })\`\${guide}\`;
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
	});

	for (const [name, plain, expected] of [
		[
			"keeps a file that only the draft leads to, when another file requires it",
			'require("../.deltafold/changes/a.ts");\n',
			{ action: "retain", reason: "imported", subjects: ["scripts/plain.cjs"] },
		],
		[
			"consumes a file when the draft loads a durable file",
			"exports.plain = 1;\n",
			{ action: "consume" },
		],
	] as const) {
		it.effect(name, () => {
			const memory = memoryWorkspace({
				// Without `allowJs`, the project does not include the file.
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						module: "preserve",
						allowJs: false,
						allowImportingTsExtensions: true,
						noEmit: true,
					},
					include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
				}),
				[a]: pending("a"),
				[next]: select(`import "../../scripts/plain.cjs";\n${importItem}`),
				"scripts/plain.cjs": "exports.plain = 1;\n",
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence } = yield* analyze({ packages });
				memory.files.set(`${root}/scripts/plain.cjs`, plain);

				expect(yield* changedPaths(workspace, evidence)).toEqual(
					expected.action === "consume" ? [] : ["scripts/plain.cjs"],
				);
				expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
					{ path: a, ...expected },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});
	}

	it.effect("consumes a file beside a private name with a package that is not installed", () =>
		Effect.gen(function* () {
			const result = yield* outcome({
				"package.json": JSON.stringify({
					imports: { "#fetch": { browser: "missing-lib", default: "./src/fetch.ts" } },
				}),
				"src/fetch.ts": "export const fetch = 1;\n",
				"src/use.ts": 'import { fetch } from "#fetch";\nexport const use = fetch;\n',
				[a]: pending("a"),
				[next]: select(importItem),
			});

			expect(result).toMatchObject({ reasons: [], files: { [a]: "consume" } });
		}),
	);

	it.effect("consumes a file that only its own id seems to name", () =>
		Effect.gen(function* () {
			const result = yield* outcome({
				"tools/factory.ts": `import { createRequire } from "node:module";
import { ProjectChange as Base } from "../.deltafold/change.ts";
export const load = createRequire(import.meta.url);
export const ProjectChange = Base;
`,
				[a]: pending("docs/a").replace("../change.ts", "../../tools/factory.ts"),
				[next]: select(importItem),
			});

			expect(result).toMatchObject({ reasons: [], files: { [a]: "consume" } });
		}),
	);

	describe("work", () => {
		it.effect("does not repeat the search of each directory for each path", () =>
			Effect.gen(function* () {
				const small = yield* countFor(10, 50);
				const moreDirectories = yield* countFor(40, 50);
				const morePaths = yield* countFor(10, 200);
				const both = yield* countFor(40, 200);

				// More of one input adds the same work, however much there is of the other.
				expect(both - morePaths).toBe(moreDirectories - small);
				expect(both).toBeLessThan(3 * (40 + 200));
			}),
		);

		it.effect("asks once for each path from each hidden directory and keeps no misses", () =>
			Effect.gen(function* () {
				for (const directories of [8, 16, 24]) {
					const work = yield* workFor(
						fixturePaths(directories),
						Object.fromEntries(
							Array.from({ length: directories }, (_, index) => [
								`packages/p${index}/.fixtures/readme.txt`,
								"",
							]),
						),
					);

					expect(work.found).toEqual([]);
					expect(work.unsearched).toBeUndefined();
					expect(work.count).toBeLessThan(5 * directories ** 2 + 5 * directories);
				}
			}),
		);

		it.effect("stops at the limit and names where it stopped", () =>
			Effect.gen(function* () {
				const work = yield* workFor(
					hiddenPaths(10, 50),
					{ [hiddenUse]: "exports.use = 1;\n" },
					30,
				);

				expect(work.count).toBeLessThanOrEqual(30);
				expect(work.unsearched).toMatch(/^packages\/p1/);
			}),
		);

		it.effect(
			"keeps every pending file and names the limit when the search stops there",
			() => {
				const memory = memoryWorkspace({
					[a]: pending("a"),
					[b]: pending("b"),
					[next]: select(importItem),
					"src/use.ts": 'load("./.private/use.cjs");\n',
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(before.issues).toEqual([]);
					expect(consumption(before, next)).toMatchObject([
						{ path: a, action: "consume" },
						{ path: b, action: "retain", reason: "unselected" },
					]);

					yield* Effect.gen(function* () {
						const [path = ""] = yield* changedPaths(workspace, before.evidence);
						expect(path).not.toBe("");

						const stopped = yield* analyze({ packages });
						expect(stopped.issues).toEqual([
							{
								reason: "UnreadWorkspace",
								message: `The search for references in hidden directories stopped at ${path}, because it reached its limit of 1 steps. Every pending file is kept.`,
								subjects: [path],
								location: { path },
							},
						]);
						expect(consumption(stopped, next)).toMatchObject(
							[a, b].map((file) => ({ path: file, action: "retain" })),
						);
						expect(consumption(stopped, next)).toMatchObject([
							{ reason: "uncertain", subjects: [path] },
							{},
						]);
					}).pipe(Effect.provideService(HiddenSearchLimit, 1));
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			},
		);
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
				exports: {
					"./active": "./.deltafold/changes/a.ts",
					"./text": { types: "./docs/text.d.ts", default: "./docs/text.js" },
				},
			}),
			"docs/text.d.ts": "export declare const text: string;\n",
			"docs/text.js": 'export const text = "text";\n',
			"src/consumer.ts": "export {};\n",
			"scripts/named.mjs": 'load("./.deltafold/changes/a.ts");\n',
			"tools/load.ts":
				'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
			"tools/alias.ts": 'import { load } from "./load.ts";\nexport const read = load;\n',
			"docs/helper.ts":
				'import { more } from "./more";\nimport { word } from "./words.ts";\nrequire("./child");\nrequire("./entry");\nrequire("@acme/react/guide");\nrequire("./dual");\nrequire("dual/guide");\nrequire("ranked/guide");\nrequire("entry");\nimport "acme/text";\nimport { load } from "../tools/load.ts";\nload("./.shared/use.cjs");\nconst hidden = "./.shared/helper";\nload(hidden);\nload("./visible");\nimport "./mapped.cts";\nexport const title = () => word + more;\n',
			"tools/.shared/use.cjs": "exports.shared = 1;\n",
			...Object.fromEntries(
				["tools/.shared/helper", "tools/visible"].flatMap((directory) => [
					[`${directory}/package.json`, '{ "main": "./index.js" }'],
					[`${directory}/index.js`, "exports.guide = 1;\n"],
					[`${directory}/index.cjs`, "exports.guide = 2;\n"],
				]),
			),
			"docs/mapped.cts":
				'const target = "#tools/run";\nexport const mapped = require(target);\n',
			"docs/package.json": '{ "imports": { "#tools/*": "./*.cjs" } }',
			"docs/run.cjs": "exports.guide = 1;\n",
			"packages/entry/package.json": '{ "name": "entry", "main": "./run.cjs" }',
			"packages/entry/run.cjs": "exports.run = 1;\n",
			"docs/more/index.ts": 'export const more = "more";\n',
			"docs/child/index.cjs": "exports.child = 1;\n",
			"docs/entry/package.json": '{ "main": "./active.cjs" }',
			"docs/entry/active.cjs": "exports.entry = 1;\n",
			"docs/entry/index.js": "exports.entry = 2;\n",
			"docs/entry/index.cjs": "exports.entry = 3;\n",
			"docs/dual/package.json": '{ "main": "./index.js" }',
			"docs/dual/index.js": "exports.dual = 1;\n",
			"docs/dual/index.cjs": "exports.dual = 2;\n",
			"packages/dual/package.json": dualPackage(conditions("one", "two")),
			"packages/ranked/package.json":
				'{ "name": "ranked", "exports": { "./guide": "./one.cjs", "./*": "./two.cjs" } }',
			"packages/ranked/one.cjs": "exports.guide = 1;\n",
			"packages/ranked/two.cjs": "exports.guide = 2;\n",
			"packages/dual/one.cjs": "exports.guide = 1;\n",
			"packages/dual/two.cjs": "exports.guide = 2;\n",
			"src/visible.cjs": 'require("../.private/use.cjs");\n',
			".private/use.cjs": "exports.use = 1;\n",
			"scripts/hidden.mjs": 'load("./.private/use.cjs");\n',
			"tools/.private/use.cjs": "exports.use = 1;\n",
			"packages/react/package.json": siblingPackage("./safe.cjs"),
			"packages/react/safe.cjs": "exports.guide = 1;\n",
			"packages/react/unsafe.cjs": 'require("../../.deltafold/drafts/next.ts");\n',
			"src/directory.cts": 'export const use = require("../scripts/child");\n',
			"scripts/child/package.json": '{ "main": "./safe.cjs" }',
			"scripts/child/safe.cjs": "exports.child = 1;\n",
			"packages/widgets/.deltafold/names/index.ts": 'export const name = "widgets";\n',
			"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "./names";
export const widgets = Package.make("@acme/widgets", { name });
`,
			"tools/api/index.ts": 'export * from "../outer.ts";\n',
			"docs/words.ts": 'export const word = "word";\n',
			"tools/outer.ts": 'export * from "./inner.ts";\n',
			"tools/inner.ts": 'export * from "@deltafold/release";\n',
			[a]: `import { title } from "../../docs/helper.ts";
import { ReleaseChange } from "../../tools/api";
export const item = ReleaseChange.make("a", { bump: "patch" })\`\${title()}\`;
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

		const later = `import { ReleaseDraft } from "@deltafold/release";
import { group } from "../release.ts";
export const later = ReleaseDraft.make(group, { packages: [] });
`;
		const durable = 'exports.guide = "text";\n';
		const plain = 'export const guide = require("./plain.cjs").guide;\n';
		const makes = 'import { createRequire } from "node:module";\n';
		const nested = {
			"tools/load.ts": `${makes}export const load = createRequire(new URL("./.private/nested/base.cjs", import.meta.url));\n`,
			"tools/.private/nested/base.cjs": "exports.base = 1;\n",
			"tools/.private/package.json": '{ "main": "./run.cjs" }',
			"tools/.private/run.cjs": durable,
		};
		const hiddenRun = {
			"tools/.private/package.json": '{ "main": "./run.cjs" }',
			"tools/.private/run.cjs": durable,
		};
		const usesChange = `${durable}require("../../.deltafold/changes/a.ts");\n`;
		const children = { "docs/child.cjs": durable, "docs/other.cjs": durable };
		const broken = { action: "retain", reason: "uncertain" };
		const copies: ReadonlyArray<readonly [name: string, files: Files]> = [
			["without a link", {}],
			[
				"with an installed copy",
				{ "docs/node_modules/@acme/react/package.json": siblingPackage("./guide.cjs") },
			],
		];
		/** Each case starts with a safe cleanup, and one change makes it unsafe. */
		const pairs: ReadonlyArray<
			readonly [
				name: string,
				files: Files,
				change: readonly [path: string, text: string | undefined],
				expected: { readonly issues: ReadonlyArray<string>; readonly result: object },
			]
		> = [
			...(
				[
					["a file", 'load("./run.cjs");'],
					["its directory", 'load(".");'],
					["a constant", 'const target = "./run.cjs";\nload(target);'],
				] as const
			).flatMap(([by, call]) =>
				(
					[
						[
							"a URL of another module",
							{
								"tools/base.mjs":
									'export const base = new URL("./.private/package.json", import.meta.url);\n',
							},
							"./base.mjs",
						],
						[
							"the path of a hidden module",
							{ "tools/.private/base.mjs": "export const base = import.meta.url;\n" },
							"./.private/base.mjs",
						],
						[
							"a path from a module in another directory",
							{
								"config/base.mjs":
									'export const base = "./.private/package.json";\n',
							},
							"../config/base.mjs",
						],
						[
							"a directory from a module in another directory",
							{ "config/base.mjs": 'export const base = "./.private/";\n' },
							"../config/base.mjs",
						],
						[
							"a path without a file from a module in another directory",
							{ "config/base.mjs": 'export const base = "./.private/none.cjs";\n' },
							"../config/base.mjs",
						],
					] as const
				).map(
					([from, base, specifier]) =>
						[
							`a loader that starts at ${from} and gets ${by}`,
							{
								...hiddenRun,
								...base,
								"tools/use.mjs": `${makes}import { base } from "${specifier}";\nconst load = createRequire(new URL(base, import.meta.url));\n${call}\n`,
							},
							["tools/.private/run.cjs", usesChange],
							{
								issues: [],
								result: {
									action: "retain",
									reason: "imported",
									subjects: ["tools/.private/run.cjs"],
								},
							},
						] as const,
				),
			),
			...(
				[
					[
						"a manifest gives",
						"tools/.private/",
						{
							"tools/package.json":
								'{ "config": { "base": "./.private/package.json" } }',
							"tools/use.mjs": `${makes}import pkg from "./package.json" with { type: "json" };\nconst load = createRequire(new URL(pkg.config.base, import.meta.url));\nload("./run.cjs");\n`,
						},
					],
					[
						"a manifest gives with the path from there",
						"tools/.private/",
						{
							"tools/package.json":
								'{ "config": { "base": "./.private/package.json", "run": "./run.cjs" } }',
							"tools/use.mjs": `${makes}import pkg from "./package.json" with { type: "json" };\nconst load = createRequire(new URL(pkg.config.base, import.meta.url));\nload(pkg.config.run);\n`,
						},
					],
					[
						"has an apostrophe",
						"tools/.O'Brien/",
						{
							"tools/use.mjs": `${makes}const load = createRequire(new URL("./.O'Brien/package.json", import.meta.url));\nload("./run.cjs");\n`,
						},
					],
					[
						"has an escaped apostrophe",
						"tools/.O'Brien/",
						{
							"tools/use.mjs": `${makes}const load = createRequire(new URL("./.O%27Brien/package.json", import.meta.url));\nload("./run.cjs");\n`,
						},
					],
				] as const
			).map(
				([by, directory, extra]) =>
					[
						`a loader that starts at a path that ${by}`,
						{ ...extra, [`${directory}run.cjs`]: durable },
						[`${directory}run.cjs`, usesChange],
						{
							issues: [],
							result: {
								action: "retain",
								reason: "imported",
								subjects: [`${directory}run.cjs`],
							},
						},
					] as const,
			),
			...(
				[
					[
						"a constant",
						'const target = "..";\nexport const guide = load(target).guide;',
					],
					["a call", 'export const guide = load("..").guide;'],
				] as const
			).map(
				([by, call]) =>
					[
						`a helper that gives a hidden loader the directory above in ${by}`,
						{
							...nested,
							"docs/helper.cts": `import { load } from "../tools/load.ts";\n${call}\n`,
						},
						[
							"tools/.private/run.cjs",
							`${durable}require("../../.deltafold/drafts/later.cts");\n`,
						],
						{ issues: ["ConsumedImport", "UnsupportedDraft"], result: broken },
					] as const,
			),
			...(
				[
					[
						"a condition in a constant",
						'const target = process.env.NODE_ENV === "production" ? "./child.cjs" : "./other.cjs";\nrequire(target);',
					],
					[
						"a later assignment",
						'let target = "./other.cjs";\nif (process.env.CI) target = "./child.cjs";\nrequire(target);',
					],
					["a loop", 'for (const path of ["./other.cjs", "./child.cjs"]) require(path);'],
					[
						"a loop that changes its variable",
						'for (let path of ["./child.cjs"]) {\n\tif (process.env.CI) path = "./other.cjs";\n\trequire(path);\n}',
					],
					[
						"a callback that changes its parameter",
						'["./child.cjs"].forEach((path) => {\n\tif (process.env.CI) path = "./other.cjs";\n\trequire(path);\n});',
					],
					[
						"a changed name from an object",
						'let { path } = { path: "./child.cjs" };\nif (process.env.CI) path = "./other.cjs";\nrequire(path);',
					],
					["a lookup", 'require({ child: "./child.cjs" }[process.env.NAME ?? "child"]);'],
					["a callback", '["./other.cjs", "./child.cjs"].map(require);'],
					["an object", 'run({ load: require }, "./other.cjs", ["./child.cjs"]);'],
					[
						"a loop that assigns a variable",
						'let target = "./other.cjs";\nfor (target of ["./child.cjs"]) require(target);',
					],
					[
						"a wrapper that assigns its parameter",
						'function load(target) {\n\tif (process.env.CI) target = "./child.cjs";\n\treturn require(target);\n}\nload("./other.cjs");',
					],
					[
						"a wrapper that assigns a missing parameter",
						'function load(target) {\n\ttarget ??= "./child.cjs";\n\treturn require(target);\n}\nload("./other.cjs");',
					],
					[
						"a wrapper that takes its parameter from a list",
						'function load(target) {\n\tif (process.env.CI) [target] = ["./child.cjs"];\n\treturn require(target);\n}\nload("./other.cjs");',
					],
					[
						"the default of a parameter",
						'function load(target = "./child.cjs") {\n\treturn require(target);\n}\nload();',
					],
					[
						"a wrapper with another choice",
						'function load(target) {\n\treturn require(target || "./other.cjs");\n}\nconst paths = ["./child.cjs"];\npaths.forEach((path) => load(path));',
					],
				] as const
			).flatMap(([by, call]) =>
				["docs/helper.cts", "docs/plain.cjs"].map(
					(path) =>
						[
							`${path} that requires a file through ${by}`,
							{
								...children,
								"docs/helper.cts": plain,
								"docs/plain.cjs": durable,
								[path]: `${call}\n${path === "docs/plain.cjs" ? durable : plain}`,
							},
							["docs/child.cjs", undefined],
							{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
						] as const,
				),
			),
			...(
				[
					[
						"needs a build that",
						'for (const path of ["./other.cjs", "./child.cjs"]) require(path);',
						"docs/production.cjs",
						{ "docs/child.cjs": 'module.exports = require("./production.cjs");\n' },
					],
					[
						"needs a build that",
						'const target = process.env.CI ? "./child.cjs" : "./other.cjs";\nrequire(target);',
						"docs/production.cjs",
						{ "docs/child.cjs": 'module.exports = require("./production.cjs");\n' },
					],
					[
						"is a directory",
						'for (const path of ["."]) require(path);',
						"docs/dist/index.js",
						{},
					],
					[
						"is a directory",
						'for (const path of ["./dist/"]) require(path);',
						"docs/dist/index.js",
						{},
					],
					[
						"is a directory beside a file with its name",
						'for (const path of ["./dist/"]) require(path);',
						"docs/dist/index.js",
						{ "docs/dist.js": durable },
					],
					[
						"is a directory beside a file with its name",
						'require("./dist/");',
						"docs/dist/index.js",
						{ "docs/dist.js": durable },
					],
					[
						"a manifest maps",
						'for (const path of ["#child"]) require(path);',
						"docs/dist/index.js",
						{},
					],
					...copies.map(
						([by, installed]) =>
							[
								`is a workspace package ${by}`,
								'for (const path of ["@acme/react/guide"]) require(path);',
								"packages/react/guide.cjs",
								{
									"packages/react/package.json": siblingPackage("./guide.cjs"),
									...installed,
								},
							] as const,
					),
					...['for (const path of ["#child"]) require(path);', 'require("#child");'].map(
						(call) =>
							[
								"a manifest maps to a package",
								call,
								"docs/package.json",
								{
									"docs/node_modules/demo-lib/package.json":
										'{ "name": "demo-lib", "main": "./index.js" }',
									"docs/node_modules/demo-lib/index.js": durable,
									"docs/package.json": '{ "imports": { "#child": "demo-lib" } }',
								},
								'{ "imports": { "#child": "missing-lib" } }',
							] as const,
					),
				] as const
			).flatMap(([by, call, missing, extra, text]) =>
				["docs/helper.cts", "docs/plain.cjs"].map(
					(path) =>
						[
							`${path} that gets a path that ${by} with ${call.slice(0, 40)}`,
							{
								...children,
								"docs/package.json":
									'{ "main": "./dist/index.js", "imports": { "#child": "./dist/index.js" } }',
								"docs/helper.cts": plain,
								"docs/plain.cjs": durable,
								[missing]: durable,
								...extra,
								[path]: `${call}\n${path === "docs/plain.cjs" ? durable : plain}`,
							},
							[missing, text],
							{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
						] as const,
				),
			),
			...(
				[
					["two packages", "fallback-lib"],
					["a package and a file", "./plain.other.cjs"],
				] as const
			).flatMap(([kinds, fallback]) =>
				[
					'for (const path of ["#child"]) require(path);',
					'const target = "#child";\nrequire(target);',
					'module.exports = require("#child");',
				].flatMap((call) =>
					["docs/helper.cts", "docs/plain.cjs"].map(
						(path) =>
							[
								`${path} that loses one of ${kinds} with ${call.slice(0, 30)}`,
								{
									...children,
									...Object.fromEntries(
										["demo-lib", "fallback-lib"].flatMap((name) => [
											[
												`docs/node_modules/${name}/package.json`,
												JSON.stringify({ name, main: "./lib.js" }),
											],
											[`docs/node_modules/${name}/lib.js`, durable],
										]),
									),
									"docs/plain.other.cjs": durable,
									"docs/package.json": JSON.stringify({
										imports: {
											"#child": { require: "demo-lib", default: fallback },
										},
									}),
									"docs/helper.cts": plain,
									"docs/plain.cjs": durable,
									[path]: `${call.replace("module.exports = ", path === "docs/plain.cjs" ? "module.exports = " : "")}\n${path === "docs/plain.cjs" ? "" : plain}`,
								},
								["docs/node_modules/demo-lib/package.json", undefined],
								{
									issues: ["UnresolvedBinding", "UnsupportedDraft"],
									result: broken,
								},
							] as const,
					),
				),
			),
			...["docs/helper.cts", "docs/plain.cjs"].map(
				(path) =>
					[
						`${path} that loses the workspace package of a name with a file too`,
						{
							...children,
							"packages/react/package.json": siblingPackage("./guide.cjs"),
							"packages/react/guide.cjs": durable,
							"docs/other.cjs": durable,
							"docs/package.json":
								'{ "imports": { "#child": { "require": "@acme/react/guide", "default": "./other.cjs" } } }',
							"docs/helper.cts": plain,
							"docs/plain.cjs": durable,
							[path]: `require("#child");\n${path === "docs/plain.cjs" ? "" : plain}`,
						},
						["packages/react/guide.cjs", undefined],
						{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
					] as const,
			),
			[
				"docs/plain.cjs that loses the file of a name with a package too",
				{
					...children,
					"docs/node_modules/fallback-lib/package.json":
						'{ "name": "fallback-lib", "main": "./index.js" }',
					"docs/node_modules/fallback-lib/index.js": durable,
					"docs/package.json":
						'{ "imports": { "#child": { "require": "./child.cjs", "default": "fallback-lib" } } }',
					"docs/helper.cts": plain,
					"docs/plain.cjs": 'require("#child");\n',
					"docs/child.cjs": durable,
				},
				["docs/child.cjs", undefined],
				{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
			],
			...["map(createRequire(import.meta.url))", "map(load.bind(null))", "forEach(load)"].map(
				(call) =>
					[
						`a helper that gives its loader to ${call}`,
						{
							"docs/child.cjs": durable,
							"docs/helper.cts": `${makes}const load = createRequire(import.meta.url);\nvoid load;\n["./child.cjs"].${call};\nexport const guide = "text";\n`,
						},
						["docs/child.cjs", undefined],
						{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
					] as const,
			),
			...(
				[
					[
						"a draft from a hidden file",
						'{ "config": { "base": "./.private/package.json", "run": "./run.cjs" } }',
						"new URL(pkg.config.base, import.meta.url)",
						"docs/.private/run.cjs",
						'exports.guide = require("../../.deltafold/drafts/later.cts");\n',
						["ConsumedImport", "UnsupportedDraft"],
					],
					[
						"a draft from its own directory",
						'{ "config": { "run": "./run.cjs" } }',
						"import.meta.url",
						"docs/run.cjs",
						'exports.guide = require("../.deltafold/drafts/later.cts");\n',
						["ConsumedImport", "UnsupportedDraft"],
					],
					[
						"no file from its own directory",
						'{ "config": { "run": "./run.cjs" } }',
						"import.meta.url",
						"docs/run.cjs",
						undefined,
						["UnresolvedBinding", "UnsupportedDraft"],
					],
				] as const
			).map(
				([gets, manifest, base, path, text, issues]) =>
					[
						`a helper whose manifest gives its loader ${gets}`,
						{
							"docs/package.json": manifest,
							"docs/.private/package.json": "{}",
							[path]: 'exports.guide = "text";\n',
							"docs/helper.cts": `${makes}import pkg from "./package.json" with { type: "json" };\nconst load = createRequire(${base});\nexport const guide: string = load(pkg.config.run).guide;\n`,
						},
						[path, text],
						{ issues, result: broken },
					] as const,
			),
			// Each way to load JSON, with each kind of value that can lose its file.
			...(
				[
					[
						"an import in a project",
						"docs/helper.cts",
						"docs/helper.cts",
						'import cfg = require("./settings.json");\n',
						"require(cfg.run);",
					],
					[
						"its own loader in a project",
						"docs/helper.cts",
						"docs/helper.cts",
						`${makes}const read = createRequire(import.meta.url);\nconst cfg = read("./settings.json");\n`,
						"read(cfg.run);",
					],
					[
						"require",
						"docs/plain.cjs",
						"docs/plain.cjs",
						"",
						'require(require("./settings.json").run);',
					],
					[
						"require without an extension",
						"docs/plain.cjs",
						"docs/plain.cjs",
						'const cfg = require("./settings");\n',
						"require(cfg.run);",
					],
				] as const
			).flatMap(([by, loader, , load, call]) =>
				(
					[
						["a file", '{ "run": "./child.cjs" }', {}],
						["a file after a byte order mark", '\uFEFF{ "run": "./child.cjs" }', {}],
						["a file in a list", '{ "run": ["./child.cjs"] }', {}],
						["a name that a manifest maps", '{ "run": "#child" }', {}],
						[
							"a file that a hidden directory has too",
							'{ "run": "./child.cjs" }',
							{
								"docs/.private/child.cjs": durable,
								"docs/.private/foo.cjs": durable,
								"tools/other.cjs":
									'const { createRequire } = require("node:module");\ncreateRequire(require.resolve("../docs/.private/foo.cjs"))("./child.cjs");\n',
							},
						],
						[
							"a file through other JSON",
							'{ "next": "./more.json" }',
							{ "docs/more.json": '{ "run": "./child.cjs" }' },
						],
						[
							"a file through other JSON that a manifest maps",
							'{ "next": "#more" }',
							{ "docs/more.json": '{ "run": "./child.cjs" }' },
						],
						["a file in a key", '{ "./child.cjs": true }', {}],
						["a file with a backslash", '{ "run": ".\\\\child.cjs" }', {}],
						["a file with an escape", '{ "run": "\\u002e\\/child.cjs" }', {}],
						[
							"a file through JSON with declarations",
							'{ "next": "#typed" }',
							{
								"docs/typed.json": '{ "run": "./child.cjs" }',
								"docs/typed.d.ts":
									"declare const typed: object;\nexport default typed;\n",
							},
						],
					] as const
				).map(
					([gives, settings, extra]) =>
						[
							`a helper with JSON by ${by} that gives ${gives}`,
							{
								"docs/package.json":
									'{ "imports": { "#child": "./child.cjs", "#more": "./more.json", "#typed": { "types": "./typed.d.ts", "default": "./typed.json" } } }',
								"docs/settings.json": settings,
								"docs/child.cjs": durable,
								...extra,
								"docs/helper.cts":
									loader === "docs/helper.cts"
										? `${load}${call}\nexport const guide = "text";\n`
										: plain,
								...(loader === "docs/plain.cjs"
									? { "docs/plain.cjs": `${load}${call}\n` }
									: {}),
							},
							["docs/child.cjs", undefined],
							{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
						] as const,
				),
			),
			// A pattern in `paths` that leads to no file does not decide what the name loads.
			...[
				'const key = "#child";\nrequire(key);',
				'import child = require("#child");\nvoid child;',
				'for (const key of ["#child"]) require(key);',
			].flatMap((call) =>
				(
					[
						[{ "#child": "./child.cjs", "#*": "./other.cjs" }, { "*": ["./src/*"] }],
						[
							{ "#child": { require: "./child.cjs", default: "./other.cjs" } },
							{ "*": ["./src/*"] },
						],
						[
							{ "#child": { types: "./child.d.cts", default: "./child.cjs" } },
							{ "#*": ["./*"] },
						],
						[
							{ "#child": { types: "./child.d.cts", default: "./child.cjs" } },
							{ "#*": ["./docs/*"] },
						],
						[
							{ "#child": { types: "./dev/child.cts", default: "./child.cjs" } },
							{ "#child": ["./missing.cts"], "#*": ["./docs/dev/*"] },
						],
						[
							{ "#child": { types: "./dev/child.cts", default: "./child.cjs" } },
							{ "#c*": ["./missing/*"], "#*": ["./docs/dev/c*"] },
						],
						[
							{ "#child": { types: "./dev/child.cts", default: "./child.cjs" } },
							{ "#*": ["./docs/dev/*"] },
						],
					] as const
				).map(
					([imports, paths], index) =>
						[
							`a project with unused paths and ${call.slice(0, 24)} for map ${index + 1}`,
							{
								"tsconfig.json": JSON.stringify({
									compilerOptions: {
										module: "preserve",
										allowJs: true,
										allowImportingTsExtensions: true,
										noEmit: true,
										paths,
									},
									include: [".deltafold/**/*", "docs/helper.cts"],
								}),
								"docs/package.json": JSON.stringify({ imports }),
								"docs/child.cjs": durable,
								"docs/child.d.cts": "export declare const guide: string;\n",
								"docs/dev/child.cts": 'export const guide = "text";\n',
								"docs/other.cjs": durable,
								"docs/helper.cts": `${call}\nexport const guide = "text";\n`,
							},
							["docs/child.cjs", undefined],
							{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
						] as const,
				),
			),
			...["docs/helper.cts", "docs/plain.cjs"].map(
				(path) =>
					[
						`${path} whose private name the manifest blocks`,
						{
							"docs/package.json": '{ "imports": { "#*": "./*.cjs" } }',
							"docs/child.cjs": durable,
							"docs/helper.cts": plain,
							"docs/plain.cjs": durable,
							[path]: `require("#child");\n${path === "docs/plain.cjs" ? "" : plain}`,
						},
						["docs/package.json", '{ "imports": { "#*": "./*.cjs", "#child": null } }'],
						{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
					] as const,
			),
			// A target of the manifest that is gone, with each kind of target that remains.
			...(
				[
					["a workspace package", "demo-lib", {}],
					["another file", "./other.cjs", { "docs/other.cjs": durable }],
					["a source of another file", "./other.cts", { "docs/other.cts": plain }],
					[
						"another file with its name",
						"./other/child.cts",
						{ "docs/other/child.cts": "export const child = 1;\n" },
					],
				] as const
			).flatMap(([remains, fallback, extra]) =>
				["docs/helper.cts", "docs/plain.cjs"].map(
					(path) =>
						[
							`${path} whose private name keeps only ${remains}`,
							{
								"packages/lib/package.json":
									'{ "name": "demo-lib", "main": "./index.js" }',
								"packages/lib/index.js": durable,
								...extra,
								"docs/package.json": JSON.stringify({
									imports: {
										"#child": { require: "./child.cjs", default: fallback },
									},
								}),
								"docs/child.cjs": durable,
								"docs/helper.cts": plain,
								"docs/plain.cjs": durable,
								[path]: `require("#child");\n${path === "docs/plain.cjs" ? "" : plain}`,
							},
							["docs/child.cjs", undefined],
							{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
						] as const,
				),
			),
			...(
				[
					["with the same name elsewhere", { source: "./src/deep/child.cts" }],
					["that a runtime condition names", { browser: "./src/child.cts" }],
				] as const
			).map(
				([name, other]) =>
					[
						`a helper that loses a build beside a source ${name}`,
						{
							"docs/package.json": JSON.stringify({
								imports: { "#child": { ...other, default: "./dist/child.cjs" } },
							}),
							"docs/dist/child.cjs": durable,
							"docs/plain.cjs": durable,
							"docs/src/child.cts": "export const child = 1;\n",
							"docs/src/deep/child.cts": "export const child = 1;\n",
							"docs/helper.cts": `require("#child");\n${plain}`,
						},
						["docs/dist/child.cjs", undefined],
						{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
					] as const,
			),
			...["docs/helper.cts", "docs/plain.cjs"].map(
				(path) =>
					[
						`${path} that needs one of two files of a workspace package`,
						{
							"packages/react/package.json": JSON.stringify({
								name: "@acme/react",
								exports: {
									"./guide": { require: "./guide.cjs", default: "./other.mjs" },
								},
							}),
							"packages/react/guide.cjs": durable,
							"packages/react/other.mjs": "export {};\n",
							"docs/helper.cts": plain,
							"docs/plain.cjs": durable,
							[path]: `require("@acme/react/guide");\n${path === "docs/plain.cjs" ? "" : plain}`,
						},
						["packages/react/guide.cjs", undefined],
						{ issues: ["UnresolvedBinding", "UnsupportedDraft"], result: broken },
					] as const,
			),
		];

		for (const [name, changed, [path, text], { issues, result }] of pairs) {
			it.effect(`allows a safe cleanup and then refuses it for ${name}`, () => {
				const memory = memoryWorkspace({
					"tsconfig.json": files["tsconfig.json"],
					"docs/helper.cts": 'export const guide = "text";\n',
					".deltafold/drafts/later.cts": later,
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
					...changed,
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(before.issues).toEqual([]);
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					if (text === undefined) memory.files.delete(`${root}/${path}`);
					else memory.files.set(`${root}/${path}`, text);

					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					const after = yield* analyze({ packages });
					expect(after.issues.map(({ reason }) => reason)).toEqual(issues);
					expect(consumption(after, next)).toMatchObject([{ path: a, ...result }]);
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

		for (const [text, action] of [
			['load( // import\n// from\n"./a.ts");', "retain"],
			['load( // import\n"./a.ts");', "retain"],
			['load( // from\n"./a.ts");', "retain"],
			['load( // text.split(\n"./a.ts");', "retain"],
			['const paths = [ // text.split(\n"./a.ts"];', "retain"],
			['load( // import type A = require(\n"./a.ts");', "retain"],
			['load("./a.ts"); /* import /*', "retain"],
			['import // import\n// from\n"./a.ts";', "consume"],
			['import a // text.split(\nfrom "./a.ts";', "consume"],
			['import "./a.ts"; /* import /*', "consume"],
		] as const) {
			it.effect(`gives ${action} for ${text} beside a file with the same name`, () => {
				const path = "scripts/use.mjs";
				const start =
					'import { createRequire } from "node:module";\nconst load = createRequire(new URL("../.deltafold/changes/base.cjs", import.meta.url));\n';
				const memory = memoryWorkspace({
					"scripts/a.ts": "export {};\n",
					[path]: start,
					[a]: pending("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

					memory.files.set(`${root}/${path}`, `${start}${text}\n`);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						action === "retain" ? [path] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		const entry = "packages/lib/entry";
		const bin = "packages/app/bin/run";

		for (const [name, path, others, action = "retain"] of [
			["a require", entry, tool('require("../packages/lib/entry");')],
			["an import", entry, tool('import("../packages/lib/entry");')],
			["a loader", entry, tool('load("../packages/lib/entry");')],
			["a path from the root", entry, tool('load("packages/lib/entry");')],
			["a template", entry, tool("load(`${root}/packages/lib/entry`);")],
			["a template in a require", "tools/bin/run", tool("require(`${__dirname}/bin/run`);")],
			["a command", entry, tool('exec("node packages/lib/entry");')],
			["a command with a bare name", "start", tool('exec("node --test start");')],
			["a bare name", "start", tool('spawn("node", ["start"]);')],
			["a joined path", "tools/run", tool('fork(path.join(__dirname, "run"));')],
			[
				"a path that a call joins",
				"tools/bin/run",
				tool('fork(path.join(__dirname, "bin", `run`));'),
			],
			...(
				[
					['"bin", /* worker */ "run"', "a comment"],
					['"bin", // worker\n"run" /* worker */', "a comment after it"],
					['"bin", "r\\u0075n"', "an escape"],
					['"sub", "..", "bin", "run",', "a parent"],
					['"./bin", "./run"', "relative parts"],
					['"bin", "", "run"', "an empty part"],
					['"", "bin", "run", ""', "empty parts around it"],
				] as const
			).map(
				([parts, detail]) =>
					[
						`a joined path with ${detail}`,
						"tools/bin/run",
						tool(`require(path.join(__dirname, ${parts}));`),
					] as const,
			),
			...(
				[
					["a template", "fork(`${__dirname}/../worker`);"],
					["a joined path", 'fork(path.join(__dirname, "..", "worker"));'],
					["a sum", 'fork(__dirname + "/../worker");'],
					["a command", "exec(`node ${__dirname}/../worker\n`);"],
				] as const
			).flatMap(
				([detail, text]) =>
					[
						[
							`${detail} with a parent directory`,
							"cli/worker",
							{
								...tool('exec("node cli/sub/start");'),
								"cli/sub/start": `${text}\n`,
							},
						],
						[
							`${detail} with the parent of a linked module`,
							"cli/worker",
							linkedTool(text, "cli/sub/start"),
						],
					] as const,
			),
			...(["", "./"] as const).map(
				(prefix) =>
					[
						`a joined path with parents and ${prefix}.private`,
						".private/bin/run",
						{
							...tool('exec("node tools/cli/use.cjs");'),
							"tools/cli/use.cjs": `require(path.join(__dirname, "..", "..", "${prefix}.private", "${prefix}bin", "run"));\n`,
						},
					] as const,
			),
			...(
				[
					["a joined path", 'require(path.join(__dirname, "bin", "worker"));'],
					["a sum", 'require(__dirname + "/bin/worker");'],
					["a template", "require(`${__dirname}/bin/worker`);"],
					["a command", 'exec("node tools/bin/worker");'],
					[
						"a joined path from the root",
						'fork(path.join(root, "tools", "bin", "worker"));',
					],
				] as const
			).flatMap(([detail, text]) =>
				(["worker.js", "worker/index.js", "worker.mjs"] as const).map(
					(file) =>
						[
							`${detail} to ${file} in a hidden directory`,
							`tools/.private/${file}`,
							tool(text.replace("bin", ".private")),
						] as const,
				),
			),
			["a URL with one slash", entry, tool(`import("file:${root}/${entry}");`)],
			["a path after a plus sign", "tools/bin/run", tool('require(__dirname + "/bin/run");')],
			["a command after another line", "start", tool("exec(`set -e\nnode start\n`);")],
			["a command before an empty line", "start", tool("exec(`node start\n`);")],
			["a relative command on a line", "start", tool("exec(`set -e\nnode ./start\n`);")],
			["a command with an escape", "start", tool(String.raw`exec("set -e\nnode start\n");`)],
			["a program from a value", "start", tool("exec(`${process.execPath} start`);")],
			[
				"a command with values",
				"tools/bin/run",
				tool('exec(`node ${quiet ? "-q" : ""} "${join(a, { b })}/bin/run"\n`);'),
			],
			["a script that runs itself", "tools/run", tool('exec("./run --quiet");')],
			["a flag", "start", tool('spawn("node", ["--import=./start"]);')],
			["an absolute require", entry, tool(`require("${root}/${entry}");`)],
			["an absolute import", entry, tool(`import("file://${root}/packages/../${entry}");`)],
			["an absolute loader", entry, tool(`load("${root}/${entry}");`)],
			["an absolute argument", entry, tool(`spawn("node", ["${root}/${entry}"]);`)],
			["an absolute command", entry, tool(`exec("node ${root}/${entry}");`)],
			["an absolute script", bin, appPackage({ scripts: { x: `node ${root}/${bin}` } })],
			["a linked module", "cli/worker", linkedTool('fork(path.join(__dirname, "worker"));')],
			["a linked template", "cli/worker", linkedTool("fork(`${__dirname}/worker`);")],
			["a linked command", "cli/worker", linkedTool('exec("node worker");')],
			[
				"a package around a linked module",
				"packages/cli/worker",
				linkedTool('fork("worker");', "packages/cli/src/start"),
			],
			["a linked module's own path", "bin/worker", linkedTool('fork("./worker");')],
			[
				"an array with these strings",
				"tools/bin/run",
				tool('log(["bin", "run"]);'),
				"consume",
			],
			["text with more lines", "start", tool("log(`Then\nstart\n`);"), "consume"],
			["an absolute path outside", entry, tool(`load("/other/${entry}");`), "consume"],
			["another linked module", "cli/worker", linkedTool('fork("other");'), "consume"],
			["a backslash", entry, tool(String.raw`spawn("node", ["packages\\lib\\entry"]);`)],
			["a path from its package", bin, appTest('spawn("node", ["bin/run"]);')],
			["a bare name in its package", "packages/app/run", appTest('fork("run");')],
			["a package export", entry, libPackage({ "./direct": "./entry" })],
			[
				"a name with a query",
				entry,
				{ ...libPackage({ "./*": "./*.js" }), ...tool('require("lib/entry?raw");') },
			],
			["another extension", "packages/lib/run.task", tool('load("packages/lib/run.task");')],
			["a hidden file", "tools/.private/run", tool('require("./.private/run");')],
			["a bin", bin, appPackage({ bin: "./bin/run" })],
			["a bin with a bare name", "packages/app/run", appPackage({ bin: "run" })],
			["a named bin", "packages/app/run", appPackage({ bin: { app: "run" } })],
			["a bin with a backslash", bin, appPackage({ bin: "bin\\run" })],
			[
				"a package script",
				"packages/app/run",
				appPackage({ scripts: { start: "node run" } }),
			],
			[
				"a document",
				"packages/lib/guide.md",
				tool('read("packages/lib/guide.md");'),
				"consume",
			],
			["only a package name", entry, { ...libPackage({}), ...tool("") }, "consume"],
			["nothing", bin, appPackage({ bin: "./bin/other" }), "consume"],
		] as const satisfies ReadonlyArray<
			readonly [name: string, path: string, files: Files, action?: string]
		>) {
			for (const [target, reason] of [
				[a, "imported"],
				[next, "draft-in-use"],
			] as const) {
				it.effect(`gives ${action} when ${name} leads to ${path} with ${target}`, () => {
					const memory = memoryWorkspace({
						...others,
						[path]: "exports.a = 1;\n",
						[a]: pending("a"),
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

						memory.files.set(`${root}/${path}`, "exports.a = 2;\n");
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						const up = "../".repeat(path.split("/").length - 1) || "./";
						memory.files.set(`${root}/${path}`, `require("${up}${target}");\n`);
						expect(yield* changedPaths(workspace, before.evidence)).toEqual(
							action === "retain" ? [path] : [],
						);
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							action === "retain" ? { action, reason } : { action },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

		for (const [name, subject, others, path] of [
			[
				"a script",
				"packages/app/package.json",
				appPackage({ scripts: { x: "node bin/run" } }),
				bin,
			],
			["a bin", "packages/app/package.json", appPackage({ bin: "./bin/run" }), bin],
			[
				"a bare bin",
				"packages/app/package.json",
				appPackage({ bin: "run" }),
				"packages/app/run",
			],
			["a command", "tools/use.cjs", tool(`exec("node ${bin}");`), bin],
			[
				"a path from its package",
				"packages/app/test/use.cjs",
				appTest('fork("bin/run");'),
				bin,
			],
		] as const) {
			for (const [target, reason] of [
				[a, "mentioned"],
				[next, "draft-in-use"],
			] as const) {
				it.effect(`finds ${name} that leads through a link to ${target}`, () => {
					const memory = memoryWorkspace({
						...others,
						[subject]: "{}",
						[path]: linkTo(target),
						[a]: pending("a"),
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

						memory.files.set(`${root}/${subject}`, others[subject] ?? "");
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([subject]);
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							{ action: "retain", reason },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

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

		for (const [target, reason] of [
			[a, "mentioned"],
			[next, "draft-in-use"],
		] as const) {
			for (const [name, path, textOf] of [
				[
					"a joined path",
					"tools/use.cjs",
					(file: string) => `require(path.join(root, "${partsOf(file)}"));`,
				],
				["an absolute path", "tools/use.cjs", (file: string) => `load("${root}/${file}");`],
				[
					"a URL with one slash",
					"tools/use.cjs",
					(file: string) => `load("file:${root}/${file}");`,
				],
				[
					"an absolute path",
					"packages/app/package.json",
					(file: string) => scriptWith(`${root}/${file}`),
				],
				[
					"an absolute path without its extension",
					"packages/app/package.json",
					(file: string) => scriptWith(`${root}/${file.replace(/\.ts$/, "")}`),
				],
				[
					"a URL",
					"packages/app/package.json",
					(file: string) => scriptWith(`file://${root}/${file}`),
				],
			] as const) {
				it.effect(`keeps ${target} that ${name} in ${path} names`, () => {
					const start = path.endsWith(".json") ? '{ "name": "app", "scripts": {} }' : "";
					const memory = memoryWorkspace({
						[path]: start,
						[a]: pending("a"),
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

						memory.files.set(`${root}/${path}`, textOf("tools/other.ts"));
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						memory.files.set(`${root}/${path}`, textOf(target));
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([path]);
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							{ action: "retain", reason },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}
		}

		for (const [load, file, isUsed = true] of [
			['require(path.join(__dirname, "bin", "worker"));', "docs/bin/worker"],
			['require(path.join(__dirname, "bin", "worker"));', "docs/bin/worker.js"],
			['require(path.join(__dirname, "bin", "worker.js"));', "docs/bin/worker.js"],
			['require(path.join(__dirname, "worker"));', "docs/worker"],
			['require(path.join(__dirname, "worker"));', "docs/worker.js"],
			['require(path.join(process.cwd(), "docs", "worker"));', "docs/worker"],
			['require(path.join(process.cwd(), "docs", "worker"));', "docs/worker.js"],
			['require(path.join(process.cwd(), "tools/worker"));', "tools/worker"],
			['require(path.join(process.cwd(), "tools/worker"));', "tools/worker.js"],
			['require(path.join(process.cwd(), "tools/worker"));', "tools/worker/index.js"],
			['require(path.join(process.cwd(), "worker"));', "worker.js"],
			['require(process.cwd() + "/worker");', "worker.js"],
			["require(`${__dirname}/../.private/worker`);", ".private/worker.js"],
			["require(`${__dirname}/bin/worker`);", "docs/bin/worker"],
			["require(`${__dirname}/../tools/worker`);", "tools/worker.js"],
			['require(__dirname + "/bin/worker");', "docs/bin/worker"],
			['require(path.join(__dirname, "bin", "other"));', "docs/bin/worker", false],
		] as const) {
			it.effect(`${isUsed ? "checks" : "skips"} ${file} for a helper with ${load}`, () => {
				const memory = memoryWorkspace({
					"docs/helper.cts": `const path = require("node:path");\n${load}\nexport const guide = "text";\n`,
					[file]: "exports.a = 1;\n",
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence, issues } = yield* analyze({ packages });
					expect(issues).toEqual([]);

					for (const [text, reason] of [
						["exports.a = 2;\n", undefined],
						['require("./missing.cjs");\n', "UnresolvedBinding"],
						[
							`require("./${"../".repeat(file.split("/").length - 1)}${a}");\n`,
							"ConsumedImport",
						],
					] as const) {
						memory.files.set(`${root}/${file}`, text);
						const changed = yield* changedPaths(workspace, evidence);
						expect(changed.includes(file)).toBe(isUsed);
						const reasons = (yield* analyze({ packages })).issues.map(
							(issue) => issue.reason,
						);
						expect(reasons.slice(0, 1)).toEqual(
							isUsed && reason !== undefined ? [reason] : [],
						);
					}
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, exports, issues] of [
			["the name without its query", { "./entry": "./entry.js" }, []],
			["both names", { "./entry?raw": "./entry.js", "./entry": "./entry.js" }, []],
			["only the whole name", { "./entry?raw": "./entry.js" }, ["UnresolvedBinding"]],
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
								name === "only the whole name" && types.startsWith("node_modules/")
									? []
									: issues,
							);
						}),
				);
		}

		it.effect("follows a copied helper through a module without an extension", () => {
			const memory = memoryWorkspace({
				"docs/helper.cts": 'require("./entry");\nexport const guide = "text";\n',
				"docs/entry": 'require("./more");\n',
				"docs/more": "exports.a = 1;\n",
				[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
				[next]: select(importItem),
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(before.issues).toEqual([]);

				memory.files.set(`${root}/docs/more`, `require("../${a}");\n`);
				expect(yield* changedPaths(workspace, before.evidence)).toContain("docs/more");
				const { issues } = yield* analyze({ packages });
				expect(issues.map(({ reason }) => reason)).toContain("ConsumedImport");
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		for (const [text, action] of [
			['import { /* import type { */ run } from "./.private/use.mjs";', "retain"],
			['export { /* export type { */ run } from "./.private/use.mjs";', "retain"],
			['import { // import type {\nrun } from "./.private/use.mjs";', "retain"],
			['import type { /* import */ run } from "./.private/use.mjs";', "consume"],
		] as const) {
			it.effect(`gives ${action} for a hidden module behind ${text}`, () => {
				const path = "scripts/.private/use.mjs";
				const memory = memoryWorkspace({
					"scripts/use.mjs": `${text}\n`,
					[path]: "export function run() {}\n",
					[a]: pending("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

					memory.files.set(
						`${root}/${path}`,
						`import "../../${a}";\nexport function run() {}\n`,
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						action === "retain" ? [path] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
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

		for (const [name, code, isUse] of [
			["--import", 'spawn("node", ["--import=./.deltafold/changes/payment fix.ts"]);', true],
			[
				"--require",
				'spawn("node", ["--require=./.deltafold/changes/payment fix.ts"]);',
				true,
			],
			["no flag", 'spawn("node", ["./.deltafold/changes/payment fix.ts"]);', true],
			["another file", 'spawn("node", ["--import=./.deltafold/changes/payment.ts"]);', false],
		] as const) {
			it.effect(`reads a path with a space in an argument with ${name}`, () => {
				const path = ".deltafold/changes/payment fix.ts";
				const memory = memoryWorkspace({
					[path]: pending("a"),
					[next]: select('import { item } from "../changes/payment fix.ts";'),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path, action: "consume" }]);

					memory.files.set(
						`${root}/invoke.cjs`,
						`const { spawn } = require("node:child_process");\n${code}\n`,
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						isUse ? ["invoke.cjs"] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						isUse ? { action: "retain", reason: "mentioned" } : { action: "consume" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		const jobs = {
			"node_modules/jobs/package.json": '{ "name": "jobs", "main": "./run.cjs" }',
			"node_modules/jobs/run.cjs": linkTo(".hidden/jobs/run.cjs"),
		};

		for (const [name, code, more, expected] of [
			["an escape in a require", String.raw`require("jo\x62s");`, jobs, "retain"],
			["a long escape in a require", String.raw`require("jo\u0062s");`, jobs, "retain"],
			["an escape in an import", String.raw`import("jo\x62s");`, jobs, "retain"],
			["an escape in a re-export", String.raw`export * from "jo\x62s";`, jobs, "retain"],
			[
				"an escape for another name of require",
				String.raw`const load = require; load("jo\x62s");`,
				jobs,
				"retain",
			],
			["an escape for another package", String.raw`require("jo\x63s");`, jobs, "consume"],
			[
				"an import after a type alias",
				'export type State = number\nimport "jobs";',
				jobs,
				"retain",
			],
			["a type import", 'import type { State } from "jobs";', jobs, "consume"],
			["a type import of one name", 'import type State from "jobs";', jobs, "consume"],
			["an import with a comment", 'import // first\n  "jobs";', jobs, "retain"],
			["a parenthesis in a comment", 'import // first (one)\n  "jobs";', jobs, "retain"],
			["a parenthesis in a block", 'import /* first (one) */ "jobs";', jobs, "retain"],
			["quotes in a comment", `import { run } from // don't "stop"\n"jobs";`, jobs, "retain"],
			["a long comment", `import // ${"long ".repeat(200)}\n"jobs";`, jobs, "retain"],
			["a long block", `require(/* ${"long ".repeat(200)} */ "jobs");`, jobs, "retain"],
			["many comments", `import ${"// line\n".repeat(40)}"jobs";`, jobs, "retain"],
			[
				"a type import with a parenthesis in a comment",
				'import type { A } from // first (one)\n"jobs";',
				jobs,
				"consume",
			],
			["a from with a comment", 'import { run } from // first\n"jobs";', jobs, "retain"],
			["a re-export with a comment", 'export * from // first\n"jobs";', jobs, "retain"],
			[
				"a type import with a comment",
				'import type { A } from // first\n"jobs";',
				jobs,
				"consume",
			],
			["an import named type$", 'import type$ from "jobs";', jobs, "retain"],
			["an import named type\u0394", 'import type\u0394 from "jobs";', jobs, "retain"],
			["an unrelated edit in a command", 'exec("node .hidden,jobs/run");', {}, "consume"],
			[
				"a package with exports that Node ignores",
				'require("jobs");',
				{
					...jobs,
					"node_modules/jobs/package.json":
						'{ "name": "jobs", "main": "./run.cjs", "exports": 1 }',
				},
				"retain",
			],
			[
				"a file beside a package",
				'require("jobs");',
				beside({ main: "./index.js" }),
				"retain",
			],
			[
				"a file beside a package with exports",
				'require("jobs");',
				beside({ exports: "./index.js" }),
				"consume",
			],
			[
				"a file beside a package with another entry",
				'require("jobs/index.js");',
				beside({ main: "./index.js" }),
				"consume",
			],
			["a command without an extension", 'exec("node .hidden/jobs/run");', {}, "retain"],
			["a command for another file", 'exec("node .hidden/jobs/other");', {}, "consume"],
		] as const) {
			it.effect(`gives ${expected} for an edit of a hidden script behind ${name}`, () => {
				const run = ".hidden/jobs/run.cjs";
				const memory = memoryWorkspace({
					[a]: pending("a"),
					[next]: select(importItem),
					"tools/use.cjs": `${code}\n`,
					[run]: "exports.run = 1;\n",
					...more,
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: a, action: "consume" }]);

					memory.files.set(
						`${root}/${run}`,
						'require("../../.deltafold/drafts/next.ts");\n',
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						expected === "retain" ? [run] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: expected },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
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

		const spaced = ".deltafold/changes/payment fix.ts";
		const quoted = ".deltafold/changes/owner's fix.ts";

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

		for (const [name, use, issues] of [
			["an ordinary word", 'export const guide = "formatter";', []],
			[
				"a direct require",
				'export const guide = require("formatter").guide;',
				["UnresolvedBinding"],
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
					expect(yield* changedPaths(workspace, first.evidence)).toHaveLength(
						issues.length === 0 ? 0 : 2,
					);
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

		for (const [script, expected] of [
			[`node "../${spaced}"`, "retain"],
			[`node '../${spaced}'`, "retain"],
			[`node ../${spaced.replace(" ", "\\ ")}`, "retain"],
			[`node ../.deltafold/changes/"payment fix.ts"`, "retain"],
			[`node ../.deltafold/changes/'payment'" fix".ts`, "retain"],
			[`node --file="../${spaced}" --flag`, "retain"],
			[`node --file=../${spaced.replace(" ", "\\ ")}`, "retain"],
			[`sh -c "node '../${spaced}'"`, "retain"],
			[`sh -c "node \\"../${spaced}\\""`, "retain"],
			[`node "..\\.deltafold\\changes\\payment fix.ts"`, "retain"],
			[`echo "it's" && node "../${spaced}"`, "retain"],
			['echo "payment fix"', "consume"],
			[`node "../.deltafold/changes/payment other.ts"`, "consume"],
		] as const) {
			it.effect(`gives ${expected} for a file with a space and the script ${script}`, () => {
				const memory = memoryWorkspace({
					[spaced]: pending("a"),
					[next]: select('import { item } from "../changes/payment fix.ts";'),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([
						{ path: spaced, action: "consume" },
					]);

					memory.files.set(
						`${root}/tools/package.json`,
						JSON.stringify({
							name: "tools",
							description: "",
							scripts: { show: script },
						}),
					);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						expected === "retain" ? ["tools/package.json"] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: expected },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [code, expected] of [
			['exec("node .deltafold/changes/a.ts --run");', "retain"],
			[`exec("node \\".deltafold/changes/a.ts\\"");`, "retain"],
			["$`tsx ./.deltafold/changes/a.ts`;", "retain"],
			[`exec("node .deltafold/changes/payment' fix'.ts");`, "retain"],
			[`exec('node .deltafold/changes/payment" fix".ts');`, "retain"],
			['exec("node .deltafold/changes/\\"payment fix\\".ts");', "retain"],
			['exec("node .deltafold/changes/payment\\\\ fix.ts");', "retain"],
			['exec("", "node \\"./.deltafold/changes/payment fix.ts\\"");', "retain"],
			["exec(`set -e\nnode .deltafold/changes/a.ts\n`);", "retain"],
			["exec(`set -e\nnode '.deltafold/changes/payment fix.ts'\n`);", "retain"],
			["exec(`cd ${directory}\nnode .deltafold/changes/a.ts`);", "retain"],
			["exec(`node .deltafold/\\\nchanges/a.ts`);", "retain"],
			['exec("node .deltafold/changes/a");', "retain"],
			[String.raw`exec("node '.deltafold/changes/payment\u0020fix.ts'");`, "retain"],
			[String.raw`exec("node '.deltafold/changes/payment\x20fix.ts'");`, "retain"],
			[String.raw`exec("node '.deltafold/changes/payment\u{20}fix.ts'");`, "retain"],
			[String.raw`exec("node \x2edeltafold/changes/\x61.ts");`, "retain"],
			[String.raw`run("./.deltafold/changes/payment\u0020fix.ts");`, "retain"],
			[String.raw`exec("node .deltafold/changes/owner\\'s\\ fix.ts");`, "retain"],
			[String.raw`exec("node \".deltafold/changes/owner's fix.ts\"");`, "retain"],
			["exec(`set -e\nnode .deltafold/changes/other.ts\n`);", "consume"],
			[String.raw`exec("node '.deltafold/changes/payment\u0020other.ts'");`, "consume"],
			[String.raw`exec("node .deltafold/changes/owner\\'s\\ other.ts");`, "consume"],
			['require("../.deltafold/changes/pay\\\nment fix.ts");', "retain"],
			['require("../.deltafold/changes/pay\\\r\nment fix.ts");', "retain"],
			['import("../.deltafold/changes/pay\\\nment fix.ts");', "retain"],
			['import item from "../.deltafold/changes/pay\\\nment fix.ts";', "retain"],
			['load("../.deltafold/changes/pay\\\nment fix.ts");', "retain"],
			['const load = require;\nload("../.deltafold/changes/pay\\\nment fix.ts");', "retain"],
			['require("../.deltafold/changes/pay\\\nment other.ts");', "consume"],
			['exec("node .deltafold/changes/other.ts");', "consume"],
			[`exec("node .deltafold/changes/payment' other'.ts");`, "consume"],
			['print("Read the changes in ./a before a release");', "consume"],
		] as const) {
			it.effect(`gives ${expected} for a file and the command in ${code}`, () => {
				// The name of another pending file could hide that a name is not found.
				const named = code.includes("ment") ? spaced : a;
				const file = code.includes("owner") ? quoted : named;
				// No project includes a JavaScript file, so analysis reads it as text.
				const user = code.includes("pay\\") ? "tools/run.cjs" : "tools/run.ts";
				const memory = memoryWorkspace({
					[file]: pending("a"),
					[next]: select(`import { item } from "../../${file}";`),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toEqual([{ path: file, action: "consume" }]);

					memory.files.set(`${root}/${user}`, `${code}\n`);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						expected === "retain" ? [user] : [],
					);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: expected },
					]);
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
