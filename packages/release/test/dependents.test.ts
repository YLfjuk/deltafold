import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Array as Arr, Effect, Order, Result, Schema, SemVer } from "effect";
import * as fc from "fast-check";

import {
	DependentsPolicy,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
	VersionScheme,
	VersionStrategy,
} from "@deltafold/release";
import type { DependencyMetadata, DependencyRecord, PlanError } from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Npm } from "@deltafold/release/npm";
import { History, Package, Release, Version } from "deltafold";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";
import { memoryFs } from "./__fixtures__/memory-fs.ts";
import { headers, packageWith, ProjectChange, retries, timeout } from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const semver = SemVerStrategy.make<ProjectMetadata>({ bump: (change) => change.metadata.bump });

const success = <A>(result: Result.Result<A, PlanError>): A => {
	if (Result.isFailure(result))
		throw new Error(`${result.failure.reason}: ${result.failure.message}`);

	return result.success;
};

const failure = <A>(result: Result.Result<A, PlanError>): PlanError => {
	if (Result.isSuccess(result)) throw new Error("expected a planning failure");

	return result.failure;
};

const versionsSummary = (plan: ReleasePlan.ReleasePlan) =>
	plan.versions.map((entry) => `${entry.package}@${entry.version.id}:${entry.reason}`);

const rangedReq = (range: string): DependentsPolicy.RangedRequirement => ({
	dependent: "@acme/ui",
	dependency: "@acme/core",
	kind: "prod",
	range,
	private: false,
});

describe("dependency edges: manual, resolved, dedup, and conflicts", () => {
	const core = packageWith("@acme/core", ["1.0.0"]);
	const ui = packageWith("@acme/ui", ["1.0.0"]);
	const app = packageWith("@acme/app", ["1.0.0"]);

	it("merges package refs and string ids, fills unspecified facts, and normalizes private after merge", () => {
		const group = ReleaseGroup.make("suite", {
			packages: [core, ui, app],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" },
			dependents: DependentsPolicy.auto(),
			requirements: [
				// Manual edge omits private, range, and manifest; uses Package references.
				{ dependent: ui, dependency: core },
				// Manual edge for app omits private; resolved/plan edge supplies private: true.
				{ dependent: app, dependency: core, kind: "prod" },
			],
		});

		const forward = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [{ package: core, changes: [timeout] }],
					requirements: [
						{
							dependent: "@acme/ui",
							dependency: "@acme/core",
							kind: "prod",
							range: "^1.0.0",
							manifest: "packages/ui/package.json",
							private: false,
						},
						{
							dependent: "@acme/app",
							dependency: "@acme/core",
							kind: "prod",
							range: "^1.0.0",
							manifest: "packages/app/package.json",
							private: true,
						},
					],
				}),
			),
		);

		// Reversed order must produce identical plan and never prematurely default private to false.
		const reversed = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("suite", {
						packages: [core, ui, app],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
						requirements: [
							{
								dependent: "@acme/app",
								dependency: "@acme/core",
								kind: "prod",
								range: "^1.0.0",
								manifest: "packages/app/package.json",
								private: true,
							},
							{
								dependent: "@acme/ui",
								dependency: "@acme/core",
								kind: "prod",
								range: "^1.0.0",
								manifest: "packages/ui/package.json",
								private: false,
							},
						],
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [
							{ dependent: app, dependency: core, kind: "prod" },
							{ dependent: ui, dependency: core },
						],
					},
				),
			),
		);

		expect(versionsSummary(forward)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/ui@1.0.1:dependencies",
		]);
		expect(forward.dependents).toEqual([
			{
				dependent: "@acme/app",
				dependency: "@acme/core",
				kind: "prod",
				range: "^1.0.0",
				manifest: "packages/app/package.json",
				private: true,
				external: false,
				version: "2.0.0",
				release: null,
				edit: { from: "^1.0.0", to: "^2.0.0" },
			},
			{
				dependent: "@acme/ui",
				dependency: "@acme/core",
				kind: "prod",
				range: "^1.0.0",
				manifest: "packages/ui/package.json",
				private: false,
				external: false,
				version: "2.0.0",
				release: { mode: "auto", status: "included", reason: "range-edit" },
				edit: { from: "^1.0.0", to: "^2.0.0" },
			},
		]);
		expect(reversed.versions).toEqual(forward.versions);
		expect(reversed.dependents).toEqual(forward.dependents);
		expect(reversed.dependencyUpdates).toEqual(forward.dependencyUpdates);
	});

	it("keeps distinct kinds on the same pair separate and diagnoses all explicit conflicts together", () => {
		const group = ReleaseGroup.make("suite", {
			packages: [core, ui],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" },
			dependents: DependentsPolicy.auto(),
		});

		const multiKind = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [{ package: core, changes: [timeout] }],
					requirements: [
						{ dependent: ui, dependency: core, kind: "peer", range: "^1.0.0" },
						{ dependent: ui, dependency: core, kind: "dev", range: "1.0.0" },
					],
				}),
			),
		);
		expect(
			multiKind.dependents.map((d) => [d.kind, d.edit?.to, d.release?.status ?? null]),
		).toEqual([
			["dev", "2.0.0", null],
			["peer", "^2.0.0", "included"],
		]);

		const conflict = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [{ package: core, changes: [timeout] }],
					requirements: [
						// Omitted private followed by conflicting explicit true vs false.
						{ dependent: ui, dependency: core, kind: "prod" },
						{ dependent: ui, dependency: core, kind: "prod", private: true },
						{
							dependent: "@acme/ui",
							dependency: "@acme/core",
							kind: "prod",
							private: false,
						},
						// Conflicting ranges and manifests on peer.
						{
							dependent: ui,
							dependency: core,
							kind: "peer",
							range: "^1.0.0",
							manifest: "a/package.json",
						},
						{
							dependent: ui,
							dependency: core,
							kind: "peer",
							range: "^2.0.0",
							manifest: "b/package.json",
						},
					],
				}),
			),
		);
		expect(conflict.reason).toBe("RequirementConflict");
		expect(conflict.message).toContain("@acme/ui (peer) -> @acme/core");
		expect(conflict.message).toContain("@acme/ui (prod) -> @acme/core");
		expect(conflict.subjects).toContain("a/package.json");
		expect(conflict.subjects).toContain("b/package.json");
	});
});

describe("injectable ranges, preserved ranges, external dependents, and custom policies", () => {
	const core = packageWith("@acme/core", ["1.5.0"]);
	const ui = packageWith("@acme/ui", ["1.0.0"]);
	const cli = packageWith("@acme/cli", ["0.5.0"]);

	it("preserves workspace: and catalog: text and allows configured bump without edit", () => {
		const reqs: ReadonlyArray<DependentsPolicy.Requirement> = [
			{ dependent: ui, dependency: core, kind: "prod", range: "workspace:^" },
			{ dependent: cli, dependency: core, kind: "prod", range: "catalog:core" },
		];
		const baseConfig = {
			packages: [core, ui, cli],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" as const },
		};

		// Default: text preserved, no unconditional forced release.
		const preservedDefault = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ws", { ...baseConfig, dependents: DependentsPolicy.auto() }),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(versionsSummary(preservedDefault)).toEqual(["@acme/core@2.0.0:changes"]);
		expect(preservedDefault.dependencyUpdates).toEqual([]);
		expect(
			preservedDefault.dependents.every((d) => d.edit === null && d.release === null),
		).toBe(true);

		// Configured: release without editing workspace:/catalog: text, carrying rangeless metadata.
		const releasePreserved = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ws", {
						...baseConfig,
						versioning: {
							strategy: SemVerStrategy.make<ProjectMetadata>({
								bump: (change) => change.metadata.bump,
								dependencyBump: "minor",
							}),
							mode: "independent",
						},
						dependents: DependentsPolicy.auto({ preservedRanges: "release" }),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(versionsSummary(releasePreserved)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/ui@1.1.0:dependencies",
			"@acme/cli@0.6.0:dependencies",
		]);
		expect(releasePreserved.dependencyUpdates).toEqual([]);
		expect(releasePreserved.dependents.every((d) => d.edit === null)).toBe(true);
		expect(releasePreserved.versions[1]?.dependencies).toEqual([
			{
				dependent: "@acme/ui",
				dependency: "@acme/core",
				kind: "prod",
				version: "2.0.0",
			},
		]);
	});

	it("never forces a release when rewritten range text is unchanged under updateRanges: always", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("unchanged", {
						packages: [core, ui],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto({ updateRanges: "always" }),
					}),
					{
						packages: [{ package: core, changes: [retries] }],
						requirements: [
							{ dependent: ui, dependency: core, kind: "prod", range: "^1.6.0" },
						],
					},
				),
			),
		);
		expect(versionsSummary(plan)).toEqual(["@acme/core@1.6.0:changes"]);
		expect(plan.dependencyUpdates).toEqual([]);
		expect(plan.dependents[0]).toMatchObject({ edit: null, release: null });
	});

	it("reports external dependents by default, allows opt-in edits, and never implicitly releases nonmembers", () => {
		const reqs: ReadonlyArray<DependentsPolicy.Requirement> = [
			{
				dependent: "@acme/site",
				dependency: core,
				kind: "prod",
				range: "^1.5.0",
				manifest: "apps/site/package.json",
				private: false,
			},
		];
		const baseConfig = {
			packages: [core],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" as const },
		};

		const reported = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ext", {
						...baseConfig,
						dependents: DependentsPolicy.auto(),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(reported.versions.map((v) => v.package)).toEqual(["@acme/core"]);
		expect(reported.dependencyUpdates).toEqual([]);
		expect(reported.dependents).toEqual([
			{
				dependent: "@acme/site",
				dependency: "@acme/core",
				kind: "prod",
				range: "^1.5.0",
				manifest: "apps/site/package.json",
				private: false,
				external: true,
				version: "2.0.0",
				release: null,
				edit: null,
			},
		]);

		const edited = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ext", {
						...baseConfig,
						dependents: DependentsPolicy.auto({ external: "edit" }),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(edited.versions.map((v) => v.package)).toEqual(["@acme/core"]);
		expect(edited.dependencyUpdates).toEqual([
			{
				dependent: "@acme/site",
				dependency: "@acme/core",
				kind: "prod",
				manifest: "apps/site/package.json",
				from: "^1.5.0",
				to: "^2.0.0",
				version: "2.0.0",
			},
		]);
		expect(edited.dependents[0]).toMatchObject({
			external: true,
			release: null,
			edit: { from: "^1.5.0", to: "^2.0.0" },
		});

		// A custom policy trying to release a non-member is refused.
		const refused = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ext", {
						...baseConfig,
						dependents: ({ requirements }) =>
							requirements.map((req) => ({ ...req, release: { mode: "auto" } })),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(refused).toMatchObject({ reason: "InvalidPolicyResult", subjects: ["@acme/site"] });
	});

	it("aggregates all unsupported required rewrites and allows custom range handlers", () => {
		const reqs: ReadonlyArray<DependentsPolicy.Requirement> = [
			{ dependent: ui, dependency: core, kind: "prod", range: ">=1 <2" },
			{ dependent: cli, dependency: core, kind: "peer", range: "1.x || 1.5.x" },
		];
		const baseConfig = {
			packages: [core, ui, cli],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" as const },
		};

		const failed = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("agg", {
						...baseConfig,
						dependents: DependentsPolicy.auto({ ranges: Npm.ranges }),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(failed.reason).toBe("UnsupportedRange");
		expect(failed.message).toContain("@acme/cli");
		expect(failed.message).toContain("@acme/ui");
		expect(failed.subjects).toContain("@acme/cli");
		expect(failed.subjects).toContain("@acme/ui");

		const customRanges: DependentsPolicy.RangeHandler = {
			check: Npm.ranges.check,
			rewrite: (req, version) =>
				Npm.ranges.rewrite(req, version) ??
				(req.range === ">=1 <2" ? `>=${version} <3` : `^${version}`),
		};
		const handled = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("agg", {
						...baseConfig,
						dependents: DependentsPolicy.auto({ ranges: customRanges }),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(handled.dependencyUpdates.map((u) => [u.dependent, u.to])).toEqual([
			["@acme/cli", "^2.0.0"],
			["@acme/ui", ">=2.0.0 <3"],
		]);
	});

	it("normalizes omitted release/edit in custom policies to null and keeps edit-only from forcing release", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("custom-policy", {
						packages: [core, ui, cli],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: ({ requirements }) =>
							requirements.map((req) => {
								if (req.dependent === ui.name) {
									// Omit release: edit-only must NOT force release.
									return { ...req, edit: { to: "^2.0.0" } };
								}

								// Omit edit: release-only with edit normalized to null.
								return { ...req, release: { mode: "auto", reason: "policy-bump" } };
							}),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [
							{ dependent: ui, dependency: core, kind: "prod", range: "^1.5.0" },
							{ dependent: cli, dependency: core, kind: "prod" },
						],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/cli@0.5.1:dependencies",
		]);
		expect(plan.dependents).toEqual([
			{
				dependent: "@acme/cli",
				dependency: "@acme/core",
				kind: "prod",
				private: false,
				external: false,
				version: "2.0.0",
				release: { mode: "auto", status: "included", reason: "policy-bump" },
				edit: null,
			},
			{
				dependent: "@acme/ui",
				dependency: "@acme/core",
				kind: "prod",
				range: "^1.5.0",
				private: false,
				external: false,
				version: "2.0.0",
				release: null,
				edit: { from: "^1.5.0", to: "^2.0.0" },
			},
		]);
	});

	it("fills facts a custom policy omits from the matching requirement", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("omitted-facts", {
						packages: [core, ui],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: ({ requirements }) =>
							requirements.map(({ dependent, dependency, kind }) => ({
								dependent,
								dependency,
								kind,
								edit: { to: "^2.0.0" },
							})),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [
							{
								dependent: ui,
								dependency: core,
								kind: "peer",
								range: "^1.5.0",
								manifest: "packages/ui/package.json",
								private: true,
							},
						],
					},
				),
			),
		);

		expect(plan.dependents).toEqual([
			{
				dependent: "@acme/ui",
				dependency: "@acme/core",
				kind: "peer",
				range: "^1.5.0",
				manifest: "packages/ui/package.json",
				private: true,
				external: false,
				version: "2.0.0",
				release: null,
				edit: { from: "^1.5.0", to: "^2.0.0" },
			},
		]);
	});

	it("supports build and custom kinds via releaseKinds, rangeless opt-out, and refuses edits on rangeless edges", () => {
		const baseConfig = {
			packages: [core, ui, cli],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" as const },
		};
		const reqs: ReadonlyArray<DependentsPolicy.Requirement> = [
			{ dependent: ui, dependency: core, kind: "build", range: "^1.5.0" },
			{ dependent: cli, dependency: core, kind: "runtime-plugin" },
		];

		// Default releaseKinds excludes "build" and custom kinds.
		const defaultKinds = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("kinds", {
						...baseConfig,
						dependents: DependentsPolicy.auto(),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(versionsSummary(defaultKinds)).toEqual(["@acme/core@2.0.0:changes"]);
		expect(defaultKinds.dependencyUpdates.map((u) => [u.dependent, u.kind, u.to])).toEqual([
			["@acme/ui", "build", "^2.0.0"],
		]);

		// Opting build + custom kind into releaseKinds releases both.
		const optedIn = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("kinds", {
						...baseConfig,
						dependents: DependentsPolicy.auto({
							releaseKinds: ["build", "runtime-plugin"],
						}),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(versionsSummary(optedIn)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/ui@1.0.1:dependencies",
			"@acme/cli@0.5.1:dependencies",
		]);

		// rangeless: "none" disables releases on rangeless edges.
		const noRangeless = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("kinds", {
						...baseConfig,
						dependents: DependentsPolicy.auto({
							releaseKinds: ["runtime-plugin"],
							rangeless: "none",
						}),
					}),
					{ packages: [{ package: core, changes: [timeout] }], requirements: reqs },
				),
			),
		);
		expect(versionsSummary(noRangeless)).toEqual(["@acme/core@2.0.0:changes"]);

		// A custom policy attempting to edit a rangeless edge is refused.
		const invalidEdit = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("kinds", {
						...baseConfig,
						dependents: ({ requirements }) =>
							requirements.map((req) => ({ ...req, edit: { to: "^2.0.0" } })),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [{ dependent: cli, dependency: core, kind: "prod" }],
					},
				),
			),
		);
		expect(invalidEdit.reason).toBe("InvalidPolicyResult");
	});
});

describe("propagation, stronger dependency reasons, cycles, custom schemes, and convergence", () => {
	it("passes dependency reasons to already-selected members under both auto and explicit, taking strongest bump", () => {
		const core = packageWith("@acme/core", ["1.0.0"]);
		const ui = packageWith("@acme/ui", ["1.0.0"]);
		const peerMajor = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: (dep) => (dep.kind === "peer" ? "major" : "minor"),
		});

		for (const policy of [DependentsPolicy.auto(), DependentsPolicy.explicit()]) {
			const plan = success(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("strongest", {
							packages: [core, ui],
							definitions: { change: ProjectChange },
							versioning: { strategy: peerMajor, mode: "independent" },
							dependents: policy,
						}),
						{
							packages: [
								{ package: core, changes: [timeout] },
								// Selected with only a patch change; peer dependency reason escalates to major!
								{ package: ui, changes: [headers] },
							],
							requirements: [
								{ dependent: ui, dependency: core, kind: "peer", range: "^1.0.0" },
							],
						},
					),
				),
			);

			expect(versionsSummary(plan)).toEqual([
				"@acme/core@2.0.0:changes",
				"@acme/ui@2.0.0:changes",
			]);
			expect(plan.dependents[0]?.release?.status).toBe("included");
		}
	});

	it("recomputes from original versions when a later pass introduces a stronger reason in a cycle", () => {
		const a = packageWith("a", ["1.0.0"]);
		const b = packageWith("b", ["1.0.0"]);
		const c = packageWith("c", ["1.0.0"]);

		const strategy = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: (dep) => (dep.kind === "peer" ? "major" : "patch"),
		});

		// Pass 0: a gets 1.0.1 (patch).
		// Pass 1: b depends on a (exact 1.0.0, prod) -> b gets 1.0.1.
		// Pass 2: c depends on b (exact 1.0.0, peer -> major!) -> c gets 2.0.0.
		// Pass 3: a depends on c (^1.0.0, peer -> major!) -> a recomputes from original 1.0.0 -> 2.0.0!
		// Pass 4: b sees a@2.0.0, stays 1.0.1; c sees b@1.0.1, stays 2.0.0; stable!
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("cycle", {
						packages: [a, b, c],
						definitions: { change: ProjectChange },
						versioning: { strategy, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [
							{ dependent: b, dependency: a, kind: "prod", range: "1.0.0" },
							{ dependent: c, dependency: b, kind: "peer", range: "1.0.0" },
							{ dependent: a, dependency: c, kind: "peer", range: "^1.0.0" },
						],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual([
			"a@2.0.0:changes",
			"b@1.0.1:dependencies",
			"c@2.0.0:dependencies",
		]);
		expect(plan.versions[0]?.version.previous?.id).toBe("1.0.0");
		expect(plan.dependencyUpdates.map((u) => `${u.dependent}:${u.from}->${u.to}`)).toEqual([
			"a:^1.0.0->^2.0.0",
			"b:1.0.0->2.0.0",
			"c:1.0.0->1.0.1",
		]);
	});

	it("keeps pure alignment as alignment and gives drifting dependency-only members their own dependencyBump", () => {
		const a = packageWith("a", ["1.5.2"]);
		const b = packageWith("b", ["1.4.0"]);
		const c = packageWith("c", ["1.4.0"]);

		const aligned = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("aligned", {
						packages: [a, b, c],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [timeout] }],
						requirements: [
							{ dependent: b, dependency: a, kind: "peer", range: "^1.5.0" },
						],
					},
				),
			),
		);
		// b has a broken peer dep -> dependencies; c has no broken dep -> pure alignment.
		expect(versionsSummary(aligned)).toEqual([
			"a@2.0.0:changes",
			"b@2.0.0:dependencies",
			"c@2.0.0:alignment",
		]);

		const driftingMinor = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("drifting", {
						packages: [a, b],
						definitions: { change: ProjectChange },
						versioning: {
							drift: "any",
							strategy: SemVerStrategy.make<ProjectMetadata>({
								bump: (change) => change.metadata.bump,
								dependencyBump: "minor",
							}),
						},
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [
							{ dependent: b, dependency: a, kind: "prod", range: "1.5.2" },
						],
					},
				),
			),
		);
		// a keeps its own patch (1.5.3); drifting dependency-only b gets its own minor (1.5.0).
		expect(versionsSummary(driftingMinor)).toEqual(["a@1.5.3:changes", "b@1.5.0:dependencies"]);
	});

	it("raises a prerelease line target for a stronger dependencyBump and rejects invalid dependencyBump values", () => {
		const core = packageWith("@acme/core", ["1.0.0"]);
		const ui = packageWith("@acme/ui", ["1.0.0", "1.0.1-beta.0"]);

		const raised = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("pre-dep-bump", {
						packages: [core, ui],
						definitions: { change: ProjectChange },
						versioning: {
							strategy: SemVerStrategy.make<ProjectMetadata>({
								bump: (change) => change.metadata.bump,
								dependencyBump: "minor",
							}),
							mode: "independent",
						},
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [
							{ package: core, changes: [timeout] },
							{
								package: ui,
								changes: [headers],
								input: { pre: { tag: "beta", continue: true } },
							},
						],
						requirements: [
							{ dependent: ui, dependency: core, kind: "prod", range: "^1.0.0" },
						],
					},
				),
			),
		);
		expect(versionsSummary(raised)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/ui@1.1.0-beta.0:changes",
		]);

		const badBump = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("bad-dep-bump", {
						packages: [core, ui],
						definitions: { change: ProjectChange },
						versioning: {
							strategy: SemVerStrategy.make<ProjectMetadata>({
								bump: (change) => change.metadata.bump,
								// @ts-expect-error invalid bump value tested at runtime.
								dependencyBump: () => "huge",
							}),
							mode: "independent",
						},
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [{ dependent: ui, dependency: core, kind: "prod" }],
					},
				),
			),
		);
		expect(badBump).toMatchObject({ reason: "InvalidBump", subjects: ["@acme/core"] });
	});

	it("propagates through initial independent packages without inventing predecessors", () => {
		const a = packageWith("a", ["1.0.0"]);
		const fresh = packageWith("fresh", []);
		const downstream = packageWith("downstream", ["3.0.0"]);

		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("initial-chain", {
						packages: [a, { package: fresh, initial: "0.1.0" }, downstream],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [timeout] }],
						requirements: [
							{ dependent: fresh, dependency: a, kind: "prod", range: "^1.0.0" },
							{
								dependent: downstream,
								dependency: fresh,
								kind: "prod",
								range: "^0.0.1",
							},
						],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual([
			"a@2.0.0:changes",
			"fresh@0.1.0:dependencies",
			"downstream@3.0.1:dependencies",
		]);
		expect(plan.versions[1]?.version.previous).toBeUndefined();
		expect(plan.versions[1]?.previousFrom).toBe("initial");
	});

	it("supports custom schemes and custom range handlers responding differently to dependency kinds", () => {
		const buildNumber = VersionScheme.make<number>({
			name: "build-number",
			decode: (id) =>
				/^\d+$/.test(id)
					? Result.succeed(Number(id))
					: Result.fail(`Invalid build "${id}"`),
			encode: String,
			order: Order.Number,
		});
		const buildStrategy = VersionStrategy.make<ProjectMetadata, number>({
			name: "build",
			scheme: buildNumber,
			calculate: ({ participants }) => {
				const p = participants[0];

				if (p === undefined) return VersionStrategy.refuse("empty");

				const depDelta = p.dependencies.reduce(
					(max, dep) => Math.max(max, dep.kind === "peer" ? 10 : 1),
					0,
				);
				const changeDelta = p.changes.length > 0 ? 5 : 0;
				return { version: p.previous + Math.max(depDelta, changeDelta) };
			},
		});
		const buildRanges: DependentsPolicy.RangeHandler = {
			check: (req, version) => (req.range === version ? "satisfied" : "unsatisfied"),
			rewrite: (_req, version) => version,
		};

		const a = packageWith("a", ["100"]);
		const b = packageWith("b", ["200"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("builds", {
						packages: [a, b],
						definitions: { change: ProjectChange },
						versioning: { strategy: buildStrategy, mode: "independent" },
						dependents: DependentsPolicy.auto({ ranges: buildRanges }),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [{ dependent: b, dependency: a, kind: "peer", range: "100" }],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual(["a@105:changes", "b@210:dependencies"]);
		expect(plan.dependencyUpdates).toEqual([
			{
				dependent: "b",
				dependency: "a",
				kind: "peer",
				from: "100",
				to: "105",
				version: "105",
			},
		]);
	});

	it("detects both oscillating and monotonically diverging non-convergence", () => {
		const buildNumber = VersionScheme.make<number>({
			name: "build-number",
			decode: (id) =>
				/^\d+$/.test(id)
					? Result.succeed(Number(id))
					: Result.fail(`Invalid build "${id}"`),
			encode: String,
			order: Order.Number,
		});
		const a = packageWith("a", ["1"]);
		const b = packageWith("b", ["1"]);

		// Diverging: every pass sees a larger dependency version and returns depVersion + 1.
		const diverging = VersionStrategy.make<ProjectMetadata, number>({
			name: "diverging",
			scheme: buildNumber,
			calculate: ({ participants }) => {
				const p = participants[0];

				if (p === undefined) return VersionStrategy.refuse("empty");

				const highestDep = p.dependencies.reduce(
					(best, dep) => Math.max(best, Number(dep.version)),
					p.previous,
				);
				return { version: highestDep + 1 };
			},
		});
		const diverged = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("diverge", {
						packages: [a, b],
						definitions: { change: ProjectChange },
						versioning: { strategy: diverging, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [
							{ dependent: b, dependency: a, kind: "prod" },
							{ dependent: a, dependency: b, kind: "prod" },
						],
					},
				),
			),
		);
		expect(diverged.reason).toBe("NonConvergent");

		// Oscillating: when a sees a dependency reason it drops back to "2" (satisfied by b's range),
		// removing b's reason, which on the next pass raises a back to "3".
		const oscillating = VersionStrategy.make<ProjectMetadata, number>({
			name: "oscillating",
			scheme: buildNumber,
			calculate: ({ participants }) => {
				const p = participants[0];

				if (p === undefined) return VersionStrategy.refuse("empty");

				if (p.package === "a") return { version: p.dependencies.length > 0 ? 2 : 3 };

				return { version: 2 };
			},
		});
		const exactRanges: DependentsPolicy.RangeHandler = {
			check: (req, version) => (req.range === version ? "satisfied" : "unsatisfied"),
			rewrite: (_req, version) => version,
		};
		const oscillated = failure(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("oscillate", {
						packages: [a, b],
						definitions: { change: ProjectChange },
						versioning: { strategy: oscillating, mode: "independent" },
						dependents: DependentsPolicy.auto({ ranges: exactRanges }),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [
							{ dependent: b, dependency: a, kind: "prod", range: "2" },
							{ dependent: a, dependency: b, kind: "prod", range: "1" },
						],
					},
				),
			),
		);
		expect(oscillated.reason).toBe("NonConvergent");
	});
});

describe("workspace integration: manual + resolved, preserved ranges, and opt-in external edits", () => {
	const core = packageWith("@acme/core", ["1.0.0"]);
	const ui = packageWith("@acme/ui", ["1.0.0"]);
	const group = ReleaseGroup.make("ws", {
		packages: [
			{
				package: core,
				files: ReleaseFiles.at("packages/core", { manifest: "package.json" }),
			},
			{
				package: ui,
				files: ReleaseFiles.at("packages/ui", { manifest: "package.json" }),
			},
		],
		definitions: { change: ProjectChange },
		versioning: { strategy: semver, mode: "independent" },
		dependents: DependentsPolicy.auto({ preservedRanges: "release", external: "edit" }),
	});

	it.effect(
		"preserves workspace: text while releasing ui, edits external manifest without releasing it, and applies cleanly",
		() => {
			const { files, provide } = memoryFs({
				".changes/timeout.ts": `import { ProjectChange } from "../src/changes.ts";\nexport const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`Break.\`;\n`,
				"packages/core/package.json": `{\n\t"name": "@acme/core",\n\t"version": "1.0.0"\n}\n`,
				"packages/core/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
				"packages/ui/package.json": `{\n\t"name": "@acme/ui",\n\t"version": "1.0.0",\n\t"dependencies": {\n\t\t"@acme/core": "workspace:^"\n\t}\n}\n`,
				"packages/ui/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
				"apps/docs/package.json": `{\n\t"name": "@acme/docs",\n\t"version": "0.1.0",\n\t"dependencies": {\n\t\t"@acme/core": "^1.0.0"\n\t}\n}\n`,
			});

			return Effect.gen(function* () {
				const resolved = yield* ReleaseFiles.resolve(group, {
					packages: [{ package: core, changes: [timeout] }],
					manifests: ["apps/*/package.json"],
					// Manual edge identical to resolved workspace:^ edge (minus manifest) deduplicates cleanly.
					requirements: [
						{ dependent: ui, dependency: core, kind: "prod", range: "workspace:^" },
					],
				});

				const plan = success(
					ReleasePlan.calculate(ReleaseDraft.make(group, resolved.input)),
				);
				expect(versionsSummary(plan)).toEqual([
					"@acme/core@2.0.0:changes",
					"@acme/ui@1.0.1:dependencies",
				]);

				const prepared = yield* ReleaseFiles.prepare(plan, {
					pending: [".changes/*.ts"],
					snapshot: resolved.snapshot,
				});
				const applied = yield* ReleaseFiles.apply(prepared);

				// ui released 1.0.1 with preserved workspace:^ text and rangeless metadata.
				expect(files.get("packages/ui/package.json")).toContain(`"version": "1.0.1"`);
				expect(files.get("packages/ui/package.json")).toContain(
					`"@acme/core": "workspace:^"`,
				);
				expect(files.get("packages/ui/.deltafold/versions/1.0.1.ts")).toContain(
					`dependencies: [{"dependency":"@acme/core","kind":"prod","version":"2.0.0"}]`,
				);

				// External app got its range edited without being released or bumped.
				expect(files.get("apps/docs/package.json")).toContain(`"version": "0.1.0"`);
				expect(files.get("apps/docs/package.json")).toContain(`"@acme/core": "^2.0.0"`);
				expect(applied.written).not.toContain("apps/docs/.deltafold/versions/0.1.1.ts");

				// Verbose changelog renders rangeless metadata cleanly.
				const uiVersion = plan.versions[1];

				if (uiVersion === undefined) throw new Error("expected ui version");

				const rendered = Markdown.render(
					Changelog.make<DependencyMetadata>({
						plugins: [ReleaseChangelog.dependencies({ verbose: true })],
					}).history(
						Package.make(ui.name, {
							history: History.make({
								versions: [...ui.history.versions, uiVersion.version],
								migrations: [],
							}),
						}),
						{
							versions: [uiVersion.version],
							releases: [
								Release.make(uiVersion.version, {
									dependencies: uiVersion.dependencies,
								}),
							],
						},
					),
				);
				expect(rendered).toContain("- `@acme/core@2.0.0` (prod)");
			}).pipe(provide);
		},
	);

	it.effect(
		"detects manual-vs-resolved conflicts, enforces MissingSelection for explicit preserved releases, and handles manifestless manual edges",
		() => {
			const baseFiles = {
				".changes/timeout.ts": `import { ProjectChange } from "../src/changes.ts";\nexport const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`Break.\`;\n`,
				"packages/core/package.json": `{\n\t"name": "@acme/core",\n\t"version": "1.0.0"\n}\n`,
				"packages/core/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
				"packages/ui/package.json": `{\n\t"name": "@acme/ui",\n\t"version": "1.0.0",\n\t"dependencies": {\n\t\t"@acme/core": "workspace:^"\n\t}\n}\n`,
				"packages/ui/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
			};

			return Effect.gen(function* () {
				// Conflicting range between manual edge and resolved manifest fails planning.
				const resolvedConflict = yield* ReleaseFiles.resolve(group, {
					packages: [{ package: core, changes: [timeout] }],
					requirements: [
						{ dependent: ui, dependency: core, kind: "prod", range: "^1.0.0" },
					],
				});
				expect(
					failure(ReleasePlan.calculate(ReleaseDraft.make(group, resolvedConflict.input)))
						.reason,
				).toBe("RequirementConflict");

				// explicit({ preservedRanges: "release" }) refuses unselected ui in prepare.
				const explicitGroup = ReleaseGroup.make("ws-explicit", {
					...group.config,
					dependents: DependentsPolicy.explicit({ preservedRanges: "release" }),
				});
				const resolvedExplicit = yield* ReleaseFiles.resolve(explicitGroup, {
					packages: [{ package: core, changes: [timeout] }],
				});
				const explicitPlan = success(
					ReleasePlan.calculate(ReleaseDraft.make(explicitGroup, resolvedExplicit.input)),
				);
				expect(explicitPlan.dependents[0]?.release).toEqual({
					mode: "explicit",
					status: "missing-selection",
					reason: "preserved-range",
				});
				const missingSel = yield* Effect.flip(
					ReleaseFiles.prepare(explicitPlan, {
						pending: [".changes/*.ts"],
						snapshot: resolvedExplicit.snapshot,
					}),
				);
				expect(
					missingSel._tag === "@deltafold/release/PrepareError" &&
						missingSel.issues.map((entry) => entry.reason),
				).toEqual(["MissingSelection"]);

				// Manual rangeless edge without manifest prepares cleanly when edit is null.
				const rangelessPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [{ dependent: ui, dependency: core, kind: "peer" }],
						}),
					),
				);
				const preparedRangeless = yield* ReleaseFiles.prepare(rangelessPlan, {
					pending: [".changes/*.ts"],
				});
				expect(preparedRangeless.edits.map((e) => e.path)).toContain(
					"packages/ui/.deltafold/versions/1.0.1.ts",
				);

				// Manual ranged edit without manifest fails prepare with MissingSource.
				const missingManifestPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{ dependent: ui, dependency: core, kind: "peer", range: "^1.0.0" },
							],
						}),
					),
				);
				const missingSrc = yield* Effect.flip(
					ReleaseFiles.prepare(missingManifestPlan, {
						pending: [".changes/*.ts"],
					}),
				);
				expect(
					missingSrc._tag === "@deltafold/release/PrepareError" &&
						missingSrc.issues.map((entry) => entry.reason),
				).toEqual(["MissingSource"]);
			}).pipe(memoryFs(baseFiles).provide);
		},
	);

	it.effect(
		"preserves catalog: text in workspace resolve/prepare/apply, reports stale or conflicting physical manifest slots, handles malformed JSON and non-npm kinds, and avoids duplicate OutsideWorkspace issues",
		() => {
			const baseFiles = {
				".changes/timeout.ts": `import { ProjectChange } from "../src/changes.ts";\nexport const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })\`Break.\`;\n`,
				"packages/core/package.json": `{\n\t"name": "@acme/core",\n\t"version": "1.0.0"\n}\n`,
				"packages/core/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
				"packages/ui/package.json": `{\n\t"name": "@acme/ui",\n\t"version": "1.0.0",\n\t"dependencies": {\n\t\t"@acme/core": "catalog:core"\n\t}\n}\n`,
				"packages/ui/.deltafold/versions/1.0.0.ts": "export const version = undefined;\n",
			};

			return Effect.gen(function* () {
				const { files, provide } = memoryFs(baseFiles);
				yield* Effect.gen(function* () {
					const resolved = yield* ReleaseFiles.resolve(group, {
						packages: [{ package: core, changes: [timeout] }],
					});
					const plan = success(
						ReleasePlan.calculate(ReleaseDraft.make(group, resolved.input)),
					);
					const prepared = yield* ReleaseFiles.prepare(plan, {
						pending: [".changes/*.ts"],
						snapshot: resolved.snapshot,
					});
					yield* ReleaseFiles.apply(prepared);

					expect(files.get("packages/ui/package.json")).toContain(
						`"@acme/core": "catalog:core"`,
					);
					expect(files.get("packages/ui/.deltafold/versions/1.0.1.ts")).toContain(
						`dependencies: [{"dependency":"@acme/core","kind":"prod","version":"2.0.0"}]`,
					);
				}).pipe(provide);

				// Two distinct dependent names pointing to the same physical (manifest, field, dependency):
				// 1) @acme/ui (passing ^1.0.0) sorts BEFORE @acme/z-alias (stale ~1.0.0) so StaleRequirement
				//    must NOT be masked by the earlier passing check, and ownership conflict is reported.
				const staleOverlapPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{
									dependent: "@acme/ui",
									dependency: core,
									kind: "prod",
									range: "^1.0.0",
									manifest: "packages/ui/package.json",
								},
								{
									dependent: "@acme/z-alias",
									dependency: core,
									kind: "prod",
									range: "~1.0.0",
									manifest: "packages/ui/package.json",
								},
							],
						}),
					),
				);
				const staleFs = memoryFs({
					...baseFiles,
					"packages/ui/package.json": `{\n\t"name": "@acme/ui",\n\t"version": "1.0.0",\n\t"dependencies": {\n\t\t"@acme/core": "^1.0.0"\n\t}\n}\n`,
				});
				const staleErr = yield* Effect.flip(
					ReleaseFiles.prepare(staleOverlapPlan, { pending: [".changes/*.ts"] }),
				).pipe(staleFs.provide);
				expect(
					staleErr._tag === "@deltafold/release/PrepareError" &&
						staleErr.issues.map((entry) => entry.reason),
				).toEqual(["ManifestMismatch", "RequirementConflict", "StaleRequirement"]);

				// 2) Two updates with matching `from` and different `to` on the same physical slot -> refused.
				const conflictEditPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("conflict-edits", {
								...group.config,
								dependents: ({ requirements }) =>
									requirements.map((req) => ({
										...req,
										edit: {
											to: req.dependent === "@acme/ui" ? "^2.0.0" : ">=2.0.0",
										},
										release: null,
									})),
							}),
							{
								packages: [{ package: core, changes: [timeout] }],
								requirements: [
									{
										dependent: "@acme/ui",
										dependency: core,
										kind: "prod",
										range: "^1.0.0",
										manifest: "packages/ui/package.json",
									},
									{
										dependent: "@acme/z-alias",
										dependency: core,
										kind: "prod",
										range: "^1.0.0",
										manifest: "packages/ui/package.json",
									},
								],
							},
						),
					),
				);
				const conflictErr = yield* Effect.flip(
					ReleaseFiles.prepare(conflictEditPlan, { pending: [".changes/*.ts"] }),
				).pipe(staleFs.provide);
				expect(
					conflictErr._tag === "@deltafold/release/PrepareError" &&
						conflictErr.issues.map((entry) => entry.reason),
				).toEqual(["ManifestMismatch", "RequirementConflict"]);

				// 2b) A manual member edge pointing at a discovered report-only external manifest must be refused.
				const reportOnlyGroup = ReleaseGroup.make("ws-report-only", {
					...group.config,
					dependents: DependentsPolicy.auto(),
				});
				const extFs = memoryFs({
					...baseFiles,
					"packages/ui/package.json": `{\n\t"name": "@acme/ui",\n\t"version": "1.0.0"\n}\n`,
					"packages/ext/package.json": `{\n\t"name": "@acme/ext",\n\t"version": "1.0.0",\n\t"dependencies": {\n\t\t"@acme/core": "^1.0.0"\n\t}\n}\n`,
				});
				const extHijackErr = yield* Effect.gen(function* () {
					const resolved = yield* ReleaseFiles.resolve(reportOnlyGroup, {
						packages: [{ package: core, changes: [timeout] }],
						manifests: ["packages/ext/package.json"],
						requirements: [
							{
								dependent: ui,
								dependency: core,
								kind: "prod",
								range: "^1.0.0",
								manifest: "packages/ext/package.json",
							},
						],
					});
					const planned = success(
						ReleasePlan.calculate(ReleaseDraft.make(reportOnlyGroup, resolved.input)),
					);
					return yield* Effect.flip(
						ReleaseFiles.prepare(planned, {
							pending: [".changes/*.ts"],
							snapshot: resolved.snapshot,
						}),
					);
				}).pipe(extFs.provide);
				expect(
					extHijackErr._tag === "@deltafold/release/PrepareError" &&
						extHijackErr.issues.map((entry) => entry.reason),
				).toEqual(["ManifestMismatch", "RequirementConflict"]);
				expect(extFs.files.get("packages/ext/package.json")).toContain(
					`"@acme/core": "^1.0.0"`,
				);

				// 3) Malformed JSON with unclosed quote returns PrepareError instead of throwing SyntaxError.
				const brokenFs = memoryFs({
					...baseFiles,
					"packages/ui/package.json": `{"name":"@acme/ui","version":"1.0.0","dependencies":{"@acme/core":"^1.0.0`,
				});
				const brokenPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{
									dependent: ui,
									dependency: core,
									kind: "prod",
									range: "^1.0.0",
									manifest: "packages/ui/package.json",
								},
							],
						}),
					),
				);
				const brokenErr = yield* Effect.flip(
					ReleaseFiles.prepare(brokenPlan, { pending: [".changes/*.ts"] }),
				).pipe(brokenFs.provide);
				expect(brokenErr._tag).toBe("@deltafold/release/PrepareError");

				// 4) Non-npm kind ("build") with a manifest edit fails prepare with UnsupportedRange.
				const nonNpmPlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{
									dependent: ui,
									dependency: core,
									kind: "build",
									range: "^1.0.0",
									manifest: "packages/ui/package.json",
								},
							],
						}),
					),
				);
				const nonNpmErr = yield* Effect.flip(
					ReleaseFiles.prepare(nonNpmPlan, { pending: [".changes/*.ts"] }),
				).pipe(staleFs.provide);
				expect(
					nonNpmErr._tag === "@deltafold/release/PrepareError" &&
						nonNpmErr.issues.map((entry) => entry.reason),
				).toEqual(["UnsupportedRange"]);

				// 5) Out-of-workspace manifest reports a single OutsideWorkspace issue (not duplicated by dependencyUpdates).
				const outsidePlan = success(
					ReleasePlan.calculate(
						ReleaseDraft.make(group, {
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{
									dependent: "@acme/ext",
									dependency: core,
									kind: "prod",
									range: "^1.0.0",
									manifest: "../outside/package.json",
								},
							],
						}),
					),
				);
				const outsideErr = yield* Effect.flip(
					ReleaseFiles.prepare(outsidePlan, { pending: [".changes/*.ts"] }),
				).pipe(staleFs.provide);
				expect(
					outsideErr._tag === "@deltafold/release/PrepareError" &&
						outsideErr.issues.map((entry) => entry.reason),
				).toEqual(["OutsideWorkspace"]);
			});
		},
	);
});

describe("review regression coverage", () => {
	it("keeps aligned initial target when an established member depends on the new package", () => {
		const established = packageWith("@acme/a", ["1.0.0"]);
		const fresh = packageWith("@acme/b", []);

		for (const policy of [DependentsPolicy.auto(), DependentsPolicy.explicit()]) {
			const plan = success(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("aligned-initial", {
							packages: [established, { package: fresh, initial: "2.0.0" }],
							definitions: { change: ProjectChange },
							versioning: { strategy: semver },
							dependents: policy,
						}),
						{
							packages: [{ package: fresh, changes: [headers] }],
							requirements: [
								{
									dependent: established,
									dependency: fresh,
									kind: "prod",
									range: "^1.0.0",
								},
							],
						},
					),
				),
			);

			expect(versionsSummary(plan)).toEqual([
				"@acme/a@2.0.0:dependencies",
				"@acme/b@2.0.0:changes",
			]);
			expect(plan.dependencyUpdates).toEqual([
				{
					dependent: "@acme/a",
					dependency: "@acme/b",
					kind: "prod",
					from: "^1.0.0",
					to: "^2.0.0",
					version: "2.0.0",
				},
			]);
		}
	});

	it("preserves bounded drift when a shared group is triggered solely by a dependent", () => {
		const a = packageWith("@acme/a", ["1.5.2"]);
		const b = packageWith("@acme/b", ["1.5.0"]);
		const c = packageWith("@acme/c", ["1.4.0"]);
		const core = packageWith("@acme/core", ["1.5.2"]);
		const minorDep = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: "minor",
		});

		const patchDrift = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("bounded-patch", {
						packages: [a, b, c, { package: core, versioning: "independent" }],
						definitions: { change: ProjectChange },
						versioning: { strategy: minorDep, drift: "patch" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [
							{ dependent: a, dependency: core, kind: "prod", range: "^1.0.0" },
						],
					},
				),
			),
		);
		expect(versionsSummary(patchDrift)).toEqual([
			"@acme/a@1.6.0:dependencies",
			"@acme/b@1.6.0:alignment",
			"@acme/c@1.6.0:alignment",
			"@acme/core@2.0.0:changes",
		]);

		// Under drift: "minor", b@1.5.0 and c@1.4.0 stay within the same major (1.x) of 1.6.0.
		const minorDrift = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("bounded-minor", {
						packages: [a, b, c, { package: core, versioning: "independent" }],
						definitions: { change: ProjectChange },
						versioning: { strategy: minorDep, drift: "minor" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: core, changes: [timeout] }],
						requirements: [
							{ dependent: a, dependency: core, kind: "prod", range: "^1.0.0" },
						],
					},
				),
			),
		);
		expect(versionsSummary(minorDrift)).toEqual([
			"@acme/a@1.6.0:dependencies",
			"@acme/core@2.0.0:changes",
		]);
		expect(minorDrift.unchanged.map((u) => [u.package, u.reason])).toEqual([
			["@acme/b", "drift"],
			["@acme/c", "drift"],
		]);
	});

	it("moves an out-of-bounds dependent to the shared target under bounded drift", () => {
		const core = packageWith("@acme/core", ["1.4.0"]);
		const ui = packageWith("@acme/ui", ["1.4.0"]);
		const fresh = packageWith("@acme/fresh", []);
		const planFor = (
			drift: SemVerStrategy.Drift,
			options: {
				readonly policy?: DependentsPolicy.Policy;
				readonly dependencyBump?: SemVerStrategy.Bump;
				readonly initial?: string;
				readonly range?: string;
			} = {},
		) => {
			const dependency = options.initial === undefined ? core : fresh;
			return versionsSummary(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("bounded-dependent", {
								packages: [
									options.initial === undefined
										? core
										: { package: fresh, initial: options.initial },
									ui,
								],
								definitions: { change: ProjectChange },
								versioning: {
									strategy: SemVerStrategy.make<ProjectMetadata>({
										bump: (change) => change.metadata.bump,
										dependencyBump: options.dependencyBump,
									}),
									drift,
								},
								dependents: options.policy ?? DependentsPolicy.auto(),
							}),
							{
								packages: [{ package: dependency, changes: [timeout] }],
								requirements: [
									{
										dependent: ui,
										dependency,
										kind: "peer",
										range: options.range ?? "^1.4.0",
									},
								],
							},
						),
					),
				),
			);
		};

		for (const policy of [DependentsPolicy.auto(), DependentsPolicy.explicit()]) {
			for (const drift of ["patch", "minor"] as const) {
				expect(planFor(drift, { policy })).toEqual([
					"@acme/core@2.0.0:changes",
					"@acme/ui@2.0.0:dependencies",
				]);
			}
		}

		expect(planFor("any")).toEqual(["@acme/core@2.0.0:changes", "@acme/ui@1.4.1:dependencies"]);
		expect(planFor("patch", { initial: "2.0.0" })).toEqual([
			"@acme/fresh@2.0.0:changes",
			"@acme/ui@2.0.0:dependencies",
		]);
		// A dependency bump beyond the shared target is kept.
		expect(
			planFor("patch", { initial: "1.5.0", dependencyBump: "major", range: "~1.4.0" }),
		).toEqual(["@acme/fresh@1.5.0:changes", "@acme/ui@2.0.0:dependencies"]);
		// Packages on the shared prerelease line keep their own counters.
		const beta = packageWith("@acme/core", ["1.4.0", "2.0.0-beta.0"]);
		expect(
			versionsSummary(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("bounded-line", {
								packages: [beta, ui],
								definitions: { change: ProjectChange },
								versioning: { strategy: semver, drift: "patch" },
								dependents: DependentsPolicy.auto(),
							}),
							{
								packages: [{ package: beta, changes: [headers] }],
								input: { pre: { tag: "beta", continue: true } },
								requirements: [
									{
										dependent: ui,
										dependency: beta,
										kind: "peer",
										range: "^1.4.0",
									},
								],
							},
						),
					),
				),
			),
		).toEqual(["@acme/core@2.0.0-beta.1:changes", "@acme/ui@2.0.0-beta.0:dependencies"]);
	});

	it("reports details only for the version a bounded member lands on", () => {
		const steps = VersionStrategy.make<
			ProjectMetadata,
			number,
			undefined,
			{ build: number },
			"step"
		>({
			name: "steps",
			scheme: {
				name: "step-number",
				decode: (id) => Result.succeed(Number(id)),
				encode: String,
				order: Order.Number,
				withinDrift: { step: (previous, target) => target - previous <= 1 },
			},
			calculate: ({ participants, baseline = 0 }) => ({
				version: baseline + 1,
				details: { build: baseline + 1 },
				versions: participants
					.filter((participant) => participant.dependencies.length > 0)
					.map((participant) => ({
						package: participant.package,
						version: participant.previous + 1,
						details: { build: participant.previous + 1 },
					})),
			}),
		});
		const dependent = packageWith("dependent", ["2"]);
		const highest = packageWith("highest", ["4"]);
		const idle = packageWith("idle", ["1"]);
		const fresh = packageWith("fresh", []);
		const detailsAt = (initial: string) =>
			success(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("initial-details", {
							packages: [dependent, highest, idle, { package: fresh, initial }],
							definitions: { change: ProjectChange },
							versioning: { strategy: steps, drift: "step" },
							dependents: DependentsPolicy.auto(),
						}),
						{
							packages: [{ package: fresh, changes: [headers] }],
							requirements: [{ dependent, dependency: fresh, kind: "prod" }],
						},
					),
				),
			).versions.map((planned) => [planned.package, planned.version.id, planned.details]);

		// The calculation gives 5 and 3, so nothing it reported describes 10.
		expect(detailsAt("10")).toEqual([
			["dependent", "10", undefined],
			["highest", "10", undefined],
			["idle", "10", undefined],
			["fresh", "10", undefined],
		]);
		// Here the calculation gives the shared target itself.
		expect(detailsAt("5")).toEqual([
			["dependent", "5", { build: 5 }],
			["idle", "5", { build: 5 }],
			["fresh", "5", undefined],
		]);

		const ordinary = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("calculated-details", {
						packages: [dependent, highest],
						definitions: { change: ProjectChange },
						versioning: { strategy: steps, drift: "step" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: highest, changes: [headers] }],
						requirements: [{ dependent, dependency: highest, kind: "prod" }],
					},
				),
			),
		);
		expect(
			ordinary.versions.map((planned) => [
				planned.package,
				planned.version.id,
				planned.details,
			]),
		).toEqual([
			["dependent", "5", { build: 5 }],
			["highest", "5", { build: 5 }],
		]);
	});

	it("does not report a missing prerelease line for a member moved to an initial prerelease", () => {
		const ui = packageWith("@acme/ui", ["1.4.0"]);
		const idle = packageWith("@acme/idle", ["1.4.0"]);
		const fresh = packageWith("@acme/fresh", []);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("initial-line", {
						packages: [ui, idle, { package: fresh, initial: "2.0.0-beta.3" }],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, drift: "patch" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: fresh, changes: [headers] }],
						requirements: [
							{ dependent: ui, dependency: fresh, kind: "prod", range: "^1.4.0" },
						],
					},
				),
			),
		);

		expect(
			plan.versions.map((planned) => [planned.package, planned.version.id, planned.details]),
		).toEqual([
			["@acme/ui", "2.0.0-beta.3", undefined],
			["@acme/idle", "2.0.0-beta.3", undefined],
			["@acme/fresh", "2.0.0-beta.3", undefined],
		]);
	});

	it("bounds a dependent's lag when an independent dependency is the only trigger", () => {
		const a = packageWith("a", ["1.0.0"]);
		const b = packageWith("b", ["1.5.0"]);
		const c = packageWith("c", ["1.5.2"]);
		const d = packageWith("d", ["1.0.0"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("independent-trigger", {
						packages: [a, b, c, { package: d, versioning: "independent" }],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, drift: "patch" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: d, changes: [headers] }],
						requirements: [
							{ dependent: a, dependency: d, kind: "prod", range: "1.0.0" },
						],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual(["a@1.5.3:dependencies", "d@1.0.1:changes"]);
		expect(plan.unchanged.map((entry) => `${entry.package}@${entry.version}`)).toEqual([
			"b@1.5.0",
			"c@1.5.2",
		]);
	});

	it("settles mutual dependents that bounded drift moves together", () => {
		const a = packageWith("a", ["1.5.0"]);
		const b = packageWith("b", ["2.0.0"]);
		const c = packageWith("c", ["1.0.0"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("mutual-drift", {
						packages: [a, b, c],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, drift: "minor" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: c, changes: [timeout] }],
						requirements: [
							{ dependent: a, dependency: b, kind: "prod", range: "^2.0.0" },
							{ dependent: b, dependency: a, kind: "peer", range: "~1.5.0" },
						],
					},
				),
			),
		);

		expect(versionsSummary(plan)).toEqual([
			"a@3.0.0:dependencies",
			"b@3.0.0:dependencies",
			"c@3.0.0:changes",
		]);
	});

	it("leaves ordinary ranges without edit or release intent under updateRanges: never while keeping independent and preserved/rangeless reasons", () => {
		const core = packageWith("@acme/core", ["1.0.0"]);
		const ordinary = packageWith("@acme/ordinary", ["1.0.0"]);
		const workspaceDep = packageWith("@acme/workspace", ["1.0.0"]);
		const rangelessDep = packageWith("@acme/rangeless", ["1.0.0"]);

		const planFor = (
			factory: typeof DependentsPolicy.auto | typeof DependentsPolicy.explicit,
		) =>
			success(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("never-ranges", {
							packages: [core, ordinary, workspaceDep, rangelessDep],
							definitions: { change: ProjectChange },
							versioning: { strategy: semver, mode: "independent" },
							dependents: factory({
								updateRanges: "never",
								preservedRanges: "release",
								rangeless: "release",
							}),
						}),
						{
							packages: [{ package: core, changes: [timeout] }],
							requirements: [
								{
									dependent: ordinary,
									dependency: core,
									kind: "prod",
									range: "^1.0.0",
								},
								{
									dependent: workspaceDep,
									dependency: core,
									kind: "prod",
									range: "workspace:^",
								},
								{ dependent: rangelessDep, dependency: core, kind: "prod" },
							],
						},
					),
				),
			);

		const autoPlan = planFor(DependentsPolicy.auto);
		expect(autoPlan.dependents.find((d) => d.dependent === ordinary.name)).toMatchObject({
			edit: null,
			release: null,
		});
		expect(autoPlan.dependencyUpdates).toEqual([]);
		expect(versionsSummary(autoPlan)).toEqual([
			"@acme/core@2.0.0:changes",
			"@acme/workspace@1.0.1:dependencies",
			"@acme/rangeless@1.0.1:dependencies",
		]);

		const explicitPlan = planFor(DependentsPolicy.explicit);
		expect(explicitPlan.dependents.find((d) => d.dependent === ordinary.name)).toMatchObject({
			edit: null,
			release: null,
		});
		expect(explicitPlan.dependencyUpdates).toEqual([]);
		expect(versionsSummary(explicitPlan)).toEqual(["@acme/core@2.0.0:changes"]);
		expect(
			explicitPlan.dependents.find((d) => d.dependent === workspaceDep.name)?.release?.status,
		).toBe("missing-selection");
		expect(
			explicitPlan.dependents.find((d) => d.dependent === rangelessDep.name)?.release?.status,
		).toBe("missing-selection");
	});

	it("validates targets and strips build metadata in Npm.ranges.rewrite so emitted ranges round-trip", () => {
		expect(Npm.ranges.rewrite(rangedReq("^1.0.0"), "build-002")).toBeUndefined();
		expect(Npm.ranges.rewrite(rangedReq("^1.0.0"), "v2.0.0")).toBeUndefined();
		expect(Npm.ranges.rewrite(rangedReq("^1.0.0"), "2.0.0+build.1")).toBe("^2.0.0");
		expect(Npm.ranges.rewrite(rangedReq("~1.0.0"), "2.0.0-beta.1+build.4")).toBe(
			"~2.0.0-beta.1",
		);
		expect(Npm.ranges.check(rangedReq("^2.0.0"), "2.0.0+build.1")).toBe("satisfied");
		expect(Npm.ranges.check(rangedReq("~2.0.0-beta.1"), "2.0.0-beta.1+build.4")).toBe(
			"satisfied",
		);

		// End-to-end round-trip: literal build target keeps exact package version, emits ^2.0.0,
		// and a subsequent release rewrites ^2.0.0 cleanly to ^3.0.0.
		const core = packageWith("@acme/core", ["1.0.0"]);
		const ui = packageWith("@acme/ui", ["1.0.0"]);
		const first = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("build-meta", {
						packages: [core, ui],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: core, version: "2.0.0+build.1", changes: [timeout] }],
						requirements: [
							{ dependent: ui, dependency: core, kind: "prod", range: "^1.0.0" },
						],
					},
				),
			),
		);
		expect(first.versions[0]?.version.id).toBe("2.0.0+build.1");
		expect(first.dependencyUpdates).toMatchObject([
			{ dependent: "@acme/ui", from: "^1.0.0", to: "^2.0.0", version: "2.0.0+build.1" },
		]);

		const coreV2 = packageWith("@acme/core", ["1.0.0", "2.0.0+build.1"]);
		const uiV2 = packageWith("@acme/ui", ["1.0.0", "1.0.1"]);
		const second = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("build-meta", {
						packages: [coreV2, uiV2],
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: coreV2, version: "3.0.0", changes: [timeout] }],
						requirements: [
							{ dependent: uiV2, dependency: coreV2, kind: "prod", range: "^2.0.0" },
						],
					},
				),
			),
		);
		expect(second.dependencyUpdates).toMatchObject([
			{ dependent: "@acme/ui", from: "^2.0.0", to: "^3.0.0", version: "3.0.0" },
		]);
	});

	it("reports identical RequirementConflict details and subjects regardless of edge order", () => {
		const a = packageWith("@acme/a", ["1.0.0"]);
		const b = packageWith("@acme/b", ["1.0.0"]);
		const reqs: ReadonlyArray<DependentsPolicy.Requirement> = [
			{ dependent: b, dependency: a, kind: "prod", range: "^1.0.0" },
			{
				dependent: b,
				dependency: a,
				kind: "prod",
				range: "^2.0.0",
				manifest: "left/package.json",
			},
			{
				dependent: b,
				dependency: a,
				kind: "prod",
				range: "^1.0.0",
				manifest: "right/package.json",
			},
		];
		const run = (requirements: ReadonlyArray<DependentsPolicy.Requirement>) =>
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("order-conflict", {
							packages: [a, b],
							definitions: { change: ProjectChange },
							versioning: { strategy: semver, mode: "independent" },
							dependents: DependentsPolicy.auto(),
						}),
						{ packages: [{ package: a, changes: [timeout] }], requirements },
					),
				),
			);
		const forward = run(reqs);
		const backward = run(Arr.reverse(reqs));
		expect(forward.reason).toBe("RequirementConflict");
		expect(forward.message).toBe(backward.message);
		expect(forward.subjects).toEqual(backward.subjects);
		expect(forward.subjects).toContain("left/package.json");
		expect(forward.subjects).toContain("right/package.json");
	});

	it("handles required strategy inputs and literal targets with dependent propagation", () => {
		const a = Package.make("@acme/a", {
			history: History.make({
				versions: [Version.make("1.0.0", { changes: [] })],
				migrations: [],
			}),
		});
		const b = Package.make("@acme/b", {
			history: History.make({
				versions: [Version.make("1.0.0", { changes: [] })],
				migrations: [],
			}),
		});
		const needsInput = VersionStrategy.make<
			ProjectMetadata,
			SemVerStrategy.Version,
			{ readonly tag: string }
		>({
			name: "tagged",
			scheme: SemVerStrategy.scheme,
			input: Schema.toStandardSchemaV1(Schema.Struct({ tag: Schema.String })),
			calculate: ({ participants, input }) => {
				const p = participants[0];

				if (p === undefined) return VersionStrategy.refuse("empty");

				return {
					version: SemVer.make({
						major: p.previous.major,
						minor: p.previous.minor + 1,
						patch: 0,
						prerelease: [input.tag, 0],
					}),
				};
			},
		});

		const group = ReleaseGroup.make("req-input", {
			packages: [a, { package: b, versioning: needsInput }],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" },
			dependents: DependentsPolicy.auto(),
			requirements: [{ dependent: b, dependency: a, kind: "prod", range: "^1.0.0" }],
		});

		// Omitted b pulled in by auto() fails with InvalidInput because its strategy requires input.
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(group, { packages: [{ package: a, changes: [timeout] }] }),
				),
			).reason,
		).toBe("InvalidInput");

		// Supplying { package: b, input } without changes allows auto() to pull b in cleanly.
		const supplied = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [
						{ package: a, changes: [timeout] },
						{ package: b, input: { tag: "rc" } },
					],
				}),
			),
		);
		expect(versionsSummary(supplied)).toEqual([
			"@acme/a@2.0.0:changes",
			"@acme/b@1.1.0-rc.0:dependencies",
		]);

		// Package-level literal version satisfies explicit() and overrides dependencyBump.
		const minorDep = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: "minor",
		});
		const literalPlan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("literal-dep", {
						packages: [a, b],
						definitions: { change: ProjectChange },
						versioning: { strategy: minorDep, mode: "independent" },
						dependents: DependentsPolicy.explicit(),
					}),
					{
						packages: [
							{ package: a, changes: [timeout] },
							{ package: b, version: "1.0.5" },
						],
						requirements: [
							{ dependent: b, dependency: a, kind: "prod", range: "^1.0.0" },
						],
					},
				),
			),
		);
		expect(versionsSummary(literalPlan)).toEqual([
			"@acme/a@2.0.0:changes",
			"@acme/b@1.0.5:target",
		]);
		expect(literalPlan.dependents[0]?.release?.status).toBe("included");
	});

	it.live(
		"rejects invalid policy outputs and async range/dependencyBump callbacks safely",
		() => {
			const a = packageWith("@acme/a", ["1.0.0"]);
			const b = packageWith("@acme/b", ["1.0.0"]);
			const base = {
				packages: [a, b],
				definitions: { change: ProjectChange },
				versioning: { strategy: semver, mode: "independent" as const },
			};
			const req = { dependent: b, dependency: a, kind: "prod" as const, range: "^1.0.0" };

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("bad-policy", {
								...base,
								// @ts-expect-error non-array policy output tested at runtime.
								dependents: () => "bad",
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("unreleased-dep", {
								...base,
								dependents: () => [{ dependent: a, dependency: b, kind: "prod" }],
							}),
							{ packages: [{ package: a, changes: [timeout] }] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("dup-conflict", {
								...base,
								dependents: ({ requirements }) => [
									...requirements.map((r) => ({ ...r, edit: { to: "^2.0.0" } })),
									...requirements.map((r) => ({ ...r, edit: { to: "~2.0.0" } })),
								],
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("bad-check", {
								...base,
								dependents: DependentsPolicy.auto({
									ranges: {
										// @ts-expect-error invalid check value tested at runtime.
										check: () => "maybe",
										rewrite: () => "^2.0.0",
									},
								}),
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("async-check", {
								...base,
								dependents: DependentsPolicy.auto({
									ranges: {
										// @ts-expect-error async range check tested at runtime.
										check: () => Promise.reject(new Error("async check")),
										rewrite: () => "^2.0.0",
									},
								}),
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("async-rewrite", {
								...base,
								dependents: DependentsPolicy.auto({
									ranges: {
										check: () => "unsatisfied",
										// @ts-expect-error async range rewrite tested at runtime.
										rewrite: () => Promise.reject(new Error("async rewrite")),
									},
								}),
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidPolicyResult");

			expect(
				failure(
					ReleasePlan.calculate(
						ReleaseDraft.make(
							ReleaseGroup.make("async-dep-bump", {
								packages: [a, b],
								definitions: { change: ProjectChange },
								versioning: {
									strategy: SemVerStrategy.make<ProjectMetadata>({
										bump: (change) => change.metadata.bump,
										// @ts-expect-error async dependencyBump tested at runtime.
										dependencyBump: () =>
											Promise.reject(new Error("async bump")),
									}),
									mode: "independent",
								},
								dependents: DependentsPolicy.auto(),
							}),
							{ packages: [{ package: a, changes: [timeout] }], requirements: [req] },
						),
					),
				).reason,
			).toBe("InvalidBump");

			return Effect.sleep("10 millis");
		},
	);
});

describe("strict type contracts", () => {
	it("preserves normalized nullability and injectable range types", () => {
		expectTypeOf<DependentsPolicy.Decision["release"]>().toEqualTypeOf<{
			readonly mode: "auto" | "explicit";
			readonly status: "included" | "missing-selection";
			readonly reason: string | null;
		} | null>();
		expectTypeOf<DependentsPolicy.Decision["edit"]>().toEqualTypeOf<{
			readonly from: string;
			readonly to: string;
		} | null>();
		expectTypeOf(Npm.ranges).toEqualTypeOf<DependentsPolicy.RangeHandler>();
		expectTypeOf<
			VersionStrategy.Participant<ProjectMetadata, SemVerStrategy.Version>["dependencies"]
		>().toEqualTypeOf<ReadonlyArray<VersionStrategy.DependencyReason>>();
		expectTypeOf<DependencyRecord["from"]>().toEqualTypeOf<string | undefined>();
		expectTypeOf<DependencyRecord["to"]>().toEqualTypeOf<string | undefined>();
	});
});

// Oracle 1: Transitive selection vs independent graph reachability under fixed policy.
const oracleMembers = ["p0", "p1", "p2", "p3", "p4"] as const;
const oracleExternal = "ext0";
const oracleKinds = ["prod", "peer", "optional", "dev", "build"] as const;
const releasingKinds = new Set<string>(["prod", "peer", "optional"]);

type GraphHistory = {
	readonly seeds: ReadonlyArray<number>;
	readonly privateMask: ReadonlyArray<boolean>;
	readonly edges: ReadonlyArray<{
		readonly dependent: number; // 0..4 = member, 5 = external
		readonly dependency: number; // 0..4 = member
		readonly kind: (typeof oracleKinds)[number];
	}>;
	readonly reverseInput: boolean;
};

const graphModel = (history: GraphHistory): ReadonlyArray<string> => {
	const privateByNode = new Map<string, boolean>(
		oracleMembers.map((name, index) => [name, history.privateMask[index] ?? false]),
	);
	const memberSet = new Set<string>(oracleMembers);
	const adj = new Map<string, Set<string>>();

	for (const edge of history.edges) {
		const dependent = edge.dependent < 5 ? oracleMembers[edge.dependent] : oracleExternal;
		const dependency = oracleMembers[edge.dependency];

		if (dependent === undefined || dependency === undefined) continue;

		if (
			!memberSet.has(dependent) ||
			privateByNode.get(dependent) === true ||
			!releasingKinds.has(edge.kind)
		) {
			continue;
		}

		const next = adj.get(dependency) ?? new Set<string>();
		next.add(dependent);
		adj.set(dependency, next);
	}

	const reached = new Set<string>();
	const queue: Array<string> = [];

	for (const seedIndex of history.seeds) {
		const name = oracleMembers[seedIndex];

		if (name !== undefined && !reached.has(name)) {
			reached.add(name);
			queue.push(name);
		}
	}

	while (queue.length > 0) {
		const current = queue.shift();

		if (current === undefined) continue;

		for (const next of adj.get(current) ?? []) {
			if (!reached.has(next)) {
				reached.add(next);
				queue.push(next);
			}
		}
	}

	return oracleMembers.filter((name) => reached.has(name));
};

oracleProperty({
	id: "transitive-dependent-reachability",
	law: {
		statement:
			"Under independent mode with DependentsPolicy.auto(), the released member set equals graph reachability from changed seeds across public member prod/peer/optional edges, including cycles, and is invariant to input ordering.",
		authority: "notes/release-design.md#dependency-policy",
		limits: "Five group members plus one external package, rangeless edges, uniform policy.",
	},
	histories: {
		arbitrary: fc.record({
			seeds: fc.uniqueArray(fc.integer({ min: 0, max: 4 }), { maxLength: 3 }),
			privateMask: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
			edges: fc.array(
				fc.record({
					dependent: fc.integer({ min: 0, max: 5 }),
					dependency: fc.integer({ min: 0, max: 4 }),
					kind: fc.constantFrom(...oracleKinds),
				}),
				{ maxLength: 14 },
			),
			reverseInput: fc.boolean(),
		}),
		runs: 50,
		fixedSeeds: [42, 108],
		fixed: [
			{
				name: "two-hop-chain-and-external",
				history: {
					seeds: [0],
					privateMask: [false, false, false, false, false],
					edges: [
						{ dependent: 1, dependency: 0, kind: "prod" },
						{ dependent: 2, dependency: 1, kind: "peer" },
						{ dependent: 5, dependency: 0, kind: "prod" },
						{ dependent: 3, dependency: 0, kind: "dev" },
					],
					reverseInput: false,
				},
			},
			{
				name: "cycle-with-private-node",
				history: {
					seeds: [0],
					privateMask: [false, false, true, false, false],
					edges: [
						{ dependent: 1, dependency: 0, kind: "prod" },
						{ dependent: 0, dependency: 1, kind: "prod" },
						{ dependent: 2, dependency: 1, kind: "prod" },
						{ dependent: 3, dependency: 2, kind: "prod" },
					],
					reverseInput: true,
				},
			},
		],
	},
	model: graphModel,
	driver: (history, observe) => {
		const pkgs = oracleMembers.map((name) => packageWith(name, ["1.0.0"]));
		const rawRequirements: Array<DependentsPolicy.Requirement> = history.edges.flatMap(
			(edge) => {
				const dependent =
					edge.dependent < 5 ? oracleMembers[edge.dependent] : oracleExternal;
				const dependency = oracleMembers[edge.dependency];

				if (dependent === undefined || dependency === undefined) return [];

				return {
					dependent,
					dependency,
					kind: edge.kind,
					private:
						edge.dependent < 5 ? (history.privateMask[edge.dependent] ?? false) : false,
				};
			},
		);
		const selections = history.seeds.flatMap((index) => {
			const pkg = pkgs[index];
			return pkg === undefined ? [] : [{ package: pkg, changes: [headers] }];
		});
		const orderedReqs = history.reverseInput ? Arr.reverse(rawRequirements) : rawRequirements;
		const orderedPkgs = history.reverseInput ? Arr.reverse(selections) : selections;
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("oracle", {
						packages: pkgs,
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{ packages: orderedPkgs, requirements: orderedReqs },
				),
			),
		);

		const opposite = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("oracle", {
						packages: pkgs,
						definitions: { change: ProjectChange },
						versioning: { strategy: semver, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: Arr.reverse(orderedPkgs),
						requirements: Arr.reverse(orderedReqs),
					},
				),
			),
		);
		const sameOrder =
			JSON.stringify(opposite.versions.map((v) => [v.package, v.version.id, v.reason])) ===
				JSON.stringify(plan.versions.map((v) => [v.package, v.version.id, v.reason])) &&
			JSON.stringify(opposite.dependents) === JSON.stringify(plan.dependents);

		observe("released", {
			members: plan.versions.map((entry) => entry.package),
			orderInvariant: sameOrder,
		});
	},
	check: (_, trace, expected) =>
		differs("released", "reachability", trace[0]?.value, {
			members: expected,
			orderInvariant: true,
		}) ?? pass,
	calibrations: [
		{
			name: "drop second transitive hop",
			law: "reachability",
			history: { fixed: "two-hop-chain-and-external" },
			corrupt: () => [
				{ checkpoint: "released", value: { members: ["p0", "p1"], orderInvariant: true } },
			],
		},
		{
			name: "leak external dependent into release",
			law: "reachability",
			history: { fixed: "two-hop-chain-and-external" },
			corrupt: () => [
				{
					checkpoint: "released",
					value: { members: ["p0", "p1", "p2", "ext0"], orderInvariant: true },
				},
			],
		},
		{
			name: "release dev dependent",
			law: "reachability",
			history: { fixed: "two-hop-chain-and-external" },
			corrupt: () => [
				{
					checkpoint: "released",
					value: { members: ["p0", "p1", "p2", "p3"], orderInvariant: true },
				},
			],
		},
		{
			name: "depend on input order",
			law: "reachability",
			history: { fixed: "two-hop-chain-and-external" },
			corrupt: () => [
				{
					checkpoint: "released",
					value: { members: ["p0", "p1", "p2"], orderInvariant: false },
				},
			],
		},
	],
});

// Oracle 2: Strongest bump fixed point across authored changes and dependency bumps.
const bumpRank = { none: 0, patch: 1, minor: 2, major: 3 } as const;
type BumpChoice = keyof typeof bumpRank;
const bumpVersion = (rank: number) =>
	rank === 3 ? "2.0.0" : rank === 2 ? "1.1.0" : rank === 1 ? "1.0.1" : undefined;

const changeForBump = (choice: BumpChoice) =>
	choice === "major"
		? [timeout]
		: choice === "minor"
			? [retries]
			: choice === "patch"
				? [headers]
				: [];

type EscalationHistory = {
	readonly authored: ReadonlyArray<BumpChoice>;
	readonly depBumpByKind: {
		readonly prod: "patch" | "minor" | "major";
		readonly peer: "patch" | "minor" | "major";
	};
	readonly edges: ReadonlyArray<{
		readonly dependent: number;
		readonly dependency: number;
		readonly kind: "prod" | "peer";
	}>;
};

const escalationModel = (history: EscalationHistory): ReadonlyArray<string> => {
	const ranks = history.authored.map((choice) => bumpRank[choice]);

	for (let changed = true; changed;) {
		changed = false;

		for (const edge of history.edges) {
			if ((ranks[edge.dependency] ?? 0) === 0) continue;

			const incoming = bumpRank[history.depBumpByKind[edge.kind]];
			const current = ranks[edge.dependent] ?? 0;

			if (incoming > current) {
				ranks[edge.dependent] = incoming;
				changed = true;
			}
		}
	}

	return ranks.flatMap((rank, index) => {
		const version = bumpVersion(rank);
		return version === undefined ? [] : [`p${index}@${version}`];
	});
};

oracleProperty({
	id: "strongest-dependency-bump-fixed-point",
	law: {
		statement:
			"Each released independent SemVer member receives the strongest bump among its authored change and all applicable dependency reasons, recomputed from original versions until stable.",
		authority: "notes/release-design.md#dependency-policy",
		limits: "Four independent packages starting at 1.0.0 with prod/peer rangeless edges.",
	},
	histories: {
		arbitrary: fc.record({
			authored: fc.array(fc.constantFrom<BumpChoice>("none", "patch", "minor", "major"), {
				minLength: 4,
				maxLength: 4,
			}),
			depBumpByKind: fc.record({
				prod: fc.constantFrom<"patch" | "minor" | "major">("patch", "minor", "major"),
				peer: fc.constantFrom<"patch" | "minor" | "major">("patch", "minor", "major"),
			}),
			edges: fc.array(
				fc.record({
					dependent: fc.integer({ min: 0, max: 3 }),
					dependency: fc.integer({ min: 0, max: 3 }),
					kind: fc.constantFrom<"prod" | "peer">("prod", "peer"),
				}),
				{ maxLength: 8 },
			),
		}),
		runs: 40,
		fixedSeeds: [7],
		fixed: [
			{
				name: "selected-member-escalated-by-peer",
				history: {
					authored: ["patch", "patch", "none", "none"],
					depBumpByKind: { prod: "patch", peer: "major" },
					edges: [{ dependent: 1, dependency: 0, kind: "peer" }],
				},
			},
			{
				name: "cyclic-escalation-back-to-seed",
				history: {
					authored: ["patch", "none", "none", "none"],
					depBumpByKind: { prod: "patch", peer: "major" },
					edges: [
						{ dependent: 1, dependency: 0, kind: "prod" },
						{ dependent: 2, dependency: 1, kind: "peer" },
						{ dependent: 0, dependency: 2, kind: "peer" },
					],
				},
			},
		],
	},
	model: escalationModel,
	driver: (history, observe) => {
		const pkgs = [0, 1, 2, 3].map((i) => packageWith(`p${i}`, ["1.0.0"]));
		const strategy = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: (dep) =>
				dep.kind === "peer" ? history.depBumpByKind.peer : history.depBumpByKind.prod,
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("escalation", {
						packages: pkgs,
						definitions: { change: ProjectChange },
						versioning: { strategy, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: pkgs.flatMap((pkg, index) => {
							const changes = changeForBump(history.authored[index] ?? "none");
							return changes.length > 0 ? [{ package: pkg, changes }] : [];
						}),
						requirements: history.edges.map((edge) => ({
							dependent: `p${edge.dependent}`,
							dependency: `p${edge.dependency}`,
							kind: edge.kind,
						})),
					},
				),
			),
		);
		observe(
			"versions",
			plan.versions.map((entry) => `${entry.package}@${entry.version.id}`),
		);
	},
	check: (_, trace, expected) =>
		differs("versions", "strongest-bump", trace[0]?.value, expected) ?? pass,
	calibrations: [
		{
			name: "ignore peer dependency escalation on selected member",
			law: "strongest-bump",
			history: { fixed: "selected-member-escalated-by-peer" },
			corrupt: () => [{ checkpoint: "versions", value: ["p0@1.0.1", "p1@1.0.1"] }],
		},
		{
			name: "fail to recompute seed when cycle returns stronger peer bump",
			law: "strongest-bump",
			history: { fixed: "cyclic-escalation-back-to-seed" },
			corrupt: () => [
				{ checkpoint: "versions", value: ["p0@1.0.1", "p1@1.0.1", "p2@2.0.0"] },
			],
		},
	],
});

// Oracle 3: Multi-pass ranged escalation where Pass 0 satisfies ^1.0.0 and a later pass breaks it.
type RangedHistory = {
	readonly authored: ReadonlyArray<BumpChoice>;
	readonly edges: ReadonlyArray<{
		readonly dependent: number;
		readonly dependency: number;
		readonly kind: "prod" | "peer";
		readonly range: "1.0.0" | "~1.0.0" | "^1.0.0";
	}>;
};

const rangedModel = (history: RangedHistory): ReadonlyArray<string> => {
	const ranks = history.authored.map((choice) => bumpRank[choice]);

	for (let changed = true; changed;) {
		changed = false;

		for (const edge of history.edges) {
			const depRank = ranks[edge.dependency] ?? 0;

			if (depRank === 0) continue;

			const breaks =
				edge.range === "1.0.0"
					? true
					: edge.range === "~1.0.0"
						? depRank >= 2
						: depRank >= 3;

			if (!breaks) continue;

			const incoming = edge.kind === "peer" ? 3 : 1;
			const current = ranks[edge.dependent] ?? 0;

			if (incoming > current) {
				ranks[edge.dependent] = incoming;
				changed = true;
			}
		}
	}

	return ranks.flatMap((rank, index) => {
		const version = bumpVersion(rank);
		return version === undefined ? [] : [`p${index}@${version}`];
	});
};

oracleProperty({
	id: "ranged-multi-pass-escalation",
	law: {
		statement:
			"A range satisfied on Pass 0 (such as ^1.0.0 with 1.0.1) still triggers a dependent release and range rewrite when a later pass escalates the dependency to 2.0.0.",
		authority: "notes/release-design.md#dependency-policy",
		limits: "Four independent SemVer packages at 1.0.0 with exact, tilde, and caret ranges.",
	},
	histories: {
		arbitrary: fc.record({
			authored: fc.array(fc.constantFrom<BumpChoice>("none", "patch", "minor", "major"), {
				minLength: 4,
				maxLength: 4,
			}),
			edges: fc.array(
				fc.record({
					dependent: fc.integer({ min: 0, max: 3 }),
					dependency: fc.integer({ min: 0, max: 3 }),
					kind: fc.constantFrom<"prod" | "peer">("prod", "peer"),
					range: fc.constantFrom<"1.0.0" | "~1.0.0" | "^1.0.0">(
						"1.0.0",
						"~1.0.0",
						"^1.0.0",
					),
				}),
				{ maxLength: 8 },
			),
		}),
		runs: 40,
		fixedSeeds: [19],
		fixed: [
			{
				name: "caret-broken-after-late-peer-escalation",
				history: {
					authored: ["patch", "none", "none", "none"],
					edges: [
						{ dependent: 1, dependency: 0, kind: "peer", range: "1.0.0" },
						{ dependent: 2, dependency: 1, kind: "prod", range: "^1.0.0" },
						{ dependent: 0, dependency: 1, kind: "peer", range: "^1.0.0" },
						{ dependent: 3, dependency: 0, kind: "prod", range: "^1.0.0" },
					],
				},
			},
		],
	},
	resolve: (history) => {
		const unique = new Map<string, RangedHistory["edges"][number]>();

		for (const edge of history.edges) {
			const key = `${edge.dependent}:${edge.kind}:${edge.dependency}`;

			if (!unique.has(key)) unique.set(key, edge);
		}

		return { ...history, edges: [...unique.values()] };
	},
	model: rangedModel,
	driver: (history, observe) => {
		const pkgs = [0, 1, 2, 3].map((i) => packageWith(`p${i}`, ["1.0.0"]));
		const strategy = SemVerStrategy.make<ProjectMetadata>({
			bump: (change) => change.metadata.bump,
			dependencyBump: (dep) => (dep.kind === "peer" ? "major" : "patch"),
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("ranged-escalation", {
						packages: pkgs,
						definitions: { change: ProjectChange },
						versioning: { strategy, mode: "independent" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: pkgs.flatMap((pkg, index) => {
							const changes = changeForBump(history.authored[index] ?? "none");
							return changes.length > 0 ? [{ package: pkg, changes }] : [];
						}),
						requirements: history.edges.map((edge) => ({
							dependent: `p${edge.dependent}`,
							dependency: `p${edge.dependency}`,
							kind: edge.kind,
							range: edge.range,
						})),
					},
				),
			),
		);
		observe(
			"versions",
			plan.versions.map((entry) => `${entry.package}@${entry.version.id}`),
		);
	},
	check: (_, trace, expected) =>
		differs("versions", "ranged-escalation", trace[0]?.value, expected) ?? pass,
	calibrations: [
		{
			name: "miss caret dependent after late escalation to 2.0.0",
			law: "ranged-escalation",
			history: { fixed: "caret-broken-after-late-peer-escalation" },
			corrupt: () => [
				{ checkpoint: "versions", value: ["p0@2.0.0", "p1@2.0.0", "p2@1.0.1"] },
			],
		},
	],
});
