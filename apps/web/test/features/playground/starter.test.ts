import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { workspaceChanges } from "@/features/playground/changes";
import { justBashRuntime } from "@/features/playground/just-bash";
import { PlaygroundRuntime } from "@/features/playground/runtime";
import { starterFiles } from "@/features/playground/starter";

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
});
