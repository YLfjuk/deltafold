import { issue, ReleaseChange, toDiagnostic } from "@deltafold/release";
import type { DependencyMetadata, DependencyRecord, Reason } from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Definitions, Release, Version } from "deltafold";
import { Changelog } from "deltafold/changelog";
import type { Diagnostic } from "deltafold/diagnostic";

type Equals<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;

const version = Version.make("1.0.1", { changes: [] });
const ProjectChange = ReleaseChange.define();
const ProjectRelease = Release.define<DependencyMetadata>();

export const definitions = Definitions.make({ change: ProjectChange, release: ProjectRelease });
export const fix = definitions.change.make("fix-headers", { bump: "patch" })`Escape headers.`;

export const unchanged = ProjectRelease.make(version, {});
export const dependencyOnly = ProjectRelease.make(version, {
	dependencies: [
		{ dependency: "@acme/core", kind: "peer", from: "^1.0.0", to: "^2.0.0", version: "2.0.0" },
		{ dependency: "@acme/tools", kind: "prod", version: "1.1.0" },
	],
});
export const kind: Equals<(typeof dependencyOnly.metadata.dependencies)[0]["kind"], "peer"> = true;

export const releases: ReadonlyArray<Release.Release<DependencyMetadata>> = [
	unchanged,
	dependencyOnly,
];
export const changelog = Changelog.make<DependencyMetadata>({
	plugins: [ReleaseChangelog.dependencies()],
});
export const sameMetadata: Equals<DependencyMetadata, ReleaseChangelog.DependencyMetadata> = true;
export const sameRecord: Equals<DependencyRecord, ReleaseChangelog.DependencyRecord> = true;

export const diagnostic: Diagnostic.Diagnostic<Reason> = toDiagnostic(
	issue("GroupId", "A release group needs a stable identifier."),
);

// @ts-expect-error the changelog's record type needs a kind too.
export const record: ReleaseChangelog.DependencyRecord = { dependency: "@acme/core", version: "2" };
// @ts-expect-error the changelog's metadata type lists records too.
export const metadata: ReleaseChangelog.DependencyMetadata = { dependencies: "@acme/core" };
// @ts-expect-error a dependency record needs a kind.
ProjectRelease.make(version, { dependencies: [{ dependency: "@acme/core", version: "2.0.0" }] });
// @ts-expect-error `dependencies` lists records.
ProjectRelease.make(version, { dependencies: "@acme/core" });
// @ts-expect-error "huge" is not a bump.
definitions.change.make("fix-headers", { bump: "huge" });
