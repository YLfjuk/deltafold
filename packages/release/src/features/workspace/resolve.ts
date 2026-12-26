import { Array as Arr, Effect, FileSystem, Order, Predicate, Result, Struct } from "effect";
import type { PlatformError } from "effect";

import type { Package, Version } from "deltafold";
import type { Manifest, ManifestHandler } from "../../foundation/adapter.ts";
import type { RangeHandler } from "../../foundation/dependency.ts";
import { issue, PrepareError } from "../../foundation/error.ts";
import type { Issue } from "../../foundation/error.ts";
import { manifest as npmManifest } from "../npm.ts";
import { registrationOf } from "../planning/index.ts";
import type { DependentsPolicy, ReleaseDraft, ReleaseGroup } from "../planning/index.ts";
import { bind, rootOf } from "./bindings.ts";
import type { Bindings } from "./bindings.ts";
import { fileKeys } from "./file-keys.ts";
import type { FileKeys } from "./file-keys.ts";
import { globAll } from "./glob.ts";
import { paths } from "./paths.ts";
import type { Location, Paths } from "./paths.ts";
import type { Workspace } from "./workspace.ts";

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
		/** @since @next */
		readonly exclude?: ReadonlyArray<string>;
		readonly matched: ReadonlyArray<string>;
	}>;
	/**
	 * The root, file locations, and handlers `Workspace.resolve` used. Preparation uses the
	 * same ones.
	 * @since @next
	 */
	readonly bindings?: Bindings;
	/**
	 * Which file each manifest path reached. Preparation refuses if a link now leads to
	 * another one.
	 * @since @next
	 */
	readonly manifestFiles?: ReadonlyMap<string, FileKeys>;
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
> = Location & WorkspaceResolveOptions<M, V, I, D, Rs, Ps, Coordination>;

/** @since @next */
export type WorkspaceResolveOptions<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<ReleaseGroup.Member<M>>,
	Ps extends ReadonlyArray<unknown>,
	Coordination extends ReleaseGroup.Mode = "shared",
> = ReleaseDraft.Options<M, V, I, D> & {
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

type Source = {
	readonly package: Package.Package<any>;
	readonly initial?: string | undefined;
	/** The manifest's workspace-relative path, or why the package has none. */
	readonly manifest: string | Issue;
	readonly handler: ManifestHandler;
};

type Selection = {
	readonly package: Package.Package<any>;
	readonly previous?: Version.Version | string;
};

const readSources = (input: {
	readonly groupId: string;
	readonly location: Paths;
	readonly members: ReadonlyArray<Source>;
	readonly outsiders: ReadonlyArray<Source>;
	readonly selections: ReadonlyArray<Package.Package<any> | Selection>;
	/** Workspace-relative glob patterns, or why one is not usable. */
	readonly manifests: ReadonlyArray<string | Issue> | undefined;
	/** Reads the manifests that only a glob pattern found. */
	readonly handler: ManifestHandler;
	readonly requirements: ReadonlyArray<DependentsPolicy.Requirement>;
}) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const { location } = input;
		const reads = new Map<string, string>();
		const issues: Array<Issue> = [];
		const manifests: Array<{ readonly path: string; readonly manifest: Manifest }> = [];
		const load = (path: string, handler: ManifestHandler) =>
			Effect.gen(function* () {
				const fsPath = location.toFs(path);

				if (!(yield* fs.exists(fsPath))) return Result.fail("it does not exist");

				const text = yield* fs.readFileString(fsPath);
				reads.set(path, text);

				return handler.read(text);
			});
		// The manifest must belong to the package before anything is read from it.
		const loadOwned = (source: Source, needsVersion: boolean) =>
			Effect.gen(function* () {
				const { name } = source.package;
				const path = source.manifest;

				if (typeof path !== "string") {
					issues.push(path);
					return undefined;
				}

				const loaded = yield* load(path, source.handler);
				const problem = Result.isFailure(loaded)
					? loaded.failure
					: loaded.success.name !== name
						? `it is named ${loaded.success.name ?? "(none)"}`
						: needsVersion && loaded.success.version === undefined
							? "it has no version"
							: undefined;

				if (Result.isFailure(loaded) || problem !== undefined) {
					issues.push(
						issue(
							"ManifestMismatch",
							`${path}: expected a manifest named ${name}${needsVersion ? " with a version" : ""}, but ${problem}.`,
							[path],
						),
					);
					return undefined;
				}

				manifests.push({ path, manifest: loaded.success });
				return loaded.success;
			});

		const members = input.members.map((member) => member.package.name);
		const supplied = input.selections.map((member) =>
			"package" in member ? member : { package: member, previous: undefined, changes: [] },
		);
		const selected = new Map(supplied.map(({ package: pkg }) => [pkg.name, pkg]));
		const packages: Array<{
			readonly package: Package.Package<any>;
			readonly previous?: string;
		}> = [];
		const previous = new Map<string, string>();

		for (const source of input.members) {
			const { name } = source.package;
			const managed = source.handler.setVersion !== undefined;
			const manifest = yield* loadOwned(source, managed);
			const { versions } = (selected.get(name) ?? source.package).history;

			if (
				managed &&
				manifest?.version !== undefined &&
				(source.initial === undefined || versions.length > 0)
			)
				previous.set(name, manifest.version);
		}

		for (const source of input.outsiders) yield* loadOwned(source, false);

		for (const selection of supplied) {
			const name = selection.package.name;
			const stated = selection.previous;
			const version =
				previous.get(name) ?? (typeof stated === "string" ? stated : stated?.id);

			if (!members.includes(name))
				issues.push(
					issue("OutsideGroup", `Group "${input.groupId}" does not contain ${name}.`, [
						name,
					]),
				);
			else if (version !== undefined) packages.push({ ...selection, previous: version });
			else packages.push(Struct.omit(selection, ["previous"]));
		}

		const globs: Array<Snapshot["globs"][number]> = [];
		const owned = new Set(
			[...input.members, ...input.outsiders].map((source) => source.manifest),
		);

		if (input.manifests !== undefined) {
			const patterns = input.manifests.flatMap((pattern) => {
				if (typeof pattern === "string") return pattern;

				issues.push(pattern);
				return [];
			});
			const matched = yield* globAll(fs, location, patterns, []);
			globs.push({ pattern: patterns, matched });

			for (const path of matched) {
				if (owned.has(path)) continue;

				const loaded = yield* load(path, input.handler);

				if (Result.isFailure(loaded) || loaded.success.name === undefined) continue;

				manifests.push({ path, manifest: loaded.success });
			}
		}

		const discovered = manifests.flatMap(({ path, manifest }) =>
			manifest.requirements.flatMap(
				({ kind, dependency, range }): ReadonlyArray<DependentsPolicy.Requirement> =>
					members.includes(dependency) && manifest.name !== undefined
						? [
								{
									dependency,
									dependent: manifest.name,
									kind,
									...(range === undefined ? {} : { range }),
									manifest: path,
									private: manifest.private,
								},
							]
						: [],
			),
		);

		return {
			packages,
			previous,
			requirements: [...input.requirements, ...discovered],
			snapshot: { reads, globs },
			manifests,
			issues,
		};
	});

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
		const location = paths(options);
		const members = group.config.packages
			.map(registrationOf)
			.map(({ package: pkg, files, initial }) => ({
				package: pkg,
				initial,
				handler: npmManifest(),
				manifest:
					files === undefined
						? issue(
								"MissingSource",
								`Register files for ${pkg.name} before resolving its manifest.`,
								[pkg.name],
							)
						: location.fromBase(files.manifest),
			}));
		const { packages, previous, requirements, snapshot, issues } = yield* readSources({
			groupId: group.id,
			location,
			members,
			outsiders: [],
			selections: options.packages,
			manifests: options.manifests?.map(location.fromBase),
			handler: npmManifest(),
			requirements: options.requirements ?? [],
		});

		if (issues.length > 0) return yield* new PrepareError({ issues });

		const resolved = {
			...Struct.omit(options, ["manifests", "root", "base"]),
			packages,
			previous,
			requirements,
		};
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each entry keeps its fields and only first releases can lack a predecessor
		const input = resolved as unknown as Resolved<M, V, I, D, Rs, Ps>["input"];

		return { input, snapshot };
	}).pipe(Effect.withSpan("ReleaseFiles.resolve"));

type OptionalPrevious<E> = E extends unknown
	? Omit<E, "previous"> & {
			/** Missing for a first release, or when neither the manifest nor the selection states it. */
			readonly previous?: string;
		}
	: never;

/** @since @next */
export type WorkspaceResolved<M extends object, V, I, D, Ps extends ReadonlyArray<unknown>> = {
	/** Selections keep their fields. Omitted members use the versions in `previous`. */
	readonly input: ReleaseDraft.Options<M, V, I, D> & {
		readonly packages: {
			readonly [K in keyof Ps]: OptionalPrevious<WithPrevious<Ps[K]>>;
		};
		readonly previous: ReadonlyMap<string, string>;
		readonly requirements: ReadonlyArray<DependentsPolicy.Requirement>;
		readonly defaultRanges: RangeHandler;
	};
	/** Pass it to `ReleaseFiles.prepare`, which edits manifests with the workspace's adapters. */
	readonly snapshot: Snapshot;
};

const historyKey = (pkg: Package.Package<any>) =>
	Arr.sort(
		pkg.history.versions.map(({ id, previous }) => JSON.stringify([id, previous?.id])),
		Order.String,
	).join();

/**
 * Reads the manifest of every registered package. Members of `group` get their previous
 * version from it. Other registered packages, and manifests that match `manifests`, can only
 * become external dependents.
 *
 * Dependents policies without `ranges` use each dependent's own range handler, which
 * `input.defaultRanges` carries into planning.
 *
 * Fails when a member is not registered or also sets `files` on the group, and when a
 * manifest does not belong to its package.
 *
 * @example
 * ```ts
 * const { input, snapshot } = yield* Workspace.resolve(workspace, group, {
 * 	packages: [{ package: widgets, changes: [retries] }],
 * });
 * const plan = ReleasePlan.calculate(ReleaseDraft.make(group, input));
 * ```
 *
 * @since @next
 */
export const resolveWorkspace = <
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
	workspace: Workspace,
	group: ReleaseGroup.ReleaseGroup<M, V, I, D, Rs, Limit, Coordination>,
	options: WorkspaceResolveOptions<M, V, I, D, Rs, Ps, NoInfer<Coordination>>,
): Effect.Effect<
	WorkspaceResolved<M, V, I, D, Ps>,
	PrepareError | PlatformError.PlatformError,
	FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const location = paths(rootOf(workspace));
		const { bindings, issues: invalid } = bind(workspace);

		if (invalid.length > 0) return yield* new PrepareError({ issues: invalid });

		const registrations = group.config.packages.map(registrationOf);
		const selections: ReadonlyArray<Package.Package<any> | Selection> = options.packages;
		const selected = selections.map((entry) => ("package" in entry ? entry.package : entry));
		const memberNames = new Set(registrations.map(({ package: pkg }) => pkg.name));
		const members = registrations.map(({ package: pkg, files, initial }): Source => {
			const binding = bindings.packages.get(pkg.name);
			const source = {
				package: pkg,
				initial,
				handler: binding?.manifest ?? bindings.manifest,
			};

			if (binding === undefined)
				return {
					...source,
					manifest: issue(
						"MissingSource",
						`Register ${pkg.name} in the workspace before resolving its manifest.`,
						[pkg.name],
					),
				};

			if (files !== undefined)
				return {
					...source,
					manifest: issue(
						"InvalidRegistration",
						`${pkg.name} has file locations in both the workspace and group "${group.id}". Remove files from the group.`,
						[pkg.name],
					),
				};

			const registered = historyKey(binding.package);
			const differs = (model: Package.Package<any>) => historyKey(model) !== registered;
			const place = differs(pkg)
				? `in group "${group.id}"`
				: selected.some((model) => model.name === pkg.name && differs(model))
					? "selected for this release"
					: undefined;

			return {
				...source,
				manifest:
					place === undefined
						? binding.files.manifest
						: issue(
								"InvalidRegistration",
								`The ${pkg.name} model ${place} has a different history from the one registered in "${binding.dir}". Use the registered model.`,
								[pkg.name, binding.dir],
							),
			};
		});
		const outsiders = [...bindings.packages.values()].flatMap((binding) =>
			memberNames.has(binding.package.name)
				? []
				: {
						package: binding.package,
						handler: binding.manifest,
						manifest: binding.files.manifest,
					},
		);
		const { packages, previous, requirements, snapshot, issues, manifests } =
			yield* readSources({
				groupId: group.id,
				location,
				members,
				outsiders,
				selections,
				manifests: options.manifests?.map(location.fromRoot),
				handler: bindings.manifest,
				requirements: options.requirements ?? [],
			});

		const fs = yield* FileSystem.FileSystem;
		const registeredPaths = new Set(
			[...bindings.packages.values()].map(({ files }) => files.manifest),
		);
		const registeredFiles = new Map<string, string>();
		const manifestFiles = new Map<string, FileKeys>();

		// Registered manifests come first in the list, so every alias finds the one it repeats.
		for (const { path, manifest } of manifests) {
			const keys = yield* fileKeys(fs, location, path);
			const original = keys.map((key) => registeredFiles.get(key)).find(Predicate.isString);
			manifestFiles.set(path, keys);

			if (original !== undefined) {
				issues.push(
					issue(
						"InvalidRegistration",
						`${original} and ${path} are the same file. Give each package its own manifest.`,
						[original, path],
					),
				);
				continue;
			}

			if (registeredPaths.has(path)) {
				for (const key of keys) registeredFiles.set(key, path);
			}

			// Requirements of a registered package come only from its registered manifest.
			const owner = bindings.packages.get(manifest.name ?? "")?.files.manifest;

			if (owner !== undefined && owner !== path) {
				issues.push(
					issue(
						"ManifestMismatch",
						`${path} is named ${manifest.name}, which is registered with ${owner}. Leave it out of manifests.`,
						[path, owner],
					),
				);
			}
		}

		if (issues.length > 0) return yield* new PrepareError({ issues });

		const registered = manifests.flatMap(({ manifest }) => {
			const dependent = manifest.name ?? "";

			return (bindings.packages.get(dependent)?.requirements ?? []).map((requirement) => ({
				...requirement,
				dependent,
				private: manifest.private,
			}));
		});
		const rangesOf = (requirement: { readonly dependent: string }) =>
			bindings.packages.get(requirement.dependent)?.ranges ?? bindings.ranges;
		const defaultRanges: RangeHandler = {
			check: (requirement, version) => rangesOf(requirement).check(requirement, version),
			rewrite: (requirement, version) => rangesOf(requirement).rewrite(requirement, version),
		};
		const resolved = {
			...Struct.omit(options, ["manifests"]),
			packages,
			previous,
			requirements: [...registered, ...requirements],
			defaultRanges,
		};
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each entry keeps its fields, and `previous` is typed as optional
		const input = resolved as unknown as WorkspaceResolved<M, V, I, D, Ps>["input"];
		const { discovered } = workspace;

		return {
			input,
			snapshot: {
				// Discovery loaded the registrations, so its text wins if a file changed since.
				reads: new Map([...snapshot.reads, ...(discovered?.reads ?? [])]),
				globs: [...(discovered?.globs ?? []), ...snapshot.globs],
				bindings,
				manifestFiles,
			},
		};
	}).pipe(Effect.withSpan("Workspace.resolve"));
