import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { compile } from "@mdx-js/mdx";
import type { Path } from "effect";
import { Array as Arr, Effect, Exit, FileSystem, Layer, Order, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { Generated, Package } from "../src/index.ts";
import { discover, generatePackage, generateWorkspace } from "../src/index.ts";
import * as TypeDoc from "../src/typedoc.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

// A conversion depends only on the package's sources, so the tests convert each package once.
const conversions = new Map<string, TypeDoc.Conversion>();
const cachedTypeDoc = Layer.effect(
	TypeDoc.TypeDoc,
	Effect.gen(function* () {
		const typedoc = yield* TypeDoc.TypeDoc;

		return {
			convert: (pkg: Package) => {
				const cached = conversions.get(pkg.dir);

				return cached === undefined
					? typedoc
							.convert(pkg)
							.pipe(
								Effect.tap((conversion) =>
									Effect.sync(() => conversions.set(pkg.dir, conversion)),
								),
							)
					: Effect.succeed(cached);
			},
		};
	}),
).pipe(Layer.provide(TypeDoc.layer));

const services = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, cachedTypeDoc);
// Temporary output directories live until the suite ends.
const scope = Scope.makeUnsafe();

const run = <A, E>(
	effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | TypeDoc.TypeDoc | Scope.Scope>,
) =>
	effect.pipe(
		// Each test runs its own program.
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(services),
		Scope.provide(scope),
		Effect.runPromise,
	);

const readTree = (dir: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const files = new Map<string, string>();
		for (const file of yield* fs.readDirectory(dir, { recursive: true })) {
			const absolute = `${dir}/${file}`;
			if ((yield* fs.stat(absolute)).type !== "File") continue;
			files.set(file.replaceAll("\\", "/"), yield* fs.readFileString(absolute));
		}

		return files;
	});

/** Runs `generate` in a temporary directory that already holds `seed`. */
const inTemp = <A, E>(
	seed: Readonly<Record<string, string>>,
	generate: (
		out: string,
	) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | TypeDoc.TypeDoc>,
) =>
	run(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const out = yield* fs.makeTempDirectoryScoped();
			for (const [file, contents] of Object.entries(seed)) {
				yield* fs.makeDirectory(`${out}/${file.split("/").slice(0, -1).join("/")}`, {
					recursive: true,
				});
				yield* fs.writeFileString(`${out}/${file}`, contents);
			}
			const result = yield* generate(out);

			return { out, result, files: yield* readTree(out) };
		}),
	);

let workspace: Generated = { packages: [], written: [], removed: [] };
let files: ReadonlyMap<string, string> = new Map();

beforeAll(async () => {
	const generated = await inTemp(
		{
			"meta.json": "{}",
			"deltafold-release/index.mdx": "",
			"release/stale.mdx": "",
		},
		(out) => generateWorkspace({ root, out }),
	);
	workspace = generated.result;
	files = generated.files;
});

afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));

const page = (path: string) => {
	const contents = files.get(path);
	if (contents === undefined) throw new Error(`No page at ${path}`);

	return contents;
};

const json = (path: string): unknown => JSON.parse(page(path));

const frontmatterOf = (contents: string) => {
	const match = /^---\n((?:.*\n)*?)---\n/.exec(contents);
	if (match === null) throw new Error("No frontmatter");
	const fields = Object.fromEntries(
		(match[1] ?? "")
			.trimEnd()
			.split("\n")
			.map((line) => {
				const field = /^(\w+): (".*")$/.exec(line);
				if (field === null) throw new Error(`Unexpected frontmatter line: ${line}`);

				return [field[1], JSON.parse(field[2] ?? "")];
			}),
	);

	return { fields, body: contents.slice(match[0].length) };
};

const mdxPages = () => [...files].filter(([path]) => path.endsWith(".mdx"));

describe("generateWorkspace", () => {
	it("writes each package to a directory named by its id", () => {
		expect(workspace.packages.map((pkg) => [pkg.id, pkg.name])).toStrictEqual([
			["deltafold", "deltafold"],
			["release", "@deltafold/release"],
			["typescript", "@deltafold/typescript"],
		]);
		expect(
			Object.fromEntries(
				mdxPages().map(([path, contents]) => [
					path,
					frontmatterOf(contents).fields["title"],
				]),
			),
		).toStrictEqual({
			"deltafold/index.mdx": "deltafold",
			"deltafold/changelog.mdx": "deltafold/changelog",
			"deltafold/html.mdx": "deltafold/html",
			"deltafold/markdown.mdx": "deltafold/markdown",
			"release/index.mdx": "@deltafold/release",
			"release/changelog.mdx": "@deltafold/release/changelog",
			"typescript/index.mdx": "@deltafold/typescript",
			"typescript/node.mdx": "@deltafold/typescript/node",
		});
	});

	it("orders each package's pages in its meta.json, with no top-level meta.json", () => {
		expect(files.has("meta.json")).toBe(false);
		expect(json("deltafold/meta.json")).toStrictEqual({
			title: "API Reference",
			defaultOpen: true,
			pages: ["index", "changelog", "html", "markdown"],
		});
		expect(json("release/meta.json")).toStrictEqual({
			title: "API Reference",
			defaultOpen: true,
			pages: ["index", "changelog"],
		});
		expect(json("typescript/meta.json")).toStrictEqual({
			title: "API Reference",
			defaultOpen: true,
			pages: ["index", "node"],
		});
	});

	it("removes everything in out that it did not generate", () => {
		expect(workspace.removed).toStrictEqual([
			"deltafold-release",
			"meta.json",
			"release/stale.mdx",
		]);
		expect(Arr.sort(workspace.written, Order.String)).toStrictEqual(
			Arr.sort([...files.keys()], Order.String),
		);
	});

	it("covers every exports subpath of every workspace package", async () => {
		const packages = await run(discover(root));
		const titles = new Set(
			mdxPages().map(([, contents]) => frontmatterOf(contents).fields["title"]),
		);

		expect(packages.map((pkg) => pkg.name)).toStrictEqual([
			"deltafold",
			"@deltafold/release",
			"@deltafold/typescript",
		]);
		for (const pkg of packages) {
			for (const entry of pkg.entries) expect(titles).toContain(entry.specifier);
		}
	});

	it("names exports by public namespace, not by source path", () => {
		const headings = mdxPages().flatMap(([, contents]) => contents.match(/^#+ .*$/gm) ?? []);

		expect(
			[...files.keys()].filter((path) => /src|features|foundation/.test(path)),
		).toStrictEqual([]);
		expect(
			headings.filter((heading) => !/^#{2,6} [\w$]+(\.[\w$]+)*$/.test(heading)),
		).toStrictEqual([]);
		expect(page("deltafold/changelog.mdx")).toContain(
			'import { Changelog, Document } from "deltafold/changelog";',
		);
		expect(page("deltafold/index.mdx")).toMatch(/^### Version\.make$/m);
		expect(page("deltafold/html.mdx")).toMatch(/^## render$/m);
		expect(page("release/index.mdx")).toMatch(/^## PlanError$/m);
		expect(page("typescript/index.mdx")).toMatch(/^#### TypeScript\.File\.Context$/m);
	});

	it("shows the declaration that consumers see", () => {
		expect(page("deltafold/index.mdx")).toContain(
			"const make: <C extends Change.Any = never>(id: string, options: Options<C>) => Version<C>;",
		);
		expect(page("release/index.mdx")).toContain(
			'readonly _tag: "@deltafold/release/PlanError";',
		);
	});

	it("keeps @since versions, including @next", () => {
		const index = page("deltafold/index.mdx");

		expect(index).toMatch(/^## Interaction\n\n\*\*Since\*\* `0\.2\.0`$/m);
		expect(index).toMatch(/^## Observer\n\n\*\*Since\*\* `0\.2\.1`$/m);
		expect(page("release/index.mdx")).toContain("**Since** `0.0.1`");
		expect(page("typescript/node.mdx")).toMatch(
			/^## TypeScriptNode\n\n\*\*Since\*\* `@next`$/m,
		);
		expect(
			mdxPages().flatMap(([path, contents]) =>
				/\*\*Next\*\*|\*\*Since\*\* ``/.test(contents) ? path : [],
			),
		).toStrictEqual([]);
	});

	it("renders @example blocks as code without checking them", () => {
		expect(page("typescript/node.mdx")).toContain(
			"**Example**\n\n```ts\nawait Executor.runPromise(plan, {",
		);
	});

	it("writes MDX that compiles, with quoted frontmatter", async () => {
		const failures: Array<string> = [];
		for (const [path, contents] of mdxPages()) {
			const { fields, body } = frontmatterOf(contents);
			if (
				Object.keys(fields).join() !== "title,description" ||
				fields["description"] === ""
			) {
				failures.push(`${path}: frontmatter`);
			}
			await compile(body).catch((error: unknown) =>
				failures.push(`${path}: ${String(error)}`),
			);
		}

		expect(failures).toStrictEqual([]);
	});

	it("writes LF line endings and no machine-local paths", () => {
		const local = [root, root.replaceAll("\\", "/")].map((path) =>
			path.replace(/[\\/]$/, "").toLowerCase(),
		);
		const absolute = /\b[A-Za-z]:[\\/]|file:\/\/|\/(?:Users|home)\/|node_modules/;
		const failures = [...files].flatMap(([path, contents]) =>
			[
				contents.includes("\r") ? "CR" : [],
				contents.endsWith("\n") ? [] : "no final LF",
				absolute.test(contents) ? "absolute path" : [],
				local.some((prefix) => contents.toLowerCase().includes(prefix))
					? "workspace path"
					: [],
			]
				.flat()
				.map((problem) => `${path}: ${problem}`),
		);

		expect(failures).toStrictEqual([]);
	});
});

describe("generatePackage", () => {
	it("writes one package flat into out, the same as in a workspace", async () => {
		const generated = await inTemp({ "old/page.mdx": "", "notes.txt": "" }, (out) =>
			generatePackage({ root, package: "@deltafold/typescript", out }),
		);

		expect(generated.result.removed).toStrictEqual(["notes.txt", "old"]);
		expect(Object.fromEntries(generated.files)).toStrictEqual(
			Object.fromEntries(
				[...files].flatMap(([path, contents]) =>
					path.startsWith("typescript/")
						? [[path.slice("typescript/".length), contents]]
						: [],
				),
			),
		);
	});

	it("leaves files with unchanged contents alone", async () => {
		const generated = await inTemp({}, (out) =>
			Effect.gen(function* () {
				yield* generatePackage({ root, package: "typescript", out });
				const fs = yield* FileSystem.FileSystem;
				yield* fs.writeFileString(`${out}/node.mdx`, "edited");

				return yield* generatePackage({ root, package: "typescript", out });
			}),
		);

		expect(generated.result).toMatchObject({ written: ["node.mdx"], removed: [] });
	});

	it("fails for a package that is not in the workspace", async () => {
		const error = await run(
			Effect.flip(
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;

					return yield* generatePackage({
						root,
						package: "@acme/missing",
						out: yield* fs.makeTempDirectoryScoped(),
					});
				}),
			),
		);

		expect(error).toMatchObject({
			_tag: "@deltafold/api-reference/UnknownPackage",
			package: "@acme/missing",
		});
	});
});

describe("generateWorkspace with packages", () => {
	it("selects packages by name or id and leaves the others alone", async () => {
		const generated = await inTemp({ "deltafold/keep.mdx": "kept" }, (out) =>
			generateWorkspace({ root, out, packages: ["typescript", "@deltafold/typescript"] }),
		);

		expect(generated.result.packages.map((pkg) => pkg.name)).toStrictEqual([
			"@deltafold/typescript",
		]);
		expect(generated.result.removed).toStrictEqual([]);
		expect(Arr.sort([...generated.files.keys()], Order.String)).toStrictEqual([
			"deltafold/keep.mdx",
			"typescript/index.mdx",
			"typescript/meta.json",
			"typescript/node.mdx",
		]);
	});
});
