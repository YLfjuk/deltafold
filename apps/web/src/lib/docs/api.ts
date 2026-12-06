import { regex } from "arkregex";
import type { LoaderPlugin, StaticSource } from "fumadocs-core/source";

/**
 * Moves the generated API pages of each documented package from `<pkg>/` to
 * `packages/<pkg>/versions/next/api/`. Packages without a docs folder are left out, since
 * their API section would have no package tab to sit in.
 */
export function mountApi<S extends StaticSource>(source: S, packages: ReadonlySet<string>): S {
	return {
		...source,
		files: source.files.flatMap((file) => {
			const [pkg, ...rest] = file.path.split("/");

			if (pkg === undefined || rest.length === 0 || !packages.has(pkg)) return [];

			return {
				...file,
				path: ["packages", pkg, "versions", "next", "api", ...rest].join("/"),
			};
		}),
	};
}

/** The packages with a folder under `packages/` in a docs source. */
export function documentedPackages(source: StaticSource): ReadonlySet<string> {
	return new Set(
		source.files.flatMap((file) => {
			const [root, pkg] = file.path.split("/");
			return root === "packages" && pkg !== undefined ? [pkg] : [];
		}),
	);
}

const apiPage = regex("^packages/[^/]+/versions/[^/]+/api/(?<entry>.+)[.]mdx?$");

/**
 * Names API pages in the sidebar by their entry point within the package, such as
 * `changelog` for `deltafold/changelog`. The page keeps the full import specifier as its title.
 */
export const shortApiLabels: LoaderPlugin = {
	name: "short-api-labels",
	transformPageTree: {
		file(node, filePath) {
			const entry = filePath === undefined ? undefined : apiPage.exec(filePath)?.groups.entry;
			return entry === undefined ? node : { ...node, name: entry };
		},
	},
};
