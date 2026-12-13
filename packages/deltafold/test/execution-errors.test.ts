import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Result, Schema } from "effect";

import { Action, Executor, Handler, History, Migration, Plan, Rule, Version } from "deltafold";
import type { Change } from "deltafold";
import { AddKey, timeoutRenamed, timeoutRestored } from "./__fixtures__/config.ts";

const add = <const Id extends string>(id: Id) => AddKey.make(id, { target: "config", key: id });
const failing = add("failing");
const x = add("x");
const y = add("y");
const z = add("z");
const p = add("p");
const q = add("q");

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()(
	"Refused",
	{},
) {}

const ok = <A extends Action.Any>(action: A) => Handler.effect(action, () => Effect.void);

/** Two migrations with prose, an instruction, a parallel group, and a rule replacement. */
const planWith = (changes: ReadonlyArray<Change.Any>) => {
	const v1 = Version.make("1.0.0", { changes });
	const v2 = Version.make("2.0.0", { previous: v1, changes: [timeoutRestored] });
	const v3 = Version.make("3.0.0", { previous: v2, changes: [] });
	const history = History.make({
		versions: [v1, v2, v3],
		migrations: [
			Migration.make("1-to-2", { from: v1, to: v2, addresses: [timeoutRestored], cost: 2 })`
				${Migration.instruction(failing)`Add the ${"failing"} key.`}
				Then ${x}
			`,
			Migration.make("2-to-3", { from: v2, to: v3 })`${y}${Action.parallel([p, q], {
				concurrency: 2,
			})}`,
		],
		rules: [Rule.replace("x-and-y", { match: [x, y], replacement: [z] })],
	});
	const result = History.resolve(history, { from: "1.0.0", to: "3.0.0" });

	if (Result.isFailure(result)) throw result.failure;

	return result.success;
};

const plan = planWith([timeoutRenamed]);

const executionFailed = (target: Plan.Any) =>
	Effect.gen(function* () {
		const error = yield* Effect.flip(
			Executor.effect(Plan.withRuntimeCoverage(target), {
				handlers: [
					Handler.effect(failing, () => Effect.fail(new Refused())),
					ok(z),
					ok(p),
					ok(q),
				],
			}),
		);

		if (!(error instanceof Executor.ExecutionFailed)) throw error;

		return error;
	});

const roundTrip = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: S["Type"]) =>
	Schema.decodeUnknownSync(schema)(Schema.encodeUnknownSync(schema)(value));

describe("Executor error payloads", () => {
	it.effect("decode their own encoding back to the same records", () =>
		Effect.gen(function* () {
			const error = yield* executionFailed(plan);

			expect(
				error.report.occurrences.map(({ occurrence }) => occurrence.origin._tag),
			).toEqual(["Declared", "Replacement", "Declared", "Declared"]);
			expect(Schema.is(Executor.ExecutionFailed)(error)).toBe(true);

			const decoded = roundTrip(Executor.ExecutionFailed, error);

			expect(decoded).toBeInstanceOf(Executor.ExecutionFailed);
			expect(decoded.report).toBe(error.report);
			expect(decoded.failures).toEqual(error.failures);
			expect(decoded.failures[0]).toBe(error.failures[0]);
			expect(decoded.failures[0]?.occurrence).toBe(plan.occurrences[0]);
			expect(decoded.message).toBe(error.message);

			const uncovered = yield* Effect.flip(
				Executor.effect(Plan.withRuntimeCoverage(plan), { handlers: [ok(z)] }),
			);

			if (!(uncovered instanceof Executor.HandlerCoverageError)) throw uncovered;

			expect(roundTrip(Executor.HandlerCoverageError, uncovered).report).toBe(
				uncovered.report,
			);

			const unavailable = yield* Effect.flip(
				Executor.effect(Plan.withRuntimeCoverage(plan), {
					handlers: [Handler.manual(failing), ok(z), ok(p), ok(q)],
				}),
			);

			if (!(unavailable instanceof Executor.InteractionUnavailable)) throw unavailable;

			const occurrences = roundTrip(Executor.InteractionUnavailable, unavailable).occurrences;

			expect(occurrences).toHaveLength(1);
			expect(occurrences[0]).toBe(plan.occurrences[0]);
		}),
	);

	it.effect("reject reports whose records do not match their types", () =>
		Effect.gen(function* () {
			const error = yield* executionFailed(plan);
			const encoded = yield* Schema.encodeUnknownEffect(Executor.ExecutionFailed)(error);
			const rejects = (report: unknown) =>
				Exit.isFailure(
					Schema.decodeUnknownExit(Executor.ExecutionFailed)({ ...encoded, report }),
				);
			const { report } = error;
			const [entry, replaced] = report.occurrences;

			if (entry === undefined || replaced === undefined) throw new Error("Expected entries");

			const { occurrence } = entry;
			const { migration } = occurrence;
			const withEntry = (patch: object) => ({
				...report,
				occurrences: [{ ...entry, ...patch }],
			});
			const withOccurrence = (patch: object) =>
				withEntry({ occurrence: { ...occurrence, ...patch } });
			const withMigration = (patch: object) =>
				withOccurrence({ migration: { ...migration, ...patch } });

			expect(rejects(report)).toBe(false);

			for (const malformed of [
				{ ...report, status: "done" },
				{
					...report,
					observation: [
						{
							observer: 0,
							event: "Ended",
							seq: 0,
							reason: "failed",
							cause: Cause.empty,
						},
					],
				},
				withEntry({ outcome: { _tag: "Failed", phase: "apply", error: undefined } }),
				withEntry({ outcome: { _tag: "Completed", performer: "manual" } }),
				withOccurrence({ action: { ...occurrence.action, description: undefined } }),
				withOccurrence({ direction: "sideways" }),
				withOccurrence({
					instruction: {
						...occurrence.instruction,
						content: [{ _tag: "Text", text: 1 }],
					},
				}),
				withMigration({ from: { ...migration.from, previous: "0.9.0" } }),
				withMigration({ addresses: [{ ...timeoutRestored, metadata: null }] }),
				withMigration({ cost: Number.POSITIVE_INFINITY }),
				withMigration({ content: [Action.parallel([x], { concurrency: 0 })] }),
				withEntry({
					occurrence: {
						...replaced.occurrence,
						origin: {
							...replaced.occurrence.origin,
							rule: { _tag: "Rule", id: "x-and-y" },
						},
					},
				}),
			]) {
				expect(rejects(malformed)).toBe(true);
			}

			expect(
				() =>
					new Executor.ExecutionFailed({
						failures: error.failures,
						declined: [],
						report: {
							...report,
							observation: [
								{
									observer: -1,
									event: "RunFinished",
									seq: 0,
									reason: "failed",
									cause: Cause.empty,
								},
							],
						},
					}),
			).toThrow("Schema validation failed");
		}),
	);

	it.effect("keep nothing from one check to the next", () =>
		Effect.gen(function* () {
			const error = yield* executionFailed(plan);
			const encoded = yield* Schema.encodeUnknownEffect(Executor.ExecutionFailed)(error);
			const rejects = (report: unknown) =>
				Exit.isFailure(
					Schema.decodeUnknownExit(Executor.ExecutionFailed)({ ...encoded, report }),
				);
			const report = { ...error.report };
			const construct = () =>
				new Executor.ExecutionFailed({ failures: error.failures, declined: [], report });

			expect(construct).not.toThrow();
			expect(rejects(report)).toBe(false);

			Object.assign(report, { status: "invalid" });

			expect(construct).toThrow("Schema validation failed");
			expect(rejects(report)).toBe(true);

			const [entry] = error.report.occurrences;

			if (entry === undefined) throw new Error("Expected an entry");

			const a: Change.Any = { ...timeoutRenamed, id: "a" };
			const b: Change.Any = { ...timeoutRenamed, id: "b", reverts: [a] };
			Object.assign(a, { reverts: [b], backportOf: "bad" });
			const addressing = (change: unknown) => ({
				...error.report,
				occurrences: [
					{
						...entry,
						occurrence: {
							...entry.occurrence,
							migration: { ...entry.occurrence.migration, addresses: [change] },
						},
					},
				],
			});

			expect(rejects(addressing(a))).toBe(true);
			expect(rejects(addressing(b))).toBe(true);
		}),
	);

	it.effect(
		"fail a malformed sequence cycle with a schema error, and check a shared group once",
		() =>
			Effect.gen(function* () {
				const error = yield* executionFailed(plan);
				const encoded = yield* Schema.encodeUnknownEffect(Executor.ExecutionFailed)(error);
				const decode = (content: unknown) => {
					const [entry] = error.report.occurrences;

					if (entry === undefined) throw new Error("Expected an entry");

					const { occurrence } = entry;

					return Schema.decodeUnknownExit(Executor.ExecutionFailed)({
						...encoded,
						report: {
							...error.report,
							occurrences: [
								{
									...entry,
									occurrence: {
										...occurrence,
										migration: { ...occurrence.migration, content },
									},
								},
							],
						},
					});
				};
				const children: Array<unknown> = [];
				const cycle = { _tag: "Sequence", children };
				children.push(cycle, null);
				const malformed = decode([cycle]);

				expect(Exit.isFailure(malformed)).toBe(true);
				expect(Exit.isFailure(malformed) && Cause.hasDies(malformed.cause)).toBe(false);

				let reads = 0;
				let group: object = {
					_tag: "Sequence",
					get children() {
						reads += 1;

						return [x];
					},
				};

				for (let level = 0; level < 14; level += 1) {
					group = { _tag: "Sequence", children: [group, group] };
				}

				expect(Exit.isSuccess(decode([group]))).toBe(true);
				expect(reads).toBeLessThanOrEqual(2);
			}),
	);

	it.effect("check every position of an array, and a migration its entries share once", () =>
		Effect.gen(function* () {
			const error = yield* executionFailed(plan);
			const [entry] = error.report.occurrences;

			if (entry === undefined) throw new Error("Expected an entry");

			const { migration } = entry.occurrence;
			let reads = 0;
			const shared = {
				...migration,
				get content() {
					reads += 1;

					return migration.content;
				},
			};
			const entries = Array.from({ length: 8 }, () => ({
				...entry,
				occurrence: { ...entry.occurrence, migration: shared },
			}));
			const report = { ...error.report, occurrences: [] };

			const failed = new Executor.ExecutionFailed({
				failures: entries,
				declined: [],
				report,
			});
			expect(failed.failures[0]).toBe(entries[0]);
			expect(reads).toBe(1);

			reads = 0;
			const unavailable = new Executor.InteractionUnavailable({
				occurrences: entries.map(({ occurrence }) => occurrence),
				report,
			});
			expect(unavailable.occurrences[0]).toBe(entries[0]?.occurrence);
			expect(reads).toBe(1);

			// oxlint-disable-next-line unicorn/no-new-array -- a sparse array is the input under test
			for (const malformed of [new Array(1), Object.assign([null], { every: () => true })]) {
				expect(
					() =>
						new Executor.ExecutionFailed({ failures: malformed, declined: [], report }),
				).toThrow("Schema validation failed");
				expect(
					() => new Executor.InteractionUnavailable({ occurrences: malformed, report }),
				).toThrow("Schema validation failed");
			}
		}),
	);

	it.effect("reject a typed failure in a preflight report", () =>
		Effect.gen(function* () {
			const uncovered = yield* Effect.flip(
				Executor.effect(Plan.withRuntimeCoverage(plan), { handlers: [ok(z)] }),
			);

			if (!(uncovered instanceof Executor.HandlerCoverageError)) throw uncovered;

			const unavailable = yield* Effect.flip(
				Executor.effect(Plan.withRuntimeCoverage(plan), {
					handlers: [Handler.manual(failing), ok(z), ok(p), ok(q)],
				}),
			);

			if (!(unavailable instanceof Executor.InteractionUnavailable)) throw unavailable;

			for (const [schema, error] of [
				[Executor.HandlerCoverageError, uncovered],
				[Executor.InteractionUnavailable, unavailable],
			] as const) {
				const encoded = yield* Schema.encodeUnknownEffect(schema)(error);
				const [entry] = error.report.occurrences;

				if (entry === undefined) throw new Error("Expected an entry");

				const accepts = (outcome: Executor.Outcome) =>
					Exit.isSuccess(
						Schema.decodeUnknownExit(schema)({
							...encoded,
							report: { ...error.report, occurrences: [{ ...entry, outcome }] },
						}),
					);

				expect(
					accepts({
						_tag: "Failed",
						phase: "apply",
						error: undefined,
						cause: Cause.die("bug"),
					}),
				).toBe(true);
				expect(
					accepts({
						_tag: "Failed",
						phase: "apply",
						error: "bad",
						cause: Cause.die("bug"),
					}),
				).toBe(false);
				expect(
					accepts({
						_tag: "Failed",
						phase: "apply",
						error: undefined,
						cause: Cause.fail("bad"),
					}),
				).toBe(false);
				expect(
					accepts({ _tag: "PreparationFailed", error: "bad", cause: Cause.empty }),
				).toBe(false);
				expect(
					accepts({
						_tag: "PreparationFailed",
						error: undefined,
						cause: Cause.fail("bad"),
					}),
				).toBe(false);
			}
		}),
	);

	it("run deep histories and the largest accepted concurrency with a live signal", async () => {
		const versions = [Version.make("0", { changes: [] })];

		for (let index = 1; index <= 1200; index += 1) {
			versions.push(Version.make(String(index), { previous: versions.at(-1), changes: [] }));
		}

		let change: Change.Any = { ...timeoutRenamed, id: "change-0" };

		for (let index = 1; index <= 1200; index += 1) {
			change = {
				...timeoutRenamed,
				id: `change-${index}`,
				backportOf: change,
				reverts: [change],
			};
		}

		const last = versions.at(-1);
		const previous = versions.at(-2);

		if (last === undefined || previous === undefined) throw new Error("Expected versions");

		const deep = History.make({
			versions,
			migrations: [
				Migration.make("last", {
					from: previous,
					to: last,
					addresses: [change],
				})`${x}${Action.parallel([p, q], { concurrency: 2 ** 53 })}`,
			],
		});
		const resolved = History.resolve(deep, { from: previous.id, to: last.id });

		if (Result.isFailure(resolved)) throw resolved.failure;

		const target = Plan.withRuntimeCoverage(resolved.success);
		const report = await Executor.runPromise(target, {
			handlers: [ok(x), ok(p), ok(q)],
			signal: new AbortController().signal,
		});

		expect(report.status).toBe("completed");
		await expect(
			Executor.runPromise(target, {
				handlers: [ok(x)],
				signal: new AbortController().signal,
			}),
		).rejects.toBeInstanceOf(Executor.HandlerCoverageError);
	});

	it.effect("check a change that reverts itself without walking the cycle forever", () =>
		Effect.gen(function* () {
			const reverts: Array<Change.Any> = [];
			const looped: Change.Any = { ...timeoutRenamed, id: "looped", reverts };
			reverts.push(looped);

			const error = yield* executionFailed(planWith([looped]));

			expect(roundTrip(Executor.ExecutionFailed, error).report).toBe(error.report);
		}),
	);
});
