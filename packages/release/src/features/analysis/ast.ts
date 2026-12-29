import type {
	BindingName,
	CallExpression,
	Expression,
	Identifier,
	ImportDeclaration,
	ModifierLike,
	Node,
	PropertyName,
	SourceFile,
} from "typescript/ast";
import { NodeFlags, SyntaxKind } from "typescript/ast";
import {
	isArrayBindingPattern,
	isAsExpression,
	isBindingElement,
	isCallExpression,
	isClassDeclaration,
	isEnumDeclaration,
	isFunctionDeclaration,
	isIdentifier,
	isImportDeclaration,
	isMetaProperty,
	isNamedImports,
	isNamespaceImport,
	isNoSubstitutionTemplateLiteral,
	isObjectBindingPattern,
	isParenthesizedExpression,
	isPropertyAccessExpression,
	isSatisfiesExpression,
	isStringLiteral,
	isTaggedTemplateExpression,
	isTemplateExpression,
	isTypeReferenceNode,
	isVariableStatement,
} from "typescript/ast/is";
import { computeLineStarts, skipTrivia } from "typescript/ast/scanner";

import * as PackageConfig from "../../configs/package.ts";
import { dirname, join } from "../workspace/paths.ts";
import type {
	BindingReference,
	ChangeDeclaration,
	Diagnostic,
	FactoryReference,
	ImportBinding,
	ImportEntry,
	ImportTarget,
	Location,
	Position,
	Range,
	Span,
} from "./types.ts";

const byteOrderMark = "\uFEFF";

export const splitBom = (raw: string) =>
	raw.startsWith(byteOrderMark)
		? { bom: byteOrderMark, text: raw.slice(1) }
		: { bom: "", text: raw };

export const normalizeRelativePath = (path: string): string => {
	const normalized = join(path.replaceAll("\\", "/"));

	return normalized.startsWith("./") ? normalized.slice(2) : normalized;
};

export const escapesWorkspace = (path: string): boolean => {
	const slashed = path.replaceAll("\\", "/");

	if (/^(\/|[A-Za-z]:)/.test(slashed)) return true;

	const normalized = join(slashed);

	return normalized === ".." || normalized.startsWith("../");
};

export const isRootPendingPath = (path: string): boolean => {
	const normalized = normalizeRelativePath(path);

	if (!normalized.startsWith(".deltafold/changes/")) return false;

	return !/\.d\.[cm]?ts$/i.test(normalized);
};

export const isDeltafoldSupportPath = (path: string): boolean => {
	const normalized = normalizeRelativePath(path);

	if (!normalized.startsWith(".deltafold/")) return false;

	if (normalized.startsWith(".deltafold/changes/")) return false;

	return /\.[cm]?tsx?$/i.test(normalized) && !/\.d\.[cm]?ts$/i.test(normalized);
};

export type LineMap = {
	readonly text: string;
	readonly starts: ReadonlyArray<number>;
};

export const makeLineMap = (text: string): LineMap => ({
	text,
	starts: computeLineStarts(text),
});

export const positionAt = (map: LineMap, offset: number): Position => {
	const clamped = Math.max(0, Math.min(offset, map.text.length));
	let low = 0;
	let high = map.starts.length - 1;

	while (low <= high) {
		const mid = (low + high) >>> 1;
		const start = map.starts[mid] ?? 0;

		if (start <= clamped) low = mid + 1;
		else high = mid - 1;
	}

	const lineIndex = Math.max(0, high);
	const lineStart = map.starts[lineIndex] ?? 0;

	return { line: lineIndex + 1, column: clamped - lineStart + 1 };
};

export const rangeOf = (map: LineMap, node: Node): Range => ({
	pos: skipTrivia(map.text, node.pos),
	end: node.end,
});

export const spanOfRange = (map: LineMap, range: Range): Span => ({
	start: positionAt(map, range.pos),
	end: positionAt(map, range.end),
});

const spanOf = (map: LineMap, node: Node): Span => spanOfRange(map, rangeOf(map, node));

export const textOf = (map: LineMap, node: Node): string => {
	const range = rangeOf(map, node);

	return map.text.slice(range.pos, range.end);
};

export const locationOf = (path: string, map: LineMap, node: Node): Location => ({
	path,
	span: spanOf(map, node),
});

export const hasModifier = (
	modifiers: ReadonlyArray<ModifierLike> | undefined,
	kind: SyntaxKind,
): boolean => modifiers?.some((modifier) => modifier.kind === kind) ?? false;

export const isConstVariableStatement = (node: Node): boolean =>
	isVariableStatement(node) && (node.declarationList.flags & NodeFlags.Const) !== 0;

export const stringLiteralValue = (node: Expression): string | undefined => {
	if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;

	return undefined;
};

export const propertyNameText = (name: PropertyName): string | undefined => {
	if (isIdentifier(name) || isStringLiteral(name) || isNoSubstitutionTemplateLiteral(name))
		return name.text;

	return undefined;
};

/** Unwraps parentheses, `as const`, and `satisfies` wrappers without evaluating code. */
export const unwrapExpression = (expression: Expression): Expression => {
	let current = expression;

	for (;;) {
		if (isParenthesizedExpression(current)) {
			current = current.expression;
			continue;
		}

		if (isSatisfiesExpression(current)) {
			current = current.expression;
			continue;
		}

		if (
			isAsExpression(current) &&
			isTypeReferenceNode(current.type) &&
			isIdentifier(current.type.typeName) &&
			current.type.typeName.text === "const"
		) {
			current = current.expression;
			continue;
		}

		return current;
	}
};

const emittedExtensions: Readonly<Record<string, ReadonlyArray<string>>> = {
	".js": [".ts", ".tsx"],
	".jsx": [".tsx"],
	".mjs": [".mts"],
	".cjs": [".cts"],
};

export const candidatePaths = (normalized: string): ReadonlyArray<string> => {
	const results = [normalized];
	const match = /\.(js|jsx|mjs|cjs)$/i.exec(normalized);

	if (match !== null) {
		const ext = match[0].toLowerCase();
		const stem = normalized.slice(0, -ext.length);

		for (const sourceExt of emittedExtensions[ext] ?? []) results.push(`${stem}${sourceExt}`);
	}

	if (!/\.[A-Za-z0-9]+$/.test(normalized)) {
		results.push(
			`${normalized}.ts`,
			`${normalized}.mts`,
			`${normalized}.cts`,
			`${normalized}.tsx`,
			`${normalized}/index.ts`,
			`${normalized}/index.tsx`,
		);
	}

	return results;
};

export type PathResolver = {
	readonly canonical: (relativePath: string) => string;
	readonly resolveKnown: (relativePath: string) => string | undefined;
};

/** Checks directory containment after canonicalization so sibling prefixes like `versions-helper.ts` never match `versions`. */
export const isWithinDirectory = (
	pathResolver: PathResolver,
	directory: string,
	candidatePath: string,
): boolean => {
	const dir = pathResolver.canonical(directory).replace(/\/+$/, "");
	const target = pathResolver.canonical(candidatePath);

	return target.startsWith(`${dir}/`);
};

/**
 * Resolves a relative specifier against `fromPath` using pure path normalization and the
 * already-known workspace paths. Never scans the filesystem or emulates Node resolution.
 */
const resolveImportTarget = (
	fromPath: string,
	specifier: string,
	pathResolver: PathResolver,
): ImportTarget => {
	if (!specifier.startsWith(".")) return { kind: "package", specifier };

	const rawJoined = join(dirname(fromPath), specifier);

	if (rawJoined === ".." || rawJoined.startsWith("../")) {
		return { kind: "outside-workspace", specifier };
	}

	const normalized = normalizeRelativePath(rawJoined);

	for (const candidate of candidatePaths(normalized)) {
		const known = pathResolver.resolveKnown(candidate);

		if (known !== undefined) {
			return { kind: "relative", specifier, resolvedPath: known };
		}
	}

	return { kind: "relative", specifier, resolvedPath: normalized };
};

export type ImportIndex = {
	readonly entries: ReadonlyArray<ImportEntry>;
	readonly byLocal: ReadonlyMap<
		string,
		{ readonly entry: ImportEntry; readonly binding: ImportBinding }
	>;
};

export const extractImports = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	pathResolver: PathResolver,
): ImportIndex => {
	const entries: Array<ImportEntry> = [];
	const byLocal = new Map<
		string,
		{ readonly entry: ImportEntry; readonly binding: ImportBinding }
	>();

	for (const statement of sourceFile.statements) {
		if (!isImportDeclaration(statement)) continue;

		const entry = readImportDeclaration(path, statement, map, pathResolver);

		if (entry === undefined) continue;

		entries.push(entry);

		for (const binding of entry.bindings) {
			byLocal.set(binding.localName, { entry, binding });
		}
	}

	return { entries, byLocal };
};

const readImportDeclaration = (
	path: string,
	statement: ImportDeclaration,
	map: LineMap,
	pathResolver: PathResolver,
): ImportEntry | undefined => {
	if (!isStringLiteral(statement.moduleSpecifier)) return undefined;

	const specifier = statement.moduleSpecifier.text;
	const target = resolveImportTarget(path, specifier, pathResolver);
	const clause = statement.importClause;
	const clauseIsTypeOnly = clause?.phaseModifier === SyntaxKind.TypeKeyword;
	const bindings: Array<ImportBinding> = [];

	if (clause?.name !== undefined) {
		const range = rangeOf(map, clause.name);
		bindings.push({
			localName: clause.name.text,
			importedName: "default",
			kind: "default",
			isTypeOnly: clauseIsTypeOnly,
			span: spanOfRange(map, range),
			range,
		});
	}

	if (clause?.namedBindings !== undefined) {
		if (isNamespaceImport(clause.namedBindings)) {
			const range = rangeOf(map, clause.namedBindings.name);
			bindings.push({
				localName: clause.namedBindings.name.text,
				importedName: "*",
				kind: "namespace",
				isTypeOnly: clauseIsTypeOnly,
				span: spanOfRange(map, range),
				range,
			});
		} else if (isNamedImports(clause.namedBindings)) {
			for (const element of clause.namedBindings.elements) {
				const range = rangeOf(map, element);
				const importedName =
					element.propertyName === undefined
						? element.name.text
						: isIdentifier(element.propertyName) ||
							  isStringLiteral(element.propertyName)
							? element.propertyName.text
							: textOf(map, element.propertyName);

				bindings.push({
					localName: element.name.text,
					importedName,
					kind: "named",
					isTypeOnly: clauseIsTypeOnly || element.isTypeOnly,
					span: spanOfRange(map, range),
					range,
				});
			}
		}
	}

	const range = rangeOf(map, statement);
	const specifierRange = rangeOf(map, statement.moduleSpecifier);

	return {
		text: textOf(map, statement),
		specifier,
		target,
		isTypeOnly:
			clauseIsTypeOnly ||
			(bindings.length > 0 && bindings.every((binding) => binding.isTypeOnly)),
		isSideEffect: clause === undefined,
		bindings,
		span: spanOfRange(map, range),
		range,
		specifierSpan: spanOfRange(map, specifierRange),
		specifierRange,
	};
};

export const bindingReferenceOf = (
	identifier: Identifier,
	map: LineMap,
	imports: ImportIndex,
): BindingReference => {
	const range = rangeOf(map, identifier);
	const imported = imports.byLocal.get(identifier.text);

	return {
		localName: identifier.text,
		...(imported === undefined
			? {}
			: {
					importedName: imported.binding.importedName,
					target: imported.entry.target,
				}),
		span: spanOfRange(map, range),
		range,
	};
};

export const findUnsafeConstructs = (
	path: string,
	map: LineMap,
	root: Node,
): ReadonlyArray<Diagnostic> => {
	const diagnostics: Array<Diagnostic> = [];
	const visit = (node: Node): void => {
		if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) {
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: "Dynamic import() cannot be relocated.",
				subjects: [path],
				location: locationOf(path, map, node),
			});
		} else if (
			isCallExpression(node) &&
			isIdentifier(node.expression) &&
			node.expression.text === "require"
		) {
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: "require() cannot be relocated.",
				subjects: [path],
				location: locationOf(path, map, node),
			});
		} else if (isMetaProperty(node) && node.keywordToken === SyntaxKind.ImportKeyword) {
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: "import.meta depends on the module location and cannot be relocated.",
				subjects: [path],
				location: locationOf(path, map, node),
			});
		}

		node.forEachChild(visit);
	};

	visit(root);

	return diagnostics;
};

const addBindingNames = (binding: BindingName, target: Set<string>): void => {
	if (isIdentifier(binding)) {
		target.add(binding.text);
		return;
	}

	if (isObjectBindingPattern(binding) || isArrayBindingPattern(binding)) {
		for (const element of binding.elements) {
			if (isBindingElement(element) && element.name !== undefined) {
				addBindingNames(element.name, target);
			}
		}
	}
};

const addBindingSites = (
	binding: BindingName,
	map: LineMap,
	target: Array<{ readonly name: string; readonly span: Span }>,
): void => {
	if (isIdentifier(binding)) {
		target.push({ name: binding.text, span: spanOf(map, binding) });
		return;
	}

	if (isObjectBindingPattern(binding) || isArrayBindingPattern(binding)) {
		for (const element of binding.elements) {
			if (isBindingElement(element) && element.name !== undefined) {
				addBindingSites(element.name, map, target);
			}
		}
	}
};

/**
 * Detects duplicate top-level runtime value bindings (conflicting imports, duplicate
 * local declarations, or an import shadowed by a top-level declaration).
 */
export const findDuplicateLocalValueBindings = (
	path: string,
	sourceFile: SourceFile,
	map: LineMap,
	imports: ImportIndex,
	reason:
		| "UnsupportedSyntax"
		| "InvalidVersionModule"
		| "InvalidVersionIndex"
		| "UnknownPackageBinding" = "UnsupportedSyntax",
): {
	readonly conflicting: ReadonlySet<string>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
} => {
	const sites: Array<{ readonly name: string; readonly span: Span }> = [];

	for (const entry of imports.entries) {
		for (const binding of entry.bindings) {
			if (!binding.isTypeOnly) {
				sites.push({ name: binding.localName, span: binding.span });
			}
		}
	}

	for (const statement of sourceFile.statements) {
		if (isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				addBindingSites(declaration.name, map, sites);
			}
		} else if (
			(isFunctionDeclaration(statement) ||
				isClassDeclaration(statement) ||
				isEnumDeclaration(statement)) &&
			statement.name !== undefined
		) {
			sites.push({ name: statement.name.text, span: spanOf(map, statement.name) });
		}
	}

	const firstByName = new Map<string, Span>();
	const conflicting = new Set<string>();
	const diagnostics: Array<Diagnostic> = [];

	for (const site of sites) {
		const previous = firstByName.get(site.name);

		if (previous !== undefined) {
			conflicting.add(site.name);
			diagnostics.push({
				severity: "error",
				reason,
				message: `Local binding "${site.name}" is declared more than once in ${path}.`,
				subjects: [path, site.name],
				location: { path, span: site.span },
				related: [
					{
						location: { path, span: previous },
						message: `First declaration of "${site.name}".`,
					},
				],
			});
		} else {
			firstByName.set(site.name, site.span);
		}
	}

	return { conflicting, diagnostics };
};

/** Collects top-level runtime binding names declared in `sourceFile` (excluding imports and types). */
export const collectLocalValueBindings = (sourceFile: SourceFile): ReadonlySet<string> => {
	const names = new Set<string>();

	for (const statement of sourceFile.statements) {
		if (isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				addBindingNames(declaration.name, names);
			}
		} else if (
			(isFunctionDeclaration(statement) ||
				isClassDeclaration(statement) ||
				isEnumDeclaration(statement)) &&
			statement.name !== undefined
		) {
			names.add(statement.name.text);
		}
	}

	return names;
};

/**
 * Collects identifier names referenced in value positions inside `root`. Property names in
 * `a.b` and `{ b: 1 }` are not value references, while shorthand `{ b }` is.
 */
const collectReferencedIdentifiers = (root: Node): ReadonlySet<string> => {
	const names = new Set<string>();
	const visit = (node: Node): void => {
		if (isIdentifier(node)) {
			const parent = node.parent;

			if (parent !== undefined) {
				if (isPropertyAccessExpression(parent) && parent.name === node) return;

				if (
					parent.kind === SyntaxKind.PropertyAssignment &&
					"name" in parent &&
					parent.name === node
				) {
					return;
				}
			}

			names.add(node.text);
			return;
		}

		node.forEachChild(visit);
	};

	visit(root);

	return names;
};

export type DefinitionLookup = ReadonlyMap<
	string,
	ReadonlyMap<string, "change" | "release" | "definitions">
>;

export type LocalFactoryMap = ReadonlyMap<string, "change" | "release" | "definitions">;

const isDeltafoldPackage = (specifier: string): boolean =>
	specifier === "deltafold" || specifier === "deltafold/release";

const isReleasePackage = (specifier: string): boolean => specifier === PackageConfig.name;

export const resolveFactoryReference = (
	callee: Expression,
	expectedKind: "change" | "release",
	map: LineMap,
	imports: ImportIndex,
	definitions: DefinitionLookup,
	localFactories: LocalFactoryMap,
): FactoryReference | undefined => {
	const expr = unwrapExpression(callee);

	if (!isPropertyAccessExpression(expr) || expr.name.text !== "make") return undefined;

	const receiver = unwrapExpression(expr.expression);
	const range = rangeOf(map, receiver);
	const span = spanOfRange(map, range);

	// Form 1: `<ident>.make(...)`
	if (isIdentifier(receiver)) {
		const localName = receiver.text;
		const localKind = localFactories.get(localName);

		if (localKind === expectedKind) {
			return {
				kind: expectedKind,
				expression: textOf(map, receiver),
				localName,
				origin: { kind: "local", localName },
				span,
				range,
			};
		}

		const imported = imports.byLocal.get(localName);

		if (imported === undefined || imported.binding.isTypeOnly) return undefined;

		const { entry, binding } = imported;

		if (entry.target.kind === "package") {
			if (
				expectedKind === "change" &&
				((entry.specifier === "deltafold" && binding.importedName === "Change") ||
					(isReleasePackage(entry.specifier) && binding.importedName === "ReleaseChange"))
			) {
				return {
					kind: "change",
					expression: textOf(map, receiver),
					localName,
					origin: {
						kind: "core",
						module: entry.specifier,
						exportName: binding.importedName,
					},
					span,
					range,
				};
			}

			if (
				expectedKind === "release" &&
				isDeltafoldPackage(entry.specifier) &&
				binding.importedName === "Release"
			) {
				return {
					kind: "release",
					expression: textOf(map, receiver),
					localName,
					origin: {
						kind: "core",
						module: entry.specifier,
						exportName: binding.importedName,
					},
					span,
					range,
				};
			}
		}

		if (entry.target.kind === "relative") {
			const definedKind = definitions
				.get(entry.target.resolvedPath)
				?.get(binding.importedName);

			if (definedKind === expectedKind) {
				return {
					kind: expectedKind,
					expression: textOf(map, receiver),
					localName,
					origin: {
						kind: "defined",
						path: entry.target.resolvedPath,
						exportName: binding.importedName,
					},
					span,
					range,
				};
			}

			// If we did inspect that definition module and it exported something of a different
			// kind (e.g. a release factory used where a change factory is expected), reject it.
			if (definedKind !== undefined) return undefined;
		}

		return {
			kind: expectedKind,
			expression: textOf(map, receiver),
			localName,
			origin: {
				kind: "imported",
				target: entry.target,
				importedName: binding.importedName,
			},
			span,
			range,
		};
	}

	// Form 2: `<ns>.<factory>.make(...)` or `<definitions>.change.make(...)` / `<definitions>.release.make(...)`
	if (isPropertyAccessExpression(receiver)) {
		const rootExpr = unwrapExpression(receiver.expression);

		if (!isIdentifier(rootExpr)) return undefined;

		const propName = receiver.name.text;
		const localName = rootExpr.text;

		if (localFactories.get(localName) === "definitions" && propName === expectedKind) {
			return {
				kind: expectedKind,
				expression: textOf(map, receiver),
				localName,
				origin: { kind: "local", localName, member: expectedKind },
				span,
				range,
			};
		}

		const imported = imports.byLocal.get(localName);

		if (imported === undefined || imported.binding.isTypeOnly) return undefined;

		const { entry, binding } = imported;

		if (binding.kind === "namespace" && entry.target.kind === "package") {
			if (
				expectedKind === "change" &&
				((entry.specifier === "deltafold" && propName === "Change") ||
					(isReleasePackage(entry.specifier) && propName === "ReleaseChange"))
			) {
				return {
					kind: "change",
					expression: textOf(map, receiver),
					localName,
					origin: { kind: "core", module: entry.specifier, exportName: propName },
					span,
					range,
				};
			}

			if (
				expectedKind === "release" &&
				isDeltafoldPackage(entry.specifier) &&
				propName === "Release"
			) {
				return {
					kind: "release",
					expression: textOf(map, receiver),
					localName,
					origin: { kind: "core", module: entry.specifier, exportName: propName },
					span,
					range,
				};
			}
		}

		if (entry.target.kind === "relative") {
			const defined = definitions.get(entry.target.resolvedPath);

			if (binding.kind === "namespace" && defined?.get(propName) === expectedKind) {
				return {
					kind: expectedKind,
					expression: textOf(map, receiver),
					localName,
					origin: {
						kind: "defined",
						path: entry.target.resolvedPath,
						exportName: propName,
					},
					span,
					range,
				};
			}

			if (defined?.get(binding.importedName) === "definitions" && propName === expectedKind) {
				return {
					kind: expectedKind,
					expression: textOf(map, receiver),
					localName,
					origin: {
						kind: "defined",
						path: entry.target.resolvedPath,
						exportName: binding.importedName,
						member: expectedKind,
					},
					span,
					range,
				};
			}
		}

		if (propName === expectedKind) {
			return {
				kind: expectedKind,
				expression: textOf(map, receiver),
				localName,
				origin: {
					kind: "imported",
					target: entry.target,
					importedName: binding.importedName,
					member: expectedKind,
				},
				span,
				range,
			};
		}
	}

	return undefined;
};

/** Checks whether a call expression is `<Namespace>.<method>(...)` imported from one of `modules`. */
export const matchesCoreMemberCall = (
	call: CallExpression,
	imports: ImportIndex,
	targets: ReadonlyArray<{
		readonly modules: ReadonlyArray<string>;
		readonly exportName: string;
		readonly method: string;
	}>,
):
	| { readonly module: string; readonly exportName: string; readonly method: string }
	| undefined => {
	const callee = unwrapExpression(call.expression);

	if (!isPropertyAccessExpression(callee)) return undefined;

	const method = callee.name.text;
	const receiver = unwrapExpression(callee.expression);

	if (isIdentifier(receiver)) {
		const imported = imports.byLocal.get(receiver.text);

		if (
			imported === undefined ||
			imported.binding.isTypeOnly ||
			imported.entry.target.kind !== "package"
		) {
			return undefined;
		}

		for (const target of targets) {
			if (
				target.method === method &&
				target.exportName === imported.binding.importedName &&
				target.modules.includes(imported.entry.specifier)
			) {
				return {
					module: imported.entry.specifier,
					exportName: target.exportName,
					method,
				};
			}
		}

		return undefined;
	}

	if (isPropertyAccessExpression(receiver)) {
		const nsExpr = unwrapExpression(receiver.expression);

		if (!isIdentifier(nsExpr)) return undefined;

		const imported = imports.byLocal.get(nsExpr.text);

		if (
			imported === undefined ||
			imported.binding.isTypeOnly ||
			imported.binding.kind !== "namespace" ||
			imported.entry.target.kind !== "package"
		) {
			return undefined;
		}

		for (const target of targets) {
			if (
				target.method === method &&
				target.exportName === receiver.name.text &&
				target.modules.includes(imported.entry.specifier)
			) {
				return {
					module: imported.entry.specifier,
					exportName: target.exportName,
					method,
				};
			}
		}
	}

	return undefined;
};

export type ExtractedChange = {
	readonly declaration?: ChangeDeclaration;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
};

export const extractChangeExpression = (options: {
	readonly path: string;
	readonly map: LineMap;
	readonly imports: ImportIndex;
	readonly definitions: DefinitionLookup;
	readonly localFactories: LocalFactoryMap;
	readonly localBindings: ReadonlySet<string>;
	readonly expression: Expression;
	readonly declarationNode?: Node;
	readonly exportName?: string;
	readonly localName?: string;
	readonly pendingPaths: ReadonlySet<string>;
}): ExtractedChange => {
	const {
		path,
		map,
		imports,
		definitions,
		localFactories,
		localBindings,
		expression,
		declarationNode,
		exportName,
		localName,
		pendingPaths,
	} = options;
	const unwrapped = unwrapExpression(expression);

	if (!isTaggedTemplateExpression(unwrapped)) {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message:
						'Expected a change declaration using a tagged template call such as ProjectChange.make("id", metadata)`...`.',
					subjects: [path],
					location: locationOf(path, map, unwrapped),
				},
			],
		};
	}

	const tag = unwrapExpression(unwrapped.tag);

	if (!isCallExpression(tag)) {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message: 'Expected a change factory .make("id", ...) call as the template tag.',
					subjects: [path],
					location: locationOf(path, map, tag),
				},
			],
		};
	}

	const factory = resolveFactoryReference(
		tag.expression,
		"change",
		map,
		imports,
		definitions,
		localFactories,
	);

	if (factory === undefined) {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message:
						"Unrecognized change factory call; use Change.make, ReleaseChange.make, or an imported ProjectChange binding.",
					subjects: [path],
					location: locationOf(path, map, tag.expression),
				},
			],
		};
	}

	const idArg = tag.arguments[0];

	if (idArg === undefined) {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message:
						"Change factory .make(...) requires a string literal id as its first argument.",
					subjects: [path],
					location: locationOf(path, map, tag),
				},
			],
		};
	}

	const id = stringLiteralValue(unwrapExpression(idArg));

	if (id === undefined || id === "") {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "The change id must be a non-empty static string literal.",
					subjects: [path],
					location: locationOf(path, map, idArg),
				},
			],
		};
	}

	if (
		!isNoSubstitutionTemplateLiteral(unwrapped.template) &&
		!isTemplateExpression(unwrapped.template)
	) {
		return {
			diagnostics: [
				{
					severity: "error",
					reason: "UnsupportedSyntax",
					message: "Expected an ordinary template literal for the change description.",
					subjects: [path],
					location: locationOf(path, map, unwrapped.template),
				},
			],
		};
	}

	const nodeForSpan = declarationNode ?? unwrapped;
	const range = rangeOf(map, nodeForSpan);
	const span = spanOfRange(map, range);

	const diagnostics: Array<Diagnostic> = [...findUnsafeConstructs(path, map, unwrapped)];
	const referencedNames = collectReferencedIdentifiers(unwrapped);
	const referencedImports: Array<ImportEntry> = [];
	const seenImports = new Set<ImportEntry>();
	let relocatable = diagnostics.length === 0;

	for (const name of referencedNames) {
		if (localBindings.has(name)) {
			relocatable = false;
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: `Change "${id}" references local binding "${name}", which would not be relocated.`,
				subjects: [path, id, name],
				location: { path, span },
			});
			continue;
		}

		const imported = imports.byLocal.get(name);

		if (imported === undefined) continue;

		const { entry, binding } = imported;

		if (binding.isTypeOnly) {
			relocatable = false;
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: `Change "${id}" references type-only import "${name}" in a value position.`,
				subjects: [path, id, name],
				location: { path, span },
			});
			continue;
		}

		if (entry.target.kind === "outside-workspace") {
			relocatable = false;
			diagnostics.push({
				severity: "error",
				reason: "OutsideWorkspace",
				message: `Import "${entry.specifier}" resolves outside the workspace root and cannot be relocated.`,
				subjects: [path, entry.specifier],
				location: { path, span: entry.specifierSpan },
			});
		} else if (
			entry.target.kind === "relative" &&
			pendingPaths.has(entry.target.resolvedPath) &&
			entry.target.resolvedPath !== path
		) {
			relocatable = false;
			diagnostics.push({
				severity: "error",
				reason: "UnsafeRelocation",
				message: `${path} imports "${name}" from pending module ${entry.target.resolvedPath}, which cannot be safely relocated.`,
				subjects: [path, entry.target.resolvedPath],
				location: { path, span: entry.specifierSpan },
			});
		}

		if (!seenImports.has(entry)) {
			seenImports.add(entry);
			referencedImports.push(entry);
		}
	}

	return {
		declaration: {
			id,
			...(exportName === undefined ? {} : { exportName }),
			...(localName === undefined ? {} : { localName }),
			factory,
			text: textOf(map, nodeForSpan),
			expressionText: textOf(map, unwrapped),
			span,
			range,
			idSpan: spanOf(map, idArg),
			referencedImports,
			relocatable,
		},
		diagnostics,
	};
};
