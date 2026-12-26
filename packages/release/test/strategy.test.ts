import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Order, Result, SemVer } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import {
	ReleaseDraft,
	ReleaseGroup,
	ReleaseFiles,
	ReleasePlan,
	SemVerStrategy,
	VersionScheme,
	VersionStrategy,
	PlanError,
} from "@deltafold/release";
import { History, Package, Version } from "deltafold";
import { headers, ProjectChange, retries, timeout } from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const schemaOf = <I>(
	validate: (value: unknown) => StandardSchemaV1.Result<I> | Promise<StandardSchemaV1.Result<I>>,
): StandardSchemaV1<unknown, I> => ({ "~standard": { version: 1, vendor: "test", validate } });

type Step = { readonly step?: number } | undefined;

const stepOf = (value: unknown): number | undefined =>
	typeof value === "object" && value !== null && "step" in value && typeof value.step === "number"
		? value.step
		: undefined;

const stepInput = (value: unknown): Step => {
	const step = stepOf(value);
	return step === undefined ? undefined : { step };
};

const buildNumber = VersionScheme.make<number>({
	name: "build-number",
	decode: (id) =>
		/^\d+$/.test(id)
			? Result.succeed(Number(id))
			: Result.fail(`"${id}" is not a build number.`),
	encode: String,
	order: Order.Number,
});

const ids = (plan: ReleasePlan.ReleasePlan) => plan.versions.map((planned) => planned.version.id);

const success = <A>(result: Result.Result<A, PlanError>): A => {
	if (Result.isFailure(result))
		throw new Error(`${result.failure.reason}: ${result.failure.message}`);

	return result.success;
};

const failure = <A>(result: Result.Result<A, PlanError>): PlanError => {
	if (Result.isSuccess(result)) throw new Error("expected a planning failure");

	return result.failure;
};

const historyOf = (history: ReadonlyArray<string>) => {
	const versions: Array<Version.Version> = [];

	for (const id of history)
		versions.push(Version.make(id, { previous: versions.at(-1), changes: [] }));

	return History.make({ versions, migrations: [] });
};

// Literal names give each package its own type.
const widgets = Package.make("@acme/widgets", { history: historyOf(["1.5.2"]) });
const react = Package.make("@acme/widgets-react", { history: historyOf(["1.5.2"]) });
const site = Package.make("@acme/site", { history: historyOf(["2026.10.0"]) });
const stranger = Package.make("@acme/stranger", { history: historyOf(["1.0.0"]) });

const semver = SemVerStrategy.make<ProjectMetadata>({ bump: (change) => change.metadata.bump });
const calendar = VersionStrategy.make<ProjectMetadata, SemVerStrategy.Version>({
	name: "calendar",
	scheme: SemVerStrategy.scheme,
	calculate: ({ participants }) => ({
		version: SemVer.make({ major: 2026, minor: 10 + participants.length, patch: 0 }),
	}),
});

const group = ReleaseGroup.make("widgets", {
	definitions: { change: ProjectChange },
	versioning: { strategy: semver },
	packages: [
		{
			package: widgets,
			files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
		},
		{ package: react, files: ReleaseFiles.at("packages/react", { manifest: "package.json" }) },
		{
			package: site,
			files: ReleaseFiles.at("apps/site", { manifest: "package.json" }),
			versioning: calendar,
		},
	],
});

describe("independent versions", () => {
	const adapter = Package.make("adapter", { history: historyOf(["1.4.0"]) });
	const clock = VersionStrategy.make<
		ProjectMetadata,
		SemVerStrategy.Version,
		{ readonly month: number }
	>({
		name: "calendar",
		scheme: SemVerStrategy.scheme,
		input: schemaOf<{ readonly month: number }>((value) =>
			typeof value === "object" &&
			value !== null &&
			"month" in value &&
			typeof value.month === "number"
				? { value: { month: value.month } }
				: { issues: [{ message: "Choose a month." }] },
		),
		calculate: ({ input }) => ({
			version: SemVer.make({ major: 2026, minor: input.month, patch: 0 }),
		}),
	});
	const independent = ReleaseGroup.make("independent", {
		definitions: { change: ProjectChange },
		versioning: { strategy: semver, mode: "independent" },
		packages: [
			widgets,
			adapter,
			{ package: react, versioning: "independent" },
			{ package: site, versioning: clock },
		],
	});

	it("applies a plan target to inherited members even when they have no changes", () => {
		const packages = [
			{ package: widgets, changes: [retries] },
			{ package: react, changes: [headers] },
			{ package: site, changes: [headers], input: { month: 12 } },
		] as const;
		const normal = success(ReleasePlan.calculate(ReleaseDraft.make(independent, { packages })));
		expect(ids(normal)).toEqual(["1.6.0", "1.5.3", "2026.12.0"]);
		expect(normal.unchanged).toMatchObject([{ package: adapter.name, version: "1.4.0" }]);
		const exact = success(
			ReleasePlan.calculate(ReleaseDraft.make(independent, { packages, version: "3.0.0" })),
		);
		expect(ids(exact)).toEqual(["3.0.0", "3.0.0", "1.5.3", "2026.12.0"]);
		expect(exact.versions.map((item) => item.version.previous?.id)).toEqual([
			"1.5.2",
			"1.4.0",
			"1.5.2",
			"2026.10.0",
		]);
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(independent, {
							version: "3.0.0",
							packages: [...packages, { package: adapter, version: "2.0.0" }],
						}),
					),
				),
			),
		).toEqual(["3.0.0", "2.0.0", "1.5.3", "2026.12.0"]);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(independent, { version: "1.4.1", packages: [] }),
				),
			).reason,
		).toBe("Downgrade");
	});

	it("uses each inherited strategy's input and skips calculation for literals", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(independent, {
					input: { pre: { tag: "beta", continue: false } },
					packages: [
						{ package: widgets, changes: [retries] },
						{ package: adapter, changes: [headers], input: { target: "1.4.5" } },
						{ package: react, changes: [headers], input: {} },
					],
				}),
			),
		);
		expect(ids(plan)).toEqual(["1.6.0-beta.0", "1.4.5", "1.5.3"]);
		const exact = ReleasePlan.calculate(
			ReleaseDraft.make(
				ReleaseGroup.make("exact", {
					definitions: { change: ProjectChange },
					packages: [widgets, adapter],
					versioning: {
						mode: "independent",
						strategy: SemVerStrategy.make({
							bump: () => {
								throw new Error("unexpected bump");
							},
						}),
					},
				}),
				{ packages: [{ package: widgets, changes: [headers] }], version: "3.0.0" },
			),
		);
		expect(ids(success(exact))).toEqual(["3.0.0", "3.0.0"]);
		// @ts-expect-error The inherited strategy has SemVer input.
		ReleaseDraft.make(independent, { packages: [{ package: adapter, input: { month: 10 } }] });
		ReleaseDraft.make(independent, {
			// @ts-expect-error The calendar requires a month.
			packages: [{ package: site, input: { target: "1.2.3" } }],
		});
		const mixed = (pkg: typeof widgets | typeof site) =>
			ReleaseDraft.make(independent, {
				// @ts-expect-error Only the SemVer member accepts a target.
				packages: [{ package: pkg, input: { target: "1.6.0" } }],
			});
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(mixed(site))).reason).toBe("InvalidInput");
	});

	it("requires selections to satisfy every possible member's input contract", () => {
		const packages = [widgets, site].map((pkg) => ({ package: pkg, changes: [headers] }));
		// @ts-expect-error The calendar member needs a month.
		const draft = ReleaseDraft.make(independent, { packages });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
		// @ts-expect-error Resolving manifests cannot supply a missing month.
		const resolution = ReleaseFiles.resolve(independent, { packages });
		expectTypeOf(resolution).not.toBeNever();

		const inherited = [widgets, adapter].map((pkg) => ({ package: pkg, changes: [headers] }));
		expect(
			ids(
				success(
					ReleasePlan.calculate(ReleaseDraft.make(independent, { packages: inherited })),
				),
			),
		).toEqual(["1.5.3", "1.4.1"]);
	});

	it("checks a single selection against mapped calendar registrations", () => {
		const mapped = ReleaseGroup.make("mapped", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" },
			packages: [site, widgets].map((pkg) => ({ package: pkg, versioning: clock })),
		});
		const packages = [{ package: site, changes: [headers] }];
		// @ts-expect-error The mapped calendar requires a month.
		const draft = ReleaseDraft.make(mapped, { packages });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
		// @ts-expect-error A bare package cannot supply a month.
		const bare = ReleaseDraft.make(mapped, { packages: [site] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(bare)).reason).toBe("InvalidInput");
		// @ts-expect-error Resolving manifests still requires the month.
		const resolution = ReleaseFiles.resolve(mapped, { packages });
		expectTypeOf(resolution).not.toBeNever();

		const plan = ReleasePlan.calculate(
			ReleaseDraft.make(mapped, {
				packages: [{ package: site, changes: [headers], input: { month: 12 } }],
			}),
		);
		expect(ids(success(plan))).toEqual(["2026.12.0"]);
	});

	it("checks every registration that can match a mapped selection", () => {
		const mapped = ReleaseGroup.make("mapped", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver, mode: "independent" },
			packages: [
				...[site, widgets].map((pkg) => ({ package: pkg, versioning: clock })),
				...[adapter, react].map((pkg) => ({ package: pkg })),
			],
		});
		const packages = [site, adapter].map((pkg) => ({ package: pkg, changes: [headers] }));
		// @ts-expect-error One selected member needs a month.
		const draft = ReleaseDraft.make(mapped, { packages });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
		const plan = ReleasePlan.calculate(
			ReleaseDraft.make(mapped, {
				packages: [{ package: adapter, changes: [headers], input: { target: "1.4.5" } }],
			}),
		);
		expect(ids(success(plan))).toEqual(["1.4.5"]);
	});

	it("requires a month when one registration can use either strategy", () => {
		const make = (versioning: typeof clock | typeof semver) =>
			ReleaseGroup.make("mixed", {
				definitions: { change: ProjectChange },
				versioning: { strategy: semver, mode: "independent" },
				packages: [{ package: site, versioning }],
			});
		const mixed = make(clock);
		const packages = [{ package: site, changes: [headers] }];
		// @ts-expect-error SemVer's optional input cannot waive the calendar's month.
		const draft = ReleaseDraft.make(mixed, { packages });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
		// @ts-expect-error A bare package has no month.
		const bare = ReleaseDraft.make(mixed, { packages: [site] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(bare)).reason).toBe("InvalidInput");
		// @ts-expect-error Resolving a manifest cannot supply the calendar input.
		const resolution = ReleaseFiles.resolve(mixed, { packages: [site] });
		expectTypeOf(resolution).not.toBeNever();
		expect(
			success(ReleasePlan.calculate(ReleaseDraft.make(mixed, { packages: [] }))).unchanged[0]
				?.package,
		).toBe(site.name);
	});

	it("checks required inputs on optional registrations and plan overrides", () => {
		const registration: { readonly package: typeof site; readonly versioning?: typeof clock } =
			{ package: site, versioning: clock };
		const optional = ReleaseGroup.make("optional", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
			packages: [registration],
		});
		const selection = { package: site, changes: [headers] };
		// @ts-expect-error The registration may require a month.
		const draft = ReleaseDraft.make(optional, { packages: [selection] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
		// @ts-expect-error A bare selection cannot supply the required input.
		const bare = ReleaseDraft.make(optional, { packages: [site] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(bare)).reason).toBe("InvalidInput");

		const monthly = ReleaseGroup.make("monthly", {
			definitions: { change: ProjectChange },
			versioning: { strategy: clock },
			packages: [site],
		});
		const input = { month: 11 };
		const override = (version: typeof clock | string) =>
			// @ts-expect-error A package strategy needs its own input even with a plan input.
			ReleaseDraft.make(monthly, { input, packages: [{ ...selection, version }] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(override(clock))).reason).toBe("InvalidInput");
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(monthly, { input, packages: [selection] }),
					),
				),
			),
		).toEqual(["2026.11.0"]);
		const selected = (version: typeof clock | string) =>
			ReleasePlan.calculate(
				ReleaseDraft.make(monthly, {
					input,
					packages: [{ ...selection, version, input: { month: 12 } }],
				}),
			);
		expect(ids(success(selected(clock)))).toEqual(["2026.12.0"]);
		expect(ids(success(selected("2027.1.0")))).toEqual(["2027.1.0"]);
	});

	it("keeps independent members out of shared baseline checks and alignment", () => {
		const mixed = ReleaseGroup.make("mixed", {
			definitions: { change: ProjectChange },
			packages: [
				{ package: adapter, versioning: "independent" },
				widgets,
				react,
				{ package: site, versioning: clock },
			],
			versioning: { strategy: semver, baseline: "require-matching" },
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(mixed, {
					packages: [
						{ package: widgets, changes: [retries] },
						{
							package: adapter,
							changes: [headers],
							input: { pre: { tag: "rc", continue: false } },
						},
					],
				}),
			),
		);
		expect(ids(plan)).toEqual(["1.4.1-rc.0", "1.6.0", "1.6.0"]);
		expect(plan.versions.map((entry) => entry.source)).toEqual([
			"independent",
			"shared",
			"shared",
		]);
	});

	it("rejects shared settings in independent mode and conflicting baseline choices", () => {
		const config = { definitions: { change: ProjectChange }, packages: [widgets] };
		expect(() =>
			ReleaseGroup.make("widgets", {
				...config,
				// @ts-expect-error Independent members cannot drift from a shared target.
				versioning: { strategy: semver, mode: "independent", drift: "patch" },
			}),
		).toThrow("shared");
		expect(() =>
			ReleaseGroup.make("widgets", {
				...config,
				// @ts-expect-error Independent members have no shared baseline.
				versioning: { strategy: semver, mode: "independent", baseline: "highest" },
			}),
		).toThrow("shared");
		expect(() =>
			ReleaseGroup.make("widgets", {
				...config,
				// @ts-expect-error An explicit baseline replaces selection.
				versioning: { strategy: semver, baseline: { version: "1.0.0", maxDrift: "minor" } },
			}),
		).toThrow("explicit baseline");
		ReleaseGroup.make("widgets", {
			...config,
			// @ts-expect-error SemVer does not define this drift level.
			versioning: { strategy: semver, drift: "build" },
		});
	});
});

describe("plan input types", () => {
	it("includes details from an optional registered strategy alongside bare members", () => {
		type Build = { readonly build: number };
		const custom = VersionStrategy.make<
			ProjectMetadata,
			SemVerStrategy.Version,
			undefined,
			Build
		>({
			name: "build",
			scheme: SemVerStrategy.scheme,
			calculate: () => ({ version: SemVer.parseUnsafe("2.0.0"), details: { build: 42 } }),
		});
		const registration: {
			readonly package: typeof widgets;
			readonly versioning?: typeof custom;
		} = { package: widgets, versioning: custom };
		const mixed = ReleaseGroup.make("widgets", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
			packages: [react, { package: site }, registration],
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(mixed, { packages: [{ package: widgets, changes: [retries] }] }),
			),
		);
		expectTypeOf(plan.versions[0]?.details).toEqualTypeOf<
			SemVerStrategy.Details | Build | undefined
		>();
		expect(plan.versions[0]?.details).toEqual({ build: 42 });
	});

	it("preserves the spelling of an initial target in a custom scheme", () => {
		const app = Package.make("app", { history: historyOf([]) });
		const build = VersionStrategy.make<ProjectMetadata, number>({
			name: "build",
			scheme: buildNumber,
			calculate: ({ participants }) => ({ version: (participants[0]?.previous ?? 0) + 1 }),
		});
		const config = { definitions: { change: ProjectChange }, versioning: { strategy: semver } };
		const start = ReleaseGroup.make("builds", {
			...config,
			packages: [{ package: app, versioning: build, initial: "007" }],
		});
		const selection = { package: app, changes: [retries] };
		expect(
			ids(
				success(ReleasePlan.calculate(ReleaseDraft.make(start, { packages: [selection] }))),
			),
		).toEqual(["007"]);
		ReleaseGroup.make("builds", {
			...config,
			// @ts-expect-error Even numeric schemes use a string version id.
			packages: [{ package: app, versioning: build, initial: 7 }],
		});
	});

	it("infers metadata and keeps the input types of bare and independent members", () => {
		const mixed = ReleaseGroup.make("widgets", {
			definitions: { change: ProjectChange },
			versioning: {
				strategy: SemVerStrategy.make({
					bump: (change) => {
						expectTypeOf(change.metadata.area).toEqualTypeOf<"api" | "docs">();
						return change.metadata.bump;
					},
				}),
			},
			packages: [widgets, react, { package: site, versioning: calendar }],
		});
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(mixed, { packages: [{ package: widgets, changes: [retries] }] }),
			),
		);
		expectTypeOf(plan.versions[0]?.details).toEqualTypeOf<SemVerStrategy.Details | undefined>();
		expect(ids(plan)).toEqual(["1.6.0", "1.6.0"]);
		expect(plan.unchanged[0]?.package).toBe(site.name);
		// @ts-expect-error Only registered packages can receive changes.
		ReleaseDraft.make(mixed, { packages: [stranger] });
		// @ts-expect-error A bare member inherits the shared strategy's input.
		ReleaseDraft.make(mixed, { packages: [{ package: widgets, input: { target: "2.0.0" } }] });
		// @ts-expect-error The calendar strategy accepts no input.
		ReleaseDraft.make(mixed, { packages: [{ package: site, input: { target: "2.0.0" } }] });
	});

	it("types input per level and keeps per-package strategies to their registration", () => {
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					input: { pre: { tag: "beta", continue: false } },
					packages: [{ package: widgets, changes: [retries] }, react, site],
				}),
			),
		);
		expect(plan.versions.map((planned) => planned.version.id)).toEqual([
			"1.6.0-beta.0",
			"1.6.0-beta.0",
		]);
		// SemVer details are typed on the plan.
		expectTypeOf(plan.versions[0]?.details).toEqualTypeOf<SemVerStrategy.Details | undefined>();
		expect(plan.versions[0]?.details?.line?.tag).toBe("beta");

		const overridden = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(group, {
					packages: [
						{
							package: widgets,
							changes: [retries],
							version: semver,
							input: { target: "3.0.0" },
						},
						react,
						{ package: site, changes: [headers] },
					],
				}),
			),
		);
		expect(
			overridden.versions.map((planned) => `${planned.package}@${planned.version.id}`),
		).toEqual(["@acme/widgets@3.0.0", "@acme/site@2026.11.0"]);

		ReleaseDraft.make(group, {
			packages: [
				// @ts-expect-error shared packages take the plan's input.
				{ package: widgets, input: { pre: { tag: "beta", continue: true } } },
				react,
				site,
			],
		});
		ReleaseDraft.make(group, {
			packages: [
				widgets,
				react,
				// @ts-expect-error calendar takes no input.
				{ package: site, input: { target: "1.0.0" } },
			],
		});
		ReleaseDraft.make(group, {
			packages: [
				widgets,
				react,
				// @ts-expect-error an override keeps the registered strategy's input type.
				{ package: site, version: semver },
			],
		});
		// @ts-expect-error unregistered packages are not plan entries.
		ReleaseDraft.make(group, { packages: [widgets, react, site, stranger] });
	});

	it("names the package in the error for input on a shared package", () => {
		type Selection = ReleaseDraft.Selection<
			ProjectMetadata,
			typeof widgets,
			typeof semver,
			{ readonly package: typeof widgets }
		>;
		expectTypeOf<NonNullable<Selection["input"]>>().toEqualTypeOf<
			ReleaseDraft.SharedInputError<"@acme/widgets">
		>();
	});

	it("matches a package only by its registered type", () => {
		const loaded: Package.Package = widgets;
		ReleaseDraft.make(group, {
			// @ts-expect-error a package typed by a non-literal name matches no registration.
			packages: [{ package: loaded, changes: [retries] }, react, site],
		});
		expect(loaded.name).toBe("@acme/widgets");
	});

	it("gives strategies without a schema `undefined` input", () => {
		expectTypeOf<VersionStrategy.InputOf<typeof calendar>>().toEqualTypeOf<undefined>();
		const solo = ReleaseGroup.make("site", {
			definitions: { change: ProjectChange },
			versioning: { strategy: calendar },
			packages: [
				{
					package: site,
					files: ReleaseFiles.at("apps/site", { manifest: "package.json" }),
				},
			],
		});
		const draft = ReleaseDraft.make(solo, {
			// @ts-expect-error an object literal is not undefined.
			input: {},
			packages: [{ package: site, changes: [headers] }],
		});
		expect(failure(ReleasePlan.calculate(draft))).toMatchObject({
			reason: "InvalidInput",
			subjects: ["calendar"],
		});
		expect(() =>
			// @ts-expect-error an input type needs a schema behind it.
			VersionStrategy.make<ProjectMetadata, number, { readonly step: number }>({
				name: "unchecked",
				scheme: buildNumber,
				calculate: () => ({ version: 1 }),
			}),
		).not.toThrow();
	});
});

const nextStringId = (order: Order.Order<string>) =>
	VersionStrategy.make({
		name: "next",
		scheme: VersionScheme.make<string>({
			name: "id",
			decode: Result.succeed,
			encode: String,
			order,
		}),
		calculate: ({ baseline }) => ({ version: String(Number(baseline) + 1) }),
	});

describe("schemes beyond SemVer", () => {
	it("uses the replacement scheme to select and compare predecessors", () => {
		const a = Package.make("a", { history: historyOf(["9"]) });
		const b = Package.make("b", { history: historyOf(["10"]) });
		const numeric = nextStringId(Order.mapInput(Order.Number, Number));
		const selection = { packages: [{ package: b, changes: [headers] }] };
		const builds = (strategy: typeof numeric) =>
			ReleaseGroup.make("builds", {
				definitions: { change: ProjectChange },
				packages: [a, b],
				versioning: { strategy },
			});
		const direct = success(
			ReleasePlan.calculate(ReleaseDraft.make(builds(numeric), selection)),
		);
		const replaced = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(builds(nextStringId(Order.String)), {
					...selection,
					version: numeric,
				}),
			),
		);
		expect(ids(replaced)).toEqual(["11", "11"]);
		expect(ids(replaced)).toEqual(ids(direct));
	});

	it("checks both limits against the replacement scheme before comparing members", () => {
		const app = Package.make("app", { history: historyOf(["11"]) });
		const packages = [{ package: app, changes: [headers] }];
		const strategy = VersionStrategy.make({
			name: "batch",
			scheme: VersionScheme.make({
				...buildNumber,
				withinDrift: { batch: () => true, toString: () => true },
			}),
			calculate: () => ({ version: 12 }),
		});
		const daily = VersionStrategy.make({
			name: "daily",
			scheme: VersionScheme.make({
				...buildNumber,
				name: "day-number",
				withinDrift: { day: () => true },
			}),
			calculate: () => ({ version: 13 }),
		});

		for (const settings of [
			{ drift: "batch" },
			{ baseline: { maxDrift: "batch" } },
			{ drift: "toString" },
		] as const) {
			const builds = ReleaseGroup.make("builds", {
				definitions: { change: ProjectChange },
				packages: [app],
				versioning: { strategy, ...settings },
			});
			const error = failure(
				ReleasePlan.calculate(ReleaseDraft.make(builds, { packages, version: daily })),
			);
			expect(error.reason).toBe("InvalidInput");
			expect(error.message).toContain("day-number");
			expect(error.subjects).toEqual([
				"drift" in settings ? settings.drift : settings.baseline.maxDrift,
			]);
			expect(
				ids(
					success(
						ReleasePlan.calculate(
							ReleaseDraft.make(builds, { packages, version: "14" }),
						),
					),
				),
			).toEqual(["14"]);
		}
	});

	it("uses the scheme's drift levels for selection and alignment", () => {
		const scheme = VersionScheme.make({
			...buildNumber,
			withinDrift: {
				batch: (left, right) => Math.floor(left / 10) === Math.floor(right / 10),
			},
		});
		const strategy = VersionStrategy.make({
			name: "batch",
			scheme,
			calculate: ({ baseline }) => ({ version: (baseline ?? 0) + 1 }),
		});
		const app = Package.make("app", { history: historyOf(["11"]) });
		const builds = (previous: string) =>
			ReleasePlan.calculate(
				ReleaseDraft.make(
					ReleaseGroup.make("builds", {
						definitions: { change: ProjectChange },
						packages: [app, Package.make("tools", { history: historyOf([previous]) })],
						versioning: { strategy, drift: "batch", baseline: { maxDrift: "batch" } },
					}),
					{ packages: [{ package: app, changes: [headers] }] },
				),
			);
		expect(ids(success(builds("17")))).toEqual(["18"]);
		expect(ids(success(builds("19")))).toEqual(["20", "20"]);
		expect(failure(builds("21")).reason).toBe("BaselineMismatch");
		ReleaseGroup.make("builds", {
			definitions: { change: ProjectChange },
			packages: [app],
			// @ts-expect-error The scheme only supports batch, none and any.
			versioning: { strategy, drift: "patch" },
		});
	});

	it("plans with any scheme: decoding, ordering, downgrades, and encoding", () => {
		const build = VersionScheme.make<number>({
			name: "build-number",
			decode: (id) =>
				/^\d+$/.test(id)
					? Result.succeed(Number(id))
					: Result.fail(`"${id}" is not a build number.`),
			encode: String,
			order: Order.Number,
		});
		const next = VersionStrategy.make<
			ProjectMetadata,
			number,
			{ readonly step?: number } | undefined,
			{ readonly ancestry: number | undefined }
		>({
			name: "next-build",
			scheme: build,
			input: schemaOf((value) => ({ value: stepInput(value) })),
			calculate: ({ participants, input }) => ({
				version:
					Math.max(...participants.map((participant) => participant.previous)) +
					(input?.step ?? 1),
				details: { ancestry: participants[0]?.ancestry.length },
			}),
		});
		const app = Package.make("app", { history: historyOf(["1", "7"]) });
		const builds = ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: next },
			packages: [
				{ package: app, files: ReleaseFiles.at("apps/app", { manifest: "package.json" }) },
			],
		});

		const groups: ReleaseGroup.ReleaseGroup[] = [group, builds];
		expect(groups.map((entry) => entry.id)).toEqual(["widgets", "app"]);
		const plan = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(builds, {
					input: { step: 2 },
					packages: [{ package: app, changes: [headers] }],
				}),
			),
		);
		expect(plan.versions.map((planned) => planned.version.id)).toEqual(["9"]);
		expect(plan.versions[0]?.details).toEqual({ ancestry: 2 });
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(builds, {
						version: "3",
						packages: [{ package: app, changes: [headers] }],
					}),
				),
			).reason,
		).toBe("Downgrade");
		// A literal keeps its spelling even when the scheme would encode it differently.
		const literal = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(builds, {
					version: "08",
					packages: [{ package: app, changes: [headers] }],
				}),
			),
		);
		expect(literal.versions.map((planned) => planned.version.id)).toEqual(["08"]);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(builds, {
						version: "v9",
						packages: [{ package: app, changes: [headers] }],
					}),
				),
			),
		).toMatchObject({
			reason: "InvalidVersion",
		});
	});

	it("refuses versions a strategy returns for packages outside its calculation", () => {
		const stray = VersionStrategy.make<ProjectMetadata, SemVerStrategy.Version>({
			name: "stray",
			scheme: SemVerStrategy.scheme,
			calculate: () => ({
				version: SemVer.parseUnsafe("2.0.0"),
				versions: [{ package: "@acme/elsewhere", version: SemVer.parseUnsafe("3.0.0") }],
			}),
		});
		const solo = ReleaseGroup.make("solo", {
			definitions: { change: ProjectChange },
			versioning: { strategy: stray },
			packages: [
				{
					package: widgets,
					files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
				},
			],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(solo, {
						packages: [{ package: widgets, changes: [timeout] }],
					}),
				),
			),
		).toMatchObject({
			reason: "InvalidStrategyResult",
			subjects: ["stray", "@acme/elsewhere"],
		});
	});
});

const validate = (value: unknown) => semver.input?.["~standard"].validate(value);

describe("the SemVer strategy", () => {
	it("uses Effect's SemVer type and validates input with its schema", () => {
		expectTypeOf<SemVerStrategy.Version>().toEqualTypeOf<SemVer.SemVer>();

		expect(validate({ pre: { tag: "beta", continue: true }, target: "3.0.0" })).toMatchObject({
			value: { pre: { tag: "beta", continue: true }, target: "3.0.0" },
		});
		expect(validate({ pre: { tag: "beta" } })).toHaveProperty("issues");
	});

	it("refuses a bump that is not major, minor, or patch", () => {
		const loose = ReleaseGroup.make("widgets", {
			definitions: { change: ProjectChange },
			versioning: {
				strategy: SemVerStrategy.make<ProjectMetadata>({
					bump: () => JSON.parse('"huge"'),
				}),
			},
			packages: [
				{
					package: widgets,
					files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
				},
			],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(loose, {
						packages: [{ package: widgets, changes: [retries] }],
					}),
				),
			),
		).toMatchObject({ reason: "InvalidBump", subjects: ["add-retries"] });
	});

	it("encodes lines as strings for output", () => {
		const line = SemVerStrategy.lineOf(SemVer.parseUnsafe("2.0.0-beta.3"), [
			SemVer.parseUnsafe("2.0.0-beta.3"),
			SemVer.parseUnsafe("1.5.2"),
		]);
		expect(line && JSON.stringify(SemVerStrategy.encodeLine(line))).toBe(
			'{"baseline":"1.5.2","target":"2.0.0","tag":"beta","counter":3}',
		);
	});
});

// Type-checked only; never run.
const resolveTyped = () =>
	Effect.gen(function* () {
		const resolved = yield* ReleaseFiles.resolve(group, {
			input: { pre: { tag: "beta", continue: false } },
			packages: [
				{
					package: widgets,
					version: semver,
					input: { target: "3.0.0" },
					changes: [retries],
				},
				react,
				site,
			],
		});
		const [first] = resolved.input.packages;
		expectTypeOf(first.input).toEqualTypeOf<{ readonly target: "3.0.0" }>();
		expectTypeOf(first.previous).toEqualTypeOf<string>();
		expectTypeOf(first.changes).toEqualTypeOf<readonly [typeof retries]>();
		return resolved;
	});

describe("resolve keeps selection fields", () => {
	it("types each entry's own fields after resolution", () => {
		expect(typeof resolveTyped).toBe("function");
	});
});

describe("strategy input validation", () => {
	const app = Package.make("app", { history: historyOf(["7"]) });
	const files = ReleaseFiles.at("apps/app", { manifest: "package.json" });
	// Rejects steps below 1 and fills in a default step of 2.
	const positive = schemaOf<Step>((value) => {
		const step = stepOf(value) ?? 2;
		return step < 1
			? { issues: [{ message: "must be at least 1", path: ["step"] }] }
			: { value: { step } };
	});
	const stepper = (input: StandardSchemaV1<unknown, Step>) =>
		VersionStrategy.make<ProjectMetadata, number, Step>({
			name: "stepper",
			scheme: VersionScheme.make<number>({
				name: "build-number",
				decode: (id) => Result.succeed(Number(id)),
				encode: String,
				order: Order.Number,
			}),
			input,
			calculate: ({ participants, input: given }) => ({
				version: (participants[0]?.previous ?? 0) + (given?.step ?? 100),
			}),
		});
	const shared = (input: StandardSchemaV1<unknown, Step>) =>
		ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: stepper(input) },
			packages: [{ package: app, files }],
		});
	const own = (input: StandardSchemaV1<unknown, Step>) =>
		ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: calendar },
			packages: [{ package: app, files, versioning: stepper(input) }],
		});

	it("passes the schema's output to the strategy", () => {
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(shared(positive), {
							packages: [{ package: app, changes: [headers] }],
						}),
					),
				),
			),
		).toEqual(["9"]);
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(own(positive), {
							packages: [{ package: app, changes: [headers] }],
						}),
					),
				),
			),
		).toEqual(["9"]);
	});

	it("refuses input the schema rejects, at the plan and per package", () => {
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(shared(positive), {
						input: { step: 0 },
						packages: [{ package: app, changes: [headers] }],
					}),
				),
			),
		).toMatchObject({
			reason: "InvalidInput",
			message: "The plan's input is not valid input for stepper: step: must be at least 1",
			subjects: ["stepper"],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(own(positive), {
						packages: [{ package: app, changes: [headers], input: { step: 0 } }],
					}),
				),
			),
		).toMatchObject({
			reason: "InvalidInput",
			message: "app's input is not valid input for stepper: step: must be at least 1",
		});
	});

	it("refuses asynchronous validation", () => {
		const later = schemaOf<Step>(async (value) => ({ value: stepInput(value) }));

		const packages = [{ package: app, changes: [headers] }];

		for (const release of [shared(later), own(later)]) {
			const draft = ReleaseDraft.make(release, { packages });
			expect(failure(ReleasePlan.calculate(draft))).toMatchObject({
				reason: "InvalidInput",
				subjects: ["stepper"],
			});
		}
	});

	it("refuses any thenable result, such as a Promise from another realm", () => {
		// A Promise from another realm has that realm's prototype, so `instanceof` misses it.
		const foreignPromise = () => {
			const promise = Promise.resolve<StandardSchemaV1.Result<Step>>({ value: { step: 4 } });
			// oxlint-disable-next-line unicorn/no-thenable, typescript/unbound-method -- the stand-in prototype plays the other realm's Promise
			Object.setPrototypeOf(promise, { then: Promise.prototype.then });
			return promise;
		};
		expect(foreignPromise()).not.toBeInstanceOf(Promise);
		const foreign = schemaOf<Step>(foreignPromise);
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(shared(foreign), {
						packages: [{ package: app, changes: [headers] }],
					}),
				),
			),
		).toMatchObject({ reason: "InvalidInput", subjects: ["stepper"] });
	});

	it("does not read input for a literal version", () => {
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(shared(positive), {
							version: "20",
							input: { step: 0 },
							packages: [{ package: app, changes: [headers] }],
						}),
					),
				),
			),
		).toEqual(["20"]);
	});

	it("requires input when the strategy's input type does not accept undefined", () => {
		let calls = 0;
		const required = VersionStrategy.make<ProjectMetadata, number, { readonly step: number }>({
			name: "required",
			scheme: VersionScheme.make<number>({
				name: "build-number",
				decode: (id) => Result.succeed(Number(id)),
				encode: String,
				order: Order.Number,
			}),
			input: schemaOf<{ readonly step: number }>((value) => {
				const step = stepOf(value);
				return step === undefined
					? { issues: [{ message: "step is required" }] }
					: { value: { step } };
			}),
			calculate: ({ participants, input }) => {
				calls++;
				return { version: (participants[0]?.previous ?? 0) + input.step };
			},
		});
		const fresh = Package.make("fresh", { history: historyOf([]) });
		const initial = ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: required },
			packages: [{ package: fresh, initial: "7" }],
		});
		const first = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(initial, {
					input: { step: 3 },
					packages: [{ package: fresh, changes: [headers] }],
				}),
			),
		);
		expect(ids(first)).toEqual(["7"]);
		expect(calls).toBe(0);
		const sharedRequired = ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: required },
			packages: [{ package: app, files }],
		});
		const packages = [{ package: app, changes: [headers] }];
		// @ts-expect-error the shared strategy requires input.
		const missing = ReleaseDraft.make(sharedRequired, { packages });
		expect(failure(ReleasePlan.calculate(missing)).reason).toBe("InvalidInput");
		expect(
			ids(
				success(
					ReleasePlan.calculate(
						ReleaseDraft.make(sharedRequired, {
							input: { step: 3 },
							packages: [{ package: app, changes: [headers] }],
						}),
					),
				),
			),
		).toEqual(["10"]);

		const ownRequired = ReleaseGroup.make("app", {
			definitions: { change: ProjectChange },
			versioning: { strategy: calendar },
			packages: [{ package: app, files, versioning: required }],
		});
		expect(
			success(ReleasePlan.calculate(ReleaseDraft.make(ownRequired, { packages: [] })))
				.unchanged[0]?.version,
		).toBe("7");
		// @ts-expect-error a bare package cannot carry the input its strategy requires.
		const bare = ReleaseDraft.make(ownRequired, { packages: [app] });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(bare)).reason).toBe("InvalidInput");
		// @ts-expect-error the package's own strategy requires input.
		const draft = ReleaseDraft.make(ownRequired, { packages });
		// @ts-expect-error Calculation checks the draft's packages again.
		expect(failure(ReleasePlan.calculate(draft)).reason).toBe("InvalidInput");
	});
});

describe("strategy boundaries", () => {
	const onLine = Package.make("@acme/beta-two", {
		history: historyOf(["1.0.0", "2.0.0-beta.1"]),
	});
	const otherLine = Package.make("@acme/beta-three", {
		history: historyOf(["1.0.0", "3.0.0-beta.1"]),
	});
	const lines = ReleaseGroup.make("lines", {
		definitions: { change: ProjectChange },
		versioning: { strategy: semver },
		packages: [
			{
				package: onLine,
				files: ReleaseFiles.at("packages/two", { manifest: "package.json" }),
			},
			{
				package: otherLine,
				files: ReleaseFiles.at("packages/three", { manifest: "package.json" }),
			},
		],
	});
	const changed = [
		{ package: onLine, changes: [headers] },
		{ package: otherLine, changes: [headers] },
	] as const;

	it("refuses to start one line from participants on different lines", () => {
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(lines, {
						input: { pre: { tag: "rc", continue: false }, target: "4.0.0" },
						packages: changed,
					}),
				),
			),
		).toMatchObject({
			reason: "PrereleaseContext",
			subjects: ["@acme/beta-two", "@acme/beta-three"],
		});
	});

	it("refuses a SemVer target with build metadata, but keeps literal versions exact", () => {
		const solo = ReleaseGroup.make("solo", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
			packages: [
				{
					package: widgets,
					files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
				},
			],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(solo, {
						input: { target: "2.0.0+build.1" },
						packages: [{ package: widgets, changes: [timeout] }],
					}),
				),
			),
		).toMatchObject({ reason: "InvalidVersion", subjects: ["2.0.0+build.1"] });
		const literal = success(
			ReleasePlan.calculate(
				ReleaseDraft.make(solo, {
					version: "2.0.0+build.1",
					packages: [{ package: widgets, changes: [timeout] }],
				}),
			),
		);
		expect(literal.versions.map((planned) => planned.version.id)).toEqual(["2.0.0+build.1"]);
	});

	it("refuses a derived line baseline with build metadata", () => {
		const built = Package.make("@acme/built", {
			history: historyOf(["1.0.0+build", "2.0.0-beta.0"]),
		});
		const solo = ReleaseGroup.make("built", {
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
			packages: [
				{
					package: built,
					files: ReleaseFiles.at("packages/built", { manifest: "package.json" }),
				},
			],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(solo, {
						input: { pre: { tag: "beta", continue: true } },
						packages: [{ package: built, changes: [headers] }],
					}),
				),
			),
		).toMatchObject({ reason: "InvalidVersion", subjects: ["1.0.0+build"] });
	});

	it("reports a PlanError thrown by a custom strategy as an invalid result", () => {
		const forged = VersionStrategy.make<ProjectMetadata, SemVerStrategy.Version>({
			name: "forged",
			scheme: SemVerStrategy.scheme,
			calculate: () => {
				throw new PlanError({ reason: "Downgrade", message: "fake", subjects: [] });
			},
		});
		const solo = ReleaseGroup.make("solo", {
			definitions: { change: ProjectChange },
			versioning: { strategy: forged },
			packages: [
				{
					package: widgets,
					files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
				},
			],
		});
		expect(
			failure(
				ReleasePlan.calculate(
					ReleaseDraft.make(solo, {
						packages: [{ package: widgets, changes: [timeout] }],
					}),
				),
			),
		).toMatchObject({
			reason: "InvalidStrategyResult",
			message: "forged threw instead of refusing: fake",
			subjects: ["forged"],
		});
	});
});
