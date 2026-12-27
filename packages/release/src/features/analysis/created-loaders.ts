import { Effect } from "effect";
import type { CallExpression, Expression, Identifier, Node } from "typescript/ast";
import {
	isAwaitExpression,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isClassDeclaration,
	isClassExpression,
	isElementAccessExpression,
	isEnumDeclaration,
	isExportDeclaration,
	isExportSpecifier,
	isExpressionStatement,
	isExternalModuleReference,
	isIdentifier,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isImportSpecifier,
	isMetaProperty,
	isNamespaceExport,
	isNewExpression,
	isObjectLiteralExpression,
	isParameterDeclaration,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isQualifiedName,
	isShorthandPropertyAssignment,
	isStringLiteral,
	isTypeOfExpression,
	isTypeQueryNode,
	isVariableDeclaration,
	isVariableDeclarationList,
	isVariableStatement,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";

import type { Bindings, Value } from "./bindings.ts";
import { isRead } from "./bindings.ts";
import type { Failure, Reader, Source } from "./reader.ts";
import {
	isDeclarationFile,
	isExported,
	isTypeOnlyAlias,
	literalText,
	memberOfAccess,
	unwrap,
	wrapped,
} from "./syntax.ts";

const creator = "createRequire";
const nodeModules: ReadonlySet<string> = new Set(["module", "node:module"]);
const urlModules: ReadonlySet<string> = new Set(["url", "node:url"]);
/** How a value gives the location of a file. */
type Location = "path" | "url";
/** Functions that give the same file in the other form. */
const converters: ReadonlyMap<string, { readonly from: Location; readonly to: Location }> = new Map(
	[
		["fileURLToPath", { from: "url", to: "path" }],
		["pathToFileURL", { from: "path", to: "url" }],
	],
);

const isNodeSpecifier = (node: Node | undefined) =>
	node !== undefined && isStringLiteral(node) && nodeModules.has(node.text);

/** Whether a statement exports everything of `node:module`, with `createRequire`. */
export const isCreatorExport = (node: Node) =>
	isExportDeclaration(node) &&
	!node.isTypeOnly &&
	isNodeSpecifier(node.moduleSpecifier) &&
	(node.exportClause === undefined ||
		isNamespaceExport(node.exportClause) ||
		node.exportClause.elements.some((element) =>
			[creator, "default", "Module"].includes((element.propertyName ?? element.name).text),
		));

/** Whether an export takes its name from another module, and not from this file. */
const isReexport = (node: Node) => {
	const declaration = node.parent.parent;

	return isExportDeclaration(declaration) && declaration.moduleSpecifier !== undefined;
};

/** The specifier of the import that a declaration belongs to. */
const importOf = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		const specifier = isImportDeclaration(current)
			? current.moduleSpecifier
			: isImportEqualsDeclaration(current) &&
				  isExternalModuleReference(current.moduleReference)
				? current.moduleReference.expression
				: undefined;

		if (specifier !== undefined) return isStringLiteral(specifier) ? specifier.text : undefined;
	}

	return undefined;
};

/** The value that a destructuring pattern reads. */
const patternSource = (node: Node) => {
	let current = node;

	while (isBindingElement(current)) current = current.parent.parent;

	return isVariableDeclaration(current) || isParameterDeclaration(current)
		? current.initializer
		: undefined;
};

/** The value that `({ name } = value)` reads, for a property in the pattern. */
const assignedSource = (node: Node) => {
	let current = node;

	while (
		isObjectLiteralExpression(current.parent) ||
		(isPropertyAssignment(current.parent) && current.parent.initializer === current)
	)
		current = current.parent;

	const { parent } = current;

	return isObjectLiteralExpression(current) &&
		isBinaryExpression(parent) &&
		parent.operatorToken.kind === SyntaxKind.EqualsToken &&
		parent.left === current
		? parent.right
		: undefined;
};

/** The outermost expression that still gives `node`, as in `(0, node)`. */
const outermost = (node: Node) => {
	let current = wrapped(node);

	while (
		isBinaryExpression(current.parent) &&
		current.parent.operatorToken.kind === SyntaxKind.CommaToken &&
		current.parent.right === current
	)
		current = wrapped(current.parent);

	return current;
};

/** The value of a constant, also of one in a pattern without a default. */
const constantSource = (node: Node) => {
	let current = node;

	while (isBindingElement(current)) {
		if (current.initializer !== undefined) return undefined;

		current = current.parent.parent;
	}

	return isVariableDeclaration(current) &&
		isVariableDeclarationList(current.parent) &&
		(current.parent.flags & NodeFlags.Const) !== 0
		? current.initializer
		: undefined;
};

/** Whether an `export` statement declares a name, also in a pattern. */
const isExportedDeclaration = (node: Node) => {
	let current = node;

	while (isBindingElement(current)) current = current.parent.parent;

	const statement = isVariableDeclaration(current) ? current.parent.parent : undefined;

	return statement !== undefined && isVariableStatement(statement) && isExported(statement);
};

/** The compiler can give two objects for one call. */
const keyOf = ({ end, pos }: Node) => `${pos}:${end}`;

/**
 * Finds the loaders that a file makes with the `createRequire` of Node. Each use of the function
 * must prove that the loader starts at the file. Only a call with the location of the file does
 * that, also through another name for the function. A file that passes the function on proves
 * nothing. `written` has every identifier and string of the file, by its text.
 */
export const createdLoadersOf = (
	reader: Reader,
	source: Source,
	{ find, isJoined, valuesOf }: Bindings,
	written: ReadonlyMap<string, ReadonlyArray<Node>>,
	exportsCreator: boolean,
) => {
	/** Whether the file names the module, so that any value in it could be the module. */
	const namesNode = [...nodeModules].some((name) => written.has(name));

	/**
	 * The specifier of the one module that a value certainly comes from, also as a member of the
	 * module. It is empty for an object or a class of the file itself, when nothing in the file
	 * could replace it with the module of Node.
	 */
	const originOf = (
		expression: Expression,
		visited: ReadonlySet<number> = new Set(),
	): Effect.Effect<string | undefined, Failure> =>
		Effect.gen(function* () {
			const node = unwrap(expression);

			if (isAwaitExpression(node)) return yield* originOf(node.expression, visited);

			if (isCallExpression(node)) {
				const [first] = node.arguments;
				const callee = unwrap(node.expression);
				const isLoad =
					callee.kind === SyntaxKind.ImportKeyword ||
					memberOfAccess(callee)?.name === "getBuiltinModule" ||
					(isIdentifier(callee) &&
						callee.text === "require" &&
						(yield* find(callee)) === undefined);

				return isLoad && first !== undefined ? literalText(unwrap(first)) : undefined;
			}

			if (isPropertyAccessExpression(node) || isElementAccessExpression(node))
				return yield* originOf(node.expression, visited);

			if (isObjectLiteralExpression(node) || isClassExpression(node) || isNewExpression(node))
				return namesNode ? undefined : "";

			if (!isIdentifier(node)) return undefined;

			const local = yield* find(node);

			if (local === undefined || visited.has(local.id)) return undefined;

			const next = new Set(visited).add(local.id);
			const origins = new Set<string | undefined>();

			for (const declaration of local.nodes) {
				const value = constantSource(declaration);

				if (value !== undefined) origins.add(yield* originOf(value, next));
				else if (isClassDeclaration(declaration) || isEnumDeclaration(declaration))
					origins.add(namesNode ? undefined : "");
				else origins.add(importOf(declaration));
			}

			const [origin, ...others] = origins;

			return others.length === 0 ? origin : undefined;
		});

	/** Whether a value certainly comes from another module than `node:module`. */
	const isForeign = (value: Expression | undefined) =>
		Effect.map(
			value === undefined ? Effect.undefined : originOf(value),
			(origin) => origin !== undefined && !nodeModules.has(origin),
		);

	/** Whether a member with the name `createRequire` cannot be the one of Node. */
	const isOther = (name: Node, object: Expression) =>
		Effect.gen(function* () {
			if (yield* isForeign(object)) return true;

			if (namesNode) return false;

			const symbol = yield* reader.symbolAt(source, name);
			const paths = symbol?.declarations.map(({ path }) => path) ?? [];

			return paths.length > 0 && !paths.some(isDeclarationFile);
		});

	/** The function of `node:url` that a call uses to convert a location. */
	const converterOf = (callee: Expression) =>
		Effect.gen(function* () {
			let name = memberOfAccess(callee)?.name;

			if (isIdentifier(callee))
				for (const node of (yield* find(callee))?.nodes ?? [])
					if (isImportSpecifier(node) || isBindingElement(node)) {
						const imported = node.propertyName ?? node.name;

						if (
							imported !== undefined &&
							(isIdentifier(imported) || isStringLiteral(imported))
						)
							name = imported.text;
					}

			return name !== undefined && urlModules.has((yield* originOf(callee)) ?? "")
				? converters.get(name)
				: undefined;
		});

	/**
	 * How an expression gives the location of the module itself, when it always does. The kind
	 * matters, because Node reads a URL in place of a path as the name of another file.
	 */
	const locationOf = (
		expression: Value,
		visited: ReadonlySet<number> = new Set(),
	): Effect.Effect<Location | undefined, Failure> =>
		Effect.gen(function* () {
			if (expression.kind === SyntaxKind.FunctionDeclaration) return undefined;

			const node = unwrap(expression);

			if (isCallExpression(node)) {
				const [first] = node.arguments;
				const converter = yield* converterOf(unwrap(node.expression));

				return first !== undefined &&
					converter !== undefined &&
					(yield* locationOf(first, visited)) === converter.from
					? converter.to
					: undefined;
			}

			if (!isIdentifier(node)) {
				const access = memberOfAccess(node);

				if (access === undefined || !isMetaProperty(unwrap(access.object)))
					return undefined;

				return access.name === "url"
					? "url"
					: access.name === "filename"
						? "path"
						: undefined;
			}

			const local = yield* find(node);

			if (local === undefined) return node.text === "__filename" ? "path" : undefined;

			if (
				visited.has(local.id) ||
				!local.nodes.every(isRead) ||
				(yield* isJoined(node, local))
			)
				return undefined;

			const next = new Set(visited).add(local.id);
			const locations = new Set<Location | undefined>();

			for (const value of yield* valuesOf(node, local))
				locations.add(yield* locationOf(value, next));

			const [location, ...others] = locations;

			return others.length === 0 ? location : undefined;
		});

	const ownCalls = new Set<string>();
	/** The names that stand for the function, by the text of the name. */
	const creators = new Map<string, Set<number>>();

	const declare = (name: Identifier) =>
		Effect.gen(function* () {
			const local = yield* find(name);

			if (local === undefined) return;

			creators.set(name.text, (creators.get(name.text) ?? new Set()).add(local.id));
		});

	/** Whether a use of the function can start a loader elsewhere. */
	const isUnproven = (use: Node) =>
		Effect.gen(function* () {
			const node = outermost(use);
			const { parent } = node;

			if (
				isTypeQueryNode(parent) ||
				isTypeOfExpression(parent) ||
				isExpressionStatement(parent)
			)
				return false;

			if (isCallExpression(parent) && parent.expression === node) {
				const [base] = parent.arguments;

				if (base === undefined || (yield* locationOf(base)) === undefined) return true;

				ownCalls.add(keyOf(parent));

				return false;
			}

			if (
				!isVariableDeclaration(parent) ||
				!isIdentifier(parent.name) ||
				isExportedDeclaration(parent)
			)
				return true;

			yield* declare(parent.name);

			return false;
		});

	/** Whether a place that spells `createRequire` can start a loader elsewhere. */
	const isUnprovenAt = (node: Node) =>
		Effect.gen(function* () {
			const { parent } = node;

			if (isImportSpecifier(parent)) {
				if (
					(parent.propertyName ?? parent.name) === node &&
					nodeModules.has(importOf(parent) ?? "") &&
					!isTypeOnlyAlias(parent)
				)
					yield* declare(parent.name);

				return false;
			}

			if (isBindingElement(parent) && parent.initializer !== node) {
				if (
					(parent.propertyName ?? parent.name) !== node ||
					(yield* isForeign(patternSource(parent)))
				)
					return false;

				if (
					parent.name === undefined ||
					!isIdentifier(parent.name) ||
					isExportedDeclaration(parent)
				)
					return true;

				yield* declare(parent.name);

				return false;
			}

			if (
				(isPropertyAssignment(parent) || isShorthandPropertyAssignment(parent)) &&
				parent.name === node
			) {
				const assigned = assignedSource(parent);

				return assigned !== undefined && !(yield* isForeign(assigned));
			}

			if (isQualifiedName(parent))
				return isImportEqualsDeclaration(parent.parent) && !parent.parent.isTypeOnly;

			if (
				(isPropertyAccessExpression(parent) && parent.name === node) ||
				(isElementAccessExpression(parent) && parent.argumentExpression === node)
			)
				return !(yield* isOther(node, parent.expression)) && (yield* isUnproven(parent));

			// Another string can be the name of a member that the file computes.
			return namesNode && !isIdentifier(node) && !isExportSpecifier(parent);
		});

	return Effect.gen(function* () {
		let startsElsewhere = exportsCreator;

		for (const node of written.get(creator) ?? [])
			if (yield* isUnprovenAt(node)) startsElsewhere = true;

		const checked = new Set<Node>();
		let known = -1;

		// A use can give the function another name, also one that an earlier line uses.
		while (known !== checked.size) {
			known = checked.size;

			for (const [text, ids] of creators)
				for (const node of written.get(text) ?? []) {
					if (!isIdentifier(node) || checked.has(node)) continue;

					const { parent } = node;

					if (isExportSpecifier(parent)) {
						if (!isReexport(parent) && (parent.propertyName ?? parent.name) === node)
							startsElsewhere = true;

						continue;
					}

					if (
						isImportSpecifier(parent) ||
						(isBindingElement(parent) && parent.initializer !== node) ||
						(isVariableDeclaration(parent) && parent.name === node)
					)
						continue;

					const local = yield* find(node);

					if (local === undefined || !ids.has(local.id)) continue;

					checked.add(node);

					if (yield* isUnproven(node)) startsElsewhere = true;
				}
		}

		return {
			startsElsewhere,
			/** Whether a call makes a loader that starts at the file. */
			isOwn: (call: CallExpression) => ownCalls.has(keyOf(call)),
		};
	});
};
