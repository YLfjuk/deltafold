import { Effect } from "effect";
import type { CallExpression, Expression, Identifier, Node } from "typescript/ast";
import {
	isArrayLiteralExpression,
	isAwaitExpression,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isClassDeclaration,
	isClassExpression,
	isDeleteExpression,
	isElementAccessExpression,
	isEnumDeclaration,
	isExportDeclaration,
	isExportSpecifier,
	isExpressionStatement,
	isExternalModuleReference,
	isForInStatement,
	isForOfStatement,
	isIdentifier,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isImportSpecifier,
	isMetaProperty,
	isNamespaceExport,
	isNewExpression,
	isObjectBindingPattern,
	isObjectLiteralExpression,
	isPostfixUnaryExpression,
	isPrefixUnaryExpression,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isQualifiedName,
	isShorthandPropertyAssignment,
	isSpreadAssignment,
	isSpreadElement,
	isStringLiteral,
	isTypeOfExpression,
	isTypeQueryNode,
	isVariableDeclaration,
	isVariableDeclarationList,
	isVariableStatement,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";

import type { Bindings, Local, Value } from "./bindings.ts";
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
/** How a value gives the location of a file. Code can change a `URL` object. */
type Location = "path" | "url" | "object";
/** Functions that give the same file in the other form. */
const converters: ReadonlyMap<
	string,
	{ readonly from: ReadonlyArray<Location>; readonly to: Location }
> = new Map([
	["fileURLToPath", { from: ["url", "object"], to: "path" }],
	["pathToFileURL", { from: ["path"], to: "object" }],
]);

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

/**
 * The values that a destructuring pattern can read, with the defaults around a name. It is
 * empty when something else can give the value, such as the argument for a parameter.
 */
const patternSources = (node: Node): ReadonlyArray<Expression> => {
	const found: Array<Expression> = [];
	let current = node;

	while (isBindingElement(current)) {
		current = current.parent.parent;

		if (isBindingElement(current) && current.initializer !== undefined)
			found.push(current.initializer);
	}

	return isVariableDeclaration(current) && current.initializer !== undefined
		? [...found, current.initializer]
		: [];
};

/** The outermost pattern of an assignment that can hold a node, or an ordinary literal. */
const outermostLiteral = (node: Node) => {
	let current = wrapped(node);

	while (
		isObjectLiteralExpression(current.parent) ||
		isArrayLiteralExpression(current.parent) ||
		isSpreadAssignment(current.parent) ||
		isSpreadElement(current.parent) ||
		isShorthandPropertyAssignment(current.parent) ||
		(isPropertyAssignment(current.parent) && current.parent.initializer === current) ||
		// A default inside a pattern.
		(isBinaryExpression(current.parent) &&
			current.parent.operatorToken.kind === SyntaxKind.EqualsToken &&
			current.parent.left === current &&
			(isPropertyAssignment(wrapped(current.parent).parent) ||
				isArrayLiteralExpression(wrapped(current.parent).parent)))
	)
		current = wrapped(current.parent);

	return current;
};

/** Whether code gives a new value to an expression, also through a pattern. */
const isWriteTarget = (node: Node) => {
	const target = outermostLiteral(node);
	const { parent } = target;

	return (
		(isBinaryExpression(parent) &&
			parent.left === target &&
			parent.operatorToken.kind >= SyntaxKind.FirstAssignment &&
			parent.operatorToken.kind <= SyntaxKind.LastAssignment) ||
		((isForOfStatement(parent) || isForInStatement(parent)) && parent.initializer === target) ||
		((isPrefixUnaryExpression(parent) || isPostfixUnaryExpression(parent)) &&
			(parent.operator === SyntaxKind.PlusPlusToken ||
				parent.operator === SyntaxKind.MinusMinusToken)) ||
		isDeleteExpression(parent)
	);
};

/**
 * The values that `({ name } = value)` can read, for a property in the pattern. It is empty
 * when a default or a loop can give the value too, and `undefined` for an ordinary object.
 */
const assignedSources = (node: Node): ReadonlyArray<Expression> | undefined => {
	if (!isWriteTarget(node)) return undefined;

	const { parent } = wrapped(node.parent);

	return isBinaryExpression(parent) && isExpressionStatement(wrapped(parent).parent)
		? [parent.right]
		: [];
};

/** Whether a file can change `import.meta`. */
const changesMeta = (written: ReadonlyMap<string, ReadonlyArray<Node>>) =>
	(written.get("meta") ?? []).some((name) => {
		if (!isMetaProperty(name.parent)) return false;

		const node = wrapped(name.parent);
		const { parent } = node;

		return isPropertyAccessExpression(parent) || isElementAccessExpression(parent)
			? isWriteTarget(parent)
			: !(isVariableDeclaration(parent) && isObjectBindingPattern(parent.name));
	});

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

	/** Whether each of these values certainly comes from another module than `node:module`. */
	const isForeign = (values: ReadonlyArray<Expression>) =>
		Effect.map(
			Effect.forEach(values, (value) => originOf(value)),
			(origins) =>
				origins.length > 0 &&
				origins.every((origin) => origin !== undefined && !nodeModules.has(origin)),
		);

	/** Whether a member with the name `createRequire` cannot be the one of Node. */
	const isOther = (name: Node, object: Expression) =>
		Effect.gen(function* () {
			if (yield* isForeign([object])) return true;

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

	/** The calls of the function, by their place. */
	const calls = new Map<string, CallExpression>();

	/** Whether every use of a name only reads the `URL` object that it holds. */
	const isKept = ({ text }: Identifier, { id, nodes }: Local) =>
		Effect.gen(function* () {
			if (nodes.some(isExportedDeclaration)) return false;

			for (const other of written.get(text) ?? []) {
				if (!isIdentifier(other)) continue;

				// An export has a binding of its own.
				if (isExportSpecifier(other.parent) && !isReexport(other.parent)) return false;

				if ((yield* find(other))?.id !== id) continue;

				const node = wrapped(other);
				const { parent } = node;
				const isAssigned =
					(isVariableDeclaration(parent) && parent.name === node) ||
					(isBinaryExpression(parent) &&
						parent.left === node &&
						parent.operatorToken.kind === SyntaxKind.EqualsToken);
				const isMember =
					(isPropertyAccessExpression(parent) || isElementAccessExpression(parent)) &&
					parent.expression === node &&
					!isWriteTarget(parent);
				const isPassed =
					(isNewExpression(parent) &&
						isIdentifier(parent.expression) &&
						parent.expression.text === "URL") ||
					(isCallExpression(parent) &&
						parent.expression !== node &&
						(calls.has(keyOf(parent)) ||
							(yield* converterOf(unwrap(parent.expression))) !== undefined));

				if (!isAssigned && !isMember && !isPassed) return false;
			}

			return true;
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
				const location =
					first === undefined ? undefined : yield* locationOf(first, visited);

				return location !== undefined &&
					converter !== undefined &&
					converter.from.some((kind) => kind === location)
					? converter.to
					: undefined;
			}

			if (!isIdentifier(node)) {
				const access = memberOfAccess(node);

				if (
					access === undefined ||
					!isMetaProperty(unwrap(access.object)) ||
					changesMeta(written)
				)
					return undefined;

				return access.name === "url"
					? "url"
					: access.name === "filename"
						? "path"
						: undefined;
			}

			const local = yield* find(node);

			if (local === undefined)
				return node.text === "__filename" &&
					!(written.get(node.text) ?? []).some(isWriteTarget)
					? "path"
					: undefined;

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

			return others.length === 0 && (location !== "object" || (yield* isKept(node, local)))
				? location
				: undefined;
		});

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
				calls.set(keyOf(parent), parent);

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
					(yield* isForeign(patternSources(parent)))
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
				const assigned = assignedSources(parent);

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

		const ownCalls = new Set<string>();

		// Which calls get a location also decides whether they can change it.
		for (const [key, call] of calls) {
			const [base] = call.arguments;

			if (base !== undefined && (yield* locationOf(base)) !== undefined) ownCalls.add(key);
			else startsElsewhere = true;
		}

		return {
			startsElsewhere,
			/** Whether a call makes a loader that starts at the file. */
			isOwn: (call: CallExpression) => ownCalls.has(keyOf(call)),
		};
	});
};
