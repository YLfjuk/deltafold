import { describe, expect, layer } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import {
	a,
	durable,
	files,
	importItem,
	next,
	pending,
	select,
	siblingPackage,
} from "./__fixtures__/consumption.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { packages } from "./__fixtures__/release-workspace.ts";

const makes = 'import { createRequire } from "node:module";\n';

layer(CompilerProcess.layer)("consumption safety", (it) => {
	describe("freshness", () => {
		const later = `import { ReleaseDraft } from "@deltafold/release";
import { group } from "../release.ts";
export const later = ReleaseDraft.make(group, { packages: [] });
`;

		const plain = 'export const guide = require("./plain.cjs").guide;\n';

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
							"tools/.private/nested/base.cjs": "exports.load = require;\n",
							"docs/helper.cts": `const { load } = require("../tools/.private/nested/base.cjs");\n${call}\n`,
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
						'{ "config": { "run": "./run.cjs" } }',
						'require("./.private/load.cjs").load',
						"docs/.private/run.cjs",
						'exports.guide = require("../../.deltafold/drafts/later.cts");\n',
						["ConsumedImport", "UnsupportedDraft"],
					],
					[
						"a draft from its own directory",
						'{ "config": { "run": "./run.cjs" } }',
						"createRequire(import.meta.url)",
						"docs/run.cjs",
						'exports.guide = require("../.deltafold/drafts/later.cts");\n',
						["ConsumedImport", "UnsupportedDraft"],
					],
					[
						"no file from its own directory",
						'{ "config": { "run": "./run.cjs" } }',
						"createRequire(import.meta.url)",
						"docs/run.cjs",
						undefined,
						["UnresolvedBinding", "UnsupportedDraft"],
					],
				] as const
			).map(
				([gets, manifest, load, path, text, issues]) =>
					[
						`a helper whose manifest gives its loader ${gets}`,
						{
							"docs/package.json": manifest,
							"docs/.private/load.cjs": "exports.load = require;\n",
							[path]: 'exports.guide = "text";\n',
							"docs/helper.cts": `${makes}import pkg from "./package.json" with { type: "json" };\nconst load = ${load};\nexport const guide: string = load(pkg.config.run).guide;\n`,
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
	});
});
