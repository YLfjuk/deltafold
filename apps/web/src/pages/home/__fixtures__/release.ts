// The homepage shows the regions of this file. The rest declares what the snippet leaves out.
import { Result } from "effect";

import {
	DependentsPolicy,
	ReleaseChange,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
} from "@deltafold/release";
import { History, Package, Version } from "deltafold";

const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();

const packageAt = (name: string, id: string) =>
	Package.make(name, {
		history: History.make({ versions: [Version.make(id, { changes: [] })], migrations: [] }),
	});

const widgets = packageAt("@acme/widgets", "1.2.0");
const adapter = packageAt("@acme/adapter", "1.2.0");
const group = ReleaseGroup.make("widgets", {
	packages: [
		{
			package: widgets,
			files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
		},
		{
			package: adapter,
			files: ReleaseFiles.at("packages/adapter", { manifest: "package.json" }),
		},
	],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	dependents: DependentsPolicy.auto(),
});

// #region change
// A pending change, usually kept in .deltafold/changes/
const timeout = ProjectChange.make("rename-timeout", {
	bump: "major",
	area: "api",
})`Rename timeout to requestTimeout.`;

const draft = ReleaseDraft.make(group, {
	packages: [{ package: widgets, changes: [timeout] }, adapter],
});
const planned = ReleasePlan.calculate(draft);
// #endregion change

// #region plan
if (Result.isFailure(planned)) throw planned.failure;

const versions = planned.success.versions.map((next) => [
	next.package,
	next.version.id,
	next.reason,
]);
// [
//   ["@acme/widgets", "2.0.0", "changes"],
//   ["@acme/adapter", "2.0.0", "alignment"],
// ]
// #endregion plan

export { versions };
