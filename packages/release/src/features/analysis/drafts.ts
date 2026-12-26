import { Effect } from "effect";
import type { Expression, Node } from "typescript/ast";
import {
	isCallExpression,
	isObjectLiteralExpression,
	isTaggedTemplateExpression,
	isVariableStatement,
} from "typescript/ast";

import { namedKey, readCopied, readReferenced } from "./changes.ts";
import type { Context } from "./context.ts";
import type { Assignment, Draft } from "./contract.ts";
import type { Source } from "./reader.ts";
import { locationOf } from "./reader.ts";
import { arrayElements, isExported, propertyOf, soleConstant, unwrap } from "./syntax.ts";

const packageNameOf = ({ reader }: Context, source: Source, expression: Expression) =>
	Effect.gen(function* () {
		if ((yield* reader.literalPropertyOf(source, expression, "_tag")) !== "Package")
			return undefined;

		const literal = yield* reader.literalPropertyOf(source, expression, "name");

		if (literal !== undefined) return literal;

		// A name read from a JSON manifest has the type `string`.
		const value = yield* reader.valueOf(source, expression);
		const call = value.expression;

		if (
			!isCallExpression(call) ||
			!(yield* reader.isOwn(value.source, unwrap(call.expression), "make"))
		)
			return undefined;

		const [name] = call.arguments;

		return name === undefined ? undefined : yield* reader.stringOf(value.source, name);
	});

const readChange = (context: Context, source: Source, path: string, element: Expression) =>
	Effect.gen(function* () {
		const { areas, changes, reader, report } = context;

		if (isTaggedTemplateExpression(unwrap(element)))
			return yield* readCopied(context, source, { kind: "draft", path, expression: element });

		const unsupported = (message: string) => {
			report(source, element, "UnsupportedDraft", message);

			return undefined;
		};
		let declared = yield* reader.declarationOf(source, element);
		const seen = new Set<Node>();

		// Follow `const alias = change` to the declaration that makes the change.
		while (declared?.declaration.initializer !== undefined) {
			if (seen.has(declared.declaration)) break;

			seen.add(declared.declaration);
			const next = yield* reader.declarationOf(
				declared.source,
				declared.declaration.initializer,
			);

			if (next === undefined) break;

			declared = next;
		}

		const from = declared?.source.path;

		if (declared === undefined || from === undefined)
			return unsupported("Name a change declared as a constant in the workspace.");

		const statement = declared.declaration.parent.parent;
		const constant = isVariableStatement(statement) ? soleConstant(statement) : undefined;

		if (constant === undefined || !isVariableStatement(statement))
			return unsupported("Declare the change alone in a top-level const statement.");

		const area = areas.areaOf(from);

		if (area === "pending")
			return (
				changes.get(namedKey(from, constant.name)) ??
				unsupported(`Cannot use "${constant.name}" until ${from} has no issues.`)
			);

		if (area === "draft") {
			return from === path
				? yield* readCopied(context, declared.source, {
						kind: "draft",
						path,
						expression: constant.initializer,
						named: { name: constant.name, statement },
					})
				: unsupported(
						`"${constant.name}" belongs to another draft. Move it to a pending file to share it.`,
					);
		}

		return isExported(statement)
			? yield* readReferenced(context, declared, area, from, constant.name)
			: unsupported(`Export "${constant.name}" from ${from} where it is declared.`);
	});

/** Reads a draft in full. It reports what it cannot read and then gives `undefined`. */
export const readDraft = (
	context: Context,
	source: Source,
	path: string,
	registered: ReadonlySet<string>,
) =>
	Effect.gen(function* () {
		const { reader, report } = context;
		const candidates = [];

		for (const statement of source.file.statements) {
			if (!isVariableStatement(statement)) continue;

			for (const declaration of statement.declarationList.declarations) {
				if (
					(yield* reader.literalPropertyOf(source, declaration.name, "_tag")) ===
					"ReleaseDraft"
				)
					candidates.push({ statement, declaration });
			}
		}

		const [candidate, second] = candidates;

		if (candidate === undefined) {
			report(
				source,
				source.file,
				"MissingDraft",
				"Export a draft from this file, or move the file out of the drafts directory.",
			);

			return undefined;
		}

		if (second !== undefined) {
			report(
				source,
				second.declaration,
				"MultipleDrafts",
				"Declare each draft in its own file.",
			);

			return undefined;
		}

		const constant = soleConstant(candidate.statement);
		const call = constant === undefined ? undefined : unwrap(constant.initializer);

		if (
			constant === undefined ||
			call === undefined ||
			!isExported(candidate.statement) ||
			!isCallExpression(call) ||
			!(yield* reader.isOwn(source, unwrap(call.expression), "make"))
		) {
			report(
				source,
				candidate.declaration,
				"UnsupportedDraft",
				"Export the draft as a const that calls ReleaseDraft.make.",
			);

			return undefined;
		}

		const [, options] = call.arguments;
		const input = options === undefined ? undefined : unwrap(options);
		const entries =
			input !== undefined && isObjectLiteralExpression(input)
				? arrayElements(propertyOf(input, "packages"))
				: undefined;

		if (entries === undefined) {
			report(
				source,
				options ?? call,
				"UnsupportedDraft",
				"List the packages in an array literal without spreads, inside the draft's options.",
			);

			return undefined;
		}

		const packages: Array<string> = [];
		const assignments: Array<Assignment> = [];
		let complete = true;

		for (const element of entries) {
			const entry = unwrap(element);
			const object = isObjectLiteralExpression(entry) ? entry : undefined;
			const model = object === undefined ? entry : propertyOf(object, "package");
			const name =
				typeof model === "string"
					? undefined
					: yield* packageNameOf(context, source, model);

			if (name === undefined) {
				complete = false;
				report(
					source,
					entry,
					"UnknownPackage",
					"Cannot read the package name. Use a Package.make constant with a literal name or one from package.json.",
				);
				continue;
			}

			if (!registered.has(name))
				report(
					source,
					entry,
					"UnregisteredPackage",
					`The release has no package "${name}".`,
					[name],
				);

			packages.push(name);

			if (object === undefined) continue;

			const property = propertyOf(object, "changes");

			if (property === "missing") continue;

			const elements = arrayElements(property);

			if (elements === undefined) {
				complete = false;
				report(
					source,
					entry,
					"UnsupportedDraft",
					`List the changes for "${name}" in an array literal without spreads.`,
					[name],
				);
				continue;
			}

			for (const item of elements) {
				const change = yield* readChange(context, source, path, item);

				if (change === undefined) complete = false;
				else
					assignments.push({
						package: name,
						change: change.key,
						location: locationOf(source, item),
					});
			}
		}

		return complete
			? ({ path, name: constant.name, packages, assignments } satisfies Draft)
			: undefined;
	});
