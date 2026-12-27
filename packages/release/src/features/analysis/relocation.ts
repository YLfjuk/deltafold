import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node } from "typescript/ast";
import {
	isBindingElement,
	isCallExpression,
	isExpressionWithTypeArguments,
	isIdentifier,
	isImportDeclaration,
	isImportTypeNode,
	isMetaProperty,
	isNamespaceImport,
	isPropertyAccessExpression,
	isQualifiedName,
	isStringLiteral,
	isTypeNode,
	SyntaxKind,
} from "typescript/ast";

import type { Context } from "./context.ts";
import type { Import } from "./contract.ts";
import type { Broken } from "./graph.ts";
import type { Source } from "./reader.ts";
import { ask } from "./reader.ts";
import { isErasedImport, isRelative } from "./syntax.ts";

type Name = Import["names"][number];
type ImportStatement = {
	readonly specifier: string;
	readonly node: Node;
	readonly attributes: string | undefined;
};
type Imported = { readonly statement: ImportStatement; readonly name: Name };

type Relocation = {
	readonly imports: ReadonlyArray<Import>;
	readonly globals: ReadonlyArray<string>;
};

const brokenMessage = (specifier: string, broken: Broken) => {
	if (broken.kind === "removable")
		return `"${specifier}" needs ${broken.path}, which ${broken.from} can load and a release can remove.`;

	if (broken.kind === "unknown")
		return `"${specifier}" needs "${broken.specifier}" in ${broken.from}, but analysis cannot find the file that it loads. If a build creates the file, build that package first.`;

	return `"${specifier}" needs ${broken.from}, which can give createRequire another location than its own, so analysis cannot tell what it loads. Import the file directly there, or use createRequire(import.meta.url) with paths from that module.`;
};

/** The names a file imports, by local name. */
export const importsOf = ({ file }: Source): ReadonlyMap<string, Imported> => {
	const found = new Map<string, Imported>();

	for (const node of file.statements) {
		if (!isImportDeclaration(node) || !isStringLiteral(node.moduleSpecifier)) continue;

		const clause = node.importClause;
		const statement = {
			specifier: node.moduleSpecifier.text,
			node: node.moduleSpecifier,
			attributes: node.attributes?.getText(file),
		};
		const typeOnly = clause?.phaseModifier === SyntaxKind.TypeKeyword;
		const add = (local: string, imported: string, type = typeOnly) =>
			found.set(local, { statement, name: { imported, local, typeOnly: type } });

		if (clause?.name !== undefined) add(clause.name.text, "default");

		const bindings = clause?.namedBindings;

		if (bindings === undefined) continue;

		if (isNamespaceImport(bindings)) {
			add(bindings.name.text, "*");
			continue;
		}

		for (const element of bindings.elements) {
			add(
				element.name.text,
				(element.propertyName ?? element.name).text,
				typeOnly || element.isTypeOnly,
			);
		}
	}

	return found;
};

/** Names of members, which say nothing about the module's own bindings. */
const isMemberName = (node: Identifier) => {
	const { parent } = node;

	return (
		(isPropertyAccessExpression(parent) && parent.name === node) ||
		(isQualifiedName(parent) && parent.right === node) ||
		(isBindingElement(parent) && parent.propertyName === node)
	);
};

/** Names that CommonJS gives each module. */
const commonJsNames = new Set(["__dirname", "__filename", "exports", "module", "require"]);

const isConstAssertion = (node: Identifier) =>
	node.text === "const" && node.parent.kind === SyntaxKind.TypeReference;

/**
 * Finds what `node` needs from its module, so its text can move to another module
 * unchanged. It reports every reason why the text cannot move and then gives `undefined`.
 */
export const relocate = (context: Context, source: Source, node: Node) =>
	Effect.gen(function* () {
		const { areas, graph, reader } = context;
		const { file, project } = source;
		let movable = true;
		const report: Context["report"] = (...issue) => {
			movable = false;
			context.report(...issue);
		};
		const references: Array<Identifier> = [];
		const values = new Set<Identifier>();

		const visit = (current: Node, inType: boolean): void => {
			if (isIdentifier(current)) {
				if (isMemberName(current) || isConstAssertion(current)) return;

				references.push(current);

				if (!inType) values.add(current);

				return;
			}

			if (isMetaProperty(current)) {
				if (current.keywordToken === SyntaxKind.ImportKeyword) {
					report(
						source,
						current,
						"ModuleRelative",
						"import.meta gives another value after the declaration moves.",
					);
				}

				return;
			}

			if (
				isImportTypeNode(current) ||
				(isCallExpression(current) && current.expression.kind === SyntaxKind.ImportKeyword)
			) {
				report(
					source,
					current,
					"ModuleRelative",
					"Load modules with import statements, so their paths can be rewritten when the declaration moves.",
				);

				return;
			}

			// The compiler counts the class after `extends` as a type, but it is a value.
			const type = inType || (isTypeNode(current) && !isExpressionWithTypeArguments(current));
			current.forEachChild((child) => visit(child, type));
		};

		visit(node, false);

		const isRemovable = (path: string) => {
			const area = areas.areaOf(path);

			return area === "pending" || area === "draft";
		};

		const available = importsOf(source);
		const used = new Map<ImportStatement, Map<string, Name>>();
		const globals = new Set<string>();
		const reported = new Set<string>();

		for (const reference of references) {
			const { text } = reference;
			const symbol = yield* reader.symbolAt(source, reference);
			const own = (symbol?.declarations ?? []).filter(
				({ kind, path }) => path === file.path && kind !== SyntaxKind.SourceFile,
			);

			if (own.length === 0 && commonJsNames.has(text)) {
				report(
					source,
					reference,
					"ModuleRelative",
					`"${text}" depends on the module that contains it.`,
					[text],
				);
				continue;
			}

			if (symbol === undefined) {
				if (!reported.has(text))
					report(
						source,
						reference,
						"UnresolvedBinding",
						`Cannot find what "${text}" refers to.`,
						[text],
					);

				reported.add(text);
				continue;
			}

			if (own.length === 0) {
				globals.add(text);
				continue;
			}

			const imported = available.get(text);
			const isImport = own.some(
				({ kind }) =>
					kind === SyntaxKind.ImportSpecifier ||
					kind === SyntaxKind.ImportClause ||
					kind === SyntaxKind.NamespaceImport,
			);

			if (!isImport) {
				const [handle] = own;
				const declaration =
					handle === undefined ? undefined : yield* ask(() => handle.resolve(project));

				if (
					declaration !== undefined &&
					declaration.pos >= node.pos &&
					declaration.end <= node.end
				)
					continue;

				if (!reported.has(text))
					report(
						source,
						reference,
						"LocalBinding",
						`"${text}" is declared in this file and would be left behind. Import it from another module.`,
						[text],
					);

				reported.add(text);
				continue;
			}

			if (imported === undefined) {
				report(
					source,
					reference,
					"UnsupportedImport",
					`"${text}" uses an unsupported import form.`,
					[text],
				);
				continue;
			}

			// A barrel outside the pending directories can still re-export a pending change.
			const chain = yield* reader.chainOf(source, symbol);

			if (chain.symbols.length === 0) {
				report(
					source,
					reference,
					"UnresolvedBinding",
					`"${text}" comes from a circular re-export or from a name with more than one declaration.`,
					[text],
				);
				continue;
			}

			const isValue = values.has(reference);
			const passed = isValue ? chain.paths : yield* reader.typePathsOf(source, reference);
			const consumed = (yield* Effect.forEach(
				passed.filter((name) => name !== file.path),
				reader.localPathOf,
			)).filter((path) => path !== undefined && isRemovable(path));

			if (consumed.length > 0) {
				report(
					source,
					reference,
					"ConsumedImport",
					`"${text}" comes from ${consumed.at(-1)}, which a release can remove.`,
					[text],
				);
				continue;
			}

			const { missing, whole } = isValue
				? yield* reader.follow(source, reference)
				: { missing: false, whole: false };

			if (missing) {
				report(
					source,
					reference,
					"UnresolvedBinding",
					`"${text}" is used as a value, but it leads to a type or to more than one value.`,
					[text],
				);
				continue;
			}

			if (whole) {
				report(
					source,
					reference,
					"UnsupportedImport",
					`Read each member of "${text}" by name, so analysis can find where it comes from.`,
					[text],
				);
				continue;
			}

			const names = used.get(imported.statement) ?? new Map<string, Name>();
			names.set(text, imported.name);
			used.set(imported.statement, names);
		}

		const imports: Array<Import> = [];

		for (const [{ specifier, node: at, attributes }, names] of used) {
			const resolved = isStringLiteral(at)
				? yield* ask(() =>
						project.program.getResolvedModuleFromModuleSpecifier(at, file.fileName),
					)
				: undefined;

			if (resolved === undefined) {
				report(source, at, "UnresolvedBinding", `Cannot resolve "${specifier}".`, [
					specifier,
				]);
				continue;
			}

			const path = yield* reader.localPathOf(resolved.resolvedFileName);
			const area = path === undefined ? "module" : areas.areaOf(path);
			const relative = isRelative(specifier);
			const add = (kind: Import["target"]["kind"]) =>
				Effect.gen(function* () {
					if (path !== undefined) yield* reader.load(project, resolved.resolvedFileName);

					imports.push({
						specifier,
						target: { kind, path },
						attributes,
						names: [...names.values()],
					});
				});

			const broken =
				source.path === undefined || isErasedImport(at)
					? undefined
					: yield* graph.findBroken(project, source.path, specifier, isRemovable);

			if (path !== undefined && isRemovable(path)) {
				report(source, at, "ConsumedImport", `A release can remove "${specifier}".`, [
					specifier,
				]);
			} else if (broken !== undefined) {
				report(
					source,
					at,
					broken.kind === "removable" ? "ConsumedImport" : "UnresolvedBinding",
					brokenMessage(specifier, broken),
					[specifier],
				);
			} else if (relative && path === undefined) {
				report(
					source,
					at,
					"UnsupportedImport",
					`"${specifier}" leaves the workspace. Import an installed module by its package name.`,
					[specifier],
				);
			} else if (relative) {
				yield* add(area === "history" ? "history" : "module");
			} else {
				const owner =
					path === undefined
						? undefined
						: yield* reader.packageOf(resolved.resolvedFileName);

				if (
					specifier.startsWith("#") ||
					(path !== undefined &&
						(owner === undefined ||
							(specifier !== owner && !specifier.startsWith(`${owner}/`))))
				) {
					report(
						source,
						at,
						"UnsupportedImport",
						`"${specifier}" is an alias that can resolve differently in another package. Use a relative path or a package name.`,
						[specifier],
					);
				} else yield* add("package");
			}
		}

		return movable
			? ({
					imports,
					globals: Arr.sort(globals, Order.String),
				} satisfies Relocation)
			: undefined;
	});
