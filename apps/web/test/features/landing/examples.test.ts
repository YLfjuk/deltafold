import { Result } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
	DependentsPolicy,
	Release,
	ReleaseChange,
	ReleaseFiles,
	SemVerStrategy,
} from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Action, History, Migration, Package, Shortcut, Version } from "deltafold";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";
import {
	changelogMarkdown,
	releaseVersions,
	upgradeInstructions,
	upgradeRoute,
} from "@/features/landing/examples";

// Each test declares what the homepage snippet leaves out, then makes the call it shows.

const RenameKey = Action.define<{ file: string; from: string; to: string }>("config.rename", {
	describe: ({ file, from, to }) => `In ${file}, rename "${from}" to "${to}"`,
});

const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();

const packageAt = (name: string, id: string) =>
	Package.make(name, {
		history: History.make({ versions: [Version.make(id, { changes: [] })], migrations: [] }),
	});

describe("homepage examples", () => {
	it("resolves the upgrade plan through the shortcut", () => {
		const renameRetries = RenameKey.make("rename-retries", {
			file: "app.json",
			from: "retries",
			to: "maxRetries",
		});
		const renameTimeout = RenameKey.make("rename-timeout", {
			file: "app.json",
			from: "timeout",
			to: "requestTimeout",
		});
		const v1 = Version.make("1.0.0", { changes: [] });
		const v1_2 = Version.make("1.2.0", { previous: v1, changes: [] });
		const v2 = Version.make("2.0.0", { previous: v1_2, changes: [] });
		const toV1_2 = Migration.make("1.0.0-to-1.2.0", { from: v1, to: v1_2 })`${renameRetries}`;
		const toV2 = Migration.make("1.2.0-to-2.0.0", { from: v1_2, to: v2 })`${renameTimeout}`;
		const directToV2 = Migration.make("direct-to-2.0.0", {
			from: v1,
			to: v2,
		})`${renameRetries}${renameTimeout}`;

		const fastPath = Shortcut.make("1-to-2", {
			from: v1,
			to: v2,
			replaces: [toV1_2, toV2],
			migrations: [directToV2],
		});

		const history = History.make({
			versions: [v1, v1_2, v2],
			migrations: [toV1_2, toV2],
			shortcuts: [fastPath],
		});

		const resolved = History.resolve(history, {
			from: "1.0.0",
			to: "2.0.0",
			policy: "prefer-shortcuts",
		});

		if (Result.isFailure(resolved)) throw resolved.failure;
		expect(resolved.success.route.id).toBe(upgradeRoute);
		expect(
			resolved.success.occurrences.map((occurrence) => occurrence.action.description),
		).toEqual(upgradeInstructions);
	});

	it("plans the release of a pending change", () => {
		const widgets = packageAt("@acme/widgets", "1.2.0");
		const adapter = packageAt("@acme/adapter", "1.2.0");
		const release = Release.make("widgets", {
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
			change: ProjectChange,
			version: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
			dependents: DependentsPolicy.propose(),
		});

		const timeout = ProjectChange.make("rename-timeout", {
			bump: "major",
			area: "api",
		})`Rename timeout to requestTimeout.`;

		const planned = release.plan({
			packages: [{ package: widgets, changes: [timeout] }, adapter],
		});

		if (Result.isFailure(planned)) throw planned.failure;
		expect(
			planned.success.versions.map((version) => [
				version.package,
				version.version.id,
				version.reason,
			]),
		).toEqual(releaseVersions);
	});

	it("renders the changelog", () => {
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
			Version.withMetadata(v2, {
				dependencies: [
					{
						dependency: "@acme/core",
						field: "dependencies",
						from: "^1.0.0",
						to: "^1.1.0",
						version: "1.1.0",
					},
				],
			}),
		];

		const changelog = Changelog.make<ReleaseChangelog.DependencyMetadata>({
			sections: ReleaseChangelog.bySignificance,
			plugins: [ReleaseChangelog.dependencies()],
		});

		const rendered = Markdown.render(changelog.history(widgets, { releases, versions: [v2] }));
		expect(rendered.trim()).toBe(changelogMarkdown);
	});
});
