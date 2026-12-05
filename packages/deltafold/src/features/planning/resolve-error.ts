import { Predicate, Schema } from "effect";

import * as PackageConfig from "../../configs/package.ts";
import { RequestDirection } from "../../foundation/plan.ts";
import type { Issue } from "./validate.ts";

/** @since 0.0.1 */
export type RouteSummary = {
	/** Pass this as the `route` option to select the route. */
	readonly id: string;
	readonly migrations: ReadonlyArray<string>;
	readonly shortcuts: ReadonlyArray<string>;
	/** Optimized action count, or `undefined` when the route failed to optimize. */
	readonly actions: number | undefined;
	readonly cost: number;
	readonly failure: string | undefined;
};

/**
 * An ancestry hop with no declared route in the requested direction.
 *
 * @since 0.0.1
 */
export type Blocker = {
	readonly from: string;
	readonly to: string;
	readonly reason: string;
};

const hasStrings = (value: unknown, keys: ReadonlyArray<string>) =>
	keys.every((key) => Predicate.hasProperty(value, key) && Predicate.isString(value[key]));

const isIssue = (value: unknown): value is Issue =>
	hasStrings(value, ["_tag", "subject", "message"]);

const isBlocker = (value: unknown): value is Blocker => hasStrings(value, ["from", "to", "reason"]);

const isRouteSummary = (value: unknown): value is RouteSummary => hasStrings(value, ["id"]);

/** @since 0.0.1 */
export class InvalidHistory extends Schema.TaggedError<
	InvalidHistory,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/InvalidHistory`, {
	issues: Schema.Array(Schema.declare(isIssue)),
}) {
	override get message() {
		return `The history has ${this.issues.length} declaration issue(s): ${this.issues
			.map((issue) => issue.message)
			.join(" ")}`;
	}
}

/** @since 0.0.1 */
export class UnknownVersion extends Schema.TaggedError<
	UnknownVersion,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/UnknownVersion`, {
	version: Schema.String,
	known: Schema.Array(Schema.String),
}) {
	override get message() {
		return `Version "${this.version}" is not registered in the history.`;
	}
}

/**
 * Missing routes never imply zero work; declare `Migration.noop` for a supported
 * zero-work transition.
 *
 * @since 0.0.1
 */
export class UnsupportedRoute extends Schema.TaggedError<
	UnsupportedRoute,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/UnsupportedRoute`, {
	from: Schema.String,
	to: Schema.String,
	direction: RequestDirection,
	/** Versions that are reachable from `from` in the requested direction. */
	reachable: Schema.Array(Schema.String),
	/** Reachable versions closest to `to` along release ancestry. Ties are all listed. */
	closest: Schema.Array(Schema.String),
	blockers: Schema.Array(Schema.declare(isBlocker)),
}) {
	override get message() {
		const closest =
			this.closest.length === 0 ? "" : ` Closest reachable: ${this.closest.join(", ")}.`;

		return `No declared ${this.direction} route from "${this.from}" to "${this.to}".${closest}`;
	}
}

/** @since 0.0.1 */
export class AmbiguousRoute extends Schema.TaggedError<
	AmbiguousRoute,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/AmbiguousRoute`, {
	from: Schema.String,
	to: Schema.String,
	candidates: Schema.Array(Schema.declare(isRouteSummary)),
	policy: Schema.UndefinedOr(Schema.String),
}) {
	override get message() {
		const ids = this.candidates.map((candidate) => `"${candidate.id}"`).join(", ");
		const reason =
			this.policy === undefined ? "" : ` after applying the "${this.policy}" policy`;

		return `${this.candidates.length} routes connect "${this.from}" and "${this.to}"${reason}: ${ids}. Select one with the \`route\` option, or choose a route policy.`;
	}
}

/** @since 0.0.1 */
export class UnknownRoute extends Schema.TaggedError<
	UnknownRoute,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/UnknownRoute`, {
	route: Schema.String,
	candidates: Schema.Array(Schema.declare(isRouteSummary)),
}) {
	override get message() {
		return `No candidate route has the identifier "${this.route}". Candidates: ${this.candidates
			.map((candidate) => `"${candidate.id}"`)
			.join(", ")}.`;
	}
}

/** @since 0.0.1 */
export class RewriteCycle extends Schema.TaggedError<
	RewriteCycle,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/RewriteCycle`, {
	route: Schema.String,
	rules: Schema.Array(Schema.String),
	actions: Schema.String,
}) {
	override get message() {
		return `Rules ${this.rules.map((rule) => `"${rule}"`).join(", ")} rewrite a sequence back into itself on route "${this.route}".`;
	}
}

/**
 * Rules can produce different results depending on which applies first.
 *
 * @since 0.0.1
 */
export class ConflictingRewrites extends Schema.TaggedError<
	ConflictingRewrites,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/ConflictingRewrites`, {
	route: Schema.String,
	outcomes: Schema.Array(
		Schema.Struct({ actions: Schema.String, rules: Schema.Array(Schema.String) }),
	),
}) {
	override get message() {
		return `Rules produce ${this.outcomes.length} different results on route "${this.route}", depending on the order they apply in.`;
	}
}

/**
 * Optimization explored too many states or chained too many rule applications, for
 * example because a rule keeps growing the sequence.
 *
 * @since 0.0.1
 */
export class RewriteLimitExceeded extends Schema.TaggedError<
	RewriteLimitExceeded,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/RewriteLimitExceeded`, {
	route: Schema.String,
	limit: Schema.Literals(["states", "depth"]),
	value: Schema.Finite,
}) {
	override get message() {
		return this.limit === "states"
			? `Optimizing route "${this.route}" explored more than ${this.value} states.`
			: `Optimizing route "${this.route}" chained more than ${this.value} rule applications.`;
	}
}

/** @since 0.0.1 */
export class TooManyRoutes extends Schema.TaggedError<
	TooManyRoutes,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/TooManyRoutes`, {
	from: Schema.String,
	to: Schema.String,
	limit: Schema.Finite,
}) {
	override get message() {
		return `More than ${this.limit} routes connect "${this.from}" and "${this.to}".`;
	}
}

/** @since 0.0.1 */
export type RewriteError = RewriteCycle | ConflictingRewrites | RewriteLimitExceeded;

/** @since 0.0.1 */
export type ResolveError =
	| InvalidHistory
	| UnknownVersion
	| UnsupportedRoute
	| AmbiguousRoute
	| UnknownRoute
	| TooManyRoutes
	| RewriteError;
