import { DependentsPolicy, ReleaseGroup, ReleaseFiles, SemVerStrategy } from "@deltafold/release";
import { ProjectChange } from "./.deltafold/change.ts";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

export const group = ReleaseGroup.make("fixture-widgets", {
	packages: [
		{
			package: widgets,
			files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
		},
		{
			package: adapter,
			files: ReleaseFiles.at("packages/adapter", { manifest: "package.json", index: false }),
		},
	],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	dependents: DependentsPolicy.auto(),
	replacements: [
		{
			files: ["packages/widgets/src/*.ts", "docs/*.md"],
			match: "@next",
			versionOf: widgets,
		},
	],
});
