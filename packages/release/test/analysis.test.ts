import { describe, expect, layer } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import { analyzeFiles, CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import { change, draft, packages, problems } from "./__fixtures__/release-workspace.ts";

const pendingPath = "packages/widgets/.deltafold/changes/timeout.ts";
const otherPath = ".deltafold/changes/headers.ts";
const draftPath = ".deltafold/drafts/next.ts";
const otherDraftPath = "packages/react/.deltafold/drafts/later.ts";

const timeout = `import { ProjectChange } from "../../../../.deltafold/change.ts";
import { guide } from "../../../../docs/links.ts";

/** Shown in both packages. */
export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`
	Rename timeout to requestTimeout. See \${guide}.
\`;
`;

const headers = `import { ProjectChange } from "../change.ts";

export const headers = ProjectChange.make("escape-headers", { bump: "patch", area: "api" })\`Escape headers.\`;
`;

const useTimeout =
	'import { timeout } from "../../packages/widgets/.deltafold/changes/timeout.ts";';
const useHeaders = 'import { headers } from "../changes/headers.ts";';

/** A draft in the react package that assigns the timeout change to `model`. */
const laterDraft = (
	model: "react" | "widgets",
) => `import { ReleaseDraft } from "@deltafold/release";
import { timeout } from "../../../widgets/.deltafold/changes/timeout.ts";
import { react } from "../package.ts";
import { widgets } from "../../../widgets/.deltafold/package.ts";
import { group } from "../../../../.deltafold/release.ts";

export const later = ReleaseDraft.make(group, { packages: [{ package: ${model}, changes: [timeout] }] });
`;

layer(CompilerProcess.layer)("analyze", (it) => {
	describe("changes", () => {
		it.effect("reads a pending change with what its copy needs", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[pendingPath]: timeout,
					[draftPath]: draft(
						"{ package: widgets, changes: [timeout] }, { package: react, changes: [timeout] }",
						useTimeout,
					),
				});
				const key = `${pendingPath}#timeout`;

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.changes).toEqual([
					{
						key,
						id: "rename-timeout",
						identity: "verified",
						location: {
							path: pendingPath,
							span: { start: { line: 5, column: 1 }, end: { line: 7, column: 3 } },
						},
						source: {
							kind: "pending",
							path: pendingPath,
							name: "timeout",
							exported: true,
							text: timeout.slice(timeout.indexOf("/**"), -1),
							imports: [
								{
									specifier: "../../../../.deltafold/change.ts",
									target: { kind: "module", path: ".deltafold/change.ts" },
									attributes: undefined,
									names: [
										{
											imported: "ProjectChange",
											local: "ProjectChange",
											typeOnly: false,
										},
									],
								},
								{
									specifier: "../../../../docs/links.ts",
									target: { kind: "module", path: "docs/links.ts" },
									attributes: undefined,
									names: [{ imported: "guide", local: "guide", typeOnly: false }],
								},
							],
							globals: [],
						},
					},
				]);
				expect(analysis.drafts).toMatchObject([
					{
						path: draftPath,
						name: "next",
						packages: ["@acme/widgets", "@acme/react"],
						assignments: [
							{ package: "@acme/widgets", change: key },
							{ package: "@acme/react", change: key },
						],
					},
				]);
				expect(analysis.pending).toEqual([
					{
						path: pendingPath,
						changes: [key],
						complete: true,
						importers: [draftPath],
						mentions: [],
					},
				]);
				expect(consumption(analysis, draftPath)).toEqual([
					{ path: pendingPath, action: "consume" },
				]);
			}),
		);

		it.effect("keeps import forms, attributes, types, and globals", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					"docs/data.json": '{ "count": 2 }',
					"docs/all.ts":
						"export default 1;\nexport type Kind = string;\nexport const one = 1;\n",
					[otherPath]: `import type { Kind } from "../../docs/all.ts";
import first, * as all from "../../docs/all.ts";
import data from "../../docs/data.json" with { type: "json" };
import { Change as Core } from "deltafold";
import { unused } from "../../docs/links.ts";

export const mixed = Core.make("mixed", { kind: String(all.one) as Kind, first, list: [1].map((data) => data) })\`
	\${data.count} and \${Math.max(1, 2)}
\`;
`,
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.changes).toMatchObject([
					{
						id: "mixed",
						identity: "verified",
						source: {
							imports: [
								{
									specifier: "deltafold",
									target: { kind: "package", path: undefined },
									names: [{ imported: "Change", local: "Core" }],
								},
								{
									specifier: "../../docs/all.ts",
									names: [
										{ imported: "*", local: "all" },
										{ imported: "default", local: "first" },
									],
								},
								{
									specifier: "../../docs/all.ts",
									names: [{ imported: "Kind", local: "Kind", typeOnly: true }],
								},
								{
									specifier: "../../docs/data.json",
									attributes: 'with { type: "json" }',
									names: [{ imported: "default", local: "data" }],
								},
							],
							globals: ["Math", "String"],
						},
					},
				]);
			}),
		);

		const factories: ReadonlyArray<
			readonly [name: string, identity: string, imports: string, callee: string]
		> = [
			["Change.make", "verified", 'import { Change } from "deltafold";', "Change.make"],
			[
				"an aliased namespace",
				"verified",
				'import * as release from "@deltafold/release";',
				"release.ReleaseChange.make",
			],
			[
				"a factory behind a barrel",
				"verified",
				'import { Renamed } from "../../tools/barrel.ts";',
				"Renamed.make",
			],
			[
				"a constant that holds make",
				"verified",
				'import { make } from "../../tools/factories.ts";',
				"make",
			],
			[
				"a handwritten factory with the same type",
				"unverified",
				'import { Handwritten } from "../../tools/factories.ts";',
				"Handwritten.make",
			],
			[
				"a function that wraps make",
				"unverified",
				'import { prefixed } from "../../tools/factories.ts";',
				"prefixed",
			],
			[
				"an extended factory",
				"unverified",
				'import { Extended } from "../../tools/factories.ts";',
				"Extended.make",
			],
		];

		for (const [name, identity, imports, callee] of factories) {
			it.effect(`gives a change from ${name} the ${identity} identity`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						"tools/barrel.ts":
							'export { ProjectChange as Renamed } from "../.deltafold/change.ts";\n',
						"tools/factories.ts": `import { Change } from "deltafold";
import { ProjectChange } from "../.deltafold/change.ts";
import type { Metadata } from "./metadata.ts";

export const make = Change.make;
export const Handwritten: Change.Definition<Metadata> = {
	make: (id, metadata) => Change.make(\`acme/\${id}\`, metadata),
};
export const prefixed = (id: string, metadata: Metadata) => Change.make(\`acme/\${id}\`, metadata);
export const Extended = { ...ProjectChange, make: prefixed };
`,
						"tools/metadata.ts":
							'export type Metadata = { readonly bump: "major" | "minor" | "patch"; readonly area: "api" | "docs" };\n',
						[otherPath]: `${imports}\nexport const headers = ${callee}("escape-headers", { bump: "patch", area: "api" })\`Text.\`;\n`,
						[draftPath]: draft("{ package: widgets, changes: [headers] }", useHeaders),
					});

					expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
					expect(analysis.changes).toMatchObject([{ id: "escape-headers", identity }]);
					expect(consumption(analysis, draftPath)).toMatchObject([
						identity === "verified"
							? { action: "consume" }
							: {
									action: "retain",
									reason: "unverified",
									subjects: ["escape-headers"],
								},
					]);
				}),
			);
		}

		it.effect("reads ids from constants and JSON fields", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					"docs/ids.ts": "export const id = `from-constant` as const;\n",
					"docs/ids.json": '{ "id": "from-json" }',
					[otherPath]: `import json from "../../docs/ids.json" with { type: "json" };
import { id } from "../../docs/ids.ts";
import { ProjectChange } from "../change.ts";

export const a = ProjectChange.make(id, { bump: "patch", area: "docs" })\`Text.\`;
export const b = ProjectChange.make(json.id, { bump: "patch", area: "docs" })\`Text.\`;
`,
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.changes.map(({ id }) => id)).toEqual([
					"from-constant",
					"from-json",
				]);
			}),
		);

		const rejected: ReadonlyArray<
			readonly [reason: string, line: number, source: string, imports?: string]
		> = [
			["UnsupportedStatement", 3, "const helper = 1;"],
			["UnsupportedStatement", 3, "export type Helper = string;"],
			["UnsupportedStatement", 3, `const hidden = ${change("x")};`],
			["UnsupportedStatement", 3, `export let x = ${change("x")};`],
			["UnsupportedStatement", 3, `export const x = ${change("x")}, y = ${change("y")};`],
			["UnsupportedStatement", 3, 'import "../../docs/links.ts";'],
			["UnsupportedChange", 3, 'export const x = "text";'],
			["UnsupportedChange", 3, "export const x = String.raw`text`;"],
			[
				"DynamicChangeId",
				3,
				'export const x = ProjectChange.make(`x-${1}`, { bump: "patch", area: "docs" })`Text.`;',
			],
			[
				"UnresolvedBinding",
				3,
				'export const x = ProjectChange.make("x", { bump: missing, area: "docs" })`Text.`;',
			],
			[
				"ModuleRelative",
				3,
				'export const x = ProjectChange.make("x", { bump: "patch", area: "docs" })`${import.meta.url}`;',
			],
			[
				"ModuleRelative",
				3,
				'export const x = ProjectChange.make("x", { bump: "patch", area: "docs" })`${String(import("../../docs/links.ts"))}`;',
			],
			[
				"ConsumedImport",
				3,
				'export const x = ProjectChange.make("x", { bump: "patch", area: "docs" })`${headers.id}`;',
				'import { headers } from "../../docs/barrel.ts";',
			],
			[
				"UnsupportedImport",
				2,
				'export const x = ProjectChange.make("x", { bump: "patch", area: "docs" })`${guide}`;',
				'import { guide } from "#links";',
			],
		];

		for (const [reason, line, source, imports = ""] of rejected) {
			it.effect(`reports ${reason} for ${source}`, () =>
				Effect.gen(function* () {
					const path = ".deltafold/changes/rejected.ts";
					const analysis = yield* analyzeFiles({
						"package.json": JSON.stringify({
							name: "acme",
							imports: { "#links": "./docs/links.ts" },
						}),
						"docs/barrel.ts": 'export * from "../.deltafold/changes/headers.ts";\n',
						[otherPath]: headers,
						[path]: `import { ProjectChange } from "../change.ts";\n${imports}\n${source}\n`,
					});

					expect(problems(analysis).issues).toEqual([
						[reason, expect.stringMatching(new RegExp(`^${path}:${line}:`))],
					]);
					expect(analysis.pending).toContainEqual(
						expect.objectContaining({ path, complete: false }),
					);
				}),
			);
		}

		it.effect("reports a duplicate id with both declarations", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[otherPath]: `import { ProjectChange } from "../change.ts";
export const a = ${change("same")};
export const b = ${change("same")};
`,
					[draftPath]: draft(
						"{ package: widgets, changes: [a, b] }",
						'import { a, b } from "../changes/headers.ts";',
					),
				});

				expect(analysis.issues).toMatchObject([
					{
						reason: "DuplicateChange",
						subjects: ["same"],
						location: { path: otherPath, span: { start: { line: 3 } } },
						related: [{ location: { path: otherPath, span: { start: { line: 2 } } } }],
					},
					{ reason: "DuplicateAssignment", subjects: ["same", "@acme/widgets"] },
				]);
				expect(consumption(analysis, draftPath)).toMatchObject([
					{ action: "retain", reason: "unsupported", subjects: ["same", "same"] },
				]);
			}),
		);
	});

	describe("drafts", () => {
		it.effect("reads inline, draft, history, and module changes", () =>
			Effect.gen(function* () {
				const history = "packages/widgets/.deltafold/versions/1.0.0.ts";
				const analysis = yield* analyzeFiles({
					[history]: `import { ProjectChange } from "../../../../.deltafold/change.ts";
export const released = ${change("released")};
`,
					"docs/durable.ts": `import { ProjectChange } from "../.deltafold/change.ts";
export const durable = ${change("durable")};
`,
					[draftPath]: draft(
						`widgets, { package: react, changes: [${change("inline")}, local, alias, past.released, durable] }`,
						`import * as past from "../../packages/widgets/.deltafold/versions/1.0.0.ts";
import { durable } from "../../docs/durable.ts";
const local = ${change("local")};
const alias = local;`,
					).replace(", alias", ""),
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.changes.map(({ id, source }) => [id, source])).toMatchObject([
					["inline", { kind: "draft", name: undefined, text: change("inline") }],
					[
						"local",
						{
							kind: "draft",
							name: "local",
							exported: false,
							text: `const local = ${change("local")};`,
						},
					],
					["released", { kind: "history", path: history, exportName: "released" }],
					["durable", { kind: "module", path: "docs/durable.ts", exportName: "durable" }],
				]);
				expect(analysis.drafts).toMatchObject([
					{
						packages: ["@acme/widgets", "@acme/react"],
						assignments: [{}, {}, {}, {}],
					},
				]);
			}),
		);

		it.effect("follows a constant to the change it names", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[pendingPath]: timeout,
					[draftPath]: draft(
						"{ package: widgets, changes: [alias] }",
						`${useTimeout}\nconst alias = timeout;`,
					),
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.drafts).toMatchObject([
					{ assignments: [{ change: `${pendingPath}#timeout` }] },
				]);
			}),
		);

		const rejected: ReadonlyArray<readonly [reason: string, entries: string, body?: string]> = [
			["UnsupportedDraft", "...[widgets]"],
			["UnsupportedDraft", "{ package: widgets, changes: [...[timeout]] }", useTimeout],
			[
				"UnsupportedDraft",
				"{ package: widgets, changes }",
				`${useTimeout}\nconst changes = [timeout];`,
			],
			["UnsupportedDraft", "{ ...{ changes: [timeout] }, package: widgets }", useTimeout],
			[
				"UnsupportedDraft",
				"{ package: widgets, changes: [Math.random() > 1 ? timeout : timeout] }",
				useTimeout,
			],
			["UnknownPackage", "{ package: Object.assign(react), changes: [] }"],
			["UnknownPackage", '{ package: { _tag: "Package", name: String("x") }, changes: [] }'],
			[
				"LocalBinding",
				'{ package: widgets, changes: [ProjectChange.make("x", { bump, area: "docs" })`Text.`] }',
				'const bump = "patch";',
			],
			[
				"MultipleDrafts",
				"widgets",
				"export const other = ReleaseDraft.make(group, { packages: [] });",
			],
		];

		for (const [reason, entries, body] of rejected) {
			it.effect(`keeps every pending file after ${reason} for ${entries}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						[pendingPath]: timeout,
						[draftPath]: draft(entries, body),
						[otherDraftPath]: laterDraft("react"),
					});

					expect(problems(analysis)).toEqual({
						issues: [[reason, expect.stringContaining(draftPath)]],
						uncertain: [draftPath],
					});
					expect(consumption(analysis, otherDraftPath)).toEqual([
						{
							path: pendingPath,
							action: "retain",
							reason: "uncertain",
							subjects: [draftPath],
						},
					]);
				}),
			);
		}

		it.effect("reports a broken change once when two packages select it", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[draftPath]: draft(
						"{ package: widgets, changes: [local] }, { package: react, changes: [local] }",
						`const bump = "patch";
const local = ProjectChange.make("local", { bump, area: "docs" })\`Text.\`;`,
					),
				});

				expect(analysis.issues).toMatchObject([
					{ reason: "LocalBinding", subjects: ["bump"] },
				]);
			}),
		);

		it.effect("reports files of the drafts directory that hold no readable draft", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					".deltafold/drafts/copy.ts": `${draft("widgets").replace("export const next", "const base")}export const copy = { ...base };\n`,
					".deltafold/drafts/helper.ts": "export const helper = 1;\n",
					".deltafold/drafts/script.js": "export const draft = {};\n",
					".deltafold/drafts/syntax.ts": "export const draft = {;\n",
					".deltafold/drafts/types.d.ts": "export {};\n",
				});

				expect(
					new Set(
						analysis.issues.map(({ location, reason }) =>
							[reason, location.path].join(" "),
						),
					),
				).toEqual(
					new Set([
						"SyntaxError .deltafold/drafts/syntax.ts",
						"MultipleDrafts .deltafold/drafts/copy.ts",
						"MissingDraft .deltafold/drafts/helper.ts",
						"MissingDraft .deltafold/drafts/script.js",
					]),
				);
				expect(new Set(analysis.uncertain)).toEqual(
					new Set(
						["copy.ts", "helper.ts", "script.js", "syntax.ts"].map(
							(name) => `.deltafold/drafts/${name}`,
						),
					),
				);
			}),
		);

		it.effect("reports a package that the release does not have", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles(
					{ [draftPath]: draft("widgets, react") },
					{ packages: packages.slice(0, 1) },
				);

				expect(analysis.issues).toMatchObject([
					{ reason: "UnregisteredPackage", subjects: ["@acme/react"] },
				]);
				expect(analysis.uncertain).toEqual([]);
			}),
		);

		it.effect("rejects one change assigned to a package by two drafts", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[pendingPath]: timeout,
					[draftPath]: draft("{ package: widgets, changes: [timeout] }", useTimeout),
					[otherDraftPath]: laterDraft("widgets"),
				});

				expect(analysis.issues).toMatchObject([
					{
						reason: "DuplicateAssignment",
						subjects: ["rename-timeout", "@acme/widgets"],
						location: { path: otherDraftPath },
						related: [{ location: { path: draftPath } }],
					},
				]);
				expect(consumption(analysis, draftPath)).toMatchObject([
					{ action: "retain", reason: "unsupported" },
				]);
			}),
		);
	});

	describe("consumption", () => {
		it.effect("keeps a shared file until the last draft that uses it", () =>
			Effect.gen(function* () {
				const files = {
					[pendingPath]: timeout,
					[otherPath]: headers,
					[draftPath]: draft("{ package: widgets, changes: [timeout] }", useTimeout),
				};
				const both = yield* analyzeFiles({
					...files,
					[otherDraftPath]: laterDraft("react"),
				});
				const last = yield* analyzeFiles(files);
				const unselected = {
					path: otherPath,
					action: "retain",
					reason: "unselected",
					subjects: [],
				};

				expect(both.issues).toEqual([]);
				expect(consumption(both, draftPath)).toEqual([
					unselected,
					{
						path: pendingPath,
						action: "retain",
						reason: "shared",
						subjects: [otherDraftPath],
					},
				]);
				expect(consumption(last, draftPath)).toEqual([
					unselected,
					{ path: pendingPath, action: "consume" },
				]);
			}),
		);

		it.effect("keeps a file with a change that the draft leaves out", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({
					[otherPath]: `${headers}export const more = ${change("more")};\n`,
					[draftPath]: draft("{ package: widgets, changes: [headers] }", useHeaders),
				});

				expect(consumption(analysis, draftPath)).toEqual([
					{
						path: otherPath,
						action: "retain",
						reason: "partly-selected",
						subjects: ["more"],
					},
				]);
			}),
		);

		it.effect("keeps a file that a module of another project imports", () =>
			Effect.gen(function* () {
				const history = "packages/react/.deltafold/versions/1.0.0.ts";
				const analysis = yield* analyzeFiles({
					"packages/react/tsconfig.json": JSON.stringify({
						extends: "../../tsconfig.json",
						include: [".deltafold/**/*"],
					}),
					"packages/react/.deltafold/notes.ts":
						'export type { timeout } from "../../widgets/.deltafold/changes/timeout.ts";\n',
					[history]: "export {};\n",
					[pendingPath]: timeout,
					[draftPath]: draft("{ package: widgets, changes: [timeout] }", useTimeout),
				});

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(consumption(analysis, draftPath)).toEqual([
					{
						path: pendingPath,
						action: "retain",
						reason: "imported",
						subjects: ["packages/react/.deltafold/notes.ts"],
					},
				]);
				expect([...analysis.evidence.files.keys()]).toEqual(
					expect.arrayContaining([
						"packages/react/.deltafold/notes.ts",
						"packages/react/tsconfig.json",
						"tsconfig.json",
					]),
				);
			}),
		);

		it.effect("keeps every file for a draft that analysis does not know", () =>
			Effect.gen(function* () {
				const analysis = yield* analyzeFiles({ [otherPath]: headers });

				expect(consumption(analysis, draftPath)).toMatchObject([
					{ reason: "uncertain", subjects: [draftPath] },
				]);
			}),
		);
	});

	describe("version indexes", () => {
		const versions = "packages/widgets/.deltafold/versions";
		const header = "// This file was automatically generated by @deltafold/release@0.0.1\n";
		const modules = {
			[`${versions}/1.0.0.ts`]: `import { Version } from "deltafold";
export const version = Version.make("1.0.0", { changes: [] });
`,
			[`${versions}/1.1.0.ts`]: `import { Release, Version } from "deltafold";
import { version as previous } from "./1.0.0.ts";
export const version = Version.make("1.1.0", { previous, changes: [] });
export const release = Release.make(version, { date: "2026-12-01" });
`,
			[`${versions}/1.2.0.ts`]: `import { Release, Version } from "deltafold";
import { version as previous } from "./1.1.0.ts";
export const version = Version.make("1.2.0", { previous, changes: [] });
export const release = Release.make(version, { date: "2026-12-02" });
export const again = Release.make(version, { date: "2026-12-03" });
`,
		};
		const imports = `import { version as a } from "./1.0.0.ts";
import { release as rb, version as b } from "./1.1.0.ts";
import { again, release as rc, version as c } from "./1.2.0.ts";
`;
		const read = (text: string) => analyzeFiles({ ...modules, [`${versions}/index.ts`]: text });

		it.effect("reads an index without releases", () =>
			Effect.gen(function* () {
				const analysis = yield* read(
					`${header}import { version as v1 } from "./1.0.0.ts";\n\nexport const versions = [v1] as const;\n`,
				);

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.indexes).toEqual([
					{
						package: "@acme/widgets",
						path: `${versions}/index.ts`,
						generated: true,
						annotated: false,
						versions: [
							{
								id: "1.0.0",
								path: `${versions}/1.0.0.ts`,
								exportName: "version",
								release: undefined,
							},
						],
					},
				]);
			}),
		);

		it.effect("matches releases to versions by binding", () =>
			Effect.gen(function* () {
				const analysis = yield* read(
					`${imports}export const versions = [a, b, c] as const;\nexport const releases = [rc, rb] as const;\n`,
				);

				expect(problems(analysis)).toEqual({ issues: [], uncertain: [] });
				expect(analysis.indexes).toMatchObject([
					{
						generated: false,
						annotated: true,
						versions: [
							{ id: "1.0.0", release: undefined },
							{
								id: "1.1.0",
								release: { path: `${versions}/1.1.0.ts`, exportName: "release" },
							},
							{
								id: "1.2.0",
								release: { path: `${versions}/1.2.0.ts`, exportName: "release" },
							},
						],
					},
				]);
			}),
		);

		const rejected: ReadonlyArray<readonly [reason: string, body: string]> = [
			["MissingRelease", "export const versions = [a, b, c];\nexport const releases = [rb];"],
			[
				"UnlistedRelease",
				"export const versions = [a, b];\nexport const releases = [rb, rc];",
			],
			[
				"DuplicateRelease",
				"export const versions = [b, c];\nexport const releases = [rb, rc, again];",
			],
			["UnsupportedIndex", "export const versions = [a, a];"],
			["UnsupportedIndex", "export const versions = [a, ...[b]];"],
			["UnsupportedIndex", "export const versions = [a];\nexport const extra = 1;"],
			["UnsupportedIndex", "export const releases = [];"],
			["UnsupportedIndex", "export const versions = [a];\nexport const versions = [];"],
			[
				"UnsupportedIndex",
				"export const versions = [a];\nexport const releases = [];\nexport const releases = [];",
			],
		];

		for (const [reason, body] of rejected) {
			it.effect(`reports ${reason} for ${body.replaceAll("\n", " ")}`, () =>
				Effect.gen(function* () {
					const analysis = yield* analyzeFiles({
						...modules,
						[`${versions}/index.ts`]: `${imports}${body}\n`,
						[otherPath]: headers,
						[draftPath]: draft("{ package: widgets, changes: [headers] }", useHeaders),
					});

					expect(analysis.issues.map((issue) => issue.reason)).toEqual([reason]);
					expect(analysis.uncertain).toEqual([`${versions}/index.ts`]);
					expect(consumption(analysis, draftPath)).toMatchObject([
						{ action: "retain", reason: "uncertain" },
					]);
					expect(analysis.indexes).toEqual([]);
				}),
			);
		}
	});

	describe("evidence", () => {
		it.effect("starts no compiler in a workspace without release files", () => {
			const memory = memoryWorkspace({});

			return Effect.gen(function* () {
				const analysis = yield* analyze({ packages });

				expect(analysis).toMatchObject({ changes: [], drafts: [], issues: [] });
				expect(memory.opened()).toBe(0);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		it.effect("finds files that were added, removed, or changed later", () => {
			const memory = memoryWorkspace({
				[pendingPath]: `\uFEFF${timeout}`,
				[otherPath]: headers,
				[draftPath]: draft("{ package: widgets, changes: [timeout] }", useTimeout),
			});

			return Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const { evidence, issues } = yield* analyze({ packages });
				expect(issues).toEqual([]);
				expect(evidence.files.get(pendingPath)).toBe(`\uFEFF${timeout}`);
				expect(yield* changedPaths(workspace, evidence)).toEqual([]);

				memory.files.set(`${root}/${pendingPath}`, timeout);
				memory.files.delete(`${root}/${otherPath}`);
				memory.files.set(`${root}/${otherDraftPath}`, laterDraft("react"));
				memory.files.set(`${root}/docs/links.ts`, "export const guide = 1;\n");
				memory.files.set(`${root}/docs/unrelated.ts`, "");

				expect(yield* changedPaths(workspace, evidence)).toEqual([
					otherPath,
					"docs/links.ts",
					otherDraftPath,
					pendingPath,
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
				Effect.provide(memory.layer),
			);
		});

		it.effect("rejects a directory that is a pattern or leaves the root", () =>
			Effect.gen(function* () {
				for (const directory of ["packages/*", "../other"]) {
					const failure = yield* analyzeFiles(
						{},
						{ packages: [{ name: "x", directory }] },
					).pipe(Effect.flip);

					expect(failure).toMatchObject({
						_tag: "@deltafold/typescript/ReadFailed",
						reason: "pattern",
					});
				}
			}),
		);
	});
});
