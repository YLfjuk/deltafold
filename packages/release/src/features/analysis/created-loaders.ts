import { Effect } from "effect";
import type { Expression, Identifier, Node } from "typescript/ast";
import {
	isAwaitExpression,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isElementAccessExpression,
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
	isObjectLiteralExpression,
	isParameterDeclaration,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isQualifiedName,
	isShorthandPropertyAssignment,
	isSpreadAssignment,
	isStringLiteral,
	isStringLiteralLikeNode,
	isTypeOfExpression,
	isTypeQueryNode,
	isVariableDeclaration,
	isVariableStatement,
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
/** Functions that give the same file as a path or as a URL. */
const converters: ReadonlySet<string> = new Set(["fileURLToPath", "pathToFileURL"]);

const isNodeSpecifier = (node: Node | undefined) =>
	node !== undefined && isStringLiteral(node) && nodeModules.has(node.text);

/** Whether a statement exports everything of `node:module`, with `createRequire`. */
const exportsCreator = (node: Node) =>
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

/** Tells where the loaders start that a file makes with the `createRequire` of Node. */
export const makeCreatedLoaders = (
	reader: Reader,
	source: Source,
	{ find, isJoined, valuesOf }: Bindings,
) => {
	/**
	 * The specifier of the module that a value comes from, also as a member of the module. It is
	 * empty for an object that the file itself writes.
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

			if (isObjectLiteralExpression(node) && !node.properties.some(isSpreadAssignment))
				return "";

			if (!isIdentifier(node)) return undefined;

			const local = yield* find(node);

			if (local === undefined || visited.has(local.id)) return undefined;

			const next = new Set(visited).add(local.id);

			for (const declaration of local.nodes) {
				const value = isBindingElement(declaration)
					? patternSource(declaration)
					: isVariableDeclaration(declaration)
						? declaration.initializer
						: undefined;
				const origin =
					value === undefined ? importOf(declaration) : yield* originOf(value, next);

				if (origin !== undefined) return origin;
			}

			return undefined;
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
			const symbol = yield* reader.symbolAt(source, name);
			const paths = symbol?.declarations.map(({ path }) => path) ?? [];

			if (paths.some((path) => path.includes("/@types/node/"))) return false;

			return (
				(paths.length > 0 && !paths.some(isDeclarationFile)) || (yield* isForeign(object))
			);
		});

	/** Whether a name or a member of a module is one of the functions that convert a path. */
	const converts = (callee: Expression) =>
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

			return (
				name !== undefined &&
				converters.has(name) &&
				urlModules.has((yield* originOf(callee)) ?? "")
			);
		});

	/** Whether an expression always gives the location of the module itself. */
	const isOwnLocation = (
		expression: Value,
		visited: ReadonlySet<number> = new Set(),
	): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			if (expression.kind === SyntaxKind.FunctionDeclaration) return false;

			const node = unwrap(expression);

			if (isCallExpression(node)) {
				const [first] = node.arguments;

				return (
					first !== undefined &&
					(yield* converts(unwrap(node.expression))) &&
					(yield* isOwnLocation(first, visited))
				);
			}

			if (!isIdentifier(node)) {
				const access = memberOfAccess(node);

				return (
					access !== undefined &&
					isMetaProperty(unwrap(access.object)) &&
					(access.name === "url" || access.name === "filename")
				);
			}

			const local = yield* find(node);

			if (local === undefined) return node.text === "__filename";

			if (visited.has(local.id) || isJoined(node) || !local.nodes.every(isRead)) return false;

			const values = yield* valuesOf(node, local);
			const next = new Set(visited).add(local.id);

			for (const value of values) if (!(yield* isOwnLocation(value, next))) return false;

			return values.length > 0;
		});

	/**
	 * Whether the file uses the `createRequire` of Node in any way that does not prove that the
	 * loader starts at the file. Only a call with the location of the file proves it, also
	 * through another name for the function. A file that passes the function on proves nothing.
	 */
	const startsElsewhere = Effect.gen(function* () {
		/** Every identifier and string, by its text. */
		const written = new Map<string, Array<Node>>();
		let isPassedOn = false;

		const visit = (node: Node): void => {
			if (isIdentifier(node) || isStringLiteralLikeNode(node)) {
				const known = written.get(node.text);

				if (known === undefined) written.set(node.text, [node]);
				else known.push(node);
			}

			if (exportsCreator(node)) isPassedOn = true;

			node.forEachChild(visit);
		};

		visit(source.file);

		if (isPassedOn) return true;

		const spelled = written.get(creator) ?? [];

		if (spelled.length === 0) return false;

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

					return base === undefined || !(yield* isOwnLocation(base));
				}

				if (
					!isVariableDeclaration(parent) ||
					!isIdentifier(parent.name) ||
					(isVariableStatement(parent.parent.parent) && isExported(parent.parent.parent))
				)
					return true;

				yield* declare(parent.name);

				return false;
			});

		for (const node of spelled) {
			const { parent } = node;

			if (isImportSpecifier(parent)) {
				if (
					(parent.propertyName ?? parent.name) === node &&
					nodeModules.has(importOf(parent) ?? "") &&
					!isTypeOnlyAlias(parent)
				)
					yield* declare(parent.name);
			} else if (isBindingElement(parent)) {
				if (
					(parent.propertyName ?? parent.name) !== node ||
					(yield* isForeign(patternSource(parent)))
				)
					continue;

				if (parent.name === undefined || !isIdentifier(parent.name)) return true;

				yield* declare(parent.name);
			} else if (
				(isPropertyAssignment(parent) || isShorthandPropertyAssignment(parent)) &&
				parent.name === node
			) {
				const assigned = assignedSource(parent);

				if (assigned !== undefined && !(yield* isForeign(assigned))) return true;
			} else if (isQualifiedName(parent)) {
				if (isImportEqualsDeclaration(parent.parent) && !parent.parent.isTypeOnly)
					return true;
			} else if (
				(isPropertyAccessExpression(parent) && parent.name === node) ||
				(isElementAccessExpression(parent) && parent.argumentExpression === node)
			) {
				if (!(yield* isOther(node, parent.expression)) && (yield* isUnproven(parent)))
					return true;
			}
			// Another string can be the name of a member that the file computes.
			else if (
				!isIdentifier(node) &&
				!isExportSpecifier(parent) &&
				[...nodeModules].some((name) => written.has(name))
			)
				return true;
		}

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
							return true;

						continue;
					}

					if (
						isImportSpecifier(parent) ||
						isBindingElement(parent) ||
						(isVariableDeclaration(parent) && parent.name === node)
					)
						continue;

					const local = yield* find(node);

					if (local === undefined || !ids.has(local.id)) continue;

					checked.add(node);

					if (yield* isUnproven(node)) return true;
				}
		}

		return false;
	});

	return { converts, startsElsewhere };
};
