import { Effect } from "effect";
import type { Expression } from "typescript/ast";
import {
	isArrayLiteralExpression,
	isCallExpression,
	isIdentifier,
	isImportDeclaration,
	isStringLiteral,
	isVariableStatement,
} from "typescript/ast";

import * as GenConfig from "../../configs/gen.ts";
import type { Context } from "./context.ts";
import type { VersionIndex } from "./contract.ts";
import type { Declared, Source } from "./reader.ts";
import { ask } from "./reader.ts";
import { importsOf } from "./relocation.ts";
import { isExported, soleConstant, unwrap } from "./syntax.ts";

type Module = { readonly path: string; readonly exportName: string };

const declarationKey = ({ declaration, source }: Declared) =>
	`${source.file.path}:${declaration.pos}`;

/**
 * Reads the generated `versions/index.ts` of a package. It accepts an index without
 * `releases`. It reports what it cannot read and then gives `undefined`.
 */
export const readIndex = (context: Context, source: Source, path: string, packageName: string) =>
	Effect.gen(function* () {
		const { areas, reader } = context;
		const { file, project } = source;
		let valid = true;
		const report: Context["report"] = (...issue) => {
			valid = false;
			context.report(...issue);
		};
		const lists = new Map<string, ReadonlyArray<Expression>>();

		for (const statement of file.statements) {
			if (isImportDeclaration(statement) && statement.importClause !== undefined) continue;

			const constant =
				isVariableStatement(statement) && isExported(statement)
					? soleConstant(statement)
					: undefined;
			const array = constant === undefined ? undefined : unwrap(constant.initializer);

			if (
				constant === undefined ||
				array === undefined ||
				!isArrayLiteralExpression(array) ||
				(constant.name !== "versions" && constant.name !== "releases")
			) {
				report(
					source,
					statement,
					"UnsupportedIndex",
					'An index can hold only imports and the exported arrays "versions" and "releases".',
				);
				continue;
			}

			if (lists.has(constant.name)) {
				report(
					source,
					statement,
					"UnsupportedIndex",
					`The index declares "${constant.name}" more than once.`,
				);
				continue;
			}

			lists.set(constant.name, array.elements);
		}

		const versionElements = lists.get("versions");

		if (versionElements === undefined) {
			report(source, file, "UnsupportedIndex", 'The index does not export "versions".');

			return undefined;
		}

		const imports = importsOf(source);

		/** An imported `make(first, …)` constant, with its first argument. */
		const readEntry = (element: Expression, tag: "Version" | "Release") =>
			Effect.gen(function* () {
				const imported = isIdentifier(element) ? imports.get(element.text) : undefined;
				const specifier = imported?.statement.node;
				const resolved =
					specifier !== undefined && isStringLiteral(specifier)
						? yield* ask(() =>
								project.program.getResolvedModuleFromModuleSpecifier(
									specifier,
									file.fileName,
								),
							)
						: undefined;
				const target =
					resolved === undefined
						? undefined
						: yield* reader.localPathOf(resolved.resolvedFileName);
				const declared = yield* reader.declarationOf(source, element);
				const initializer = declared?.declaration.initializer;
				const call = initializer === undefined ? undefined : unwrap(initializer);

				if (
					imported === undefined ||
					target === undefined ||
					areas.areaOf(target) !== "history" ||
					declared === undefined ||
					call === undefined ||
					!isCallExpression(call) ||
					(yield* reader.literalPropertyOf(source, element, "_tag")) !== tag ||
					!(yield* reader.isOwn(declared.source, unwrap(call.expression), [tag], "make"))
				) {
					report(
						source,
						element,
						"UnsupportedIndex",
						`List a ${tag}.make constant imported from a version module.`,
					);

					return undefined;
				}

				return {
					declared,
					first: call.arguments[0],
					module: { path: target, exportName: imported.name.imported },
				};
			});

		const versions: Array<{
			readonly id: string;
			readonly element: Expression;
			readonly key: string;
			readonly module: Module;
		}> = [];

		for (const element of versionElements) {
			const entry = yield* readEntry(element, "Version");

			if (entry === undefined) continue;

			const { declared, first, module } = entry;
			const id =
				first === undefined ? undefined : yield* reader.stringOf(declared.source, first);

			if (id === undefined || versions.some((version) => version.id === id)) {
				report(
					source,
					element,
					"UnsupportedIndex",
					id === undefined
						? "Write the version id as a string literal."
						: `The index lists version ${id} twice.`,
					id === undefined ? [] : [id],
				);
				continue;
			}

			versions.push({ id, element, key: declarationKey(declared), module });
		}

		const releaseElements = lists.get("releases");
		const releases = new Map<string, Module>();

		for (const element of releaseElements ?? []) {
			const entry = yield* readEntry(element, "Release");

			if (entry === undefined) continue;

			const { declared, first, module } = entry;
			const released =
				first === undefined
					? undefined
					: yield* reader.declarationOf(declared.source, first);
			const key = released === undefined ? undefined : declarationKey(released);
			const version = versions.find((candidate) => candidate.key === key);

			if (version === undefined) {
				report(
					source,
					element,
					"UnlistedRelease",
					'This release belongs to a version that "versions" does not list.',
				);
			} else if (releases.has(version.id)) {
				report(
					source,
					element,
					"DuplicateRelease",
					`Version ${version.id} has more than one release.`,
					[version.id],
				);
			} else releases.set(version.id, module);
		}

		// Only the first version can predate release metadata.
		for (const { element, id } of releaseElements === undefined ? [] : versions.slice(1)) {
			if (!releases.has(id))
				report(source, element, "MissingRelease", `Version ${id} has no release.`, [id]);
		}

		return valid
			? ({
					package: packageName,
					path,
					generated: file.text.startsWith(GenConfig.headerPrefix),
					annotated: releaseElements !== undefined,
					versions: versions.map(({ id, module }) => ({
						id,
						...module,
						release: releases.get(id),
					})),
				} satisfies VersionIndex)
			: undefined;
	});
