import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Array as Arr, Result } from "effect";

import { History, Version } from "deltafold";
import { Diagnostic } from "deltafold/diagnostic";

const at = (path: string, start?: readonly [number, number], end = start): Diagnostic.Location =>
	start === undefined || end === undefined
		? { path }
		: {
				path,
				span: {
					start: { line: start[0], column: start[1] },
					end: { line: end[0], column: end[1] },
				},
			};

/** What a run that treats warnings as errors does to each diagnostic. */
const promote = (diagnostic: Diagnostic.Diagnostic) =>
	diagnostic.severity === "warning"
		? Diagnostic.error(diagnostic.reason, diagnostic)
		: diagnostic;

describe("constructors", () => {
	it("set the severity and reason, and add no missing keys", () => {
		expect([
			Diagnostic.error("DuplicateVersion", { message: "Twice.", subjects: ["1.2.0"] }),
			Diagnostic.warning("Deprecated", { message: "Old." }),
			Diagnostic.info("NoMatches", { message: "None." }),
		]).toStrictEqual([
			{
				severity: "error",
				reason: "DuplicateVersion",
				message: "Twice.",
				subjects: ["1.2.0"],
			},
			{ severity: "warning", reason: "Deprecated", message: "Old." },
			{ severity: "info", reason: "NoMatches", message: "None." },
		]);
	});

	it("keep the location, related locations, hints, and data they are given", () => {
		const details = {
			message: "Two edits overlap.",
			location: at("src/app.ts", [3, 5], [3, 12]),
			related: [{ location: at("src/config.ts"), message: "Declared here." }],
			hints: ["Merge the edits."],
			data: { edits: 2 },
		};

		expect(Diagnostic.error("Overlap", details)).toStrictEqual({
			...details,
			severity: "error",
			reason: "Overlap",
		});
	});

	it.each([
		["a non-enumerable message", new Error("missing"), "missing"],
		[
			"an inherited message getter",
			new History.UnknownVersion({ version: "9.0.0", known: [] }),
			'Version "9.0.0" is not registered in the history.',
		],
	])("keep only the message of an error with %s", (_, error, message) => {
		const diagnostic = Diagnostic.error("ReadFailed", error);
		const other = Diagnostic.error("ReadFailed", { message: "zzz" });

		expect(diagnostic).toStrictEqual({ severity: "error", reason: "ReadFailed", message });
		expect([Diagnostic.order(diagnostic, other), Diagnostic.order(other, diagnostic)]).toEqual([
			-1, 1,
		]);
	});

	it("infer the literal reason and the type of the data", () => {
		const noMatches = Diagnostic.info("NoMatches", {
			message: "None.",
			data: { filesInspected: 24, replacements: 0 },
		});

		expectTypeOf(noMatches).toEqualTypeOf<
			Diagnostic.Diagnostic<"NoMatches", { filesInspected: number; replacements: number }>
		>();
		expectTypeOf(Diagnostic.warning("Deprecated", { message: "Old." })).toEqualTypeOf<
			Diagnostic.Diagnostic<"Deprecated">
		>();
		expectTypeOf<Diagnostic.Diagnostic["data"]>().toEqualTypeOf<unknown>();
		expectTypeOf(noMatches.severity).toEqualTypeOf<"error" | "warning" | "info">();
		expectTypeOf(noMatches).toExtend<Diagnostic.Diagnostic>();
	});

	it("check reasons and data against a feature's own vocabulary", () => {
		type SearchDiagnostic =
			| Diagnostic.Diagnostic<"NoMatches", { readonly filesInspected: number }>
			| Diagnostic.Diagnostic<"UnreadableFile">;

		const inspected = (diagnostic: SearchDiagnostic) =>
			diagnostic.reason === "NoMatches" ? diagnostic.data?.filesInspected : undefined;

		expect(
			inspected(Diagnostic.info("NoMatches", { message: "", data: { filesInspected: 24 } })),
		).toBe(24);
		// @ts-expect-error "NoFiles" is not one of the feature's reasons.
		inspected(Diagnostic.info("NoFiles", { message: "" }));
		// @ts-expect-error `filesInspected` is a number.
		inspected(Diagnostic.info("NoMatches", { message: "", data: { filesInspected: "24" } }));
		// @ts-expect-error every diagnostic has a message.
		Diagnostic.info("NoMatches", {});
	});
});

describe("severity", () => {
	it("keeps zero matches and zero replacements as info when warnings become errors", () => {
		const noMatches = Diagnostic.info("NoMatches", {
			message: "No files matched.",
			data: { filesInspected: 0, replacements: 0 },
		});
		const noReplacements = Diagnostic.info("NoReplacements", {
			message: "24 files matched, and none needed a change.",
			data: { filesInspected: 24, replacements: 0 },
		});
		const deprecated = Diagnostic.warning("Deprecated", { message: "Old." });
		const promoted = [noMatches, deprecated, noReplacements].map(promote);

		expect(promoted).toStrictEqual([
			noMatches,
			{ ...deprecated, severity: "error" },
			noReplacements,
		]);
		expect(
			[noMatches, noReplacements].map(promote).some(({ severity }) => severity === "error"),
		).toBe(false);
	});
});

describe("order", () => {
	const message = "Same.";
	const sorted: ReadonlyArray<Diagnostic.Diagnostic> = [
		Diagnostic.error("A", { message: "First." }),
		Diagnostic.error("A", { message: "Second." }),
		Diagnostic.error("A", { message, subjects: ["1.0.0"] }),
		Diagnostic.error("A", { message, subjects: ["1.0.0", "2.0.0"] }),
		Diagnostic.error("A", { message, subjects: ["2.0.0"] }),
		Diagnostic.error("B", { message }),
		Diagnostic.warning("A", { message }),
		Diagnostic.info("A", { message }),
		// Code units, not a locale: "B" sorts before "a".
		Diagnostic.info("A", { message, location: at("B.ts") }),
		Diagnostic.info("A", { message, location: at("a.ts") }),
		Diagnostic.info("A", { message, location: at("a.ts", [2, 1], [2, 4]) }),
		Diagnostic.error("A", { message, location: at("a.ts", [2, 1], [2, 10]) }),
		Diagnostic.info("A", { message, location: at("a.ts", [2, 1], [2, 10]) }),
		Diagnostic.error("A", { message, location: at("a.ts", [2, 3]) }),
		// Numbers, not text: line 10 comes after line 2.
		Diagnostic.error("A", { message, location: at("a.ts", [10, 1]) }),
	];

	it("gives an aggregate the same order whatever order it was collected in", () => {
		const rotations = sorted.map((_, index) => [
			...sorted.slice(index),
			...sorted.slice(0, index),
		]);

		for (const input of [...rotations, Arr.reverse(sorted)]) {
			expect(Arr.sort(input, Diagnostic.order)).toStrictEqual(sorted);
		}
	});

	it("compares every field it documents as different, and no others", () => {
		const base = { message, location: at("a.ts") };

		for (const [index, diagnostic] of sorted.entries()) {
			expect(sorted.map((other) => Diagnostic.order(diagnostic, other))).toEqual(
				sorted.map((_, other) => Math.sign(index - other)),
			);
		}

		expect(
			Diagnostic.order(
				Diagnostic.error("A", { ...base, hints: ["Try b."], data: 1 }),
				Diagnostic.error("A", { ...base, related: [], data: 2 }),
			),
		).toBe(0);
	});
});

describe("History.toDiagnostic", () => {
	const v1 = Version.make("1.0.0", { changes: [] });
	const v2 = Version.make("2.0.0", { previous: v1, changes: [] });
	const missing = Version.make("0.9.0", { changes: [] });
	const v3 = Version.make("3.0.0", { previous: missing, changes: [] });
	const history = History.make({ versions: [v2, v3, v2, v1, v1], migrations: [] });

	it("maps every issue to an error and leaves the issues as they are", () => {
		const issues = History.validate(history);
		const before = structuredClone(issues);
		const diagnostics = issues.map(History.toDiagnostic);

		expect(diagnostics).toStrictEqual([
			{
				severity: "error",
				reason: "DuplicateVersion",
				message: 'Version "1.0.0" is registered more than once.',
				subjects: ["1.0.0"],
			},
			{
				severity: "error",
				reason: "DuplicateVersion",
				message: 'Version "2.0.0" is registered more than once.',
				subjects: ["2.0.0"],
			},
			{
				severity: "error",
				reason: "UnregisteredVersion",
				message: 'Version "0.9.0" is referenced by version "3.0.0" but is not registered.',
				subjects: ["0.9.0"],
			},
		]);
		expect(issues).toStrictEqual(before);
		expect(Arr.sort(Arr.reverse(diagnostics), Diagnostic.order)).toStrictEqual(diagnostics);
		expectTypeOf(diagnostics).toEqualTypeOf<
			Array<Diagnostic.Diagnostic<History.Issue["_tag"]>>
		>();
	});

	it("maps the issues of a typed InvalidHistory error", () => {
		const resolved = History.resolve(history, { from: "1.0.0", to: "2.0.0" });

		if (Result.isSuccess(resolved)) throw new Error("Expected failure");

		const error = resolved.failure;

		if (error._tag !== "deltafold/InvalidHistory") throw error;

		expect(error).toBeInstanceOf(History.InvalidHistory);
		expect(error.issues).toEqual(History.validate(history));
		expect(error.issues.map(History.toDiagnostic).map(({ reason }) => reason)).toEqual([
			"DuplicateVersion",
			"DuplicateVersion",
			"UnregisteredVersion",
		]);
	});
});
