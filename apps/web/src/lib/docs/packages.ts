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

export type DocsPackage = {
	/** The folder under `content/docs/packages/` and `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly description: string;
};

/** The packages in the docs, in sidebar order, named and described by their manifests. */
export const docsPackages: ReadonlyArray<DocsPackage> = meta.pages.map((folder) => {
	const path = `${manifests}/${folder}/package.json`;
	const name = names[path];
	const description = descriptions[path];

	if (name === undefined || description === undefined) {
		throw new Error(`packages/${folder}/package.json needs a name and a description.`);
	}

	return { folder, name, description };
});
