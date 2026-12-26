import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Result } from "effect";

import {
	Annotate,
	DependentsPolicy,
	File,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	ReleaseStep,
	Replace,
	SemVerStrategy,
} from "@deltafold/release";
import type { StepFailed } from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { Workspace } from "@deltafold/release/workspace";
import type { Change, Package } from "deltafold";
import { memoryFs } from "./__fixtures__/memory-fs.ts";
import { headers, packageWith, ProjectChange, retries, timeout } from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const root = "/ws";
const app = packageWith("@acme/app", ["0.1.0"]);
const widgets = packageWith("@acme/widgets", ["1.5.2"]);
const adapter = packageWith("@acme/adapter", ["1.4.0"]);
const internal = packageWith("@acme/internal", ["0.0.1"]);
const definitions = { change: ProjectChange };

const manifest = (pkg: Package.Package, dependencies?: Readonly<Record<string, string>>) =>
	JSON.stringify({ name: pkg.name, version: pkg.history.versions.at(-1)?.id, dependencies });

const base = {
	"package.json": manifest(app),
	"packages/widgets/package.json": manifest(widgets),
	"packages/widgets/src/index.ts": "/** @since @next */\nexport const retryLimit = 3;\n",
	"packages/adapter/package.json": manifest(adapter),
	"packages/adapter/src/index.ts": "/** @since @next */\nexport const adapt = 1;\n",
	"packages/internal/package.json": manifest(internal),
	"packages/internal/src/util.ts":
		"/**\n * Splits text.\n * @since @next\n */\nexport const split = 1;\n",
	"blog/widgets-next.md": "# widgets next\n\nAvailable in next.\n",
};

const workspace = Workspace.make({
	root,
	adapter: Npm,
	packages: [
		{ dir: "", package: app },
		{ dir: "packages/widgets", package: widgets },
		{ dir: "packages/adapter", package: adapter },
		{ dir: "packages/internal", package: internal },
	],
});

type Steps = ReleaseGroup.Steps<ProjectMetadata, unknown>["steps"];
type Setup = {
	readonly files?: Readonly<Record<string, string>>;
	readonly changes?: ReadonlyArray<readonly [Package.Package, Change.Change<ProjectMetadata>]>;
	readonly links?: ReadonlyMap<string, string>;
	readonly replacements?: ReadonlyArray<ReleaseGroup.Replacement>;
};

const groupWith = (steps: Steps, replacements: Setup["replacements"] = []) =>
	ReleaseGroup.make("widgets", {
		packages: [widgets, adapter],
		definitions,
		versioning: {
			mode: "independent",
			strategy: SemVerStrategy.make({ definitions, bump: ({ metadata }) => metadata.bump }),
		},
		dependents: DependentsPolicy.auto(),
		replacements,
		...(steps === undefined ? {} : { steps }),
	});

const both = [
	[widgets, retries],
	[adapter, headers],
] as const;

const staging = (steps: Steps, { files = {}, changes = both, links, replacements }: Setup = {}) => {
	const memory = memoryFs(
		Object.fromEntries(
			Object.entries({ ...base, ...files }).map(([path, text]) => [`${root}/${path}`, text]),
		),
		links === undefined ? {} : { links },
	);
	const before = new Map(memory.files);
	const group = groupWith(steps, replacements);
	const effect = Effect.gen(function* () {
		const { input, snapshot } = yield* Workspace.resolve(workspace, group, {
			packages: changes.map(([pkg, change]) => ({ package: pkg, changes: [change] })),
		});
		const plan = yield* Effect.fromResult(
			ReleasePlan.calculate(ReleaseDraft.make(group, input)),
		);

		return yield* ReleaseFiles.stage(plan, { snapshot });
	}).pipe(
		memory.provide,
		// Every run, whatever its outcome, must leave the disk as it was.
		Effect.ensuring(Effect.sync(() => expect(memory.files).toEqual(before))),
	);

	return { effect, memory };
};

const stage = (steps: Steps, setup?: Setup) => staging(steps, setup).effect;
const failure = (steps: Steps, setup?: Setup) =>
	Effect.map(Effect.flip(stage(steps, setup)), (error) =>
		error._tag === "@deltafold/release/StepFailed"
			? { reason: error.reason, step: error.step.step, subjects: error.subjects }
			: error,
	);
const contents = ({ changes }: ReleaseFiles.Staged) =>
	Object.fromEntries(changes.map(({ after }) => [after.path, after.content]));

const record = (log: Array<string>, label: string) =>
	Annotate.metadata(({ version, package: pkg }: ReleaseStep.ScopedContext) => {
		log.push(`${label} ${pkg.name}@${version}`);
		return {};
	});

const refusal = (steps: Steps) => {
	const made = Result.try(() => groupWith(steps));

	return Result.isFailure(made) ? made.failure : undefined;
};

const edit = (files: string): ReleaseStep.Step =>
	File.transform({ files, transform: ({ content }) => `${content} ` });

const stamp = (source: string, name = "index.ts") =>
	Effect.map(
		stage([Replace.since({ package: widgets, files: "./lib/*" })], {
			files: { [`packages/widgets/lib/${name}`]: source },
		}),
		({ changes, notices }) => ({
			text: changes[0]?.after.content ?? source,
			skipped: notices.flatMap((notice) =>
				notice.reason === "SkippedTags" ? notice.data.lines : [],
			),
		}),
	);

const at = (pkg: Package.Package, dir: string) => ({
	package: pkg,
	files: ReleaseFiles.at(dir, { manifest: "package.json" }),
});

const planned = (steps: Steps) => {
	const group = ReleaseGroup.make("files", {
		...groupWith([]).config,
		packages: [at(widgets, "packages/widgets")],
		steps: steps ?? [],
	});

	return Result.getOrThrow(
		ReleasePlan.calculate(
			ReleaseDraft.make(group, { packages: [{ package: widgets, changes: [retries] }] }),
		),
	);
};

describe("scopes", () => {
	it.effect("runs steps in order, once per scope", () => {
		const log: Array<string> = [];

		return Effect.gen(function* () {
			yield* stage([
				ReleaseStep.each(record(log, "a"), record(log, "b")),
				Annotate.metadata(({ releases }) => {
					log.push(`once ${releases.map(({ version }) => version).join()}`);
					return {};
				}),
				ReleaseStep.for(adapter, record(log, "for")),
				Annotate.metadata(
					({ version }) => {
						log.push(`shorthand ${version}`);
						return {};
					},
					{ package: widgets },
				),
			]);
			expect(log).toEqual([
				"a @acme/widgets@1.6.0",
				"b @acme/widgets@1.6.0",
				"a @acme/adapter@1.4.1",
				"b @acme/adapter@1.4.1",
				"once 1.6.0,1.4.1",
				"for @acme/adapter@1.4.1",
				"shorthand 1.6.0",
			]);
		});
	});

	it.effect("skips packages the plan does not release", () => {
		const log: Array<string> = [];

		return Effect.gen(function* () {
			const { metadata, changes } = yield* stage(
				[
					ReleaseStep.each(record(log, "each")),
					ReleaseStep.for(widgets, record(log, "for")),
					Replace.since({ package: widgets }),
				],
				{ changes: [[adapter, headers]] },
			);
			expect(log).toEqual(["each @acme/adapter@1.4.1"]);
			expect([...metadata.keys()]).toEqual([adapter.name]);
			expect(changes).toEqual([]);
		});
	});

	it("rejects steps that no plan could run", () => {
		const license = File.create({ path: "LICENSE", content: "MIT\n" });

		expect(
			// @ts-expect-error a step in a scope cannot name a package.
			refusal([ReleaseStep.each(Replace.since({ package: widgets }))]),
		).toMatchObject({
			reason: "InvalidStep",
			subjects: ["steps[0] ReleaseStep.each[0] ReleaseStep.for"],
		});
		// @ts-expect-error the step needs a package.
		expect(refusal([license, Replace.since()])).toMatchObject({
			reason: "InvalidStep",
			subjects: ["steps[1] Replace.since"],
		});
		expect(refusal([ReleaseStep.for(internal, license)])).toMatchObject({
			reason: "OutsideGroup",
			subjects: [internal.name],
		});
		expect(refusal([Replace.content({ files: "a.md", match: "", with: "b" })])).toMatchObject({
			reason: "InvalidStep",
		});
	});

	it("does not run steps while planning, and copies them into the plan", () => {
		let calls = 0;
		const steps: Array<ReleaseStep.Step<"workspace", ReleaseStep.Reads, {}>> = [
			Annotate.metadata(() => {
				calls++;
				return {};
			}),
		];
		const group = groupWith(steps);
		const draft = ReleaseDraft.make(group, {
			packages: [{ package: widgets, changes: [retries] }],
		});
		const plan = Result.getOrThrow(ReleasePlan.calculate(draft));
		steps.pop();

		expect(calls).toBe(0);
		expect(plan.steps).toHaveLength(1);
		expect(plan.versions.map(({ version }) => version.id)).toEqual(["1.6.0"]);
	});
});

describe("Annotate.metadata", () => {
	it.effect("merges fields for each package, in step order", () =>
		Effect.gen(function* () {
			const { metadata } = yield* stage([
				Annotate.metadata({ channel: "beta", tags: ["a"] }),
				ReleaseStep.for(widgets, Annotate.metadata({ title: "Retries" })),
				// The same value again is no conflict, and undefined sets nothing.
				Annotate.metadata({ tags: ["a"], channel: undefined }),
				ReleaseStep.each(
					Annotate.metadata(
						({ metadata: { channel, title = "none" } }) =>
							Effect.succeed({ channel: `${String(channel)}!`, seen: title }),
						{ override: true },
					),
				),
			]);
			expect(Object.fromEntries(metadata)).toEqual({
				[widgets.name]: {
					channel: "beta!",
					tags: ["a"],
					title: "Retries",
					seen: "Retries",
				},
				[adapter.name]: { channel: "beta!", tags: ["a"], seen: "none" },
			});
		}),
	);

	it.effect("refuses a different value without override", () =>
		Effect.gen(function* () {
			expect(
				yield* failure([
					Annotate.metadata({ channel: "beta" }),
					ReleaseStep.for(adapter, Annotate.metadata({ channel: "stable" })),
				]),
			).toEqual({
				reason: "MetadataConflict",
				step: "steps[1][0]",
				subjects: [adapter.name, "channel"],
			});
		}),
	);

	it.effect("keeps generated dependency facts, even with override", () =>
		Effect.gen(function* () {
			const setup = {
				files: {
					"packages/adapter/package.json": manifest(adapter, {
						[widgets.name]: "^1.0.0",
					}),
				},
				changes: [[widgets, timeout]],
			} as const;
			const dependencies = [
				{
					dependency: widgets.name,
					kind: "prod",
					from: "^1.0.0",
					to: "^2.0.0",
					version: "2.0.0",
				},
			];
			const { metadata } = yield* stage(
				[
					ReleaseStep.each(
						Annotate.metadata(({ metadata: { dependencies: found } }) => ({ found })),
					),
				],
				setup,
			);
			expect(Object.fromEntries(metadata)).toEqual({
				[widgets.name]: {},
				[adapter.name]: { dependencies, found: dependencies },
			});
			expect(
				yield* failure(
					// @ts-expect-error planning generates dependencies.
					[Annotate.metadata({ dependencies: [] }, { override: true })],
					setup,
				),
			).toMatchObject({
				reason: "MetadataConflict",
				subjects: [widgets.name, "dependencies"],
			});
		}),
	);
});

describe("file steps", () => {
	it.effect("renames an announcement, then edits it at its new path", () =>
		Effect.gen(function* () {
			const staged = yield* stage([
				ReleaseStep.for(
					widgets,
					File.rename({
						files: "blog/*-next.md",
						to: ({ path, version }) => path.replace("next", version),
					}),
					Annotate.metadata(({ version }) => ({ post: `blog/widgets-${version}.md` })),
					Replace.content({
						files: "blog/widgets-*.md",
						match: "next",
						with: ({ path, version, metadata }) =>
							metadata.post === path ? version : "?",
					}),
				),
				File.transform({
					files: "blog/**",
					transform: ({ path, content, files }) =>
						Effect.gen(function* () {
							expect(yield* files.read("blog/widgets-next.md")).toBeNull();
							expect(yield* files.read(`./${path}`)).toBe(content);
							expect(yield* files.glob("blog/*.md")).toEqual([path]);
							return `${content}End.\n`;
						}),
				}),
			]);
			const trace = { package: widgets.name };
			expect(staged.changes).toEqual([
				{
					before: { path: "blog/widgets-next.md", content: base["blog/widgets-next.md"] },
					after: {
						path: "blog/widgets-1.6.0.md",
						content: "# widgets 1.6.0\n\nAvailable in 1.6.0.\nEnd.\n",
					},
					steps: [
						{ ...trace, step: "steps[0][0]", kind: "File.rename" },
						{ ...trace, step: "steps[0][2]", kind: "Replace.content" },
						{ step: "steps[1]", kind: "File.transform" },
					],
				},
			]);
			expect(staged.metadata.get(widgets.name)).toEqual({ post: "blog/widgets-1.6.0.md" });
			// Matches on disk stay apart from what earlier steps moved into view.
			expect(staged.globs[2]?.except).toEqual(["blog"]);
			expect(staged.globs.map(({ matched, selected }) => [matched, selected])).toEqual([
				[["blog/widgets-next.md"], ["blog/widgets-next.md"]],
				[["blog/widgets-next.md"], ["blog/widgets-1.6.0.md"]],
				[["blog/widgets-next.md"], ["blog/widgets-1.6.0.md"]],
				[["blog/widgets-next.md"], ["blog/widgets-1.6.0.md"]],
			]);
			expect(Object.fromEntries(staged.reads)).toEqual({
				"blog/widgets-next.md": base["blog/widgets-next.md"],
				"blog/widgets-1.6.0.md": null,
			});
			expect([...staged.files.keys()]).toEqual([
				"blog/widgets-next.md",
				"blog/widgets-1.6.0.md",
			]);
		}),
	);

	it.effect("resolves ./ and ../ from the package, and other paths from the root", () =>
		Effect.gen(function* () {
			const staged = yield* stage([
				File.create({ path: "./unscoped.md", content: "" }),
				File.create({ path: "bare.md", content: "" }),
				File.create({ path: `${root}/absolute.md`, content: "" }),
				ReleaseStep.for(
					widgets,
					File.create({ path: "./own.md", content: "" }),
					File.create({ path: "../sibling.md", content: "" }),
					File.create({ path: "../../top.md", content: "" }),
					File.create({ path: "scoped-bare.md", content: "" }),
					File.create({ path: ({ changes }) => `./${changes[0]?.id}.md`, content: "" }),
				),
			]);
			expect(Object.keys(contents(staged))).toEqual([
				"absolute.md",
				"bare.md",
				"packages/sibling.md",
				"packages/widgets/add-retries.md",
				"packages/widgets/own.md",
				"scoped-bare.md",
				"top.md",
				"unscoped.md",
			]);
		}),
	);

	it.effect.each([
		["../outside.md", "OutsideWorkspace"],
		["/etc/passwd", "OutsideWorkspace"],
		["C:notes.md", "OutsideWorkspace"],
		["packages/../../outside.md", "OutsideWorkspace"],
		["ab:c.md", "InvalidStep"],
		["./", "InvalidStep"],
	] as const)("refuses the path %s", ([path, reason]) =>
		Effect.gen(function* () {
			expect(yield* failure([File.create({ path, content: "" })])).toMatchObject({ reason });
			expect(yield* failure([File.rename({ files: "blog/*", to: path })])).toMatchObject({
				reason,
			});
		}),
	);

	it.effect("refuses globs that leave the workspace", () =>
		Effect.gen(function* () {
			expect(
				yield* failure([
					ReleaseStep.each(Replace.since({ files: "../../../other/**/*.ts" })),
				]),
			).toMatchObject({ reason: "OutsideWorkspace", step: "steps[0][0]" });
		}),
	);

	it.effect("reads glob syntax in a package directory as text", () => {
		const memory = memoryFs({
			"/ws/[a]/package.json": manifest(widgets),
			"/ws/[a]/src/index.ts": base["packages/widgets/src/index.ts"],
			"/ws/a/src/index.ts": base["packages/widgets/src/index.ts"],
		});
		const group = ReleaseGroup.make("one", {
			...groupWith([]).config,
			packages: [widgets],
			steps: [ReleaseStep.each(Replace.since())],
		});

		return Effect.gen(function* () {
			const { input, snapshot } = yield* Workspace.resolve(
				Workspace.make({
					root,
					adapter: Npm,
					packages: [{ dir: "[a]", package: widgets }],
				}),
				group,
				{ packages: [{ package: widgets, changes: [retries] }] },
			);
			const plan = Result.getOrThrow(ReleasePlan.calculate(ReleaseDraft.make(group, input)));
			const staged = yield* ReleaseFiles.stage(plan, { snapshot });
			expect(Object.keys(contents(staged))).toEqual(["[a]/src/index.ts"]);
		}).pipe(memory.provide);
	});

	it.effect("reads a path inside a file as missing", () =>
		Effect.gen(function* () {
			const { metadata } = yield* stage([
				Annotate.metadata(({ files }) =>
					Effect.map(files.read("package.json/a.md"), (text) => ({ text })),
				),
			]);
			expect(metadata.get(widgets.name)).toEqual({ text: null });
		}),
	);

	it.effect("skips files, moves files, and drops changes that cancel out", () =>
		Effect.gen(function* () {
			const staged = yield* stage(
				[
					File.transform({
						files: "docs/*.md",
						exclude: ["docs/skip.md"],
						transform: ({ path, content }) =>
							path === "docs/b.md"
								? undefined
								: { path: path.replace("docs", "guide"), content: `${content}!` },
					}),
					File.rename({ files: "guide/c.md", to: "docs/c.md" }),
					Replace.content({ files: "docs/c.md", match: "!", with: "" }),
				],
				{
					files: {
						"docs/a.md": "a",
						"docs/b.md": "b",
						"docs/c.md": "c",
						"docs/skip.md": "",
					},
				},
			);
			expect(contents(staged)).toEqual({ "guide/a.md": "a!" });
		}),
	);

	it.effect("lets a new file take a path that an earlier step moved away", () =>
		Effect.gen(function* () {
			const staged = yield* stage([
				File.rename({ files: "blog/widgets-next.md", to: "blog/widgets.md" }),
				File.create({ path: "blog/widgets-next.md", content: "Soon.\n" }),
			]);
			expect(staged.changes.map(({ before, after }) => [before?.path, after.path])).toEqual([
				[undefined, "blog/widgets-next.md"],
				["blog/widgets-next.md", "blog/widgets.md"],
			]);
		}),
	);

	it.effect.each([
		["an existing file", File.create({ path: "blog/widgets-next.md", content: "" })],
		["another case", File.create({ path: "Note.md", content: "" })],
		["a path inside a file", File.create({ path: "blog/widgets-next.md/a.md", content: "" })],
		["a path inside a staged file", File.create({ path: "note.md/a.md", content: "" })],
		["a staged file", File.rename({ files: "blog/*", to: "note.md" })],
		["a case-only rename", File.rename({ files: "blog/*", to: "blog/Widgets-next.md" })],
	] as const)("refuses to write over %s", ([, step]) =>
		Effect.gen(function* () {
			expect(
				yield* failure([File.create({ path: "note.md", content: "" }), step]),
			).toMatchObject({ reason: "PathConflict", step: "steps[1]" });
		}),
	);

	it.effect("refuses manifests, generated versions, and links to them", () =>
		Effect.gen(function* () {
			const setup = {
				files: {
					"packages/widgets/.deltafold/versions/1.5.2.ts": "",
					"linked.json": manifest(widgets),
				},
				links: new Map([
					[`${root}/linked.json`, `${root}/packages/widgets/package.json`],
					[`${root}/outside.md`, "/elsewhere.md"],
				]),
			};
			const versions = "packages/widgets/.deltafold/versions";

			expect(yield* failure([edit("**/*.json")], setup)).toMatchObject({
				reason: "ProtectedPath",
				subjects: ["linked.json", "packages/widgets/package.json"],
			});
			expect(yield* failure([edit("package.json")], setup)).toMatchObject({
				reason: "ProtectedPath",
			});
			expect(yield* failure([edit(`${versions}/*.ts`)], setup)).toMatchObject({
				reason: "ProtectedPath",
				subjects: [`${versions}/1.5.2.ts`, versions],
			});
			expect(
				yield* failure([File.rename({ files: "blog/*", to: `${versions}/9.ts` })], setup),
			).toMatchObject({ reason: "ProtectedPath" });
			expect(
				yield* failure([edit("outside.md")], {
					...setup,
					files: { ...setup.files, "outside.md": "" },
				}),
			).toMatchObject({ reason: "OutsideWorkspace" });
		}),
	);

	it.effect("refuses to edit one file by two paths", () =>
		Effect.gen(function* () {
			expect(
				yield* failure([File.transform({ files: "docs/*.md", transform: () => "same" })], {
					files: { "docs/a.md": "x", "docs/b.md": "x" },
					links: new Map([[`${root}/docs/b.md`, `${root}/docs/a.md`]]),
				}),
			).toEqual({
				reason: "PathConflict",
				step: "steps[0]",
				subjects: ["docs/b.md", "docs/a.md"],
			});
		}),
	);

	it.effect("compares new paths with files on disk without letter case", () =>
		Effect.gen(function* () {
			// This file system tells `note.md` from `Note.md`.
			for (const path of ["blog/Widgets-next.md", "Blog/a.md"]) {
				for (const step of [
					File.create({ path, content: "" }),
					File.rename({ files: "packages/widgets/src/index.ts", to: path }),
				])
					expect(yield* failure([step])).toMatchObject({ reason: "PathConflict" });
			}
		}),
	);

	it.effect("compares new directories with each other without letter case", () =>
		Effect.gen(function* () {
			expect(
				yield* failure([
					File.create({ path: "docs/a.md", content: "" }),
					File.create({ path: "Docs/b.md", content: "" }),
				]),
			).toMatchObject({ reason: "PathConflict", subjects: ["Docs/b.md", "docs/a.md"] });
		}),
	);

	it.effect("keeps the place of a missing versions directory free", () =>
		Effect.gen(function* () {
			for (const path of ["versions", "", "versions/9.0.0.ts"])
				expect(
					yield* failure([
						File.create({
							path: `packages/adapter/.deltafold/${path}`.replace(/\/$/, ""),
							content: "",
						}),
					]),
				).toMatchObject({ reason: "ProtectedPath" });
		}),
	);

	it.effect("protects a manifest that only the plan names", () =>
		Effect.gen(function* () {
			const { provide } = memoryFs(
				{
					"/ws/packages/widgets/package.json": manifest(widgets),
					"/ws/docs/package.json": JSON.stringify({
						dependencies: { [widgets.name]: "^1.0.0" },
					}),
					"/ws/linked.json": "{}",
				},
				{ links: new Map([["/ws/linked.json", "/ws/docs/package.json"]]) },
			);

			for (const file of ["docs/package.json", "linked.json"]) {
				const group = ReleaseGroup.make("docs", {
					packages: [widgets],
					definitions,
					versioning: {
						strategy: SemVerStrategy.make({
							definitions,
							bump: ({ metadata }) => metadata.bump,
						}),
					},
					dependents: DependentsPolicy.auto({ external: "edit" }),
					requirements: [
						{
							dependent: "docs",
							dependency: widgets,
							kind: "prod",
							range: "^1.0.0",
							manifest: "docs/package.json",
						},
					],
					steps: [File.transform({ files: file, transform: () => "{}\n" })],
				});
				const staged = Effect.gen(function* () {
					const { input, snapshot } = yield* Workspace.resolve(
						Workspace.make({
							root,
							adapter: Npm,
							packages: [{ dir: "packages/widgets", package: widgets }],
						}),
						group,
						{ packages: [{ package: widgets, changes: [timeout] }] },
					);
					const plan = Result.getOrThrow(
						ReleasePlan.calculate(ReleaseDraft.make(group, input)),
					);

					return yield* ReleaseFiles.stage(plan, { snapshot });
				});
				expect(yield* Effect.flip(staged).pipe(provide)).toMatchObject({
					reason: "ProtectedPath",
					subjects: [file, "docs/package.json"],
				});
			}
		}),
	);
});

describe("Replace.since", () => {
	it.effect("stamps private packages with the version of the public one that bundles them", () =>
		Effect.gen(function* () {
			const steps = [
				ReleaseStep.for(
					widgets,
					Replace.since({ files: ["./src/**/*", "../internal/src/**/*"] }),
				),
			];
			const stamped = contents(yield* stage(steps));
			expect(stamped).toEqual({
				"packages/widgets/src/index.ts":
					"/** @since 1.6.0 */\nexport const retryLimit = 3;\n",
				"packages/internal/src/util.ts":
					"/**\n * Splits text.\n * @since 1.6.0\n */\nexport const split = 1;\n",
			});
			expect((yield* stage(steps, { changes: [[adapter, headers]] })).changes).toEqual([]);
			expect(
				Object.keys(contents(yield* stage([ReleaseStep.each(Replace.since())]))),
			).toEqual(["packages/adapter/src/index.ts", "packages/widgets/src/index.ts"]);
		}),
	);

	it.effect.each([
		["one line", "/** @since @next */"],
		["after other tags", "/** @internal @since @next */"],
		["with a note", "/** @since @next Replaces `limit`. */"],
		["no space before the end", "/** @since @next*/"],
		["Windows line ends", "/**\r\n * Text.\r\n * @since @next\r\n */"],
		["after a code block", "/**\n * ```ts\n * a();\n * ```\n * @since @next\n */"],
		["after a template", "const a = `x ${b ? `${c}` : { d: '}' }.d}`;\n/** @since @next */"],
		["after an escaped backtick", "const a = `\\``;\n/** @since @next */"],
		["after a regex with a quote", 'a.replace(/["`/*]/g, "x");\n/** @since @next */'],
		["after a regex with slashes", "const a = /\\/\\//;\n/** @since @next */"],
		["after two divisions and a comment", "const a = b / c; // d\n/** @since @next */"],
		[
			"after two code blocks",
			"/**\n * ```ts\n * a\n *\n * b\n * ```\n *\n * ~~~\n * c\n * ~~~\n * @since @next\n */",
		],
		["after a code block on the first line", "/** ```ts\n * a\n * ```\n * @since @next\n */"],
		["between code spans", "/**\n * `a` b\n * @since @next\n * @see `c`\n */"],
		["after an escaped backtick", "/**\n * Use \\` here.\n * @since @next\n *\n * `a`\n */"],
		["after HTML code", "/**\n * <code>\n * a\n * </code>\n * @since @next\n */"],
		["after HTML code on one line", "/**\n * Use <code>a</code > here.\n * @since @next\n */"],
		["after a link", "/**\n * [`a`](https://b.c), `d`\n * @since @next\n * @see `e`\n */"],
		[
			"after spaces and a tab behind a marker",
			"/**\n * ```\n * a\n * ``` \t\n * @since @next\n */",
		],
		[
			"after a blank line with spaces",
			"/**\n * Use ` here.\n *  \t\n * @since @next\n * `a`\n */",
		],
		["after a line with `/**`", "/**\nUse `/**` or\n/**\n@since @next\n*/"],
		["after text on the first line", "/** Text.\n\n  @since @next\n*/"],
		["after U+00A0 in text", "/**\n * a\u00A0`b`\u00A0\n * @since @next\n */"],
		["after HTML on one line", "/**\n * <b>a</b> and `c`, if b < c\n * @since @next\n */"],
		["after HTML in a code span", "/**\n * Use `<code>` here.\n * @since @next\n */"],
		["after HTML paragraphs", "/**\n * a<br />\n * <p>\n * b\n * @since @next\n */"],
		[
			"after a code block in a comment without stars",
			"/**\n  ```ts\n  a * b\n  ```\n  @since @next\n*/",
		],
		["before a code block", "/**\n * @since @next\n * > ```\n * > a\n * > ```\n */"],
		["after division", "const a = (b + c) / 2 / d;\n/** @since @next */"],
		["after a URL string", 'const a = "https://a.b/`";\n/** @since @next */'],
		["after a line comment", "// don't `\n/** @since @next */"],
		["after a regex with a backtick", "if (a) /`/.test(b);\n/** @since @next */"],
		["between a property and a slash", "a./* b */default / 2;\n/** @since @next */"],
		["after a script's first line", "#!/usr/bin/env node 'a\n/** @since @next */"],
		["inside a substitution", "const a = `${b(/** @since @next */ c)}`;"],
	] as const)("stamps a tag: %s", ([, source]) =>
		Effect.gen(function* () {
			expect(yield* stamp(source)).toEqual({
				text: source.replace("@next", "1.6.0"),
				skipped: [],
			});
		}),
	);

	it.effect.each([
		["a string", 'const a = "/** @since @next */";', [1]],
		["a template", "const a = `\n/** @since @next */\n`;", [2]],
		["a nested template", "const a = `${b}\n${`\n/** @since @next */`}`;", [3]],
		["a regex", "const a = /[/** @since @next */]/;", [1]],
		["a regex after >", "const a = /\\>[/** @since @next */]/;", [1]],
		["a regex that starts with >", "const a = />[/** @since @next */]/;", [1]],
		["a string after a regex", 'const a = />"/; const b = "/** @since @next */";', [1]],
		["a regex after default", 'export default /"/.test("/** @since @next */");', [1]],
		["a regex exported by default", "export default /[/** @since @next */]/;", [1]],
		["a regex after debugger", 'debugger\n/"/.test("/** @since @next */");', [2]],
		["a regex after a line end", 'let a: B\n/"/.test("/** @since @next */");', [2]],
		["a regex after a CR line end", 'let a: B\r/"/.test("/** @since @next */");', [2]],
		["a template after a CR line end", "// a\rconst b = `\n/** @since @next */\n`;", [3]],
		["text beside a line separator", "// a\u2028const b = `\n/** @since @next */\n`;", [3]],
		["a string after a comment", 'const a = b // (\n/ 2 / "/** @since @next */".length;', [2]],
		["a string after ++", 'const a = b++ / 2, c = "/** @since @next */ / ";', [1]],
		["a string after a property", 'const a = b.in / 2, c = "/** @since @next */ / ";', [1]],
		["a string continued after CRLF", 'const a = "b\\\r\n/** @since @next */";', [2]],
		[
			"a code block that holds another",
			"/**\n * ~~~md\n * ```ts\n * @since @next\n * ```\n * ~~~\n */",
			[4],
		],
		[
			"a longer code block",
			"/**\n * ````md\n * ```\n * @since @next\n * ```\n * ````\n */",
			[4],
		],
		[
			"a code block that shows a quoted marker",
			"/**\n * ```md\n * > ```\n * @since @next\n * ```\n */",
			[4],
		],
		[
			"a code block that shows a list",
			"/**\n * ```md\n * * ```\n * @since @next\n * ```\n */",
			[4],
		],
		[
			"an indented code block",
			"/**\n * @example\n *\n *     const a = `\n *     @since @next\n *     `\n */",
			[5],
		],
		[
			"an indented code block without stars",
			"/**\n  @example\n\n      a\n      @since @next\n*/",
			[5],
		],
		[
			"a code block after an indented marker",
			"/**\n *     ```\n *\n * ```\n * @since @next\n * ```\n */",
			[5],
		],
		["a code span with line breaks", "/**\n * `a\n * @since @next\n * b`\n */", [3]],
		[
			"a code span around an empty list item",
			"/**\n * a `b\n * *\n * @since @next\n * c` d\n */",
			[4],
		],
		[
			"a code span after an escaped backtick",
			"/**\n * Use \\` for a backtick, as in `\n * @since @next\n * ` here.\n */",
			[3],
		],
		[
			"text after an escaped backtick in a ~~~ block",
			"/**\n * ~~~\n * \\` a `\n * ~~~\n * @since @next\n */",
			[5],
		],
		[
			"preformatted HTML between code spans",
			"/**\n * `a\n * b` <pre> `c`\n *\n * @since @next\n * </pre>\n */",
			[5],
		],
		[
			"an HTML comment after an arrow",
			"/**\n * a --> b\n * <!--\n * @since @next\n * -->\n */",
			[4],
		],
		[
			"preformatted HTML with an arrow",
			"/**\n * <pre>\n * a --> b\n * @since @next\n * </pre>\n */",
			[4],
		],
		[
			"HTML code with a commented-out end",
			"/**\n * <code>\n * <!-- </code> -->\n * @since @next\n * </code>\n */",
			[4],
		],
		[
			"HTML code with an end in an attribute",
			'/**\n * <code>\n * <b title="</code>">\n * @since @next\n * </b></code>\n */',
			[4],
		],
		[
			"HTML code with an end in a code span",
			"/**\n * a <code>\n * `b\n * </code>`\n * @since @next\n * </code>\n */",
			[5],
		],
		[
			"HTML code after a backtick in an attribute",
			'/**\n * <b title="`"><code> `</b>\n * @since @next\n * </code>\n */',
			[3],
		],
		[
			"a code block after HTML that holds a marker",
			"/**\n * <p>\n * ```\n * a\n *\n * ```\n * @since @next\n * ```\n */",
			[7],
		],
		[
			"a code block after a list in a comment without stars",
			"/**\n  a\n\n  * ```ts\n    b\n\n  ```\n  @since @next\n  ```\n*/",
			[8],
		],
		[
			"a ~~~ block after a list in a comment without stars",
			"/**\n  a\n\n  * ~~~ts\n    b\n\n  ~~~\n  @since @next\n  ~~~\n*/",
			[8],
		],
		[
			"HTML code after a code span that can be plain text",
			"/**\n * <code>\n * </code>\n * `<code>`\n * @since @next\n * </code>\n */",
			[5],
		],
		[
			"HTML code with an end in an indented code block",
			"/**\n * a <code>\n *\n *     </code>\n * @since @next\n * </code>\n */",
			[5],
		],
		...(
			[
				["an escaped end", "\\</code>"],
				["an end with a slash", "</code />"],
				["an end in a link's address", "[a](</code>)"],
				["an end in a link's title", '[a](b "</code>")'],
				["an end in a list item's code block", "-     </code>"],
				["an end in a code block after a heading", "===\n *     </code>"],
			] as const
		).map(([name, end]) => {
			const source = `/**\n * Example <code>\n * ${end}\n * @since @next\n * </code>\n */`;

			return [`HTML code with ${name}`, source, [end.includes("\n") ? 5 : 4]] as const;
		}),
		[
			"a code block after U+00A0 behind a marker",
			"/**\n * ~~~md\n * a\n * ~~~\u00A0\n * @since @next\n * ~~~\n */",
			[5],
		],
		[
			"a code block after U+2003 behind a marker",
			"/**\n * ```md\n * a\n * ```\u2003\n * @since @next\n * ```\n */",
			[5],
		],
		[
			"a code span after a line with U+00A0",
			"/**\n * Use `a\n * \u00A0\n * @since @next\n * b` here.\n */",
			[4],
		],
		[
			"a code span before a line with U+00A0",
			"/**\n * Use `a\n * @since @next\n * \u00A0\n * b` here.\n */",
			[3],
		],
		[
			"a code span after a backtick in a link's address",
			"/**\n * [a](`) b `\n * @since @next\n * c `\n */",
			[3],
		],
		[
			"HTML code after a backtick in a link's address",
			"/**\n * [a](`) <code> `\n * @since @next\n * </code>\n */",
			[3],
		],
		[
			"HTML code after a backtick in an email address",
			"/**\n * <1`@b.c> <code> `\n * @since @next\n * </code>\n */",
			[3],
		],
		[
			"a code block after a marker behind a tab",
			"/**\n *\t```\n * ```\n * @since @next\n * ```\n */",
			[4],
		],
		[
			"a code span before a line with `/**`",
			"/**\nShow these lines `\n@since @next\n/**\n` literally.\n*/",
			[3],
		],
		[
			"a comment in an indented code block",
			"/**\nUse this form:\n\n    /** @since @next *\\/\n    export const x = 1;\n*/",
			[4],
		],
		[
			"a code block indented with tabs",
			"/**\n * Example\n *\n *\tconst x = 1;\n *\t@since @next\n */",
			[5],
		],
		["a code block that contains only `/**`", "/**\n *\t/**\n *\t@since @next\n */", [3]],
		[
			"a code block indented with spaces and a tab",
			"/**\n * Example\n *\n *     const x = 1;\n *\t@since @next\n */",
			[5],
		],
		[
			"a code block right after the stars",
			"/**\n *Example\n *\n *    const x = 1;\n *    @since @next\n */",
			[5],
		],
		[
			"a code block after text on the first line",
			"/** Example\n\n    const x = 1;\n    @since @next\n*/",
			[4],
		],
		...(
			[
				["U+00A0 and a star", "\u00A0**Example**"],
				["U+2003 and a star", "\u2003*Example*"],
				["U+00A0", "\u00A0Example"],
			] as const
		).map(
			([name, text]) =>
				[
					`a code block after a line that starts with ${name}`,
					`/**\n${text}\n\n    const x = 1;\n    @since @next\n*/`,
					[5],
				] as const,
		),
		["a tag after a line with only a slash", "/**\n * Text.\n/\n * @since @next\n */", [4]],
		...(
			[
				["a link's title after an escape", '[a](b\\)c "d ` e") Show `'],
				["a link's name after an escape", "[a][b\\] ` c] Show `"],
				["an email address", "<`@b.c> Show `"],
			] as const
		).map(
			([name, text]) =>
				[
					`a code span after a backtick in ${name}`,
					`/**\n * ${text}\n * @since @next\n * \` here.\n */`,
					[3],
				] as const,
		),
		["text in a comment with some stars", "/**\n * a\n @since @next\n */", [3]],
		["preformatted HTML", "/**\n * <pre>\n * @since @next\n * </pre>\n */", [3]],
		["a code block with CR line ends", "/**\r * ```\r * @since @next\r * ```\r */", [3]],
		["a code block after a list", "/**\n * - ```\n * ```\n * @since @next\n * ```\n */", [4]],
		["a code block after a tag", "/**\n * @example ```ts\n * @since @next\n * ```\n */", [3]],
		["a code block in a quote", "/**\n * > ```\n * > @since @next\n * > ```\n */", [3]],
		["a code block in a list", "/**\n * - ```ts\n *   @since @next\n *   ```\n */", [3]],
		[
			"a code block after a marker in prose",
			"/**\n * @remarks Use ~~~ for blocks.\n *\n * ~~~\n * @since @next\n * ~~~\n */",
			[5],
		],
		[
			"a code block after a tag that starts with a marker",
			"/**\n * @remarks ~~~ opens a block.\n *\n * ~~~\n * @since @next\n * ~~~\n */",
			[5],
		],
		[
			"a code block after another marker in prose",
			"/**\n * @see Use ~~~ too.\n * ```\n * ~~~\n * @since @next\n * ```\n */",
			[5],
		],
		[
			"a code block between a marker in prose and an example",
			"/**\n * @remarks ~~~ opens a block.\n *\n * ~~~\n * @since @next\n * ~~~\n *\n * @example ~~~ts\n * a\n * ~~~\n */",
			[5],
		],
		[
			"a code block after an example and a marker in prose",
			"/**\n * @example ~~~ts\n * a\n * ~~~\n *\n * @remarks Use ~~~ for blocks.\n *\n * ~~~\n * @since @next\n * ~~~\n */",
			[9],
		],
		[
			"a code block after an example that starts with prose",
			"/**\n * @example ~~~ opens a block.\n * ~~~\n * @since @next\n * ~~~\n */",
			[4],
		],
		[
			"a code block after an example's caption",
			"/**\n * @example ``` fences\n *\n * ```\n * @since @next\n * ```\n */",
			[5],
		],
		[
			"a code block after a caption without a blank line",
			"/**\n * @example ``` fences\n * ```\n * @since @next\n * ```\n */",
			[4],
		],
		[
			"a code block after a caption on the first line",
			"export const a = 1;\n/** ``` fences\n *\n * ```\n * @since @next\n * ```\n */",
			[5],
		],
		[
			"a code block after a ~~~ caption on the first line",
			"/** ~~~ fences\n * ~~~\n * @since @next\n * ~~~\n */",
			[3],
		],
		[
			"text after a caption that a block could follow",
			"/**\n * @example ``` fences\n *\n * ```\n * @since @next\n */",
			[5],
		],
		[
			"text after two examples, where the first can be a caption",
			"/**\n * @example ```ts\n * a\n * ```\n * @example ~~~\n * b\n * ~~~\n * @since @next\n */",
			[8],
		],
		[
			"text after a longer closing fence",
			"/**\n * ```\n * a\n * ````\n * @since @next\n */",
			[5],
		],
		[
			"text after a shorter closing fence",
			"/**\n * ````\n * a\n * ```\n * @since @next\n */",
			[5],
		],
		[
			"text after a code block in a list",
			"/**\n * - ```ts\n *   a\n *   ```\n * @since @next\n */",
			[5],
		],
		[
			"text after an indented code block in a list",
			"/**\n * - a\n *   ```ts\n *   b\n *   ```\n * @since @next\n */",
			[6],
		],
		[
			"text after a code block in a quote",
			"/**\n * > ```ts\n * > a\n * > ```\n * @since @next\n */",
			[5],
		],
		[
			"text after a quote that ends its code block",
			"/**\n * > ```ts\n * > a\n * @since @next\n */",
			[4],
		],
		[
			"text after a list that ends its code block",
			"/**\n * - ```ts\n *   a\n * @since @next\n */",
			[4],
		],
		[
			"text after a code block that holds other markers",
			"/**\n * ~~~md\n * ```\n * ~~~\n * @since @next\n */",
			[5],
		],
		[
			"text after a backtick that a code block could close",
			"/**\n * a `b\n * ```\n * c `d\n * ```\n * @since @next\n */",
			[6],
		],
		[
			"text after a ~~~ block with a backtick",
			"/**\n * ~~~\n * a `b\n * ~~~\n * @since @next\n * c` d\n */",
			[5],
		],
		["an unclosed code block after a tag", "/**\n * @example ~~~\n * @since @next\n */", [3]],
		["a line comment", "// @since @next", [1]],
		["a line comment that looks like a doc comment", "// /** @since @next */", [1]],
		["a plain block comment", "/* @since @next */", [1]],
		["prose", "/** Write `@since @next` above new exports. */", [1]],
		["a code block", "/**\n * ```ts\n * @since @next\n * ```\n */", [3]],
		["an unclosed template", "const a = `\n/** @since @next */", [2]],
		["an unclosed string", 'const a = "b;\n/** @since @next */', [2]],
		["a closing brace too many", "}\n/** @since @next */", [2]],
		// Both slashes can divide, or start regular expressions that end at the comment.
		[
			"a comment that can be read in two ways",
			"a = b / c; /** @since @next */ d = e / f;",
			[1],
		],
		[
			"a string after a property behind a comment",
			'const b = a./* c */ default / 2; const d = "e/ /** @since @next */";',
			[1],
		],
		[
			"a template after a property behind a comment",
			'const b = a./* c */ default / 2; const d = "e/ `";\nconst f = `\n/** @since @next */\n`;',
			[3],
		],
		["another tag", "/** @since @next-major */", []],
		["another version", "/** @since 1.0.0 */", []],
	] as const)("leaves %s and reports its line", ([, source, skipped]) =>
		Effect.gen(function* () {
			expect(yield* stamp(source)).toEqual({ text: source, skipped });
		}),
	);

	it.effect("tells doc comments in a .tsx file from JSX text", () =>
		Effect.gen(function* () {
			const source = `type Props = {
	/** @since @next */
	readonly size?: Array<string>;
};
const Icon = () => <img onLoad={() => 1} />;
const Before = ({ a }: Props) => <p title="x">Don't</p>;
/** @since @next */
export const Example = () => (
	<pre>
		/** @since @next */
		const a = 1;
	</pre>
);
/** @since @next */
export const After = () => <><p>/** @since @next */</p></>;
`;
			const { text, skipped } = yield* stamp(source, "index.tsx");
			const stampedLines = text
				.split("\n")
				.flatMap((line, index) => (line.includes("1.6.0") ? index + 1 : []));
			expect(stampedLines).toEqual([2, 7, 14]);
			expect(skipped).toEqual([10, 15]);
		}),
	);

	it.effect.each([
		["a generic element", "const a = <Box<string>>/** @since @next */</Box>;"],
		["spaces in tags", "const a = < Box >/** @since @next */</ Box >;"],
		["/> in an attribute", 'const a = <p title="/>">/** @since @next */</p>;'],
		["a tag in an attribute", 'const a = <p title="</p>">/** @since @next */</p>;'],
		// The first backtick is text, so the second one opens a template.
		["a backtick in text", "const a = <p>`</p>;\nconst b = `/** @since @next */`;"],
		["an attribute with line breaks", 'const a = <input title="\n/** @since @next */\n" />;'],
		[
			"an attribute with line breaks inside an element",
			'const a = <p><input title="\n/** @since @next */\n" /></p>;',
		],
		["a backslash in an attribute", 'const a = <p title="\\" id="/** @since @next */" />;'],
		[
			"a backslash after an attribute with a semicolon",
			'const a = <p title="&amp;" b="C:\\" id="/** @since @next */" />;',
		],
		["spaces in a name", "const a = <UI . Code>/** @since @next */</UI.Code>;"],
		["comments in a name", "const a = <UI/* b */.Code>/** @since @next */</UI . Code>;"],
		[
			"a string after a comment in a closing tag",
			'const a = [<p>b<//* c */p>, "\\\n/** @since @next */"];',
		],
		["a fragment's end in a regex", "const a = /[</>]/;\nconst b = <>/** @since @next */</>;"],
		["a tag in a regex", "const a = /[</p>]/;\nconst b = <p>/** @since @next */</p>;"],
		["a line comment before a name", "const a = < // b\r\n p>/** @since @next */</p>;"],
		["an arrow in a regex", '/=>/>"/ /** @since @next */"'],
		["an escape in a name", "const a = <\\u0070>/** @since @next */</p>;"],
		["a comment before a name", "const a = </* b */p>/** @since @next */</p>;"],
		["a tag in a template", "const a = `</p>`;\nconst b = <p>/** @since @next */</p>;"],
		["a tag in a string", 'const a = "</p>";\nconst b = <p>/** @since @next */</p>;'],
		["a tag in a comment", "const a = <p>{/* </p> */}/** @since @next */</p>;"],
		["a space before a tag's end", "const a = <p>/** @since @next */<br / ></p>;"],
		["a comment in a tag's end", "const a = <p>/** @since @next */<br / /* b */ ></p>;"],
		["a tag end in a comment", "const a = <p // />\n>/** @since @next */</p>;"],
		["a comment before a tag's end", "const a = <p b={1} /* c */>/** @since @next */</p>;"],
		[
			"a brace that quotes in text hide",
			'const a = <p>{f(<b>"</b>)} " /** @since @next */</p>;',
		],
		["a regex like a tag's end", 'type A = "b"\n/>"/.test("/** @since @next */");'],
		[
			"a continued string after // in text",
			'const a = [<>http://b</>, "\\\n/** @since @next */"];\nconst c = <></>;',
		],
		["a quote in text", 'const a = <b>"</b>, c = ["</p>", <p>/** @since @next */</p>];'],
		["a comment mark in text", "const a = <p>// `</p>;\nconst b = `\n/** @since @next */`;"],
	] as const)("leaves JSX text alone: %s", ([, source]) =>
		Effect.gen(function* () {
			expect(yield* stamp(source, "index.tsx")).toEqual({
				text: source,
				skipped: [source.slice(0, source.indexOf("@since")).split("\n").length],
			});
		}),
	);

	it.effect.each([
		["templates and comments", "const a = <p className={`b ${c}`}>{/* `d` */}</p>;"],
		["an attribute with line breaks", 'const a = <p className="\n\tb\n">c</p>;'],
		["quoted text", 'const a = <p title="b">Don\'t "c"</p>;'],
		["a template in an expression", "const a = <p>{b ? `c` : d}</p>;"],
		["tags on one line", 'const a = <p><b c={1} /> <i d="e">f</i></p>;'],
		["an escaped quote", 'const a = "b\\"c";\nconst d = <p>e</p>;'],
	] as const)("stamps tags after JSX with %s", ([, jsx]) =>
		Effect.gen(function* () {
			const { text } = yield* stamp(
				`${jsx}\n/** @since @next */\nconst z = <p>z</p>;\n`,
				"index.tsx",
			);
			expect(text).toContain("@since 1.6.0");
		}),
	);

	it.effect.each([
		["a code block", "```ts\n * a\n * ```"],
		["an indented code block", "  ```ts\n * a\n * ```"],
		["an indented code block", "    a `b`\n *"],
		["a code block after a tag", "@example ```ts\n * a\n * ```"],
	] as const)("stamps tags after %s", ([, block]) =>
		Effect.gen(function* () {
			const { text } = yield* stamp(`/**\n * ${block}\n * @since @next\n */`);
			expect(text).toContain("@since 1.6.0");
		}),
	);

	it.effect("stamps tags before examples and leaves those between them", () =>
		Effect.gen(function* () {
			const example = " * @example ~~~ts\n * a\n * ~~~\n";
			const { text, skipped } = yield* stamp(
				`/**\n * @since @next\n${example} * @since @next\n${example} */`,
			);
			expect(text.split("\n")[1]).toBe(" * @since 1.6.0");
			expect(skipped).toEqual([6]);
		}),
	);

	it.effect.each([
		["no stars", "/**\n\t\ta\n\t\t@since @next\n\t*/"],
		["CRLF", "/**\r\n * a\r\n * @since @next\r\n */"],
		["CR", "/**\r * a\r * @since @next\r */"],
		["a tab", "/**\n *\t@since @next\n */"],
	] as const)("stamps tags in comments with %s", ([, source]) =>
		Effect.gen(function* () {
			expect((yield* stamp(source)).text).toBe(source.replace("@next", "1.6.0"));
		}),
	);

	it.effect.each([
		["index.ts", 'const b = a./* c */ default / 2; const d = "e/ /** @since @next */";', [2]],
		["index.ts", "const a = b // (\n/ 2 / `\n/** @since @next */`.length;", [4]],
		["index.tsx", "const a = /[</>]/;\nconst b = <>/** @since @next */</>;", [3]],
		["index.tsx", "const a = < // b\r\n p>/** @since @next */</p>;", [3]],
	] as const)("stamps the ordinary tags around other text in %s: %s", ([name, source, skipped]) =>
		Effect.gen(function* () {
			const tagged = yield* stamp(
				`/** @since @next */\n${source}\n/** @since @next */\nexport const z = 1;\n`,
				name,
			);
			expect(tagged).toEqual({
				text: `/** @since 1.6.0 */\n${source}\n/** @since 1.6.0 */\nexport const z = 1;\n`,
				skipped,
			});
		}),
	);

	it.effect.each([
		["nested braces", `const a = ${"1 / {b: ".repeat(5000)}1${"}".repeat(5000)};\n`],
		["a long line in a comment", `/**\n * ${"` ".repeat(3000)}\n * @since @next\n */\n`],
	] as const)("leaves the whole file when it takes too much work: %s", ([, costly]) =>
		Effect.gen(function* () {
			const tag = "/** @since @next */\n";
			const source = `${tag}export const a = 1;\n${costly}${tag}export const z = 1;\n`;
			const lines = source
				.split("\n")
				.flatMap((line, index) => (line.includes("@since @next") ? index + 1 : []));
			const { text, skipped } = yield* stamp(source);
			expect(text).toBe(source);
			expect(skipped).toEqual(lines);
			expect((yield* stamp(source.replace(costly, ""))).skipped).toEqual([]);
		}),
	);

	it.effect("stamps tags in long files", () =>
		Effect.gen(function* () {
			const source = `${"a = b / {c: 1} / 2;\n".repeat(20_000)}/** @since @next */\n`;
			expect((yield* stamp(source)).skipped).toEqual([]);
		}),
	);

	it.effect("reads only TypeScript files", () =>
		Effect.gen(function* () {
			const source = "/** @since @next */";
			expect((yield* stamp(source, "a.md")).text).toBe(source);
			expect((yield* stamp(source, "a.js")).text).toBe(source);
			expect((yield* stamp(source, "a.mtsx")).text).toBe(source);
			expect((yield* stamp(source, "a.mts")).text).toBe("/** @since 1.6.0 */");
		}),
	);
});

describe("notices", () => {
	it.effect("reports missing files and replacements as info", () =>
		Effect.gen(function* () {
			const { notices, changes } = yield* stage([
				Replace.content({ files: "blog/*.md", match: "@next", with: "1" }),
				File.rename({ files: "missing/*.md", to: "a.md" }),
				ReleaseStep.for(widgets, Replace.since({ files: "./*.json" })),
			]);
			expect(changes).toEqual([]);
			expect(notices.map(({ severity, reason, data }) => [severity, reason, data])).toEqual([
				[
					"info",
					"NoReplacements",
					{
						step: { step: "steps[0]", kind: "Replace.content" },
						filesInspected: 1,
						replacements: 0,
					},
				],
				[
					"info",
					"NoMatches",
					{
						step: { step: "steps[1]", kind: "File.rename" },
						filesInspected: 0,
						replacements: 0,
					},
				],
				[
					"info",
					"NoMatches",
					{
						step: { step: "steps[2][0]", kind: "Replace.since", package: widgets.name },
						filesInspected: 0,
						replacements: 0,
					},
				],
			]);
		}),
	);
});

describe("failures", () => {
	const note = File.create({ path: "a.md", content: "a" });

	it.effect("wraps what a callback throws or fails with", () =>
		Effect.gen(function* () {
			const cause = new Error("no title");
			const thrown: ReleaseStep.Step = File.create({
				path: "b.md",
				content: () => {
					throw cause;
				},
			});
			const failed: ReleaseStep.Step = File.create({
				path: "b.md",
				content: () => Effect.fail(cause),
			});
			// @ts-expect-error a callback cannot return a Promise.
			const promised = File.create({ path: "b.md", content: () => Promise.reject(cause) });
			// @ts-expect-error content is a string.
			const numeric = File.create({ path: "b.md", content: () => 1 });

			for (const step of [thrown, failed]) {
				const error = yield* Effect.flip(stage([note, step]));
				expect(error).toMatchObject({
					_tag: "@deltafold/release/StepFailed",
					reason: "StepCallback",
					message: "steps[1] File.create: the callback failed: no title",
					step: { step: "steps[1]", kind: "File.create" },
				} satisfies Partial<StepFailed>);
				expect(Reflect.get(error, "cause")).toBe(cause);
			}

			for (const step of [promised, numeric])
				expect(yield* failure([note, step])).toMatchObject({ reason: "StepCallback" });
		}),
	);

	it.effect("names the step when its callback uses a bad path", () =>
		Effect.gen(function* () {
			expect(
				yield* failure([
					Annotate.metadata(({ files }) =>
						Effect.map(files.read("../secret"), (text) => ({ text })),
					),
				]),
			).toMatchObject({ reason: "OutsideWorkspace", step: "steps[0]" });
		}),
	);

	it.effect("returns nothing when interrupted", () =>
		Effect.gen(function* () {
			const started = yield* Deferred.make<void>();
			const { effect, memory } = staging([
				note,
				File.create({
					path: "b.md",
					content: () =>
						Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
				}),
			]);
			const fiber = yield* Effect.forkChild(effect);
			yield* Deferred.await(started);
			yield* Fiber.interrupt(fiber);
			expect(memory.files.has(`${root}/a.md`)).toBe(false);
			expect((yield* Fiber.await(fiber))._tag).toBe("Failure");
		}),
	);

	it.effect("gives the same result for the same files", () =>
		Effect.gen(function* () {
			const steps = [
				ReleaseStep.each(
					Replace.since(),
					Annotate.metadata(({ version }) => ({ version })),
					File.create({ path: "./NOTES.md", content: ({ version }) => version }),
				),
			];
			const { plan: _first, ...first } = yield* stage(steps);
			const { plan: _second, ...second } = yield* stage(steps);
			expect(second).toEqual(first);
		}),
	);
});

describe("unsupported paths", () => {
	it.effect("prepare refuses a plan with steps before it reads anything", () => {
		const read: Array<string> = [];
		const { provide } = memoryFs(base, { beforeRead: (path) => read.push(path) });

		return Effect.gen(function* () {
			const refused = ReleaseFiles.prepare(planned([Replace.since({ package: widgets })]), {
				pending: [],
			});
			expect(yield* Effect.flip(refused)).toMatchObject({
				issues: [{ reason: "UnsupportedSteps", subjects: ["files"] }],
			});
			expect(read).toEqual([]);
			// A group with an empty list behaves as one without steps.
			const allowed = yield* Effect.flip(ReleaseFiles.prepare(planned([]), { pending: [] }));
			expect(allowed).not.toMatchObject({ issues: [{ reason: "UnsupportedSteps" }] });
		}).pipe(provide);
	});

	it.effect("stage refuses replacements, and a snapshot without package directories", () =>
		Effect.gen(function* () {
			expect(
				yield* Effect.flip(
					stage([], {
						replacements: [{ files: ["a.md"], match: "@next", versionOf: widgets }],
					}),
				),
			).toMatchObject({ issues: [{ reason: "UnsupportedSteps", subjects: ["@next"] }] });

			const { provide } = memoryFs(base);
			expect(
				yield* Effect.flip(
					ReleaseFiles.stage(planned([]), { snapshot: { reads: new Map(), globs: [] } }),
				).pipe(provide),
			).toMatchObject({ issues: [{ reason: "MissingSource" }] });
		}),
	);
});
