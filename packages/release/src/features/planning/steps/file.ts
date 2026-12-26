import { selectionOf, step } from "./operation.ts";
import type { ContextOf, NoPackage, PackageOption, Returned, StepOptions } from "./operation.ts";
import type { File, Reads, Scope, Selection, Step } from "./step.ts";

export type { File } from "./step.ts";

/** @since @next */
export type CreateOptions<C, M extends object = object, R = unknown> = StepOptions<M, R> & {
	/** Must not exist yet. `./` and `../` start at the package directory. */
	readonly path: string | ((context: C) => Returned<string>);
	readonly content: string | ((context: C) => Returned<string>);
};

type StaticCreate = { readonly path: string; readonly content: string };

/**
 * @example
 * ```ts
 * ReleaseStep.for(
 * 	widgets,
 * 	File.create({
 * 		path: ({ version }) => `blog/widgets-${version}.md`,
 * 		content: ({ version, changes }) =>
 * 			`# widgets ${version}\n\n${changes.map((change) => change.description).join("\n\n")}\n`,
 * 	}),
 * );
 * ```
 *
 * @since @next
 */
export function create(options: StaticCreate & NoPackage): Step<Scope>;
export function create<M extends object = object, R = unknown>(
	options: CreateOptions<ContextOf<"package", M, R>, M, R> & PackageOption,
): Step<"workspace", Reads<M, R>>;
export function create<M extends object = object, R = unknown, S extends Scope = "package">(
	options: CreateOptions<ContextOf<S, M, R>, M, R> & NoPackage,
): Step<S, Reads<M, R>>;
export function create({
	path,
	content,
	package: pkg,
}: CreateOptions<never> & Partial<PackageOption>) {
	return step({ kind: "File.create", path, content }, pkg);
}

/** @since @next */
export type TransformOptions<C, M extends object = object, R = unknown> = StepOptions<M, R> &
	Selection & {
		/**
		 * Returns the new content, or an object with a new `path`, `content`, or both.
		 * `undefined` skips the file.
		 */
		readonly transform: (context: C & File) => Returned<string | Partial<File> | undefined>;
	};

/**
 * Runs `transform` for each matching file, in path order.
 *
 * @example
 * ```ts
 * File.transform({
 * 	package: widgets,
 * 	files: "docs/**\/*.md",
 * 	transform: ({ path, content, version }) =>
 * 		path.endsWith("/index.md") ? undefined : content.replace("Unreleased", version),
 * });
 * ```
 *
 * @since @next
 */
export function transform<M extends object = object, R = unknown>(
	options: TransformOptions<ContextOf<"package", M, R>, M, R> & PackageOption,
): Step<"workspace", Reads<M, R>>;
export function transform<M extends object = object, R = unknown, S extends Scope = "package">(
	options: TransformOptions<ContextOf<S, M, R>, M, R> & NoPackage,
): Step<S, Reads<M, R>>;
export function transform({
	files,
	exclude,
	transform: run,
	package: pkg,
}: TransformOptions<never> & Partial<PackageOption>) {
	return step(
		{ kind: "File.transform", selection: selectionOf({ files, exclude }), transform: run },
		pkg,
	);
}

/** @since @next */
export type RenameOptions<C, M extends object = object, R = unknown> = StepOptions<M, R> &
	Selection & {
		/** The new path, which must not exist yet. `./` and `../` start at the package directory. */
		readonly to: string | ((context: C & File) => Returned<string>);
	};

/**
 * @example
 * ```ts
 * File.rename({
 * 	package: widgets,
 * 	files: "blog/widgets-next.md",
 * 	to: ({ path, version }) => path.replace("next", version),
 * });
 * ```
 *
 * @since @next
 */
export function rename(options: Selection & { readonly to: string } & NoPackage): Step<Scope>;
export function rename<M extends object = object, R = unknown>(
	options: RenameOptions<ContextOf<"package", M, R>, M, R> & PackageOption,
): Step<"workspace", Reads<M, R>>;
export function rename<M extends object = object, R = unknown, S extends Scope = "package">(
	options: RenameOptions<ContextOf<S, M, R>, M, R> & NoPackage,
): Step<S, Reads<M, R>>;
export function rename({
	files,
	exclude,
	to,
	package: pkg,
}: RenameOptions<never> & Partial<PackageOption>) {
	return step({ kind: "File.rename", selection: selectionOf({ files, exclude }), to }, pkg);
}
