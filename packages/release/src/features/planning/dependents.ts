import { Array as Arr, Order, Predicate } from "effect";

import { Package } from "deltafold";
import { DependencyKind } from "../../foundation/dependency.ts";
import type { RangeHandler } from "../../foundation/dependency.ts";
import { isDiagnostic } from "../../foundation/diagnostic.ts";
import { issue, PlanError } from "../../foundation/error.ts";
import type * as VersionStrategy from "../../foundation/version-strategy.ts";
import type {
	Decision,
	EditIntent,
	PackageRef,
	Policy,
	Proposal,
	ReleaseIntent,
	Requirement,
	ResolvedRequirement,
} from "./dependents-policy.ts";

const fail = (...args: Parameters<typeof issue>): never => {
	throw new PlanError(issue(...args));
};

const packageId = (ref: PackageRef): string => (Package.isPackage(ref) ? ref.name : ref);

const edgeKey = (edge: {
	readonly dependent: string;
	readonly kind: DependencyKind;
	readonly dependency: string;
}) => JSON.stringify([edge.dependent, edge.kind, edge.dependency]);

const byEdge = <
	T extends {
		readonly dependent: string;
		readonly kind: DependencyKind;
		readonly dependency: string;
	},
>(
	items: ReadonlyArray<T>,
): Array<T> =>
	Arr.sort(
		items,
		Order.combineAll([
			Order.mapInput(Order.String, (item: T) => item.dependent),
			Order.mapInput(Order.String, (item: T) => item.kind),
			Order.mapInput(Order.String, (item: T) => item.dependency),
		]),
	);

const byReason = Order.combineAll([
	Order.mapInput(Order.String, (reason: VersionStrategy.DependencyReason) => reason.dependency),
	Order.mapInput(Order.String, (reason: VersionStrategy.DependencyReason) => reason.kind),
	Order.mapInput(Order.String, (reason: VersionStrategy.DependencyReason) => reason.range ?? ""),
]);

type PendingEdge = {
	readonly dependency: string;
	readonly dependent: string;
	readonly kind: DependencyKind;
	range: string | undefined;
	manifest: string | undefined;
	private: boolean | undefined;
};

const describeVariant = (edge: PendingEdge) => {
	const details = [
		...(edge.range === undefined ? [] : [`range "${edge.range}"`]),
		...(edge.private === undefined ? [] : [edge.private ? "private" : "public"]),
		...(edge.manifest === undefined ? [] : [`manifest ${edge.manifest}`]),
	];
	return details.length === 0 ? "unspecified" : details.join(", ");
};

const pendingOf = (requirement: Requirement): PendingEdge => ({
	dependency: packageId(requirement.dependency),
	dependent: packageId(requirement.dependent),
	kind: requirement.kind ?? DependencyKind.Prod,
	range: requirement.range,
	manifest: requirement.manifest,
	private: requirement.private,
});

/**
 * Merges manual and resolved dependency edges, deduplicating compatible entries.
 * Omitted `private`, `range`, and `manifest` are treated as unspecified during merge
 * so they fill from known data; conflicting explicit facts fail together.
 */
export const normalizeRequirements = (
	requirements: ReadonlyArray<Requirement>,
): ReadonlyArray<ResolvedRequirement> => {
	const merged = new Map<string, PendingEdge>();
	const seenRaw = new Map<string, Array<PendingEdge>>();
	const conflictedKeys = new Set<string>();

	for (const raw of requirements) {
		const incoming = pendingOf(raw);
		const key = edgeKey(incoming);
		const list = seenRaw.get(key) ?? [];

		if (
			!list.some(
				(item) =>
					item.range === incoming.range &&
					item.private === incoming.private &&
					item.manifest === incoming.manifest,
			)
		) {
			list.push({ ...incoming });
		}

		seenRaw.set(key, list);

		const existing = merged.get(key);

		if (existing === undefined) {
			merged.set(key, incoming);
			continue;
		}

		const rangeConflict =
			existing.range !== undefined &&
			incoming.range !== undefined &&
			existing.range !== incoming.range;
		const privateConflict =
			existing.private !== undefined &&
			incoming.private !== undefined &&
			existing.private !== incoming.private;
		const manifestConflict =
			existing.manifest !== undefined &&
			incoming.manifest !== undefined &&
			existing.manifest !== incoming.manifest;

		if (!rangeConflict && !privateConflict && !manifestConflict) {
			if (existing.range === undefined && incoming.range !== undefined) {
				existing.range = incoming.range;
			}

			if (existing.manifest === undefined && incoming.manifest !== undefined) {
				existing.manifest = incoming.manifest;
			}

			if (existing.private === undefined && incoming.private !== undefined) {
				existing.private = incoming.private;
			}

			continue;
		}

		conflictedKeys.add(key);
	}

	if (conflictedKeys.size > 0) {
		const entries = byEdge(
			[...conflictedKeys].map((key) => {
				const variants = seenRaw.get(key) ?? [];
				const first = variants[0];
				return {
					dependent: first?.dependent ?? "",
					kind: first?.kind ?? DependencyKind.Prod,
					dependency: first?.dependency ?? "",
					variants,
				};
			}),
		);
		const descriptions = entries.map((entry) => {
			const sortedVariants = Arr.sort(entry.variants.map(describeVariant), Order.String);
			return `${entry.dependent} (${entry.kind}) -> ${entry.dependency}: ${sortedVariants.join(" vs ")}`;
		});
		const subjects: Array<string> = [];
		const addSubject = (value: string) => {
			if (!subjects.includes(value)) subjects.push(value);
		};

		for (const entry of entries) {
			addSubject(entry.dependent);
			addSubject(entry.dependency);
			addSubject(entry.kind);

			for (const manifest of Arr.sort(
				entry.variants.flatMap((variant) => variant.manifest ?? []),
				Order.String,
			)) {
				addSubject(manifest);
			}
		}

		fail(
			"RequirementConflict",
			`Conflicting dependency requirements: ${descriptions.join("; ")}.`,
			subjects,
		);
	}

	return byEdge(
		[...merged.values()].map((edge): ResolvedRequirement => ({
			dependency: edge.dependency,
			dependent: edge.dependent,
			kind: edge.kind,
			...(edge.range === undefined ? {} : { range: edge.range }),
			...(edge.manifest === undefined ? {} : { manifest: edge.manifest }),
			private: edge.private ?? false,
		})),
	);
};

export type UnsupportedEdit = {
	readonly requirement: ResolvedRequirement;
	readonly message?: string;
};

export type EvaluatedPolicy = {
	readonly decisions: ReadonlyArray<Decision>;
	readonly reasonsByMember: ReadonlyMap<string, ReadonlyArray<VersionStrategy.DependencyReason>>;
	readonly unsupportedEdits: ReadonlyArray<UnsupportedEdit>;
};

const ignoreAsync = (result: unknown): boolean => {
	if (!Predicate.isPromiseLike(result)) return false;

	result.then(undefined, () => undefined);

	return true;
};

const parsePackageRef = (value: unknown): string | undefined => {
	if (typeof value === "string") return value;

	if (Package.isPackage(value)) return value.name;

	return undefined;
};

const parseReleaseIntent = (value: unknown): ReleaseIntent | null => {
	if (value === undefined || value === null) return null;

	if (!Predicate.isObject(value)) {
		return fail(
			"InvalidPolicyResult",
			'A proposal\'s release intent must be null, undefined, or { mode: "auto" | "explicit", reason? }.',
		);
	}

	const record: { readonly [key: string]: unknown } = value;
	const mode = record.mode;
	const reason = record.reason;

	if (
		(mode !== "auto" && mode !== "explicit") ||
		(reason !== undefined && typeof reason !== "string")
	) {
		return fail(
			"InvalidPolicyResult",
			'A proposal\'s release intent must have mode "auto" or "explicit" and an optional string reason.',
		);
	}

	return reason === undefined ? { mode } : { mode, reason };
};

const parseEditIntent = (value: unknown): EditIntent | null => {
	if (value === undefined || value === null) return null;

	if (!Predicate.isObject(value)) {
		return fail(
			"InvalidPolicyResult",
			"A proposal's edit intent must be null, undefined, { to }, or { unsupported: true }.",
		);
	}

	const record: { readonly [key: string]: unknown } = value;

	if (record.unsupported === true) {
		if (record.message !== undefined && typeof record.message !== "string") {
			return fail("InvalidPolicyResult", "An unsupported edit message must be a string.");
		}

		return record.message === undefined
			? { unsupported: true }
			: { unsupported: true, message: record.message };
	}

	if (typeof record.to === "string") return { to: record.to };

	return fail(
		"InvalidPolicyResult",
		"A proposal's edit intent must be null, undefined, { to }, or { unsupported: true }.",
	);
};

const parseProposal = (
	value: unknown,
): Proposal & {
	readonly dependency: string;
	readonly dependent: string;
	readonly kind: DependencyKind;
} => {
	if (!Predicate.isObject(value)) {
		return fail("InvalidPolicyResult", "Each proposal returned by a policy must be an object.");
	}

	const record: { readonly [key: string]: unknown } = value;
	const dependency = parsePackageRef(record.dependency);
	const dependent = parsePackageRef(record.dependent);

	if (
		dependency === undefined ||
		dependent === undefined ||
		(record.kind !== undefined && typeof record.kind !== "string") ||
		(record.range !== undefined && typeof record.range !== "string") ||
		(record.manifest !== undefined && typeof record.manifest !== "string") ||
		(record.private !== undefined && typeof record.private !== "boolean")
	) {
		return fail(
			"InvalidPolicyResult",
			"Each proposal must include dependency and dependent package ids or packages, with optional string kind, range, manifest, and boolean private.",
		);
	}

	const release = parseReleaseIntent(record.release);
	const edit = parseEditIntent(record.edit);

	return {
		dependency,
		dependent,
		kind: record.kind ?? DependencyKind.Prod,
		...(record.range === undefined ? {} : { range: record.range }),
		...(record.manifest === undefined ? {} : { manifest: record.manifest }),
		...(record.private === undefined ? {} : { private: record.private }),
		release,
		edit,
	};
};

export const evaluatePolicy = (input: {
	readonly groupId: string;
	readonly policy: Policy | undefined;
	readonly defaultRanges: RangeHandler | undefined;
	readonly requirements: ReadonlyArray<ResolvedRequirement>;
	readonly members: ReadonlyArray<string>;
	readonly released: ReadonlyMap<string, string>;
	readonly previous: ReadonlyMap<string, string | undefined>;
}): EvaluatedPolicy => {
	const { groupId, policy, defaultRanges, requirements, members, released, previous } = input;

	if (policy === undefined) {
		return {
			decisions: [],
			reasonsByMember: new Map(),
			unsupportedEdits: [],
		};
	}

	const active = requirements.filter((requirement) => released.has(requirement.dependency));
	let raw: unknown;

	try {
		raw = policy({
			requirements: active,
			members,
			versions: released,
			previous,
			...(defaultRanges === undefined ? {} : { defaultRanges }),
		});
	} catch (error) {
		if (isDiagnostic(error) || error instanceof PlanError) throw error;

		return fail(
			"InvalidPolicyResult",
			`Dependents policy threw: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (ignoreAsync(raw) || !Array.isArray(raw)) {
		return fail(
			"InvalidPolicyResult",
			"A dependents policy must synchronously return proposals.",
		);
	}

	const memberSet = new Set(members);
	const known = new Map(active.map((requirement) => [edgeKey(requirement), requirement]));
	const seen = new Map<string, string>();
	const decisions: Array<Decision> = [];
	const reasonsByMember = new Map<string, Array<VersionStrategy.DependencyReason>>();
	const unsupportedEdits: Array<UnsupportedEdit> = [];

	for (const entry of raw) {
		const proposal = parseProposal(entry);
		const source = known.get(edgeKey(proposal));
		const range = proposal.range ?? source?.range;
		const manifest = proposal.manifest ?? source?.manifest;
		const requirement: ResolvedRequirement = {
			dependency: proposal.dependency,
			dependent: proposal.dependent,
			kind: proposal.kind,
			...(range === undefined ? {} : { range }),
			...(manifest === undefined ? {} : { manifest }),
			private: proposal.private ?? source?.private ?? false,
		};
		const depVersion = released.get(requirement.dependency);

		if (depVersion === undefined) {
			return fail(
				"InvalidPolicyResult",
				`A policy returned a proposal for unreleased dependency ${requirement.dependency}.`,
				[requirement.dependency],
			);
		}

		const isMember = memberSet.has(requirement.dependent);
		const releaseIntent = proposal.release ?? null;

		if (releaseIntent !== null && !isMember) {
			return fail(
				"InvalidPolicyResult",
				`A policy cannot release ${requirement.dependent}, which is outside group "${groupId}".`,
				[requirement.dependent],
			);
		}

		let edit: Decision["edit"] = null;
		let unsupported: UnsupportedEdit | undefined;
		const editIntent = proposal.edit ?? null;

		if (editIntent !== null) {
			if (requirement.range === undefined) {
				return fail(
					"InvalidPolicyResult",
					`Cannot edit rangeless dependency ${requirement.dependent} (${requirement.kind}) -> ${requirement.dependency}.`,
					[requirement.dependent, requirement.dependency, requirement.kind],
				);
			}

			if (editIntent.unsupported === true) {
				unsupported =
					editIntent.message === undefined
						? { requirement }
						: { requirement, message: editIntent.message };
			} else if (editIntent.to !== requirement.range) {
				edit = { from: requirement.range, to: editIntent.to };
			}
		}

		const normalizedRelease: Decision["release"] =
			releaseIntent === null
				? null
				: {
						mode: releaseIntent.mode,
						status:
							releaseIntent.mode === "auto" || released.has(requirement.dependent)
								? "included"
								: "missing-selection",
						reason: releaseIntent.reason ?? null,
					};

		const decision: Decision = {
			...requirement,
			external: !isMember,
			version: depVersion,
			release: normalizedRelease,
			edit,
		};

		const key = edgeKey(requirement);
		const signature = JSON.stringify([
			decision,
			unsupported?.message ?? null,
			unsupported !== undefined,
		]);
		const prior = seen.get(key);

		if (prior !== undefined) {
			if (prior === signature) continue;

			return fail(
				"InvalidPolicyResult",
				`A policy returned conflicting decisions for ${requirement.dependent} (${requirement.kind}) -> ${requirement.dependency}.`,
				[requirement.dependent, requirement.dependency, requirement.kind],
			);
		}

		seen.set(key, signature);
		decisions.push(decision);

		if (unsupported !== undefined) unsupportedEdits.push(unsupported);

		if (normalizedRelease !== null && normalizedRelease.status === "included") {
			const list = reasonsByMember.get(requirement.dependent) ?? [];
			list.push({
				dependency: requirement.dependency,
				kind: requirement.kind,
				...(requirement.range === undefined ? {} : { range: requirement.range }),
				to: edit === null ? null : edit.to,
				previous: previous.get(requirement.dependency),
				version: depVersion,
				...(normalizedRelease.reason === null ? {} : { reason: normalizedRelease.reason }),
			});
			reasonsByMember.set(requirement.dependent, list);
		}
	}

	const sortedReasons = new Map<string, ReadonlyArray<VersionStrategy.DependencyReason>>();

	for (const member of Arr.sort([...reasonsByMember.keys()], Order.String)) {
		const list = reasonsByMember.get(member) ?? [];
		sortedReasons.set(member, Arr.sort(list, byReason));
	}

	return {
		decisions: byEdge(decisions),
		reasonsByMember: sortedReasons,
		unsupportedEdits: Arr.sort(
			unsupportedEdits,
			Order.combineAll([
				Order.mapInput(Order.String, (item: UnsupportedEdit) => item.requirement.dependent),
				Order.mapInput(Order.String, (item: UnsupportedEdit) => item.requirement.kind),
				Order.mapInput(
					Order.String,
					(item: UnsupportedEdit) => item.requirement.dependency,
				),
			]),
		),
	};
};

export const serializeReasons = (
	reasonsByMember: ReadonlyMap<string, ReadonlyArray<VersionStrategy.DependencyReason>>,
): string => JSON.stringify([...reasonsByMember.entries()]);

export const failUnsupportedEdits = (edits: ReadonlyArray<UnsupportedEdit>): never => {
	const descriptions = edits.map(({ requirement, message }) => {
		const label = `${requirement.manifest ?? requirement.dependent}: ${requirement.kind} "${requirement.dependency}" is "${requirement.range ?? ""}"`;
		return message === undefined ? label : `${label} (${message})`;
	});
	const subjects: Array<string> = [];
	const addSubject = (value: string) => {
		if (!subjects.includes(value)) subjects.push(value);
	};

	for (const { requirement } of edits) {
		if (requirement.manifest !== undefined) addSubject(requirement.manifest);

		addSubject(requirement.dependent);
		addSubject(requirement.dependency);
		addSubject(requirement.kind);
	}

	return fail(
		"UnsupportedRange",
		`${descriptions.join("; ")}. Supply a custom range handler to rewrite unsupported ranges.`,
		subjects,
	);
};
