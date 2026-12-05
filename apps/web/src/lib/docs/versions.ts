import { regex } from "arkregex";
import type * as PageTree from "fumadocs-core/page-tree";
import type { LayoutTab } from "fumadocs-ui/layouts/shared";

import { docsRoute } from "./urls";

export type Release = {
	readonly version: string;
	readonly url: string;
};

const versionsPrefix = regex(`^${docsRoute}/packages/[^/]+/versions/`);
const nextPage = regex(`^(${docsRoute}/packages/[^/]+/versions/)next(/.*)?$`);
const semVer = regex("^(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?$");

/**
 * The newest published version of the package whose `next` docs contain `url`, linking to
 * the same page in that version when it exists. Published versions are the version folders
 * among `urls`; stable versions win over prereleases.
 */
export function latestRelease(urls: Iterable<string>, url: string): Release | undefined {
	const match = nextPage.exec(url);

	if (!match) return undefined;

	const [, versionsRoute, rest = ""] = match;

	const pages = new Set(urls);
	const latest = newestVersion(pages, versionsRoute);

	if (latest === undefined) return undefined;

	const samePage = `${versionsRoute}${latest}${rest}`;
	return { version: latest, url: pages.has(samePage) ? samePage : `${versionsRoute}${latest}` };
}

/**
 * Points each package tab at its newest published version, or at `next` before the first
 * release. Without it, the tab opens the first page in the package folder, the changelog.
 */
export function packageTab(option: LayoutTab, folder: PageTree.Folder): LayoutTab {
	if (folder.root !== true) return option;

	const urls = folderUrls(folder);
	const route = versionsPrefix.exec(
		[...urls].find((url) => url.includes("/versions/")) ?? "",
	)?.[0];

	if (route === undefined) return option;

	const version = newestVersion(urls, route) ?? "next";
	const url = `${route}${version}`;
	return urls.has(url) ? { ...option, url } : option;
}

/**
 * The newest published version of every package in `tree`, as the URL its version tab
 * opens, such as `/docs/packages/deltafold/versions/0.2.2`.
 */
export function latestVersionUrls(tree: PageTree.Root): Set<string> {
	const urls = folderUrls(tree);
	const versionsRoutes = new Set<string>();

	for (const url of urls) {
		const route = versionsPrefix.exec(url)?.[0];

		if (route !== undefined) versionsRoutes.add(route);
	}

	return new Set(
		[...versionsRoutes].flatMap((route) => {
			const newest = newestVersion(urls, route);
			return newest === undefined ? [] : `${route}${newest}`;
		}),
	);
}

function newestVersion(urls: Iterable<string>, versionsRoute: string): string | undefined {
	const versions = new Set<string>();

	for (const url of urls) {
		if (!url.startsWith(versionsRoute)) continue;

		const [version] = url.slice(versionsRoute.length).split("/");

		if (version !== undefined && parse(version) !== undefined) versions.add(version);
	}

	const [newest] = [...versions].toSorted((a, b) => compareReleases(b, a));
	return newest;
}

function folderUrls(
	folder: Pick<PageTree.Folder, "index" | "children">,
	urls = new Set<string>(),
): Set<string> {
	if (folder.index) urls.add(folder.index.url);

	for (const child of folder.children) {
		if (child.type === "page" && child.external !== true) urls.add(child.url);

		if (child.type === "folder") folderUrls(child, urls);
	}

	return urls;
}

type SemVer = { readonly core: [number, number, number]; readonly prerelease?: string };

function parse(version: string): SemVer | undefined {
	const match = semVer.exec(version);

	if (!match) return undefined;

	const [, major, minor, patch, prerelease] = match;
	return { core: [Number(major), Number(minor), Number(patch)], prerelease };
}

/** Orders stable versions after every prerelease, then by SemVer precedence. */
function compareReleases(a: string, b: string): number {
	const left = parse(a);
	const right = parse(b);

	if (left === undefined || right === undefined) return 0;

	const stable = Number(left.prerelease === undefined) - Number(right.prerelease === undefined);

	if (stable !== 0) return stable;

	for (const [index, part] of left.core.entries()) {
		const difference = part - (right.core[index] ?? 0);

		if (difference !== 0) return difference;
	}

	return (left.prerelease ?? "").localeCompare(right.prerelease ?? "", "en", { numeric: true });
}
