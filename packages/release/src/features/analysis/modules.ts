import type {
	ArrayLiteralExpression,
	CallExpression,
	Expression,
	Node,
	ObjectLiteralExpression,
	SourceFile,
} from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import {
	isArrayLiteralExpression,
	isCallExpression,
	isExportAssignment,
	isExportDeclaration,
	isIdentifier,
	isImportDeclaration,
	isInterfaceDeclaration,
	isNamedExports,
	isObjectBindingPattern,
	isObjectLiteralExpression,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isShorthandPropertyAssignment,
	isSpreadAssignment,
	isSpreadElement,
	isTaggedTemplateExpression,
	isTypeAliasDeclaration,
	isVariableStatement,
} from "typescript/ast/is";

import * as GenConfig from "../../configs/gen.ts";
import * as PackageConfig from "../../configs/package.ts";
import {
	bindingReferenceOf,
	collectLocalValueBindings,
	extractChangeExpression,
	extractImports,
	findDuplicateLocalValueBindings,
	findUnsafeConstructs,
	hasModifier,
	isConstVariableStatement,
	isWithinDirectory,
	locationOf,
	matchesCoreMemberCall,
	normalizeRelativePath,
	propertyNameText,
	rangeOf,
	resolveFactoryReference,
	spanOfRange,
	stringLiteralValue,
	textOf,
	unwrapExpression,
} from "./ast.ts";
import type {
	DefinitionLookup,
	ImportIndex,
	LineMap,
	LocalFactoryMap,
	PathResolver,
} from "./ast.ts";
import type {
	ChangeDeclaration,
	DefinitionExport,
	DefinitionModule,
	Diagnostic,
	DraftChangeReference,
	DraftExport,
	DraftFile,
	DraftPackageSelection,
	ImportEntry,
	ManagedIndex,
	ManagedIndexEntry,
	PackageRegistration,
	PendingFile,
	ReleaseEntry,
	VersionEntry,
	VersionModule,
} from "./types.ts";

const isTypeOnlyStatement = (statement: Node): boolean =>
	isTypeAliasDeclaration(statement) || isInterfaceDeclaration(statement);

const classifyDefinitionInitializer = (
	initializer: Expression,
	imports: ImportIndex,
	localFactories: LocalFactoryMap,
): "change" | "release" | "definitions" | undefined => {
	const expr = unwrapExpression(initializer);

	if (isCallExpression(expr)) {
		const matched = matchesCoreMemberCall(expr, imports, [
			{ modules: ["deltafold"], exportName: "Change", method: "define" },
			{ modules: [PackageConfig.name], exportName: "ReleaseChange", method: "define" },
			{
				modules: ["deltafold", "deltafold/release"],
				exportName: "Release",
				method: "define",
			},
			{ modules: ["deltafold"], exportName: "Definitions", method: "make" },
		]);

		if (matched === undefined) return undefined;

		if (matched.exportName === "Change" || matched.exportName === "ReleaseChange")
			return "change";

		if (matched.exportName === "Release") return "release";

		return "definitions";
	}

	if (isIdentifier(expr)) return localFactories.get(expr.text);

	if (isPropertyAccessExpression(expr)) {
		const base = unwrapExpression(expr.expression);

		if (
			isIdentifier(base) &&
			localFactories.get(base.text) === "definitions" &&
			(expr.name.text === "change" || expr.name.text === "release")
		) {
			return expr.name.text;
		}
	}

	return undefined;
};

export const analyzeDefinitionsModule = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	pathResolver: PathResolver,
): {
	readonly module: DefinitionModule;
	readonly exportKinds: ReadonlyMap<string, "change" | "release" | "definitions">;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	const exports: Array<DefinitionExport> = [];
	const exportKinds = new Map<string, "change" | "release" | "definitions">();
	const duplicateLocals = findDuplicateLocalValueBindings(path, sourceFile, map, imports);
	const diagnostics: Array<Diagnostic> = [...duplicateLocals.diagnostics];

	for (const statement of sourceFile.statements) {
		if (isImportDeclaration(statement) || isTypeOnlyStatement(statement)) continue;

		if (isConstVariableStatement(statement) && isVariableStatement(statement)) {
			const exported = hasModifier(statement.modifiers, SyntaxKind.ExportKeyword);

			for (const declaration of statement.declarationList.declarations) {
				if (declaration.initializer === undefined) continue;

				if (isIdentifier(declaration.name)) {
					const kind = classifyDefinitionInitializer(
						declaration.initializer,
						imports,
						localFactories,
					);

					if (kind === undefined) continue;

					localFactories.set(declaration.name.text, kind);

					if (exported) {
						const range = rangeOf(map, declaration);
						exportKinds.set(declaration.name.text, kind);
						exports.push({
							exportName: declaration.name.text,
							kind,
							span: spanOfRange(map, range),
							range,
						});
					}
				} else if (isObjectBindingPattern(declaration.name)) {
					const initKind = classifyDefinitionInitializer(
						declaration.initializer,
						imports,
						localFactories,
					);

					if (initKind !== "definitions") continue;

					for (const element of declaration.name.elements) {
						if (element.name === undefined || !isIdentifier(element.name)) continue;

						const sourceKey =
							element.propertyName === undefined
								? element.name.text
								: propertyNameText(element.propertyName);

						if (sourceKey !== "change" && sourceKey !== "release") continue;

						localFactories.set(element.name.text, sourceKey);

						if (exported) {
							const range = rangeOf(map, element);
							exportKinds.set(element.name.text, sourceKey);
							exports.push({
								exportName: element.name.text,
								kind: sourceKey,
								span: spanOfRange(map, range),
								range,
							});
						}
					}
				}
			}

			continue;
		}

		if (isExportAssignment(statement) && !statement.isExportEquals) {
			const kind = classifyDefinitionInitializer(
				statement.expression,
				imports,
				localFactories,
			);

			if (kind !== undefined) {
				const range = rangeOf(map, statement);
				exportKinds.set("default", kind);
				exports.push({
					exportName: "default",
					kind,
					span: spanOfRange(map, range),
					range,
				});
			}

			continue;
		}

		if (
			isExportDeclaration(statement) &&
			!statement.isTypeOnly &&
			statement.moduleSpecifier === undefined &&
			statement.exportClause !== undefined &&
			isNamedExports(statement.exportClause)
		) {
			for (const element of statement.exportClause.elements) {
				if (element.isTypeOnly) continue;

				const localName =
					element.propertyName === undefined
						? element.name.text
						: isIdentifier(element.propertyName)
							? element.propertyName.text
							: undefined;

				if (localName === undefined) continue;

				const kind = localFactories.get(localName);

				if (kind === undefined) continue;

				const range = rangeOf(map, element);
				exportKinds.set(element.name.text, kind);
				exports.push({
					exportName: element.name.text,
					kind,
					span: spanOfRange(map, range),
					range,
				});
			}
		}
	}

	for (const name of duplicateLocals.conflicting) {
		exportKinds.delete(name);
	}

	return {
		module: {
			path,
			imports: imports.entries,
			exports,
			valid: diagnostics.length === 0,
		},
		exportKinds,
		diagnostics,
	};
};

export const analyzePendingFile = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	pathResolver: PathResolver,
	definitions: DefinitionLookup,
	pendingPaths: ReadonlySet<string>,
): {
	readonly file: PendingFile;
	readonly conflictingExports: ReadonlySet<string>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const duplicateLocals = findDuplicateLocalValueBindings(path, sourceFile, map, imports);
	const diagnostics: Array<Diagnostic> = [...duplicateLocals.diagnostics];
	const changes: Array<ChangeDeclaration> = [];
	const localChanges = new Map<string, ChangeDeclaration>();
	const localBindings = collectLocalValueBindings(sourceFile);
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	const conflictingExports = new Set<string>();
	let uncertain = duplicateLocals.diagnostics.length > 0;

	for (const entry of imports.entries) {
		if (entry.isSideEffect) {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: `Side-effect import "${entry.specifier}" in a pending change file cannot be safely relocated.`,
				subjects: [path, entry.specifier],
				location: { path, span: entry.span },
			});
		}

		if (entry.target.kind === "outside-workspace") {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "OutsideWorkspace",
				message: `Import "${entry.specifier}" resolves outside the workspace root.`,
				subjects: [path, entry.specifier],
				location: { path, span: entry.specifierSpan },
			});
		}
	}

	for (const statement of sourceFile.statements) {
		if (isImportDeclaration(statement) || isTypeOnlyStatement(statement)) continue;

		if (isVariableStatement(statement)) {
			const exported = hasModifier(statement.modifiers, SyntaxKind.ExportKeyword);

			if (!isConstVariableStatement(statement)) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Pending change files only support const declarations.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			if (statement.declarationList.declarations.length !== 1) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Declare one change per const statement in a pending change file.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			const declaration = statement.declarationList.declarations[0];

			if (
				declaration === undefined ||
				!isIdentifier(declaration.name) ||
				declaration.initializer === undefined
			) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message:
						"Pending change declarations must use a simple identifier binding with an initializer.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			const localName = declaration.name.text;
			const extracted = extractChangeExpression({
				path,
				map,
				imports,
				definitions,
				localFactories,
				localBindings,
				expression: declaration.initializer,
				declarationNode: statement,
				...(exported ? { exportName: localName } : {}),
				localName,
				pendingPaths,
			});

			if (!exported) {
				if (extracted.declaration !== undefined) {
					diagnostics.push(...extracted.diagnostics);

					if (!extracted.declaration.relocatable) uncertain = true;

					if (duplicateLocals.conflicting.has(localName)) {
						uncertain = true;
						localChanges.delete(localName);
					} else {
						localChanges.set(localName, extracted.declaration);
					}
				} else {
					uncertain = true;
					diagnostics.push({
						severity: "error",
						reason: "UnsupportedSyntax",
						message: `Pending change file contains non-change local binding "${localName}".`,
						subjects: [path, localName],
						location: locationOf(path, map, statement),
					});
				}

				continue;
			}

			diagnostics.push(...extracted.diagnostics);

			if (extracted.declaration === undefined) {
				uncertain = true;
				continue;
			}

			if (!extracted.declaration.relocatable) uncertain = true;

			changes.push(extracted.declaration);
			continue;
		}

		if (isExportAssignment(statement)) {
			if (statement.isExportEquals) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "export = assignments are not supported in pending change files.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			const expr = unwrapExpression(statement.expression);

			if (isIdentifier(expr)) {
				if (duplicateLocals.conflicting.has(expr.text)) {
					uncertain = true;
					conflictingExports.add("default");
					continue;
				}

				const local = localChanges.get(expr.text);

				if (local !== undefined) {
					changes.push({ ...local, exportName: "default" });

					if (!local.relocatable) uncertain = true;

					continue;
				}
			}

			const extracted = extractChangeExpression({
				path,
				map,
				imports,
				definitions,
				localFactories,
				localBindings,
				expression: statement.expression,
				declarationNode: statement,
				exportName: "default",
				pendingPaths,
			});
			diagnostics.push(...extracted.diagnostics);

			if (extracted.declaration === undefined) {
				uncertain = true;
				continue;
			}

			if (!extracted.declaration.relocatable) uncertain = true;

			changes.push(extracted.declaration);
			continue;
		}

		if (isExportDeclaration(statement)) {
			if (statement.isTypeOnly) continue;

			if (
				statement.moduleSpecifier !== undefined ||
				statement.exportClause === undefined ||
				!isNamedExports(statement.exportClause)
			) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Re-exports are not supported in pending change files.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			for (const element of statement.exportClause.elements) {
				if (element.isTypeOnly) continue;

				const localName =
					element.propertyName === undefined
						? element.name.text
						: isIdentifier(element.propertyName)
							? element.propertyName.text
							: undefined;

				if (localName !== undefined && duplicateLocals.conflicting.has(localName)) {
					uncertain = true;
					conflictingExports.add(element.name.text);
					continue;
				}

				const local = localName === undefined ? undefined : localChanges.get(localName);

				if (local === undefined) {
					uncertain = true;
					diagnostics.push({
						severity: "error",
						reason: "UnsupportedSyntax",
						message: `Export "${element.name.text}" does not reference a supported change declaration in this file.`,
						subjects: [path, element.name.text],
						location: locationOf(path, map, element),
					});
					continue;
				}

				changes.push({ ...local, exportName: element.name.text });

				if (!local.relocatable) uncertain = true;
			}

			continue;
		}

		uncertain = true;
		diagnostics.push({
			severity: "error",
			reason: "UnsupportedSyntax",
			message:
				"Pending change files may only contain imports and exported change declarations.",
			subjects: [path],
			location: locationOf(path, map, statement),
		});
	}

	const exportedLocals = new Set(
		changes.flatMap((change) => (change.localName === undefined ? [] : [change.localName])),
	);

	for (const [localName, declaration] of localChanges) {
		if (!exportedLocals.has(localName)) {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "UnsupportedSyntax",
				message: `Pending change "${localName}" is declared locally but not exported.`,
				subjects: [path, localName],
				location: { path, span: declaration.span },
			});
		}
	}

	const seenIds = new Map<string, ChangeDeclaration>();
	const seenExports = new Map<string, ChangeDeclaration>();

	for (const change of changes) {
		const previousId = seenIds.get(change.id);

		if (previousId !== undefined) {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "DuplicateChangeId",
				message: `Change "${change.id}" is declared more than once in ${path}.`,
				subjects: [path, change.id],
				location: { path, span: change.idSpan },
				related: [
					{
						location: { path, span: previousId.idSpan },
						message: `First declaration of "${change.id}".`,
					},
				],
			});
		} else {
			seenIds.set(change.id, change);
		}

		if (change.exportName !== undefined) {
			const previousExport = seenExports.get(change.exportName);

			if (previousExport !== undefined) {
				uncertain = true;
				conflictingExports.add(change.exportName);
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: `Export "${change.exportName}" is declared more than once in ${path}.`,
					subjects: [path, change.exportName],
					location: { path, span: change.span },
					related: [
						{
							location: { path, span: previousExport.span },
							message: `First export of "${change.exportName}".`,
						},
					],
				});
			} else {
				seenExports.set(change.exportName, change);
			}
		}
	}

	if (changes.length === 0 && diagnostics.length === 0) {
		uncertain = true;
		diagnostics.push({
			severity: "error",
			reason: "UnsupportedSyntax",
			message: "Pending change file exports no change declarations.",
			subjects: [path],
			location: { path },
		});
	}

	return {
		file: {
			path,
			imports: imports.entries,
			changes,
			valid: diagnostics.length === 0 && !uncertain,
			uncertain,
		},
		conflictingExports,
		diagnostics,
	};
};

export type PendingChangeLookup = ReadonlyMap<
	string,
	ReadonlyMap<string, ChangeDeclaration | "ambiguous">
>;

export type PackageBindingLookup = {
	readonly byCanonicalModuleExport: ReadonlyMap<string, string | null>;
	readonly hasConfiguredModules: boolean;
};

const resolvePackageName = (
	imports: ImportIndex,
	localName: string,
	lookup: PackageBindingLookup,
	pathResolver: PathResolver,
): string | undefined => {
	const imported = imports.byLocal.get(localName);

	if (
		imported === undefined ||
		imported.binding.isTypeOnly ||
		imported.entry.target.kind !== "relative"
	) {
		return undefined;
	}

	const key = `${pathResolver.canonical(imported.entry.target.resolvedPath)}#${imported.binding.importedName}`;
	const found = lookup.byCanonicalModuleExport.get(key);

	return found ?? undefined;
};

export const analyzeDraftFile = (options: {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly pathResolver: PathResolver;
	readonly definitions: DefinitionLookup;
	readonly pendingFiles: ReadonlyMap<string, PendingFile>;
	readonly pendingChanges: PendingChangeLookup;
	readonly pendingPaths: ReadonlySet<string>;
	readonly packageLookup: PackageBindingLookup;
}): {
	readonly file: DraftFile;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const {
		path,
		sourceFile,
		map,
		pathResolver,
		definitions,
		pendingFiles,
		pendingChanges,
		pendingPaths,
		packageLookup,
	} = options;
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const duplicateLocals = findDuplicateLocalValueBindings(path, sourceFile, map, imports);
	const diagnostics: Array<Diagnostic> = [
		...duplicateLocals.diagnostics,
		...findUnsafeConstructs(path, map, sourceFile),
	];
	let uncertain = diagnostics.length > 0;

	const localBindings = collectLocalValueBindings(sourceFile);
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	const localChanges = new Map<string, ChangeDeclaration>();
	const localArrays = new Map<string, ArrayLiteralExpression>();
	const localObjects = new Map<string, ObjectLiteralExpression>();
	const localDraftCalls = new Map<string, CallExpression>();
	const drafts: Array<DraftExport> = [];

	const isReleaseDraftCall = (expression: Expression): CallExpression | undefined => {
		const expr = unwrapExpression(expression);

		if (!isCallExpression(expr)) return undefined;

		const matched = matchesCoreMemberCall(expr, imports, [
			{ modules: [PackageConfig.name], exportName: "ReleaseDraft", method: "make" },
		]);

		return matched === undefined ? undefined : expr;
	};

	const parseChangeArray = (
		expression: Expression,
	): { readonly refs: ReadonlyArray<DraftChangeReference>; readonly valid: boolean } => {
		const unwrapped = unwrapExpression(expression);
		const arrayNode = isArrayLiteralExpression(unwrapped)
			? unwrapped
			: isIdentifier(unwrapped)
				? localArrays.get(unwrapped.text)
				: undefined;

		if (arrayNode === undefined) {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "UnsupportedSyntax",
				message: "Draft changes must be a static array literal.",
				subjects: [path],
				location: locationOf(path, map, unwrapped),
			});
			return { refs: [], valid: false };
		}

		const refs: Array<DraftChangeReference> = [];
		let valid = true;

		for (const element of arrayNode.elements) {
			if (isSpreadElement(element)) {
				uncertain = true;
				valid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Spread elements are not supported in draft change lists.",
					subjects: [path],
					location: locationOf(path, map, element),
				});
				continue;
			}

			const item = unwrapExpression(element);

			if (isIdentifier(item)) {
				const range = rangeOf(map, item);
				const span = spanOfRange(map, range);

				if (duplicateLocals.conflicting.has(item.text)) {
					uncertain = true;
					valid = false;
					refs.push({
						kind: "unresolved",
						expression: textOf(map, item),
						span,
						range,
					});
					continue;
				}

				const localChange = localChanges.get(item.text);

				if (localChange !== undefined) {
					if (!localChange.relocatable) {
						uncertain = true;
						valid = false;
					}

					refs.push({ kind: "inline", change: localChange });
					continue;
				}

				const imported = imports.byLocal.get(item.text);

				if (imported === undefined) {
					uncertain = true;
					valid = false;
					diagnostics.push({
						severity: "error",
						reason: "UnsupportedSyntax",
						message: `Change binding "${item.text}" is neither imported nor declared as a local change in ${path}.`,
						subjects: [path, item.text],
						location: { path, span },
					});
					refs.push({
						kind: "unresolved",
						expression: textOf(map, item),
						span,
						range,
					});
					continue;
				}

				const { entry, binding } = imported;

				if (binding.isTypeOnly) {
					uncertain = true;
					valid = false;
					diagnostics.push({
						severity: "error",
						reason: "UnsupportedSyntax",
						message: `Change "${item.text}" is imported as type-only and cannot be used as a runtime value.`,
						subjects: [path, item.text],
						location: { path, span },
						related: [
							{
								location: { path, span: entry.span },
								message: `Type-only import from "${entry.specifier}".`,
							},
						],
					});
					refs.push({
						kind: "unresolved",
						expression: textOf(map, item),
						span,
						range,
					});
					continue;
				}

				if (
					entry.target.kind === "relative" &&
					pendingPaths.has(entry.target.resolvedPath)
				) {
					const targetPath = entry.target.resolvedPath;
					const pendingFile = pendingFiles.get(targetPath);
					const declared = pendingChanges.get(targetPath)?.get(binding.importedName);

					if (declared !== undefined && declared !== "ambiguous") {
						refs.push({
							kind: "standalone",
							changeId: declared.id,
							sourcePath: targetPath,
							exportName: binding.importedName,
							localName: item.text,
							span,
							range,
						});
						continue;
					}

					uncertain = true;
					valid = false;
					diagnostics.push({
						severity: "error",
						reason: "UnmanagedPendingImport",
						message:
							declared === "ambiguous"
								? `Pending file ${targetPath} has conflicting exports named "${binding.importedName}".`
								: pendingFile?.uncertain
									? `Pending file ${targetPath} could not be analyzed cleanly for export "${binding.importedName}".`
									: `Pending file ${targetPath} does not export a change named "${binding.importedName}".`,
						subjects: [path, targetPath, binding.importedName],
						location: { path, span },
						related: [
							{
								location: { path, span: entry.span },
								message: `Imported here from "${entry.specifier}".`,
							},
						],
					});
					refs.push({
						kind: "unmanaged-import",
						localName: item.text,
						importedName: binding.importedName,
						target: entry.target,
						span,
						range,
					});
					continue;
				}

				uncertain = true;
				valid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnmanagedPendingImport",
					message: `Change "${item.text}" is imported from "${entry.specifier}", outside workspace root .deltafold/changes/.`,
					subjects: [path, item.text, entry.specifier],
					location: { path, span },
					related: [
						{
							location: { path, span: entry.span },
							message: "Direct import target is not a managed root pending file.",
						},
					],
				});
				refs.push({
					kind: "unmanaged-import",
					localName: item.text,
					importedName: binding.importedName,
					target: entry.target,
					span,
					range,
				});
				continue;
			}

			if (isTaggedTemplateExpression(item)) {
				const extracted = extractChangeExpression({
					path,
					map,
					imports,
					definitions,
					localFactories,
					localBindings,
					expression: item,
					pendingPaths,
				});
				diagnostics.push(...extracted.diagnostics);

				if (extracted.declaration !== undefined) {
					refs.push({ kind: "inline", change: extracted.declaration });

					if (!extracted.declaration.relocatable) {
						uncertain = true;
						valid = false;
					}
				} else {
					uncertain = true;
					valid = false;
					const range = rangeOf(map, item);
					refs.push({
						kind: "unresolved",
						expression: textOf(map, item),
						span: spanOfRange(map, range),
						range,
					});
				}

				continue;
			}

			uncertain = true;
			valid = false;
			const range = rangeOf(map, item);
			const span = spanOfRange(map, range);
			diagnostics.push({
				severity: "error",
				reason: "UnsupportedSyntax",
				message:
					"Draft change entries must be imported pending changes, local change bindings, or inline change declarations.",
				subjects: [path],
				location: { path, span },
			});
			refs.push({
				kind: "unresolved",
				expression: textOf(map, item),
				span,
				range,
			});
		}

		return { refs, valid };
	};

	const parseDraftCall = (
		exportName: string,
		localName: string | undefined,
		call: CallExpression,
		declarationNode: Node,
	): DraftExport => {
		const callRange = rangeOf(map, declarationNode);
		const callSpan = spanOfRange(map, callRange);
		const groupArg = call.arguments[0];
		const inputArg = call.arguments[1];
		let draftValid = true;

		if (groupArg === undefined || inputArg === undefined) {
			uncertain = true;
			draftValid = false;
			diagnostics.push({
				severity: "error",
				reason: "AmbiguousDraft",
				message: "ReleaseDraft.make requires both a group and an input object.",
				subjects: [path, exportName],
				location: locationOf(path, map, call),
			});
			return {
				exportName,
				...(localName === undefined ? {} : { localName }),
				groupBinding: { localName: "", span: callSpan, range: callRange },
				packages: [],
				span: callSpan,
				range: callRange,
				valid: false,
			};
		}

		const groupExpr = unwrapExpression(groupArg);
		let groupBinding: DraftExport["groupBinding"];

		if (isIdentifier(groupExpr)) {
			groupBinding = bindingReferenceOf(groupExpr, map, imports);

			if (imports.byLocal.get(groupExpr.text)?.binding.isTypeOnly) {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: `Group binding "${groupExpr.text}" is imported as type-only and cannot be used as a runtime value.`,
					subjects: [path, exportName, groupExpr.text],
					location: { path, span: groupBinding.span },
				});
			}
		} else {
			uncertain = true;
			draftValid = false;
			const range = rangeOf(map, groupExpr);
			groupBinding = {
				localName: textOf(map, groupExpr),
				span: spanOfRange(map, range),
				range,
			};
			diagnostics.push({
				severity: "error",
				reason: "AmbiguousDraft",
				message: "ReleaseDraft.make group argument must be a direct identifier binding.",
				subjects: [path, exportName],
				location: { path, span: groupBinding.span },
			});
		}

		const unwrappedInput = unwrapExpression(inputArg);
		const inputObj = isObjectLiteralExpression(unwrappedInput)
			? unwrappedInput
			: isIdentifier(unwrappedInput)
				? localObjects.get(unwrappedInput.text)
				: undefined;

		if (inputObj === undefined) {
			uncertain = true;
			draftValid = false;
			diagnostics.push({
				severity: "error",
				reason: "AmbiguousDraft",
				message: "ReleaseDraft.make input must be a static object literal.",
				subjects: [path, exportName],
				location: locationOf(path, map, unwrappedInput),
			});
			return {
				exportName,
				...(localName === undefined ? {} : { localName }),
				groupBinding,
				packages: [],
				span: callSpan,
				range: callRange,
				valid: false,
			};
		}

		let packagesExpr: Expression | undefined;

		for (const property of inputObj.properties) {
			if (isSpreadAssignment(property)) {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "AmbiguousDraft",
					message: "Spread properties are not supported in ReleaseDraft.make input.",
					subjects: [path, exportName],
					location: locationOf(path, map, property),
				});
				continue;
			}

			if (isPropertyAssignment(property)) {
				if (propertyNameText(property.name) === "packages") {
					packagesExpr = property.initializer;
				}
			} else if (isShorthandPropertyAssignment(property) && isIdentifier(property.name)) {
				if (property.name.text === "packages") packagesExpr = property.name;
			}
		}

		if (packagesExpr === undefined) {
			uncertain = true;
			draftValid = false;
			diagnostics.push({
				severity: "error",
				reason: "AmbiguousDraft",
				message: "ReleaseDraft.make input must include a static packages array.",
				subjects: [path, exportName],
				location: locationOf(path, map, inputObj),
			});
			return {
				exportName,
				...(localName === undefined ? {} : { localName }),
				groupBinding,
				packages: [],
				span: callSpan,
				range: callRange,
				valid: false,
			};
		}

		const unwrappedPackages = unwrapExpression(packagesExpr);
		const packagesArray = isArrayLiteralExpression(unwrappedPackages)
			? unwrappedPackages
			: isIdentifier(unwrappedPackages)
				? localArrays.get(unwrappedPackages.text)
				: undefined;

		if (packagesArray === undefined) {
			uncertain = true;
			draftValid = false;
			diagnostics.push({
				severity: "error",
				reason: "UnsupportedSyntax",
				message: "Draft packages must be a static array literal.",
				subjects: [path, exportName],
				location: locationOf(path, map, unwrappedPackages),
			});
			return {
				exportName,
				...(localName === undefined ? {} : { localName }),
				groupBinding,
				packages: [],
				span: callSpan,
				range: callRange,
				valid: false,
			};
		}

		const selections: Array<DraftPackageSelection> = [];
		const seenPackages = new Map<
			string,
			{ readonly label: string; readonly span: DraftPackageSelection["span"] }
		>();

		const checkPackageBinding = (
			ident: { readonly text: string },
			binding: DraftPackageSelection["binding"],
		): string | undefined => {
			if (duplicateLocals.conflicting.has(ident.text)) {
				uncertain = true;
				draftValid = false;
				return undefined;
			}

			if (imports.byLocal.get(ident.text)?.binding.isTypeOnly) {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: `Package binding "${ident.text}" is imported as type-only and cannot be used as a runtime value.`,
					subjects: [path, ident.text],
					location: { path, span: binding.span },
				});
				return undefined;
			}

			const packageName = resolvePackageName(
				imports,
				ident.text,
				packageLookup,
				pathResolver,
			);

			if (packageName === undefined && packageLookup.hasConfiguredModules) {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnknownPackageBinding",
					message: `Package binding "${ident.text}" does not match any configured package registration.`,
					subjects: [path, ident.text],
					location: { path, span: binding.span },
				});
			}

			return packageName;
		};

		for (const element of packagesArray.elements) {
			if (isSpreadElement(element)) {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Spread elements are not supported in draft packages lists.",
					subjects: [path, exportName],
					location: locationOf(path, map, element),
				});
				continue;
			}

			const item = unwrapExpression(element);
			const itemRange = rangeOf(map, item);
			const itemSpan = spanOfRange(map, itemRange);
			let selection: DraftPackageSelection | undefined;

			if (isIdentifier(item)) {
				const binding = bindingReferenceOf(item, map, imports);
				const packageName = checkPackageBinding(item, binding);

				selection = {
					...(packageName === undefined ? {} : { packageName }),
					binding,
					bare: true,
					changes: [],
					span: itemSpan,
					range: itemRange,
				};
			} else if (isObjectLiteralExpression(item)) {
				let pkgExpr: Expression | undefined;
				let changesExpr: Expression | undefined;
				let previous: string | undefined;
				let version: string | undefined;

				for (const property of item.properties) {
					if (isSpreadAssignment(property)) {
						uncertain = true;
						draftValid = false;
						diagnostics.push({
							severity: "error",
							reason: "UnsupportedSyntax",
							message:
								"Spread properties are not supported in draft package entries.",
							subjects: [path, exportName],
							location: locationOf(path, map, property),
						});
						continue;
					}

					const propName = isPropertyAssignment(property)
						? propertyNameText(property.name)
						: isShorthandPropertyAssignment(property) && isIdentifier(property.name)
							? property.name.text
							: undefined;
					const propValue: Expression | undefined = isPropertyAssignment(property)
						? property.initializer
						: isShorthandPropertyAssignment(property) && isIdentifier(property.name)
							? property.name
							: undefined;

					if (propName === undefined || propValue === undefined) {
						uncertain = true;
						draftValid = false;
						diagnostics.push({
							severity: "error",
							reason: "UnsupportedSyntax",
							message: "Unsupported property form in draft package entry.",
							subjects: [path, exportName],
							location: locationOf(path, map, property),
						});
						continue;
					}

					if (propName === "package") pkgExpr = propValue;
					else if (propName === "changes") changesExpr = propValue;
					else if (propName === "previous")
						previous = stringLiteralValue(unwrapExpression(propValue));
					else if (propName === "version")
						version = stringLiteralValue(unwrapExpression(propValue));
				}

				const unwrappedPkg = pkgExpr === undefined ? undefined : unwrapExpression(pkgExpr);

				if (unwrappedPkg === undefined || !isIdentifier(unwrappedPkg)) {
					uncertain = true;
					draftValid = false;
					diagnostics.push({
						severity: "error",
						reason: "UnsupportedSyntax",
						message: "Draft package entry must specify a direct package identifier.",
						subjects: [path, exportName],
						location: locationOf(path, map, unwrappedPkg ?? item),
					});
					continue;
				}

				const binding = bindingReferenceOf(unwrappedPkg, map, imports);
				const packageName = checkPackageBinding(unwrappedPkg, binding);
				const parsedChanges =
					changesExpr === undefined
						? { refs: [], valid: true }
						: parseChangeArray(changesExpr);

				if (!parsedChanges.valid) draftValid = false;

				selection = {
					...(packageName === undefined ? {} : { packageName }),
					binding,
					bare: false,
					...(previous === undefined ? {} : { previous }),
					...(version === undefined ? {} : { version }),
					changes: parsedChanges.refs,
					span: itemSpan,
					range: itemRange,
				};
			} else {
				uncertain = true;
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message:
						"Draft package entries must be package identifiers or static selection object literals.",
					subjects: [path, exportName],
					location: { path, span: itemSpan },
				});
				continue;
			}

			// Detect duplicate package assignments within one draft, preserving imported identity.
			const pkgKey =
				selection.packageName !== undefined
					? `pkg:${selection.packageName}`
					: selection.binding.target?.kind === "relative"
						? `rel:${pathResolver.canonical(selection.binding.target.resolvedPath)}#${selection.binding.importedName ?? ""}`
						: selection.binding.target?.kind === "package"
							? `ext:${selection.binding.target.specifier}#${selection.binding.importedName ?? ""}`
							: `local:${selection.binding.localName}`;
			const pkgLabel = selection.packageName ?? selection.binding.localName;
			const previousPkg = seenPackages.get(pkgKey);

			if (previousPkg !== undefined) {
				draftValid = false;
				diagnostics.push({
					severity: "error",
					reason: "DuplicatePackageAssignment",
					message: `Package "${pkgLabel}" is assigned more than once in draft "${exportName}".`,
					subjects: [path, exportName, pkgLabel],
					location: { path, span: selection.span },
					related: [
						{
							location: { path, span: previousPkg.span },
							message: `First assignment of "${pkgLabel}".`,
						},
					],
				});
			} else {
				seenPackages.set(pkgKey, { label: pkgLabel, span: selection.span });
			}

			// Detect duplicate change assignments within the same package selection.
			const seenChanges = new Map<
				string,
				{ readonly label: string; readonly span: DraftPackageSelection["span"] }
			>();

			for (const ref of selection.changes) {
				let changeKey: string | undefined;
				let changeLabel: string | undefined;
				let refSpan: DraftPackageSelection["span"];

				if (ref.kind === "standalone") {
					changeKey = `id:${ref.changeId}`;
					changeLabel = ref.changeId;
					refSpan = ref.span;
				} else if (ref.kind === "inline") {
					changeKey = `id:${ref.change.id}`;
					changeLabel = ref.change.id;
					refSpan = ref.change.span;
				} else if (ref.kind === "unmanaged-import") {
					changeKey =
						ref.target.kind === "relative"
							? `unmanaged:${pathResolver.canonical(ref.target.resolvedPath)}#${ref.importedName}`
							: `unmanaged:${ref.target.specifier}#${ref.importedName}`;
					changeLabel = ref.localName;
					refSpan = ref.span;
				} else {
					continue;
				}

				const previousChange = seenChanges.get(changeKey);

				if (previousChange !== undefined) {
					draftValid = false;
					diagnostics.push({
						severity: "error",
						reason: "DuplicateChangeAssignment",
						message: `Change "${changeLabel}" is assigned more than once to "${pkgLabel}" in draft "${exportName}".`,
						subjects: [path, exportName, pkgLabel, changeLabel],
						location: { path, span: refSpan },
						related: [
							{
								location: { path, span: previousChange.span },
								message: `First assignment of "${changeLabel}" to "${pkgLabel}".`,
							},
						],
					});
				} else {
					seenChanges.set(changeKey, { label: changeLabel, span: refSpan });
				}
			}

			selections.push(selection);
		}

		return {
			exportName,
			...(localName === undefined ? {} : { localName }),
			groupBinding,
			packages: selections,
			span: callSpan,
			range: callRange,
			valid: draftValid,
		};
	};

	for (const statement of sourceFile.statements) {
		if (isImportDeclaration(statement) || isTypeOnlyStatement(statement)) continue;

		if (isVariableStatement(statement)) {
			const exported = hasModifier(statement.modifiers, SyntaxKind.ExportKeyword);

			if (!isConstVariableStatement(statement)) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Draft files only support const declarations.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			for (const declaration of statement.declarationList.declarations) {
				if (!isIdentifier(declaration.name) || declaration.initializer === undefined) {
					if (exported) {
						uncertain = true;
						diagnostics.push({
							severity: "error",
							reason: "UnsupportedSyntax",
							message:
								"Exported draft declarations must use a simple identifier binding.",
							subjects: [path],
							location: locationOf(path, map, declaration),
						});
					}

					continue;
				}

				const name = declaration.name.text;
				const init = unwrapExpression(declaration.initializer);

				const factoryKind = classifyDefinitionInitializer(init, imports, localFactories);

				if (factoryKind !== undefined) {
					localFactories.set(name, factoryKind);
					continue;
				}

				const draftCall = isReleaseDraftCall(init);

				if (draftCall !== undefined) {
					localDraftCalls.set(name, draftCall);

					if (exported) {
						drafts.push(parseDraftCall(name, name, draftCall, statement));
					}

					continue;
				}

				if (isTaggedTemplateExpression(init)) {
					const extracted = extractChangeExpression({
						path,
						map,
						imports,
						definitions,
						localFactories,
						localBindings,
						expression: init,
						declarationNode: statement,
						...(exported ? { exportName: name } : {}),
						localName: name,
						pendingPaths,
					});

					if (extracted.declaration !== undefined) {
						diagnostics.push(...extracted.diagnostics);

						if (!extracted.declaration.relocatable) uncertain = true;

						localChanges.set(name, extracted.declaration);
						continue;
					}
				}

				if (!exported) {
					if (isArrayLiteralExpression(init)) {
						localArrays.set(name, init);
						continue;
					}

					if (isObjectLiteralExpression(init)) {
						localObjects.set(name, init);
						continue;
					}
				}

				if (exported) {
					uncertain = true;
					diagnostics.push({
						severity: "error",
						reason: "AmbiguousDraft",
						message: `Exported binding "${name}" is not a supported ReleaseDraft.make(...) declaration.`,
						subjects: [path, name],
						location: locationOf(path, map, statement),
					});
				}
			}

			continue;
		}

		if (isExportAssignment(statement)) {
			if (statement.isExportEquals) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "export = assignments are not supported in draft files.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			const expr = unwrapExpression(statement.expression);
			const directCall = isReleaseDraftCall(expr);

			if (directCall !== undefined) {
				drafts.push(parseDraftCall("default", undefined, directCall, statement));
				continue;
			}

			if (isIdentifier(expr)) {
				const localCall = localDraftCalls.get(expr.text);

				if (localCall !== undefined) {
					drafts.push(parseDraftCall("default", expr.text, localCall, statement));
					continue;
				}
			}

			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "AmbiguousDraft",
				message:
					"Default export in draft file is not a supported ReleaseDraft.make(...) declaration.",
				subjects: [path],
				location: locationOf(path, map, statement),
			});
			continue;
		}

		if (isExportDeclaration(statement)) {
			if (statement.isTypeOnly) continue;

			if (
				statement.moduleSpecifier !== undefined ||
				statement.exportClause === undefined ||
				!isNamedExports(statement.exportClause)
			) {
				uncertain = true;
				diagnostics.push({
					severity: "error",
					reason: "AmbiguousDraft",
					message: "Re-exports are not supported in draft files.",
					subjects: [path],
					location: locationOf(path, map, statement),
				});
				continue;
			}

			for (const element of statement.exportClause.elements) {
				if (element.isTypeOnly) continue;

				const localName =
					element.propertyName === undefined
						? element.name.text
						: isIdentifier(element.propertyName)
							? element.propertyName.text
							: undefined;
				const localCall =
					localName === undefined ? undefined : localDraftCalls.get(localName);

				if (localCall === undefined) {
					uncertain = true;
					diagnostics.push({
						severity: "error",
						reason: "AmbiguousDraft",
						message: `Export "${element.name.text}" does not reference a supported ReleaseDraft.make(...) declaration.`,
						subjects: [path, element.name.text],
						location: locationOf(path, map, element),
					});
					continue;
				}

				drafts.push(parseDraftCall(element.name.text, localName, localCall, element));
			}

			continue;
		}

		uncertain = true;
		diagnostics.push({
			severity: "error",
			reason: "UnsupportedSyntax",
			message: "Unsupported top-level statement in draft file.",
			subjects: [path],
			location: locationOf(path, map, statement),
		});
	}

	if (drafts.length === 0 && diagnostics.length === 0) {
		uncertain = true;
		diagnostics.push({
			severity: "error",
			reason: "AmbiguousDraft",
			message: "Draft file exports no ReleaseDraft.make(...) declaration.",
			subjects: [path],
			location: { path },
		});
	}

	return {
		file: {
			path,
			imports: imports.entries,
			drafts,
			valid: diagnostics.length === 0 && !uncertain && drafts.every((draft) => draft.valid),
			uncertain,
		},
		diagnostics,
	};
};

export const analyzePackageModule = (options: {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly pathResolver: PathResolver;
	readonly versionsDir: string;
	readonly configuredPackageName: string;
	readonly expectedExportName?: string;
}): {
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly registration?: PackageRegistration;
	readonly versionModulePaths: ReadonlyArray<string>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const {
		path,
		sourceFile,
		map,
		pathResolver,
		versionsDir,
		configuredPackageName,
		expectedExportName,
	} = options;
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const duplicateLocals = findDuplicateLocalValueBindings(
		path,
		sourceFile,
		map,
		imports,
		"UnknownPackageBinding",
	);
	const diagnostics: Array<Diagnostic> = [...duplicateLocals.diagnostics];
	const normalizedVersionsDir = normalizeRelativePath(versionsDir).replace(/\/+$/, "");
	const indexPath = `${normalizedVersionsDir}/index.ts`;
	const canonicalIndexPath = pathResolver.canonical(indexPath);
	const versionModulePaths: Array<string> = [];

	for (const entry of imports.entries) {
		if (entry.isTypeOnly || entry.target.kind !== "relative") continue;

		const resolved = entry.target.resolvedPath;
		const canonical = pathResolver.canonical(resolved);

		if (
			isWithinDirectory(pathResolver, normalizedVersionsDir, resolved) &&
			canonical !== canonicalIndexPath &&
			!versionModulePaths.includes(resolved)
		) {
			versionModulePaths.push(resolved);
		}
	}

	const registrations: Array<PackageRegistration> = [];

	for (const statement of sourceFile.statements) {
		if (!isVariableStatement(statement) || !isConstVariableStatement(statement)) continue;

		if (!hasModifier(statement.modifiers, SyntaxKind.ExportKeyword)) continue;

		for (const declaration of statement.declarationList.declarations) {
			if (!isIdentifier(declaration.name) || declaration.initializer === undefined) continue;

			const expr = unwrapExpression(declaration.initializer);

			if (!isCallExpression(expr)) continue;

			const matched = matchesCoreMemberCall(expr, imports, [
				{ modules: ["deltafold"], exportName: "Package", method: "make" },
			]);

			if (matched === undefined) continue;

			const nameArg = expr.arguments[0];
			const packageName =
				nameArg === undefined ? undefined : stringLiteralValue(unwrapExpression(nameArg));
			const range = rangeOf(map, declaration);
			registrations.push({
				path,
				exportName: declaration.name.text,
				...(packageName === undefined ? {} : { packageName }),
				span: spanOfRange(map, range),
				range,
			});
		}
	}

	let registration: PackageRegistration | undefined;

	if (expectedExportName !== undefined) {
		registration = registrations.find((entry) => entry.exportName === expectedExportName);

		if (registration === undefined) {
			diagnostics.push({
				severity: "error",
				reason: "UnknownPackageBinding",
				message: `Package module ${path} does not export a Package.make(...) binding named "${expectedExportName}" for ${configuredPackageName}.`,
				subjects: [configuredPackageName, path, expectedExportName],
				location: { path },
			});
		}
	} else if (registrations.length === 1) {
		registration = registrations[0];
	} else if (registrations.length > 1) {
		const byName = registrations.filter((entry) => entry.packageName === configuredPackageName);

		if (byName.length === 1) {
			registration = byName[0];
		} else {
			diagnostics.push({
				severity: "error",
				reason: "UnknownPackageBinding",
				message: `Package module ${path} exports multiple Package.make(...) bindings; configure exportName for ${configuredPackageName}.`,
				subjects: [configuredPackageName, path],
				location: { path },
			});
		}
	} else {
		diagnostics.push({
			severity: "error",
			reason: "UnknownPackageBinding",
			message: `Package module ${path} exports no Package.make(...) binding for ${configuredPackageName}.`,
			subjects: [configuredPackageName, path],
			location: { path },
		});
	}

	if (
		registration !== undefined &&
		registration.packageName !== undefined &&
		registration.packageName !== configuredPackageName
	) {
		diagnostics.push({
			severity: "error",
			reason: "UnknownPackageBinding",
			message: `Package export "${registration.exportName}" in ${path} declares "${registration.packageName}", not configured "${configuredPackageName}".`,
			subjects: [
				configuredPackageName,
				registration.packageName,
				path,
				registration.exportName,
			],
			location: { path, span: registration.span },
		});
		registration = undefined;
	}

	if (registration !== undefined && duplicateLocals.conflicting.has(registration.exportName)) {
		registration = undefined;
	}

	return {
		imports: imports.entries,
		...(registration === undefined ? {} : { registration }),
		versionModulePaths,
		diagnostics,
	};
};

export const analyzeManagedIndex = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	pathResolver: PathResolver,
	versionsDir: string,
): {
	readonly index: ManagedIndex;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const duplicateLocals = findDuplicateLocalValueBindings(
		path,
		sourceFile,
		map,
		imports,
		"InvalidVersionIndex",
	);
	const diagnostics: Array<Diagnostic> = [...duplicateLocals.diagnostics];
	const normalizedVersionsDir = normalizeRelativePath(versionsDir).replace(/\/+$/, "");
	const firstLine = map.text.split("\n")[0] ?? "";

	if (!firstLine.startsWith(GenConfig.headerPrefix)) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionIndex",
			message: `${path} does not start with the generated version index header.`,
			subjects: [path],
			location: {
				path,
				span: {
					start: { line: 1, column: 1 },
					end: { line: 1, column: firstLine.length + 1 },
				},
			},
		});
	}

	for (const entry of imports.entries) {
		if (entry.isSideEffect) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionIndex",
				message: `Side-effect import "${entry.specifier}" is not allowed in managed version index ${path}.`,
				subjects: [path, entry.specifier],
				location: { path, span: entry.span },
			});
			continue;
		}

		if (
			entry.target.kind !== "relative" ||
			!isWithinDirectory(pathResolver, normalizedVersionsDir, entry.target.resolvedPath)
		) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionIndex",
				message: `Managed version index ${path} may only import version modules inside ${versionsDir}.`,
				subjects: [path, entry.specifier],
				location: { path, span: entry.specifierSpan },
			});
		}
	}

	const versions: Array<ManagedIndexEntry> = [];
	const releases: Array<ManagedIndexEntry> = [];
	let sawVersions = false;

	const parseIndexArray = (
		listName: "versions" | "releases",
		initializer: Expression,
		target: Array<ManagedIndexEntry>,
	) => {
		const arrayNode = unwrapExpression(initializer);

		if (!isArrayLiteralExpression(arrayNode)) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionIndex",
				message: `Managed index export "${listName}" must be an array literal.`,
				subjects: [path, listName],
				location: locationOf(path, map, arrayNode),
			});
			return;
		}

		const seen = new Set<string>();

		for (const element of arrayNode.elements) {
			const item = unwrapExpression(element);

			if (!isIdentifier(item)) {
				diagnostics.push({
					severity: "error",
					reason: "InvalidVersionIndex",
					message: `Managed index "${listName}" entries must be direct imported identifiers.`,
					subjects: [path, listName],
					location: locationOf(path, map, item),
				});
				continue;
			}

			const imported = imports.byLocal.get(item.text);

			if (
				imported === undefined ||
				imported.binding.isTypeOnly ||
				imported.entry.target.kind !== "relative"
			) {
				diagnostics.push({
					severity: "error",
					reason: "InvalidVersionIndex",
					message: `Managed index entry "${item.text}" is not a direct relative import.`,
					subjects: [path, listName, item.text],
					location: locationOf(path, map, item),
				});
				continue;
			}

			const key = `${pathResolver.canonical(imported.entry.target.resolvedPath)}#${imported.binding.importedName}`;

			if (seen.has(key)) {
				diagnostics.push({
					severity: "error",
					reason: "InvalidVersionIndex",
					message: `Managed index "${listName}" lists ${imported.entry.target.resolvedPath} (${imported.binding.importedName}) more than once.`,
					subjects: [path, listName, imported.entry.target.resolvedPath],
					location: locationOf(path, map, item),
				});
				continue;
			}

			seen.add(key);
			const range = rangeOf(map, item);
			target.push({
				localName: item.text,
				exportName: imported.binding.importedName,
				modulePath: imported.entry.target.resolvedPath,
				specifier: imported.entry.specifier,
				span: spanOfRange(map, range),
				range,
			});
		}
	};

	for (const statement of sourceFile.statements) {
		if (isImportDeclaration(statement)) continue;

		if (
			isVariableStatement(statement) &&
			isConstVariableStatement(statement) &&
			hasModifier(statement.modifiers, SyntaxKind.ExportKeyword) &&
			statement.declarationList.declarations.length === 1
		) {
			const declaration = statement.declarationList.declarations[0];

			if (
				declaration !== undefined &&
				isIdentifier(declaration.name) &&
				declaration.initializer !== undefined
			) {
				const name = declaration.name.text;

				if (name === "versions") {
					sawVersions = true;
					parseIndexArray("versions", declaration.initializer, versions);
					continue;
				}

				if (name === "releases") {
					parseIndexArray("releases", declaration.initializer, releases);
					continue;
				}
			}
		}

		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionIndex",
			message: `Unexpected statement in managed version index ${path}.`,
			subjects: [path],
			location: locationOf(path, map, statement),
		});
	}

	if (!sawVersions) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionIndex",
			message: `Managed version index ${path} must export "versions".`,
			subjects: [path],
			location: { path },
		});
	}

	return {
		index: {
			path,
			exists: true,
			versions,
			releases,
			valid: diagnostics.length === 0,
		},
		imports: imports.entries,
		diagnostics,
	};
};

const emptyLocalBindings: ReadonlySet<string> = new Set();

export const analyzeVersionModule = (options: {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly pathResolver: PathResolver;
	readonly definitions: DefinitionLookup;
	readonly pendingPaths: ReadonlySet<string>;
}): {
	readonly module: VersionModule;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const { path, sourceFile, map, pathResolver, definitions, pendingPaths } = options;
	const imports = extractImports(path, sourceFile, map, pathResolver);
	const duplicateLocals = findDuplicateLocalValueBindings(
		path,
		sourceFile,
		map,
		imports,
		"InvalidVersionModule",
	);
	const diagnostics: Array<Diagnostic> = [...duplicateLocals.diagnostics];
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	const localChanges = new Map<string, ChangeDeclaration>();
	const localVersions = new Map<string, { readonly call: CallExpression; readonly node: Node }>();
	const localReleases = new Map<string, { readonly call: CallExpression; readonly node: Node }>();
	const versions: Array<VersionEntry> = [];
	const releases: Array<ReleaseEntry> = [];

	const parseVersionCall = (
		exportName: string,
		localName: string | undefined,
		call: CallExpression,
		declarationNode: Node,
	): VersionEntry | undefined => {
		const idArg = call.arguments[0];
		const optionsArg = call.arguments[1];

		if (idArg === undefined || optionsArg === undefined) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionModule",
				message: "Version.make requires a version id and an options object.",
				subjects: [path],
				location: locationOf(path, map, call),
			});
			return undefined;
		}

		const id = stringLiteralValue(unwrapExpression(idArg));

		if (id === undefined || id === "") {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionModule",
				message: "Version.make id must be a non-empty static string literal.",
				subjects: [path],
				location: locationOf(path, map, idArg),
			});
			return undefined;
		}

		const opts = unwrapExpression(optionsArg);

		if (!isObjectLiteralExpression(opts)) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionModule",
				message: "Version.make options must be a static object literal.",
				subjects: [path, id],
				location: locationOf(path, map, opts),
			});
			return undefined;
		}

		let previous: VersionEntry["previous"];
		const changes: Array<DraftChangeReference> = [];

		for (const property of opts.properties) {
			if (isSpreadAssignment(property)) {
				diagnostics.push({
					severity: "error",
					reason: "InvalidVersionModule",
					message: "Spread properties are not supported in Version.make options.",
					subjects: [path, id],
					location: locationOf(path, map, property),
				});
				continue;
			}

			const propName = isPropertyAssignment(property)
				? propertyNameText(property.name)
				: isShorthandPropertyAssignment(property) && isIdentifier(property.name)
					? property.name.text
					: undefined;
			const propValue: Expression | undefined = isPropertyAssignment(property)
				? property.initializer
				: isShorthandPropertyAssignment(property) && isIdentifier(property.name)
					? property.name
					: undefined;

			if (propName === undefined || propValue === undefined) {
				diagnostics.push({
					severity: "error",
					reason: "InvalidVersionModule",
					message: "Unsupported property form in Version.make options.",
					subjects: [path, id],
					location: locationOf(path, map, property),
				});
				continue;
			}

			if (propName === "previous") {
				const prevExpr = unwrapExpression(propValue);

				if (isIdentifier(prevExpr)) {
					if (imports.byLocal.get(prevExpr.text)?.binding.isTypeOnly) {
						diagnostics.push({
							severity: "error",
							reason: "InvalidVersionModule",
							message: `Version.make previous "${prevExpr.text}" is imported as type-only.`,
							subjects: [path, id, prevExpr.text],
							location: locationOf(path, map, prevExpr),
						});
					} else {
						previous = bindingReferenceOf(prevExpr, map, imports);
					}
				} else {
					diagnostics.push({
						severity: "error",
						reason: "InvalidVersionModule",
						message: "Version.make previous must be a direct identifier binding.",
						subjects: [path, id],
						location: locationOf(path, map, prevExpr),
					});
				}
			} else if (propName === "changes") {
				const changesArray = unwrapExpression(propValue);

				if (!isArrayLiteralExpression(changesArray)) {
					diagnostics.push({
						severity: "error",
						reason: "InvalidVersionModule",
						message: "Version.make changes must be an array literal.",
						subjects: [path, id],
						location: locationOf(path, map, changesArray),
					});
					continue;
				}

				for (const element of changesArray.elements) {
					if (isSpreadElement(element)) {
						diagnostics.push({
							severity: "error",
							reason: "InvalidVersionModule",
							message: "Spread elements are not supported in Version.make changes.",
							subjects: [path, id],
							location: locationOf(path, map, element),
						});
						continue;
					}

					const item = unwrapExpression(element);

					if (isIdentifier(item)) {
						const local = localChanges.get(item.text);

						if (local !== undefined) {
							changes.push({ kind: "inline", change: local });
							continue;
						}

						const imported = imports.byLocal.get(item.text);
						const range = rangeOf(map, item);
						const span = spanOfRange(map, range);

						if (imported !== undefined) {
							if (imported.binding.isTypeOnly) {
								diagnostics.push({
									severity: "error",
									reason: "InvalidVersionModule",
									message: `Version.make change "${item.text}" is imported as type-only.`,
									subjects: [path, id, item.text],
									location: { path, span },
								});
								changes.push({
									kind: "unresolved",
									expression: textOf(map, item),
									span,
									range,
								});
								continue;
							}

							changes.push({
								kind: "unmanaged-import",
								localName: item.text,
								importedName: imported.binding.importedName,
								target: imported.entry.target,
								span,
								range,
							});
						} else {
							diagnostics.push({
								severity: "error",
								reason: "InvalidVersionModule",
								message: `Version.make change "${item.text}" is neither a local change declaration nor an import.`,
								subjects: [path, id, item.text],
								location: { path, span },
							});
							changes.push({
								kind: "unresolved",
								expression: textOf(map, item),
								span,
								range,
							});
						}
					} else if (isTaggedTemplateExpression(item)) {
						const extracted = extractChangeExpression({
							path,
							map,
							imports,
							definitions,
							localFactories,
							localBindings: emptyLocalBindings,
							expression: item,
							pendingPaths,
						});
						diagnostics.push(...extracted.diagnostics);

						if (extracted.declaration !== undefined) {
							changes.push({ kind: "inline", change: extracted.declaration });
						}
					} else {
						const range = rangeOf(map, item);
						const span = spanOfRange(map, range);
						diagnostics.push({
							severity: "error",
							reason: "InvalidVersionModule",
							message:
								"Version.make change entries must be local change bindings, imports, or inline change declarations.",
							subjects: [path, id],
							location: { path, span },
						});
						changes.push({
							kind: "unresolved",
							expression: textOf(map, item),
							span,
							range,
						});
					}
				}
			}
		}

		const range = rangeOf(map, declarationNode);

		return {
			exportName,
			...(localName === undefined ? {} : { localName }),
			id,
			...(previous === undefined ? {} : { previous }),
			changes,
			text: textOf(map, declarationNode),
			span: spanOfRange(map, range),
			range,
		};
	};

	const parseReleaseCall = (
		exportName: string,
		localName: string | undefined,
		call: CallExpression,
		declarationNode: Node,
	): ReleaseEntry | undefined => {
		const factory = resolveFactoryReference(
			call.expression,
			"release",
			map,
			imports,
			definitions,
			localFactories,
		);

		if (factory === undefined) return undefined;

		const versionArg = call.arguments[0];
		const metadataArg = call.arguments[1];

		if (versionArg === undefined || metadataArg === undefined) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionModule",
				message: "Release.make requires a version binding and metadata.",
				subjects: [path, exportName],
				location: locationOf(path, map, call),
			});
			return undefined;
		}

		const versionExpr = unwrapExpression(versionArg);

		if (!isIdentifier(versionExpr)) {
			diagnostics.push({
				severity: "error",
				reason: "InvalidVersionModule",
				message: "Release.make first argument must be the version identifier.",
				subjects: [path, exportName],
				location: locationOf(path, map, versionExpr),
			});
			return undefined;
		}

		const range = rangeOf(map, declarationNode);

		return {
			exportName,
			...(localName === undefined ? {} : { localName }),
			factory,
			versionBinding: versionExpr.text,
			metadataText: textOf(map, metadataArg),
			text: textOf(map, declarationNode),
			span: spanOfRange(map, range),
			range,
		};
	};

	for (const statement of sourceFile.statements) {
		if (isImportDeclaration(statement) || isTypeOnlyStatement(statement)) continue;

		if (!isVariableStatement(statement) || !isConstVariableStatement(statement)) continue;

		const exported = hasModifier(statement.modifiers, SyntaxKind.ExportKeyword);

		for (const declaration of statement.declarationList.declarations) {
			if (!isIdentifier(declaration.name) || declaration.initializer === undefined) continue;

			const name = declaration.name.text;
			const init = unwrapExpression(declaration.initializer);

			const factoryKind = classifyDefinitionInitializer(init, imports, localFactories);

			if (factoryKind !== undefined) {
				localFactories.set(name, factoryKind);
				continue;
			}

			if (isTaggedTemplateExpression(init)) {
				const extracted = extractChangeExpression({
					path,
					map,
					imports,
					definitions,
					localFactories,
					localBindings: emptyLocalBindings,
					expression: init,
					declarationNode: statement,
					...(exported ? { exportName: name } : {}),
					localName: name,
					pendingPaths,
				});

				if (extracted.declaration !== undefined) {
					localChanges.set(name, extracted.declaration);
				}

				continue;
			}

			if (!isCallExpression(init)) continue;

			const versionMatch = matchesCoreMemberCall(init, imports, [
				{ modules: ["deltafold"], exportName: "Version", method: "make" },
			]);

			if (versionMatch !== undefined) {
				localVersions.set(name, { call: init, node: statement });

				if (exported) {
					const parsed = parseVersionCall(name, name, init, statement);

					if (parsed !== undefined) versions.push(parsed);
				}

				continue;
			}

			const releaseFactory = resolveFactoryReference(
				init.expression,
				"release",
				map,
				imports,
				definitions,
				localFactories,
			);
			const looksLikeRelease =
				releaseFactory !== undefined &&
				(releaseFactory.origin.kind !== "imported" ||
					(init.arguments.length === 2 &&
						init.arguments[0] !== undefined &&
						isIdentifier(unwrapExpression(init.arguments[0]))));

			if (looksLikeRelease) {
				localReleases.set(name, { call: init, node: statement });

				if (exported) {
					const parsed = parseReleaseCall(name, name, init, statement);

					if (parsed !== undefined) releases.push(parsed);
				}
			}
		}
	}

	for (const statement of sourceFile.statements) {
		if (isExportAssignment(statement) && !statement.isExportEquals) {
			const expr = unwrapExpression(statement.expression);

			if (isCallExpression(expr)) {
				const versionMatch = matchesCoreMemberCall(expr, imports, [
					{ modules: ["deltafold"], exportName: "Version", method: "make" },
				]);

				if (versionMatch !== undefined) {
					const parsed = parseVersionCall("default", undefined, expr, statement);

					if (parsed !== undefined) versions.push(parsed);
				}
			} else if (isIdentifier(expr)) {
				const localVersion = localVersions.get(expr.text);

				if (localVersion !== undefined) {
					const parsed = parseVersionCall(
						"default",
						expr.text,
						localVersion.call,
						localVersion.node,
					);

					if (parsed !== undefined) versions.push(parsed);
				}
			}
		} else if (
			isExportDeclaration(statement) &&
			!statement.isTypeOnly &&
			statement.moduleSpecifier === undefined &&
			statement.exportClause !== undefined &&
			isNamedExports(statement.exportClause)
		) {
			for (const element of statement.exportClause.elements) {
				if (element.isTypeOnly) continue;

				const localName =
					element.propertyName === undefined
						? element.name.text
						: isIdentifier(element.propertyName)
							? element.propertyName.text
							: undefined;

				if (localName === undefined) continue;

				const localVersion = localVersions.get(localName);

				if (localVersion !== undefined) {
					const parsed = parseVersionCall(
						element.name.text,
						localName,
						localVersion.call,
						localVersion.node,
					);

					if (parsed !== undefined) versions.push(parsed);

					continue;
				}

				const localRelease = localReleases.get(localName);

				if (localRelease !== undefined) {
					const parsed = parseReleaseCall(
						element.name.text,
						localName,
						localRelease.call,
						localRelease.node,
					);

					if (parsed !== undefined) releases.push(parsed);
				}
			}
		}
	}

	if (versions.length === 0) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionModule",
			message: `Version module ${path} exports no Version.make(...) declaration.`,
			subjects: [path],
			location: { path },
		});
	} else if (versions.length > 1) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionModule",
			message: `Version module ${path} exports more than one Version.make(...) declaration.`,
			subjects: [path],
			location: { path, span: versions[1]?.span },
		});
	}

	if (releases.length > 1) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionModule",
			message: `Version module ${path} exports more than one release annotation.`,
			subjects: [path],
			location: { path, span: releases[1]?.span },
		});
	}

	const version = versions[0];
	const release = releases[0];

	if (
		version !== undefined &&
		release !== undefined &&
		version.localName !== undefined &&
		release.versionBinding !== version.localName
	) {
		diagnostics.push({
			severity: "error",
			reason: "InvalidVersionModule",
			message: `Release annotation "${release.exportName}" references "${release.versionBinding}", expected "${version.localName}".`,
			subjects: [path, release.exportName, release.versionBinding],
			location: { path, span: release.span },
			related: [
				{
					location: { path, span: version.span },
					message: `Version "${version.id}" is declared here.`,
				},
			],
		});
	}

	return {
		module: {
			path,
			imports: imports.entries,
			...(version === undefined ? {} : { version }),
			...(release === undefined ? {} : { release }),
			valid: diagnostics.length === 0,
		},
		diagnostics,
	};
};
