import { Effect, Order, Result, Schema } from "effect";

import {
	DependentsPolicy,
	ReleaseChange,
	ReleaseDraft,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
	VersionScheme,
	VersionStrategy,
} from "@deltafold/release";
import type { PrepareError, ReleaseFiles } from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { definePackage, Workspace } from "@deltafold/release/workspace";
import type { Adapter, ManifestHandler, PackageRegistration } from "@deltafold/release/workspace";
import { History, Package, Version } from "deltafold";

type Equals<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;

export const widgets = Package.make("@acme/widgets", {
	history: History.make({ versions: [Version.make("1.5.2", { changes: [] })], migrations: [] }),
});
const parser = Package.make("acme-parser", {
	history: History.make({ versions: [Version.make("0.4.0", { changes: [] })], migrations: [] }),
});

// A registration module exports the model by name and its registration as the default.
// oxlint-disable-next-line import/no-default-export -- the loader reads the default export
export default definePackage(widgets, {
	adapter: Npm,
	manifest: Npm.manifest({ path: "package.template.json" }),
	ranges: Npm.ranges,
	requirements: [
		{ dependency: parser, kind: "build" },
		{ dependency: "@acme/codegen", kind: "codegen", range: "^1.0.0" },
	],
});

export const registration = definePackage(widgets);
export const keepsName: Equals<(typeof registration)["package"]["name"], "@acme/widgets"> = true;
export const anyRegistration: PackageRegistration = registration;

export const Gem: Adapter = {
	manifest: ({ path = "gem.txt" } = {}) => ({
		name: "gem",
		path,
		kinds: ["prod"],
		read: (text) =>
			text === ""
				? Result.fail("it is empty")
				: Result.succeed({ name: text, private: false, requirements: [] }),
		setRange: () => Result.fail("it declares no ranges"),
	}),
	ranges: { check: () => "preserved", rewrite: () => undefined },
};

const workspace = Workspace.make({
	adapter: Npm,
	packages: [
		{ dir: "packages/widgets", package: widgets },
		{ dir: "crates/parser", package: parser, adapter: Gem },
	],
});

const ProjectChange = ReleaseChange.define();
const retries = ProjectChange.make("add-retries", { bump: "minor" })`Add retries.`;
const group = ReleaseGroup.make("widgets", {
	packages: [widgets, parser],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	dependents: (context) => DependentsPolicy.auto({ external: "edit" })(context),
});

export const resolves = Effect.gen(function* () {
	yield* Workspace.resolve(workspace, group, {
		packages: [{ package: widgets, changes: [retries] }],
		manifests: ["examples/*/package.json"],
	});
	yield* Workspace.resolve(workspace, group, {
		// @ts-expect-error the group does not contain this package.
		packages: [Package.make("@acme/other", { history: widgets.history })],
	});
	yield* Workspace.resolve(workspace, group, {
		packages: [],
		// @ts-expect-error the workspace already has the root.
		root: ".",
	});
});

type Resolved = Workspace.Resolved<
	ReleaseChange.Metadata,
	SemVerStrategy.Version,
	SemVerStrategy.Input | undefined,
	SemVerStrategy.Details,
	readonly [{ readonly package: typeof widgets }]
>;
export const plan = ({ input }: Resolved) => {
	const draft = ReleaseDraft.make(group, input);
	return ReleasePlan.calculate({ ...draft, dependents: DependentsPolicy.explicit() });
};
export const previous: Equals<Resolved["input"]["packages"][0]["previous"], string | undefined> =
	true;
export const prepareOptions = ({ snapshot }: Resolved): ReleaseFiles.PrepareOptions => ({
	pending: ["changes/*.ts"],
	snapshot,
});
export const refusal = (error: PrepareError) => error.issues.map(({ reason }) => reason);

const site = Package.make("@acme/site", {
	history: History.make({ versions: [Version.make("7", { changes: [] })], migrations: [] }),
});
const build = VersionStrategy.make({
	name: "build",
	definitions: { change: ProjectChange },
	scheme: VersionScheme.make<number>({
		name: "build",
		decode: (id) => (/^\d+$/.test(id) ? Result.succeed(Number(id)) : Result.fail(id)),
		encode: String,
		order: Order.Number,
	}),
	input: Schema.toStandardSchemaV1(Schema.Struct({ step: Schema.Finite })),
	calculate: ({ input }) => ({ version: input.step }),
});
const mixed = ReleaseGroup.make("mixed", {
	packages: [widgets, { package: site, versioning: build }],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
});
type SiteEntry = { readonly package: typeof site; readonly input: { readonly step: number } };
const entries: Array<typeof widgets | SiteEntry> = [widgets, { package: site, input: { step: 2 } }];

// Each entry of an array keeps the input that its own strategy requires.
export const calculatesMixed = Effect.gen(function* () {
	const { input } = yield* Workspace.resolve(workspace, mixed, { packages: entries });

	return Result.isSuccess(ReleasePlan.calculate(ReleaseDraft.make(mixed, input)));
});

// @ts-expect-error first versions belong to the release group.
definePackage(widgets, { initial: "1.0.0" });
// @ts-expect-error a name is not a package model.
definePackage("@acme/widgets");
// @ts-expect-error the location comes from the module's path.
definePackage(widgets, { dir: "packages/widgets" });
// @ts-expect-error the registered package is the dependent.
definePackage(widgets, { requirements: [{ dependency: parser, dependent: widgets }] });
// @ts-expect-error an adapter creates its manifest handler.
definePackage(widgets, { manifest: Npm.manifest });
// @ts-expect-error a workspace names its adapter.
Workspace.make({ packages: [] });
// @ts-expect-error a registered package needs a directory.
Workspace.make({ adapter: Npm, packages: [{ package: widgets }] });
// @ts-expect-error an ecosystem adapter handles ranges too.
export const partial: Adapter = { manifest: Npm.manifest };
// @ts-expect-error a handler lists the kinds its format declares.
export const kinds: ManifestHandler = { ...Gem.manifest(), kinds: undefined };
