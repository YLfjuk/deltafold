import { Link, notFound } from "@tanstack/react-router";
import type * as PageTree from "fumadocs-core/page-tree";
import { Banner } from "fumadocs-ui/components/banner";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import {
	DocsBody,
	DocsDescription,
	DocsPage,
	DocsTitle,
	MarkdownCopyButton,
} from "fumadocs-ui/layouts/docs/page";
import { FileText } from "lucide-react";

import { Suspense, use } from "react";

import { baseOptions } from "@/layouts/base";
import { getMDXComponents, packageTab, source } from "@/lib/docs";
import type { Release } from "@/lib/docs";

type DocsProps = {
	slugs: string[];
	/** Set on `next` pages once the package has a published version. */
	release: Release | undefined;
	pageTree: PageTree.Root;
	markdownUrl: string;
};

export function Docs(props: DocsProps) {
	const { slugs, release, pageTree, markdownUrl } = props;

	return (
		<>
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
			<DocsLayout {...baseOptions()} tabs={{ transform: packageTab }} tree={pageTree}>
				<Suspense>
					<Content slugs={slugs} markdownUrl={markdownUrl} />
				</Suspense>
			</DocsLayout>
		</>
	);
}

type ContentProps = {
	slugs: string[];
	markdownUrl: string;
};

function Content(props: ContentProps) {
	const { slugs, markdownUrl } = props;

	const page = source.getPage(slugs);
	if (!page) throw notFound();

	const { toc } = use(page.data.load());
	const MDX = page.data.body;

	return (
		<DocsPage toc={toc}>
			<DocsTitle>{page.data.title}</DocsTitle>
			<DocsDescription>{page.data.description}</DocsDescription>
			<div className={"-mt-4 flex flex-row items-center gap-2 border-b pb-6"}>
				<MarkdownCopyButton markdownUrl={markdownUrl} />
				<a
					className={buttonVariants({
						color: "secondary",
						size: "sm",
						className: "gap-2",
					})}
					href={markdownUrl}
				>
					<FileText aria-hidden className={"size-3.5"} />
					View Markdown
				</a>
			</div>
			<DocsBody>
				<MDX components={getMDXComponents()} />
			</DocsBody>
		</DocsPage>
	);
}
