import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect } from "effect";

import { Handler } from "deltafold";
import manifest from "../package.json" with { type: "json" };
import * as PackageConfig from "../src/configs/package.ts";

describe("deltafold package", () => {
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
});
