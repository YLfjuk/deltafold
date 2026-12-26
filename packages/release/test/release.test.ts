import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Result, SemVer } from "effect";

import {
	DependentsPolicy,
	heads,
	ReleaseDraft,
	ReleaseGroup,
	ReleasePlan,
	VersionStrategy,
	SemVerStrategy,
} from "@deltafold/release";
import type { PlanError } from "@deltafold/release";
import { Change, History, Package, Version } from "deltafold";
import {
	advance,
	headers,
	member,
	packageWith,
	ProjectChange,
	retries,
	timeout,
} from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const widgets = packageWith("@acme/widgets", ["1.5.0", "1.5.2"]);
const react = packageWith("@acme/widgets-react", ["1.4.0"]);
const tools = packageWith("@acme/tools", ["0.3.0"]);

const semver = SemVerStrategy.make({
	bump: (change: Change.Change<{ readonly bump: "major" | "minor" | "patch" }>) =>
		change.metadata.bump,
});

const group = ReleaseGroup.make("widgets", {
	packages: [member(widgets), member(react), { ...member(tools), versioning: semver }],
	definitions: { change: ProjectChange },
	versioning: { strategy: semver },
});

const success = <A>(result: Result.Result<A, PlanError>): A => {
	if (Result.isFailure(result))
		throw new Error(`${result.failure.reason}: ${result.failure.message}`);

	return result.success;
};

const failure = <A>(result: Result.Result<A, PlanError>): PlanError => {
	if (Result.isSuccess(result)) throw new Error("expected a planning failure");

	return result.failure;
};

const summary = (plan: ReleasePlan.ReleasePlan) =>
	plan.versions.map(
		(planned) => `${planned.package}@${planned.version.id}<${planned.version.previous?.id}`,
	);

const selectBaseline = (baseline: ReleaseGroup.Baseline) =>
	ReleasePlan.calculate(
		ReleaseDraft.make(
			ReleaseGroup.make("widgets", {
				...group.config,
				versioning: { strategy: semver, baseline },
			}),
			{
				packages: [
					{ package: widgets, previous: "1.5.2", changes: [headers] },
					{ package: react, previous: "1.4.0", changes: [] },
					{ package: tools, previous: "0.3.0", changes: [] },
				],
			},
		),
	);

describe("group planning", () => {
	it("plans in registration order and includes an omitted dependent without file paths", () => {
		const config = {
			packages: [widgets, react, tools],
			definitions: { change: ProjectChange },
			versioning: {
				drift: "any" as const,
				strategy: SemVerStrategy.make<ProjectMetadata>({
					bump: (change) => change.metadata.bump,
				}),
			},
			dependents: DependentsPolicy.auto(),
		};
		const input = {
			requirements: [
				{
					dependency: widgets.name,
					dependent: react.name,
					kind: "prod" as const,
					range: "^1.5.0",
					private: false,
				},
			],
			packages: [
				{ package: tools, changes: [headers] },
				{ package: widgets, changes: [timeout] },
			],
		} as const;
		const plan = success(
			ReleasePlan.calculate(ReleaseDraft.make(ReleaseGroup.make("widgets", config), input)),
		);
		expect(summary(plan)).toEqual([
			"@acme/widgets@2.0.0<1.5.2",
			"@acme/widgets-react@1.4.1<1.4.0",
			"@acme/tools@2.0.0<0.3.0",
		]);
		expect(plan.files.size).toBe(0);
		expect(plan.dependencyUpdates).toMatchObject([{ dependent: react.name, to: "^2.0.0" }]);
		const reordered = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(ReleaseGroup.make("widgets", config), {
					...input,
					packages: [input.packages[1], input.packages[0]],
				}),
			),
		);
		expect(reordered.versions).toEqual(plan.versions);
	});

	it("aligns unchanged members to the shared version and keeps each package's own ancestry", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [
						{ package: widgets, previous: "1.5.2", changes: [retries] },
						{ package: react, previous: "1.4.0", changes: [] },
						{ package: tools, previous: "0.3.0", changes: [] },
					],
				}),
			),
		);

		expect(summary(plan)).toEqual([
			"@acme/widgets@1.6.0<1.5.2",
			"@acme/widgets-react@1.6.0<1.4.0",
		]);
		expect(plan.unchanged).toEqual([
			{
				package: "@acme/tools",
				version: "0.3.0",
				reason: "no-changes",
				previousFrom: "stated",
			},
		]);
	});

	it("lets unchanged members drift when the group allows it", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("widgets", {
						...group.config,
						versioning: { strategy: semver, drift: "any" },
					}),
					{
						packages: [
							{ package: widgets, previous: "1.5.2", changes: [headers] },
							{ package: react, previous: "1.4.0", changes: [] },
							{ package: tools, previous: "0.3.0", changes: [] },
						],
					},
				),
			),
		);

		expect(summary(plan)).toEqual(["@acme/widgets@1.5.3<1.5.2"]);
		expect(plan.unchanged.map((entry) => entry.reason)).toEqual(["drift", "no-changes"]);
	});

	it("keeps per-package overrides out of the shared calculation", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [
						{ package: widgets, previous: "1.5.2", changes: [timeout] },
						{ package: react, previous: "1.4.0", changes: [headers] },
						{ package: tools, previous: "0.3.0", changes: [headers] },
					],
				}),
			),
		);

		expect(summary(plan)).toEqual([
			"@acme/widgets@2.0.0<1.5.2",
			"@acme/widgets-react@2.0.0<1.4.0",
			"@acme/tools@0.3.1<0.3.0",
		]);
		expect(plan.versions.map((planned) => planned.source)).toEqual([
			"shared",
			"shared",
			"override",
		]);
	});

	it("accepts literal targets at the root and per package, replacing configured settings", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					version: "3.0.0",
					packages: [
						{ package: widgets, previous: "1.5.2", changes: [retries] },
						{ package: react, previous: "1.4.0", changes: [] },
						{ package: tools, previous: "0.3.0", changes: [], version: "1.0.0" },
					],
				}),
			),
		);

		expect(summary(plan)).toEqual([
			"@acme/widgets@3.0.0<1.5.2",
			"@acme/widgets-react@3.0.0<1.4.0",
			"@acme/tools@1.0.0<0.3.0",
		]);
	});

	it("applies baseline policies and rejects downgrades", () => {
		expect(failure(selectBaseline("require-matching")).reason).toBe("BaselineMismatch");
		expect(summary(success(selectBaseline({ version: "1.9.0" })))).toEqual([
			"@acme/widgets@1.9.1<1.5.2",
			"@acme/widgets-react@1.9.1<1.4.0",
		]);
		const downgrade = failure(selectBaseline({ version: "1.4.0" }));

		expect(downgrade).toMatchObject({ reason: "Downgrade", subjects: ["@acme/widgets"] });
	});

	it("bounds the group and refuses unknown ancestry", () => {
		const outsider = packageWith("@acme/outsider", ["1.0.0"]);
		const base = [
			{ package: widgets, previous: "1.5.2", changes: [retries] },
			{ package: react, previous: "1.4.0", changes: [] },
			{ package: tools, previous: "0.3.0", changes: [] },
		] as const;

		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(group, {
						packages: [...base, { package: outsider, previous: "1.0.0", changes: [] }],
					}),
				),
			).reason,
		).toBe("OutsideGroup");
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(group, {
						packages: [{ ...base[0], previous: "1.5.1" }, base[1], base[2]],
					}),
				),
			),
		).toMatchObject({ reason: "UnknownPrevious", subjects: ["@acme/widgets", "1.5.1"] });
		expect(() =>
			ReleaseGroup.make(" ", {
				packages: [],
				definitions: { change: ProjectChange },
				versioning: { strategy: semver },
			}),
		).toThrow("stable identifier");
	});

	it("keeps the group on the draft and the plan", () => {
		const draft = ReleaseDraft.make(group, {
			packages: [{ package: widgets, changes: [retries] }],
		});
		const plan = success(ReleasePlan.calculate(draft));
		expect(group._tag).toBe("ReleaseGroup");
		expect(draft._tag).toBe("ReleaseDraft");
		expect(draft.group).toBe(group);
		expect(plan._tag).toBe("ReleasePlan");
		expect(plan.group).toBe(group);
		expect(plan.group.id).toBe("widgets");
	});

	it("reports no work when no package has changes", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [
						{ package: widgets, previous: "1.5.2", changes: [] },
						{ package: react, previous: "1.4.0", changes: [] },
						{ package: tools, previous: "0.3.0", changes: [] },
					],
				}),
			),
		);

		expect(plan.versions).toEqual([]);
		expect(plan.unchanged).toHaveLength(3);
	});
});

type Impact = { readonly impact: "breaking" | "feature" | "fix" };
const TeamChange = Change.define<Impact>();
const breaking = TeamChange.make("drop-node-18", { impact: "breaking" })`Drop Node.js 18.`;
const app = packageWith("@acme/app", ["4.1.0"]);
const calendar = VersionStrategy.make<Impact, SemVerStrategy.Version>({
	name: "calendar",
	scheme: SemVerStrategy.scheme,
	calculate: ({ participants }) => ({
		version: SemVer.make({ major: 2026, minor: participants.length, patch: 0 }),
	}),
});
const asynchronous = VersionStrategy.make<Impact, SemVerStrategy.Version>({
	name: "asynchronous",
	scheme: SemVerStrategy.scheme,
	// @ts-expect-error strategies are synchronous.
	calculate: async () => ({ version: SemVer.parseUnsafe("5.0.0") }),
});

const plain = () => ({ version: SemVer.parseUnsafe("5.0.0") });
const strategyThat = (calculate: () => never) =>
	ReleasePlan.calculate(
		ReleaseDraft.make(
			ReleaseGroup.make("app", {
				packages: [member(app)],
				definitions: { change: TeamChange },
				versioning: {
					strategy: VersionStrategy.make<Impact, SemVerStrategy.Version>({
						name: "picky",
						scheme: SemVerStrategy.scheme,
						calculate,
					}),
				},
			}),
			{ packages: [{ package: app, changes: [breaking] }] },
		),
	);

describe("custom factories and strategies", () => {
	it("passes the factory's metadata type to strategies", () => {
		const custom = ReleaseGroup.make("app", {
			packages: [member(app)],
			definitions: { change: TeamChange },
			versioning: {
				strategy: SemVerStrategy.make({
					bump: (change) => {
						expectTypeOf(change.metadata).toEqualTypeOf<Impact>();

						return change.metadata.impact === "breaking"
							? "major"
							: change.metadata.impact === "feature"
								? "minor"
								: "patch";
					},
				}),
			},
		});

		expect(
			summary(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(custom, {
							packages: [{ package: app, previous: "4.1.0", changes: [breaking] }],
						}),
					),
				),
			),
		).toEqual(["@acme/app@5.0.0<4.1.0"]);
		// @ts-expect-error changes from another factory have a different metadata type.
		ReleaseDraft.make(custom, { packages: [{ package: app, changes: [retries] }] });
	});

	it("accepts any synchronous strategy and rejects asynchronous results", () => {
		const custom = ReleaseGroup.make("app", {
			packages: [member(app)],
			definitions: { change: TeamChange },
			versioning: { strategy: calendar },
		});
		expect(
			summary(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(custom, {
							packages: [{ package: app, previous: "4.1.0", changes: [breaking] }],
						}),
					),
				),
			),
		).toEqual(["@acme/app@2026.1.0<4.1.0"]);

		const rejected = ReleaseGroup.make("app", {
			packages: [member(app)],
			definitions: { change: TeamChange },
			versioning: { strategy: asynchronous },
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(rejected, {
						packages: [{ package: app, previous: "4.1.0", changes: [breaking] }],
					}),
				),
			).reason,
		).toBe("InvalidStrategyResult");
	});

	it.live("handles rejected asynchronous strategies and policies before refusing them", () => {
		const rejecting = VersionStrategy.make<Impact, SemVerStrategy.Version>({
			name: "rejecting",
			scheme: SemVerStrategy.scheme,
			// @ts-expect-error strategies are synchronous.
			calculate: () => Promise.reject(new Error("strategy failed")),
		});
		const byStrategy = ReleasePlan.calculate(
			ReleaseDraft.make(
				ReleaseGroup.make("app", {
					packages: [member(app)],
					definitions: { change: TeamChange },
					versioning: { strategy: rejecting },
				}),
				{ packages: [{ package: app, previous: "4.1.0", changes: [breaking] }] },
			),
		);
		expect(failure(byStrategy).reason).toBe("InvalidStrategyResult");

		const byPolicy = ReleasePlan.calculate(
			ReleaseDraft.make(
				ReleaseGroup.make("app", {
					packages: [member(app)],
					definitions: { change: TeamChange },
					versioning: { strategy: calendar },
					// @ts-expect-error dependents policies are synchronous.
					dependents: () => Promise.reject(new Error("policy failed")),
				}),
				{ packages: [{ package: app, previous: "4.1.0", changes: [breaking] }] },
			),
		);
		expect(failure(byPolicy).reason).toBe("InvalidPolicyResult");

		// An unhandled rejection would surface after the refusal and fail the run.
		return Effect.sleep("10 millis");
	});

	it("refuses plain functions, reports refusals, and wraps foreign throws", () => {
		expect(() =>
			ReleaseGroup.make("app", {
				packages: [member(app)],
				definitions: { change: TeamChange },
				// @ts-expect-error a plain function is not a strategy.
				versioning: { strategy: plain },
			}),
		).toThrow("not a version strategy");

		expect(
			failure(strategyThat(() => VersionStrategy.refuse("not today", ["@acme/app"]))),
		).toMatchObject({
			reason: "StrategyRefused",
			message: "picky: not today",
			subjects: ["picky", "@acme/app"],
		});
		expect(
			failure(
				strategyThat(() => {
					throw new TypeError("boom");
				}),
			),
		).toMatchObject({ reason: "InvalidStrategyResult", subjects: ["picky"] });
	});

	it("does not accept a prerelease choice on the group", () => {
		expect(() =>
			ReleaseGroup.make("app", {
				packages: [member(app)],
				definitions: { change: TeamChange },
				versioning: { strategy: calendar },
				// @ts-expect-error pre is a per-plan choice.
				input: { pre: { tag: "beta", continue: false } },
			}),
		).toThrow("per-plan");
	});

	it("takes literal targets only as plan input", () => {
		expect(() =>
			ReleaseGroup.make("app", {
				packages: [member(app)],
				definitions: { change: TeamChange },
				// @ts-expect-error a fixed version would apply to every release of the group.
				versioning: { strategy: "5.0.0" },
			}),
		).toThrow("not a version strategy");
		expect(() =>
			ReleaseGroup.make("app", {
				packages: [
					{
						...member(app),
						// @ts-expect-error per-package group settings are strategies too.
						versioning: "5.0.0",
					},
				],
				definitions: { change: TeamChange },
				versioning: { strategy: calendar },
			}),
		).toThrow("not a version strategy");
		const custom = ReleaseGroup.make("app", {
			packages: [member(app)],
			definitions: { change: TeamChange },
			versioning: { strategy: calendar },
		});
		expect(
			summary(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(custom, {
							packages: [
								{
									package: app,
									previous: "4.1.0",
									changes: [breaking],
									version: "5.0.0",
								},
							],
						}),
					),
				),
			),
		).toEqual(["@acme/app@5.0.0<4.1.0"]);
	});
});

describe("prerelease lines", () => {
	const strategy = SemVerStrategy.make({
		bump: (change: Change.Change<{ readonly bump: "major" | "minor" | "patch" }>) =>
			change.metadata.bump,
	});
	const lineGroup = (pkg: ReturnType<typeof packageWith>) =>
		ReleaseGroup.make("solo", {
			packages: [member(pkg)],
			definitions: { change: ProjectChange },
			versioning: { strategy },
		});

	it("starts, continues, elevates, and changes tags", () => {
		let pkg = packageWith("@acme/solo", ["1.5.2"]);
		let previous = "1.5.2";
		let line: SemVerStrategy.Line | undefined;
		const step = (
			changes: ReadonlyArray<
				Change.Change<{
					readonly bump: "major" | "minor" | "patch";
					readonly area: "api" | "docs";
				}>
			>,
			pre: SemVerStrategy.Pre,
		) => {
			const plan = success(
				ReleasePlan.calculate(
					ReleaseDraft.make(lineGroup(pkg), {
						packages: [{ package: pkg, previous, changes }],
						input: { pre },
					}),
				),
			);
			const [planned] = plan.versions;

			if (planned === undefined) throw new Error("expected a version");

			pkg = advance(pkg, planned);
			previous = planned.version.id;
			line = planned.details?.line;

			return previous;
		};

		expect(step([headers], { tag: "beta", continue: false })).toBe("1.5.3-beta.0");
		expect(step([headers], { tag: "beta", continue: true })).toBe("1.5.3-beta.1");
		expect(step([timeout], { tag: "beta", continue: true })).toBe("2.0.0-beta.0");
		expect(step([headers], { tag: "beta", continue: true })).toBe("2.0.0-beta.1");
		expect(line && SemVerStrategy.encodeLine(line)).toEqual({
			baseline: "1.5.2",
			target: "2.0.0",
			tag: "beta",
			counter: 1,
		});
		expect(step([headers], { tag: "rc", continue: true })).toBe("2.0.0-rc.0");
		expect(
			pkg.history.versions.map((version) => `${version.id}<${version.previous?.id}`),
		).toEqual([
			"1.5.2<undefined",
			"1.5.3-beta.0<1.5.2",
			"1.5.3-beta.1<1.5.3-beta.0",
			"2.0.0-beta.0<1.5.3-beta.1",
			"2.0.0-beta.1<2.0.0-beta.0",
			"2.0.0-rc.0<2.0.0-beta.1",
		]);
		expect(() => step([headers], { tag: "alpha", continue: true })).toThrow("downgrade");
	});

	it("refuses continuation from a stable version", () => {
		const stable = packageWith("@acme/solo", ["1.5.2"]);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(lineGroup(stable), {
						packages: [{ package: stable, previous: "1.5.2", changes: [headers] }],
						input: { pre: { tag: "beta", continue: true } },
					}),
				),
			).reason,
		).toBe("PrereleaseContext");
	});

	it("treats a target with pre as the line's stable target", () => {
		let pkg = packageWith("@acme/solo", ["1.5.2"]);
		let previous = "1.5.2";
		let line: SemVerStrategy.Line | undefined;
		const step = (options: {
			readonly input?: SemVerStrategy.Input;
			readonly changes: ReadonlyArray<Change.Change<ProjectMetadata>>;
		}) => {
			const planned = success(
				ReleasePlan.calculate(
					ReleaseDraft.make(lineGroup(pkg), {
						...(options.input === undefined ? {} : { input: options.input }),
						packages: [{ package: pkg, previous, changes: options.changes }],
					}),
				),
			).versions[0];

			if (planned === undefined) throw new Error("expected a version");

			pkg = advance(pkg, planned);
			previous = planned.version.id;
			line = planned.details?.line;

			return previous;
		};

		expect(
			step({
				input: { pre: { tag: "beta", continue: false }, target: "3.0.0" },
				changes: [retries],
			}),
		).toBe("3.0.0-beta.0");
		expect(line && SemVerStrategy.encodeLine(line)).toEqual({
			baseline: "1.5.2",
			target: "3.0.0",
			tag: "beta",
			counter: 0,
		});
		// The calculated target would be 2.0.0; continuing keeps the line's 3.0.0.
		expect(step({ input: { pre: { tag: "beta", continue: true } }, changes: [headers] })).toBe(
			"3.0.0-beta.1",
		);
		expect(step({ changes: [retries, headers] })).toBe("3.0.0");
	});

	it("refuses prerelease targets with pre and targets below the line", () => {
		const pre = packageWith("@acme/solo", ["1.5.2", "3.0.0-beta.1"]);
		const plan = (target: string) =>
			ReleasePlan.calculate(
				ReleaseDraft.make(lineGroup(pre), {
					input: { pre: { tag: "beta", continue: true }, target },
					packages: [{ package: pre, previous: "3.0.0-beta.1", changes: [headers] }],
				}),
			);

		expect(failure(plan("3.0.0-beta.4")).reason).toBe("PrereleaseTarget");
		expect(failure(plan("2.0.0")).reason).toBe("Downgrade");
	});

	it("requires the full pre object", () => {
		const stable = packageWith("@acme/solo", ["1.5.2"]);
		const missingContinue = ReleasePlan.calculate(
			ReleaseDraft.make(lineGroup(stable), {
				packages: [{ package: stable, previous: "1.5.2", changes: [headers] }],
				// @ts-expect-error continue is required.
				input: { pre: { tag: "beta" } },
			}),
		);
		const shortcut = ReleasePlan.calculate(
			ReleaseDraft.make(lineGroup(stable), {
				packages: [{ package: stable, previous: "1.5.2", changes: [headers] }],
				// @ts-expect-error there is no boolean shortcut.
				input: { pre: true },
			}),
		);

		expect(failure(missingContinue).reason).toBe("InvalidInput");
		expect(failure(shortcut).reason).toBe("InvalidInput");
	});
});

const requirement = (
	dependent: string,
	dependency: string,
	range: string,
	options: {
		readonly kind?: DependentsPolicy.DependencyKind;
		readonly private?: boolean;
	} = {},
): DependentsPolicy.Requirement => ({
	dependency,
	dependent,
	kind: options.kind ?? "peer",
	range,
	manifest: `packages/${dependent.replace("@acme/", "")}/package.json`,
	private: options.private ?? false,
});

const decisionsOf = (plan: ReleasePlan.ReleasePlan) =>
	plan.dependents.map((decision) => ({
		dependent: decision.dependent,
		dependency: decision.dependency,
		kind: decision.kind,
		external: decision.external,
		edit: decision.edit,
		release: decision.release,
	}));

describe("dependents", () => {
	it("keeps the shared prerelease line when its only prerelease needs a range edit", () => {
		const a = packageWith("a", ["1.0.0"]);
		const b = packageWith("b", ["1.0.0", "2.0.0-beta.1"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("pair", {
						definitions: { change: ProjectChange },
						packages: [a, b],
						versioning: { strategy: semver, drift: "any" },
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [{ package: a, changes: [headers] }],
						requirements: [requirement("b", "a", "1.0.0")],
					},
				),
			),
		);

		expect(summary(plan)).toEqual(["a@2.0.0<1.0.0", "b@2.0.0<2.0.0-beta.1"]);
		expect(plan.versions[0]?.version.previous).toBe(a.history.versions[0]);
		expect(plan.versions[1]?.version.previous).toBe(b.history.versions[1]);
		expect(plan.versions[1]).toMatchObject({
			reason: "dependencies",
			dependencies: [{ dependency: "a", kind: "peer", from: "1.0.0", to: "2.0.0" }],
		});
	});

	const drifting = ReleaseGroup.make("widgets", {
		...group.config,
		versioning: { strategy: semver, drift: "any" },
	});

	const planWith = (input: {
		readonly widgetChanges: ReadonlyArray<Change.Change<ProjectMetadata>>;
		readonly requirements: ReadonlyArray<DependentsPolicy.Requirement>;
		readonly dependents: DependentsPolicy.Policy;
		readonly version?: string;
		readonly align?: boolean;
	}) =>
		ReleasePlan.calculate(
			ReleaseDraft.make(input.align ? group : drifting, {
				dependents: input.dependents,
				version: input.version,
				requirements: input.requirements,
				packages: [
					{ package: widgets, previous: "1.5.2", changes: input.widgetChanges },
					{ package: react, previous: "1.4.0", changes: [] },
					{ package: tools, previous: "0.3.0", changes: [] },
				],
			}),
		);

	it("releases dependents whose ranges break, through every hop, as patch intent", () => {
		const plan = success(
			planWith({
				widgetChanges: [timeout],
				dependents: DependentsPolicy.auto(),
				requirements: [
					requirement("@acme/widgets-react", "@acme/widgets", "^1.5.0"),
					requirement("@acme/tools", "@acme/widgets-react", "1.4.0", {
						kind: "prod",
					}),
					requirement("@acme/docs-site", "@acme/widgets", "^1.5.0", { private: true }),
				],
			}),
		);

		expect(summary(plan)).toEqual([
			"@acme/widgets@2.0.0<1.5.2",
			"@acme/widgets-react@1.4.1<1.4.0",
			"@acme/tools@0.3.1<0.3.0",
		]);
		expect(plan.versions.map((planned) => planned.reason)).toEqual([
			"changes",
			"dependencies",
			"dependencies",
		]);
		expect(plan.versions[1]?.version.changes).toEqual([]);
		expect(plan.versions[1]?.dependencies).toMatchObject([
			{
				dependency: "@acme/widgets",
				kind: "peer",
				from: "^1.5.0",
				to: "^2.0.0",
				version: "2.0.0",
			},
		]);
		expect(plan.dependencyUpdates.map((update) => `${update.dependent}:${update.to}`)).toEqual([
			"@acme/tools:1.4.1",
			"@acme/widgets-react:^2.0.0",
		]);
		expect(decisionsOf(plan)).toEqual([
			{
				dependent: "@acme/docs-site",
				dependency: "@acme/widgets",
				kind: "peer",
				external: true,
				edit: null,
				release: null,
			},
			{
				dependent: "@acme/tools",
				dependency: "@acme/widgets-react",
				kind: "prod",
				external: false,
				edit: { from: "1.4.0", to: "1.4.1" },
				release: { mode: "auto", status: "included", reason: "range-edit" },
			},
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: { from: "^1.5.0", to: "^2.0.0" },
				release: { mode: "auto", status: "included", reason: "range-edit" },
			},
		]);
	});

	it("aligns a dependency-only release to the shared version", () => {
		const plan = success(
			planWith({
				widgetChanges: [timeout],
				align: true,
				dependents: DependentsPolicy.auto(),
				requirements: [requirement("@acme/widgets-react", "@acme/widgets", "^1.5.0")],
			}),
		);

		expect(summary(plan)).toEqual([
			"@acme/widgets@2.0.0<1.5.2",
			"@acme/widgets-react@2.0.0<1.4.0",
		]);
		expect(decisionsOf(plan)).toEqual([
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: { from: "^1.5.0", to: "^2.0.0" },
				release: { mode: "auto", status: "included", reason: "range-edit" },
			},
		]);
	});

	it("leaves satisfied ranges alone unless configured to always update them", () => {
		const input = {
			widgetChanges: [retries],
			requirements: [requirement("@acme/widgets-react", "@acme/widgets", "^1.5.0")],
		};
		const preserved = success(planWith({ ...input, dependents: DependentsPolicy.auto() }));
		expect(summary(preserved)).toEqual(["@acme/widgets@1.6.0<1.5.2"]);
		expect(decisionsOf(preserved)).toEqual([
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
		]);

		const always = success(
			planWith({
				...input,
				dependents: DependentsPolicy.auto({ updateRanges: "always" }),
			}),
		);
		expect(always.dependencyUpdates.map((update) => update.to)).toEqual(["^1.6.0"]);
		expect(summary(always)).toContain("@acme/widgets-react@1.4.1<1.4.0");
	});

	it("reports missing selections, workspace ranges, and refuses unsupported ranges", () => {
		const explicit = success(
			planWith({
				widgetChanges: [timeout],
				dependents: DependentsPolicy.explicit(),
				requirements: [
					requirement("@acme/widgets-react", "@acme/widgets", "^1.5.0"),
					requirement("@acme/tools", "@acme/widgets", "workspace:^"),
				],
			}),
		);
		expect(summary(explicit)).toEqual(["@acme/widgets@2.0.0<1.5.2"]);
		expect(decisionsOf(explicit)).toEqual([
			{
				dependent: "@acme/tools",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: { from: "^1.5.0", to: "^2.0.0" },
				release: { mode: "explicit", status: "missing-selection", reason: "range-edit" },
			},
		]);

		expect(
			failure(
				planWith({
					widgetChanges: [timeout],
					dependents: DependentsPolicy.auto(),
					requirements: [requirement("@acme/widgets-react", "@acme/widgets", ">=1 <2")],
				}),
			),
		).toMatchObject({
			reason: "UnsupportedRange",
			subjects: [
				"packages/widgets-react/package.json",
				"@acme/widgets-react",
				"@acme/widgets",
				"peer",
			],
		});
	});

	it("leaves a satisfied range alone whatever its form, with npm prerelease and build rules", () => {
		const satisfied = success(
			planWith({
				widgetChanges: [timeout],
				dependents: DependentsPolicy.auto(),
				requirements: [requirement("@acme/widgets-react", "@acme/widgets", ">=1 <3")],
			}),
		);
		expect(decisionsOf(satisfied)).toEqual([
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
		]);
		// Build metadata does not affect range matching.
		const built = success(
			planWith({
				widgetChanges: [retries],
				version: "1.6.0+build.1",
				dependents: DependentsPolicy.auto(),
				requirements: [requirement("@acme/widgets-react", "@acme/widgets", "1.6.0")],
			}),
		);
		expect(decisionsOf(built)).toEqual([
			{
				dependent: "@acme/widgets-react",
				dependency: "@acme/widgets",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
		]);

		const prerelease = packageWith("@acme/pre-dep", ["2.0.0-beta.0"]);
		const dependent = packageWith("@acme/pre-user", ["1.0.0"]);
		const lines = ReleaseGroup.make("pre-dep", {
			packages: [member(prerelease), member(dependent)],
			definitions: { change: ProjectChange },
			versioning: {
				drift: "any" as const,
				strategy: SemVerStrategy.make({
					bump: (change) => change.metadata.bump,
				}),
			},
			dependents: DependentsPolicy.auto(),
		});
		const continued = (range: string) =>
			success(
				ReleasePlan.calculate(
					ReleaseDraft.make(lines, {
						input: { pre: { tag: "beta", continue: true } },
						requirements: [requirement("@acme/pre-user", "@acme/pre-dep", range)],
						packages: [{ package: prerelease, changes: [headers] }, dependent],
					}),
				),
			);
		// 2.0.0-beta.1 satisfies ^ and ~ ranges on the same prerelease version.
		expect(decisionsOf(continued("^2.0.0-beta.0"))).toEqual([
			{
				dependent: "@acme/pre-user",
				dependency: "@acme/pre-dep",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
		]);
		expect(decisionsOf(continued("~2.0.0-beta.0"))).toEqual([
			{
				dependent: "@acme/pre-user",
				dependency: "@acme/pre-dep",
				kind: "peer",
				external: false,
				edit: null,
				release: null,
			},
		]);
		// A stable range never admits a prerelease. The dependent joins the line with its own
		// counter, and records no changes.
		const joined = continued("^1.0.0");
		expect(decisionsOf(joined)).toEqual([
			{
				dependent: "@acme/pre-user",
				dependency: "@acme/pre-dep",
				kind: "peer",
				external: false,
				edit: { from: "^1.0.0", to: "^2.0.0-beta.1" },
				release: { mode: "auto", status: "included", reason: "range-edit" },
			},
		]);
		expect(summary(joined)).toEqual([
			"@acme/pre-dep@2.0.0-beta.1<2.0.0-beta.0",
			"@acme/pre-user@2.0.0-beta.0<1.0.0",
		]);
		expect(joined.versions[1]?.version.changes).toEqual([]);
	});
});

describe("stable promotion", () => {
	const revertRetries = ProjectChange.make(
		"revert-retries",
		{ bump: "patch", area: "api" },
		{ reverts: [retries] },
	)`Remove the retry limit option again.`;
	const betaCrash = ProjectChange.make("fix-beta-crash", { bump: "patch", area: "api" })`
		Fix a crash introduced in 2.0.0-beta.0.
	`;
	const v152 = Version.make("1.5.2", { changes: [] });
	const beta0 = Version.make("2.0.0-beta.0", { previous: v152, changes: [timeout, retries] });
	const beta1 = Version.make("2.0.0-beta.1", {
		previous: beta0,
		changes: [revertRetries, betaCrash, timeout],
	});
	const solo = Package.make("@acme/solo", {
		history: History.make({ versions: [v152, beta0, beta1], migrations: [] }),
	});
	const promote = (changes: ReadonlyArray<Change.Change<ProjectMetadata>>) =>
		ReleasePlan.calculate(
			ReleaseDraft.make(
				ReleaseGroup.make("solo", {
					packages: [member(solo)],
					definitions: { change: ProjectChange },
					versioning: {
						strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
					},
				}),
				{
					packages: [{ package: solo, previous: "2.0.0-beta.1", changes }],
				},
			),
		);

	it("lists the line's changes since the last stable ancestor without choosing", () => {
		const listed = success(SemVerStrategy.prereleaseChanges(solo, "2.0.0-beta.1"));

		expect(listed.stable).toBe("1.5.2");
		expect(listed.versions).toEqual(["2.0.0-beta.0", "2.0.0-beta.1"]);
		expect(
			listed.changes.map((entry) => ({
				id: entry.change.id,
				versions: entry.versions,
				revertedBy: entry.revertedBy,
				reverts: entry.reverts,
			})),
		).toEqual([
			{
				id: "rename-timeout",
				versions: ["2.0.0-beta.0", "2.0.0-beta.1"],
				revertedBy: [],
				reverts: [],
			},
			{
				id: "add-retries",
				versions: ["2.0.0-beta.0"],
				revertedBy: ["revert-retries"],
				reverts: [],
			},
			{
				id: "revert-retries",
				versions: ["2.0.0-beta.1"],
				revertedBy: [],
				reverts: ["add-retries"],
			},
			{ id: "fix-beta-crash", versions: ["2.0.0-beta.1"], revertedBy: [], reverts: [] },
		]);
		expect(failure(SemVerStrategy.prereleaseChanges(solo, "1.5.2")).reason).toBe(
			"NotPrerelease",
		);
		expect(failure(SemVerStrategy.prereleaseChanges(solo, "9.9.9")).reason).toBe(
			"UnknownPrevious",
		);
	});

	it("records exactly the selected changes at the line's target", () => {
		const plan = success(promote([timeout]));
		const [planned] = plan.versions;

		expect(planned?.version.id).toBe("2.0.0");
		expect(planned?.version.previous?.id).toBe("2.0.0-beta.1");
		expect(planned?.version.changes.map((change) => change.id)).toEqual(["rename-timeout"]);
		expect(planned?.details?.line).toBeUndefined();
	});

	it("raises the target for stronger selected changes and needs a line-shaped prerelease", () => {
		const patchOnly = packageWith("@acme/patch", ["1.5.2", "1.5.3-beta.0"]);
		const raised = ReleasePlan.calculate(
			ReleaseDraft.make(
				ReleaseGroup.make("patch", {
					packages: [member(patchOnly)],
					definitions: { change: ProjectChange },
					versioning: {
						strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
					},
				}),
				{
					packages: [
						{
							package: patchOnly,
							previous: "1.5.3-beta.0",
							changes: [headers, retries],
						},
					],
				},
			),
		);

		expect(success(raised).versions[0]?.version.id).toBe("1.6.0");
		const unshaped = packageWith("@acme/unshaped", ["1.5.2", "2.0.0-alpha"]);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("unshaped", {
							packages: [member(unshaped)],
							definitions: { change: ProjectChange },
							versioning: {
								strategy: SemVerStrategy.make({
									bump: (change) => change.metadata.bump,
								}),
							},
						}),
						{
							packages: [
								{ package: unshaped, previous: "2.0.0-alpha", changes: [timeout] },
							],
						},
					),
				),
			).reason,
		).toBe("PrereleaseContext");
	});
});

// Each history ends at the stated previous version, so planned versions are new to it.
const upTo = (ids: ReadonlyArray<string>, previous: string) =>
	ids.slice(0, ids.indexOf(previous) + 1);

const planLines = (input: {
	readonly unchanged: "align" | "drift";
	readonly a: { readonly previous: string };
	readonly b: { readonly previous: string };
}) => {
	const a = packageWith(
		"@acme/a",
		upTo(["1.5.2", "2.0.0-beta.0", "2.0.0-beta.1", "2.0.0-beta.2"], input.a.previous),
	);
	const b = packageWith(
		"@acme/b",
		upTo(["1.5.2", "2.0.0-beta.0", "1.6.0-beta.0"], input.b.previous),
	);

	return ReleasePlan.calculate(
		ReleaseDraft.make(
			ReleaseGroup.make("lines", {
				packages: [member(a), member(b)],
				definitions: { change: ProjectChange },
				versioning: {
					drift: input.unchanged === "drift" ? "any" : "none",
					strategy: SemVerStrategy.make({
						bump: (change) => change.metadata.bump,
					}),
				},
			}),
			{
				input: { pre: { tag: "beta", continue: true } },
				packages: [
					{ package: a, changes: [headers], ...input.a },
					{ package: b, changes: [headers], ...input.b },
				],
			},
		),
	);
};
const placed = (plan: ReleasePlan.ReleasePlan<any, SemVerStrategy.Details>) =>
	plan.versions.map(
		(planned) => `${planned.package}@${planned.version.id}#${planned.details?.line?.counter}`,
	);

describe("prerelease lines across a group", () => {
	it("lets a package without a line take the shared version in an aligned group", () => {
		expect(
			placed(
				success(
					planLines({
						unchanged: "align",
						a: { previous: "2.0.0-beta.1" },
						b: { previous: "1.5.2" },
					}),
				),
			),
		).toEqual(["@acme/a@2.0.0-beta.2#2", "@acme/b@2.0.0-beta.2#2"]);
	});

	it("gives each package its own counter on the line in a drifting group", () => {
		expect(
			placed(
				success(
					planLines({
						unchanged: "drift",
						a: { previous: "2.0.0-beta.1" },
						b: { previous: "1.5.2" },
					}),
				),
			),
		).toEqual(["@acme/a@2.0.0-beta.2#2", "@acme/b@2.0.0-beta.0#0"]);
		expect(
			placed(
				success(
					planLines({
						unchanged: "drift",
						a: { previous: "2.0.0-beta.2" },
						b: { previous: "2.0.0-beta.0" },
					}),
				),
			),
		).toEqual(["@acme/a@2.0.0-beta.3#3", "@acme/b@2.0.0-beta.1#1"]);
	});

	it("still refuses different lines in one calculation", () => {
		expect(
			failure(
				planLines({
					unchanged: "drift",
					a: { previous: "2.0.0-beta.1" },
					b: {
						previous: "1.6.0-beta.0",
					},
				}),
			).reason,
		).toBe("PrereleaseContext");
	});
});

describe("build metadata", () => {
	it("is refused by the SemVer strategy only", () => {
		const built = packageWith("@acme/built", ["1.5.2+build.3"]);
		const strategy = ReleaseGroup.make("built", {
			packages: [member(built)],
			definitions: { change: ProjectChange },
			versioning: {
				strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
			},
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(strategy, {
						packages: [
							{ package: built, previous: "1.5.2+build.3", changes: [headers] },
						],
					}),
				),
			).reason,
		).toBe("InvalidVersion");

		// Build metadata is refused by the SemVer strategy, not by the planner: a literal
		// target is decoded by the SemVer scheme, which accepts it, and passes through.
		const literal = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(strategy, {
					version: "1.6.0+build.4",
					packages: [{ package: built, previous: "1.5.2+build.3", changes: [headers] }],
				}),
			),
		);
		expect(summary(literal)).toEqual(["@acme/built@1.6.0+build.4<1.5.2+build.3"]);
	});
});

const groupOf = (...packages: ReadonlyArray<Package.Package>) =>
	ReleaseGroup.make("previous", {
		packages: packages.map(member),
		definitions: { change: ProjectChange },
		versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	});

describe("empty histories", () => {
	const pkg = packageWith("@acme/new", []);
	const first = ReleaseGroup.make("widgets", {
		packages: [{ package: pkg, initial: "0.1.0" }],
		definitions: { change: ProjectChange },
		versioning: { strategy: semver },
	});
	const selection = { package: pkg, changes: [retries] };

	it("starts at the initial target without an ancestor and bumps the next release", () => {
		const plan = success(
			ReleasePlan.calculate(ReleaseDraft.make(first, { packages: [selection] })),
		);
		expect(plan.versions).toMatchObject([
			{
				previousFrom: "initial",
				version: { id: "0.1.0", previous: undefined, changes: [retries] },
			},
		]);
		expect(pkg.history.versions).toEqual([]);
		const [root] = plan.versions;

		if (root === undefined) throw new Error("expected a first release");

		const next = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(first, {
					packages: [{ ...selection, package: advance(pkg, root) }],
				}),
			),
		);
		expect(summary(next)).toEqual(["@acme/new@0.2.0<0.1.0"]);
	});

	it("keeps an initial target for a later plan when there are no changes", () => {
		const idle = success(ReleasePlan.calculate(ReleaseDraft.make(first, { packages: [] })));
		expect(idle.versions).toEqual([]);
		expect(idle.unchanged).toEqual([
			{
				package: pkg.name,
				version: undefined,
				previousFrom: "initial",
				reason: "no-changes",
			},
		]);
		const once = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(first, { packages: [{ ...selection, version: "0.2.0" }] }),
			),
		);
		expect(once.versions[0]?.version.id).toBe("0.2.0");
		expect(once.versions[0]?.version.previous).toBeUndefined();
		expect(
			success(ReleasePlan.calculate(ReleaseDraft.make(first, { packages: [selection] })))
				.versions[0]?.version.id,
		).toBe("0.1.0");
	});

	it("requires an exact first prerelease instead of ignoring strategy input", () => {
		const result = ReleasePlan.calculate(
			ReleaseDraft.make(first, {
				input: { pre: { tag: "beta", continue: false } },
				packages: [selection],
			}),
		);
		expect(failure(result).reason).toBe("InvalidInput");
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(first, { version: "0.1.0-beta.0", packages: [selection] }),
			),
		);
		expect(plan.versions[0]?.version.id).toBe("0.1.0-beta.0");
	});

	it("uses a manifest version as the first target and a recorded version as the baseline", () => {
		const manifest = { version: "4.7.2" };
		const groupWithInitial = ReleaseGroup.make("widgets", {
			...first.config,
			packages: [{ package: pkg, initial: manifest.version }],
		});
		const result = success(
			ReleasePlan.calculate(ReleaseDraft.make(groupWithInitial, { packages: [selection] })),
		);
		expect(result.versions[0]?.version.id).toBe("4.7.2");
		expect(result.versions[0]?.version.previous).toBeUndefined();
		const recorded = packageWith(pkg.name, [manifest.version]);
		const next = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(groupWithInitial, {
					packages: [{ ...selection, package: recorded }],
				}),
			),
		);
		expect(summary(next)).toEqual(["@acme/new@4.8.0<4.7.2"]);
	});

	it("rejects invalid starting versions and gaps in recorded history", () => {
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(first, { packages: [{ ...selection, previous: "9.9.9" }] }),
				),
			),
		).toMatchObject({
			reason: "UnknownPrevious",
			subjects: [pkg.name, "9.9.9"],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(first, {
						previous: new Map([[pkg.name, "9.9.9"]]),
						packages: [selection],
					}),
				),
			),
		).toMatchObject({
			reason: "UnknownPrevious",
			subjects: [pkg.name, "9.9.9"],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(
						ReleaseGroup.make("widgets", {
							...first.config,
							packages: [{ package: pkg, initial: "bad" }],
						}),
						{ packages: [selection] },
					),
				),
			).reason,
		).toBe("InvalidVersion");
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(first, {
						packages: [
							{ package: packageWith(pkg.name, ["1.0.0"]), previous: "4.7.2" },
						],
					}),
				),
			).reason,
		).toBe("UnknownPrevious");
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(groupOf(widgets), {
						previous: new Map([[widgets.name, "1.5.1"]]),
						packages: [],
					}),
				),
			).reason,
		).toBe("UnknownPrevious");
	});

	it("requires matching shared targets unless the package has its own override", () => {
		const existing = { package: widgets, changes: [timeout] };
		const shared = ReleaseGroup.make("widgets", {
			...first.config,
			packages: [widgets, ...first.config.packages],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(shared, { packages: [existing, selection] }),
				),
			),
		).toMatchObject({
			reason: "BaselineMismatch",
			subjects: [pkg.name, "0.1.0", "2.0.0"],
		});
		const split = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(shared, {
					packages: [existing, { ...selection, version: "0.1.0" }],
				}),
			),
		);
		expect(summary(split)).toEqual(["@acme/widgets@2.0.0<1.5.2", "@acme/new@0.1.0<undefined"]);
		const aligned = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(shared, { packages: [existing], version: "2.0.0" }),
			),
		);
		expect(aligned.versions.map(({ version }) => version.id)).toEqual(["2.0.0", "2.0.0"]);
	});

	it("lets omitted members drift on either side of a first release", () => {
		const other = packageWith("@acme/other", []);
		const drifting = ReleaseGroup.make("widgets", {
			packages: [widgets, ...first.config.packages, { package: other, initial: "3.0.0" }],
			definitions: { change: ProjectChange },
			versioning: {
				drift: "any" as const,
				strategy: SemVerStrategy.make({
					bump: (change) => change.metadata.bump,
				}),
			},
		});
		const start = success(
			ReleasePlan.calculate(ReleaseDraft.make(drifting, { packages: [selection] })),
		);
		expect(start.versions.map(({ version }) => version.id)).toEqual(["0.1.0"]);
		expect(start.unchanged).toMatchObject([
			{ package: widgets.name, version: "1.5.2", reason: "drift" },
			{ package: other.name, version: undefined, reason: "drift" },
		]);
		const existing = { package: widgets, changes: [timeout] };
		const later = success(
			ReleasePlan.calculate(ReleaseDraft.make(drifting, { packages: [existing] })),
		);
		expect(summary(later)).toEqual(["@acme/widgets@2.0.0<1.5.2"]);
		expect(later.unchanged.map((entry) => entry.reason)).toEqual(["drift", "drift"]);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(drifting, { packages: [existing, selection] }),
				),
			).reason,
		).toBe("BaselineMismatch");
	});

	it("keeps the first target when a drifting dependent needs a patch", () => {
		const dep = packageWith("dep", ["1.0.0"]);
		const result = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("widgets", {
						packages: [{ package: pkg, initial: "2.0.0" }, dep],
						definitions: { change: ProjectChange },
						versioning: {
							drift: "any" as const,
							strategy: SemVerStrategy.make({
								bump: (change) => change.metadata.bump,
							}),
						},
						dependents: DependentsPolicy.auto(),
					}),
					{
						packages: [selection],
						requirements: [
							{
								dependent: dep.name,
								dependency: pkg.name,
								kind: "prod",
								range: "^1.0.0",
								private: false,
							},
						],
					},
				),
			),
		);
		expect(result.versions).toMatchObject([
			{
				package: pkg.name,
				version: { id: "2.0.0", previous: undefined },
				previousFrom: "initial",
			},
			{
				package: dep.name,
				version: { id: "1.0.1", previous: { id: "1.0.0" } },
				reason: "dependencies",
			},
		]);
		expect(result.dependencyUpdates).toMatchObject([
			{ dependent: dep.name, dependency: pkg.name, from: "^1.0.0", to: "^2.0.0" },
		]);
	});

	it("aligns a new member when the shared calculation matches its first target", () => {
		const shared = ReleaseGroup.make("widgets", {
			...first.config,
			packages: [widgets, { package: pkg, initial: "2.0.0" }],
		});
		const result = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(shared, { packages: [{ package: widgets, changes: [timeout] }] }),
			),
		);
		expect(result.versions[1]).toMatchObject({
			package: pkg.name,
			reason: "alignment",
			version: { id: "2.0.0", previous: undefined },
		});
	});
});

describe("previous versions in plan input", () => {
	const v152 = Version.make("1.5.2", { changes: [] });
	const branched = Package.make("@acme/branched", {
		history: History.make({
			versions: [
				v152,
				Version.make("2.0.0", { previous: v152, changes: [] }),
				Version.make("1.5.3", { previous: v152, changes: [] }),
			],
			migrations: [],
		}),
	});
	const chain = packageWith("@acme/chain", ["1.5.0", "1.5.2"]);
	const empty = packageWith("@acme/empty", []);

	it("takes a bare package's previous version from the single head and reports it", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(groupOf(chain), {
					packages: [{ package: chain, changes: [retries] }],
				}),
			),
		);
		const unchanged = success(
			ReleasePlan.calculate(ReleaseDraft.make(groupOf(chain), { packages: [chain] })),
		);

		expect(summary(plan)).toEqual(["@acme/chain@1.6.0<1.5.2"]);
		expect(plan.versions[0]?.previousFrom).toBe("history-head");
		expect(plan.explanations[0]).toBe(
			"@acme/chain: no previous stated; using the only head of its history, 1.5.2.",
		);
		expect(unchanged.unchanged).toEqual([
			{
				package: "@acme/chain",
				version: "1.5.2",
				reason: "no-changes",
				previousFrom: "history-head",
			},
		]);
		expect(heads(branched).map((version) => version.id)).toEqual(["2.0.0", "1.5.3"]);
	});

	it("prefers a selection over the supplied map and uses the map for omitted members", () => {
		const result = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(groupOf(chain, branched), {
					previous: new Map([
						[chain.name, "9.9.9"],
						[branched.name, "1.5.3"],
					]),
					packages: [{ package: chain, previous: "1.5.0" }],
				}),
			),
		);
		expect(result.unchanged).toMatchObject([
			{ package: chain.name, version: "1.5.0", previousFrom: "stated" },
			{ package: branched.name, version: "1.5.3", previousFrom: "stated" },
		]);
	});

	it("refuses several heads and empty histories, naming every package at once", () => {
		const twoHeads = packageWith("@acme/other", ["1.0.0"]);
		const another = Package.make("@acme/forked", {
			history: History.make({
				versions: [
					...twoHeads.history.versions,
					Version.make("1.1.0", { previous: twoHeads.history.versions[0], changes: [] }),
					Version.make("1.0.1", { previous: twoHeads.history.versions[0], changes: [] }),
				],
				migrations: [],
			}),
		});

		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(groupOf(branched, another, chain), { packages: [chain] }),
				),
			),
		).toMatchObject({
			reason: "PreviousRequired",
			subjects: ["@acme/branched", "2.0.0", "1.5.3", "@acme/forked", "1.1.0", "1.0.1"],
		});
		expect(
			success(
				ReleasePlan.calculate(
					ReleaseDraft.make(groupOf(branched), {
						packages: [{ package: branched, previous: "1.5.3", changes: [headers] }],
					}),
				),
			).versions[0]?.previousFrom,
		).toBe("stated");
		expect(
			failure(
				ReleasePlan.calculate(ReleaseDraft.make(groupOf(empty), { packages: [empty] })),
			),
		).toMatchObject({
			reason: "NoPrevious",
			subjects: ["@acme/empty"],
		});
	});

	it("continues from a prerelease head", () => {
		const pre = packageWith("@acme/pre", ["1.5.2", "2.0.0-rc.0"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(groupOf(pre), {
					input: { pre: { tag: "rc", continue: true } },
					packages: [{ package: pre, changes: [headers] }],
				}),
			),
		);

		expect(summary(plan)).toEqual(["@acme/pre@2.0.0-rc.1<2.0.0-rc.0"]);
		expect(plan.explanations[0]).toBe(
			"@acme/pre: no previous stated; using the only head of its history, 2.0.0-rc.0.",
		);
	});

	it("refuses a planned version that already exists anywhere in the history", () => {
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(groupOf(branched), {
						packages: [{ package: branched, previous: "1.5.2", changes: [headers] }],
					}),
				),
			),
		).toMatchObject({ reason: "ExistingVersion", subjects: ["@acme/branched", "1.5.3"] });
	});
});

describe("custom strategies and forks", () => {
	it("keeps a custom strategy's version verbatim", () => {
		const solo = packageWith("@acme/custom", ["1.5.2"]);
		const custom = (version: string) =>
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("custom", {
						packages: [member(solo)],
						definitions: { change: ProjectChange },
						versioning: {
							strategy: VersionStrategy.make<ProjectMetadata, SemVerStrategy.Version>(
								{
									name: "fixed",
									scheme: SemVerStrategy.scheme,
									calculate: () => ({
										version: SemVer.parseUnsafe(version),
										unchanged: "drift",
									}),
								},
							),
						},
					}),
					{ packages: [{ package: solo, changes: [headers] }] },
				),
			);

		expect(summary(success(custom("2.0.0-beta.7")))).toEqual([
			"@acme/custom@2.0.0-beta.7<1.5.2",
		]);
		expect(summary(success(custom("2.0.0-beta.7+build.9")))).toEqual([
			"@acme/custom@2.0.0-beta.7+build.9<1.5.2",
		]);
	});

	it("allows releasing beside later versions and notes the fork", () => {
		const v152 = Version.make("1.5.2", { changes: [] });
		const ahead = Package.make("@acme/ahead", {
			history: History.make({
				versions: [v152, Version.make("1.5.3", { previous: v152, changes: [] })],
				migrations: [],
			}),
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(groupOf(ahead), {
					packages: [{ package: ahead, previous: "1.5.2", changes: [retries] }],
				}),
			),
		);

		expect(summary(plan)).toEqual(["@acme/ahead@1.6.0<1.5.2"]);
		expect(plan.explanations).toContain(
			"Note: @acme/ahead@1.5.2 already has later versions (1.5.3); 1.6.0 forks beside them. Check the manifest or previous version if this is not intended.",
		);
	});
});
