// Runs the documented release flow on real files. Node loads the registration modules, so
// they import the built packages through their published exports.
import { linkSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Predicate, Result } from "effect";
import type { Scope } from "effect";

import {
	DependentsPolicy,
	ReleaseChange,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
} from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { Workspace } from "@deltafold/release/workspace";
import type { ManifestHandler } from "@deltafold/release/workspace";
import { History, Package, Version } from "deltafold";

const packages = fileURLToPath(new URL("../..", import.meta.url));

const registration = (name: string, exportName: string, register: string) =>
	`import { definePackage } from "@deltafold/release/workspace";
import { Npm } from "@deltafold/release/npm";
import { History, Package } from "deltafold";
import { version } from "./versions/1.0.0.ts";

export const ${exportName} = Package.make("${name}", {
	history: History.make({ versions: [version], migrations: [] }),
});
export { ${exportName} as model };

export default ${register};
`;

const version = `import { Version } from "deltafold";

export const version = Version.make("1.0.0", { changes: [] });
`;

const manifest = (name: string, dependencies?: Record<string, string>) =>
	`${JSON.stringify({ name, version: "1.0.0", type: "module", dependencies }, undefined, 2)}\n`;

const files = {
	"package.json": manifest("acme"),
	".deltafold/package.ts": registration("acme", "acme", "acme"),
	".deltafold/versions/1.0.0.ts": version,
	"packages/widgets/package.template.json": manifest("@acme/widgets"),
	"packages/widgets/.deltafold/package.ts": registration(
		"@acme/widgets",
		"widgets",
		`definePackage(widgets, { manifest: Npm.manifest({ path: "package.template.json" }) })`,
	),
	"packages/widgets/.deltafold/versions/1.0.0.ts": version,
	"packages/adapter/package.json": manifest("@acme/adapter", { "@acme/widgets": "^1.0.0" }),
	"packages/adapter/.deltafold/package.ts": registration(
		"@acme/adapter",
		"adapter",
		"definePackage(adapter)",
	),
	"packages/adapter/.deltafold/versions/1.0.0.ts": version,
	"changes/rename.ts": `import { change } from "../change.ts";

export const rename = change.make("rename-timeout", { bump: "major" })\`Rename timeout.\`;
`,
	"change.ts": `import { ReleaseChange } from "@deltafold/release";

export const change = ReleaseChange.define();
`,
};

const require = createRequire(import.meta.url);
const load = (path: string) => Effect.sync((): unknown => require(path));

const modelIn = (path: string) =>
	Effect.map(load(path), (exports) => {
		const model = Predicate.isObject(exports) ? exports.model : undefined;

		if (!Package.isPackage(model)) throw new Error(`${path} exports no model`);

		return model;
	});

describe("a workspace on disk", () => {
	it.effect(
		"discovers root and nested packages, then releases them",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const root = (yield* fs.makeTempDirectoryScoped({
					prefix: "deltafold-release-",
				})).replaceAll("\\", "/");

				for (const [path, text] of Object.entries(files)) {
					const target = `${root}/${path}`;
					yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), {
						recursive: true,
					});
					yield* fs.writeFileString(target, text);
				}

				yield* fs.makeDirectory(`${root}/node_modules/@deltafold`, { recursive: true });
				// Windows creates a junction without extra privileges; elsewhere this is a symlink.
				symlinkSync(`${packages}/deltafold`, `${root}/node_modules/deltafold`, "junction");
				symlinkSync(
					`${packages}/release`,
					`${root}/node_modules/@deltafold/release`,
					"junction",
				);

				const workspace = yield* Workspace.discover({ root, adapter: Npm, load });
				expect(workspace.packages.map(({ dir, package: pkg }) => [dir, pkg.name])).toEqual([
					["", "acme"],
					["packages/adapter", "@acme/adapter"],
					["packages/widgets", "@acme/widgets"],
				]);

				const widgets = yield* modelIn(`${root}/packages/widgets/.deltafold/package.ts`);
				const adapter = yield* modelIn(`${root}/packages/adapter/.deltafold/package.ts`);
				const change = ReleaseChange.define();
				const group = ReleaseGroup.make("widgets", {
					packages: [widgets, adapter],
					definitions: { change },
					versioning: {
						strategy: SemVerStrategy.make({ bump: ({ metadata }) => metadata.bump }),
					},
					dependents: DependentsPolicy.auto(),
				});
				const { input, snapshot } = yield* Workspace.resolve(workspace, group, {
					packages: [
						{
							package: widgets,
							changes: [
								change.make("rename-timeout", { bump: "major" })`Rename timeout.`,
							],
						},
					],
				});
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(group, input)),
				);
				const prepared = yield* ReleaseFiles.prepare(plan, {
					pending: ["changes/*.ts"],
					snapshot,
				});
				yield* ReleaseFiles.apply(prepared);

				const read = (path: string) => fs.readFileString(`${root}/${path}`);
				expect(yield* read("packages/widgets/package.template.json")).toContain(
					'"version": "2.0.0"',
				);
				expect(yield* read("packages/adapter/package.json")).toContain(
					'"@acme/widgets": "^2.0.0"',
				);
				expect(yield* read("package.json")).toBe(files["package.json"]);
				expect(
					yield* load(`${root}/packages/widgets/.deltafold/versions/2.0.0.ts`),
				).toMatchObject({ version: { id: "2.0.0", previous: { id: "1.0.0" } } });
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test runs one program on the real filesystem
				Effect.provide(NodeFileSystem.layer),
			),
		30_000,
	);
});

const packageNamed = (name: string) =>
	Package.make(name, {
		history: History.make({
			versions: [Version.make("1.0.0", { changes: [] })],
			migrations: [],
		}),
	});

// One JSON file with a shared version, which a handler reads for whichever package it names.
const sharedManifest = (path: string, name?: string): ManifestHandler => ({
	...Npm.manifest({ path }),
	read: (text) => Result.map(Npm.manifest().read(text), (found) => ({ ...found, name })),
});

const inWorkspace = <A, E>(
	use: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = (yield* fs.makeTempDirectoryScoped({
			prefix: "deltafold-release-",
		})).replaceAll("\\", "/");
		yield* fs.makeDirectory(`${root}/core`);
		yield* fs.writeFileString(`${root}/core/shared.json`, manifest("core", { core: "1.0.0" }));
		symlinkSync(`${root}/core`, `${root}/link`, "junction");

		return yield* use(root);
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test runs one program on the real filesystem
		Effect.provide(NodeFileSystem.layer),
	);

describe("a manifest with two paths", () => {
	const core = packageNamed("core");
	const docs = packageNamed("docs");
	const change = ReleaseChange.define();
	const group = ReleaseGroup.make("core", {
		packages: [core],
		definitions: { change },
		versioning: { strategy: SemVerStrategy.make({ bump: ({ metadata }) => metadata.bump }) },
		dependents: DependentsPolicy.auto({ external: "edit" }),
	});
	const selection = {
		packages: [{ package: core, changes: [change.make("break", { bump: "major" })`Break.`] }],
	} as const;
	const resolveWith = (root: string, docsPath: string) =>
		Workspace.resolve(
			Workspace.make({
				root,
				adapter: Npm,
				packages: [
					{ dir: "core", package: core, manifest: sharedManifest("shared.json", "core") },
					{ dir: "", package: docs, manifest: sharedManifest(docsPath, "docs") },
				],
			}),
			group,
			selection,
		);

	it.effect("cannot be registered through a link", () =>
		inWorkspace((root) =>
			Effect.gen(function* () {
				expect(yield* Effect.flip(resolveWith(root, "link/shared.json"))).toMatchObject({
					issues: [
						{
							reason: "InvalidRegistration",
							subjects: ["core/shared.json", "link/shared.json"],
						},
					],
				});
			}),
		),
	);

	it.effect("cannot be registered through a hard link", () =>
		inWorkspace((root) =>
			Effect.gen(function* () {
				linkSync(`${root}/core/shared.json`, `${root}/docs.json`);

				expect(yield* Effect.flip(resolveWith(root, "docs.json"))).toMatchObject({
					issues: [
						{
							reason: "InvalidRegistration",
							subjects: ["core/shared.json", "docs.json"],
						},
					],
				});
			}),
		),
	);

	it.effect("cannot be registered in another case where the file system ignores case", () =>
		inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const ignoresCase = yield* fs.exists(`${root}/core/SHARED.json`);

				if (!ignoresCase)
					yield* fs.writeFileString(`${root}/core/SHARED.json`, manifest("docs"));

				const resolved = yield* Effect.result(resolveWith(root, "core/SHARED.json"));

				expect(Result.isFailure(resolved)).toBe(ignoresCase);
			}),
		),
	);

	it.each(["link/shared.json", "hard.json"])("cannot be edited as %s", (alias) =>
		Effect.runPromise(
			Effect.scoped(
				inWorkspace((root) =>
					Effect.gen(function* () {
						linkSync(`${root}/core/shared.json`, `${root}/hard.json`);
						const { input, snapshot } = yield* Workspace.resolve(
							Workspace.make({
								root,
								adapter: { ...Npm, manifest: () => sharedManifest("shared.json") },
								packages: [
									{
										dir: "core",
										package: core,
										manifest: sharedManifest("shared.json", "core"),
									},
								],
							}),
							group,
							{
								...selection,
								requirements: [
									{
										dependency: core,
										dependent: "outsider",
										range: "1.0.0",
										manifest: alias,
									},
								],
							},
						);
						const plan = Result.getOrThrow(
							ReleasePlan.calculate(ReleaseDraft.make(group, input)),
						);

						expect(
							yield* Effect.flip(
								ReleaseFiles.prepare(plan, { pending: [], snapshot }),
							),
						).toMatchObject({
							issues: expect.arrayContaining([
								expect.objectContaining({
									reason: "ManifestMismatch",
									subjects: ["core/shared.json", alias],
								}),
							]),
						});
					}),
				),
			),
		),
	);

	it.effect("is stale when its link leads to another file", () =>
		inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const original = yield* fs.readFileString(`${root}/core/shared.json`);
				yield* fs.writeFileString(`${root}/previous.ts`, version);
				yield* fs.writeFileString(
					`${root}/break.ts`,
					files["changes/rename.ts"].replace("rename-timeout", "break"),
				);
				yield* fs.makeDirectory(`${root}/docs`);
				yield* fs.writeFileString(`${root}/docs/shared.json`, original);
				const redirect = (target: string) => {
					rmSync(`${root}/link`);
					symlinkSync(`${root}/${target}`, `${root}/link`, "junction");
				};
				const { input, snapshot } = yield* Workspace.resolve(
					Workspace.make({
						root,
						adapter: Npm,
						packages: [
							{
								dir: "link",
								package: core,
								manifest: sharedManifest("shared.json", "core"),
							},
						],
					}),
					group,
					selection,
				);
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(group, input)),
				);
				const options = {
					pending: ["break.ts"],
					previous: [
						{
							package: "core",
							version: "1.0.0",
							module: "previous.ts",
							exportName: "version",
						},
					],
					snapshot,
				};
				const prepared = yield* ReleaseFiles.prepare(plan, options);
				redirect("docs");

				expect(yield* Effect.flip(ReleaseFiles.prepare(plan, options))).toMatchObject({
					issues: [{ reason: "StaleSource", subjects: ["link/shared.json"] }],
				});
				expect(yield* Effect.flip(ReleaseFiles.apply(prepared))).toMatchObject({
					_tag: "@deltafold/release/StalePlan",
					paths: ["link/shared.json"],
				});
				expect(yield* fs.readFileString(`${root}/docs/shared.json`)).toBe(original);
				expect(yield* fs.exists(`${root}/docs/.deltafold`)).toBe(false);

				redirect("core");
				yield* ReleaseFiles.apply(prepared);

				expect(yield* fs.readFileString(`${root}/core/shared.json`)).toContain("2.0.0");
				expect(yield* fs.readFileString(`${root}/docs/shared.json`)).toBe(original);
			}),
		),
	);
});
