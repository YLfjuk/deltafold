import { notFound } from "@tanstack/react-router";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import {
	DocsBody,
	DocsDescription,
	DocsPage,
	DocsTitle,
	MarkdownCopyButton,
} from "fumadocs-ui/layouts/notebook/page";
import { FileText } from "lucide-react";

import { use } from "react";

import { getMDXComponents, source } from "@/lib/docs";

type Props = {
	slugs: string[];
	markdownUrl: string;
};

export function Content(props: Props) {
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
