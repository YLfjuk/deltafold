import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { beforeEach, expect, layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
// Vitest hoists mocks only for `vi` imported from its own module.
import { vi } from "vite-plus/test";

import { TypeScript } from "@deltafold/typescript";
import { TypeScriptNode } from "@deltafold/typescript/node";
import { analyze, changedPaths, consumption } from "../src/features/analysis/index.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { packages, problems, workspaceFiles } from "./__fixtures__/release-workspace.ts";

const events = vi.hoisted((): Array<string> => []);

vi.mock(import("typescript/async"), async (importOriginal) => {
	const original = await importOriginal();
	events.push("load");

	class API extends original.API {
		constructor(...args: ConstructorParameters<typeof original.API>) {
			super(...args);
			events.push("start");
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

const write = (root: string, files: Files) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;

		for (const [path, text] of Object.entries(files)) {
			const target = `${root}/${path}`;
			yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
			yield* fs.writeFileString(target, text);
		}
	}).pipe(Effect.orDie);

const fixture = (files: Files) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* fs
			.makeTempDirectoryScoped({ prefix: "deltafold-release-" })
			.pipe(Effect.orDie);
		yield* write(root, workspaceFiles(files));

		return root;
	});

layer(NodeFileSystem.layer)("analyze on disk", (it) => {
	beforeEach(() => {
		events.length = 0;
	});

	// This test comes first, because the module loads once per test file.
	it.effect("loads the compiler only when there is a release file to read", () =>
		Effect.gen(function* () {
			const root = yield* fixture({});
			yield* Effect.gen(function* () {
				yield* analyze({ packages });
				expect(events).toEqual([]);

				yield* write(root, { [pendingPath]: timeout });
				yield* analyze({ packages });
				yield* analyze({ packages });
				expect(events).toEqual(["load", "start"]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

	it.effect("keeps a byte order mark in evidence and out of copied text", () =>
		Effect.gen(function* () {
			const root = yield* fixture({
				[pendingPath]: timeout,
				[draftPath]: draft(`../../${pendingPath}`),
			});
			yield* Effect.gen(function* () {
				const workspace = yield* TypeScript.Workspace;
				const analysis = yield* analyze({ packages });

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
				expect(events).toEqual(["start"]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);
		}),
	);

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
