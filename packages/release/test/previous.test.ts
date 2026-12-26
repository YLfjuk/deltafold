import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Result } from "effect";
import * as fc from "fast-check";

import { ReleaseDraft, ReleaseGroup, ReleasePlan, SemVerStrategy } from "@deltafold/release";
import { History, Package, Version } from "deltafold";
import { ProjectChange } from "./__fixtures__/packages.ts";

const id = (index: number) => `1.0.${index}`;

oracleProperty({
	id: "previous-selection",
	law: {
		statement: "An explicit previous must exist. Without one, only a chain has a unique head.",
		authority: "notes/release-design.md#previous-versions",
		limits: "One nonempty rooted history with no changes or overrides.",
	},
	histories: {
		arbitrary: fc.record({
			parents: fc.array(fc.nat(), { maxLength: 8 }),
			previous: fc.option(fc.integer({ min: 0, max: 9 })),
		}),
		runs: 40,
		fixedSeeds: [42],
		fixed: [
			{ name: "fork", history: { parents: [0, 0], previous: null } },
			{ name: "ancestor", history: { parents: [0, 1], previous: 0 } },
			{ name: "chain", history: { parents: [0, 1], previous: null } },
			{ name: "missing", history: { parents: [], previous: 1 } },
		],
	},
	resolve: ({ parents, previous }) => ({
		parents: parents.map((value, index) => value % (index + 1)),
		previous,
	}),
	model: ({ parents, previous }) => {
		if (previous !== null)
			return previous > parents.length ? "UnknownPrevious" : [id(previous), "stated"];

		// Each new node must extend the last one for the tree to remain a chain.
		return parents.every((parent, index) => parent === index)
			? [id(parents.length), "history-head"]
			: "PreviousRequired";
	},
	driver: ({ parents, previous }, observe) => {
		const versions = [Version.make(id(0), { changes: [] })];

		for (const parent of parents) {
			versions.push(
				Version.make(id(versions.length), { previous: versions[parent], changes: [] }),
			);
		}

		// Put the root last so declaration order cannot stand in for ancestry.
		const pkg = Package.make("widgets", {
			history: History.make({
				versions: [...versions.slice(1), ...versions.slice(0, 1)],
				migrations: [],
			}),
		});
		const group = ReleaseGroup.make("widgets", {
			packages: [pkg],
			definitions: { change: ProjectChange },
			versioning: {
				strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
			},
		});
		const result =
			previous === null
				? ReleasePlan.calculate(ReleaseDraft.make(group, { packages: [] }))
				: ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: pkg, previous: id(previous) }],
						}),
					);

		if (Result.isFailure(result)) observe("previous", result.failure.reason);
		else {
			const [member] = result.success.unchanged;
			observe("previous", [member?.version, member?.previousFrom]);
		}
	},
	check: (_, trace, expected) =>
		differs("previous", "selection", trace[0]?.value, expected) ?? pass,
	calibrations: [
		{
			name: "silently choose the last branch",
			law: "selection",
			history: { fixed: "fork" },
			corrupt: () => [{ checkpoint: "previous", value: ["1.0.2", "history-head"] }],
		},
		{
			name: "ignore an explicit ancestor",
			law: "selection",
			history: { fixed: "ancestor" },
			corrupt: () => [{ checkpoint: "previous", value: ["1.0.2", "stated"] }],
		},
	],
});
