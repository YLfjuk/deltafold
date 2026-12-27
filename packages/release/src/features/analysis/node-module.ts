import { Effect } from "effect";
import type { BindingName, CallExpression, Expression, Identifier, Node } from "typescript/ast";
import {
	isAwaitExpression,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isCaseClause,
	isComputedPropertyName,
	isElementAccessExpression,
	isExportDeclaration,
	isExportSpecifier,
	isExpressionStatement,
	isExternalModuleReference,
	isIdentifier,
	isImportClause,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isImportSpecifier,
	isLiteralTypeNode,
	isNamespaceImport,
	isObjectBindingPattern,
	isPropertyAccessExpression,
	isQualifiedName,
	isShorthandPropertyAssignment,
	isStringLiteralLikeNode,
	isTypeOfExpression,
	isTypeQueryNode,
	isTypeReferenceNode,
	isVariableDeclaration,
	SyntaxKind,
} from "typescript/ast";

import type { Bindings } from "./bindings.ts";
import { harmlessMembers } from "./node-members.ts";
import type { Failure } from "./reader.ts";
import {
	importOf,
	isExportedDeclaration,
	isReexport,
	isTypeOnlyAlias,
	isWriteTarget,
	literalText,
	memberAccess,
	memberOfAccess,
	outermost,
	unwrap,
	wrapped,
} from "./syntax.ts";

export const nodeModules: ReadonlySet<string> = new Set(["module", "node:module"]);
export const urlModules: ReadonlySet<string> = new Set(["url", "node:url"]);
const processModules: ReadonlySet<string> = new Set(["process", "node:process"]);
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

/** Whether a file reads `module.constructor`, which is the module too. */
const namesConstructor = (written: Written) =>
	(written.get("constructor") ?? []).some(({ parent }) => {
		const object = isPropertyAccessExpression(parent) || isElementAccessExpression(parent);

		return object && isIdentifier(parent.expression) && parent.expression.text === "module";
	});

/** Whether a file has a string with the name of the module, or its own way to the module. */
export const namesNodeModule = (written: Written) =>
	[...nodeModules].some((name) => written.get(name)?.some(isNodeSpecifier) === true) ||
	namesConstructor(written);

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

type Kind = {
	readonly specifiers: ReadonlySet<string>;
	/** Members of the module that hold the module again. */
	readonly repeats: ReadonlySet<string>;
	/** Whether code can read a member without getting what the file must not have. */
	readonly isHarmless: (member: string) => boolean;
};

/**
 * Whether a file can do more with a module of Node than read fixed members of it. `isLoad` says
 * whether a call can give the module.
 */
const opensModule = (
	{ isHarmless, repeats, specifiers }: Kind,
	calls: ReadonlyArray<CallExpression>,
	{ find }: Bindings,
	written: Written,
	isLoad: (call: CallExpression) => boolean,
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
					(repeats.has(text) ? yield* opensPattern(name, isPublic) : !isHarmless(text))
				)
					return true;
			}

			return false;
		});

	/** Whether a use of the module can do more than read a member that analysis can name. */
	const isOpen = (use: Node): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			const node = outermost(use);
			const { parent } = node;

			if (
				isTypeQueryNode(parent) ||
				isTypeReferenceNode(parent) ||
				isTypeOfExpression(parent) ||
				isExpressionStatement(parent)
			)
				return false;

			if (isAwaitExpression(parent)) return yield* isOpen(parent);

			const access = memberAccess(node);

			if (access !== undefined) {
				const { parent: owner } = access.node;

				// Another name in a type gives no value.
				if (isQualifiedName(access.node) && !isImportEqualsDeclaration(owner)) return false;

				if (isWriteTarget(access.node)) return true;

				if (!repeats.has(access.name)) return !isHarmless(access.name);

				return isQualifiedName(access.node) || (yield* isOpen(access.node));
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

	return Effect.gen(function* () {
		for (const specifier of [...specifiers].flatMap((name) => written.get(name) ?? [])) {
			const { parent } = specifier;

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

		for (const call of calls) if (isLoad(call) && (yield* isOpen(call))) return true;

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

/** The last value of `(0, value)`. */
const lastOf = (expression: Expression): Expression => {
	const node = unwrap(expression);

	return isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.CommaToken
		? lastOf(node.right)
		: node;
};

/** Whether a call loads one of these modules by a name for a loader. */
const loads = (
	{ arguments: [first], expression }: CallExpression,
	specifiers: ReadonlySet<string>,
) => {
	const callee = lastOf(expression);
	const name = isIdentifier(callee) ? callee.text : memberOfAccess(callee)?.name;

	return (
		first !== undefined &&
		specifiers.has(literalText(unwrap(first)) ?? "") &&
		(callee.kind === SyntaxKind.ImportKeyword || name === "require" || name === getter)
	);
};

/** Whether a file can change a function of `node:url`, or pass the module to other code. */
export const opensUrlModule = (
	calls: ReadonlyArray<CallExpression>,
	bindings: Bindings,
	written: Written,
) =>
	opensModule(
		{
			specifiers: urlModules,
			repeats: new Set(["default"]),
			isHarmless: (member) => !continuations.has(member),
		},
		calls,
		bindings,
		written,
		(call) => loads(call, urlModules),
	);

/**
 * Whether a file can read a member of `node:module` that analysis cannot name, which could be
 * `createRequire`. The file proves the opposite when each string with the name of the module is
 * in an import, a load, or a comparison, and when it only reads harmless members of the module.
 * `hasOpenLoads` says whether it uses a loader for anything but one string. Without that, the
 * string can also be an ordinary word.
 */
export const opensNodeModule = (
	calls: ReadonlyArray<CallExpression>,
	bindings: Bindings,
	written: Written,
	hasOpenLoads: boolean,
) =>
	Effect.gen(function* () {
		if (!namesNodeModule(written)) return false;

		if (namesConstructor(written) || !isGetterKept(written)) return true;

		/** Calls of another function than a known loader that get the name of the module. */
		const others = new Set<Node>();

		if (hasOpenLoads || written.has(getter))
			for (const specifier of [...nodeModules].flatMap((name) => written.get(name) ?? [])) {
				const value = wrapped(specifier);
				const { parent } = value;

				if (
					!isNodeSpecifier(specifier) ||
					isImportDeclaration(parent) ||
					isExportDeclaration(parent) ||
					isExternalModuleReference(parent) ||
					isLiteralTypeNode(parent) ||
					isCaseClause(parent) ||
					(isBinaryExpression(parent) && comparisons.has(parent.operatorToken.kind))
				)
					continue;

				if (!isCallExpression(parent) || parent.arguments[0] !== value) return true;

				if (loads(parent, nodeModules)) continue;

				const callee = lastOf(parent.expression);

				if (isIdentifier(callee)) {
					const local = yield* bindings.find(callee);

					// Analysis does not follow a loader from another module.
					if (local?.nodes.some((node) => importOf(node) === undefined) === true)
						return true;
				} else others.add(parent);
			}

		return yield* opensModule(
			{
				specifiers: nodeModules,
				repeats: new Set(["default", "Module"]),
				isHarmless: (member) => member === "createRequire" || harmlessMembers.has(member),
			},
			calls,
			bindings,
			written,
			(call) => loads(call, nodeModules) || others.has(call),
		);
	});
