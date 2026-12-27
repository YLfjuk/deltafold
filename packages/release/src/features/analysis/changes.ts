import { Effect } from "effect";
import type { Expression, VariableStatement } from "typescript/ast";
import {
	forEachLeadingCommentRange,
	isCallExpression,
	isImportDeclaration,
	isTaggedTemplateExpression,
	isVariableStatement,
} from "typescript/ast";

import type { Context } from "./context.ts";
import type { Change, Copied } from "./contract.ts";
import type { Declared, Source } from "./reader.ts";
import { locationOf } from "./reader.ts";
import { relocate } from "./relocation.ts";
import { isExported, repeatedNames, soleConstant, unwrap } from "./syntax.ts";

export const namedKey = (path: string, name: string) => `${path}#${name}`;

const readFactory = (context: Context, source: Source, expression: Expression) =>
	Effect.gen(function* () {
		const { reader, report } = context;
		const node = unwrap(expression);
		const call = isTaggedTemplateExpression(node) ? unwrap(node.tag) : undefined;

		if (
			call === undefined ||
			!isCallExpression(call) ||
			(yield* reader.literalPropertyOf(source, node, "_tag")) !== "Change"
		) {
			report(
				source,
				node,
				"UnsupportedChange",
				"Write the change as a factory call with an id and a description template.",
			);

			return undefined;
		}

		const [argument] = call.arguments;
		const { isProven, value: id } = yield* reader.traced(
			argument === undefined ? Effect.undefined : reader.stringOf(source, argument),
		);

		if (id === undefined) {
			report(
				source,
				argument ?? call,
				"DynamicChangeId",
				"Write the change id as a string literal or a constant that holds one.",
			);

			return undefined;
		}

		const make = yield* reader.traced(reader.isOwnMake(source, call.expression));
		const identity: Change["identity"] =
			isProven && make.isProven && make.value ? "verified" : "unverified";

		return { id, identity };
	});

/** The declaration to copy: a whole statement for a named change, or an expression. */
type Site = {
	readonly kind: Copied["kind"];
	readonly path: string;
	readonly expression: Expression;
	readonly named?: { readonly name: string; readonly statement: VariableStatement };
};

/** Reads a change whose source moves with the release, and records it under its key. */
export const readCopied = (context: Context, source: Source, site: Site) =>
	Effect.gen(function* () {
		const { expression, kind, named, path } = site;
		const { file } = source;
		const node = named?.statement ?? expression;
		const start = node.getStart(file);
		const key = named === undefined ? `${path}:${start}` : namedKey(path, named.name);
		const known = context.changes.get(key);

		if (known !== undefined) return known;

		const factory = yield* readFactory(context, source, expression);
		const relocation = yield* relocate(context, source, node);

		if (factory === undefined || relocation === undefined) return undefined;

		// The callback's result is wrapped because a position of 0 would not end the search.
		const comment =
			named === undefined
				? undefined
				: forEachLeadingCommentRange(file.text, node.pos, (pos) => ({ pos }), undefined);
		const change: Change = {
			key,
			...factory,
			location: locationOf(source, node),
			source: {
				kind,
				path,
				name: named?.name,
				exported: named !== undefined && isExported(named.statement),
				text: file.text.slice(comment?.pos ?? start, node.end),
				...relocation,
			},
		};
		context.changes.set(key, change);

		return change;
	});

/** Reads a change that stays in its module, and records it under its key. */
export const readReferenced = (
	context: Context,
	{ declaration, source }: Declared,
	kind: "history" | "module",
	path: string,
	exportName: string,
) =>
	Effect.gen(function* () {
		const key = namedKey(path, exportName);
		const known = context.changes.get(key);

		if (known !== undefined) return known;

		const { initializer } = declaration;
		const factory =
			initializer === undefined
				? undefined
				: yield* readFactory(context, source, initializer);

		if (factory === undefined) return undefined;

		const change: Change = {
			key,
			...factory,
			location: locationOf(source, declaration),
			source: { kind, path, exportName },
		};
		context.changes.set(key, change);

		return change;
	});

/** Reads a file of the pending directory, which may hold only imports and changes. */
export const readPending = (context: Context, source: Source, path: string) =>
	Effect.gen(function* () {
		const changes: Array<string> = [];
		const repeated = repeatedNames(source.file);
		let complete = true;

		for (const statement of source.file.statements) {
			if (isImportDeclaration(statement) && statement.importClause !== undefined) continue;

			const constant =
				isVariableStatement(statement) && isExported(statement)
					? soleConstant(statement)
					: undefined;

			if (constant === undefined || !isVariableStatement(statement)) {
				complete = false;
				context.report(
					source,
					statement,
					"UnsupportedStatement",
					"A pending file can hold only imports and exported changes, one per statement. Move helpers to another module.",
				);
				continue;
			}

			if (repeated.has(constant.name)) {
				complete = false;
				context.report(
					source,
					statement,
					"UnsupportedStatement",
					`"${constant.name}" is declared more than once.`,
					[constant.name],
				);
				continue;
			}

			const change = yield* readCopied(context, source, {
				kind: "pending",
				path,
				expression: constant.initializer,
				named: { name: constant.name, statement },
			});

			if (change === undefined) complete = false;
			else changes.push(change.key);
		}

		return { path, changes, complete };
	});
