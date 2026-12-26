import type { Identifier, Node, SourceFile, StringLiteralLikeNode } from "typescript/ast";
import {
	isCallExpression,
	isElementAccessExpression,
	isIdentifier,
	isPropertyAccessExpression,
	isStringLiteralLikeNode,
	SyntaxKind,
} from "typescript/ast";

import { literalText, unwrap } from "./syntax.ts";

type Call = {
	/** The called function, or the function whose `resolve` is called. */
	readonly callee: Node;
	readonly specifier: StringLiteralLikeNode;
};

type Loads = {
	/** Specifiers of `import()` that the compiler does not list as imports. */
	readonly dynamic: ReadonlyArray<StringLiteralLikeNode>;
	/** Calls of a name `require`, which can be a local function. */
	readonly required: ReadonlyArray<Call & { readonly callee: Identifier }>;
	/** Calls of other functions, which can be loaders under another name. */
	readonly others: ReadonlyArray<Call>;
	/** Names `require` in any other use, such as `const load = require`. */
	readonly passed: ReadonlyArray<Identifier>;
	readonly strings: ReadonlyArray<StringLiteralLikeNode>;
	/** Whether the file mentions `createRequire` or computes what it imports. */
	readonly creates: boolean;
};

/** Finds the calls that can load a module and the places where a loader can come from. */
export const loadsOf = (file: SourceFile): Loads => {
	const listed = new Set<Node>(file.imports);
	const dynamic: Array<StringLiteralLikeNode> = [];
	const required: Array<Loads["required"][number]> = [];
	const others: Array<Call> = [];
	const passed: Array<Identifier> = [];
	const strings: Array<StringLiteralLikeNode> = [];
	const direct = new Set<Node>();
	let creates = false;

	const visit = (node: Node): void => {
		if (isStringLiteralLikeNode(node)) strings.push(node);

		if ((isIdentifier(node) || isStringLiteralLikeNode(node)) && node.text === "createRequire")
			creates = true;

		if (isIdentifier(node) && node.text === "require") {
			const { parent } = node;
			// `require.main` and `require.cache` load nothing.
			const inspected =
				isPropertyAccessExpression(parent) &&
				parent.expression === node &&
				parent.name.text !== "resolve";

			if (!direct.has(node) && !inspected) passed.push(node);
		}

		if (isCallExpression(node)) {
			const target = unwrap(node.expression);
			const resolves =
				(isPropertyAccessExpression(target) && target.name.text === "resolve") ||
				(isElementAccessExpression(target) &&
					literalText(unwrap(target.argumentExpression)) === "resolve");
			const callee =
				resolves &&
				(isPropertyAccessExpression(target) || isElementAccessExpression(target))
					? unwrap(target.expression)
					: target;
			const [argument] = node.arguments;
			const specifier = argument === undefined ? undefined : unwrap(argument);
			const isLiteral = specifier !== undefined && isStringLiteralLikeNode(specifier);

			if (target.kind === SyntaxKind.ImportKeyword) {
				if (!isLiteral) creates = true;
				else if (!listed.has(specifier)) dynamic.push(specifier);
			} else if (isLiteral && isIdentifier(callee) && callee.text === "require") {
				direct.add(callee);
				required.push({ callee, specifier });
			} else if (isLiteral) others.push({ callee, specifier });
		}

		node.forEachChild(visit);
	};

	visit(file);

	return { dynamic, required, others, passed, strings, creates };
};
