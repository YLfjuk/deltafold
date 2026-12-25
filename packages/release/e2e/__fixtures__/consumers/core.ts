import { Change, Definitions, History, Release, Version } from "deltafold";
import { Diagnostic } from "deltafold/diagnostic";
import { Release as SubpathRelease } from "deltafold/release";

type Equals<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;

type Metadata = { readonly channel: "stable" | "beta"; readonly commit?: string };

const version = Version.make("1.0.0", { changes: [] });
const ProjectChange = Change.define<{ readonly breaking: boolean }>();
const ProjectRelease = Release.define<Metadata>();

export const subpath: typeof ProjectRelease = SubpathRelease.define<Metadata>();

export const definitions = Definitions.make({ change: ProjectChange, release: ProjectRelease });
export const changeOnly = Definitions.make({ change: ProjectChange });
export const releaseOnly = Definitions.make({ release: ProjectRelease });
export const plain = {
	release: ProjectRelease,
} satisfies Definitions.Definitions<object, Metadata>;

export const release = definitions.release.make(version, { channel: "beta" });
export const literal: Equals<typeof release, Release.Release<{ readonly channel: "beta" }>> = true;
export const declared: Release.Release<Metadata> = release;

export const noMatches = Diagnostic.info("NoMatches", {
	message: "No files matched.",
	data: { filesInspected: 24, replacements: 0 },
});
export const noMatchesType: Equals<
	typeof noMatches,
	Diagnostic.Diagnostic<"NoMatches", { filesInspected: number; replacements: number }>
> = true;
export const diagnostics: ReadonlyArray<Diagnostic.Diagnostic> = [
	noMatches,
	...History.validate(History.make({ versions: [version], migrations: [] })).map(
		History.toDiagnostic,
	),
];
export const comparison: -1 | 0 | 1 = Diagnostic.order(noMatches, noMatches);

// @ts-expect-error "NoMatches" is not the declared reason.
export const otherReason: Diagnostic.Diagnostic<"UnreadableFile"> = noMatches;
// @ts-expect-error "fatal" is not a severity.
export const severity: Diagnostic.Severity = "fatal";
// @ts-expect-error a span needs an end.
export const span: Diagnostic.Span = { start: { line: 1, column: 1 } };
// @ts-expect-error the release definition was not given.
export const missingRelease = changeOnly.release;
// @ts-expect-error the change definition was not given.
export const missingChange = releaseOnly.change;
// @ts-expect-error `releases` is not a definition.
Definitions.make({ change: ProjectChange, releases: ProjectRelease });
// @ts-expect-error "nightly" is not a declared channel.
definitions.release.make(version, { channel: "nightly" });
// @ts-expect-error the channel is required.
definitions.release.make(version, { commit: "abc123" });
// @ts-expect-error `breaking` is a boolean.
definitions.change.make("add-retries", { breaking: "no" });
// @ts-expect-error the factory does not accept every string channel.
export const wider: Release.Definition<{ readonly channel: string }> = ProjectRelease;
