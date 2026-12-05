import type * as PageTree from "fumadocs-core/page-tree";
import { getLayoutTabs } from "fumadocs-ui/layouts/shared";
import type { LayoutTab } from "fumadocs-ui/layouts/shared";

import { docsRoute, latestVersionUrls, packageTab } from "@/lib/docs";
import { VersionBadge } from "./version-badge";

// Spread into the tab's props, because object literals reject `data-*` keys.
const packagesGroup = { className: "tab-group-start", "data-group": "Packages" };

/**
 * The sidebar tabs: each package opens its newest version, a label starts the package
 * list, and each package's newest version carries a badge.
 */
export function docsTabs(tree: PageTree.Root): LayoutTab[] {
	const latest = latestVersionUrls(tree);
	const tabs = getLayoutTabs(tree, { transform: packageTab });
	const firstPackage = tabs.find(
		(tab) => tab.$folder?.root === true && tab.url.startsWith(`${docsRoute}/packages/`),
	);

	return tabs.map((tab) => {
		if (tab === firstPackage) return { ...tab, props: { ...tab.props, ...packagesGroup } };

		if (tab.$folder?.root !== "version" || !latest.has(tab.url)) return tab;

		return {
			...tab,
			title: (
				<span className={"inline-flex items-baseline gap-2 whitespace-nowrap"}>
					{tab.title}
					<VersionBadge variant={"latest"} />
				</span>
			),
		};
	});
}
