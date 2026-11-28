import { Link } from "@tanstack/react-router";
import { Rss } from "lucide-react";

import { SiteLayout } from "@/layouts/site";
import { blogPosts } from "@/lib/blog";
import { formatDate } from "@/lib/date";

export function Blog() {
	const posts = blogPosts();

	return (
		<SiteLayout>
			<div className={"mx-auto w-full max-w-3xl px-4 py-16 sm:px-6"}>
				<div className={"mb-10 flex items-end justify-between gap-4 border-b pb-6"}>
					<div>
						<h1 className={"text-3xl font-bold tracking-tight"}>Blog</h1>
						<p className={"mt-2 text-muted-foreground"}>
							Releases, design notes, and how deltafold works.
						</p>
					</div>
					<a
						aria-label={"RSS feed"}
						className={
							"inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
						}
						href={"/blog/rss.xml"}
					>
						<Rss aria-hidden className={"size-4"} />
						RSS
					</a>
				</div>
				<ol className={"flex flex-col gap-4"}>
					{posts.map((post) => (
						<li key={post.url}>
							<Link
								className={
									"flex flex-col gap-2 rounded-lg border bg-card p-5 transition-colors hover:border-border-strong hover:bg-accent"
								}
								to={"/blog/$slug"}
								params={{ slug: post.slugs.join("/") }}
							>
								<time
									className={"font-mono text-xs text-fold-upper"}
									dateTime={post.data.date}
								>
									{formatDate(post.data.date)}
								</time>
								<h2 className={"text-lg font-semibold"}>{post.data.title}</h2>
								<p className={"text-sm text-muted-foreground"}>
									{post.data.description}
								</p>
							</Link>
						</li>
					))}
				</ol>
			</div>
		</SiteLayout>
	);
}
