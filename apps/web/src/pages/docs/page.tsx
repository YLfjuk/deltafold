import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Link } from "@tanstack/react-router";
import type * as PageTree from "fumadocs-core/page-tree";
import { Banner } from "fumadocs-ui/components/banner";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";

import { Suspense, useMemo } from "react";

import { baseOptions } from "@/layouts/base";
import type { Release } from "@/lib/docs";
import { Content } from "./content";
import { DocsHeader } from "./header";
import { docsTabs } from "./tabs";

type Props = {
	slugs: string[];
	/** Whether the page is in a package's `next` docs. */
	unreleased: boolean;
	/** Set on `next` pages once the package has a published version. */
	release: Release | undefined;
	pageTree: PageTree.Root;
	markdownUrl: string;
};

export function Docs(props: Props) {
	const { slugs, unreleased, release, pageTree, markdownUrl } = props;
	const base = baseOptions();
	const tabs = useMemo(() => docsTabs(pageTree), [pageTree]);

	return (
		<HotkeysProvider scope={"docs"}>
			{unreleased && (
				<Banner>
					<p>
						You are reading docs for unreleased changes.
						{release && (
							<>
								{" "}
								<Link className={"font-medium underline"} to={release.url}>
									Read the {release.version} docs
								</Link>
							</>
						)}
					</p>
				</Banner>
			)}
			<DocsLayout
				{...base}
				links={[
					...(base.links ?? []),
					{
						type: "custom",
						on: "menu",
						children: <div aria-hidden className={"mt-2 border-t"} />,
					},
				]}
				slots={{ header: DocsHeader }}
				tabs={tabs}
				tree={pageTree}
			>
				<Suspense>
					<Content slugs={slugs} markdownUrl={markdownUrl} />
				</Suspense>
			</DocsLayout>
		</HotkeysProvider>
	);
}
