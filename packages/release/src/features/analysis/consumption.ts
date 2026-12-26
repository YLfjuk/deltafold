import type { Analysis, PendingFile } from "./contract.ts";

type RetainReason =
	/** The draft assigns none of the file's changes. */
	| "unselected"
	/** Some draft or managed version module could not be read in full. */
	| "uncertain"
	/** Analysis did not understand the whole file, or its changes conflict with others. */
	| "unsupported"
	/** The file also declares changes that the draft does not assign. */
	| "partly-selected"
	/** The draft assigns the file's changes to a package that the release does not have. */
	| "unregistered"
	/** Another draft still uses the file. */
	| "shared"
	/** A module other than a draft imports the file. */
	| "imported"
	/** Another file has a string that could lead to the file. */
	| "mentioned"
	/** The release must remove the draft, but another file could still load it. */
	| "draft-in-use"
	/** A factory of unknown origin could have changed an id. */
	| "unverified";

type Disposition =
	| { readonly path: string; readonly action: "consume" }
	| {
			readonly path: string;
			readonly action: "retain";
			readonly reason: RetainReason;
			/** Paths or change ids that explain the reason. */
			readonly subjects: ReadonlyArray<string>;
	  };

/**
 * Decides what happens to each pending file when one draft is released. A file is consumed
 * only by the last draft that uses it. Evaluate the changes and compare their ids before
 * treating an `"unverified"` file as consumable.
 */
export const consumption = (analysis: Analysis, draftPath: string): ReadonlyArray<Disposition> => {
	const draft = analysis.drafts.find(({ path }) => path === draftPath);
	const selected = new Set(draft?.assignments.map(({ change }) => change));
	const draftPaths = new Set(analysis.drafts.map(({ path }) => path));
	const conflicting = new Set(
		analysis.issues.flatMap(({ reason, subjects }) =>
			reason === "DuplicateChange" || reason === "DuplicateAssignment" ? subjects : [],
		),
	);

	const unregistered = new Set(
		analysis.issues.flatMap(({ location, reason, subjects }) =>
			reason === "UnregisteredPackage" && location.path === draftPath ? subjects : [],
		),
	);

	const users = [...(draft?.importers ?? []), ...(draft?.mentions ?? [])];

	const dispose = (file: PendingFile): Disposition => {
		const retain = (reason: RetainReason, subjects: ReadonlyArray<string>): Disposition => ({
			path: file.path,
			action: "retain",
			reason,
			subjects,
		});
		const changes = analysis.changes.filter(({ key }) => file.changes.includes(key));
		const ids = (keep: (change: (typeof changes)[number]) => boolean) =>
			changes.flatMap((change) => (keep(change) ? change.id : []));

		if (analysis.uncertain.length > 0) return retain("uncertain", analysis.uncertain);

		if (draft === undefined) return retain("uncertain", [draftPath]);

		if (users.length > 0) return retain("draft-in-use", users);

		if (!changes.some(({ key }) => selected.has(key))) return retain("unselected", []);

		if (!file.complete) return retain("unsupported", [file.path]);

		const conflicts = ids(({ id }) => conflicting.has(id));

		if (conflicts.length > 0) return retain("unsupported", conflicts);

		const unselected = ids(({ key }) => !selected.has(key));

		if (unselected.length > 0) return retain("partly-selected", unselected);

		const lost = draft.assignments.flatMap(({ change, package: name }) =>
			file.changes.includes(change) && unregistered.has(name) ? name : [],
		);

		if (lost.length > 0) return retain("unregistered", lost);

		const others = file.importers.filter((path) => path !== draftPath);
		const sharing = analysis.drafts.flatMap(({ path, assignments }) =>
			path !== draftPath &&
			(others.includes(path) ||
				assignments.some(({ change }) => file.changes.includes(change)))
				? path
				: [],
		);

		if (sharing.length > 0) return retain("shared", sharing);

		const importers = others.filter((path) => !draftPaths.has(path));

		if (importers.length > 0) return retain("imported", importers);

		const mentions = file.mentions.filter((path) => path !== draftPath);

		if (mentions.length > 0) return retain("mentioned", mentions);

		const unverified = ids(({ identity }) => identity === "unverified");

		if (unverified.length > 0) return retain("unverified", unverified);

		return { path: file.path, action: "consume" };
	};

	return analysis.pending.map(dispose);
};
