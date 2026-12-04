import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Link } from "@tanstack/react-router";
import type * as PageTree from "fumadocs-core/page-tree";
import { Banner } from "fumadocs-ui/components/banner";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";

import { Suspense } from "react";

import { baseOptions } from "@/layouts/base";
import { packageTab } from "@/lib/docs";
import type { Release } from "@/lib/docs";
import { Content } from "./content";
import { DocsHeader } from "./header";

/** The scope of the docs hotkeys. */
export const docsHotkeyScope = "docs";

type Props = {
	slugs: string[];
	/** Set on `next` pages once the package has a published version. */
	release: Release | undefined;
	pageTree: PageTree.Root;
	markdownUrl: string;
};

export function Docs(props: Props) {
	const { slugs, release, pageTree, markdownUrl } = props;
	const base = baseOptions();

	return (
		<HotkeysProvider scope={docsHotkeyScope}>
			{release && (
				<Banner>
					<p>
						You are reading docs for unreleased changes.{" "}
						<Link className={"font-medium underline"} to={release.url}>
							Read the {release.version} docs
						</Link>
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
				tabs={{ transform: packageTab }}
				tree={pageTree}
			>
				<Suspense>
					<Content slugs={slugs} markdownUrl={markdownUrl} />
				</Suspense>
			</DocsLayout>
		</HotkeysProvider>
	);
}
