import { Order, Result, Schema } from "effect";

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
import type { DependencyMetadata, PlanError } from "@deltafold/release";
import { Definitions, History, Package, Release, Version } from "deltafold";

type Equals<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;

const packageAt = <const N extends string>(name: N, id: string) =>
	Package.make(name, {
		history: History.make({ versions: [Version.make(id, { changes: [] })], migrations: [] }),
	});

const widgets = packageAt("@acme/widgets", "1.5.2");
const adapter = packageAt("@acme/adapter", "1.4.0");
const site = packageAt("@acme/site", "7");
const fresh = Package.make("@acme/fresh", {
	history: History.make({ versions: [], migrations: [] }),
});
const stranger = packageAt("@acme/stranger", "1.0.0");

const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();
const definitions = Definitions.make({
	change: ProjectChange,
	release: Release.define<DependencyMetadata>(),
});
const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`Add retries.`;

const build = VersionStrategy.make({
	name: "build",
	definitions,
	scheme: VersionScheme.make<number>({
		name: "build",
		decode: (id) => (/^\d+$/.test(id) ? Result.succeed(Number(id)) : Result.fail(id)),
		encode: String,
		order: Order.Number,
	}),
	input: Schema.toStandardSchemaV1(Schema.Struct({ step: Schema.Finite })),
	calculate: ({ participants, input }) => ({
		version: input.step,
		details: {
			areas: participants.flatMap(({ changes }) =>
				changes.map((change) => change.metadata.area),
			),
		},
	}),
});

const strategy = SemVerStrategy.make({ definitions, bump: (change) => change.metadata.bump });

export const group = ReleaseGroup.make("widgets", {
	packages: [
		widgets,
		adapter,
		{ package: fresh, initial: "0.1.0" },
		{ package: site, versioning: build },
	],
	definitions,
	versioning: {
		strategy,
		baseline: { select: "highest", maxDrift: "minor" },
		drift: "patch",
	},
});

export const draft = ReleaseDraft.make(group, {
	packages: [{ package: widgets, changes: [retries] }],
});
export const result = ReleasePlan.calculate(draft);
export const failure: Equals<Result.Result.Failure<typeof result>, PlanError> = true;

type Plan = Result.Result.Success<typeof result>;
export const details: Equals<
	Plan["versions"][number]["details"],
	SemVerStrategy.Details | { areas: Array<"api" | "docs"> } | undefined
> = true;
export const release: Equals<
	Plan["group"]["config"]["definitions"]["release"],
	Release.Definition<DependencyMetadata> | undefined
> = true;

const added = { package: site, changes: [retries], input: { step: 8 } };
export const edited = ReleasePlan.calculate({ ...draft, packages: [...draft.packages, added] });
export const exact = ReleasePlan.calculate({ ...draft, version: "2.0.0", input: {} });
export const first = ReleasePlan.calculate({
	...draft,
	packages: [{ package: fresh, changes: [retries] }],
});
export const structural = ReleaseGroup.make("widgets", {
	...group.config,
	definitions: { change: ProjectChange },
});
export const named: typeof draft = { ...draft, version: "2.0.0" };
export const namedResult = ReleasePlan.calculate(named);

const entries = [widgets, adapter].map((pkg) => ({ package: pkg, changes: [retries] }));
const entriesDraft = ReleaseDraft.make(group, { packages: entries });
export const reused: typeof entriesDraft = entriesDraft;
export const reusedResult = ReleasePlan.calculate(reused);
export const input: ReleaseDraft.Input<typeof group, typeof entries> = { packages: entries };

export const planResolved = (
	resolved: ReleaseFiles.Resolved<
		ReleaseChange.Metadata & { readonly area: "api" | "docs" },
		SemVerStrategy.Version,
		SemVerStrategy.Input | undefined,
		SemVerStrategy.Details,
		typeof group.config.packages,
		readonly [{ readonly package: typeof widgets }]
	>,
) => ReleasePlan.calculate(ReleaseDraft.make(group, resolved.input));

const mapped = ReleaseGroup.make("mapped", {
	packages: [site, adapter].map((pkg) => ({ package: pkg, versioning: build })),
	definitions,
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
});
export const mappedDraft = ReleaseDraft.make(mapped, {
	packages: [{ package: adapter, input: { step: 2 } }],
});

const other = ReleaseGroup.make("other", {
	packages: [adapter, stranger],
	definitions,
	versioning: { strategy },
});

export const inline = ReleasePlan.calculate(
	ReleaseDraft.make(other, {
		packages: [
			{
				package: adapter,
				changes: [retries],
				version: SemVerStrategy.make({
					bump: (change) => (change.metadata.area === "api" ? "major" : "patch"),
				}),
			},
		],
	}),
);

export const resolvedInline = ReleaseFiles.resolve(other, {
	root: ".",
	packages: [
		{
			package: adapter,
			changes: [retries],
			version: SemVerStrategy.make({
				bump: (change) => (change.metadata.area === "api" ? change.metadata.bump : "patch"),
			}),
		},
	],
});
export const resolvedTypo = ReleaseFiles.resolve(other, {
	root: ".",
	packages: [
		{
			package: adapter,
			// @ts-expect-error the metadata has no such field.
			version: SemVerStrategy.make({ bump: (change) => change.metadata.bmp }),
		},
	],
});

const builds = ReleaseGroup.make("builds", {
	packages: [site],
	definitions,
	versioning: { strategy: build },
});
ReleaseDraft.make(builds, {
	packages: [site],
	input: { step: 9 },
	// @ts-expect-error a strategy without an input schema cannot read input.
	version: VersionStrategy.make({
		name: "blind",
		scheme: build.scheme,
		calculate: (context) => ({ version: context.input.step }),
	}),
});

for (const either of [group, other]) {
	const common = ReleaseDraft.make(either, { packages: [{ package: adapter }] });
	const again: typeof common = ReleaseDraft.make(either, { packages: [{ package: adapter }] });
	ReleasePlan.calculate(again);
	const empty = ReleaseDraft.make(either, { packages: [] });
	ReleasePlan.calculate({ ...empty, packages: [{ package: adapter, changes: [retries] }] });
	// @ts-expect-error only one of the groups contains this package.
	ReleaseDraft.make(either, { packages: [widgets] });
	// @ts-expect-error only one of the groups contains this package.
	ReleasePlan.calculate({ ...empty, packages: [{ package: widgets, changes: [retries] }] });
}

// @ts-expect-error the group does not contain this package.
ReleaseDraft.make(group, { packages: [stranger] });
// @ts-expect-error the build strategy requires a step.
ReleaseDraft.make(group, { packages: [{ package: site, changes: [retries] }] });
type SiteInput = ReleaseDraft.Input<typeof group, readonly [typeof site]>;
// @ts-expect-error named input still requires a step.
export const missing: SiteInput = { packages: [site] };
// @ts-expect-error a bare package cannot supply the step.
ReleaseDraft.make(group, { packages: [site] });
// @ts-expect-error every mapped registration requires a step.
ReleaseDraft.make(mapped, { packages: [{ package: adapter }] });
// @ts-expect-error shared packages take the draft's input.
ReleaseDraft.make(group, { packages: [{ package: widgets, input: {} }] });
// @ts-expect-error the shared strategy takes SemVer input.
ReleaseDraft.make(group, { packages: [], input: { step: 1 } });

// @ts-expect-error an edited draft cannot add a package from outside the group.
ReleasePlan.calculate({ ...draft, packages: [stranger] });
// @ts-expect-error an edited draft still needs the step.
ReleasePlan.calculate({ ...draft, packages: [...draft.packages, { package: site }] });
// @ts-expect-error an edited draft keeps the shared strategy's input type.
ReleasePlan.calculate({ ...draft, input: { step: 1 } });
// @ts-expect-error a group is not a draft.
ReleasePlan.calculate(group);

// @ts-expect-error a group needs a change factory.
ReleaseGroup.make("widgets", { ...group.config, definitions: { release: definitions.release } });
// @ts-expect-error plans come from ReleasePlan.calculate.
export const method = group.plan;
// @ts-expect-error plans come from ReleasePlan.calculate.
export const direct = ReleaseGroup.plan;
