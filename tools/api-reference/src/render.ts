import type { CommentDisplayPart, ContainerReflection } from "typedoc";
import { Comment, DeclarationReflection, ReferenceReflection, ReflectionKind } from "typedoc";

import { codeBlock, document, escapeText, frontmatter, inlineCode } from "./mdx.ts";
import type { Entry, Package } from "./packages.ts";
import type { Conversion, Module } from "./typedoc.ts";

/** A generated file, with a `/`-separated path relative to the package's directory. */
export type Page = {
	readonly path: string;
	readonly contents: string;
};

const json = (value: unknown) => `${JSON.stringify(value, null, "\t")}\n`;

const renderParts = (parts: ReadonlyArray<CommentDisplayPart>) =>
	parts
		.map((part) => {
			if (part.kind === "code") return part.text;

			if (part.kind === "inline-tag") return inlineCode(part.text);

			return escapeText(part.text);
		})
		.join("")
		.trim();

const plainText = (parts: ReadonlyArray<CommentDisplayPart>) =>
	parts
		.map((part) => (part.kind === "code" ? part.text.replace(/`/g, "") : part.text))
		.join("")
		.replace(/\s+/g, " ")
		.trim();

/** `@since @next` reaches TypeDoc as an empty `@since` followed by an `@next` tag. */
const sinceOf = (comment: Comment) => {
	const tag = comment.getTag("@since");

	if (tag === undefined) return undefined;

	const version = Comment.combineDisplayParts(tag.content).trim();

	if (version !== "") return version;

	return comment.getTag("@next") === undefined ? undefined : "@next";
};

const titleOf = (tag: string) => `${tag.charAt(1).toUpperCase()}${tag.slice(2)}`;

const renderTags = (comment: Comment) => {
	const blocks: Array<string> = [];

	for (const tag of comment.blockTags) {
		if (tag.tag === "@since" || tag.tag === "@next") continue;

		blocks.push(`**${titleOf(tag.tag)}**`, renderParts(tag.content));
	}

	const since = sinceOf(comment);

	if (since !== undefined) blocks.push(`**Since** ${inlineCode(since)}`);

	return blocks;
};

const renderComment = (comment: Comment | undefined) =>
	comment === undefined ? [] : [renderParts(comment.summary), ...renderTags(comment)];

const commentOf = (reflection: DeclarationReflection) =>
	reflection.comment ?? reflection.signatures?.find((signature) => signature.comment)?.comment;

type Export = {
	readonly name: string;
	/** The container's child, which can be a reference to `reflection`. */
	readonly child: DeclarationReflection;
	readonly reflection: DeclarationReflection;
};

/** The exports of a container, with references replaced by what they point to. */
const exportsOf = (container: ContainerReflection): ReadonlyArray<Export> =>
	(container.children ?? []).flatMap((child) => {
		const target =
			child instanceof ReferenceReflection ? child.tryGetTargetReflectionDeep() : child;

		return target instanceof DeclarationReflection
			? { name: child.name, child, reflection: target }
			: [];
	});

const isNamespace = (reflection: DeclarationReflection) =>
	reflection.kindOf([ReflectionKind.Module, ReflectionKind.Namespace]);

const heading = (depth: number, text: string) =>
	`${"#".repeat(Math.min(depth, 6))} ${escapeText(text)}`;

const renderExports = (
	container: ContainerReflection,
	prefix: string,
	depth: number,
	conversion: Conversion,
): ReadonlyArray<string> => {
	const blocks: Array<string> = [];
	const exports = exportsOf(container);
	// A type and a value can share a name; they share a section.
	const rendered = new Set<string>();

	for (const { name, reflection } of exports) {
		const qualified = `${prefix}${name}`;

		if (isNamespace(reflection)) {
			blocks.push(
				heading(depth, qualified),
				...renderComment(reflection.comment),
				...renderExports(reflection, `${qualified}.`, depth + 1, conversion),
			);
			continue;
		}

		if (rendered.has(name)) continue;

		rendered.add(name);
		blocks.push(heading(depth, qualified));

		for (const member of exports) {
			if (member.name !== name || isNamespace(member.reflection)) continue;

			const declaration = conversion.declarationOf(member.reflection);

			if (declaration !== undefined) blocks.push(codeBlock(declaration));

			blocks.push(...renderComment(commentOf(member.reflection)));
		}
	}

	return blocks;
};

const typeKinds = [ReflectionKind.TypeAlias, ReflectionKind.Interface];

const importList = (keyword: string, names: ReadonlyArray<string>, specifier: string) => {
	if (names.length === 0) return [];

	const line = `${keyword} { ${names.join(", ")} } from "${specifier}";`;

	if (line.length <= 100) return [line];

	return [
		`${keyword} {\n${names.map((name) => `\t${name},`).join("\n")}\n} from "${specifier}";`,
	];
};

const renderImport = (module: Module, conversion: Conversion) => {
	const exports = exportsOf(module.reflection);
	const values = new Set(
		exports.flatMap(({ name, child, reflection }) =>
			reflection.kindOf(typeKinds) || conversion.isTypeOnly(child) ? [] : name,
		),
	);
	const types = new Set(exports.flatMap(({ name }) => (values.has(name) ? [] : name)));
	const lines = [
		...importList("import", [...values], module.entry.specifier),
		...importList("import type", [...types], module.entry.specifier),
	];

	return lines.length === 0 ? "" : codeBlock(lines.join("\n"));
};

const descriptionOf = (pkg: Package, module: Module) => {
	const summary = module.comment === undefined ? "" : plainText(module.comment.summary);

	if (summary !== "") return summary;

	if (module.entry.subpath === "." && pkg.description !== undefined) return pkg.description;

	return `API reference for ${module.entry.specifier}.`;
};

/**
 * The page path of an entry point inside its package directory. An entry point that
 * other entry points nest under becomes the index page of their directory.
 */
const segmentsOf = (entry: Entry, entries: ReadonlyArray<Entry>) => {
	if (entry.subpath === ".") return ["index"];

	const segments = entry.subpath.slice(2).split("/");
	const nests = entries.some((other) => other.subpath.startsWith(`${entry.subpath}/`));

	return nests ? [...segments, "index"] : segments;
};

const renderModule = (pkg: Package, module: Module, conversion: Conversion) =>
	document([
		frontmatter({ title: module.entry.specifier, description: descriptionOf(pkg, module) }),
		renderImport(module, conversion),
		// The summary is the page's description, so only the tags follow the import.
		...(module.comment === undefined ? [] : renderTags(module.comment)),
		...renderExports(module.reflection, "", 2, conversion),
	]);

export type RenderOptions = {
	/** The title of the package's `meta.json`. Defaults to `API Reference`. */
	readonly title?: string;
};

/**
 * The pages of one package: one per entry point, and a `meta.json`. A package with one
 * entry point gets a single `index.mdx` and a `meta.json` without `pages`, so the
 * folder links straight to it.
 */
export const renderPackage = (
	pkg: Package,
	conversion: Conversion,
	options: RenderOptions = {},
): ReadonlyArray<Page> => {
	const title = options.title ?? "API Reference";
	const entries = conversion.modules.map((module) => module.entry);
	const single = entries.length === 1;
	const pages = conversion.modules.map((module) => ({
		path: `${(single ? ["index"] : segmentsOf(module.entry, entries)).join("/")}.mdx`,
		contents: renderModule(pkg, module, conversion),
	}));
	const order = [...new Set(entries.map((entry) => segmentsOf(entry, entries)[0] ?? "index"))];
	const meta = single
		? { title }
		: {
				title,
				defaultOpen: true,
				pages: [
					...order.filter((page) => page === "index"),
					...order.filter((page) => page !== "index"),
				],
			};

	return [{ path: "meta.json", contents: json(meta) }, ...pages];
};
