import { Effect } from "effect";
import type { CallExpression, Expression, Node } from "typescript/ast";
import {
	isArrayLiteralExpression,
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
	isParameterDeclaration,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isShorthandPropertyAssignment,
	isStringLiteral,
	isTemplateExpression,
	isVariableDeclaration,
	SyntaxKind,
} from "typescript/ast";

import type { Local, Value } from "./bindings.ts";
import { isRead, makeBindings } from "./bindings.ts";
import { makeCreatedLoaders } from "./created-loaders.ts";
import { calleeOf } from "./loads.ts";
import type { OwnLoads } from "./own-loads.ts";
import { ownPaths } from "./own-loads.ts";
import type { Failure, Reader, Source } from "./reader.ts";
import { literalText, memberOfAccess, unwrap } from "./syntax.ts";

const isFunction = (node: Node) =>
	isArrowFunction(node) || isFunctionExpression(node) || isFunctionDeclaration(node);

/** Whether `boundLoadsOf` reads each value of a parameter at the calls of its function. */
const isPassedOn = (node: Node) =>
	isParameterDeclaration(node) &&
	isFunction(node.parent) &&
	node.parent.parameters[0] === node &&
	(isFunctionDeclaration(node.parent) || isVariableDeclaration(node.parent.parent));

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

/**
 * Like `ownLoadsOf`, but for a file that the compiler has. It uses the binding of each name at
 * the call, so another scope cannot change the answer. It skips a direct `require` or
 * `import()` of a string, which the compiler resolves.
 */
export const boundLoadsOf = (reader: Reader, source: Source) =>
	Effect.gen(function* () {
		const calls: Array<CallExpression> = [];
		/** How often the file uses a name of a loader other than to load one string. */
		let uses = 0;

		/** Values that the file puts where another function can call them. */
		const handed: Array<Expression> = [];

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

				handed.push(...node.arguments);
			}
			// `{ load: require }` hides what the loader gets, as `paths.map(require)` does.
			else if (isShorthandPropertyAssignment(node) && isIdentifier(node.name))
				handed.push(node.name);
			else if (isPropertyAssignment(node)) handed.push(node.initializer);
			// So does `require.bind(null)`.
			else if (
				isPropertyAccessExpression(node) &&
				["apply", "bind", "call"].includes(node.name.text)
			)
				handed.push(node.expression);
			else if (isArrayLiteralExpression(node)) handed.push(...node.elements);

			node.forEachChild(visit);
		};

		visit(source.file);
		const names = new Set<string>();
		let isPartial = false;

		// The syntax decides this, because no search of the text knows every form of a call.
		if (uses === 0) return { names, isPartial } satisfies OwnLoads;

		const bindings = makeBindings(reader, source);
		const { find, valuesOf } = bindings;
		const { converts } = makeCreatedLoaders(reader, source, bindings);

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

		const isModulePath = (
			value: Value,
			local: Local | undefined,
		): Effect.Effect<boolean, Failure> =>
			Effect.gen(function* () {
				if (isIdentifier(value)) return value.text === "__filename" && local === undefined;

				if (isCallExpression(value)) {
					const [first] = value.arguments;

					return (
						first !== undefined &&
						(yield* converts(unwrap(value.expression))) &&
						(yield* some(unwrap(first), new Set(), isModulePath))
					);
				}

				return (
					isPropertyAccessExpression(value) &&
					isMetaProperty(value.expression) &&
					(value.name.text === "url" || value.name.text === "filename")
				);
			});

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

		/**
		 * The strings that an expression can give. It gives `undefined` for a value that it
		 * cannot read, and nothing for a path that the module computes from parts.
		 */
		const stringsOf = (
			expression: Value,
			visited: ReadonlySet<number>,
		): Effect.Effect<ReadonlyArray<string | undefined>, Failure> =>
			Effect.gen(function* () {
				if (isFunctionDeclaration(expression)) return [undefined];

				const node = unwrap(expression);
				const text = literalText(node);

				if (text !== undefined) return [text];

				if (isTemplateExpression(node)) return [];

				let parts: ReadonlyArray<Value> = [];
				let next = visited;
				let isOpen = false;

				if (isConditionalExpression(node)) parts = [node.whenTrue, node.whenFalse];
				else if (isBinaryExpression(node)) {
					const { kind } = node.operatorToken;

					if (kind === SyntaxKind.PlusToken) return [];

					if (kind === SyntaxKind.AmpersandAmpersandToken) parts = [node.right];
					else if (
						kind === SyntaxKind.BarBarToken ||
						kind === SyntaxKind.QuestionQuestionToken
					)
						parts = [node.left, node.right];
				} else if (isIdentifier(node)) {
					const local = yield* find(node);

					if (local === undefined) return ownPaths.has(node.text) ? [] : [undefined];

					if (visited.has(local.id)) return [];

					next = new Set(visited).add(local.id);
					parts = yield* valuesOf(node, local);
					isOpen = !local.nodes.every(isRead);
				}

				const strings = (yield* Effect.forEach(parts, (part) =>
					stringsOf(part, next),
				)).flat();

				return isOpen || parts.length === 0 ? [...strings, undefined] : strings;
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

			const value = unwrap(first);
			const local = isIdentifier(value) ? yield* find(value) : undefined;
			// The calls of a wrapper give its parameter, and the wrapper can assign other values.
			const strings =
				isIdentifier(value) && local?.nodes.some(isPassedOn) === true
					? (yield* Effect.forEach(yield* valuesOf(value, local), (other) =>
							stringsOf(other, new Set([local.id])),
						)).flat()
					: yield* stringsOf(value, new Set());

			if (
				strings.length === 0 ||
				!(isDirect || (yield* isLoader(call.expression, new Set())))
			)
				continue;

			for (const text of strings)
				if (text === undefined) isPartial = true;
				else names.add(text);
		}

		for (const value of handed)
			if (!isPartial && (yield* isLoader(value, new Set()))) isPartial = true;

		return { names, isPartial } satisfies OwnLoads;
	});
