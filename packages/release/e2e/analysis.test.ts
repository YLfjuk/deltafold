import { fileURLToPath } from "node:url";

import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScriptNode } from "@deltafold/typescript/node";
import { analyze } from "../src/features/analysis/index.ts";

const root = fileURLToPath(new URL("__fixtures__/workspace", import.meta.url));
const widgets = "packages/widgets/.deltafold";

it.effect(
	"recognizes the real packages in the fixture workspace",
	() =>
		Effect.gen(function* () {
			const analysis = yield* analyze({
				packages: [
					{ name: "@acme/widgets", directory: "packages/widgets" },
					{ name: "@acme/widgets-adapter", directory: "packages/adapter" },
				],
			});

			expect(analysis).toMatchObject({
				// In this workspace, a source and a build can both load.
				changes: [{ id: "rename-timeout", identity: "unverified" }],
				pending: [
					{
						path: `${widgets}/changes/timeout.ts`,
						complete: true,
						importers: [],
					},
				],
				indexes: [
					{
						package: "@acme/widgets",
						path: `${widgets}/versions/index.ts`,
						generated: true,
						versions: [],
					},
				],
				issues: [],
				uncertain: [],
			});
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the only test needs one compiler
			Effect.provide(TypeScriptNode.layer({ root })),
		),
	15_000,
);
