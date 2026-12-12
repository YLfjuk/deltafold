import { Context, Effect, Layer, Schema } from "effect";
import type {
	Context as ConverterContext,
	DeclarationReflection,
	ProjectReflection,
	Reflection,
} from "typedoc";
import type { Comment } from "typedoc";
import {
	Application,
	ContainerReflection,
	Converter,
	Logger,
	LogLevel,
	OptionDefaults,
	ReferenceReflection,
	ReflectionKind,
	TSConfigReader,
} from "typedoc";
import ts from "typescript";

import type { Entry, Package } from "./packages.ts";

/** The exports of one entry point. */
export type Module = {
	readonly entry: Entry;
	readonly reflection: ContainerReflection;
	readonly comment: Comment | undefined;
};

export type Conversion = {
	/** One module per entry point, in entry point order. */
	readonly modules: ReadonlyArray<Module>;
	/**
	 * The declaration that consumers see for an exported reflection, as TypeScript emits
	 * it in a declaration file, without its own doc comment and `export` or `declare`
	 * modifiers.
	 */
	readonly declarationOf: (reflection: DeclarationReflection) => string | undefined;
	/**
	 * Whether a module's child, such as a reference to a value that another entry point
	 * exports, is exported as a type only.
	 */
	readonly isTypeOnly: (child: Reflection) => boolean;
	readonly warnings: ReadonlyArray<string>;
};

export class ConversionError extends Schema.TaggedError<
	ConversionError,
	{ readonly brand: unique symbol }
>()("@deltafold/api-reference/ConversionError", {
	package: Schema.String,
	messages: Schema.Array(Schema.String),
	cause: Schema.optionalKey(Schema.Unknown),
}) {}

export type TypeDoc = {
	readonly convert: (pkg: Package) => Effect.Effect<Conversion, ConversionError>;
};

export const TypeDoc = Context.Service<TypeDoc>("@deltafold/api-reference/TypeDoc");

class CollectingLogger extends Logger {
	readonly errors: Array<string> = [];
	readonly warnings: Array<string> = [];

	override log(message: string, level: Exclude<LogLevel, LogLevel.None>) {
		super.log(message, level);

		if (level === LogLevel.Error) this.errors.push(message);

		if (level === LogLevel.Warn) this.warnings.push(message);
	}
}

const resolveAlias = (checker: ts.TypeChecker, symbol: ts.Symbol) =>
	symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

const typeKinds = [ReflectionKind.TypeAlias, ReflectionKind.Interface];

const isTypeDeclaration = (declaration: ts.Declaration) =>
	ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration);

/** A type and a value can share a symbol; each reflection takes the declaration of its own kind. */
const declarationFor = (reflection: Reflection, symbol: ts.Symbol) => {
	const declarations = symbol.declarations ?? [];
	const isType = reflection.kindOf(typeKinds);

	return (
		declarations.find((declaration) => isTypeDeclaration(declaration) === isType) ??
		declarations[0]
	);
};

/** Whether an alias on the way from `symbol` to its declaration is type-only. */
const isTypeOnlyAlias = (checker: ts.TypeChecker, symbol: ts.Symbol) => {
	for (
		let alias: ts.Symbol | undefined = symbol;
		alias !== undefined && alias.flags & ts.SymbolFlags.Alias;
		alias = checker.getImmediateAliasedSymbol(alias)
	) {
		if (alias.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return true;
	}

	return false;
};

/**
 * Whether `container` exports `name` as a type only, or `undefined` when only stars back
 * to modules on the path bring it. A name that comes through `export *` is type-only
 * when every `export *` that brings it is `export type *` or brings a type-only export.
 */
const typeOnlyPaths = (
	checker: ts.TypeChecker,
	container: ts.Symbol,
	name: ts.__String,
	seen: ReadonlySet<ts.Symbol>,
): boolean | undefined => {
	const direct = container.exports?.get(name);

	if (direct !== undefined) return isTypeOnlyAlias(checker, direct);

	const visited = new Set([...seen, container]);
	const stars = container.exports?.get(ts.InternalSymbolName.ExportStar)?.declarations ?? [];
	const paths = stars.flatMap((star) => {
		if (!ts.isExportDeclaration(star) || star.moduleSpecifier === undefined) return [];

		const target = checker.getSymbolAtLocation(star.moduleSpecifier);

		// A star back to a module on the path brings nothing that the other stars do not.
		if (
			target === undefined ||
			visited.has(target) ||
			!checker.getExportsOfModule(target).some((symbol) => symbol.escapedName === name)
		) {
			return [];
		}

		return star.isTypeOnly || (typeOnlyPaths(checker, target, name, visited) ?? []);
	});

	return paths.length === 0 ? undefined : paths.every(Boolean);
};

const isTypeOnlyExport = (
	checker: ts.TypeChecker,
	container: ts.Symbol | undefined,
	name: string,
) =>
	container !== undefined &&
	typeOnlyPaths(checker, container, ts.escapeLeadingUnderscores(name), new Set()) === true;

/** Whether a type, such as `typeof Reason.Type`, is read off a value. */
const readsValue = (node: ts.TypeNode): boolean =>
	ts.isTypeQueryNode(node) ||
	(ts.isIndexedAccessTypeNode(node) && readsValue(node.objectType)) ||
	(ts.isParenthesizedTypeNode(node) && readsValue(node.type));

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

/**
 * A type alias read off a value, as the type it resolves to. Unions longer than a line
 * put one member on each line.
 */
const resolvedAlias = (checker: ts.TypeChecker, declaration: ts.TypeAliasDeclaration) => {
	if (declaration.typeParameters !== undefined || !readsValue(declaration.type)) {
		return undefined;
	}

	const node = checker.typeToTypeNode(
		checker.getTypeAtLocation(declaration.name),
		declaration,
		ts.NodeBuilderFlags.NoTruncation |
			ts.NodeBuilderFlags.InTypeAlias |
			ts.NodeBuilderFlags.MultilineObjectLiterals,
	);

	if (node === undefined) return undefined;

	const source = declaration.getSourceFile();
	const print = (type: ts.TypeNode) => printer.printNode(ts.EmitHint.Unspecified, type, source);
	const name = declaration.name.text;
	const line = `type ${name} = ${print(node)};`;

	if (!ts.isUnionTypeNode(node) || line.length <= 100) return line;

	return `type ${name} =\n${node.types.map((type) => `    | ${print(type)}`).join("\n")};`;
};

/**
 * `export { Executor } from "./index.ts"` carries no comment of its own, so TypeDoc
 * leaves the namespace undocumented. The comment sits on the `export * as Executor`
 * declaration at the end of the alias chain.
 */
const aliasedComment = (context: ConverterContext, reflection: Reflection): Comment | undefined => {
	const parent = reflection.parent && context.getSymbolFromReflection(reflection.parent);
	let symbol = parent?.exports?.get(ts.escapeLeadingUnderscores(reflection.name));

	while (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
		const declaration = symbol.declarations?.[0];
		const statement = declaration && ts.findAncestor(declaration, ts.isExportDeclaration);
		const comment = statement && context.getNodeComment(statement, false);

		if (comment !== undefined) return comment;

		symbol = context.checker.getImmediateAliasedSymbol(symbol);
	}

	return undefined;
};

const statementKind = (declaration: ts.Declaration) =>
	ts.isVariableDeclaration(declaration) ? ts.SyntaxKind.VariableStatement : declaration.kind;

const statementNames = (statement: ts.Statement): ReadonlyArray<string> => {
	if (ts.isVariableStatement(statement)) {
		return statement.declarationList.declarations.flatMap((declaration) =>
			ts.isIdentifier(declaration.name) ? declaration.name.text : [],
		);
	}

	if (
		(ts.isFunctionDeclaration(statement) ||
			ts.isClassDeclaration(statement) ||
			ts.isInterfaceDeclaration(statement) ||
			ts.isTypeAliasDeclaration(statement) ||
			ts.isEnumDeclaration(statement)) &&
		statement.name !== undefined
	) {
		return [statement.name.text];
	}

	return [];
};

/** A declaration's name, qualified by the TypeScript namespaces around it. */
const qualifiedName = (declaration: ts.Node, name: string) => {
	const names = [name];

	for (let node = declaration.parent; !ts.isSourceFile(node); node = node.parent) {
		if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name))
			names.unshift(node.name.text);
	}

	return names.join(".");
};

/** The statements and qualified prefix inside a namespace declaration. */
const namespaceBody = (statement: ts.ModuleDeclaration, prefix: string) => {
	let body = statement.body;
	let inner = `${prefix}${statement.name.text}.`;

	while (body !== undefined && ts.isModuleDeclaration(body)) {
		inner += `${body.name.text}.`;
		body = body.body;
	}

	return body !== undefined && ts.isModuleBlock(body)
		? { statements: body.statements, prefix: inner }
		: undefined;
};

/** Declarations keyed by source file, then by statement kind and qualified name. */
const declarationIndex = (program: ts.Program, files: ReadonlySet<ts.SourceFile>) => {
	const index = new Map<ts.SourceFile, Map<string, Array<string>>>();

	for (const source of files) {
		let text = source.isDeclarationFile ? source.text : undefined;

		if (text === undefined) {
			program.emit(
				source,
				(_name, emitted) => {
					text = emitted;
				},
				undefined,
				true,
			);
		}

		if (text === undefined) continue;

		const declarations = ts.createSourceFile(
			source.fileName,
			text,
			ts.ScriptTarget.Latest,
			true,
		);
		const emitted = text;
		const bodyOf = (statement: ts.Statement) => {
			const start = statement.getStart(declarations);
			const column = declarations.getLineAndCharacterOfPosition(start).character;
			// Statements inside a namespace are indented; their later lines lose that indent.
			const indent = " ".repeat(column);

			return emitted
				.slice(start, statement.end)
				.replace(/^(?:export\s+)?(?:declare\s+)?/, "")
				.split("\n")
				.map((line, i) => (i > 0 && line.startsWith(indent) ? line.slice(column) : line))
				.join("\n");
		};
		const byKey = new Map<string, Array<string>>();
		const walk = (statements: ts.NodeArray<ts.Statement>, prefix: string) => {
			const variables = new Map(
				statements.flatMap((statement) =>
					ts.isVariableStatement(statement)
						? statementNames(statement).map(
								(name) => [name, bodyOf(statement)] as const,
							)
						: [],
				),
			);

			for (const statement of statements) {
				if (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)) {
					const inner = namespaceBody(statement, prefix);

					if (inner !== undefined) walk(inner.statements, inner.prefix);

					continue;
				}

				let body = bodyOf(statement);
				// A class that extends a call, such as `Schema.TaggedError<Self, { readonly brand: unique symbol }>()("…", fields)`, extends a
				// `<Name>_base` constant that only the declaration file has.
				const base = ts.isClassDeclaration(statement)
					? statement.heritageClauses?.[0]?.types[0]?.expression
					: undefined;
				const baseBody =
					base && ts.isIdentifier(base) && base.text.endsWith("_base")
						? variables.get(base.text)
						: undefined;

				if (baseBody !== undefined) body = `${baseBody}\n${body}`;

				for (const name of statementNames(statement)) {
					const key = `${statement.kind}:${prefix}${name}`;
					byKey.set(key, [...(byKey.get(key) ?? []), body]);
				}
			}
		};
		walk(declarations.statements, "");
		index.set(source, byKey);
	}

	return index;
};

const flatten = (diagnostic: ts.Diagnostic) =>
	ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");

/**
 * A program for one tsconfig, set up to emit declarations. TypeDoc converts it and the
 * declaration index emits from it, so the sources are checked once.
 */
const programOf = (config: ts.ParsedCommandLine) =>
	ts.createProgram({
		rootNames: config.fileNames,
		projectReferences: config.projectReferences,
		options: {
			...config.options,
			noEmit: false,
			declaration: true,
			emitDeclarationOnly: true,
			declarationMap: false,
			removeComments: false,
			newLine: ts.NewLineKind.LineFeed,
		},
	});

const configOf = (pkg: Package, tsconfig: string) => {
	const errors: Array<string> = [];
	const config = ts.getParsedCommandLineOfConfigFile(
		tsconfig,
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic: (diagnostic) => errors.push(flatten(diagnostic)),
		},
	);
	errors.push(...(config?.errors ?? []).map(flatten));

	if (config === undefined || errors.length > 0) {
		throw new ConversionError({ package: pkg.name, messages: errors });
	}

	return config;
};

/**
 * Finds each entry point's source in the package's tsconfig, or in a project it references,
 * such as from a solution tsconfig. A project's program is made only when an entry point
 * is not in the programs made before it.
 */
const sourcesOf = (pkg: Package, root: string, tsconfig: string) => {
	const pending = [tsconfig];
	const seen = new Set<string>();
	const programs: Array<ts.Program> = [];
	const nextProgram = () => {
		for (let path = pending.shift(); path !== undefined; path = pending.shift()) {
			if (seen.has(path)) continue;

			seen.add(path);
			const config = configOf(pkg, path);

			for (const reference of config.projectReferences ?? []) {
				pending.push(ts.resolveProjectReferencePath(reference));
			}

			const program = programOf(config);
			programs.push(program);

			return program;
		}

		return undefined;
	};
	const sources = pkg.entries.map((entry) => {
		const path = ts.sys.resolvePath(`${root}/${entry.source}`);

		for (let i = 0; ; i++) {
			const program = programs[i] ?? nextProgram();

			if (program === undefined) {
				throw new ConversionError({
					package: pkg.name,
					messages: [
						`${entry.source} is not in the package's tsconfig or its references`,
					],
				});
			}

			const sourceFile = program.getSourceFile(path);

			if (sourceFile !== undefined) return { program, sourceFile };
		}
	});

	return { sources, programs };
};

/** The type alias or interface that shares a name with `reflection` in its parent. */
const typeBeside = (reflection: Reflection) => {
	const parent = reflection.parent;

	return parent instanceof ContainerReflection
		? parent.children?.find(
				(child) =>
					child !== reflection &&
					child.name === reflection.name &&
					child.kindOf([ReflectionKind.TypeAlias, ReflectionKind.Interface]),
			)
		: undefined;
};

/**
 * Points each reference to `from` at `to`, in the same place among its parent's exports,
 * so that another entry point keeps an export when `from` is removed. A reference in
 * `values` exports the value too, so it stays, followed by the new reference. Returns
 * whether any reference stayed.
 */
const retarget = (
	project: ProjectReflection,
	from: Reflection,
	to: Reflection,
	values: ReadonlySet<Reflection>,
) => {
	let kept = false;

	for (const reference of Object.values(project.reflections)) {
		if (!(reference instanceof ReferenceReflection)) continue;

		const parent = reference.parent;

		if (
			reference.tryGetTargetReflection() !== from ||
			!(parent instanceof ContainerReflection)
		) {
			continue;
		}

		const replacement = new ReferenceReflection(reference.name, to, parent);
		project.registerReflection(replacement, undefined, undefined);
		const keep = values.has(reference);
		kept ||= keep;
		replaceChild(parent, reference, keep ? [reference, replacement] : [replacement]);
	}

	return kept;
};

/**
 * Replaces `child` in its parent's exports, in place. Unlike `removeReflection`, it
 * keeps references that other entry points make to `child`.
 */
const replaceChild = (
	parent: ContainerReflection,
	child: Reflection,
	replacements: ReadonlyArray<ReferenceReflection>,
) => {
	for (const list of [parent.children, parent.childrenIncludingDocuments]) {
		const index = list?.findIndex((item) => item === child) ?? -1;

		if (list !== undefined && index !== -1) list.splice(index, 1, ...replacements);
	}
};

/**
 * Points a type-only reference to a value at the type beside it. When the parent
 * already exports that type under the same name, the reference leaves.
 */
const retargetTypeOnly = (project: ProjectReflection, reference: ReferenceReflection) => {
	const target = reference.tryGetTargetReflectionDeep();
	const type = target && !target.kindOf(typeKinds) ? typeBeside(target) : undefined;
	const parent = reference.parent;

	if (
		type === undefined ||
		!(parent instanceof ContainerReflection) ||
		!parent.children?.includes(reference)
	) {
		return;
	}

	const exported = parent.children?.some(
		(child) =>
			child !== reference &&
			child.name === reference.name &&
			(child === type ||
				(child instanceof ReferenceReflection &&
					child.tryGetTargetReflectionDeep() === type)),
	);

	if (exported) {
		replaceChild(parent, reference, []);
		return;
	}

	const replacement = new ReferenceReflection(reference.name, type, parent);
	project.registerReflection(replacement, undefined, undefined);
	replaceChild(parent, reference, [replacement]);
};

const convert = (pkg: Package) =>
	Effect.tryPromise({
		try: async () => {
			const root = ts.sys.resolvePath(pkg.dir);
			const tsconfig = ts.sys.resolvePath(`${root}/tsconfig.json`);
			const logger = new CollectingLogger();
			const app = await Application.bootstrap(
				{
					name: pkg.name,
					tsconfig,
					readme: "none",
					disableSources: true,
					excludePrivate: true,
					excludeProtected: true,
					excludeInternal: true,
					// Type checking belongs to the package's own build. Examples are fragments.
					skipErrorChecking: true,
					// `@since @next` marks unreleased additions.
					blockTags: [...OptionDefaults.blockTags, "@next"],
					logLevel: LogLevel.Warn,
				},
				[new TSConfigReader()],
			);
			app.logger = logger;

			const located = sourcesOf(pkg, root, tsconfig);
			const sources = located.sources.map((source) => source.sourceFile);
			// Entry points that share a source file share its module.
			const unique = [
				...new Map(located.sources.map((source) => [source.sourceFile, source])),
			];

			const declarations = new Map<Reflection, ts.Declaration>();
			const resolvedAliases = new Map<Reflection, string>();
			const modules = new Map<ts.SourceFile, ContainerReflection>();
			// TypeDoc still converts the value of a name that is exported as a type only: as a
			// type alias through `export type { … }`, as a variable through `export type *` or
			// `export *`. When the name also has a type, it is removed after conversion.
			const hiddenValues: Array<{
				readonly reflection: DeclarationReflection;
				readonly value: ts.Declaration | undefined;
			}> = [];
			const typeOnlyNames = new Set<string>();
			// References whose entry point exports the value, not only the type.
			const valueReferences = new Set<Reflection>();
			// Exports, references included, whose entry point exports the name as a type only.
			const typeOnlyExports = new Set<Reflection>();
			app.converter.on(Converter.EVENT_CREATE_DECLARATION, (context, reflection) => {
				const symbol = context.getSymbolFromReflection(reflection);

				if (symbol === undefined) return;

				const resolved = resolveAlias(context.checker, symbol);
				const parentSymbol =
					reflection.parent && context.getSymbolFromReflection(reflection.parent);
				const typeOnly = isTypeOnlyExport(
					context.checker,
					parentSymbol && resolveAlias(context.checker, parentSymbol),
					reflection.name,
				);

				if (typeOnly) typeOnlyExports.add(reflection);

				if (reflection.isReference() && !typeOnly) valueReferences.add(reflection);

				if (
					typeOnly &&
					!reflection.isReference() &&
					reflection.parent &&
					resolved.flags & ts.SymbolFlags.Value &&
					resolved.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface)
				) {
					const key = `${reflection.parent.id}:${reflection.name}`;
					const first = !typeOnlyNames.has(key);
					typeOnlyNames.add(key);

					// TypeDoc converts values before types, so the value comes first.
					if (first) {
						hiddenValues.push({
							reflection,
							value: resolved.declarations?.find(
								(declaration) => !isTypeDeclaration(declaration),
							),
						});
						return;
					}
				}

				const declaration = declarationFor(reflection, resolved);

				if (declaration === undefined) return;

				if (ts.isTypeAliasDeclaration(declaration)) {
					const text = resolvedAlias(context.checker, declaration);

					if (text !== undefined) resolvedAliases.set(reflection, text);
				}

				if (reflection.kindOf(ReflectionKind.Module)) {
					modules.set(declaration.getSourceFile(), reflection);
					return;
				}

				// Only exports of a module or namespace need a declaration.
				if (
					!reflection.parent?.kindOf([
						ReflectionKind.Project,
						ReflectionKind.Module,
						ReflectionKind.Namespace,
					])
				) {
					return;
				}

				if (
					reflection.kindOf(ReflectionKind.Namespace) &&
					reflection.comment === undefined
				) {
					reflection.comment = aliasedComment(context, reflection);
				}

				declarations.set(reflection, declaration);
			});

			const project: ProjectReflection = app.converter.convert(
				unique.map(([sourceFile, { program }]) => ({
					displayName: sourceFile.fileName,
					program,
					sourceFile,
				})),
			);

			if (logger.hasErrors()) {
				throw new ConversionError({ package: pkg.name, messages: logger.errors });
			}

			for (const { reflection, value } of hiddenValues) {
				const type = typeBeside(reflection);
				const kept =
					type !== undefined && retarget(project, reflection, type, valueReferences);
				const parent = reflection.parent;

				if (kept && value !== undefined && parent instanceof ContainerReflection) {
					// Another entry point exports the value, so it leaves only this module's exports.
					reflection.kind = ReflectionKind.Variable;
					declarations.set(reflection, value);
					parent.removeChild(reflection);
				} else {
					project.removeReflection(reflection);
				}
			}

			// A type-only export can reach a value that another entry point converted first.
			for (const reflection of typeOnlyExports) {
				if (!(reflection instanceof ReferenceReflection)) continue;

				retargetTypeOnly(project, reflection);
			}

			const declared = new Set(
				[...declarations.values()].map((declaration) => declaration.getSourceFile()),
			);
			const index = new Map(
				located.programs.flatMap((program) => [
					...declarationIndex(
						program,
						new Set(
							[...declared].filter(
								(source) => program.getSourceFile(source.fileName) === source,
							),
						),
					),
				]),
			);
			const result: Conversion = {
				modules: pkg.entries.map((entry, i) => {
					// With one source file, the project itself holds the exports.
					const source = sources[i];
					const reflection =
						unique.length === 1 ? project : source && modules.get(source);

					if (reflection === undefined) {
						throw new ConversionError({
							package: pkg.name,
							messages: [`TypeDoc produced no module for ${entry.specifier}`],
						});
					}

					return { entry, reflection, comment: reflection.comment };
				}),
				declarationOf: (reflection) => {
					const resolved = resolvedAliases.get(reflection);

					if (resolved !== undefined) return resolved;

					const declaration = declarations.get(reflection);
					const name = declaration && ts.getNameOfDeclaration(declaration);

					if (declaration === undefined || name === undefined || !ts.isIdentifier(name)) {
						return undefined;
					}

					const found = index
						.get(declaration.getSourceFile())
						?.get(
							`${statementKind(declaration)}:${qualifiedName(declaration, name.text)}`,
						);

					return found?.join("\n\n");
				},
				isTypeOnly: (child) => typeOnlyExports.has(child),
				warnings: logger.warnings,
			};

			return result;
		},
		catch: (cause) =>
			cause instanceof ConversionError
				? cause
				: new ConversionError({ package: pkg.name, messages: [String(cause)], cause }),
	});

/** Converts packages with TypeDoc on TypeScript 6. */
export const layer = Layer.succeed(TypeDoc, { convert });
