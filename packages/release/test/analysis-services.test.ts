import { describe, expect, it } from "@effect/vitest";
import {
	Array as Arr,
	ByteSize,
	Effect,
	FileSystem,
	Layer,
	Option,
	Path,
	PlatformError,
} from "effect";

import { TypeScript } from "@deltafold/typescript";
import {
	analyze,
	ChangedDuringAnalysis,
	orderDiagnostics,
} from "../src/features/analysis/index.ts";
import type { Diagnostic } from "../src/features/analysis/index.ts";

const notFound = (method: string, path: string) =>
	PlatformError.systemError({
		_tag: "NotFound",
		module: "FileSystem",
		method,
		pathOrDescriptor: path,
	});

const fileInfo = (type: FileSystem.File.Type): FileSystem.File.Info => ({
	type,
	mtime: Option.none(),
	atime: Option.none(),
	birthtime: Option.none(),
	dev: 0n,
	ino: Option.none(),
	mode: 0o644,
	nlink: Option.none(),
	uid: Option.none(),
	gid: Option.none(),
	rdev: Option.none(),
	// ByteSize has no stable constructor.
	// @effect-diagnostics-next-line unstableApiUsage:off
	size: ByteSize.zero,
	blksize: Option.none(),
	blocks: Option.none(),
});

const encoder = new TextEncoder();

const memoryWorkspace = (
	root: string,
	initial: Readonly<Record<string, string>>,
	openImpl?: TypeScript.Compiler["open"],
) => {
	const files = new Map<string, Uint8Array>(
		Object.entries(initial).map(([rel, text]) => [`${root}/${rel}`, encoder.encode(text)]),
	);
	const readPaths: Array<string> = [];
	const opened: Array<ReadonlyArray<TypeScript.OpenFile>> = [];

	const children = (dir: string) => {
		const prefix = `${dir.replace(/\/+$/, "")}/`;
		const entries = new Map<string, FileSystem.File.Type>();

		for (const key of files.keys()) {
			if (!key.startsWith(prefix)) continue;

			const [name = "", ...rest] = key.slice(prefix.length).split("/");
			entries.set(name, rest.length === 0 ? "File" : "Directory");
		}

		return entries;
	};

	const typeOf = (method: string, path: string) =>
		Effect.suspend(() => {
			if (files.has(path)) return Effect.succeed<FileSystem.File.Type>("File");

			if (path === root || children(path).size > 0)
				return Effect.succeed<FileSystem.File.Type>("Directory");

			return Effect.fail(notFound(method, path));
		});

	const fs = FileSystem.make({
		...FileSystem.makeNoop({}),
		stat: (path) => Effect.map(typeOf("stat", path), fileInfo),
		realPath: (path) => Effect.as(typeOf("realPath", path), path),
		readLink: (path) => Effect.fail(notFound("readLink", path)),
		readDirectoryEntries: (path) =>
			Effect.sync(() => [...children(path)].map(([name, type]) => ({ name, type }))),
		readFile: (path) =>
			Effect.suspend(() => {
				readPaths.push(path);
				const found = files.get(path);

				return found === undefined
					? Effect.fail(notFound("readFile", path))
					: Effect.succeed(found);
			}),
	});

	const compiler = Layer.succeed(TypeScript.Compiler, {
		open: (requested) =>
			Effect.suspend(() => {
				opened.push(requested);

				return openImpl !== undefined
					? openImpl(requested)
					: Effect.fail(new TypeScript.CompilerUnavailable({ cause: "stub" }));
			}),
	});

	return {
		readPaths,
		opened,
		layer: TypeScript.layer({ root }).pipe(
			Layer.provide(
				Layer.mergeAll(compiler, Path.layer, Layer.succeed(FileSystem.FileSystem, fs)),
			),
		),
	};
};

describe("release analysis with in-memory Effect services", () => {
	it.effect("never starts the compiler when no scoped release files exist", () => {
		const memory = memoryWorkspace("/workspace", {});

		return Effect.gen(function* () {
			const result = yield* analyze();
			expect(memory.opened).toHaveLength(0);
			expect(result.pendingFiles).toEqual([]);
			expect(result.draftFiles).toEqual([]);
			expect(result.removals).toEqual([]);
			expect(result.diagnostics).toEqual([]);
			expect([...result.snapshot.reads.keys()]).toEqual([]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own memory workspace
			Effect.provide(memory.layer),
		);
	});

	it.effect(
		"ignores package-local pending files and external source files without starting the compiler",
		() => {
			const memory = memoryWorkspace("/workspace", {
				"packages/widgets/.deltafold/changes/timeout.ts":
					'export const timeout = ProjectChange.make("rename-timeout", { bump: "major" })`Rename.`;\n',
				"src/consumer.ts": 'import { retries } from "../.deltafold/changes/retries.ts";\n',
				"README.md": "# Workspace\n",
			});

			return Effect.gen(function* () {
				const result = yield* analyze({
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "packages/widgets/.deltafold/versions",
						},
					],
				});
				expect(memory.opened).toHaveLength(0);
				expect(memory.readPaths).toEqual([]);
				expect(result.pendingFiles).toEqual([]);
				expect(result.removals).toEqual([]);
				expect(result.packages).toHaveLength(1);
				expect(result.packages[0]?.index).toMatchObject({
					path: "packages/widgets/.deltafold/versions/index.ts",
					exists: false,
					valid: true,
				});
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own memory workspace
				Effect.provide(memory.layer),
			);
		},
	);

	it.effect(
		"reports missing configured files and workspace escapes without starting the compiler",
		() => {
			const memory = memoryWorkspace("/workspace", {});

			return Effect.gen(function* () {
				const result = yield* analyze({
					drafts: [".deltafold/drafts/missing.ts"],
					definitions: ["../outside.ts", ".deltafold/missing-defs.ts"],
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "../escaped",
						},
					],
				});
				expect(memory.opened).toHaveLength(0);
				expect(result.diagnostics.map((d) => [d.reason, d.location?.path])).toEqual([
					["OutsideWorkspace", "../escaped"],
					["OutsideWorkspace", "../outside.ts"],
					["MissingFile", ".deltafold/drafts/missing.ts"],
					["MissingFile", ".deltafold/missing-defs.ts"],
				]);
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own memory workspace
				Effect.provide(memory.layer),
			);
		},
	);

	it.effect("propagates CompilerUnavailable and opens only scoped root pending files", () => {
		const memory = memoryWorkspace("/workspace", {
			".deltafold/changes/retries.ts":
				'export const retries = Change.make("add-retries")`Add retries.`;\n',
			"packages/widgets/.deltafold/changes/ignored.ts":
				'export const ignored = Change.make("ignored")`Ignored.`;\n',
			"src/external.ts": 'import { retries } from "../.deltafold/changes/retries.ts";\n',
		});

		return Effect.gen(function* () {
			const error = yield* Effect.flip(analyze());
			expect(error).toMatchObject({
				_tag: "@deltafold/typescript/CompilerUnavailable",
				cause: "stub",
			});
			expect(memory.opened).toEqual([
				[
					{
						path: "/workspace/.deltafold/changes/retries.ts",
						text: 'export const retries = Change.make("add-retries")`Add retries.`;\n',
					},
				],
			]);
			expect(memory.readPaths).toEqual(["/workspace/.deltafold/changes/retries.ts"]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own memory workspace
			Effect.provide(memory.layer),
		);
	});

	it.effect(
		"fails with ChangedDuringAnalysis when a file changes between read and compiler open",
		() => {
			const memory = memoryWorkspace(
				"/workspace",
				{
					".deltafold/changes/retries.ts":
						'\uFEFFexport const retries = Change.make("add-retries")`Add retries.`;\n',
				},
				() =>
					Effect.succeed({
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub snapshot for unit test
						snapshot: {
							getDefaultProjectForFile: async () => ({
								program: {
									getSourceFile: async () => ({
										text: "changed on disk",
									}),
									getSyntacticDiagnostics: async () => [],
								},
							}),
						} as unknown as TypeScript.Opened["snapshot"],
						compilerPath: (path) => path,
					}),
			);

			return Effect.gen(function* () {
				const error = yield* Effect.flip(analyze());
				expect(error).toBeInstanceOf(ChangedDuringAnalysis);
				expect(error).toMatchObject({
					_tag: "@deltafold/release/ChangedDuringAnalysis",
					path: ".deltafold/changes/retries.ts",
				});
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own memory workspace
				Effect.provide(memory.layer),
			);
		},
	);

	it("orders diagnostics deterministically by path, span, severity, reason, and message", () => {
		const diagnostics: ReadonlyArray<Diagnostic> = [
			{
				severity: "warning",
				reason: "NonDraftPendingReference",
				message: "b",
				location: {
					path: "b.ts",
					span: { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } },
				},
			},
			{
				severity: "error",
				reason: "UnsupportedSyntax",
				message: "a",
				location: {
					path: "a.ts",
					span: { start: { line: 1, column: 1 }, end: { line: 1, column: 4 } },
				},
			},
			{
				severity: "error",
				reason: "MissingFile",
				message: "whole",
				location: { path: "a.ts" },
			},
		];
		const sorted = Arr.sort(diagnostics, orderDiagnostics);
		expect(sorted.map((item) => item.message)).toEqual(["whole", "a", "b"]);
	});
});
