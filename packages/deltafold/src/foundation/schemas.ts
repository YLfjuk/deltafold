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
 * Returns `schema`, which accepts exactly the values of type `T`: none outside it, and every
 * value of it, so a value the type allows never fails construction.
 */
export const exact =
	<T>() =>
	<S extends Schema.Schema<T>>(schema: S & Covers<T, S>): S =>
		schema;

/**
 * Checks values against `schema`, which accepts exactly the values of type `T`, and returns
 * them unchanged, so a field keeps the caller's object. Records are readonly, so each object
 * that passes is remembered and shared records such as versions and migrations are checked
 * once. An object met again while it is being checked passes, which ends a walk through a
 * cycle.
 */
export const record =
	<T>() =>
	<S extends Schema.Schema<T>>(schema: S & Covers<T, S>, expected: string) => {
		const is = Schema.is<Schema.Schema<T>>(schema);
		const valid = new WeakSet();
		const checking = new WeakSet();

		return Schema.declare(
			(value: unknown): value is T => {
				if (!Predicate.isObjectKeyword(value)) return false;

				if (valid.has(value) || checking.has(value)) return true;

				checking.add(value);

				try {
					const passed = is(value);

					if (passed) valid.add(value);

					return passed;
				} finally {
					checking.delete(value);
				}
			},
			{ expected },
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

const AnyAction = record<Action.Any>()(ActionSchema(Schema.Unknown), "Action");

const RefSchema = Schema.TaggedStruct("ActionRef", { action: AnyAction });

const InstructionSchema = record<Instruction>()(
	Schema.TaggedStruct("Instruction", {
		action: AnyAction,
		content: Schema.Array(Schema.Union([TextSchema, RefSchema])),
	}),
	"Instruction",
);

/** History validation keeps numeric concurrency a positive integer. */
const ConcurrencySchema = Schema.Union([
	Schema.Int.check(Schema.isGreaterThan(0)),
	Schema.Literal("unbounded"),
]);

const ParallelSchema = exact<Action.Parallel>()(
	Schema.TaggedStruct("Parallel", {
		branches: Schema.Array(Schema.suspend((): Schema.Schema<Action.Step> => StepSchema)),
		concurrency: ConcurrencySchema,
	}),
);

const StepSchema = exact<Action.Step>()(
	Schema.Union([
		AnyAction,
		InstructionSchema,
		Schema.TaggedStruct("Sequence", {
			children: Schema.Array(Schema.suspend((): Schema.Schema<Action.Step> => StepSchema)),
		}),
		ParallelSchema,
	]),
);

const ChangeSchema: Schema.Schema<Change.Any> = record<Change.Any>()(
	Schema.TaggedStruct("Change", {
		id: Schema.String,
		metadata: Schema.declare(Predicate.isObjectKeyword, { expected: "object" }),
		description: Schema.String,
		reverts: Schema.Array(Schema.suspend(() => ChangeSchema)),
		backportOf: Schema.UndefinedOr(Schema.suspend(() => ChangeSchema)),
	}),
	"Change",
);

const VersionSchema: Schema.Schema<Version> = record<Version>()(
	Schema.TaggedStruct("Version", {
		id: Schema.String,
		previous: Schema.UndefinedOr(Schema.suspend(() => VersionSchema)),
		changes: Schema.Array(ChangeSchema),
	}),
	"Version",
);

const ContentSchema = Schema.Array(Schema.Union([TextSchema, RefSchema, StepSchema]));

const MigrationSchema = record<Migration.Any>()(
	Schema.TaggedStruct("Migration", {
		id: Schema.String,
		from: VersionSchema,
		to: VersionSchema,
		addresses: Schema.Array(ChangeSchema),
		noop: Schema.Boolean,
		/** History validation keeps a cost finite and at least 0. */
		cost: Schema.UndefinedOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
		content: ContentSchema,
		revert: Schema.UndefinedOr(ContentSchema),
	}),
	"Migration",
);

const RuleSchema = record<Rule.Any>()(
	Schema.TaggedStruct("Rule", {
		id: Schema.String,
		match: Schema.Array(Schema.Union([AnyAction, ParallelSchema])),
		replacement: Schema.Array(StepSchema),
	}),
	"Rule",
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

export const AnyOccurrence = record<Occurrence>()(OccurrenceSchema(AnyAction), "Occurrence");
