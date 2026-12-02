import type { Path } from "effect";
import { Array as Arr, Effect, FileSystem, Layer, Order } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { generatePackage, generateWorkspace } from "../src/generate.ts";
import type { TypeDoc } from "../src/typedoc.ts";
import { emptyTypeDoc, manifest } from "./__fixtures__/conversion.ts";
import { filesUnder, memory } from "./__fixtures__/memory.ts";

const root = "/repo";

const workspace = {
	"/repo/packages/widgets/package.json": manifest("@acme/widgets", [".", "./changelog"]),
	"/repo/packages/single/package.json": manifest("@acme/single", ["."]),
	"/repo/packages/private/package.json": manifest("@acme/private"),
};

/** Runs `effect` on an in-memory copy of the workspace plus `seed`. */
const run = async <A, E>(
	effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | TypeDoc>,
	seed: Readonly<Record<string, string>> = {},
	options: { readonly failWrite?: string } = {},
) => {
	const fs = memory({ ...workspace, ...seed }, options);
	const result = await effect.pipe(
		// Each test runs its own program.
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(Layer.merge(fs.layer, emptyTypeDoc)),
		Effect.runPromise,
	);

	return { result, files: fs.files };
};

const sorted = (paths: Iterable<string>) => Arr.sort([...paths], Order.String);

describe("generateWorkspace", () => {
	it("writes each package to a directory named by its id", async () => {
		const { result, files } = await run(generateWorkspace({ root, out: "/out" }));

		expect(result.packages.map((pkg) => pkg.id)).toStrictEqual(["single", "widgets"]);
		expect(sorted(Object.keys(filesUnder(files, "/out")))).toStrictEqual([
			"single/index.mdx",
			"single/meta.json",
			"widgets/changelog.mdx",
			"widgets/index.mdx",
			"widgets/meta.json",
		]);
		expect(sorted(result.written)).toStrictEqual(
			sorted(Object.keys(filesUnder(files, "/out"))),
		);
	});

	it("writes a meta.json that fits each package, and none at the top", async () => {
		const { files } = await run(generateWorkspace({ root, out: "/out" }));

		expect(files.has("/out/meta.json")).toBe(false);
		expect(JSON.parse(files.get("/out/single/meta.json") ?? "")).toStrictEqual({
			title: "API Reference",
		});
		expect(JSON.parse(files.get("/out/widgets/meta.json") ?? "")).toStrictEqual({
			title: "API Reference",
			defaultOpen: true,
			pages: ["index", "changelog"],
		});
	});

	it("removes everything in out that it did not generate", async () => {
		const { result, files } = await run(generateWorkspace({ root, out: "/out" }), {
			"/out/meta.json": "{}",
			"/out/old/page.mdx": "",
			"/out/widgets/stale.mdx": "",
		});

		expect(result.removed).toStrictEqual(["meta.json", "old", "widgets/stale.mdx"]);
		expect(sorted(Object.keys(filesUnder(files, "/out")))).toStrictEqual(
			sorted(result.written),
		);
	});

	it("rewrites only the files whose contents changed", async () => {
		const { result } = await run(
			Effect.gen(function* () {
				yield* generateWorkspace({ root, out: "/out" });
				const fs = yield* FileSystem.FileSystem;
				yield* fs.writeFileString("/out/widgets/index.mdx", "edited\n");

				return yield* generateWorkspace({ root, out: "/out" });
			}),
		);

		expect(result).toMatchObject({ written: ["widgets/index.mdx"], removed: [] });
	});

	it("selects packages by name or id and leaves the others alone", async () => {
		const { result, files } = await run(
			generateWorkspace({ root, out: "/out", packages: ["widgets", "@acme/widgets"] }),
			{ "/out/single/keep.mdx": "kept\n" },
		);

		expect(result.packages.map((pkg) => pkg.name)).toStrictEqual(["@acme/widgets"]);
		expect(result.removed).toStrictEqual([]);
		expect(sorted(Object.keys(filesUnder(files, "/out")))).toStrictEqual([
			"single/keep.mdx",
			"widgets/changelog.mdx",
			"widgets/index.mdx",
			"widgets/meta.json",
		]);
	});

	it("fails for a package that is not in the workspace", async () => {
		const { result } = await run(
			Effect.flip(generateWorkspace({ root, out: "/out", packages: ["@acme/missing"] })),
		);

		expect(result).toMatchObject({
			_tag: "@deltafold/api-reference/UnknownPackage",
			package: "@acme/missing",
			known: ["@acme/single", "@acme/widgets"],
		});
	});
});

describe("generatePackage", () => {
	it("writes one package flat into out, the same as in a workspace", async () => {
		const { result, files } = await run(
			Effect.gen(function* () {
				yield* generateWorkspace({ root, out: "/workspace" });

				return yield* generatePackage({ root, package: "@acme/widgets", out: "/out" });
			}),
			{ "/out/notes.txt": "", "/out/old/page.mdx": "" },
		);

		expect(result.removed).toStrictEqual(["notes.txt", "old"]);
		expect(filesUnder(files, "/out")).toStrictEqual(filesUnder(files, "/workspace/widgets"));
	});

	it("fails for a package that is not in the workspace", async () => {
		const { result } = await run(
			Effect.flip(generatePackage({ root, package: "missing", out: "/out" })),
		);

		expect(result).toMatchObject({
			_tag: "@deltafold/api-reference/UnknownPackage",
			package: "missing",
		});
	});
});

describe("output safety", () => {
	it("refuses an empty output path before touching anything", async () => {
		const seed = { "/repo/packages/widgets/notes.txt": "kept" };
		const workspaceRun = await run(Effect.flip(generateWorkspace({ root, out: " " })), seed);
		const packageRun = await run(
			Effect.flip(generatePackage({ root, package: "widgets", out: "" })),
			seed,
		);

		for (const { result, files } of [workspaceRun, packageRun]) {
			expect(result).toMatchObject({ _tag: "@deltafold/api-reference/OutputError" });
			expect(files.get("/repo/packages/widgets/notes.txt")).toBe("kept");
		}
	});

	it("replaces a stale entry that stands where a page goes", async () => {
		const { result, files } = await run(generateWorkspace({ root, out: "/out" }), {
			"/out/widgets/meta.json/child.txt": "",
			"/out/single": "a file where a directory goes",
		});

		expect(result.removed).toStrictEqual(["single", "widgets/meta.json"]);
		expect(files.has("/out/widgets/meta.json/child.txt")).toBe(false);
		expect(JSON.parse(files.get("/out/single/meta.json") ?? "")).toStrictEqual({
			title: "API Reference",
		});
	});

	it("keeps stale files when a page cannot be written", async () => {
		const { result, files } = await run(
			Effect.flip(generateWorkspace({ root, out: "/out" })),
			{ "/out/old/page.mdx": "kept" },
			{ failWrite: "/out/widgets/index.mdx" },
		);

		expect(result).toMatchObject({ _tag: "PlatformError" });
		expect(files.get("/out/old/page.mdx")).toBe("kept");
	});

	it("fails when two entry points render to the same page", async () => {
		const { result } = await run(
			Effect.flip(
				Effect.all([
					Effect.flip(generatePackage({ root, package: "index", out: "/out" })),
					generatePackage({ root, package: "cased", out: "/out" }),
				]),
			),
			{
				"/repo/packages/index/package.json": manifest("@acme/index", [".", "./index"]),
				"/repo/packages/cased/package.json": manifest("@acme/cased", [
					"./Sample",
					"./sample",
				]),
			},
		);

		expect(result).toMatchObject({
			_tag: "@deltafold/api-reference/DuplicatePage",
			package: "@acme/cased",
			paths: ["Sample.mdx", "sample.mdx"],
		});
	});

	it("fails before writing when a page stands where another needs a directory", async () => {
		const { result, files } = await run(
			Effect.flip(generatePackage({ root, package: "nested", out: "/out" })),
			{
				"/repo/packages/nested/package.json": manifest("@acme/nested", [
					"./guide",
					"./Guide.mdx/detail",
				]),
				"/out/old.mdx": "kept",
			},
		);

		expect(result).toMatchObject({
			_tag: "@deltafold/api-reference/DuplicatePage",
			paths: ["guide.mdx", "Guide.mdx/detail.mdx"],
		});
		expect(filesUnder(files, "/out")).toStrictEqual({ "old.mdx": "kept" });
	});
});
