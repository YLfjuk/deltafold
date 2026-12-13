import { Package } from "deltafold";
import type { Change, Version } from "deltafold";
import { diagnose } from "../../foundation/diagnostic.ts";
import { heads } from "./heads.ts";
import type { Member, Registration } from "./release-group.ts";

export const registrationOf = <M extends object>(member: Member<M>): Registration<M> =>
	Package.isPackage(member) ? { package: member } : member;

type Selection = {
	readonly package: Package.Package<any>;
	readonly previous?: Version.Version | string;
	readonly changes?: ReadonlyArray<Change.Any>;
	readonly version?: unknown;
	readonly input?: unknown;
};

export type SelectionInput = {
	readonly packages: ReadonlyArray<Package.Package<any> | Selection>;
	readonly previous?: ReadonlyMap<string, string>;
};

type Start =
	| { readonly previousFrom: "initial"; readonly initial: string; readonly previous?: undefined }
	| {
			readonly previousFrom: "stated" | "history-head";
			readonly previous: Version.Version;
			readonly initial?: undefined;
	  };

export const selectMembers = (
	id: string,
	registrations: ReadonlyArray<Registration<object>>,
	input: SelectionInput,
	unknownPrevious: (name: string, version: string) => never,
) => {
	const selected = new Map<string, Selection>();
	const duplicates: Array<string> = [];

	for (const member of input.packages) {
		const selection = Package.isPackage(member) ? { package: member } : member;
		const name = selection.package.name;

		if (selected.has(name)) duplicates.push(name);

		selected.set(name, selection);
	}

	if (duplicates.length > 0)
		diagnose("DuplicatePackage", "Select each package once.", duplicates);

	const names = new Set(registrations.map(({ package: pkg }) => pkg.name));
	const suppliedNames = new Set([...selected.keys(), ...(input.previous?.keys() ?? [])]);
	const outside = [...suppliedNames].filter((name) => !names.has(name));

	if (outside.length > 0)
		diagnose("OutsideGroup", `Group "${id}" does not contain these packages.`, outside);

	const empty: Array<string> = [];
	const ambiguous: Array<string> = [];
	const descriptions: Array<string> = [];
	const startOf = (selection: Selection, initial: string | undefined): Start | undefined => {
		const { package: pkg } = selection;
		const previous = selection.previous ?? input.previous?.get(pkg.name);
		const versions = pkg.history.versions;

		if (versions.length === 0 && initial !== undefined)
			return { previousFrom: "initial", initial };

		if (previous !== undefined) {
			const stated = typeof previous === "string" ? previous : previous.id;
			const known = versions.find((version) => version.id === stated);
			return { previous: known ?? unknownPrevious(pkg.name, stated), previousFrom: "stated" };
		}

		if (versions.length === 0) {
			empty.push(pkg.name);
			return undefined;
		}

		const found = heads(pkg);
		const [only] = found;

		if (only !== undefined && found.length === 1)
			return { previous: only, previousFrom: "history-head" };

		const ids = found.map((version) => version.id);
		ambiguous.push(pkg.name, ...ids);
		descriptions.push(`${pkg.name} has several heads (${ids.join(", ")})`);
		return undefined;
	};

	const entries = registrations.flatMap((registration) => {
		const pkg = registration.package;
		const supplied = selected.get(pkg.name);
		const selection: Selection = supplied ?? { package: pkg };
		const start = startOf(selection, registration.initial);

		if (start === undefined) return [];

		return [
			{
				...start,
				selection: { ...selection, changes: selection.changes ?? [] },
				omitted: supplied === undefined,
				registered: registration.version,
			},
		];
	});

	if (empty.length > 0) {
		diagnose(
			"NoPrevious",
			`Empty history for ${empty.join(", ")}. Register an initial version for the first release.`,
			empty,
		);
	}

	if (ambiguous.length > 0) {
		diagnose(
			"PreviousRequired",
			`${descriptions.join(". ")}. State { package, previous } to choose one.`,
			ambiguous,
		);
	}

	return entries;
};
