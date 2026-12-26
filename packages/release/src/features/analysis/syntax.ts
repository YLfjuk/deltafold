import type {
	BindingName,
	Expression,
	ObjectLiteralExpression,
	SourceFile,
	VariableStatement,
} from "typescript/ast";
import {
	isArrayLiteralExpression,
	isAsExpression,
	isBindingElement,
	isClassDeclaration,
	isComputedPropertyName,
	isEnumDeclaration,
	isExportAssignment,
	isExportDeclaration,
	isFunctionDeclaration,
	isIdentifier,
	isImportDeclaration,
	isModuleDeclaration,
	isNamespaceExport,
	isNamespaceImport,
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

/** The names that a declaration or its destructuring pattern binds. */
const boundNames = (name: BindingName): ReadonlyArray<string> => {
	if (isIdentifier(name)) return [name.text];

	return name.elements.flatMap((element) =>
		isBindingElement(element) && element.name !== undefined ? boundNames(element.name) : [],
	);
};

const repeats = (names: ReadonlyArray<string>) =>
	names.filter((name, index) => names.indexOf(name) !== index);

/**
 * The names that a module binds or exports more than once. The compiler picks one of the
 * declarations and reports the others only when it checks types.
 */
export const repeatedNames = (file: SourceFile): ReadonlySet<string> => {
	const locals: Array<string> = [];
	const exported: Array<string> = [];
	// Overloads and merged namespaces repeat a name on purpose.
	const merging = new Set<string>();

	for (const statement of file.statements) {
		if (isImportDeclaration(statement)) {
			const { name, namedBindings } = statement.importClause ?? {};

			if (name !== undefined) locals.push(name.text);

			if (namedBindings === undefined) continue;

			if (isNamespaceImport(namedBindings)) locals.push(namedBindings.name.text);
			else locals.push(...namedBindings.elements.map((element) => element.name.text));
		} else if (isVariableStatement(statement)) {
			const names = statement.declarationList.declarations.flatMap(({ name }) =>
				boundNames(name),
			);
			locals.push(...names);

			if (isExported(statement)) exported.push(...names);
		} else if (isExportDeclaration(statement) && statement.exportClause !== undefined) {
			const { exportClause } = statement;

			if (isNamespaceExport(exportClause)) exported.push(exportClause.name.text);
			else exported.push(...exportClause.elements.map(({ name }) => name.text));
		} else if (isExportAssignment(statement)) {
			exported.push("default");
		} else if (
			(isFunctionDeclaration(statement) ||
				isClassDeclaration(statement) ||
				isEnumDeclaration(statement) ||
				isModuleDeclaration(statement)) &&
			statement.name !== undefined
		) {
			merging.add(statement.name.text);
		}
	}

	return new Set([...repeats([...locals, ...merging]), ...repeats(exported)]);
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
