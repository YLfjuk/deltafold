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
	collectReferencedIdentifiers,
	extractChangeExpression,
	extractImports,
	findUnsafeConstructs,
	hasModifier,
	isConstVariableStatement,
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
import type { DefinitionLookup, ImportIndex, LineMap, LocalFactoryMap } from "./ast.ts";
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
	knownPaths: ReadonlySet<string>,
): {
	readonly module: DefinitionModule;
	readonly exportKinds: ReadonlyMap<string, "change" | "release" | "definitions">;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	const exports: Array<DefinitionExport> = [];
	const exportKinds = new Map<string, "change" | "release" | "definitions">();
	const diagnostics: Array<Diagnostic> = [];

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
	knownPaths: ReadonlySet<string>,
	definitions: DefinitionLookup,
	pendingPaths: ReadonlySet<string>,
): {
	readonly file: PendingFile;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const diagnostics: Array<Diagnostic> = [];
	const changes: Array<ChangeDeclaration> = [];
	const localChanges = new Map<
		string,
		{ readonly declaration: ChangeDeclaration; readonly node: Node }
	>();
	const localBindings = new Set<string>();
	const localFactories = new Map<string, "change" | "release" | "definitions">();
	let uncertain = false;

	for (const statement of sourceFile.statements) {
		if (!isVariableStatement(statement)) continue;

		for (const declaration of statement.declarationList.declarations) {
			if (isIdentifier(declaration.name)) localBindings.add(declaration.name.text);
		}
	}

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

	const checkLocalReferences = (
		declaration: ChangeDeclaration,
		node: Node,
	): ChangeDeclaration => {
		const referenced = collectReferencedIdentifiers(node);
		const unimportedLocals = [...referenced].filter(
			(name) => localBindings.has(name) && name !== declaration.localName,
		);

		if (unimportedLocals.length === 0) return declaration;

		uncertain = true;

		for (const local of unimportedLocals) {
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: `Pending change "${declaration.id}" references local binding "${local}", which would not be relocated.`,
				subjects: [path, declaration.id, local],
				location: { path, span: declaration.span },
			});
		}

		return { ...declaration, relocatable: false };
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
			localBindings.add(localName);

			if (!exported) {
				const extracted = extractChangeExpression({
					path,
					map,
					imports,
					definitions,
					localFactories,
					expression: declaration.initializer,
					declarationNode: statement,
					localName,
					pendingPaths,
					allowImportedFallback: true,
				});

				if (extracted.declaration !== undefined) {
					diagnostics.push(...extracted.diagnostics);
					localChanges.set(localName, {
						declaration: checkLocalReferences(
							extracted.declaration,
							declaration.initializer,
						),
						node: declaration.initializer,
					});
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

			const extracted = extractChangeExpression({
				path,
				map,
				imports,
				definitions,
				localFactories,
				expression: declaration.initializer,
				declarationNode: statement,
				exportName: localName,
				localName,
				pendingPaths,
				allowImportedFallback: true,
			});
			diagnostics.push(...extracted.diagnostics);

			if (extracted.declaration === undefined) {
				uncertain = true;
				continue;
			}

			const checked = checkLocalReferences(extracted.declaration, declaration.initializer);

			if (!checked.relocatable) uncertain = true;

			changes.push(checked);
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
				const local = localChanges.get(expr.text);

				if (local !== undefined) {
					changes.push({ ...local.declaration, exportName: "default" });

					if (!local.declaration.relocatable) uncertain = true;

					continue;
				}
			}

			const extracted = extractChangeExpression({
				path,
				map,
				imports,
				definitions,
				localFactories,
				expression: statement.expression,
				declarationNode: statement,
				exportName: "default",
				pendingPaths,
				allowImportedFallback: true,
			});
			diagnostics.push(...extracted.diagnostics);

			if (extracted.declaration === undefined) {
				uncertain = true;
				continue;
			}

			const checked = checkLocalReferences(extracted.declaration, statement.expression);

			if (!checked.relocatable) uncertain = true;

			changes.push(checked);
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

				changes.push({ ...local.declaration, exportName: element.name.text });

				if (!local.declaration.relocatable) uncertain = true;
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

	// Ensure every local change declaration was actually exported.
	const exportedLocals = new Set(
		changes.flatMap((change) => (change.localName === undefined ? [] : [change.localName])),
	);

	for (const [localName, { declaration }] of localChanges) {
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

	// Check duplicate change IDs within the same file.
	const seenIds = new Map<string, ChangeDeclaration>();

	for (const change of changes) {
		const previous = seenIds.get(change.id);

		if (previous !== undefined) {
			uncertain = true;
			diagnostics.push({
				severity: "error",
				reason: "DuplicateChangeId",
				message: `Change "${change.id}" is declared more than once in ${path}.`,
				subjects: [path, change.id],
				location: { path, span: change.idSpan },
				related: [
					{
						location: { path, span: previous.idSpan },
						message: `First declaration of "${change.id}".`,
					},
				],
			});
			continue;
		}

		seenIds.set(change.id, change);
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
		diagnostics,
	};
};

export type PendingChangeLookup = ReadonlyMap<string, ReadonlyMap<string, ChangeDeclaration>>;

export type PackageBindingLookup = {
	readonly byModuleExport: ReadonlyMap<string, string>;
	readonly byModuleSole: ReadonlyMap<string, string>;
};

const resolvePackageName = (
	imports: ImportIndex,
	localName: string,
	lookup: PackageBindingLookup,
): string | undefined => {
	const imported = imports.byLocal.get(localName);

	if (imported === undefined || imported.entry.target.kind !== "relative") return undefined;

	const resolved = imported.entry.target.resolvedPath;
	const exact = lookup.byModuleExport.get(`${resolved}#${imported.binding.importedName}`);

	if (exact !== undefined) return exact;

	return lookup.byModuleSole.get(resolved);
};

export const analyzeDraftFile = (options: {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly knownPaths: ReadonlySet<string>;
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
		knownPaths,
		definitions,
		pendingFiles,
		pendingChanges,
		pendingPaths,
		packageLookup,
	} = options;
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const diagnostics: Array<Diagnostic> = [...findUnsafeConstructs(path, map, sourceFile)];
	let uncertain = diagnostics.length > 0;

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

	const parseChangeArray = (expression: Expression): ReadonlyArray<DraftChangeReference> => {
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
			return [];
		}

		const refs: Array<DraftChangeReference> = [];

		for (const element of arrayNode.elements) {
			if (isSpreadElement(element)) {
				uncertain = true;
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
				const localChange = localChanges.get(item.text);

				if (localChange !== undefined) {
					refs.push({ kind: "inline", change: localChange });
					continue;
				}

				const imported = imports.byLocal.get(item.text);

				if (imported === undefined) {
					uncertain = true;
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

				if (
					entry.target.kind === "relative" &&
					pendingPaths.has(entry.target.resolvedPath)
				) {
					const targetPath = entry.target.resolvedPath;
					const pendingFile = pendingFiles.get(targetPath);
					const declared = pendingChanges.get(targetPath)?.get(binding.importedName);

					if (declared !== undefined) {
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
					diagnostics.push({
						severity: "error",
						reason: "UnmanagedPendingImport",
						message: pendingFile?.uncertain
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
					expression: item,
					pendingPaths,
					allowImportedFallback: true,
				});
				diagnostics.push(...extracted.diagnostics);

				if (extracted.declaration !== undefined) {
					refs.push({ kind: "inline", change: extracted.declaration });

					if (!extracted.declaration.relocatable) uncertain = true;
				} else {
					uncertain = true;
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

		return refs;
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
				const packageName = resolvePackageName(imports, item.text, packageLookup);

				if (
					packageName === undefined &&
					(packageLookup.byModuleExport.size > 0 || packageLookup.byModuleSole.size > 0)
				) {
					diagnostics.push({
						severity: "error",
						reason: "UnknownPackageBinding",
						message: `Package binding "${item.text}" does not match any configured package registration.`,
						subjects: [path, item.text],
						location: { path, span: itemSpan },
					});
					draftValid = false;
				}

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
				const packageName = resolvePackageName(imports, unwrappedPkg.text, packageLookup);

				if (
					packageName === undefined &&
					(packageLookup.byModuleExport.size > 0 || packageLookup.byModuleSole.size > 0)
				) {
					diagnostics.push({
						severity: "error",
						reason: "UnknownPackageBinding",
						message: `Package binding "${unwrappedPkg.text}" does not match any configured package registration.`,
						subjects: [path, unwrappedPkg.text],
						location: { path, span: binding.span },
					});
					draftValid = false;
				}

				const changes = changesExpr === undefined ? [] : parseChangeArray(changesExpr);
				selection = {
					...(packageName === undefined ? {} : { packageName }),
					binding,
					bare: false,
					...(previous === undefined ? {} : { previous }),
					...(version === undefined ? {} : { version }),
					changes,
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

			// Detect duplicate package assignments within one draft.
			const pkgKey =
				selection.packageName !== undefined
					? `pkg:${selection.packageName}`
					: selection.binding.target?.kind === "relative"
						? `rel:${selection.binding.target.resolvedPath}#${selection.binding.importedName ?? ""}`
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
							? `unmanaged:${ref.target.resolvedPath}#${ref.importedName}`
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

	// Pass 1: collect local declarations and exported const drafts.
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
						expression: init,
						declarationNode: statement,
						...(exported ? { exportName: name } : {}),
						localName: name,
						pendingPaths,
						allowImportedFallback: true,
					});

					if (extracted.declaration !== undefined) {
						diagnostics.push(...extracted.diagnostics);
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

export const analyzePackageModule = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	knownPaths: ReadonlySet<string>,
	versionsDir: string,
	expectedExportName?: string,
): {
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly registration?: PackageRegistration;
	readonly versionModulePaths: ReadonlyArray<string>;
} => {
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const normalizedVersionsDir = `${normalizeRelativePath(versionsDir).replace(/\/+$/, "")}/`;
	const indexPath = `${normalizedVersionsDir}index.ts`;
	const versionModulePaths: Array<string> = [];

	for (const entry of imports.entries) {
		if (entry.isTypeOnly || entry.target.kind !== "relative") continue;

		const resolved = entry.target.resolvedPath;

		if (
			resolved.startsWith(normalizedVersionsDir) &&
			resolved !== indexPath &&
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

	const registration =
		expectedExportName === undefined
			? registrations[0]
			: (registrations.find((entry) => entry.exportName === expectedExportName) ??
				registrations[0]);

	return {
		imports: imports.entries,
		...(registration === undefined ? {} : { registration }),
		versionModulePaths,
	};
};

export const analyzeManagedIndex = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	knownPaths: ReadonlySet<string>,
	versionsDir: string,
): {
	readonly index: ManagedIndex;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const diagnostics: Array<Diagnostic> = [];
	const normalizedVersionsDir = `${normalizeRelativePath(versionsDir).replace(/\/+$/, "")}/`;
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
			!entry.target.resolvedPath.startsWith(normalizedVersionsDir)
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

			const key = `${imported.entry.target.resolvedPath}#${imported.binding.importedName}`;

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

export const analyzeVersionModule = (options: {
	readonly path: string;
	readonly sourceFile: SourceFile;
	readonly map: LineMap;
	readonly knownPaths: ReadonlySet<string>;
	readonly definitions: DefinitionLookup;
	readonly pendingPaths: ReadonlySet<string>;
}): {
	readonly module: VersionModule;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const { path, sourceFile, map, knownPaths, definitions, pendingPaths } = options;
	const imports = extractImports(path, sourceFile, map, knownPaths);
	const diagnostics: Array<Diagnostic> = [];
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

			if (propName === "previous" && propValue !== undefined) {
				const prevExpr = unwrapExpression(propValue);

				if (isIdentifier(prevExpr)) {
					previous = bindingReferenceOf(prevExpr, map, imports);
				} else {
					diagnostics.push({
						severity: "error",
						reason: "InvalidVersionModule",
						message: "Version.make previous must be a direct identifier binding.",
						subjects: [path, id],
						location: locationOf(path, map, prevExpr),
					});
				}
			} else if (propName === "changes" && propValue !== undefined) {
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
					const item = unwrapExpression(element);

					if (isIdentifier(item)) {
						const local = localChanges.get(item.text);

						if (local !== undefined) {
							changes.push({ kind: "inline", change: local });
							continue;
						}

						const imported = imports.byLocal.get(item.text);
						const range = rangeOf(map, item);

						if (imported !== undefined) {
							changes.push({
								kind: "unmanaged-import",
								localName: item.text,
								importedName: imported.binding.importedName,
								target: imported.entry.target,
								span: spanOfRange(map, range),
								range,
							});
						} else {
							changes.push({
								kind: "unresolved",
								expression: textOf(map, item),
								span: spanOfRange(map, range),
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
							expression: item,
							pendingPaths,
							allowImportedFallback: true,
						});
						diagnostics.push(...extracted.diagnostics);

						if (extracted.declaration !== undefined) {
							changes.push({ kind: "inline", change: extracted.declaration });
						}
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
			true,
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
					expression: init,
					declarationNode: statement,
					...(exported ? { exportName: name } : {}),
					localName: name,
					pendingPaths,
					allowImportedFallback: true,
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
				true,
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
