import { Effect } from "effect";
import type { Expression, FunctionDeclaration, Identifier, Node } from "typescript/ast";
import {
	isBinaryExpression,
	isElementAccessExpression,
	isForInStatement,
	isForOfStatement,
	isFunctionDeclaration,
	isIdentifier,
	isParameterDeclaration,
	isPropertyAccessExpression,
	isVariableDeclaration,
	isVariableDeclarationList,
	SyntaxKind,
} from "typescript/ast";

import type { Reader, Source } from "./reader.ts";
import { ask } from "./reader.ts";
import { isAmbient, isTypeOnlyAlias, typeKinds, unwrap } from "./syntax.ts";

/** What a name can stand for. */
export type Value = Expression | FunctionDeclaration;

/** What a file itself gives a name. */
export type Local = { readonly id: number; readonly nodes: ReadonlyArray<Node> };

/** Assignments that can give a name the value on the right. */
const assignments: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.EqualsToken,
	SyntaxKind.BarBarEqualsToken,
	SyntaxKind.AmpersandAmpersandEqualsToken,
	SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Whether a declaration shows each value of its name, apart from later assignments. */
export const isRead = (node: Node) =>
	isFunctionDeclaration(node) ||
	(isVariableDeclaration(node) &&
		isIdentifier(node.name) &&
		isVariableDeclarationList(node.parent) &&
		!isForOfStatement(node.parent.parent) &&
		!isForInStatement(node.parent.parent));

/**
 * Finds what the file itself gives a name. It gives `undefined` for a global name, also when
 * the file only declares its type.
 */
export const localOf = (reader: Reader, source: Source, name: Identifier) =>
	Effect.gen(function* () {
		const symbol = yield* reader.symbolAt(source, name);
		const nodes: Array<Node> = [];

		for (const handle of symbol?.declarations ?? []) {
			if (
				handle.path !== source.file.path ||
				handle.kind === SyntaxKind.SourceFile ||
				handle.kind === SyntaxKind.ExportSpecifier ||
				typeKinds.has(handle.kind)
			)
				continue;

			const node = yield* ask(() => handle.resolve(source.project));

			if (node !== undefined && !isAmbient(node) && !isTypeOnlyAlias(node)) nodes.push(node);
		}

		return symbol === undefined || nodes.length === 0
			? undefined
			: ({ id: symbol.id, nodes } satisfies Local);
	});

/** Finds what the names of a file stand for, by the binding of each use. */
export const makeBindings = (reader: Reader, source: Source) => {
	const assigned = new Map<string, Array<{ name: Identifier; value: Expression }>>();
	const locals = new Map<Identifier, Local | undefined>();
	/** Names that code joins more text to with `+=`. */
	const joined = new Map<string, Array<Identifier>>();

	const assign = (target: Node, value: Expression): void => {
		if (isIdentifier(target)) {
			const known = assigned.get(target.text);

			if (known === undefined) assigned.set(target.text, [{ name: target, value }]);
			else known.push({ name: target, value });
		} else if (!isPropertyAccessExpression(target) && !isElementAccessExpression(target))
			target.forEachChild((child) => {
				assign(child, value);
			});
	};

	const visit = (node: Node): void => {
		if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.PlusEqualsToken) {
			const left = unwrap(node.left);

			if (isIdentifier(left)) joined.set(left.text, [...(joined.get(left.text) ?? []), left]);
		}

		if (isBinaryExpression(node) && assignments.has(node.operatorToken.kind)) {
			const left = unwrap(node.left);
			// Several names on the left get values that analysis does not read.
			assign(left, isIdentifier(left) ? node.right : left);
		} else if (
			(isForOfStatement(node) || isForInStatement(node)) &&
			!isVariableDeclarationList(node.initializer)
		)
			assign(node.initializer, node.expression);

		node.forEachChild(visit);
	};

	visit(source.file);

	const find = (name: Identifier) =>
		Effect.gen(function* () {
			if (locals.has(name)) return locals.get(name);

			const local = yield* localOf(reader, source, name);
			locals.set(name, local);

			return local;
		});

	/** The expressions and functions that a name can stand for. */
	const valuesOf = (name: Identifier, { id, nodes }: Local) =>
		Effect.gen(function* () {
			const values = nodes.flatMap((node): ReadonlyArray<Value> => {
				if (isFunctionDeclaration(node)) return [node];

				return (isVariableDeclaration(node) || isParameterDeclaration(node)) &&
					isIdentifier(node.name) &&
					node.initializer !== undefined
					? [unwrap(node.initializer)]
					: [];
			});

			for (const other of assigned.get(name.text) ?? [])
				if ((yield* find(other.name))?.id === id) values.push(unwrap(other.value));

			return values;
		});

	/** Whether code joins more text to a name. */
	const isJoined = (name: Identifier, { id }: Local) =>
		Effect.gen(function* () {
			for (const other of joined.get(name.text) ?? [])
				if ((yield* find(other))?.id === id) return true;

			return false;
		});

	return { find, isJoined, valuesOf };
};

export type Bindings = ReturnType<typeof makeBindings>;
