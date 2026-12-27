import { symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { beforeEach, expect, layer } from "@effect/vitest";
import { Console, Duration, Effect, FileSystem, Option } from "effect";
import { TestClock } from "effect/testing";
// Vitest hoists mocks only for `vi` imported from its own module.
import { vi } from "vite-plus/test";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { makeRuntimeFiles } from "../src/features/analysis/runtime-files.ts";
import { fixture, write } from "./__fixtures__/disk-workspace.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { packages, problems } from "./__fixtures__/release-workspace.ts";

// Each test starts a compiler process, which can take more than 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const compiler = vi.hoisted(() => ({ starts: 0 }));

vi.mock(import("typescript/async"), async (importOriginal) => {
	const original = await importOriginal();

	class API extends original.API {
		constructor(...args: ConstructorParameters<typeof original.API>) {
			super(...args);
			compiler.starts++;
		}
	}

	return { ...original, API };
});

const pendingPath = "packages/widgets/.deltafold/changes/timeout.ts";
const draftPath = ".deltafold/drafts/next.ts";

const timeout = `\uFEFFimport { ProjectChange } from "../../../../.deltafold/change.ts";

export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`Rename timeout.\`;
`;

const draft = (specifier: string) => `import { ReleaseDraft } from "@deltafold/release";
import { widgets } from "../../packages/widgets/.deltafold/package.ts";
import { timeout } from "${specifier}";
import { group } from "../release.ts";

export const next = ReleaseDraft.make(group, { packages: [{ package: widgets, changes: [timeout] }] });
`;

const helped = {
	[pendingPath]: `import { ProjectChange } from "../../../../.deltafold/change.ts";
import { guide } from "../../../../docs/helper.cts";

export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`\${guide}\`;
`,
	[draftPath]: draft(`../../${pendingPath}`),
};

const unsafe = (path: string) => ({
	[`${path}/package.json`]: '{ "name": "tools", "main": "./index.cjs" }',
	[`${path}/index.cjs`]: `require("${"../".repeat(path.split("/").length)}.deltafold/drafts/next.ts");\n`,
});

const helper = (specifier: string) => ({
	"docs/helper.cts": `require("${specifier}");\nexport const guide = "some text";\n`,
});

const linkedTypes = (code: string) => ({
	"tsconfig.json": JSON.stringify({
		compilerOptions: {
			module: "preserve",
			allowImportingTsExtensions: true,
			noEmit: true,
			preserveSymlinks: true,
		},
		include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
	}),
	"docs/helper.cts": 'import "linked/guide";\nexport const guide = "some text";\n',
	"packages/linked/package.json": JSON.stringify({
		name: "linked",
		exports: { "./guide": { types: "./index.d.ts", default: "./index.cjs" } },
	}),
	"packages/linked/index.d.ts": "export {};\n",
	"packages/linked/index.cjs": code,
});

const names = (target: string) =>
	JSON.stringify({ name: "names", type: "module", exports: target });

/** A config that includes only the release files. */
const linkedConfig = (options: object) =>
	JSON.stringify({
		compilerOptions: {
			module: "preserve",
			allowImportingTsExtensions: true,
			noEmit: true,
			...options,
		},
		include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
	});

const link = (root: string, [target, path]: readonly [target: string, path: string]) =>
	// A junction on Windows, which needs no extra privileges; a directory link elsewhere.
	Effect.promise(() => symlink(`${root}/${target}`, `${root}/${path}`, "junction"));

/** Shows how much of the limit a step takes on the slowest runner. */
const timed = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const [elapsed, value] = yield* TestClock.withLive(Effect.timed(effect));

		if (process.env["CI"] !== undefined && process.platform === "win32")
			yield* Effect.log(
				`Disk test, ${step}: ${Math.round(Duration.toMillis(elapsed))} ms`,
			).pipe(Effect.provideService(Console.Console, globalThis.console));

		return value;
	});

layer(NodeFileSystem.layer)("analyze on disk", (it) => {
	beforeEach(() => {
		compiler.starts = 0;
	});

	it.effect("keeps a byte order mark in evidence and out of copied text", () =>
		Effect.gen(function* () {
			const root = yield* timed(
				"fixture",
				fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				}),
			);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const analysis = yield* timed("first analysis", analyze({ packages }));

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.changes).toMatchObject([
					{
						identity: "verified",
						location: { span: { start: { line: 3, column: 1 } } },
						source: { text: timeout.slice(timeout.indexOf("export"), -1) },
					},
				]);
				expect(analysis.evidence.files.get(pendingPath)).toBe(timeout);
				expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([]);

				yield* write(root, { [pendingPath]: timeout.slice(1) });
				expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([pendingPath]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	it.effect("finds a new importer on disk with the same compiler", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ [pendingPath]: timeout });
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence } = yield* analyze({ packages });

				yield* write(root, { "src/unrelated.ts": "export {};\n" });
				expect(yield* changedPaths(workspace, evidence)).toEqual([]);

				yield* write(root, { "src/use.ts": `export * from "../${pendingPath}";\n` });
				expect(yield* changedPaths(workspace, evidence)).toEqual(["src/use.ts"]);
				expect(compiler.starts).toBe(1);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	const compilerOptions = {
		module: "preserve",
		strict: true,
		resolveJsonModule: true,
		allowImportingTsExtensions: true,
		noEmit: true,
	};
	const layouts: ReadonlyArray<readonly [name: string, files: Files]> = [
		[
			"a solution that selects no files",
			{
				"tsconfig.json": JSON.stringify({
					files: [],
					references: [{ path: "packages/widgets" }],
				}),
				"packages/widgets/tsconfig.json": JSON.stringify({
					compilerOptions: { composite: true },
					include: ["src"],
				}),
			},
		],
		[
			"configs that include only some release files",
			{
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						...compilerOptions,
						paths: { "@widgets/*": ["./packages/widgets/*"] },
					},
					include: ["src", ".deltafold/**/*"],
				}),
				"packages/widgets/tsconfig.json": JSON.stringify({
					compilerOptions: { ...compilerOptions, paths: { "@/*": ["./*"] } },
					include: ["src"],
				}),
			},
		],
	];
	const defaultDraft = draft(`../../${pendingPath}`).replace(
		"export const next =",
		"export default",
	);

	for (const [name, configs] of layouts) {
		for (const [form, text] of [
			["named", draft(`../../${pendingPath}`)],
			["default", defaultDraft],
		] as const) {
			it.effect(`reads a ${form} draft and package changes with ${name}`, () =>
				Effect.gen(function* () {
					const root = yield* fixture({
						...configs,
						"packages/widgets/src/index.ts": "export {};\n",
						[pendingPath]: timeout,
						[draftPath]: text,
					});
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const analysis = yield* analyze({ packages });

						expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
						expect(consumption(analysis, draftPath)).toEqual([
							{ path: pendingPath, action: "consume" },
						]);

						yield* write(root, {
							"packages/widgets/src/index.ts": "export const a = 1;\n",
						});
						expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([]);

						yield* write(root, {
							"packages/widgets/src/index.ts":
								'export * from "../.deltafold/changes/timeout.ts";\n',
						});
						expect(yield* changedPaths(workspace, analysis.evidence)).toEqual([
							"packages/widgets/src/index.ts",
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
			);
		}
	}

	const aliases: ReadonlyArray<
		readonly [name: string, files: Files, expected: ReadonlyArray<object>]
	> = [
		[
			"resolves an alias in a draft that a config includes",
			{ [draftPath]: draft("@widgets/.deltafold/changes/timeout.ts") },
			[{ path: pendingPath, action: "consume" }],
		],
		[
			"keeps a file when a draft outside every config uses an alias",
			{
				[draftPath]: draft(`../../${pendingPath}`),
				"packages/widgets/.deltafold/drafts/late.ts": draft(
					"@/.deltafold/changes/timeout.ts",
				)
					.replace("../../packages/widgets/.deltafold/package.ts", "../package.ts")
					.replace("../release.ts", "../../../../.deltafold/release.ts"),
			},
			[{ path: pendingPath, action: "retain", reason: "uncertain" }],
		],
		[
			"keeps a file when a helper outside every config uses an alias",
			{
				[draftPath]: draft(`../../${pendingPath}`),
				"packages/widgets/helper.ts": 'export * from "timeout-change";\n',
				"packages/widgets/.deltafold/changes/other.ts":
					'export * from "../../helper.ts";\nexport {};\n',
			},
			[
				{ path: "packages/widgets/.deltafold/changes/other.ts", action: "retain" },
				{
					path: pendingPath,
					action: "retain",
					reason: "draft-in-use",
					subjects: ["packages/widgets/helper.ts"],
				},
			],
		],
	];

	for (const [name, files, expected] of aliases) {
		it.effect(name, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					...layouts[1]?.[1],
					"packages/widgets/src/index.ts": "export {};\n",
					[pendingPath]: timeout,
					...files,
				});
				const analysis = yield* analyze({ packages }).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(consumption(analysis, draftPath)).toMatchObject(expected);
			}),
		);
	}

	const edits: ReadonlyArray<readonly [name: string, path: string, text: string]> = [
		["a changed file", pendingPath, `${timeout}// Edited\n`],
		["a new draft", "packages/react/.deltafold/drafts/late.ts", "export {};\n"],
	];

	for (const [name, path, text] of edits) {
		it.effect(`fails for ${name} that appears before the snapshot opens`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({ [pendingPath]: timeout });
				const fs = yield* FileSystem.FileSystem;
				const failure = yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;

					return yield* analyze({ packages }).pipe(
						Effect.provideService(TypeScript.Workspace, {
							...workspace,
							open: (files) =>
								write(root, { [path]: text }).pipe(
									Effect.provideService(FileSystem.FileSystem, fs),
									Effect.andThen(workspace.open(files)),
								),
						}),
						Effect.flip,
					);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(failure).toMatchObject({
					_tag: "@deltafold/release/SourceChanged",
					paths: [path],
				});
			}),
		);
	}

	const links: ReadonlyArray<
		readonly [
			name: string,
			files: Files,
			link: readonly [target: string, path: string],
			reasons: ReadonlyArray<string>,
		]
	> = [
		[
			"reports a helper that loads a draft through a link to a hidden package",
			{ ...helper("tools"), ...unsafe(".config/tools") },
			[".config/tools", "node_modules/tools"],
			["ConsumedImport"],
		],
		[
			"reports a helper that loads a draft through a link with another name",
			{ ...helper("renamed"), ...unsafe("packages/tools") },
			["packages/tools", "node_modules/renamed"],
			["ConsumedImport"],
		],
		[
			"reports a helper that loads a draft through a linked directory",
			{ ...helper("./linked/next.ts") },
			[".deltafold/drafts", "docs/linked"],
			["ConsumedImport"],
		],
		[
			"reports a helper whose linked module loads a draft relative to its real path",
			{ ...helper("./linked/index.cjs"), ...unsafe("packages/tools") },
			["packages/tools", "docs/linked"],
			["ConsumedImport"],
		],
		[
			"reports a link to a package without its build",
			{
				...helper("tools"),
				".config/tools/package.json": '{ "name": "tools", "main": "./dist/index.cjs" }',
			},
			[".config/tools", "node_modules/tools"],
			["UnresolvedBinding"],
		],
		[
			"reports a package that loads a draft when the compiler keeps link paths",
			linkedTypes('require("../../.deltafold/drafts/next.ts");\n'),
			["packages/linked", "node_modules/linked"],
			["ConsumedImport"],
		],
		...(
			[
				["reports", "../../.deltafold/drafts/next.ts", ["ConsumedImport"]],
				["accepts", "../../docs/other.cjs", []],
			] as const
		).map(
			([verb, target, reasons]) =>
				[
					`${verb} a renamed package that loads a file relative to its link`,
					{
						...linkedTypes(""),
						...helper("renamed/guide"),
						"vendor/deep/tools/package.json":
							'{ "name": "tools", "exports": { "./guide": "./index.cjs" } }',
						"vendor/deep/tools/index.cjs": `require("${target}");\n`,
						"vendor/.deltafold/drafts/next.ts": "export {};\n",
						"vendor/docs/other.cjs": "exports.other = 1;\n",
						"docs/other.cjs": "exports.other = 1;\n",
					},
					["vendor/deep/tools", "node_modules/renamed"],
					reasons,
				] as const,
		),
		[
			"accepts a durable package when the compiler keeps link paths",
			linkedTypes("exports.guide = 1;\n"),
			["packages/linked", "node_modules/linked"],
			[],
		],
		...(["guide.d.ts", "guide.ts"] as const).map(
			(types) =>
				[
					`reports an alias of a package whose code differs from ${types}`,
					{
						"docs/helper.cts":
							'import "renamed/guide";\nexport const guide = "some text";\n',
						"packages/tools/package.json": JSON.stringify({
							name: "linked",
							exports: {
								"./guide": { types: `./${types}`, default: "./index.cjs" },
							},
						}),
						[`packages/tools/${types}`]: "export {};\n",
						"packages/tools/guide.js": "export {};\n",
						"packages/tools/index.cjs": 'require("../../.deltafold/drafts/next.ts");\n',
					},
					["packages/tools", "node_modules/renamed"],
					["ConsumedImport"],
				] as const,
		),
		...(
			[
				["reports", 'require("../.deltafold/drafts/next.ts");\n', ["ConsumedImport"]],
				["accepts", "exports.child = 1;\n", []],
			] as const
		).map(
			([verb, child, reasons]) =>
				[
					`${verb} a linked module that loads a file beside the link`,
					{
						...linkedTypes("exports.guide = 1;\n"),
						...helper("./linked/index.cjs"),
						"packages/tools/index.cjs": 'require("../child.cjs");\n',
						"packages/child.cjs": "exports.child = 1;\n",
						"docs/child.cjs": child,
					},
					["packages/tools", "docs/linked"],
					reasons,
				] as const,
		),
		...(
			[
				["reports", {}, ["UnresolvedBinding"]],
				["accepts", { "packages/tools/index.cjs": "exports.guide = 1;\n" }, []],
			] as const
		).map(
			([verb, built, reasons]) =>
				[
					`${verb} a linked package that a loop names`,
					{
						"docs/helper.cts":
							'for (const path of ["renamed/guide"]) require(path);\nexport const guide = "some text";\n',
						"packages/tools/package.json":
							'{ "name": "tools", "exports": { "./guide": "./index.cjs" } }',
						...built,
					},
					["packages/tools", "node_modules/renamed"],
					reasons,
				] as const,
		),
		[
			"reports a circular link",
			{
				...helper("../packages/tools/index.cjs"),
				"packages/tools/index.cjs": 'require("./self/index.cjs");\n',
			},
			["packages/tools", "packages/tools/self"],
			["UnresolvedBinding", "UnreadWorkspace"],
		],
		[
			"accepts a link to a durable package",
			{
				...helper("tools"),
				".config/tools/package.json": '{ "name": "tools", "main": "./index.cjs" }',
				".config/tools/index.cjs": "exports.tools = 1;\n",
			},
			[".config/tools", "node_modules/tools"],
			[],
		],
		[
			"accepts a link to an installed package that shares a workspace package's name",
			{
				...helper("tools"),
				...unsafe("packages/tools"),
				"node_modules/.store/tools/package.json": '{ "name": "tools", "version": "1.0.0" }',
			},
			["node_modules/.store/tools", "node_modules/tools"],
			[],
		],
	];

	for (const [name, files, target, reasons] of links) {
		it.effect(name, () =>
			Effect.gen(function* () {
				const root = yield* fixture({ ...helped, ...files });
				yield* link(root, target);
				const { issues } = yield* analyze({ packages }).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(new Set(issues.map(({ reason }) => reason))).toEqual(
					new Set(reasons.length === 0 ? [] : [...reasons, "UnsupportedDraft"]),
				);
			}),
		);
	}

	it.effect("keeps a file that a module imports through a linked directory", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
				"src/use.ts": 'export * from "./linked/timeout.ts";\n',
			});
			yield* link(root, ["packages/widgets/.deltafold/changes", "src/linked"]);
			const analysis = yield* analyze({ packages }).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(consumption(analysis, draftPath)).toMatchObject([
				{ path: pendingPath, action: "retain", reason: "imported" },
			]);
		}),
	);

	it.effect("finds a hidden package behind a link that starts to require the file", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
				"src/use.ts": 'import "linked/guide";\n',
				".private/helper/package.json":
					'{ "name": "linked", "exports": { "./guide": "./index.cjs" } }',
				".private/helper/index.cjs": "exports.guide = 1;\n",
			});
			yield* link(root, [".private/helper", "node_modules/linked"]);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

				yield* write(root, {
					".private/helper/index.cjs": `require("../../${pendingPath}");\n`,
				});
				expect(yield* changedPaths(workspace, before.evidence)).toEqual([
					".private/helper/index.cjs",
				]);
				expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
					{ reason: "imported", subjects: [".private/helper/index.cjs"] },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	for (const [entry, included] of [
		["entry.mjs", []],
		["entry.mts", ["tools/link/entry.mts"]],
	] as const) {
		it.effect(
			`finds a file that the own loader of a linked ${entry} reaches from its real path`,
			() =>
				Effect.gen(function* () {
					const root = yield* fixture({
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
						"tsconfig.json": JSON.stringify({
							compilerOptions: {
								module: "preserve",
								allowImportingTsExtensions: true,
								noEmit: true,
								preserveSymlinks: included.length > 0,
							},
							include: [".deltafold/**/*", ...included],
						}),
						"tools/main.mjs": `import "./link/${entry}";\n`,
						[`tools/real/.bin/${entry}`]:
							'import { createRequire } from "node:module";\nconst load = createRequire(new URL("../.private/package.json", import.meta.url));\nload("./run.cjs");\n',
						"tools/real/.private/run.cjs": "exports.run = 1;\n",
					});
					yield* link(root, ["tools/real/.bin", "tools/link"]);
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, {
							"tools/real/.private/run.cjs": `require("../../../${pendingPath}");\n`,
						});
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([
							"tools/real/.private/run.cjs",
						]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{ reason: "imported", subjects: ["tools/real/.private/run.cjs"] },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
		);
	}

	for (const [name, settings, more, changed] of [
		[
			"a key",
			'{ "./other.cjs": true }',
			{},
			{ "tools/settings.json": '{ "./link/timeout.ts": true }' },
		],
		[
			"a key without an extension",
			'{ "./other.cjs": true }',
			{},
			{ "tools/settings.json": '{ "./link/timeout": true }' },
		],
		[
			"a key of a manifest",
			'{ "next": "./package.json" }',
			{ "tools/package.json": '{ "run": { "./other.cjs": true } }' },
			{ "tools/package.json": '{ "run": { "./link/timeout": true } }' },
		],
		[
			"a longer string",
			'{ "run": "node ./other.cjs" }',
			{},
			{ "tools/settings.json": '{ "run": "node ./link/timeout" }' },
		],
		[
			"JSON that a manifest maps",
			'{ "next": "#more" }',
			{
				"tools/package.json": '{ "imports": { "#more": "./more.json" } }',
				"tools/more.json": '{ "run": "./other.cjs" }',
			},
			{ "tools/more.json": '{ "run": "./link/timeout.ts" }' },
		],
		[
			"JSON that a manifest maps in a key",
			'{ "#more": true }',
			{
				"tools/package.json": '{ "imports": { "#more": "./more.json" } }',
				"tools/more.json": '{ "./other.cjs": true }',
			},
			{ "tools/more.json": '{ "./link/timeout": true }' },
		],
		[
			"a value with backslashes",
			'{ "./other.cjs": ".\\\\other.cjs" }',
			{},
			{ "tools/settings.json": '{ "./other.cjs": ".\\\\link\\\\timeout.ts" }' },
		],
		[
			"a key with backslashes",
			'{ "./other.cjs": true }',
			{},
			{ "tools/settings.json": '{ ".\\\\link\\\\timeout": true }' },
		],
		[
			"a key of a manifest with escapes",
			'{ "next": "./package.json" }',
			{ "tools/package.json": '{ "run": { "./other.cjs": true } }' },
			{ "tools/package.json": '{ "run": { ".\\/link\\/timeout.ts": true } }' },
		],
		[
			"a key of a manifest with an escaped letter",
			'{ "next": "./package.json" }',
			{ "tools/package.json": '{ "run": { "./other.cjs": true } }' },
			{ "tools/package.json": '{ "run": { "\\u002e/link/timeout.ts": true } }' },
		],
		[
			"a quoted path in a command",
			'{ "run": "node ./other.cjs" }',
			{},
			{ "tools/settings.json": '{ "run": "node \\".\\\\link\\\\timeout.ts\\"" }' },
		],
	] as const) {
		it.effect(`keeps a file that a module loads through a link in ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					"tools/settings.json": settings,
					"tools/other.cjs": "exports.run = 1;\n",
					"tools/use.cjs":
						'for (const path of Object.keys(require("./settings.json"))) require(path);\n',
					...more,
				});
				yield* link(root, ["packages/widgets/.deltafold/changes", "tools/link"]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

					yield* write(root, changed);
					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						{ action: "retain" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	it.effect(
		"verifies a change with packages in a store, and finds an edit of their entries",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				const store = "node_modules/.pnpm";
				const core = `${store}/deltafold@1.0.0/node_modules/deltafold`;
				const release = `${store}/@deltafold+release@1.0.0/node_modules/@deltafold/release`;

				for (const [from, to] of [
					["node_modules/deltafold", core],
					["node_modules/@deltafold/release", release],
				] as const) {
					yield* fs.makeDirectory(`${root}/${to}/..`, { recursive: true });
					yield* fs.rename(`${root}/${from}`, `${root}/${to}`);
					yield* link(root, [to, from]);
				}

				yield* link(root, [core, `${release}/../../deltafold`]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					yield* write(root, {
						[`${core}/browser.js`]: "export {};\n",
						[`${core}/package.json`]: JSON.stringify({
							name: "deltafold",
							type: "module",
							exports: { ".": { browser: "./browser.js", default: "./index.js" } },
						}),
					});
					expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						{ action: "retain", reason: "unverified" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
	);

	it.effect("looks for a package behind a private name from the manifest of that name", () =>
		Effect.gen(function* () {
			const run = ".hidden/jobs/run.cjs";
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
				"tools/package.json": '{ "imports": { "#job": "jobs" } }',
				"tools/node_modules/keep.txt": "",
				"tools/scripts/run.cjs": 'require("#job");\n',
				"tools/scripts/node_modules/jobs/package.json":
					'{ "name": "jobs", "main": "./other.cjs" }',
				"tools/scripts/node_modules/jobs/other.cjs": "exports.other = 1;\n",
				".hidden/jobs/package.json": '{ "name": "jobs", "main": "./run.cjs" }',
				[run]: "exports.run = 1;\n",
			});
			yield* link(root, [".hidden/jobs", "tools/node_modules/jobs"]);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

				yield* write(root, { [run]: 'require("../../.deltafold/drafts/next.ts");\n' });
				expect(yield* changedPaths(workspace, before.evidence)).toEqual([run]);
				expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
					{ action: "retain", reason: "draft-in-use" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	it.effect("proves a package behind a private name from the manifest of that name", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						module: "preserve",
						allowImportingTsExtensions: true,
						allowJs: true,
						noEmit: true,
						paths: { "#name": ["./packages/names/index.js"] },
					},
					include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
				}),
				"package.json": '{ "name": "acme", "imports": { "#name": "names" } }',
				"packages/names/package.json": names("./index.js"),
				"packages/names/index.js": 'export const name = "@acme/widgets";\n',
				"packages/names/react.js": 'export const name = "@acme/react";\n',
				"tools/node_modules/keep.txt": "",
				"tools/use.ts": 'export { name } from "#name";\n',
				"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
			});
			yield* link(root, ["packages/names", "tools/node_modules/names"]);
			yield* link(root, ["packages/names", "node_modules/names"]);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

				// The root gets its own copy, and the link nearer to the module stays.
				const fs = yield* FileSystem.FileSystem;
				yield* fs.remove(`${root}/node_modules/names`);
				yield* write(root, {
					"node_modules/names/package.json": names("./react.js"),
					"node_modules/names/index.js": 'export const name = "@acme/widgets";\n',
					"node_modules/names/react.js": 'export const name = "@acme/react";\n',
				});
				expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
				expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
					{ action: "retain", reason: "unverified" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	for (const [name, entry, react, expected] of [
		["one name", "names", undefined, "consume"],
		["one name for each condition", { types: "names", default: "names" }, undefined, "consume"],
		[
			"two names like adjacent files",
			{ types: "names/entry.d.ts", default: "names/entry.js" },
			"./react.js",
			"unverified",
		],
		[
			"two names like adjacent files for one file",
			{ types: "names/entry.d.ts", default: "names/entry.js" },
			"./index.js",
			"unverified",
		],
	] as const) {
		it.effect(`gives ${expected} for a private name with ${name} of a package`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							allowJs: true,
							noEmit: true,
						},
						include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
					}),
					"package.json": JSON.stringify({ name: "acme", imports: { "#name": entry } }),
					"packages/names/package.json": JSON.stringify({
						name: "names",
						type: "module",
						exports: {
							".": "./index.js",
							"./entry.d.ts": "./index.js",
							"./entry.js": react,
						},
					}),
					"packages/names/index.js": 'export const name = "@acme/widgets";\n',
					"packages/names/react.js": 'export const name = "@acme/react";\n',
					"node_modules/keep.txt": "",
					"tools/use.ts": 'export { name } from "#name";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				yield* link(root, ["packages/names", "node_modules/names"]);
				yield* Effect.gen(function* () {
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						expected === "consume"
							? { action: "consume" }
							: { action: "retain", reason: expected },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const preserveSymlinks of [true, false]) {
		it.effect(`compares the file behind a link with preserveSymlinks ${preserveSymlinks}`, () =>
			Effect.gen(function* () {
				const id = "packages/names/index.ts";
				const other = "packages/names/other.ts";
				const root = yield* fixture({
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
							preserveSymlinks,
						},
						include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
					}),
					"package.json": '{ "name": "acme", "imports": { "#name": "names" } }',
					"packages/names/package.json": names("./index.ts"),
					[id]: 'export { name } from "./other.ts";\n',
					[other]: 'export const name = "@acme/widgets";\n',
					"node_modules/keep.txt": "",
					"tools/use.ts": 'export { name } from "#name";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				yield* link(root, ["packages/names", "node_modules/names"]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence } = yield* analyze({ packages });
					expect(yield* changedPaths(workspace, evidence)).toEqual([]);

					yield* write(root, { [other]: 'export const name = "@acme/react";\n' });
					expect(yield* changedPaths(workspace, evidence)).toEqual([other]);

					yield* write(root, {
						[id]: 'export const name = "@acme/react";\n',
						[other]: 'export const name = "@acme/widgets";\n',
					});
					expect(yield* changedPaths(workspace, evidence)).toEqual([id]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	const named = (specifier: string) => ({
		"tools/use.ts": `export { name } from "${specifier}";\n`,
		"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
		[pendingPath]: timeout,
		[draftPath]: draft(`../../${pendingPath}`),
	});

	for (const preserveSymlinks of [true, false]) {
		it.effect(
			`finds a new source behind a link with preserveSymlinks ${preserveSymlinks}`,
			() =>
				Effect.gen(function* () {
					const root = yield* fixture({
						"tsconfig.json": linkedConfig({
							preserveSymlinks,
							allowJs: true,
							maxNodeModuleJsDepth: 3,
						}),
						"packages/names/package.json": names("./index.ts"),
						"packages/names/index.ts": 'export { name } from "./other.js";\n',
						"packages/names/other.js": 'export const name = "@acme/widgets";\n',
						"node_modules/keep.txt": "",
						...named("names"),
					});
					yield* link(root, ["packages/names", "node_modules/names"]);
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, { "packages/names/unrelated.ts": "export {};\n" });
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						yield* write(root, {
							"packages/names/other.ts": 'export const name = "@acme/react";\n',
						});
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([
							"packages/names/other.ts",
						]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{ action: "retain", reason: "unverified" },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
		);
	}

	for (const preserveSymlinks of [true, false]) {
		for (const [others, isAbsolute] of [
			[[], false],
			[[], true],
			[["tools/wrapper.ts"], false],
			[["tools/wrapper.ts"], true],
		] as const) {
			const expected = others.length === 0 ? "consume" : "retain";

			it.effect(
				`gives ${expected} for ${isAbsolute ? "absolute" : "relative"} paths with a link and ${others.length} other targets with preserveSymlinks ${preserveSymlinks}`,
				() =>
					Effect.gen(function* () {
						const root = yield* fixture({
							"packages/names/package.json": names("./index.ts"),
							"packages/names/index.ts": 'export const name = "@acme/widgets";\n',
							"tools/node_modules/keep.txt": "",
							"tools/use.ts": 'export { name } from "names";\n',
							"tools/wrapper.ts": 'export const name = "@acme/react";\n',
							"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
							[pendingPath]: timeout,
							[draftPath]: draft(`../../${pendingPath}`),
						});
						yield* link(root, ["packages/names", "tools/node_modules/names"]);
						yield* write(root, {
							"tsconfig.json": linkedConfig({
								preserveSymlinks,
								paths: {
									names: ["tools/node_modules/names/index.ts", ...others].map(
										(path) =>
											`${isAbsolute ? root.replaceAll("\\", "/") : "."}/${path}`,
									),
								},
							}),
						});
						const analysis = yield* analyze({ packages }).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
							Effect.provide(TypeScriptNode.layer({ root })),
						);

						expect(consumption(analysis, draftPath)).toMatchObject([
							expected === "consume"
								? { action: "consume" }
								: { action: "retain", reason: "unverified" },
						]);
					}),
			);
		}
	}

	for (const specifier of ["entry", "names", undefined]) {
		it.effect(
			`starts a loader at the link of a module from ${specifier ?? "the files of a project"}`,
			() =>
				Effect.gen(function* () {
					const run = ".hidden/jobs/run.cjs";
					const root = yield* fixture({
						"tsconfig.json": JSON.stringify({
							...JSON.parse(
								linkedConfig({
									preserveSymlinks: true,
									paths: { entry: ["./tools/node_modules/names/index.cts"] },
								}),
							),
							files: [
								specifier === undefined
									? "tools/node_modules/names/index.cts"
									: "tools/start.ts",
							],
						}),
						"tools/start.ts": `import "${specifier ?? "node:fs"}";\n`,
						"tools/node_modules/keep.txt": "",
						"packages/names/package.json":
							'{ "name": "names", "exports": "./index.cts" }',
						"packages/names/index.cts": 'const load = require;\nload("jobs");\n',
						"node_modules/jobs/package.json": '{ "name": "jobs", "main": "./run.cjs" }',
						"node_modules/jobs/run.cjs": "exports.run = 1;\n",
						".hidden/jobs/package.json": '{ "name": "jobs", "main": "./run.cjs" }',
						".hidden/jobs/other.cjs": "exports.other = 1;\n",
						[run]: "exports.run = 1;\n",
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
					});
					yield* link(root, ["packages/names", "tools/node_modules/names"]);
					yield* link(root, [".hidden/jobs", "tools/node_modules/jobs"]);
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, { ".hidden/jobs/other.cjs": "exports.other = 2;\n" });
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

						yield* write(root, { [run]: `require("../../${pendingPath}");\n` });
						expect(yield* changedPaths(workspace, before.evidence)).toEqual([run]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{ reason: "imported", subjects: [run] },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
		);
	}

	for (const specifier of ["values", "#values"]) {
		for (const isBesideBoth of [true, false]) {
			it.effect(
				`${isBesideBoth ? "verifies" : "does not verify"} ${specifier} from a link when its package is ${isBesideBoth ? "beside both paths" : "only beside the link"}`,
				() =>
					Effect.gen(function* () {
						const root = yield* fixture({
							"tsconfig.json": linkedConfig({ preserveSymlinks: true }),
							"packages/names/package.json": JSON.stringify({
								name: "names",
								exports: "./index.ts",
								imports: { "#values": "values" },
							}),
							"packages/names/index.ts": `export { name } from "${specifier}";\n`,
							"packages/values/package.json":
								'{ "name": "values", "exports": "./index.ts" }',
							"packages/values/index.ts": 'export const name = "@acme/widgets";\n',
							"tools/node_modules/keep.txt": "",
							"packages/node_modules/keep.txt": "",
							...named("names"),
						});
						yield* link(root, ["packages/names", "tools/node_modules/names"]);
						yield* link(root, ["packages/values", "tools/node_modules/values"]);

						if (isBesideBoth)
							yield* link(root, ["packages/values", "packages/node_modules/values"]);

						expect(
							consumption(
								yield* analyze({ packages }).pipe(
									// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
									Effect.provide(TypeScriptNode.layer({ root })),
								),
								draftPath,
							),
						).toMatchObject([
							isBesideBoth
								? { action: "consume" }
								: { action: "retain", reason: "unverified" },
						]);
					}),
			);
		}
	}

	for (const preserveSymlinks of [true, false]) {
		it.effect(
			`reports a missing import in a linked helper with preserveSymlinks ${preserveSymlinks}`,
			() =>
				Effect.gen(function* () {
					const root = yield* fixture({
						"tsconfig.json": linkedConfig({ preserveSymlinks }),
						"packages/names/package.json": names("./index.ts"),
						"packages/names/index.ts":
							'import "missing-runtime";\nexport const guide = "text";\n',
						"node_modules/keep.txt": "",
						...helped,
						[pendingPath]: helped[pendingPath].replace(
							"../../../../docs/helper.cts",
							"names",
						),
					});
					yield* link(root, ["packages/names", "node_modules/names"]);
					const { issues } = yield* analyze({ packages }).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);

					expect(
						issues.filter(({ location }) => location.path === pendingPath),
					).toMatchObject([{ reason: "UnresolvedBinding" }]);
				}),
		);
	}

	for (const [preserveSymlinks, target, expected] of [
		[true, "@acme/widgets", "consume"],
		[true, "@acme/react", "unverified"],
		[false, "@acme/react", "consume"],
	] as const) {
		it.effect(
			`gives ${expected} for ${target} from the real path of a link with preserveSymlinks ${preserveSymlinks}`,
			() =>
				Effect.gen(function* () {
					const values = '{ "name": "values", "exports": "./index.ts" }';
					const root = yield* fixture({
						"tsconfig.json": JSON.stringify({
							compilerOptions: {
								module: "preserve",
								allowImportingTsExtensions: true,
								noEmit: true,
								preserveSymlinks,
							},
							include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
						}),
						"package.json": '{ "name": "acme", "imports": { "#name": "names" } }',
						"packages/names/package.json": names("./index.ts"),
						"packages/names/index.ts": 'export { name } from "values";\n',
						"packages/first/package.json": values,
						"packages/first/index.ts": 'export const name = "@acme/widgets";\n',
						"packages/second/package.json": values,
						"packages/second/index.ts": `export const name = "${target}";\n`,
						"node_modules/keep.txt": "",
						"packages/node_modules/keep.txt": "",
						"tools/use.ts": 'export { name } from "#name";\n',
						"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
					});
					yield* link(root, ["packages/names", "node_modules/names"]);
					yield* link(root, ["packages/first", "node_modules/values"]);
					yield* link(root, [
						target === "@acme/widgets" ? "packages/first" : "packages/second",
						"packages/node_modules/values",
					]);
					const [first] = consumption(
						yield* analyze({ packages }).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
							Effect.provide(TypeScriptNode.layer({ root })),
						),
						draftPath,
					);
					expect(first).toMatchObject(
						expected === "consume"
							? { action: "consume" }
							: { action: "retain", reason: expected },
					);
				}),
		);
	}

	for (const [name, manifest, file, expected] of [
		["a file beside it", { main: "./index.ts" }, "node_modules/names.js", "unverified"],
		[
			"a file beside it and exports",
			{ exports: "./index.ts" },
			"node_modules/names.js",
			"consume",
		],
		[
			"a file nearer to the module",
			{ exports: "./index.ts" },
			"tools/node_modules/names.js",
			"unverified",
		],
		[
			"another file nearer to the module",
			{ exports: "./index.ts" },
			"tools/node_modules/other.js",
			"consume",
		],
	] as const) {
		it.effect(`gives ${expected} for the name from a package with ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							module: "preserve",
							allowImportingTsExtensions: true,
							noEmit: true,
						},
						include: [".deltafold/**/*", "packages/*/.deltafold/**/*"],
					}),
					"packages/names/package.json": JSON.stringify({ name: "names", ...manifest }),
					"packages/names/index.ts": 'export const name = "@acme/widgets";\n',
					"node_modules/keep.txt": "",
					"tools/use.ts": 'export { name } from "names";\n',
					"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";
import { name } from "../../../tools/use.ts";
export const widgets = Package.make(name, {});
`,
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				yield* link(root, ["packages/names", "node_modules/names"]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

					yield* write(root, {
						[file]: 'exports.name = "@acme/react";\n',
					});
					expect(yield* changedPaths(workspace, before.evidence)).toHaveLength(
						expected === "consume" ? 0 : 1,
					);
					const [first] = consumption(yield* analyze({ packages }), draftPath);
					expect(first).toMatchObject(
						expected === "consume"
							? { action: "consume" }
							: { action: "retain", reason: expected },
					);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [name, files, target, from] of [
		[
			"a file of an installed package",
			{ "node_modules/jobs/package.json": '{ "name": "jobs", "exports": "./lib/run.cjs" }' },
			"node_modules/jobs/lib",
			"jobs",
		],
		[
			"a file that an installed package gives without an extension",
			{ "node_modules/jobs/package.json": '{ "name": "jobs", "main": "lib/run" }' },
			"node_modules/jobs/lib",
			"jobs",
		],
		[
			"a file below an installed package",
			{ "node_modules/jobs/package.json": '{ "name": "jobs" }' },
			"node_modules/jobs/lib",
			"jobs/lib/run.cjs",
		],
		[
			"a package whose main file is missing",
			{
				"node_modules/keep.txt": "",
				".hidden/jobs/package.json": '{ "name": "jobs", "main": "./lib/missing.js" }',
				".hidden/jobs/index.js": 'require("./run.cjs");\n',
			},
			"node_modules/jobs",
			"jobs",
		],
		[
			"a package without a manifest",
			{ "node_modules/keep.txt": "" },
			"node_modules/jobs",
			"jobs/run.cjs",
		],
	] as const) {
		it.effect(`follows a link from ${name}`, () =>
			Effect.gen(function* () {
				const run = ".hidden/jobs/run.cjs";
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					"tools/use.cjs": `require("${from}");\n`,
					[run]: "exports.run = 1;\n",
					...files,
				});
				yield* link(root, [".hidden/jobs", target]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

					yield* write(root, { [run]: 'require("../../.deltafold/drafts/next.ts");\n' });
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([run]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						{ action: "retain", reason: "draft-in-use" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [name, exports, expected] of [
		["one file", "./a.ts", "consume"],
		["its types and another file", { types: "./a.ts", default: "./b.ts" }, "retain"],
	] as const) {
		it.effect(`gives ${expected} for the id of a linked package that exports ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[pendingPath]: `import { Change } from "deltafold";
import { id } from "../../../../tools/id.ts";
export const timeout = Change.make(id)\`Text.\`;
`,
					[draftPath]: draft(`../../${pendingPath}`),
					"tools/id.ts": 'export { id } from "ids";\n',
					"packages/ids/package.json": JSON.stringify({
						name: "@acme/ids",
						type: "module",
						exports: { ".": exports },
					}),
					"packages/ids/a.ts": 'export const id = "a";\n',
					"packages/ids/b.ts": 'export const id = "b";\n',
				});
				yield* link(root, ["packages/ids", "node_modules/ids"]);
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(before.changes).toMatchObject([{ id: "a" }]);
					expect(consumption(before, draftPath)).toMatchObject([{ action: expected }]);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [specifier, target, types] of [
		["#settings", "settings.json", "settings.d.ts"],
		["#settings.js", "settings.json", "settings.d.ts"],
		["#settings", "settings.json", "settings.ts"],
		["./settings.json", "settings.json", "settings.d.json.ts"],
	] as const) {
		for (const load of ["import(cfg.run)", "createRequire(import.meta.url)(cfg.run)"]) {
			it.effect(`keeps a file that ${load} gets from ${specifier} beside ${types}`, () =>
				Effect.gen(function* () {
					const root = yield* fixture({
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
						"tools/tsconfig.json": JSON.stringify({
							compilerOptions: {
								module: "nodenext",
								allowArbitraryExtensions: true,
								resolveJsonModule: false,
								noEmit: true,
							},
							include: ["use.ts"],
						}),
						"tools/package.json": JSON.stringify({
							type: "module",
							imports: {
								[specifier]: { types: `./${types}`, default: `./${target}` },
							},
						}),
						[`tools/${target}`]: '{ "run": "./other.cjs" }',
						[`tools/${types}`]:
							"declare const settings: { run: string };\nexport default settings;\n",
						"tools/other.cjs": "exports.run = 1;\n",
						"tools/use.ts": `import { createRequire } from "node:module";
import cfg from "${specifier}" with { type: "json" };
export const loaded = ${load};
export const load = createRequire;
`,
					});
					yield* link(root, ["packages/widgets/.deltafold/changes", "tools/link"]);
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, {
							[`tools/${target}`]: '{ "run": "./link/timeout.ts" }',
						});
						expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{ action: "retain" },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
			);
		}
	}

	it.effect("agrees with Node about each name that a manifest maps", () =>
		Effect.gen(function* () {
			const existing = ["a.cjs", "lib/a.cjs", "lib/x.cjs", "lib/b.cjs"];
			const maps: ReadonlyArray<{ readonly [key: string]: unknown }> = [
				{ a: "./a.cjs", "*": "./lib/*.cjs" },
				{ "*": "./*.cjs", "a*": "./lib/a*.cjs" },
				{ "*": "./*.cjs", "x*": "./lib/x*.cjs", "l*": "./*.cjs" },
				{ "*": "./lib/*.cjs", "*b": "./*b.cjs" },
				{ "*": "./*", "*.cjs": "./lib/*.cjs", "lib/*": "./lib/*.cjs" },
				{ "*": "./lib/*.cjs", a: null, "x*": null },
				{ "*": { require: "./*.cjs", default: "./lib/*.cjs" } },
				{ "*": { import: "./*.cjs", default: "./lib/*.cjs" } },
				{ "*": { node: { require: "./b.cjs" }, default: "./a.cjs" } },
				{ a: ["./b.cjs", "./a.cjs"], "*": ["./lib/*.cjs"] },
				{ "*": "./lib/*.cjs", "**": "./*.cjs", "*a*": "./b.cjs" },
				{ "*": "./*.cjs", "lib/": "./b.cjs", "lib/*": "./lib/*.cjs" },
			];
			const root = yield* fixture(
				Object.fromEntries(
					maps.flatMap((map, index) => [
						[
							`p${index}/package.json`,
							JSON.stringify({
								name: `p${index}`,
								exports: Object.fromEntries(
									Object.entries(map).map(([key, value]) => [`./${key}`, value]),
								),
								imports: Object.fromEntries(
									Object.entries(map).map(([key, value]) => [`#${key}`, value]),
								),
							}),
						],
						...existing.map((path) => [`p${index}/${path}`, "exports.a = 1;\n"]),
					]),
				),
			);
			const outcomes = yield* Effect.gen(function* () {
				const runtime = yield* makeRuntimeFiles(yield* TypeScript.Workspace, [], false);

				return yield* Effect.forEach(
					maps.flatMap((_, index) =>
						["a", "b", "x", "xa", "ab", "a.cjs", "lib/a", "lib/x"].flatMap((name) => [
							{ from: `p${index}/use.cjs`, specifier: `#${name}` },
							{ from: `p${index}/use.cjs`, specifier: `p${index}/${name}` },
						]),
					),
					({ from, specifier }) =>
						Effect.gen(function* () {
							const node = yield* Effect.sync(() => {
								try {
									return Option.some(
										createRequire(`${root}/${from}`).resolve(specifier),
									);
								} catch {
									return Option.none<string>();
								}
							});
							const { files, isIncomplete, status } = yield* runtime.resolve(
								from,
								specifier,
								undefined,
							);

							return {
								specifier: `${from} ${specifier}`,
								loads: Option.isSome(node),
								isSafe: Option.match(node, {
									onNone: () =>
										isIncomplete || ["absent", "unknown"].includes(status),
									onSome: (path) =>
										files.some(
											(file) =>
												file.real ===
												path.replaceAll("\\", "/").slice(root.length + 1),
										),
								}),
							};
						}),
				);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(outcomes.filter(({ isSafe }) => !isSafe)).toEqual([]);
			expect(new Set(outcomes.map(({ loads }) => loads))).toEqual(new Set([true, false]));
		}),
	);

	for (const [name, start, code, file, isUsed = true] of [
		["a loader with a fixed start", "tools/load.cjs", 'load("./data.json")', "tools/data.json"],
		[
			"a joined path in parentheses",
			"docs/_.js",
			'load(join(root, "tools", ("data")))',
			"tools/data.json",
		],
		[
			"a key without an extension",
			"docs/_.js",
			'load(join(root, Object.keys(load("./package.json").guides)[0]))',
			"tools/data.json",
		],
		[
			"a directory with the name of code",
			"docs/_.js",
			'load("./settings.js")',
			"docs/settings.js/index.json",
		],
		["data in a hidden directory", "docs/_.js", "{}", "tools/.cache/data.json", false],
	] as const) {
		it.effect(`${isUsed ? "keeps" : "removes"} a file that JSON names through ${name}`, () =>
			Effect.gen(function* () {
				const run = `${file.replace(/[^/]*$/, "").replace(/[^/]+\//g, "../")}${pendingPath}`;
				const root = yield* fixture({
					"docs/use.mjs": `import { createRequire } from "node:module";\nimport { join } from "node:path";\nconst load = createRequire(new URL("../${start}", import.meta.url));\nconst root = process.cwd();\nexport const data = ${code};\n`,
					"docs/package.json": '{ "guides": { "./tools/data": true } }',
					"tools/load.cjs": "exports.a = 1;\n",
					[file]: '{ "run": "./other.cjs" }',
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});

				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

					yield* write(root, { [file]: JSON.stringify({ run }) });
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(
						// The module that loads the JSON can lead to the file too.
						isUsed ? expect.arrayContaining([file]) : [],
					);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						isUsed ? { action: "retain", reason: "mentioned" } : { action: "consume" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [specifier, manifest, isUsed] of [
		[String.raw`./worker\\`, "{}", true],
		["./worker/", '{ "main": "." }', true],
		["./worker/", '{ "main": "./" }', true],
		["./worker/", '{ "main": "../worker" }', true],
		["./worker/", '{ "main": "./index.js" }', false],
		["./worker/", "{}", false],
	] as const) {
		it.effect(
			`${isUsed ? "follows" : "skips"} the file beside a directory for ${specifier} with ${manifest}`,
			() =>
				Effect.gen(function* () {
					const worker = "tools/.private/worker.js";
					const start = "tools/.private/start.cjs";
					const root = yield* fixture({
						"tools/use.cjs": 'require("./.private/start.cjs");\n',
						[start]: `require("${specifier}");\n`,
						[worker]: "exports.name = 1;\n",
						"tools/.private/worker/package.json": manifest,
						"tools/.private/worker/index.js": "exports.name = 2;\n",
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
					});

					// Only Windows takes a backslash for the end of a directory.
					if (process.platform === "win32" || !specifier.includes("\\"))
						expect(
							createRequire(join(root, start)).resolve(
								specifier.replace("\\\\", "\\"),
							),
						).toBe(join(root, isUsed ? worker : "tools/.private/worker/index.js"));

					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, { [worker]: `require("../../${pendingPath}");\n` });
						expect(yield* changedPaths(workspace, before.evidence)).toEqual(
							isUsed ? [worker] : [],
						);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							isUsed
								? { action: "retain", reason: "imported" }
								: { action: "consume" },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
		);
	}

	for (const file of ["entry", "run.task"]) {
		it.effect(`reads ${file} as code, as Node does`, () =>
			Effect.gen(function* () {
				const path = `packages/lib/${file}`;
				const root = yield* fixture({
					// No disk can have the path in the constant.
					"tools/use.cjs": `require("../${path}");\nconst name = "./\\u0000name";\n`,
					[path]: 'exports.name = "lib";\n',
					"packages/lib/entry.js": 'exports.name = "other";\n',
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				const loaded: unknown = yield* Effect.sync(() =>
					createRequire(`${root}/tools/use.cjs`)(`../${path}`),
				);
				expect(loaded).toEqual({ name: "lib" });

				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

					yield* write(root, { [path]: `require("../../${pendingPath}");\n` });
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([path]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						{ action: "retain", reason: "imported" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [name, load] of [
		["with a backslash", () => 'spawn("node", ["bin\\\\run"]);\n'],
		["from the root of the disk", (path: string) => `require(${JSON.stringify(path)});\n`],
		["in a URL", (path: string) => `import("${pathToFileURL(path).href}");\n`],
		[
			"in a command with more lines",
			(path: string) => `exec(\`set -e\nnode "${path.replaceAll("\\", "/")}"\n\`);\n`,
		],
	] as const) {
		it.effect(`follows a path ${name} to a file without an extension`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					"bin/run": "exports.name = 1;\n",
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
				});
				yield* write(root, { "tools/use.cjs": load(join(root, "bin/run")) });

				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

					yield* write(root, { "bin/run": `require("../${pendingPath}");\n` });
					expect(yield* changedPaths(workspace, before.evidence)).toEqual(["bin/run"]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
						{ action: "retain", reason: "imported" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	for (const [load, file, isUsed = true] of [
		['require(path.join(__dirname, "bin", "worker"));', "worker.js"],
		['require(path.join(__dirname, "bin", "worker"));', "worker/index.js"],
		["require(`${__dirname}/bin/worker`);", "worker.js"],
		['exec("node tools/bin/worker");', "worker.js"],
		['require(path.join(__dirname, "bin"));', "index.js"],
		['require(path.join(__dirname, "bin", "plugin.d.ts"));', "plugin.d.ts/index.js"],
		['require(path.join(__dirname, "bin", "worker", "."));', "worker.js"],
		['require(path.join(__dirname, "bin", "worker", "sub", ".."));', "worker.js"],
		['require(path.join(__dirname, "bin", "worker/"));', "worker/index.js"],
		['require(path.join(__dirname, "bin", "worker/"));', "worker.js"],
		['require(path.join(__dirname, /* worker */ "bin/worker/."));', "worker.js"],
		['require(path.resolve("tools/bin/worker/"));', "worker.js"],
		['require("./bin/worker/");', "worker/index.js"],
		['require("./bin/worker/");', "worker.js", false],
		['require(path.join(__dirname, "bin", "user settings.json"));', "user settings.json"],
		["require(require(`${__dirname}/bin/settings`).run);", "settings.json"],
		['require(require(path.join(__dirname, "bin", "settings")).run);', "settings.json"],
	] as const) {
		it.effect(
			`${isUsed ? "follows" : "skips"} ${load} to ${file} in a hidden directory behind a link`,
			() =>
				Effect.gen(function* () {
					const worker = `.private/${file}`;
					const isJson = file.endsWith(".json");
					// The strings of JSON count as strings of the module that loads it.
					const users = isJson ? ["tools/use.cjs"] : [];
					const root = yield* fixture({
						"tools/use.cjs": `${load}\n`,
						[worker]: isJson ? "{}\n" : "exports.name = 1;\n",
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
					});
					yield* Effect.promise(() =>
						symlink(join(root, ".private"), join(root, "tools/bin"), "junction"),
					);

					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						const up = "../".repeat(worker.split("/").length - 1);

						for (const [target, reason] of [
							[pendingPath, isJson ? "mentioned" : "imported"],
							[draftPath, "draft-in-use"],
						] as const) {
							yield* write(root, {
								[worker]: isJson
									? `{ "run": "../${target}" }\n`
									: `require("${up}${target}");\n`,
							});
							expect(yield* changedPaths(workspace, before.evidence)).toEqual(
								isUsed ? [worker, ...users] : [],
							);
							expect(
								consumption(yield* analyze({ packages }), draftPath),
							).toMatchObject([
								isUsed ? { action: "retain", reason } : { action: "consume" },
							]);
						}
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
		);
	}

	it.effect("follows an absolute path from the real root of a workspace behind a link", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				"bin/run": "exports.name = 1;\n",
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
			});
			const parent = yield* fixture({});
			const alias = join(parent, "alias");
			yield* Effect.promise(() => symlink(root, alias, "junction"));
			yield* write(root, {
				"tools/use.cjs": `require(${JSON.stringify(join(root, "bin/run"))});\n`,
			});

			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const before = yield* analyze({ packages });
				expect(consumption(before, draftPath)).toMatchObject([{ action: "consume" }]);

				yield* write(root, { "bin/run": `require("../${pendingPath}");\n` });
				expect(yield* changedPaths(workspace, before.evidence)).toEqual(["bin/run"]);
				expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
					{ action: "retain", reason: "imported" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root: alias })),
			);
		}),
	);

	for (const target of [pendingPath, draftPath]) {
		for (const [name, spell] of [
			["a path", (path: string) => path],
			["a URL", (path: string) => pathToFileURL(path).href],
			[
				"a URL with one slash",
				(path: string) => pathToFileURL(path).href.replace("///", "/"),
			],
		] as const) {
			it.effect(`keeps ${target} that ${name} in a manifest names`, () =>
				Effect.gen(function* () {
					const manifest = "packages/app/package.json";
					const root = yield* fixture({
						[manifest]: '{ "name": "app", "scripts": {} }',
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
					});
					const script = (path: string) =>
						JSON.stringify({
							name: "app",
							scripts: {
								check: `node --import="${spell(join(root, path))}" w.cjs`,
							},
						});

					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const { evidence } = yield* analyze({ packages });

						yield* write(root, { [manifest]: script("tools/other.ts") });
						expect(yield* changedPaths(workspace, evidence)).toEqual([]);

						yield* write(root, { [manifest]: script(target) });
						expect(yield* changedPaths(workspace, evidence)).toEqual([manifest]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{
								action: "retain",
								reason: target === draftPath ? "draft-in-use" : "mentioned",
							},
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
			);
		}
	}

	it.effect("misses each file that Node needs for a name with a query or an escape", () =>
		Effect.gen(function* () {
			const existing = ["a.cjs", "b.cjs", "lib/a.cjs", "lib/b.cjs"];
			const maps: ReadonlyArray<{ readonly [key: string]: unknown }> = [
				{ "a?x": "./b.cjs", a: "./a.cjs" },
				{ "a?x=*": "./b.cjs", a: "./a.cjs" },
				{ "a?x=*": { require: "./lib/b.cjs" }, "*": "./a.cjs", a: "./a.cjs" },
				{ "*": "./b.cjs", a: "./a.cjs", "a.cjs": "./a.cjs", b: "./a.cjs" },
				{ "*": "./*", a: "./lib/b.cjs", "a.cjs": "./b.cjs", "b.cjs": "./a.cjs" },
				{ "*": "./*.cjs", a: "./b.cjs", "a.cjs": "./b.cjs", b: "./a.cjs" },
				{ "*": "./lib/*.cjs", "a*": "./lib/a*", "a.cjs": "./b.cjs", b: "./a.cjs" },
			];
			const queried =
				"a b a.cjs b.cjs %61 %62 %61.cjs a?x a?x=1 a?x=a%20b a#x b?x a.cjs?x b.cjs#x %61.cjs?x a%2Ecjs a%2Ecjs?x %62%2Ecjs?x".split(
					" ",
				);
			const root = yield* fixture(
				Object.fromEntries(
					maps.flatMap((map, index) =>
						["none", ...existing].flatMap((gone, version) => [
							[
								`p${index}-${version}/package.json`,
								JSON.stringify({
									name: `p${index}-${version}`,
									exports: Object.fromEntries(
										Object.entries(map).map(([key, value]) => [
											`./${key}`,
											value,
										]),
									),
									imports: Object.fromEntries(
										Object.entries(map).map(([key, value]) => [
											`#${key}`,
											value,
										]),
									),
								}),
							],
							...existing
								.filter((path) => path !== gone)
								.map((path) => [
									`p${index}-${version}/${path}`,
									"exports.a = 1;\n",
								]),
						]),
					),
				),
			);
			/** The file that Node loads from a package, relative to it. */
			const loadedBy = (directory: string, specifier: string) => {
				try {
					return createRequire(`${root}/${directory}/use.cjs`)
						.resolve(specifier)
						.replaceAll("\\", "/")
						.slice(root.length + directory.length + 2);
				} catch {
					return undefined;
				}
			};
			const needed = maps.flatMap((_, index) =>
				queried.flatMap((name) =>
					["#", "/"].flatMap((mark) => {
						const nameIn = (directory: string) =>
							mark === "#" ? `#${name}` : `${directory}/${name}`;
						const path = loadedBy(`p${index}-0`, nameIn(`p${index}-0`));
						const directory = `p${index}-${existing.indexOf(path ?? "") + 1}`;

						return path === undefined
							? []
							: [{ directory, path, specifier: nameIn(directory) }];
					}),
				),
			);
			const outcomes = yield* Effect.gen(function* () {
				const runtime = yield* makeRuntimeFiles(yield* TypeScript.Workspace, [], false);

				return yield* Effect.forEach(needed, ({ directory, path, specifier }) =>
					Effect.map(
						runtime.resolve(`${directory}/use.cjs`, specifier, undefined),
						({ isIncomplete, status }) => ({
							name: `${specifier} without ${path}`,
							loaded: loadedBy(directory, specifier),
							isMissing: isIncomplete || ["absent", "unknown"].includes(status),
						}),
					),
				);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(outcomes.length).toBeGreaterThan(100);
			expect(
				outcomes.filter(({ isMissing, loaded }) => !isMissing || loaded !== undefined),
			).toEqual([]);
		}),
	);

	for (const [name, path, text] of [
		["require", "tools/use.cjs", 'require(require("./settings.json").run);\n'],
		[
			"a loader that it makes",
			"tools/use.mjs",
			'import { createRequire } from "node:module";\nconst read = createRequire(import.meta.url);\nread(read("./settings.json").run);\n',
		],
		[
			"an import",
			"tools/use.mjs",
			'import { createRequire } from "node:module";\nimport settings from "./settings.json" with { type: "json" };\ncreateRequire(import.meta.url)(settings.run);\n',
		],
		[
			"a loader of another module",
			"tools/use.cjs",
			'require("./load.cjs").load(require("./settings.json").run);\n',
		],
	] as const) {
		for (const run of ["./link/timeout.ts", "./link/timeout"]) {
			it.effect(`keeps a file that JSON names as ${run} through a link, by ${name}`, () =>
				Effect.gen(function* () {
					const root = yield* fixture({
						[pendingPath]: timeout,
						[draftPath]: draft(`../../${pendingPath}`),
						"tools/settings.json": '{ "run": "./other.cjs" }',
						"tools/other.cjs": "exports.run = 1;\n",
						"tools/load.cjs": "exports.load = (path) => require(path);\n",
						[path]: text,
					});
					yield* link(root, ["packages/widgets/.deltafold/changes", "tools/link"]);
					yield* Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, draftPath)).toMatchObject([
							{ action: "consume" },
						]);

						yield* write(root, { "tools/settings.json": JSON.stringify({ run }) });
						expect(yield* changedPaths(workspace, before.evidence)).not.toEqual([]);
						expect(consumption(yield* analyze({ packages }), draftPath)).toMatchObject([
							{ action: "retain" },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
						Effect.provide(TypeScriptNode.layer({ root })),
					);
				}),
			);
		}
	}

	for (const [count, reason, issues] of [
		[16, "imported", []],
		[17, "uncertain", ["UnreadWorkspace"]],
	] as const) {
		it.effect(`keeps a file that the last of ${count} links to a module leads to`, () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const paths = Array.from({ length: count }, (_, index) =>
					// Only from the last one does the relative path end in the root.
					index === count - 1 ? "linked/last" : `linked/durable/${index}`,
				);
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					"vendor/deep/tools/index.cjs": `require("../../${pendingPath}");\n`,
					[`linked/${pendingPath}`]: "export {};\n",
					[`vendor/${pendingPath}`]: "export {};\n",
					"src/use.cjs": paths
						.map((path) => `require("../${path}/index.cjs");\n`)
						.join(""),
				});
				yield* fs
					.makeDirectory(`${root}/linked/durable`, { recursive: true })
					.pipe(Effect.orDie);

				for (const path of paths) yield* link(root, ["vendor/deep/tools", path]);

				const analysis = yield* analyze({ packages }).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(analysis.issues.map((issue) => issue.reason)).toEqual(issues);
				expect(consumption(analysis, draftPath)).toMatchObject([
					{ path: pendingPath, reason, subjects: ["vendor/deep/tools/index.cjs"] },
				]);
			}),
		);
	}

	for (const [name, linked, code, action, issues] of [
		[
			"the parent of a link",
			["docs", "tools/bridge"],
			'createRequire(new URL("../tools/bridge/", import.meta.url))("../launch-tool");',
			"retain",
			[],
		],
		[
			"the parent of a link and another base",
			["docs", "tools/bridge"],
			'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./bridge/", base))("../launch-tool");',
			"retain",
			[],
		],
		[
			"a link to other files",
			["config", "tools/bridge"],
			'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./bridge/", base))("../run.cjs");',
			"consume",
			[],
		],
		[
			"a circular link",
			["tools", "tools/again"],
			'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./again/", base))("./run.cjs");',
			"retain",
			["UnreadWorkspace"],
		],
		[
			"a circular link that the module does not name",
			["tools", "tools/again"],
			'createRequire(new URL("../tools/", import.meta.url))("./run.cjs");',
			"consume",
			[],
		],
	] as const) {
		it.effect(`gives ${action} for a loader that starts at ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					"tools/launch-tool": `require("../${pendingPath}");\n`,
					"tools/run.cjs": "exports.a = 1;\n",
					"config/run.cjs": "exports.a = 1;\n",
					"docs/use.mjs": `import { createRequire } from "node:module";\n${code}\n`,
				});
				yield* link(root, linked);

				const analysis = yield* analyze({ packages }).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);

				expect(analysis.issues.map((issue) => issue.reason)).toEqual(issues);
				expect(consumption(analysis, draftPath)).toMatchObject([{ action }]);
			}),
		);
	}

	it.effect("finds a link that moves to a package that loads a draft", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* fixture({
				...helped,
				...helper("tools"),
				...unsafe(".config/unsafe"),
				"packages/safe/package.json": '{ "name": "tools", "main": "./index.cjs" }',
				"packages/safe/index.cjs": "exports.tools = 1;\n",
			});
			yield* link(root, ["packages/safe", "node_modules/tools"]);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence, issues } = yield* analyze({ packages });
				expect(issues).toEqual([]);
				expect(yield* changedPaths(workspace, evidence)).toEqual([]);

				yield* fs.remove(`${root}/node_modules/tools`).pipe(Effect.orDie);
				yield* link(root, [".config/unsafe", "node_modules/tools"]);
				expect(yield* changedPaths(workspace, evidence)).toEqual([
					".config/unsafe/index.cjs",
					".config/unsafe/package.json",
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	it.effect("finds a link that moves to a file that another import already loads", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* fixture({
				...helped,
				"docs/helper.cts":
					'require("../packages/one/guide.cjs");\nrequire("../packages/two/guide.cjs");\nrequire("linked/guide.cjs");\nexport const guide = "some text";\n',
				"packages/one/package.json": '{ "name": "one" }',
				"packages/one/guide.cjs": "exports.guide = 1;\n",
				"packages/two/package.json": '{ "name": "two" }',
				"packages/two/guide.cjs": "exports.guide = 2;\n",
			});
			yield* link(root, ["packages/one", "node_modules/linked"]);
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence, issues } = yield* analyze({ packages });
				expect(issues).toEqual([]);
				expect(yield* changedPaths(workspace, evidence)).toEqual([]);

				yield* fs.remove(`${root}/node_modules/linked`).pipe(Effect.orDie);
				yield* link(root, ["packages/two", "node_modules/linked"]);
				expect(yield* changedPaths(workspace, evidence)).toEqual([
					"packages/two/guide.cjs",
					"packages/two/package.json",
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	it.effect("identifies a draft that a helper requires in another letter case", () =>
		Effect.gen(function* () {
			const root = yield* fixture({ ...helped, ...helper("../.deltafold/Drafts/Next.ts") });
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { issues } = yield* analyze({ packages });

				expect(issues.map(({ reason }) => reason)).toEqual([
					workspace.canonical("/A") === "/a" ? "ConsumedImport" : "UnresolvedBinding",
					"UnsupportedDraft",
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	const spellings: ReadonlyArray<
		readonly [name: string, text: string, reason: string, subject: string, files?: Files]
	> = [
		["an escaped capital letter", 'load("acme/named/%4Fut");\n', "mentioned", "src/use.ts"],
		...["./.private/USE", "./.PRIVATE/use", "./.private/USE.JS"].map(
			(path) =>
				[
					`the hidden path ${path}`,
					`const target = "${path}";\nload(target);\n`,
					"imported",
					"tools/.private/use.js",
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
					`${path} and the file ${file}`,
					`const target = "${path}";\nload(target);\n`,
					"imported",
					`tools/.private/${file}`,
					{
						[`tools/.private/${file}`]: `require("${"../".repeat(file.split("/").length + 1)}${pendingPath}");\n`,
					},
				] as const,
		),
	];

	for (const [name, text, reason, subject, files] of spellings) {
		it.effect(`keeps a file that ${name} leads to when the disk ignores case`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					"package.json": JSON.stringify({
						name: "acme",
						exports: { "./named/*": "./packages/widgets/.deltafold/changes/time*.ts" },
					}),
					"tools/load.ts":
						'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);\n',
					"tools/.private/use.js": `require("../../${pendingPath}");\n`,
					...files,
				});
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const ignoresCase = workspace.canonical("/A") === "/a";
					const { evidence } = yield* analyze({ packages });
					yield* write(root, {
						"src/use.ts": `import { load } from "../tools/load.ts";\n${text}`,
					});

					expect(yield* changedPaths(workspace, evidence)).toEqual(
						ignoresCase ? [subject] : [],
					);
					expect(consumption(yield* analyze({ packages }), draftPath)).toEqual([
						ignoresCase
							? { path: pendingPath, action: "retain", reason, subjects: [subject] }
							: { path: pendingPath, action: "consume" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	it.effect("reads a second draft with a capital letter in .D.ts", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
				".deltafold/drafts/other.D.ts": draft(`../../${pendingPath}`),
			});
			yield* Effect.gen(function* () {
				const analysis = yield* analyze({ packages });

				expect(analysis.issues).toMatchObject([{ reason: "DuplicateAssignment" }]);
				expect(consumption(analysis, draftPath)).toMatchObject([
					{ path: pendingPath, action: "retain" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	for (const [name, files, run] of [
		[
			"the entry of a hidden base",
			{
				"tools/use.mjs":
					'import { createRequire } from "node:module";\nconst load = createRequire(new URL("./.private/package.json", import.meta.url));\nload(".");\n',
				"tools/.private/package.json": '{ "main": "./run.cjs" }',
			},
			"tools/.private/run.cjs",
		],
		[
			"the index of a directory named plugin.d.ts",
			{ "scripts/use.cjs": 'require("../tools/plugin.d.ts");\n' },
			"tools/plugin.d.ts/index.js",
		],
	] as const) {
		it.effect(`finds a new reference in ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[pendingPath]: timeout,
					[draftPath]: draft(`../../${pendingPath}`),
					...files,
					[run]: "exports.run = 1;\n",
				});
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, draftPath)).toEqual([
						{ path: pendingPath, action: "consume" },
					]);
					yield* write(root, {
						[run]: `require("../../${pendingPath}");\n`.replace(
							"../../",
							"../".repeat(run.split("/").length - 1),
						),
					});

					expect(yield* changedPaths(workspace, before.evidence)).toEqual([run]);
					expect(consumption(yield* analyze({ packages }), draftPath)).toEqual([
						{
							path: pendingPath,
							action: "retain",
							reason: "imported",
							subjects: [run],
						},
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	const capital = pendingPath.replace(/[^/]+$/, "demo.D.ts");

	for (const [name, files, importer, text, subject] of [
		[
			"a pending file",
			{},
			"scripts/use.mjs",
			`import "../${capital.replace(".D.", ".d.")}";\n`,
			"scripts/use.mjs",
		],
		[
			"a hidden source that requires a pending file",
			{ "tools/.private/run.D.cts": `require("../../${capital}");\n` },
			"scripts/use.mjs",
			'import "../tools/.private/run.d.cts";\n',
			"tools/.private/run.D.cts",
		],
		[
			"a declaration file",
			{ "tools/.private/run.d.cts": `require("../../${capital}");\n` },
			"scripts/use.mjs",
			'import "../tools/.private/run.d.cts";\n',
			undefined,
		],
	] as const) {
		it.effect(`follows the disk for .d.ts in an import of ${name}`, () =>
			Effect.gen(function* () {
				const root = yield* fixture({
					[capital]: timeout,
					[draftPath]: draft(`../../${capital}`),
					...files,
				});
				yield* Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const isFound = subject !== undefined && workspace.canonical("/A") === "/a";
					const { evidence } = yield* analyze({ packages });
					yield* write(root, { [importer]: text });

					expect(yield* changedPaths(workspace, evidence)).toEqual(
						isFound ? [subject] : [],
					);
					expect(consumption(yield* analyze({ packages }), draftPath)).toEqual([
						isFound
							? {
									path: capital,
									action: "retain",
									reason: "imported",
									subjects: [subject],
								}
							: { path: capital, action: "consume" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
					Effect.provide(TypeScriptNode.layer({ root })),
				);
			}),
		);
	}

	it.effect("identifies a file imported in another letter case when the disk ignores case", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft("../../packages/widgets/.deltafold/Changes/Timeout.ts"),
			});
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const analysis = yield* analyze({ packages });

				expect(consumption(analysis, draftPath)).toMatchObject([
					workspace.canonical("/A") === "/a"
						? { path: pendingPath, action: "consume" }
						: { path: pendingPath, action: "retain", reason: "uncertain" },
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test has its own root
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);
});
