import { Result, SemVer, SemVerRange } from "effect";

export type Form =
	// Package managers resolve `workspace:` and `catalog:` ranges without manifest rewrites.
	| { readonly _tag: "Preserved" }
	| {
			readonly _tag: "Rewritable";
			readonly operator: "^" | "~" | "";
			readonly version: SemVer.SemVer;
	  }
	| { readonly _tag: "Unsupported" };

export const form = (range: string): Form => {
	const trimmed = range.trim();

	if (trimmed.startsWith("workspace:") || trimmed.startsWith("catalog:")) {
		return { _tag: "Preserved" };
	}

	const match = /^([~^]?)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(trimmed);
	const parsed = match?.[2] === undefined ? undefined : SemVer.parse(match[2]);

	if (match === null || parsed === undefined || Result.isFailure(parsed)) {
		return { _tag: "Unsupported" };
	}

	const operator = match[1] === "^" || match[1] === "~" ? match[1] : "";

	return { _tag: "Rewritable", operator, version: parsed.success };
};

/**
 * Uses npm range semantics: a prerelease satisfies only a range with a prerelease on the
 * same version, and build metadata is ignored. Any range `SemVerRange` can parse is
 * checked, including non-rewritable forms; unparseable ranges such as dist-tags return `false`.
 */
export const satisfies = (range: string, version: string): boolean => {
	const parsed = SemVerRange.parse(range);
	const target = SemVer.parse(version);
	return (
		Result.isSuccess(parsed) &&
		Result.isSuccess(target) &&
		SemVerRange.matches(parsed.success, target.success)
	);
};

/**
 * Validates `version` as canonical SemVer before rewriting and strips build metadata from
 * the emitted range while preserving the original operator and any prerelease identifiers.
 */
export const rewrite = (
	range: Form & { readonly _tag: "Rewritable" },
	version: string,
): string | undefined => {
	const parsed = SemVer.parse(version);

	if (Result.isFailure(parsed) || SemVer.format(parsed.success) !== version) {
		return undefined;
	}

	const clean = SemVer.hasBuild(parsed.success)
		? SemVer.format(SemVer.make({ ...parsed.success, build: [] }))
		: version;

	return `${range.operator}${clean}`;
};
