import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { discover, entriesOf } from "../src/packages.ts";
import { manifest } from "./__fixtures__/conversion.ts";
import { memory } from "./__fixtures__/memory.ts";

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

const files: Record<string, string> = {
	"/repo/packages/b/package.json": manifest("@scope/b", ["."]),
	"/repo/packages/a/package.json": manifest("a", ["./x"]),
	"/repo/packages/cli/package.json": manifest("cli"),
	"/repo/packages/README.md": "",
};

describe("discover", () => {
	it("finds packages with public entry points, sorted by directory name", async () => {
		const packages = await Effect.runPromise(
			discover("/repo").pipe(Effect.provide(memory(files).layer)),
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
				Effect.provide(memory({ ...files, "/repo/packages/c/package.json": "{" }).layer),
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
						"/repo/tools/b/package.json": manifest("@tools/b", ["."]),
					}).layer,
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
