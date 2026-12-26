import { selectionOf, step } from "./operation.ts";
import type { ContextOf, NoPackage, PackageOption, Returned, StepOptions } from "./operation.ts";
import type { File, Reads, Scope, Selection, Step } from "./step.ts";

/** @since @next */
export type ContentOptions<C, M extends object = object, R = unknown> = StepOptions<M, R> &
	Selection & {
		/** The literal text to replace. */
		readonly match: string;
		/** A callback runs once for each file that contains `match`. */
		readonly with: string | ((context: C & File) => Returned<string>);
	};

/**
 * Replaces every occurrence of a literal text. Finding none is reported as a notice.
 *
 * @example
 * ```ts
 * Replace.content({
 * 	package: widgets,
 * 	files: ["./README.md", "docs/**\/*.md"],
 * 	match: "{{version}}",
 * 	with: ({ version }) => version,
 * });
 * ```
 *
 * @since @next
 */
export function content(
	options: Selection & { readonly match: string; readonly with: string } & NoPackage,
): Step<Scope>;
export function content<M extends object = object, R = unknown>(
	options: ContentOptions<ContextOf<"package", M, R>, M, R> & PackageOption,
): Step<"workspace", Reads<M, R>>;
export function content<M extends object = object, R = unknown, S extends Scope = "package">(
	options: ContentOptions<ContextOf<S, M, R>, M, R> & NoPackage,
): Step<S, Reads<M, R>>;
export function content({
	files,
	exclude,
	match,
	with: replacement,
	package: pkg,
}: ContentOptions<never> & Partial<PackageOption>) {
	return step(
		{
			kind: "Replace.content",
			selection: selectionOf({ files, exclude }),
			match,
			with: replacement,
		},
		pkg,
	);
}

/**
 * Replaces `@since @next` with the package version in the doc comments of `.ts`, `.tsx`,
 * `.mts`, and `.cts` files. Other mentions, such as those in strings and code examples, stay as
 * they are, and so does a tag that cannot be told apart from one. `ReleaseFiles.stage` lists
 * both in a notice. The files must have no syntax errors.
 *
 * `files` defaults to `./src/**\/*`.
 *
 * @example
 * ```ts
 * ReleaseStep.each(Replace.since());
 * ```
 *
 * @since @next
 */
export function since(options?: Partial<Selection> & NoPackage): Step<"package">;
export function since(options: Partial<Selection> & PackageOption): Step;
export function since({
	files = "./src/**/*",
	exclude,
	package: pkg,
}: Partial<Selection> & Partial<PackageOption> = {}) {
	return step({ kind: "Replace.since", selection: selectionOf({ files, exclude }) }, pkg);
}
