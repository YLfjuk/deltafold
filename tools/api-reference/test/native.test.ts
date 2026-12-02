import { symlinkSync } from "node:fs";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type { Path, Scope } from "effect";
import { Array as Arr, Effect, FileSystem, Layer, Order } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { generateWorkspace } from "../src/generate.ts";
import type { TypeDoc } from "../src/typedoc.ts";
import { emptyTypeDoc, manifest } from "./__fixtures__/conversion.ts";

/** Runs `test` on a temporary workspace on the real file system, removed afterwards. */
const inWorkspace = <A, E>(
	test: (
		root: string,
	) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | TypeDoc | Scope.Scope>,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* fs.makeTempDirectoryScoped();
		const packages = {
			widgets: manifest("@acme/widgets", [".", "./changelog"]),
			single: manifest("@acme/single", ["."]),
		};
		for (const [id, contents] of Object.entries(packages)) {
			yield* fs.makeDirectory(`${root}/packages/${id}`, { recursive: true });
			yield* fs.writeFileString(`${root}/packages/${id}/package.json`, contents);
		}

		return yield* test(root);
	}).pipe(
		Effect.scoped,
		// Each test runs its own program.
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, emptyTypeDoc)),
		Effect.runPromise,
	);

describe("generateWorkspace on a native file system", () => {
	it("removes nested stale output, leaves unchanged files, and keeps unselected packages", async () => {
		const result = await inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const out = `${root}/out`;
				yield* fs.makeDirectory(`${out}/old/deep`, { recursive: true });
				yield* fs.writeFileString(`${out}/old/deep/page.mdx`, "");
				const first = yield* generateWorkspace({ root, out });
				const before = (yield* fs.stat(`${out}/widgets/index.mdx`)).mtime;
				const second = yield* generateWorkspace({ root, out });
				const after = (yield* fs.stat(`${out}/widgets/index.mdx`)).mtime;
				yield* fs.writeFileString(`${out}/single/index.mdx`, "edited");
				const filtered = yield* generateWorkspace({ root, out, packages: ["widgets"] });

				return {
					first,
					second,
					filtered,
					before,
					after,
					old: yield* fs.exists(`${out}/old`),
					single: yield* fs.readFileString(`${out}/single/index.mdx`),
				};
			}),
		);

		expect(result.first.removed).toStrictEqual(["old"]);
		expect(result.old).toBe(false);
		expect(result.second).toMatchObject({ written: [], removed: [] });
		expect(result.after).toStrictEqual(result.before);
		expect(result.filtered).toMatchObject({ written: [], removed: [] });
		expect(result.single).toBe("edited");
	});

	it("refuses to follow a link out of the output directory", async () => {
		const result = await inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const out = `${root}/out`;
				const outside = `${root}/outside`;
				yield* fs.makeDirectory(out);
				yield* fs.makeDirectory(outside);
				yield* fs.writeFileString(`${outside}/sentinel.txt`, "kept");
				// Windows creates a junction without extra privileges; elsewhere this is a symlink.
				symlinkSync(outside, `${out}/widgets`, "junction");

				return {
					filtered: yield* Effect.flip(
						generateWorkspace({ root, out, packages: ["widgets"] }),
					),
					unfiltered: yield* Effect.flip(generateWorkspace({ root, out })),
					outside: yield* fs.readDirectory(outside),
				};
			}),
		);

		expect(result.filtered).toMatchObject({ _tag: "@deltafold/api-reference/OutputError" });
		expect(result.unfiltered).toMatchObject({ _tag: "@deltafold/api-reference/OutputError" });
		expect(result.outside).toStrictEqual(["sentinel.txt"]);
	});

	it("refuses a link spelled in another case where the file system ignores case", async () => {
		const result = await inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const out = `${root}/out`;
				const outside = `${root}/outside`;
				yield* fs.makeDirectory(out);
				yield* fs.makeDirectory(outside);
				yield* fs.writeFileString(`${outside}/sentinel.txt`, "kept");
				symlinkSync(outside, `${out}/WIDGETS`, "junction");

				return {
					ignoresCase: yield* fs.exists(`${out}/widgets`),
					filtered: yield* generateWorkspace({ root, out, packages: ["widgets"] }).pipe(
						Effect.flip,
						Effect.map((error) => error._tag),
						Effect.orElseSucceed(() => "generated"),
					),
					outside: yield* fs.readDirectory(outside),
				};
			}),
		);

		expect(result.filtered).toBe(
			result.ignoresCase ? "@deltafold/api-reference/OutputError" : "generated",
		);
		expect(result.outside).toStrictEqual(["sentinel.txt"]);
	});

	it("leaves a broken link under an unselected package alone", async () => {
		const result = await inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const out = `${root}/out`;
				const gone = `${root}/gone`;
				yield* fs.makeDirectory(`${out}/single`, { recursive: true });
				yield* fs.makeDirectory(gone);
				symlinkSync(gone, `${out}/single/broken`, "junction");
				yield* fs.remove(gone, { recursive: true });

				return {
					filtered: yield* generateWorkspace({ root, out, packages: ["widgets"] }),
					kept: yield* fs.readDirectory(`${out}/single`),
					unfiltered: yield* Effect.flip(generateWorkspace({ root, out })),
				};
			}),
		);

		expect(result.filtered.written).toContain("widgets/index.mdx");
		expect(result.kept).toStrictEqual(["broken"]);
		expect(result.unfiltered).toMatchObject({
			_tag: "@deltafold/api-reference/OutputError",
			reason: "cannot be resolved, so it may be a broken link",
		});
	});

	it("renames a package directory spelled in another case", async () => {
		const result = await inWorkspace((root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const out = `${root}/out`;
				yield* fs.makeDirectory(`${out}/Widgets`, { recursive: true });
				yield* fs.writeFileString(`${out}/Widgets/index.mdx`, "old");
				yield* generateWorkspace({ root, out });

				return {
					entries: yield* fs.readDirectory(out),
					index: yield* fs.readFileString(`${out}/widgets/index.mdx`),
				};
			}),
		);

		expect(Arr.sort(result.entries, Order.String)).toStrictEqual(["single", "widgets"]);
		expect(result.index).not.toBe("old");
	});
});
