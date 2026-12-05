import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";

import type { Action, Executor } from "deltafold";
import { Handler, History } from "deltafold";
import * as deltafold from "deltafold";
import manifest from "../package.json" with { type: "json" };
import * as PackageConfig from "../src/configs/package.ts";

describe("deltafold package", () => {
	it("resolves its own entry point through the development source condition", () => {
		expect(deltafold).toBeTypeOf("object");
	});

	it("keeps package config in sync with package.json and literal error tags", () => {
		expect(PackageConfig.name).toBe(manifest.name);
		expectTypeOf<
			Handler.VerificationFailed["_tag"]
		>().toEqualTypeOf<"deltafold/VerificationFailed">();
		const handled = Effect.fail(
			new Handler.VerificationFailed({ actionId: "a", kind: "k" }),
		).pipe(Effect.catchTag("deltafold/VerificationFailed", () => Effect.void));
		expectTypeOf(handled).toEqualTypeOf<Effect.Effect<void>>();
	});

	it("builds schema-backed errors with tagged names and messages", () => {
		const error = new Handler.VerificationFailed({ actionId: "a", kind: "k" });

		expect(error).toBeInstanceOf(Handler.VerificationFailed);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("deltafold/VerificationFailed");
		expect(error.message).toBe(
			'Manual work for action "a" was confirmed, but its verification check did not pass',
		);
		expect(Schema.is(Handler.VerificationFailed)(error)).toBe(true);
		expect(new History.TooManyRoutes({ from: "1.0.0", to: "2.0.0", limit: 3 }).message).toBe(
			'More than 3 routes connect "1.0.0" and "2.0.0".',
		);
		expect(
			() => new History.TooManyRoutes({ from: "1.0.0", to: "2.0.0", limit: Number.NaN }),
		).toThrow("Schema validation failed");
	});

	it("types generic error payloads by their type arguments", () => {
		type Failed = Executor.ExecutionFailed<Action.Any, "custom">;

		expectTypeOf<Failed["_tag"]>().toEqualTypeOf<"deltafold/ExecutionFailed">();
		expectTypeOf<Failed["report"]>().toEqualTypeOf<Executor.Report<Action.Any, "custom">>();
		expectTypeOf<
			Executor.ExecutionInterrupted["reason"]
		>().toEqualTypeOf<Executor.InterruptReason>();
	});

	it.effect("runs Effect tests under the test clock", () =>
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(Effect.as(Effect.sleep("1 hour"), "done"));
			yield* TestClock.adjust("1 hour");
			expect(yield* Fiber.join(fiber)).toBe("done");
		}),
	);
});
