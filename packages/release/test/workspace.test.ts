import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Array as Arr, Effect, Result, Struct } from "effect";

import {
	DependentsPolicy,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
} from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { definePackage, Workspace } from "@deltafold/release/workspace";
import type { Adapter, ManifestHandler } from "@deltafold/release/workspace";
import { History, Package, Version } from "deltafold";
import { Cargo, VersionlessCargo } from "./__fixtures__/cargo.ts";
import { memoryFs } from "./__fixtures__/memory-fs.ts";
import { packageWith, ProjectChange, retries, timeout } from "./__fixtures__/packages.ts";

const root = "/ws";
const app = packageWith("@acme/app", ["1.5.2"]);
const widgets = packageWith("@acme/widgets", ["1.5.2"]);
const parser = packageWith("acme-parser", ["1.5.2"]);
const docs = packageWith("@acme/docs", ["0.1.0"]);
const fresh = packageWith("@acme/fresh", []);

const npmFile = (name: string, version: string | undefined, rest: object = {}) =>
	`${JSON.stringify({ name, version, ...rest }, undefined, "\t")}\n`;

const cargoFile = (name: string, version: string, sections = "") =>
	`[package]\nname = "${name}"\nversion = "${version}"\n${sections}`;

const pendingChange = (id: string, bump: "minor" | "major") =>
	`import { ProjectChange } from "../change.ts";\n\nexport const change = ProjectChange.make("${id}", { bump: "${bump}", area: "api" })\`Text.\`;\n`;

const widgetsManifest = `${root}/packages/widgets/package.json`;
const parserManifest = `${root}/crates/parser/Cargo.toml`;
const appManifest = `${root}/package.json`;
const docsManifest = `${root}/docs/package.json`;
const previousModule = "export const version = undefined;\n";

const files = {
	[`${root}/changes/retries.ts`]: pendingChange("add-retries", "minor"),
	[`${root}/packages/widgets/.deltafold/versions/1.5.2.ts`]: previousModule,
	[`${root}/crates/parser/.deltafold/versions/1.5.2.ts`]: previousModule,
	[appManifest]: npmFile("@acme/app", undefined, { devDependencies: { "acme-parser": "1.5.2" } }),
	[widgetsManifest]: npmFile("@acme/widgets", "1.5.2"),
	[parserManifest]: cargoFile("acme-parser", "1.5.2", `\n[dependencies]\nacme-core = "1.5.2"\n`),
	[docsManifest]: npmFile("@acme/docs", "0.1.0", { dependencies: { "@acme/widgets": "1.5.2" } }),
};

const strategy = SemVerStrategy.make({
	definitions: { change: ProjectChange },
	bump: (change) => change.metadata.bump,
});

const groupOf = <const Rs extends ReadonlyArray<ReleaseGroup.Member<typeof retries.metadata>>>(
	packages: Rs,
	dependents: DependentsPolicy.Policy = DependentsPolicy.auto(),
) =>
	ReleaseGroup.make("widgets", {
		packages,
		definitions: { change: ProjectChange },
		versioning: { strategy, drift: "any" },
		dependents,
	});

const group = groupOf([widgets, parser]);

const registered = [
	{ dir: "", package: app },
	{ dir: "packages/widgets", package: widgets },
	{ dir: "crates/parser", package: parser, adapter: Cargo },
	{ dir: "docs", package: docs },
];

const workspaceOf = (packages: Workspace.Config["packages"], adapter: Adapter = Npm) =>
	Workspace.make({ root, adapter, packages });

const workspace = workspaceOf(registered);
const releaseWidgets = { packages: [{ package: widgets, changes: [retries] }] } as const;

const issuesOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.map(Effect.flip(effect), (error) =>
		"issues" in error && Array.isArray(error.issues)
			? error.issues.map((entry: { readonly reason: string; readonly message: string }) => [
					entry.reason,
					entry.message,
				])
			: error,
	);

const reasonsOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.map(issuesOf(effect), (issues) =>
		Array.isArray(issues) ? issues.map(([reason]) => reason) : issues,
	);

const idsOf = (plan: ReleasePlan.ReleasePlan) =>
	plan.versions.map((entry) => [entry.package, entry.version.id]);

const discover = (
	exports: Readonly<Record<string, unknown>>,
	options: {
		readonly include?: ReadonlyArray<string>;
		readonly exclude?: ReadonlyArray<string>;
	} = {},
) => {
	const loaded: Array<string> = [];
	const { provide } = memoryFs(
		Object.fromEntries(Object.keys(exports).map((path) => [`${root}/${path}`, path])),
	);

	return Effect.map(
		Workspace.discover({
			root,
			adapter: Npm,
			...options,
			load: (path) =>
				Effect.sync(() => {
					loaded.push(path);
					return exports[path.slice(root.length + 1)];
				}),
		}),
		(found) => ({ found, loaded }),
	).pipe(provide);
};

const invalid = (registration: object) => ({
	default: { _tag: "PackageRegistration", ...registration },
});

describe("Workspace.discover", () => {
	const modules = {
		".deltafold/package.ts": { app, default: app },
		"packages/widgets/.deltafold/package.ts": { widgets, default: widgets },
		"crates/parser/.deltafold/package.ts": {
			parser,
			default: definePackage(parser, { adapter: Cargo }),
		},
	};

	it.effect("binds root and nested packages to the directory that holds .deltafold", () =>
		Effect.gen(function* () {
			const { found, loaded } = yield* discover({
				...modules,
				"node_modules/@acme/dep/.deltafold/package.ts": { default: docs },
				"packages/widgets/node_modules/dep/.deltafold/package.ts": { default: docs },
				".git/worktree/.deltafold/package.ts": { default: docs },
			});

			expect(found.packages).toEqual([
				{ dir: "", package: app },
				expect.objectContaining({ dir: "crates/parser", package: parser, adapter: Cargo }),
				{ dir: "packages/widgets", package: widgets },
			]);
			expect(loaded).toEqual([
				`${root}/.deltafold/package.ts`,
				`${root}/crates/parser/.deltafold/package.ts`,
				`${root}/packages/widgets/.deltafold/package.ts`,
			]);
		}),
	);

	it.effect("narrows discovery with include and exclude", () =>
		Effect.gen(function* () {
			const { found } = yield* discover(modules, {
				include: ["{packages,crates}/*/.deltafold/package.ts"],
				exclude: ["crates/**"],
			});

			expect(found.packages.map(({ dir }) => dir)).toEqual(["packages/widgets"]);
		}),
	);

	it.effect("refuses modules that cannot register a package", () =>
		Effect.gen(function* () {
			expect(
				yield* issuesOf(
					discover(
						{
							"a/.deltafold/package.ts": { widgets },
							"b/.deltafold/package.ts": undefined,
							"c/package.ts": { default: widgets },
						},
						{ include: ["*/.deltafold/package.ts", "*/package.ts", "../outside/*.ts"] },
					),
				),
			).toEqual([
				["OutsideWorkspace", expect.stringContaining("../outside/*.ts")],
				["InvalidRegistration", expect.stringContaining("a/.deltafold/package.ts must")],
				["InvalidRegistration", expect.stringContaining("b/.deltafold/package.ts must")],
				["InvalidRegistration", expect.stringContaining("c/package.ts is not")],
			]);
		}),
	);

	it.effect("refuses registrations with malformed fields", () =>
		Effect.gen(function* () {
			expect(
				yield* issuesOf(
					discover({
						"a/.deltafold/package.ts": invalid({}),
						"b/.deltafold/package.ts": { default: { _tag: "Package", name: "b" } },
						"c/.deltafold/package.ts": invalid({
							package: widgets,
							adapter: { ranges: Npm.ranges },
							manifest: Npm.manifest,
							ranges: {},
							requirements: [{ kind: "build" }],
						}),
						"d/.deltafold/package.ts": invalid({
							package: widgets,
							adapter: {
								...Npm,
								manifest: ({ path }: { readonly path: string }) =>
									Npm.manifest({ path }),
							},
						}),
						"g/.deltafold/package.ts": invalid({
							package: widgets,
							adapter: { ...Npm, manifest: () => ({}) },
						}),
						"e/.deltafold/package.ts": invalid({
							package: widgets,
							manifest: { ...Npm.manifest(), kinds: [false] },
						}),
						"f/.deltafold/package.ts": invalid({
							package: widgets,
							manifest: { ...Npm.manifest(), followUp: 42 },
						}),
					}),
				),
			).toEqual([
				[
					"InvalidRegistration",
					expect.stringContaining("a/.deltafold/package.ts registers"),
				],
				["InvalidRegistration", expect.stringContaining("invalid value for package")],
				[
					"InvalidRegistration",
					expect.stringContaining("adapter, manifest, ranges, requirements"),
				],
				["InvalidRegistration", expect.stringMatching(/^d\/.* value for adapter\.$/)],
				["InvalidRegistration", expect.stringMatching(/^e\/.* value for manifest\.$/)],
				["InvalidRegistration", expect.stringMatching(/^f\/.* value for manifest\.$/)],
				["InvalidRegistration", expect.stringMatching(/^g\/.* value for adapter\.$/)],
			]);
		}),
	);

	it.effect("calls an adapter that returns no handler once", () =>
		Effect.gen(function* () {
			let calls = 0;
			const manifest = () => {
				calls++;
			};

			expect(
				yield* issuesOf(
					discover({
						"a/.deltafold/package.ts": invalid({
							package: widgets,
							adapter: { ...Npm, manifest },
						}),
					}),
				),
			).toEqual([["InvalidRegistration", expect.stringContaining("value for adapter")]]);
			expect(calls).toBe(1);
		}),
	);

	it.effect("refuses two directories that register the same package", () =>
		Effect.gen(function* () {
			expect(
				yield* issuesOf(
					discover({
						...modules,
						"packages/copy/.deltafold/package.ts": { default: widgets },
					}),
				),
			).toEqual([
				[
					"DuplicatePackage",
					`@acme/widgets is registered in "packages/copy" and "packages/widgets". Register each package once.`,
				],
			]);
		}),
	);

	it.effect("fails with the loader's own error", () => {
		const { provide } = memoryFs({ [`${root}/.deltafold/package.ts`]: "" });

		return Effect.gen(function* () {
			const failed = yield* Effect.flip(
				Workspace.discover({
					root,
					adapter: Npm,
					load: () => Effect.fail({ _tag: "SyntaxError" } as const),
				}),
			);

			expect(failed).toEqual({ _tag: "SyntaxError" });
		}).pipe(provide);
	});
});

const planFor = (pkg: Package.Package, previous?: string) =>
	Effect.gen(function* () {
		const only = groupOf([pkg]);
		const { input } = yield* Workspace.resolve(
			workspaceOf([{ dir: "crates/parser", package: pkg, adapter: VersionlessCargo }]),
			only,
			{
				packages: [
					{
						package: pkg,
						changes: [retries],
						...(previous === undefined ? {} : { previous }),
					},
				],
			},
		);
		const result = ReleasePlan.calculate(ReleaseDraft.make(only, input));

		return Result.isSuccess(result) ? idsOf(result.success) : result.failure.reason;
	});

const requiring = (
	requirements: Workspace.WorkspacePackage["requirements"],
	target: Package.Package = parser,
) =>
	workspaceOf(
		registered.map((entry) =>
			entry.package === target && requirements !== undefined
				? { ...entry, requirements }
				: entry,
		),
	);
const planWith = (from: Workspace.Workspace) =>
	Effect.map(Workspace.resolve(from, group, releaseWidgets), ({ input }) =>
		ReleasePlan.calculate(ReleaseDraft.make(group, input)),
	);

const widgetsWith = (versions: ReadonlyArray<Version.Version>) =>
	Package.make("@acme/widgets", { history: History.make({ versions, migrations: [] }) });

describe("Workspace.resolve", () => {
	it.effect("reads members through their own adapters and keeps other packages external", () => {
		const { provide } = memoryFs(files);

		return Effect.gen(function* () {
			const { input } = yield* Workspace.resolve(workspace, group, {
				packages: [
					{ package: widgets, changes: [retries] },
					{ package: parser, changes: [retries] },
				],
			});
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(group, input)));

			expect(input.previous).toEqual(
				new Map([
					["@acme/widgets", "1.5.2"],
					["acme-parser", "1.5.2"],
				]),
			);
			expect(idsOf(plan)).toEqual([
				["@acme/widgets", "1.6.0"],
				["acme-parser", "1.6.0"],
			]);
			expect(
				plan.dependents.map(({ dependent, external, release, edit }) => ({
					dependent,
					external,
					release,
					edit,
				})),
			).toEqual([
				{ dependent: "@acme/app", external: true, release: null, edit: null },
				{ dependent: "@acme/docs", external: true, release: null, edit: null },
			]);
			expectTypeOf(input.packages[0].previous).toEqualTypeOf<string | undefined>();
		}).pipe(provide);
	});

	it.effect("refuses members without exactly one location and model", () => {
		const { provide } = memoryFs(files);
		const diverged = packageWith("@acme/widgets", ["1.5.2", "1.6.0"]);

		return Effect.gen(function* () {
			expect(
				yield* issuesOf(
					Workspace.resolve(
						workspace,
						groupOf([
							diverged,
							fresh,
							{
								package: parser,
								files: ReleaseFiles.at("crates/parser", { manifest: "Cargo.toml" }),
							},
						]),
						{ packages: [] },
					),
				),
			).toEqual([
				["InvalidRegistration", expect.stringContaining("different history")],
				["MissingSource", expect.stringContaining("Register @acme/fresh")],
				["InvalidRegistration", expect.stringContaining("Remove files from the group")],
			]);
		}).pipe(provide);
	});

	it.effect("refuses a selected model whose versions or predecessors differ", () => {
		const first = Version.make("1.0.0", { changes: [] });
		const second = Version.make("1.5.2", { previous: first, changes: [] });
		const modelOf = (previous: Version.Version) =>
			Package.make("acme-parser", {
				history: History.make({
					versions: [first, second, Version.make("2.0.0", { previous, changes: [] })],
					migrations: [],
				}),
			});
		const forked = modelOf(first);
		const { provide } = memoryFs({
			...files,
			[`${root}/packages/fresh/package.json`]: npmFile("@acme/fresh", "1.0.0"),
		});
		const from = workspaceOf([
			{ dir: "crates/parser", package: forked, adapter: VersionlessCargo },
			{ dir: "packages/fresh", package: fresh },
		]);

		return Effect.gen(function* () {
			const refused = [
				["InvalidRegistration", expect.stringContaining("selected for this release")],
			];

			expect(
				yield* issuesOf(
					Workspace.resolve(from, groupOf([forked]), {
						packages: [{ package: modelOf(second), changes: [retries] }],
					}),
				),
			).toEqual(refused);
			expect(
				yield* issuesOf(
					Workspace.resolve(from, groupOf([{ package: fresh, initial: "0.1.0" }]), {
						packages: [
							{ package: packageWith("@acme/fresh", ["1.0.0"]), changes: [retries] },
						],
					}),
				),
			).toEqual(refused);
		}).pipe(provide);
	});

	it.effect("accepts a selected model that lists the same versions in another order", () => {
		const { provide } = memoryFs(files);
		const first = Version.make("1.0.0", { changes: [] });
		const second = Version.make("1.5.2", { previous: first, changes: [] });
		const model = widgetsWith([first, second]);

		return Effect.gen(function* () {
			const { input } = yield* Workspace.resolve(
				workspaceOf([{ dir: "packages/widgets", package: model }]),
				groupOf([model]),
				{ packages: [{ package: widgetsWith([second, first]), changes: [retries] }] },
			);

			expect(input.packages[0].previous).toBe("1.5.2");
		}).pipe(provide);
	});

	it.effect("refuses two packages registered with one manifest", () => {
		const { provide } = memoryFs(files);
		const manifest = Npm.manifest({ path: "../shared.json" });

		return Effect.gen(function* () {
			expect(
				yield* issuesOf(
					Workspace.resolve(
						workspaceOf([
							{ dir: "widgets", package: widgets, manifest },
							{ dir: "docs", package: docs, manifest },
						]),
						groupOf([widgets]),
						releaseWidgets,
					),
				),
			).toEqual([
				[
					"InvalidRegistration",
					"@acme/widgets and @acme/docs are both registered with shared.json. Give each package its own manifest.",
				],
			]);
		}).pipe(provide);
	});

	it.effect("refuses duplicate packages and paths outside the root", () => {
		const { provide } = memoryFs(files);

		return Effect.gen(function* () {
			expect(
				yield* reasonsOf(
					Workspace.resolve(
						workspaceOf([
							...registered,
							{ dir: "copy", package: widgets },
							{ dir: "../elsewhere", package: fresh },
						]),
						group,
						releaseWidgets,
					),
				),
			).toEqual(["DuplicatePackage", "OutsideWorkspace", "OutsideWorkspace"]);
		}).pipe(provide);
	});

	it.each([
		["another package's manifest", npmFile("@acme/other", "1.5.2"), "it is named @acme/other"],
		["a manifest without a version", npmFile("@acme/widgets", undefined), "it has no version"],
		["invalid JSON", "{", "it is not valid JSON"],
		["a missing manifest", undefined, "it does not exist"],
	])("refuses %s for a member", (_, text, reason) => {
		const { files: written, provide } = memoryFs(files);

		if (text === undefined) written.delete(widgetsManifest);
		else written.set(widgetsManifest, text);

		return Effect.runPromise(
			Effect.gen(function* () {
				expect(
					yield* issuesOf(Workspace.resolve(workspace, group, releaseWidgets)),
				).toEqual([["ManifestMismatch", expect.stringContaining(reason)]]);
			}).pipe(provide),
		);
	});

	it.effect("never adopts a manifest version for a package without a history", () => {
		const { provide } = memoryFs({
			...files,
			[`${root}/packages/fresh/package.json`]: npmFile("@acme/fresh", "4.7.2"),
		});
		const withFresh = workspaceOf([...registered, { dir: "packages/fresh", package: fresh }]);
		const packages = [{ package: fresh, changes: [retries] }] as const;

		return Effect.gen(function* () {
			const unstated = groupOf([fresh]);
			const missing = yield* Workspace.resolve(withFresh, unstated, { packages });

			expect(ReleasePlan.calculate(ReleaseDraft.make(unstated, missing.input))).toMatchObject(
				{ failure: { reason: "UnknownPrevious" } },
			);

			const explicit = groupOf([{ package: fresh, initial: "0.1.0" }]);
			const { input } = yield* Workspace.resolve(withFresh, explicit, { packages });

			expect(input.packages[0]).not.toHaveProperty("previous");
			expect(
				idsOf(Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(explicit, input)))),
			).toEqual([["@acme/fresh", "0.1.0"]]);
		}).pipe(provide);
	});

	it.effect("starts a versionless member from a stated version or its only head", () => {
		const root152 = Version.make("1.5.2", { changes: [] });
		const forked = Package.make("acme-parser", {
			history: History.make({
				versions: [
					root152,
					Version.make("1.6.0", { previous: root152, changes: [] }),
					Version.make("2.0.0", { previous: root152, changes: [] }),
				],
				migrations: [],
			}),
		});
		const { provide } = memoryFs(files);
		return Effect.gen(function* () {
			expect(yield* planFor(parser)).toEqual([["acme-parser", "1.6.0"]]);
			expect(yield* planFor(forked)).toBe("PreviousRequired");
			expect(yield* planFor(forked, "2.0.0")).toEqual([["acme-parser", "2.1.0"]]);
			expect(yield* planFor(packageWith("acme-parser", []))).toBe("NoPrevious");
		}).pipe(provide);
	});

	it.effect("merges registered requirements with the ones manifests declare", () => {
		const { provide } = memoryFs(files);
		return Effect.gen(function* () {
			const rangeless = yield* planWith(requiring([{ dependency: widgets }]));
			expect(idsOf(Result.getOrThrow(rangeless))).toEqual([
				["@acme/widgets", "1.6.0"],
				["acme-parser", "1.5.3"],
			]);

			const custom = yield* planWith(
				requiring([{ dependency: "@acme/widgets", kind: "codegen" }]),
			);
			expect(idsOf(Result.getOrThrow(custom))).toEqual([["@acme/widgets", "1.6.0"]]);
			expect(Result.getOrThrow(custom).dependents).toContainEqual(
				expect.objectContaining({ dependent: "acme-parser", kind: "codegen" }),
			);

			const agreeing = yield* planWith(
				requiring([{ dependency: widgets, range: "1.5.2" }], docs),
			);
			expect(
				Result.getOrThrow(agreeing).dependents.filter(
					({ dependent }) => dependent === docs.name,
				),
			).toHaveLength(1);

			const conflicting = yield* planWith(
				requiring([{ dependency: widgets, range: "^1.0.0" }], docs),
			);
			expect(conflicting).toMatchObject({ failure: { reason: "RequirementConflict" } });
		}).pipe(provide);
	});

	it.effect("scans unregistered manifests but refuses copies of registered ones", () => {
		const { files: written, provide } = memoryFs({
			...files,
			[`${root}/examples/demo/package.json`]: npmFile("demo", undefined, {
				dependencies: { "@acme/widgets": "^1.0.0" },
			}),
		});
		const options = {
			...releaseWidgets,
			manifests: ["examples/*/package.json", "packages/*/package.json"],
		};

		return Effect.gen(function* () {
			const { input } = yield* Workspace.resolve(workspace, group, options);
			expect(input.requirements.map(({ dependent }) => dependent)).toEqual([
				"@acme/app",
				"@acme/docs",
				"demo",
			]);

			written.set(`${root}/examples/copy/package.json`, npmFile("@acme/widgets", "1.5.2"));
			expect(yield* issuesOf(Workspace.resolve(workspace, group, options))).toEqual([
				[
					"ManifestMismatch",
					expect.stringContaining("examples/copy/package.json is named"),
				],
			]);
		}).pipe(provide);
	});
});

// Major releases leave both ecosystems' ranges, so the rewritten text names the handler.
const tagged = (tag: string): Adapter["ranges"] => ({
	check: () => "unsatisfied",
	rewrite: (_, version) => `${tag}:${version}`,
});
const adapter = (tag: string): Adapter => ({ ...Npm, ranges: tagged(tag) });
const member = (name: string) => packageWith(name, ["1.5.2"]);
const editsOf = (result: Result.Result<ReleasePlan.ReleasePlan, unknown>) =>
	Object.fromEntries(
		Result.getOrThrow(result).dependencyUpdates.map(({ dependent, to }) => [dependent, to]),
	);

describe("range handling after Workspace.resolve", () => {
	const names = ["by-workspace", "by-adapter", "by-package", "outsider"] as const;
	const [byWorkspace, byAdapter, byPackage, outsider] = names.map(member);

	if (
		byWorkspace === undefined ||
		byAdapter === undefined ||
		byPackage === undefined ||
		outsider === undefined
	)
		throw new Error("Missing packages");

	const mixed = workspaceOf(
		[
			{ dir: "core", package: widgets },
			{ dir: "by-workspace", package: byWorkspace },
			{ dir: "by-adapter", package: byAdapter, adapter: adapter("adapter") },
			{
				dir: "by-package",
				package: byPackage,
				adapter: adapter("adapter"),
				ranges: tagged("package"),
			},
			{ dir: "outsider", package: outsider, adapter: adapter("outsider") },
		],
		adapter("workspace"),
	);
	const manifests = {
		[`${root}/core/package.json`]: npmFile("@acme/widgets", "1.5.2"),
		...Object.fromEntries(
			[...names, "unregistered"].map((name) => [
				`${root}/${name}/package.json`,
				npmFile(name, "1.5.2", { dependencies: { "@acme/widgets": "^1.5.2" } }),
			]),
		),
	};
	const members = [widgets, byWorkspace, byAdapter, byPackage];
	const auto = DependentsPolicy.auto({ external: "edit" });
	const resolve = (dependents: DependentsPolicy.Policy) => {
		const own = groupOf(members, dependents);

		return Effect.map(
			Workspace.resolve(mixed, own, {
				packages: [{ package: widgets, changes: [timeout] }],
				manifests: ["unregistered/package.json"],
			}),
			({ input }) => ReleaseDraft.make(own, input),
		).pipe(memoryFs(manifests).provide);
	};
	const perPackage = {
		"by-workspace": "workspace:2.0.0",
		"by-adapter": "adapter:2.0.0",
		"by-package": "package:2.0.0",
		outsider: "outsider:2.0.0",
		unregistered: "workspace:2.0.0",
	};

	it.effect("follows each dependent's package, adapter, then workspace", () =>
		Effect.gen(function* () {
			expect(editsOf(ReleasePlan.calculate(yield* resolve(auto)))).toEqual(perPackage);
		}),
	);

	it.effect("reaches a custom policy that forwards its context", () =>
		Effect.gen(function* () {
			const draft = yield* resolve((context) => auto(context));

			expect(editsOf(ReleasePlan.calculate(draft))).toEqual(perPackage);
		}),
	);

	it.effect("survives a policy replaced on the draft", () =>
		Effect.gen(function* () {
			const draft = yield* resolve(DependentsPolicy.auto({ updateRanges: "never" }));

			expect(editsOf(ReleasePlan.calculate(draft))).toEqual({});
			expect(editsOf(ReleasePlan.calculate({ ...draft, dependents: auto }))).toEqual(
				perPackage,
			);
		}),
	);

	it.effect("gives way to explicit policy ranges", () =>
		Effect.gen(function* () {
			const draft = yield* resolve(
				DependentsPolicy.auto({ external: "edit", ranges: Npm.ranges }),
			);

			expect(new Set(Object.values(editsOf(ReleasePlan.calculate(draft))))).toEqual(
				new Set(["^2.0.0"]),
			);
		}),
	);

	it("leaves direct planning on npm ranges", () => {
		const direct = ReleaseDraft.make(groupOf(members, auto), {
			packages: [{ package: widgets, changes: [timeout] }],
			requirements: [
				{ dependency: widgets, dependent: byWorkspace, range: "^1.5.2" },
				{ dependency: widgets, dependent: "elsewhere", range: "~1.5.2" },
			],
		});

		expect(editsOf(ReleasePlan.calculate(direct))).toEqual({
			"by-workspace": "^2.0.0",
			elsewhere: "~2.0.0",
		});
		expect(
			editsOf(ReleasePlan.calculate({ ...direct, defaultRanges: tagged("default") })),
		).toEqual({ "by-workspace": "default:2.0.0", elsewhere: "default:2.0.0" });
	});
});

describe("mixed ecosystems", () => {
	it.effect("reads a bare range as exact for npm and as a caret range for Cargo", () => {
		const core = packageWith("acme-core", ["1.5.2"]);
		const own = groupOf([core, parser, app]);
		const { provide } = memoryFs({
			...files,
			[`${root}/crates/core/Cargo.toml`]: cargoFile("acme-core", "1.5.2"),
			[appManifest]: npmFile("@acme/app", "1.5.2", {
				dependencies: { "acme-core": "1.5.2" },
			}),
		});

		return Effect.gen(function* () {
			const { input } = yield* Workspace.resolve(
				workspaceOf([...registered, { dir: "crates/core", package: core, adapter: Cargo }]),
				own,
				{ packages: [{ package: core, changes: [retries] }] },
			);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));

			expect(idsOf(plan)).toEqual([
				["acme-core", "1.6.0"],
				["@acme/app", "1.5.3"],
			]);
			expect(plan.dependencyUpdates.map(({ dependent, to }) => [dependent, to])).toEqual([
				["@acme/app", "1.6.0"],
			]);
		}).pipe(provide);
	});
});

const setVersionTo =
	(change: (manifest: object) => object): NonNullable<ManifestHandler["setVersion"]> =>
	(text, { to }) =>
		Result.succeed(JSON.stringify(change({ ...JSON.parse(text), version: to })));

describe("ReleaseFiles.prepare after Workspace.resolve", () => {
	const pending = ["changes/*.ts"];
	const core = packageWith("acme-core", ["1.5.2"]);
	const coreManifest = `${root}/crates/core/Cargo.toml`;
	const mixedFiles = {
		...files,
		[`${root}/changes/retries.ts`]: pendingChange("rename-timeout", "major"),
		[`${root}/crates/core/.deltafold/versions/1.5.2.ts`]: previousModule,
		[coreManifest]: cargoFile("acme-core", "1.5.2"),
		[docsManifest]: npmFile("@acme/docs", "0.1.0", { dependencies: { "acme-core": "^1.5.2" } }),
	};
	const mixed = workspaceOf([
		...registered,
		{ dir: "crates/core", package: core, adapter: Cargo },
	]);
	const planOf = (
		from: Workspace.Workspace,
		dependents: DependentsPolicy.Policy = DependentsPolicy.auto(),
	) =>
		Effect.gen(function* () {
			const own = groupOf([core, parser], dependents);
			const { input, snapshot } = yield* Workspace.resolve(from, own, {
				packages: [{ package: core, changes: [timeout] }],
			});

			return {
				plan: Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input))),
				snapshot,
			};
		});

	it.effect("edits Cargo and npm manifests and reports what to run next", () => {
		const { files: written, provide } = memoryFs(mixedFiles);

		return Effect.gen(function* () {
			const { plan, snapshot } = yield* planOf(
				mixed,
				DependentsPolicy.auto({ external: "edit" }),
			);
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });
			yield* ReleaseFiles.apply(prepared);

			expect(prepared.followUps).toEqual([
				"Run cargo update --workspace.",
				"Run your package manager's install command to update the lockfile.",
			]);
			expect(written.get(coreManifest)).toBe(cargoFile("acme-core", "2.0.0"));
			expect(written.get(parserManifest)).toBe(
				cargoFile("acme-parser", "1.5.3", `\n[dependencies]\nacme-core = "2.0.0"\n`),
			);
			expect(written.get(docsManifest)).toBe(
				npmFile("@acme/docs", "0.1.0", { dependencies: { "acme-core": "^2.0.0" } }),
			);
			expect(written.get(appManifest)).toBe(
				npmFile("@acme/app", undefined, { devDependencies: { "acme-parser": "1.5.3" } }),
			);
			expect(written.has(`${root}/crates/core/.deltafold/versions/index.ts`)).toBe(true);
		}).pipe(provide);
	});

	it.effect("leaves external manifests alone by default", () => {
		const { provide } = memoryFs(mixedFiles);

		return Effect.gen(function* () {
			const { plan, snapshot } = yield* planOf(mixed);
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(
				prepared.edits.flatMap(({ path }) => (path.endsWith("package.json") ? path : [])),
			).toEqual([]);
			expect(prepared.followUps).toEqual(["Run cargo update --workspace."]);
		}).pipe(provide);
	});

	it.effect("writes no version for a handler that does not manage versions", () => {
		const { provide } = memoryFs(mixedFiles);
		const versionless = workspaceOf([
			...registered,
			{ dir: "crates/core", package: core, adapter: VersionlessCargo },
		]);

		return Effect.gen(function* () {
			const { plan, snapshot } = yield* planOf(versionless);
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(prepared.edits.map(({ path }) => path)).toEqual([
				"crates/core/.deltafold/versions/2.0.0.ts",
				"crates/core/.deltafold/versions/index.ts",
				"crates/parser/.deltafold/versions/1.5.3.ts",
				"crates/parser/.deltafold/versions/index.ts",
				"crates/parser/Cargo.toml",
				"changes/retries.ts",
			]);
		}).pipe(provide);
	});

	it.effect("edits the manifest a registration names instead of the adapter's own", () => {
		const template = `${root}/packages/widgets/package.template.json`;
		const { files: written, provide } = memoryFs({
			...files,
			[template]: npmFile("@acme/widgets", "1.5.2"),
			[widgetsManifest]: npmFile("@acme/widgets", "0.0.0-dev"),
		});
		const templated = workspaceOf([
			{
				dir: "packages/widgets",
				package: widgets,
				manifest: Npm.manifest({ path: "package.template.json" }),
			},
		]);
		const only = groupOf([widgets]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(templated, only, releaseWidgets);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(only, input)));
			yield* ReleaseFiles.apply(yield* ReleaseFiles.prepare(plan, { pending, snapshot }));

			expect(written.get(template)).toBe(npmFile("@acme/widgets", "1.6.0"));
			expect(written.get(widgetsManifest)).toBe(npmFile("@acme/widgets", "0.0.0-dev"));
		}).pipe(provide);
	});

	it.effect("keeps the locations and handlers it resolved when the caller's data changes", () => {
		const { provide } = memoryFs({
			...mixedFiles,
			[`${root}/moved/Cargo.toml`]: cargoFile("acme-core", "1.5.2"),
			[`${root}/moved/.deltafold/versions/1.5.2.ts`]: previousModule,
		});
		const packages = [...mixed.packages];
		const mutable = { root, adapter: Npm, packages, _tag: "Workspace" as const };
		const own = groupOf([core, parser], DependentsPolicy.auto({ external: "edit" }));

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(mutable, own, {
				packages: [{ package: core, changes: [timeout] }],
			});
			packages.splice(0, packages.length, { dir: "moved", package: core });
			mutable.adapter = { ...Npm, ranges: { check: () => "preserved", rewrite: () => "" } };

			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(
				prepared.edits.flatMap(({ path }) => (path.includes(".deltafold") ? [] : path)),
			).toEqual([
				"crates/core/Cargo.toml",
				"crates/parser/Cargo.toml",
				"package.json",
				"docs/package.json",
				"changes/retries.ts",
			]);
		}).pipe(provide);
	});

	it.effect("keeps the handler functions it resolved when the caller replaces them", () => {
		const { provide } = memoryFs(mixedFiles);
		const manifest: { -readonly [K in keyof ManifestHandler]: ManifestHandler[K] } = {
			...Cargo.manifest(),
		};
		const ranges = { ...Cargo.ranges };
		const own = groupOf([core, parser]);
		const from = workspaceOf([
			{ dir: "crates/core", package: core, adapter: Cargo, manifest },
			{ dir: "crates/parser", package: parser, adapter: Cargo, ranges },
		]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(from, own, {
				packages: [{ package: core, changes: [timeout] }],
			});
			delete manifest.setVersion;
			ranges.check = () => "satisfied";

			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(
				prepared.edits.flatMap(({ path }) => (path.endsWith("Cargo.toml") ? path : [])),
			).toEqual(["crates/core/Cargo.toml", "crates/parser/Cargo.toml"]);
		}).pipe(provide);
	});

	it.effect("refuses to edit another manifest for a registered dependent", () => {
		const { provide } = memoryFs({
			...mixedFiles,
			[docsManifest]: npmFile("@acme/docs", "0.1.0"),
			[`${root}/copy.json`]: mixedFiles[docsManifest],
		});
		const own = groupOf([core, parser], DependentsPolicy.auto({ external: "edit" }));

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(mixed, own, {
				packages: [{ package: core, changes: [timeout] }],
				requirements: [
					{ dependency: core, dependent: docs, range: "^1.5.2", manifest: "copy.json" },
				],
			});
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));

			expect(yield* issuesOf(ReleaseFiles.prepare(plan, { pending, snapshot }))).toEqual([
				[
					"ManifestMismatch",
					"@acme/docs is registered with docs/package.json, but a requirement names copy.json.",
				],
			]);
		}).pipe(provide);
	});

	describe("when one value holds two ranges", () => {
		const shared: Adapter = {
			ranges: Npm.ranges,
			manifest: () => ({
				name: "shared",
				path: "shared.txt",
				kinds: ["prod"],
				read: (range) =>
					Result.succeed({
						name: "@acme/app",
						private: false,
						requirements: ["@acme/widgets", "acme-core"].map((dependency) => ({
							dependency,
							kind: "prod",
							range,
						})),
					}),
				setRange: (_, { to }) => Result.succeed(to),
			}),
		};
		const prepareWith = (versionOfWidgets: string) => {
			const { provide } = memoryFs({ ...mixedFiles, [`${root}/shared.txt`]: "1.5.2" });
			const own = groupOf([core, widgets], DependentsPolicy.auto({ external: "edit" }));

			return Effect.gen(function* () {
				const { input, snapshot } = yield* Workspace.resolve(
					workspaceOf([
						{ dir: "", package: app, adapter: shared },
						{ dir: "packages/widgets", package: widgets },
						{ dir: "crates/core", package: core, adapter: Cargo },
					]),
					own,
					{
						packages: [
							{ package: core, changes: [timeout], version: "2.0.0" },
							{ package: widgets, changes: [timeout], version: versionOfWidgets },
						],
					},
				);
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(own, input)),
				);

				return yield* ReleaseFiles.prepare(plan, { pending, snapshot });
			}).pipe(provide);
		};

		it.effect("refuses edits that need different values", () =>
			Effect.gen(function* () {
				expect(yield* issuesOf(prepareWith("3.0.0"))).toEqual([
					["ManifestMismatch", expect.stringContaining("shared.txt: the edits do not")],
				]);
			}),
		);

		it.effect("accepts edits that agree", () =>
			Effect.gen(function* () {
				const { edits } = yield* prepareWith("2.0.0");

				expect(edits).toContainEqual(
					expect.objectContaining({ path: "shared.txt", after: "2.0.0" }),
				);
			}),
		);
	});

	it.effect("refuses another root", () => {
		const { provide } = memoryFs(mixedFiles);

		return Effect.gen(function* () {
			const { plan, snapshot } = yield* planOf(mixed);

			expect(
				yield* reasonsOf(
					ReleaseFiles.prepare(plan, { root: "/elsewhere", pending, snapshot }),
				),
			).toEqual(["InvalidInput"]);
			expect(
				(yield* ReleaseFiles.prepare(plan, { root: `${root}/`, pending, snapshot }))
					.location.root,
			).toBe(`${root}/`);
		}).pipe(provide);
	});

	const registration = `${root}/crates/core/.deltafold/package.ts`;

	it.each([
		["accepts reordered dependencies", (manifest: object) => manifest, []],
		["refuses a new name", (manifest: object) => ({ ...manifest, name: "other" }), ["name"]],
		[
			"refuses new privacy",
			(manifest: object) => ({ ...manifest, private: false }),
			["private"],
		],
		[
			"refuses a kept dependency that loses its empty range",
			(manifest: object) => ({ ...manifest, dependencies: { a: "(none)", b: "1" } }),
			["dependency"],
		],
	] as const)("%s when an edit is read back", (_, change, expected) => {
		const { provide } = memoryFs({
			...mixedFiles,
			[widgetsManifest]: npmFile("@acme/widgets", "1.5.2", {
				private: true,
				dependencies: { a: "", b: "1" },
			}),
		});
		const npm = Npm.manifest();
		const manifest: ManifestHandler = {
			...npm,
			read: (text) =>
				Result.map(npm.read(text), (found) => ({
					...found,
					// Reverses the order after the edit, which removes the trailing line break.
					requirements: text.endsWith("\n")
						? found.requirements
						: Arr.reverse(found.requirements).map((entry) =>
								entry.range === "(none)" ? Struct.omit(entry, ["range"]) : entry,
							),
				})),
			setVersion: setVersionTo(change),
		};
		const own = groupOf([widgets]);

		return Effect.runPromise(
			Effect.gen(function* () {
				const { input, snapshot } = yield* Workspace.resolve(
					workspaceOf([{ dir: "packages/widgets", package: widgets, manifest }]),
					own,
					{ packages: [{ package: widgets, changes: [timeout] }] },
				);
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(own, input)),
				);
				const prepared = yield* Effect.result(
					ReleaseFiles.prepare(plan, { pending, snapshot }),
				);

				expect(
					Result.isFailure(prepared) ? prepared.failure : { issues: [] },
				).toMatchObject({
					issues: expected.map((fact) => ({
						reason: "ManifestMismatch",
						message: expect.stringContaining(fact),
					})),
				});
			}).pipe(provide),
		);
	});

	it.effect("reads the getters of a manifest that a class returns", () => {
		class Found {
			readonly private = false;
			readonly requirements = [];
			readonly version: string;

			constructor(version: string) {
				this.version = version;
			}

			get name() {
				return "@acme/widgets";
			}
		}

		const { provide } = memoryFs(mixedFiles);
		const npm = Npm.manifest();
		const manifest: ManifestHandler = {
			...npm,
			read: (text) => Result.map(npm.read(text), ({ version = "" }) => new Found(version)),
		};
		const own = groupOf([widgets]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(
				workspaceOf([{ dir: "packages/widgets", package: widgets, manifest }]),
				own,
				{ packages: [{ package: widgets, changes: [timeout] }] },
			);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const { edits } = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(edits.map(({ path }) => path)).toContain("packages/widgets/package.json");
		}).pipe(provide);
	});

	it.effect("stops when a manifest leads to another file while apply writes", () => {
		const links = new Map<string, string>();
		const { files: written, provide } = memoryFs(mixedFiles, {
			links,
			beforeWrite: () => links.set(widgetsManifest, "elsewhere/package.json"),
		});
		const own = groupOf([widgets]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(
				workspaceOf([{ dir: "packages/widgets", package: widgets }]),
				own,
				{ packages: [{ package: widgets, changes: [timeout] }] },
			);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(yield* Effect.flip(ReleaseFiles.apply(prepared))).toMatchObject({
				path: "packages/widgets/package.json",
				cause: { _tag: "@deltafold/release/ChangedDuringApply" },
				unrestored: [],
			});
			expect(Object.fromEntries(written)).toEqual(mixedFiles);
		}).pipe(provide);
	});

	describe("when only a glob finds the other manifest", () => {
		const own = groupOf([widgets]);
		const copyManifest = `${root}/docs/copy/package.json`;
		const prepareScanned = Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(
				workspaceOf([{ dir: "packages/widgets", package: widgets }]),
				own,
				{
					packages: [{ package: widgets, changes: [timeout] }],
					manifests: ["docs/**/*.json"],
				},
			);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));

			return yield* ReleaseFiles.prepare(plan, { pending, snapshot });
		});

		it.effect("is stale when it becomes the edited file after preparation", () => {
			const links = new Map<string, string>();
			const { files: written, provide } = memoryFs(mixedFiles, { links });

			return Effect.gen(function* () {
				const prepared = yield* prepareScanned;
				links.set(docsManifest, widgetsManifest);

				expect(yield* Effect.flip(ReleaseFiles.apply(prepared))).toMatchObject({
					_tag: "@deltafold/release/StalePlan",
					paths: ["docs/package.json"],
				});
				expect(Object.fromEntries(written)).toEqual(mixedFiles);
			}).pipe(provide);
		});

		it.effect("accepts two scanned paths to one file that it does not edit", () => {
			const { provide } = memoryFs(
				{ ...mixedFiles, [copyManifest]: mixedFiles[docsManifest] },
				{ links: new Map([[copyManifest, docsManifest]]) },
			);

			return Effect.gen(function* () {
				const { written } = yield* ReleaseFiles.apply(yield* prepareScanned);

				expect(written).toContain("packages/widgets/package.json");
			}).pipe(provide);
		});
	});

	it.each([
		[
			"a registered manifest",
			widgetsManifest,
			`${root}/packages/widgets/.deltafold/versions/1.5.2.ts`,
		],
		["a manifest that a requirement names", docsManifest, docsManifest],
	])("is stale when %s leads to another file during preparation", (_, manifest, trigger) => {
		const links = new Map<string, string>();
		let preparing = false;
		const { files: written, provide } = memoryFs(mixedFiles, {
			links,
			beforeRead: (path) => {
				if (preparing && path === trigger) links.set(manifest, "elsewhere/package.json");
			},
		});
		const own = groupOf([widgets, core], DependentsPolicy.auto({ external: "edit" }));

		return Effect.runPromise(
			Effect.gen(function* () {
				const { input, snapshot } = yield* Workspace.resolve(
					workspaceOf([
						{ dir: "packages/widgets", package: widgets },
						{ dir: "crates/core", package: core, adapter: Cargo },
					]),
					own,
					{
						packages: [
							{ package: widgets, changes: [timeout] },
							{ package: core, changes: [timeout] },
						],
						requirements: [
							{
								dependency: core,
								dependent: "@acme/docs",
								range: "^1.5.2",
								manifest: "docs/package.json",
							},
						],
					},
				);
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(own, input)),
				);
				preparing = true;
				const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

				expect(links.size).toBe(1);
				expect(prepared.edits).toContainEqual(
					expect.objectContaining({ path: manifest.slice(root.length + 1) }),
				);
				expect(yield* Effect.flip(ReleaseFiles.apply(prepared))).toMatchObject({
					_tag: "@deltafold/release/StalePlan",
					paths: [manifest.slice(root.length + 1)],
				});
				expect(Object.fromEntries(written)).toEqual(mixedFiles);
			}).pipe(provide),
		);
	});

	it.effect("does not restore a manifest that leads to another file", () => {
		const links = new Map<string, string>();
		const { provide } = memoryFs(mixedFiles, {
			links,
			failWrite: parserManifest,
			beforeWrite: (path) => {
				if (path === parserManifest) links.set(coreManifest, "elsewhere/Cargo.toml");
			},
		});
		const own = groupOf([core, parser]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(mixed, own, {
				packages: [{ package: core, changes: [timeout] }],
			});
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });

			expect(yield* Effect.flip(ReleaseFiles.apply(prepared))).toMatchObject({
				path: "crates/parser/Cargo.toml",
				restored: expect.not.arrayContaining(["crates/core/Cargo.toml"]),
				unrestored: [
					{
						path: "crates/core/Cargo.toml",
						cause: { _tag: "@deltafold/release/ChangedDuringApply" },
					},
				],
			});
		}).pipe(provide);
	});

	it.effect("applies a release prepared before manifest files were recorded", () => {
		const { provide } = memoryFs(mixedFiles);
		const own = groupOf([widgets]);

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(mixed, own, {
				packages: [{ package: widgets, changes: [timeout] }],
			});
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));
			const prepared = yield* ReleaseFiles.prepare(plan, { pending, snapshot });
			const { written } = yield* ReleaseFiles.apply(
				Struct.omit(prepared, ["manifestFiles", "followUps"]),
			);

			expect(written).toContain("packages/widgets/package.json");
		}).pipe(provide);
	});

	it.effect("notices a registration changed between discovery and resolution", () => {
		const { files: written, provide } = memoryFs({ ...mixedFiles, [registration]: "" });

		return Effect.gen(function* () {
			const discovered = yield* Workspace.discover({
				root,
				adapter: Npm,
				load: () => Effect.succeed({ default: definePackage(core, { adapter: Cargo }) }),
			});
			written.set(registration, "changed");
			const own = groupOf([core]);
			const { input, snapshot } = yield* Workspace.resolve(discovered, own, {
				packages: [{ package: core, changes: [timeout] }],
				manifests: ["**/.deltafold/*"],
			});
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(own, input)));

			expect(yield* reasonsOf(ReleaseFiles.prepare(plan, { pending, snapshot }))).toEqual([
				"StaleSource",
			]);
		}).pipe(provide);
	});

	it.each([
		["a changed registration module", registration, "changed", ["StaleSource"]],
		[
			"a new registration module",
			`${root}/packages/new/.deltafold/package.ts`,
			"",
			["StaleSource"],
		],
		["a changed manifest", appManifest, `${files[appManifest]}\n`, ["StaleSource"]],
		["no excluded module", `${root}/examples/demo/.deltafold/package.ts`, "", []],
		["no installed module", `${root}/node_modules/dep/.deltafold/package.ts`, "", []],
	])("notices %s after resolution", (_, path, text, expected) => {
		const { files: written, provide } = memoryFs({
			...mixedFiles,
			[registration]: "",
			[`${root}/crates/parser/.deltafold/package.ts`]: "",
			[`${root}/.deltafold/package.ts`]: "",
		});
		const byPath: Readonly<Record<string, unknown>> = {
			[registration]: definePackage(core, { adapter: Cargo }),
			[`${root}/crates/parser/.deltafold/package.ts`]: definePackage(parser, {
				adapter: Cargo,
			}),
			[`${root}/.deltafold/package.ts`]: app,
		};

		return Effect.runPromise(
			Effect.gen(function* () {
				const discovered = yield* Workspace.discover({
					root,
					adapter: Npm,
					exclude: ["examples/**"],
					load: (module) => Effect.succeed({ default: byPath[module] }),
				});
				const { plan, snapshot } = yield* planOf(discovered);
				const before = yield* ReleaseFiles.prepare(plan, { pending, snapshot });
				written.set(path, text);

				const again = yield* Effect.result(
					ReleaseFiles.prepare(plan, { pending, snapshot }),
				);

				expect(Result.isFailure(again) ? again.failure : { issues: [] }).toMatchObject({
					issues: expected.map((reason) => ({ reason })),
				});

				expect(yield* Effect.result(ReleaseFiles.apply(before))).toMatchObject(
					expected.length === 0
						? { _tag: "Success" }
						: {
								_tag: "Failure",
								failure: {
									_tag: "@deltafold/release/StalePlan",
									paths: [path.slice(root.length + 1)],
								},
							},
				);
			}).pipe(provide),
		);
	});
});

describe("Npm.manifest", () => {
	const handler = Npm.manifest();
	const edit = { from: "1.0.0", to: "2.0.0" };

	it("edits only the values it read", () => {
		const text = `{ "nested": { "version": "1.0.0" }, "version": "1.0.0", "peerDependencies": { "a": "^1.0.0" } }`;

		expect(handler.setVersion?.(text, edit)).toEqual(
			Result.succeed(text.replace(`"version": "1.0.0", "peer`, `"version": "2.0.0", "peer`)),
		);
		expect(
			handler.setRange(text, { dependency: "a", kind: "peer", from: "^1.0.0", to: "^2.0.0" }),
		).toEqual(Result.succeed(text.replace("^1.0.0", "^2.0.0")));
		expect(
			Result.isFailure(handler.setRange(text, { ...edit, dependency: "a", kind: "peer" })),
		).toBe(true);
		expect(
			Result.isFailure(handler.setRange(text, { ...edit, dependency: "a", kind: "build" })),
		).toBe(true);
	});

	it("refuses to edit a version that a duplicate key hides", () => {
		const text = `{ "version": "0.9.0", "version": "1.0.0" }`;

		expect(Result.getOrThrow(handler.read(text)).version).toBe("1.0.0");
		expect(handler.setVersion?.(text, edit)).toEqual(
			Result.fail(`version is "0.9.0", not "1.0.0"`),
		);
	});

	it("refuses to edit a value whose key appears twice", () => {
		expect(handler.setVersion?.(`{ "version": "1.0.0", "version": "1.0.0" }`, edit)).toEqual(
			Result.fail("version appears more than once"),
		);
		expect(
			handler.setRange(`{ "dependencies": { "a": "1.0.0", "a": "1.0.0" } }`, {
				...edit,
				dependency: "a",
				kind: "prod",
			}),
		).toEqual(Result.fail("dependencies > a appears more than once"));
	});
});
