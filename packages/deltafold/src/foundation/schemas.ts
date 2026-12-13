import { Predicate, Schema } from "effect";

import type * as Action from "./action.ts";
import type * as Change from "./change.ts";
import type { Instruction } from "./instruction.ts";
import type * as Migration from "./migration.ts";
import type { Direction, Occurrence, Origin } from "./plan.ts";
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
			(value: unknown): value is T => {
				if (!Predicate.isObjectKeyword(value)) return false;

				if (tag !== undefined && !Predicate.isTagged(value, tag)) return false;

				if (traversal !== undefined) {
					enqueue(traversal, check, value);

					return true;
				}

				const state: Traversal = { seen: new Map(), pending: [] };
				traversal = state;

				try {
					enqueue(state, check, value);

					for (
						let next = state.pending.pop();
						next !== undefined;
						next = state.pending.pop()
					) {
						if (!next.check(next.value)) return false;
					}

					return true;
				} finally {
					traversal = undefined;
				}
			},
			{ expected: "tag" in options ? options.tag : options.expected },
		);
	};

const TextSchema = Schema.TaggedStruct("Text", { text: Schema.String });

const ActionSchema = <P extends Schema.Top>(payload: P) =>
	Schema.TaggedStruct("Action", {
		id: Schema.String,
		kind: Schema.String,
		payload,
		description: Schema.String,
	});

const AnyAction = record<Action.Any>()(ActionSchema(Schema.Unknown), { tag: "Action" });

const RefSchema = Schema.TaggedStruct("ActionRef", { action: AnyAction });

const InstructionSchema = record<Instruction>()(
	Schema.TaggedStruct("Instruction", {
		action: AnyAction,
		content: Schema.Array(Schema.Union([TextSchema, RefSchema])),
	}),
	{ tag: "Instruction" },
);

// History validation uses `Number.isInteger`. `Schema.Int` would also reject unsafe
// integers such as 2 ** 53.
const ConcurrencySchema = Schema.Union([
	Schema.Finite.check(
		Schema.makeFilter((n: number) => Number.isInteger(n), { expected: "an integer" }),
		Schema.isGreaterThan(0),
	),
	Schema.Literal("unbounded"),
]);

const ParallelSchema: Schema.Schema<Action.Parallel> = record<Action.Parallel>()(
	Schema.TaggedStruct("Parallel", {
		branches: Schema.Array(Schema.suspend(() => StepSchema)),
		concurrency: ConcurrencySchema,
	}),
	{ tag: "Parallel" },
);

const SequenceSchema: Schema.Schema<Action.Sequence> = record<Action.Sequence>()(
	Schema.TaggedStruct("Sequence", {
		children: Schema.Array(Schema.suspend(() => StepSchema)),
	}),
	{ tag: "Sequence" },
);

const StepSchema = exact<Action.Step>()(
	Schema.Union([AnyAction, InstructionSchema, SequenceSchema, ParallelSchema]),
);

const ChangeSchema: Schema.Schema<Change.Any> = record<Change.Any>()(
	Schema.TaggedStruct("Change", {
		id: Schema.String,
		metadata: Schema.declare(Predicate.isObjectKeyword, { expected: "object" }),
		description: Schema.String,
		reverts: Schema.Array(Schema.suspend(() => ChangeSchema)),
		backportOf: Schema.UndefinedOr(Schema.suspend(() => ChangeSchema)),
	}),
	{ tag: "Change" },
);

const VersionSchema: Schema.Schema<Version> = record<Version>()(
	Schema.TaggedStruct("Version", {
		id: Schema.String,
		previous: Schema.UndefinedOr(Schema.suspend(() => VersionSchema)),
		changes: Schema.Array(ChangeSchema),
	}),
	{ tag: "Version" },
);

const ContentSchema = Schema.Array(Schema.Union([TextSchema, RefSchema, StepSchema]));

const MigrationSchema = record<Migration.Any>()(
	Schema.TaggedStruct("Migration", {
		id: Schema.String,
		from: VersionSchema,
		to: VersionSchema,
		addresses: Schema.Array(ChangeSchema),
		noop: Schema.Boolean,
		cost: Schema.UndefinedOr(
			Schema.Finite.check(
				Schema.isGreaterThanOrEqualTo(0),
				Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
			),
		),
		content: ContentSchema,
		revert: Schema.UndefinedOr(ContentSchema),
	}),
	{ tag: "Migration" },
);

const RuleSchema = record<Rule.Any>()(
	Schema.TaggedStruct("Rule", {
		id: Schema.String,
		match: Schema.Array(Schema.Union([AnyAction, ParallelSchema])),
		replacement: Schema.Array(StepSchema),
	}),
	{ tag: "Rule" },
);

const DirectionSchema = exact<Direction>()(Schema.Literals(["forward", "revert"]));

const OriginSchema = exact<Origin>()(
	Schema.Union([
		Schema.TaggedStruct("Declared", {}),
		Schema.TaggedStruct("Replacement", {
			rule: RuleSchema,
			replaces: Schema.Array(Schema.suspend((): Schema.Schema<Occurrence> => AnyOccurrence)),
		}),
	]),
);

const OccurrenceSchema = <A extends Schema.Top>(action: A) =>
	Schema.TaggedStruct("Occurrence", {
		id: Schema.String,
		action,
		migration: MigrationSchema,
		direction: DirectionSchema,
		instruction: Schema.UndefinedOr(InstructionSchema),
		origin: OriginSchema,
	});

export const AnyOccurrence = record<Occurrence>()(OccurrenceSchema(AnyAction), {
	tag: "Occurrence",
});
