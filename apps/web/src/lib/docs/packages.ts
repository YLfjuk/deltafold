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

/** Replaces `...` with the folders that `pages` does not list, alphabetically, as the sidebar does. */
export function expandRest(
	pages: ReadonlyArray<string>,
	all: ReadonlyArray<string>,
): ReadonlyArray<string> {
	const rest = all.filter((folder) => !pages.includes(folder)).toSorted();

	return pages.flatMap((page) => (page === "..." ? rest : [page]));
}

export type DocsPackage = {
	/** The folder under `content/docs/packages/` and `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly description: string;
};

/** The packages in the docs, in sidebar order, named and described by their manifests. */
export const docsPackages: ReadonlyArray<DocsPackage> = expandRest(meta.pages, folders).map(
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
