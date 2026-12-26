import type {
	Expression,
	Identifier,
	Node,
	SourceFile,
	StringLiteralLikeNode,
} from "typescript/ast";
import {
	isCallExpression,
	isElementAccessExpression,
	isIdentifier,
	isPropertyAccessExpression,
	isStringLiteralLikeNode,
	SyntaxKind,
} from "typescript/ast";

import { literalText, unwrap } from "./syntax.ts";

type Loads = {
	/** Specifiers of `import()` that the compiler does not list as imports. */
	readonly dynamic: ReadonlyArray<StringLiteralLikeNode>;
	/** Calls of a name `require` or its `resolve`. The name can be a local function. */
	readonly required: ReadonlyArray<{
		readonly callee: Identifier;
		readonly specifier: StringLiteralLikeNode;
	}>;
};

/** The function that a call runs. For `require.resolve`, that is `require`. */
export const calleeOf = (target: Expression) => {
	const isResolve =
		(isPropertyAccessExpression(target) && target.name.text === "resolve") ||
		(isElementAccessExpression(target) &&
			literalText(unwrap(target.argumentExpression)) === "resolve");

	return isResolve && (isPropertyAccessExpression(target) || isElementAccessExpression(target))
		? unwrap(target.expression)
		: target;
};

/** Finds the calls that load a module and that the compiler can skip. */
export const loadsOf = (file: SourceFile): Loads => {
	const listed = new Set<Node>(file.imports);
	const dynamic: Array<StringLiteralLikeNode> = [];
	const required: Array<Loads["required"][number]> = [];

	const visit = (node: Node): void => {
		if (isCallExpression(node)) {
			const target = unwrap(node.expression);
			const callee = calleeOf(target);
			const [argument] = node.arguments;
			const specifier = argument === undefined ? undefined : unwrap(argument);

			if (specifier !== undefined && isStringLiteralLikeNode(specifier)) {
				if (target.kind === SyntaxKind.ImportKeyword) {
					if (!listed.has(specifier)) dynamic.push(specifier);
				} else if (isIdentifier(callee) && callee.text === "require")
					required.push({ callee, specifier });
			}
		}

		node.forEachChild(visit);
	};

	visit(file);

	return { dynamic, required };
};
