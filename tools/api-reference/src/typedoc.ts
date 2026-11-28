import { Context, Data, Effect, Layer } from "effect";
import type {
	Context as ConverterContext,
	ContainerReflection,
	DeclarationReflection,
	ProjectReflection,
	Reflection,
} from "typedoc";
import type { Comment } from "typedoc";
import {
	Application,
	Converter,
	Logger,
	LogLevel,
	OptionDefaults,
	ReflectionKind,
	TSConfigReader,
} from "typedoc";
import ts from "typescript";

import * as PackageConfig from "./configs/package.ts";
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
	readonly warnings: ReadonlyArray<string>;
};

export class ConversionError extends Data.TaggedError(`${PackageConfig.name}/ConversionError`)<{
	readonly package: string;
	readonly messages: ReadonlyArray<string>;
	readonly cause?: unknown;
}> {}

export type TypeDoc = {
	readonly convert: (pkg: Package) => Effect.Effect<Conversion, ConversionError>;
};

export const TypeDoc = Context.Service<TypeDoc>(`${PackageConfig.name}/TypeDoc`);

class CollectingLogger extends Logger {
	readonly errors: Array<string> = [];
	readonly warnings: Array<string> = [];

	override log(message: string, level: Exclude<LogLevel, LogLevel.None>) {
		super.log(message, level);
		if (level === LogLevel.Error) this.errors.push(message);
		if (level === LogLevel.Warn) this.warnings.push(message);
	}
}

// TypeDoc rejects Windows separators in entry point globs.
const posix = (path: string) => path.replaceAll("\\", "/");

const sameFile = (a: string, b: string) =>
	ts.sys.useCaseSensitiveFileNames ? a === b : a.toLowerCase() === b.toLowerCase();

const resolveAlias = (checker: ts.TypeChecker, symbol: ts.Symbol) =>
	symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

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

/** Declarations keyed by source file, then by statement kind and name. */
const declarationIndex = (program: ts.Program, files: ReadonlySet<string>) => {
	const emitProgram = ts.createProgram({
		rootNames: program.getRootFileNames(),
		options: {
			...program.getCompilerOptions(),
			noEmit: false,
			declaration: true,
			emitDeclarationOnly: true,
			declarationMap: false,
			removeComments: false,
			newLine: ts.NewLineKind.LineFeed,
		},
		oldProgram: program,
	});
	const index = new Map<string, Map<string, Array<string>>>();
	for (const file of files) {
		const source = emitProgram.getSourceFile(file);
		if (source === undefined) continue;
		let text = source.isDeclarationFile ? source.text : undefined;
		if (text === undefined) {
			emitProgram.emit(
				source,
				(_name, emitted) => {
					text = emitted;
				},
				undefined,
				true,
			);
		}
		if (text === undefined) continue;
		const declarations = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
		const emitted = text;
		const bodyOf = (statement: ts.Statement) =>
			emitted
				.slice(statement.getStart(declarations), statement.end)
				.replace(/^(?:export\s+)?(?:declare\s+)?/, "");
		const variables = new Map(
			declarations.statements.flatMap((statement) =>
				ts.isVariableStatement(statement)
					? statementNames(statement).map((name) => [name, bodyOf(statement)] as const)
					: [],
			),
		);
		const byKey = new Map<string, Array<string>>();
		for (const statement of declarations.statements) {
			let body = bodyOf(statement);
			// A class that extends a call, such as `Data.TaggedError("…")`, extends a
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
				const key = `${statement.kind}:${name}`;
				byKey.set(key, [...(byKey.get(key) ?? []), body]);
			}
		}
		index.set(file, byKey);
	}

	return index;
};

const convert = (pkg: Package) =>
	Effect.tryPromise({
		try: async () => {
			const root = posix(pkg.dir);
			const entryPoints = pkg.entries.map((entry) => `${root}/${entry.source}`);
			const logger = new CollectingLogger();
			const app = await Application.bootstrap(
				{
					name: pkg.name,
					tsconfig: `${root}/tsconfig.json`,
					entryPoints,
					entryPointStrategy: "resolve",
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

			let program: ts.Program | undefined;
			const declarations = new Map<Reflection, ts.Declaration>();
			const modules: Array<{
				readonly file: string;
				readonly reflection: ContainerReflection;
			}> = [];
			app.converter.on(Converter.EVENT_CREATE_DECLARATION, (context, reflection) => {
				program = context.program;
				const symbol = context.getSymbolFromReflection(reflection);
				if (symbol === undefined) return;
				const declaration = resolveAlias(context.checker, symbol).declarations?.[0];
				if (declaration === undefined) return;
				if (reflection.kindOf(ReflectionKind.Module)) {
					modules.push({ file: posix(declaration.getSourceFile().fileName), reflection });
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

			const project: ProjectReflection | undefined = await app.convert();
			if (project === undefined || logger.hasErrors() || program === undefined) {
				throw new ConversionError({ package: pkg.name, messages: logger.errors });
			}

			const files = new Set(
				[...declarations.values()].map((d) => d.getSourceFile().fileName),
			);
			const index = declarationIndex(program, files);
			const result: Conversion = {
				modules: pkg.entries.map((entry, i) => {
					// With one entry point, the project itself holds the exports.
					const file = entryPoints[i] ?? "";
					const reflection =
						pkg.entries.length === 1
							? project
							: modules.find((module) => sameFile(module.file, file))?.reflection;
					if (reflection === undefined) {
						throw new ConversionError({
							package: pkg.name,
							messages: [`TypeDoc produced no module for ${entry.specifier}`],
						});
					}

					return { entry, reflection, comment: reflection.comment };
				}),
				declarationOf: (reflection) => {
					const declaration = declarations.get(reflection);
					const name = declaration && ts.getNameOfDeclaration(declaration);
					if (declaration === undefined || name === undefined || !ts.isIdentifier(name)) {
						return undefined;
					}
					const found = index
						.get(declaration.getSourceFile().fileName)
						?.get(`${statementKind(declaration)}:${name.text}`);

					return found?.join("\n\n");
				},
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
