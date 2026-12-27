import { Effect } from "effect";

import { consumption } from "../../src/features/analysis/index.ts";
import type { CompilerProcess } from "./analysis.ts";
import { analyzeFiles } from "./analysis.ts";
import type { Files } from "./release-workspace.ts";
import { change, draft, linkTo, problems } from "./release-workspace.ts";

export const a = ".deltafold/changes/a.ts";

export const next = ".deltafold/drafts/next.ts";

export const pending = (id: string) => `import { ProjectChange } from "../change.ts";
export const item = ${change(id)};
`;

export const select = (imports: string, element = "item") =>
	draft(`{ package: widgets, changes: [${element}] }`, imports);

export const importItem = 'import { item } from "../changes/a.ts";';

/** A package that `require` skips for the file beside it, unless its manifest has `exports`. */
export const beside = (manifest: object) => ({
	"node_modules/jobs/package.json": JSON.stringify({ name: "jobs", ...manifest }),
	"node_modules/jobs/index.js": "exports.run = 1;\n",
	"node_modules/jobs.js": linkTo(".hidden/jobs/run.cjs"),
});

/** A change with the factory of a module. */
export const direct = (specifier: string) => (id: string) =>
	`import { Change } from "${specifier}";\nexport const item = Change.make("${id}")\`Text.\`;\n`;

export const version = (id: string) =>
	`import { Version } from "deltafold";\nexport const version = Version.make("${id}", { changes: [] });\n`;

type Analyzed = ReturnType<typeof analyzeFiles>;

const outcomeOf = (analysis: Effect.Success<Analyzed>) => ({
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
});

/** What happens to each pending file when the root draft is released. */
export const outcome = (
	files: Files,
): Effect.Effect<ReturnType<typeof outcomeOf>, Effect.Error<Analyzed>, CompilerProcess> =>
	Effect.map(analyzeFiles(files), outcomeOf);

export const libPackage = (exports: unknown): Files => ({
	"packages/lib/package.json": JSON.stringify({ name: "lib", exports }),
	"packages/lib/entry.js": "exports.a = 1;\n",
});

export const tool = (text: string): Files => ({ "tools/use.cjs": `${text}\n` });

export const siblingPackage = (target: string, name = "@acme/react") =>
	JSON.stringify({ name, exports: { "./guide": target } });

export const dualPackage = (exports: object, release = "1") =>
	JSON.stringify({ name: "dual", version: release, exports });

export const conditions = (required: string, other: string) => ({
	"./guide": { require: `./${required}.cjs`, default: `./${other}.cjs` },
});

export const files = {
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
	"docs/mapped.cts": 'const target = "#tools/run";\nexport const mapped = require(target);\n',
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

export const durable = 'exports.guide = "text";\n';
