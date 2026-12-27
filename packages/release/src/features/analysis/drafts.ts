import { Effect } from "effect";
import type { Expression, Node } from "typescript/ast";
import {
	isCallExpression,
	isExportAssignment,
	isIdentifier,
	isObjectLiteralExpression,
	isPropertyAccessExpression,
	isSourceFile,
	isTaggedTemplateExpression,
	isVariableStatement,
} from "typescript/ast";

import { namedKey, readCopied, readReferenced } from "./changes.ts";
import type { Context } from "./context.ts";
import type { Assignment, DraftContent } from "./contract.ts";
import type { Reader, Source } from "./reader.ts";
import { locationOf } from "./reader.ts";
import {
	arrayElements,
	isExported,
	propertyOf,
	repeatedNames,
	soleConstant,
	unwrap,
} from "./syntax.ts";

const packageNameOf = ({ reader }: Context, source: Source, expression: Expression) =>
	Effect.gen(function* () {
		if ((yield* reader.literalPropertyOf(source, expression, "_tag")) !== "Package")
			return undefined;

		const value = yield* reader.valueOf(source, expression);
		const call = value.expression;

		// What remains a reference has no value that analysis can prove.
		if (isIdentifier(call) || isPropertyAccessExpression(call)) return undefined;

		if (
			isCallExpression(call) &&
			(yield* reader.isOwn(value.source, unwrap(call.expression), ["Package"], "make"))
		) {
			const [argument] = call.arguments;
			const name =
				argument === undefined ? undefined : yield* reader.stringOf(value.source, argument);

			if (name !== undefined) return name;
		}

		const literal = yield* reader.literalPropertyOf(value.source, call, "name");

		// Only the type gives this name, so nothing shows where it comes from.
		if (literal !== undefined) reader.distrust();

		return literal;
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
		const reference = unwrap(element);

		if (
			(isIdentifier(reference) || isPropertyAccessExpression(reference)) &&
			(yield* reader.resolve(source, reference)).length === 0
		) {
			report(
				source,
				element,
				"UnresolvedBinding",
				"Cannot find the change that this refers to. Import its value, not its type, and declare each name once.",
			);

			return undefined;
		}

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

		if (
			constant === undefined ||
			!isVariableStatement(statement) ||
			!isSourceFile(statement.parent) ||
			repeatedNames(statement.parent).has(constant.name)
		)
			return unsupported("Declare the change once, alone in a top-level const statement.");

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

type Candidate = {
	readonly name: string;
	readonly node: Node;
	readonly exported: boolean;
	readonly initializer: Expression | undefined;
};

const isDraft = (reader: Reader, source: Source, node: Node) =>
	Effect.map(reader.literalPropertyOf(source, node, "_tag"), (tag) => tag === "ReleaseDraft");

/** Finds every draft that a file declares, by constant or default export. */
const candidatesOf = ({ reader }: Context, source: Source) =>
	Effect.gen(function* () {
		const candidates: Array<Candidate> = [];

		for (const statement of source.file.statements) {
			if (!isVariableStatement(statement)) continue;

			for (const declaration of statement.declarationList.declarations) {
				if (!(yield* isDraft(reader, source, declaration.name))) continue;

				candidates.push({
					name: declaration.name.getText(source.file),
					node: declaration,
					exported: isExported(statement),
					initializer: soleConstant(statement)?.initializer,
				});
			}
		}

		for (const statement of source.file.statements) {
			if (
				!isExportAssignment(statement) ||
				!(yield* isDraft(reader, source, statement.expression))
			)
				continue;

			const { expression, isExportEquals } = statement;
			const declared = yield* reader.declarationOf(source, expression);
			const local = candidates.findIndex(({ node }) => node === declared?.declaration);
			const constant = candidates[local];

			// `export default next` exports a draft that this file already declares.
			if (constant !== undefined && !isExportEquals)
				candidates[local] = { ...constant, exported: true };
			else
				candidates.push({
					name: "default",
					node: statement,
					exported: !isExportEquals,
					initializer: expression,
				});
		}

		return candidates;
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
		const [candidate, second] = yield* candidatesOf(context, source);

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
			report(source, second.node, "MultipleDrafts", "Declare each draft in its own file.");

			return undefined;
		}

		const { exported, initializer, name: draftName, node } = candidate;
		const call = initializer === undefined ? undefined : unwrap(initializer);

		if (
			call === undefined ||
			!exported ||
			!isCallExpression(call) ||
			!(yield* reader.isOwn(source, unwrap(call.expression), ["ReleaseDraft"], "make"))
		) {
			report(
				source,
				node,
				"UnsupportedDraft",
				"Export the result of ReleaseDraft.make as a const or as the default export.",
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
			? ({ path, name: draftName, packages, assignments } satisfies DraftContent)
			: undefined;
	});
