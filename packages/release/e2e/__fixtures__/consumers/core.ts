import { Change, Definitions, Release, Version } from "deltafold";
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

const referenced = Definitions.make({
	change: { make: ProjectChange.make },
	release: { make: ProjectRelease.make },
});
const forwarded = Definitions.make({
	change: {
		make: (id: string, metadata: { readonly breaking: boolean }) =>
			ProjectChange.make(id, metadata),
	},
	release: {
		make: (target: Version.Version, metadata: Metadata) =>
			ProjectRelease.make(target, metadata),
	},
});

export const inline: ReadonlyArray<Release.Release<Metadata>> = [
	referenced.release.make(version, { channel: "beta" }),
	forwarded.release.make(version, { channel: "beta" }),
];

type Wider = { readonly channel: string };

export const narrower: Release.Factory<Metadata> = Release.define<Wider>();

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
// @ts-expect-error the referenced release factory still checks its metadata.
referenced.release.make(version, { channel: 1 });
// @ts-expect-error the referenced change factory still checks its metadata.
referenced.change.make("add-retries", { breaking: "no" });
// @ts-expect-error the forwarding release factory still checks its metadata.
forwarded.release.make(version, { channel: 1 });
// @ts-expect-error the forwarding change factory still checks its metadata.
forwarded.change.make("add-retries", { breaking: "no" });
Definitions.make({
	// @ts-expect-error callback parameters need types, so they cannot become any.
	release: { make: (target, metadata) => ProjectRelease.make(target, metadata) },
});
// @ts-expect-error callback parameters need types, so they cannot become any.
Definitions.make({ change: { make: (id, metadata) => ProjectChange.make(id, metadata) } });
// @ts-expect-error the factory does not accept every string channel.
export const wider: Release.Definition<Wider> = ProjectRelease;
// @ts-expect-error a factory does not widen to one that accepts every string channel.
export const widerFactory: Release.Factory<Wider> = ProjectRelease;
// @ts-expect-error the literal channel is "beta".
export const channel: "stable" = release.metadata.channel;
// @ts-expect-error a callable annotation names its metadata types.
export type Unspecified = Definitions.Definitions;

const mismatched = {
	make: (target: Version.Version, metadata: { readonly channel: string }) =>
		Release.make(target, { channel: metadata.channel.length }),
};
const primitive = {
	make: (id: string, metadata: string) => Change.make(id, { length: metadata.length }),
};

export const checkUnions = (
	factory: typeof ProjectRelease | typeof mismatched,
	selected: { change: typeof ProjectChange } | { change: typeof primitive },
) => [
	// @ts-expect-error a valid factory does not hide the mismatched one.
	Definitions.make({ release: factory }),
	// @ts-expect-error a valid factory does not hide the one with primitive metadata.
	Definitions.make(selected),
];

Definitions.make({
	// @ts-expect-error change metadata is an object.
	change: {
		make: (id: string, metadata: string) => Change.make(id, { length: metadata.length }),
	},
});
Definitions.make({
	// @ts-expect-error the factory takes a string date but releases a number.
	release: {
		make: (target: Version.Version, metadata: { readonly date: string }) =>
			Release.make(target, { date: metadata.date.length }),
	},
});
