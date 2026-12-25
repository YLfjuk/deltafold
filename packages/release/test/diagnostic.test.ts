import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Array as Arr, Result } from "effect";

import {
	issue,
	PlanError,
	PrepareError,
	ReleaseGroup,
	SemVerStrategy,
	toDiagnostic,
} from "@deltafold/release";
import type { Reason } from "@deltafold/release";
import { Diagnostic } from "deltafold/diagnostic";
import { packageWith, ProjectChange } from "./__fixtures__/packages.ts";

describe("toDiagnostic", () => {
	it("maps every issue of a PrepareError and leaves the error as it is", () => {
		const error = new PrepareError({
			issues: [
				issue("StaleSource", "The manifest changed.", ["packages/widgets/package.json"]),
				issue("NameCollision", "Two modules share a name.", ["1.0.0", "@acme/widgets"]),
				issue("GroupId", "A release group needs a stable identifier."),
			],
		});
		const before = structuredClone(error.issues);
		const diagnostics = error.issues.map(toDiagnostic);

		expect(diagnostics).toStrictEqual([
			{
				severity: "error",
				reason: "StaleSource",
				message: "The manifest changed.",
				subjects: ["packages/widgets/package.json"],
			},
			{
				severity: "error",
				reason: "NameCollision",
				message: "Two modules share a name.",
				subjects: ["1.0.0", "@acme/widgets"],
			},
			{
				severity: "error",
				reason: "GroupId",
				message: "A release group needs a stable identifier.",
				subjects: [],
			},
		]);
		expect(error._tag).toBe("@deltafold/release/PrepareError");
		expect(error.issues).toStrictEqual(before);
		expect(Arr.sort(diagnostics, Diagnostic.order).map(({ reason }) => reason)).toEqual([
			"GroupId",
			"NameCollision",
			"StaleSource",
		]);
		expectTypeOf(diagnostics).toEqualTypeOf<Array<Diagnostic.Diagnostic<Reason>>>();
	});

	it("maps a PlanError from the planner to a plain diagnostic", () => {
		const widgets = packageWith("@acme/widgets", ["1.5.2"]);
		const group = ReleaseGroup.make("widgets", {
			packages: [widgets],
			change: ProjectChange,
			versioning: {
				strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
			},
		});
		const result = group.plan({
			packages: [{ package: widgets, previous: "9.9.9", version: "10.0.0" }],
		});

		if (Result.isSuccess(result)) throw new Error("Expected failure");

		const error = result.failure;

		expect(error).toBeInstanceOf(PlanError);
		expect(error._tag).toBe("@deltafold/release/PlanError");
		expect(error.reason).toBe("UnknownPrevious");
		expect(toDiagnostic(error)).toStrictEqual({
			severity: "error",
			reason: "UnknownPrevious",
			message: error.message,
			subjects: error.subjects,
		});
	});
});
