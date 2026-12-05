import type { PackageRelease } from "./parse";
import { parseChangelog } from "./parse";

/**
 * Release dates by `<package>@<version>`. Changesets changelogs carry no dates, so each
 * release needs one here.
 */
export const releaseDates: Readonly<Record<string, string>> = {
	"deltafold@0.0.1": "2026-11-14",
	"deltafold@0.1.0": "2026-11-15",
	"deltafold@0.2.0": "2026-11-15",
	"deltafold@0.2.1": "2026-11-15",
	"deltafold@0.2.2": "2026-11-21",
	"@deltafold/release@0.0.1": "2026-11-21",
};

export type Release = PackageRelease & {
	/** `<package>@<version>`, unique across packages. */
	readonly id: string;
	/** An ISO 8601 date. */
	readonly date: string;
};

/**
 * Every release in the given changelogs, newest first.
 *
 * @throws Error when a release has no date in {@link releaseDates}.
 */
export function collectReleases(
	changelogs: Iterable<string>,
	dates: Readonly<Record<string, string>> = releaseDates,
): Release[] {
	const releases: Release[] = [];

	for (const markdown of changelogs) {
		for (const release of parseChangelog(markdown)) {
			const id = `${release.name}@${release.version}`;
			const date = dates[id];

			if (date === undefined) {
				throw new Error(`Add a release date for ${id} to releaseDates.`);
			}

			releases.push({ ...release, id, date });
		}
	}

	return releases.toSorted((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

/** Where a package's changelog lives in the docs, keyed by package name. */
export function packageChangelogUrl(release: PackageRelease): string {
	const folder = release.name.replace(/^@deltafold\//, "");
	return `/docs/packages/${folder}/changelog#${release.version.replaceAll(".", "")}`;
}
