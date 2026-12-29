import { Array as Arr, Effect, Order } from "effect";
import type { SourceFile } from "typescript/ast";

import { TypeScript } from "@deltafold/typescript";
import {
	candidatePaths,
	escapesWorkspace,
	extractImports,
	isDeltafoldSupportPath,
	isRootPendingPath,
	isWithinDirectory,
	makeLineMap,
	normalizeRelativePath,
	positionAt,
	splitBom,
} from "./ast.ts";
import type { LineMap, PathResolver } from "./ast.ts";
import {
	analyzeDefinitionsModule,
	analyzeDraftFile,
	analyzeManagedIndex,
	analyzePackageModule,
	analyzePendingFile,
	analyzeVersionModule,
} from "./modules.ts";
import type { PackageBindingLookup } from "./modules.ts";
import type {
	AnalysisResult,
	AnalyzeOptions,
	ChangeDeclaration,
	ChangeReferenceSite,
	ChangeUsage,
	DefinitionModule,
	Diagnostic,
	DraftFile,
	FreshnessSnapshot,
	KeepReason,
	ManagedIndex,
	PackageConfig,
	PackageHistory,
	PackageRegistration,
	PendingFile,
	RemovalProposal,
	TargetDraft,
	VersionModule,
} from "./types.ts";
import { ChangedDuringAnalysis, orderDiagnostics } from "./types.ts";

const pendingPatterns: ReadonlyArray<string> = [
	".deltafold/changes/**/*.ts",
	".deltafold/changes/**/*.mts",
	".deltafold/changes/**/*.cts",
	".deltafold/changes/**/*.tsx",
];

const defaultDraftPatterns: ReadonlyArray<string> = [
	".deltafold/drafts/**/*.ts",
	".deltafold/drafts/**/*.mts",
];

const hasGlobSyntax = (pattern: string) => /[*?{}[\]]/.test(pattern);

const addToMapSet = (map: Map<string, Set<string>>, key: string, value: string) => {
	const set = map.get(key) ?? new Set<string>();
	set.add(value);
	map.set(key, set);
};

const changeKeyOf = (filePath: string, exportName: string, changeId: string) =>
	`${filePath}#${exportName}#${changeId}`;

const compilerRequest = <A>(send: () => Promise<A>) =>
	Effect.tryPromise({
		try: send,
		catch: (cause) => new TypeScript.CompilerUnavailable({ cause }),
	});

type ParsedSource = {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly hasSyntaxErrors: boolean;
};

type LoadedBatch = {
	readonly parsed: ReadonlyMap<string, ParsedSource>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
};

const openBatch = (
	workspace: TypeScript.Workspace,
	paths: ReadonlyArray<string>,
	raws: ReadonlyMap<string, string>,
): Effect.Effect<LoadedBatch, TypeScript.CompilerUnavailable | ChangedDuringAnalysis> => {
	if (paths.length === 0) {
		return Effect.succeed({ parsed: new Map(), diagnostics: [] });
	}

	const stripped = new Map<string, string>();
	const openFiles: Array<TypeScript.OpenFile> = [];

	for (const path of paths) {
		const raw = raws.get(path);

		if (raw === undefined) continue;

		const { text } = splitBom(raw);
		stripped.set(path, text);
		openFiles.push({ path, text });
	}

	if (openFiles.length === 0) {
		return Effect.succeed({ parsed: new Map(), diagnostics: [] });
	}

	return Effect.scoped(
		Effect.gen(function* () {
			const { snapshot, compilerPath } = yield* workspace.open(openFiles);
			const parsed = new Map<string, ParsedSource>();
			const diagnostics: Array<Diagnostic> = [];

			for (const file of openFiles) {
				const target = compilerPath(file.path);
				const project = yield* compilerRequest(() =>
					snapshot.getDefaultProjectForFile(target),
				);

				if (project === undefined) {
					return yield* new TypeScript.CompilerUnavailable({
						cause: new Error(`The compiler assigned no project to ${file.path}`),
					});
				}

				const sourceFile = yield* compilerRequest(() =>
					project.program.getSourceFile(target),
				);

				if (sourceFile === undefined || sourceFile.text !== stripped.get(file.path)) {
					return yield* new ChangedDuringAnalysis({ path: file.path });
				}

				const map = makeLineMap(sourceFile.text);
				const syntaxDiagnostics = yield* compilerRequest(() =>
					project.program.getSyntacticDiagnostics(target),
				);

				for (const diagnostic of syntaxDiagnostics) {
					diagnostics.push({
						severity: "error",
						reason: "SyntaxError",
						message: diagnostic.text,
						subjects: [file.path],
						location: {
							path: file.path,
							span: {
								start: positionAt(map, diagnostic.pos),
								end: positionAt(map, diagnostic.end),
							},
						},
					});
				}

				parsed.set(file.path, {
					path: file.path,
					sourceFile,
					map,
					hasSyntaxErrors: syntaxDiagnostics.length > 0,
				});
			}

			return { parsed, diagnostics };
		}),
	);
};

const isConsumedDraft = (
	draftPath: string,
	exportName: string,
	targets: ReadonlyArray<TargetDraft> | undefined,
	canonical: (relativePath: string) => string,
): boolean => {
	if (targets === undefined) return true;

	const draftKey = canonical(draftPath);

	return targets.some((target) =>
		typeof target === "string"
			? canonical(target) === draftKey
			: canonical(target.path) === draftKey && target.exportName === exportName,
	);
};

/**
 * Analyzes configured `.deltafold` drafts, workspace-root `.deltafold/changes/` pending
 * declarations, and per-package managed histories without executing user code, scanning
 * external importers, or modifying files.
 */
export const analyze = (
	options: AnalyzeOptions = {},
): Effect.Effect<
	AnalysisResult,
	TypeScript.ReadFailed | TypeScript.CompilerUnavailable | ChangedDuringAnalysis,
	TypeScript.Workspace
> =>
	Effect.gen(function* () {
		const workspace = yield* TypeScript.Workspace;
		const diagnostics: Array<Diagnostic> = [];
		const reads = new Map<string, string>();
		const globs: Array<FreshnessSnapshot["globs"][number]> = [];

		const canonicalKey = (relativePath: string) =>
			workspace.canonical(workspace.absolute(normalizeRelativePath(relativePath)));

		const readKnown = (path: string) =>
			Effect.gen(function* () {
				if (reads.has(path)) return reads.get(path);

				const text = yield* workspace.read(path);
				reads.set(path, text);

				return text;
			});

		const readOptional = (path: string) =>
			Effect.gen(function* () {
				if (reads.has(path)) return reads.get(path);

				const matched = yield* workspace.match([path]);

				if (!matched.includes(path)) return undefined;

				const text = yield* workspace.read(path);
				reads.set(path, text);

				return text;
			});

		// 1. Discover managed pending files strictly under workspace root `.deltafold/changes/`.
		const matchedPending = yield* workspace.match(pendingPatterns);
		const pendingList = matchedPending.filter(isRootPendingPath);
		globs.push({ patterns: pendingPatterns, matched: pendingList });
		const pendingPaths = new Set(pendingList);
		const pendingByCanonical = new Map<string, string>(
			pendingList.map((path) => [canonicalKey(path), path]),
		);

		// 2. Discover configured `.deltafold` drafts.
		const draftPatterns = options.drafts ?? defaultDraftPatterns;
		const matchedDrafts =
			draftPatterns.length === 0 ? [] : yield* workspace.match(draftPatterns);
		const draftList = Arr.sort(
			[
				...new Set(
					matchedDrafts.filter((path) => !pendingByCanonical.has(canonicalKey(path))),
				),
			],
			Order.String,
		);
		const draftCanonicalSet = new Set(draftList.map(canonicalKey));

		if (draftPatterns.length > 0) {
			globs.push({ patterns: draftPatterns, matched: draftList });
		}

		for (const pattern of draftPatterns) {
			if (hasGlobSyntax(pattern)) continue;

			const normalized = normalizeRelativePath(pattern);

			if (!draftCanonicalSet.has(canonicalKey(normalized))) {
				diagnostics.push({
					severity: "error",
					reason: "MissingFile",
					message: `Configured draft file ${normalized} does not exist.`,
					subjects: [normalized],
					location: { path: normalized },
				});
			}
		}

		// 3. Collect explicit definitions and per-package files.
		const definitionPaths = new Set<string>();

		for (const rawPath of options.definitions ?? []) {
			if (escapesWorkspace(rawPath)) {
				diagnostics.push({
					severity: "error",
					reason: "OutsideWorkspace",
					message: `Definition path "${rawPath}" escapes the workspace root.`,
					subjects: [rawPath],
					location: { path: rawPath },
				});
				continue;
			}

			const normalized = normalizeRelativePath(rawPath);
			const text = yield* readOptional(normalized);

			if (text === undefined) {
				diagnostics.push({
					severity: "error",
					reason: "MissingFile",
					message: `Configured definitions file ${normalized} does not exist.`,
					subjects: [normalized],
					location: { path: normalized },
				});
				continue;
			}

			definitionPaths.add(normalized);
		}

		type NormalizedPackage = {
			readonly config: PackageConfig;
			readonly versionsDir: string;
			readonly indexPath?: string;
			readonly modulePath?: string;
			readonly explicitVersions: ReadonlyArray<string>;
		};

		const normalizedPackages: Array<NormalizedPackage> = [];
		const packageModulePaths = new Set<string>();
		const managedIndexPaths = new Set<string>();
		const explicitVersionPaths = new Set<string>();

		for (const config of options.packages ?? []) {
			if (escapesWorkspace(config.versionsDir)) {
				diagnostics.push({
					severity: "error",
					reason: "OutsideWorkspace",
					message: `Versions directory "${config.versionsDir}" for ${config.name} escapes the workspace root.`,
					subjects: [config.name, config.versionsDir],
					location: { path: config.versionsDir },
				});
				continue;
			}

			const versionsDir = normalizeRelativePath(config.versionsDir).replace(/\/+$/, "");
			let indexPath: string | undefined;

			if (config.index !== false) {
				const candidate = `${versionsDir}/index.ts`;
				indexPath = candidate;

				if ((yield* readOptional(candidate)) !== undefined) {
					managedIndexPaths.add(candidate);
				}
			}

			let modulePath: string | undefined;

			if (config.module !== undefined) {
				if (escapesWorkspace(config.module)) {
					diagnostics.push({
						severity: "error",
						reason: "OutsideWorkspace",
						message: `Package module "${config.module}" for ${config.name} escapes the workspace root.`,
						subjects: [config.name, config.module],
						location: { path: config.module },
					});
				} else {
					const normalized = normalizeRelativePath(config.module);
					modulePath = normalized;

					if ((yield* readOptional(normalized)) !== undefined) {
						packageModulePaths.add(normalized);
					} else {
						diagnostics.push({
							severity: "error",
							reason: "MissingFile",
							message: `Configured package module ${normalized} for ${config.name} does not exist.`,
							subjects: [config.name, normalized],
							location: { path: normalized },
						});
					}
				}
			}

			const explicitVersions: Array<string> = [];

			for (const versionPath of config.versions ?? []) {
				if (escapesWorkspace(versionPath)) {
					diagnostics.push({
						severity: "error",
						reason: "OutsideWorkspace",
						message: `Version module "${versionPath}" for ${config.name} escapes the workspace root.`,
						subjects: [config.name, versionPath],
						location: { path: versionPath },
					});
					continue;
				}

				const normalized = normalizeRelativePath(versionPath);
				explicitVersions.push(normalized);

				if ((yield* readOptional(normalized)) !== undefined) {
					explicitVersionPaths.add(normalized);
				} else {
					diagnostics.push({
						severity: "error",
						reason: "MissingFile",
						message: `Configured version module ${normalized} for ${config.name} does not exist.`,
						subjects: [config.name, normalized],
						location: { path: normalized },
					});
				}
			}

			normalizedPackages.push({
				config,
				versionsDir,
				...(indexPath === undefined ? {} : { indexPath }),
				...(modulePath === undefined ? {} : { modulePath }),
				explicitVersions,
			});
		}

		for (const path of pendingList) yield* readKnown(path);

		for (const path of draftList) yield* readKnown(path);

		const primaryPaths = Arr.sort(
			[
				...new Set([
					...pendingList,
					...draftList,
					...definitionPaths,
					...packageModulePaths,
					...managedIndexPaths,
					...explicitVersionPaths,
				]),
			],
			Order.String,
		);

		// Lazy compiler guarantee: never start the compiler when there are no files to parse.
		if (primaryPaths.length === 0) {
			return {
				pendingFiles: [],
				draftFiles: [],
				definitions: [],
				packages: normalizedPackages.map((pkg) => ({
					name: pkg.config.name,
					versionsDir: pkg.versionsDir,
					...(pkg.modulePath === undefined ? {} : { modulePath: pkg.modulePath }),
					...(pkg.indexPath === undefined
						? {}
						: {
								index: {
									path: pkg.indexPath,
									exists: false,
									versions: [],
									releases: [],
									valid: true,
								},
							}),
					versions: [],
				})),
				usages: [],
				removals: [],
				diagnostics: Arr.sort(diagnostics, orderDiagnostics),
				snapshot: { reads, globs },
			};
		}

		// 4. Open Step 1 files in one scoped compiler snapshot.
		const primaryBatch = yield* openBatch(workspace, primaryPaths, reads);
		diagnostics.push(...primaryBatch.diagnostics);
		const allParsed = new Map<string, ParsedSource>(primaryBatch.parsed);

		const knownByCanonical = new Map<string, string>();
		const registerKnown = (path: string) => {
			knownByCanonical.set(canonicalKey(path), path);
		};

		for (const path of primaryPaths) registerKnown(path);

		const pathResolver: PathResolver = {
			canonical: canonicalKey,
			resolveKnown: (relativePath) => knownByCanonical.get(canonicalKey(relativePath)),
		};

		// 5. Discover 1 bounded hop of direct relative targets:
		//    - direct `.deltafold/` definition modules imported by primary files
		//    - version modules inside each package's `versionsDir` referenced by its managed index or package module
		const followUpPaths = new Set<string>();
		const packageVersionTargets = new Map<string, Array<string>>();
		const packageRegistrations = new Map<string, PackageRegistration>();
		const managedIndexes = new Map<string, ManagedIndex>();
		const nonDraftImports = new Map<
			string,
			ReadonlyArray<ReturnType<typeof extractImports>["entries"][number]>
		>();

		const resolveOptionalCandidate = (
			rawPath: string,
			predicate: (candidate: string) => boolean,
		) =>
			Effect.gen(function* () {
				for (const candidate of candidatePaths(rawPath)) {
					if (!predicate(candidate)) continue;

					const known = pathResolver.resolveKnown(candidate);

					if (known !== undefined) return known;

					const text = yield* readOptional(candidate);

					if (text !== undefined) return candidate;
				}

				return undefined;
			});

		for (const parsed of primaryBatch.parsed.values()) {
			if (parsed.hasSyntaxErrors) continue;

			const imports = extractImports(
				parsed.path,
				parsed.sourceFile,
				parsed.map,
				pathResolver,
			);

			for (const entry of imports.entries) {
				if (entry.isTypeOnly || entry.target.kind !== "relative") continue;

				const found = yield* resolveOptionalCandidate(
					entry.target.resolvedPath,
					isDeltafoldSupportPath,
				);

				if (found !== undefined && !allParsed.has(found)) {
					definitionPaths.add(found);
					followUpPaths.add(found);
					registerKnown(found);
				}
			}
		}

		for (const pkg of normalizedPackages) {
			const targets = [...pkg.explicitVersions];

			if (pkg.modulePath !== undefined) {
				const parsed = allParsed.get(pkg.modulePath);

				if (parsed !== undefined && !parsed.hasSyntaxErrors) {
					const analyzed = analyzePackageModule({
						path: pkg.modulePath,
						sourceFile: parsed.sourceFile,
						map: parsed.map,
						pathResolver,
						versionsDir: pkg.versionsDir,
						configuredPackageName: pkg.config.name,
						...(pkg.config.exportName === undefined
							? {}
							: { expectedExportName: pkg.config.exportName }),
					});
					diagnostics.push(...analyzed.diagnostics);
					nonDraftImports.set(pkg.modulePath, analyzed.imports);

					if (analyzed.registration !== undefined) {
						packageRegistrations.set(pkg.config.name, analyzed.registration);
					}

					for (const versionPath of analyzed.versionModulePaths) {
						const found = yield* resolveOptionalCandidate(versionPath, (candidate) =>
							isWithinDirectory(pathResolver, pkg.versionsDir, candidate),
						);

						if (found !== undefined) {
							if (!targets.includes(found)) targets.push(found);

							if (!allParsed.has(found)) {
								followUpPaths.add(found);
								registerKnown(found);
							}
						}
					}
				}
			}

			if (pkg.indexPath !== undefined) {
				const parsed = allParsed.get(pkg.indexPath);

				if (parsed === undefined) {
					managedIndexes.set(pkg.config.name, {
						path: pkg.indexPath,
						exists: false,
						versions: [],
						releases: [],
						valid: true,
					});
				} else if (parsed.hasSyntaxErrors) {
					managedIndexes.set(pkg.config.name, {
						path: pkg.indexPath,
						exists: true,
						versions: [],
						releases: [],
						valid: false,
					});
				} else {
					const analyzed = analyzeManagedIndex(
						pkg.indexPath,
						parsed.sourceFile,
						parsed.map,
						pathResolver,
						pkg.versionsDir,
					);
					diagnostics.push(...analyzed.diagnostics);
					nonDraftImports.set(pkg.indexPath, analyzed.imports);
					const resolvedEntryPath = new Map<string, string>();
					const reportedMissing = new Set<string>();

					for (const entry of [...analyzed.index.versions, ...analyzed.index.releases]) {
						const found = yield* resolveOptionalCandidate(
							entry.modulePath,
							(candidate) =>
								isWithinDirectory(pathResolver, pkg.versionsDir, candidate),
						);

						if (found !== undefined) {
							resolvedEntryPath.set(entry.modulePath, found);

							if (!targets.includes(found)) targets.push(found);

							if (!allParsed.has(found)) {
								followUpPaths.add(found);
								registerKnown(found);
							}
						} else {
							const missingKey = `${entry.modulePath}#${entry.span.start.line}:${entry.span.start.column}`;

							if (!reportedMissing.has(missingKey)) {
								reportedMissing.add(missingKey);
								diagnostics.push({
									severity: "error",
									reason: "MissingFile",
									message: `Managed index ${pkg.indexPath} references missing version module ${entry.modulePath}.`,
									subjects: [pkg.indexPath, entry.modulePath],
									location: { path: pkg.indexPath, span: entry.span },
								});
							}
						}
					}

					managedIndexes.set(pkg.config.name, {
						...analyzed.index,
						versions: analyzed.index.versions.map((entry) => ({
							...entry,
							modulePath: resolvedEntryPath.get(entry.modulePath) ?? entry.modulePath,
						})),
						releases: analyzed.index.releases.map((entry) => ({
							...entry,
							modulePath: resolvedEntryPath.get(entry.modulePath) ?? entry.modulePath,
						})),
					});
				}
			}

			packageVersionTargets.set(pkg.config.name, targets);
		}

		// 6. Open Step 2 follow-up files (bounded 1-hop) if any.
		if (followUpPaths.size > 0) {
			const followUpBatch = yield* openBatch(
				workspace,
				Arr.sort([...followUpPaths], Order.String),
				reads,
			);
			diagnostics.push(...followUpBatch.diagnostics);

			for (const [path, parsed] of followUpBatch.parsed) {
				allParsed.set(path, parsed);
			}

			const extraDefinitions: Array<string> = [];

			for (const parsed of followUpBatch.parsed.values()) {
				if (parsed.hasSyntaxErrors || definitionPaths.has(parsed.path)) continue;

				const imports = extractImports(
					parsed.path,
					parsed.sourceFile,
					parsed.map,
					pathResolver,
				);

				for (const entry of imports.entries) {
					if (entry.isTypeOnly || entry.target.kind !== "relative") continue;

					const found = yield* resolveOptionalCandidate(
						entry.target.resolvedPath,
						isDeltafoldSupportPath,
					);

					if (found !== undefined && !allParsed.has(found)) {
						definitionPaths.add(found);
						extraDefinitions.push(found);
						registerKnown(found);
					}
				}
			}

			if (extraDefinitions.length > 0) {
				const defBatch = yield* openBatch(
					workspace,
					Arr.sort(extraDefinitions, Order.String),
					reads,
				);
				diagnostics.push(...defBatch.diagnostics);

				for (const [path, parsed] of defBatch.parsed) {
					allParsed.set(path, parsed);
				}
			}
		}

		// 7. Analyze definition modules (`ProjectChange`, `ProjectRelease`, `Definitions.make`).
		const definitions: Array<DefinitionModule> = [];
		const definitionLookup = new Map<
			string,
			ReadonlyMap<string, "change" | "release" | "definitions">
		>();

		for (const path of Arr.sort([...definitionPaths], Order.String)) {
			const parsed = allParsed.get(path);

			if (parsed === undefined) continue;

			if (parsed.hasSyntaxErrors) {
				definitions.push({ path, imports: [], exports: [], valid: false });
				continue;
			}

			const analyzed = analyzeDefinitionsModule(
				path,
				parsed.sourceFile,
				parsed.map,
				pathResolver,
			);
			definitions.push(analyzed.module);
			definitionLookup.set(path, analyzed.exportKinds);
			diagnostics.push(...analyzed.diagnostics);
			nonDraftImports.set(path, analyzed.module.imports);
		}

		// 8. Analyze root pending files under `.deltafold/changes/`.
		const pendingFiles: Array<PendingFile> = [];
		const pendingFileByPath = new Map<string, PendingFile>();
		const pendingChangesByPath = new Map<
			string,
			Map<string, ChangeDeclaration | "ambiguous">
		>();
		const changeIdOwners = new Map<
			string,
			Array<{ readonly path: string; readonly change: ChangeDeclaration }>
		>();
		let hasSyntaxBrokenPendingFile = false;

		for (const path of pendingList) {
			const parsed = allParsed.get(path);

			if (parsed === undefined || parsed.hasSyntaxErrors) {
				hasSyntaxBrokenPendingFile = true;
				const recoveredImports =
					parsed === undefined
						? []
						: extractImports(path, parsed.sourceFile, parsed.map, pathResolver).entries;
				const broken: PendingFile = {
					path,
					imports: recoveredImports,
					changes: [],
					valid: false,
					uncertain: true,
				};
				pendingFiles.push(broken);
				pendingFileByPath.set(path, broken);
				continue;
			}

			const analyzed = analyzePendingFile(
				path,
				parsed.sourceFile,
				parsed.map,
				pathResolver,
				definitionLookup,
				pendingPaths,
			);
			pendingFiles.push(analyzed.file);
			pendingFileByPath.set(path, analyzed.file);
			diagnostics.push(...analyzed.diagnostics);

			const byExport = new Map<string, ChangeDeclaration | "ambiguous">();

			for (const change of analyzed.file.changes) {
				if (change.exportName !== undefined) {
					if (analyzed.conflictingExports.has(change.exportName)) {
						byExport.set(change.exportName, "ambiguous");
					} else {
						byExport.set(change.exportName, change);
					}
				}

				const owners = changeIdOwners.get(change.id) ?? [];
				owners.push({ path, change });
				changeIdOwners.set(change.id, owners);
			}

			pendingChangesByPath.set(path, byExport);
		}

		const duplicateIdFiles = new Set<string>();

		for (const [changeId, owners] of changeIdOwners) {
			const distinctFiles = [...new Set(owners.map((owner) => owner.path))];

			if (distinctFiles.length <= 1) continue;

			const first = owners[0];

			for (const owner of owners) {
				duplicateIdFiles.add(owner.path);

				if (first !== undefined && owner.path !== first.path) {
					diagnostics.push({
						severity: "error",
						reason: "DuplicateChangeId",
						message: `Change "${changeId}" is declared in both ${first.path} and ${owner.path}.`,
						subjects: [changeId, first.path, owner.path],
						location: { path: owner.path, span: owner.change.idSpan },
						related: [
							{
								location: { path: first.path, span: first.change.idSpan },
								message: `First declaration of "${changeId}".`,
							},
						],
					});
				}
			}
		}

		// 9. Build exact package binding lookup by (canonical module path, export name).
		const byCanonicalModuleExport = new Map<string, string | null>();
		let hasConfiguredModules = false;

		for (const pkg of normalizedPackages) {
			if (pkg.modulePath === undefined) continue;

			hasConfiguredModules = true;
			const reg = packageRegistrations.get(pkg.config.name);
			const exportName = pkg.config.exportName ?? reg?.exportName;

			if (exportName !== undefined && reg !== undefined) {
				const key = `${canonicalKey(pkg.modulePath)}#${exportName}`;
				const existing = byCanonicalModuleExport.get(key);

				if (existing === undefined) {
					byCanonicalModuleExport.set(key, pkg.config.name);
				} else if (existing !== pkg.config.name) {
					byCanonicalModuleExport.set(key, null);
					diagnostics.push({
						severity: "error",
						reason: "UnknownPackageBinding",
						message: `Package export "${exportName}" in ${pkg.modulePath} is configured for multiple packages.`,
						subjects: [pkg.modulePath, exportName, pkg.config.name],
						location: { path: pkg.modulePath, span: reg.span },
					});
				}
			}
		}

		const packageLookup: PackageBindingLookup = {
			byCanonicalModuleExport,
			hasConfiguredModules,
		};

		// 10. Analyze configured `.deltafold` drafts.
		const draftFiles: Array<DraftFile> = [];
		const unparseableDrafts: Array<string> = [];
		const unparseableRemainingDrafts: Array<string> = [];

		for (const path of draftList) {
			const parsed = allParsed.get(path);

			if (parsed === undefined || parsed.hasSyntaxErrors) {
				const recoveredImports =
					parsed === undefined
						? []
						: extractImports(path, parsed.sourceFile, parsed.map, pathResolver).entries;
				const broken: DraftFile = {
					path,
					imports: recoveredImports,
					drafts: [],
					valid: false,
					uncertain: true,
				};
				draftFiles.push(broken);
				unparseableDrafts.push(path);

				if (!isConsumedDraft(path, "*", options.consumingDrafts, canonicalKey)) {
					unparseableRemainingDrafts.push(path);
				}

				continue;
			}

			const analyzed = analyzeDraftFile({
				path,
				sourceFile: parsed.sourceFile,
				map: parsed.map,
				pathResolver,
				definitions: definitionLookup,
				pendingFiles: pendingFileByPath,
				pendingChanges: pendingChangesByPath,
				pendingPaths,
				packageLookup,
			});
			draftFiles.push(analyzed.file);
			diagnostics.push(...analyzed.diagnostics);
		}

		// 11. Analyze per-package version modules (including baselines without release annotations)
		//     and cross-check managed index bindings against analyzed exports.
		const packages: Array<PackageHistory> = [];

		for (const pkg of normalizedPackages) {
			const targets = packageVersionTargets.get(pkg.config.name) ?? [];
			const versions: Array<VersionModule> = [];
			const versionByCanonical = new Map<string, VersionModule>();

			for (const versionPath of targets) {
				const parsed = allParsed.get(versionPath);

				if (parsed === undefined) continue;

				if (parsed.hasSyntaxErrors) {
					const broken: VersionModule = { path: versionPath, imports: [], valid: false };
					versions.push(broken);
					versionByCanonical.set(canonicalKey(versionPath), broken);
					continue;
				}

				const analyzed = analyzeVersionModule({
					path: versionPath,
					sourceFile: parsed.sourceFile,
					map: parsed.map,
					pathResolver,
					definitions: definitionLookup,
					pendingPaths,
				});
				versions.push(analyzed.module);
				versionByCanonical.set(canonicalKey(versionPath), analyzed.module);
				diagnostics.push(...analyzed.diagnostics);
				nonDraftImports.set(versionPath, analyzed.module.imports);
			}

			const registration = packageRegistrations.get(pkg.config.name);
			let index = managedIndexes.get(pkg.config.name);

			if (index !== undefined && index.exists) {
				let indexValid = index.valid;

				for (const entry of index.versions) {
					const mod = versionByCanonical.get(canonicalKey(entry.modulePath));

					if (mod === undefined) {
						indexValid = false;
						continue;
					}

					if (mod.version === undefined || mod.version.exportName !== entry.exportName) {
						indexValid = false;
						diagnostics.push({
							severity: "error",
							reason: "InvalidVersionIndex",
							message: `Managed index ${index.path} lists "${entry.exportName}" from ${entry.modulePath} in versions, but that module does not export a matching Version.make(...) declaration.`,
							subjects: [index.path, entry.modulePath, entry.exportName],
							location: { path: index.path, span: entry.span },
						});
					}
				}

				for (const entry of index.releases) {
					const mod = versionByCanonical.get(canonicalKey(entry.modulePath));

					if (mod === undefined) {
						indexValid = false;
						continue;
					}

					if (mod.release === undefined || mod.release.exportName !== entry.exportName) {
						indexValid = false;
						diagnostics.push({
							severity: "error",
							reason: "InvalidVersionIndex",
							message: `Managed index ${index.path} lists "${entry.exportName}" from ${entry.modulePath} in releases, but that module does not export a matching release annotation.`,
							subjects: [index.path, entry.modulePath, entry.exportName],
							location: { path: index.path, span: entry.span },
						});
					}
				}

				if (indexValid !== index.valid) {
					index = { ...index, valid: indexValid };
				}
			}

			packages.push({
				name: pkg.config.name,
				versionsDir: pkg.versionsDir,
				...(pkg.modulePath === undefined ? {} : { modulePath: pkg.modulePath }),
				...(registration === undefined ? {} : { registration }),
				...(index === undefined ? {} : { index }),
				versions,
			});
		}

		// 12. Optional inexpensive warning from already-opened non-draft files importing a pending file.
		for (const [sourcePath, imports] of nonDraftImports) {
			for (const entry of imports) {
				if (entry.isTypeOnly || entry.target.kind !== "relative") continue;

				const pendingTarget = pendingByCanonical.get(
					canonicalKey(entry.target.resolvedPath),
				);

				if (pendingTarget === undefined) continue;

				diagnostics.push({
					severity: "warning",
					reason: "NonDraftPendingReference",
					message: `${sourcePath} imports pending change module ${pendingTarget}; external uses are the consumer's responsibility.`,
					subjects: [sourcePath, pendingTarget],
					location: { path: sourcePath, span: entry.specifierSpan },
				});
			}
		}

		// 13. Track cross-package and cross-draft references to managed pending changes.
		const usageMap = new Map<
			string,
			{
				readonly changeId: string;
				readonly sourcePath: string;
				readonly exportName: string;
				readonly references: Array<ChangeReferenceSite>;
			}
		>();

		for (const file of pendingFiles) {
			for (const change of file.changes) {
				if (change.exportName === undefined) continue;

				const key = changeKeyOf(file.path, change.exportName, change.id);

				if (!usageMap.has(key)) {
					usageMap.set(key, {
						changeId: change.id,
						sourcePath: file.path,
						exportName: change.exportName,
						references: [],
					});
				}
			}
		}

		const consumedKeys = new Set<string>();
		const remainingDraftsByPendingFile = new Map<string, Set<string>>();
		const uncertainDraftByPendingFile = new Map<string, Set<string>>();

		for (const draftFile of draftFiles) {
			// Include both value and type-only imports (matched canonically) so removing a
			// pending file cannot break any remaining or uncertain draft.
			const importedPendingPaths = draftFile.imports.flatMap((entry) => {
				if (entry.target.kind !== "relative") return [];

				const pendingTarget = pendingByCanonical.get(
					canonicalKey(entry.target.resolvedPath),
				);

				return pendingTarget === undefined ? [] : [pendingTarget];
			});

			const hasRemainingExport =
				draftFile.drafts.length === 0
					? !isConsumedDraft(draftFile.path, "*", options.consumingDrafts, canonicalKey)
					: draftFile.drafts.some(
							(draft) =>
								!isConsumedDraft(
									draftFile.path,
									draft.exportName,
									options.consumingDrafts,
									canonicalKey,
								),
						);

			if (!draftFile.valid || draftFile.uncertain) {
				for (const pendingPath of importedPendingPaths) {
					addToMapSet(uncertainDraftByPendingFile, pendingPath, draftFile.path);
				}
			}

			if (hasRemainingExport) {
				for (const pendingPath of importedPendingPaths) {
					addToMapSet(remainingDraftsByPendingFile, pendingPath, draftFile.path);
				}
			}

			for (const draft of draftFile.drafts) {
				const consumed = isConsumedDraft(
					draftFile.path,
					draft.exportName,
					options.consumingDrafts,
					canonicalKey,
				);

				for (const selection of draft.packages) {
					for (const ref of selection.changes) {
						if (ref.kind !== "standalone") continue;

						const key = changeKeyOf(ref.sourcePath, ref.exportName, ref.changeId);
						usageMap.get(key)?.references.push({
							draftPath: draftFile.path,
							draftExport: draft.exportName,
							...(selection.packageName === undefined
								? {}
								: { packageName: selection.packageName }),
							packageBinding: selection.binding.localName,
							consumed,
							span: ref.span,
						});

						if (consumed) {
							consumedKeys.add(key);

							if (!draft.valid || !draftFile.valid || draftFile.uncertain) {
								addToMapSet(
									uncertainDraftByPendingFile,
									ref.sourcePath,
									draftFile.path,
								);
							}
						} else {
							addToMapSet(
								remainingDraftsByPendingFile,
								ref.sourcePath,
								draftFile.path,
							);
						}
					}
				}
			}
		}

		// 14. Propose removal for managed pending files ONLY when every change is consumed,
		//     no remaining draft or retained managed pending file needs it, and no uncertainty blocks removal.
		type PendingRetention = {
			readonly file: PendingFile;
			readonly reasons: Set<KeepReason>;
			readonly unconsumedChangeIds: ReadonlyArray<string>;
			readonly remainingDrafts: ReadonlyArray<string>;
		};

		const retentionByPath = new Map<string, PendingRetention>();

		for (const file of pendingFiles) {
			const reasons = new Set<KeepReason>();
			const unconsumedChangeIds: Array<string> = [];
			const remainingDrafts = Arr.sort(
				[
					...(remainingDraftsByPendingFile.get(file.path) ?? []),
					...unparseableRemainingDrafts,
				],
				Order.String,
			);

			if (file.changes.length === 0) reasons.add("no-changes");

			if (file.uncertain || !file.valid) reasons.add("uncertain-pending-file");

			if (file.changes.some((change) => !change.relocatable)) {
				reasons.add("unsafe-relocation");
			}

			if (duplicateIdFiles.has(file.path)) reasons.add("duplicate-change-id");

			for (const change of file.changes) {
				const key =
					change.exportName === undefined
						? undefined
						: changeKeyOf(file.path, change.exportName, change.id);

				if (key === undefined || !consumedKeys.has(key)) {
					unconsumedChangeIds.push(change.id);
				}
			}

			if (unconsumedChangeIds.length > 0) reasons.add("unconsumed-changes");

			if (remainingDrafts.length > 0) reasons.add("referenced-by-remaining-draft");

			if (
				(uncertainDraftByPendingFile.get(file.path)?.size ?? 0) > 0 ||
				unparseableDrafts.length > 0
			) {
				reasons.add("uncertain-draft");
			}

			if (hasSyntaxBrokenPendingFile && file.valid) {
				reasons.add("referenced-by-retained-pending");
			}

			retentionByPath.set(file.path, {
				file,
				reasons,
				unconsumedChangeIds,
				remainingDrafts,
			});
		}

		// Propagate retention across direct imports between managed pending files.
		let propagated = true;

		while (propagated) {
			propagated = false;

			for (const { file, reasons } of retentionByPath.values()) {
				if (reasons.size === 0) continue;

				for (const entry of file.imports) {
					if (entry.target.kind !== "relative") continue;

					const targetPath = pendingByCanonical.get(
						canonicalKey(entry.target.resolvedPath),
					);

					if (targetPath === undefined || targetPath === file.path) continue;

					const targetState = retentionByPath.get(targetPath);

					if (
						targetState !== undefined &&
						!targetState.reasons.has("referenced-by-retained-pending")
					) {
						targetState.reasons.add("referenced-by-retained-pending");
						propagated = true;
					}
				}
			}
		}

		const removals: Array<RemovalProposal> = [];

		for (const file of pendingFiles) {
			const state = retentionByPath.get(file.path);

			if (state === undefined || state.reasons.size === 0) {
				removals.push({
					path: file.path,
					action: "remove",
					changeIds: file.changes.map((change) => change.id),
				});
			} else {
				removals.push({
					path: file.path,
					action: "keep",
					reasons: [...state.reasons],
					unconsumedChangeIds: state.unconsumedChangeIds,
					remainingDrafts: state.remainingDrafts,
				});
			}
		}

		const usages: ReadonlyArray<ChangeUsage> = [...usageMap.values()];

		return {
			pendingFiles,
			draftFiles,
			definitions,
			packages,
			usages,
			removals,
			diagnostics: Arr.sort(diagnostics, orderDiagnostics),
			snapshot: { reads, globs },
		};
	}).pipe(Effect.withSpan("ReleaseAnalysis.analyze"));
