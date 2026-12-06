import { regex } from "arkregex";
import { Array, Order, Result, SemVer } from "effect";
import type * as PageTree from "fumadocs-core/page-tree";
import type { LayoutTab } from "fumadocs-ui/layouts/shared";

import { docsRoute } from "./urls";

export type Release = {
	readonly version: string;
	readonly url: string;
};

const versionsPrefix = regex(`^${docsRoute}/packages/[^/]+/versions/`);
const versionPage = regex(`^(${docsRoute}/packages/[^/]+/versions/)([^/]+)(/.*)?$`);

type ParsedVersion = { readonly version: string; readonly semVer: SemVer.SemVer };

/** Ranks stable versions above every prerelease, then by SemVer precedence. */
const releaseOrder = Order.combine(
	Order.mapInput(Order.Boolean, (release: ParsedVersion) => !SemVer.isPrerelease(release.semVer)),
	Order.mapInput(SemVer.Order, (release: ParsedVersion) => release.semVer),
);

export type VersionNotice = {
	/** `next`, or the published version the page belongs to. */
	readonly version: string;
	/** The same page in the newest published version, or that version's first page. */
	readonly latest: Release | undefined;
};

/**
 * What a page in a package's version folder tells readers who may want the newest release:
 * every version except the newest has a notice, and `next` has one before a first release too.
 * Stable versions win over prereleases.
 */
export function versionNotice(urls: Iterable<string>, url: string): VersionNotice | undefined {
	const match = versionPage.exec(url);

	if (!match) return undefined;

	const [, versionsRoute, version, rest = ""] = match;

	const pages = new Set(urls);
	const latest = newestVersion(pages, versionsRoute);

	if (version === latest) return undefined;

	if (latest === undefined) return version === "next" ? { version, latest } : undefined;

	const samePage = `${versionsRoute}${latest}${rest}`;
	return {
		version,
		latest: {
			version: latest,
			url: pages.has(samePage) ? samePage : `${versionsRoute}${latest}`,
		},
	};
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

		if (version !== undefined) versions.add(version);
	}

	return newestRelease(versions);
}

/** The newest SemVer version among `versions`, ranking stable versions above prereleases. */
export function newestRelease(versions: Iterable<string>): string | undefined {
	const releases = [...versions].flatMap((version) => {
		const semVer = Result.getOrUndefined(SemVer.parse(version));
		return semVer === undefined ? [] : [{ version, semVer }];
	});

	return Array.isReadonlyArrayNonEmpty(releases)
		? Array.max(releases, releaseOrder).version
		: undefined;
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
