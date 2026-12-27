import { Effect } from "effect";
import type { BindingName, CallExpression, Expression, Identifier, Node } from "typescript/ast";
import {
	isArrayLiteralExpression,
	isArrowFunction,
	isAwaitExpression,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isComputedPropertyName,
	isConditionalExpression,
	isElementAccessExpression,
	isExportSpecifier,
	isExpressionStatement,
	isExternalModuleReference,
	isIdentifier,
	isImportClause,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isImportSpecifier,
	isNamespaceImport,
	isNewExpression,
	isObjectBindingPattern,
	isParameterDeclaration,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isPropertyDeclaration,
	isQualifiedName,
	isReturnStatement,
	isShorthandPropertyAssignment,
	isStringLiteralLikeNode,
	isTypeOfExpression,
	isTypeQueryNode,
	isTypeReferenceNode,
	isVariableDeclaration,
	SyntaxKind,
} from "typescript/ast";

import type { Bindings } from "./bindings.ts";
import type { Failure } from "./reader.ts";
import {
	importOf,
	isExportedDeclaration,
	isReexport,
	isTypeOnlyAlias,
	literalText,
	memberAccess,
	memberOfAccess,
	outermost,
	unwrap,
	wrapped,
} from "./syntax.ts";

export const nodeModules: ReadonlySet<string> = new Set(["module", "node:module"]);
const processModules: ReadonlySet<string> = new Set(["process", "node:process"]);
/** Members of the module that hold the module again. */
const repeats: ReadonlySet<string> = new Set(["default", "Module"]);
/** Members of a promise, which give the module to another function. */
const continuations: ReadonlySet<string> = new Set(["catch", "finally", "then"]);
/** Functions that a compiler adds around a load, and that give the module again. */
const interopPattern = /^_{1,2}(?:importDefault|importStar|toESM|interopRequire\w*)$/;
const comparisons: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.EqualsEqualsToken,
	SyntaxKind.EqualsEqualsEqualsToken,
	SyntaxKind.ExclamationEqualsToken,
	SyntaxKind.ExclamationEqualsEqualsToken,
]);
const getter = "getBuiltinModule";

type Written = ReadonlyMap<string, ReadonlyArray<Node>>;

export const isNodeSpecifier = (node: Node | undefined) =>
	node !== undefined && isStringLiteralLikeNode(node) && nodeModules.has(node.text);

/** Whether a file has a string with the name of the module. */
export const namesNodeModule = (written: Written) =>
	[...nodeModules].some((name) => written.get(name)?.some(isNodeSpecifier) === true);

/** Whether a file only calls `getBuiltinModule`, or asks for its type. */
const isGetterKept = (written: Written) =>
	(written.get(getter) ?? []).every((node) => {
		const { parent } = node;

		if (isImportSpecifier(parent) || isBindingElement(parent))
			return parent.name === node && parent.propertyName === undefined;

		const isMember =
			(isPropertyAccessExpression(parent) && parent.name === node) ||
			(isElementAccessExpression(parent) && unwrap(parent.argumentExpression) === node);
		const value = wrapped(isMember ? parent : node);

		return (
			isTypeOfExpression(value.parent) ||
			(isCallExpression(value.parent) && value.parent.expression === value)
		);
	});

/** Whether a file only reads members of each `process`, so that it is still the one of Node. */
const isProcessKept = (written: Written) =>
	(written.get("process") ?? []).every(
		(node) =>
			!isIdentifier(node) ||
			importOf(node.parent) !== undefined ||
			isTypeOfExpression(node.parent) ||
			memberAccess(node) !== undefined ||
			memberAccess(node.parent) !== undefined,
	);

/** Whether a call certainly gets a module of Node by its name. */
export const isBuiltinLoad = (callee: Expression, { find }: Bindings, written: Written) =>
	Effect.gen(function* () {
		const access = memberOfAccess(callee);

		if (access?.name !== getter || !isGetterKept(written) || !isProcessKept(written))
			return false;

		const object = unwrap(access.object);
		const owner = memberOfAccess(object);

		if (owner !== undefined) {
			const top = unwrap(owner.object);

			return (
				owner.name === "process" &&
				isIdentifier(top) &&
				["global", "globalThis"].includes(top.text) &&
				(yield* find(top)) === undefined
			);
		}

		if (!isIdentifier(object)) return false;

		const local = yield* find(object);

		return local === undefined
			? object.text === "process"
			: local.nodes.every(
					(node) =>
						(isImportClause(node) || isNamespaceImport(node)) &&
						processModules.has(importOf(node) ?? ""),
				);
	});

/** Whether a string with the name of the module is where code can load it without a trace. */
const isLoose = (node: Node) => {
	const value = wrapped(node);
	const { parent } = value;

	// `require.call(null, name)` loads another argument than the first.
	if (isCallExpression(parent))
		return ["apply", "bind", "call"].includes(
			memberOfAccess(unwrap(parent.expression))?.name ?? "",
		);

	if (isConditionalExpression(parent)) return parent.condition !== value;

	if (isBinaryExpression(parent)) {
		const { kind } = parent.operatorToken;

		return kind !== SyntaxKind.EqualsToken && !comparisons.has(kind);
	}

	// Other values can be the word `module` too, such as the `type` of a package.
	return (
		isStringLiteralLikeNode(node) &&
		node.text !== "module" &&
		(isArrayLiteralExpression(parent) ||
			isArrowFunction(parent) ||
			isBindingElement(parent) ||
			isParameterDeclaration(parent) ||
			isPropertyAssignment(parent) ||
			isPropertyDeclaration(parent) ||
			isReturnStatement(parent))
	);
};

/**
 * Whether a file can read a member of `node:module` that analysis cannot name, which could be
 * `createRequire`. The file proves the opposite when it only reads fixed members of the module,
 * also through another name. `hasOpenLoads` says whether it uses a loader for anything but one
 * string.
 */
export const opensNodeModule = (
	calls: ReadonlyArray<CallExpression>,
	{ find, valuesOf }: Bindings,
	written: Written,
	hasOpenLoads: boolean,
) => {
	/** The names that stand for the module, by the text of the name. */
	const names = new Map<string, Set<number>>();

	const declare = (name: Identifier) =>
		Effect.gen(function* () {
			const local = yield* find(name);

			if (local !== undefined)
				names.set(name.text, (names.get(name.text) ?? new Set()).add(local.id));
		});

	/** Whether a pattern can take a member that analysis cannot name, or exports the module. */
	const opensPattern = (
		pattern: BindingName,
		isPublic: boolean,
	): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			if (isIdentifier(pattern)) {
				yield* declare(pattern);

				return isPublic;
			}

			if (!isObjectBindingPattern(pattern)) return true;

			for (const { dotDotDotToken, name, propertyName } of pattern.elements) {
				if (dotDotDotToken !== undefined || name === undefined) return true;

				const key = propertyName ?? name;
				const text = isComputedPropertyName(key)
					? literalText(unwrap(key.expression))
					: isIdentifier(key) || isStringLiteralLikeNode(key)
						? key.text
						: undefined;

				if (
					text === undefined ||
					(repeats.has(text) && (yield* opensPattern(name, isPublic)))
				)
					return true;
			}

			return false;
		});

	/** Whether a use of the module can read a member that analysis cannot name. */
	const isOpen = (use: Node): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			const node = outermost(use);
			const { parent } = node;

			if (
				isTypeQueryNode(parent) ||
				isTypeReferenceNode(parent) ||
				isTypeOfExpression(parent) ||
				isExpressionStatement(parent) ||
				(isNewExpression(parent) && parent.expression === node)
			)
				return false;

			if (isAwaitExpression(parent)) return yield* isOpen(parent);

			const access = memberAccess(node);

			if (access !== undefined) {
				if (!repeats.has(access.name)) return continuations.has(access.name);

				const { parent: owner } = access.node;

				return isQualifiedName(access.node)
					? isImportEqualsDeclaration(owner) && !owner.isTypeOnly
					: yield* isOpen(access.node);
			}

			if (isCallExpression(parent)) {
				const callee = unwrap(parent.expression);
				const name = isIdentifier(callee) ? callee.text : memberOfAccess(callee)?.name;

				return name === undefined || !interopPattern.test(name) || (yield* isOpen(parent));
			}

			return (
				!isVariableDeclaration(parent) ||
				(yield* opensPattern(parent.name, isExportedDeclaration(parent)))
			);
		});

	/** Whether a call can load a module by its first argument. */
	const isLoad = (expression: Expression): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			const callee = unwrap(expression);

			// `createRequire(base)("node:module")` calls the loader that a call gives.
			if (callee.kind === SyntaxKind.ImportKeyword || isCallExpression(callee)) return true;

			if (isBinaryExpression(callee)) return yield* isLoad(callee.right);

			const name = isIdentifier(callee) ? callee.text : memberOfAccess(callee)?.name;

			// A computed member can be `getBuiltinModule` too.
			if (name === undefined) return isElementAccessExpression(callee);

			if (name === "require" || name === getter) return true;

			if (!hasOpenLoads || !isIdentifier(callee)) return false;

			const local = yield* find(callee);

			// Analysis does not follow a loader from another module.
			return local?.nodes.some((node) => importOf(node) === undefined) === true;
		});

	const loadsNode = (call: CallExpression) =>
		Effect.gen(function* () {
			const [first] = call.arguments;

			if (first === undefined) return false;

			const value = unwrap(first);
			let isNamed = isNodeSpecifier(value);

			if (isIdentifier(value)) {
				const local = yield* find(value);
				isNamed =
					local !== undefined && (yield* valuesOf(value, local)).some(isNodeSpecifier);
			}

			return isNamed && (yield* isLoad(call.expression));
		});

	return Effect.gen(function* () {
		if (!namesNodeModule(written)) return false;

		if (!isGetterKept(written)) return true;

		for (const specifier of [...nodeModules].flatMap((name) => written.get(name) ?? [])) {
			if (!isNodeSpecifier(specifier)) continue;

			const { parent } = specifier;

			if (hasOpenLoads && isLoose(specifier)) return true;

			if (isExternalModuleReference(parent) && isImportEqualsDeclaration(parent.parent)) {
				if (parent.parent.isTypeOnly) continue;

				if (parent.parent.modifiers !== undefined) return true;

				yield* declare(parent.parent.name);
			}

			if (!isImportDeclaration(parent) || parent.importClause === undefined) continue;

			const { name, namedBindings, phaseModifier } = parent.importClause;

			if (phaseModifier === SyntaxKind.TypeKeyword) continue;

			if (name !== undefined) yield* declare(name);

			if (namedBindings === undefined) continue;

			if (isNamespaceImport(namedBindings)) yield* declare(namedBindings.name);
			else
				for (const element of namedBindings.elements)
					if (
						repeats.has((element.propertyName ?? element.name).text) &&
						!element.isTypeOnly
					)
						yield* declare(element.name);
		}

		for (const call of calls)
			if ((yield* loadsNode(call)) && (yield* isOpen(call))) return true;

		const checked = new Set<Node>();
		let known = -1;

		// A use can give the module another name, also one that an earlier line uses.
		while (known !== checked.size) {
			known = checked.size;

			for (const [text, ids] of names)
				for (const node of written.get(text) ?? []) {
					if (!isIdentifier(node) || checked.has(node)) continue;

					const { parent } = node;

					// These have a binding of their own.
					if (isShorthandPropertyAssignment(parent)) return true;

					if (isExportSpecifier(parent)) {
						if (
							!isReexport(parent) &&
							!isTypeOnlyAlias(parent) &&
							(parent.propertyName ?? parent.name) === node
						)
							return true;

						continue;
					}

					if (
						isImportSpecifier(parent) ||
						isImportClause(parent) ||
						isNamespaceImport(parent) ||
						(isImportEqualsDeclaration(parent) && parent.name === node) ||
						(isBindingElement(parent) && parent.initializer !== node) ||
						(isVariableDeclaration(parent) && parent.name === node)
					)
						continue;

					const local = yield* find(node);

					if (local === undefined || !ids.has(local.id)) continue;

					checked.add(node);

					if (yield* isOpen(node)) return true;
				}
		}

		return false;
	});
};
