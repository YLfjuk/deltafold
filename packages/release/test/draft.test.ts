import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Order, Result, Schema } from "effect";

import {
	ReleaseChange,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
	VersionScheme,
	VersionStrategy,
} from "@deltafold/release";
import type { DependencyMetadata } from "@deltafold/release";
import { Change, Definitions, History, Package, Release, Version } from "deltafold";
import { memoryFs } from "./__fixtures__/memory-fs.ts";
import { headers, ProjectChange, retries, timeout } from "./__fixtures__/packages.ts";
import type { ProjectMetadata } from "./__fixtures__/packages.ts";

const packageAt = <const N extends string>(name: N, id: string) =>
	Package.make(name, {
		history: History.make({ versions: [Version.make(id, { changes: [] })], migrations: [] }),
	});

const widgets = packageAt("widgets", "1.5.2");
const react = packageAt("react", "1.5.2");
const site = packageAt("site", "7");
const stranger = packageAt("stranger", "1.0.0");

const build = VersionStrategy.make({
	name: "build",
	definitions: { change: ProjectChange },
	scheme: VersionScheme.make<number>({
		name: "build",
		decode: (id) =>
			/^\d+$/.test(id) ? Result.succeed(Number(id)) : Result.fail(`"${id}" is not a build.`),
		encode: String,
		order: Order.Number,
	}),
	input: Schema.toStandardSchemaV1(Schema.Struct({ step: Schema.Finite })),
	calculate: ({ participants, input }) => ({
		version: (participants[0]?.previous ?? 0) + input.step,
		details: { areas: participants[0]?.changes.map((change) => change.metadata.area) },
	}),
});

const semver = SemVerStrategy.make({
	definitions: { change: ProjectChange },
	bump: (change) => change.metadata.bump,
});

const group = ReleaseGroup.make("widgets", {
	packages: [widgets, react, { package: site, versioning: build }],
	definitions: { change: ProjectChange, release: Release.define<DependencyMetadata>() },
	versioning: { strategy: semver },
});

const draft = ReleaseDraft.make(group, { packages: [{ package: widgets, changes: [headers] }] });

const ids = (result: Result.Result<ReleasePlan.ReleasePlan, Error>) => {
	if (Result.isFailure(result)) throw result.failure;

	return result.success.versions.map((planned) => `${planned.package}@${planned.version.id}`);
};

const reason = <A>(result: Result.Result<A, { readonly reason: string }>) =>
	Result.isFailure(result) ? result.failure.reason : undefined;

const at = (name: string) => ({
	files: ReleaseFiles.at(name, { manifest: "package.json" }),
});

const manifest = (name: string, version: string) => JSON.stringify({ name, version });

describe("editing a draft", () => {
	it("calculates a copy without changing the original draft or its plan", () => {
		const before = ReleasePlan.calculate(draft);
		const breaking = {
			...draft,
			packages: [
				...draft.packages,
				{ package: react, changes: [timeout] },
				{ package: site, changes: [headers], input: { step: 3 } },
			],
		};
		const beta = { ...breaking, input: { pre: { tag: "beta", continue: false } } };

		expect(ids(ReleasePlan.calculate(breaking))).toEqual([
			"widgets@2.0.0",
			"react@2.0.0",
			"site@10",
		]);
		expect(ids(ReleasePlan.calculate(beta))).toEqual([
			"widgets@2.0.0-beta.0",
			"react@2.0.0-beta.0",
			"site@10",
		]);
		expect(ids(ReleasePlan.calculate({ ...draft, version: "3.0.0" }))).toEqual([
			"widgets@3.0.0",
			"react@3.0.0",
		]);
		expect(ids(before)).toEqual(["widgets@1.5.3", "react@1.5.3"]);
		expect(ReleasePlan.calculate(draft)).toEqual(before);
		expect(draft.packages).toEqual([{ package: widgets, changes: [headers] }]);
	});

	it("checks the copy's packages and input again", () => {
		const outside = { ...draft, packages: [{ package: stranger, changes: [headers] }] };
		// @ts-expect-error The group does not contain this package.
		expect(reason(ReleasePlan.calculate(outside))).toBe("OutsideGroup");

		const missing = { ...draft, packages: [{ package: site, changes: [headers] }] };
		// @ts-expect-error The build strategy needs a step.
		expect(reason(ReleasePlan.calculate(missing))).toBe("InvalidInput");

		const bare = { ...draft, packages: [site] };
		// @ts-expect-error A bare package has no step.
		expect(reason(ReleasePlan.calculate(bare))).toBe("InvalidInput");

		const wrong = { ...draft, input: { step: 3 } };
		// @ts-expect-error The shared strategy takes SemVer input.
		ReleasePlan.calculate(wrong);
		// @ts-expect-error A draft names its packages.
		ReleasePlan.calculate({ _tag: "ReleaseDraft", group });

		const Other = Change.define<{ readonly breaking: boolean }>();
		const foreign = Other.make("drop-node", { breaking: true })`Drop Node.js 22.`;
		const changed = { ...draft, packages: [{ package: widgets, changes: [foreign] }] };
		// @ts-expect-error The change comes from another factory.
		expect(reason(ReleasePlan.calculate(changed))).toBe("InvalidBump");
	});

	it("keeps the required input of a shared strategy", () => {
		const builds = ReleaseGroup.make("site", {
			packages: [site],
			definitions: { change: ProjectChange },
			versioning: { strategy: build },
		});
		const packages = [{ package: site, changes: [headers] }];
		const stepped = ReleaseDraft.make(builds, { packages, input: { step: 1 } });
		const { input, ...unset } = stepped;

		expect(ids(ReleasePlan.calculate({ ...stepped, input: { step: 5 } }))).toEqual(["site@12"]);
		expect(ids(ReleasePlan.calculate({ ...unset, input }))).toEqual(["site@8"]);
		// @ts-expect-error The build strategy needs a step.
		expect(reason(ReleasePlan.calculate(unset))).toBe("InvalidInput");
	});

	it("requires input from every branch of a conditional exact target", () => {
		for (const exact of [true, false]) {
			const selected = exact
				? { package: site, version: "9", changes: [headers] }
				: { package: site, changes: [headers] };
			// @ts-expect-error The branch without a version needs a step.
			const made = ReleaseDraft.make(group, { packages: [selected] });
			// @ts-expect-error The branch without a version needs a step.
			const copied = ReleasePlan.calculate({ ...draft, packages: [selected] });

			expect(made.packages).toEqual([selected]);
			expect(reason(copied)).toBe(exact ? undefined : "InvalidInput");

			const complete = exact
				? { package: site, version: "9", changes: [headers] }
				: { package: site, changes: [headers], input: { step: 1 } };
			expect(ids(ReleasePlan.calculate({ ...draft, packages: [complete] }))).toEqual([
				exact ? "site@9" : "site@8",
			]);
		}
	});

	it("keeps the input rules of each kind of override apart", () => {
		for (const exact of [true, false]) {
			const selected = exact
				? { package: site, version: "9", changes: [headers] }
				: { package: site, version: build, changes: [headers] };
			// @ts-expect-error The strategy needs a step.
			const made = ReleaseDraft.make(group, { packages: [selected] });
			// @ts-expect-error The strategy needs a step.
			const copied = ReleasePlan.calculate({ ...draft, packages: [selected] });

			expect(made.packages).toEqual([selected]);
			expect(reason(copied)).toBe(exact ? undefined : "InvalidInput");

			const complete = exact
				? { package: site, version: "9", changes: [headers] }
				: { package: site, version: build, changes: [headers], input: { step: 1 } };
			expect(ids(ReleasePlan.calculate({ ...draft, packages: [complete] }))).toEqual([
				exact ? "site@9" : "site@8",
			]);
		}
	});

	it("requires a strategy override's input when the other branch shares the draft's", () => {
		const builds = ReleaseGroup.make("site", {
			packages: [site],
			definitions: { change: ProjectChange },
			versioning: { strategy: build },
		});
		const empty = ReleaseDraft.make(builds, { packages: [], input: { step: 9 } });

		for (const own of [true, false]) {
			const selected = own
				? { package: site, version: build, changes: [headers] }
				: { package: site, changes: [headers] };
			// @ts-expect-error The override needs its own step.
			const made = ReleaseDraft.make(builds, { packages: [selected], input: { step: 9 } });
			// @ts-expect-error The override needs its own step.
			const copied = ReleasePlan.calculate({ ...empty, packages: [selected] });

			expect(made.packages).toEqual([selected]);
			expect(reason(copied)).toBe(own ? "InvalidInput" : undefined);

			const complete = own
				? { package: site, version: build, changes: [headers], input: { step: 1 } }
				: { package: site, changes: [headers] };
			expect(ids(ReleasePlan.calculate({ ...empty, packages: [complete] }))).toEqual([
				own ? "site@8" : "site@16",
			]);
		}
	});

	it("infers change metadata in an inline strategy override", () => {
		const shared = ReleaseGroup.make("widgets", {
			packages: [widgets, react],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
		});
		const base = ReleaseDraft.make(shared, {
			packages: [{ package: widgets, changes: [headers] }],
		});
		const member = ReleaseDraft.make(shared, {
			packages: [
				{
					package: widgets,
					changes: [headers],
					version: SemVerStrategy.make({
						bump: (change) => {
							expectTypeOf(change.metadata).toEqualTypeOf<ProjectMetadata>();
							return change.metadata.area === "api" ? "major" : "minor";
						},
					}),
				},
			],
		});
		const whole = ReleaseDraft.make(shared, {
			...base,
			version: SemVerStrategy.make({
				bump: (change) => (change.metadata.bump === "patch" ? "minor" : "major"),
			}),
		});
		const copied = ReleasePlan.calculate({
			...base,
			version: SemVerStrategy.make({
				bump: (change) => (change.metadata.bump === "patch" ? "major" : "minor"),
			}),
		});
		const [selection] = member.packages;

		expectTypeOf(selection.package).toEqualTypeOf(widgets);
		expectTypeOf(selection.version).toEqualTypeOf(semver);
		expect(Result.isSuccess(ReleasePlan.calculate(member))).toBe(true);
		expect(ids(ReleasePlan.calculate(whole))).toEqual(["widgets@1.6.0", "react@1.6.0"]);
		expect(ids(copied)).toEqual(["widgets@2.0.0", "react@2.0.0"]);
	});

	it("requires a schema before an inline strategy can read input", () => {
		const name = "step";
		const { scheme } = build;
		const input = Schema.toStandardSchemaV1(Schema.Struct({ step: Schema.Finite }));
		const step = VersionStrategy.make({
			name,
			definitions: { change: ProjectChange },
			scheme,
			input,
			calculate: (context) => ({ version: context.input.step }),
		});
		const builds = ReleaseGroup.make("site", {
			packages: [site],
			definitions: { change: ProjectChange },
			versioning: { strategy: step },
		});
		const own = ReleaseGroup.make("site", {
			packages: [{ package: site, versioning: step }],
			definitions: { change: ProjectChange },
			versioning: { strategy: semver },
		});
		const packages = [{ package: site, changes: [headers] }];
		const base = ReleaseDraft.make(builds, { packages, input: { step: 9 } });

		ReleaseDraft.make(own, {
			packages: [
				{
					package: site,
					input: { step: 2 },
					// @ts-expect-error Input needs a schema.
					version: VersionStrategy.make({
						name,
						scheme,
						calculate: (context) => ({ version: context.input.step }),
					}),
				},
			],
		});
		ReleaseDraft.make(builds, {
			packages,
			input: { step: 9 },
			// @ts-expect-error Input needs a schema.
			version: VersionStrategy.make({
				name,
				scheme,
				calculate: (context) => ({ version: context.input.step }),
			}),
		});
		ReleasePlan.calculate({
			...base,
			// @ts-expect-error Input needs a schema.
			version: VersionStrategy.make({
				name,
				scheme,
				calculate: (context) => ({ version: context.input.step }),
			}),
		});

		const member = ReleaseDraft.make(own, {
			packages: [
				{
					package: site,
					changes: [headers],
					input: { step: 2 },
					version: VersionStrategy.make({
						name,
						scheme,
						input,
						calculate: (context) => ({ version: context.input.step * 10 }),
					}),
				},
			],
		});
		const copied = ReleasePlan.calculate({
			...base,
			version: VersionStrategy.make({
				name,
				scheme,
				input,
				calculate: (context) => ({ version: context.input.step * 10 }),
			}),
		});

		expect(ids(ReleasePlan.calculate(member))).toEqual(["site@20"]);
		expect(ids(copied)).toEqual(["site@90"]);
	});

	it("checks a copied group again", () => {
		const { config } = group;
		const calculate = (copy: typeof group) =>
			reason(ReleasePlan.calculate({ ...draft, group: copy }));
		const twice = { ...group, config: { ...config, packages: [widgets, widgets] as const } };

		expect(reason(ReleasePlan.calculate({ ...draft, group: twice }))).toBe("DuplicatePackage");
		expect(calculate({ ...group, id: " " })).toBe("GroupId");
		expect(calculate({ ...group })).toBeUndefined();
	});

	it("does not let input data replace the attached group or tag", () => {
		const other = ReleaseGroup.make("other", { ...group.config, packages: [stranger] });
		const input = { packages: [widgets], group: other, _tag: "ReleasePlan" };
		const attached = ReleaseDraft.make(group, input);

		expect(attached.group).toBe(group);
		expect(attached._tag).toBe("ReleaseDraft");
		expectTypeOf(attached.group).toEqualTypeOf(group);
		expectTypeOf(attached._tag).toEqualTypeOf<"ReleaseDraft">();
	});

	it.effect("keeps the group and selection types through resolution", () => {
		const located = ReleaseGroup.make("widgets", {
			...group.config,
			packages: [
				{ package: widgets, ...at("widgets") },
				{ package: site, versioning: build, ...at("site") },
			],
		});
		return Effect.gen(function* () {
			const resolved = yield* ReleaseFiles.resolve(located, {
				packages: [{ package: site, changes: [headers], input: { step: 2 } }],
			});
			const loaded = ReleaseDraft.make(located, resolved.input);
			const [selection] = loaded.packages;

			expectTypeOf(loaded.group).toEqualTypeOf(located);
			expectTypeOf(selection.package).toEqualTypeOf(site);
			expectTypeOf(selection.input).toEqualTypeOf<{ readonly step: 2 }>();
			expect(ids(ReleasePlan.calculate(loaded))).toEqual(["site@9"]);

			const added = { ...loaded, packages: [selection, { package: stranger }] };
			// @ts-expect-error The group does not contain this package.
			expect(reason(ReleasePlan.calculate(added))).toBe("OutsideGroup");
		}).pipe(
			memoryFs({
				"widgets/package.json": manifest("widgets", "1.5.2"),
				"site/package.json": manifest("site", "7"),
			}).provide,
		);
	});
});

describe("named drafts and input", () => {
	it("reuses a draft's type for its copies", () => {
		const major: typeof draft = { ...draft, version: "2.0.0" };
		const named: ReleaseDraft.ReleaseDraft<typeof group, typeof draft.packages> = major;

		expectTypeOf(named).toEqualTypeOf(draft);
		expect(ids(ReleasePlan.calculate(named))).toEqual(["widgets@2.0.0", "react@2.0.0"]);
	});

	it("reuses the type of a draft with mapped packages", () => {
		const packages = [widgets, react].map((pkg) => ({ package: pkg, changes: [headers] }));
		const made = ReleaseDraft.make(group, { packages });
		const named: typeof made = made;

		expect(ids(ReleasePlan.calculate(named))).toEqual(["widgets@1.5.3", "react@1.5.3"]);
	});

	it("checks named input", () => {
		type Input<Ps extends ReadonlyArray<unknown>> = ReleaseDraft.Input<typeof group, Ps>;
		const input: Input<readonly [typeof react]> = { packages: [react], version: "4.0.0" };
		// @ts-expect-error A bare package has no step.
		const bare: Input<readonly [typeof site]> = { packages: [site] };
		// @ts-expect-error The group does not contain this package.
		const outside: Input<readonly [typeof stranger]> = { packages: [stranger] };
		// @ts-expect-error Name the selections, because the group alone does not decide their input.
		type Unnamed = ReleaseDraft.ReleaseDraft<typeof group>;

		expectTypeOf<Unnamed["group"]>().toEqualTypeOf(group);
		expect(ids(ReleasePlan.calculate(ReleaseDraft.make(group, input)))).toEqual([
			"widgets@4.0.0",
			"react@4.0.0",
		]);
		expect([bare.packages, outside.packages]).toEqual([[site], [stranger]]);
	});
});

describe("groups with different packages", () => {
	const versioning = { strategy: semver };
	const definitions = { change: ProjectChange };
	const first = ReleaseGroup.make("first", {
		packages: [widgets, react],
		definitions,
		versioning,
	});
	const second = ReleaseGroup.make("second", {
		packages: [site, react],
		definitions,
		versioning,
	});

	it("accepts a package that every possible group contains", () => {
		for (const either of [first, second]) {
			const changed = [{ package: react, version: "4.0.0", changes: [headers] }];
			const made = ReleaseDraft.make(either, { packages: changed });
			const named: typeof made = made;

			expect(ids(ReleasePlan.calculate(made))).toEqual(["react@4.0.0"]);
			expect(ids(ReleasePlan.calculate(named))).toEqual(["react@4.0.0"]);
			expect(ReleaseDraft.make(either, { packages: [react] }).packages).toEqual([react]);
		}
	});

	it("rejects a package that one possible group does not contain", () => {
		for (const either of [first, second]) {
			const empty = ReleaseDraft.make(either, { packages: [] });
			const expected = either === first ? undefined : "OutsideGroup";
			const wrapped = [{ package: widgets, version: "2.0.0" }];

			// @ts-expect-error Only the first group contains this package.
			ReleaseDraft.make(either, { packages: [widgets] });
			// @ts-expect-error Only the first group contains this package.
			ReleaseDraft.make(either, { packages: wrapped });
			// @ts-expect-error Only the first group contains this package.
			expect(reason(ReleasePlan.calculate({ ...empty, packages: [widgets] }))).toBe(expected);
			// @ts-expect-error Only the first group contains this package.
			expect(reason(ReleasePlan.calculate({ ...empty, packages: wrapped }))).toBe(expected);
		}
	});
});

describe("groups with different strategies", () => {
	const builds = ReleaseGroup.make("site", {
		packages: [site],
		definitions: { change: ProjectChange },
		versioning: { strategy: build },
	});
	const own = ReleaseGroup.make("site", {
		packages: [{ package: site, versioning: "independent" }],
		definitions: { change: ProjectChange },
		versioning: { strategy: semver },
	});

	it("accepts input that is valid for every possible group", () => {
		for (const either of [builds, own]) {
			const edited = ReleaseDraft.make(either, { packages: [site], input: { step: 1 } });

			expectTypeOf(edited.group).toEqualTypeOf<typeof builds | typeof own>();
			expect(edited.packages).toEqual([site]);
		}
	});

	it("requires the input that one possible group needs", () => {
		for (const either of [builds, own]) {
			// @ts-expect-error The build strategy needs a step.
			const edited = ReleaseDraft.make(either, { packages: [site] });
			expect(edited.group).toBe(either);
		}
	});
});

describe("definitions", () => {
	const plain = { change: ProjectChange, release: Release.define<DependencyMetadata>() };
	const config = { packages: [widgets, react], versioning: { strategy: semver } };

	it("accepts a plain object and Definitions.make alike", () => {
		const structural = ReleaseGroup.make("widgets", { ...config, definitions: plain });
		const made = ReleaseGroup.make("widgets", {
			...config,
			definitions: Definitions.make(plain),
		});
		const packages = [{ package: widgets, changes: [retries] }];

		expectTypeOf(made).toEqualTypeOf(structural);
		expect(ids(ReleasePlan.calculate(ReleaseDraft.make(made, { packages })))).toEqual(
			ids(ReleasePlan.calculate(ReleaseDraft.make(structural, { packages }))),
		);
	});

	it("carries the release metadata type to the plan", () => {
		const planned = Result.getOrThrow(ReleasePlan.calculate(draft));
		type Defined = NonNullable<typeof planned.group.config.definitions.release>;

		expectTypeOf<Defined>().toEqualTypeOf<Release.Definition<DependencyMetadata>>();
		expect(planned.group.config.definitions).toBe(group.config.definitions);
	});

	it("leaves release metadata open to write and unknown to read without a definition", () => {
		const open = ReleaseGroup.make("widgets", {
			...config,
			definitions: { change: ProjectChange },
		});
		type Defined = NonNullable<typeof open.config.definitions.release>;

		expectTypeOf<Parameters<Defined["make"]>[1]>().toBeUnknown();
		expectTypeOf<ReturnType<Defined["make"]>["metadata"]>().toBeUnknown();
		expect(open.config.definitions).not.toHaveProperty("release");
	});

	it("requires a change factory on groups and rejects unknown definitions", () => {
		// @ts-expect-error A group needs a change factory.
		ReleaseGroup.make("widgets", { ...config, definitions: { release: plain.release } });
		// @ts-expect-error A group needs definitions.
		ReleaseGroup.make("widgets", config);
		ReleaseGroup.make("widgets", {
			...config,
			// @ts-expect-error `releases` is not a definition.
			definitions: { change: ProjectChange, releases: plain.release },
		});
		ReleaseGroup.make("widgets", {
			...config,
			// @ts-expect-error The strategy reads bump metadata that this factory does not have.
			definitions: { change: Change.define<{ readonly breaking: boolean }>() },
		});
		expect(semver.name).toBe("semver");
	});

	it("infers a strategy's change metadata, standalone or inline", () => {
		expectTypeOf(semver).toEqualTypeOf(
			SemVerStrategy.make<ProjectMetadata>({ bump: (change) => change.metadata.bump }),
		);
		expectTypeOf<VersionStrategy.InputOf<typeof build>>().toEqualTypeOf<{
			readonly step: number;
		}>();
		expectTypeOf<VersionStrategy.VersionOf<typeof build>>().toEqualTypeOf<number>();
		expectTypeOf<VersionStrategy.DetailsOf<typeof build>>().toEqualTypeOf<{
			areas: Array<"api" | "docs"> | undefined;
		}>();

		const inline = ReleaseGroup.make("widgets", {
			packages: [widgets],
			definitions: Definitions.make({
				change: ReleaseChange.define<{ readonly team: 1 | 2 }>(),
			}),
			versioning: {
				strategy: SemVerStrategy.make({
					bump: (change) => {
						expectTypeOf(change.metadata.team).toEqualTypeOf<1 | 2>();
						return change.metadata.bump;
					},
				}),
			},
		});
		expect(inline.id).toBe("widgets");

		SemVerStrategy.make({
			// Release definitions say nothing about changes.
			definitions: { release: plain.release },
			// @ts-expect-error The change metadata is unknown.
			bump: (change) => change.metadata.bump,
		});
	});
});
