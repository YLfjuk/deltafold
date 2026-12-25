// The homepage shows the region of this file. The rest declares what the snippet leaves out.
import { ReleaseChange } from "@deltafold/release";
import type { DependencyMetadata } from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { History, Package, Release, Version } from "deltafold";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";

const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();

const timeout = ProjectChange.make("rename-timeout", {
	bump: "major",
	area: "api",
})`Rename the timeout option to requestTimeout.`;
const v1_2 = Version.make("1.2.0", { changes: [] });
const v2 = Version.make("2.0.0", { previous: v1_2, changes: [timeout] });
const widgets = Package.make("@acme/widgets", {
	history: History.make({ versions: [v1_2, v2], migrations: [] }),
});
const releases = [
	Release.make(v2, {
		dependencies: [
			{
				dependency: "@acme/core",
				kind: "prod",
				from: "^1.0.0",
				to: "^1.1.0",
				version: "1.1.0",
			},
		],
	}),
];

// #region render
const changelog = Changelog.make<DependencyMetadata>({
	sections: ReleaseChangelog.bySignificance,
	plugins: [ReleaseChangelog.dependencies()],
});

const markdown = Markdown.render(changelog.history(widgets, { releases, versions: [v2] }));
// #endregion render

export { markdown };
