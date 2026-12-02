import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { discover, entriesOf } from "../src/packages.ts";

const conditions = ["@deltafold/dev.src"];

describe("entriesOf", () => {
	it("reads every public subpath from the source condition", () => {
		const entries = entriesOf(
			{
				name: "deltafold",
				exports: {
					".": { "@deltafold/dev.src": "./src/index.ts", default: "./dist/index.js" },
					"./changelog": {
						default: "./dist/changelog.js",
						"@deltafold/dev.src": "./src/features/documents/index.ts",
					},
					"./package.json": "./package.json",
				},
			},
			conditions,
		);

		expect(entries).toStrictEqual([
			{ subpath: ".", specifier: "deltafold", source: "src/index.ts" },
			{
				subpath: "./changelog",
				specifier: "deltafold/changelog",
				source: "src/features/documents/index.ts",
			},
		]);
	});

	it("falls back to other TypeScript targets in declaration order", () => {
		const entries = entriesOf(
			{
				name: "@acme/widgets",
				exports: {
					"./a": { types: "./dist/a.d.ts", import: ["./dist/a.js", "./src/a.ts"] },
					"./b/c": "./src/b/c.mts",
				},
			},
			conditions,
		);

		expect(entries).toStrictEqual([
			{ subpath: "./a", specifier: "@acme/widgets/a", source: "src/a.ts" },
			{ subpath: "./b/c", specifier: "@acme/widgets/b/c", source: "src/b/c.mts" },
		]);
	});

	it("reads shorthand exports as the root entry point", () => {
		expect(entriesOf({ name: "a", exports: "./src/index.ts" }, conditions)).toStrictEqual([
			{ subpath: ".", specifier: "a", source: "src/index.ts" },
		]);
		expect(
			entriesOf(
				{ name: "a", exports: { "@deltafold/dev.src": "./src/index.ts" } },
				conditions,
			),
		).toStrictEqual([{ subpath: ".", specifier: "a", source: "src/index.ts" }]);
	});

	it("skips package.json, patterns, and targets without TypeScript source", () => {
		const entries = entriesOf(
			{
				name: "a",
				exports: {
					"./package.json": "./package.json",
					"./features/*": "./src/features/*.ts",
					"./dist": "./dist/index.js",
				},
			},
			conditions,
		);

		expect(entries).toStrictEqual([]);
		expect(entriesOf({ name: "a" }, conditions)).toStrictEqual([]);
	});
});

const manifest = (name: string, exports?: unknown) =>
	JSON.stringify(exports === undefined ? { name } : { name, exports });

const files: Record<string, string> = {
	"/repo/packages/b/package.json": manifest("@scope/b", {
		".": { "@deltafold/dev.src": "./src/index.ts" },
	}),
	"/repo/packages/a/package.json": manifest("a", {
		"./x": { "@deltafold/dev.src": "./src/x.ts" },
		"./package.json": "./package.json",
	}),
	"/repo/packages/cli/package.json": manifest("cli", { "./package.json": "./package.json" }),
	"/repo/packages/README.md": "",
};

const notFound = (method: string, path: string) =>
	PlatformError.systemError({
		_tag: "NotFound",
		module: "FileSystem",
		method,
		pathOrDescriptor: path,
	});

/** A file system over a map of files, where directories are implied by file paths. */
const memory = (tree: Readonly<Record<string, string>>) =>
	Layer.merge(
		FileSystem.layerNoop({
			exists: (path) => Effect.succeed(path in tree),
			readFileString: (path) => {
				const contents = tree[path];

				return contents === undefined
					? Effect.fail(notFound("readFileString", path))
					: Effect.succeed(contents);
			},
			readDirectory: (path) =>
				Effect.succeed([
					...new Set(
						Object.keys(tree).flatMap((file) =>
							file.startsWith(`${path}/`)
								? (file.slice(path.length + 1).split("/")[0] ?? [])
								: [],
						),
					),
				]),
		}),
		Path.layer,
	);

describe("discover", () => {
	it("finds packages with public entry points, sorted by directory name", async () => {
		const packages = await Effect.runPromise(
			discover("/repo").pipe(Effect.provide(memory(files))),
		);

		expect(
			packages.map((pkg) => [pkg.id, pkg.name, pkg.entries.map((entry) => entry.specifier)]),
		).toStrictEqual([
			["a", "a", ["a/x"]],
			["b", "@scope/b", ["@scope/b"]],
		]);
		expect(packages.map((pkg) => pkg.dir)).toStrictEqual([
			"/repo/packages/a",
			"/repo/packages/b",
		]);
	});

	it("fails on a manifest that is not valid", async () => {
		const error = await Effect.runPromise(
			Effect.flip(discover("/repo")).pipe(
				Effect.provide(memory({ ...files, "/repo/packages/c/package.json": "{" })),
			),
		);

		expect(error).toMatchObject({
			_tag: "@deltafold/api-reference/ManifestError",
			path: "/repo/packages/c/package.json",
		});
	});

	it("fails when two directories hold packages with the same id", async () => {
		const error = await Effect.runPromise(
			Effect.flip(discover("/repo", ["packages", "tools"])).pipe(
				Effect.provide(
					memory({
						...files,
						"/repo/tools/b/package.json": manifest("@tools/b", "./src/index.ts"),
					}),
				),
			),
		);

		expect(error).toMatchObject({
			_tag: "@deltafold/api-reference/DuplicatePackageId",
			id: "b",
			dirs: ["/repo/packages/b", "/repo/tools/b"],
		});
	});
});
