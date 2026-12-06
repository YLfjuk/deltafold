/**
 * The section of a package's changelog for one release. Fumadocs slugs headings with
 * github-slugger, which lowercases a SemVer version and drops its `.` and `+`.
 */
export function releaseChangelogUrl(folder: string, version: string): string {
	return `/docs/packages/${folder}/changelog#${version.toLowerCase().replace(/[^a-z0-9_-]/g, "")}`;
}
