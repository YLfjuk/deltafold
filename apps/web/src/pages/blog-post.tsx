import { Link, notFound } from "@tanstack/react-router";
import { DocsBody } from "fumadocs-ui/layouts/docs/page";
import { ArrowLeft } from "lucide-react";

import { use } from "react";

import { SiteLayout } from "@/layouts/site";
import { blog } from "@/lib/blog";
import { formatDate } from "@/lib/date";
import { getMDXComponents } from "@/lib/docs";

type Props = {
	slug: string;
};

export function BlogPost(props: Props) {
	const { slug } = props;

	const post = blog.getPage([slug]);
	if (!post) throw notFound();

	// The route loader preloads the body, so this does not suspend.
	use(post.data.load());
	const MDX = post.data.body;

	return (
		<SiteLayout>
			<article className={"mx-auto w-full max-w-3xl px-4 py-16 sm:px-6"}>
				<Link
					className={
						"mb-8 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
					}
					to={"/blog"}
				>
					<ArrowLeft aria-hidden className={"size-4"} />
					All posts
				</Link>
				<header className={"mb-10 flex flex-col gap-3 border-b pb-8"}>
					<p className={"font-mono text-xs text-fold-upper"}>
						<time dateTime={post.data.date}>{formatDate(post.data.date)}</time> ·{" "}
						{post.data.author}
					</p>
					<h1 className={"text-4xl font-bold tracking-tight"}>{post.data.title}</h1>
					<p className={"text-lg text-muted-foreground"}>{post.data.description}</p>
				</header>
				<DocsBody>
					<MDX components={getMDXComponents()} />
				</DocsBody>
			</article>
		</SiteLayout>
	);
}
