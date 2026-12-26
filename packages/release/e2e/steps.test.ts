// Stages steps on real files, where links, directories, and inodes behave as they do for users.
import { linkSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Result } from "effect";

import {
	File,
	ReleaseChange,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	ReleaseStep,
	Replace,
	SemVerStrategy,
} from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { Workspace } from "@deltafold/release/workspace";
import { History, Package, Version } from "deltafold";

const widgets = Package.make("widgets", {
	history: History.make({ versions: [Version.make("1.0.0", { changes: [] })], migrations: [] }),
});
const change = ReleaseChange.define();

type Steps = ReleaseGroup.Steps<ReleaseChange.Metadata, unknown>["steps"];

/** Lists what a step finds. */
const list = (files: string, exclude: ReadonlyArray<string> = []): ReleaseStep.Step =>
	File.create({
		path: "list.md",
		content: (context) =>
			Effect.map(context.files.glob(files, { exclude }), (paths) => paths.join("\n")),
	});

/** Copies what a step reads at `path`. */
const copyOf = (path: string): ReleaseStep.Step =>
	File.create({
		path: "copy.md",
		content: ({ files }) => Effect.map(files.read(path), (text) => text ?? ""),
	});

const inWorkspace = <A, E>(
	use: (
		root: string,
		stage: (
			steps: Steps,
		) => Effect.Effect<
			Result.Result<ReleaseFiles.Staged, unknown>,
			never,
			FileSystem.FileSystem
		>,
	) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const made = yield* fs.makeTempDirectoryScoped({ prefix: "deltafold-steps-" });
		const root = `${made.replaceAll("\\", "/")}/workspace`;
		yield* fs.makeDirectory(`${root}/widgets/.deltafold/versions`, { recursive: true });
		yield* fs.makeDirectory(`${root}/widgets/src`);
		yield* fs.makeDirectory(`${root}/../outside`);
		yield* fs.writeFileString(`${root}/../outside/a.md`, "outside");
		yield* fs.writeFileString(
			`${root}/widgets/package.json`,
			JSON.stringify({ name: "widgets", version: "1.0.0" }),
		);
		yield* fs.writeFileString(`${root}/widgets/src/index.ts`, "/** @since @next */\n");
		yield* fs.writeFileString(`${root}/note.md`, "note");
		// Windows creates a junction without extra privileges; elsewhere this is a symlink.
		symlinkSync(`${root}/../outside`, `${root}/escape`, "junction");
		symlinkSync(`${root}/widgets/.deltafold/versions`, `${root}/history`, "junction");
		symlinkSync(`${root}/missing`, `${root}/dangling`, "junction");
		symlinkSync(`${root}/widgets/src`, `${root}/alias`, "junction");
		yield* fs.writeFileString(`${root}/widgets/.deltafold/versions/0.9.0.ts`, "");
		linkSync(`${root}/widgets/.deltafold/versions/0.9.0.ts`, `${root}/old.ts`);
		yield* fs.writeFileString(`${root}/widgets/.deltafold/versions/.private.ts`, "");
		linkSync(`${root}/widgets/.deltafold/versions/.private.ts`, `${root}/private.ts`);
		yield* fs.makeDirectory(`${root}/shared`);
		yield* fs.writeFileString(`${root}/shared/a.ts`, "");
		symlinkSync(`${root}/shared`, `${root}/widgets/.deltafold/versions/shared`, "junction");
		linkSync(`${root}/shared/a.ts`, `${root}/shared-copy.ts`);
		// Leads back to a directory that contains it.
		symlinkSync(`${root}/shared`, `${root}/shared/again`, "junction");
		linkSync(`${root}/note.md`, `${root}/note-again.md`);
		linkSync(`${root}/widgets/package.json`, `${root}/manifest.json`);

		return yield* use(root, (steps) =>
			Effect.gen(function* () {
				const group = ReleaseGroup.make("widgets", {
					packages: [widgets],
					definitions: { change },
					versioning: {
						strategy: SemVerStrategy.make({ bump: ({ metadata }) => metadata.bump }),
					},
					steps: steps ?? [],
				});
				const { input, snapshot } = yield* Workspace.resolve(
					Workspace.make({
						root,
						adapter: Npm,
						packages: [{ dir: "widgets", package: widgets }],
					}),
					group,
					{
						packages: [
							{
								package: widgets,
								changes: [change.make("a", { bump: "minor" })`A.`],
							},
						],
					},
				);
				const plan = Result.getOrThrow(
					ReleasePlan.calculate(ReleaseDraft.make(group, input)),
				);

				return yield* ReleaseFiles.stage(plan, { snapshot });
			}).pipe(Effect.result),
		);
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test runs one program on the real filesystem
		Effect.provide(NodeFileSystem.layer),
	);

const at = (path: string) => File.create({ path, content: "" });
const edit = (files: string): ReleaseStep.Step =>
	File.transform({ files, transform: ({ content }) => `${content}!` });

describe("staging on disk", () => {
	it.effect("writes nothing and records which file each path reached", () =>
		inWorkspace((root, stage) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const staged = Result.getOrThrow(
					yield* stage([
						ReleaseStep.each(Replace.since()),
						File.rename({ files: "note.md", to: "docs/note.md" }),
						// Matches directories and the link to nowhere, which are not files.
						Replace.content({
							files: "**",
							exclude: ["escape/**", "note-again.md"],
							match: "absent",
							with: "",
						}),
					]),
				);
				expect(staged.changes.map(({ before, after }) => [before?.path, after])).toEqual([
					["note.md", { path: "docs/note.md", content: "note" }],
					[
						"widgets/src/index.ts",
						{ path: "widgets/src/index.ts", content: "/** @since 1.1.0 */\n" },
					],
				]);
				expect(staged.files.get("note.md")).toHaveLength(2);
				expect(staged.files.get("docs/note.md")).toEqual([
					expect.stringMatching(/\/workspace\/docs\/note\.md$/),
				]);
				expect(yield* fs.exists(`${root}/docs`)).toBe(false);
				expect(yield* fs.readFileString(`${root}/note.md`)).toBe("note");
				expect(yield* fs.readFileString(`${root}/widgets/src/index.ts`)).toContain("@next");
			}),
		),
	);

	it.effect("refuses paths that lead somewhere they must not", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				const cases: ReadonlyArray<readonly [string, ReleaseStep.Step]> = [
					["OutsideWorkspace", at("escape/new/b.md")],
					["OutsideWorkspace", edit("escape/a.md")],
					["ProtectedPath", at("history/2.0.0.ts")],
					["PathConflict", at("widgets/.DELTAFOLD/Versions/2.0.0.ts")],
					["ProtectedPath", edit("manifest.json")],
					["ProtectedPath", edit("old.ts")],
					["ProtectedPath", edit("private.ts")],
					["ProtectedPath", edit("shared/a.ts")],
					["ProtectedPath", edit("shared-copy.ts")],
					["OutsideWorkspace", at("escape/a.md")],
					[
						"OutsideWorkspace",
						File.transform({ files: "escape/*", transform: () => undefined }),
					],
					["PathConflict", edit("note*.md")],
					["PathConflict", at("widgets/src")],
					["PathConflict", at("note.md/a.md")],
					["PathConflict", at("dangling")],
					["PathConflict", at("dangling/b.md")],
				];

				for (const [reason, step] of cases)
					expect(yield* stage([step])).toMatchObject({ failure: { reason } });
			}),
		),
	);

	it.effect("does not let a callback read outside the workspace", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				for (const path of ["escape/a.md", "escape/missing.md"]) {
					expect(yield* stage([copyOf(path)])).toMatchObject({
						failure: { reason: "OutsideWorkspace", subjects: [path] },
					});
				}
			}),
		),
	);

	it.effect("does not list directories outside the workspace", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				for (const files of ["escape/*.none", "escape/missing.md", "*/*.none", "escape/**"])
					expect(yield* stage([list(files)])).toMatchObject({
						failure: { reason: "OutsideWorkspace", subjects: ["escape"] },
					});

				for (const [files, exclude] of [
					["**/*.none", []],
					["*/*.none", ["escape/**"]],
				] as const)
					expect(yield* stage([list(files, exclude)])).toMatchObject({
						success: { changes: [{ after: { content: "" } }] },
					});
			}),
		),
	);

	it.effect("refuses versions directories outside the workspace without listing them", () =>
		inWorkspace((root, stage) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const versions = `${root}/widgets/.deltafold/versions`;
				const listed: Array<string> = [];
				const watched = FileSystem.FileSystem.of({
					...fs,
					readDirectory: (path, options) => {
						listed.push(path);

						return fs.readDirectory(path, options);
					},
					readDirectoryEntries: (path) => {
						listed.push(path);

						return fs.readDirectoryEntries(path);
					},
				});
				const outside = stage([at("notice.txt")]).pipe(
					Effect.provideService(FileSystem.FileSystem, watched),
				);
				symlinkSync(`${root}/../outside`, `${versions}/outside`, "junction");
				expect(yield* outside).toMatchObject({
					failure: {
						issues: [
							{
								reason: "OutsideWorkspace",
								subjects: ["widgets/.deltafold/versions/outside"],
							},
						],
					},
				});
				yield* fs.remove(versions, { recursive: true });
				symlinkSync(`${root}/../outside`, versions, "junction");
				expect(yield* outside).toMatchObject({
					failure: {
						issues: [
							{
								reason: "OutsideWorkspace",
								subjects: ["widgets/.deltafold/versions"],
							},
						],
					},
				});
				expect(listed.filter((path) => path.includes("outside"))).toEqual([]);
				expect(listed.filter((path) => path === versions)).toHaveLength(1);
			}),
		),
	);

	it.effect("refuses a file and a directory that links give the same place", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				for (const [first, second] of [
					["widgets/src/new", "alias/new/a.md"],
					["alias/new/a.md", "widgets/src/new"],
					["widgets/src/new/a.md", "alias/New/b.md"],
				] as const)
					expect(yield* stage([at(first), at(second)])).toMatchObject({
						failure: { reason: "PathConflict", subjects: [second, first] },
					});
			}),
		),
	);

	it.effect("refuses another path to a file that a step edited, moved, or created", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				const file = "widgets/src/index.ts";
				const cases: ReadonlyArray<readonly [string, ReadonlyArray<ReleaseStep.Step>]> = [
					["alias/index.ts", [edit(file), copyOf("alias/index.ts")]],
					["alias/index.ts", [edit(file), edit("alias/*")]],
					[
						"alias/index.ts",
						[File.rename({ files: file, to: "moved.ts" }), copyOf("alias/index.ts")],
					],
					["alias/new.ts", [at("widgets/src/new.ts"), at("alias/new.ts")]],
					["alias/new.ts", [at("widgets/src/new.ts"), copyOf("alias/new.ts")]],
					["alias/new.ts", [at("widgets/src/new.ts"), edit("alias/n*.ts")]],
					["alias/new/a.md", [at("widgets/src/new/a.md"), edit("alias/new/*.md")]],
					["alias/new/a.md", [at("widgets/src/new/a.md"), edit("a*/new/*.md")]],
					[
						"alias/index.ts",
						[File.rename({ files: file, to: "moved.ts" }), list("alias/*.ts")],
					],
					["note-again.md", [edit("note.md"), copyOf("note-again.md")]],
				];

				for (const [path, steps] of cases)
					expect(yield* stage(steps)).toMatchObject({
						failure: { reason: "PathConflict", subjects: [path, expect.any(String)] },
					});
			}),
		),
	);

	it.effect("keeps every character of UTF-8 text and refuses other bytes", () =>
		inWorkspace((root, stage) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const text = "\uFEFFabc \uFFFD\r\n";
				yield* fs.writeFileString(`${root}/text.txt`, text);
				yield* fs.writeFile(`${root}/binary.bin`, Uint8Array.of(0x61, 0xff, 0x62));
				const staged = Result.getOrThrow(
					yield* stage([File.rename({ files: "text.txt", to: "moved.txt" })]),
				);
				expect(staged.changes).toMatchObject([
					{
						before: { path: "text.txt", content: text },
						after: { path: "moved.txt", content: text },
					},
				]);
				expect(
					yield* stage([File.rename({ files: "binary.bin", to: "moved.bin" })]),
				).toMatchObject({
					failure: { reason: "UnreadableText", subjects: ["binary.bin"] },
				});
			}),
		),
	);

	it.effect("reports a link cycle instead of reading it as a missing file", () =>
		inWorkspace((root, stage) =>
			Effect.gen(function* () {
				symlinkSync(`${root}/loop`, `${root}/loop`, "junction");
				const read: ReleaseStep.Step = File.create({
					path: "copy.md",
					content: ({ files }) =>
						Effect.map(files.read("loop"), (text) => text ?? "none"),
				});
				expect(yield* stage([read])).toMatchObject({
					failure: { reason: "StepCallback" },
				});
			}),
		),
	);
});

describe("the built entry point", () => {
	it("exports the step constructors", () => {
		// Node resolves the published condition, so this loads the built files.
		const built: unknown = createRequire(import.meta.url)("@deltafold/release");
		expect(built).toMatchObject({
			Annotate: { metadata: expect.any(Function) },
			File: {
				create: expect.any(Function),
				rename: expect.any(Function),
				transform: expect.any(Function),
			},
			ReleaseFiles: { stage: expect.any(Function) },
			ReleaseStep: { each: expect.any(Function), for: expect.any(Function) },
			Replace: { content: expect.any(Function), since: expect.any(Function) },
			StepFailed: expect.any(Function),
		});
		expect(new Set(Object.keys(Reflect.get(Object(built), "ReleaseStep")))).toEqual(
			new Set(["each", "for"]),
		);
	});
});
