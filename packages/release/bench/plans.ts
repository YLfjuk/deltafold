import { bench } from "@ark/attest";

import {
	ReleaseChange,
	ReleaseDraft,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
} from "@deltafold/release";
import { History, Package, Version } from "deltafold";

const packageAt = <const N extends string>(name: N) =>
	Package.make(name, {
		history: History.make({
			versions: [Version.make("1.0.0", { changes: [] })],
			migrations: [],
		}),
	});

const ProjectChange = ReleaseChange.define();
const fix = ProjectChange.make("fix-headers", {
	bump: "patch",
})`Escape headers.`;
const core = packageAt("@acme/core");
const widgets = packageAt("@acme/widgets");
const strategy = SemVerStrategy.make({
	definitions: { change: ProjectChange },
	bump: (change) => change.metadata.bump,
});
const group = ReleaseGroup.make("widgets", {
	packages: [core, { package: widgets, versioning: "independent" }],
	definitions: { change: ProjectChange },
	versioning: { strategy },
});
const draft = ReleaseDraft.make(group, {
	packages: [{ package: core, changes: [fix] }],
});

bench("ReleaseGroup.make", () =>
	ReleaseGroup.make("widgets", {
		packages: [core, { package: widgets, versioning: "independent" }],
		definitions: { change: ProjectChange },
		versioning: { strategy },
	})).types([56, "instantiations"]);

bench("ReleaseDraft.make", () =>
	ReleaseDraft.make(group, { packages: [{ package: core, changes: [fix] }] })).types([
	1174,
	"instantiations",
]);

bench("ReleasePlan.calculate", () => ReleasePlan.calculate(draft)).types([650, "instantiations"]);

// The other cases reuse a group and draft that are already checked.
bench("new group to plan", () => {
	const site = packageAt("@acme/site");
	const docs = packageAt("@acme/docs");
	const pages = ReleaseGroup.make("pages", {
		packages: [site, { package: docs, versioning: "independent" }],
		definitions: { change: ProjectChange },
		versioning: { strategy },
	});

	return ReleasePlan.calculate(
		ReleaseDraft.make(pages, { packages: [{ package: site, changes: [fix] }] }),
	);
}).types([2867, "instantiations"]);

bench("edited draft", () =>
	ReleasePlan.calculate({
		...draft,
		packages: [...draft.packages, { package: widgets, changes: [fix] }],
	})).types([1754, "instantiations"]);
