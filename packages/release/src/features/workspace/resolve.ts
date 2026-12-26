import { Effect, FileSystem, Struct } from "effect";
import type { PlatformError } from "effect";

import type { Package, Version } from "deltafold";
import { issue, PrepareError } from "../../foundation/error.ts";
import type { Issue } from "../../foundation/error.ts";
import { readManifest } from "../../foundation/npm/index.ts";
import type { Manifest } from "../../foundation/npm/index.ts";
import { registrationOf } from "../planning/index.ts";
import type { DependentsPolicy, ReleaseDraft, ReleaseGroup } from "../planning/index.ts";
import { globAll } from "./glob.ts";
import { paths } from "./paths.ts";
import type { Location } from "./paths.ts";

/**
 * The files a resolution read, so that preparation and apply can refuse when any of them
 * changed afterwards.
 *
 * @since 0.0.1
 */
export type Snapshot = {
	readonly reads: ReadonlyMap<string, string>;
	readonly globs: ReadonlyArray<{
		readonly pattern: ReadonlyArray<string>;
		readonly matched: ReadonlyArray<string>;
	}>;
};

/** @since 0.0.1 */
export type WithPrevious<E> =
	E extends Package.Package<any>
		? { readonly package: E; readonly previous: string; readonly changes: ReadonlyArray<never> }
		: Omit<E, "previous"> & { readonly previous: string };

type InitialName<R> = R extends { readonly package: Package.Package<any, infer Name> }
	? "initial" extends keyof R
		? Name
		: never
	: never;

type ResolvedEntry<S, InitialNames> = S extends {
	readonly package: Package.Package<any, infer Name>;
}
	? [Name & InitialNames] extends [never]
		? S
		: Omit<S, "previous"> & { readonly previous?: string }
	: never;

/** @since 0.0.1 */
export type Resolved<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<ReleaseGroup.Member<M>>,
	Ps extends ReadonlyArray<unknown>,
> = {
	/** Selections keep their fields. Omitted members use the versions in `previous`. */
	readonly input: ReleaseDraft.Options<M, V, I, D> & {
		readonly packages: {
			readonly [K in keyof Ps]: ResolvedEntry<WithPrevious<Ps[K]>, InitialName<Rs[number]>>;
		};
		/** @since @next */
		readonly previous: ReadonlyMap<string, string>;
		readonly requirements: ReadonlyArray<DependentsPolicy.Requirement>;
	};
	readonly snapshot: Snapshot;
};

/** @since 0.0.1 */
export type ResolveOptions<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<ReleaseGroup.Member<M>>,
	Ps extends ReadonlyArray<unknown>,
	Coordination extends ReleaseGroup.Mode = "shared",
> = Location &
	ReleaseDraft.Options<M, V, I, D> & {
		readonly packages: ReleaseDraft.Packages<M, V, I, D, Rs, Ps, Coordination>;
		/**
		 * Glob patterns of other manifests to scan for dependents outside the group. They are
		 * reported as external requirements, never added.
		 */
		readonly manifests?: ReadonlyArray<string>;
		/**
		 * Additional manual dependency requirements merged with manifest-resolved edges.
		 * @since @next
		 */
		readonly requirements?: ReadonlyArray<DependentsPolicy.Requirement>;
	};

/**
 * Reads each manifest for dependencies and the previous version. A first
 * release has no predecessor. npm dependency fields map to `prod`, `peer`, `optional`,
 * and `dev` kinds; the active dependents policy decides which kinds request a release.
 *
 * @since 0.0.1
 */
export const resolve = <
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<ReleaseGroup.Member<M>>,
	const Ps extends ReadonlyArray<
		ReleaseDraft.EntryOf<ReleaseGroup.ReleaseGroup<M, V, I, D, Rs, Limit, Coordination>>
	>,
	Limit extends string,
	Coordination extends ReleaseGroup.Mode,
>(
	group: ReleaseGroup.ReleaseGroup<M, V, I, D, Rs, Limit, Coordination>,
	options: ResolveOptions<M, V, I, D, Rs, Ps, NoInfer<Coordination>>,
): Effect.Effect<
	Resolved<M, V, I, D, Rs, Ps>,
	PrepareError | PlatformError.PlatformError,
	FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const location = paths(options);
		const reads = new Map<string, string>();
		const issues: Array<Issue> = [];
		const fromBase = (path: string): string | undefined => {
			const resolved = location.fromBase(path);

			if (typeof resolved === "string") return resolved;

			issues.push(resolved);
			return undefined;
		};
		const registrations = group.config.packages.map(registrationOf);
		const members = registrations.map(({ package: pkg }) => pkg.name);
		const load = (key: string) =>
			Effect.gen(function* () {
				const fsPath = location.toFs(key);

				if (!(yield* fs.exists(fsPath))) return undefined;

				const text = yield* fs.readFileString(fsPath);
				reads.set(key, text);

				return { path: key, manifest: readManifest(text) };
			});

		const selections: ReadonlyArray<
			| Package.Package<any>
			| {
					readonly package: Package.Package<any>;
					readonly previous?: Version.Version | string;
			  }
		> = options.packages;
		const supplied = selections.map((member) =>
			"package" in member ? member : { package: member, previous: undefined, changes: [] },
		);
		const selected = new Map(supplied.map(({ package: pkg }) => [pkg.name, pkg]));
		const packages: Array<{
			readonly package: Package.Package<any>;
			readonly previous?: string;
		}> = [];
		const manifests: Array<{ readonly path: string; readonly manifest: Manifest }> = [];

		const previous = new Map<string, string>();

		for (const { package: pkg, files, initial } of registrations) {
			const name = pkg.name;

			if (files === undefined) {
				issues.push(
					issue(
						"MissingSource",
						`Register files for ${name} before resolving its manifest.`,
						[name],
					),
				);
				continue;
			}

			const path = fromBase(files.manifest);
			const loaded = path === undefined ? undefined : yield* load(path);
			const manifest = loaded?.manifest;

			if (
				loaded === undefined ||
				manifest === undefined ||
				manifest.name !== name ||
				manifest.version === undefined
			) {
				issues.push(
					issue(
						"ManifestMismatch",
						`${path ?? name}: expected a manifest named ${name} with a version field.`,
						[path ?? name],
					),
				);
				continue;
			}

			const member = selected.get(name) ?? pkg;

			if (initial === undefined || member.history.versions.length > 0)
				previous.set(name, manifest.version);

			manifests.push({ path: loaded.path, manifest });
		}

		for (const selection of supplied) {
			const name = selection.package.name;
			const stated = selection.previous;
			const version =
				previous.get(name) ?? (typeof stated === "string" ? stated : stated?.id);

			if (!members.includes(name))
				issues.push(
					issue("OutsideGroup", `Group "${group.id}" does not contain ${name}.`, [name]),
				);
			else if (version !== undefined) packages.push({ ...selection, previous: version });
			else packages.push(Struct.omit(selection, ["previous"]));
		}

		const globs: Array<Snapshot["globs"][number]> = [];

		if (options.manifests !== undefined) {
			const patterns = options.manifests.flatMap((pattern) => fromBase(pattern) ?? []);
			const matched = yield* globAll(fs, location, patterns, []);
			globs.push({ pattern: patterns, matched });

			for (const path of matched) {
				if (manifests.some((entry) => entry.path === path)) continue;

				const loaded = yield* load(path);

				if (loaded?.manifest?.name === undefined) continue;

				manifests.push({ path, manifest: loaded.manifest });
			}
		}

		if (issues.length > 0) return yield* new PrepareError({ issues });

		const resolvedRequirements: Array<DependentsPolicy.Requirement> = manifests.flatMap(
			({ path, manifest }) =>
				manifest.ranges.flatMap(({ kind, dependency, range }) =>
					members.includes(dependency) && manifest.name !== undefined
						? {
								dependency,
								dependent: manifest.name,
								kind,
								range,
								manifest: path,
								private: manifest.private,
							}
						: [],
				),
		);
		const requirements: ReadonlyArray<DependentsPolicy.Requirement> = [
			...(options.requirements ?? []),
			...resolvedRequirements,
		];
		const resolved = {
			...Struct.omit(options, ["manifests", "root", "base"]),
			packages,
			previous,
			requirements,
		};
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each entry keeps its fields and only first releases can lack a predecessor
		const input = resolved as unknown as Resolved<M, V, I, D, Rs, Ps>["input"];

		return { input, snapshot: { reads, globs } };
	}).pipe(Effect.withSpan("ReleaseFiles.resolve"));
