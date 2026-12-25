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

type Wider = { readonly channel: string };

export const unspecified: Definitions.Any = definitions;
export const narrower: Release.Factory<Metadata> = Release.define<Wider>();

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
export const wider: Release.Definition<Wider> = ProjectRelease;
// @ts-expect-error a factory does not widen to one that accepts every string channel.
export const widerFactory: Release.Factory<Wider> = ProjectRelease;
// @ts-expect-error the literal channel is "beta".
export const channel: "stable" = release.metadata.channel;
// @ts-expect-error the metadata type is unknown here.
unspecified.release?.make(version, { channel: "beta" });
// @ts-expect-error the metadata type is unknown here.
unspecified.change?.make("add-retries", { breaking: true });
// @ts-expect-error a callable annotation names its metadata types.
export type Unspecified = Definitions.Definitions;
Definitions.make({
	change: {
		// @ts-expect-error change metadata is an object.
		make: (id: string, metadata: string) => Change.make(id, { length: metadata.length }),
	},
});
Definitions.make({
	release: {
		// @ts-expect-error the factory takes a string date but releases a number.
		make: (target: Version.Version, metadata: { readonly date: string }) =>
			Release.make(target, { date: metadata.date.length }),
	},
});
