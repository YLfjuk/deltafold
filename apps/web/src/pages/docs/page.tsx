import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Link } from "@tanstack/react-router";
import type * as PageTree from "fumadocs-core/page-tree";
import { Banner } from "fumadocs-ui/components/banner";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";

import { Suspense, useMemo } from "react";

import { baseOptions } from "@/layouts/base";
import type { DocsFile, VersionNotice } from "@/lib/docs";
import { Content } from "./content";
import { DocsHeader } from "./header";
import { docsTabs } from "./tabs";

type Props = {
	file: DocsFile;
	title: string;
	description: string | undefined;
	/** Set on pages of every package version except the newest release. */
	notice: VersionNotice | undefined;
	pageTree: PageTree.Root;
	markdownUrl: string;
};

export function Docs(props: Props) {
	const { file, title, description, notice, pageTree, markdownUrl } = props;
	const base = baseOptions();
	const tabs = useMemo(() => docsTabs(pageTree), [pageTree]);

	return (
		<HotkeysProvider scope={"docs"}>
			{notice && (
				<Banner>
					<p>
						{notice.version === "next"
							? "You are reading docs for unreleased changes."
							: `You are reading the ${notice.version} docs.`}
						{notice.latest && (
							<>
								{" "}
								<Link className={"font-medium underline"} to={notice.latest.url}>
									Read the {notice.latest.version} docs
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
					<Content
						file={file}
						title={title}
						description={description}
						markdownUrl={markdownUrl}
					/>
				</Suspense>
			</DocsLayout>
		</HotkeysProvider>
	);
}
