import { Effect } from "effect";
import type {
	CallExpression,
	Expression,
	FunctionDeclaration,
	Identifier,
	Node,
} from "typescript/ast";
import {
	isArrowFunction,
	isBinaryExpression,
	isBindingElement,
	isCallExpression,
	isConditionalExpression,
	isFunctionDeclaration,
	isFunctionExpression,
	isIdentifier,
	isImportSpecifier,
	isMetaProperty,
	isPropertyAccessExpression,
	isStringLiteral,
	isVariableDeclaration,
	SyntaxKind,
} from "typescript/ast";

import { calleeOf } from "./loads.ts";
import type { Failure, Reader, Source } from "./reader.ts";
import { ask } from "./reader.ts";
import {
	isAmbient,
	isTypeOnlyAlias,
	literalText,
	memberOfAccess,
	typeKinds,
	unwrap,
} from "./syntax.ts";

/** What a name can stand for. */
type Value = Expression | FunctionDeclaration;

/** What a file itself gives a name. */
type Local = { readonly id: number; readonly nodes: ReadonlyArray<Node> };

const isFunction = (node: Node) =>
	isArrowFunction(node) || isFunctionExpression(node) || isFunctionDeclaration(node);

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

/**
 * Like `ownLoadsOf`, but for a file that the compiler has. It uses the binding of each name at
 * the call, so another scope cannot change the answer. It skips a direct `require` or
 * `import()` of a string, which the compiler resolves.
 */
export const boundLoadsOf = (reader: Reader, source: Source) =>
	Effect.gen(function* () {
		const calls: Array<CallExpression> = [];
		const assigned = new Map<string, Array<{ name: Identifier; value: Expression }>>();
		const locals = new Map<Identifier, Local | undefined>();
		/** How often the file uses a name of a loader other than to load one string. */
		let uses = 0;

		const visit = (node: Node): void => {
			if (
				(isIdentifier(node) || isStringLiteral(node)) &&
				(node.text === "require" || node.text === "createRequire")
			)
				uses++;

			if (isCallExpression(node)) {
				const [first] = node.arguments;
				const callee = calleeOf(unwrap(node.expression));
				const isFixed = first !== undefined && literalText(unwrap(first)) !== undefined;
				calls.push(node);

				if (callee.kind === SyntaxKind.ImportKeyword) uses += isFixed ? 0 : 1;
				else if (isFixed && isIdentifier(callee) && callee.text === "require") uses--;
			} else if (
				isBinaryExpression(node) &&
				node.operatorToken.kind === SyntaxKind.EqualsToken &&
				isIdentifier(node.left)
			) {
				const { left: name, right: value } = node;
				const known = assigned.get(name.text);

				if (known === undefined) assigned.set(name.text, [{ name, value }]);
				else known.push({ name, value });
			}

			node.forEachChild(visit);
		};

		visit(source.file);
		const found = new Set<string>();

		// The syntax decides this, because no search of the text knows every form of a call.
		if (uses === 0) return found;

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

					return isVariableDeclaration(node) &&
						isIdentifier(node.name) &&
						node.initializer !== undefined
						? [unwrap(node.initializer)]
						: [];
				});

				for (const other of assigned.get(name.text) ?? [])
					if ((yield* find(other.name))?.id === id) values.push(unwrap(other.value));

				return values;
			});

		/** Whether a node, or what a name in it stands for, meets a condition. */
		const some = (
			node: Value,
			visited: ReadonlySet<number>,
			test: (
				value: Value,
				local: Local | undefined,
				visited: ReadonlySet<number>,
			) => Effect.Effect<boolean, Failure>,
		): Effect.Effect<boolean, Failure> =>
			Effect.gen(function* () {
				if (!isIdentifier(node)) return yield* test(node, undefined, visited);

				const local = yield* find(node);

				if (yield* test(node, local, visited)) return true;

				if (local === undefined || visited.has(local.id)) return false;

				const next = new Set(visited).add(local.id);

				for (const value of yield* valuesOf(node, local))
					if (yield* some(value, next, test)) return true;

				return false;
			});

		const isModulePath = (value: Value, local: Local | undefined) =>
			Effect.succeed(
				isIdentifier(value)
					? value.text === "__filename" && local === undefined
					: isPropertyAccessExpression(value) &&
							isMetaProperty(value.expression) &&
							(value.name.text === "url" || value.name.text === "filename"),
			);

		const createsLoader = (value: Value, local: Local | undefined) =>
			Effect.succeed(
				!isIdentifier(value) && !isFunctionDeclaration(value)
					? memberOfAccess(value)?.name === "createRequire"
					: local?.nodes.some((node) => {
							if (!isImportSpecifier(node) && !isBindingElement(node)) return false;

							const name = node.propertyName ?? node.name;

							return (
								name !== undefined &&
								(isIdentifier(name) || isStringLiteral(name)) &&
								name.text === "createRequire"
							);
						}) === true,
			);

		/** Whether a function passes its first parameter to a loader of the module. */
		const passesOn = (
			node: Node,
			visited: ReadonlySet<number>,
		): Effect.Effect<boolean, Failure> =>
			Effect.gen(function* () {
				if (!isFunction(node)) return false;

				const name = node.parameters[0]?.name;

				if (name === undefined || !isIdentifier(name)) return false;

				const parameter = yield* find(name);

				for (const call of calls) {
					const [first] = call.arguments;

					if (first === undefined || call.pos < node.pos || call.end > node.end) continue;

					const value = unwrap(first);

					if (
						isIdentifier(value) &&
						value.text === name.text &&
						(yield* find(value))?.id === parameter?.id &&
						(yield* isLoader(call.expression, visited))
					)
						return true;
				}

				return false;
			});

		/** Whether an expression gives a loader that starts at the module. */
		const isLoader = (
			expression: Expression,
			visited: ReadonlySet<number>,
		): Effect.Effect<boolean, Failure> =>
			some(calleeOf(unwrap(expression)), visited, (value, local, seen) =>
				Effect.gen(function* () {
					if (value.kind === SyntaxKind.ImportKeyword) return true;

					if (isIdentifier(value)) return value.text === "require" && local === undefined;

					if (isFunctionDeclaration(value)) return yield* passesOn(value, seen);

					// `(0, require)` gives the last value.
					if (
						isBinaryExpression(value) &&
						value.operatorToken.kind === SyntaxKind.CommaToken
					)
						return yield* isLoader(value.right, seen);

					const access = memberOfAccess(value);

					if (access !== undefined) {
						const target = calleeOf(value);

						// The value of a name can be `require.resolve`.
						if (target !== value) return yield* isLoader(target, seen);

						const object = unwrap(access.object);

						return (
							access.name === "require" &&
							isIdentifier(object) &&
							object.text === "module" &&
							(yield* find(object)) === undefined
						);
					}

					if (!isCallExpression(value)) return yield* passesOn(value, seen);

					const [base] = value.arguments;

					return (
						base !== undefined &&
						(yield* some(unwrap(value.expression), new Set(), createsLoader)) &&
						(yield* some(unwrap(base), new Set(), isModulePath))
					);
				}),
			);

		/** The strings that an expression can give. */
		const stringsOf = (
			expression: Value,
			visited: ReadonlySet<number>,
		): Effect.Effect<ReadonlyArray<string>, Failure> =>
			Effect.gen(function* () {
				if (isFunctionDeclaration(expression)) return [];

				const node = unwrap(expression);
				const text = literalText(node);

				if (text !== undefined) return [text];

				let parts: ReadonlyArray<Value> = [];
				let next = visited;

				if (isConditionalExpression(node)) parts = [node.whenTrue, node.whenFalse];
				else if (isBinaryExpression(node)) {
					const { kind } = node.operatorToken;

					if (kind === SyntaxKind.AmpersandAmpersandToken) parts = [node.right];
					else if (
						kind === SyntaxKind.BarBarToken ||
						kind === SyntaxKind.QuestionQuestionToken
					)
						parts = [node.left, node.right];
				} else if (isIdentifier(node)) {
					const local = yield* find(node);

					if (local === undefined || visited.has(local.id)) return [];

					next = new Set(visited).add(local.id);
					parts = yield* valuesOf(node, local);
				}

				return (yield* Effect.forEach(parts, (part) => stringsOf(part, next))).flat();
			});

		for (const call of calls) {
			const [first] = call.arguments;

			if (first === undefined) continue;

			const callee = calleeOf(unwrap(call.expression));
			const isDirect =
				callee.kind === SyntaxKind.ImportKeyword ||
				(isIdentifier(callee) &&
					callee.text === "require" &&
					(yield* find(callee)) === undefined);

			if (isDirect && literalText(unwrap(first)) !== undefined) continue;

			const strings = yield* stringsOf(first, new Set());

			if (strings.length > 0 && (isDirect || (yield* isLoader(call.expression, new Set()))))
				for (const text of strings) found.add(text);
		}

		return found;
	});
