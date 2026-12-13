import { Predicate, Schema } from "effect";

import type * as Action from "./action.ts";
import type * as Change from "./change.ts";
import type { Instruction } from "./instruction.ts";
import type * as Migration from "./migration.ts";
import type * as Plan from "./plan.ts";
import type * as Rule from "./rule.ts";
import type { Version } from "./version.ts";

/** Fails to compile when a value of type `T` would fail the schema. */
type Covers<T, S extends Schema.Top> = [T] extends [S["Type"]]
	? unknown
	: { readonly "~rejects values of the type": never };

/**
 * Returns `schema` unchanged. It fails to compile unless the schema accepts exactly the
 * values of type `T`, so a value the type allows never fails construction.
 */
export const exact =
	<T>() =>
	<S extends Schema.Schema<T>>(schema: S & Covers<T, S>): S =>
		schema;

type Check = (value: unknown) => boolean;

type Traversal = {
	readonly seen: Map<Check, WeakSet<object>>;
	readonly pending: Array<{ readonly check: Check; readonly value: object }>;
};

let traversal: Traversal | undefined;

const enqueue = (state: Traversal, check: Check, value: object) => {
	let seen = state.seen.get(check);

	if (seen === undefined) {
		seen = new WeakSet();
		state.seen.set(check, seen);
	}

	if (seen.has(value)) return;

	seen.add(value);
	state.pending.push({ check, value });
};

/** Runs `start` in the current walk, or in a new one that then checks every queued record. */
const walk = (start: (state: Traversal) => boolean): boolean => {
	if (traversal !== undefined) return start(traversal);

	const state: Traversal = { seen: new Map(), pending: [] };
	traversal = state;

	try {
		if (!start(state)) return false;

		for (let next = state.pending.pop(); next !== undefined; next = state.pending.pop()) {
			if (!next.check(next.value)) return false;
		}

		return true;
	} finally {
		traversal = undefined;
	}
};

/**
 * Checks values against `schema`, which accepts exactly the values of type `T`, and returns
 * them unchanged, so a field keeps the caller's object.
 *
 * A check walks every record it reaches through a queue, not recursion, so a long `previous`
 * chain cannot overflow the stack. It checks each object once, which also ends cycles, and
 * keeps no state afterward. A nested record accepts its field once the `tag` matches, and
 * the outer check fails later if the record is invalid. The members of a union that holds
 * records therefore need distinct tags.
 */
export const record =
	<T>() =>
	<S extends Schema.Schema<T>>(
		schema: S & Covers<T, S>,
		options: { readonly tag: string } | { readonly expected: string },
	) => {
		const check: Check = Schema.is<Schema.Schema<T>>(schema);
		const tag = "tag" in options ? options.tag : undefined;

		return Schema.declare(
			(value: unknown): value is T =>
				Predicate.isObjectKeyword(value) &&
				(tag === undefined || Predicate.isTagged(value, tag)) &&
				walk((state) => {
					enqueue(state, check, value);

					return true;
				}),
			{ expected: "tag" in options ? options.tag : options.expected },
		);
	};

/** An array of records, checked in one walk so that records the entries share are checked once. */
export const Records = <T>(item: Schema.Schema<T>) => {
	const is = Schema.is(item);

	return Schema.declare(
		(value: unknown): value is ReadonlyArray<T> =>
			Array.isArray(value) && walk(() => value.every((entry: unknown) => is(entry))),
		{ expected: "array" },
	);
};

const Text = Schema.TaggedStruct("Text", { text: Schema.String });

const ActionOf = <P extends Schema.Top>(payload: P) =>
	Schema.TaggedStruct("Action", {
		id: Schema.String,
		kind: Schema.String,
		payload,
		description: Schema.String,
	});

const AnyAction = record<Action.Any>()(ActionOf(Schema.Unknown), { tag: "Action" });

const Ref = Schema.TaggedStruct("ActionRef", { action: AnyAction });

const AnyInstruction = record<Instruction>()(
	Schema.TaggedStruct("Instruction", {
		action: AnyAction,
		content: Schema.Array(Schema.Union([Text, Ref])),
	}),
	{ tag: "Instruction" },
);

// History validation uses `Number.isInteger`. `Schema.Int` would also reject unsafe
// integers such as 2 ** 53.
const Concurrency = Schema.Union([
	Schema.Finite.check(
		Schema.makeFilter((n: number) => Number.isInteger(n), { expected: "an integer" }),
		Schema.isGreaterThan(0),
	),
	Schema.Literal("unbounded"),
]);

const AnyParallel: Schema.Schema<Action.Parallel> = record<Action.Parallel>()(
	Schema.TaggedStruct("Parallel", {
		branches: Schema.Array(Schema.suspend(() => AnyStep)),
		concurrency: Concurrency,
	}),
	{ tag: "Parallel" },
);

const AnySequence: Schema.Schema<Action.Sequence> = record<Action.Sequence>()(
	Schema.TaggedStruct("Sequence", {
		children: Schema.Array(Schema.suspend(() => AnyStep)),
	}),
	{ tag: "Sequence" },
);

const AnyStep = exact<Action.Step>()(
	Schema.Union([AnyAction, AnyInstruction, AnySequence, AnyParallel]),
);

const AnyChange: Schema.Schema<Change.Any> = record<Change.Any>()(
	Schema.TaggedStruct("Change", {
		id: Schema.String,
		metadata: Schema.declare(Predicate.isObjectKeyword, { expected: "object" }),
		description: Schema.String,
		reverts: Schema.Array(Schema.suspend(() => AnyChange)),
		backportOf: Schema.UndefinedOr(Schema.suspend(() => AnyChange)),
	}),
	{ tag: "Change" },
);

const AnyVersion: Schema.Schema<Version> = record<Version>()(
	Schema.TaggedStruct("Version", {
		id: Schema.String,
		previous: Schema.UndefinedOr(Schema.suspend(() => AnyVersion)),
		changes: Schema.Array(AnyChange),
	}),
	{ tag: "Version" },
);

const Content = Schema.Array(Schema.Union([Text, Ref, AnyStep]));

const AnyMigration = record<Migration.Any>()(
	Schema.TaggedStruct("Migration", {
		id: Schema.String,
		from: AnyVersion,
		to: AnyVersion,
		addresses: Schema.Array(AnyChange),
		noop: Schema.Boolean,
		cost: Schema.UndefinedOr(
			Schema.Finite.check(
				Schema.isGreaterThanOrEqualTo(0),
				Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
			),
		),
		content: Content,
		revert: Schema.UndefinedOr(Content),
	}),
	{ tag: "Migration" },
);

const AnyRule = record<Rule.Any>()(
	Schema.TaggedStruct("Rule", {
		id: Schema.String,
		match: Schema.Array(Schema.Union([AnyAction, AnyParallel])),
		replacement: Schema.Array(AnyStep),
	}),
	{ tag: "Rule" },
);

const Direction = exact<Plan.Direction>()(Schema.Literals(["forward", "revert"]));

const Origin = exact<Plan.Origin>()(
	Schema.Union([
		Schema.TaggedStruct("Declared", {}),
		Schema.TaggedStruct("Replacement", {
			rule: AnyRule,
			replaces: Schema.Array(
				Schema.suspend((): Schema.Schema<Plan.Occurrence> => AnyOccurrence),
			),
		}),
	]),
);

const OccurrenceOf = <A extends Schema.Top>(action: A) =>
	Schema.TaggedStruct("Occurrence", {
		id: Schema.String,
		action,
		migration: AnyMigration,
		direction: Direction,
		instruction: Schema.UndefinedOr(AnyInstruction),
		origin: Origin,
	});

export const AnyOccurrence = record<Plan.Occurrence>()(OccurrenceOf(AnyAction), {
	tag: "Occurrence",
});
