import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { beforeAll, expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import type * as Compiler from "typescript/async";
// Vitest hoists mocks only for `vi` imported from its own module.
import { vi } from "vite-plus/test";

import { TypeScriptNode } from "@deltafold/typescript/node";
import { analyze } from "../src/features/analysis/index.ts";
import { fixture, write } from "./__fixtures__/disk-workspace.ts";
import { warmUpProcess } from "./__fixtures__/memory-workspace.ts";
import { change, packages } from "./__fixtures__/release-workspace.ts";

const events = vi.hoisted((): Array<string> => []);

vi.mock(import("typescript/async"), async (importOriginal) => {
	const original = await importOriginal();
	events.push("load");

	class API extends original.API {
		constructor(...args: ConstructorParameters<typeof original.API>) {
			super(...args);
			events.push("start");
		}
	}

	return { ...original, API };
});

const pendingPath = ".deltafold/changes/a.ts";

// A module loads once per test file, so this file has only one test.
layer(NodeFileSystem.layer)("compiler lifecycle", (it) => {
	// This uses the original module, so the test still sees the workspace load its compiler.
	beforeAll(async () => {
		const { API } = await vi.importActual<typeof Compiler>("typescript/async");
		await warmUpProcess(() => new API({ cwd: process.cwd() }));
	});

	it.effect("starts one compiler for the first release file and uses it again", () =>
		Effect.gen(function* () {
			const root = yield* fixture({});
			const phases = yield* Effect.gen(function* () {
				const run = Effect.map(analyze({ packages }), ({ pending }) => ({
					pending: pending.map(({ path }) => path),
					events: [...events],
				}));
				const empty = yield* run;
				yield* write(root, {
					[pendingPath]: `import { ProjectChange } from "../change.ts";\nexport const item = ${change("a")};\n`,
				});

				return { empty, first: yield* run, second: yield* run };
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test observes this layer's lifetime
				Effect.provide(TypeScriptNode.layer({ root })),
			);

			expect(phases).toEqual({
				empty: { pending: [], events: [] },
				first: { pending: [pendingPath], events: ["load", "start"] },
				second: { pending: [pendingPath], events: ["load", "start"] },
			});
		}),
	);
});
