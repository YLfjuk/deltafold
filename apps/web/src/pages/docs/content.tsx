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

import { docsContent, getMDXComponents } from "@/lib/docs";
import type { DocsFile } from "@/lib/docs";

type Props = {
	file: DocsFile;
	title: string;
	description: string | undefined;
	markdownUrl: string;
};

export function Content(props: Props) {
	const { file, title, description, markdownUrl } = props;

	const page = docsContent(file);

	if (!page) throw new Error(`No docs page at "${file.path}" in "${file.collection}".`);

	const { toc } = use(page.load());
	const MDX = page.body;

	return (
		<DocsPage toc={toc}>
			<DocsTitle>{title}</DocsTitle>
			<DocsDescription>{description}</DocsDescription>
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
