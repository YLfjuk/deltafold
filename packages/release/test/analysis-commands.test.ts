import { describe, expect, layer } from "@effect/vitest";
import { Effect, PlatformError } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import { a, beside, importItem, next, pending, select, tool } from "./__fixtures__/consumption.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { linkTo, packages } from "./__fixtures__/release-workspace.ts";

/** The parts of a path without its extension, as arguments. */
const partsOf = (file: string) => file.replace(/\.ts$/, "").split("/").join('", "');

/** The last name of a path without its extension. */
const partOf = (file: string) => file.replace(/^.*\/|\.ts$/g, "");

const scriptWith = (file: string) =>
	JSON.stringify({ name: "app", scripts: { x: `node --import="${file}" w.cjs` } });

const linkedManifest: Files = {
	"tools/start.cjs": 'require("./.private");\n',
	"assets/manifest.yaml": '{ "main": "./worker.js" }',
	"tools/.private/worker.js": `require("../../${a}");\n`,
};

const nested = (load: string) => `require(require(${load}).run);`;
/** The base of this loader is another module, so analysis cannot read what it gets. */
const imported = (load: string) =>
	`const { load } = require("./load.cjs");\nload(load(${load}).run);`;

layer(CompilerProcess.layer)("consumption safety", (it) => {
	describe("freshness", () => {
		for (const [
			load,
			file,
			codeOf = (path: string) => `const cfg = require(${path});\nrequire(cfg.run);`,
		] of [
			['path.join(__dirname, "config", "settings.json")', "tools/config/settings.json"],
			['path.join(__dirname, "config", "settings")', "tools/config/settings.json"],
			['path.join(__dirname, "config/settings.json")', "tools/config/settings.json"],
			['path.join(__dirname, "config", "settings.json", ".")', "tools/config/settings.json"],
			['path.join(process.cwd(), "config", "settings.json")', "config/settings.json"],
			['path.join(process.cwd(), "config/settings")', "config/settings.json"],
			['path.join(process.cwd(), "settings.json")', "settings.json"],
			['path.join(__dirname, "config")', "tools/config/index.json"],
			["`${__dirname}/config/settings.json`", "tools/config/settings.json"],
			["`${__dirname}/config/settings`", "tools/config/settings.json"],
			['__dirname + "/config/settings.json"', "tools/config/settings.json"],
			['path.join(__dirname, ".private", "settings.json")', "tools/.private/settings.json"],
			['path.join(__dirname, "user settings.json")', "tools/user settings.json"],
			['path.join(__dirname, "my config/settings.json")', "tools/my config/settings.json"],
			["`${__dirname}/config/settings`", "tools/config/settings.json", nested],
			['__dirname + "/config/settings"', "tools/config/settings.json", nested],
			['path.resolve(__dirname + "/config/settings")', "tools/config/settings.json", nested],
			['path.join(process.cwd(), "config/settings")', "config/settings.json", imported],
			['path.join(__dirname, "settings")', "tools/settings.json", imported],
			['path.join(__dirname, /* here */ "settings")', "tools/settings.json", imported],
			['path.resolve("settings")', "settings.json", imported],
		] as const) {
			for (const target of [a, next])
				it.effect(`follows ${file} for ${codeOf(load)} when it names ${target}`, () => {
					const memory = memoryWorkspace({
						...tool(codeOf(load)),
						"tools/load.cjs": "exports.load = require;\n",
						"tools/child.cjs": "exports.a = 1;\n",
						"tools/other.cjs": "exports.a = 1;\n",
						[file]: '{ "run": "./child.cjs" }\n',
						[a]: pending("a"),
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

						memory.files.set(`${root}/${file}`, '{ "run": "./other.cjs" }\n');
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							{ action: "consume" },
						]);

						memory.files.set(`${root}/${file}`, `{ "run": "../${target}" }\n`);
						expect(yield* changedPaths(workspace, before.evidence)).toEqual(
							expect.arrayContaining([file]),
						);
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							{ action: "retain" },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
		}

		for (const [load, file, loader = "require"] of [
			['path.join(process.cwd(), "config/guide.json")', "config/guide.json"],
			['path.join(process.cwd(), "config", "guide.json")', "config/guide.json"],
			['path.join(process.cwd(), "config/guide")', "config/guide.json"],
			['path.join(__dirname, "guide.json")', "docs/guide.json"],
			["`${__dirname}/../config/guide.json`", "config/guide.json"],
			['"../config/guide.json"', "config/guide.json"],
			['path.join(process.cwd(), "config/guide.json")', "config/guide.json", "load"],
			['path.join(process.cwd(), "config", "guide.json")', "config/guide.json", "load"],
			['path.join(process.cwd(), "config/guide")', "config/guide.json", "load"],
			['path.join(__dirname, "guide")', "docs/guide.json", "load"],
			['path.join(__dirname, "my guide.json")', "docs/my guide.json", "load"],
			['__dirname + "/" + "guide"', "docs/guide.json", "load"],
			['__dirname + "/" + /* name */ "guide"', "docs/guide.json", "load"],
			['__dirname + "/" + // name\n"guide"', "docs/guide.json", "load"],
			['__dirname + "/" + (("guide"))', "docs/guide.json", "load"],
			['"./" + ("guide") + ".json"', "docs/guide.json", "load"],
			['__dirname + path.sep + "guide"', "docs/guide.json", "load"],
			['__dirname + "/" + ("gui" + "de")', "docs/guide.json", "load"],
			['path.join(__dirname, ("guide"))', "docs/guide.json", "load"],
			['path.join(__dirname, /* name */ ("guide"))', "docs/guide.json", "load"],
			['path.join(process.cwd(), ("config"), "guide")', "config/guide.json", "load"],
			['path.join(process.cwd(), "config", (("guide")))', "config/guide.json", "load"],
			['[process.cwd(), "config", "guide"].join("/")', "config/guide.json", "load"],
			['createRequire(__filename)("./guide.json")', "docs/guide.json", ""],
			['createRequire(base)("./guide")', "docs/guide.json", ""],
			['"./" + "guide" /* name */ + ".json"', "docs/guide.json", "load"],
			["`${__dirname}/../config/guide.json`", "config/guide.json", "load"],
		] as const) {
			it.effect(`checks ${file} for a helper with ${loader}(${load})`, () => {
				const memory = memoryWorkspace({
					"docs/load.cts": "export const load = require;\n",
					"docs/helper.cts": `import { load } from "./load.cts";\n${load.startsWith("createRequire") ? 'import { createRequire } from "node:module";\n' : ""}const path = require("node:path");\n${load.includes("(base)") ? "const base = __filename;\n" : ""}export const tone = "violet";\nexport const guide = ${loader}(${load}).text;\n`,
					"docs/violet.json": '{ "text": "one" }\n',
					[file]: '{ "text": "one" }\n',
					"config/unused.json": '{ "text": "one" }\n',
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence, issues } = yield* analyze({ packages });
					expect(issues).toEqual([]);

					memory.files.set(`${root}/config/unused.json`, '{ "text": "two" }\n');

					// In a helper with its own loader, any word could be a path.
					if (loader === "load")
						memory.files.set(`${root}/docs/violet.json`, '{ "text": "two" }\n');

					expect(yield* changedPaths(workspace, evidence)).toEqual([]);

					memory.files.set(`${root}/${file}`, '{ "text": "two" }\n');
					expect(yield* changedPaths(workspace, evidence)).toEqual([file]);

					memory.files.delete(`${root}/${file}`);
					expect(yield* changedPaths(workspace, evidence)).not.toEqual([]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		const names = {
			"tools/load.cjs": "exports.load = require;\n",
			"tools/package.json": JSON.stringify({
				imports: {
					"#settings": "./settings.json",
					"#my settings": "./settings.json",
					"#config/settings": "./settings.json",
					"#other": "./missing.json",
				},
			}),
			"packages/settings/package.json":
				'{ "name": "settings", "main": "../../tools/settings.json" }',
			"node_modules/settings/package.json": linkTo("packages/settings/package.json"),
			"tools/settings.json": '{ "next": "./more.json" }\n',
			"tools/other.cjs": "exports.a = 1;\n",
		};
		const forms = [
			["an argument", (name: string) => ["", `load("${name}")`]],
			["an argument in parentheses", (name: string) => ["", `load(("${name}"))`]],
			["a constant", (name: string) => [`const key = "${name}";\n`, "load(key)"]],
		] as const;

		for (const [name, isUsed = true] of [
			["#settings"],
			["#my settings"],
			["#config/settings"],
			["settings"],
			["./settings.json"],
			["#other", false],
		] as const) {
			for (const [form, codeOf] of forms) {
				const [constant, call] = codeOf(name);

				// The search of the workspace reads JSON that no module loads too.
				for (const target of isUsed ? [a, next] : [])
					it.effect(
						`follows JSON that a loader gets for ${name} in ${form} to ${target}`,
						() => {
							const memory = memoryWorkspace({
								...tool(
									`const { load } = require("./load.cjs");\n${constant}load(load(${call}.next).run);`,
								),
								...names,
								"tools/more.json": '{ "run": "./other.cjs" }\n',
								[a]: pending("a"),
								[next]: select(importItem),
							});

							return Effect.gen(function* () {
								const workspace = yield* TypeScript.Workspace;
								const before = yield* analyze({ packages });
								expect(consumption(before, next)).toMatchObject([
									{ action: "consume" },
								]);

								memory.files.set(
									`${root}/tools/more.json`,
									`{ "run": "../${target}" }\n`,
								);
								expect(yield* changedPaths(workspace, before.evidence)).toEqual(
									expect.arrayContaining(["tools/more.json"]),
								);
								expect(
									consumption(yield* analyze({ packages }), next),
								).toMatchObject([{ action: "retain" }]);
							}).pipe(
								// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
								Effect.provide(memory.layer),
							);
						},
					);

				it.effect(
					`${isUsed ? "checks" : "skips"} JSON that a helper loads for ${name} in ${form}`,
					() => {
						const memory = memoryWorkspace({
							...names,
							"tools/helper.cts": `import { load } from "./load.cjs";\n${constant}export const guide = load(${call}.next).text;\n`,
							"tools/load.d.cts": "export declare const load: NodeJS.Require;\n",
							"tools/more.json": '{ "text": "one" }\n',
							[a]: `import { guide } from "../../tools/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const { evidence } = yield* analyze({ packages });
							expect(yield* changedPaths(workspace, evidence)).toEqual([]);

							memory.files.set(`${root}/tools/more.json`, '{ "text": "two" }\n');
							expect(yield* changedPaths(workspace, evidence)).toEqual(
								isUsed ? ["tools/more.json"] : [],
							);

							memory.files.delete(`${root}/tools/more.json`);
							expect((yield* changedPaths(workspace, evidence)).length > 0).toBe(
								isUsed,
							);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}
		}

		for (const [key, file, loader = "docs", isUsed = true] of [
			["./more.json", "docs/more.json"],
			["./more", "docs/more.json"],
			["./more.cjs", "docs/more.cjs"],
			["./more", "docs/more.cjs"],
			["./more.cjs", "tools/more.cjs", "tools"],
			["./more.json", "more.json", "root"],
			["./more", "more.json", "root"],
			["./more", "more.cjs", "root"],
			["./other.json", "docs/more.json", "docs", false],
		] as const) {
			for (const [container, name] of [
				["package.json", "#my settings"],
				["package.json", "./package.json"],
				["settings.json", "./settings.json"],
			] as const)
				it.effect(
					`${isUsed ? "checks" : "skips"} ${file} for the key ${key} of ${container} as ${name}`,
					() => {
						const textOf = (text: string) =>
							file.endsWith(".json")
								? `{ "text": "${text}" }\n`
								: `exports.text = "${text}";\n`;
						const memory = memoryWorkspace({
							[`${loader === "root" ? "docs" : loader}/load.cts`]:
								"export const load = require;\n",
							"docs/helper.cts": `import { load } from "../${loader === "root" ? "docs" : loader}/load.cts";\nconst own = require("${container === "package.json" ? "./package.json" : name}");\nconst key = Object.keys(${name.startsWith("#") ? `load("${name}")` : "own"}.guides)[0];\nexport const guide = load(${loader === "root" ? "require('node:path').join(process.cwd(), key)" : "key"}).text;\n`,
							[`docs/${container}`]: JSON.stringify({
								imports: { "#my settings": "./package.json" },
								guides: { [key]: true },
							}),
							[file]: textOf("one"),
							[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const { evidence, issues } = yield* analyze({ packages });
							expect(issues).toEqual([]);
							expect(yield* changedPaths(workspace, evidence)).toEqual([]);

							memory.files.set(`${root}/${file}`, textOf("two"));
							expect(yield* changedPaths(workspace, evidence)).toEqual(
								isUsed ? [file] : [],
							);

							memory.files.delete(`${root}/${file}`);
							expect((yield* changedPaths(workspace, evidence)).length > 0).toBe(
								isUsed,
							);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
		}

		for (const loader of ["require", "load"] as const) {
			it.effect(`checks which file a manifest gives a helper with ${loader}`, () => {
				const memory = memoryWorkspace({
					"docs/load.cts": "export const load = require;\n",
					"docs/helper.cts": `import { load } from "./load.cts";\nconst path = require("node:path");\nexport const guide = ${loader}(path.join(process.cwd(), "config", "guide")).text;\n`,
					"config/guide/package.json": '{ "main": "./entry.json" }',
					"config/guide/entry.json": '{ "text": "one" }\n',
					"config/guide/entry.js": 'exports.text = "two";\n',
					[a]: `import { guide } from "../../docs/helper.cts";\n${pending("a").replace("`Text.`", "`${guide}`")}`,
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const { evidence, issues } = yield* analyze({ packages });
					expect(issues).toEqual([]);
					expect(yield* changedPaths(workspace, evidence)).toEqual([]);

					memory.files.set(`${root}/config/guide/package.json`, '{ "main": "./entry" }');
					expect(yield* changedPaths(workspace, evidence)).toEqual(
						expect.arrayContaining(["config/guide/package.json"]),
					);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [name, file, text, action, more = {}] of [
			["an asset", "assets/logo.png", "", "consume"],
			["a relative asset", "tools/logo.png", "", "consume"],
			["a link to code", "assets/logo.png", linkTo("assets/run.cjs"), "retain"],
			["a file without an extension", "assets/run", "", "retain"],
			["a JSON file", "assets/logo.json", "{}", "retain"],
			["a JSON file that nothing names", "data/notes.json", "{}", "retain"],
			["a data file that nothing names", "data/notes.yaml", "{}", "consume"],
			[
				"a manifest that is a link to an asset",
				"tools/.private/package.json",
				linkTo("assets/manifest.yaml"),
				"retain",
				linkedManifest,
			],
		] as const) {
			it.effect(`gives ${action} when it cannot read ${name}`, () => {
				const memory = memoryWorkspace({
					"tools/show.cjs": file.startsWith("data/")
						? "show();\n"
						: `show("${file.replace("tools", ".")}");\n`,
					"assets/run.cjs": "exports.a = 1;\n",
					...more,
					[file]: text,
					[a]: pending("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const analysis = yield* analyze({ packages }).pipe(
						Effect.provideService(TypeScript.Workspace, {
							...workspace,
							read: (path) =>
								path === file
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
									: workspace.read(path),
						}),
					);

					expect(analysis.issues.map(({ reason }) => reason)).toEqual(
						action === "retain" ? ["UnreadWorkspace"] : [],
					);
					expect(consumption(analysis, next)).toMatchObject([{ action }]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
		}

		for (const [target, reason] of [
			[a, "mentioned"],
			[next, "draft-in-use"],
		] as const) {
			for (const [path, contentOf, isUsed = true] of [
				["data/run.json", (file: string) => ({ run: `../${file}` })],
				["data/run.json", (file: string) => ({ runs: [{ [`../${file}`]: true }] })],
				["data/run.json", (file: string) => ({ run: `./${partOf(file)}` })],
				["data/run.json", (file: string) => ({ run: file.replace(/\.ts$/, "") })],
				["data/run.json", (file: string) => ({ run: `node ${file} --quiet` })],
				["data/run.json", (file: string) => ({ run: `${root}/${file}` })],
				["data/Run.JSON", (file: string) => ({ run: `../${file}` })],
				[".deltafold/run.json", (file: string) => ({ run: `../${file}` })],
				["reports/files.json", (file: string) => [{ file, lines: 4 }]],
				["data/run.json", (file: string) => ({ run: partOf(file) }), false],
				["data/run.json", (file: string) => ({ run: `../${file}x` }), false],
				["data/run.json", (file: string) => ({ run: `https://a.dev/${file}` }), false],
				[".cache/run.json", (file: string) => ({ run: `../${file}` }), false],
				["node_modules/b/run.json", (file: string) => ({ run: `../${file}` }), false],
				["data/run.yaml", (file: string) => ({ run: `../${file}` }), false],
			] as const) {
				const content = JSON.stringify(contentOf(target));

				it.effect(
					`${isUsed ? "keeps" : "removes"} ${target} for ${content} in ${path}`,
					() => {
						const memory = memoryWorkspace({
							"data/other.json": '{ "run": "./other.cjs" }',
							[a]: pending("a"),
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const before = yield* analyze({ packages });
							expect(consumption(before, next)).toMatchObject([
								{ action: "consume" },
							]);

							memory.files.set(`${root}/data/other.json`, '{ "run": "./more.cjs" }');
							expect(yield* changedPaths(workspace, before.evidence)).toEqual([]);

							memory.files.set(`${root}/${path}`, content);
							expect(yield* changedPaths(workspace, before.evidence)).toEqual(
								isUsed ? [path] : [],
							);

							const after = yield* analyze({ packages });
							expect(after.issues).toEqual([]);
							expect(consumption(after, next)).toMatchObject([
								isUsed ? { action: "retain", reason } : { action: "consume" },
							]);
							expect(JSON.stringify(consumption(after, next)).includes(path)).toBe(
								isUsed,
							);

							memory.files.set(`${root}/${path}`, "{}");
							expect(yield* changedPaths(workspace, after.evidence)).toEqual(
								isUsed ? [path] : [],
							);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}

			// A loader of the workspace can start in another directory than its module.
			for (const [name, script, code, files, isUsed = true] of [
				[
					"a directory with JSON",
					"docs/launch-tool",
					'const read = createRequire(new URL("../config/", import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{ "config/settings.json": '{ "run": "./launch-tool" }' },
				],
				[
					"a file",
					"tools/bin/run",
					'createRequire(new URL("../tools/load.cjs", import.meta.url))("./bin/run");',
					{},
				],
				[
					"a constant",
					"tools/bin/run",
					'const base = new URL("../tools/", import.meta.url);\nconst make = createRequire;\nmake(base)("./bin/run");',
					{},
				],
				[
					"an absolute directory",
					"tools/bin/run",
					`createRequire("${root}/tools/")("./bin/run");`,
					{},
				],
				[
					"a URL of a directory",
					"tools/bin/run",
					`createRequire("file://${root}/tools/")("./bin/run");`,
					{},
				],
				[
					"a joined path",
					"tools/bin/run",
					'createRequire(join(process.cwd(), "tools", "load.cjs"))("./bin/run");',
					{},
				],
				[
					"the directory above",
					"bin/run",
					'createRequire(new URL("..", import.meta.url))("./bin/run");',
					{},
				],
				[
					"a private name",
					"tools/bin/run",
					'createRequire(new URL("../tools/load.cjs", import.meta.url))("#run");',
					{ "tools/package.json": '{ "imports": { "#run": "./bin/run" } }' },
				],
				[
					"the entry of a directory",
					"tools/bin/run",
					'createRequire(new URL("../tools/load.cjs", import.meta.url))(".");',
					{ "tools/package.json": '{ "main": "bin/run" }' },
				],
				[
					"JSON that names the script",
					"tools/bin/run",
					'const read = createRequire(new URL("../tools/load.cjs", import.meta.url));\nread(read("./settings.json").run);',
					{ "tools/settings.json": '{ "run": "./bin/run" }' },
				],
				[
					"a base in JSON",
					"docs/launch-tool",
					'import cfg from "./config.json" with { type: "json" };\nconst read = createRequire(new URL(cfg.base, import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{
						"docs/config.json": '{ "base": "../tools/" }',
						"tools/settings.json": '{ "run": "./launch-tool" }',
					},
				],
				[
					"a base in JSON that a loader gets",
					"docs/launch-tool",
					'const cfg = createRequire(import.meta.url)("./config.json");\nconst read = createRequire(new URL(cfg.base, import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{
						"docs/config.json": '{ "base": "../tools/" }',
						"tools/settings.json": '{ "run": "./launch-tool" }',
					},
				],
				[
					"a base in JSON from another base",
					"docs/launch-tool",
					'const cfg = createRequire(new URL("../config/", import.meta.url))("./config.json");\nconst read = createRequire(new URL(cfg.base, import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{
						"config/config.json": '{ "base": "../tools/" }',
						"tools/settings.json": '{ "run": "./launch-tool" }',
					},
				],
				[
					"a base in the second JSON",
					"docs/launch-tool",
					'import first from "./first.json" with { type: "json" };\nconst cfg = createRequire(import.meta.url)(first.next);\nconst read = createRequire(new URL(cfg.base, import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{
						"docs/first.json": '{ "next": "./config.json" }',
						"docs/config.json": '{ "base": "../tools/" }',
						"tools/settings.json": '{ "run": "./launch-tool" }',
					},
				],
				[
					"a base and a name in JSON",
					"tools/bin/run",
					'import cfg from "./config.json" with { type: "json" };\ncreateRequire(new URL(cfg.base, import.meta.url))(cfg.run);',
					{ "docs/config.json": '{ "run": "./bin/run", "base": "../tools/" }' },
				],
				[
					"other JSON",
					"docs/launch-tool",
					'import cfg from "./config.json" with { type: "json" };\nconst read = createRequire(new URL(cfg.base, import.meta.url));\nconst load = createRequire(import.meta.url);\nload(read("./settings.json").run);',
					{
						"docs/config.json": '{ "base": "../config/" }',
						"config/settings.json": "{}",
						"tools/settings.json": '{ "run": "./launch-tool" }',
					},
					false,
				],
				[
					"a base from another base",
					"tools/deep/run",
					'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./deep/", base))("./run");',
					{},
				],
				[
					"a path that another loader finds",
					"tools/deep/run",
					'const load = createRequire(new URL("../tools/", import.meta.url));\ncreateRequire(load.resolve("./deep/x.js"))("./run");',
					{ "tools/deep/x.js": "exports.a = 1;\n" },
				],
				[
					"a base in JSON of another base",
					"tools/deep/run",
					'const load = createRequire(new URL("../tools/", import.meta.url));\ncreateRequire(load.resolve(load("./config.json").base))("./run");',
					{
						"tools/config.json": '{ "base": "./deep/x.js" }',
						"tools/deep/x.js": "exports.a = 1;\n",
					},
				],
				[
					"the entry of a directory that a loader finds",
					"tools/deep/run",
					'const load = createRequire(import.meta.url);\ncreateRequire(load.resolve("../tools/deep"))("./run");',
					{
						"tools/deep/package.json": '{ "main": "x.js" }',
						"tools/deep/x.js": "exports.a = 1;\n",
					},
				],
				[
					"the entry of a directory below another",
					"tools/deep/lib/run",
					'const load = createRequire(import.meta.url);\ncreateRequire(load.resolve("../tools/deep"))("./run");',
					{
						"tools/deep/package.json": '{ "main": "./lib/x.js" }',
						"tools/deep/lib/x.js": "exports.a = 1;\n",
					},
				],
				[
					"the entry of a joined directory",
					"tools/deep/lib/run",
					'const load = createRequire(import.meta.url);\ncreateRequire(load.resolve(join(process.cwd(), "tools", "deep")))("./run");',
					{
						"tools/deep/package.json": '{ "main": "./lib/x.js" }',
						"tools/deep/lib/x.js": "exports.a = 1;\n",
					},
				],
				[
					"the entry of a directory from another base",
					"tools/deep/lib/run",
					'const load = createRequire(new URL("../tools/", import.meta.url));\ncreateRequire(load.resolve("./deep"))("./run");',
					{
						"tools/deep/package.json": '{ "main": "./lib/x.js" }',
						"tools/deep/lib/x.js": "exports.a = 1;\n",
					},
				],
				[
					"a file that a private name leads to",
					"tools/deep/run",
					'const load = createRequire(import.meta.url);\ncreateRequire(load.resolve("#deep"))("./run");',
					{
						"package.json": '{ "imports": { "#deep": "./tools/deep/x.js" } }',
						"tools/deep/x.js": "exports.a = 1;\n",
					},
				],
				[
					"a file that a package exports",
					"tools/deep/run",
					'const load = createRequire(import.meta.url);\ncreateRequire(load.resolve("acme/deep"))("./run");',
					{
						"package.json":
							'{ "name": "acme", "exports": { "./deep": "./tools/deep/x.js" } }',
						"tools/deep/x.js": "exports.a = 1;\n",
					},
				],
				[
					"a link with another parent",
					"tools/launch-tool",
					'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./bridge/", base))("../launch-tool");',
					{ "tools/bridge": linkTo("docs") },
				],
				[
					"a link with another parent in one path",
					"tools/launch-tool",
					'createRequire(new URL("../tools/bridge/", import.meta.url))("../launch-tool");',
					{ "tools/bridge": linkTo("docs") },
				],
				[
					"a link to a link",
					"tools/launch-tool",
					'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./bridge/", base))("../launch-tool");',
					{ "tools/bridge": linkTo("tools/other"), "tools/other": linkTo("docs") },
				],
				[
					"the parent of a link",
					"docs/launch-tool",
					'const base = new URL("../tools/", import.meta.url);\ncreateRequire(new URL("./bridge/", base))("../launch-tool");',
					{ "tools/bridge": linkTo("lib/deep"), "lib/deep/x.js": "exports.a = 1;\n" },
					false,
				],
				[
					"another directory",
					"tools/bin/run",
					'createRequire(new URL("../config/load.cjs", import.meta.url))("./bin/run");',
					{ "config/load.cjs": "exports.a = 1;\n" },
					false,
				],
			] as const) {
				for (const user of ["docs/use.mjs", "docs/use.ts"])
					it.effect(
						`${isUsed ? "follows" : "skips"} ${script} to ${target} for a loader of ${user} from ${name}`,
						() => {
							const memory = memoryWorkspace({
								...files,
								[user]: `import { createRequire } from "node:module";\n${code}\n`,
								[script]: "exports.a = 1;\n",
								[a]: pending("a"),
								[next]: select(importItem),
							});

							return Effect.gen(function* () {
								const workspace = yield* TypeScript.Workspace;
								const before = yield* analyze({ packages });
								expect(consumption(before, next)).toMatchObject([
									{ action: "consume" },
								]);

								const up = "../".repeat(script.split("/").length - 1) || "./";
								memory.files.set(
									`${root}/${script}`,
									`require("${up}${target}");\n`,
								);
								expect(yield* changedPaths(workspace, before.evidence)).toEqual(
									isUsed ? [script] : [],
								);
								expect(
									consumption(yield* analyze({ packages }), next),
								).toMatchObject([{ action: isUsed ? "retain" : "consume" }]);
							}).pipe(
								// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
								Effect.provide(memory.layer),
							);
						},
					);
			}

			for (const [path, content, isUsed = true] of [
				...(
					[
						["node -r setup index.js"],
						["node --import=setup index.js"],
						["NODE_OPTIONS=--require=setup node index.js"],
						["NODE_OPTIONS='--import setup' vitest"],
						["mocha --require setup"],
						["node -r renamed/setup index.js"],
						["node -r other index.js", false],
					] as const
				).flatMap(([command, isRun = true]) =>
					(
						[
							["package.json", { scripts: { start: command } }],
							["data/run.json", { cmd: command }],
							["data/run.json", { args: command.replaceAll("'", "").split(" ") }],
							["src/use.ts", `run(${JSON.stringify(command)});\n`],
							["docs/use.mjs", `run(${JSON.stringify(command.split(" "))});\n`],
						] as const
					).map(
						([at, value]) =>
							[
								at,
								typeof value === "string" ? value : JSON.stringify(value),
								isRun,
							] as const,
					),
				),
				["docs/use.mjs", 'run("setup-more");\n', false],
				...["@scope/setup", "@-scope/setup", "-setup", "beside"].flatMap((name) =>
					[
						["package.json", `{ "scripts": { "start": "node -r ${name} index.js" } }`],
						["docs/use.mjs", `run("node", ["--import", "${name}"]);\n`],
					].map(([at = "", value = ""]) => [at, value] as const),
				),
				...["setup%local", "setup%20local", "setup local", "setup+local"].flatMap((name) =>
					(
						[
							["package.json", { scripts: { start: `node -r "${name}" index.js` } }],
							["package.json", { scripts: { start: `node --require='${name}' .` } }],
							["data/run.json", { args: ["-r", name] }],
						] as const
					).map(([at, value]) => [at, JSON.stringify(value)] as const),
				),
				["docs/use.mjs", 'run("node -r @scope/other -r @-scope/other index.js");\n', false],
			] as const) {
				it.effect(
					`${isUsed ? "follows" : "skips"} a package that a command loads to ${target} for ${content} in ${path}`,
					() => {
						const manifest =
							'{ "name": "setup", "exports": { ".": "./run.cjs", "./setup": "./run.cjs" } }';
						const memory = memoryWorkspace({
							".internal/setup/package.json": manifest,
							".internal/setup/run.cjs": "exports.a = 1;\n",
							...Object.fromEntries(
								["setup", "renamed"].flatMap((name) =>
									["package.json", "run.cjs"].map((file) => [
										`node_modules/${name}/${file}`,
										linkTo(`.internal/setup/${file}`),
									]),
								),
							),
							// Node takes any name of a directory.
							...Object.fromEntries(
								["setup%local", "setup%20local", "setup local", "setup+local"].map(
									(name) => [
										`node_modules/${name}/index.js`,
										linkTo(".internal/setup/run.cjs"),
									],
								),
							),
							// Node also takes a file beside the packages.
							...Object.fromEntries(
								[
									"@scope/setup.js",
									"@-scope/setup.js",
									"-setup.js",
									"beside.js",
								].map((file) => [
									`node_modules/${file}`,
									linkTo(".internal/setup/run.cjs"),
								]),
							),
							[path]: content,
							[a]: pending("a"),
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const before = yield* analyze({ packages });
							expect(consumption(before, next)).toMatchObject([
								{ action: "consume" },
							]);

							memory.files.set(
								`${root}/.internal/setup/run.cjs`,
								`require("../../${target}");\n`,
							);
							expect(yield* changedPaths(workspace, before.evidence)).toEqual(
								isUsed ? [".internal/setup/run.cjs"] : [],
							);
							expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
								{ action: isUsed ? "retain" : "consume" },
							]);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}

			for (const [name, code, isUsed = true] of [
				["a string with an escape", 'M["create\\u0052equire"](BASE)("./run");'],
				["a string with a byte", 'M["create\\x52equire"](BASE)("./run");'],
				["a member with an escape", 'M.create\\u0052equire(BASE)("./run");'],
				["a sum", 'M["create" + "Require"](BASE)("./run");'],
				["a member", 'M.createRequire(BASE)("./run");'],
				[
					"an escape in the name of the module",
					'const { ["create" + "Require"]: make } = process.getBuiltinModule("modu\\le"); make(BASE)("./run");',
				],
				[
					"a line break in the name of the module",
					'const { ["create" + "Require"]: make } = process.getBuiltinModule("modu\\\nle"); make(BASE)("./run");',
				],
				["another path", 'M["create\\u0052equire"](BASE)("./walk");', false],
			] as const)
				for (const user of ["docs/use.mjs", "docs/use.ts"])
					it.effect(
						`${isUsed ? "follows" : "skips"} a loader of ${user} to ${target} by ${name}`,
						() => {
							const memory = memoryWorkspace({
								[user]: `${code.startsWith("M") ? 'import * as M from "node:module";\n' : ""}${code.replace("BASE", 'new URL("../tools/", import.meta.url)')}\n`,
								"tools/run": "exports.a = 1;\n",
								[a]: pending("a"),
								[next]: select(importItem),
							});

							return Effect.gen(function* () {
								const workspace = yield* TypeScript.Workspace;
								const before = yield* analyze({ packages });
								memory.files.set(`${root}/tools/run`, `require("../${target}");\n`);
								expect(yield* changedPaths(workspace, before.evidence)).toEqual(
									isUsed ? ["tools/run"] : [],
								);
								expect(
									consumption(yield* analyze({ packages }), next),
								).toMatchObject([{ action: isUsed ? "retain" : "consume" }]);
							}).pipe(
								// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
								Effect.provide(memory.layer),
							);
						},
					);

			for (const [content, isUsed = true] of [
				['{ "cmd": "node launch-tool" }'],
				['{ "cmd": "node ./launch-tool" }'],
				['{ "cmd": "cd . && node --enable-source-maps launch-tool --quiet" }'],
				['{ "node launch-tool": true }'],
				['{ "cmd": ["node", "launch-tool"] }'],
				['{ "cmd": "node", "args": ["launch-tool"] }'],
				['{ "bin": "launch-tool" }'],
				['{ "launch-tool": {} }'],
				['{ "about": "How to use launch-tool well" }', false],
				['{ "cmd": "node launch-tools" }', false],
			] as const) {
				it.effect(
					`${isUsed ? "follows" : "skips"} a script without an extension to ${target} for ${content}`,
					() => {
						const memory = memoryWorkspace({
							"launch-tool": `require("./${target}");\n`,
							[a]: pending("a"),
							[next]: select(importItem),
						});

						return Effect.gen(function* () {
							const workspace = yield* TypeScript.Workspace;
							const before = yield* analyze({ packages });
							expect(consumption(before, next)).toMatchObject([
								{ action: "consume" },
							]);

							memory.files.set(`${root}/data/run.json`, content);
							expect(yield* changedPaths(workspace, before.evidence)).toEqual(
								isUsed ? ["launch-tool"] : [],
							);
							expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
								{ action: isUsed ? "retain" : "consume" },
							]);
						}).pipe(
							// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
							Effect.provide(memory.layer),
						);
					},
				);
			}

			for (const [code, path, run] of [
				['load(load("./data.json").run);', "tools/data.json", `../${target}`],
				['load(load("./data.json").run);', "tools/data.json", `./${partOf(target)}`],
				["load(load(join(root, name)).run);", "config/guide.json", `../${target}`],
			] as const) {
				it.effect(`keeps ${target} that ${path} names as ${run} for ${code}`, () => {
					const memory = memoryWorkspace({
						"tools/load.cjs": "exports.load = require;\n",
						"docs/use.mjs": `import { createRequire } from "node:module";\nconst load = createRequire(new URL("../tools/load.cjs", import.meta.url));\n${code}\n`,
						[path]: '{ "run": "./other.cjs" }',
						[a]: pending("a"),
						[next]: select(importItem),
					});

					return Effect.gen(function* () {
						const workspace = yield* TypeScript.Workspace;
						const before = yield* analyze({ packages });
						expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

						memory.files.set(`${root}/${path}`, JSON.stringify({ run }));
						expect(yield* changedPaths(workspace, before.evidence)).toContain(path);
						expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
							{ action: "retain", reason },
						]);
					}).pipe(
						// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
						Effect.provide(memory.layer),
					);
				});
			}

			it.effect(`keeps ${target} behind a directory with the name settings.js`, () => {
				const memory = memoryWorkspace({
					"docs/helper.cts":
						'const cfg = require("./settings.js");\nvoid import(cfg.run);\nexport const guide = "text";\n',
					"docs/settings.js/index.json": '{ "run": "./bin/run" }',
					"docs/bin/run": "exports.a = 1;\n",
					[a]: pending("a"),
					[next]: select(importItem),
				});

				return Effect.gen(function* () {
					const workspace = yield* TypeScript.Workspace;
					const before = yield* analyze({ packages });
					expect(consumption(before, next)).toMatchObject([{ action: "consume" }]);

					memory.files.set(`${root}/docs/bin/run`, `require("../../${target}");\n`);
					expect(yield* changedPaths(workspace, before.evidence)).toEqual([
						"docs/bin/run",
					]);
					expect(consumption(yield* analyze({ packages }), next)).toMatchObject([
						{ action: "retain" },
					]);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});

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
			['load(path.join(process.cwd(), "tools/worker"));', "tools/worker.js"],
			['load(path.join(process.cwd(), "tools", "worker"));', "tools/worker.js"],
			['load(path.join(process.cwd(), "tools", "worker"));', "tools/worker/index.js"],
			['load(path.join(process.cwd(), "tools/worker.js"));', "tools/worker.js"],
			['load(path.join(__dirname, "worker"));', "docs/worker.js"],
			['load(path.resolve("tools/worker"));', "tools/worker.js"],
			["load(`${__dirname}/../tools/worker`);", "tools/worker.js"],
			['load(process.cwd() + "/tools/worker");', "tools/worker.js"],
			['load(path.join(process.cwd(), "tools", "other"));', "tools/worker.js", false],
			['console.log("worker");', "docs/worker.js", false],
		] as const) {
			it.effect(`${isUsed ? "checks" : "skips"} ${file} for a helper with ${load}`, () => {
				const memory = memoryWorkspace({
					"docs/load.cts": "export const load = require;\n",
					"docs/helper.cts": `${load.startsWith("load") ? 'import { load } from "./load.cts";\n' : ""}const path = require("node:path");\n${load}\nexport const guide = "text";\n`,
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
						// The search of the workspace also reads a file that ends like code.
						const isNamed = text.includes(a) && file.endsWith(".js");
						expect(changed.includes(file)).toBe(isUsed || isNamed);
						const reasons = (yield* analyze({ packages })).issues.map(
							(issue) => issue.reason,
						);
						expect(reasons.slice(0, 1)).toEqual(
							isUsed && reason !== undefined ? [reason] : [],
						);
					}

					memory.files.delete(`${root}/${file}`);
					expect((yield* changedPaths(workspace, evidence)).length > 0).toBe(isUsed);
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
					Effect.provide(memory.layer),
				);
			});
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

		const spaced = ".deltafold/changes/payment fix.ts";

		const quoted = ".deltafold/changes/owner's fix.ts";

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
	});
});
