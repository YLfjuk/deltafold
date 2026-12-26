import { describe, expect, it } from "@effect/vitest";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Result } from "effect";
import * as fc from "fast-check";

import { ReleaseDraft, ReleaseGroup, ReleasePlan, SemVerStrategy } from "@deltafold/release";
import { headers, packageWith, ProjectChange, timeout } from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const strategy = SemVerStrategy.make<ProjectMetadata>({ bump: (change) => change.metadata.bump });
const plan = (
	start: string,
	other: string,
	drift: SemVerStrategy.Drift,
	options: {
		readonly baseline?: ReleaseGroup.Baseline<SemVerStrategy.Drift>;
		readonly input?: SemVerStrategy.Input;
		readonly change?: typeof headers;
		readonly version?: string;
	} = {},
) => {
	const a = packageWith("a", [start]);
	const b = packageWith("b", [other]);
	const result = ReleasePlan.calculate(
		ReleaseDraft.make(
			ReleaseGroup.make("pair", {
				packages: [a, b],
				definitions: { change: ProjectChange },
				versioning: { strategy, drift, baseline: options.baseline },
			}),
			{
				version: options.version,
				input: options.input,
				packages: [{ package: a, changes: [options.change ?? headers] }],
			},
		),
	);
	return Result.isFailure(result)
		? result.failure.reason
		: result.success.versions.map((entry) => entry.version.id);
};

const pre = (tag: string) => ({ input: { pre: { tag, continue: true } } });

describe("shared versions", () => {
	it("selects one whole predecessor and bounds starting versions separately from lag", () => {
		const baseline = { select: "highest", maxDrift: "minor" } as const;
		expect(plan("1.9.9", "1.10.2", "patch", { baseline })).toEqual(["1.10.3"]);
		expect(plan("1.10.2", "1.9.9", "patch", { baseline })).toEqual(["1.10.3", "1.10.3"]);
		expect(plan("1.10.2", "1.9.9", "any", { baseline: { maxDrift: "patch" } })).toBe(
			"BaselineMismatch",
		);
		expect(plan("1.9.9", "2.0.0", "any", { baseline })).toBe("BaselineMismatch");
		expect(plan("1.9.9", "2.0.0", "minor")).toEqual(["2.0.1"]);
		expect(plan("2.0.0", "1.4.0", "minor", { change: timeout })).toEqual(["3.0.0", "3.0.0"]);

		for (const drift of ["any", "major"] as const)
			expect(
				plan("2.0.0", "1.4.0", drift, { change: timeout, baseline: { maxDrift: drift } }),
			).toEqual(["3.0.0"]);
	});

	it("checks every established predecessor and excludes first targets", () => {
		const a = packageWith("a", ["1.2.0-beta.1"]);
		const b = packageWith("b", ["1.2.0-beta.4"]);
		const fresh = { package: packageWith("new", []), initial: "0.1.0" };
		const check = (third: string, maxDrift: SemVerStrategy.Drift) => {
			const result = ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("beta", {
						definitions: { change: ProjectChange },
						packages: [a, b, packageWith("c", [third]), fresh],
						versioning: { strategy, baseline: { maxDrift }, drift: "any" },
					}),
					{ packages: [{ package: a, changes: [headers] }] },
				),
			);
			return Result.isFailure(result)
				? result.failure.reason
				: result.success.versions[0]?.version.id;
		};
		expect(check("1.2.0-beta.2", "counter")).toBe("1.2.0");
		expect(check("1.2.0-beta.2", "none")).toBe("BaselineMismatch");
		expect(check("1.2.0-alpha.1", "counter")).toBe("BaselineMismatch");
		expect(check("1.2.0", "counter")).toBe("BaselineMismatch");
		expect(check("1.2.0", "prerelease")).toBe("1.2.1");
		expect(check("1.2.1", "prerelease")).toBe("BaselineMismatch");
		expect(check("1.2.0-alpha.1", "prerelease")).toBe("PrereleaseContext");
		expect(check("1.1.0-beta.1", "any")).toBe("PrereleaseContext");
	});

	it("realigns an omitted member when a counter, tag or stage crosses its limit", () => {
		const start = "2.0.0-beta.4";
		const other = "2.0.0-beta.1";
		expect(plan(start, other, "counter", pre("beta"))).toEqual(["2.0.0-beta.5"]);
		expect(plan(start, other, "counter", pre("rc"))).toEqual(["2.0.0-rc.0", "2.0.0-rc.0"]);
		expect(plan(start, other, "prerelease", pre("rc"))).toEqual(["2.0.0-rc.0"]);
		expect(plan(start, other, "counter")).toEqual(["2.0.0", "2.0.0"]);
		expect(plan(start, other, "prerelease")).toEqual(["2.0.0"]);
		expect(plan(start, "1.9.0", "prerelease", pre("beta"))).toEqual([
			"2.0.0-beta.5",
			"2.0.0-beta.5",
		]);
	});

	it("keeps exact targets and downgrade checks even with unrestricted drift", () => {
		expect(plan("1.5.2", "1.4.0", "any", { version: "3.0.0" })).toEqual(["3.0.0", "3.0.0"]);
		expect(plan("1.4.0", "1.5.2", "any", { version: "1.4.1" })).toBe("Downgrade");
		expect(plan("1.4.0", "1.5.2", "any", { baseline: { version: "1.4.1" } })).toBe("Downgrade");
	});
});

oracleProperty({
	id: "patch-drift",
	law: {
		statement:
			"A patch advances the highest version. An unchanged member follows only when its minor differs.",
		authority: "notes/release-design.md#version-strategies-and-baselines",
		limits: "Two stable versions with the same major and patch drift.",
	},
	histories: {
		arbitrary: fc.record({
			minor: fc.nat(20),
			patch: fc.nat(20),
			other: fc.nat(20),
			offset: fc.integer({ min: -1, max: 1 }),
		}),
		runs: 40,
		fixedSeeds: [42],
		fixed: [
			{ name: "align", history: { minor: 4, patch: 8, other: 9, offset: -1 } },
			{ name: "stay", history: { minor: 4, patch: 0, other: 7, offset: 0 } },
		],
	},
	resolve: (history) => ({ ...history, minor: history.minor + 1 }),
	model: ({ minor, patch, other, offset }) => {
		if (offset > 0) return [`1.${minor + 1}.${other + 1}`];

		if (offset === 0) return [`1.${minor}.${Math.max(patch, other) + 1}`];

		const target = `1.${minor}.${patch + 1}`;
		return [target, target];
	},
	driver: ({ minor, patch, other, offset }, observe) => {
		observe("versions", plan(`1.${minor}.${patch}`, `1.${minor + offset}.${other}`, "patch"));
	},
	check: (_, trace, expected) =>
		differs("versions", "alignment", trace[0]?.value, expected) ?? pass,
	calibrations: [
		{
			name: "leave a member one minor behind",
			law: "alignment",
			history: { fixed: "align" },
			corrupt: () => [{ checkpoint: "versions", value: ["1.5.9"] }],
		},
	],
});
