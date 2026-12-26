import { describe, expect, expectTypeOf, it } from "@effect/vitest";

import { Change, Definitions, Release, Version } from "deltafold";

type ReleaseMetadata = {
	readonly channel: "stable" | "beta";
	readonly tags?: ReadonlyArray<string>;
};

const v1 = Version.make("1.0.0", { changes: [] });
const ProjectChange = Change.define<{ readonly breaking: boolean }>();
const ProjectRelease = Release.define<ReleaseMetadata>();

describe("Release.define", () => {
	it("creates the same release as Release.make, literals included", () => {
		const metadata = { channel: "beta", tags: ["next"] } as const;
		const release = ProjectRelease.make(v1, { channel: "beta", tags: ["next"] });

		expect(release).toEqual(Release.make(v1, metadata));
		expect(ProjectRelease.make(v1, metadata).metadata).toBe(metadata);
		expectTypeOf(release).toEqualTypeOf<
			Release.Release<{ readonly channel: "beta"; readonly tags: readonly ["next"] }>
		>();
		expectTypeOf(release).toExtend<Release.Release<ReleaseMetadata>>();
	});

	it("rejects metadata that the definition does not allow", () => {
		expect.assertions(0);
		// @ts-expect-error the definition requires a channel.
		ProjectRelease.make(v1, {});
		// @ts-expect-error "nightly" is not a declared channel.
		ProjectRelease.make(v1, { channel: "nightly" });
		// @ts-expect-error tags are strings.
		ProjectRelease.make(v1, { channel: "beta", tags: [1] });
		// @ts-expect-error a defined factory requires metadata.
		ProjectRelease.make(v1);
	});

	it("accepts metadata types with mutable arrays", () => {
		const Tagged = Release.define<{ tags: Array<string> }>();

		expect(Tagged.make(v1, { tags: ["next"] }).metadata.tags).toEqual(["next"]);
	});

	it("checks the metadata parameter contravariantly", () => {
		type Definition<M> = Release.Definition<M>;
		type Wider = { readonly channel: string };

		expectTypeOf(ProjectRelease).toExtend<Definition<ReleaseMetadata>>();
		expectTypeOf<Definition<ReleaseMetadata>>().not.toExtend<Definition<Wider>>();
		expectTypeOf<Definition<Wider>>().not.toExtend<Definition<ReleaseMetadata>>();
		expectTypeOf<Release.Factory<ReleaseMetadata>>().not.toExtend<Definition<Wider>>();
		expectTypeOf<Release.Factory<Wider>>().toExtend<Definition<ReleaseMetadata>>();
		expectTypeOf<Release.Factory<ReleaseMetadata>>().not.toExtend<Release.Factory<Wider>>();
		expectTypeOf<Release.Factory<Wider>>().toExtend<Release.Factory<ReleaseMetadata>>();
	});
});

describe("Definitions", () => {
	it("returns the given object with its exact type", () => {
		const plain = { change: ProjectChange, release: ProjectRelease };
		const definitions = Definitions.make(plain);

		expect(definitions).toBe(plain);
		expectTypeOf(definitions).toEqualTypeOf(plain);
		expectTypeOf(plain).toExtend<Definitions.Definitions<any, any>>();
	});

	it("accepts partial definitions without adding the missing key", () => {
		const onlyChange = Definitions.make({ change: ProjectChange });
		const onlyRelease = Definitions.make({ release: ProjectRelease });

		expect(Object.keys(onlyChange)).toEqual(["change"]);
		expect(Definitions.make({})).toEqual({});
		expectTypeOf(onlyChange).not.toHaveProperty("release");
		expectTypeOf(onlyRelease).not.toHaveProperty("change");
		expectTypeOf(onlyRelease.release).toEqualTypeOf<Release.Factory<ReleaseMetadata>>();
	});

	it("accepts any factory with the same structure", () => {
		const custom = {
			release: {
				make: (version: Version.Version, metadata: ReleaseMetadata) =>
					Release.make(version, metadata),
			},
		};

		expect(Definitions.make(custom)).toBe(custom);
		expectTypeOf(custom).toExtend<Definitions.Definitions<object, ReleaseMetadata>>();
	});

	it("accepts the metadata-inferring factories and unions of valid definitions", () => {
		const selected: ReadonlyArray<
			{ change: typeof ProjectChange } | { release: typeof ProjectRelease }
		> = [{ change: ProjectChange }, { release: ProjectRelease }];

		expect(Definitions.make({ change: Change, release: Release }).change).toBe(Change);
		expect(selected.map((definitions) => Definitions.make(definitions))).toEqual(selected);

		const factories = [ProjectRelease, Release.define<{ readonly date: string }>()];

		expect(factories.map((release) => Definitions.make({ release }).release)).toEqual(
			factories,
		);
	});

	it("keeps the metadata types of factories written inline", () => {
		const referenced = Definitions.make({
			change: { make: ProjectChange.make },
			release: { make: ProjectRelease.make },
		});
		const forwarded = Definitions.make({
			release: {
				make: (target: Version.Version, metadata: ReleaseMetadata) =>
					ProjectRelease.make(target, metadata),
			},
		});

		expect(referenced.release.make).toBe(ProjectRelease.make);
		expectTypeOf(referenced.change.make).toEqualTypeOf(ProjectChange.make);
		expectTypeOf(referenced.release.make).toEqualTypeOf(ProjectRelease.make);
		expectTypeOf(forwarded.release.make).returns.toEqualTypeOf<
			Release.Release<ReleaseMetadata>
		>();
		// @ts-expect-error the referenced factory still checks its metadata.
		referenced.release.make(v1, { channel: 1 });
		// @ts-expect-error the forwarding factory still checks its metadata.
		forwarded.release.make(v1, { channel: 1 });
	});

	it("rejects unknown keys and incompatible factories", () => {
		// @ts-expect-error `releases` is not a definition.
		Definitions.make({ change: ProjectChange, releases: ProjectRelease });
		// @ts-expect-error a change factory does not create releases.
		Definitions.make({ release: ProjectChange });
		// @ts-expect-error an unknown key is rejected even when it is undefined.
		Definitions.make({ change: ProjectChange, releases: undefined });
		// @ts-expect-error a definition needs `make`.
		Definitions.make({ change: {} });
		const mismatched = {
			make: (version: Version.Version, metadata: { readonly date: string }) =>
				Release.make(version, { date: metadata.date.length }),
		};
		// @ts-expect-error the factory takes a string date but releases a number.
		Definitions.make({ release: mismatched });
		const primitive = {
			make: (id: string, metadata: string) => Change.make(id, { length: metadata.length }),
		};
		// @ts-expect-error change metadata is an object.
		Definitions.make({ change: primitive });
		const disjoint: ReadonlyArray<
			{ change: typeof ProjectChange } | { release: typeof mismatched }
		> = [];
		// @ts-expect-error one member of the union has a mismatched factory.
		disjoint.map((definitions) => Definitions.make(definitions));
		const factories: ReadonlyArray<typeof ProjectRelease | typeof mismatched> = [];
		// @ts-expect-error a valid factory does not hide the mismatched one.
		factories.map((release) => Definitions.make({ release }));
		const sameSlot: ReadonlyArray<
			{ change: typeof ProjectChange } | { change: typeof primitive }
		> = [];
		// @ts-expect-error a valid factory does not hide the one with primitive metadata.
		sameSlot.map((definitions) => Definitions.make(definitions));
		type Selected =
			| { change: typeof ProjectChange; release: typeof ProjectRelease }
			| { change: typeof ProjectChange; releases: typeof ProjectRelease };
		const selected: ReadonlyArray<Selected> = [];
		// @ts-expect-error one member of the union has the unknown key `releases`.
		selected.map((definitions) => Definitions.make(definitions));
		expectTypeOf({ release: ProjectRelease }).not.toExtend<
			Definitions.Definitions<object, { readonly channel: string }>
		>();
	});
});
