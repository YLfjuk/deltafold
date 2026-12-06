import meta from "../../../content/docs/packages/meta.json" with { type: "json" };

const manifests = "../../../../../packages";
const names = import.meta.glob<string>("../../../../../packages/*/package.json", {
	eager: true,
	import: "name",
});
const descriptions = import.meta.glob<string>("../../../../../packages/*/package.json", {
	eager: true,
	import: "description",
});

// Only the keys are read, so no meta file is loaded.
const folders = Object.keys(import.meta.glob("../../../content/docs/packages/*/meta.json")).map(
	(path) => path.split("/").at(-2) ?? "",
);

/**
 * The folders in `all` in the order a `meta.json` `pages` list gives the sidebar. `...`
 * stands for the folders it does not list, alphabetically, and `z...a` for them in reverse.
 * `!name` leaves a folder out. Other entries, such as links, name no folder and are skipped.
 */
export function sidebarOrder(
	pages: ReadonlyArray<string>,
	all: ReadonlyArray<string>,
): ReadonlyArray<string> {
	const excluded = new Set(pages.flatMap((page) => (page.startsWith("!") ? page.slice(1) : [])));
	const rest = all
		.filter((folder) => !pages.includes(folder) && !excluded.has(folder))
		.toSorted();

	return pages.flatMap((page) => {
		if (page === "...") return rest;

		if (page === "z...a") return rest.toReversed();

		return all.includes(page) ? [page] : [];
	});
}

export type DocsPackage = {
	/** The folder under `content/docs/packages/` and `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly description: string;
};

/** The packages in the docs, in sidebar order, named and described by their manifests. */
export const docsPackages: ReadonlyArray<DocsPackage> = sidebarOrder(meta.pages, folders).map(
	(folder) => {
		const path = `${manifests}/${folder}/package.json`;
		const name = names[path];
		const description = descriptions[path];

		if (name === undefined || description === undefined) {
			throw new Error(`packages/${folder}/package.json needs a name and a description.`);
		}

		return { folder, name, description };
	},
);
