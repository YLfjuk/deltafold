import type {
	Expression,
	ObjectLiteralExpression,
	SourceFile,
	VariableStatement,
} from "typescript/ast";
import {
	isArrayLiteralExpression,
	isAsExpression,
	isComputedPropertyName,
	isIdentifier,
	isNoSubstitutionTemplateLiteral,
	isParenthesizedExpression,
	isPropertyAssignment,
	isSatisfiesExpression,
	isShorthandPropertyAssignment,
	isSpreadAssignment,
	isSpreadElement,
	isStringLiteral,
	isVariableStatement,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";

import type { Location } from "./contract.ts";

export const unwrap = (node: Expression): Expression => {
	let current = node;

	while (
		isParenthesizedExpression(current) ||
		isSatisfiesExpression(current) ||
		isAsExpression(current)
	)
		current = current.expression;

	return current;
};

export const isExported = (statement: VariableStatement) =>
	statement.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword) === true;

/** The only declaration of a `const` statement that declares one plain name. */
export const soleConstant = (statement: VariableStatement) => {
	const { declarations, flags } = statement.declarationList;
	const [declaration, ...others] = declarations;

	if (declaration === undefined || others.length > 0 || (flags & NodeFlags.Const) === 0)
		return undefined;

	return isIdentifier(declaration.name) && declaration.initializer !== undefined
		? { name: declaration.name.text, initializer: declaration.initializer }
		: undefined;
};

/** The names that top-level variable statements declare more than once. */
export const repeatedNames = (file: SourceFile): ReadonlySet<string> => {
	const seen = new Set<string>();
	const repeated = new Set<string>();

	for (const statement of file.statements) {
		if (!isVariableStatement(statement)) continue;

		for (const { name } of statement.declarationList.declarations) {
			if (!isIdentifier(name)) continue;

			if (seen.has(name.text)) repeated.add(name.text);

			seen.add(name.text);
		}
	}

	return repeated;
};

export const literalText = (node: Expression) =>
	isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;

type Property = Expression | "missing" | "ambiguous";

/** The value an object literal gives a property. A later assignment replaces earlier ones. */
export const propertyOf = (object: ObjectLiteralExpression, name: string): Property => {
	let found: Property = "missing";

	for (const property of object.properties) {
		if (isSpreadAssignment(property) || property.name === undefined) {
			found = "ambiguous";
			continue;
		}

		if (isComputedPropertyName(property.name)) {
			found = "ambiguous";
			continue;
		}

		const { name: key } = property;
		const matches =
			(isIdentifier(key) || isStringLiteral(key) || isNoSubstitutionTemplateLiteral(key)) &&
			key.text === name;

		if (!matches) continue;

		if (isPropertyAssignment(property)) found = property.initializer;
		else if (isShorthandPropertyAssignment(property)) found = property.name;
		else found = "ambiguous";
	}

	return found;
};

export const arrayElements = (property: Property) => {
	if (typeof property === "string") return undefined;

	const array = unwrap(property);

	return isArrayLiteralExpression(array) && !array.elements.some(isSpreadElement)
		? array.elements
		: undefined;
};

export const spanOf = (
	file: SourceFile,
	start: number,
	end: number,
): NonNullable<Location["span"]> => {
	const at = (position: number) => {
		const { line, character } = file.getLineAndCharacterOfPosition(position);

		return { line: line + 1, column: character + 1 };
	};

	return { start: at(start), end: at(end) };
};
