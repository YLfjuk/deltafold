import { Cause } from "effect";

import * as PackageConfig from "../../../configs/package.ts";
import type { Any as AnyChange } from "../../../foundation/change.ts";
import type { Any as AnyPlan, Explanation, Occurrence, Step } from "../../../foundation/plan.ts";
import type { Executor } from "../../execution/index.ts";
import type { History } from "../../planning/index.ts";

// JSON projections for `schemaVersion` 1. Absent values are `null`, never omitted. Action
// payloads are not included: they are package-defined values without a runtime schema.

export const issue = (value: History.Issue) => ({
	tag: value._tag,
	subject: value.subject,
	message: value.message,
});

/** Runs a projection that may throw on hostile values, such as getters or proxies. */
const attempt = <A>(project: () => A, fallback: A): A => {
	try {
		return project();
	} catch {
		return fallback;
	}
};

type Json =
	| null
	| boolean
	| number
	| string
	| ReadonlyArray<Json>
	| { readonly [key: string]: Json };

/** Names a value that JSON cannot hold, such as `[Date]`, `[Map]`, or `[BigInt]`. */
const marker = (value: unknown) => {
	if (typeof value === "function") return "[Function]";

	if (typeof value !== "object" || value === null) {
		return `[${typeof value === "bigint" ? "BigInt" : typeof value === "symbol" ? "Symbol" : String(value)}]`;
	}

	const name: unknown = attempt(() => Object.getPrototypeOf(value)?.constructor?.name, undefined);

	return `[${typeof name === "string" && name !== "" ? name : "Object"}]`;
};

/**
 * Keeps plain JSON values, turns `undefined` into `null`, and replaces any other value with
 * a type marker, so its key stays visible.
 */
const plain = (value: unknown, seen: ReadonlySet<object> = new Set()): Json =>
	attempt((): Json => {
		if (value === undefined || value === null) return null;

		if (typeof value === "boolean" || typeof value === "string") return value;

		if (typeof value === "number") return Number.isFinite(value) ? value : marker(value);

		if (typeof value !== "object") return marker(value);

		if (seen.has(value)) return "[Circular]";

		const inner = new Set([...seen, value]);

		if (Array.isArray(value)) return value.map((item: unknown) => plain(item, inner));

		const prototype: unknown = Object.getPrototypeOf(value);

		if (prototype !== Object.prototype && prototype !== null) return marker(value);

		return Object.fromEntries(
			Object.entries(value).map(([key, field]: [string, unknown]) => [
				key,
				plain(field, inner),
			]),
		);
	}, "[Unreadable]");

const change = (value: AnyChange) => ({
	id: value.id,
	description: value.description,
	metadata: plain(value.metadata),
	reverts: value.reverts.map((reverted) => reverted.id),
	backportOf: value.backportOf?.id ?? null,
});

const occurrence = (value: Occurrence, step: string | null) => ({
	id: value.id,
	step,
	action: value.action.id,
	kind: value.action.kind,
	description: value.action.description,
	migration: value.migration.id,
	direction: value.direction,
	origin:
		value.origin._tag === "Declared"
			? { type: "declared" as const }
			: {
					type: "replacement" as const,
					rule: value.origin.rule.id,
					replaces: value.origin.replaces.map((replaced) => replaced.id),
				},
});

/** In plan order. */
export const occurrencesOf = (plan: AnyPlan, step: Step) =>
	plan.occurrences.filter(
		(entry) => entry.migration.id === step.migration.id && entry.direction === step.direction,
	);

/** Keyed by occurrence ID. */
const stepIds = (plan: AnyPlan) =>
	new Map(
		plan.steps.flatMap((step) =>
			occurrencesOf(plan, step).map((entry): [string, string] => [entry.id, step.id]),
		),
	);

const explanation = (value: Explanation) =>
	value._tag === "Rewrite"
		? {
				type: "rewrite" as const,
				rule: value.rule.id,
				removed: value.removed.map((entry) => entry.id),
				produced: value.produced.map((entry) => entry.id),
			}
		: {
				type: "omitted-step" as const,
				migration: value.migration.id,
				direction: value.direction,
				reason: value.reason,
			};

export const plan = (value: AnyPlan) => {
	const steps = stepIds(value);

	return {
		from: value.from.id,
		to: value.to.id,
		direction: value.direction,
		route: value.route.id,
		steps: value.steps.map((step) => ({
			id: step.id,
			migration: step.migration.id,
			direction: step.direction,
			from: step.from.id,
			to: step.to.id,
			omitted: step.omitted,
			occurrences: occurrencesOf(value, step).map((entry) => entry.id),
		})),
		occurrences: value.occurrences.map((entry) =>
			occurrence(entry, steps.get(entry.id) ?? null),
		),
		changes: value.changes.map(change),
		explanations: value.explanations.map(explanation),
	};
};

export const destination = (value: History.Destination) => ({
	version: value.version.id,
	routes: value.routes,
});

const stringField = (value: unknown, key: string) =>
	attempt(() => {
		if (typeof value !== "object" || value === null || !(key in value)) return undefined;

		const field: unknown = Reflect.get(value, key);

		return typeof field === "string" ? field : undefined;
	}, undefined);

export type EncodedError = {
	readonly tag: string;
	readonly message: string;
	readonly code: string | null;
	readonly cause?: EncodedError;
};

/** Errors that wrap an unrecognized rejection, which is kept one level deep. */
const wrappers = new Set([
	`${PackageConfig.name}/UnexpectedHandlerError`,
	`${PackageConfig.name}/UnexpectedInteractionError`,
]);

/**
 * Reduces a failure to its tag, message, and Node.js-style `code`, without stacks or other
 * fields. A wrapper of an unrecognized rejection keeps one reduced level of its cause.
 * Never throws: a value that cannot be read or converted is reported as unprintable.
 */
export const error = (value: unknown): EncodedError => reduce(value, true);

const reduce = (value: unknown, withCause: boolean): EncodedError => {
	const tag =
		stringField(value, "_tag") ??
		stringField(value, "name") ??
		(value === null ? "null" : typeof value);
	const message =
		stringField(value, "message") ?? attempt(() => String(value), "Unprintable value");
	const base = { tag, message, code: stringField(value, "code") ?? null };

	if (!withCause || !wrappers.has(tag) || typeof value !== "object" || value === null) {
		return base;
	}

	const cause: unknown = attempt(() => Reflect.get(value, "cause"), undefined);

	// One level only, so a cause that refers back to its wrapper cannot recurse.
	return cause === undefined ? base : { ...base, cause: reduce(cause, false) };
};

/** The typed error, or the squashed cause for defects. */
export const outcomeError = (value: {
	readonly error: unknown;
	readonly cause: Cause.Cause<unknown>;
}) => error(value.error ?? Cause.squash(value.cause));

export const statusByTag = {
	Completed: "completed",
	Declined: "declined",
	Skipped: "skipped",
	Failed: "failed",
	Interrupted: "interrupted",
	Unattempted: "unattempted",
	WouldExecute: "would-execute",
	WouldSkip: "would-skip",
	Undetermined: "undetermined",
	PreparationFailed: "preparation-failed",
} as const satisfies Record<Executor.Outcome["_tag"], string>;

export type OutcomeStatus = (typeof statusByTag)[Executor.Outcome["_tag"]];

const statuses = Object.values(statusByTag);

const outcome = (value: Executor.Outcome) => {
	switch (value._tag) {
		case "Completed": {
			return value.performer === "manual"
				? {
						status: statusByTag.Completed,
						performer: value.performer,
						confirmation: value.confirmation,
					}
				: { status: statusByTag.Completed, performer: value.performer };
		}
		case "Declined": {
			return { status: statusByTag.Declined };
		}
		case "Skipped": {
			return { status: statusByTag.Skipped, reason: value.reason };
		}
		case "Failed": {
			return { status: statusByTag.Failed, phase: value.phase, error: outcomeError(value) };
		}
		case "Interrupted": {
			return {
				status: statusByTag.Interrupted,
				phase: value.phase,
				reason: value.reason,
				settled: value.settled,
			};
		}
		case "Unattempted": {
			return { status: statusByTag.Unattempted };
		}
		case "WouldExecute": {
			return {
				status: statusByTag.WouldExecute,
				evaluated: value.evaluated,
				performer: value.performer,
			};
		}
		case "WouldSkip": {
			return { status: statusByTag.WouldSkip, reason: value.reason };
		}
		case "Undetermined": {
			return {
				status: statusByTag.Undetermined,
				reason: value.reason,
				performer: value.performer,
			};
		}
	}

	return { status: statusByTag.PreparationFailed, error: outcomeError(value) };
};

/** Includes zeros, in a stable order. */
export const counts = (entries: ReadonlyArray<Executor.OccurrenceReport>) => {
	const result = new Map<OutcomeStatus, number>(statuses.map((status) => [status, 0]));

	for (const entry of entries) {
		const status = outcome(entry.outcome).status;
		result.set(status, (result.get(status) ?? 0) + 1);
	}

	return result;
};

/** Interrupted occurrences that may still be changing external state. */
export const unsettled = (value: Executor.Report) =>
	value.occurrences.flatMap((entry) =>
		entry.outcome._tag === "Interrupted" && !entry.outcome.settled ? entry.occurrence.id : [],
	);

/** Reduces observer failures to plain fields. */
export const report = (value: Executor.Report, resolved: AnyPlan) => {
	const steps = stepIds(resolved);

	return {
		mode: value.mode,
		status: value.status,
		from: value.from,
		to: value.to,
		route: value.route,
		bodiesStarted: value.bodiesStarted,
		persistence: value.persistence,
		summary: Object.fromEntries(counts(value.occurrences)),
		unsettled: unsettled(value),
		observation: value.observation.map((entry) => ({
			observer: entry.observer,
			event: entry.event,
			seq: entry.seq,
			reason: entry.reason,
			error: error(Cause.squash(entry.cause)),
		})),
		occurrences: value.occurrences.map((entry) => ({
			...occurrence(entry.occurrence, steps.get(entry.occurrence.id) ?? null),
			outcome: outcome(entry.outcome),
		})),
	};
};
