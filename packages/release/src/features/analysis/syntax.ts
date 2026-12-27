import type {
	BindingName,
	AsExpression,
	Expression,
	Node,
	NonNullExpression,
	ObjectLiteralExpression,
	ParenthesizedExpression,
	QualifiedName,
	SatisfiesExpression,
	SourceFile,
	TypeAssertion,
	VariableStatement,
} from "typescript/ast";
import {
	isArrayLiteralExpression,
	isAsExpression,
	isBinaryExpression,
	isBindingElement,
	isClassDeclaration,
	isComputedPropertyName,
	isDeleteExpression,
	isElementAccessExpression,
	isEnumDeclaration,
	isExportAssignment,
	isExportDeclaration,
	isExportSpecifier,
	isExternalModuleReference,
	isForInStatement,
	isForOfStatement,
	isFunctionDeclaration,
	isIdentifier,
	isImportClause,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isImportSpecifier,
	isLiteralTypeNode,
	isModuleDeclaration,
	isNamespaceExport,
	isNamespaceImport,
	isNonNullExpression,
	isNoSubstitutionTemplateLiteral,
	isObjectLiteralExpression,
	isParenthesizedExpression,
	isPostfixUnaryExpression,
	isPrefixUnaryExpression,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isQualifiedName,
	isSatisfiesExpression,
	isShorthandPropertyAssignment,
	isSpreadAssignment,
	isSpreadElement,
	isStringLiteral,
	isTypeAssertion,
	isVariableDeclaration,
	isVariableStatement,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";

import type { Location } from "./contract.ts";

/**
 * Whether a specifier names a path from the module that contains it. Windows also takes a
 * backslash, and analysis does not know which system runs the module.
 */
export const isRelative = (specifier: string) => /^\.{1,2}(?:[\\/]|$)/.test(specifier);

export const withoutByteOrderMark = (text: string) =>
	text.startsWith("\uFEFF") ? text.slice(1) : text;

/** Whether it starts at the root of a disk, as a path or as a URL. */
export const isAbsolute = (specifier: string) => /^(?:[\\/]|[A-Za-z]:[\\/]|file:)/i.test(specifier);

/** Capital letters make it a source file, also for the compiler. */
export const isDeclarationFile = (path: string) => /\.d\.[cm]?ts$/.test(path);

export const typeKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.InterfaceDeclaration,
	SyntaxKind.TypeAliasDeclaration,
]);

/** Whether an import or a re-export passes on only a type. */
export const isTypeOnlyAlias = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (
			(isImportSpecifier(current) ||
				isImportEqualsDeclaration(current) ||
				isExportSpecifier(current) ||
				isExportDeclaration(current)) &&
			current.isTypeOnly
		)
			return true;

		if (isImportClause(current) && current.phaseModifier === SyntaxKind.TypeKeyword)
			return true;
	}

	return false;
};

/** Whether an import disappears before the program runs. */
export const isErasedImport = ({ parent }: Node) =>
	isLiteralTypeNode(parent) ||
	(isImportDeclaration(parent) &&
		parent.importClause?.phaseModifier === SyntaxKind.TypeKeyword) ||
	(isExportDeclaration(parent) && parent.isTypeOnly) ||
	(isExternalModuleReference(parent) &&
		isImportEqualsDeclaration(parent.parent) &&
		parent.parent.isTypeOnly);

/** Whether `declare` describes a value that another program must supply. */
export const isAmbient = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (
			(isVariableStatement(current) ||
				isFunctionDeclaration(current) ||
				isClassDeclaration(current) ||
				isEnumDeclaration(current) ||
				isModuleDeclaration(current)) &&
			current.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword) === true
		)
			return true;
	}

	return false;
};

/** Whether a node only wraps an expression and keeps its value. */
const isWrapper = (
	node: Node,
): node is
	| AsExpression
	| NonNullExpression
	| ParenthesizedExpression
	| SatisfiesExpression
	| TypeAssertion =>
	isParenthesizedExpression(node) ||
	isSatisfiesExpression(node) ||
	isAsExpression(node) ||
	isTypeAssertion(node) ||
	isNonNullExpression(node);

export const unwrap = (node: Expression): Expression => {
	let current = node;

	while (isWrapper(current)) current = current.expression;

	return current;
};

/** The outermost node that still has the value of `node`. */
export const wrapped = (node: Node): Node => {
	let current = node;

	while (isWrapper(current.parent) && current.parent.expression === current)
		current = current.parent;

	return current;
};

type MemberAccess = { readonly node: Expression | QualifiedName; readonly name: string };

/** The member that code reads from `object` under a fixed name. */
export const memberAccess = (object: Node): MemberAccess | undefined => {
	const target = wrapped(object);
	const { parent } = target;

	if (isPropertyAccessExpression(parent) && parent.expression === target)
		return { node: parent, name: parent.name.text };

	if (isQualifiedName(parent) && parent.left === target)
		return { node: parent, name: parent.right.text };

	if (!isElementAccessExpression(parent) || parent.expression !== target) return undefined;

	const name = literalText(unwrap(parent.argumentExpression));

	return name === undefined ? undefined : { node: parent, name };
};

/** The object and the fixed name that a member access reads. */
export const memberOfAccess = (node: Expression) => {
	if (isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text };

	if (!isElementAccessExpression(node)) return undefined;

	const name = literalText(unwrap(node.argumentExpression));

	return name === undefined ? undefined : { object: node.expression, name };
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

/** Whether an export takes its name from another module, and not from this file. */
export const isReexport = (node: Node) => {
	const declaration = node.parent.parent;

	return isExportDeclaration(declaration) && declaration.moduleSpecifier !== undefined;
};

/** The specifier of the import that a declaration belongs to. */
export const importOf = (node: Node) => {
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

/** The outermost expression that still gives `node`, as in `(0, node)`. */
export const outermost = (node: Node) => {
	let current = wrapped(node);

	while (
		isBinaryExpression(current.parent) &&
		current.parent.operatorToken.kind === SyntaxKind.CommaToken &&
		current.parent.right === current
	)
		current = wrapped(current.parent);

	return current;
};

/** Whether an `export` statement declares a name, also in a pattern. */
export const isExportedDeclaration = (node: Node) => {
	let current = node;

	while (isBindingElement(current)) current = current.parent.parent;

	const statement = isVariableDeclaration(current) ? current.parent.parent : undefined;

	return statement !== undefined && isVariableStatement(statement) && isExported(statement);
};

const isAssignment = (node: Node, target: Node) =>
	isBinaryExpression(node) &&
	node.left === target &&
	node.operatorToken.kind >= SyntaxKind.FirstAssignment &&
	node.operatorToken.kind <= SyntaxKind.LastAssignment;

/** Whether code gives a new value to an expression, also through a pattern around it. */
export const isWriteTarget = (node: Node): boolean => {
	const target = wrapped(node);
	const { parent } = target;

	if (
		isAssignment(parent, target) ||
		((isForOfStatement(parent) || isForInStatement(parent)) && parent.initializer === target) ||
		((isPrefixUnaryExpression(parent) || isPostfixUnaryExpression(parent)) &&
			(parent.operator === SyntaxKind.PlusPlusToken ||
				parent.operator === SyntaxKind.MinusMinusToken)) ||
		isDeleteExpression(parent)
	)
		return true;

	return (
		(isObjectLiteralExpression(parent) ||
			isArrayLiteralExpression(parent) ||
			isSpreadAssignment(parent) ||
			isSpreadElement(parent) ||
			isShorthandPropertyAssignment(parent) ||
			(isPropertyAssignment(parent) && parent.initializer === target)) &&
		isWriteTarget(parent)
	);
};
