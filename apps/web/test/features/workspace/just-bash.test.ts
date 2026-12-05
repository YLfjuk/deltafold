import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { justBashRuntime, normalizeWorkspacePath, WorkspaceRuntime } from "@/features/workspace";
import type { WorkspaceError } from "@/features/workspace";

const initialFiles = new Map([
	["app.json", '{ "name": "app" }\n'],
	["package.json", '{ "name": "app" }\n'],
]);

/** The message of the error an operation fails with. */
const message = (effect: Effect.Effect<void, WorkspaceError>) =>
	effect.pipe(
		Effect.flip,
		Effect.map((error) => error.message),
	);

describe("justBashRuntime", () => {
	it.effect("creates nested files, renames files and folders, and deletes paths", () =>
		Effect.gen(function* () {
			const runtime = yield* WorkspaceRuntime;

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
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test needs a fresh workspace
			Effect.provide(justBashRuntime(initialFiles)),
		),
	);

	it.effect("refuses renames onto existing paths and writes that replace folders", () =>
		Effect.gen(function* () {
			const runtime = yield* WorkspaceRuntime;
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
			expect(files.get("app.json")).toBe(initialFiles.get("app.json"));
			expect(files.get("package.json")).toBe(initialFiles.get("package.json"));
			expect(files.get("src/app.ts")).toBe("app\n");
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test needs a fresh workspace
			Effect.provide(justBashRuntime(initialFiles)),
		),
	);

	it.effect("lists the workspace when a link points nowhere", () =>
		Effect.gen(function* () {
			const runtime = yield* WorkspaceRuntime;
			const exitCode = yield* runtime.run("ln -s missing.json dangling.json", {
				write: () => Effect.void,
				readLine: Effect.succeed(""),
			});

			expect(exitCode).toBe(0);
			expect((yield* runtime.files).has("app.json")).toBe(true);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test needs a fresh workspace
			Effect.provide(justBashRuntime(initialFiles)),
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
