import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { compile } from "@mdx-js/mdx";
import type { Path } from "effect";
import { Array as Arr, Effect, Exit, FileSystem, Layer, Order, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { discover, generate } from "../src/index.ts";
import * as TypeDoc from "../src/typedoc.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const services = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, TypeDoc.layer);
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

const generateFiles = (options: { readonly packages?: ReadonlyArray<string> }) =>
	run(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const out = yield* fs.makeTempDirectoryScoped();
			yield* generate({ root, out, ...options });
			const files = new Map<string, string>();
			for (const file of yield* fs.readDirectory(out, { recursive: true })) {
				const absolute = `${out}/${file}`;
				if ((yield* fs.stat(absolute)).type !== "File") continue;
				files.set(file.replaceAll("\\", "/"), yield* fs.readFileString(absolute));
			}

			return files;
		}),
	);

let files: ReadonlyMap<string, string> = new Map();

beforeAll(async () => {
	files = await generateFiles({});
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

describe("generate", () => {
	it("lists every package in the top-level meta.json", () => {
		expect(json("meta.json")).toStrictEqual({
			title: "API Reference",
			pages: ["deltafold", "deltafold-release", "deltafold-typescript"],
		});
	});

	it("writes one page per public entry point, ordered by meta.json", () => {
		expect(json("deltafold/meta.json")).toStrictEqual({
			title: "deltafold",
			pages: ["index", "changelog", "html", "markdown"],
		});
		expect(json("deltafold-release/meta.json")).toStrictEqual({
			title: "@deltafold/release",
			pages: ["index", "changelog"],
		});
		expect(json("deltafold-typescript/meta.json")).toStrictEqual({
			title: "@deltafold/typescript",
			pages: ["index", "node"],
		});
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
			"deltafold-release/index.mdx": "@deltafold/release",
			"deltafold-release/changelog.mdx": "@deltafold/release/changelog",
			"deltafold-typescript/index.mdx": "@deltafold/typescript",
			"deltafold-typescript/node.mdx": "@deltafold/typescript/node",
		});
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
		expect(page("deltafold-release/index.mdx")).toMatch(/^## PlanError$/m);
		expect(page("deltafold-typescript/index.mdx")).toMatch(/^#### TypeScript\.File\.Context$/m);
	});

	it("shows the declaration that consumers see", () => {
		expect(page("deltafold/index.mdx")).toContain(
			"const make: <C extends Change.Any = never>(id: string, options: Options<C>) => Version<C>;",
		);
		expect(page("deltafold-release/index.mdx")).toContain(
			'readonly _tag: "@deltafold/release/PlanError";',
		);
	});

	it("keeps @since versions, including @next", () => {
		const index = page("deltafold/index.mdx");

		expect(index).toMatch(/^## Interaction\n\n\*\*Since\*\* `0\.2\.0`$/m);
		expect(index).toMatch(/^## Observer\n\n\*\*Since\*\* `0\.2\.1`$/m);
		expect(page("deltafold-release/index.mdx")).toContain("**Since** `0.0.1`");
		expect(page("deltafold-typescript/node.mdx")).toMatch(
			/^## TypeScriptNode\n\n\*\*Since\*\* `@next`$/m,
		);
		expect(
			mdxPages().flatMap(([path, contents]) =>
				/\*\*Next\*\*|\*\*Since\*\* ``/.test(contents) ? path : [],
			),
		).toStrictEqual([]);
	});

	it("renders @example blocks as code without checking them", () => {
		expect(page("deltafold-typescript/node.mdx")).toContain(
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

	it("generates the same pages for one package, without the top-level meta.json", async () => {
		const single = await generateFiles({ packages: ["@deltafold/typescript"] });

		expect(Arr.sort([...single.keys()], Order.String)).toStrictEqual([
			"deltafold-typescript/index.mdx",
			"deltafold-typescript/meta.json",
			"deltafold-typescript/node.mdx",
		]);
		expect(Object.fromEntries(single)).toStrictEqual(
			Object.fromEntries([...files].filter(([path]) => single.has(path))),
		);
	});

	it("fails for a package that is not in the workspace", async () => {
		const error = await run(
			Effect.flip(
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;

					return yield* generate({
						root,
						out: yield* fs.makeTempDirectoryScoped(),
						packages: ["@acme/missing"],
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
