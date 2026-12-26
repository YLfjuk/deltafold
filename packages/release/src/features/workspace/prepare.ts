import { Array as Arr, Effect, FileSystem, Order, Predicate, Result } from "effect";
import type { PlatformError } from "effect";

import type { Manifest } from "../../foundation/adapter.ts";
import { issue, PrepareError } from "../../foundation/error.ts";
import type { Issue } from "../../foundation/error.ts";
import { manifest as npmManifest } from "../npm.ts";
import type { ReleaseGroup, ReleasePlan } from "../planning/index.ts";
import { fileKeys, movedFiles } from "./file-keys.ts";
import type { FileKeys } from "./file-keys.ts";
import type { Edit, Prepared, PrepareOptions, ReplacementReport } from "./files.ts";
import { globAll } from "./glob.ts";
import { join, paths, relative } from "./paths.ts";
import { render, scan } from "./source.ts";
import type { Declaration } from "./source.ts";
import { parseIndex, renderIndex } from "./version-index.ts";

const occurrences = (text: string, token: string): ReadonlyArray<number> => {
	const found: Array<number> = [];

	if (token === "") return found;

	for (
		let index = text.indexOf(token);
		index !== -1;
		index = text.indexOf(token, index + token.length)
	)
		found.push(index);

	return found;
};

// A file name with no directory part, drive, or stream suffix.
const plainFileName = /^(?!\.{1,2}$)[^/\\:\0]+$/;

type ManifestFacts = {
	readonly name: string | undefined;
	readonly version: string | undefined;
	readonly private: boolean;
	readonly requirements: Manifest["requirements"];
};

// JSON quoting keeps an empty value distinct from a missing one.
const factsOf = ({ name, version, private: isPrivate, requirements }: Manifest | ManifestFacts) => [
	`name ${JSON.stringify(name ?? null)}`,
	`version ${JSON.stringify(version ?? null)}`,
	`private ${isPrivate}`,
	...requirements.map(
		({ kind, dependency, range }) =>
			`${JSON.stringify(kind)} dependency ${JSON.stringify(dependency)} at ${JSON.stringify(range ?? null)}`,
	),
];

/** Counts repeated facts and ignores their order. */
const compareManifests = (expected: ManifestFacts, found: Manifest) => {
	const unexpected = factsOf(found);
	const missing = factsOf(expected).filter((fact) => {
		const index = unexpected.indexOf(fact);

		if (index === -1) return true;

		unexpected.splice(index, 1);
		return false;
	});

	return { missing, unexpected };
};

/**
 * Reads pending modules, manifests, and replacement targets, and prepares every file
 * edit of a plan. It writes nothing. Problems are collected and reported together.
 *
 * @since 0.0.1
 */
export const prepare = (
	plan: ReleasePlan.ReleasePlan,
	options: PrepareOptions,
): Effect.Effect<Prepared, PrepareError | PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		if (plan.steps.length > 0) {
			return yield* new PrepareError({
				issues: [
					issue(
						"UnsupportedSteps",
						`ReleaseFiles.prepare does not run steps, and group "${plan.group.id}" has some. Preview them with ReleaseFiles.stage.`,
						[plan.group.id],
					),
				],
			});
		}

		const fs = yield* FileSystem.FileSystem;
		const bindings = options.snapshot?.bindings;

		if (
			bindings !== undefined &&
			options.root !== undefined &&
			join(options.root) !== join(bindings.root ?? "")
		) {
			return yield* new PrepareError({
				issues: [
					issue(
						"InvalidInput",
						`The release was resolved in "${bindings.root ?? ""}", but preparation got the root "${options.root}".`,
						[options.root],
					),
				],
			});
		}

		const root = options.root ?? bindings?.root;
		const location = paths({ ...options, ...(root === undefined ? {} : { root }) });
		const bound = [...(bindings?.packages ?? [])];
		const planFiles =
			bindings === undefined
				? plan.files
				: new Map(bound.map(([name, { files }]) => [name, files] as const));
		const handlers = new Map(
			bound.map(([, { files, manifest }]) => [files.manifest, manifest] as const),
		);
		const defaultHandler = bindings?.manifest ?? npmManifest();
		const handlerOf = (path: string) => handlers.get(path) ?? defaultHandler;
		const manifestOf = (path: string, text: string | null) =>
			text === null ? undefined : Result.getOrUndefined(handlerOf(path).read(text));
		const reads = new Map<string, string | null>();
		// Keys are workspace-relative paths; the file system receives them through the location.
		const read = (key: string) =>
			Effect.gen(function* () {
				if (reads.has(key)) return reads.get(key) ?? null;

				const fsPath = location.toFs(key);
				const text = (yield* fs.exists(fsPath)) ? yield* fs.readFileString(fsPath) : null;
				reads.set(key, text);

				return text;
			});
		const issues: Array<Issue> = [];
		const resolved = (path: string | Issue): string | undefined => {
			if (typeof path === "string") return path;

			issues.push(path);
			return undefined;
		};
		const fromBase = (path: string) => resolved(location.fromBase(path));
		// A workspace registers files relative to its root, and a group relative to `base`.
		const locateFile = bindings === undefined ? location.fromBase : location.fromRoot;
		const fileAt = (path: string) => resolved(locateFile(path));
		const fromRoot = (path: string) => resolved(location.fromRoot(path));
		const allFromBase = (patterns: ReadonlyArray<string>) =>
			patterns.flatMap((pattern) => fromBase(pattern) ?? []);
		const globs: Array<Prepared["globs"][number]> = [];
		const exportName = plan.exportName;

		for (const entry of plan.versions) {
			if (!planFiles.has(entry.package)) {
				issues.push(
					issue(
						"MissingSource",
						`Register files for ${entry.package} before preparing its release.`,
						[entry.package],
					),
				);
			} else if (entry.previousFrom === "initial") {
				issues.push(
					issue(
						"MissingPreviousSource",
						`Workspace preparation requires a recorded previous version for ${entry.package}.`,
						[entry.package],
					),
				);
			}
		}

		if (issues.length > 0) return yield* new PrepareError({ issues });

		// Resolved sources must be unchanged; apply checks them again.
		for (const [path, before] of options.snapshot?.reads ?? []) {
			if ((yield* read(path)) !== before) {
				issues.push(
					issue(
						"StaleSource",
						`${path} changed after input was resolved; resolve and plan again.`,
						[path],
					),
				);
			}
		}

		// A path keeps the first file recorded for it. A later lookup could record a link that
		// changed during preparation, and apply would accept it.
		const manifestFiles = new Map<string, FileKeys>(options.snapshot?.manifestFiles);
		const recordFile = (path: string) =>
			Effect.gen(function* () {
				if (bindings === undefined || manifestFiles.has(path)) return;

				manifestFiles.set(path, yield* fileKeys(fs, location, path));
			});

		for (const path of handlers.keys()) yield* recordFile(path);

		for (const path of yield* movedFiles(fs, location, manifestFiles)) {
			issues.push(
				issue(
					"StaleSource",
					`${path} leads to another file than when input was resolved; resolve and plan again.`,
					[path],
				),
			);
		}

		for (const glob of options.snapshot?.globs ?? []) {
			const exclude = glob.exclude ?? [];
			const matched = yield* globAll(fs, location, glob.pattern, exclude);
			const added = matched.filter((path) => !glob.matched.includes(path));
			const removed = glob.matched.filter((path) => !matched.includes(path));

			if (added.length > 0 || removed.length > 0) {
				issues.push(
					issue(
						"StaleSource",
						"The files matched while resolving input have changed; resolve and plan again.",
						[...added, ...removed],
					),
				);
			}

			globs.push({ pattern: glob.pattern, exclude, except: [], matched: glob.matched });
		}

		const pendingPatterns = allFromBase(options.pending);
		const pendingPaths = yield* globAll(fs, location, pendingPatterns, []);
		globs.push({ pattern: pendingPatterns, exclude: [], except: [], matched: pendingPaths });
		const declarations = new Map<string, Declaration>();

		for (const path of pendingPaths) {
			const scanned = scan({ path, text: (yield* read(path)) ?? "" });

			if ("reason" in scanned) {
				issues.push(scanned);
				continue;
			}

			const existing = declarations.get(scanned.changeId);

			if (existing !== undefined) {
				issues.push(
					issue(
						"UnsupportedRelocation",
						`Change "${scanned.changeId}" is declared in ${existing.path} and ${path}.`,
						[existing.path, path],
					),
				);
				continue;
			}

			declarations.set(scanned.changeId, scanned);
		}

		const planned = new Set(
			plan.versions.flatMap((entry) => entry.version.changes.map((change) => change.id)),
		);

		for (const declaration of declarations.values()) {
			if (!planned.has(declaration.changeId)) {
				issues.push(
					issue(
						"UnplannedPending",
						`${declaration.path} declares "${declaration.changeId}", which the plan does not release. A release consumes every pending change in its scope.`,
						[declaration.path, declaration.changeId],
					),
				);
			}
		}

		const next = new Map<string, string | null>();
		const current = (path: string) =>
			Effect.map(read(path), (text) => (next.has(path) ? (next.get(path) ?? null) : text));
		const order: Array<string> = [];
		const stage = (path: string, after: string | null) => {
			if (!order.includes(path)) order.push(path);

			next.set(path, after);
		};

		// Version modules, written before anything is consumed.
		const registration = (entry: ReleasePlan.PlannedVersion) => {
			const files = planFiles.get(entry.package);
			return files === undefined ? undefined : { files };
		};
		const indexed = new Map<string, Array<string>>();

		for (const [name, files] of planFiles) {
			if (files.index === false) continue;

			// Paths outside the workspace are reported where they are used.
			const dir = locateFile(files.versions);

			if (typeof dir === "string") indexed.set(dir, [...(indexed.get(dir) ?? []), name]);
		}

		for (const [dir, names] of indexed) {
			if (names.length > 1) {
				issues.push(
					issue(
						"SharedVersionsDirectory",
						`${names.join(", ")} share ${dir}, so they cannot each keep a version index there. Give each package its own versions directory, or set index: false.`,
						[dir, ...names],
					),
				);
			}
		}

		for (const entry of plan.versions) {
			const configured = registration(entry)?.files;
			const versionsDir = configured === undefined ? undefined : fileAt(configured.versions);

			if (versionsDir === undefined) continue;

			const previousId = entry.version.previous?.id ?? "";
			const unusable = [entry.version.id, previousId].filter((id) => !plainFileName.test(id));

			if (unusable.length > 0) {
				issues.push(
					issue(
						"VersionFileName",
						`${entry.package}: ${unusable.map((id) => `"${id}"`).join(", ")} cannot name a file in ${versionsDir}; version ids used as file names cannot contain path separators or ":".`,
						[entry.package, ...unusable],
					),
				);
				continue;
			}

			const indexPath =
				configured?.index === false ? undefined : join(versionsDir, "index.ts");

			if (indexPath !== undefined && entry.version.id === "index") {
				issues.push(
					issue(
						"VersionFileName",
						`${entry.package}: "index" cannot name a version file in ${versionsDir}, which holds the version index.`,
						[entry.package, entry.version.id],
					),
				);
				continue;
			}

			const target = join(versionsDir, `${entry.version.id}.ts`);

			if ((yield* read(target)) !== null) {
				issues.push(issue("VersionFileExists", `${target} already exists.`, [target]));
				continue;
			}

			const indexText = indexPath === undefined ? null : yield* read(indexPath);
			const listed = indexText === null ? [] : parseIndex(indexText);

			if (
				indexPath !== undefined &&
				(listed === undefined ||
					listed.some((listedEntry) => listedEntry.id === entry.version.id))
			) {
				issues.push(
					issue(
						"InvalidVersionIndex",
						`${indexPath} is not a generated version index; restore it from version control.`,
						[indexPath],
					),
				);
				continue;
			}

			const generated = join(versionsDir, `${previousId}.ts`);
			const explicit = options.previous?.find(
				(source) => source.package === entry.package && source.version === previousId,
			);
			const explicitModule = explicit === undefined ? undefined : fromBase(explicit.module);
			// An indexed predecessor keeps the export name it was generated with.
			const previousExport =
				listed?.find((listedEntry) => listedEntry.id === previousId)?.exportName ??
				exportName;
			const previous =
				(yield* read(generated)) !== null
					? { specifier: relative(versionsDir, generated), exportName: previousExport }
					: explicit !== undefined &&
						  explicitModule !== undefined &&
						  (yield* read(explicitModule)) !== null
						? {
								specifier: relative(versionsDir, explicitModule),
								exportName: explicit.exportName,
							}
						: undefined;

			if (previous === undefined) {
				issues.push(
					issue(
						"MissingPreviousSource",
						`No module provides ${entry.package}@${previousId}. Generate it into ${versionsDir}, or pass it in previous.`,
						[entry.package, previousId],
					),
				);
			}

			const copied: Array<Declaration> = [];

			for (const change of entry.version.changes) {
				const declaration = declarations.get(change.id);

				if (declaration === undefined) {
					issues.push(
						issue(
							"MissingSource",
							`No pending module declares "${change.id}" for ${entry.package}.`,
							[entry.package, change.id],
						),
					);
				} else copied.push(declaration);
			}

			if (previous === undefined || copied.length !== entry.version.changes.length) continue;

			const rendered = render({
				path: target,
				version: entry.version,
				previous,
				declarations: copied,
				exportName,
				dependencies: entry.dependencies,
				consumed: pendingPaths,
			});

			if ("issues" in rendered) {
				issues.push(...rendered.issues);
				continue;
			}

			stage(target, rendered.text);

			if (indexPath === undefined || listed === undefined) continue;

			stage(indexPath, renderIndex([...listed, { id: entry.version.id, exportName }]));
		}

		const editedManifests = new Set<string>();
		const versionTargets = new Map<string, string>();

		for (const entry of plan.versions) {
			const configured = registration(entry)?.files.manifest;
			const path = configured === undefined ? undefined : fileAt(configured);

			if (path === undefined) continue;

			const { setVersion } = handlerOf(path);

			if (setVersion === undefined) continue;

			const text = yield* current(path);
			const found = manifestOf(path, text)?.version;
			const previousId = entry.version.previous?.id;

			if (text === null || found === undefined || found !== previousId) {
				issues.push(
					issue(
						"ManifestMismatch",
						`${path} must have version ${previousId ?? "(none)"}; found ${found ?? "no version"}.`,
						[path],
					),
				);
				continue;
			}

			const edited = setVersion(text, { from: found, to: entry.version.id });

			if (Result.isFailure(edited)) {
				issues.push(
					issue(
						"ManifestMismatch",
						`${path}: cannot set the version: ${edited.failure}.`,
						[path],
					),
				);
				continue;
			}

			stage(path, edited.success);
			editedManifests.add(path);
			versionTargets.set(path, entry.version.id);
		}

		const staleReported = new Set<string>();
		const mismatchedOwners = new Set<string>();
		const slotOwners = new Map<string, string>();
		const conflictedSlots = new Set<string>();
		const slotConflicts = new Set<string>();

		for (const decision of plan.dependents) {
			if (decision.edit !== null && decision.manifest === undefined) {
				issues.push(
					issue(
						"MissingSource",
						`Supply the manifest for ${decision.dependent} to update its dependency on ${decision.dependency}.`,
						[decision.dependent, decision.dependency],
					),
				);
			} else if (decision.manifest !== undefined) {
				const path = fromRoot(decision.manifest);

				if (path !== undefined) {
					yield* recordFile(path);
					const text = yield* read(path);
					const handler = handlerOf(path);
					const manifest = manifestOf(path, text);
					const declaredName = manifest?.name;
					const ownerKey = JSON.stringify([path, decision.dependent]);
					const registered = bindings?.packages.get(decision.dependent)?.files.manifest;

					if (
						registered !== undefined &&
						registered !== path &&
						!mismatchedOwners.has(ownerKey)
					) {
						mismatchedOwners.add(ownerKey);
						issues.push(
							issue(
								"ManifestMismatch",
								`${decision.dependent} is registered with ${registered}, but a requirement names ${path}.`,
								[path, decision.dependent, registered],
							),
						);
					}

					if (
						declaredName !== undefined &&
						declaredName !== decision.dependent &&
						!mismatchedOwners.has(ownerKey)
					) {
						mismatchedOwners.add(ownerKey);
						issues.push(
							issue(
								"ManifestMismatch",
								`${path} is named "${declaredName}", not "${decision.dependent}".`,
								[path, decision.dependent, declaredName],
							),
						);
					}

					if (!handler.kinds.includes(decision.kind)) {
						if (decision.edit !== null) {
							issues.push(
								issue(
									"UnsupportedRange",
									`${path}: ${handler.name} manifests cannot declare "${decision.dependency}" as a "${decision.kind}" dependency.`,
									[path, decision.dependent, decision.dependency, decision.kind],
								),
							);
						}
					} else {
						const slot = JSON.stringify([path, decision.kind, decision.dependency]);
						const owner = slotOwners.get(slot);

						if (owner === undefined) {
							slotOwners.set(slot, decision.dependent);
						} else if (owner !== decision.dependent) {
							conflictedSlots.add(slot);
							const conflictKey = JSON.stringify([slot, owner, decision.dependent]);

							if (!slotConflicts.has(conflictKey)) {
								slotConflicts.add(conflictKey);
								issues.push(
									issue(
										"RequirementConflict",
										`${path}: both ${owner} and ${decision.dependent} declare the ${decision.kind} dependency "${decision.dependency}".`,
										[
											path,
											owner,
											decision.dependent,
											decision.dependency,
											decision.kind,
										],
									),
								);
							}
						}

						if (decision.range !== undefined) {
							const found = manifest?.requirements.find(
								({ kind, dependency }) =>
									kind === decision.kind && dependency === decision.dependency,
							)?.range;
							const staleKey = JSON.stringify([
								path,
								decision.kind,
								decision.dependency,
								decision.range,
							]);

							if (found !== decision.range && !staleReported.has(staleKey)) {
								staleReported.add(staleKey);
								issues.push(
									issue(
										"StaleRequirement",
										`${path}: the ${decision.kind} dependency "${decision.dependency}" is ${found === undefined ? "missing" : `"${found}"`}, but the plan used "${decision.range}". Resolve requirements and plan again.`,
										[
											path,
											decision.dependent,
											decision.dependency,
											decision.kind,
										],
									),
								);
							}
						}
					}
				}
			}

			if (decision.release?.status === "missing-selection") {
				issues.push(
					issue(
						"MissingSelection",
						`${decision.dependent} must release because of ${decision.dependency}; select it in the plan.`,
						[decision.dependent, decision.dependency],
					),
				);
			}
		}

		const appliedSlots = new Map<string, { readonly from: string; readonly to: string }>();

		for (const update of plan.dependencyUpdates) {
			if (update.manifest === undefined) continue;

			const path = location.fromRoot(update.manifest);

			if (typeof path !== "string" || !handlerOf(path).kinds.includes(update.kind)) continue;

			if (mismatchedOwners.has(JSON.stringify([path, update.dependent]))) continue;

			const slot = JSON.stringify([path, update.kind, update.dependency]);

			if (conflictedSlots.has(slot)) continue;

			const prior = appliedSlots.get(slot);

			if (prior !== undefined) {
				if (prior.from !== update.from || prior.to !== update.to) {
					issues.push(
						issue(
							"RequirementConflict",
							`${path}: conflicting edits for the ${update.kind} dependency "${update.dependency}" (${prior.from} -> ${prior.to} vs ${update.from} -> ${update.to}).`,
							[path, update.dependent, update.dependency, update.kind],
						),
					);
				}

				continue;
			}

			const { dependency, kind, from, to } = update;
			const rangeIn = (content: string | null) =>
				manifestOf(path, content)?.requirements.find(
					(entry) => entry.kind === kind && entry.dependency === dependency,
				)?.range;

			// Reported above as a stale requirement.
			if (rangeIn(yield* read(path)) !== from) continue;

			appliedSlots.set(slot, { from, to });
			const text = yield* current(path);

			// Another edit changed this value. The check below decides whether the result is right.
			if (text === null || rangeIn(text) !== from) continue;

			const edited = handlerOf(path).setRange(text, { dependency, kind, from, to });

			if (Result.isFailure(edited)) {
				issues.push(
					issue(
						"UnsupportedRange",
						`${path}: cannot update the ${kind} dependency "${dependency}": ${edited.failure}.`,
						[path, update.dependent, dependency, kind],
					),
				);
				continue;
			}

			stage(path, edited.success);
			editedManifests.add(path);
		}

		// A format can store several facts in one value, so an edit may change more than it names.
		for (const path of editedManifests) {
			const before = manifestOf(path, yield* read(path));
			const after = manifestOf(path, yield* current(path));

			if (before === undefined || after === undefined) {
				issues.push(
					issue("ManifestMismatch", `${path} cannot be read after the edits.`, [path]),
				);
				continue;
			}

			const { missing, unexpected } = compareManifests(
				// Read field by field, because a spread drops the getters of a class instance.
				{
					name: before.name,
					private: before.private,
					version: versionTargets.get(path) ?? before.version,
					requirements: before.requirements.map((entry) => {
						const { kind, dependency, range } = entry;
						const edit = appliedSlots.get(JSON.stringify([path, kind, dependency]));

						return edit !== undefined && edit.from === range
							? { kind, dependency, range: edit.to }
							: entry;
					}),
				},
				after,
			);

			if (missing.length > 0 || unexpected.length > 0) {
				issues.push(
					issue(
						"ManifestMismatch",
						`${path}: the edits do not give the planned result. Expected ${missing.join(", ") || "nothing else"}; found ${unexpected.join(", ") || "nothing"}.`,
						[path],
					),
				);
			}
		}

		if (bindings !== undefined) {
			// A requirement or policy can name a registered manifest by another path.
			const pathByFile = new Map<string, string>();
			const owned = new Set([...handlers.keys(), ...editedManifests]);

			for (const path of new Set([...owned, ...manifestFiles.keys()])) {
				const keys = manifestFiles.get(path) ?? [];
				const original = keys.map((key) => pathByFile.get(key)).find(Predicate.isString);

				// Two paths to a file that this release does not edit are harmless.
				if (owned.has(path)) {
					for (const key of keys) pathByFile.set(key, original ?? path);
				}

				if (original !== undefined) {
					issues.push(
						issue(
							"ManifestMismatch",
							`${original} and ${path} are the same file. Name each manifest by one path.`,
							[original, path],
						),
					);
				}
			}
		}

		const reports: Array<ReplacementReport> = [];
		const claimed = new Map<
			string,
			Array<{ start: number; end: number; rule: ReleaseGroup.Replacement }>
		>();

		for (const rule of plan.replacements) {
			const patterns = allFromBase(rule.files);
			const exclude = allFromBase(rule.exclude ?? []);
			const found = yield* globAll(fs, location, patterns, exclude);
			// Pending modules are consumed, never replacement targets.
			const except = found.filter((path) => pendingPaths.includes(path));
			const matched = found.filter((path) => !except.includes(path));
			globs.push({ pattern: patterns, exclude, except, matched });
			const version = plan.versions.find((entry) => entry.package === rule.versionOf.name)
				?.version.id;
			const files: Array<{ path: string; occurrences: number }> = [];

			for (const path of matched) {
				const text = (yield* read(path)) ?? "";
				const starts = occurrences(text, rule.match);
				files.push({ path, occurrences: starts.length });
				const ranges = claimed.get(path) ?? [];

				for (const start of starts) {
					const end = start + rule.match.length;
					const overlap = ranges.find(
						(range) => range.rule !== rule && start < range.end && range.start < end,
					);

					if (overlap !== undefined) {
						issues.push(
							issue(
								"ReplacementConflict",
								`${path}: "${rule.match}" and "${overlap.rule.match}" replace the same text.`,
								[path, rule.match, overlap.rule.match],
							),
						);
					}

					ranges.push({ start, end, rule });
				}

				claimed.set(path, ranges);
			}

			reports.push({
				match: rule.match,
				versionOf: rule.versionOf.name,
				version,
				files,
				zeroMatches: files.every((file) => file.occurrences === 0),
			});
		}

		for (const [path, ranges] of claimed) {
			const original = (yield* read(path)) ?? "";
			let text = original;
			const applicable = ranges.flatMap((range) => {
				const version = plan.versions.find(
					(entry) => entry.package === range.rule.versionOf.name,
				)?.version.id;

				return version === undefined ? [] : { ...range, version };
			});
			const descending = Arr.sort(
				applicable,
				Order.flip(
					Order.mapInput(
						Order.Number,
						(range: (typeof applicable)[number]) => range.start,
					),
				),
			);

			if (applicable.length === 0) continue;

			// Replacement offsets refer to the file as read; manifests are not replacement targets.
			if (next.has(path)) {
				issues.push(
					issue(
						"ReplacementConflict",
						`${path} is both a manifest and a replacement target.`,
						[path],
					),
				);
				continue;
			}

			for (const range of descending)
				text = `${text.slice(0, range.start)}${range.version}${text.slice(range.end)}`;

			stage(path, text);
		}

		// Pending modules are consumed last.
		for (const path of pendingPaths) stage(path, null);

		if (issues.length > 0) return yield* new PrepareError({ issues });

		const edits: Array<Edit> = [];

		for (const path of order)
			edits.push({ path, before: reads.get(path) ?? null, after: next.get(path) ?? null });

		return {
			_tag: "PreparedRelease",
			plan,
			edits,
			replacements: reports,
			location: { root, base: options.base },
			reads,
			globs,
			manifestFiles,
			followUps: Arr.dedupe(
				[...editedManifests].flatMap((path) => handlerOf(path).followUp ?? []),
			),
		} satisfies Prepared;
	}).pipe(Effect.withSpan("ReleaseFiles.prepare"));
