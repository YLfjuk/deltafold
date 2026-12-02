import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { workspaceChanges } from "@/features/playground/changes";
import { justBashRuntime, normalizeWorkspacePath } from "@/features/playground/just-bash";
import { PlaygroundRuntime } from "@/features/playground/runtime";
import type { PlaygroundError } from "@/features/playground/runtime";
import { starterFiles } from "@/features/playground/starter";

/** The message of the error an operation fails with. */
const message = (effect: Effect.Effect<void, PlaygroundError>) =>
	effect.pipe(
		Effect.flip,
		Effect.map((error) => error.message),
	);

describe("starter project", () => {
	it.effect("adds, modifies, and deletes files once the upgrade is confirmed", () =>
		Effect.gen(function* () {
			const runtime = yield* PlaygroundRuntime;
			let output = "";
			const exitCode = yield* runtime.run("sh migrate.sh", {
				write: (text) =>
					Effect.sync(() => {
						output += text;
					}),
				readLine: Effect.succeed("y"),
			});

			expect(exitCode).toBe(0);
			expect(output).toBe(
				"Upgrade @acme/widgets from 1.0.0 to 2.0.0? (y/N) Upgraded @acme/widgets to 2.0.0.\r\n",
			);
			expect(workspaceChanges(starterFiles, yield* runtime.files)).toEqual([
				{ path: "app.json", status: "modified" },
				{ path: "legacy.config.json", status: "deleted" },
				{ path: "package.json", status: "modified" },
				{ path: "widgets.config.json", status: "added" },
			]);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(justBashRuntime(starterFiles)),
		),
	);

	it.effect("creates nested files, renames files and folders, and deletes paths", () =>
		Effect.gen(function* () {
			const runtime = yield* PlaygroundRuntime;

			yield* runtime.writeFile("src/utils/math.ts", "export const one = 1;\n");
			expect((yield* runtime.files).get("src/utils/math.ts")).toBe("export const one = 1;\n");

			yield* runtime.renamePath("src/utils/math.ts", "src/utils/numbers.ts");
			expect((yield* runtime.files).has("src/utils/math.ts")).toBe(false);
			expect((yield* runtime.files).get("src/utils/numbers.ts")).toBe(
				"export const one = 1;\n",
			);

			yield* runtime.renamePath("src/utils", "src/lib");
			expect((yield* runtime.files).has("src/utils/numbers.ts")).toBe(false);
			expect((yield* runtime.files).get("src/lib/numbers.ts")).toBe(
				"export const one = 1;\n",
			);

			yield* runtime.removePath("src");
			expect((yield* runtime.files).has("src/lib/numbers.ts")).toBe(false);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(justBashRuntime(starterFiles)),
		),
	);

	it.effect("refuses renames onto existing paths and writes that replace folders", () =>
		Effect.gen(function* () {
			const runtime = yield* PlaygroundRuntime;
			yield* runtime.writeFile("src/app.ts", "app\n");

			expect(yield* message(runtime.renamePath("app.json", "package.json"))).toBe(
				"package.json already exists.",
			);
			expect(yield* message(runtime.renamePath("app.json", "src"))).toBe(
				"src already exists.",
			);
			expect(yield* message(runtime.writeFile("src", ""))).toBe("src is a folder.");
			expect(yield* message(runtime.writeFile("app.json/notes.md", ""))).toBe(
				"app.json is a file, not a folder.",
			);

			const files = yield* runtime.files;
			expect(files.get("app.json")).toBe(starterFiles.get("app.json"));
			expect(files.get("package.json")).toBe(starterFiles.get("package.json"));
			expect(files.get("src/app.ts")).toBe("app\n");
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(justBashRuntime(starterFiles)),
		),
	);

	it.effect("lists the workspace when a link points nowhere", () =>
		Effect.gen(function* () {
			const runtime = yield* PlaygroundRuntime;
			const exitCode = yield* runtime.run("ln -s missing.json dangling.json", {
				write: () => Effect.void,
				readLine: Effect.succeed(""),
			});

			expect(exitCode).toBe(0);
			expect((yield* runtime.files).has("app.json")).toBe(true);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(justBashRuntime(starterFiles)),
		),
	);
});

describe("normalizeWorkspacePath", () => {
	it("normalizes relative paths and rejects traversal or empty input", () => {
		expect(normalizeWorkspacePath(" /src/app.ts ")).toBe("src/app.ts");
		expect(normalizeWorkspacePath("src\\lib\\index.ts")).toBe("src/lib/index.ts");
		expect(normalizeWorkspacePath("")).toBeUndefined();
		expect(normalizeWorkspacePath("   ")).toBeUndefined();
		expect(normalizeWorkspacePath("../escape.ts")).toBeUndefined();
		expect(normalizeWorkspacePath("src/../escape.ts")).toBeUndefined();
		expect(normalizeWorkspacePath("./app.ts")).toBeUndefined();
	});
});
