import { Order } from "effect";

/**
 * `"info"` never fails a run, even one that treats warnings as errors. Use it for results
 * such as a search that matched nothing.
 *
 * @since @next
 */
export type Severity = "error" | "warning" | "info";

/**
 * `line` and `column` both start at 1. A column counts UTF-16 code units, as JavaScript
 * string offsets do, so a tab counts as one column and most emoji as two.
 *
 * @since @next
 */
export type Position = {
	readonly line: number;
	readonly column: number;
};

/**
 * `end` is exclusive. A span whose `start` equals its `end` marks a point between two
 * characters.
 *
 * @since @next
 */
export type Span = {
	readonly start: Position;
	readonly end: Position;
};

/** @since @next */
export type Location = {
	/** Relative to the root the diagnostic was produced for, with `/` separators. */
	readonly path: string;
	/** Omitted when the diagnostic is about the whole file. */
	readonly span?: Span;
};

/** @since @next */
export type RelatedLocation = {
	readonly location: Location;
	readonly message: string;
};

/** @since @next */
export type Details<D = unknown> = {
	readonly message: string;
	/** Identifiers of what the diagnostic is about, such as versions or packages. */
	readonly subjects?: ReadonlyArray<string>;
	readonly location?: Location;
	readonly related?: ReadonlyArray<RelatedLocation>;
	/** Suggestions for the reader, one per entry. */
	readonly hints?: ReadonlyArray<string>;
	readonly data?: D;
};

/**
 * Each feature declares its own reasons and the data that goes with them.
 *
 * @example
 * ```ts
 * type SearchDiagnostic =
 * 	| Diagnostic.Diagnostic<"NoMatches", { readonly filesInspected: number }>
 * 	| Diagnostic.Diagnostic<"UnreadableFile">;
 * ```
 *
 * @since @next
 */
export type Diagnostic<R extends string = string, D = unknown> = Details<D> & {
	readonly severity: Severity;
	readonly reason: R;
};

const make =
	(severity: Severity) =>
	<const R extends string, D = unknown>(
		reason: R,
		// Read each field instead of spreading. Details can be an `Error`, whose message a
		// spread leaves out.
		{ message, subjects, location, related, hints, data }: Details<D>,
	): Diagnostic<R, D> => ({
		severity,
		reason,
		message,
		...(subjects === undefined ? {} : { subjects }),
		...(location === undefined ? {} : { location }),
		...(related === undefined ? {} : { related }),
		...(hints === undefined ? {} : { hints }),
		...(data === undefined ? {} : { data }),
	});

/**
 * @example
 * ```ts
 * Diagnostic.error("DuplicateVersion", {
 * 	message: 'Version "1.2.0" is registered more than once.',
 * 	subjects: ["1.2.0"],
 * });
 * ```
 *
 * @since @next
 */
export const error = make("error");

/** @since @next */
export const warning = make("warning");

/**
 * @example
 * ```ts
 * Diagnostic.info("NoMatches", {
 * 	message: "No files matched.",
 * 	data: { filesInspected: 24, replacements: 0 },
 * });
 * ```
 *
 * @since @next
 */
export const info = make("info");

const severityRank = { error: 0, warning: 1, info: 2 } as const satisfies Record<Severity, number>;

const spanKey = ({ start, end }: Span) => [start.line, start.column, end.line, end.column];

/**
 * Sorts by path, span, severity from `"error"` to `"info"`, reason, subjects, and message.
 * Diagnostics without a location come before those with one, and whole-file diagnostics
 * before those with a span. `related`, `hints`, and `data` are not compared.
 *
 * @since @next
 */
export const order: Order.Order<Diagnostic> = Order.combineAll([
	Order.mapInput(Order.Array(Order.String), ({ location }: Diagnostic) =>
		location === undefined ? [] : [location.path],
	),
	Order.mapInput(Order.Array(Order.Number), ({ location }: Diagnostic) =>
		location?.span === undefined ? [] : spanKey(location.span),
	),
	Order.mapInput(Order.Number, ({ severity }: Diagnostic) => severityRank[severity]),
	Order.mapInput(Order.String, ({ reason }: Diagnostic) => reason),
	Order.mapInput(Order.Array(Order.String), ({ subjects }: Diagnostic) => subjects ?? []),
	Order.mapInput(Order.String, ({ message }: Diagnostic) => message),
]);
