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
							exclude: ["escape/**"],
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
				expect(staged.files.get("docs/note.md")).toEqual([]);
				expect(yield* fs.exists(`${root}/docs`)).toBe(false);
				expect(yield* fs.readFileString(`${root}/note.md`)).toBe("note");
				expect(yield* fs.readFileString(`${root}/widgets/src/index.ts`)).toContain("@next");
			}),
		),
	);

	it.effect("refuses paths that lead somewhere they must not", () =>
		inWorkspace((_, stage) =>
			Effect.gen(function* () {
				const cases = [
					["OutsideWorkspace", at("escape/new/b.md")],
					["OutsideWorkspace", edit("escape/a.md")],
					["ProtectedPath", at("history/2.0.0.ts")],
					["ProtectedPath", at("widgets/.DELTAFOLD/Versions/2.0.0.ts")],
					["ProtectedPath", edit("manifest.json")],
					["PathConflict", edit("note*.md")],
					["PathConflict", at("widgets/src")],
					["PathConflict", at("note.md/a.md")],
					["PathConflict", at("dangling")],
					["PathConflict", at("dangling/b.md")],
				] as const;

				for (const [reason, step] of cases)
					expect(yield* stage([step])).toMatchObject({ failure: { reason } });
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
